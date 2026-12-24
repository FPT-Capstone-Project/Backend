const pool = require('../config/db');
const { changeHarvestShipment } = require('./shipment.model');
const AppError = require('../utils/app-error');
const { getConfiguredProgressPercentForStage } = require('../utils/cultivation-progress-percent');
const { resolveDeliverySnapshot } = require('../services/deliveryAddress.service');

function isStaff(actor) {
  return [1, 2].includes(Number(actor?.role_id));
}

function assertCustomerOrStaff(row, actor) {
  if (isStaff(actor)) return;
  if (Number(actor?.user_id) !== Number(row.customer_id)) {
    throw new AppError('You do not have permission to access this harvest request', 403);
  }
}

function sessionCanReceive(session) {
  return session.harvest_status === 'HARVEST_READY'
    && ['CULTIVATING', 'HARVEST_READY'].includes(session.status);
}
function vietnamDateKey(value) {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function addCalendarDays(dateKey, days) {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function assertCustomerPickupSchedule(scheduledAt, harvestReadyAt) {
  const scheduled = new Date(scheduledAt);
  const now = new Date();
  const readyDate = vietnamDateKey(harvestReadyAt);
  if (!readyDate) throw new AppError('Harvest readiness timestamp is missing or invalid', 409);
  const scheduledDate = vietnamDateKey(scheduled);
  if (!scheduledDate) throw new AppError('Pickup schedule is invalid', 400);

  const today = vietnamDateKey(now);
  const firstAllowedDate = today > readyDate ? today : readyDate;
  const lastAllowedDate = addCalendarDays(readyDate, 3);
  if (scheduledDate < firstAllowedDate || scheduledDate > lastAllowedDate) {
    throw new AppError('Customer pickup must be scheduled from today through three days after harvest readiness', 400);
  }

  const timeParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(scheduled);
  const timeValues = Object.fromEntries(timeParts.map((part) => [part.type, part.value]));
  const hour = Number(timeValues.hour);
  const minutes = hour * 60 + Number(timeValues.minute);
  const seconds = minutes * 60 + Number(timeValues.second) + scheduled.getUTCMilliseconds() / 1000;
  if (seconds < 9 * 3600 || seconds > 17 * 3600) {
    throw new AppError('Customer pickup time must be between 09:00 and 17:00 Vietnam time', 400);
  }
  if (scheduled < now) {
    throw new AppError('Customer pickup schedule cannot be in the past', 400);
  }
}

function assertCustomerCanChangeMethod(harvestReadyAt) {
  const readyDate = vietnamDateKey(harvestReadyAt);
  const today = vietnamDateKey(new Date());
  if (!readyDate || !today || today < readyDate || today > addCalendarDays(readyDate, 1)) {
    throw new AppError('Customers may update the receiving method only on the harvest-ready day and the following day', 409);
  }
}
async function notifyReceivingMethod(
  client,
  userId,
  sessionId,
  harvestMethod,
  action,
  notifyOperators,
) {
  const isPickup = harvestMethod === 'PICKUP';
  await client.query(
    `INSERT INTO notifications (
       user_id, notification_type, title, message, reference_type, reference_id
     )
     VALUES ($1, 'CULTIVATION_STATUS', $2, $3, 'CULTIVATION_SESSION', $4)`,
    [
      userId,
      isPickup ? 'Đã ghi nhận yêu cầu khách đến hái' : 'Đã ghi nhận yêu cầu giao hàng',
      isPickup
        ? 'Lựa chọn khách đến hái nấm tại trang trại đã được ghi nhận.'
        : 'Yêu cầu giao nấm của bạn đã được ghi nhận.',
      sessionId,
    ],
  );

  if (!notifyOperators) return;

  const actionText = action === 'updated' ? 'đã cập nhật' : 'đã chọn';
  const methodText = isPickup ? 'đến hái tại trang trại' : 'giao hàng';
  await client.query(
    `INSERT INTO notifications (
       user_id, notification_type, title, message, reference_type, reference_id
     )
     SELECT user_id, 'CULTIVATION_STATUS', $1, $2, 'CULTIVATION_SESSION', $3
     FROM users
     WHERE role_id = 2 AND status = 'ACTIVE'`,
    [
      action === 'updated'
        ? 'Khách hàng đã cập nhật phương thức nhận nấm'
        : 'Khách hàng đã chọn phương thức nhận nấm',
      `Khách hàng ${actionText} phương thức ${methodText} cho phiên nuôi trồng #${sessionId}.`,
      sessionId,
    ],
  );
}

async function lockRequest(client, harvestRequestId) {
  await client.query(
    `SELECT session_id FROM cultivation_sessions WHERE session_id = (
       SELECT session_id FROM harvest_requests WHERE harvest_request_id = $1
     ) FOR UPDATE`,
    [harvestRequestId],
  );
  const result = await client.query(
    `SELECT hr.harvest_request_id, hr.session_id, hr.harvest_method,
            hr.scheduled_at, hr.status, hr.customer_note, hr.confirmed_at, hr.confirmed_by,
            hr.completed_at, hr.delivery_address, hr.delivery_address_snapshot,
            s.status AS session_status, s.harvest_status, s.harvest_ready_at,
            oi.order_id, o.user_id AS customer_id,
            u.full_name AS customer_name, u.phone AS customer_phone, u.delivery_address_details,
            h.status AS harvest_record_status, h.harvest_request_id AS linked_request_id,
            (h.total_weight_kg IS NOT NULL AND h.usable_weight_kg IS NOT NULL
              AND h.rejected_weight_kg IS NOT NULL) AS yield_recorded
     FROM harvest_requests hr
     INNER JOIN cultivation_sessions s ON s.session_id = hr.session_id
     INNER JOIN order_items oi ON oi.order_item_id = s.order_item_id
     INNER JOIN orders o ON o.order_id = oi.order_id
     INNER JOIN users u ON u.user_id = o.user_id
     LEFT JOIN harvests h ON h.session_id = s.session_id
     WHERE hr.harvest_request_id = $1`,
    [harvestRequestId],
  );
  return result.rows[0] || null;
}

async function create(sessionId, data, actor) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const sessionResult = await client.query(
       `SELECT s.session_id, s.status, s.harvest_status, s.harvest_ready_at,
               o.status AS order_status, o.user_id AS customer_id,
               u.full_name AS customer_name, u.phone AS customer_phone, u.delivery_address_details
       FROM cultivation_sessions s
       INNER JOIN order_items oi ON oi.order_item_id = s.order_item_id
       INNER JOIN orders o ON o.order_id = oi.order_id
       INNER JOIN users u ON u.user_id = o.user_id
       WHERE s.session_id = $1
       FOR UPDATE OF s`,
      [sessionId],
    );
    const session = sessionResult.rows[0];
    if (!session) throw new AppError('Cultivation session not found', 404);
    if (Number(actor?.role_id) !== 3) throw new AppError('Customer role required', 403);
    assertCustomerOrStaff(session, actor);
    if (session.order_status === 'CANCELLED') throw new AppError('Cultivation order is cancelled', 409);
    if (!sessionCanReceive({ status: session.status, harvest_status: session.harvest_status })) {
      throw new AppError('Cultivation session must be harvest ready before choosing a receiving method', 409);
    }
    await assertNoHarvest(client, sessionId);
    if (data.harvestMethod === 'PICKUP') {
      assertCustomerPickupSchedule(data.scheduledAt, session.harvest_ready_at);
    }
    const snapshot = data.harvestMethod === 'DELIVERY'
      ? await resolveDeliverySnapshot(session, data.alternateDeliveryAddress) : null;
    const result = await client.query(
      `INSERT INTO harvest_requests (
         session_id, harvest_method, scheduled_at, status, customer_note, delivery_address, delivery_address_snapshot
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        sessionId,
        data.harvestMethod,
        data.scheduledAt ?? null,
        data.harvestMethod === 'PICKUP' ? 'SCHEDULED' : 'PENDING',
        data.customerNote ?? null,
        snapshot?.fullAddress ?? null,
        snapshot,
      ],
    );
    await notifyReceivingMethod(
      client,
      session.customer_id,
      sessionId,
      data.harvestMethod,
      'selected',
      !isStaff(actor),
    );
    await client.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') {
      throw new AppError('A receiving request already exists for this cultivation session', 409);
    }
    throw error;
  } finally {
    client.release();
  }
}

async function update(harvestRequestId, data, actor) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const request = await lockRequest(client, harvestRequestId);
    if (!request) throw new AppError('Harvest request not found', 404);
    assertCustomerOrStaff(request, actor);
    const methodChanged = request.harvest_method !== data.harvestMethod;
    const completed = request.harvest_record_status === 'COMPLETED'
      && request.linked_request_id === harvestRequestId
      && request.status === 'COMPLETED' && request.session_status === 'COMPLETED';
    const submitted = request.yield_recorded || ['COMPLETED', 'CANCELLED'].includes(request.harvest_record_status)
      || request.status === 'COMPLETED';
    if (methodChanged && submitted && !isStaff(actor)) {
      throw new AppError('Customers can no longer change the fulfillment method after harvesting has been completed', 403);
    }
    if (request.confirmed_at || request.confirmed_by) {
      throw new AppError('The harvest has already been handed over', 409);
    }
    if (data.pickupReceived) {
      if (Number(actor?.role_id) !== 2) throw new AppError('Farm Operator role required to record pickup', 403);
      if (!completed || request.harvest_method !== 'PICKUP') {
        throw new AppError('Pickup is ineligible for confirmation', 409);
      }
      const result = await client.query(
        `UPDATE harvest_requests SET confirmed_at = CURRENT_TIMESTAMP, confirmed_by = $2
         WHERE harvest_request_id = $1 RETURNING *`,
        [harvestRequestId, actor.user_id],
      );
      await client.query('COMMIT');
      return result.rows[0];
    }
    if (!completed) {
      assertOpen(request);
      const harvesting = request.session_status === 'HARVESTING' && request.harvest_record_status === 'IN_PROGRESS';
      if (submitted || (!harvesting && !sessionCanReceive({
        status: request.session_status, harvest_status: request.harvest_status,
      }))) {
        throw new AppError('Receiving method can no longer be changed for this cultivation session', 409);
      }
      if (!isStaff(actor) && !methodChanged && data.harvestMethod === 'PICKUP') {
        assertCustomerCanChangeMethod(request.harvest_ready_at);
      }
    } else if (!methodChanged) {
      throw new AppError('The completed harvest request already uses this fulfillment method', 409);
    }
    if (data.harvestMethod === 'PICKUP') {
      assertCustomerPickupSchedule(data.scheduledAt, request.harvest_ready_at);
    }
    if (isStaff(actor) && data.alternateDeliveryAddress !== undefined) {
      throw new AppError('Only the customer can set an alternate delivery address', 403);
    }
    let snapshot = completed ? request.delivery_address_snapshot : null;
    if (data.harvestMethod === 'DELIVERY') {
      snapshot = isStaff(actor) && !methodChanged ? request.delivery_address_snapshot
        : snapshot ?? await resolveDeliverySnapshot(request, data.alternateDeliveryAddress);
    }
    const deliveryAddress = data.harvestMethod === 'DELIVERY'
      ? (snapshot?.fullAddress ?? request.delivery_address) : null;
    if (methodChanged || (data.harvestMethod === 'DELIVERY' && !isStaff(actor))) {
      await changeHarvestShipment(client, { ...request, delivery_address: deliveryAddress,
        delivery_address_snapshot: snapshot }, data.harvestMethod, completed, actor);
    }
    const result = await client.query(
      `UPDATE harvest_requests
       SET harvest_method = $2,
           scheduled_at = $3,
           status = $4,
           customer_note = COALESCE($5, customer_note),
           delivery_address = $6,
           delivery_address_snapshot = $7
       WHERE harvest_request_id = $1
       RETURNING *`,
      [
        harvestRequestId,
        data.harvestMethod,
        data.scheduledAt ?? null,
        completed ? request.status : (data.harvestMethod === 'PICKUP' ? 'SCHEDULED' : 'PENDING'),
        data.customerNote,
        deliveryAddress,
        snapshot,
      ],
    );
    const previousScheduledAt = request.scheduled_at
      ? new Date(request.scheduled_at).getTime()
      : null;
    const nextScheduledAt = data.scheduledAt
      ? new Date(data.scheduledAt).getTime()
      : null;
    if (methodChanged || previousScheduledAt !== nextScheduledAt) {
      await notifyReceivingMethod(
        client,
        request.customer_id,
        request.session_id,
        data.harvestMethod,
        'updated',
        !isStaff(actor) && methodChanged,
      );
    }
    await client.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function assertOpen(request) {
  if (['COMPLETED', 'CANCELLED'].includes(request.status)) {
    throw new AppError('Completed or cancelled harvest requests cannot be changed', 409);
  }
}

async function assertNoHarvest(client, sessionId) {
  const harvest = await client.query('SELECT 1 FROM harvests WHERE session_id = $1', [sessionId]);
  if (harvest.rows.length) throw new AppError('A harvest already exists for this cultivation session', 409);
}

async function cancel(harvestRequestId, actor) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const request = await lockRequest(client, harvestRequestId);
    if (!request) throw new AppError('Harvest request not found', 404);
    if (Number(actor?.role_id) !== 3) throw new AppError('Customer role required', 403);
    assertCustomerOrStaff(request, actor);
    assertOpen(request);
    await assertNoHarvest(client, request.session_id);
    const result = await client.query(
      "UPDATE harvest_requests SET status = 'CANCELLED' WHERE harvest_request_id = $1 RETURNING *",
      [harvestRequestId],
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

async function completeHarvestRequest(client, request) {
  const latestProgressResult = await client.query(
    `SELECT cp.current_stage, cp.progress_percent, cp.start_date,
            cp.expected_harvest_date, cp.condition, s.mushroom_type_id
     FROM cultivation_progress cp
     INNER JOIN cultivation_sessions s ON s.session_id = cp.session_id
     WHERE cp.session_id = $1
     ORDER BY cp.progress_id DESC
     LIMIT 1
     FOR UPDATE OF cp`,
    [request.session_id],
  );
  const latestProgress = latestProgressResult.rows[0];
  await client.query(
    `UPDATE harvest_requests SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP
     WHERE harvest_request_id = $1`,
    [request.harvest_request_id],
  );
  await client.query(
    `UPDATE cultivation_sessions SET status = 'COMPLETED', harvest_status = 'NOT_READY',
       end_at = CURRENT_TIMESTAMP WHERE session_id = $1`, [request.session_id],
  );
  await client.query(
    `INSERT INTO cultivation_progress (
       session_id, current_stage, progress_percent, start_date,
       expected_harvest_date, condition, description
     ) VALUES ($1, $2, $3, $4::timestamptz::date, $5::date, $6, $7)`,
    [
      request.session_id,
      latestProgress?.current_stage ?? 'COMPLETED',
      Math.max(
        Number(latestProgress?.progress_percent ?? 0),
        await getConfiguredProgressPercentForStage(client, latestProgress?.mushroom_type_id, 'COMPLETED'),
      ),
      latestProgress?.start_date ?? null,
      latestProgress?.expected_harvest_date ?? null,
      latestProgress?.condition ?? null,
      'Phiên trồng đã hoàn tất sau khi thu hoạch',
    ],
  );
  const remainingSessions = await client.query(
    `SELECT COUNT(*)::int AS total
     FROM cultivation_sessions
     WHERE order_item_id IN (
       SELECT order_item_id FROM order_items WHERE order_id = $1
     )
       AND status NOT IN ('COMPLETED', 'CANCELLED')`,
    [request.order_id],
  );
  let orderCompleted = false;
  if (Number(remainingSessions.rows[0]?.total || 0) === 0) {
    const updated = await client.query(
      `UPDATE orders
       SET status = 'COMPLETED'
       WHERE order_id = $1 AND status IN ('CONFIRMED', 'PROCESSING')`,
      [request.order_id],
    );
    orderCompleted = updated.rowCount > 0;
  }
  // WF-05 handles physical tray sanitation after harvest.
  await client.query(
    `UPDATE cultivation_trays SET status = 'MAINTENANCE'
     WHERE tray_id IN (SELECT tray_id FROM cultivation_session_trays
       WHERE session_id = $1 AND status = 'ACTIVE')`, [request.session_id],
  );
  await client.query(
    `UPDATE cultivation_session_trays SET status = 'RELEASED', notes = 'Đang chờ vệ sinh sau khi bàn giao thu hoạch'
     WHERE session_id = $1 AND status = 'ACTIVE'`, [request.session_id],
  );
  await client.query(
    `INSERT INTO notifications (
       user_id, notification_type, title, message, reference_type, reference_id
     )
     VALUES ($1, 'CULTIVATION_COMPLETED', 'Đơn hàng đã hoàn tất',
             'Đơn hàng của bạn đã được thu hoạch.',
             'CULTIVATION_SESSION', $2)`,
    [request.customer_id, request.session_id],
  );
  return orderCompleted;
}

async function findAllForAdmin() {
  const result = await pool.query(
    `SELECT hr.*, oi.order_id, CONCAT('ORD-', oi.order_id) AS order_code,
            o.user_id AS customer_id, u.full_name AS customer_name,
            u.phone AS customer_phone, u.email AS customer_email,
            s.status AS session_status
     FROM harvest_requests hr
     INNER JOIN cultivation_sessions s ON s.session_id = hr.session_id
     INNER JOIN order_items oi ON oi.order_item_id = s.order_item_id
     INNER JOIN orders o ON o.order_id = oi.order_id
     INNER JOIN users u ON u.user_id = o.user_id
     ORDER BY hr.harvest_request_id DESC`,
  );
  return { requests: result.rows, total: result.rows.length };
}

module.exports = { create, update, cancel, findAllForAdmin, completeHarvestRequest };
