const { publishOrderUpdate } = require('../socket');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const AppError = require('../utils/app-error');
const { withGhnTransaction, linkGhnOrder, applyGhnStatus, hasOpenGhnOrder } = require('./shipment.model');
const { getFarmConfig, isAddressId } = require('../services/deliveryAddress.service');

const quoteLifetimeMs = 24 * 60 * 60 * 1000;
const createLeaseMs = 15 * 1000;

async function lockShipment(client, id) {
  const { rows: [shipment] } = await client.query(
    `SELECT sh.*, o.user_id AS customer_id, o.status AS order_status, s.status AS session_status,
            hr.status AS request_status, hr.harvest_method, h.status AS harvest_status,
            h.harvested_by, h.usable_weight_kg, mt.name AS product_name,
            EXISTS (SELECT 1 FROM shipments old WHERE old.order_id = sh.order_id
              AND old.shipment_id <> sh.shipment_id AND old.ghn_order_state IN
                ('CREATING', 'CREATE_UNKNOWN', 'CREATED', 'CANCELLING', 'CANCEL_UNKNOWN')
              AND old.status <> 'RETURNED') AS other_ghn_order
     FROM shipments sh JOIN orders o ON o.order_id = sh.order_id
     LEFT JOIN cultivation_sessions s ON s.order_id = sh.order_id
     LEFT JOIN mushroom_types mt ON mt.mushroom_type_id = s.mushroom_type_id
     LEFT JOIN harvest_requests hr ON hr.harvest_request_id = sh.harvest_request_id AND hr.session_id = s.session_id
     LEFT JOIN harvests h ON h.session_id = s.session_id AND h.harvest_request_id = hr.harvest_request_id
     WHERE sh.shipment_id = $1 FOR UPDATE OF sh`,
    [id],
  );
  if (!shipment) throw new AppError('Shipment not found', 404);
  return shipment;
}

function assertEligible(shipment) {
  if (shipment.status !== 'PENDING' || shipment.order_status === 'CANCELLED'
    || shipment.session_status !== 'COMPLETED' || shipment.request_status !== 'COMPLETED'
    || shipment.harvest_method !== 'DELIVERY' || shipment.harvest_status !== 'COMPLETED'
    || !shipment.harvested_by || !(Number(shipment.usable_weight_kg) > 0) || shipment.other_ghn_order) {
    throw new AppError('Shipment requires a completed delivery harvest and no unresolved GHN order', 409, 'GHN_INELIGIBLE');
  }
  if (!shipment.recipient_name?.trim() || !shipment.address?.trim() || shipment.address.length > 1024
    || !/^\+?\d{7,15}$/.test(shipment.recipient_phone?.replace(/[ ().-]/g, ''))) {
    throw new AppError('Shipment recipient and address are incomplete', 422, 'GHN_RECIPIENT');
  }
  const delivery = shipment.shipping_details?.delivery_address;
  if (!delivery || !isAddressId(delivery.province_id) || !isAddressId(delivery.ward_id)
    || !delivery.ward_name || !delivery.province_name || !delivery.address_line
    || delivery.full_address !== shipment.address || delivery.recipient_name !== shipment.recipient_name
    || delivery.recipient_phone !== shipment.recipient_phone) {
    throw new AppError('This shipment requires a normalized customer delivery address before quoting',
      422, 'GHN_ADDRESS_SNAPSHOT_REQUIRED');
  }
}

function assertConfigScope(saved, scope) {
  if (saved?.scope && saved.scope !== scope) {
    throw new AppError('Shipment belongs to a different GHN environment or shop', 409, 'GHN_SCOPE');
  }
}

function assertQuote(shipment, revision, scope, approved) {
  assertEligible(shipment);
  const quote = shipment.shipping_details?.ghn_quote;
  if (!quote || !shipment.fee_quoted_at || shipment.estimated_shipping_fee == null
    || shipment.revision !== revision || quote.revision !== revision || quote.scope !== scope
    || !(Date.parse(quote.expires_at) > Date.now()) || quote.harvest_request_id !== shipment.harvest_request_id
    || quote.usable_weight_kg !== String(shipment.usable_weight_kg)
    || quote.body?.is_new_from_address !== true || quote.body?.is_new_to_address !== true
    || quote.from_config !== getFarmConfig().fingerprint
    || !isDeepStrictEqual(quote.pickup_address, shipment.shipping_details.pickup_address)
    || !isDeepStrictEqual(quote.delivery_address, shipment.shipping_details.delivery_address)
    || !isDeepStrictEqual(quote.parcel, shipment.shipping_details.parcel)
    || (approved && (shipment.approval_status !== 'APPROVED' || shipment.approval_revision !== revision))) {
    throw new AppError('A current GHN quote and Farm approval are required', 409, 'GHN_QUOTE_STALE');
  }
  return quote;
}

