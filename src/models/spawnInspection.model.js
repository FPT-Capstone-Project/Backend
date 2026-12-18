const pool = require('../config/db');
const AppError = require('../utils/app-error');
const { getConfiguredProgressPercentForStage } = require('../utils/cultivation-progress-percent');

const sessionSelect = `
  SELECT s.session_id, s.status, s.harvest_status, s.start_at, s.harvest_date, s.duration_days,
         oi.order_item_id, oi.quantity AS tray_quantity,
         COALESCE((SELECT it.quantity::int FROM inventory_transactions it
             WHERE it.session_id = s.session_id AND it.transaction_type = 'OUT'
             ORDER BY it.transaction_id LIMIT 1),
           oi.quantity * COALESCE(
             (SELECT tr.spawn_count_per_tray FROM tray_reservations tr
              WHERE tr.order_item_id = oi.order_item_id
              ORDER BY tr.reservation_id DESC LIMIT 1),
             (SELECT config.spawn_count_per_tray FROM public.tray_spawn_configs config
              WHERE config.config_id = 1)
           )) AS spawn_quantity, oi.mushroom_type_id,
         mt.name AS mushroom_name, o.order_id, o.user_id, o.payment_status, o.status AS order_status,
         u.full_name AS customer_name, u.email AS customer_email,
         EXISTS (
           SELECT 1 FROM inventory_transactions it
           WHERE it.session_id = s.session_id AND it.transaction_type = 'OUT'
         ) AS spawn_issued
  FROM cultivation_sessions s
  INNER JOIN order_items oi ON oi.order_item_id = s.order_item_id
  INNER JOIN orders o ON o.order_id = oi.order_id
  INNER JOIN users u ON u.user_id = o.user_id
  INNER JOIN mushroom_types mt ON mt.mushroom_type_id = s.mushroom_type_id
`;

async function findAllForFarm(status) {
  const values = [];
  let filter = `WHERE o.payment_status = 'PAID'
    AND s.status IN (
      'PENDING', 'SPAWN_RESTING', 'MYCELIAL_DEVELOPMENT',
      'THERMAL_SHOCK',
      'READY_FOR_CULTIVATION', 'CULTIVATING', 'HARVEST_READY', 'HARVESTING'
    )`;
  if (status) {
    values.push(status);
    filter = `WHERE o.payment_status = 'PAID' AND s.status = $1`;
  }
  const result = await pool.query(
    `SELECT s.session_id, s.status, s.harvest_status, s.start_at, s.harvest_date,
            oi.order_item_id, oi.quantity AS tray_quantity, COALESCE((SELECT it.quantity::int FROM inventory_transactions it
             WHERE it.session_id = s.session_id AND it.transaction_type = 'OUT'
             ORDER BY it.transaction_id LIMIT 1),
             oi.quantity * COALESCE(
               (SELECT tr.spawn_count_per_tray FROM tray_reservations tr
                WHERE tr.order_item_id = oi.order_item_id
                ORDER BY tr.reservation_id DESC LIMIT 1),
               (SELECT config.spawn_count_per_tray FROM public.tray_spawn_configs config
                WHERE config.config_id = 1)
             )) AS spawn_quantity,
            mt.name AS mushroom_name, o.order_id, u.full_name AS customer_name,
            (SELECT MAX(si.inspected_at) FROM spawn_inspections si
             WHERE si.session_id = s.session_id) AS last_inspected_at
     FROM cultivation_sessions s
     INNER JOIN order_items oi ON oi.order_item_id = s.order_item_id
     INNER JOIN orders o ON o.order_id = oi.order_id
     INNER JOIN users u ON u.user_id = o.user_id
     INNER JOIN mushroom_types mt ON mt.mushroom_type_id = s.mushroom_type_id
     ${filter}
     ORDER BY s.created_at ASC, s.session_id ASC`,
    values,
  );
  return result.rows;
}

async function findByIdForFarm(sessionId) {
  const result = await pool.query(
    `${sessionSelect}
     WHERE s.session_id = $1 AND o.payment_status = 'PAID'
     LIMIT 1`,
    [sessionId],
  );
  return result.rows[0] || null;
}

async function lockSession(client, sessionId) {
  const result = await client.query(
    `${sessionSelect}
     WHERE s.session_id = $1
     FOR UPDATE OF s, o`,
    [sessionId],
  );
  return result.rows[0] || null;
}

