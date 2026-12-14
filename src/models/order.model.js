const { publishOrderUpdate } = require('../socket');
const pool = require('../config/db');
const AppError = require('../utils/app-error');
const {
  assertCultivationCapacity,
  getAvailableCultivationTrayQuantity: getAvailableCultivationTrayQuantityFromDb,
  renewReservation,
  requiredSpawnForTrays,
  toHoldMinutes,
} = require('./cultivationReservation.model');
const traySpawnConfigModel = require('./traySpawnConfig.model');

const itemSummaryJoin = `
     LEFT JOIN LATERAL (
       SELECT string_agg(rp.package_name, ', ' ORDER BY oi.order_item_id) AS package_name,
              string_agg(mt.name, ', ' ORDER BY oi.order_item_id) AS mushroom_name,
              SUM(oi.quantity)::int AS quantity,
              SUM(oi.total_price) AS total_price
       FROM order_items oi
       LEFT JOIN rental_packages rp ON rp.package_id = oi.rental_package_id
       LEFT JOIN mushroom_types mt ON mt.mushroom_type_id = oi.mushroom_type_id
       WHERE oi.order_id = o.order_id
     ) item_summary ON TRUE`;

async function findAllForAdmin({ limit, offset }) {
  const [result, count] = await Promise.all([
    pool.query(
      `SELECT o.order_id, o.user_id AS customer_id, u.full_name AS customer_name,
              u.email AS customer_email, o.subtotal, o.discount, o.shipping_fee,
              o.total_amount, o.status, o.payment_status, o.created_at, o.updated_at,
              item_summary.package_name, item_summary.mushroom_name,
              item_summary.quantity, item_summary.total_price
       FROM orders o
       LEFT JOIN users u ON u.user_id = o.user_id
       ${itemSummaryJoin}
       ORDER BY o.created_at DESC, o.order_id DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset],
    ),
    pool.query('SELECT COUNT(*)::int AS total FROM orders'),
  ]);
  return { orders: result.rows, total: count.rows[0].total };
}

async function findAllByUserId(userId) {
  const result = await pool.query(
    `SELECT o.order_id, o.user_id, o.subtotal, o.discount, o.shipping_fee, o.total_amount,
            o.status, o.payment_status, o.created_at, o.updated_at,
            item_summary.package_name, item_summary.mushroom_name, item_summary.total_price
     FROM orders o
     ${itemSummaryJoin}
     WHERE o.user_id = $1
     ORDER BY o.created_at DESC, o.order_id DESC`,
    [userId],
  );
  return result.rows;
}

async function findByIdForUser(orderId, userId) {
  const result = await pool.query(
    `SELECT o.order_id, o.user_id, o.subtotal, o.discount, o.shipping_fee,
          o.total_amount, o.status, o.payment_status, o.created_at, o.updated_at,
            oi.order_item_id, oi.rental_package_id,
            oi.mushroom_type_id, oi.quantity, oi.unit_price, oi.total_price,
            rp.package_name, mt.name AS mushroom_name, mt.image_url,
            cs.session_id, cs.status AS cultivation_status,
            cs.start_at AS cultivation_start_at, cs.harvest_date
     FROM orders o
     LEFT JOIN order_items oi ON oi.order_id = o.order_id
     LEFT JOIN rental_packages rp ON rp.package_id = oi.rental_package_id
     LEFT JOIN mushroom_types mt ON mt.mushroom_type_id = oi.mushroom_type_id
     LEFT JOIN LATERAL (
       SELECT session_id, status, start_at, harvest_date
       FROM cultivation_sessions
       WHERE order_item_id = oi.order_item_id
       ORDER BY session_id DESC
       LIMIT 1
     ) cs ON TRUE
     WHERE o.order_id = $1 AND o.user_id = $2
     ORDER BY oi.order_item_id`,
    [orderId, userId],
  );

  if (result.rows.length === 0) return null;

  const firstRow = result.rows[0];
  return {
    order_id: firstRow.order_id,
    user_id: firstRow.user_id,
    subtotal: firstRow.subtotal,
    discount: firstRow.discount,
    shipping_fee: firstRow.shipping_fee,
    total_amount: firstRow.total_amount,
    status: firstRow.status,
    payment_status: firstRow.payment_status,
    created_at: firstRow.created_at,
    updated_at: firstRow.updated_at,
    items: result.rows
      .filter((row) => row.order_item_id !== null)
      .map((row) => ({
        order_item_id: row.order_item_id,
        rental_package_id: row.rental_package_id,
        mushroom_type_id: row.mushroom_type_id,
        package_name: row.package_name,
        mushroom_name: row.mushroom_name,
        image_url: row.image_url,
        session_id: row.session_id,
        cultivation_status: row.cultivation_status,
        cultivation_start_at: row.cultivation_start_at,
        harvest_date: row.harvest_date,
        quantity: row.quantity,
        unit_price: row.unit_price,
        total_price: row.total_price,
      })),
  };
}

async function cancelOrderForUser(orderId, userId) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const orderResult = await client.query(
      `SELECT order_id, status, payment_status
       FROM orders
       WHERE order_id = $1 AND user_id = $2
       FOR UPDATE`,
      [orderId, userId],
    );
    const order = orderResult.rows[0];
    if (!order) throw new AppError('Order not found', 404);
    if (order.status !== 'PENDING') {
      throw new AppError('Only pending orders can be cancelled', 409);
    }
    if (!['UNPAID', 'PENDING', 'FAILED'].includes(order.payment_status)) {
      throw new AppError('Only unpaid orders or orders with failed payment can be cancelled', 409);
    }

    if (order.payment_status === 'PENDING') {
      await client.query(
        `UPDATE payments
         SET status = 'CANCELLED'
         WHERE order_id = $1 AND status = 'PENDING'`,
        [orderId],
      );
    }

    await client.query(
      `UPDATE tray_reservations
       SET status = 'RELEASED', released_at = CURRENT_TIMESTAMP
       WHERE status = 'HELD'
         AND order_item_id IN (
           SELECT order_item_id FROM order_items WHERE order_id = $1
         )`,
      [orderId],
    );

    const updateResult = await client.query(
      `UPDATE orders
       SET status = 'CANCELLED'${order.payment_status === 'PENDING' ? ", payment_status = 'FAILED'" : ''}
       WHERE order_id = $1 AND user_id = $2
       RETURNING order_id, user_id, subtotal, discount, shipping_fee,
                 total_amount, status, payment_status, created_at, updated_at`,
      [orderId, userId],
    );

    await client.query('COMMIT');
    publishOrderUpdate(userId, orderId);
    return updateResult.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function createCultivationOrder({
  userId,
  mushroomTypeId,
  quantity,
  holdMinutes,
}) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const mushroomResult = await client.query(
      `SELECT mushroom_type_id, name, growing_days, price, status
       FROM mushroom_types
       WHERE mushroom_type_id = $1
       FOR SHARE`,
      [mushroomTypeId],
    );
    const mushroomType = mushroomResult.rows[0];
    if (!mushroomType) throw new AppError('Mushroom type not found', 404);
    if (mushroomType.status !== 'ACTIVE') throw new AppError('Mushroom type is not available', 400);
    const growingDays = Number(mushroomType.growing_days);
    if (!Number.isInteger(growingDays) || growingDays < 7 || growingDays > 15) {
      throw new AppError('Automatic package selection requires mushroom growing_days between 7 and 15', 400);
    }
    const durationDays = growingDays <= 9 ? 15 : 20;
    const packageResult = await client.query(
      `SELECT package_id, package_name, duration_days, price, status
       FROM rental_packages
       WHERE duration_days = $1 AND status = 'ACTIVE'
       ORDER BY package_id
       LIMIT 1
       FOR SHARE`,
      [durationDays],
    );
    const rentalPackage = packageResult.rows[0];
    if (!rentalPackage) {
      throw new AppError(`No active ${durationDays}-day cultivation package is available`, 400);
    }

    const spawnConfig = await traySpawnConfigModel.findCurrent(client, true);
    if (!spawnConfig) throw new AppError('Tray spawn config not found', 500);
    const spawnCountPerTray = Number(spawnConfig.spawn_count_per_tray);
    const spawnQuantity = requiredSpawnForTrays(quantity, spawnCountPerTray);
    await assertCultivationCapacity(client, {
      orderItemId: 0,
      mushroomTypeId,
      trayQuantity: quantity,
      spawnQuantity,
    });

    const packagePrice = rentalPackage.price;
    const orderResult = await client.query(
      `INSERT INTO orders (user_id, subtotal, total_amount)
       VALUES (
         $1,
         ($2::numeric + $3::numeric) * $4::integer,
         ($2::numeric + $3::numeric) * $4::integer
       )
       RETURNING order_id, user_id, subtotal, discount, shipping_fee,
             total_amount, status, payment_status, created_at, updated_at`,
      [userId, packagePrice, mushroomType.price, quantity],
    );
    const order = orderResult.rows[0];

    const itemResult = await client.query(
      `INSERT INTO order_items (
         order_id, rental_package_id, mushroom_type_id,
         quantity, unit_price, total_price
       )
       VALUES (
         $1, $2, $3, $4,
         $5::numeric + $6::numeric,
         ($5::numeric + $6::numeric) * $4::integer
       )
       RETURNING order_item_id, order_id, rental_package_id,
                 mushroom_type_id, quantity, unit_price, total_price`,
      [
        order.order_id,
        rentalPackage.package_id,
        mushroomTypeId,
        quantity,
        packagePrice,
        mushroomType.price,
      ],
    );

    await renewReservation(client, {
      orderItemId: itemResult.rows[0].order_item_id,
      trayQuantity: quantity,
      spawnQuantity,
      spawnCountPerTray,
      holdMinutes: toHoldMinutes(holdMinutes),
    });

    await client.query('COMMIT');
    publishOrderUpdate(userId, order.order_id);
    return {
      ...order,
      items: [{
        ...itemResult.rows[0],
        package_name: rentalPackage.package_name,
        mushroom_name: mushroomType.name,
      }],
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function getAvailableCultivationTrayQuantity() {
  return getAvailableCultivationTrayQuantityFromDb(pool);
}

module.exports = {
  findAllForAdmin,
  findAllByUserId,
  findByIdForUser,
  cancelOrderForUser,
  createCultivationOrder,
  getAvailableCultivationTrayQuantity,
};