async function getQuoteShipment(id) {
  return withGhnTransaction(async (client) => {
    const shipment = await lockShipment(client, id);
    assertEligible(shipment);
    if (hasOpenGhnOrder(shipment)) throw new AppError('Resolve the current GHN order before quoting again', 409);
    return shipment;
  });
}

async function saveQuote(expected, scope, details, total) {
  return withGhnTransaction(async (client) => {
    const shipment = await lockShipment(client, expected.shipment_id);
    assertEligible(shipment);
    if (hasOpenGhnOrder(shipment) || shipment.revision !== expected.revision
      || shipment.address !== expected.address || shipment.recipient_name !== expected.recipient_name
      || shipment.recipient_phone !== expected.recipient_phone || shipment.harvest_request_id !== expected.harvest_request_id
      || shipment.usable_weight_kg !== expected.usable_weight_kg || shipment.product_name !== expected.product_name
      || details.from_config !== getFarmConfig().fingerprint
      || !isDeepStrictEqual(details.delivery_address, shipment.shipping_details.delivery_address)
      || !isDeepStrictEqual(details.parcel, shipment.shipping_details.parcel)) {
      throw new AppError('Shipment changed while GHN calculated the quote', 409, 'GHN_QUOTE_STALE');
    }
    const revision = shipment.revision + 1;
    const expiresAt = new Date(Date.now() + quoteLifetimeMs).toISOString();
    const quote = {
      ...details, revision, scope, expires_at: expiresAt, harvest_request_id: shipment.harvest_request_id,
      usable_weight_kg: String(shipment.usable_weight_kg),
    };
    await client.query(
      `UPDATE shipments SET revision = $2, estimated_shipping_fee = $3, fee_quoted_at = CURRENT_TIMESTAMP,
         shipping_fee_confirmed_at = NULL, approval_status = 'PENDING', approved_at = NULL, approved_by = NULL,
         approval_revision = NULL, ghn_order_state = 'NOT_CREATED', ghn_create_reference = NULL,
         shipping_fee_payment_status = COALESCE(shipping_fee_payment_status, 'UNVERIFIED'),
         shipping_details = (shipping_details - 'ghn_create')
           || jsonb_build_object('ghn_quote', $4::jsonb, 'pickup_address', $5::jsonb)
       WHERE shipment_id = $1`,
      [shipment.shipment_id, revision, total, quote, details.pickup_address],
    );
    return { shipmentId: shipment.shipment_id, revision, estimatedShippingFee: total, expiresAt, approvalStatus: 'PENDING' };
  });
}

async function approveQuote(id, revision, scope, actor) {
  let changedOrder;
  const approved = await withGhnTransaction(async (client) => {
    const shipment = await lockShipment(client, id);
    const quote = assertQuote(shipment, revision, scope, false);
    if (hasOpenGhnOrder(shipment)) throw new AppError('An order already uses this quote', 409);
    if (shipment.approval_status !== 'APPROVED') {
      changedOrder = shipment;
      await client.query(
        `UPDATE shipments SET approval_status = 'APPROVED', approved_at = CURRENT_TIMESTAMP, approved_by = $2,
           approval_revision = revision, shipping_fee_confirmed_at = CURRENT_TIMESTAMP WHERE shipment_id = $1`,
        [id, actor.user_id],
      );
      await client.query(
        `INSERT INTO shipment_events (shipment_id, revision, actor_user_id, event_type, event_key,
           occurred_at, processed_at, payload)
         VALUES ($1, $2, $3, 'FARM_APPROVED', $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, '{}'::jsonb)`,
        [id, revision, actor.user_id, 'ghn:approved:' + id + ':' + revision],
      );
    }
    return { shipmentId: id, revision, approvalStatus: 'APPROVED',
      estimatedShippingFee: Number(shipment.estimated_shipping_fee), expiresAt: quote.expires_at };
  });
  if (changedOrder) publishOrderUpdate(changedOrder.customer_id, changedOrder.order_id);
  return approved;
}

async function recordAttempt(client, shipment, actor, kind, attempt, reference, payload = {}) {
  await client.query(
    `INSERT INTO shipment_events (shipment_id, revision, actor_user_id, event_type, event_key, ghn_create_reference,
       occurred_at, processed_at, payload)
     VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, $7::jsonb)`,
    [shipment.shipment_id, shipment.revision, actor.user_id, kind, 'ghn:attempt:' + attempt + ':' + kind, reference, payload],
  );
}

function existingOrder(shipment, scope) {
  assertConfigScope(shipment.shipping_details?.ghn_create, scope);
  if (shipment.ghn_order_state === 'CREATED' && shipment.ghn_order_code) {
    return { action: 'linked', state: 'CREATED', orderCode: shipment.ghn_order_code, status: shipment.ghn_raw_status };
  }
  return null;
}