function ensureInspectionWritable(sessionStatus, orderStatus) {
  if (sessionStatus === 'COMPLETED' || orderStatus === 'COMPLETED') {
    throw new AppError('Spawn inspections for completed orders or sessions are read-only', 409);
  }
}

async function issueReplacementStock(client, session, quantity, notes) {
  const inventory = await client.query(
    `SELECT inventory_id, quantity
     FROM spawn_inventory
     WHERE mushroom_type_id = $1
     FOR UPDATE`,
    [session.mushroom_type_id],
  );
  const currentInventory = inventory.rows[0];
  if (!currentInventory || Number(currentInventory.quantity) < quantity) {
    throw new AppError('Insufficient spawn inventory to replace the abnormal spawn', 409, 'INSUFFICIENT_SPAWN');
  }
  const updated = await client.query(
    `UPDATE spawn_inventory
     SET quantity = quantity - $2, updated_at = CURRENT_TIMESTAMP
     WHERE inventory_id = $1 AND quantity >= $2
     RETURNING quantity`,
    [currentInventory.inventory_id, quantity],
  );
  if (!updated.rows[0]) {
    throw new AppError('Spawn inventory changed while replacing spawn', 409, 'INSUFFICIENT_SPAWN');
  }
  await client.query(
    `INSERT INTO inventory_transactions (
       inventory_id, session_id, transaction_type, quantity,
       quantity_before, quantity_after, notes
     )
     VALUES ($1, $2, 'OUT', $3, $4, $5, $6)`,
    [
      currentInventory.inventory_id,
      session.session_id,
      quantity,
      Number(currentInventory.quantity),
      Number(updated.rows[0].quantity),
      notes,
    ],
  );
}

