const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

test('claims uniquely, retries explicit SMTP rejection, and records uncertain or invalid delivery', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  const mock = (name, exports) => {
    const path = require.resolve(name);
    const previous = require.cache[path];
    require.cache[path] = { exports };
    t.after(() => {
      if (previous) require.cache[path] = previous;
      else delete require.cache[path];
    });
  };
  mock('../src/config/db', db);
  mock('../src/config/env', {
    smtpHost: 'smtp.example.test', smtpPort: 587, smtpUser: 'sender@example.test',
    smtpPassword: 'test-password', smtpFrom: 'sender@example.test',
  });
  const calls = [];
  mock('nodemailer', {
    createTransport: () => ({
      async sendMail(message) {
        const recipient = message.to.address;
        calls.push(recipient);
        if (recipient === 'uncertain@example.test') {
          throw Object.assign(new Error('Internal server response'), { command: 'DATA', code: 'ECONNRESET' });
        }
        if (recipient === 'customer@example.test' && calls.filter((address) => address === recipient).length === 1) {
          throw Object.assign(new Error('Internal server response'), { responseCode: 451 });
        }
        return { accepted: [recipient], rejected: [] };
      },
    }),
  });
  const outbox = require('../src/models/emailOutbox.model');
  const worker = require('../src/services/emailOutbox.worker');
  await db.exec(readFileSync('migrations/043_email_outbox.sql', 'utf8'));
  await db.exec(`
    INSERT INTO email_outbox (email_type, reference_id, recipient, payload)
    VALUES ('HARVEST_READY', 1, 'customer@example.test', '{"customerName":"Customer"}');
  `);
  const claims = await Promise.all([outbox.claim(), outbox.claim()]);
  assert.equal(claims.filter(Boolean).length, 1);
  await db.exec(`
    UPDATE email_outbox SET status = 'PENDING', attempts = 0, next_attempt_at = CURRENT_TIMESTAMP;
    INSERT INTO email_outbox (email_type, reference_id, recipient, payload) VALUES
      ('HARVEST_READY', 2, 'invalid', '{"customerName":"Invalid"}'),
      ('HARVEST_READY', 3, 'uncertain@example.test', '{"customerName":"Uncertain"}');
  `);
  await Promise.all([worker.run(), worker.run()]);
  const state = async () => (await db.query('SELECT * FROM email_outbox ORDER BY reference_id')).rows;
  const [failed, invalid, uncertain] = await state();
  assert.equal(failed.status, 'FAILED');
  assert.equal(failed.last_error, 'SMTP rejected the message (451)');
  assert.equal(failed.attempts, 1);
  assert.ok(failed.next_attempt_at);
  assert.equal(invalid.status, 'FAILED');
  assert.equal(invalid.last_error, 'Invalid recipient email address');
  assert.equal(invalid.next_attempt_at, null);
  assert.equal(uncertain.status, 'UNCERTAIN');
  assert.equal(uncertain.next_attempt_at, null);
  assert.deepEqual(calls, ['customer@example.test', 'uncertain@example.test']);

  await db.exec("UPDATE email_outbox SET next_attempt_at = CURRENT_TIMESTAMP WHERE reference_id = 1");
  await worker.run();
  await worker.run();
  const [sent] = await state();
  assert.equal(sent.status, 'SENT');
  assert.equal(sent.attempts, 2);
  assert.ok(sent.sent_at);
  assert.equal(sent.last_error, null);
  assert.deepEqual(calls, ['customer@example.test', 'uncertain@example.test', 'customer@example.test']);
});
