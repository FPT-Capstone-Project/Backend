const shipmentModel = require('../models/shipment.model');
const ghnShipment = require('./ghnShipment.service');
const AppError = require('../utils/app-error');
const ghn = require('./ghnClient.service');
const { resolveAddress } = require('./deliveryAddress.service');

const SHIPMENT_STATUSES = ['PENDING', 'SHIPPED', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED', 'RETURNED'];

function parseId(value, fieldName) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) {
    throw new AppError(`${fieldName} must be a positive integer`, 400);
  }
  return id;
}

function parseRequiredText(value, fieldName, maxLength) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppError(`${fieldName} is required`, 400);
  }
  const text = value.trim();
  if (text.length > maxLength) {
    throw new AppError(`${fieldName} must be at most ${maxLength} characters`, 400);
  }
  return text;
}

function parseOptionalText(value, fieldName, maxLength) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new AppError(`${fieldName} must be a string`, 400);
  const text = value.trim();
  if (text.length > maxLength) {
    throw new AppError(`${fieldName} must be at most ${maxLength} characters`, 400);
  }
  return text || null;
}

function parseShippingFee(value) {
  if (value === undefined || value === null || value === '') return 0;
  if ((typeof value !== 'number' && typeof value !== 'string')
    || (typeof value === 'string' && !value.trim())) {
    throw new AppError('shippingFee must be a non-negative number', 400);
  }
  const fee = Number(value);
  if (!Number.isFinite(fee) || fee < 0 || fee > 9999999999.99) {
    throw new AppError('shippingFee must be between 0 and 9999999999.99', 400);
  }
  return fee;
}

function parseOptionalTimestamp(value, fieldName) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (
    typeof value !== 'string'
    || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)
    || !Number.isFinite(new Date(value).getTime())
  ) {
    throw new AppError(`${fieldName} must be a valid ISO date-time with timezone`, 400);
  }
  return new Date(value).toISOString();
}

function normalizeShipment(payload = {}) {
  return {
    orderId: parseId(payload.orderId ?? payload.order_id, 'orderId'),
    address: parseRequiredText(payload.address, 'address', 2000),
    recipientName: parseRequiredText(
      payload.recipientName ?? payload.recipient_name,
      'recipientName',
      150,
    ),
    recipientPhone: parseRequiredText(
      payload.recipientPhone ?? payload.recipient_phone,
      'recipientPhone',
      30,
    ),
    shippingFee: parseShippingFee(payload.shippingFee ?? payload.shipping_fee),
    carrier: parseOptionalText(payload.carrier, 'carrier', 100),
    trackingCode: parseOptionalText(
      payload.trackingCode ?? payload.tracking_code,
      'trackingCode',
      150,
    ),
  };
}

function normalizeShipmentDetails(payload, cultivation) {
  if (cultivation) return ghnShipment.parcelDimensions(payload);

  const hasField = (field, alias) => Object.prototype.hasOwnProperty.call(payload, field)
    || (alias && Object.prototype.hasOwnProperty.call(payload, alias));
  if (!hasField('carrier')) throw new AppError('carrier is required', 400);
  if (!hasField('trackingCode', 'tracking_code')) {
    throw new AppError('trackingCode is required', 400);
  }
  if (!hasField('shippingFee', 'shipping_fee')) {
    throw new AppError('shippingFee is required', 400);
  }
  const hasShippedAt = Object.prototype.hasOwnProperty.call(payload, 'shippedAt')
    || Object.prototype.hasOwnProperty.call(payload, 'shipped_at');
  const shippedAt = Object.prototype.hasOwnProperty.call(payload, 'shippedAt')
    ? payload.shippedAt
    : payload.shipped_at;
  if (!hasShippedAt) {
    throw new AppError('shippedAt is required', 400);
  }
  const hasDeliveredAt = Object.prototype.hasOwnProperty.call(payload, 'deliveredAt')
    || Object.prototype.hasOwnProperty.call(payload, 'delivered_at');
  const deliveredAt = Object.prototype.hasOwnProperty.call(payload, 'deliveredAt')
    ? payload.deliveredAt
    : payload.delivered_at;
  return {
    carrier: parseOptionalText(payload.carrier, 'carrier', 100),
    trackingCode: parseOptionalText(
      payload.trackingCode ?? payload.tracking_code,
      'trackingCode',
      150,
    ),
    shippingFee: parseShippingFee(payload.shippingFee ?? payload.shipping_fee),
    shippedAt: parseOptionalTimestamp(shippedAt, 'shippedAt'),
    deliveredAt: !hasDeliveredAt
      ? undefined
      : parseOptionalTimestamp(deliveredAt, 'deliveredAt'),
  };
}

