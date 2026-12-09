const { createHash, timingSafeEqual } = require('node:crypto');
const env = require('../config/env');
const { processGhnWebhook } = require('../services/ghnWebhook.service');
const AppError = require('../utils/app-error');

function digest(value) {
  return createHash('sha256').update(value).digest();
}

async function receiveGhnWebhook(req, res) {
  if (!/^[!-~]+$/.test(env.ghnWebhookSecret)) {
    console.error('GHN webhook requires a valid GHN_WEBHOOK_SECRET');
    return res.status(503).json({ message: 'GHN webhook unavailable' });
  }
  const supplied = req.get('X-Webhook-Secret');
  if (!supplied || !timingSafeEqual(digest(supplied), digest(env.ghnWebhookSecret))) {
    return res.status(401).json({ message: 'Invalid webhook credentials' });
  }
  if (!req.is('application/json')) {
    return res.status(415).json({ message: 'Expected application/json' });
  }

  try {
    await processGhnWebhook(req.body);
    return res.sendStatus(204);
  } catch (error) {
    if (error instanceof AppError && error.statusCode < 500) throw error;
    const cause = error instanceof AppError ? error.code : 'GHN_WEBHOOK_PROCESSING';
    console.error('GHN webhook processing failed', { cause });
    return res.status(503).json({ message: 'GHN webhook unavailable' });
  }
}

module.exports = { receiveGhnWebhook };
