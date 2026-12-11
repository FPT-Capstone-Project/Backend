const express = require('express');
const { receiveGhnWebhook } = require('../controllers/ghnWebhook.controller');

const router = express.Router();

/**
 * @openapi
 * /api/webhooks/ghn:
 *   post:
 *     tags: [Webhooks]
 *     summary: Receive GHN order callbacks
 *     description: GHN server callback endpoint. Authenticates X-Webhook-Secret, validates the configured Shop ID, verifies order links with GHN Order Info when needed, and processes duplicate or out-of-order events idempotently. A delivered callback reports carrier status and does not confirm customer receipt or shipping-fee payment.
 *     parameters:
 *       - in: header
 *         name: X-Webhook-Secret
 *         required: true
 *         schema: { type: string }
 *         description: Shared secret configured for the GHN callback. Keep this value private.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [OrderCode, Type, Status, Time, ShopID]
 *             properties:
 *               OrderCode: { type: string, example: LADFYR }
 *               ClientOrderCode: { type: string, maxLength: 50, example: SHIP-42-REV-2 }
 *               Type: { type: string, enum: [create, switch_status, update_fee, update_payment_type, update_weight] }
 *               Status: { type: string, example: delivering }
 *               Time: { type: string, format: date-time, example: '2026-12-11T10:00:00Z' }
 *               ShopID: { type: integer, example: 12 }
 *               TotalFee: { type: integer, minimum: 0, description: Required for update_fee, example: 24000 }
 *               PaymentType: { type: integer, enum: [1, 2], description: Required for update_payment_type, example: 2 }
 *               CODAmount: { type: integer, minimum: 0, description: Required for update_payment_type, example: 0 }
 *               Weight: { type: integer, minimum: 0, description: Required for update_weight, example: 800 }
 *               ConvertedWeight: { type: integer, minimum: 0, description: Required for update_weight, example: 800 }
 *               Length: { type: integer, minimum: 0, description: Required for update_weight, example: 20 }
 *               Width: { type: integer, minimum: 0, description: Required for update_weight, example: 15 }
 *               Height: { type: integer, minimum: 0, description: Required for update_weight, example: 10 }
 *           example:
 *             OrderCode: LADFYR
 *             ClientOrderCode: SHIP-42-REV-2
 *             Type: switch_status
 *             Status: delivering
 *             Time: '2026-12-11T10:00:00Z'
 *             ShopID: 12
 *     responses:
 *       204: { description: Callback processed or safely recognized as duplicate/stale }
 *       400: { description: Invalid callback identifiers, timestamp, event type, or event data }
 *       401: { description: Missing or invalid webhook secret }
 *       415: { description: Content-Type must be application/json }
 *       503: { description: Webhook configuration, GHN reconciliation, or database processing unavailable. GHN should retry. }
 */
router.post('/ghn', receiveGhnWebhook);

module.exports = router;