async function createInspection(sessionId, inspectedBy, data) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const session = await lockSession(client, sessionId);
    if (!session) throw new AppError('Cultivation session not found', 404);
    ensureInspectionWritable(session.status, session.order_status);
    if (session.payment_status !== 'PAID') {
      throw new AppError('Only paid sessions can be inspected', 409);
    }

    const stage = session.status === 'SPAWN_RESTING'
      ? 'RESTING'
      : session.status === 'MYCELIAL_DEVELOPMENT'
        ? 'MYCELIAL_DEVELOPMENT'
        : null;
    if (!stage) {
      throw new AppError('Spawn inspections are allowed only while spawn is resting or incubating', 409);
    }
    if (data.totalChecked > Number(session.spawn_quantity)) {
      throw new AppError('totalChecked cannot exceed the spawn quantity in this session', 400);
    }
    const existingInspection = await client.query(
      `SELECT inspection_id
       FROM spawn_inspections
       WHERE session_id = $1
         AND inspected_at >= (
           date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')
           AT TIME ZONE 'Asia/Ho_Chi_Minh'
         )
         AND inspected_at < (
           (date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh') + INTERVAL '1 day')
           AT TIME ZONE 'Asia/Ho_Chi_Minh'
         )
       LIMIT 1`,
      [sessionId],
    );
    if (existingInspection.rows.length > 0) {
      throw new AppError(
        'A spawn inspection has already been recorded for this session today',
        409,
        'DUPLICATE_DAILY_INSPECTION',
      );
    }

    const inserted = await client.query(
      `INSERT INTO spawn_inspections (
         session_id, inspected_by, stage, total_checked, normal_quantity,
         warning_quantity, abnormal_quantity, condition, notes,
         replacement_quantity, next_check_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz)
       RETURNING *`,
      [
        sessionId,
        inspectedBy,
        stage,
        data.totalChecked,
        data.normalQuantity,
        data.warningQuantity,
        data.abnormalQuantity,
        data.condition,
        data.notes ?? null,
        data.replacementQuantity ?? 0,
        data.nextCheckAt ?? null,
      ],
    );
    const inspection = inserted.rows[0];

    if (data.replacementQuantity > 0) {
      await issueReplacementStock(
        client,
        session,
        data.replacementQuantity,
        `Xuất phôi thay thế cho lần kiểm tra #${inspection.inspection_id}`,
      );
    }

    await client.query('COMMIT');
    return inspection;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function updateInspection(sessionId, inspectionId, data) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const session = await lockSession(client, sessionId);
    if (!session) throw new AppError('Cultivation session not found', 404);
    ensureInspectionWritable(session.status, session.order_status);
    if (session.payment_status !== 'PAID') {
      throw new AppError('Only paid sessions can be inspected', 409);
    }

    const inspectionResult = await client.query(
      `SELECT inspection_id, abnormal_quantity, replacement_quantity
       FROM spawn_inspections
       WHERE inspection_id = $1 AND session_id = $2
       FOR UPDATE`,
      [inspectionId, sessionId],
    );
    const inspection = inspectionResult.rows[0];
    if (!inspection) throw new AppError('Spawn inspection not found for this session', 404);
    if (data.totalChecked > Number(session.spawn_quantity)) {
      throw new AppError('totalChecked cannot exceed the spawn quantity in this session', 400);
    }

    const replacementDifference = data.replacementQuantity - Number(inspection.replacement_quantity);
    if (replacementDifference > 0) {
      await issueReplacementStock(
        client,
        session,
        replacementDifference,
        `Điều chỉnh xuất phôi thay thế cho lần kiểm tra #${inspectionId}`,
      );
    } else if (replacementDifference < 0) {
      const quantity = Math.abs(replacementDifference);
      const inventoryResult = await client.query(
        `SELECT inventory_id, quantity
         FROM spawn_inventory
         WHERE mushroom_type_id = $1
         FOR UPDATE`,
        [session.mushroom_type_id],
      );
      const inventory = inventoryResult.rows[0];
      if (!inventory) throw new AppError('Spawn inventory not found', 409);
      const updatedInventory = await client.query(
        `UPDATE spawn_inventory
         SET quantity = quantity + $2, updated_at = CURRENT_TIMESTAMP
         WHERE inventory_id = $1
         RETURNING quantity`,
        [inventory.inventory_id, quantity],
      );
      await client.query(
        `INSERT INTO inventory_transactions (
           inventory_id, session_id, transaction_type, quantity,
           quantity_before, quantity_after, notes
         )
         VALUES ($1, $2, 'IN', $3, $4, $5, $6)`,
        [
          inventory.inventory_id,
          session.session_id,
          quantity,
          Number(inventory.quantity),
          Number(updatedInventory.rows[0].quantity),
          `Hoàn nhập điều chỉnh xuất phôi thay thế cho lần kiểm tra #${inspectionId}`,
        ],
      );
    }

    const updated = await client.query(
      `UPDATE spawn_inspections
       SET total_checked = $3, normal_quantity = $4, warning_quantity = $5,
           abnormal_quantity = $6, condition = $7, notes = $8,
           replacement_quantity = $9, next_check_at = $10::timestamptz
       WHERE inspection_id = $1 AND session_id = $2
       RETURNING *`,
      [
        inspectionId,
        sessionId,
        data.totalChecked,
        data.normalQuantity,
        data.warningQuantity,
        data.abnormalQuantity,
        data.condition,
        data.notes ?? null,
        data.replacementQuantity,
        data.nextCheckAt ?? null,
      ],
    );
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function replaceAbnormalSpawn(inspectionId, quantity) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `SELECT si.inspection_id, si.session_id, si.stage, si.abnormal_quantity,
              si.replacement_quantity, s.status AS session_status,
              s.mushroom_type_id, o.payment_status, o.status AS order_status
       FROM spawn_inspections si
       INNER JOIN cultivation_sessions s ON s.session_id = si.session_id
       INNER JOIN order_items oi ON oi.order_item_id = s.order_item_id
       INNER JOIN orders o ON o.order_id = oi.order_id
       WHERE si.inspection_id = $1
       FOR UPDATE OF si, s, o`,
      [inspectionId],
    );
    const inspection = result.rows[0];
    if (!inspection) throw new AppError('Spawn inspection not found', 404);
    ensureInspectionWritable(inspection.session_status, inspection.order_status);
    if (inspection.payment_status !== 'PAID') {
      throw new AppError('Only paid sessions can issue replacement spawn', 409);
    }
    const matchingStage = ['RESTING', 'MYCELIAL_DEVELOPMENT'].includes(inspection.stage)
      && ['SPAWN_RESTING', 'MYCELIAL_DEVELOPMENT'].includes(inspection.session_status);
    if (!matchingStage) {
      throw new AppError('Replacement spawn can only be issued during the inspection stage', 409);
    }
    const remaining = Number(inspection.abnormal_quantity) - Number(inspection.replacement_quantity);
    if (quantity > remaining) {
      throw new AppError('replacementQuantity cannot exceed the remaining abnormal quantity', 400);
    }
    await issueReplacementStock(
      client,
      { session_id: inspection.session_id, mushroom_type_id: inspection.mushroom_type_id },
      quantity,
      `Xuất phôi thay thế cho lần kiểm tra #${inspection.inspection_id}`,
    );
    const updated = await client.query(
      `UPDATE spawn_inspections
       SET replacement_quantity = replacement_quantity + $2
       WHERE inspection_id = $1
       RETURNING *`,
      [inspectionId, quantity],
    );
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function findInspectionHistory(sessionId) {
  const result = await pool.query(
    `SELECT si.*,
            u.full_name AS inspected_by_name,
            COALESCE((
              SELECT json_agg(json_build_object(
                'image_id', sim.image_id,
                'image_url', sim.image_url,
                'caption', sim.caption,
                'created_at', sim.created_at
              ) ORDER BY sim.created_at, sim.image_id)
              FROM spawn_inspection_images sim
              WHERE sim.inspection_id = si.inspection_id
            ), '[]'::json) AS images
     FROM spawn_inspections si
     INNER JOIN users u ON u.user_id = si.inspected_by
     WHERE si.session_id = $1
     ORDER BY si.inspected_at DESC, si.inspection_id DESC`,
    [sessionId],
  );
  return result.rows;
}