async function reserveCreate(id, scope, actor, previousAttempt) {
  return withGhnTransaction(async (client) => {
    const shipment = await lockShipment(client, id);
    const linked = existingOrder(shipment, scope);
    if (linked) return linked;

    const reference = shipment.ghn_create_reference;
    const previous = shipment.shipping_details?.ghn_create;
    const resume = ['CREATING', 'CREATE_UNKNOWN', 'CREATE_FAILED'].includes(shipment.ghn_order_state);
    if (resume && previousAttempt === undefined) {
      return { action: 'lookup', reference, attempt: previous?.attempt ?? null };
    }
    if (resume && (previousAttempt !== (previous?.attempt ?? null)
      || (shipment.ghn_order_state === 'CREATING' && Date.parse(previous?.lease_until) > Date.now()))) {
      return { action: 'pending', state: shipment.ghn_order_state };
    }
    if (!resume && (previousAttempt !== undefined || shipment.ghn_order_code)) {
      throw new AppError('The previous GHN order must be resolved', 409);
    }
    const quote = assertQuote(shipment, shipment.revision, scope, true);
    const attempt = randomUUID();
    const orderReference = reference || 'sm-' + randomUUID();
    const creation = { attempt, scope, lease_until: new Date(Date.now() + createLeaseMs).toISOString() };
    await client.query(
      `UPDATE shipments SET ghn_order_state = 'CREATING', ghn_create_reference = $2,
         shipping_details = jsonb_set(shipping_details, '{ghn_create}', $3::jsonb) WHERE shipment_id = $1`,
      [id, orderReference, creation],
    );
    await recordAttempt(client, shipment, actor, 'GHN_CREATE_REQUESTED', attempt, orderReference);
    return { action: 'send', attempt, reference: orderReference, body: quote.body, replay: resume };
  });
}

async function finishFailure(id, scope, reservation, actor, error, definitive) {
  return withGhnTransaction(async (client) => {
    const shipment = await lockShipment(client, id);
    const linked = existingOrder(shipment, scope);
    if (linked) return linked;
    if (shipment.ghn_create_reference !== reservation.reference || shipment.ghn_order_state !== 'CREATING'
      || shipment.shipping_details?.ghn_create?.attempt !== reservation.attempt) {
      return { action: 'pending', state: shipment.ghn_order_state };
    }
    const state = definitive ? 'CREATE_FAILED' : 'CREATE_UNKNOWN';
    await client.query('UPDATE shipments SET ghn_order_state = $2 WHERE shipment_id = $1', [id, state]);
    await recordAttempt(client, shipment, actor, 'GHN_' + state, reservation.attempt,
      reservation.reference, { error: error.code || 'GHN_UNAVAILABLE' });
    return { action: 'pending', state };
  });
}

async function finishCreate(id, scope, reference, event, creation, assessStatus) {
  return withGhnTransaction(async (client) => {
    const shipment = await lockShipment(client, id);
    assertConfigScope(shipment.shipping_details?.ghn_create, scope);
    if (shipment.ghn_create_reference !== reference
      || (shipment.ghn_order_code && shipment.ghn_order_code !== event.orderCode)) {
      throw new AppError('GHN response conflicts with the current shipment', 409, 'GHN_LINK_CONFLICT');
    }
    if (shipment.ghn_order_code) {
      if (creation.source === 'CREATE_RESPONSE') {
        const { source, ...responseDetails } = creation;
        await client.query(
          `UPDATE shipments SET shipping_details = jsonb_set(shipping_details, '{ghn_create}',
             COALESCE(shipping_details->'ghn_create', '{}'::jsonb) || $2::jsonb) WHERE shipment_id = $1`,
          [id, responseDetails],
        );
      }
      return { action: 'linked', state: shipment.ghn_order_state, orderCode: shipment.ghn_order_code,
        status: shipment.ghn_raw_status };
    }
    if (!['CREATING', 'CREATE_UNKNOWN', 'CREATE_FAILED'].includes(shipment.ghn_order_state)) {
      throw new AppError('GHN create attempt is no longer active', 409, 'GHN_LINK_CONFLICT');
    }
    const eventId = await linkGhnOrder(client, shipment, event, creation);
    const update = assessStatus && await assessStatus(shipment, event);
    if (update) {
      await applyGhnStatus(client, shipment, event, update);
      await client.query('UPDATE shipment_events SET payload = $2::jsonb WHERE event_id = $1',
        [eventId, { outcome: update.outcome || 'applied', source: creation.source }]);
    }
    return { action: 'linked', state: update?.orderState || 'CREATED', orderCode: event.orderCode, status: event.status };
  });
}

module.exports = { getQuoteShipment, saveQuote, approveQuote, reserveCreate, finishFailure, finishCreate };
