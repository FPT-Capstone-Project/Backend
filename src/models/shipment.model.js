const pool = require('../config/db');
const AppError = require('../utils/app-error');
const { isDeepStrictEqual } = require('node:util');
const { addressFields, resolveFarmPickup } = require('../services/deliveryAddress.service');

const manualTrackingStatuses = ['PICKED_UP', 'DELIVERING', 'DELIVERED'];
const manualGhnRawStatuses = {
  PICKED_UP: 'picked',
  DELIVERING: 'delivering',
  DELIVERED: 'delivered',
};
const manualTrackingLabels = {
  PICKED_UP: 'Đã bàn giao cho đơn vị vận chuyển',
  DELIVERING: 'Đơn hàng đang được giao',
  DELIVERED: 'Đơn hàng đã được xác nhận giao thành công',
};

const resetQuote = `revision = revision + 1, estimated_shipping_fee = NULL, fee_quoted_at = NULL,
  shipping_fee_confirmed_at = NULL, approved_at = NULL, approved_by = NULL, approval_revision = NULL,
  approval_status = CASE WHEN shipping_fee_payment_status IS NOT NULL THEN 'PENDING' END,
  ghn_order_state = CASE WHEN shipping_fee_payment_status IS NOT NULL THEN 'NOT_CREATED' END,
  ghn_create_reference = NULL`;

function hasOpenGhnOrder(shipment) {
  return ['CREATING', 'CREATE_UNKNOWN', 'CREATED', 'CANCELLING', 'CANCEL_UNKNOWN'].includes(shipment.ghn_order_state);
}

async function create(shipmentData) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const orderResult = await client.query(
      'SELECT order_id FROM orders WHERE order_id = $1 FOR UPDATE',
      [shipmentData.orderId],
    );
    if (!orderResult.rows[0]) throw new AppError('Order not found', 404);

    const session = await client.query(
      `SELECT 1 FROM cultivation_sessions s JOIN order_items oi USING (order_item_id)
       WHERE oi.order_id = $1`,
      [shipmentData.orderId],
    );
    if (session.rows.length) {
      throw new AppError('Shipments for cultivation orders are created when a delivery harvest is completed', 409);
    }

    const existingResult = await client.query(
      `SELECT shipment_id
       FROM shipments
       WHERE order_id = $1 AND status IN ('PENDING', 'SHIPPED', 'IN_TRANSIT')
       FOR UPDATE`,
      [shipmentData.orderId],
    );
    if (existingResult.rows[0]) {
      throw new AppError('An active shipment already exists for this order', 409);
    }

    const result = await client.query(
      `INSERT INTO shipments (
         order_id, address, recipient_name, recipient_phone, shipping_fee,
         carrier, tracking_code, status
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING')
       RETURNING *`,
      [
        shipmentData.orderId,
        shipmentData.address,
        shipmentData.recipientName,
        shipmentData.recipientPhone,
        shipmentData.shippingFee,
        shipmentData.carrier,
        shipmentData.trackingCode,
      ],
    );
    await client.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') {
      throw new AppError('An active shipment already exists for this order', 409);
    }
    throw error;
  } finally {
    client.release();
  }
}

const carrierStatusEventTypes = "('GHN_WEBHOOK_CREATE', 'GHN_WEBHOOK_SWITCH_STATUS', 'GHN_ORDER_LINKED', 'GHN_ORDER_INFO_SYNC')";
const hasGhnDeliveryEvidence = `EXISTS (
  SELECT 1 FROM shipment_events e
  WHERE e.shipment_id = sh.shipment_id AND e.ghn_order_code = sh.ghn_order_code
    AND e.occurred_at = sh.ghn_delivery_reported_at
    AND e.event_type IN ${carrierStatusEventTypes}
    AND e.ghn_raw_status = 'delivered' AND e.payload->>'outcome' = 'applied'
)`;

const ghnFeeColumns = `CASE WHEN sh.approval_status = 'APPROVED' AND sh.approval_revision = sh.revision
    THEN sh.estimated_shipping_fee END AS approved_estimated_fee,
  CASE WHEN sh.ghn_order_code IS NOT NULL THEN COALESCE(
    CASE WHEN sh.shipping_details #>> '{ghn_webhook,order_code}' = sh.ghn_order_code
      THEN sh.shipping_details #>> '{ghn_webhook,update_fee,actual_shipping_fee}' END,
    sh.shipping_details #>> '{ghn_create,actual_shipping_fee}'
  ) END AS ghn_actual_fee`;

const manualDeliveryEvidence = `EXISTS (
  SELECT 1 FROM shipment_events e
  WHERE e.shipment_id = sh.shipment_id
    AND e.occurred_at = sh.ghn_delivery_reported_at
    AND e.event_type = 'MANUAL_STATUS_UPDATE'
    AND e.ghn_raw_status IN ('delivered', 'DELIVERED')
    AND e.revision = sh.revision
    AND (e.ghn_order_code = sh.ghn_order_code OR e.ghn_order_code IS NULL)
    AND e.payload->>'outcome' = 'applied'
)`;

const ghnDeliveryEvidence = `(${manualDeliveryEvidence} OR EXISTS (
  SELECT 1 FROM shipment_events e
  WHERE e.shipment_id = sh.shipment_id
    AND e.ghn_order_code = sh.ghn_order_code
    AND e.occurred_at = sh.ghn_delivery_reported_at
    AND e.event_type IN ('GHN_WEBHOOK_CREATE', 'GHN_WEBHOOK_SWITCH_STATUS', 'GHN_ORDER_LINKED', 'GHN_ORDER_INFO_SYNC')
    AND e.ghn_raw_status = 'delivered'
    AND e.payload->>'outcome' = 'applied'
))`;

