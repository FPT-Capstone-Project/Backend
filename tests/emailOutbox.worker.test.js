const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

test('claims uniquely, retries temporary failures, and records sanitized SMTP diagnostics', async (t) => {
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
        const recipient = message.to;
        calls.push(recipient);
        if (recipient === 'uncertain@example.test') {
          throw Object.assign(new Error('Socket timeout'), {
            command: 'CONN', code: 'ETIMEDOUT', timeoutType: 'SOCKET_TIMEOUT',
          });
        }
        if (recipient === 'connect-timeout@example.test') {
          throw Object.assign(new Error('Connect timeout'), {
            command: 'CONN', code: 'ETIMEDOUT', timeoutType: 'CONNECT_TIMEOUT',
          });
        }
        if (recipient === 'sender-rejected@example.test') {
          throw Object.assign(new Error('Internal server response'), {
            command: 'MAIL FROM', code: 'EENVELOPE', responseCode: 555,
            response: `555 5.5.2 Syntax error <sender@example.test> test-password\r\n${'x'.repeat(400)}`,
          });
        }
        if (recipient === 'mailbox-rejected@example.test') {
          throw Object.assign(new Error('Internal server response'), {
            command: 'RCPT TO', code: 'EENVELOPE', responseCode: 550,
            response: '550 5.1.1 Mailbox unavailable <mailbox-rejected@example.test>',
          });
        }
        if (recipient === 'auth-rejected@example.test') {
          throw Object.assign(new Error('Authentication failure'), {
            command: 'AUTH PLAIN encoded-sensitive-value', code: 'EAUTH', responseCode: 535,
            response: '535 5.7.8 encoded-sensitive-value',
          });
        }
        if (recipient === 'customer@example.test' && calls.filter((address) => address === recipient).length === 1) {
          throw Object.assign(new Error('Internal server response'), {
            command: 'DATA', code: 'EMESSAGE', responseCode: 451, response: '451 4.3.0 Try again later',
          });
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
      ('HARVEST_READY', 3, 'uncertain@example.test', '{"customerName":"Uncertain"}'),
      ('HARVEST_READY', 4, 'sender-rejected@example.test', '{"customerName":"SenderRejected"}'),
      ('HARVEST_READY', 5, 'mailbox-rejected@example.test', '{"customerName":"MailboxRejected"}'),
      ('HARVEST_READY', 6, 'connect-timeout@example.test', '{"customerName":"ConnectTimeout"}'),
      ('HARVEST_READY', 7, 'auth-rejected@example.test', '{"customerName":"AuthRejected"}');
  `);
  await Promise.all([worker.run(), worker.run()]);
  const state = async () => (await db.query('SELECT * FROM email_outbox ORDER BY reference_id')).rows;
  const [failed, invalid, uncertain, senderRejected, mailboxRejected, connectTimeout, authRejected] = await state();
  assert.equal(failed.status, 'FAILED');
  assert.match(failed.last_error, /responseCode=451.*command=DATA.*code=EMESSAGE.*451 4\.3\.0 Try again later/);
  assert.equal(failed.attempts, 1);
  assert.ok(failed.next_attempt_at);
  assert.equal(invalid.status, 'FAILED');
  assert.equal(invalid.last_error, 'Invalid recipient email address');
  assert.equal(invalid.next_attempt_at, null);
  assert.equal(uncertain.status, 'UNCERTAIN');
  assert.equal(uncertain.next_attempt_at, null);
  assert.match(uncertain.last_error, /command=CONN.*code=ETIMEDOUT/);
  assert.match(senderRejected.last_error, /responseCode=555.*command=MAIL FROM.*code=EENVELOPE.*555 5\.5\.2 Syntax error/);
  assert.doesNotMatch(senderRejected.last_error, /sender@example\.test|test-password|[\r\n]/);
  assert.ok(senderRejected.last_error.length < 350);
  assert.match(mailboxRejected.last_error, /responseCode=550.*command=RCPT TO.*550 5\.1\.1 Mailbox unavailable/);
  assert.doesNotMatch(mailboxRejected.last_error, /mailbox-rejected@example\.test/);
  assert.equal(authRejected.last_error, 'SMTP permanent rejection | responseCode=535 | command=AUTH | code=EAUTH | response=[redacted]');
  for (const rejected of [senderRejected, mailboxRejected, authRejected]) {
    assert.equal(rejected.status, 'FAILED');
    assert.equal(rejected.sent_at, null);
    assert.equal(rejected.next_attempt_at, null);
  }
  assert.equal(connectTimeout.status, 'FAILED');
  assert.ok(connectTimeout.next_attempt_at);
  assert.equal(calls.length, 6);

  await db.exec("UPDATE email_outbox SET next_attempt_at = CURRENT_TIMESTAMP WHERE reference_id = 1");
  await worker.run();
  await worker.run();
  const [sent] = await state();
  assert.equal(sent.status, 'SENT');
  assert.equal(sent.attempts, 2);
  assert.ok(sent.sent_at);
  assert.equal(sent.last_error, null);
  assert.equal(calls.length, 7);
  assert.equal(calls.at(-1), 'customer@example.test');
  assert.equal((await state()).length, 7);
});
