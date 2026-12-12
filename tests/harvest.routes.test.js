const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

test('WF-04 routes enforce staff harvest access and authenticated receiving ownership', async () => {
  const userModelPath = require.resolve('../src/models/user.model');
  const authServicePath = require.resolve('../src/services/auth.service');
  const authMiddlewarePath = require.resolve('../src/middlewares/auth.middleware');
  const harvestControllerPath = require.resolve('../src/controllers/harvest.controller');
  const harvestRequestControllerPath = require.resolve('../src/controllers/harvestRequest.controller');
  const orderControllerPath = require.resolve('../src/controllers/order.controller');
  const harvestRoutePath = require.resolve('../src/routes/harvest.routes');
  const requestRoutePath = require.resolve('../src/routes/harvestRequest.routes');
  const orderRoutePath = require.resolve('../src/routes/order.routes');
  const calls = [];
  const handler = (name) => (req, res) => {
    calls.push({ name, user: req.user, params: req.params, body: req.body });
    res.sendStatus(204);
  };

  require.cache[userModelPath] = {
    exports: {
      findById: async (userId) => ({ user_id: Number(userId), role_id: Number(userId), status: 'ACTIVE' }),
    },
  };
  require.cache[authServicePath] = { exports: { sanitizeUser: (user) => user } };
  require.cache[harvestControllerPath] = {
    exports: {
      create: handler('createHarvest'),
      getById: handler('getHarvest'),
      adminList: handler('listHarvests'),
    },
  };
  require.cache[harvestRequestControllerPath] = {
    exports: {
      cancel: (_req, res) => res.sendStatus(200),
      adminList: handler('listRequests'),
      create: handler('createRequest'),
      update: handler('updateRequest'),
    },
  };
  require.cache[orderControllerPath] = {
    exports: {
      create: handler('createOrder'),
      list: handler('listOrders'),
      adminList: handler('listAdminOrders'),
      getById: handler('getOrder'),
      cancel: handler('cancelOrder'),
      harvestHistory: handler('harvestHistory'),
    },
  };
  delete require.cache[authMiddlewarePath];
  delete require.cache[harvestRoutePath];
  delete require.cache[requestRoutePath];
  delete require.cache[orderRoutePath];

  const app = express();
  app.use(express.json());
  app.use('/api/harvests', require('../src/routes/harvest.routes'));
  app.use('/api/harvest-requests', require('../src/routes/harvestRequest.routes'));
  app.use('/api/orders', require('../src/routes/order.routes'));
  app.use((error, req, res, next) => res.status(error.statusCode || 500).json({ message: error.message }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));

  try {
    const env = require('../src/config/env');
    const operatorToken = jwt.sign({ sub: '2' }, env.jwtSecret);
    const customerToken = jwt.sign({ sub: '3' }, env.jwtSecret);
    const headers = (token) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });

    for (const role of [1, 2, 3, null]) {
      const response = await fetch(
        `http://127.0.0.1:${server.address().port}/api/harvest-requests/admin`,
        { headers: role ? headers(jwt.sign({ sub: String(role) }, env.jwtSecret)) : {} },
      );
      assert.equal(response.status, role === null ? 401 : role === 3 ? 403 : 204);
    }

    const body = new FormData();
    body.append('sessionId', '15');
    const created = await fetch(`http://127.0.0.1:${server.address().port}/api/harvests`, {
      method: 'POST', headers: { authorization: `Bearer ${operatorToken}` }, body,
    });
    assert.equal(created.status, 204);

    const forbiddenCreate = await fetch(`http://127.0.0.1:${server.address().port}/api/harvests`, {
      method: 'POST', headers: headers(customerToken), body: JSON.stringify({ sessionId: 15 }),
    });
    assert.equal(forbiddenCreate.status, 403);

    for (const path of ['harvests/8/start', 'harvests/8/yield', 'harvests/8/complete', 'harvest-requests/8/complete']) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, {
        method: 'POST', headers: headers(operatorToken), body: '{}',
      });
      assert.equal(response.status, 404);
    }

    for (const path of ['harvests/admin', 'harvests/8']) {
      const url = `http://127.0.0.1:${server.address().port}/api/${path}`;
      assert.equal((await fetch(url, { headers: headers(operatorToken) })).status, 204);
      assert.equal((await fetch(url, { headers: headers(customerToken) })).status, 403);
    }

    const requestCreated = await fetch(`http://127.0.0.1:${server.address().port}/api/harvest-requests`, {
      method: 'POST', headers: headers(customerToken), body: JSON.stringify({ sessionId: 15, harvestMethod: 'PICKUP' }),
    });
    assert.equal(requestCreated.status, 204);
    for (const [token, expected] of [[customerToken, 200], [operatorToken, 403], [null, 401]]) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/harvest-requests/4/cancel`, {
        method: 'PATCH', headers: token ? headers(token) : {},
      });
      assert.equal(response.status, expected);
    }

    const requestUnauthenticated = await fetch(
      `http://127.0.0.1:${server.address().port}/api/harvest-requests/4`,
      { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ harvestMethod: 'DELIVERY' }) },
    );
    assert.equal(requestUnauthenticated.status, 401);
    const unsupportedRole = jwt.sign({ sub: '4' }, env.jwtSecret);
    assert.equal((await fetch(
      `http://127.0.0.1:${server.address().port}/api/harvest-requests/4`,
      { method: 'PATCH', headers: headers(unsupportedRole), body: JSON.stringify({ harvestMethod: 'DELIVERY' }) },
    )).status, 403);

    const history = await fetch(
      `http://127.0.0.1:${server.address().port}/api/orders/12/harvest-history`,
      { headers: headers(operatorToken) },
    );
    assert.equal(history.status, 204);
    const forbiddenHistory = await fetch(
      `http://127.0.0.1:${server.address().port}/api/orders/12/harvest-history`,
      { headers: headers(customerToken) },
    );
    assert.equal(forbiddenHistory.status, 403);

    assert.deepEqual(calls.map((call) => call.name), [
      'listRequests', 'listRequests', 'createHarvest', 'listHarvests', 'getHarvest', 'createRequest', 'harvestHistory',
    ]);
    assert.equal(calls[0].user.role_id, 1);
    assert.equal(calls[5].user.role_id, 3);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Swagger describes multipart Harvest files and photo metadata in each response', () => {
  const { paths, components: { schemas } } = require('../src/config/swagger');
  const content = paths['/api/harvests'].post.requestBody.content;
  assert.deepEqual(Object.keys(content), ['multipart/form-data']);
  const { schema } = content['multipart/form-data'];
  assert(schema.required.includes('images'));
  assert.deepEqual(schema.properties.images.items, { type: 'string', format: 'binary' });
  assert.equal(schema.properties.images.minItems, 1);
  assert.equal(schema.properties.images.maxItems, 5);
  const photoRef = '#/components/schemas/HarvestPhoto';
  assert.equal(schemas.HarvestRecord.properties.images.items.$ref, photoRef);
  const history = schemas.OrderHarvestHistoryResponse.properties.data.properties.harvests.items;
  assert.equal(history.properties.harvest.properties.images.items.$ref, photoRef);
  for (const path of ['/api/orders/{orderId}/harvest-history', '/api/customer/orders/{orderId}/harvest-history']) {
    assert.equal(paths[path].get.responses['200'].content['application/json'].schema.$ref,
      '#/components/schemas/OrderHarvestHistoryResponse');
  }
});

test('Swagger exposes the four fulfillment switch examples for PATCH', () => {
  const swagger = require('../src/config/swagger');
  const { schema, examples } = swagger.paths['/api/harvest-requests/{id}'].patch.requestBody.content['application/json'];
  assert.deepEqual(schema.required, ['harvestMethod']);
  assert.deepEqual(Object.keys(examples), [
    'customerPickupToDelivery', 'customerDeliveryToPickup', 'staffPickupToDelivery', 'staffDeliveryToPickup',
  ]);
  for (const [key, example] of Object.entries(examples)) {
    assert.ok(example.summary);
    assert.ok(example.value.customerNote);
    if (key.endsWith('ToDelivery')) {
      assert.equal(example.value.harvestMethod, 'DELIVERY');
      if (key === 'customerPickupToDelivery') assert.equal(example.value.alternateDeliveryAddress.wardId, 1003575);
      else assert.equal(example.value.alternateDeliveryAddress, undefined);
    } else {
      assert.equal(example.value.harvestMethod, 'PICKUP');
      assert.equal(example.value.scheduledAt, '2026-12-05T09:00:00+07:00');
    }
  }
});
