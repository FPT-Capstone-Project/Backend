const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const express = require('express');
const jwt = require('jsonwebtoken');

async function setupDatabase() {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE users (
      user_id SERIAL PRIMARY KEY,
      full_name TEXT NOT NULL
    );
    CREATE TABLE orders (
      order_id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(user_id), status TEXT
    );
    CREATE TABLE order_items (order_item_id INTEGER PRIMARY KEY, order_id INTEGER);
    CREATE TABLE cultivation_sessions (session_id INTEGER PRIMARY KEY, order_item_id INTEGER, order_id INTEGER UNIQUE, status TEXT, harvest_status TEXT, end_at TIMESTAMPTZ);
    CREATE TABLE harvests (session_id INTEGER, harvest_request_id INTEGER, status TEXT, updated_at TIMESTAMPTZ,
      harvested_by INTEGER, usable_weight_kg NUMERIC);
    CREATE TABLE cultivation_trays (tray_id INTEGER, status TEXT);
    CREATE TABLE cultivation_session_trays (session_id INTEGER, tray_id INTEGER, status TEXT, notes TEXT);
    CREATE TABLE harvest_requests (harvest_request_id INTEGER PRIMARY KEY, session_id INTEGER, harvest_method TEXT, status TEXT, completed_at TIMESTAMPTZ, confirmed_at TIMESTAMPTZ);
    CREATE TABLE notifications (
      notification_id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(user_id),
      notification_type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      created_by INTEGER,
      reference_type TEXT,
      reference_id INTEGER
    );
    CREATE TABLE shipments (
      shipment_id SERIAL PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(order_id),
      address TEXT NOT NULL,
      recipient_name VARCHAR(150) NOT NULL,
      recipient_phone VARCHAR(30) NOT NULL,
      shipping_fee NUMERIC(12, 2) NOT NULL DEFAULT 0,
      carrier VARCHAR(100),
      tracking_code VARCHAR(150),
      status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
      harvest_request_id INTEGER,
      shipped_at TIMESTAMPTZ,
      delivered_at TIMESTAMPTZ,
      CONSTRAINT chk_shipment_dates CHECK (
        delivered_at IS NULL OR shipped_at IS NULL OR delivered_at >= shipped_at
      ),
      CONSTRAINT chk_shipping_fee CHECK (shipping_fee >= 0),
      CONSTRAINT shipments_status_check
        CHECK (status IN ('PENDING', 'SHIPPED', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED'))
    );
    INSERT INTO users (user_id, full_name) VALUES (7, 'Customer'), (8, 'Other Customer');
    INSERT INTO orders (order_id, user_id) VALUES (23, 7), (24, 7), (25, 8);
    INSERT INTO shipments (
      shipment_id, order_id, address, recipient_name, recipient_phone
    ) VALUES (5, 23, 'Farm Road 1', 'Customer', '0900000007');
  `);
  await db.exec(require('node:fs').readFileSync(
    require('node:path').join(__dirname, '../migrations/033_allow_returned_shipments.sql'),
    'utf8',
  ));
  await db.exec(require('node:fs').readFileSync('migrations/041_decouple_harvest_and_shipment.sql', 'utf8'));
  await db.exec(require('node:fs').readFileSync('migrations/046_add_ghn_shipment_integration.sql', 'utf8'));
  return db;
}

function loadShipmentService(db) {
  const dbPath = require.resolve('../src/config/db');
  const modelPath = require.resolve('../src/models/shipment.model');
  const servicePath = require.resolve('../src/services/shipment.service');
  const pool = {
    query: (query, values = []) => db.query(query, values),
    connect: async () => ({
      query: (query, values = []) => db.query(query, values),
      release: () => {},
    }),
  };
  delete require.cache[modelPath];
  delete require.cache[servicePath];
  require.cache[dbPath] = { exports: pool };
  return require('../src/services/shipment.service');
}

test('a delivery timestamp needs carrier evidence before the customer can confirm receipt', async () => {
  const db = await setupDatabase();
  try {
    loadShipmentService(db);
    const model = require('../src/models/shipment.model');
    await db.exec(`
      INSERT INTO cultivation_sessions (session_id, order_id) VALUES (1, 23);
      INSERT INTO harvest_requests (harvest_request_id, session_id, harvest_method) VALUES (1, 1, 'DELIVERY');
      INSERT INTO harvests (session_id, harvest_request_id, status) VALUES (1, 1, 'COMPLETED');
      UPDATE shipments SET status = 'IN_TRANSIT', harvest_request_id = 1, ghn_order_state = 'CREATED',
        approval_status = 'PENDING', shipping_fee_payment_status = 'UNVERIFIED',
        ghn_order_code = 'TEST', ghn_create_reference = 'REF', ghn_raw_status = 'delivered',
        ghn_delivery_reported_at = now(), ghn_status_at = now() WHERE shipment_id = 5;
    `);
    const customer = { user_id: 7, role_id: 3 };
    const before = (await model.findAllForAdmin()).shipments[0].adminConfirmation;
    assert.equal(before.eligible, false);
    assert.equal(before.reason, 'GHN_DELIVERY_UNVERIFIED');
    await assert.rejects(model.confirmReceived(5, customer), /GHN delivery must be reported/);
    const result = await model.applyGhnOrderInfo(5, await model.getGhnSyncLink(5),
      { status: 'delivered', occurredAt: '2025-01-01T00:00:00Z', orderCode: 'TEST' },
      { user_id: 8 }, () => ({ reportedDelivery: true }));
    assert.equal(result.shipment.adminConfirmation.eligible, true);
    await model.confirmReceived(5, customer);
    assert.equal((await model.findAllForAdmin()).shipments[0].status, 'DELIVERED');
  } finally {
    await db.close();
  }
});

test('staff can manually create one active shipment for an order', async () => {
  const db = await setupDatabase();
  try {
    const service = loadShipmentService(db);
    const standalone = await service.createShipment({
      orderId: '24',
      address: '  Delivery road  ',
      recipientName: '  Customer  ',
      recipientPhone: '  0900000007  ',
      shippingFee: '15000',
      carrier: '  Carrier  ',
      trackingCode: '  TRACK-23  ',
    });
    assert.equal(standalone.status, 'PENDING');
    assert.equal(standalone.order_id, 24);
    assert.equal(standalone.address, 'Delivery road');
    assert.equal(standalone.recipient_name, 'Customer');
    assert.equal(Number(standalone.shipping_fee), 15000);
    assert.equal(standalone.carrier, 'Carrier');
    assert.equal(standalone.tracking_code, 'TRACK-23');

    await assert.rejects(
      () => service.createShipment({
        orderId: 24,
        address: 'Duplicate road',
        recipientName: 'Customer',
        recipientPhone: '0900000007',
      }),
      { statusCode: 409 },
    );
    await assert.rejects(
      () => service.createShipment({
        orderId: 99,
        address: 'Unknown order',
        recipientName: 'Customer',
        recipientPhone: '0900000007',
      }),
      { statusCode: 404 },
    );
  } finally {
    await db.close();
  }
});

test('shipment listing returns order details and status updates record timestamps', async () => {
  const db = await setupDatabase();
  try {
    const service = loadShipmentService(db);
    const listed = await service.listShipments();
    assert.equal(listed.total, 1);
    assert.equal(listed.shipments[0].order_code, 'ORD-23');
    assert.equal(listed.shipments[0].customer_name, 'Customer');

    const shipped = await service.updateShipmentStatus(5, ' shipped ');
    assert.equal(shipped.status, 'SHIPPED');
    assert.ok(shipped.shipped_at);
    const notifications = await db.query(
      'SELECT * FROM notifications WHERE user_id = 7 ORDER BY notification_id DESC',
    );
    assert.equal(notifications.rows.length, 1);
    assert.equal(notifications.rows[0].notification_type, 'SHIPMENT_UPDATE');
    assert.match(
      notifications.rows[0].message,
      /Đã bàn giao cho đơn vị vận chuyển/,
    );
    await assert.rejects(service.updateShipmentStatus(5, 'DELIVERED'), { statusCode: 403 });
    const delivered = (await db.query("UPDATE shipments SET status = 'DELIVERED', delivered_at = NOW() WHERE shipment_id = 5 RETURNING *")).rows[0];
    assert.ok(delivered.delivered_at);
    const returned = await service.updateShipmentStatus(5, 'RETURNED');
    assert.equal(returned.status, 'RETURNED');
    assert.equal(
      new Date(returned.delivered_at).getTime(),
      new Date(delivered.delivered_at).getTime(),
    );
    const pending = await service.updateShipmentStatus(5, 'PENDING');
    assert.equal(pending.shipped_at, null);
    assert.equal(pending.delivered_at, null);
  } finally {
    await db.close();
  }
});

test('operators update shipment details without changing status and can correct delivery time', async () => {
  const db = await setupDatabase();
  try {
    const service = loadShipmentService(db);
    await db.query(
      `UPDATE shipments
       SET status = 'IN_TRANSIT', shipped_at = '2026-11-21T08:30:00+07:00'
       WHERE shipment_id = 5`,
    );

    const details = await service.updateShipmentDetails(5, {
      carrier: '  Carrier  ',
      trackingCode: '  TRACK-23  ',
      shippingFee: '18000',
      shippedAt: '2026-11-21T08:30:00+07:00',
    });
    assert.equal(details.status, 'IN_TRANSIT');
    assert.equal(details.carrier, 'Carrier');
    assert.equal(details.tracking_code, 'TRACK-23');
    assert.equal(Number(details.shipping_fee), 18000);

    const delivered = (await db.query("UPDATE shipments SET status = 'DELIVERED', delivered_at = '2026-11-21T09:15:00+07:00' WHERE shipment_id = 5 RETURNING *")).rows[0];
    assert.equal(delivered.status, 'DELIVERED');
    assert.equal(new Date(delivered.delivered_at).toISOString(), '2026-11-21T02:15:00.000Z');

    const corrected = await service.updateShipmentDetails(5, {
      carrier: 'Carrier',
      trackingCode: 'TRACK-23',
      shippingFee: 18000,
      shippedAt: '2026-11-21T08:30:00+07:00',
      deliveredAt: '2026-11-21T09:20:00+07:00',
    });
    assert.equal(corrected.status, 'DELIVERED');
    assert.equal(new Date(corrected.delivered_at).toISOString(), '2026-11-21T02:20:00.000Z');
    await assert.rejects(
      () => service.updateShipmentDetails(5, {
        carrier: 'Carrier',
        trackingCode: 'TRACK-23',
        shippingFee: 18000,
        shippedAt: '2026-11-21T08:30:00+07:00',
        deliveredAt: '2026-11-21T08:00:00+07:00',
      }),
      { statusCode: 400, message: 'Delivery time cannot be earlier than handoff time' },
    );
  } finally {
    await db.close();
  }
});

test('customers see only their own order shipments while staff can see any order', async () => {
  const db = await setupDatabase();
  try {
    const service = loadShipmentService(db);
    const customer = { user_id: 7, role_id: 3 };
    const ownOrder = await service.listShipmentsForOrder(23, customer);
    assert.equal(ownOrder.orderId, 23);
    assert.equal(ownOrder.total, 1);
    assert.equal(ownOrder.shipments[0].status, 'PENDING');
    assert.deepEqual(ownOrder.shipments[0].events, []);

    const noShipments = await service.listShipmentsForOrder(24, customer);
    assert.equal(noShipments.total, 0);
    assert.deepEqual(noShipments.shipments, []);
    await assert.rejects(
      () => service.listShipmentsForOrder(25, customer),
      { statusCode: 404 },
    );

    const staffOrder = await service.listShipmentsForOrder(25, { user_id: 1, role_id: 1 });
    assert.equal(staffOrder.orderId, 25);
    assert.equal(staffOrder.total, 0);
  } finally {
    await db.close();
  }
});

test('reopening delivery restores the approved parcel quote for staff before a GHN order exists', async () => {
  const db = await setupDatabase();
  try {
    const service = loadShipmentService(db);
    const parcel = { weight: 800, length: 20, width: 15, height: 10 };
    const expiresAt = '2026-12-16T04:00:00Z';
    const requiredNote = 'CHOXEMHANGKHONGTHU';
    await db.query(`UPDATE shipments SET approval_status='APPROVED', approved_by=7, approved_at=now(),
      approval_revision=revision, ghn_order_state='NOT_CREATED', shipping_fee_payment_status='UNVERIFIED',
      estimated_shipping_fee=23000, fee_quoted_at=now(), shipping_details=$1 WHERE shipment_id=5`,
    [JSON.stringify({ parcel, ghn_quote: { revision: 1, expires_at: expiresAt, body: { required_note: requiredNote } } })]);
    const staff = await service.listShipmentsForOrder(23, { user_id: 1, role_id: 2 });
    assert.deepEqual(staff.shipments[0].ghn_parcel, parcel);
    assert.deepEqual(staff.shipments[0].ghn_quote, {
      shipmentId: 5, revision: 1, estimatedShippingFee: 23000, expiresAt, requiredNote, approvalStatus: 'APPROVED',
    });
    const customer = await service.listShipmentsForOrder(23, { user_id: 7, role_id: 3 });
    assert.equal(customer.shipments[0].ghn_quote, null);
  } finally {
    await db.close();
  }
});

test('shipment updates reject invalid status and return 404 for missing shipments', async () => {
  const db = await setupDatabase();
  try {
    const service = loadShipmentService(db);
    await assert.rejects(
      () => service.updateShipmentStatus(5, 'DELIVERY_FAILED'),
      { statusCode: 400 },
    );
    await assert.rejects(
      () => service.updateShipmentStatus(0, 'SHIPPED'),
      { statusCode: 400 },
    );
    await assert.rejects(
      () => service.updateShipmentStatus(99, 'SHIPPED'),
      { statusCode: 404 },
    );
  } finally {
    await db.close();
  }
});

test('manual shipment service validates input and delegates with the authenticated actor', async (t) => {
  const service = loadShipmentService({});
  const model = require('../src/models/shipment.model');
  const update = t.mock.method(model, 'updateManualStatus', () => ({ changed: true }));
  const actor = { user_id: 2, role_id: 2 };
  for (const body of [undefined, [], {}, { reason: 'OK' }, { status: 'PICKED_UP' },
    { status: 'SHIPPED', reason: 'OK' }, { status: 'PICKED_UP', reason: '  ' },
    { status: 'PICKED_UP', reason: 'x'.repeat(1001) }, { status: 'PICKED_UP', reason: 'a\0b' },
    ...['actor_user_id', 'source', 'updated_at'].map((field) => ({ status: 'PICKED_UP', reason: 'OK', [field]: 'override' })),
  ]) {
    assert.throws(() => service.updateManualStatus(5, body, actor), { statusCode: 400 });
  }
  const body = { status: 'PICKED_UP', reason: '  Đã bàn giao  ' };
  assert.throws(() => service.updateManualStatus(0, body, actor), { statusCode: 400 });
  assert.throws(() => service.updateManualStatus(5, body, { user_id: 7, role_id: 3 }), { statusCode: 403 });
  assert.equal(update.mock.callCount(), 0);
  assert.deepEqual(service.updateManualStatus('5', body, actor), { changed: true });
  assert.deepEqual(update.mock.calls[0].arguments, [5, 'PICKED_UP', 'Đã bàn giao', actor]);
});

test('manual pickup and transit update shipment status without marking delivery complete', async () => {
  const db = await setupDatabase();
  try {
    const service = loadShipmentService(db);
    const actor = { user_id: 7, role_id: 2 };

    await service.updateManualStatus(5, { status: 'PICKED_UP', reason: 'Handed to carrier' }, actor);
    let shipment = (await db.query('SELECT * FROM shipments WHERE shipment_id = 5')).rows[0];
    assert.equal(shipment.status, 'SHIPPED');
    assert.equal(shipment.ghn_raw_status, 'picked');
    assert.equal(shipment.ghn_delivery_reported_at, null);
    assert.ok(shipment.shipped_at);

    await service.updateManualStatus(5, { status: 'DELIVERING', reason: 'Carrier is delivering' }, actor);
    shipment = (await db.query('SELECT * FROM shipments WHERE shipment_id = 5')).rows[0];
    assert.equal(shipment.status, 'IN_TRANSIT');
    assert.equal(shipment.ghn_raw_status, 'delivering');
    assert.equal(shipment.ghn_delivery_reported_at, null);

    await service.updateManualStatus(5, { status: 'DELIVERED', reason: 'Carrier reported delivery' }, actor);
    shipment = (await db.query('SELECT * FROM shipments WHERE shipment_id = 5')).rows[0];
    assert.equal(shipment.status, 'IN_TRANSIT');
    assert.equal(shipment.ghn_raw_status, 'delivered');
    assert.ok(shipment.ghn_delivery_reported_at);
    assert.equal(shipment.delivered_at, null);
    const manualEvents = await db.query(
      `SELECT ghn_raw_status, payload->>'new_status' AS new_status
       FROM shipment_events WHERE shipment_id = 5 AND event_type = 'MANUAL_STATUS_UPDATE'
       ORDER BY event_id`,
    );
    assert.deepEqual(manualEvents.rows, [
      { ghn_raw_status: 'picked', new_status: 'PICKED_UP' },
      { ghn_raw_status: 'delivering', new_status: 'DELIVERING' },
      { ghn_raw_status: 'delivered', new_status: 'DELIVERED' },
    ]);
    const deliveredEvent = await db.query(
      `SELECT occurred_at FROM shipment_events
       WHERE shipment_id = 5 AND event_type = 'MANUAL_STATUS_UPDATE'
         AND ghn_raw_status = 'delivered'`,
    );
    assert.equal(
      new Date(shipment.ghn_delivery_reported_at).getTime(),
      new Date(deliveredEvent.rows[0].occurred_at).getTime(),
    );
    assert.equal(
      new Date(shipment.ghn_status_at).getTime(),
      new Date(deliveredEvent.rows[0].occurred_at).getTime(),
    );
    const timestampMatches = await db.query(
      `SELECT e.occurred_at = s.ghn_status_at AS status_matches,
              e.occurred_at = s.ghn_delivery_reported_at AS delivery_matches
       FROM shipments s JOIN shipment_events e USING (shipment_id)
       WHERE s.shipment_id = 5 AND e.event_type = 'MANUAL_STATUS_UPDATE'
         AND e.ghn_raw_status = 'delivered'`,
    );
    assert.deepEqual(timestampMatches.rows[0], { status_matches: true, delivery_matches: true });
  } finally {
    await db.close();
  }
});

test('manual pickup and transit update shipment status when a GHN order is linked', async () => {
  const db = await setupDatabase();
  try {
    const service = loadShipmentService(db);
    const actor = { user_id: 7, role_id: 2 };
    await db.query(
      "UPDATE shipments SET ghn_order_code = 'GHN-TRACK', ghn_order_state = 'CREATED' WHERE shipment_id = 5",
    );

    await service.updateManualStatus(5, { status: 'PICKED_UP', reason: 'Handed to carrier' }, actor);
    assert.equal((await db.query('SELECT status FROM shipments WHERE shipment_id = 5')).rows[0].status, 'SHIPPED');

    await service.updateManualStatus(5, { status: 'DELIVERING', reason: 'Carrier is delivering' }, actor);
    assert.equal((await db.query('SELECT status FROM shipments WHERE shipment_id = 5')).rows[0].status, 'IN_TRANSIT');
  } finally {
    await db.close();
  }
});

test('shipment routes restrict listing and status changes to staff roles', async () => {
  const userModelPath = require.resolve('../src/models/user.model');
  const authServicePath = require.resolve('../src/services/auth.service');
  const authMiddlewarePath = require.resolve('../src/middlewares/auth.middleware');
  const controllerPath = require.resolve('../src/controllers/shipment.controller');
  const routePath = require.resolve('../src/routes/shipment.routes');
  const calls = [];
  const handler = (name) => (req, res) => {
    calls.push({ name, user: req.user, params: req.params, body: req.body });
    res.sendStatus(204);
  };

  require.cache[userModelPath] = {
    exports: {
      findById: async (userId) => ({
        user_id: Number(userId),
        role_id: Number(userId),
        status: 'ACTIVE',
      }),
    },
  };
  require.cache[authServicePath] = { exports: { sanitizeUser: (user) => user } };
  require.cache[controllerPath] = {
    exports: {
      confirmReceived: (_req, res) => res.sendStatus(200),
      create: handler('create'),
      adminList: handler('list'),
      orderList: handler('orderList'),
      updateStatus: handler('update'),
      updateManualStatus: handler('updateManualStatus'),
      updateDetails: handler('updateDetails'),
      updateDeliveryAddress: handler('updateDeliveryAddress'),
      quoteGhn: handler('quoteGhn'),
      approveGhn: handler('approveGhn'),
      createGhn: handler('createGhn'),
      syncGhnStatus: handler('syncGhnStatus'),
    },
  };
  delete require.cache[authMiddlewarePath];
  delete require.cache[routePath];

  const app = express();
  app.use(express.json());
  app.use('/api/shipments', require('../src/routes/shipment.routes'));
  app.use((error, req, res, next) => res.status(error.statusCode || 500).json({ message: error.message }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));

  try {
    const env = require('../src/config/env');
    const token = (userId) => jwt.sign({ sub: String(userId) }, env.jwtSecret);
    const baseUrl = `http://127.0.0.1:${server.address().port}/api/shipments`;
    const staffHeaders = { authorization: `Bearer ${token(2)}` };
    const customerHeaders = { authorization: `Bearer ${token(3)}` };

    assert.equal((await fetch(`${baseUrl}/admin`, { headers: staffHeaders })).status, 204);
    assert.equal((await fetch(`${baseUrl}/admin`, { headers: customerHeaders })).status, 403);
    assert.equal((await fetch(`${baseUrl}/admin`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/orders/23`, { headers: customerHeaders })).status, 204);
    assert.equal((await fetch(`${baseUrl}/orders/23`, { headers: staffHeaders })).status, 204);
    assert.equal((await fetch(`${baseUrl}/9/status`, {
      method: 'PATCH',
      headers: { ...staffHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'IN_TRANSIT' }),
    })).status, 204);
    assert.equal((await fetch(`${baseUrl}/9/details`, {
      method: 'PATCH',
      headers: { ...staffHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        carrier: 'Carrier',
        trackingCode: 'TRACK-9',
        shippingFee: 12000,
        shippedAt: '2026-11-21T08:30:00+07:00',
      }),
    })).status, 204);
    assert.equal((await fetch(`${baseUrl}/9/details`, {
      method: 'PATCH',
      headers: { ...customerHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })).status, 403);
    assert.equal((await fetch(baseUrl, {
      method: 'POST',
      headers: { ...staffHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ orderId: 23, address: 'Street', recipientName: 'User', recipientPhone: '0900000000' }),
    })).status, 204);
    for (const [headers, expected] of [[customerHeaders, 200], [staffHeaders, 200], [{ authorization: `Bearer ${token(1)}` }, 200], [{}, 401]]) {
      assert.equal((await fetch(`${baseUrl}/9/confirm-received`, { method: 'PATCH', headers })).status, expected);
    }
    assert.equal((await fetch(`${baseUrl}/9/status`, {
      method: 'PATCH', headers: { ...customerHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'DELIVERED' }),
    })).status, 403);
    assert.deepEqual(calls.map((call) => call.name), ['list', 'orderList', 'orderList', 'update', 'updateDetails', 'create']);
    assert.equal(calls[1].params.orderId, '23');
    assert.equal(calls[3].body.status, 'IN_TRANSIT');
    assert.equal(calls[4].body.shippedAt, '2026-11-21T08:30:00+07:00');
    assert.equal(calls[5].body.orderId, 23);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
