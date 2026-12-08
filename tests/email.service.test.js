const test = require('node:test');
const assert = require('node:assert/strict');
const nodemailer = require('nodemailer');

const nodemailerPath = require.resolve('nodemailer');
const envPath = require.resolve('../src/config/env');
const emailServicePath = require.resolve('../src/services/email.service');

function loadEmailService(env) {
  const calls = [];
  const originalNodemailer = require.cache[nodemailerPath];
  const originalEnv = require.cache[envPath];
  const originalEmailService = require.cache[emailServicePath];

  delete require.cache[emailServicePath];
  require.cache[envPath] = { exports: env };
  require.cache[nodemailerPath] = {
    exports: {
      createTransport: (options) => ({
        sendMail: async (message) => {
          calls.push({ options, message });
          return { accepted: [message.to] };
        },
      }),
    },
  };

  return {
    service: require('../src/services/email.service'),
    calls,
    restore() {
      if (originalNodemailer) require.cache[nodemailerPath] = originalNodemailer;
      else delete require.cache[nodemailerPath];
      if (originalEnv) require.cache[envPath] = originalEnv;
      else delete require.cache[envPath];
      if (originalEmailService) require.cache[emailServicePath] = originalEmailService;
      else delete require.cache[emailServicePath];
    },
  };
}

const smtpEnv = {
  smtpHost: 'smtp.example.com',
  smtpPort: 587,
  smtpUser: 'sender@example.com',
  smtpPassword: 'test-password',
  smtpFrom: 'sender@example.com',
  otpExpiryMinutes: 10,
};

