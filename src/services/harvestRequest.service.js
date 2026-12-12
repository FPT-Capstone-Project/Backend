const harvestRequestModel = require('../models/harvestRequest.model');
const AppError = require('../utils/app-error');

const HARVEST_METHODS = ['PICKUP', 'DELIVERY'];

function parseId(value, fieldName) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new AppError(`${fieldName} must be a positive integer`, 400);
  }
  return parsed;
}

function parseMethod(value) {
  const method = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!HARVEST_METHODS.includes(method)) {
    throw new AppError(`harvestMethod must be one of: ${HARVEST_METHODS.join(', ')}`, 400);
  }
  return method;
}

function parseScheduledAt(value, method) {
  if (value === undefined || value === null || value === '') {
    if (method === 'PICKUP') throw new AppError('scheduledAt is required for PICKUP', 400);
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new AppError('scheduledAt must be a valid date-time', 400);
  }
  // Interpret an offset-free pickup time in Vietnam local time.
  const localPickup = method === 'PICKUP' && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value);
  const scheduledAt = localPickup ? value.replace(' ', 'T') + '+07:00' : value;
  if (Number.isNaN(Date.parse(scheduledAt))) {
    throw new AppError('scheduledAt must be a valid date-time', 400);
  }
  return scheduledAt;
}

function parseNote(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new AppError('customerNote must be a string', 400);
  const note = value.trim();
  if (note.length > 2000) throw new AppError('customerNote must be at most 2000 characters', 400);
  return note || undefined;
}

function normalize(payload = {}, pickupReceived = false) {
  const harvestMethod = parseMethod(payload.harvestMethod ?? payload.harvest_method);
  const alternate = payload.alternateDeliveryAddress;
  if (alternate !== undefined && (harvestMethod !== 'DELIVERY' || !alternate || typeof alternate !== 'object'
    || Array.isArray(alternate) || Object.keys(alternate).some((key) =>
      !['provinceId', 'wardId', 'addressLine', 'recipientPhone'].includes(key))
    || (Object.hasOwn(alternate, 'recipientPhone') && typeof alternate.recipientPhone !== 'string'))) {
    throw new AppError('Invalid alternateDeliveryAddress', 400);
  }
  if (Object.hasOwn(payload, 'recipientName') || Object.hasOwn(payload, 'recipient_name')
    || (harvestMethod === 'DELIVERY' && (payload.deliveryAddress != null || payload.delivery_address != null))) {
    throw new AppError('Use the profile or alternateDeliveryAddress for delivery. Recipient name comes from the profile', 400);
  }
  return {
    harvestMethod,
    alternateDeliveryAddress: alternate,
    scheduledAt: parseScheduledAt(payload.scheduledAt ?? payload.scheduled_at, pickupReceived ? undefined : harvestMethod),
    customerNote: parseNote(payload.customerNote ?? payload.customer_note),
  };
}

async function createHarvestRequest(payload = {}, actor) {
  return harvestRequestModel.create(
    parseId(payload.sessionId ?? payload.session_id, 'sessionId'),
    normalize(payload),
    actor,
  );
}

async function updateHarvestRequest(harvestRequestId, payload = {}, actor) {
  const data = normalize(payload, payload.pickupReceived === true);
  if (payload.pickupReceived !== undefined) {
    if (payload.pickupReceived !== true || data.harvestMethod !== 'PICKUP') {
      throw new AppError('pickupReceived must be true and requires PICKUP', 400);
    }
    data.pickupReceived = true;
  }
  return harvestRequestModel.update(parseId(harvestRequestId, 'harvestRequestId'), data, actor);
}

module.exports = {
  listHarvestRequests: harvestRequestModel.findAllForAdmin,
  createHarvestRequest,
  updateHarvestRequest,
  cancelHarvestRequest: (id, actor) => harvestRequestModel.cancel(parseId(id, 'harvestRequestId'), actor),
};
