const { createHash } = require('node:crypto');
const { getConfig, orderInfo } = require('./ghnClient.service');
const { applyGhnWebhook } = require('../models/shipment.model');
const AppError = require('../utils/app-error');

const eventTypes = new Set(['create', 'switch_status', 'update_fee', 'update_payment_type', 'update_weight']);
const statuses = new Set([
  'ready_to_pick', 'picking', 'money_collect_picking', 'picked', 'storing', 'sorting', 'transporting',
  'delivering', 'money_collect_delivering', 'delivered', 'delivery_fail', 'waiting_to_return', 'return',
  'return_transporting', 'return_sorting', 'returning', 'return_fail', 'returned', 'cancel',
  'exception', 'lost', 'damage', 'scrap',
]);
const inTransit = new Set(['storing', 'sorting', 'transporting', 'delivering', 'money_collect_delivering']);

function parseTime(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return null;
  const localSeconds = new Date(match[1] + 'Z');
  if (!Number.isFinite(localSeconds.getTime()) || localSeconds.toISOString().slice(0, 19) !== match[1]) return null;
  const seconds = new Date(match[1] + match[3]);
  if (!Number.isFinite(seconds.getTime())) return null;
  return seconds.toISOString().slice(0, 19) + '.' + (match[2] || '').padEnd(9, '0') + 'Z';
}

function validateCallback(body) {
  const { OrderCode, ClientOrderCode, Type, Status, Time, ShopID } = body || {};
  const occurredAt = parseTime(Time);
  if (typeof OrderCode !== 'string' || !/^[A-Za-z0-9_-]{1,150}$/.test(OrderCode)
    || !Number.isSafeInteger(ShopID) || ShopID <= 0 || !occurredAt
    || (ClientOrderCode !== undefined && (typeof ClientOrderCode !== 'string'
      || ClientOrderCode.length > 50 || /[\x00-\x1f\x7f]/.test(ClientOrderCode)))) {
    throw new AppError('Invalid GHN callback identifiers or timestamp', 400);
  }
  if (!eventTypes.has(Type)) throw new AppError('Unsupported GHN event type', 400);
  if (!statuses.has(Status)) throw new AppError('Invalid GHN order status', 400);

  const details = {};
  if (Type === 'update_fee') {
    if (!Number.isSafeInteger(body.TotalFee) || body.TotalFee < 0) {
      throw new AppError('Invalid GHN TotalFee', 400);
    }
    details.actual_shipping_fee = body.TotalFee;
  }
  if (Type === 'update_payment_type') {
    if (![1, 2].includes(body.PaymentType) || !Number.isSafeInteger(body.CODAmount) || body.CODAmount < 0) {
      throw new AppError('Invalid GHN payment type or COD amount', 400);
    }
    details.payment_type = body.PaymentType;
    details.cod_amount = body.CODAmount;
  }
  if (Type === 'update_weight') {
    for (const key of ['Weight', 'ConvertedWeight', 'Length', 'Width', 'Height']) {
      if (!Number.isSafeInteger(body[key]) || body[key] < 0) {
        throw new AppError('Invalid GHN weight or dimensions', 400);
      }
      details[key] = body[key];
    }
  }
  const key = createHash('sha256').update(JSON.stringify([OrderCode, Type, occurredAt])).digest('hex');
  return { orderCode: OrderCode, reference: ClientOrderCode || null, type: Type, status: Status,
    occurredAt, shopId: ShopID, key, details };
}

async function getOrderInfo(event, config) {
  try {
    const order = await orderInfo(config, { code: event.orderCode });
    if (!statuses.has(order.status) || !parseTime(order.updated_date)) throw new Error();
    return order;
  } catch {
    throw new AppError('GHN Order Info reconciliation failed', 503, 'GHN_ORDER_INFO');
  }
}

async function assessStatus(shipment, event, getOrder) {
  if (event.status === 'delivered') return { reportedDelivery: true };
  if (event.status === 'picked' && shipment.status === 'PENDING') return { status: 'SHIPPED' };
  if (inTransit.has(event.status) && ['PENDING', 'SHIPPED'].includes(shipment.status)) {
    return { status: 'IN_TRANSIT' };
  }
  if (!['cancel', 'returned'].includes(event.status)) return {};

  const order = await getOrder();
  if (order.client_order_code !== shipment.ghn_create_reference) {
    return { outcome: 'reference_mismatch' };
  }
  if (parseTime(order.updated_date) < event.occurredAt) {
    throw new AppError('GHN Order Info is behind the callback', 503, 'GHN_ORDER_INFO');
  }
  if (order.status !== event.status) return { outcome: 'superseded_by_order_info' };
  if (event.status === 'cancel') {
    if (shipment.status === 'PENDING' && !shipment.shipped_at) {
      return { status: 'CANCELLED', orderState: 'CANCELLED' };
    }
    return { outcome: 'cancellation_requires_review' };
  }
  // ponytail: uses GHN's pickup address to identify the Farm; upgrade when Farm location IDs are stored.
  const pickupAddress = typeof order.from_address === 'string' && order.from_address.trim();
  if (pickupAddress && typeof order.return_address === 'string' && order.return_address.trim() === pickupAddress) {
    return { status: 'RETURNED' };
  }
  return { outcome: 'return_destination_requires_review' };
}

async function processGhnWebhook(body) {
  const event = validateCallback(body);
  const config = getConfig();
  if (event.shopId !== config.shopId) throw new AppError('GHN ShopID does not match', 403);

  let orderInfo;
  const getOrder = () => (orderInfo ??= getOrderInfo(event, config));
  const outcome = await applyGhnWebhook(event, {
    scope: config.scope,
    async verifyLink() {
      const order = await getOrder();
      if (parseTime(order.updated_date) < event.occurredAt) {
        throw new AppError('GHN Order Info is behind the callback', 503, 'GHN_ORDER_INFO');
      }
      if (order.client_order_code !== event.reference || order.payment_type_id !== 2 || order.cod_amount !== 0) {
        return null;
      }
      return { created_at: parseTime(order.created_date), source: 'WEBHOOK' };
    },
    assessStatus: (shipment) => assessStatus(shipment, event, getOrder),
  });
  if (!['applied', 'duplicate', 'stale', 'closed_shipment'].includes(outcome)) {
    console.warn('GHN webhook requires reconciliation', { outcome, key: event.key });
  }
}

module.exports = { processGhnWebhook, parseTime, statuses, assessStatus };
