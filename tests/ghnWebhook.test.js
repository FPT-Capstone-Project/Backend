const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

const secret = 'ghn-test-secret';
const time = (second) => '2026-11-21T08:30:' + String(second).padStart(2, '0') + '.123456Z';
const event = (Type, Status, second, more = {}) => ({
  Type, Status, Time: time(second), OrderCode: 'GHN1', ClientOrderCode: 'REF1', ShopID: 12, ...more,
});

test('service rejects malformed event-specific fields before database access', async () => {
  const { processGhnWebhook } = require('../src/services/ghnWebhook.service');
  for (const body of [
    event('update_fee', 'picked', 1, { TotalFee: -1 }),
    event('update_payment_type', 'picked', 1, { PaymentType: 2, CODAmount: '0' }),
    event('update_weight', 'picked', 1, { Weight: 500 }),
    event('switch_status', 'picked', 1, { Time: '2026-02-30T08:30:00Z' }),
  ]) {
    await assert.rejects(processGhnWebhook(body), { statusCode: 400 });
  }
});

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(
    "CREATE TABLE users (user_id integer PRIMARY KEY);" +
    "CREATE TABLE orders (order_id integer PRIMARY KEY, user_id integer, payment_status text);" +
    "CREATE TABLE cultivation_sessions (session_id integer PRIMARY KEY, order_id integer);" +
    "CREATE TABLE harvest_requests (harvest_request_id integer PRIMARY KEY, session_id integer, harvest_method text);" +
    "CREATE TABLE harvests (harvest_request_id integer, session_id integer, status text);" +
    "CREATE TABLE notifications (user_id integer, notification_type text, title text, message text," +
    "  created_by integer, reference_type text, reference_id integer);" +
    "CREATE TABLE shipments (shipment_id integer PRIMARY KEY, order_id integer REFERENCES orders," +
    "  status varchar(30) DEFAULT 'PENDING', harvest_request_id integer, shipped_at timestamptz," +
    "  carrier text, tracking_code text," +
    "  delivered_at timestamptz, confirmed_at timestamptz, confirmed_by integer, confirmed_by_role_id integer," +
    "  shipping_fee numeric(12,2) DEFAULT 18000, delivery_result varchar(10)," +
    "  CHECK (delivery_result IS NULL OR (status = 'DELIVERED' AND delivery_result = 'SUCCESSFUL')" +
    "    OR (status = 'CANCELLED' AND delivery_result = 'FAILED')));" +
    "INSERT INTO users VALUES (7), (8);" +
    "INSERT INTO orders VALUES (13, 7, 'PAID');" +
    "INSERT INTO cultivation_sessions VALUES (1, 13);" +
    "INSERT INTO harvest_requests VALUES (1, 1, 'DELIVERY');" +
    "INSERT INTO harvests VALUES (1, 1, 'COMPLETED');" +
    "INSERT INTO shipments (shipment_id, order_id, harvest_request_id) VALUES (1, 13, 1), (2, 13, NULL);",
  );
  await db.exec(readFileSync(require.resolve('../migrations/046_add_ghn_shipment_integration.sql'), 'utf8'));
  await db.exec(
    "UPDATE shipments SET approval_status='APPROVED', approved_by=8, approved_at=NOW(), approval_revision=1," +
    "  estimated_shipping_fee=18000, fee_quoted_at=NOW(), shipping_fee_payment_status='UNVERIFIED'," +
    "  ghn_order_state='CREATING', ghn_create_reference='REF1' WHERE shipment_id=1",
  );

  // PGlite has one PostgreSQL session. Lease it one transaction at a time.
  let leased = Promise.resolve();
  const pool = require('../src/config/db');
  t.mock.method(pool, 'connect', async () => {
    const previous = leased;
    let release;
    leased = new Promise((resolve) => { release = resolve; });
    await previous;
    return { query: db.query.bind(db), release };
  });

  const env = require('../src/config/env');
  const config = { ghnWebhookSecret: secret, ghnToken: 'staging-test-token', ghnShopId: '12',
    ghnBaseUrl: 'https://dev-online-gateway.ghn.vn' };
  const originalConfig = Object.fromEntries(Object.keys(config).map((key) => [key, env[key]]));
  Object.assign(env, config);
  t.after(() => Object.assign(env, originalConfig));

  const realFetch = globalThis.fetch;
  const order = { order_code: 'GHN1', shop_id: 12, client_order_code: 'REF1', status: 'ready_to_pick',
    updated_date: time(1), payment_type_id: 2, cod_amount: 0, from_address: 'Farm',
    return_address: 'Farm', is_cod_collected: true };
  const orderFetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, '/shiip/public-api/v2/shipping-order/detail');
    assert.equal(url.searchParams.get('order_code'), 'GHN1');
    assert.equal(options.headers.ShopId, '12');
    return new Response(JSON.stringify({ code: 200, data: order }));
  });

  const app = require('../src/app');
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const url = 'http://127.0.0.1:' + server.address().port + '/api/webhooks/ghn';
  async function post(body, authentication = secret) {
    const headers = { 'Content-Type': 'application/json' };
    if (authentication !== null) headers['X-Webhook-Secret'] = authentication;
    return (await realFetch(url, { method: 'POST', headers, body: JSON.stringify(body) })).status;
  }
  const shipment = async (id = 1) => (await db.query('SELECT * FROM shipments WHERE shipment_id=$1', [id])).rows[0];
  const audit = async () => (await db.query('SELECT * FROM shipment_events ORDER BY event_id')).rows;
  return { db, env, post, shipment, audit, order, orderFetch };
}

