const express = require('express');
const harvestRequestController = require('../controllers/harvestRequest.controller');
const { authenticate, authorizeRoles } = require('../middlewares/auth.middleware');

const router = express.Router();

/**
 * @openapi
 * /api/harvest-requests/admin:
 *   get:
 *     tags: [Harvest Requests]
 *     summary: List customer receiving requests for Admin and Farm Operators
 *     description: Returns requests newest first, including order ID and code, customer ID, name, phone and email, receiving method, saved delivery address, pickup schedule, note, and request and session status. Includes requests even when a harvest record has not been created.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Receiving requests in data array and total count }
 *       401: { description: Missing or invalid JWT token }
 *       403: { description: Admin or Farm Operator role required }
 */
router.get('/admin', authenticate, authorizeRoles(1, 2), harvestRequestController.adminList);

/**
 * @openapi
 * /api/harvest-requests:
 *   post:
 *     tags: [Harvest Requests]
 *     summary: Choose a receiving method for a harvest-ready cultivation session
 *     description: Customer PICKUP requires scheduledAt from the harvest-ready date through three calendar days later, between 09:00 and 17:00 Vietnam time. DELIVERY uses the structured profile address and phone by default. The customer can provide an alternate province, ward, street address and optional phone. The recipient name always comes from the profile. The request stores a snapshot and creates a pending shipment after harvest.
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [sessionId, harvestMethod]
 *             properties:
 *               sessionId: { type: integer, minimum: 1, description: Your harvest-ready cultivation session ID }
 *               harvestMethod: { type: string, enum: [PICKUP, DELIVERY], description: PICKUP for customer self-harvest at the farm; DELIVERY for external delivery arranged by staff }
 *               scheduledAt: { type: string, format: date-time, description: Required for PICKUP; optional for DELIVERY }
 *               alternateDeliveryAddress: { $ref: '#/components/schemas/AlternateDeliveryAddress' }
 *               customerNote: { type: string, maxLength: 2000, description: Optional receiving instructions }
 *           examples:
 *             PICKUP:
 *               summary: PICKUP
 *               value:
 *                 sessionId: 15
 *                 harvestMethod: PICKUP
 *                 scheduledAt: '2026-11-05T09:00:00+07:00'
 *                 customerNote: I will collect the mushrooms at the farm at the scheduled time.
 *             DELIVERY:
 *               summary: DELIVERY using the profile address
 *               value:
 *                 sessionId: 15
 *                 harvestMethod: DELIVERY
 *                 customerNote: Please contact me before delivery.
 *             alternateDelivery:
 *               summary: DELIVERY using an alternate address
 *               value:
 *                 sessionId: 15
 *                 harvestMethod: DELIVERY
 *                 alternateDeliveryAddress: { provinceId: 1000001, wardId: 1003575, addressLine: '15 Đường ABC', recipientPhone: '0901234567' }
 *                 customerNote: Please contact me before delivery.
 *     responses:
 *       201: { description: Receiving request created }
 *       400: { description: Invalid request or missing pickup schedule }
 *       401: { description: Missing or invalid JWT token }
 *       403: { description: Request does not belong to the customer }
 *       404: { description: Cultivation session not found }
 *       409: { description: Session is not ready or already has a receiving request }
 *       422: { description: Profile needs a structured delivery address or the GHN address is invalid }
 */
router.post('/', authenticate, authorizeRoles(3), harvestRequestController.create);
/**
 * @openapi
 * /api/harvest-requests/{id}/cancel:
 *   patch:
 *     tags: [Harvest Requests]
 *     summary: Cancel an owned request before a harvest exists
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer, minimum: 1 }
 *     responses:
 *       200: { description: Request cancelled }
 *       403: { description: Customer role and ownership required }
 *       409: { description: Request is closed or a harvest exists }
 */
router.patch('/:id/cancel', authenticate, authorizeRoles(3), harvestRequestController.cancel);

/**
 * @openapi
 * /api/harvest-requests/{id}:
 *   patch:
 *     tags: [Harvest Requests]
 *     summary: Update receiving method, pickup schedule or delivery address
 *     description: Customers can update their receiving method or delivery address before yield submission. For DELIVERY, omit alternateDeliveryAddress to use the structured profile address. The recipient name comes from the profile. Staff can switch a completed harvest before pickup or carrier handoff using the saved snapshot or structured profile on the first switch to DELIVERY.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer, minimum: 1 }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [harvestMethod]
 *             properties:
 *               harvestMethod: { type: string, enum: [PICKUP, DELIVERY] }
 *               scheduledAt: { type: string, format: date-time, description: Required when scheduling PICKUP. }
 *               alternateDeliveryAddress: { $ref: '#/components/schemas/AlternateDeliveryAddress' }
 *               customerNote: { type: string, maxLength: 2000 }
 *               pickupReceived: { type: boolean, enum: [true], description: Records physical pickup after harvest completion. Farm Operator only. }
 *           examples:
 *             customerPickupToDelivery:
 *               summary: Customer changes PICKUP to DELIVERY
 *               value:
 *                 harvestMethod: DELIVERY
 *                 alternateDeliveryAddress: { provinceId: 1000001, wardId: 1003575, addressLine: '15 Đường ABC' }
 *                 customerNote: I want to change from PICKUP to DELIVERY.
 *             customerDeliveryToPickup:
 *               summary: Customer changes DELIVERY to PICKUP
 *               value:
 *                 harvestMethod: PICKUP
 *                 scheduledAt: '2026-12-05T09:00:00+07:00'
 *                 customerNote: I want to collect the mushrooms at the farm.
 *             staffPickupToDelivery:
 *               summary: Farm Operator/Admin changes PICKUP to DELIVERY
 *               value:
 *                 harvestMethod: DELIVERY
 *                 customerNote: Customer agreed to change from PICKUP to DELIVERY.
 *             staffDeliveryToPickup:
 *               summary: Farm Operator/Admin changes DELIVERY to PICKUP
 *               value:
 *                 harvestMethod: PICKUP
 *                 scheduledAt: '2026-12-05T09:00:00+07:00'
 *                 customerNote: Customer agreed to collect the mushrooms at the farm.
 *     responses:
 *       200: { description: Receiving request updated }
 *       400: { description: Invalid receiving method or pickup schedule }
 *       401: { description: Missing or invalid JWT token }
 *       403: { description: Role or ownership is ineligible or customer tried to switch after harvest }
 *       404: { description: Harvest request not found }
 *       409: { description: The request is ineligible for the requested update }
 *       422: { description: Profile needs a structured delivery address or the GHN address is invalid }
 */
router.patch('/:id', authenticate, authorizeRoles(1, 2, 3), harvestRequestController.update);

module.exports = router;
