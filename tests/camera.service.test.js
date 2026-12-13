const test = require('node:test');
const assert = require('node:assert/strict');

function loadCameraService(floorRoomId = 2) {
  const dbPath = require.resolve('../src/config/db');
  const modelPath = require.resolve('../src/models/camera.model');
  const servicePath = require.resolve('../src/services/camera.service');
  const statements = [];
  const pool = {
    query: async (query, values = []) => {
      const normalized = query.trim().replace(/\s+/g, ' ');
      statements.push({ query: normalized, values });
      if (normalized.includes('FROM cultivation_floors')) {
        return { rows: [{ floor_id: 4, room_id: floorRoomId }] };
      }
      if (normalized.includes('FROM cameras c')) {
        return {
          rows: [{
            camera_id: 5,
            room_id: 2,
            camera_code: 'device-123',
            status: 'ACTIVE',
          }],
        };
      }
      return { rows: [{ camera_id: 5, camera_code: 'device-123', status: 'ACTIVE' }] };
    },
  };
  delete require.cache[dbPath];
  delete require.cache[modelPath];
  delete require.cache[servicePath];
  require.cache[dbPath] = { exports: pool };
  return { service: require('../src/services/camera.service'), statements };
}

function loadSnapshotService() {
  const modulePaths = [
    require.resolve('../src/models/camera.model'),
    require.resolve('../src/services/imou.service'),
    require.resolve('../src/services/cloudinary.service'),
    require.resolve('../src/services/camera.service'),
  ];
  const originalModules = new Map(
    modulePaths.map((modulePath) => [modulePath, require.cache[modulePath]]),
  );
  const calls = [];

  require.cache[modulePaths[0]] = {
    exports: {
      findById: async (cameraId) => ({
        camera_id: cameraId,
        camera_code: 'device-123',
        camera_name: 'Camera A',
        status: 'ACTIVE',
      }),
    },
  };
  require.cache[modulePaths[1]] = {
    exports: {
      captureSnapshot: async (...args) => {
        calls.push(['captureSnapshot', ...args]);
        return { url: 'https://snapshot.example/image.jpg' };
      },
    },
  };
  require.cache[modulePaths[2]] = {
    exports: {
      uploadRemoteImage: async (...args) => {
        calls.push(['uploadRemoteImage', ...args]);
        return 'https://res.cloudinary.com/test/image/upload/snapshot.jpg';
      },
    },
  };
  delete require.cache[modulePaths[3]];

  return {
    calls,
    service: require('../src/services/camera.service'),
    imouService: require.cache[modulePaths[1]].exports,
    cloudinaryService: require.cache[modulePaths[2]].exports,
    restore: () => {
      modulePaths.forEach((modulePath) => {
        delete require.cache[modulePath];
        const originalModule = originalModules.get(modulePath);
        if (originalModule) require.cache[modulePath] = originalModule;
      });
    },
  };
}

function loadHealthService(camera, captureError) {
  const modulePaths = [
    require.resolve('../src/models/camera.model'),
    require.resolve('../src/services/imou.service'),
    require.resolve('../src/services/camera.service'),
  ];
  const originalModules = new Map(
    modulePaths.map((modulePath) => [modulePath, require.cache[modulePath]]),
  );
  const calls = [];

  require.cache[modulePaths[0]] = {
    exports: {
      findById: async () => camera,
      updateById: async (...args) => {
        calls.push(['updateById', ...args]);
        return { ...camera, ...args[1] };
      },
    },
  };
  require.cache[modulePaths[1]] = {
    exports: {
      captureSnapshot: async (...args) => {
        calls.push(['captureSnapshot', ...args]);
        if (captureError) throw captureError;
        return { url: 'https://snapshot.example/image.jpg' };
      },
    },
  };
  delete require.cache[modulePaths[2]];

  return {
    calls,
    service: require('../src/services/camera.service'),
    restore: () => {
      modulePaths.forEach((modulePath) => {
        delete require.cache[modulePath];
        const originalModule = originalModules.get(modulePath);
        if (originalModule) require.cache[modulePath] = originalModule;
      });
    },
  };
}

