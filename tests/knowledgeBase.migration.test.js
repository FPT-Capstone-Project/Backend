const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

test('049 adds the cultivation knowledge base and consultation reference idempotently', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE users (user_id SERIAL PRIMARY KEY);
      CREATE TABLE expert_consultations (
        consultation_id SERIAL PRIMARY KEY,
        issue_id INTEGER NOT NULL
      );
      INSERT INTO users DEFAULT VALUES;
      INSERT INTO expert_consultations (issue_id) VALUES (1);
    `);
    const migration = fs.readFileSync(
      'migrations/049_cultivation_knowledge_base.sql',
      'utf8',
    );
    await db.exec(migration);
    await db.exec(migration);

    const columns = await db.query(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'expert_consultations'
        AND column_name = 'knowledge_id'
    `);
    assert.equal(columns.rows.length, 1);

    const knowledge = await db.query(`
      INSERT INTO cultivation_knowledge_base (
        issue_type, problem_title, solution, created_by
      )
      VALUES ('CONTAMINATION', 'Surface contamination', 'Isolate the tray.', 1)
      RETURNING knowledge_id
    `);
    await db.query(
      'UPDATE expert_consultations SET knowledge_id = $1 WHERE consultation_id = 1',
      [knowledge.rows[0].knowledge_id],
    );
    assert.equal(
      (await db.query(
        'SELECT knowledge_id FROM expert_consultations WHERE consultation_id = 1',
      )).rows[0].knowledge_id,
      knowledge.rows[0].knowledge_id,
    );
  } finally {
    await db.close();
  }
});
