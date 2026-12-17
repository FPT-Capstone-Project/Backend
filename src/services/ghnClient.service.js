const { createHash } = require('node:crypto');
const env = require('../config/env');
const AppError = require('../utils/app-error');

const gateways = new Set(['online-gateway.ghn.vn', 'dev-online-gateway.ghn.vn']);
const orderPath = '/shiip/public-api/v2/shipping-order/';
const catalogueCache = new Map();
const catalogueTtl = 60 * 60 * 1000;

function getConfig() {
  const baseUrl = URL.canParse(env.ghnBaseUrl) ? new URL(env.ghnBaseUrl) : null;
  const shopId = Number(env.ghnShopId);
  if (!baseUrl || baseUrl.protocol !== 'https:' || !gateways.has(baseUrl.host)
    || baseUrl.username || baseUrl.password || !/^[!-~]+$/.test(env.ghnToken)
    || !/^\d+$/.test(env.ghnShopId) || !Number.isSafeInteger(shopId) || shopId <= 0
    || !/^[!-~]+$/.test(env.ghnWebhookSecret)) {
    throw new AppError('Incomplete or invalid GHN configuration', 503, 'GHN_CONFIG');
  }
  const scope = createHash('sha256').update(baseUrl.host + ':' + shopId).digest('hex');
  return { baseUrl, shopId, scope };
}

async function request(config, path, { query, body, timeoutMs = 3000 } = {}) {
  const url = new URL(path, config.baseUrl);
  if (query) url.search = new URLSearchParams(query).toString();
  const logRequest = result => {
    if (result.status < 400) return;
    console.warn('[GHN gateway rejected]', {
      path: url.pathname,
      status: result.status,
      code: result.json?.code,
      code_message: result.json?.code_message,
      code_message_value: result.json?.code_message_value,
      message: result.json?.message,
      message_display: result.json?.message_display,
      requestBody: body,
    });
  };
  let response;
  let json;
  try {
    response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { Token: env.ghnToken, ShopId: String(config.shopId), 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
    json = await response.json().catch(() => null);
  } catch (error) {
    console.warn('[GHN request unavailable]', {
      path: url.pathname,
      name: error?.name,
      message: error?.message,
    });
    throw new AppError('GHN did not respond in time or is unavailable', 503, 'GHN_UNAVAILABLE');
  }
  const result = { status: response.status, json, ok: response.ok && json?.code === 200 };
  logRequest(result);
  return result;
}

function gatewayError(result) {
  if ([401, 403].includes(result.status)) return new AppError('GHN denied access', 503, 'GHN_AUTH');
  if (result.status === 429) return new AppError('GHN rate limit reached', 503, 'GHN_RATE_LIMITED');
  if (result.status === 400 && result.json?.code === 400) {
    const reason = [result.json.message_display, result.json.message]
      .find(value => typeof value === 'string' && value.trim());
    const detail = reason?.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 300);
    return new AppError(detail ? `GHN từ chối: ${detail}` : 'GHN từ chối thông tin kiện hàng hoặc tuyến giao.', 422, 'GHN_REJECTED');
  }
  return new AppError('GHN returned an unexpected response', 503, 'GHN_UNAVAILABLE');
}

async function calculateFee(config, body) {
  const result = await request(config, orderPath + 'fee', { body, timeoutMs: 8000 });
  if (!result.ok) throw gatewayError(result);
  const total = result.json.data?.total;
  if (!Number.isSafeInteger(total) || total < 0 || total > 9999999999) throw gatewayError(result);
  return total;
}

async function previewCreate(config, body) {
  const result = await request(config, orderPath + 'preview', { body, timeoutMs: 8000 });
  if (!result.ok) throw gatewayError(result);
  if (result.json.data?.order_code !== '') throw gatewayError(result);
  return result.json.data;
}

async function sendCreate(config, body) {
  const result = await request(config, orderPath + 'create', { body, timeoutMs: 8000 });
  if (!result.ok) throw gatewayError(result);
  const data = result.json.data;
  if (!validOrderCode(data?.order_code)) throw gatewayError(result);
  return data;
}

function validOrderCode(code) {
  return typeof code === 'string' && /^[A-Za-z0-9_-]{1,150}$/.test(code);
}

async function orderInfo(config, { code, reference }) {
  const result = await request(config, orderPath + (code ? 'detail' : 'detail-by-client-code'), {
    query: code ? { order_code: code } : { client_order_code: reference },
  });
  if ((result.status === 400 && result.json?.code === 400
    && typeof result.json.message === 'string'
    && /(?:^|\s-\s)(?:Đơn hàng không tồn tại|Order not found)[.!]?$/iu.test(result.json.message.trim()))
    || (code && result.status === 404 && result.json?.code === 404)) {
    return null;
  }
  if (!result.ok) throw gatewayError(result);
  const order = result.json.data;
  if (!validOrderCode(order?.order_code) || order.shop_id !== config.shopId
    || (code && order.order_code !== code) || (reference && order.client_order_code !== reference)) {
    throw new AppError('GHN returned a different order or shop', 503, 'GHN_ORDER_INFO');
  }
  return order;
}

function catalogue(config, path, provinceId, includeMetadata = false) {
  const key = [config.scope, path, provinceId, includeMetadata].join(':');
  const now = Date.now();
  const cached = catalogueCache.get(key);
  if (cached?.expiresAt > now) return cached.data;
  const data = (async () => {
    const rows = new Map();
    const limit = 200;
    for (let offset = 0; ; offset += limit) {
      const query = { offset, limit, ...(provinceId === undefined ? {} : { province_id: provinceId }) };
      const result = await request(config, '/shiip/public-api/v3/master-data/' + path, { query });
      if (!result.ok) throw gatewayError(result);
      const page = result.json.data;
      if (page === null) break;
      if (!Array.isArray(page) || page.some((row) => !Number.isSafeInteger(row?._id) || rows.has(row._id))) {
        throw gatewayError(result);
      }
      for (const row of page) rows.set(row._id, row);
      if (page.length < limit) break;
    }
    return [...rows.values()]
      .filter((row) => row.status === 1 && typeof row.name === 'string' && row.name.trim())
      .map((row) => includeMetadata
        ? { _id: row._id, name: row.name, status: row.status, parent_id: row.parent_id }
        : { _id: row._id, name: row.name });
  })();
  catalogueCache.set(key, { data, expiresAt: now + catalogueTtl });
  data.catch(() => {
    if (catalogueCache.get(key)?.data === data) catalogueCache.delete(key);
  });
  return data;
}

function listProvinces(config) {
  return catalogue(config, 'province/all');
}

async function getProvince(config, provinceId) {
  const province = (await listProvinces(config)).find((row) => row._id === provinceId);
  if (!province) throw new AppError('Province is not active in the GHN catalogue', 422, 'GHN_PROVINCE');
  return province;
}

async function listWards(config, provinceId) {
  await getProvince(config, provinceId);
  return catalogue(config, 'ward/all-by-province-id', provinceId);
}

function listRawProvinces(config) {
  return catalogue(config, 'province/all', undefined, true);
}

function listRawWards(config, provinceId) {
  return catalogue(config, 'ward/all-by-province-id', provinceId, true);
}

module.exports = {
  getConfig, calculateFee, sendCreate, orderInfo, validOrderCode,
  previewCreate, listProvinces, getProvince, listWards, listRawProvinces, listRawWards,
};
