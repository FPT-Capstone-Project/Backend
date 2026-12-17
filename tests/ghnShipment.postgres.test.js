const assert = require('node:assert/strict');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');

const postgresPort = Number(process.env.GHN_TEST_POSTGRES_PORT);
const catalogueFile = process.env.GHN_TEST_SCHEMA_FILE || 'tmp/ghn-webhook-schema.json';
const baseQuote = { requiredNote: 'CHOXEMHANGKHONGTHU' };
const parcel = { weight: 800, length: 20, width: 15, height: 10 };
const delivery = {
  recipient_name: 'Khách thử', recipient_phone: '0900000007', province_id: 1000001,
  province_name: 'Hồ Chí Minh', ward_id: 1003646, ward_name: 'Phường Vũng Tàu',
  address_line: '15 Thùy Vân', full_address: '15 Thùy Vân, Phường Vũng Tàu, Hồ Chí Minh',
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
    `CREATE TABLE users (user_id integer PRIMARY KEY, role_id integer, email text, full_name text,
      phone text, address text, status text DEFAULT 'ACTIVE', created_at timestamptz, updated_at timestamptz)`,
    'CREATE TABLE orders (order_id integer PRIMARY KEY, user_id integer, status text, payment_status text)',
    'CREATE TABLE mushroom_types (mushroom_type_id integer PRIMARY KEY, name text)',
    "INSERT INTO mushroom_types VALUES (1, 'Nấm bào ngư')",
    'CREATE TABLE cultivation_sessions (session_id integer PRIMARY KEY, order_id integer UNIQUE, status text, mushroom_type_id integer)',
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
  await observer.query(`INSERT INTO users (user_id, role_id, email, full_name, phone, address) VALUES
    (1, 1, 'admin@example.test', 'Admin', '0900000001', NULL),
    (2, 2, 'farm@example.test', 'Farm', '0900000002', NULL),
    (3, 3, 'customer@example.test', 'Khách thử', '0900000007', 'Legacy address')`);
  const addressMigration = readFileSync('migrations/050_add_delivery_address_snapshots.sql', 'utf8');
  await observer.query(addressMigration.replaceAll('public.', schema + '.'));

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
  t.mock.method(require('../src/config/db'), 'query', observer.query.bind(observer));
  const env = require('../src/config/env');
  const config = { ghnBaseUrl: 'https://dev-online-gateway.ghn.vn',
    ghnToken: randomUUID(), ghnShopId: '12', ghnWebhookSecret: randomUUID(),
    ghnFrom: {
      name: 'SmartMush Farm', phone: '0379896749', addressLine: 'Cầu Vồng', provinceId: 1000001,
      provinceName: 'Hồ Chí Minh', wardId: 1003575, wardName: 'Phường Long Bình', isNewAddress: true,
    } };
  Object.assign(env, config);
  const fetchLocal = globalThis.fetch;
  const calls = [];
  const orders = new Map();
  let onCreate;
  let onFee;
  let onDetail;
  const json = (code, data, message) => new Response(JSON.stringify({ code, data, message }), { status: code });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.host, 'dev-online-gateway.ghn.vn');
    assert.equal(options.headers.Token, config.ghnToken);
    assert.equal(options.headers.ShopId, config.ghnShopId);
    const path = url.pathname.split('/').at(-1);
    const body = options.body && JSON.parse(options.body);
    calls.push({ path, body, query: url.searchParams });
    switch (path) {
      case 'all':
        assert.equal(url.pathname, '/shiip/public-api/v3/master-data/province/all');
        return json(200, [
          { _id: 1000001, name: 'Hồ Chí Minh', status: 1, internal: config.ghnToken },
          { _id: 1000002, name: 'Hà Nội', status: 1 },
          { _id: 1000003, name: 'Inactive', status: 0 },
        ]);
      case 'all-by-province-id':
        assert.equal(url.pathname, '/shiip/public-api/v3/master-data/ward/all-by-province-id');
        assert.equal(url.searchParams.get('offset'), '0');
        assert.equal(url.searchParams.get('limit'), '200');
        return json(200, url.searchParams.get('province_id') === '1000001' ? [
          { _id: 1003575, name: 'Phường Long Bình', status: 1 },
          { _id: 1003646, name: 'Phường Vũng Tàu', status: 1 },
          { _id: 1003650, name: 'Inactive', status: 0 },
        ] : null);
      case 'fee':
        await onFee?.();
        return json(200, { total: 23000 });
      case 'preview':
        return json(200, { order_code: '', total_fee: 23000 });
      case 'detail-by-client-code': {
        const order = orders.get(url.searchParams.get('client_order_code'));
        return order ? json(200, order) : json(400, null, 'Đơn hàng không tồn tại');
      }
      case 'detail': {
        const order = [...orders.values()].find((value) => value.order_code === url.searchParams.get('order_code'));
        if (onDetail) return onDetail(order);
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
  function apiRequest(url, body, role, method) {
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer '
      + jwt.sign({}, env.jwtSecret, { subject: String(role) }) };
    return fetchLocal(host + url, { method, headers, body: JSON.stringify(body) });
  }
  function ghRequest(id, action, body, role = 2, method = 'POST') {
    return apiRequest('/api/shipments/' + id + '/' + action, body, role, method);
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
    await observer.query("INSERT INTO cultivation_sessions VALUES ($1, $1, 'COMPLETED', 1)", [id]);
    await observer.query("INSERT INTO harvest_requests VALUES ($1, $1, 'COMPLETED', 'DELIVERY')", [id]);
    await observer.query("INSERT INTO harvests VALUES ($1, $1, 'COMPLETED', 2, 0.500)", [id]);
    await observer.query(
      'INSERT INTO shipments (shipment_id, order_id, harvest_request_id, address, recipient_name, recipient_phone, shipping_details)'
        + ' VALUES ($1, $1, $1, $2, $3, $4, $5)', [id, delivery.full_address, delivery.recipient_name,
        delivery.recipient_phone, { delivery_address: delivery }],
    );
  }
  async function prepare(id, quote = baseQuote) {
    await seed(id);
    const packed = await ghRequest(id, 'details', parcel, 2, 'PATCH');
    assert.equal(packed.status, 200, await packed.clone().text());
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

  await t.test('authenticated GHN catalogue exposes only active IDs and names, and caches null and populated results', async () => {
    const path = '/api/ghn/master-data/provinces';
    assert.equal((await fetchLocal(host + path)).status, 401);
    const response = await apiRequest(path, undefined, 3, 'GET');
    assert.deepEqual(await response.json(), { data: [
      { _id: 1000001, name: 'Hồ Chí Minh' }, { _id: 1000002, name: 'Hà Nội' },
    ] });
    const wards = await apiRequest(path + '/1000001/wards', undefined, 3, 'GET');
    assert.deepEqual((await wards.json()).data.map((ward) => ward._id), [1003575, 1003646]);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const empty = await apiRequest(path + '/1000002/wards', undefined, 3, 'GET');
      assert.deepEqual(await empty.json(), { data: [] });
    }
    assert.equal((await apiRequest(path + '/1000003/wards', undefined, 3, 'GET')).status, 422);
    assert.equal(calls.filter((call) => call.path === 'all').length, 1);
    assert.equal(calls.filter((call) => call.path === 'all-by-province-id').length, 2);
  });

  await t.test('profile saves canonical addresses and keeps existing fields and identity', async () => {
    const path = '/api/users/me';
    const get = async () => (await (await apiRequest(path, undefined, 3, 'GET')).json()).user;
    const patch = (body) => apiRequest(path, body, 3, 'PATCH');
    assert.equal((await get()).delivery_address_details, null);
    const address = { provinceId: 1000001, wardId: 1003646, addressLine: ' 15 Thùy Vân ', wardName: 'Client value' };
    const response = await patch({ deliveryAddressDetails: address });
    assert.equal(response.status, 200, await response.clone().text());
    const profile = await get();
    assert.equal(profile.address, 'Legacy address');
    assert.equal(profile.phone, '0900000007');
    assert.equal(profile.full_name, 'Khách thử');
    assert.equal(profile.email, 'customer@example.test');
    assert.deepEqual(profile.delivery_address_details, {
      provinceId: address.provinceId, provinceName: 'Hồ Chí Minh', wardId: address.wardId,
      wardName: 'Phường Vũng Tàu', addressLine: '15 Thùy Vân', fullAddress: delivery.full_address,
    });
    assert.equal((await patch({ deliveryAddressDetails: { ...address, provinceId: 1000003 } })).status, 422);
    assert.equal((await patch({ deliveryAddressDetails: { ...address, provinceId: 1000002 } })).status, 422);
    assert.equal((await patch({ user_id: 2, recipientName: 'Override' })).status, 400);
    assert.deepEqual(await get(), profile);
  });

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
    assert.equal(body.is_new_from_address, true);
    assert.equal(body.from_name, 'SmartMush Farm');
    assert.equal(body.from_phone, '0379896749');
    assert.equal(body.from_address, 'Cầu Vồng, Phường Long Bình, Hồ Chí Minh');
    assert.equal(body.from_ward_name, 'Phường Long Bình');
    assert.equal(body.from_province_name, 'Hồ Chí Minh');
    assert.equal(body.from_address_v2, undefined);
    assert.equal(body.from_ward_id_v2, undefined);
    assert.equal(body.is_new_to_address, true);
    assert.equal(body.to_name, delivery.recipient_name);
    assert.equal(body.to_phone, delivery.recipient_phone);
    assert.equal(body.to_address, delivery.full_address);
    assert.equal(body.to_ward_name, delivery.ward_name);
    assert.equal(body.to_province_name, delivery.province_name);
    assert.equal(body.to_address_v2, undefined);
    assert.equal(body.to_ward_id_v2, undefined);
    assert.equal(body.to_district_name, undefined);
    const fee = calls.find((call) => call.path === 'fee').body;
    assert.deepEqual(fee, {
      ...parcel, is_new_from_address: true, from_ward_id_v2: 1003575, from_address_v2: 'Cầu Vồng, Phường Long Bình, Hồ Chí Minh',
      is_new_to_address: true, to_ward_id_v2: delivery.ward_id, to_address_v2: delivery.full_address,
      service_type_id: 2, insurance_value: 0, cod_value: 0,
    });
    const record = await shipment(1);
    assert.equal(record.status, 'PENDING');
    assert.equal(record.shipped_at, null);
    assert.equal(Number(record.shipping_fee), 0);
    assert.deepEqual(record.shipping_details.ghn_quote.fee_request, fee);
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
    assert.equal((await ghRequest(2, 'ghn/quote', {})).status, 422);
    assert.equal((await ghRequest(2, 'ghn/quote', { districtId: 1444, ward_code: 'BAD' })).status, 400);
    assert.equal((await ghRequest(2, 'details', { ...parcel, length: undefined }, 2, 'PATCH')).status, 400);
    assert.equal((await ghRequest(2, 'details', parcel, 2, 'PATCH')).status, 200);
    const quote = await ghRequest(2, 'ghn/quote', {});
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

  await t.test('parcel and farm address changes invalidate approvals and heavy parcels use item dimensions', async () => {
    const oldRevision = await prepare(9);
    const heavy = { ...parcel, weight: 20000 };
    const saveParcel = (body) => ghRequest(9, 'details', body, 2, 'PATCH');
    assert.equal((await saveParcel(parcel)).status, 200);
    assert.equal((await shipment(9)).approval_revision, oldRevision);
    assert.equal((await saveParcel(heavy)).status, 200);
    const changed = await shipment(9);
    assert.equal(changed.approval_revision, null);
    assert.equal(changed.estimated_shipping_fee, null);
    assert.equal(changed.shipped_at, null);
    assert.equal(changed.shipping_details.ghn_quote, undefined);
    assert.equal((await create(9)).status, 409);
    const response = await ghRequest(9, 'ghn/quote', {});
    const { data } = await response.json();
    assert.equal(response.status, 200);
    const { fee_request: fee, body } = (await shipment(9)).shipping_details.ghn_quote;
    assert.equal(fee.service_type_id, 5);
    assert.deepEqual(fee.items, [{ name: 'Nấm bào ngư', quantity: 1, ...heavy }]);
    assert.deepEqual(body.items, fee.items);
    assert.equal((await ghRequest(9, 'ghn/approve', { revision: data.revision })).status, 200);
    env.ghnFrom.addressLine = 'Cầu Vồng 2';
    try {
      assert.equal((await create(9)).status, 409);
      assert.equal((await ghRequest(9, 'ghn/approve', { revision: data.revision })).status, 409);
      assert.equal((await ghRequest(9, 'ghn/quote', {})).status, 200);
      assert.match((await shipment(9)).shipping_details.pickup_address.full_address, /^Cầu Vồng 2,/);
    } finally {
      env.ghnFrom.addressLine = 'Cầu Vồng';
    }
    await observer.query(`UPDATE shipments SET shipping_details = jsonb_set(shipping_details, '{ghn_quote,expires_at}',
      '"2000-01-01T00:00:00Z"') WHERE shipment_id=9`);
    assert.equal((await ghRequest(9, 'ghn/approve', { revision: (await shipment(9)).revision })).status, 409);
  });

  await t.test('legacy snapshots are rejected and changes during the fee call prevent a stale save', async () => {
    await seed(10);
    await observer.query("UPDATE shipments SET shipping_details = NULL WHERE shipment_id=10");
    assert.equal((await (await ghRequest(10, 'ghn/quote', {})).json()).code, 'GHN_ADDRESS_SNAPSHOT_REQUIRED');
    await seed(11);
    assert.equal((await ghRequest(11, 'details', parcel, 2, 'PATCH')).status, 200);
    onFee = async () => {
      assert.equal((await ghRequest(11, 'details', { ...parcel, height: 12 }, 2, 'PATCH')).status, 200);
    };
    try {
      assert.equal((await ghRequest(11, 'ghn/quote', {})).status, 409);
      onFee = async () => {
        await observer.query(`UPDATE shipments SET shipping_details =
          jsonb_set(shipping_details, '{delivery_address,ward_id}', '1003575') WHERE shipment_id=11`);
      };
      assert.equal((await ghRequest(11, 'ghn/quote', {})).status, 409);
      assert.equal((await shipment(11)).fee_quoted_at, null);
    } finally {
      onFee = null;
    }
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

  await t.test('customer and immediate Admin receipt compete on the current delivered order', async () => {
    await prepare(12);
    onCreate = async (body) => json(200, { order_code: createAtGhn(body, 'picked').order_code });
    assert.equal((await create(12)).status, 200);
    const { ghn_create_reference: reference } = await shipment(12);
    assert.equal((await callback(orders.get(reference), 'delivered', '2026-11-21T08:02:00Z')).status, 204);
    const receive = (body, role) => ghRequest(12, 'confirm-received', body, role, 'PATCH');
    const results = await Promise.all([
      receive({ verificationNote: 'Verified the current GHN carrier delivery.' }, 1),
      receive({}, 3),
    ]);
    assert.deepEqual(results.map((response) => response.status).sort(), [200, 409]);
    const saved = await shipment(12);
    assert.equal(saved.shipping_fee_payment_status, 'UNVERIFIED');
    assert.equal(saved.delivery_result, 'SUCCESSFUL');
    const audit = await events(12, 'RECEIPT_CONFIRMED');
    assert.equal(audit.length, 1);
  });

  await t.test('Admin can confirm immediately with a note and is recorded as role 1', async () => {
    await prepare(13);
    assert.equal((await create(13)).status, 200);
    const { ghn_create_reference: reference } = await shipment(13);
    assert.equal((await callback(orders.get(reference), 'delivered', '2026-11-21T08:02:00Z')).status, 204);
    const receive = (body) => ghRequest(13, 'confirm-received', body, 1, 'PATCH');
    assert.equal((await receive({})).status, 400);
    assert.equal((await receive({ verificationNote: 'Verified the current GHN carrier delivery.' })).status, 200);
    assert.equal((await shipment(13)).confirmed_by_role_id, 1);
    assert.equal((await events(13, 'RECEIPT_CONFIRMED'))[0].payload.source, 'ADMIN_OVERRIDE');
  });

  const sync = (id, role, body) => ghRequest(id, 'sync-ghn-status', body, role);
  const orderHistory = (id, role) => apiRequest('/api/shipments/orders/' + id, undefined, role, 'GET');
  const syncType = 'GHN_ORDER_INFO_SYNC';

  await t.test('sync requires authenticated staff, a linked GHN order and the permitted shop scope', async () => {
    onCreate = async (body) => json(200, { order_code: createAtGhn(body).order_code, total_fee: 24000 });
    await prepare(20);
    await seed(21);
    const before = calls.length;
    assert.equal((await fetchLocal(host + '/api/shipments/20/sync-ghn-status', { method: 'POST' })).status, 401);
    assert.equal((await sync(20, 3)).status, 403);
    assert.equal((await sync(20, 2, { orderCode: 'manual' })).status, 400);
    assert.equal((await sync(999, 2)).status, 404);
    assert.equal((await (await sync(20, 2)).json()).code, 'GHN_ORDER_CODE_REQUIRED');
    assert.equal((await (await sync(21, 1)).json()).code, 'GHN_NOT_LINKED');
    assert.equal(calls.length, before);

    assert.equal((await create(20)).status, 200);
    const shopId = env.ghnShopId;
    const afterCreate = calls.length;
    try {
      env.ghnShopId = '13';
      const denied = await sync(20, 2);
      assert.equal(denied.status, 403);
      assert.equal((await denied.json()).code, 'GHN_SCOPE');
      assert.equal(calls.length, afterCreate);
    } finally {
      env.ghnShopId = shopId;
    }
  });

  await t.test('sync records Farm pickup and Admin delivery and keeps receipt separate', async () => {
    await prepare(22);
    assert.equal((await create(22)).status, 200);
    const order = orders.get((await shipment(22)).ghn_create_reference);
    const setStatus = (status, updated_date) => Object.assign(order, { status, updated_date });
    setStatus('picked', '2026-11-21T08:01:00.123456Z');
    const [pickup, repeat] = await Promise.all([sync(22, 2), sync(22, 2)]);
    assert.equal(pickup.status, 200, await pickup.clone().text());
    assert.equal(repeat.status, 200);
    const results = await Promise.all([pickup.json(), repeat.json()]);
    assert.deepEqual(results.map(({ data }) => data.synchronization.outcome).sort(), ['applied', 'duplicate']);
    const { shipment: picked, synchronization: firstSync } = results[0].data;
    assert.equal(picked.status, 'SHIPPED');
    assert.equal(picked.ghn_order_code, order.order_code);
    assert.equal(firstSync.eventId, results[1].data.synchronization.eventId);
    const [audit] = await events(22, syncType);
    assert.equal(audit.actor_user_id, 2);
    assert.equal(audit.ghn_order_code, order.order_code);
    assert.equal(audit.ghn_raw_status, 'picked');
    assert.equal(audit.received_at.toISOString(), firstSync.synchronizedAt);
    assert.deepEqual(audit.payload, { previous_status: 'PENDING', new_status: 'SHIPPED', outcome: 'applied' });
    assert.equal((await events(22, syncType)).length, 1);

    setStatus('delivered', '2026-11-21T08:03:00.123456Z');
    assert.equal((await sync(22, 1)).status, 200);
    const delivered = await shipment(22);
    assert.equal(delivered.ghn_raw_status, 'delivered');
    assert.ok(delivered.ghn_delivery_reported_at);
    assert.equal(delivered.status, 'SHIPPED');
    assert.equal(delivered.confirmed_at, null);
    assert.equal((await events(22, syncType)).find((e) => e.ghn_raw_status === 'delivered').actor_user_id, 1);

    const older = '2026-11-21T08:03:00.123455Z';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      assert.equal((await callback(order, 'delivering', older)).status, 204);
    }
    assert.equal((await events(22, 'GHN_WEBHOOK_SWITCH_STATUS')).length, 1);
    setStatus('delivering', older);
    const stale = (await (await sync(22, 1)).json()).data;
    assert.equal(stale.synchronization.outcome, 'stale');
    assert.equal(stale.shipment.ghn_raw_status, 'delivered');
    assert.equal(stale.shipment.adminConfirmation.eligible, true);
    assert.equal((await ghRequest(22, 'confirm-received', {
      verificationNote: 'Internal staff verification detail.',
    }, 1, 'PATCH')).status, 200);

    await observer.query("INSERT INTO users (user_id, role_id, email) VALUES (4, 3, 'other@example.test')");
    assert.equal((await orderHistory(22, 4)).status, 404);
    for (const role of [1, 2, 3]) {
      const response = await orderHistory(22, role);
      assert.equal(response.status, 200, await response.clone().text());
      const { orderId, data: [tracked], total } = await response.json();
      assert.equal(orderId, 22);
      assert.equal(total, 1);
      assert.equal(tracked.shipment_id, 22);
      assert.equal(tracked.harvest_request_id, 22);
      assert.equal(tracked.tracking_code, order.order_code);
      assert.equal(tracked.ghn_order_state, 'CREATED');
      assert.ok(tracked.ghn_status_at);
      assert.equal(tracked.ghn_raw_status, 'delivered');
      assert.equal(tracked.status, 'DELIVERED');
      assert.equal(tracked.receiptConfirmation.confirmed, true);
      assert.deepEqual(tracked.events.slice(0, 5).map(({ source, outcome }) => [source, outcome]), [
        ['CREATE_RESPONSE', 'applied'], ['ORDER_INFO', 'applied'], ['WEBHOOK', 'stale'],
        ['ORDER_INFO', 'stale'], ['ORDER_INFO', 'applied'],
      ]);
      const pickedEvent = tracked.events.find(({ eventId }) => eventId === firstSync.eventId);
      assert.equal(pickedEvent.previousStatus, 'PENDING');
      assert.equal(pickedEvent.newStatus, 'SHIPPED');
      assert.equal(pickedEvent.actorUserId, role === 3 ? null : 2);
      assert.doesNotMatch(JSON.stringify(tracked), /payload|event_key|shipping_details|ghn_create_reference|Internal staff verification detail/);
    }
    setStatus('cancel', '2026-11-21T08:05:00Z');
    const closed = (await (await sync(22, 1)).json()).data;
    assert.equal(closed.synchronization.outcome, 'closed_shipment');
    assert.equal(closed.shipment.status, 'DELIVERED');
    assert.equal(closed.shipment.ghn_raw_status, 'delivered');
  });

  await t.test('sync classifies GHN failures and rolls back when its audit cannot be written', async () => {
    await prepare(23);
    assert.equal((await create(23)).status, 200);
    const order = orders.get((await shipment(23)).ghn_create_reference);
    const check = async (status, code) => {
      const response = await sync(23, 2);
      assert.equal(response.status, status, await response.clone().text());
      const body = await response.json();
      assert.equal(body.code, code);
      assert.ok(body.message);
      assert.ok(!JSON.stringify(body).includes(config.ghnToken));
    };
    try {
      onDetail = () => { throw new Error('simulated transport timeout'); };
      await check(503, 'GHN_UNAVAILABLE');
      onDetail = () => json(401, null, config.ghnToken);
      await check(503, 'GHN_AUTH');
      onDetail = () => json(400, null, 'Đơn hàng không tồn tại');
      await check(404, 'GHN_ORDER_NOT_FOUND');
      onDetail = () => json(200, { ...order, client_order_code: 'different-reference' });
      await check(503, 'GHN_ORDER_INFO');
      onDetail = () => json(200, { ...order, updated_date: 'invalid' });
      await check(503, 'GHN_ORDER_INFO');
      onDetail = () => json(200, { ...order, status: 'unknown_to_backend' });
      await check(503, 'GHN_UNMAPPED_STATUS');
    } finally {
      onDetail = undefined;
    }
    Object.assign(order, { status: 'delivering', updated_date: '2026-11-21T08:04:00Z' });
    await observer.query("ALTER TABLE shipment_events ADD CONSTRAINT ghntest_reject_sync CHECK (event_type <> 'GHN_ORDER_INFO_SYNC') NOT VALID");
    try {
      await check(500, 'GHN_PROCESSING');
      assert.equal((await shipment(23)).status, 'PENDING');
      assert.equal((await events(23, syncType)).length, 0);
    } finally {
      await observer.query('ALTER TABLE shipment_events DROP CONSTRAINT ghntest_reject_sync');
    }
    assert.equal((await sync(23, 2)).status, 200);
    assert.equal((await shipment(23)).status, 'IN_TRANSIT');
  });

  const manualType = 'MANUAL_STATUS_UPDATE';
  const manual = (id, status, role = 2, reason = '  Đã kiểm tra với đơn vị vận chuyển  ') =>
    ghRequest(id, 'manual-status', { status, reason }, role, 'PATCH');
  const notifications = async (id) => (await observer.query(
    "SELECT message FROM notifications WHERE reference_type = 'ORDER' AND reference_id = $1", [id],
  )).rows.map(({ message }) => message);

  await t.test('Admin and Farm record each manual step once, with the correct actor and notifications', async () => {
    for (const [id, role] of [[30, 1], [31, 2]]) {
      await seed(id);
      const before = await shipment(id);
      const steps = ['PICKED_UP', 'DELIVERING', 'DELIVERED'];
      const first = await Promise.all([manual(id, steps[0], role), manual(id, steps[0], role)]);
      assert.deepEqual(first.map(({ status }) => status), [200, 200]);
      const responses = await Promise.all(first.map((response) => response.json()));
      assert.deepEqual(responses.map(({ data }) => data.changed).sort(), [false, true]);
      assert.deepEqual(responses[0].data.manualTracking, responses[1].data.manualTracking);
      for (const step of steps.slice(1)) {
        const response = await manual(id, step, role);
        assert.equal(response.status, 200, await response.clone().text());
        const { data } = await response.json();
        assert.equal(data.changed, true);
        assert.equal(data.manualTracking.status, step);
      }
      const audit = (await events(id, manualType)).sort((a, b) => a.occurred_at - b.occurred_at);
      assert.equal(new Set(audit.map((row) => row.event_key)).size, 3);
      for (const [index, entry] of audit.entries()) {
        assert.equal(entry.shipment_id, id);
        assert.equal(entry.actor_user_id, role);
        assert.ok(entry.occurred_at);
        assert.deepEqual(entry.payload, { source: 'MANUAL', actor_role_id: role, outcome: 'applied',
          previous_status: steps[index - 1] ?? null, new_status: steps[index], reason: 'Đã kiểm tra với đơn vị vận chuyển' });
      }
      assert.deepEqual(await notifications(id), [
        `Đơn hàng #${id}: Đã bàn giao cho đơn vị vận chuyển.`,
        `Đơn hàng #${id}: Đơn hàng đang được giao.`,
        `Đơn hàng #${id}: Đơn hàng đã được xác nhận giao thành công.`,
      ]);
      const after = await shipment(id);
      assert.equal(after.status, 'IN_TRANSIT');
      assert.ok(after.shipped_at);
      assert.equal(after.delivered_at, before.delivered_at);
      assert.equal(after.delivery_result, before.delivery_result);
    }
  });

  await t.test('manual delivery tracking advances fallback lifecycle but receipt confirmation closes shipment', async () => {
    await seed(37);
    assert.equal((await manual(37, 'PICKED_UP')).status, 200);
    assert.equal((await shipment(37)).status, 'SHIPPED');
    assert.equal((await manual(37, 'DELIVERING')).status, 200);
    assert.equal((await shipment(37)).status, 'IN_TRANSIT');
    assert.equal((await manual(37, 'DELIVERED')).status, 200);
    assert.equal((await shipment(37)).status, 'IN_TRANSIT');
    assert.equal((await ghRequest(37, 'confirm-received', {}, 3, 'PATCH')).status, 200);
    assert.equal((await shipment(37)).status, 'DELIVERED');
  });

  await t.test('manual status rejects invalid permissions, bodies, transitions and closed shipments', async () => {
    await seed(32);
    await seed(33);
    await seed(34);
    await observer.query("UPDATE shipments SET status = CASE WHEN shipment_id = 33 THEN 'CANCELLED' ELSE 'RETURNED' END WHERE shipment_id IN (33, 34)");
    assert.equal((await manual(32, 'PICKED_UP', 3)).status, 403);
    assert.equal((await manual(999, 'PICKED_UP')).status, 404);
    for (const body of [{ status: 'PICKED_UP' }, { reason: 'OK' }, { status: 'SHIPPED', reason: 'OK' }]) {
      assert.equal((await ghRequest(32, 'manual-status', body, 2, 'PATCH')).status, 400);
    }
    assert.equal((await manual(32, 'DELIVERING')).status, 409);
    assert.equal((await manual(32, 'PICKED_UP')).status, 200);
    assert.equal((await manual(32, 'DELIVERED')).status, 409);
    assert.equal((await manual(32, 'DELIVERING')).status, 200);
    assert.equal((await manual(32, 'PICKED_UP')).status, 409);
    assert.equal((await manual(33, 'PICKED_UP')).status, 409);
    assert.equal((await manual(34, 'PICKED_UP')).status, 409);
  });

  await t.test('manual status and notification roll back when the audit insert fails', async () => {
    await seed(35);
    await observer.query("ALTER TABLE shipment_events ADD CONSTRAINT ghntest_reject_manual CHECK (event_type <> 'MANUAL_STATUS_UPDATE') NOT VALID");
    try {
      const failed = await manual(35, 'PICKED_UP');
      assert.equal(failed.status, 500);
      assert.deepEqual(await failed.json(), {
        message: 'Manual shipment status update failed', code: 'MANUAL_STATUS_PROCESSING',
      });
      assert.deepEqual(await events(35, manualType), []);
      assert.deepEqual(await notifications(35), []);
      const { data: [record] } = await (await orderHistory(35, 2)).json();
      assert.equal(record.manualTracking, null);
      assert.equal(record.tracking.status, 'PENDING');
    } finally {
      await observer.query('ALTER TABLE shipment_events DROP CONSTRAINT ghntest_reject_manual');
    }
    assert.equal((await manual(35, 'PICKED_UP')).status, 200);
  });

  await t.test('manual delivery works during a GHN outage and stays visible when older carrier updates arrive', async () => {
    await prepare(36);
    assert.equal((await create(36)).status, 200);
    const linked = await shipment(36);
    const order = orders.get(linked.ghn_create_reference);
    const fulfillment = () => observer.query(
      'SELECT hr.status AS request_status, s.status AS session_status, h.status AS harvest_status'
        + ' FROM harvest_requests hr JOIN cultivation_sessions s USING (session_id)'
        + ' JOIN harvests h USING (harvest_request_id, session_id) WHERE hr.harvest_request_id = 36',
    );
    const before = (await fulfillment()).rows;
    const callsBefore = calls.length;
    onDetail = () => { throw new Error('GHN unavailable'); };
    try {
      for (const step of ['PICKED_UP', 'DELIVERING', 'DELIVERED']) {
        const response = await manual(36, step);
        assert.equal(response.status, 200, await response.clone().text());
      }
      assert.equal(calls.length, callsBefore);
    } finally {
      onDetail = undefined;
    }
    const manuallyTracked = await shipment(36);
    assert.equal(manuallyTracked.status, 'IN_TRANSIT');
    assert.ok(manuallyTracked.shipped_at);
    assert.equal(manuallyTracked.ghn_order_code, linked.ghn_order_code);
    assert.deepEqual((await fulfillment()).rows, before);
    assert.equal((await ghRequest(36, 'confirm-received', {}, 3, 'PATCH')).status, 409);

    assert.equal((await callback(order, 'delivering', '2026-11-21T08:03:00Z')).status, 204);
    assert.equal((await callback(order, 'picked', '2026-11-21T08:02:00Z')).status, 204);
    assert.equal((await orderHistory(36, 4)).status, 404);
    for (const role of [2, 3]) {
      const { data: [record] } = await (await orderHistory(36, role)).json();
      assert.equal(record.status, 'IN_TRANSIT');
      assert.equal(record.ghn_raw_status, 'delivering');
      assert.equal(record.receiptConfirmation.confirmed, false);
      assert.equal(record.tracking.status, 'DELIVERED');
      assert.equal(record.tracking.source, 'MANUAL');
      assert.equal(record.tracking.latestUpdate.source, 'MANUAL');
      const audit = record.events.filter((event) => event.source === 'MANUAL');
      assert.equal(audit.length, 3);
      assert.equal(record.manualTracking.status, 'DELIVERED');
      assert.equal(record.manualTracking.reason, role === 2 ? 'Đã kiểm tra với đơn vị vận chuyển' : null);
      assert.equal(audit[2].reason, record.manualTracking.reason);
      assert.equal(audit[2].actorUserId, role === 2 ? 2 : null);
      assert.equal(audit[2].actorRoleId, role === 2 ? 2 : null);
      assert.equal(record.events.find((event) => event.ghnRawStatus === 'picked').outcome, 'stale');
    }

    assert.equal((await callback(order, 'delivered', new Date(Date.now() + 1000).toISOString())).status, 204);
    const { data: [record] } = await (await orderHistory(36, 3)).json();
    assert.equal(record.tracking.status, 'DELIVERED');
    assert.equal(record.tracking.source, 'GHN');
    assert.equal(record.tracking.latestUpdate.source, 'GHN');
    assert.equal(record.manualTracking.status, 'DELIVERED');
    assert.equal((await ghRequest(36, 'confirm-received', {}, 3, 'PATCH')).status, 200);
    assert.deepEqual((await fulfillment()).rows, before);
  });
});
