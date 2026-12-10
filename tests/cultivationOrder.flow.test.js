const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');

function loadModels(db) {
  const dbPath = require.resolve('../src/config/db');
  const reservationPath = require.resolve('../src/models/cultivationReservation.model');
  const orderPath = require.resolve('../src/models/order.model');
  const paymentPath = require.resolve('../src/models/payment.model');
  const client = {
    query: (query, values = []) => db.query(query, values),
    release: () => {},
  };

  delete require.cache[dbPath];
  delete require.cache[reservationPath];
  delete require.cache[orderPath];
  delete require.cache[paymentPath];
  require.cache[dbPath] = {
    exports: {
      connect: async () => client,
      query: (query, values = []) => db.query(query, values),
    },
  };

  return {
    orderModel: require('../src/models/order.model'),
    paymentModel: require('../src/models/payment.model'),
  };
}

test('creates a session and consumes tray and spawn holds after PayOS payment on the current schema', async (t) => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE users (user_id INTEGER PRIMARY KEY, email TEXT, full_name TEXT);
      INSERT INTO users VALUES (7, 'customer@example.test', 'Customer');
      CREATE TABLE rental_packages (
        package_id SERIAL PRIMARY KEY,
        package_name VARCHAR NOT NULL,
        duration_days INTEGER NOT NULL,
        price NUMERIC NOT NULL,
        status VARCHAR NOT NULL
      );
      CREATE TABLE mushroom_types (
        mushroom_type_id SERIAL PRIMARY KEY,
        name VARCHAR NOT NULL,
        growing_days INTEGER NOT NULL,
        price NUMERIC NOT NULL,
        status VARCHAR NOT NULL
      );
      CREATE TABLE cultivation_progress_configs (
        mushroom_type_id INTEGER NOT NULL,
        stage_code TEXT NOT NULL,
        progress_percent SMALLINT NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE
      );
      CREATE TABLE cultivation_floors (
        floor_id SERIAL PRIMARY KEY,
        room_id INTEGER NOT NULL DEFAULT 1,
        status VARCHAR NOT NULL
      );
      CREATE TABLE tray_positions (
        position_id SERIAL PRIMARY KEY, floor_id INTEGER, room_id INTEGER,
        status TEXT NOT NULL DEFAULT 'ACTIVE'
      );
      CREATE TABLE iot_auto_control_configs (
        id SERIAL PRIMARY KEY, floor_id INTEGER, config_source TEXT,
        mushroom_type_id INTEGER, profile_approved BOOLEAN, source_profiles JSONB
      );
      CREATE TABLE cultivation_trays (
        tray_id SERIAL PRIMARY KEY,
        floor_id INTEGER,
        room_id INTEGER NOT NULL DEFAULT 1,
        position_id INTEGER,
        status VARCHAR NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE orders (
        order_id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        subtotal NUMERIC NOT NULL DEFAULT 0,
        discount NUMERIC NOT NULL DEFAULT 0,
        shipping_fee NUMERIC NOT NULL DEFAULT 0,
        total_amount NUMERIC NOT NULL DEFAULT 0,
        status VARCHAR NOT NULL DEFAULT 'PENDING',
        payment_status VARCHAR NOT NULL DEFAULT 'UNPAID',
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE order_items (
        order_item_id SERIAL PRIMARY KEY,
        order_id INTEGER NOT NULL,
        rental_package_id INTEGER,
        mushroom_type_id INTEGER,
        quantity INTEGER NOT NULL,
        unit_price NUMERIC NOT NULL,
        total_price NUMERIC NOT NULL
      );
      CREATE TABLE tray_reservations (
        reservation_id SERIAL PRIMARY KEY,
        order_item_id INTEGER NOT NULL,
        quantity INTEGER NOT NULL,
        spawn_quantity INTEGER NOT NULL,
        spawn_count_per_tray INTEGER NOT NULL DEFAULT 2,
        status VARCHAR NOT NULL DEFAULT 'HELD',
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        released_at TIMESTAMPTZ,
        CHECK (spawn_quantity = quantity * spawn_count_per_tray)
      );
      CREATE TABLE tray_spawn_configs (
        config_id SMALLINT PRIMARY KEY DEFAULT 1,
        spawn_count_per_tray INTEGER NOT NULL DEFAULT 2,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CHECK (config_id = 1),
        CHECK (spawn_count_per_tray > 0)
      );
      INSERT INTO tray_spawn_configs VALUES (1, 2, now());
      CREATE TABLE spawn_inventory (
        inventory_id SERIAL PRIMARY KEY,
        mushroom_type_id INTEGER NOT NULL UNIQUE,
        quantity NUMERIC NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE payments (
        payment_id SERIAL PRIMARY KEY,
        order_id INTEGER NOT NULL,
        amount NUMERIC NOT NULL,
        payment_method VARCHAR NOT NULL,
        transaction_code VARCHAR,
        status VARCHAR NOT NULL DEFAULT 'PENDING',
        paid_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        payos_payment_link_id TEXT,
        payos_checkout_url TEXT,
        payos_qr_code TEXT,
        expires_at TIMESTAMPTZ
      );
      CREATE TABLE cultivation_sessions (
        session_id SERIAL PRIMARY KEY,
        mushroom_type_id INTEGER NOT NULL,
        start_at TIMESTAMPTZ NOT NULL,
        duration_days INTEGER NOT NULL,
        status VARCHAR NOT NULL,
        harvest_date DATE,
        order_item_id INTEGER NOT NULL
      );
      CREATE TABLE inventory_transactions (
        transaction_id SERIAL PRIMARY KEY,
        inventory_id INTEGER NOT NULL,
        session_id INTEGER,
        transaction_type VARCHAR NOT NULL,
        quantity NUMERIC NOT NULL,
        quantity_before NUMERIC NOT NULL,
        quantity_after NUMERIC NOT NULL,
        notes TEXT
      );
      CREATE TABLE cultivation_session_trays (
        session_tray_id SERIAL PRIMARY KEY,
        session_id INTEGER NOT NULL,
        tray_id INTEGER NOT NULL,
        status VARCHAR NOT NULL
      );
      CREATE TABLE cultivation_progress (
        progress_id SERIAL PRIMARY KEY,
        session_id INTEGER NOT NULL,
        current_stage VARCHAR NOT NULL,
        progress_percent NUMERIC NOT NULL,
        start_date DATE,
        expected_harvest_date DATE,
        description TEXT
      );
      CREATE TABLE notifications (
        notification_id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        notification_type VARCHAR NOT NULL,
        title VARCHAR NOT NULL,
        message TEXT NOT NULL,
        reference_type VARCHAR,
        reference_id INTEGER
      );

      INSERT INTO rental_packages (package_name, duration_days, price, status)
      VALUES ('Basic', 15, 80, 'ACTIVE'), ('Standard', 20, 100, 'ACTIVE');
      INSERT INTO mushroom_types (name, growing_days, price, status)
      VALUES ('Oyster', 12, 20, 'ACTIVE');
      INSERT INTO cultivation_floors (status) VALUES ('ACTIVE');
      INSERT INTO tray_positions(floor_id,room_id) VALUES(1,1),(1,1);
      INSERT INTO iot_auto_control_configs(floor_id,config_source,profile_approved,source_profiles)
        VALUES(1,'FLOOR',true,'[{"mushroom_type_id":1}]');
      INSERT INTO cultivation_trays (floor_id, position_id, status) VALUES (1, 1, 'AVAILABLE'), (1, 2, 'AVAILABLE');
      INSERT INTO spawn_inventory (mushroom_type_id, quantity) VALUES (1, 10);
    `);

    await db.exec(require('node:fs').readFileSync('migrations/043_email_outbox.sql', 'utf8'));
    const { paymentModel } = loadModels(db);
    delete require.cache[require.resolve('../src/services/order.service')];
    const orderService = require('../src/services/order.service');
    const order = await orderService.createCultivationOrder(7, {
      mushroomTypeId: 1,
      quantity: 2,
      holdMinutes: 15,
    });
    assert.equal(order.items[0].rental_package_id, 2);
    assert.equal(order.items[0].package_name, 'Standard');
    const held = await db.query('SELECT quantity, spawn_quantity, status FROM tray_reservations');
    assert.deepEqual(held.rows[0], { quantity: 2, spawn_quantity: 4, status: 'HELD' });

    await db.query(`INSERT INTO order_items (order_id, mushroom_type_id, quantity, unit_price, total_price)
      VALUES ($1, 1, 3, 25, 75)`, [order.order_id]);
    await db.query('UPDATE orders SET subtotal = 315, total_amount = 315 WHERE order_id = $1', [order.order_id]);
    const { payment } = await paymentModel.createOrGetPayosPayment(order.order_id, 7, 15);
    assert.equal(
      Number(payment.expires_at_epoch),
      Math.floor(new Date(payment.expires_at).getTime() / 1000),
    );
    await db.query(
      `INSERT INTO cultivation_progress_configs
       (mushroom_type_id, stage_code, progress_percent)
       VALUES (1, 'SPAWN_PENDING', 8)`,
    );
    assert.equal((await db.query('SELECT * FROM email_outbox')).rows.length, 0);
    const failedAttempt = await paymentModel.markPayosPaymentAsPaid(payment.payment_id, 314, 'PAYOS-1');
    assert.equal(failedAttempt, null);
    assert.equal((await db.query('SELECT * FROM email_outbox')).rows.length, 0);
    const paid = await paymentModel.markPayosPaymentAsPaid(payment.payment_id, 315, 'PAYOS-1');
    assert.equal(paid.status, 'PAID');
    await paymentModel.markPayosPaymentAsPaid(payment.payment_id, 315, 'PAYOS-1');
    const initialProgress = await db.query(
      `SELECT cp.progress_percent
       FROM cultivation_progress cp
       INNER JOIN cultivation_sessions s ON s.session_id = cp.session_id
       WHERE cp.current_stage = 'SPAWN_PENDING'
       ORDER BY s.session_id`,
    );
    assert.ok(initialProgress.rows.length > 0);
    assert.ok(initialProgress.rows.every((row) => Number(row.progress_percent) === 8));
    const { rows: receipts } = await db.query('SELECT * FROM email_outbox');
    assert.equal(receipts.length, 1);
    const [receipt] = receipts;
    assert.equal(receipt.recipient, 'customer@example.test');
    assert.equal(receipt.status, 'PENDING');
    assert.equal(receipt.reference_id, payment.payment_id);
    assert.equal(receipt.payload.totalAmount, '315');
    assert.deepEqual(receipt.payload.items, [
      { name: 'Standard - Oyster', quantity: 2, unitPrice: '120', subtotal: '240' },
      { name: 'Oyster', quantity: 3, unitPrice: '25', subtotal: '75' },
    ]);

    let smtpAvailable = false;
    t.mock.method(require('../src/services/email.service'), 'sendOutboxEmail', async () => {
      if (!smtpAvailable) throw Object.assign(new Error('SMTP rejected'), { responseCode: 451 });
      return { accepted: ['customer@example.test'] };
    });
    const worker = require('../src/services/emailOutbox.worker');
    await worker.run();
    assert.equal((await db.query('SELECT status FROM payments')).rows[0].status, 'PAID');
    assert.equal((await db.query('SELECT status FROM email_outbox')).rows[0].status, 'FAILED');
    smtpAvailable = true;
    await db.exec('UPDATE email_outbox SET next_attempt_at = CURRENT_TIMESTAMP');
    await worker.run();
    assert.deepEqual((await db.query('SELECT status, attempts FROM email_outbox')).rows, [{ status: 'SENT', attempts: 2 }]);

    const inventory = await db.query('SELECT quantity FROM spawn_inventory WHERE inventory_id = 1');
    const reservation = await db.query('SELECT status FROM tray_reservations');
    const trays = await db.query("SELECT COUNT(*)::int AS count FROM cultivation_trays WHERE status = 'OCCUPIED'");
    const transactions = await db.query("SELECT transaction_type, quantity FROM inventory_transactions");
    const orderState = await db.query('SELECT status, payment_status FROM orders WHERE order_id = 1');
    const sessionState = await db.query('SELECT status, duration_days FROM cultivation_sessions WHERE order_item_id = 1');
    assert.equal(Number(inventory.rows[0].quantity), 6);
    assert.equal(reservation.rows[0].status, 'CONSUMED');
    assert.equal(trays.rows[0].count, 0);
    assert.equal(sessionState.rows[0].status, 'PENDING');
    assert.equal(sessionState.rows[0].duration_days, 20);
    assert.equal(transactions.rows[0].transaction_type, 'OUT');
    assert.equal(Number(transactions.rows[0].quantity), 4);
    assert.deepEqual(orderState.rows[0], { status: 'PROCESSING', payment_status: 'PAID' });
  } finally {
    await db.close();
  }
});