async function findInspectionForImage(inspectionId) {
  const result = await pool.query(
    `SELECT si.inspection_id, s.session_id, s.status, o.status AS order_status
     FROM spawn_inspections si
     JOIN cultivation_sessions s ON s.session_id = si.session_id
     JOIN order_items oi ON oi.order_item_id = s.order_item_id
     JOIN orders o ON o.order_id = oi.order_id
     WHERE si.inspection_id = $1`,
    [inspectionId],
  );
  const inspection = result.rows[0];
  if (inspection) ensureInspectionWritable(inspection.status, inspection.order_status);
  return inspection || null;
}

async function createImage(inspectionId, imageUrl, caption) {
  const result = await pool.query(
    `INSERT INTO spawn_inspection_images (inspection_id, image_url, caption)
     SELECT si.inspection_id, $2, $3
     FROM spawn_inspections si
     JOIN cultivation_sessions s ON s.session_id = si.session_id
     JOIN order_items oi ON oi.order_item_id = s.order_item_id
     JOIN orders o ON o.order_id = oi.order_id
     WHERE si.inspection_id = $1 AND s.status <> 'COMPLETED' AND o.status <> 'COMPLETED'
     FOR SHARE OF s, o
     RETURNING *`,
    [inspectionId, imageUrl, caption ?? null],
  );
  if (!result.rows.length) throw new AppError('Spawn inspection is no longer writable', 409);
  return result.rows[0];
}

