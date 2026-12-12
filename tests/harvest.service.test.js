const test = require('node:test');
const assert = require('node:assert/strict');
const jpeg = { mimetype: 'image/jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) };

function loadHarvestService() {
  const modelPath = require.resolve('../src/models/harvest.model');
  const realtimePath = require.resolve('../src/services/cultivationRealtime.service');
  const servicePath = require.resolve('../src/services/harvest.service');
  require.cache[require.resolve('../src/services/cloudinary.service')] = {
    exports: {
      uploadMedia: async () => ({ mediaUrl: 'https://example.test/harvest.jpg', publicId: 'harvests/test', resourceType: 'image' }),
    },
  };
  const calls = [];
  const events = [];
  const model = {
    create: async (...args) => {
      calls.push(['create', args]);
      return { harvest_id: 8, session_id: args[0], status: 'COMPLETED' };
    },
    findById: async (...args) => {
      calls.push(['findById', args]);
      return { harvest_id: args[0] };
    },
    findAllForAdmin: async (...args) => {
      calls.push(['findAllForAdmin', args]);
      return { harvests: [], total: 0 };
    },
    findOrderHistory: async (...args) => {
      calls.push(['findOrderHistory', args]);
      return { order_id: args[0], harvests: [] };
    },
  };

  delete require.cache[modelPath];
  delete require.cache[realtimePath];
  delete require.cache[servicePath];
  require.cache[modelPath] = { exports: model };
  require.cache[realtimePath] = {
    exports: { publishSessionUpdate: (...args) => events.push(args) },
  };
  return { service: require('../src/services/harvest.service'), calls, events };
}

function loadHarvestRequestService() {
  const modelPath = require.resolve('../src/models/harvestRequest.model');
  const servicePath = require.resolve('../src/services/harvestRequest.service');
  const calls = [];
  const model = {
    update: async (...args) => {
      calls.push(['update', args]);
      return { harvest_request_id: args[0], harvest_method: args[1].harvestMethod };
    },
  };

  delete require.cache[modelPath];
  delete require.cache[servicePath];
  require.cache[modelPath] = { exports: model };
  return { service: require('../src/services/harvestRequest.service'), calls };
}

test('submits exactly the harvest quantity fields and publishes completion', async () => {
  const { service, calls, events } = loadHarvestService();
  const payload = { sessionId: '15', totalWeightKg: '1', usableWeightKg: '1', rejectedWeightKg: '0', notes: ' Good ' };
  const created = await service.createHarvest(payload, '2', [jpeg]);
  assert.deepEqual(created, { harvest_id: 8, session_id: 15, status: 'COMPLETED' });
  const { images } = calls[0][1][1];
  assert.equal(images.length, 1);
  assert.equal(images[0].url, 'https://example.test/harvest.jpg');
  assert.equal(images[0].public_id, 'harvests/test');
  assert.equal(images[0].resource_type, 'image');
  assert(Number.isFinite(Date.parse(images[0].uploaded_at)));
  assert.deepEqual(calls, [['create', [15, {
    totalWeightKg: 1, usableWeightKg: 1, rejectedWeightKg: 0, notes: 'Good', images,
  }, 2]]]);
  assert.deepEqual(events, [[15, 'HARVEST_COMPLETED', { status: 'COMPLETED' }]]);
  for (const invalid of [
    { sessionId: 15 }, { ...payload, sessionId: 0 }, { ...payload, qualityGrade: 'A' },
    { ...payload, notes: null }, { ...payload, totalWeightKg: '' }, { ...payload, totalWeightKg: '0x01' },
    { ...payload, usableWeightKg: Infinity }, { ...payload, rejectedWeightKg: -1 },
  ]) {
    await assert.rejects(service.createHarvest(invalid, 2, [jpeg]), { statusCode: 400 });
  }
  assert.equal(calls.length, 1);
});

test('validates harvest list filters and delegates history lookups', async () => {
  const { service, calls } = loadHarvestService();

  const list = await service.listHarvests({
    status: 'completed',
    mushroomTypeId: '3',
    fromDate: '2026-10-01',
    toDate: '2026-10-31',
    orderId: '5',
  });
  const history = await service.getOrderHarvestHistory('5');
  const detail = await service.getHarvest('8');

  assert.deepEqual(list, { harvests: [], total: 0 });
  assert.deepEqual(history, { order_id: 5, harvests: [] });
  assert.deepEqual(detail, { harvest_id: 8 });
  assert.deepEqual(calls, [
    ['findAllForAdmin', [{
      status: 'COMPLETED',
      mushroomTypeId: 3,
      fromDate: '2026-10-01',
      toDate: '2026-10-31',
      orderId: 5,
    }]],
    ['findOrderHistory', [5]],
    ['findById', [8]],
  ]);
  await assert.rejects(
    () => service.listHarvests({ status: 'INVALID' }),
    { statusCode: 400 },
  );
});

test('validates and normalizes pickup and delivery receiving requests', async () => {
  const { service, calls } = loadHarvestRequestService();
  const customer = { user_id: 3, role_id: 3 };

  await service.updateHarvestRequest('6', {
    harvestMethod: 'pickup',
    scheduledAt: '2026-10-26T09:00:00+07:00',
    customerNote: 'Please prepare a basket.',
  }, customer);
  await service.updateHarvestRequest('6', { harvestMethod: 'delivery' }, customer);

  assert.deepEqual(calls, [
    ['update', [6, {
      harvestMethod: 'PICKUP', alternateDeliveryAddress: undefined,
      scheduledAt: '2026-10-26T09:00:00+07:00',
      customerNote: 'Please prepare a basket.',
    }, customer]],
    ['update', [6, {
      harvestMethod: 'DELIVERY', alternateDeliveryAddress: undefined,
      scheduledAt: undefined,
      customerNote: undefined,
    }, customer]],
  ]);
  await assert.rejects(
    () => service.updateHarvestRequest('6', { harvestMethod: 'PICKUP' }, customer),
    { statusCode: 400, message: 'scheduledAt is required for PICKUP' },
  );
  await assert.rejects(
    () => service.updateHarvestRequest('6', { harvestMethod: 'COURIER' }, customer),
    { statusCode: 400, message: 'harvestMethod must be one of: PICKUP, DELIVERY' },
  );
});

test('validates alternate delivery address fields', async () => {
  const { service, calls } = loadHarvestRequestService();
  const alternateDeliveryAddress = { provinceId: 1000001, wardId: 1003575, addressLine: 'Custom address' };
  await service.updateHarvestRequest(6, { harvestMethod: 'DELIVERY', alternateDeliveryAddress }, {});
  assert.deepEqual(calls[0][1][1].alternateDeliveryAddress, alternateDeliveryAddress);
  for (const body of [{ deliveryAddress: 'Legacy' }, { alternateDeliveryAddress: 123 },
    { alternateDeliveryAddress: { ...alternateDeliveryAddress, recipientName: 'Client supplied' } }]) {
    await assert.rejects(() => service.updateHarvestRequest(6, { harvestMethod: 'DELIVERY', ...body }, {}), { statusCode: 400 });
  }
});