test('creates cameras with Imou device ID and validates request fields', async () => {
  const { service, statements } = loadCameraService();
  await service.createCamera({
    roomId: '2',
    cameraCode: ' device-123 ',
    cameraName: '  Camera A ',
    status: 'active',
  });

  assert.deepEqual(statements[0].values, [2, 'device-123', 'Camera A', null, 'ACTIVE']);
  assert.match(statements[0].query, /INSERT INTO cameras/);

  await assert.rejects(
    () => service.createCamera({ roomId: 0, cameraCode: 'x', cameraName: 'x' }),
    { statusCode: 400 },
  );
  await assert.rejects(
    () => service.createCamera({
      roomId: 2,
      cameraCode: 'x',
      cameraName: 'x',
      status: 'BROKEN',
    }),
    { statusCode: 400 },
  );
});

test('captures an active camera snapshot and uploads it to Cloudinary', async () => {
  const { service, calls, restore } = loadSnapshotService();
  try {
    const snapshot = await service.captureSnapshot(5, '2');
    assert.deepEqual(calls, [
      ['captureSnapshot', 'device-123', '2'],
      ['uploadRemoteImage', 'https://snapshot.example/image.jpg', 'camera-snapshots'],
    ]);
    assert.equal(snapshot.cameraId, 5);
    assert.equal(snapshot.cameraName, 'Camera A');
    assert.equal(snapshot.channelId, '2');
    assert.equal(
      snapshot.snapshotUrl,
      'https://res.cloudinary.com/test/image/upload/snapshot.jpg',
    );
    assert.equal(typeof snapshot.capturedAt, 'string');
  } finally {
    restore();
  }
});

test('checks camera health and updates OFFLINE camera to ACTIVE', async () => {
  const camera = {
    camera_id: 5,
    camera_code: 'device-123',
    camera_name: 'Camera A',
    status: 'OFFLINE',
  };
  const { service, calls, restore } = loadHealthService(camera);
  try {
    const health = await service.checkCameraHealth(5, '2');
    assert.deepEqual(calls, [
      ['captureSnapshot', 'device-123', '2'],
      ['updateById', 5, { status: 'ACTIVE' }],
    ]);
    assert.equal(health.online, true);
    assert.equal(health.status, 'ACTIVE');
  } finally {
    restore();
  }
});

test('marks camera OFFLINE when the real Imou health probe fails', async () => {
  const camera = {
    camera_id: 5,
    camera_code: 'device-123',
    camera_name: 'Camera A',
    status: 'ACTIVE',
  };
  const failure = new Error('Imou cloud rejected the request');
  failure.statusCode = 502;
  const { service, calls, restore } = loadHealthService(camera, failure);
  try {
    const health = await service.checkCameraHealth(5);
    assert.deepEqual(calls, [
      ['captureSnapshot', 'device-123', '0'],
      ['updateById', 5, { status: 'OFFLINE' }],
    ]);
    assert.equal(health.online, false);
    assert.equal(health.status, 'OFFLINE');
  } finally {
    restore();
  }
});

test('does not probe INACTIVE cameras', async () => {
  const camera = {
    camera_id: 5,
    camera_code: 'device-123',
    camera_name: 'Camera A',
    status: 'INACTIVE',
  };
  const { service, calls, restore } = loadHealthService(camera);
  try {
    const health = await service.checkCameraHealth(5);
    assert.deepEqual(calls, []);
    assert.equal(health.online, false);
    assert.equal(health.status, 'INACTIVE');
  } finally {
    restore();
  }
});

test('does not mark camera OFFLINE when Imou integration is not configured', async () => {
  const camera = {
    camera_id: 5,
    camera_code: 'device-123',
    camera_name: 'Camera A',
    status: 'ACTIVE',
  };
  const failure = new Error('Imou cloud integration is not configured');
  failure.statusCode = 503;
  const { service, calls, restore } = loadHealthService(camera, failure);
  try {
    await assert.rejects(
      () => service.checkCameraHealth(5),
      { statusCode: 503 },
    );
    assert.deepEqual(calls, [['captureSnapshot', 'device-123', '0']]);
  } finally {
    restore();
  }
});