async function findAllForAdmin() {
  const result = await pool.query(
    `SELECT sh.shipment_id, sh.order_id,
            CONCAT('ORD-', sh.order_id) AS order_code,
            u.user_id AS customer_id, u.full_name AS customer_name,
            sh.address, sh.recipient_name, sh.recipient_phone, sh.shipping_fee, ${ghnFeeColumns},
            sh.carrier, sh.tracking_code, sh.harvest_request_id, sh.status, sh.shipped_at, sh.delivered_at,
            sh.confirmed_by, sh.confirmed_by_role_id, sh.confirmed_at,
            sh.ghn_order_code, sh.ghn_raw_status, sh.ghn_delivery_reported_at,
            jsonb_build_object('confirmed', sh.confirmed_at IS NOT NULL, 'confirmedBy', sh.confirmed_by,
              'confirmedAt', sh.confirmed_at, 'confirmationSource', CASE sh.confirmed_by_role_id
                WHEN 1 THEN 'ADMIN_OVERRIDE' WHEN 2 THEN 'FARM_OPERATOR' WHEN 3 THEN 'CUSTOMER' END) AS "receiptConfirmation",
            jsonb_build_object('eligible', sh.status IN ('PENDING', 'SHIPPED', 'IN_TRANSIT')
              AND sh.confirmed_at IS NULL AND sh.ghn_order_code IS NOT NULL
              AND sh.ghn_order_state = 'CREATED'
              AND sh.ghn_raw_status IN ('delivered', 'DELIVERED') AND sh.ghn_delivery_reported_at IS NOT NULL
              AND ${ghnDeliveryEvidence}
              AND EXISTS (SELECT 1 FROM harvest_requests hr JOIN harvests h USING (harvest_request_id)
                WHERE hr.harvest_request_id = sh.harvest_request_id AND hr.status IS DISTINCT FROM 'CANCELLED'
                  AND hr.harvest_method = 'DELIVERY' AND h.status = 'COMPLETED'),
              'reason', CASE WHEN sh.confirmed_at IS NOT NULL THEN 'ALREADY_CONFIRMED'
                WHEN sh.status IN ('CANCELLED', 'RETURNED') THEN 'SHIPMENT_CLOSED'
                WHEN sh.ghn_order_code IS NULL OR sh.ghn_order_state <> 'CREATED' THEN 'GHN_ORDER_UNVERIFIED'
                WHEN sh.ghn_raw_status NOT IN ('delivered', 'DELIVERED') OR sh.ghn_raw_status IS NULL THEN 'GHN_NOT_DELIVERED'
                WHEN sh.ghn_delivery_reported_at IS NULL OR NOT (${ghnDeliveryEvidence}) THEN 'GHN_DELIVERY_UNVERIFIED'
                WHEN NOT EXISTS (SELECT 1 FROM harvest_requests hr JOIN harvests h USING (harvest_request_id)
                  WHERE hr.harvest_request_id = sh.harvest_request_id AND hr.status IS DISTINCT FROM 'CANCELLED'
                    AND hr.harvest_method = 'DELIVERY' AND h.status = 'COMPLETED') THEN 'HARVEST_NOT_ELIGIBLE'
                ELSE CASE WHEN ${manualDeliveryEvidence} THEN 'MANUALLY_DELIVERED'
                  ELSE 'GHN_DELIVERED' END END,
              'ghnOrderCode', sh.ghn_order_code, 'ghnDeliveryReportedAt', sh.ghn_delivery_reported_at) AS "adminConfirmation"
     FROM shipments sh
     INNER JOIN orders o ON o.order_id = sh.order_id
     INNER JOIN users u ON u.user_id = o.user_id
     ORDER BY sh.shipment_id DESC`,
  );
  return { shipments: result.rows, total: result.rows.length };
}

const orderShipmentColumns = `shipment_id, order_id, address, recipient_name, recipient_phone,
            shipping_fee, ${ghnFeeColumns}, carrier, tracking_code, harvest_request_id, status, shipped_at, delivered_at,
            confirmed_by, confirmed_by_role_id, confirmed_at, ghn_order_code, ghn_order_state, ghn_raw_status,
            ghn_status_at, ghn_delivery_reported_at,
            jsonb_build_object('confirmed', confirmed_at IS NOT NULL, 'confirmedBy', confirmed_by,
              'confirmedAt', confirmed_at, 'confirmationSource', CASE confirmed_by_role_id
                WHEN 1 THEN 'ADMIN_OVERRIDE' WHEN 2 THEN 'FARM_OPERATOR' WHEN 3 THEN 'CUSTOMER' END) AS "receiptConfirmation",
            jsonb_build_object('eligible', status IN ('PENDING', 'SHIPPED', 'IN_TRANSIT')
              AND confirmed_at IS NULL AND ghn_order_code IS NOT NULL
              AND ghn_order_state = 'CREATED'
              AND ghn_raw_status IN ('delivered', 'DELIVERED') AND ghn_delivery_reported_at IS NOT NULL
              AND ${ghnDeliveryEvidence}
              AND EXISTS (SELECT 1 FROM harvest_requests hr JOIN harvests h USING (harvest_request_id)
                WHERE hr.harvest_request_id = sh.harvest_request_id AND hr.status IS DISTINCT FROM 'CANCELLED'
                  AND hr.harvest_method = 'DELIVERY' AND h.status = 'COMPLETED'),
              'reason', CASE WHEN confirmed_at IS NOT NULL THEN 'ALREADY_CONFIRMED'
                WHEN status IN ('CANCELLED', 'RETURNED') THEN 'SHIPMENT_CLOSED'
                WHEN ghn_order_code IS NULL OR ghn_order_state <> 'CREATED' THEN 'GHN_ORDER_UNVERIFIED'
                WHEN ghn_raw_status NOT IN ('delivered', 'DELIVERED') OR ghn_raw_status IS NULL THEN 'GHN_NOT_DELIVERED'
                WHEN ghn_delivery_reported_at IS NULL OR NOT (${ghnDeliveryEvidence}) THEN 'GHN_DELIVERY_UNVERIFIED'
                WHEN NOT EXISTS (SELECT 1 FROM harvest_requests hr JOIN harvests h USING (harvest_request_id)
                  WHERE hr.harvest_request_id = sh.harvest_request_id AND hr.status IS DISTINCT FROM 'CANCELLED'
                    AND hr.harvest_method = 'DELIVERY' AND h.status = 'COMPLETED') THEN 'HARVEST_NOT_ELIGIBLE'
                ELSE CASE WHEN ${manualDeliveryEvidence} THEN 'MANUALLY_DELIVERED'
                  ELSE 'GHN_DELIVERED' END END,
              'ghnOrderCode', ghn_order_code, 'ghnDeliveryReportedAt', ghn_delivery_reported_at) AS "adminConfirmation"`;

function addTrackingDetails(shipment) {
  const { events, status, ghn_order_code, ghn_status_at, ghn_delivery_reported_at } = shipment;
  const latestManual = events.reduce((latest, event) => {
    if (event.eventType !== 'MANUAL_STATUS_UPDATE') return latest;
    return !latest || BigInt(event.eventId) > BigInt(latest.eventId) ? event : latest;
  }, null);
  const manualTracking = latestManual && {
    status: latestManual.newStatus, updatedAt: latestManual.occurredAt, eventId: latestManual.eventId,
    actorUserId: latestManual.actorUserId, actorRoleId: latestManual.actorRoleId, reason: latestManual.reason,
  };
  const closed = ['CANCELLED', 'RETURNED', 'DELIVERED'].includes(status);
  const carrierTime = ghn_order_code ? ghn_status_at : null;
  const deliveryTime = ghn_order_code ? ghn_delivery_reported_at : null;
  const shipmentTracking = closed
    ? { status, source: 'SHIPMENT', updatedAt: shipment.confirmed_at ?? carrierTime }
    : { status: deliveryTime ? 'DELIVERED' : { SHIPPED: 'PICKED_UP', IN_TRANSIT: 'DELIVERING' }[status] ?? status,
      source: carrierTime ? 'GHN' : 'SHIPMENT', updatedAt: deliveryTime ?? carrierTime ?? shipment.shipped_at };
  const manualIsLatest = manualTracking && (!carrierTime || Date.parse(manualTracking.updatedAt) >= Date.parse(carrierTime));
  const latestUpdate = manualIsLatest
    ? { source: 'MANUAL', updatedAt: manualTracking.updatedAt }
    : carrierTime && { source: 'GHN', updatedAt: carrierTime };
  const manualStep = manualTrackingStatuses.indexOf(manualTracking?.status);
  const reportedStep = manualTrackingStatuses.indexOf(shipmentTracking.status);
  const tracking = !closed && manualTracking && (manualStep > reportedStep || (manualStep === reportedStep && manualIsLatest))
    ? { status: manualTracking.status, source: 'MANUAL', updatedAt: manualTracking.updatedAt }
    : shipmentTracking;
  return { ...shipment, manualTracking, tracking: { ...tracking, latestUpdate } };
}

