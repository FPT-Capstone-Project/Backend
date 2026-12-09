const AppError = require('../utils/app-error');
const ghn = require('./ghnClient.service');
const model = require('../models/ghnShipment.model');
const { parseTime, statuses, assessStatus } = require('./ghnWebhook.service');

const requiredNotes = new Set(['KHONGCHOXEMHANG', 'CHOXEMHANGKHONGTHU', 'CHOTHUHANG']);

function assertFields(object, fields) {
  if (!object || typeof object !== 'object' || Array.isArray(object)
    || Object.keys(object).some((key) => !fields.includes(key))) {
    throw new AppError('Unexpected or invalid GHN request fields', 400);
  }
}

function positiveInt(value, max = 2147483647) {
  return Number.isSafeInteger(value) && value > 0 && value <= max;
}

function parcelDimensions(parcel) {
  if (!positiveInt(parcel.weight, 50000) || !['length', 'width', 'height'].every((key) => positiveInt(parcel[key], 200))) {
    throw new AppError('Valid parcel weight and all three dimensions are required', 400);
  }
  return { weight: parcel.weight, length: parcel.length, width: parcel.width, height: parcel.height };
}

function normalizeQuote(body) {
  assertFields(body, ['destination', 'weight', 'length', 'width', 'height', 'items', 'requiredNote', 'serviceTypeId']);
  const { destination, items, requiredNote, serviceTypeId } = body;
  assertFields(destination, ['provinceId', 'districtId', 'wardCode', 'wardId']);
  const { provinceId, districtId, wardCode, wardId } = destination;
  const validWard = wardId === undefined
    ? positiveInt(districtId) && typeof wardCode === 'string' && /^[A-Za-z0-9]{1,20}$/.test(wardCode)
    : positiveInt(wardId) && districtId === undefined && wardCode === undefined;
  if (!positiveInt(provinceId) || !validWard) throw new AppError('Valid GHN destination IDs are required', 400);

  const parcel = parcelDimensions(body);
  if (![2, 5].includes(serviceTypeId) || (parcel.weight >= 20000 && serviceTypeId === 2)
    || !requiredNotes.has(requiredNote) || !Array.isArray(items) || !items.length) {
    throw new AppError('GHN service, delivery instruction and parcel items are required', 400);
  }
  const parcels = items.map((item) => {
    assertFields(item, ['name', 'quantity', 'weight', 'length', 'width', 'height']);
    if (typeof item.name !== 'string' || !item.name.trim() || item.name.length > 512 || !positiveInt(item.quantity)) {
      throw new AppError('Each parcel item requires a name and positive quantity', 400);
    }
    const hasDimensions = ['weight', 'length', 'width', 'height'].some((key) => item[key] !== undefined);
    const dimensions = serviceTypeId === 5 || hasDimensions ? parcelDimensions(item) : {};
    return { name: item.name.trim(), quantity: item.quantity, ...dimensions };
  });
  if (serviceTypeId === 5 && parcels.reduce((sum, item) => sum + item.weight * item.quantity, 0) !== parcel.weight) {
    throw new AppError('Total parcel weight must match the item weights for service type 5', 400);
  }

  return { destination, parcel: { ...parcel, service_type_id: serviceTypeId, items: parcels }, requiredNote };
}

async function quoteShipment(id, body) {
  const { destination, parcel, requiredNote } = normalizeQuote(body);
  const config = ghn.getConfig();
  const shipment = await model.getQuoteShipment(id);
  if (parcel.weight < Math.ceil(Number(shipment.usable_weight_kg) * 1000)) {
    throw new AppError('Parcel weight cannot be lower than the recorded usable harvest weight', 400);
  }
  const destinationFields = await ghn.resolveDestination(config, destination, shipment.address);
  const total = await ghn.calculateFee(config, { ...parcel, ...destinationFields.fee });
  return model.saveQuote(shipment, config.scope, {
    ...parcel,
    ...destinationFields.create,
    to_name: shipment.recipient_name,
    to_phone: shipment.recipient_phone.replace(/[ ().-]/g, ''),
    to_address: shipment.address,
    required_note: requiredNote,
  }, total);
}