test('authenticates the real Express route and rejects malformed or unsupported callbacks', async (t) => {
  const { post, audit, env } = await setup(t);
  const create = event('create', 'ready_to_pick', 1);
  assert.equal(await post(create, null), 401);
  assert.equal(await post(create, 'wrong'), 401);
  assert.equal(await post({}), 400);
  assert.equal(await post({ ...create, Time: undefined }), 400);
  assert.equal(await post({ ...create, OrderCode: 123 }), 400);
  assert.equal(await post({ ...create, Type: 'update_cod' }), 400);
  assert.equal(await post({ ...create, Status: 'shipped' }), 400);
  assert.equal(await post({ ...create, ShopID: 13 }), 403);
  assert.deepEqual(await audit(), []);
  assert.equal(await post(create), 204);
  env.ghnWebhookSecret = '';
  assert.equal(await post(create), 503);
});

test('reconciles approved creates and leaves unknown or replaced orders isolated', async (t) => {
  const { db, post, shipment, audit, order, orderFetch } = await setup(t);
  assert.equal(await post(event('switch_status', 'picked', 2, { OrderCode: 'UNKNOWN' })), 204);
  assert.equal((await shipment()).ghn_order_code, null);
  order.client_order_code = 'OTHER';
  assert.equal(await post(event('create', 'ready_to_pick', 0)), 204);
  assert.equal((await shipment()).ghn_order_code, null);
  order.client_order_code = 'REF1';
  assert.equal(await post(event('create', 'ready_to_pick', 1)), 204);
  assert.equal((await shipment()).ghn_order_code, 'GHN1');
  assert.equal((await shipment(2)).ghn_order_code, null);

  await db.exec("UPDATE shipments SET ghn_order_code='GHN2', ghn_create_reference='REF2' WHERE shipment_id=1");
  const beforeRetry = (await audit()).length;
  assert.equal(await post(event('create', 'ready_to_pick', 1)), 204);
  assert.equal((await audit()).length, beforeRetry);
  assert.equal(await post(event('create', 'ready_to_pick', 3)), 204);
  assert.equal(await post(event('switch_status', 'picked', 4)), 204);
  assert.equal(await post(event('switch_status', 'picked', 5, { OrderCode: 'GHN2', ClientOrderCode: 'REF2' })), 204);
  assert.equal((await shipment()).ghn_order_code, 'GHN2');
  assert.equal((await shipment()).status, 'SHIPPED');
  assert.equal(orderFetch.mock.callCount(), 2);
  assert.equal((await audit()).filter((row) => row.payload.outcome === 'unmatched_order').length, 3);
});

test('reconciles a previously unmatched callback in its original audit record', async (t) => {
  const { post, shipment, audit } = await setup(t);
  const picked = event('switch_status', 'picked', 2);
  assert.equal(await post(picked), 204);
  const [unmatched] = await audit();
  assert.equal(unmatched.payload.outcome, 'unmatched_order');
  assert.equal(await post(event('create', 'ready_to_pick', 1)), 204);
  assert.equal(await post(picked), 204);
  assert.equal((await shipment()).status, 'SHIPPED');
  const attempts = (await audit()).filter((row) => row.event_type === 'GHN_WEBHOOK_SWITCH_STATUS');
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].event_id, unmatched.event_id);
  assert.equal(attempts[0].payload.outcome, 'applied');
});

