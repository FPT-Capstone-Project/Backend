const pool = require('../config/db');
const AppError = require('../utils/app-error');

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

async function findAllForAdmin() {
  const result = await pool.query(
    `SELECT sh.shipment_id, sh.order_id,
            CONCAT('ORD-', sh.order_id) AS order_code,
            u.user_id AS customer_id, u.full_name AS customer_name,
            sh.address, sh.recipient_name, sh.recipient_phone, sh.shipping_fee,
            sh.carrier, sh.tracking_code, sh.harvest_request_id, sh.status, sh.shipped_at, sh.delivered_at
     FROM shipments sh
     INNER JOIN orders o ON o.order_id = sh.order_id
     INNER JOIN users u ON u.user_id = o.user_id
     ORDER BY sh.shipment_id DESC`,
  );
  return { shipments: result.rows, total: result.rows.length };
}

async function findAllForOrder(orderId, actor) {
  const orderResult = await pool.query(
    'SELECT order_id, user_id FROM orders WHERE order_id = $1',
    [orderId],
  );
  const order = orderResult.rows[0];
  if (!order || (Number(actor.role_id) === 3 && Number(order.user_id) !== Number(actor.user_id))) {
    throw new AppError('Order not found', 404);
  }

  const result = await pool.query(
    `SELECT shipment_id, order_id, address, recipient_name, recipient_phone,
            shipping_fee, carrier, tracking_code, harvest_request_id, status, shipped_at, delivered_at
     FROM shipments
     WHERE order_id = $1
     ORDER BY shipment_id DESC`,
    [orderId],
  );
  return { orderId, shipments: result.rows, total: result.rows.length };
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
    `SELECT shipment_id, status, address FROM shipments
     WHERE order_id = $1 AND status NOT IN ('CANCELLED', 'RETURNED')
     ORDER BY shipment_id FOR UPDATE`,
    [request.order_id],
  );
  const legacy = existing.rows[0];
  if (existing.rows.length > 1 || legacy?.status === 'DELIVERED') {
    throw new AppError('Existing shipments require manual reconciliation', 409);
  }
  const address = request.delivery_address?.trim() || legacy?.address?.trim();
  const phone = validateHarvestRecipient(request);
  if (!address) throw new AppError('Delivery address is required', 400);

  if (legacy) {
    if (legacy.status !== 'PENDING' && legacy.address !== address) {
      throw new AppError('Existing shipment has already shipped to a different address', 409);
    }
    await client.query(
      `UPDATE shipments SET harvest_request_id = $2, address = $3, recipient_phone = $4,
           status = 'PENDING', shipped_at = NULL, delivered_at = NULL
       WHERE shipment_id = $1`,
      [legacy.shipment_id, request.harvest_request_id, address, phone],
    );
    return;
  }

  await client.query(
    `INSERT INTO shipments (order_id, address, recipient_name, recipient_phone, harvest_request_id, status)
     VALUES ($1, $2, $3, $4, $5, 'PENDING')`,
    [request.order_id, address, request.customer_name, phone, request.harvest_request_id],
  );
}