async function changeStage(sessionId, nextStage) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const session = await lockSession(client, sessionId);
    if (!session) throw new AppError('Cultivation session not found', 404);
    if (session.payment_status !== 'PAID') {
      throw new AppError('Only paid sessions can change stage', 409);
    }

    // Resting and incubation are one phase; retain both existing DB values for compatibility.
    const transitions = {
      PENDING: ['SPAWN_RESTING', 'MYCELIAL_DEVELOPMENT'],
      SPAWN_RESTING: ['THERMAL_SHOCK'],
      MYCELIAL_DEVELOPMENT: ['THERMAL_SHOCK'],
      THERMAL_SHOCK: ['READY_FOR_CULTIVATION'],
    };
    if (!transitions[session.status]?.includes(nextStage)) {
      throw new AppError(`Cannot change session from ${session.status} to ${nextStage}`, 409);
    }

    if (session.status === 'PENDING') {
      const stockOut = await client.query(
        `SELECT transaction_id
         FROM inventory_transactions
         WHERE session_id = $1 AND transaction_type = 'OUT'
         LIMIT 1`,
        [sessionId],
      );
      if (!stockOut.rows[0]) {
        throw new AppError('Spawn inventory has not been issued for this session', 409);
      }
    }

    if (nextStage === 'THERMAL_SHOCK') {
      const latestInspection = await client.query(
        `SELECT stage, condition, total_checked
         FROM spawn_inspections
         WHERE session_id = $1
         ORDER BY inspected_at DESC, inspection_id DESC
         LIMIT 1`,
        [sessionId],
      );
      if (!latestInspection.rows[0]
        || !['RESTING', 'MYCELIAL_DEVELOPMENT'].includes(latestInspection.rows[0].stage)
        || latestInspection.rows[0].condition !== 'NORMAL'
        || Number(latestInspection.rows[0].total_checked) !== Number(session.spawn_quantity)) {
        throw new AppError('A normal inspection of all spawn units is required before thermal shock', 409);
      }

    }

    const updated = await client.query(
      `UPDATE cultivation_sessions
       SET status = $2::varchar
       WHERE session_id = $1
       RETURNING session_id, status, harvest_status, start_at, harvest_date`,
      [sessionId, nextStage],
    );
    await client.query(
      `INSERT INTO cultivation_progress (
         session_id, current_stage, progress_percent, start_date,
         expected_harvest_date, description
       )
       VALUES ($1, $2, $5, CURRENT_DATE, $3, $4)`,
      [
        sessionId,
        nextStage,
        updated.rows[0].harvest_date,
        `Spawn stage changed to ${nextStage}`,
        await getConfiguredProgressPercentForStage(client, session.mushroom_type_id, nextStage),
      ],
    );
    const stageMessages = {
       SPAWN_RESTING: {
         title: 'Phôi nấm đang được ủ',
         message: 'Phôi nấm của bạn đã chuyển sang giai đoạn ủ.',
       },
       MYCELIAL_DEVELOPMENT: {
         title: 'Tơ nấm đang phát triển',
         message: 'Phôi nấm đang phát triển tơ trước khi đưa vào khu nuôi trồng.',
       },
       THERMAL_SHOCK: {
         title: 'Phôi nấm đang sốc nhiệt',
         message: 'Phôi nấm đã chuyển từ ủ tơ sang sốc nhiệt.',
       },
       READY_FOR_CULTIVATION: {
         title: 'Phôi nấm đã sẵn sàng',
         message: 'Phôi nấm đã sẵn sàng để bố trí vào khay nuôi trồng.',
       },
    };
    const notification = stageMessages[nextStage];
    await client.query(
       `INSERT INTO notifications (
          user_id, notification_type, title, message, reference_type, reference_id
        )
        VALUES ($1, 'CULTIVATION_STATUS', $2, $3, 'CULTIVATION_SESSION', $4)`,
       [session.user_id, notification.title, notification.message, sessionId],
    );
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function findAllCustomerSessions(userId, pagination, status) {
  const statusFilter = status === 'GROWING'
    ? "AND s.status NOT IN ('COMPLETED', 'CANCELLED')"
    : status === 'COMPLETED' ? "AND s.status = 'COMPLETED'" : '';
  const count = await pool.query(
    `SELECT COUNT(*)::integer AS total
     FROM cultivation_sessions s
     INNER JOIN order_items oi ON oi.order_item_id = s.order_item_id
     INNER JOIN orders o ON o.order_id = oi.order_id
     WHERE o.user_id = $1 ${statusFilter}`,
    [userId],
  );
  const result = await pool.query(
  `SELECT s.session_id, o.order_id, s.status, s.harvest_status, s.start_at, s.end_at,
            mt.name AS mushroom_name, oi.quantity AS tray_quantity,
            COALESCE((
              SELECT json_agg(json_build_object(
                'session_tray_id', st.session_tray_id,
                'tray_id', t.tray_id,
                'tray_code', t.tray_code,
                'assignment_status', st.status,
                'tray_status', CASE WHEN st.status = 'ACTIVE' THEN t.status END,
                'room_name', CASE WHEN st.status = 'ACTIVE' THEN r.room_name END,
                'floor_id', CASE WHEN st.status = 'ACTIVE' THEN f.floor_id END,
                'floor_name', CASE WHEN st.status = 'ACTIVE' THEN f.floor_name END,
                'floor_number', CASE WHEN st.status = 'ACTIVE' THEN f.floor_number END,
                'row_number', CASE WHEN st.status = 'ACTIVE' THEN p.row_number END,
                'column_number', CASE WHEN st.status = 'ACTIVE' THEN p.column_number END
              ) ORDER BY st.session_tray_id)
              FROM cultivation_session_trays st
              INNER JOIN cultivation_trays t ON t.tray_id = st.tray_id
              LEFT JOIN cultivation_rooms r ON r.room_id = t.room_id
              LEFT JOIN cultivation_floors f ON f.floor_id = t.floor_id
              LEFT JOIN tray_positions p ON p.position_id = t.position_id
              WHERE st.session_id = s.session_id
            ), '[]'::json) AS trays,
            COALESCE((
              SELECT json_agg(json_build_object(
                'progress_id', cp.progress_id,
                'stage', cp.current_stage,
                'progress', cp.progress_percent,
                'condition', cp.condition,
                'description', cp.description,
                'timestamp', cp.updated_at
              ) ORDER BY cp.updated_at ASC)
              FROM cultivation_progress cp
              WHERE cp.session_id = s.session_id
            ), '[]'::json) AS spawn_progress_history
     FROM cultivation_sessions s
     INNER JOIN order_items oi ON oi.order_item_id = s.order_item_id
     INNER JOIN orders o ON o.order_id = oi.order_id
     INNER JOIN mushroom_types mt ON mt.mushroom_type_id = s.mushroom_type_id
     WHERE o.user_id = $1 ${statusFilter}
     ORDER BY s.session_id DESC
     LIMIT $2 OFFSET $3`,
    [userId, pagination.limit, pagination.offset],
  );
  return { sessions: result.rows, total: count.rows[0].total };
}