async function findAllForOrder(orderId, actor) {
  const orderResult = await pool.query(
    'SELECT order_id, user_id FROM orders WHERE order_id = $1',
    [orderId],
  );
  const order = orderResult.rows[0];
  const isCustomer = Number(actor.role_id) === 3;
  if (!order || (isCustomer && Number(order.user_id) !== Number(actor.user_id))) {
    throw new AppError('Order not found', 404);
  }

  const result = await pool.query(
    `SELECT ${orderShipmentColumns},
       CASE WHEN NOT $2::boolean THEN sh.shipping_details->'parcel' END AS ghn_parcel,
       CASE WHEN NOT $2::boolean AND sh.shipping_details #>> '{ghn_quote,revision}' = sh.revision::text
         AND sh.estimated_shipping_fee IS NOT NULL THEN jsonb_build_object(
           'shipmentId', sh.shipment_id, 'revision', sh.revision,
           'estimatedShippingFee', sh.estimated_shipping_fee,
           'expiresAt', sh.shipping_details #>> '{ghn_quote,expires_at}',
           'requiredNote', sh.shipping_details #>> '{ghn_quote,body,required_note}',
           'approvalStatus', CASE WHEN sh.approval_revision = sh.revision AND sh.approval_status = 'APPROVED'
             THEN 'APPROVED' ELSE 'PENDING' END) END AS ghn_quote,
       COALESCE((
       SELECT jsonb_agg(jsonb_build_object(
         'eventId', e.event_id::text, 'eventType', e.event_type,
         'previousStatus', e.payload->>'previous_status', 'newStatus', e.payload->>'new_status',
         'ghnOrderCode', e.ghn_order_code, 'ghnRawStatus', e.ghn_raw_status,
         'occurredAt', COALESCE(e.occurred_at, e.received_at),
         'receivedAt', e.received_at, 'source', CASE
           WHEN left(e.event_type, 12) = 'GHN_WEBHOOK_' THEN 'WEBHOOK'
           WHEN e.event_type = 'GHN_ORDER_INFO_SYNC' THEN 'ORDER_INFO'
           WHEN e.event_type = 'MANUAL_STATUS_UPDATE' THEN 'MANUAL'
           WHEN e.event_type IN ('FARM_APPROVED', 'FARM_REJECTED') THEN 'FARM_OPERATOR'
           WHEN e.payload->>'source' IN ('WEBHOOK', 'ORDER_INFO', 'CREATE_RESPONSE',
             'ADMIN_OVERRIDE', 'FARM_OPERATOR', 'CUSTOMER') THEN e.payload->>'source' END,
         'actorUserId', CASE WHEN NOT $2::boolean THEN e.actor_user_id END,
         'outcome', e.payload->>'outcome'
       ) || CASE WHEN e.event_type = 'MANUAL_STATUS_UPDATE' THEN jsonb_build_object(
         'reason', CASE WHEN NOT $2::boolean THEN e.payload->>'reason' END,
         'actorRoleId', CASE WHEN NOT $2::boolean THEN e.payload->'actor_role_id' END
       ) ELSE '{}'::jsonb END ORDER BY COALESCE(e.occurred_at, e.received_at), e.event_id)
       FROM shipment_events e WHERE e.shipment_id = sh.shipment_id
     ), '[]'::jsonb) AS events
     FROM shipments sh
     WHERE order_id = $1
     ORDER BY shipment_id DESC`,
    [orderId, isCustomer],
  );
  return { orderId, shipments: result.rows.map(addTrackingDetails), total: result.rows.length };
}

function validateHarvestRecipient(request) {
  const phone = request.customer_phone?.trim();
  if (!phone || phone.length > 30 || !/^\+?[\d ().-]+$/.test(phone) || phone.replace(/\D/g, '').length < 7) {
    throw new AppError('A valid customer profile phone is required for delivery', 400);
  }
  if (!request.customer_name?.trim()) {
    throw new AppError('Customer profile name is required for delivery', 400);
  }
  return phone;
}

async function createForHarvest(client, request) {
  await client.query('SELECT 1 FROM orders WHERE order_id = $1 FOR UPDATE', [request.order_id]);
  const existing = await client.query(
    `SELECT * FROM shipments
     WHERE order_id = $1 AND status NOT IN ('CANCELLED', 'RETURNED')
     ORDER BY shipment_id FOR UPDATE`,
    [request.order_id],
  );
  const legacy = existing.rows[0];
  if (existing.rows.length > 1 || legacy?.status === 'DELIVERED') {
    throw new AppError('Existing shipments require manual reconciliation', 409);
  }
  const snapshot = request.delivery_address_snapshot;
  const address = snapshot?.fullAddress ?? (request.delivery_address?.trim() || legacy?.address?.trim());
  const phone = snapshot?.recipientPhone ?? validateHarvestRecipient(request);
  const name = snapshot?.recipientName ?? request.customer_name;
  if (!address) throw new AppError('Delivery address is required', 400);

  const addresses = snapshot ? await shipmentAddresses(snapshot) : null;
  if (legacy) {
    if (hasOpenGhnOrder(legacy) || legacy.ghn_order_code) {
      throw new AppError('Resolve the GHN order before changing fulfillment', 409);
    }
    if (legacy.status !== 'PENDING' && legacy.address !== address) {
      throw new AppError('Existing shipment has already shipped to a different address', 409);
    }
    await updateHarvestAddress(client, legacy.shipment_id, request.harvest_request_id, address, phone, name, addresses);
    return;
  }

  await client.query(
    `INSERT INTO shipments (order_id, address, recipient_name, recipient_phone, harvest_request_id, status, shipping_details)
     VALUES ($1, $2, $3, $4, $5, 'PENDING', $6)`,
    [request.order_id, address, name, phone, request.harvest_request_id, addresses],
  );
}

async function shipmentAddresses(snapshot) {
  const { pickup } = await resolveFarmPickup();
  return {
    pickup_address: pickup,
    delivery_address: {
      recipient_name: snapshot.recipientName, recipient_phone: snapshot.recipientPhone,
      ...addressFields(snapshot),
    },
  };
}

async function updateHarvestAddress(client, shipmentId, requestId, address, phone, name, addresses) {
  await client.query(
    `UPDATE shipments SET harvest_request_id = $2, address = $3, recipient_phone = $4, recipient_name = $5,
         status = 'PENDING', shipped_at = NULL, delivered_at = NULL, ${resetQuote},
         shipping_details = (COALESCE(shipping_details, '{}'::jsonb)
           - ARRAY['ghn_quote', 'ghn_create', 'pickup_address', 'delivery_address'])
           || COALESCE($6::jsonb, '{}'::jsonb)
     WHERE shipment_id = $1`,
    [shipmentId, requestId, address, phone, name, addresses],
  );
}

