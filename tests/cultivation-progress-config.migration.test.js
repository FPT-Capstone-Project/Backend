const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

const migration = readFileSync('migrations/046_cultivation_progress_configs.sql', 'utf8');

test('creates per-mushroom defaults idempotently without overwriting custom values', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE mushroom_types (
        mushroom_type_id INTEGER PRIMARY KEY,
        name TEXT NOT NULL
      );
      INSERT INTO mushroom_types VALUES (1, 'Oyster'), (2, 'Shiitake');
    `);

    await db.exec(migration);
    await db.exec(
      `UPDATE cultivation_progress_configs
       SET progress_percent = 42
       WHERE mushroom_type_id = 1 AND stage_code = 'PINNING'`,
    );
    await db.exec(migration);

    const result = await db.query(
      `SELECT COUNT(*)::int AS count,
              MAX(progress_percent) FILTER (
                WHERE mushroom_type_id = 1 AND stage_code = 'PINNING'
              ) AS custom_percent,
              MAX(progress_percent) FILTER (
                WHERE mushroom_type_id = 2 AND stage_code = 'COMPLETED'
              ) AS completed_percent
       FROM cultivation_progress_configs`,
    );
    assert.equal(result.rows[0].count, 28);
    assert.equal(Number(result.rows[0].custom_percent), 42);
    assert.equal(Number(result.rows[0].completed_percent), 100);
    await assert.rejects(
      () => db.query(
        `INSERT INTO cultivation_progress_configs
         (mushroom_type_id, stage_code, progress_percent)
         VALUES (1, 'PINNING', 50)`,
      ),
      { code: '23505' },
    );
    await assert.rejects(
      () => db.query(
        `UPDATE cultivation_progress_configs SET progress_percent = 101
         WHERE mushroom_type_id = 1 AND stage_code = 'PINNING'`,
      ),
      { code: '23514' },
    );
  } finally {
    await db.close();
  }
});
