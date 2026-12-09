const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { PGlite } = require('@electric-sql/pglite');

test('admin can list and manage cultivation progress configs', async () => {
  const db = new PGlite();
  const modulePaths = [
    require.resolve('../src/config/db'),
    require.resolve('../src/models/user.model'),
    require.resolve('../src/models/mushroomType.model'),
    require.resolve('../src/models/cultivationProgressConfig.model'),
    require.resolve('../src/services/auth.service'),
    require.resolve('../src/services/cultivationProgressConfig.service'),
    require.resolve('../src/controllers/cultivationProgressConfig.controller'),
    require.resolve('../src/middlewares/auth.middleware'),
    require.resolve('../src/routes/cultivationProgressConfig.routes'),
  ];
  const originalCache = new Map(modulePaths.map((path) => [path, require.cache[path]]));

  try {
    await db.exec(`
      CREATE TABLE mushroom_types (
        mushroom_type_id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        growing_days INTEGER,
        price NUMERIC,
        image_url TEXT,
        status TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO mushroom_types VALUES (1, 'Oyster'), (2, 'Shiitake');
    `);
    await db.exec(require('node:fs').readFileSync(
      'migrations/046_cultivation_progress_configs.sql',
      'utf8',
    ));
    await db.query("INSERT INTO mushroom_types VALUES (3, 'Enoki')");

    require.cache[modulePaths[0]] = { exports: { query: (...args) => db.query(...args) } };
    require.cache[modulePaths[1]] = {
      exports: {
        findById: async (id) => ({
          user_id: id,
          role_id: Number(id),
          status: 'ACTIVE',
        }),
      },
    };
    require.cache[modulePaths[4]] = { exports: { sanitizeUser: (user) => user } };
    for (const path of modulePaths.slice(2, 4).concat(modulePaths.slice(5))) {
      delete require.cache[path];
    }

    const app = express();
    app.use(express.json());
    app.use(
      '/api/cultivation-progress-configs',
      require('../src/routes/cultivationProgressConfig.routes'),
    );
    app.use((error, req, res, next) => {
      res.status(error.statusCode || 500).json({ message: error.message });
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));

    try {
      const baseUrl = `http://127.0.0.1:${server.address().port}/api/cultivation-progress-configs`;
      const adminToken = jwt.sign({ sub: '1' }, require('../src/config/env').jwtSecret);
      const operatorToken = jwt.sign({ sub: '2' }, require('../src/config/env').jwtSecret);
      const adminHeaders = {
        authorization: `Bearer ${adminToken}`,
        'content-type': 'application/json',
      };

      const anonymous = await fetch(baseUrl);
      const forbidden = await fetch(baseUrl, {
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      assert.equal(anonymous.status, 401);
      assert.equal(forbidden.status, 403);

      const listed = await fetch(`${baseUrl}?mushroomTypeId=1`, {
        headers: adminHeaders,
      });
      const listBody = await listed.json();
      assert.equal(listed.status, 200);
      assert.equal(listBody.data.length, 14);
      assert.equal(listBody.data[0].mushroom_name, 'Oyster');

      const invalid = await fetch(baseUrl, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          mushroomTypeId: 3,
          stageCode: 'NOT_A_STAGE',
          progressPercent: 50,
        }),
      });
      assert.equal(invalid.status, 400);
      const invalidPercent = await fetch(baseUrl, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          mushroomTypeId: 3,
          stageCode: 'PINNING',
          progressPercent: 101,
        }),
      });
      assert.equal(invalidPercent.status, 400);
      const duplicate = await fetch(baseUrl, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          mushroomTypeId: 1,
          stageCode: 'PENDING',
          progressPercent: 0,
        }),
      });
      assert.equal(duplicate.status, 409);

      const createdResponse = await fetch(baseUrl, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          mushroomTypeId: 3,
          stageCode: 'pinning',
          progressPercent: 52,
        }),
      });
      const createdBody = await createdResponse.json();
      assert.equal(createdResponse.status, 201);
      assert.equal(createdBody.data.stage_code, 'PINNING');
      assert.equal(createdBody.data.progress_percent, 52);
      assert.equal(createdBody.data.is_active, true);

      const configUrl = `${baseUrl}/${createdBody.data.id}`;
      const updatedResponse = await fetch(configUrl, {
        method: 'PUT',
        headers: adminHeaders,
        body: JSON.stringify({ progressPercent: 67, isActive: false }),
      });
      const updatedBody = await updatedResponse.json();
      assert.equal(updatedResponse.status, 200);
      assert.equal(updatedBody.data.progress_percent, 67);
      assert.equal(updatedBody.data.is_active, false);

      const detail = await fetch(configUrl, { headers: adminHeaders });
      assert.equal((await detail.json()).data.id, createdBody.data.id);
      const deleted = await fetch(configUrl, { method: 'DELETE', headers: adminHeaders });
      assert.equal(deleted.status, 200);
      const missing = await fetch(configUrl, { headers: adminHeaders });
      assert.equal(missing.status, 404);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    for (const [path, cachedModule] of originalCache) {
      if (cachedModule) require.cache[path] = cachedModule;
      else delete require.cache[path];
    }
    await db.close();
  }
});