async function findCustomerSessions(orderId, userId, isAdmin = false) {
  const ownerFilter = isAdmin ? '' : 'AND o.user_id = $2';
  const values = isAdmin ? [orderId] : [orderId, userId];
  const result = await pool.query(
    `SELECT s.session_id, s.mushroom_type_id, s.status, s.harvest_status,
            s.harvest_ready_at, s.start_at, s.end_at, s.harvest_date,
            s.harvest_date AS expected_harvest_date, s.duration_days,
            oi.order_item_id, oi.quantity AS tray_quantity, COALESCE((SELECT it.quantity::int FROM inventory_transactions it
             WHERE it.session_id = s.session_id AND it.transaction_type = 'OUT'
             ORDER BY it.transaction_id LIMIT 1),
             oi.quantity * COALESCE(
               (SELECT tr.spawn_count_per_tray FROM tray_reservations tr
                WHERE tr.order_item_id = oi.order_item_id
                ORDER BY tr.reservation_id DESC LIMIT 1),
               (SELECT config.spawn_count_per_tray FROM public.tray_spawn_configs config
                WHERE config.config_id = 1)
             )) AS spawn_quantity,
            mt.name AS mushroom_name, o.order_id,
            latest_progress.current_stage, latest_progress.progress_percent,
            latest_progress.updated_at AS progress_updated_at,
            hr.harvest_request_id, hr.harvest_method, hr.status AS harvest_request_status, hr.scheduled_at, hr.delivery_address,
            hr.completed_at AS handover_completed_at, shipment.shipment_id, shipment.status AS shipment_status,
            EXISTS (SELECT 1 FROM harvests h WHERE h.session_id = s.session_id) AS has_harvest,
            COALESCE((
              SELECT json_agg(json_build_object(
                'session_tray_id', st.session_tray_id,
                'tray_id', st.tray_id,
                'tray_code', t.tray_code,
                'status', st.status
              ) ORDER BY st.session_tray_id)
              FROM cultivation_session_trays st
              INNER JOIN cultivation_trays t ON t.tray_id = st.tray_id
              WHERE st.session_id = s.session_id AND st.status = 'ACTIVE'
            ), '[]'::json) AS assigned_trays,
            COALESCE((
              SELECT json_agg(json_build_object(
                'progress_id', cp.progress_id,
                'stage', cp.current_stage,
                'progress', cp.progress_percent,
                'condition', cp.condition,
                'description', cp.description,
                'timestamp', cp.updated_at
              ) ORDER BY cp.updated_at ASC)
              FROM cultivation_progress cp
              WHERE cp.session_id = s.session_id
            ), '[]'::json) AS spawn_progress_history
     FROM cultivation_sessions s
     INNER JOIN order_items oi ON oi.order_item_id = s.order_item_id
     INNER JOIN orders o ON o.order_id = oi.order_id
     INNER JOIN mushroom_types mt ON mt.mushroom_type_id = s.mushroom_type_id
     LEFT JOIN cultivation_progress latest_progress ON latest_progress.progress_id = (
       SELECT cp.progress_id
       FROM cultivation_progress cp
       WHERE cp.session_id = s.session_id
       ORDER BY cp.progress_id DESC
       LIMIT 1
     )
     LEFT JOIN harvest_requests hr ON hr.session_id = s.session_id AND hr.status <> 'CANCELLED'
     LEFT JOIN LATERAL (
       SELECT sh.shipment_id, sh.status FROM shipments sh
       WHERE sh.order_id = o.order_id AND sh.harvest_request_id = hr.harvest_request_id
       ORDER BY sh.shipment_id DESC LIMIT 1
     ) shipment ON TRUE
     WHERE o.order_id = $1 ${ownerFilter}
     ORDER BY s.session_id`,
    values,
  );
  if (result.rows.length === 0) {
    const order = await pool.query(
      `SELECT o.order_id FROM orders o WHERE o.order_id = $1 ${ownerFilter}`,
      values,
    );
    if (!order.rows[0]) throw new AppError('Order not found', 404);
  }
  return result.rows;
}