async function changeHarvestShipment(client, request, method, completed, actor) {
  await client.query('SELECT 1 FROM orders WHERE order_id = $1 FOR UPDATE', [request.order_id]);
  const { rows } = await client.query(
    `SELECT *
     FROM shipments WHERE order_id = $1
       AND (harvest_request_id = $2 OR harvest_request_id IS NULL)
     ORDER BY shipment_id FOR UPDATE`,
    [request.order_id, request.harvest_request_id],
  );
  if (rows.some((shipment) => !['PENDING', 'CANCELLED'].includes(shipment.status)
    || shipment.shipped_at || shipment.delivered_at || shipment.confirmed_at || shipment.delivery_result
    || hasOpenGhnOrder(shipment))) {
    throw new AppError('Fulfillment method cannot change after shipment handoff or delivery outcome', 409);
  }

  if (method === 'PICKUP') {
    for (const shipment of rows.filter((record) => record.status === 'PENDING')) {
      await setStatus(client, shipment.shipment_id, 'CANCELLED', actor, null);
    }
  } else if (completed) {
    await createForHarvest(client, request);
  } else {
    const snapshot = request.delivery_address_snapshot;
    for (const shipment of rows.filter((record) => record.status === 'PENDING' && record.harvest_request_id === request.harvest_request_id)) {
      if (shipment.ghn_order_code) throw new AppError('Resolve the GHN order before changing delivery address', 409);
      await updateHarvestAddress(client, shipment.shipment_id, request.harvest_request_id,
        snapshot.fullAddress, snapshot.recipientPhone, snapshot.recipientName, await shipmentAddresses(snapshot));
    }
  }
}

async function setStatus(
  client, shipmentId, status, actor,
  deliveryResult = { DELIVERED: 'SUCCESSFUL', CANCELLED: 'FAILED' }[status] ?? null,
) {
  const result = await client.query(
    `UPDATE shipments
     SET status = $2::varchar(30),
         delivery_result = $5,
         confirmed_by = CASE WHEN $2::text = 'DELIVERED' THEN $3 ELSE confirmed_by END,
         confirmed_by_role_id = CASE WHEN $2::text = 'DELIVERED' THEN $4 ELSE confirmed_by_role_id END,
         confirmed_at = CASE WHEN $2::text = 'DELIVERED' THEN CURRENT_TIMESTAMP ELSE confirmed_at END,
         shipped_at = CASE
           WHEN $2::text = 'PENDING' THEN NULL
           WHEN $2::text IN ('SHIPPED', 'IN_TRANSIT') THEN COALESCE(shipped_at, CURRENT_TIMESTAMP)
           ELSE shipped_at
         END,
         delivered_at = CASE
           WHEN $2::text = 'DELIVERED' THEN CURRENT_TIMESTAMP
           WHEN $2::text = 'RETURNED' THEN delivered_at
           ELSE NULL
         END
     WHERE shipment_id = $1::integer
     RETURNING *`,
    [shipmentId, status, actor?.user_id ?? null, actor?.role_id ?? null, deliveryResult],
  );
  const shipment = result.rows[0];
  await notifyShipmentStatus(client, shipment, actor);
  return shipment;
}

async function notifyShipmentStatus(client, shipment, actor, label) {
  const labels = {
    PENDING: 'Chờ giao hàng',
    SHIPPED: 'Đã bàn giao cho đơn vị vận chuyển',
    IN_TRANSIT: 'Đang vận chuyển',
    DELIVERED: 'Đã giao hàng thành công',
    CANCELLED: 'Đã hủy giao hàng',
    RETURNED: 'Đã hoàn hàng',
  };
  await client.query(
    `INSERT INTO notifications (
       user_id, notification_type, title, message, created_by,
       reference_type, reference_id
     )
     SELECT o.user_id, 'SHIPMENT_UPDATE', 'Cập nhật trạng thái giao hàng',
            $2::text, $3::integer, 'ORDER', o.order_id
     FROM orders o
     WHERE o.order_id = $1::integer`,
    [
      shipment.order_id,
      `Đơn hàng #${shipment.order_id}: ${label ?? labels[shipment.status]}.`,
      actor?.user_id || null,
    ],
  );
}

function updateManualStatus(shipmentId, status, reason, actor) {
  return withGhnTransaction(async (client) => {
    const { rows: [shipment] } = await client.query(
      `SELECT shipment_id, order_id, status, revision, confirmed_at, ghn_order_state,
              ghn_order_code, ghn_create_reference
       FROM shipments WHERE shipment_id = $1 FOR UPDATE`, [shipmentId],
    );
    if (!shipment) throw new AppError('Shipment not found', 404);
    if (['CANCELLED', 'RETURNED'].includes(shipment.status) || shipment.ghn_order_state === 'CANCELLED') {
      throw new AppError('Shipment is already closed', 409);
    }

    const trackingColumns = `event_id::text AS "eventId", actor_user_id AS "actorUserId",
      ghn_order_code AS "ghnOrderCode", ghn_raw_status AS "ghnRawStatus",
      occurred_at AS "updatedAt", occurred_at AS "occurredAt",
      payload->>'new_status' AS status, payload->>'reason' AS reason,
      payload->'actor_role_id' AS "actorRoleId"`;
    const { rows: [last] } = await client.query(
      `SELECT ${trackingColumns} FROM shipment_events
       WHERE shipment_id = $1 AND event_type = 'MANUAL_STATUS_UPDATE'
       ORDER BY event_id DESC LIMIT 1`, [shipmentId],
    );
    if (last?.status === status) {
      const eventKey = `shipment:manual-status:${shipmentId}:${status}`;
      const updated = await applyManualShipmentStatus(client, shipment, status, eventKey);
      if (updated) await notifyShipmentStatus(client, updated, actor, manualTrackingLabels[status]);
      return { shipmentId, changed: false, manualTracking: last };
    }
    if (shipment.confirmed_at || shipment.status === 'DELIVERED') throw new AppError('Shipment is already closed', 409);
    const previousStep = manualTrackingStatuses.indexOf(last?.status);
    if (manualTrackingStatuses[previousStep + 1] !== status) {
      throw new AppError('Invalid manual shipment status transition', 409, 'MANUAL_STATUS_TRANSITION');
    }

    const eventKey = `shipment:manual-status:${shipmentId}:${status}`;
    const { rows: [manualTracking] } = await client.query(
      `INSERT INTO shipment_events (shipment_id, revision, actor_user_id, event_type, event_key,
          ghn_order_code, ghn_create_reference, ghn_raw_status, occurred_at, received_at, processed_at, payload)
       VALUES ($1, $2, $3, 'MANUAL_STATUS_UPDATE', $4, $5, $6, $7,
          statement_timestamp(), statement_timestamp(), statement_timestamp(), $8::jsonb)
       RETURNING ${trackingColumns}`,
      [shipmentId, shipment.revision, actor.user_id, eventKey,
         shipment.ghn_order_code, shipment.ghn_create_reference, manualGhnRawStatuses[status], {
           source: 'MANUAL', previous_status: last?.status ?? null, new_status: status, reason,
           actor_role_id: Number(actor.role_id), outcome: 'applied',
         }],
    );
    const updated = await applyManualShipmentStatus(client, shipment, status, eventKey);
    await notifyShipmentStatus(client, updated || shipment, actor, manualTrackingLabels[status]);
    return { shipmentId, changed: true, manualTracking };
  });
}

