const { publishOrderUpdate } = require('../socket');
const pool = require('../config/db');
const { completeHarvestRequest } = require('./harvestRequest.model');
const { createForHarvest } = require('./shipment.model');
const AppError = require('../utils/app-error');

const harvestFields = `
  h.harvest_id, h.session_id, h.harvest_request_id, h.session_tray_id,
  h.harvested_by, h.harvest_date, h.status, h.total_weight_kg,
  h.usable_weight_kg, h.rejected_weight_kg, h.quality_grade, h.notes,
  h.created_at, h.updated_at, h.images,
  s.status AS cultivation_status, s.harvest_status,
  oi.order_id, CONCAT('ORD-', oi.order_id) AS order_code,
  u.full_name AS customer_name,
  s.mushroom_type_id, mt.name AS mushroom_type,
  hr.harvest_method, hr.scheduled_at, hr.customer_note, hr.confirmed_by,
  hr.confirmed_at, hr.completed_at, hr.status AS harvest_request_status
`;

const harvestFrom = `
  FROM harvests h
  INNER JOIN cultivation_sessions s ON s.session_id = h.session_id
  INNER JOIN order_items oi ON oi.order_item_id = s.order_item_id
  INNER JOIN orders o ON o.order_id = oi.order_id
  INNER JOIN users u ON u.user_id = o.user_id
  INNER JOIN mushroom_types mt ON mt.mushroom_type_id = s.mushroom_type_id
  LEFT JOIN harvest_requests hr ON hr.harvest_request_id = h.harvest_request_id
`;

function isHarvestReady(session) {
  return session.harvest_status === 'HARVEST_READY'
    && ['CULTIVATING', 'HARVEST_READY'].includes(session.status);
}

async function create(sessionId, data, harvestedBy) {
  const client = await pool.connect();
  let committing = false;
  let discardClient = false;
  let harvest;
  let orderUpdate;
  try {
    await client.query('BEGIN');
    const sessionResult = await client.query(
      `SELECT s.status, s.harvest_status, oi.order_id, o.status AS order_status,
              o.user_id AS customer_id, u.full_name AS customer_name, u.phone AS customer_phone
       FROM cultivation_sessions s
       JOIN order_items oi ON oi.order_item_id = s.order_item_id
       JOIN orders o ON o.order_id = oi.order_id
       JOIN users u ON u.user_id = o.user_id
       WHERE s.session_id = $1
       FOR UPDATE OF s`,
      [sessionId],
    );
    const session = sessionResult.rows[0];
    if (!session) throw new AppError('Cultivation session not found', 404);
    if (session.order_status === 'CANCELLED') {
      throw new AppError('Cultivation session does not belong to an active order', 409);
    }

    const existing = await client.query(
      'SELECT status, harvest_request_id FROM harvests WHERE session_id = $1 FOR UPDATE',
      [sessionId],
    );
    const previousHarvest = existing.rows[0];
    const canHarvest = previousHarvest?.status === 'IN_PROGRESS'
      ? session.status === 'HARVESTING'
      : isHarvestReady(session);
    if (!canHarvest || (previousHarvest && !['PLANNED', 'IN_PROGRESS'].includes(previousHarvest.status))) {
      throw new AppError('Session must be ready or have an in-progress harvest to submit yield', 409);
    }

    const activeRequest = await client.query(
      `SELECT harvest_request_id, harvest_method, scheduled_at, delivery_address, delivery_address_snapshot
       FROM harvest_requests WHERE session_id = $1 AND status NOT IN ('COMPLETED', 'CANCELLED')`,
      [sessionId],
    );
    const request = activeRequest.rows[0];
    if (!request || (request.harvest_method === 'PICKUP' && !request.scheduled_at)) {
      throw new AppError('Choose a receiving method and schedule pickup before harvesting', 409);
    }
    if (request.harvest_method === 'DELIVERY' && !request.delivery_address_snapshot) {
      throw new AppError('The customer must update the delivery address before recording this harvest', 422,
        'GHN_ADDRESS_SNAPSHOT_REQUIRED');
    }
    if (previousHarvest?.harvest_request_id
      && previousHarvest.harvest_request_id !== request.harvest_request_id) {
      throw new AppError('Harvest request does not match the harvest', 409);
    }

    const issues = await client.query(
      `SELECT ci.issue_id FROM cultivation_issues ci
       JOIN cultivation_session_trays st ON st.session_tray_id = ci.session_tray_id
       WHERE st.session_id = $1 AND ci.status NOT IN ('RESOLVED', 'CANCELLED')
         AND (ci.issue_type IN ('DISEASE', 'CONTAMINATION', 'QUALITY_FAILURE', 'DAMAGE') OR ci.severity = 'HIGH')
       FOR UPDATE OF ci`,
      [sessionId],
    );
    if (issues.rows.length) throw new AppError('Resolve quality and severe incidents before harvesting', 409);

    const result = await client.query(
      `INSERT INTO harvests (
         session_id, harvest_request_id, status, total_weight_kg, usable_weight_kg,
         rejected_weight_kg, notes, harvest_date, harvested_by, images
       )
       VALUES ($1, $2, 'COMPLETED', $3, $4, $5, $6, CURRENT_DATE, $7, $8::jsonb)
       ON CONFLICT (session_id) DO UPDATE SET
         harvest_request_id = EXCLUDED.harvest_request_id,
         status = EXCLUDED.status,
         total_weight_kg = EXCLUDED.total_weight_kg,
         usable_weight_kg = EXCLUDED.usable_weight_kg,
         rejected_weight_kg = EXCLUDED.rejected_weight_kg,
         notes = EXCLUDED.notes,
         harvest_date = COALESCE(harvests.harvest_date, EXCLUDED.harvest_date),
         harvested_by = COALESCE(harvests.harvested_by, EXCLUDED.harvested_by),
         images = EXCLUDED.images,
         updated_at = CURRENT_TIMESTAMP
       WHERE harvests.status IN ('PLANNED', 'IN_PROGRESS')
       RETURNING *`,
      [
        sessionId, request.harvest_request_id, data.totalWeightKg, data.usableWeightKg,
        data.rejectedWeightKg, data.notes ?? null, harvestedBy, JSON.stringify(data.images),
      ],
    );
    if (!result.rows.length) throw new AppError('Harvest already completed for this session', 409);
    const receiving = { ...session, ...request, session_id: sessionId };
    if (request.harvest_method === 'DELIVERY') await createForHarvest(client, receiving);
    const orderCompleted = await completeHarvestRequest(client, receiving);
    committing = true;
    const commit = await client.query('COMMIT');
    committing = false;
    if (commit.command === 'ROLLBACK') throw new AppError('Harvest transaction was rolled back', 500);
    harvest = result.rows[0];
    if (orderCompleted) orderUpdate = receiving;
  } catch (error) {
    // A rejected constraint or serialization error at COMMIT proves the server did not commit.
    const rejectedCommit = error.severity === 'ERROR' && /^(23\w{3}|40001|40P01)$/.test(error.code);
    if (committing && !rejectedCommit) {
      discardClient = true;
      throw new AppError('Harvest save outcome is unknown. Check the session before retrying.',
        503, 'HARVEST_COMMIT_UNKNOWN');
    }
    try {
      await client.query('ROLLBACK');
    } catch {
      discardClient = true;
    }
    if (error.constraint === 'chk_harvests_weight_classification') {
      throw new AppError('usableWeightKg and rejectedWeightKg must equal totalWeightKg', 400);
    }
    throw error;
  } finally {
    client.release(discardClient);
  }
  if (orderUpdate) publishOrderUpdate(orderUpdate.customer_id, orderUpdate.order_id);
  return harvest;
}

