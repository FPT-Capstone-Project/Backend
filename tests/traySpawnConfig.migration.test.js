const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const fs = require('node:fs');
const path = require('node:path');

test('adds a global tray spawn config and applies it to new reservations', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE tray_reservations (
        reservation_id SERIAL PRIMARY KEY,
        quantity INTEGER NOT NULL,
        spawn_quantity INTEGER NOT NULL,
        status TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        CONSTRAINT tray_reservations_spawn_quantity_check
          CHECK (spawn_quantity = quantity * 2
            OR (status = 'CONSUMED' AND spawn_quantity = quantity * 3))
      );
      INSERT INTO tray_reservations (quantity, spawn_quantity, status, expires_at)
      VALUES (1, 3, 'CONSUMED', now());
    `);
    await db.exec(fs.readFileSync(
      path.join(__dirname, '..', 'migrations', '048_tray_spawn_configs.sql'),
      'utf8',
    ));

    const config = await db.query(
      'SELECT spawn_count_per_tray FROM tray_spawn_configs WHERE config_id = 1',
    );
    assert.equal(config.rows[0].spawn_count_per_tray, 2);
    const oldReservation = await db.query(
      'SELECT spawn_count_per_tray FROM tray_reservations WHERE status = $1',
      ['CONSUMED'],
    );
    assert.equal(oldReservation.rows[0].spawn_count_per_tray, 2);

    await db.query('UPDATE tray_spawn_configs SET spawn_count_per_tray = 4 WHERE config_id = 1');
    await db.query(
      `INSERT INTO tray_reservations (
         quantity, spawn_quantity, spawn_count_per_tray, status, expires_at
       ) VALUES (2, 8, 4, 'HELD', now())`,
    );
    await assert.rejects(
      () => db.query(
        `INSERT INTO tray_reservations (
           quantity, spawn_quantity, spawn_count_per_tray, status, expires_at
         ) VALUES (2, 6, 4, 'HELD', now())`,
      ),
      /tray_reservations_spawn_quantity_check/,
    );
  } finally {
    await db.close();
  }
});