async function applyManualShipmentStatus(client, shipment, trackingStatus, eventKey) {
  const nextStatus = { PICKED_UP: 'SHIPPED', DELIVERING: 'IN_TRANSIT' }[trackingStatus];
  const statusRank = { PENDING: 0, SHIPPED: 1, IN_TRANSIT: 2 };
  const status = nextStatus && statusRank[nextStatus] > (statusRank[shipment.status] ?? -1)
    ? nextStatus
    : shipment.status;

  const { rows: [updated] } = await client.query(
    `UPDATE shipments
     SET status = $2, ghn_raw_status = $3,
         ghn_status_at = (SELECT occurred_at FROM shipment_events WHERE event_key = $6),
         shipped_at = CASE WHEN $4::boolean
           THEN COALESCE(shipped_at, (SELECT occurred_at FROM shipment_events WHERE event_key = $6))
           ELSE shipped_at END,
         ghn_delivery_reported_at = CASE WHEN $5::boolean
           THEN (SELECT occurred_at FROM shipment_events WHERE event_key = $6)
           ELSE ghn_delivery_reported_at END
     WHERE shipment_id = $1
     RETURNING shipment_id, order_id, status`,
    [shipment.shipment_id, status, manualGhnRawStatuses[trackingStatus], status !== shipment.status,
      trackingStatus === 'DELIVERED', eventKey],
  );
  return status !== shipment.status ? updated : null;
}