function approveQuote(id, body, actor) {
  assertFields(body, ['revision']);
  if (!positiveInt(body.revision)) throw new AppError('A positive quote revision is required', 400);
  if (Number(actor?.role_id) !== 2) throw new AppError('Farm Operator role required', 403);
  return model.approveQuote(id, body.revision, ghn.getConfig().scope, actor);
}

function finishVerifiedOrder(id, scope, reference, order, creation) {
  const occurredAt = parseTime(order.updated_date);
  if (order.client_order_code !== reference || !occurredAt || !statuses.has(order.status)
    || order.payment_type_id !== 2 || order.cod_amount !== 0) {
    throw new AppError('GHN order could not be verified against this shipment attempt', 503, 'GHN_ORDER_INFO');
  }
  return model.finishCreate(id, scope, reference, {
    orderCode: order.order_code, status: order.status, occurredAt,
  }, { ...creation, created_at: parseTime(order.created_date) },
  (shipment, event) => assessStatus(shipment, event, () => order));
}

function resultFor(id, state, reason) {
  return { shipmentId: id, state: state.state, ghnOrderCode: state.orderCode ?? null,
    ghnStatus: state.status ?? null, ...(reason ? { retryReason: reason } : {}) };
}

async function createOrder(id, body, actor) {
  assertFields(body ?? {}, []);
  const config = ghn.getConfig();
  let reservation = await model.reserveCreate(id, config.scope, actor);
  if (reservation.action === 'lookup') {
    const found = await ghn.orderInfo(config, { reference: reservation.reference });
    if (found) {
      const linked = await finishVerifiedOrder(id, config.scope, reservation.reference, found, { source: 'ORDER_INFO' });
      return { status: 200, data: resultFor(id, linked) };
    }
    reservation = await model.reserveCreate(id, config.scope, actor, reservation.attempt);
  }
  if (reservation.action === 'linked') return { status: 200, data: resultFor(id, reservation) };
  if (reservation.action === 'pending') return { status: 202, data: resultFor(id, reservation) };

  let order;
  try {
    order = await ghn.sendCreate(config, {
      ...reservation.body,
      client_order_code: reservation.reference,
      payment_type_id: 2,
      cod_amount: 0,
    });
  } catch (error) {
    const definitive = !reservation.replay && ['GHN_REJECTED', 'GHN_AUTH'].includes(error.code);
    const outcome = await model.finishFailure(id, config.scope, reservation, actor, error, definitive);
    if (outcome.action === 'linked') return { status: 200, data: resultFor(id, outcome) };
    if (['GHN_REJECTED', 'GHN_AUTH'].includes(error.code)) throw error;
    return { status: 202, data: resultFor(id, outcome, error.code) };
  }

  // Create Order returns the code and fee. A callback can supply the status if Order Info is delayed.
  const creation = { source: 'CREATE_RESPONSE', response_received_at: new Date().toISOString() };
  if (Number.isSafeInteger(order.total_fee) && order.total_fee >= 0) creation.actual_shipping_fee = order.total_fee;
  let details;
  try {
    details = await ghn.orderInfo(config, { code: order.order_code });
  } catch (error) {
    if (error.code === 'GHN_ORDER_INFO') throw error;
  }
  const linked = details
    ? await finishVerifiedOrder(id, config.scope, reservation.reference, details, creation)
    : await model.finishCreate(id, config.scope, reservation.reference, {
      orderCode: order.order_code, status: null, occurredAt: creation.response_received_at,
    }, creation);
  return { status: 200, data: resultFor(id, linked) };
}

module.exports = { quoteShipment, approveQuote, createOrder };
