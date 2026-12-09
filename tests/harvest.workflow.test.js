const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const migration = require('node:fs').readFileSync('migrations/037_harvest_workflow_v2.sql', 'utf8');
const pendingDeliveryMigration = require('node:fs').readFileSync('migrations/038_pending_harvest_delivery_confirmation.sql', 'utf8');

const lifecycleMigration = require('node:fs').readFileSync('migrations/041_decouple_harvest_and_shipment.sql', 'utf8');
const shipmentHistoryMigration = require('node:fs').readFileSync('migrations/042_keep_cancelled_shipment_history.sql', 'utf8');

function nextPickup(days = 1) {
  const date = new Date(Date.now() + 7 * 3600000);
  date.setUTCDate(date.getUTCDate() + days);
  return `${date.toISOString().slice(0, 10)}T09:00:00+07:00`;
}

async function setupDatabase({ migrate = true, decouple = true } = {}) {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE users (
      user_id SERIAL PRIMARY KEY,
      full_name TEXT NOT NULL, address TEXT DEFAULT 'Profile address', phone TEXT, email TEXT,
      role_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'ACTIVE'
    );
    CREATE TABLE mushroom_types (
      mushroom_type_id SERIAL PRIMARY KEY,
      name TEXT NOT NULL
    );
    CREATE TABLE orders (
      order_id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(user_id),
      status TEXT NOT NULL DEFAULT 'PROCESSING'
    );
    CREATE TABLE order_items (
      order_item_id SERIAL PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(order_id)
    );
    CREATE TABLE cultivation_sessions (
      session_id SERIAL PRIMARY KEY,
      order_item_id INTEGER NOT NULL REFERENCES order_items(order_item_id),
      mushroom_type_id INTEGER NOT NULL REFERENCES mushroom_types(mushroom_type_id),
      status TEXT NOT NULL,
      harvest_status TEXT NOT NULL DEFAULT 'NOT_READY',
      end_at TIMESTAMPTZ,
      harvest_ready_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE cultivation_trays (
      tray_id SERIAL PRIMARY KEY,
      status TEXT NOT NULL
    );
    CREATE TABLE cultivation_session_trays (
      session_tray_id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES cultivation_sessions(session_id),
      tray_id INTEGER NOT NULL REFERENCES cultivation_trays(tray_id),
      notes TEXT,
      status TEXT NOT NULL
    );
    CREATE TABLE cultivation_issues (issue_id SERIAL PRIMARY KEY, session_tray_id INTEGER, issue_type TEXT, severity TEXT, status TEXT);
    CREATE TABLE cultivation_progress (
      progress_id SERIAL PRIMARY KEY,
      session_id INTEGER,
      current_stage TEXT,
      progress_percent NUMERIC NOT NULL DEFAULT 0,
      start_date DATE,
      expected_harvest_date DATE,
      condition TEXT,
      description TEXT,
      updated_at TIMESTAMPTZ
    );
    CREATE TABLE cultivation_progress_configs (
      mushroom_type_id INTEGER NOT NULL,
      stage_code TEXT NOT NULL,
      progress_percent SMALLINT NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      UNIQUE (mushroom_type_id, stage_code)
    );
    CREATE TABLE harvest_requests (
      harvest_request_id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL UNIQUE REFERENCES cultivation_sessions(session_id),
      harvest_method TEXT NOT NULL,
      scheduled_at TIMESTAMPTZ,
      status TEXT NOT NULL DEFAULT 'PENDING',
      customer_note TEXT,
      confirmed_at TIMESTAMPTZ,
      confirmed_by INTEGER REFERENCES users(user_id),
      completed_at TIMESTAMPTZ
    );
    CREATE TABLE harvests (
      harvest_id SERIAL PRIMARY KEY,
      session_id INTEGER UNIQUE REFERENCES cultivation_sessions(session_id),
      harvest_request_id INTEGER REFERENCES harvest_requests(harvest_request_id),
      session_tray_id INTEGER,
      harvested_by INTEGER REFERENCES users(user_id),
      harvest_date DATE,
      status TEXT NOT NULL DEFAULT 'PLANNED',
      total_weight_kg NUMERIC CHECK (total_weight_kg IS NULL OR total_weight_kg >= 0),
      usable_weight_kg NUMERIC CHECK (usable_weight_kg IS NULL OR usable_weight_kg >= 0),
      rejected_weight_kg NUMERIC CHECK (rejected_weight_kg IS NULL OR rejected_weight_kg >= 0),
      quality_grade TEXT,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT chk_harvests_weight_classification CHECK (
        total_weight_kg IS NULL OR usable_weight_kg IS NULL OR rejected_weight_kg IS NULL
        OR usable_weight_kg + rejected_weight_kg = total_weight_kg
      )
    );
    CREATE TABLE shipments (
      shipment_id SERIAL PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(order_id),
      address TEXT NOT NULL,
      recipient_name TEXT NOT NULL,
      recipient_phone TEXT NOT NULL,
      shipping_fee NUMERIC NOT NULL DEFAULT 0,
      carrier TEXT,
      tracking_code TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING',
      shipped_at TIMESTAMPTZ,
      delivered_at TIMESTAMPTZ
    );
    CREATE TABLE notifications (
      notification_id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL,
      notification_type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      created_by INTEGER,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      reference_type TEXT,
      reference_id INTEGER
    );

    INSERT INTO users (user_id, full_name, phone, role_id, status)
    VALUES
      (1, 'Farm Operator', '0900000001', 2, 'ACTIVE'),
      (2, 'Second Farm Operator', '0900000002', 2, 'ACTIVE'),
      (3, 'Customer', '0900000003', 3, 'ACTIVE'),
      (4, 'Inactive Farm Operator', '0900000004', 2, 'INACTIVE'),
      (5, 'Admin', '0900000005', 1, 'ACTIVE');
    INSERT INTO mushroom_types (mushroom_type_id, name) VALUES (1, 'Oyster Mushroom');
    INSERT INTO orders (order_id, user_id, status) VALUES (1, 3, 'PROCESSING'), (2, 3, 'PROCESSING'), (3, 3, 'PROCESSING');
    INSERT INTO order_items (order_item_id, order_id) VALUES (1, 1), (2, 2), (3, 3), (4, 1);
    INSERT INTO cultivation_sessions (
      session_id, order_item_id, mushroom_type_id, status, harvest_status
    ) VALUES
      (1, 1, 1, 'HARVEST_READY', 'HARVEST_READY'),
      (2, 2, 1, 'HARVEST_READY', 'HARVEST_READY'),
      (3, 3, 1, 'CULTIVATING', 'NOT_READY');
    INSERT INTO cultivation_trays (tray_id, status) VALUES (1, 'OCCUPIED');
    INSERT INTO cultivation_session_trays (session_id, tray_id, status) VALUES (1, 1, 'ACTIVE');
  `);
  await db.exec(require('node:fs').readFileSync(require('node:path').join(__dirname, '../migrations/029_harvest_request_delivery_address.sql'), 'utf8'));
  if (migrate) {
    await db.exec(migration);
    if (decouple) {
      await db.exec(lifecycleMigration);
      await db.exec(shipmentHistoryMigration);
    }
  }
  return db;
}

function loadModels(db) {
  const dbPath = require.resolve('../src/config/db');
  const harvestPath = require.resolve('../src/models/harvest.model');
  const requestPath = require.resolve('../src/models/harvestRequest.model');
  const harvestServicePath = require.resolve('../src/services/harvest.service');
  const pool = {
    connect: async () => ({
      query: (query, values = []) => db.query(query, values),
      release: () => {},
    }),
    query: (query, values = []) => db.query(query, values),
  };

  delete require.cache[dbPath];
  delete require.cache[harvestPath];
  delete require.cache[require.resolve('../src/models/shipment.model')];
  delete require.cache[require.resolve('../src/services/shipment.service')];
  delete require.cache[requestPath];
  delete require.cache[harvestServicePath];
  delete require.cache[require.resolve('../src/services/harvestRequest.service')];
  require.cache[dbPath] = { exports: pool };
  return {
    shipment: require('../src/models/shipment.model'),
    shipmentService: require('../src/services/shipment.service'),
    harvest: require('../src/models/harvest.model'),
    harvestRequest: require('../src/models/harvestRequest.model'),
    harvestRequestService: require('../src/services/harvestRequest.service'),
    harvestService: require('../src/services/harvest.service'),
  };
}


test('customer receiving selections and method changes notify all active farm operators', async () => {
  const db = await setupDatabase();
  try {
    const { harvestRequest } = loadModels(db);
    const customer = { user_id: 3, role_id: 3 };
    const request = await harvestRequest.create(1, {
      harvestMethod: 'PICKUP',
      scheduledAt: nextPickup(),
    }, customer);

    const selectedNotifications = (await db.query(
      `SELECT user_id, title, message FROM notifications
       WHERE reference_type = 'CULTIVATION_SESSION' AND reference_id = 1
         AND user_id IN (1, 2, 4)
       ORDER BY user_id`,
    )).rows;
    assert.deepEqual(selectedNotifications.map(({ user_id }) => user_id), [1, 2]);
    assert.equal(selectedNotifications[0].title, 'Khách hàng đã chọn phương thức nhận nấm');
    assert.match(selectedNotifications[0].message, /đến hái tại trang trại/);

    await harvestRequest.update(request.harvest_request_id, {
      harvestMethod: 'PICKUP',
      scheduledAt: nextPickup(2),
    }, customer);
    assert.equal(
      (await db.query(
        `SELECT COUNT(*)::int AS count FROM notifications WHERE user_id IN (1, 2, 4)`,
      )).rows[0].count,
      2,
    );

    await harvestRequest.update(request.harvest_request_id, {
      harvestMethod: 'DELIVERY',
    }, customer);

    const operatorNotifications = (await db.query(
      `SELECT user_id, title, message FROM notifications
       WHERE reference_type = 'CULTIVATION_SESSION' AND reference_id = 1
         AND user_id IN (1, 2, 4)
       ORDER BY user_id, notification_id`,
    )).rows;
    assert.equal(operatorNotifications.length, 4);
    assert.deepEqual(operatorNotifications.map(({ user_id }) => user_id), [1, 1, 2, 2]);
    assert.deepEqual(operatorNotifications.map(({ title }) => title), [
      'Khách hàng đã chọn phương thức nhận nấm',
      'Khách hàng đã cập nhật phương thức nhận nấm',
      'Khách hàng đã chọn phương thức nhận nấm',
      'Khách hàng đã cập nhật phương thức nhận nấm',
    ]);
    assert.match(operatorNotifications[1].message, /giao hàng/);
    assert.match(operatorNotifications[3].message, /giao hàng/);
    assert.equal(
      (await db.query(
        `SELECT COUNT(*)::int AS count FROM notifications WHERE user_id = 3`,
      )).rows[0].count,
      3,
    );
  } finally {
    await db.close();
  }
});

test('pickup completes cultivation and converts to delivery exactly once', async () => {
  const db = await setupDatabase();
  try {
    const { harvest, harvestRequest, harvestService, harvestRequestService, shipmentService } = loadModels(db);
    const pickup = { harvestMethod: 'PICKUP', scheduledAt: nextPickup(), customerNote: 'Bring a basket' };
    const request = await harvestRequest.create(1, pickup, customer);
    const completed = await harvestService.createHarvest({ sessionId: 1, ...weights }, 1);
    assert.equal(completed.status, 'COMPLETED');
    assert.equal(completed.quality_grade, null);
    const detail = await harvest.findById(completed.harvest_id);
    assert.equal(detail.harvest_method, 'PICKUP');
    assert.equal(detail.cultivation_status, 'COMPLETED');
    assert.equal(detail.harvest_request_status, 'COMPLETED');
    assert.ok(detail.completed_at);
    assert.equal(detail.confirmed_at, null);
    const completedProgress = (await db.query(`
        SELECT current_stage, progress_percent
        FROM cultivation_progress
        WHERE session_id = 1
        ORDER BY progress_id DESC
        LIMIT 1
      `)).rows[0];
    assert.equal(completedProgress.current_stage, 'COMPLETED');
    assert.equal(Number(completedProgress.progress_percent), 100);
    assert.equal((await harvest.findAllForAdmin({ status: 'COMPLETED', orderId: 1 })).total, 1);
    assert.equal((await harvest.findOrderHistory(1)).harvests[0].harvest.harvest_method, 'PICKUP');
    assert.deepEqual((await db.query(`
      SELECT st.status AS assignment, t.status AS tray
      FROM cultivation_session_trays st JOIN cultivation_trays t USING (tray_id) WHERE st.session_id = 1
    `)).rows, [{ assignment: 'RELEASED', tray: 'MAINTENANCE' }]);
    assert.equal((await db.query('SELECT * FROM shipments')).rows.length, 0);
    await assert.rejects(harvestService.createHarvest({ sessionId: 1, ...weights }, 1), { statusCode: 409 });

    const change = (data = delivery, actor = operator) => harvestRequestService.updateHarvestRequest(
      request.harvest_request_id, data, actor,
    );
    await assert.rejects(change(delivery, customer), { statusCode: 403 });
    await assert.rejects(change(delivery, { user_id: 4, role_id: 3 }), { statusCode: 403 });
    await db.exec("UPDATE users SET phone = 'invalid', address = NULL WHERE user_id = 3");
    await assert.rejects(change({ harvestMethod: 'DELIVERY' }), { statusCode: 400 });
    await assert.rejects(change(), { statusCode: 400 });
    await db.exec("UPDATE users SET phone = '0900000003' WHERE user_id = 3");
    const snapshot = () => db.query(`SELECT row_to_json(s) AS session, row_to_json(o) AS sale,
      row_to_json(h) AS harvest FROM cultivation_sessions s JOIN orders o USING (order_id)
      JOIN harvests h USING (session_id) WHERE s.session_id = 1`);
    const before = (await snapshot()).rows;
    await db.exec("ALTER TABLE shipments ADD CONSTRAINT blocked_conversion CHECK (address <> 'Farm Road 1')");
    await assert.rejects(change(), { code: '23514' });
    assert.equal((await harvest.findById(completed.harvest_id)).harvest_method, 'PICKUP');
    await db.exec('ALTER TABLE shipments DROP CONSTRAINT blocked_conversion');

    const converted = await change();
    assert.equal(converted.status, 'COMPLETED');
    assert.equal(converted.harvest_method, 'DELIVERY');
    assert.deepEqual(converted.completed_at, detail.completed_at);
    await assert.rejects(change(), { statusCode: 409 });
    await assert.rejects(shipmentService.createShipment({
      orderId: 1, address: 'Other address', recipientName: 'Customer', recipientPhone: '0900000003',
    }), { statusCode: 409 });
    assert.deepEqual((await snapshot()).rows, before);
    assert.deepEqual((await db.query('SELECT harvest_request_id, address, status FROM shipments')).rows, [
      { harvest_request_id: request.harvest_request_id, address: delivery.deliveryAddress, status: 'PENDING' },
    ]);

    const second = await harvestRequest.create(2, pickup, customer);
    await harvestService.createHarvest({ sessionId: 2, ...weights }, 1);
    const pickupConfirmation = { harvestMethod: 'PICKUP', pickupReceived: true };
    await assert.rejects(
      harvestRequestService.updateHarvestRequest(second.harvest_request_id, pickupConfirmation, customer),
      { statusCode: 403 },
    );
    const received = await harvestRequestService.updateHarvestRequest(second.harvest_request_id, pickupConfirmation, operator);
    assert.equal(received.confirmed_by, 1);
    assert.ok(received.confirmed_at);
    for (const actor of [operator, admin, customer]) {
      await assert.rejects(
        harvestRequestService.updateHarvestRequest(second.harvest_request_id, delivery, actor),
        { statusCode: actor === customer ? 403 : 409 },
      );
    }
  } finally { await db.close(); }
});

const customer = { user_id: 3, role_id: 3 };
const operator = { user_id: 1, role_id: 2 };
const admin = { user_id: 5, role_id: 1 };
const delivery = { harvestMethod: 'DELIVERY', deliveryAddress: 'Farm Road 1' };
const weights = { totalWeightKg: 5.2, usableWeightKg: 4.8, rejectedWeightKg: 0.4, notes: '' };

test('all authorized roles can switch in both directions until yield is submitted', async () => {
  const db = await setupDatabase();
  try {
    const { harvestRequestService } = loadModels(db);
    const pickup = { harvestMethod: 'PICKUP', scheduledAt: nextPickup() };
    const request = await harvestRequestService.createHarvestRequest({ sessionId: 1, ...pickup }, customer);
    const update = (data, actor) => harvestRequestService.updateHarvestRequest(request.harvest_request_id, data, actor);
    await db.query(`INSERT INTO harvests (session_id, harvest_request_id, status) VALUES (1, $1, 'PLANNED')`,
      [request.harvest_request_id]);
    await db.exec("UPDATE cultivation_sessions SET harvest_ready_at = CURRENT_TIMESTAMP - INTERVAL '2 days' WHERE session_id = 1");
    await assert.rejects(update({ ...delivery, roleId: 1, userId: 3 }, { role_id: 3, user_id: 4 }), { statusCode: 403 });
    for (const actor of [customer, operator, admin]) {
      assert.equal((await update(delivery, actor)).harvest_method, 'DELIVERY');
      assert.equal((await update(pickup, actor)).harvest_method, 'PICKUP');
    }
    await db.exec("UPDATE harvests SET status = 'IN_PROGRESS'; UPDATE cultivation_sessions SET status = 'HARVESTING' WHERE session_id = 1");
    assert.equal((await update(delivery, customer)).harvest_method, 'DELIVERY');
    assert.equal((await update(pickup, customer)).harvest_method, 'PICKUP');
    assert.equal((await db.query('SELECT * FROM shipments')).rows.length, 0);
    await db.exec('UPDATE harvests SET total_weight_kg = 0, usable_weight_kg = 0, rejected_weight_kg = 0');
    await assert.rejects(update(delivery, customer), { statusCode: 403, message: /after harvesting has been completed/ });
  } finally { await db.close(); }
});

test('staff switch completed harvests both ways and preserve shipment history', async () => {
  const db = await setupDatabase();
  try {
    const { harvestRequestService, harvestService, shipmentService } = loadModels(db);
    const pickup = { harvestMethod: 'PICKUP', scheduledAt: nextPickup() };
    const snapshots = () => db.query(`
      SELECT row_to_json(h) AS harvest, row_to_json(s) AS session, row_to_json(o) AS sale
      FROM harvests h JOIN cultivation_sessions s USING (session_id) JOIN orders o USING (order_id)
      ORDER BY s.session_id`);
    for (const [sessionId, actor] of [[1, admin], [2, operator]]) {
      const request = await harvestRequestService.createHarvestRequest({ sessionId, ...delivery }, customer);
      const change = (data, who = actor) => harvestRequestService.updateHarvestRequest(request.harvest_request_id, data, who);
      await harvestService.createHarvest({ sessionId, ...weights }, operator.user_id);
      const original = (await snapshots()).rows;
      const shipments = async () => (await db.query(
        'SELECT * FROM shipments WHERE order_id = $1 ORDER BY shipment_id', [sessionId],
      )).rows;
      const [pending] = await shipments();
      await assert.rejects(change(pickup, customer), { statusCode: 403, message: /after harvesting has been completed/ });
      assert.equal((await change(pickup)).status, 'COMPLETED');
      assert.deepEqual(await shipments(), [{ ...pending, status: 'CANCELLED' }]);
      assert.equal((await change(delivery)).status, 'COMPLETED');
      await assert.rejects(change(delivery), { statusCode: 409 });
      const [cancelled, replacement] = await shipments();
      assert.equal(cancelled.harvest_request_id, request.harvest_request_id);
      assert.equal(replacement.harvest_request_id, request.harvest_request_id);
      assert.equal(replacement.status, 'PENDING');
      await assert.rejects(db.query(`
        INSERT INTO shipments (order_id, address, recipient_name, recipient_phone, harvest_request_id)
        VALUES ($1, 'Road', 'Customer', '0900000003', $2)`, [sessionId, request.harvest_request_id]), { code: '23505' });

      await shipmentService.updateShipmentDetails(replacement.shipment_id, { carrier: 'GHN', shippingFee: 0 }, operator);
      await assert.rejects(change(pickup), { statusCode: 409, message: /after shipment handoff/ });
      await db.query("UPDATE shipments SET status = 'IN_TRANSIT' WHERE shipment_id = $1", [replacement.shipment_id]);
      await assert.rejects(change(pickup), { statusCode: 409 });
      await db.query("UPDATE shipments SET status = 'PENDING' WHERE shipment_id = $1", [replacement.shipment_id]);
      await assert.rejects(change(pickup), { statusCode: 409 });
      await db.query("UPDATE shipments SET status = 'SHIPPED' WHERE shipment_id = $1", [replacement.shipment_id]);
      await shipmentService.confirmReceived(replacement.shipment_id, customer);
      for (const who of [customer, operator, admin]) {
        await assert.rejects(change(pickup, who), { statusCode: who === customer ? 403 : 409 });
      }
      assert.deepEqual((await snapshots()).rows, original);
    }
  } finally { await db.close(); }
});

test('PICKUP uses the Vietnam calendar day of harvest readiness and the actual appointment time', async (t) => {
  const db = await setupDatabase();
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-26T03:00:00Z') });
  try {
    const { harvestRequestService } = loadModels(db);
    const pickup = (scheduledAt) => harvestRequestService.createHarvestRequest({
      sessionId: 1, harvestMethod: 'PICKUP', scheduledAt,
    }, customer);
    await db.exec(`
      SET TIME ZONE 'UTC';
      UPDATE cultivation_sessions SET status = 'CULTIVATING', harvest_ready_at = NULL WHERE session_id = 1;
    `);
    await assert.rejects(pickup('2026-11-28T09:00:00+07:00'), {
      statusCode: 409, message: 'Harvest readiness timestamp is missing or invalid',
    });
    await db.exec(`
      UPDATE cultivation_sessions SET harvest_ready_at = NULL WHERE session_id = 2;
      INSERT INTO cultivation_progress (session_id, current_stage, updated_at) VALUES
        (1, 'MATURATION', '2026-11-25T22:30:00Z'),
        (2, 'MATURATION', '2026-11-25T22:30:00Z'), (2, 'MATURATION', '2026-11-26T00:00:00Z');
      INSERT INTO notifications (user_id, notification_type, title, message, reference_type, reference_id, created_at)
      SELECT 3, 'OPERATOR_MESSAGE', 'Mushrooms ready for harvest',
             'Please choose pickup at the farm or external delivery.',
             'CULTIVATION_SESSION', session_id, '2026-11-25T22:30:00Z'
      FROM cultivation_sessions WHERE session_id IN (1, 2);
    `);
    const backfill = require('node:fs').readFileSync('migrations/039_backfill_harvest_ready_at.sql', 'utf8');
    await db.exec(backfill);
    assert.equal((await db.query('SELECT harvest_ready_at FROM cultivation_sessions WHERE session_id = 2')).rows[0].harvest_ready_at, null);

    await assert.rejects(pickup('2026-11-26T09:59:00+07:00'), { statusCode: 400 });
    await assert.rejects(pickup('2026-11-28T08:59:00+07:00'), { statusCode: 400 });
    await assert.rejects(pickup('2026-11-29T17:00:01+07:00'), { statusCode: 400 });
    await assert.rejects(pickup('2026-11-30T07:00:00+07:00'), { statusCode: 400 });

    for (const [input, expected] of [
      ['2026-11-26T10:00:00+07:00', '2026-11-26T03:00:00.000Z'],
      ['2026-11-28T09:00:00+07:00', '2026-11-28T02:00:00.000Z'],
      ['2026-11-28T09:00:00', '2026-11-28T02:00:00.000Z'],
      ['2026-11-29T10:00:00Z', '2026-11-29T10:00:00.000Z'],
    ]) {
      const request = await pickup(input);
      assert.equal(request.scheduled_at.toISOString(), expected);
      await harvestRequestService.cancelHarvestRequest(request.harvest_request_id, customer);
    }
  } finally { await db.close(); }
});

test('migration enforces one session per order on inserts and moves and preserves history', async () => {
  const db = await setupDatabase({ migrate: false });
  try {
    await db.exec("INSERT INTO cultivation_sessions (session_id, order_item_id, mushroom_type_id, status) VALUES (9, 4, 1, 'COMPLETED')");
    await assert.rejects(db.exec(migration), /Order 1 has multiple cultivation sessions/);
    await db.exec('ROLLBACK');
    assert.equal((await db.query('SELECT * FROM cultivation_sessions')).rows.length, 4);
    await db.exec('INSERT INTO orders (order_id, user_id) VALUES (4, 3); UPDATE order_items SET order_id = 4 WHERE order_item_id = 4');
    await db.exec(`
      UPDATE cultivation_sessions SET status = 'ACTIVE' WHERE session_id = 3;
      ALTER TABLE cultivation_sessions ADD CONSTRAINT chk_session_status CHECK (status IN (
        'PENDING', 'SPAWN_RESTING', 'MYCELIAL_DEVELOPMENT', 'READY_FOR_CULTIVATION',
        'CULTIVATING', 'HARVEST_READY', 'HARVESTING', 'COMPLETED', 'CANCELLED'
      )) NOT VALID;
    `);
    await db.exec(migration);
    assert.deepEqual(
      (await db.query('SELECT order_id, status, harvest_status FROM cultivation_sessions WHERE session_id = 3')).rows[0],
      { order_id: 3, status: 'CULTIVATING', harvest_status: 'NOT_READY' },
    );
    await assert.rejects(db.exec("UPDATE cultivation_sessions SET status = 'ACTIVE' WHERE session_id = 3"), { code: '23514' });
    assert.equal((await db.query('SELECT * FROM cultivation_sessions WHERE session_id = 9')).rows[0].order_id, 4);
    await db.exec('INSERT INTO order_items (order_item_id, order_id) VALUES (5, 1)');
    await assert.rejects(db.exec("INSERT INTO cultivation_sessions (session_id, order_item_id, mushroom_type_id, status) VALUES (10, 5, 1, 'PENDING')"), { code: '23505' });
    await assert.rejects(db.exec('UPDATE cultivation_sessions SET order_item_id = 5 WHERE session_id = 2'), { code: '23505' });
    await assert.rejects(db.exec('UPDATE order_items SET order_id = 1 WHERE order_item_id = 2'), { code: '23505' });
    await db.exec('INSERT INTO orders (order_id, user_id) VALUES (5, 3); UPDATE order_items SET order_id = 5 WHERE order_item_id = 2');
    assert.equal((await db.query('SELECT order_id FROM cultivation_sessions WHERE session_id = 2')).rows[0].order_id, 5);
    assert.equal((await db.query('SELECT * FROM cultivation_sessions')).rows.length, 4);
  } finally { await db.close(); }
});

test('request validates ownership, readiness, pickup schedule and address and preserves cancelled history', async () => {
  const db = await setupDatabase();
  try {
    const { harvestRequest, harvestService } = loadModels(db);
    await assert.rejects(harvestRequest.create(1, delivery, operator), { statusCode: 403 });
    await assert.rejects(harvestRequest.create(3, delivery, customer), { statusCode: 409 });
    await assert.rejects(harvestRequest.create(1, { harvestMethod: 'DELIVERY' }, customer), { statusCode: 400 });
    await assert.rejects(harvestRequest.create(1, { harvestMethod: 'PICKUP', scheduledAt: nextPickup(4) }, customer), { statusCode: 400 });

    const first = await harvestRequest.create(1, delivery, customer);
    assert.equal(first.delivery_address, delivery.deliveryAddress);
    await assert.rejects(harvestRequest.create(1, delivery, customer), { statusCode: 409 });
    await assert.rejects(harvestRequest.cancel(first.harvest_request_id, { user_id: 99, role_id: 3 }), { statusCode: 403 });
    assert.equal((await harvestRequest.cancel(first.harvest_request_id, customer)).status, 'CANCELLED');
    await assert.rejects(harvestRequest.cancel(first.harvest_request_id, customer), { statusCode: 409 });
    const second = await harvestRequest.create(1, { harvestMethod: 'PICKUP', scheduledAt: nextPickup() }, customer);
    assert.notEqual(first.harvest_request_id, second.harvest_request_id);
    assert.equal((await db.query('SELECT * FROM shipments')).rows.length, 0);
    await harvestService.createHarvest({ sessionId: 1, ...weights }, 1);
    await assert.rejects(harvestRequest.cancel(second.harvest_request_id, customer), { statusCode: 409 });
    assert.equal((await harvestRequest.findAllForAdmin()).total, 2);
  } finally { await db.close(); }
});

test('harvest validates readiness, weights and incidents and completes an existing in-progress harvest', async () => {
  const db = await setupDatabase();
  try {
    const { harvestService, harvestRequest } = loadModels(db);
    await assert.rejects(harvestService.createHarvest({ sessionId: 3, ...weights }, 1), { statusCode: 409 });
    await assert.rejects(harvestService.createHarvest({ sessionId: 1, ...weights }, 1), { statusCode: 409 });
    await harvestRequest.create(1, { harvestMethod: 'PICKUP', scheduledAt: nextPickup() }, customer);
    await assert.rejects(harvestService.createHarvest({ sessionId: 1, ...weights, rejectedWeightKg: -1 }, 1), { statusCode: 400 });
    await assert.rejects(harvestService.createHarvest({ sessionId: 1, ...weights, totalWeightKg: 10 }, 1), { statusCode: 400 });
    await db.exec("INSERT INTO cultivation_issues (session_tray_id, issue_type, severity, status) VALUES (1, 'DISEASE', 'HIGH', 'OPEN')");
    await assert.rejects(harvestService.createHarvest({ sessionId: 1, ...weights }, 1), /Resolve quality/);
    assert.equal((await db.query('SELECT * FROM harvests')).rows.length, 0);
    await db.exec("UPDATE cultivation_issues SET status = 'RESOLVED'");
    await assert.rejects(harvestService.createHarvest({ sessionId: 1, ...weights, totalWeightKg: 5.2000000001 }, 1), { statusCode: 400 });
    assert.equal((await db.query('SELECT * FROM harvests')).rows.length, 0);
    await assert.rejects(
      harvestService.createHarvest({ sessionId: 1, ...weights, qualityGrade: 'A' }, 1),
      { statusCode: 400 },
    );
    await db.exec(`
      INSERT INTO harvests (session_id, harvest_request_id, status, quality_grade)
      SELECT session_id, harvest_request_id, 'IN_PROGRESS', 'A' FROM harvest_requests;
      UPDATE cultivation_sessions SET status = 'HARVESTING' WHERE session_id = 1;
    `);
    const harvest = await harvestService.createHarvest({
      sessionId: 1, usableWeightKg: 0.1, rejectedWeightKg: 0.2, totalWeightKg: 0.3, notes: 'Good',
    }, 1);
    assert.equal((await db.query('SELECT * FROM harvests')).rows.length, 1);
    assert.equal(harvest.status, 'COMPLETED');
    assert.equal(harvest.harvested_by, 1);
    assert.ok(harvest.harvest_date);
    assert.equal(Number(harvest.total_weight_kg), 0.3);
    assert.equal(harvest.quality_grade, 'A');
    assert.equal(harvest.notes, 'Good');
    assert.equal((await db.query('SELECT status FROM cultivation_sessions WHERE session_id = 1')).rows[0].status, 'COMPLETED');
    assert.equal((await db.query("SELECT * FROM notifications WHERE user_id = 3 AND notification_type = 'CULTIVATION_COMPLETED'")).rows.length, 1);
    await assert.rejects(harvestService.createHarvest({ sessionId: 1, ...weights }, 1), { statusCode: 409 });
  } finally { await db.close(); }
});

test('delivery rolls back together with cultivation and records customer and operator receipt', async () => {
  const db = await setupDatabase();
  try {
    const { harvestRequest, harvestService, shipmentService, shipment } = loadModels(db);
    const submit = (sessionId) => harvestService.createHarvest({ sessionId, ...weights }, 1);
    const state = () => db.query(`
      SELECT row_to_json(h) AS harvest, row_to_json(hr) AS request, row_to_json(s) AS session,
             row_to_json(o) AS sale, row_to_json(st) AS assignment, row_to_json(t) AS tray
      FROM cultivation_sessions s JOIN orders o USING (order_id)
      JOIN harvest_requests hr USING (session_id) LEFT JOIN harvests h USING (session_id)
      LEFT JOIN cultivation_session_trays st USING (session_id) LEFT JOIN cultivation_trays t USING (tray_id)
      ORDER BY s.session_id`);
    await harvestRequest.create(1, delivery, customer);
    const before = (await state()).rows;
    await db.exec("ALTER TABLE cultivation_trays ADD CONSTRAINT blocked_release CHECK (status <> 'MAINTENANCE')");
    await assert.rejects(submit(1), { code: '23514' });
    assert.deepEqual((await state()).rows, before);
    assert.equal((await db.query('SELECT * FROM shipments')).rows.length, 0);
    await db.exec('ALTER TABLE cultivation_trays DROP CONSTRAINT blocked_release');

    await submit(1);
    await assert.rejects(submit(1), { statusCode: 409 });
    await harvestRequest.create(2, delivery, customer);
    await submit(2);
    const completed = (await state()).rows;
    assert.equal(completed[0].assignment.status, 'RELEASED');
    assert.equal(completed[0].tray.status, 'MAINTENANCE');
    for (const row of completed) {
      assert.equal(row.harvest.status, 'COMPLETED');
      assert.equal(row.request.status, 'COMPLETED');
      assert.equal(row.session.status, 'COMPLETED');
      assert.equal(row.sale.status, 'COMPLETED');
    }

    const { rows: deliveries } = await db.query('SELECT * FROM shipments ORDER BY order_id');
    assert.equal(deliveries.length, 2);
    for (const [index, deliveryShipment] of deliveries.entries()) {
      const id = deliveryShipment.shipment_id;
      assert.equal(deliveryShipment.status, 'PENDING');
      assert.equal(deliveryShipment.delivery_result, null);
      assert.equal(deliveryShipment.address, delivery.deliveryAddress);
      assert.equal(deliveryShipment.recipient_phone, '0900000003');
      await assert.rejects(shipment.confirmReceived(id, customer), { statusCode: 409 });
      await assert.rejects(shipment.updateStatus(id, 'DELIVERED', operator), { statusCode: 403 });
      await assert.rejects(shipment.updateStatus(id, 'SHIPPED', operator), { statusCode: 409 });
      const dispatch = (body) => shipmentService.updateShipmentDetails(id, body, operator);
      for (const details of [{ shippingFee: 0 }, { carrier: 'GHN' }, { carrier: 'GHN', shippingFee: '0' }]) {
        await assert.rejects(dispatch(details), { statusCode: 400 });
      }
      const shipped = await dispatch({ carrier: ' GHN ', shippingFee: 0 });
      assert.equal(shipped.status, 'SHIPPED');
      assert.equal(shipped.carrier, 'GHN');
      assert.ok(shipped.shipped_at);
      await assert.rejects(dispatch({ carrier: 'GHN', shippingFee: 0 }), { statusCode: 409 });
      await assert.rejects(shipment.confirmReceived(id, { user_id: 99, role_id: 3 }), { statusCode: 404 });
      await assert.rejects(shipment.confirmReceived(id, operator), { statusCode: 400 });

      const actor = index === 0 ? customer : operator;
      const received = await shipmentService.confirmReceived(id, actor, index === 1);
      assert.equal(received.status, 'DELIVERED');
      assert.equal(received.delivery_result, 'SUCCESSFUL');
      assert.equal(received.confirmed_by, actor.user_id);
      assert.equal(received.confirmed_by_role_id, actor.role_id);
      assert.deepEqual(received.confirmed_at, received.delivered_at);
      assert.deepEqual(received.shipped_at, shipped.shipped_at);
      await assert.rejects(shipment.confirmReceived(id, customer), { statusCode: 409 });
    }
    assert.deepEqual((await state()).rows, completed);
  } finally { await db.close(); }
});

test('shipment return and failure affect only the intended records', async () => {
  const db = await setupDatabase();
  try {
    const { harvestRequest, harvestService, shipmentService, shipment } = loadModels(db);
    for (const sessionId of [1, 2]) {
      await harvestRequest.create(sessionId, delivery, customer);
      await harvestService.createHarvest({ sessionId, ...weights, notes: 'Preserve me' }, 1);
    }
    const snapshot = async () => (await db.query(`SELECT h.*, row_to_json(s) AS session,
      row_to_json(o) AS sale, row_to_json(hr) AS request
      FROM harvests h JOIN cultivation_sessions s USING (session_id) JOIN orders o USING (order_id)
      JOIN harvest_requests hr USING (harvest_request_id) ORDER BY s.session_id`)).rows;
    const before = await snapshot();
    const { rows: [failed, returned] } = await db.query('SELECT * FROM shipments ORDER BY order_id');
    for (const record of [failed, returned]) {
      await shipmentService.updateShipmentDetails(record.shipment_id, { carrier: 'GHN', shippingFee: 30000 }, operator);
    }
    await shipment.confirmReceived(returned.shipment_id, customer);
    const returnResult = await shipment.updateStatus(returned.shipment_id, 'RETURNED', operator);
    assert.equal(returnResult.delivery_result, null);
    assert.equal(returnResult.confirmed_by, customer.user_id);
    assert.deepEqual(await snapshot(), before);
    const failedResult = await shipment.updateStatus(failed.shipment_id, 'CANCELLED', operator);
    assert.equal(failedResult.delivery_result, 'FAILED');
    assert.deepEqual(await snapshot(), [{ ...before[0], status: 'CANCELLED' }, before[1]]);
    assert.deepEqual(await shipment.updateStatus(failed.shipment_id, 'CANCELLED', operator), failedResult);
    assert.deepEqual(await snapshot(), [{ ...before[0], status: 'CANCELLED' }, before[1]]);
    for (const record of [failed, returned]) {
      await assert.rejects(shipment.confirmReceived(record.shipment_id, customer), { statusCode: 409 });
    }
  } finally { await db.close(); }
});

test('legacy deliveries can dispatch after cultivation is backfilled', async () => {
  const db = await setupDatabase({ decouple: false });
  try {
    const { harvestRequest, shipmentService, shipment } = loadModels(db);
    const request = await harvestRequest.create(1, delivery, customer);
    await db.query(`INSERT INTO harvests (session_id, harvest_request_id, status) VALUES (1, $1, 'COMPLETED')`, [request.harvest_request_id]);
    await db.exec(`
      UPDATE cultivation_sessions SET status = 'HARVESTING' WHERE session_id = 1;
      INSERT INTO shipments (order_id, address, recipient_name, recipient_phone, harvest_request_id, status, shipped_at)
      SELECT 1, 'Farm Road 1', 'Customer', '0900000003', harvest_request_id, 'SHIPPED', '2026-11-01T08:00:00Z'
      FROM harvest_requests WHERE session_id = 1`);
    await db.exec(pendingDeliveryMigration);
    await db.exec(lifecycleMigration);
    const { rows: [legacy] } = await db.query('SELECT * FROM shipments');
    assert.equal(legacy.status, 'PENDING');
    const { rows: [cultivation] } = await db.query(`SELECT s.status AS session, hr.status AS request, st.status AS tray
      FROM cultivation_sessions s JOIN harvest_requests hr USING (session_id)
      JOIN cultivation_session_trays st USING (session_id) WHERE s.session_id = 1`);
    assert.deepEqual(cultivation, { session: 'COMPLETED', request: 'COMPLETED', tray: 'RELEASED' });
    await shipmentService.updateShipmentDetails(legacy.shipment_id, { carrier: 'GHN', shippingFee: 0 }, operator);
    assert.equal((await shipment.confirmReceived(legacy.shipment_id, customer)).delivery_result, 'SUCCESSFUL');
  } finally { await db.close(); }
});
