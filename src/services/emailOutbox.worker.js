const outbox = require('../models/emailOutbox.model');
const { sendOutboxEmail } = require('./email.service');
const env = require('../config/env');

let timer;
let pending;
let stopping = false;

function smtpDiagnostic(error, recipient) {
  const command = /^(MAIL FROM|RCPT TO|DATA|CONN|EHLO|HELO|STARTTLS|AUTH|API)(?=\s|:|$)/.exec(error.command ?? '')?.[0];
  const code = /^E[A-Z][A-Z0-9_]{1,31}$/.test(error.code ?? '') ? error.code : null;
  const replyCode = Number.isInteger(error.responseCode) && error.responseCode >= 400 && error.responseCode < 600
    ? error.responseCode : null;
  let response = typeof error.response === 'string' ? error.response : '';
  for (const value of [env.smtpPassword, env.smtpPassword?.replace(/\s/g, ''), env.smtpUser, env.smtpFrom, recipient]) {
    if (value && response.includes(value)) response = response.split(value).join('[redacted]');
  }
  if (command === 'AUTH' || code === 'EAUTH'
    || /\b(?:auth|authorization|password|passwd|credentials?|bearer|token|secret|otp)\b/i.test(response)) {
    response = response ? '[redacted]' : '';
  } else {
    response = response
      .replace(/https?:\/\/\S+/gi, '[url]')
      .replace(/[^\s<>()[\],;:"'\\]+@[^\s<>()[\],;:"'\\]+/g, '[email]')
      .replace(/[\p{C}\s]+/gu, ' ')
      .trim()
      .slice(0, 240);
  }
  return [
    replyCode && `responseCode=${replyCode}`,
    command && `command=${command}`,
    code && `code=${code}`,
    response && `response=${response}`,
  ].filter(Boolean).join(' | ');
}

async function deliver(email) {
  let result;
  try {
    result = await sendOutboxEmail(email);
  } catch (error) {
    if (error.code === 'INVALID_RECIPIENT') {
      await outbox.finish(email, 'FAILED', 'Invalid recipient email address');
      return;
    }
    const diagnostic = smtpDiagnostic(error, email.recipient);
    if (error.responseCode >= 500 && error.responseCode < 600) {
      await outbox.finish(email, 'FAILED', `SMTP permanent rejection | ${diagnostic}`);
      return;
    }
    if (error.code === 'SMTP_CONFIGURATION' || error.code === 'EDNS' || error.code === 'EAUTH'
      || ['CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT'].includes(error.timeoutType)
      || /^(EHLO|HELO|STARTTLS|AUTH|MAIL FROM|RCPT TO)(\s|$)/.test(error.command ?? '')
      || (error.responseCode >= 400 && error.responseCode < 500 && error.command !== 'CONN')) {
      const delay = Math.min(3600, 30 * (2 ** Math.min(email.attempts - 1, 7)));
      const reason = error.code === 'SMTP_CONFIGURATION' ? 'SMTP configuration is incomplete or invalid'
        : 'SMTP temporary failure';
      await outbox.finish(email, 'FAILED', diagnostic ? `${reason} | ${diagnostic}` : reason, delay);
      return;
    }
    // ponytail: SMTP cannot prove acceptance after a lost reply; upgrade when transport supports idempotent sends.
    const reason = 'SMTP acceptance could not be verified';
    await outbox.finish(email, 'UNCERTAIN', diagnostic ? `${reason} | ${diagnostic}` : reason);
    return;
  }
  if (result.accepted?.length === 1 && !result.rejected?.length) {
    await outbox.finish(email, 'SENT');
  } else {
    await outbox.finish(email, 'UNCERTAIN', 'SMTP did not confirm acceptance for the recipient');
  }
}

async function drain() {
  for (let index = 0; index < 10 && !stopping; index += 1) {
    const email = await outbox.claim();
    if (!email) return;
    await deliver(email);
  }
}

function run() {
  if (!pending) {
    pending = drain().catch(() => {
      console.error('Email outbox could not be processed');
    }).finally(() => { pending = null; });
  }
  return pending;
}

function start() {
  if (timer) return;
  stopping = false;
  timer = setInterval(run, 5000);
  timer.unref();
  void run();
}

async function stop() {
  stopping = true;
  clearInterval(timer);
  timer = null;
  await pending;
}

module.exports = { start, stop, run };