test('records carrier delivery separately and preserves customer and Farm receipt permissions', async (t) => {
  const { db, post, shipment, audit } = await setup(t);
  await post(event('create', 'ready_to_pick', 1));
  assert.equal(await post(event('switch_status', 'picked', 2)), 204);
  assert.equal((await shipment()).status, 'SHIPPED');
  assert.equal(await post(event('switch_status', 'transporting', 3)), 204);
  assert.equal(await post(event('switch_status', 'delivery_fail', 5)), 204);
  assert.equal(await post(event('switch_status', 'sorting', 4)), 204);
  assert.equal((await shipment()).ghn_raw_status, 'delivery_fail');
  assert.equal((await shipment()).status, 'IN_TRANSIT');
  assert.equal((await audit()).at(-1).payload.outcome, 'stale');

  const { confirmReceived } = require('../src/services/shipment.service');
  await assert.rejects(confirmReceived(1, { role_id: 3, user_id: 7 }), { statusCode: 409 });
  assert.equal(await post(event('switch_status', 'delivered', 6)), 204);
  const delivered = await shipment();
  assert.equal(delivered.status, 'IN_TRANSIT');
  assert(delivered.ghn_delivery_reported_at instanceof Date);
  assert.equal(delivered.delivered_at, null);
  assert.equal(delivered.delivery_result, null);
  assert.equal(delivered.confirmed_at, null);
  await assert.rejects(confirmReceived(1, { role_id: 1, user_id: 8 }), { statusCode: 400 });
  await assert.rejects(confirmReceived(1, { role_id: 2, user_id: 8 }), { statusCode: 400 });
  await assert.rejects(confirmReceived(1, { role_id: 3, user_id: 8 }), { statusCode: 404 });
  assert.equal(await post(event('switch_status', 'delivery_fail', 7)), 204);
  await assert.rejects(confirmReceived(1, { role_id: 3, user_id: 7 }), { statusCode: 409 });
  assert.equal(await post(event('switch_status', 'delivered', 8)), 204);
  await db.exec("UPDATE shipments SET ghn_order_code='GHN2', ghn_create_reference='REF2' WHERE shipment_id=1");
  await assert.rejects(confirmReceived(1, { role_id: 3, user_id: 7 }), { statusCode: 409 });
  await db.exec("UPDATE shipments SET ghn_order_code='GHN1', ghn_create_reference='REF1' WHERE shipment_id=1");
  assert.equal((await confirmReceived(1, { role_id: 3, user_id: 7 })).delivery_result, 'SUCCESSFUL');
  assert.equal((await db.query('SELECT payment_status FROM orders')).rows[0].payment_status, 'PAID');
});

test('order owner sees the approved estimate before a GHN code and the latest carrier fee afterwards', async (t) => {
  const { db, post } = await setup(t);
  await db.exec('ALTER TABLE shipments ADD COLUMN address text, ADD COLUMN recipient_phone text, ADD COLUMN recipient_name text');
  await db.exec("ALTER TABLE harvest_requests ADD COLUMN status text NOT NULL DEFAULT 'COMPLETED'");
  t.mock.method(require('../src/config/db'), 'query', db.query.bind(db));
  const { findAllForOrder } = require('../src/models/shipment.model');
  const owner = { user_id: 7, role_id: 3 };
  const read = async () => (await findAllForOrder(13, owner)).shipments.find(row => row.shipment_id === 1);
  await assert.rejects(findAllForOrder(13, { ...owner, user_id: 8 }), { statusCode: 404 });
  assert.equal(Number((await read()).approved_estimated_fee), 18000);
  assert.equal((await read()).ghn_actual_fee, null);
  await post(event('create', 'ready_to_pick', 1));
  await post(event('update_fee', 'picked', 4, { TotalFee: 23000 }));
  assert.equal(Number((await read()).ghn_actual_fee), 23000);
  const deliveredAt = time(6);
  await db.query(
    `UPDATE shipments SET status = 'IN_TRANSIT', ghn_raw_status = 'delivered',
       ghn_status_at = $1, ghn_delivery_reported_at = $1 WHERE shipment_id = 1`,
    [deliveredAt],
  );
  await db.query(
    `INSERT INTO shipment_events (shipment_id, revision, event_type, event_key, ghn_order_code,
       ghn_raw_status, occurred_at, processed_at, payload)
     VALUES (1, 1, 'GHN_WEBHOOK_SWITCH_STATUS', 'test:delivered:1', 'GHN1',
       'delivered', $1, $1, '{"outcome":"applied"}'::jsonb)`,
    [deliveredAt],
  );
  assert.equal((await read()).adminConfirmation.eligible, true);
  await db.query("UPDATE harvest_requests SET status = 'CANCELLED' WHERE harvest_request_id = 1");
  assert.equal((await read()).adminConfirmation.eligible, false);
  await db.query("UPDATE harvest_requests SET status = 'COMPLETED' WHERE harvest_request_id = 1");
  await db.exec("UPDATE shipments SET approval_status='PENDING', approved_by=NULL, approved_at=NULL, approval_revision=NULL WHERE shipment_id=1");
  assert.equal((await read()).approved_estimated_fee, null);
});