async function findById(harvestId) {
  const result = await pool.query(
    `SELECT ${harvestFields}
     ${harvestFrom}
     WHERE h.harvest_id = $1
     LIMIT 1`,
    [harvestId],
  );
  return result.rows[0] || null;
}

async function findAllForAdmin(filters = {}) {
  const clauses = ['h.session_id IS NOT NULL'];
  const values = [];
  const add = (sql, value) => {
    if (value === undefined) return;
    values.push(value);
    clauses.push(`${sql} $${values.length}`);
  };

  add('h.status =', filters.status);
  add('s.mushroom_type_id =', filters.mushroomTypeId);
  add('oi.order_id =', filters.orderId);
  add('h.harvest_date >=', filters.fromDate);
  add('h.harvest_date <=', filters.toDate);
  const where = `WHERE ${clauses.join(' AND ')}`;
  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS total ${harvestFrom} ${where}`,
    values,
  );
  const result = await pool.query(
    `SELECT ${harvestFields}
     ${harvestFrom}
     ${where}
     ORDER BY h.created_at DESC, h.harvest_id DESC`,
    values,
  );
  return { harvests: result.rows, total: Number(countResult.rows[0]?.total || 0) };
}

async function findOrderHistory(orderId) {
  const result = await pool.query(
    `SELECT oi.order_id, CONCAT('ORD-', oi.order_id) AS order_code,
            s.session_id, s.mushroom_type_id, mt.name AS mushroom_type,
            h.harvest_id, h.status AS harvest_status, h.harvest_date,
            h.total_weight_kg, h.usable_weight_kg, h.rejected_weight_kg,
            h.quality_grade, h.images, hr.harvest_method
     FROM cultivation_sessions s
     INNER JOIN order_items oi ON oi.order_item_id = s.order_item_id
     INNER JOIN mushroom_types mt ON mt.mushroom_type_id = s.mushroom_type_id
     LEFT JOIN harvests h ON h.session_id = s.session_id
     LEFT JOIN harvest_requests hr ON hr.harvest_request_id = h.harvest_request_id
     WHERE oi.order_id = $1
     ORDER BY s.session_id, h.harvest_id`,
    [orderId],
  );
  if (result.rows.length === 0) return null;
  const first = result.rows[0];
  return {
    order_id: first.order_id,
    order_code: first.order_code,
    harvests: result.rows.map((row) => ({
      session_id: row.session_id,
      mushroom_type: { id: row.mushroom_type_id, name: row.mushroom_type },
      harvest: row.harvest_id === null ? null : {
        harvest_id: row.harvest_id,
        status: row.harvest_status,
        harvest_date: row.harvest_date,
        total_weight_kg: row.total_weight_kg,
        usable_weight_kg: row.usable_weight_kg,
        rejected_weight_kg: row.rejected_weight_kg,
        quality_grade: row.quality_grade,
        harvest_method: row.harvest_method,
        images: row.images,
      },
    })),
  };
}

module.exports = {
  create,
  findById,
  findAllForAdmin,
  findOrderHistory,
};
