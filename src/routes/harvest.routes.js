const express = require('express');
const harvestController = require('../controllers/harvest.controller');
const { authenticate, authorizeRoles } = require('../middlewares/auth.middleware');
const { harvestImages } = require('../middlewares/upload.middleware');

const router = express.Router();
const adminOrFarmOperator = [authenticate, authorizeRoles(1, 2)];

/**
 * @openapi
 * /api/harvests:
 *   post:
 *     tags: [Harvests]
 *     summary: Submit yield and complete the harvest and session
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             required: [sessionId, totalWeightKg, usableWeightKg, rejectedWeightKg, notes, images]
 *             properties:
 *               sessionId: { type: integer, minimum: 1, example: 15 }
 *               totalWeightKg: { type: number, minimum: 0 }
 *               usableWeightKg: { type: number, minimum: 0 }
 *               rejectedWeightKg: { type: number, minimum: 0 }
 *               notes: { type: string, maxLength: 2000 }
 *               images:
 *                 type: array
 *                 minItems: 1
 *                 maxItems: 5
 *                 description: Upload one to five JPEG, PNG, or WebP files, up to 5 MB per file.
 *                 items: { type: string, format: binary }
 *     responses:
 *       201:
 *         description: Harvest completed and pending shipment created for DELIVERY
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/HarvestResponse' }
 *       400: { description: Invalid input or weights do not add up }
 *       401: { description: Missing or invalid JWT token }
 *       403: { description: Admin or Farm Operator role required }
 *       404: { description: Cultivation session not found }
 *       409: { description: Session is not harvest ready or already has a harvest }
 *       415: { description: Expected multipart/form-data }
 *       503: { description: Harvest save outcome is unknown and needs reconciliation }
 */
router.post('/', adminOrFarmOperator, harvestImages, harvestController.create);

/**
 * @openapi
 * /api/harvests/admin:
 *   get:
 *     tags: [Harvests]
 *     summary: List harvests for Admin and Farm Operators
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [PLANNED, IN_PROGRESS, COMPLETED, CANCELLED] }
 *       - in: query
 *         name: mushroomTypeId
 *         schema: { type: integer, minimum: 1 }
 *       - in: query
 *         name: fromDate
 *         schema: { type: string, format: date }
 *       - in: query
 *         name: toDate
 *         schema: { type: string, format: date }
 *       - in: query
 *         name: orderId
 *         schema: { type: integer, minimum: 1 }
 *     responses:
 *       200:
 *         description: Harvest list with order, customer, mushroom, yield, receiving method and photos
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/HarvestListResponse' }
 *       400: { description: Invalid filter }
 *       401: { description: Missing or invalid JWT token }
 *       403: { description: Admin or Farm Operator role required }
 */
router.get('/admin', adminOrFarmOperator, harvestController.adminList);

/**
 * @openapi
 * /api/harvests/{id}:
 *   get:
 *     tags: [Harvests]
 *     summary: Get harvest detail with order, session, mushroom, yield, and receiving data
 *     description: Includes harvest_method (PICKUP for customer self-harvest at the farm or DELIVERY for external delivery), scheduled_at, customer_note, harvest_request_status, confirmed_by, confirmed_at, and completed_at.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer, minimum: 1 }
 *     responses:
 *       200:
 *         description: Harvest detail
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/HarvestDetailResponse' }
 *       400: { description: Invalid harvest ID }
 *       401: { description: Missing or invalid JWT token }
 *       403: { description: Admin or Farm Operator role required }
 *       404: { description: Harvest not found }
 */
router.get('/:id', adminOrFarmOperator, harvestController.getById);

module.exports = router;