async function updateStatus(shipmentId, status, actor) {
  if (status === 'DELIVERED') throw new AppError('Receipt confirmation is required', 403);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query(
      `SELECT sh.*, EXISTS (SELECT 1 FROM cultivation_sessions s
         JOIN order_items oi USING (order_item_id) WHERE oi.order_id = sh.order_id) AS cultivation
       FROM shipments sh WHERE shipment_id = $1 FOR UPDATE OF sh`,
      [shipmentId],
    );
    const shipment = current.rows[0];
    if (!shipment) throw new AppError('Shipment not found', 404);
    if (shipment.status !== status && hasOpenGhnOrder(shipment)) {
      throw new AppError('GHN manages the status of this shipment', 409);
    }
    if (shipment.cultivation && ['SHIPPED', 'IN_TRANSIT'].includes(status)) {
      throw new AppError('GHN manages dispatch for harvest shipments', 409);
    }
    if (shipment.status === status) {
      await client.query('COMMIT');
      const { cultivation, ...data } = shipment;
      return data;
    }
    if (shipment.cultivation) {
      const terminal = ['DELIVERED', 'CANCELLED', 'RETURNED'].includes(shipment.status);
      if (terminal && !(shipment.status === 'DELIVERED' && status === 'RETURNED')) {
        throw new AppError('Shipment is already closed', 409);
      }
      if (status === 'PENDING') throw new AppError('Shipment cannot be reset to pending', 409);
    }
    const result = await setStatus(client, shipmentId, status, actor);
    if (result.status === 'CANCELLED' && result.delivery_result === 'FAILED' && result.harvest_request_id) {
      await client.query(
        `UPDATE harvests h SET status = 'CANCELLED'
         FROM harvest_requests hr JOIN cultivation_sessions s USING (session_id)
         WHERE hr.harvest_request_id = $1 AND s.order_id = $2 AND hr.harvest_method = 'DELIVERY'
           AND h.harvest_request_id = hr.harvest_request_id AND h.session_id = s.session_id
           AND h.status = 'COMPLETED'`,
        [result.harvest_request_id, result.order_id],
      );
    }
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function confirmReceived(shipmentId, actor, deliveryVerified, verificationNote) {
  const roleId = Number(actor?.role_id);
  if (![1, 2, 3].includes(roleId)) throw new AppError('Admin, Customer or Farm Operator role required', 403);
  if (roleId === 2 && deliveryVerified !== true) {
    throw new AppError('Farm Operator must manually verify delivery before confirming receipt', 400);
  }
  if (roleId === 1 && (typeof verificationNote !== 'string'
    || verificationNote.trim().length < 10 || verificationNote.trim().length > 1000)) {
    throw new AppError('Admin verificationNote must be between 10 and 1000 characters', 400);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query(
      `SELECT sh.*, hr.harvest_method, hr.status AS harvest_request_status, h.status AS harvest_status
       FROM shipments sh
       JOIN orders o ON o.order_id = sh.order_id
       LEFT JOIN cultivation_sessions s ON s.order_id = sh.order_id
       LEFT JOIN harvest_requests hr ON hr.harvest_request_id = sh.harvest_request_id
         AND hr.session_id = s.session_id
       LEFT JOIN harvests h ON h.harvest_request_id = hr.harvest_request_id AND h.session_id = s.session_id
       WHERE sh.shipment_id = $1 AND ($2::integer IN (1, 2) OR o.user_id = $3)
       FOR UPDATE OF sh`,
      [shipmentId, roleId, actor.user_id],
    );
    const shipment = current.rows[0];
    if (!shipment) throw new AppError('Shipment not found', 404);
    if (shipment.confirmed_at || ['CANCELLED', 'RETURNED', 'DELIVERED'].includes(shipment.status)) {
      throw new AppError('Shipment receipt has already been confirmed or shipment is closed', 409);
    }
    if (shipment.harvest_method !== 'DELIVERY' || shipment.harvest_request_status === 'CANCELLED'
      || shipment.harvest_status !== 'COMPLETED') {
      throw new AppError('Shipment must be linked to a completed delivery harvest', 409);
    }
    if (shipment.ghn_order_code) {
      const eligible = ['PENDING', 'SHIPPED', 'IN_TRANSIT'].includes(shipment.status)
        && shipment.ghn_order_state === 'CREATED'
        && ['delivered', 'DELIVERED'].includes(shipment.ghn_raw_status)
        && shipment.ghn_delivery_reported_at;
      const evidence = eligible && await client.query(
        `SELECT 1 FROM shipments sh WHERE sh.shipment_id = $1 AND ${ghnDeliveryEvidence}`,
        [shipmentId],
      );
      if (!evidence || !evidence.rows.length) throw new AppError('GHN delivery must be reported before confirming receipt', 409);
    } else if (!['SHIPPED', 'IN_TRANSIT'].includes(shipment.status) || hasOpenGhnOrder(shipment)) {
      throw new AppError('Only shipped harvest shipments can be confirmed', 409);
    }
    if (roleId === 1 && (!shipment.ghn_order_code || !['delivered', 'DELIVERED'].includes(shipment.ghn_raw_status)
      || !shipment.ghn_delivery_reported_at)) {
      throw new AppError('Admin confirmation requires the current linked GHN order to be delivered', 409);
    }
    await client.query(
      `INSERT INTO shipment_events (shipment_id, revision, actor_user_id, event_type, event_key,
         ghn_order_code, ghn_raw_status, occurred_at, processed_at, payload)
       VALUES ($1, $2, $3, 'RECEIPT_CONFIRMED', $4, $5, $6, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, $7::jsonb)`,
      [shipmentId, shipment.revision ?? 1, actor.user_id, 'receipt-confirmed:' + shipmentId,
        shipment.ghn_order_code ?? null, shipment.ghn_raw_status ?? null,
        { source: roleId === 1 ? 'ADMIN_OVERRIDE' : roleId === 2 ? 'FARM_OPERATOR' : 'CUSTOMER',
          previous_status: shipment.status, new_status: 'DELIVERED', outcome: 'applied',
          verification_note: roleId === 1 ? verificationNote.trim() : null }],
    );
    const result = await setStatus(client, shipmentId, 'DELIVERED', actor);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function updateDetails(shipmentId, normalizeDetails) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const currentResult = await client.query(
      `SELECT sh.*, s.session_id, hr.harvest_method, hr.status AS request_status,
              h.status AS harvest_status, h.harvested_by, h.usable_weight_kg
       FROM shipments sh
       LEFT JOIN cultivation_sessions s ON s.order_id = sh.order_id
       LEFT JOIN harvest_requests hr ON hr.session_id = s.session_id
         AND hr.harvest_request_id = sh.harvest_request_id
       LEFT JOIN harvests h ON h.session_id = s.session_id AND h.harvest_request_id = hr.harvest_request_id
       WHERE sh.shipment_id = $1
       FOR UPDATE OF sh`,
      [shipmentId],
    );
    const current = currentResult.rows[0];
    if (!current) throw new AppError('Shipment not found', 404);
    if (hasOpenGhnOrder(current)) throw new AppError('Resolve the GHN order before changing shipping details', 409);

    const cultivation = current.session_id !== null;
    if (cultivation) {
      if (current.harvest_method !== 'DELIVERY' || current.request_status !== 'COMPLETED'
        || current.harvest_status !== 'COMPLETED' || !current.harvested_by || !(Number(current.usable_weight_kg) > 0)
        || current.status !== 'PENDING' || current.ghn_order_code) {
        throw new AppError('Parcel details require a pending shipment for a completed delivery harvest', 409);
      }
    }

    const details = normalizeDetails(cultivation);
    if (cultivation) {
      if (details.weight < Math.ceil(Number(current.usable_weight_kg) * 1000)) {
        throw new AppError('Parcel weight cannot be lower than the recorded usable harvest weight', 400);
      }
      let shipment = current;
      if (!isDeepStrictEqual(details, current.shipping_details?.parcel)) {
        const result = await client.query(
          `UPDATE shipments SET ${resetQuote},
             shipping_details = jsonb_set(COALESCE(shipping_details, '{}'::jsonb)
               - ARRAY['ghn_quote', 'ghn_create'], '{parcel}', $2::jsonb)
           WHERE shipment_id = $1 RETURNING *`,
          [shipmentId, details],
        );
        shipment = result.rows[0];
      }
      await client.query('COMMIT');
      const { session_id, harvest_method, request_status, harvest_status, harvested_by, usable_weight_kg, ...data } = shipment;
      return data;
    }

    const shippedAt = details.shippedAt;
    const deliveredAt = details.deliveredAt === undefined
      ? current.delivered_at
      : details.deliveredAt;
    if (
      ['SHIPPED', 'IN_TRANSIT', 'DELIVERED', 'RETURNED'].includes(current.status)
      && !shippedAt
    ) {
      throw new AppError('Handoff time is required for this shipment status', 400);
    }
    if (current.status === 'DELIVERED' && !deliveredAt) {
      throw new AppError('Delivery time is required for delivered shipments', 400);
    }
    if (
      shippedAt
      && deliveredAt
      && new Date(deliveredAt).getTime() < new Date(shippedAt).getTime()
    ) {
      throw new AppError('Delivery time cannot be earlier than handoff time', 400);
    }
    if (
      details.deliveredAt !== undefined
      && !['DELIVERED', 'RETURNED'].includes(current.status)
    ) {
      throw new AppError('Delivery time can only be updated after delivery', 409);
    }

    const result = await client.query(
      `UPDATE shipments
       SET carrier = $2,
           tracking_code = $3,
           shipping_fee = $4,
           shipped_at = $5,
           delivered_at = $6
       WHERE shipment_id = $1::integer
       RETURNING *`,
      [
        shipmentId,
        details.carrier,
        details.trackingCode,
        details.shippingFee,
        shippedAt,
        deliveredAt,
      ],
    );
    await client.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function claimGhnEvent(client, event, shipment, eventType, eventKey) {
  const { rows } = await client.query(
    `INSERT INTO shipment_events (
       shipment_id, revision, event_type, event_key, ghn_order_code, ghn_create_reference,
       ghn_raw_status, occurred_at, processed_at, payload
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP, '{}'::jsonb)
     ON CONFLICT (event_key) DO UPDATE
     SET shipment_id = EXCLUDED.shipment_id, revision = EXCLUDED.revision,
         ghn_create_reference = EXCLUDED.ghn_create_reference, ghn_raw_status = EXCLUDED.ghn_raw_status,
         processed_at = EXCLUDED.processed_at
     WHERE shipment_events.shipment_id IS NULL AND EXCLUDED.shipment_id IS NOT NULL
     RETURNING event_id`,
    [shipment?.shipment_id ?? null, shipment?.revision ?? null, eventType, eventKey,
      event.orderCode, shipment?.ghn_create_reference ?? null, event.status, event.occurredAt],
  );
  return rows[0]?.event_id;
}

async function linkGhnOrder(client, shipment, event, creation = {}) {
  const eventId = await claimGhnEvent(client, event, shipment, 'GHN_ORDER_LINKED', 'ghn:linked:' + event.orderCode);
  if (!eventId) throw new AppError('GHN order is already linked', 409, 'GHN_LINK_CONFLICT');
  await client.query(
    `UPDATE shipments SET ghn_order_code = $2::text, ghn_order_state = 'CREATED', carrier = 'GHN', tracking_code = $2::text,
       shipping_details = jsonb_set(COALESCE(shipping_details, '{}'::jsonb), '{ghn_create}',
         COALESCE(shipping_details->'ghn_create', '{}'::jsonb) || $3::jsonb)
     WHERE shipment_id = $1`,
    [shipment.shipment_id, event.orderCode, { ...creation, linked_at: new Date().toISOString() }],
  );
  return eventId;
}

async function applyGhnStatus(client, shipment, event, update) {
  if (['reference_mismatch', 'superseded_by_order_info'].includes(update.outcome)) return;
  const { rows: [updated] } = await client.query(
    `UPDATE shipments SET
       ghn_raw_status = $2, ghn_status_at = $3,
       ghn_delivery_reported_at = CASE WHEN $4::boolean
         THEN $3::timestamptz ELSE ghn_delivery_reported_at END,
       status = COALESCE($5, status),
       ghn_order_state = COALESCE($6, ghn_order_state),
       shipping_details = jsonb_set(COALESCE(shipping_details, '{}'::jsonb), '{ghn_webhook_status}', $7::jsonb),
       shipped_at = CASE WHEN $5 IN ('SHIPPED', 'IN_TRANSIT')
         THEN COALESCE(shipped_at, $3::timestamptz) ELSE shipped_at END
     WHERE shipment_id = $1 RETURNING shipment_id, order_id, status`,
    [shipment.shipment_id, event.status, event.occurredAt, !!update.reportedDelivery,
      update.status ?? null, update.orderState ?? null,
      { order_code: event.orderCode, occurred_at: event.occurredAt }],
  );
  if (updated.status !== shipment.status) await notifyShipmentStatus(client, updated);
}

function isStaleGhnStatus(shipment, event) {
  const statusEvent = shipment.shipping_details?.ghn_webhook_status;
  // PostgreSQL rounds to microseconds. Keep the original precision for status ordering per order.
  return statusEvent
    ? statusEvent.order_code === event.orderCode && statusEvent.occurred_at >= event.occurredAt
    : shipment.stale_status;
}

async function getGhnSyncLink(id) {
  const { rows: [shipment] } = await pool.query(
    `SELECT revision, ghn_order_code, ghn_create_reference, ghn_order_state,
            shipping_details #>> '{ghn_create,scope}' AS scope
     FROM shipments WHERE shipment_id = $1`, [id],
  );
  if (!shipment) throw new AppError('Shipment not found', 404);
  if (!shipment.ghn_order_code && !shipment.ghn_order_state) {
    throw new AppError('Shipment is not linked to GHN', 409, 'GHN_NOT_LINKED');
  }
  if (!shipment.ghn_order_code) throw new AppError('Shipment has no GHN order code', 409, 'GHN_ORDER_CODE_REQUIRED');
  if (!shipment.ghn_create_reference || !['CREATED', 'CANCELLING', 'CANCEL_UNKNOWN', 'CANCELLED'].includes(shipment.ghn_order_state)) {
    throw new AppError('Shipment is not linked to GHN', 409, 'GHN_NOT_LINKED');
  }
  return shipment;
}

function applyGhnOrderInfo(id, link, event, actor, assessStatus) {
  return withGhnTransaction(async (client) => {
    const { rows: [shipment] } = await client.query(
      `SELECT sh.*, ghn_status_at >= $2::timestamptz AS stale_status,
              ${hasGhnDeliveryEvidence} AS verified_delivery,
              EXISTS (SELECT 1 FROM shipment_events e WHERE e.shipment_id = sh.shipment_id
                AND e.ghn_order_code = sh.ghn_order_code AND e.event_type IN ${carrierStatusEventTypes}
                AND e.payload->>'outcome' = 'applied' AND e.occurred_at >= $2::timestamptz
                AND e.ghn_raw_status <> 'delivered') AS conflicting_status
       FROM shipments sh WHERE shipment_id = $1 FOR UPDATE`, [id, event.occurredAt],
    );
    if (!shipment) throw new AppError('Shipment not found', 404);
    if (shipment.revision !== link.revision || shipment.ghn_order_code !== event.orderCode
      || shipment.ghn_create_reference !== link.ghn_create_reference
      || (shipment.shipping_details?.ghn_create?.scope ?? null) !== link.scope) {
      throw new AppError('Shipment changed during GHN synchronization', 409, 'GHN_LINK_CONFLICT');
    }

    const stale = isStaleGhnStatus(shipment, event);
    const repairDelivery = stale && shipment.ghn_order_state === 'CREATED'
      && shipment.ghn_raw_status === 'delivered' && event.status === 'delivered'
      && !shipment.verified_delivery && !shipment.conflicting_status
      && ['PENDING', 'SHIPPED', 'IN_TRANSIT'].includes(shipment.status);
    let outcome = 'applied';
    let update;
    if (['DELIVERED', 'CANCELLED', 'RETURNED'].includes(shipment.status) || shipment.ghn_order_state === 'CANCELLED') {
      outcome = 'closed_shipment';
    } else if (stale && !repairDelivery) {
      outcome = 'stale';
    } else {
      update = await assessStatus(shipment, event);
      outcome = update.outcome || outcome;
    }

    const keyParts = ['ghn:sync', id, shipment.revision, event.orderCode, event.occurredAt, event.status];
    if (repairDelivery) keyParts.push('verify-delivery');
    const key = keyParts.join(':');
    const audit = await client.query(
      `INSERT INTO shipment_events (shipment_id, revision, actor_user_id, event_type, event_key,
         ghn_order_code, ghn_raw_status, occurred_at, processed_at, payload)
       VALUES ($1, $2, $3, 'GHN_ORDER_INFO_SYNC', $4, $5, $6, $7, CURRENT_TIMESTAMP, $8::jsonb)
       ON CONFLICT (event_key) DO NOTHING RETURNING event_id, received_at`,
      [id, shipment.revision, actor.user_id, key, event.orderCode, event.status, event.occurredAt,
        { outcome, previous_status: shipment.status, new_status: update?.status ?? shipment.status }],
    );
    let auditEvent = audit.rows[0];
    if (!auditEvent) {
      outcome = 'duplicate';
      ({ rows: [auditEvent] } = await client.query(
        'SELECT event_id, received_at FROM shipment_events WHERE event_key = $1', [key],
      ));
    } else if (repairDelivery && update?.reportedDelivery) {
      await client.query('UPDATE shipments SET ghn_delivery_reported_at = $2 WHERE shipment_id = $1', [id, event.occurredAt]);
    } else if (update) {
      await applyGhnStatus(client, shipment, event, update);
    }
    const { rows: [current] } = await client.query(
      `SELECT ${orderShipmentColumns} FROM shipments sh WHERE shipment_id = $1`, [id],
    );
    return { shipment: current, synchronization: { outcome, eventId: auditEvent.event_id,
      ghnStatus: event.status, ghnStatusAt: event.occurredAt, synchronizedAt: auditEvent.received_at } };
  });
}

async function processLockedGhnEvent(client, event, { scope, verifyLink, assessStatus }) {
  const columns = `shipment_id, order_id, revision, approval_status, approval_revision, status, shipped_at,
    ghn_order_code, ghn_order_state, ghn_create_reference, shipping_details,
    ghn_status_at >= $2::timestamptz AS stale_status`;
  let { rows: [shipment] } = await client.query(
    `SELECT ${columns} FROM shipments WHERE ghn_order_code = $1 FOR UPDATE`,
    [event.orderCode, event.occurredAt],
  );
  const { rows: [previousLink] } = !shipment && event.reference
    ? await client.query(
      `SELECT shipment_id FROM shipment_events
       WHERE event_type = 'GHN_ORDER_LINKED' AND ghn_order_code = $1`,
      [event.orderCode],
    )
    : { rows: [] };

  let link = false;
  if (!shipment && !previousLink && event.reference) {
    ({ rows: [shipment] } = await client.query(
      `SELECT ${columns} FROM shipments WHERE ghn_create_reference = $1 FOR UPDATE`,
      [event.reference, event.occurredAt],
    ));
    link = !!shipment && !shipment.ghn_order_code && shipment.status === 'PENDING'
      && ['CREATING', 'CREATE_UNKNOWN'].includes(shipment.ghn_order_state)
      && (event.type === 'create' || !!shipment.shipping_details?.ghn_create?.scope)
      && shipment.approval_status === 'APPROVED' && shipment.approval_revision === shipment.revision;
    if (shipment && !link && shipment.ghn_order_code !== event.orderCode) shipment = null;
  }

  const shipmentScope = shipment?.shipping_details?.ghn_create?.scope;
  if (shipmentScope && shipmentScope !== scope) {
    throw new AppError('GHN callback belongs to a different environment or shop', 403);
  }
  const eventId = await claimGhnEvent(
    client, event, shipment, 'GHN_WEBHOOK_' + event.type.toUpperCase(), 'ghn:webhook:' + event.key,
  );
  if (!eventId) return 'duplicate';

  let outcome = 'applied';
  let creation;
  let statuses;
  if (!shipment) outcome = 'unmatched_order';
  else if (event.reference && event.reference !== shipment.ghn_create_reference) outcome = 'reference_mismatch';
  else if (['CANCELLED', 'RETURNED'].includes(shipment.status)
    || shipment.ghn_order_state === 'CANCELLED') outcome = 'closed_shipment';
  else if (link) {
    creation = await verifyLink(shipment);
    if (!creation) outcome = 'create_reconciliation_mismatch';
  }

  if (outcome === 'applied' && link) {
    await linkGhnOrder(client, shipment, event, creation);
  }

  if (outcome === 'applied' && ['create', 'switch_status'].includes(event.type)) {
    if (shipment.status === 'DELIVERED') {
      outcome = 'closed_shipment';
    } else if (isStaleGhnStatus(shipment, event)) {
      outcome = 'stale';
    } else {
      const update = await assessStatus(shipment, event);
      outcome = update.outcome || outcome;
      await applyGhnStatus(client, shipment, event, update);
      statuses = { previous_status: shipment.status, new_status: update.status ?? shipment.status };
    }
  }

  if (outcome === 'applied' && Object.keys(event.details).length) {
    const previous = shipment.shipping_details?.ghn_webhook;
    const snapshot = previous?.order_code === event.orderCode ? previous : { order_code: event.orderCode };
    if (snapshot[event.type]?.occurred_at >= event.occurredAt) {
      outcome = 'stale';
    } else {
      snapshot[event.type] = { ...event.details, occurred_at: event.occurredAt };
      await client.query(
        `UPDATE shipments
         SET shipping_details = jsonb_set(COALESCE(shipping_details, '{}'::jsonb), '{ghn_webhook}', $2::jsonb)
         WHERE shipment_id = $1`,
        [shipment.shipment_id, snapshot],
      );
    }
  }

  await client.query('UPDATE shipment_events SET payload = $2::jsonb WHERE event_id = $1',
    [eventId, { ...event.details, ...statuses, outcome }]);
  return outcome;
}

async function updateDeliveryAddress(shipmentId, address, actor) {
  return withGhnTransaction(async (client) => {
    const { rows: [shipment] } = await client.query(
      `SELECT sh.*, o.user_id AS customer_user_id,
              hr.harvest_method, hr.status AS request_status
       FROM shipments sh
       JOIN orders o ON o.order_id = sh.order_id
       LEFT JOIN harvest_requests hr ON hr.harvest_request_id = sh.harvest_request_id
       WHERE sh.shipment_id = $1
       FOR UPDATE OF sh`,
      [shipmentId],
    );
    if (!shipment) throw new AppError('Shipment not found', 404);
    if (Number(actor.role_id) === 3 && Number(shipment.customer_user_id) !== Number(actor.user_id)) {
      throw new AppError('Customer can only update the address of their own shipment', 403);
    }
    if (shipment.status !== 'PENDING' || shipment.confirmed_at
      || hasOpenGhnOrder(shipment) || shipment.ghn_order_code) {
      throw new AppError('Resolve the GHN order before changing the delivery address', 409);
    }
    if (shipment.harvest_method !== 'DELIVERY' || shipment.request_status !== 'COMPLETED'
      || !shipment.harvest_request_id) {
      throw new AppError('Only completed delivery shipments can use this address update', 409);
    }

    const shipmentAddress = {
      province_id: address.provinceId,
      province_name: address.provinceName,
      ward_id: address.wardId,
      ward_name: address.wardName,
      address_line: address.addressLine,
      full_address: address.fullAddress,
      recipient_name: shipment.recipient_name,
      recipient_phone: shipment.recipient_phone,
    };
    const harvestSnapshot = {
      provinceId: address.provinceId,
      provinceName: address.provinceName,
      wardId: address.wardId,
      wardName: address.wardName,
      addressLine: address.addressLine,
      fullAddress: address.fullAddress,
      addressSource: 'ALTERNATE',
      recipientName: shipment.recipient_name,
      recipientPhone: shipment.recipient_phone,
    };

    await client.query(
      `UPDATE harvest_requests
       SET delivery_address = $2,
           delivery_address_snapshot = $3::jsonb
       WHERE harvest_request_id = $1`,
      [shipment.harvest_request_id, address.fullAddress, JSON.stringify(harvestSnapshot)],
    );

    const { rows: [updated] } = await client.query(
      `UPDATE shipments SET
         address = $2,
         revision = revision + 1,
         estimated_shipping_fee = NULL,
         fee_quoted_at = NULL,
         shipping_fee_confirmed_at = NULL,
         approval_status = 'PENDING',
         approved_at = NULL,
         approved_by = NULL,
         approval_revision = NULL,
         shipping_fee_payment_status = 'UNVERIFIED',
         ghn_order_state = 'NOT_CREATED',
         ghn_order_code = NULL,
         ghn_create_reference = NULL,
         ghn_raw_status = NULL,
         ghn_status_at = NULL,
         ghn_delivery_reported_at = NULL,
         shipping_details = (COALESCE(shipping_details, '{}'::jsonb)
           - ARRAY['ghn_quote', 'ghn_create', 'delivery_address'])
           || jsonb_build_object('delivery_address', $3::jsonb)
       WHERE shipment_id = $1
       RETURNING shipment_id, order_id, address, recipient_name, recipient_phone,
                 revision, approval_status, ghn_order_state`,
      [shipmentId, address.fullAddress, JSON.stringify(shipmentAddress)],
    );
    return updated;
  });
}

async function withGhnTransaction(operation) {
  const client = await pool.connect();
  let discardClient = false;
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '2s'");
    await client.query("SET LOCAL statement_timeout = '3s'");
    const outcome = await operation(client);
    await client.query('COMMIT');
    return outcome;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      discardClient = true;
    }
    throw error;
  } finally {
    client.release(discardClient);
  }
}

function applyGhnWebhook(event, reconciliation) {
  return withGhnTransaction((client) => processLockedGhnEvent(client, event, reconciliation));
}

module.exports = {
  applyGhnWebhook,
  getGhnSyncLink,
  applyGhnOrderInfo,
  applyGhnStatus,
  linkGhnOrder,
  withGhnTransaction,
  hasOpenGhnOrder,
  create,
  findAllForAdmin,
  findAllForOrder,
  manualTrackingStatuses,
  updateManualStatus,
  updateStatus,
  updateDetails,
  updateDeliveryAddress,
  createForHarvest,
  changeHarvestShipment,
  validateHarvestRecipient,
  confirmReceived,
};
