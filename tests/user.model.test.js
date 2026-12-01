const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

test('returns user role and independent order and cultivation session counts', async () => {
  const db = new PGlite();
  const dbPath = require.resolve('../src/config/db');
  const modelPath = require.resolve('../src/models/user.model');
  const originalDbModule = require.cache[dbPath];

  await db.exec(fs.readFileSync(path.join(__dirname, '../database.sql'), 'utf8'));
  await db.exec(`
    INSERT INTO roles(role_name) VALUES ('Admin'), ('Customer');
    INSERT INTO users(role_id, email, password_hash, full_name)
    VALUES (2, 'customer@example.test', 'hash', 'Test Customer');
    INSERT INTO orders(user_id) VALUES (1), (1);
    INSERT INTO mushroom_types(name, growing_days) VALUES ('Oyster', 25);
    INSERT INTO order_items(order_id, mushroom_type_id, unit_price, total_price)
    VALUES (1, 1, 100, 100);
    INSERT INTO cultivation_sessions(mushroom_type_id, start_at, order_item_id)
    VALUES (1, CURRENT_TIMESTAMP, 1);
  `);

  delete require.cache[modelPath];
  require.cache[dbPath] = { exports: { query: (...args) => db.query(...args) } };

  try {
    const userModel = require('../src/models/user.model');
    const users = await userModel.findAllWithRole({ roleId: 2 });
    const detail = await userModel.findDetailById(1);
    assert.equal(await userModel.roleExistsById(1), true);
    assert.equal(await userModel.roleExistsById(99), false);
    const roleUpdated = await userModel.updateRoleById(1, 1);
    assert.equal(roleUpdated.user_id, 1);
    const updated = await userModel.updateStatusById(1, 'BLOCKED');

    assert.equal(users.length, 1);
    assert.equal(users[0].role_name, 'Customer');
    assert.equal(detail.order_count, 2);
    assert.equal(detail.cultivation_session_count, 1);
    assert.equal((await userModel.findDetailById(1)).role_name, 'Admin');
    assert.equal(updated.status, 'BLOCKED');
    const profile = await userModel.updateProfileById(1, { fullName: "O'Brien", phone: '0901234567' });
    assert.equal(profile.full_name, "O'Brien");
    assert.equal(profile.email, 'customer@example.test');
    assert.equal(profile.role_id, 1);
    assert.equal(profile.status, 'BLOCKED');
    assert.equal(profile.phone, '0901234567');
    assert.equal(Object.hasOwn(profile, 'password_hash'), false);
    const cleared = await userModel.updateProfileById(1, { phone: null, address: 'New address' });
    assert.equal(cleared.full_name, "O'Brien");
    assert.equal(cleared.phone, null);
    assert.equal(cleared.address, 'New address');
    assert.equal(await userModel.updateProfileById(999, { fullName: 'Missing' }), null);
  } finally {
    delete require.cache[modelPath];
    if (originalDbModule) require.cache[dbPath] = originalDbModule;
    else delete require.cache[dbPath];
  }
});