async function findCustomerProgress(orderId, userId, isAdmin = false) {
  const sessions = await findCustomerSessions(orderId, userId, isAdmin);
  if (sessions.length === 0) return [];
  const ownerFilter = isAdmin ? '' : 'AND o.user_id = $2';
  const values = isAdmin ? [orderId] : [orderId, userId];
  const result = await pool.query(
    `SELECT cp.progress_id, cp.session_id, cp.current_stage, cp.progress_percent,
            cp.start_date, cp.expected_harvest_date, cp.description, cp.updated_at,
            s.status, s.harvest_status, mt.name AS mushroom_name
     FROM cultivation_progress cp
     INNER JOIN cultivation_sessions s ON s.session_id = cp.session_id
     INNER JOIN order_items oi ON oi.order_item_id = s.order_item_id
     INNER JOIN orders o ON o.order_id = oi.order_id
     INNER JOIN mushroom_types mt ON mt.mushroom_type_id = s.mushroom_type_id
     WHERE o.order_id = $1 ${ownerFilter}
     ORDER BY cp.session_id, cp.progress_id`,
    values,
  );
  return result.rows;
}

async function findCustomerInspections(orderId, userId, inspectionId, isAdmin = false) {
  await findCustomerSessions(orderId, userId, isAdmin);
  const ownerFilter = isAdmin ? '' : 'AND o.user_id = $2';
  const values = isAdmin ? [orderId] : [orderId, userId];
  const inspectionParameter = values.length + 1;
  const inspectionFilter = inspectionId ? `AND si.inspection_id = $${inspectionParameter}` : '';
  if (inspectionId) values.push(inspectionId);
  const result = await pool.query(
    `SELECT si.inspection_id, si.session_id, si.stage, si.total_checked,
            si.normal_quantity, si.warning_quantity, si.abnormal_quantity,
            si.condition, si.notes, si.replacement_quantity, si.next_check_at,
            si.inspected_at, si.created_at, u.full_name AS inspected_by_name,
            COALESCE((
              SELECT json_agg(json_build_object(
                'image_id', sim.image_id,
                'image_url', sim.image_url,
                'caption', sim.caption,
                'created_at', sim.created_at
              ) ORDER BY sim.created_at, sim.image_id)
              FROM spawn_inspection_images sim
              WHERE sim.inspection_id = si.inspection_id
            ), '[]'::json) AS images
     FROM spawn_inspections si
     INNER JOIN cultivation_sessions s ON s.session_id = si.session_id
     INNER JOIN order_items oi ON oi.order_item_id = s.order_item_id
     INNER JOIN orders o ON o.order_id = oi.order_id
     INNER JOIN users u ON u.user_id = si.inspected_by
     WHERE o.order_id = $1 ${ownerFilter} ${inspectionFilter}
     ORDER BY si.inspected_at DESC, si.inspection_id DESC`,
    values,
  );
  return result.rows;
}

module.exports = {
  findAllForFarm,
  findByIdForFarm,
  createInspection,
  updateInspection,
  replaceAbnormalSpawn,
  findInspectionHistory,
  findInspectionForImage,
  createImage,
  changeStage,
  findAllCustomerSessions,
  findCustomerSessions,
  findCustomerProgress,
  findCustomerInspections,
};
