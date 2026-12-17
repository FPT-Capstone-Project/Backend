const AppError = require('../utils/app-error');
const ghn = require('./ghnClient.service');
const model = require('../models/ghnShipment.model');
const { getGhnSyncLink, applyGhnOrderInfo } = require('../models/shipment.model');
const { resolveFarmPickup, validateNewAddress } = require('./deliveryAddress.service');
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
  assertFields(parcel, ['weight', 'length', 'width', 'height']);
  if (!positiveInt(parcel.weight, 50000) || !['length', 'width', 'height'].every((key) => positiveInt(parcel[key], 200))) {
    throw new AppError('Valid parcel weight and all three dimensions are required', 400);
  }
  return { weight: parcel.weight, length: parcel.length, width: parcel.width, height: parcel.height };
}

async function quoteShipment(id, body = {}) {
  assertFields(body, ['requiredNote']);
  const { requiredNote = 'KHONGCHOXEMHANG' } = body;
  if (!requiredNotes.has(requiredNote)) throw new AppError('Invalid GHN delivery instruction', 400);
  const config = ghn.getConfig();
  const shipment = await model.getQuoteShipment(id);
  const { delivery_address: delivery, parcel: savedParcel } = shipment.shipping_details;
  if (!savedParcel) throw new AppError('Save package dimensions before quoting', 422, 'GHN_PARCEL_REQUIRED');
  const parcel = parcelDimensions(savedParcel);
  if (parcel.weight < Math.ceil(Number(shipment.usable_weight_kg) * 1000)) {
    throw new AppError('Parcel weight cannot be lower than the recorded usable harvest weight', 400);
  }
  if (!shipment.product_name?.trim() || shipment.product_name.length > 512) {
    throw new AppError('The cultivation shipment requires a valid mushroom type name', 422, 'GHN_ITEM_REQUIRED');
  }
  const { pickup, fingerprint } = await resolveFarmPickup(config);
  const [validPickup, validDelivery] = await Promise.all([
    validateNewAddress(config, pickup),
    validateNewAddress(config, delivery),
  ]);
  const serviceType = parcel.weight >= 20000 ? 5 : 2;
  // Package details describe a single physical parcel for this harvest.
  const items = [{ name: shipment.product_name.trim(), quantity: 1, ...(serviceType === 5 ? parcel : {}) }];
  const feeRequest = {
    ...parcel,
    is_new_from_address: true,
    from_ward_id_v2: validPickup.ward_id,
    from_address_v2: validPickup.full_address,
    is_new_to_address: true,
    to_ward_id_v2: validDelivery.ward_id,
    to_address_v2: validDelivery.full_address,
    service_type_id: serviceType,
    insurance_value: 0,
    cod_value: 0,
    ...(serviceType === 5 ? { items } : {}),
  };
  const createRequest = {
    ...parcel,
    items,
    service_type_id: serviceType,
    is_new_from_address: true,
    from_name: validPickup.name,
    from_phone: validPickup.phone,
    from_address: validPickup.full_address,
    from_ward_name: validPickup.ward_name,
    from_province_name: validPickup.province_name,
    is_new_to_address: true,
    to_name: validDelivery.recipient_name,
    to_phone: validDelivery.recipient_phone,
    to_address: validDelivery.full_address,
    to_ward_name: validDelivery.ward_name,
    to_province_name: validDelivery.province_name,
    required_note: requiredNote,
    insurance_value: 0,
  };
  await ghn.previewCreate(config, {
    ...createRequest,
    payment_type_id: 2,
    cod_amount: 0,
  });
  const total = await ghn.calculateFee(config, feeRequest);
  return model.saveQuote(shipment, config.scope, {
    pickup_address: validPickup, delivery_address: validDelivery, parcel, from_config: fingerprint,
    fee_request: feeRequest, body: createRequest,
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
    console.warn('[GHN CREATE FAILURE]', {
      errorCode: error.code,
      replay: reservation.replay,
      attempt: reservation.attempt,
      reference: reservation.reference,
      definitive,
    });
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

async function syncStatus(id, body, actor) {
  if (![1, 2].includes(Number(actor?.role_id))) throw new AppError('Admin or Farm Operator role required', 403);
  assertFields(body ?? {}, []);
  const link = await getGhnSyncLink(id);
  if (!ghn.validOrderCode(link.ghn_order_code)) {
    throw new AppError('Shipment has an invalid GHN order code', 409, 'GHN_NOT_LINKED');
  }
  const config = ghn.getConfig();
  if (link.scope && link.scope !== config.scope) {
    throw new AppError('Shipment belongs to a different GHN environment or shop', 403, 'GHN_SCOPE');
  }

  const order = await ghn.orderInfo(config, { code: link.ghn_order_code, reference: link.ghn_create_reference });
  if (!order) throw new AppError('Linked GHN order was not found', 404, 'GHN_ORDER_NOT_FOUND');
  const occurredAt = parseTime(order.updated_date);
  if (!occurredAt || typeof order.status !== 'string' || !order.status) {
    throw new AppError('GHN returned invalid order status information', 503, 'GHN_ORDER_INFO');
  }
  if (!statuses.has(order.status)) {
    throw new AppError('GHN returned an unsupported order status', 503, 'GHN_UNMAPPED_STATUS');
  }
  return applyGhnOrderInfo(id, link, { orderCode: order.order_code, status: order.status, occurredAt }, actor,
    (shipment, event) => assessStatus(shipment, event, () => order));
}

module.exports = { quoteShipment, approveQuote, createOrder, syncStatus, parcelDimensions };
