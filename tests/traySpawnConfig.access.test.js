const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const { PGlite } = require('@electric-sql/pglite');

test('customers read the current spawn count and only admins update it', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`CREATE TABLE tray_spawn_configs (
    config_id integer PRIMARY KEY, spawn_count_per_tray integer, updated_at timestamptz
  );
  INSERT INTO tray_spawn_configs VALUES (1, 4, now())`);
  t.mock.method(require('../src/config/db'), 'query', (...args) => db.query(...args));
  t.mock.method(require('../src/models/user.model'), 'findById', async id => ({
    user_id: id, role_id: id, status: 'ACTIVE',
  }));
  const app = express();
  app.use(express.json(), require('../src/routes/traySpawnConfig.routes'));
  app.use((err, req, res, next) => res.status(err.statusCode || 500).end());
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port;
  const request = (role, method = 'GET') => fetch(url, {
    method,
    headers: {
      Authorization: 'Bearer ' + jwt.sign({ sub: String(role) }, require('../src/config/env').jwtSecret),
      'Content-Type': 'application/json',
    },
    body: method === 'PUT' ? JSON.stringify({ spawnCountPerTray: 6 }) : undefined,
  });
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await request(2)).status, 403);
  assert.equal((await (await request(3)).json()).data.spawn_count_per_tray, 4);
  assert.equal((await request(3, 'PUT')).status, 403);
  assert.equal((await request(1, 'PUT')).status, 200);
  assert.equal((await (await request(3)).json()).data.spawn_count_per_tray, 6);
});