test('retries the same Imou snapshot URL when OSS reports NoSuchKey', async () => {
  const { service, calls, imouService, cloudinaryService, restore } = loadSnapshotService();
  const originalConsoleError = console.error;
  let uploadAttempts = 0;
  console.error = () => {};
  imouService.captureSnapshot = async (...args) => {
    calls.push(['captureSnapshot', ...args]);
    return { url: 'https://snapshot.example/image.jpg' };
  };
  cloudinaryService.uploadRemoteImage = async (...args) => {
    calls.push(['uploadRemoteImage', ...args]);
    uploadAttempts += 1;
    if (uploadAttempts === 1) {
      const error = new Error('Imou snapshot download failed (HTTP 404)');
      error.ossCode = 'NoSuchKey';
      throw error;
    }
    return 'https://res.cloudinary.com/test/image/upload/snapshot.jpg';
  };

  try {
    const snapshot = await service.captureSnapshot(5, '2');
    assert.deepEqual(calls, [
      ['captureSnapshot', 'device-123', '2'],
      ['uploadRemoteImage', 'https://snapshot.example/image.jpg', 'camera-snapshots'],
      ['uploadRemoteImage', 'https://snapshot.example/image.jpg', 'camera-snapshots'],
    ]);
    assert.equal(snapshot.snapshotUrl, 'https://res.cloudinary.com/test/image/upload/snapshot.jpg');
  } finally {
    console.error = originalConsoleError;
    restore();
  }
});

test('does not retry snapshot failures other than OSS NoSuchKey', async () => {
  const { service, calls, cloudinaryService, restore } = loadSnapshotService();
  const originalConsoleError = console.error;
  const failure = new Error('Cloudinary upload failed');
  console.error = () => {};
  cloudinaryService.uploadRemoteImage = async (...args) => {
    calls.push(['uploadRemoteImage', ...args]);
    throw failure;
  };

  try {
    await assert.rejects(() => service.captureSnapshot(5, '2'), failure);
    assert.deepEqual(calls, [
      ['captureSnapshot', 'device-123', '2'],
      ['uploadRemoteImage', 'https://snapshot.example/image.jpg', 'camera-snapshots'],
    ]);
  } finally {
    console.error = originalConsoleError;
    restore();
  }
});

test('updates supported camera fields and rejects empty updates', async () => {
  const { service, statements } = loadCameraService();
  await service.updateCamera('5', { cameraName: 'Camera B', streamUrl: null });

  assert.deepEqual(statements[0].values, ['Camera B', null, 5]);
  assert.match(statements[0].query, /UPDATE cameras/);
  await assert.rejects(
    () => service.updateCamera('5', {}),
    { statusCode: 400 },
  );
});

test('assigns a floor in the camera room and allows unassigning it', async () => {
  const { service, statements } = loadCameraService();
  await service.updateCamera('5', { floorId: '4' });
  await service.updateCamera('5', { floorId: null });

  assert.deepEqual(statements[0].values, [4]);
  assert.deepEqual(statements[1].values, [5]);
  assert.deepEqual(statements[2].values, [4, 5]);
  assert.deepEqual(statements[3].values, [null, 5]);
  assert.match(statements[2].query, /UPDATE cameras/);
});

test('rejects assigning a floor from another room', async () => {
  const { service } = loadCameraService(3);
  await assert.rejects(
    () => service.updateCamera('5', { floorId: 4 }),
    { statusCode: 400 },
  );
});

test('uses room and status filters when listing cameras', async () => {
  const { service, statements } = loadCameraService();
  await service.getAllCameras({ roomId: '2', status: 'OFFLINE' });

  assert.deepEqual(statements[0].values, [2, 'OFFLINE']);
  assert.match(statements[0].query, /c\.room_id = \$1 AND c\.status = \$2/);
});