async function changeHarvestShipment(client, request, method, completed, actor) {
  await client.query('SELECT 1 FROM orders WHERE order_id = $1 FOR UPDATE', [request.order_id]);
  const { rows } = await client.query(
    `SELECT shipment_id, status, shipped_at, delivered_at, confirmed_at, delivery_result
     FROM shipments WHERE order_id = $1
       AND (harvest_request_id = $2 OR harvest_request_id IS NULL)
     ORDER BY shipment_id FOR UPDATE`,
    [request.order_id, request.harvest_request_id],
  );
  if (rows.some((shipment) => !['PENDING', 'CANCELLED'].includes(shipment.status)
    || shipment.shipped_at || shipment.delivered_at || shipment.confirmed_at || shipment.delivery_result)) {
    throw new AppError('Fulfillment method cannot change after shipment handoff or delivery outcome', 409);
  }

  if (method === 'PICKUP') {
    for (const shipment of rows.filter((record) => record.status === 'PENDING')) {
      await setStatus(client, shipment.shipment_id, 'CANCELLED', actor, null);
    }
  } else if (completed) {
    await createForHarvest(client, request);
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

async function notifyShipmentStatus(client, shipment, actor) {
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
      `Đơn hàng #${shipment.order_id}: ${labels[shipment.status]}.`,
      actor?.user_id || null,
    ],
  );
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
    if (shipment.cultivation && ['SHIPPED', 'IN_TRANSIT'].includes(status)) {
      throw new AppError('Submit shipping details to dispatch a harvest shipment', 409);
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

async function confirmReceived(shipmentId, actor, deliveryVerified) {
  const roleId = Number(actor?.role_id);
  if (![2, 3].includes(roleId)) throw new AppError('Customer or Farm Operator role required', 403);
  if (roleId === 2 && deliveryVerified !== true) {
    throw new AppError('Farm Operator must manually verify delivery before confirming receipt', 400);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query(
      `SELECT sh.status, hr.harvest_method, h.status AS harvest_status
       FROM shipments sh
       JOIN orders o ON o.order_id = sh.order_id
       LEFT JOIN cultivation_sessions s ON s.order_id = sh.order_id
       LEFT JOIN harvest_requests hr ON hr.harvest_request_id = sh.harvest_request_id
         AND hr.session_id = s.session_id
       LEFT JOIN harvests h ON h.harvest_request_id = hr.harvest_request_id AND h.session_id = s.session_id
       WHERE sh.shipment_id = $1 AND ($2::integer = 2 OR o.user_id = $3)
       FOR UPDATE OF sh`,
      [shipmentId, roleId, actor.user_id],
    );
    const shipment = current.rows[0];
    if (!shipment) throw new AppError('Shipment not found', 404);
    if (shipment.harvest_method !== 'DELIVERY' || shipment.harvest_status !== 'COMPLETED') {
      throw new AppError('Shipment must be linked to a completed delivery harvest', 409);
    }
    if (shipment.status !== 'SHIPPED') {
      throw new AppError('Only shipped harvest shipments can be confirmed', 409);
    }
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

async function updateDetails(shipmentId, normalizeDetails, actor) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const currentResult = await client.query(
      `SELECT sh.status, sh.delivered_at, s.session_id,
              hr.harvest_method
       FROM shipments sh
       LEFT JOIN cultivation_sessions s ON s.order_id = sh.order_id
       LEFT JOIN harvest_requests hr ON hr.session_id = s.session_id
         AND hr.harvest_request_id = sh.harvest_request_id
       WHERE sh.shipment_id = $1
       FOR UPDATE OF sh`,
      [shipmentId],
    );
    const current = currentResult.rows[0];
    if (!current) throw new AppError('Shipment not found', 404);

    const cultivation = current.session_id !== null;
    if (cultivation) {
      if (current.harvest_method !== 'DELIVERY') {
        throw new AppError('Shipment is not linked to a delivery harvest', 409);
      }
      if (current.status !== 'PENDING') {
        throw new AppError('Only pending harvest shipments can be dispatched', 409);
      }
    }

    const details = normalizeDetails(cultivation);
    if (cultivation) {
      const result = await client.query(
        `UPDATE shipments
         SET carrier = $2, tracking_code = COALESCE($3, tracking_code), shipping_fee = $4,
             status = 'SHIPPED', shipped_at = CURRENT_TIMESTAMP, delivered_at = NULL
         WHERE shipment_id = $1 RETURNING *`,
        [shipmentId, details.carrier, details.trackingCode, details.shippingFee],
      );
      const shipment = result.rows[0];
      await notifyShipmentStatus(client, shipment, actor);
      await client.query('COMMIT');
      return shipment;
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

module.exports = {
  create,
  findAllForAdmin,
  findAllForOrder,
  updateStatus,
  updateDetails,
  createForHarvest,
  changeHarvestShipment,
  validateHarvestRecipient,
  confirmReceived,
};
