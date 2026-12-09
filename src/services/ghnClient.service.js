const { createHash } = require('node:crypto');
const env = require('../config/env');
const AppError = require('../utils/app-error');

const gateways = new Set(['online-gateway.ghn.vn', 'dev-online-gateway.ghn.vn']);
const orderPath = '/shiip/public-api/v2/shipping-order/';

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

async function request(config, path, { query, body } = {}) {
  const url = new URL(path, config.baseUrl);
  if (query) url.search = new URLSearchParams(query).toString();
  let response;
  let json;
  try {
    response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { Token: env.ghnToken, ShopId: String(config.shopId), 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
      redirect: 'error',
    });
    json = await response.json().catch(() => null);
  } catch {
    throw new AppError('GHN did not respond in time or is unavailable', 503, 'GHN_UNAVAILABLE');
  }
  return { status: response.status, json, ok: response.ok && json?.code === 200 };
}

function gatewayError(result) {
  if ([401, 403].includes(result.status)) return new AppError('GHN denied access', 503, 'GHN_AUTH');
  if (result.status === 429) return new AppError('GHN rate limit reached', 503, 'GHN_RATE_LIMITED');
  if (result.status === 400 && result.json?.code === 400) {
    return new AppError('GHN rejected the shipment details or route', 422, 'GHN_REJECTED');
  }
  return new AppError('GHN returned an unexpected response', 503, 'GHN_UNAVAILABLE');
}

async function calculateFee(config, body) {
  const result = await request(config, orderPath + 'fee', { body });
  if (!result.ok) throw gatewayError(result);
  const total = result.json.data?.total;
  if (!Number.isSafeInteger(total) || total < 0 || total > 9999999999) throw gatewayError(result);
  return total;
}

async function sendCreate(config, body) {
  const result = await request(config, orderPath + 'create', { body });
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
  if (!code && result.status === 400 && result.json?.code === 400
    && typeof result.json.message === 'string'
    && /(?:^|\s-\s)(?:Đơn hàng không tồn tại|Order not found)[.!]?$/iu.test(result.json.message.trim())) {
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

async function catalogue(config, path, query) {
  const result = await request(config, '/shiip/public-api/' + path, { query });
  if (!result.ok) throw gatewayError(result);
  if (result.json.data === null) return [];
  if (!Array.isArray(result.json.data)) throw gatewayError(result);
  return result.json.data;
}

async function resolveDestination(config, destination, address) {
  const { provinceId, districtId, wardCode, wardId } = destination;
  const newAddress = wardId !== undefined;
  const paging = { offset: 0, limit: 200 };
  const provinceQuery = { ...paging, province_id: provinceId };
  const [provinces, districts, wards] = newAddress
    ? await Promise.all([
      catalogue(config, 'v3/master-data/province/all', paging),
      [],
      catalogue(config, 'v3/master-data/ward/all-by-province-id', provinceQuery),
    ])
    : await Promise.all([
      catalogue(config, 'master-data/province'),
      catalogue(config, 'master-data/district', { province_id: provinceId }),
      catalogue(config, 'master-data/ward', { district_id: districtId }),
    ]);
  const province = provinces.find((row) => newAddress ? row._id === provinceId : row.ProvinceID === provinceId);
  const district = districts.find((row) => row.DistrictID === districtId);
  const ward = wards.find((row) => newAddress ? row._id === wardId : row.WardCode === wardCode);
  const provinceName = newAddress ? province?.name : province?.ProvinceName;
  const wardName = newAddress ? ward?.name : ward?.WardName;
  if (!provinceName || !wardName || (!newAddress && !district?.DistrictName)) {
    throw new AppError('Destination does not match the GHN catalogue', 422, 'GHN_DESTINATION');
  }
  const create = {
    is_new_to_address: newAddress,
    to_province_name: provinceName,
    to_ward_name: wardName,
  };
  if (!newAddress) create.to_district_name = district.DistrictName;
  const fee = newAddress
    ? { is_new_to_address: true, to_ward_id_v2: wardId, to_address_v2: address }
    : { to_district_id: districtId, to_ward_code: wardCode };
  return { create, fee };
}

module.exports = { getConfig, calculateFee, sendCreate, orderInfo, resolveDestination };
