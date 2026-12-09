const assert = require('node:assert/strict');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');

const postgresPort = Number(process.env.GHN_TEST_POSTGRES_PORT);
const catalogueFile = process.env.GHN_TEST_SCHEMA_FILE || 'tmp/ghn-webhook-schema.json';
const baseQuote = {
  destination: { provinceId: 202, districtId: 1444, wardCode: '20308' },
  weight: 800, length: 20, width: 15, height: 10, serviceTypeId: 2,
  requiredNote: 'CHOXEMHANGKHONGTHU', items: [{ name: 'Nấm', quantity: 1 }],
};

test('GHN shipment workflow with mocked GHN and native PostgreSQL', { skip: !postgresPort }, async (t) => {
  const catalog = JSON.parse(readFileSync(catalogueFile, 'utf8'));
  const db = new Pool({
    host: '127.0.0.1', port: postgresPort, user: 'postgres', password: '', database: 'postgres',
    ssl: false, connectionTimeoutMillis: 3000, max: 6,
  });
  const schema = 'ghn_create_test_' + process.pid;
  const searchPath = 'SET search_path TO ' + schema;
  const observer = await db.connect();
  t.after(async () => {
    observer.release();
    await db.end();
  });
  await observer.query('CREATE SCHEMA ' + schema);
  await observer.query(searchPath);
  await observer.query([
    'CREATE TABLE users (user_id integer PRIMARY KEY)',
    'CREATE TABLE orders (order_id integer PRIMARY KEY, user_id integer, status text, payment_status text)',
    'CREATE TABLE cultivation_sessions (session_id integer PRIMARY KEY, order_id integer UNIQUE, status text)',
    'CREATE TABLE harvest_requests (harvest_request_id integer PRIMARY KEY, session_id integer, status text, harvest_method text)',
    'CREATE TABLE harvests (harvest_request_id integer, session_id integer, status text, harvested_by integer, usable_weight_kg numeric)',
    'CREATE TABLE notifications (user_id integer, notification_type text, title text, message text, created_by integer, reference_type text, reference_id integer)',
    'CREATE SEQUENCE shipments_shipment_id_seq',
  ].join(';'));
  for (const table of ['shipments', 'shipment_events']) {
    const columns = catalog.columns.filter((row) => row.tbl === table).map((row) => {
      const identity = row.attidentity ? ' GENERATED ALWAYS AS IDENTITY' : '';
      const defaultValue = row.def ? ' DEFAULT ' + row.def : '';
      return row.attname + ' ' + row.type + identity + defaultValue + (row.attnotnull ? ' NOT NULL' : '');
    });
    await observer.query('CREATE TABLE ' + table + '(' + columns.join(', ') + ')');
  }
  for (const constraint of [...catalog.constraints.filter((row) => row.contype !== 'f'),
    ...catalog.constraints.filter((row) => row.contype === 'f')]) {
    await observer.query('ALTER TABLE ' + constraint.tbl + ' ADD CONSTRAINT ' + constraint.conname + ' ' + constraint.definition);
  }
  const constraintIndexNames = new Set(catalog.constraints.map((row) => row.conname));
  for (const index of catalog.indexes.filter((row) => !constraintIndexNames.has(row.name))) {
    await observer.query(index.definition.replace('ON public.', 'ON ' + schema + '.'));
  }
  await observer.query('ALTER TABLE shipment_events ENABLE ROW LEVEL SECURITY');
  await observer.query('INSERT INTO users VALUES (1), (2), (3)');

  const backendPids = [];
  let holdReservation;
  t.mock.method(require('../src/config/db'), 'connect', async () => {
    const connection = await db.connect();
    await connection.query(searchPath);
    backendPids.push(connection.processID);
    return {
      async query(sql, values) {
        if (holdReservation && sql.includes("SET ghn_order_state = 'CREATING'")) await holdReservation();
        return connection.query(sql, values);
      },
      release: connection.release.bind(connection),
    };
  });
  t.mock.method(require('../src/models/user.model'), 'findById', async (id) => ({
    user_id: id, role_id: id, status: 'ACTIVE',
  }));
  const env = require('../src/config/env');
  const config = { ghnBaseUrl: 'https://dev-online-gateway.ghn.vn',
    ghnToken: randomUUID(), ghnShopId: '12', ghnWebhookSecret: randomUUID() };
  Object.assign(env, config);
  const fetchLocal = globalThis.fetch;
  const calls = [];
  const orders = new Map();
  let onCreate;
  const json = (code, data, message) => new Response(JSON.stringify({ code, data, message }), { status: code });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.host, 'dev-online-gateway.ghn.vn');
    const path = url.pathname.split('/').at(-1);
    const body = options.body && JSON.parse(options.body);
    calls.push({ path, body, query: url.searchParams });
    switch (path) {
      case 'province': return json(200, [{ ProvinceID: 202, ProvinceName: 'Hồ Chí Minh' }]);
      case 'district': return json(200, [{ DistrictID: 1444, DistrictName: 'Quận 3' }]);
      case 'ward': return json(200, [{ WardCode: '20308', WardName: 'Phường Võ Thị Sáu' }]);
      case 'all': return json(200, [{ _id: 1000001, name: 'Hồ Chí Minh' }]);
      case 'all-by-province-id': return json(200, [{ _id: 1003646, name: 'Phường Vũng Tàu' }]);
      case 'fee': return json(200, { total: 23000 });
      case 'detail-by-client-code': {
        const order = orders.get(url.searchParams.get('client_order_code'));
        return order ? json(200, order) : json(400, null, 'Đơn hàng không tồn tại');
      }
      case 'detail': {
        const order = [...orders.values()].find((value) => value.order_code === url.searchParams.get('order_code'));
        return order ? json(200, order) : json(400, null, 'Đơn hàng không tồn tại');
      }
      case 'create': return onCreate(body);
      default: throw new Error('Unexpected GHN method');
    }
  });
  function createAtGhn(body, status = 'ready_to_pick') {
    const order = {
      order_code: 'T' + (orders.size + 1), client_order_code: body.client_order_code, shop_id: 12,
      status, updated_date: '2026-11-21T08:00:01Z', created_date: '2026-11-21T08:00:00Z',
      payment_type_id: 2, cod_amount: 0,
    };
    orders.set(order.client_order_code, order);
    return order;
  }
  onCreate = async (body) => json(200, { order_code: createAtGhn(body).order_code, total_fee: 24000 });

  const server = require('../src/app').listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const host = 'http://127.0.0.1:' + server.address().port;
  function ghRequest(id, action, body, role = 2, method = 'POST') {
    const url = '/api/shipments/' + id + '/' + action;
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer '
      + jwt.sign({}, env.jwtSecret, { subject: String(role) }) };
    return fetchLocal(host + url, { method, headers, body: JSON.stringify(body) });
  }
  async function callback(order, status, time = order.updated_date) {
    const headers = { 'Content-Type': 'application/json', 'X-Webhook-Secret': config.ghnWebhookSecret };
    return fetchLocal(host + '/api/webhooks/ghn', {
      method: 'POST', headers, body: JSON.stringify({
        OrderCode: order.order_code, ClientOrderCode: order.client_order_code, ShopID: 12, Status: status,
        Type: status === 'ready_to_pick' ? 'create' : 'switch_status', Time: time,
      }),
    });
  }
  async function seed(id) {
    await observer.query('INSERT INTO orders VALUES ($1, 3, $2, $3)', [id, 'COMPLETED', 'PAID']);
    await observer.query("INSERT INTO cultivation_sessions VALUES ($1, $1, 'COMPLETED')", [id]);
    await observer.query("INSERT INTO harvest_requests VALUES ($1, $1, 'COMPLETED', 'DELIVERY')", [id]);
    await observer.query("INSERT INTO harvests VALUES ($1, $1, 'COMPLETED', 2, 0.500)", [id]);
    await observer.query(
      "INSERT INTO shipments (shipment_id, order_id, harvest_request_id, address, recipient_name, recipient_phone)"
        + " VALUES ($1, $1, $1, 'Địa chỉ kiểm thử', 'Khách thử', '0900000007')", [id],
    );
  }
  async function prepare(id, quote = baseQuote) {
    await seed(id);
    const response = await ghRequest(id, 'ghn/quote', quote);
    assert.equal(response.status, 200, await response.clone().text());
    const { data } = await response.json();
    const approved = await ghRequest(id, 'ghn/approve', { revision: data.revision });
    assert.equal(approved.status, 200, await approved.clone().text());
    return data.revision;
  }
  const create = (id, body = {}, role) => ghRequest(id, 'ghn/create', body, role);
  const shipment = async (id) => (await observer.query('SELECT * FROM shipments WHERE shipment_id=$1', [id])).rows[0];
  const events = async (id, type) => (await observer.query(
    'SELECT * FROM shipment_events WHERE shipment_id=$1 AND event_type=$2', [id, type],
  )).rows;
  const createCount = () => calls.filter((call) => call.path === 'create').length;

  await t.test('quote, Farm approval and repeat Create Order use the approved inputs', async () => {
    const revision = await prepare(1);
    assert.equal((await create(1, {}, 3)).status, 403);
    assert.equal((await create(1, { shippingFee: 1 })).status, 400);
    const first = await create(1, {}, 1);
    assert.equal(first.status, 200, await first.clone().text());
    const { data } = await first.json();
    const repeat = await create(1);
    assert.deepEqual((await repeat.json()).data, data);
    assert.equal(createCount(), 1);
    const body = calls.find((call) => call.path === 'create').body;
    assert.equal(body.payment_type_id, 2);
    assert.equal(body.cod_amount, 0);
    assert.equal(body.to_district_name, 'Quận 3');
    const record = await shipment(1);
    assert.equal(record.status, 'PENDING');
    assert.equal(record.ghn_order_code, data.ghnOrderCode);
    assert.equal(record.revision, revision);
    assert.equal(Number(record.estimated_shipping_fee), 23000);
    assert.equal(record.approval_revision, revision);
    assert.equal(record.shipping_fee_payment_status, 'UNVERIFIED');
    assert.equal(record.delivery_result, null);
    assert.equal((await events(1, 'GHN_ORDER_LINKED')).length, 1);
  });

  await t.test('pickup, missing yield, missing dimensions, invalid ward and stale quote cannot create', async () => {
    await seed(2);
    await observer.query("UPDATE harvest_requests SET harvest_method='PICKUP' WHERE harvest_request_id=2");
    assert.equal((await ghRequest(2, 'ghn/quote', baseQuote)).status, 409);
    assert.equal((await create(2)).status, 409);
    await observer.query("UPDATE harvest_requests SET harvest_method='DELIVERY' WHERE harvest_request_id=2");
    await observer.query('UPDATE harvests SET usable_weight_kg=0 WHERE session_id=2');
    assert.equal((await create(2)).status, 409);
    await observer.query('UPDATE harvests SET usable_weight_kg=0.5 WHERE session_id=2');
    assert.equal((await ghRequest(2, 'ghn/quote', { ...baseQuote, length: undefined })).status, 400);
    assert.equal((await ghRequest(2, 'ghn/quote', { ...baseQuote, destination: { ...baseQuote.destination, wardCode: 'BAD' } })).status, 422);
    const quote = await ghRequest(2, 'ghn/quote', { ...baseQuote, destination: { provinceId: 1000001, wardId: 1003646 } });
    assert.equal(quote.status, 200);
    const { data } = await quote.json();
    assert.equal((await ghRequest(2, 'ghn/approve', { revision: data.revision }, 1)).status, 403);
    assert.equal((await create(2)).status, 409);
    assert.equal((await ghRequest(2, 'ghn/approve', { revision: data.revision - 1 })).status, 409);
    assert.equal((await ghRequest(2, 'ghn/approve', { revision: data.revision })).status, 200);
    await observer.query('UPDATE shipments SET revision=revision+1, approval_revision=revision+1 WHERE shipment_id=2');
    assert.equal((await create(2)).status, 409);
    assert.equal(createCount(), 1);
  });

  await t.test('two connections contend on the same row and only one Create Order call is sent', async () => {
    await prepare(3);
    const before = createCount();
    let unlock;
    const held = new Promise((resolve) => { unlock = resolve; });
    let onLocked;
    const locked = new Promise((resolve) => { onLocked = resolve; });
    let respond;
    const upstreamGate = new Promise((resolve) => { respond = resolve; });
    onCreate = async (body) => {
      await upstreamGate;
      return json(200, { order_code: createAtGhn(body).order_code });
    };
    holdReservation = async () => {
      holdReservation = null;
      onLocked();
      await held;
    };
    const start = backendPids.length;
    const first = create(3);
    await Promise.race([locked, first.then((response) => assert.fail('Create returned early: ' + response.status))]);
    const second = create(3);
    let seen = false;
    try {
      for (let i = 0; i < 100 && !seen; i += 1) {
        if (backendPids[start + 1]) {
          assert.notEqual(backendPids[start], backendPids[start + 1]);
          const { rows: [lock] } = await observer.query('SELECT pg_blocking_pids($1) AS pids', [backendPids[start + 1]]);
          seen = lock.pids.includes(backendPids[start]);
        }
        if (!seen) await delay(10);
      }
    } finally { unlock(); }
    try {
      assert(seen, 'Second PostgreSQL backend must wait for the shipment lock');
      assert.equal((await second).status, 202);
      assert.equal(createCount(), before + 1);
    } finally { respond(); }
    assert.equal((await first).status, 200);
    assert.equal((await events(3, 'GHN_CREATE_REQUESTED')).length, 1);
    assert.equal((await events(3, 'GHN_ORDER_LINKED')).length, 1);
  });

  await t.test('timeout after GHN accepts the order reconciles by reference without another POST', async () => {
    await prepare(4);
    const before = createCount();
    onCreate = async (body) => {
      createAtGhn(body, 'delivering');
      throw new Error('Timeout');
    };
    const timedOut = await create(4);
    assert.equal(timedOut.status, 202);
    assert.equal((await shipment(4)).ghn_order_state, 'CREATE_UNKNOWN');
    assert.equal((await create(4)).status, 200);
    assert.equal((await shipment(4)).status, 'IN_TRANSIT');
    assert.equal((await shipment(4)).ghn_raw_status, 'delivering');
    assert.equal(createCount(), before + 1);
  });

  await t.test('timeout before acceptance retries a confirmed missing reference with the same client code', async () => {
    await prepare(5);
    let reference;
    onCreate = async (body) => {
      reference = body.client_order_code;
      throw new Error('Timeout');
    };
    assert.equal((await create(5)).status, 202);
    onCreate = async (body) => {
      assert.equal(body.client_order_code, reference);
      return json(200, { order_code: createAtGhn(body).order_code });
    };
    assert.equal((await create(5)).status, 200);
    assert.equal((await events(5, 'GHN_CREATE_REQUESTED')).length, 2);
  });

  await t.test('callback links and advances the order while Create Order response is still pending', async () => {
    await prepare(6);
    onCreate = async (body) => {
      const order = createAtGhn(body, 'picked');
      assert.equal((await callback(order, 'picked')).status, 204);
      return json(200, { order_code: order.order_code, total_fee: 24000 });
    };
    const result = await create(6);
    assert.equal(result.status, 200, await result.clone().text());
    const saved = await shipment(6);
    assert.equal(saved.status, 'SHIPPED');
    assert.equal(saved.ghn_raw_status, 'picked');
    assert.equal(saved.shipping_details.ghn_create.source, 'WEBHOOK');
    assert.equal(saved.shipping_details.ghn_create.actual_shipping_fee, 24000);
    assert.equal((await events(6, 'GHN_ORDER_LINKED')).length, 1);
    assert.equal((await ghRequest(6, 'confirm-received', {}, 3, 'PATCH')).status, 409);
    const order = orders.get(saved.ghn_create_reference);
    assert.equal((await callback(order, 'delivered', '2026-11-21T08:01:01Z')).status, 204);
    const delivered = await shipment(6);
    assert.equal(delivered.delivery_result, null);
    assert.equal(delivered.shipping_fee_payment_status, 'UNVERIFIED');
    const confirmed = await ghRequest(6, 'confirm-received', {}, 3, 'PATCH');
    assert.equal(confirmed.status, 200);
    assert.equal((await confirmed.json()).data.ghn_create_reference, undefined);
    assert.equal((await shipment(6)).delivery_result, 'SUCCESSFUL');
  });

  await t.test('definitive rejection and rate limiting are classified without losing the reservation', async () => {
    await prepare(7);
    onCreate = async () => json(400, null, 'GHN validation failure');
    const rejected = await create(7);
    assert.equal(rejected.status, 422);
    assert.equal((await rejected.json()).code, 'GHN_REJECTED');
    assert.equal((await shipment(7)).ghn_order_state, 'CREATE_FAILED');
    onCreate = async () => json(429, null);
    const rateLimited = await create(7);
    assert.equal(rateLimited.status, 202);
    assert.equal((await rateLimited.json()).data.retryReason, 'GHN_RATE_LIMITED');
    assert.equal((await shipment(7)).ghn_order_state, 'CREATE_UNKNOWN');
    assert.equal((await ghRequest(7, 'ghn/quote', baseQuote)).status, 409);
  });

  await t.test('link persistence rollback leaves the reference available for Order Info recovery', async () => {
    await prepare(8);
    await observer.query("ALTER TABLE shipment_events ADD CONSTRAINT ghntest_reject_link CHECK (event_type <> 'GHN_ORDER_LINKED') NOT VALID");
    onCreate = async (body) => json(200, { order_code: createAtGhn(body).order_code });
    const before = createCount();
    assert.equal((await create(8)).status, 500);
    assert.equal((await shipment(8)).ghn_order_code, null);
    assert.equal((await events(8, 'GHN_ORDER_LINKED')).length, 0);
    await observer.query('ALTER TABLE shipment_events DROP CONSTRAINT ghntest_reject_link');
    assert.equal((await create(8)).status, 200);
    assert.equal(createCount(), before + 1);
    assert.equal((await events(8, 'GHN_ORDER_LINKED')).length, 1);
  });
});