test('registration and password reset OTP APIs use the original mail path', async (t) => {
  const express = require('express');
  const { PGlite } = require('@electric-sql/pglite');
  const { readFileSync } = require('node:fs');
  const { calls, restore } = loadEmailService({ ...smtpEnv, otpResendCooldownSeconds: 30 });
  t.after(restore);
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(readFileSync('database.sql', 'utf8'));
  await db.exec("INSERT INTO roles (role_id, role_name) VALUES (3, 'Customer')");
  const dbPath = require.resolve('../src/config/db');
  const previousDb = require.cache[dbPath];
  require.cache[dbPath] = { exports: db };
  t.after(() => {
    if (previousDb) require.cache[dbPath] = previousDb;
    else delete require.cache[dbPath];
  });
  const app = express();
  app.use(express.json());
  app.use('/auth', require('../src/routes/auth.routes'));
  app.use((error, req, res, next) => res.status(error.statusCode || 500).json({ message: error.message }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const post = async (path, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/auth${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const email = 'customer@example.test';
  const registration = await post('/register-otp', { name: 'Customer', email, password: 'test-password' });
  assert.equal(registration.status, 200, JSON.stringify(registration.body));
  assert.equal(registration.body.email_delivery, 'sent');
  assert.equal(calls[0].message.from, smtpEnv.smtpFrom);
  const otp = calls[0].message.text.match(/\b\d{6}\b/)[0];
  const verification = await post('/verify-registration-otp', { email, otp });
  assert.equal(verification.status, 200, JSON.stringify(verification.body));
  assert.equal(verification.body.user.is_email_verified, true);
  await db.query('UPDATE users SET otp_last_sent_at = NULL WHERE email = $1', [email]);
  assert.equal((await post('/forgot-password', { email })).status, 200);
  assert.equal(calls.length, 2);
  assert.match(calls[1].message.subject, /đặt lại mật khẩu/);
});

test('renders both SmartMush transactional messages with escaped data and the configured sender', async (t) => {
  const { service, calls, restore } = loadEmailService(smtpEnv);
  t.after(restore);
  const recipient = 'customer@example.com';
  await service.sendOutboxEmail({
    email_type: 'PAYMENT_PAID',
    recipient,
    payload: {
      customerName: '<b>Customer</b>', orderCode: 'ORD-18', orderDate: '2026-12-03T20:00:00Z',
      totalAmount: '320000', items: [
        { name: '<Oyster>', quantity: 3, unitPrice: '100000', subtotal: '300000' },
        { name: 'Shiitake', quantity: 1, unitPrice: '20000', subtotal: '20000' },
      ],
    },
  });
  const payment = calls[0].message;
  assert.deepEqual(payment.from, { name: 'SmartMush', address: smtpEnv.smtpFrom });
  assert.equal(payment.to, recipient);
  assert.equal(payment.subject, 'SmartMush - Thanh toán đơn hàng thành công');
  assert.match(payment.html, /&lt;b&gt;Customer&lt;\/b&gt;.*ORD-18/);
  assert.match(payment.html, /Ngày đặt hàng: 4\/12\/26/);
  assert.match(payment.html, /320\.000.*&lt;Oyster&gt;.*Shiitake/);
  assert.match(payment.text, /Số lượng: 3\nĐơn giá: 100\.000.*\nThành tiền: 300\.000/);

  await service.sendOutboxEmail({ email_type: 'HARVEST_READY', recipient, payload: { customerName: '<Customer>' } });
  const harvest = calls[1].message;
  assert.equal(harvest.subject, 'SmartMush - Phiên trồng đã sẵn sàng thu hoạch');
  assert.match(harvest.html, /Xin chào &lt;Customer&gt;,/);
  assert.match(harvest.text, /Nhận tại trang trại: Bạn đến trang trại để nhận nấm\.\n\nGiao tận nơi: Trang trại giao nấm đến địa chỉ của bạn\./);
  assert.doesNotMatch(harvest.text, /ORD-18|Nhiệt độ|Thông tin phiên/);
});

test('a configured display name still produces a bare SMTP envelope sender', async (t) => {
  const { service, calls, restore } = loadEmailService({
    ...smtpEnv,
    smtpFrom: '"Existing Sender" <alias@example.com>',
  });
  t.after(restore);
  await service.sendOutboxEmail({
    email_type: 'HARVEST_READY', recipient: 'customer@example.com', payload: { customerName: 'Customer' },
  });
  const transport = nodemailer.createTransport({ streamTransport: true, buffer: true });
  const rendered = await transport.sendMail(calls[0].message);
  assert.deepEqual(rendered.envelope, { from: 'alias@example.com', to: ['customer@example.com'] });
  assert.match(rendered.message.toString(), /^From: SmartMush <alias@example\.com>\r?$/m);
});

test('sends a registration email with the green SmartMush template through STARTTLS', async (t) => {
  const { service, calls, restore } = loadEmailService(smtpEnv);
  t.after(restore);

  const result = await service.sendOtpEmail('user@example.com', '123456', 'REGISTRATION', 'Khanh Khanh');

  assert.deepEqual(result, { accepted: ['user@example.com'] });
  assert.deepEqual(calls[0].options, {
    host: 'smtp.example.com',
    port: 587,
    secure: false,
    requireTLS: true,
    auth: { user: 'sender@example.com', pass: 'test-password' },
  });
  assert.equal(calls[0].message.from, 'sender@example.com');
  assert.equal(calls[0].message.to, 'user@example.com');
  assert.equal(calls[0].message.subject, 'Xác thực tài khoản SmartMush');
  assert.match(calls[0].message.text, /123456/);
  assert.match(calls[0].message.text, /Khanh Khanh/);
  assert.match(calls[0].message.html, /Xác thực địa chỉ email/);
  assert.match(calls[0].message.html, /background-color:#2e7d32/);
  assert.match(calls[0].message.html, /border:2px dashed #43a047/);
  assert.match(calls[0].message.html, /Khanh Khanh/);
  assert.match(calls[0].message.html, /123456/);
  assert.match(calls[0].message.html, /10 phút/);
});

test('uses implicit TLS on SMTP port 465', async (t) => {
  const { service, calls, restore } = loadEmailService({ ...smtpEnv, smtpPort: 465 });
  t.after(restore);

  await service.sendOtpEmail('user@example.com', '123456', 'FORGOT_PASSWORD');

  assert.equal(calls[0].message.subject, 'Yêu cầu đặt lại mật khẩu SmartMush');
  assert.match(calls[0].message.html, /Chúng tôi nhận được yêu cầu đặt lại mật khẩu/);
  assert.equal(calls[0].options.secure, true);
  assert.equal(calls[0].options.requireTLS, false);
});

test('uses change-password copy and escapes the greeting name in HTML', async (t) => {
  const { service, calls, restore } = loadEmailService(smtpEnv);
  t.after(restore);

  await service.sendOtpEmail('user@example.com', '654321', 'CHANGE_PASSWORD', '<script>alert(1)</script>');

  assert.equal(calls[0].message.subject, 'Xác nhận đổi mật khẩu SmartMush');
  assert.match(calls[0].message.html, /Xác nhận đổi mật khẩu/);
  assert.match(calls[0].message.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(calls[0].message.html, /<script>/);
});

test('rejects missing SMTP configuration and invalid recipient addresses', async (t) => {
  const { service, calls, restore } = loadEmailService({ ...smtpEnv, smtpPassword: '' });
  t.after(restore);

  await assert.rejects(
    service.sendOtpEmail('user@example.com', '123456', 'REGISTRATION'),
    /SMTP_HOST, SMTP_USER, SMTP_PASSWORD and SMTP_FROM must be configured/,
  );
  assert.equal(calls.length, 0);

  const invalidRecipient = loadEmailService(smtpEnv);
  t.after(invalidRecipient.restore);
  await assert.rejects(
    invalidRecipient.service.sendOtpEmail('invalid-address', '123456', 'REGISTRATION'),
    /valid recipient email address/,
  );
  assert.equal(invalidRecipient.calls.length, 0);
});