function parseStatus(value) {
  const status = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!SHIPMENT_STATUSES.includes(status)) {
    throw new AppError(`status must be one of: ${SHIPMENT_STATUSES.join(', ')}`, 400);
  }
  return status;
}

async function listShipments() {
  return shipmentModel.findAllForAdmin();
}

async function listShipmentsForOrder(orderId, actor) {
  return shipmentModel.findAllForOrder(parseId(orderId, 'orderId'), actor);
}

async function createShipment(payload = {}) {
  return shipmentModel.create(normalizeShipment(payload));
}

async function updateShipmentStatus(shipmentId, status, deliveredAt, actor) {
  const parsedStatus = parseStatus(status);
  if (parsedStatus === 'DELIVERED') throw new AppError('Receipt confirmation is required', 403);
  if (deliveredAt !== undefined) throw new AppError('Delivery time is set by receipt confirmation', 400);
  return shipmentModel.updateStatus(parseId(shipmentId, 'shipmentId'), parsedStatus, actor);
}

function updateManualStatus(shipmentId, body, actor) {
  if (![1, 2].includes(Number(actor?.role_id))) throw new AppError('Admin or Farm Operator role required', 403);
  const id = parseId(shipmentId, 'shipmentId');
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some((field) => !['status', 'reason'].includes(field))) {
    throw new AppError('Only status and reason are accepted', 400);
  }
  const { status } = body;
  if (!shipmentModel.manualTrackingStatuses.includes(status)) {
    throw new AppError('status must be one of: PICKED_UP, DELIVERING, DELIVERED', 400);
  }
  const reason = parseRequiredText(body.reason, 'reason', 1000);
  if (reason.includes('\0') || !reason.isWellFormed()) throw new AppError('reason contains invalid characters', 400);
  return shipmentModel.updateManualStatus(id, status, reason, actor);
}

async function confirmReceived(shipmentId, actor, deliveryVerified, verificationNote) {
  return shipmentModel.confirmReceived(parseId(shipmentId, 'shipmentId'), actor, deliveryVerified, verificationNote);
}

async function updateShipmentDetails(shipmentId, payload = {}) {
  return shipmentModel.updateDetails(
    parseId(shipmentId, 'shipmentId'),
    (cultivation) => normalizeShipmentDetails(payload, cultivation),
  );
}

async function updateDeliveryAddress(shipmentId, payload, actor) {
  const id = parseId(shipmentId, 'shipmentId');
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
    || Object.keys(payload).some((field) => !['provinceId', 'wardId', 'addressLine'].includes(field))) {
    throw new AppError('Only provinceId, wardId and addressLine are accepted', 400);
  }
  if (![1, 2, 3].includes(Number(actor?.role_id))) {
    throw new AppError('Admin, Farm Operator or Customer role required', 403);
  }
  const address = await resolveAddress(payload, ghn.getConfig());
  return shipmentModel.updateDeliveryAddress(id, address, actor);
}

module.exports = {
  quoteGhnShipment: (id, body) => ghnShipment.quoteShipment(parseId(id, 'shipmentId'), body),
  approveGhnQuote: (id, body, actor) => ghnShipment.approveQuote(parseId(id, 'shipmentId'), body, actor),
  createGhnOrder: (id, body, actor) => ghnShipment.createOrder(parseId(id, 'shipmentId'), body, actor),
  syncGhnStatus: (id, body, actor) => ghnShipment.syncStatus(parseId(id, 'shipmentId'), body, actor),
  createShipment,
  listShipments,
  listShipmentsForOrder,
  updateShipmentStatus,
  updateManualStatus,
  updateShipmentDetails,
  updateDeliveryAddress,
  confirmReceived,
};
