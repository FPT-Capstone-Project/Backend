const outbox = require('../models/emailOutbox.model');
const { sendOutboxEmail } = require('./email.service');

let timer;
let pending;
let stopping = false;

async function deliver(email) {
  let result;
  try {
    result = await sendOutboxEmail(email);
  } catch (error) {
    if (error.code === 'INVALID_RECIPIENT') {
      await outbox.finish(email, 'FAILED', 'Invalid recipient email address');
      return;
    }
    if (error.code === 'SMTP_CONFIGURATION' || error.code === 'EDNS' || error.code === 'EAUTH'
      || /^(CONN|EHLO|HELO|STARTTLS|AUTH|MAIL FROM|RCPT TO)(\s|$)/.test(error.command ?? '')
      || (error.responseCode >= 400 && error.responseCode < 600)) {
      const delay = Math.min(3600, 30 * (2 ** Math.min(email.attempts - 1, 7)));
      const reason = error.code === 'SMTP_CONFIGURATION' ? 'SMTP configuration is incomplete or invalid'
        : error.responseCode ? `SMTP rejected the message (${error.responseCode})`
          : 'SMTP failed before message submission';
      await outbox.finish(email, 'FAILED', reason, delay);
      return;
    }
    // ponytail: SMTP cannot prove acceptance after a lost reply; upgrade when transport supports idempotent sends.
    await outbox.finish(email, 'UNCERTAIN', 'SMTP acceptance could not be verified');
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