test('manual delivery on a linked GHN shipment enables customer receipt confirmation', async (t) => {
  const { db, post, shipment } = await setup(t);
  await post(event('create', 'ready_to_pick', 1));
  await db.exec(
    "ALTER TABLE shipments ADD COLUMN address text, ADD COLUMN recipient_phone text, ADD COLUMN recipient_name text",
  );
  await db.exec("ALTER TABLE harvest_requests ADD COLUMN status text NOT NULL DEFAULT 'COMPLETED'");

  const pool = require('../src/config/db');
  t.mock.method(pool, 'query', db.query.bind(db));
  const service = require('../src/services/shipment.service');
  const farmOperator = { user_id: 8, role_id: 2 };
  await service.updateManualStatus(1, { status: 'PICKED_UP', reason: 'Handed to carrier' }, farmOperator);
  await service.updateManualStatus(1, { status: 'DELIVERING', reason: 'Out for delivery' }, farmOperator);
  const manualDelivery = await service.updateManualStatus(
    1, { status: 'DELIVERED', reason: 'Delivery confirmed manually' }, farmOperator,
  );

  const customer = { user_id: 7, role_id: 3 };
  const listed = await service.listShipmentsForOrder(13, customer);
  const listedShipment = listed.shipments[0];
  assert.equal(listedShipment.adminConfirmation.eligible, true);
  assert.equal(listedShipment.adminConfirmation.reason, 'MANUALLY_DELIVERED');
  assert.equal(manualDelivery.manualTracking.ghnOrderCode, 'GHN1');
  assert.equal(manualDelivery.manualTracking.ghnRawStatus, 'delivered');
  assert.equal(listedShipment.events.at(-1).eventType, 'MANUAL_STATUS_UPDATE');
  assert.equal(listedShipment.events.at(-1).ghnOrderCode, 'GHN1');
  assert.equal(listedShipment.events.at(-1).ghnRawStatus, 'delivered');
  assert.equal(
    new Date(listedShipment.events.at(-1).occurredAt).getTime(),
    new Date(listedShipment.ghn_delivery_reported_at).getTime(),
  );

  const confirmed = await service.confirmReceived(1, customer);
  assert.equal(confirmed.status, 'DELIVERED');
  assert.equal(confirmed.delivery_result, 'SUCCESSFUL');
  assert.equal((await shipment()).confirmed_by, 7);
});

test('preserves the approved quote and unverified payment during fee, payer and weight updates', async (t) => {
  const { post, shipment, audit } = await setup(t);
  await post(event('create', 'ready_to_pick', 1));
  assert.equal(await post(event('update_fee', 'picked', 4, { TotalFee: 23000, Fee: { Total: 0 } })), 204);
  assert.equal(await post(event('update_fee', 'picked', 3, { TotalFee: 10000 })), 204);
  assert.equal(await post(event('update_payment_type', 'picked', 3, { PaymentType: 1, CODAmount: 0 })), 204);
  assert.equal(await post(event('update_payment_type', 'picked', 4, {
    PaymentType: 2, CODAmount: 0, CODTransferDate: time(4), ShipperPhone: 'sensitive',
  })), 204);
  assert.equal(await post(event('update_weight', 'picked', 5, {
    Weight: 600, ConvertedWeight: 800, Length: 25, Width: 20, Height: 8,
  })), 204);
  const s = await shipment();
  assert.equal(Number(s.shipping_fee), 18000);
  assert.equal(Number(s.estimated_shipping_fee), 18000);
  assert.equal(s.approval_status, 'APPROVED');
  assert.equal(s.approval_revision, s.revision);
  assert.equal(s.shipping_fee_payment_status, 'UNVERIFIED');
  assert.equal(s.shipping_fee_paid_at, null);
  assert.equal(s.shipping_details.ghn_webhook.update_fee.actual_shipping_fee, 23000);
  assert.equal(s.shipping_details.ghn_webhook.update_payment_type.payment_type, 2);
  assert.equal(s.shipping_details.ghn_webhook.update_payment_type.cod_amount, 0);
  assert.equal(s.shipping_details.ghn_webhook.update_weight.Weight, 600);
  assert(!JSON.stringify(await audit()).includes('sensitive'));
});

test('requires current Order Info and a Farm return destination for terminal updates', async (t) => {
  const { db, post, shipment, audit, order, orderFetch } = await setup(t);
  await post(event('create', 'ready_to_pick', 1));
  const cancel = event('switch_status', 'cancel', 3);
  const errors = t.mock.method(console, 'error', () => {});
  orderFetch.mock.mockImplementationOnce(async () => {
    throw new Error('staging-test-token');
  });
  assert.equal(await post(cancel), 503);
  assert.equal(errors.mock.callCount(), 1);
  assert.deepEqual(errors.mock.calls[0].arguments, ['GHN webhook processing failed', { cause: 'GHN_ORDER_INFO' }]);
  assert.equal((await audit()).length, 2);
  Object.assign(order, { status: 'picked', updated_date: time(4) });
  assert.equal(await post(cancel), 204);
  assert.equal((await shipment()).status, 'PENDING');
  assert.equal((await audit()).at(-1).payload.outcome, 'superseded_by_order_info');

  Object.assign(order, { status: 'cancel', updated_date: time(5) });
  assert.equal(await post(event('switch_status', 'cancel', 5)), 204);
  assert.equal((await shipment()).status, 'CANCELLED');
  assert.equal((await shipment()).ghn_order_state, 'CANCELLED');
  await post(event('switch_status', 'picked', 6));
  assert.equal((await shipment()).status, 'CANCELLED');

  await db.exec("UPDATE shipments SET status='SHIPPED', ghn_order_state='CREATED' WHERE shipment_id=1");
  Object.assign(order, { status: 'returned', updated_date: time(8), return_address: 'Another warehouse' });
  assert.equal(await post(event('switch_status', 'returned', 8)), 204);
  assert.equal((await shipment()).status, 'SHIPPED');
  Object.assign(order, { updated_date: time(9), return_address: 'Farm' });
  assert.equal(await post(event('switch_status', 'returned', 9)), 204);
  assert.equal((await shipment()).status, 'RETURNED');
  assert.equal((await db.query('SELECT status FROM harvests')).rows[0].status, 'COMPLETED');
});

test('rolls back on audit failure and processes concurrent HTTP retries once', async (t) => {
  const { db, post, shipment, audit } = await setup(t);
  await post(event('create', 'ready_to_pick', 1));
  const picked = event('switch_status', 'picked', 2);
  await db.exec("ALTER TABLE shipment_events ADD CONSTRAINT transient_failure CHECK (event_type <> 'GHN_WEBHOOK_SWITCH_STATUS')");
  assert.equal(await post(picked), 503);
  assert.equal((await shipment()).status, 'PENDING');
  assert.equal((await audit()).length, 2);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM notifications')).rows[0].count, 0);
  await db.exec('ALTER TABLE shipment_events DROP CONSTRAINT transient_failure');
  assert.deepEqual(await Promise.all([post(picked), post(picked), post(picked)]), [204, 204, 204]);
  assert.equal((await audit()).filter((row) => row.event_type === 'GHN_WEBHOOK_SWITCH_STATUS').length, 1);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM notifications')).rows[0].count, 1);
  assert.equal((await shipment()).status, 'SHIPPED');
});
