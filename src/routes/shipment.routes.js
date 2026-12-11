const express = require('express');
const shipmentController = require('../controllers/shipment.controller');
const { authenticate, authorizeRoles } = require('../middlewares/auth.middleware');
const AppError = require('../utils/app-error');

const router = express.Router();
const adminOrFarmOperator = [authenticate, authorizeRoles(1, 2)];

/**
 * @openapi
 * /api/shipments:
 *   post:
 *     tags: [Shipments]
 *     summary: Manually create a shipment for Admin and Farm Operators
 *     description: Cultivation shipments are created automatically when a DELIVERY harvest is completed. Manual creation is available for orders without a cultivation session.
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [orderId, address, recipientName, recipientPhone]
 *             properties:
 *               orderId: { type: integer, minimum: 1 }
 *               address: { type: string, minLength: 1 }
 *               recipientName: { type: string, minLength: 1, maxLength: 150 }
 *               recipientPhone: { type: string, minLength: 1, maxLength: 30 }
 *               shippingFee: { type: number, minimum: 0, maximum: 9999999999.99, default: 0 }
 *               carrier: { type: string, maxLength: 100 }
 *               trackingCode: { type: string, maxLength: 150 }
 *     responses:
 *       201: { description: Shipment created in PENDING status }
 *       400: { description: Invalid or missing shipment data }
 *       401: { description: Missing or invalid JWT token }
 *       403: { description: Admin or Farm Operator role required }
 *       404: { description: Order not found }
 *       409: { description: An active shipment already exists for the order }
 */
router.post('/', adminOrFarmOperator, shipmentController.create);

/**
 * @openapi
 * /api/shipments/admin:
 *   get:
 *     tags: [Shipments]
 *     summary: List shipments for Admin and Farm Operators
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Shipment list with order, customer, address, carrier, tracking code and status }
 *       401: { description: Missing or invalid JWT token }
 *       403: { description: Admin or Farm Operator role required }
 */
router.get('/admin', adminOrFarmOperator, shipmentController.adminList);

/**
 * @openapi
 * /api/shipments/orders/{orderId}:
 *   get:
 *     tags: [Shipments]
 *     summary: Get shipment status for one order
 *     description: Customers may view shipments for their own order. Admins and Farm Operators may view any order. An order without shipments returns an empty data array.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: orderId
 *         required: true
 *         schema: { type: integer, minimum: 1 }
 *     responses:
 *       200: { description: Shipments for the order }
 *       400: { description: Invalid order ID }
 *       401: { description: Missing or invalid JWT token }
 *       403: { description: Authenticated user role is not permitted }
 *       404: { description: Order not found for this customer }
 */
router.get(
  '/orders/:orderId',
  authenticate,
  authorizeRoles(1, 2, 3),
  shipmentController.orderList,
);

/**
 * @openapi
 * /api/shipments/{id}/details:
 *   patch:
 *     tags: [Shipments]
 *     summary: Save shipping details and dispatch a pending cultivation delivery
 *     description: Admins and Farm Operators dispatch a cultivation DELIVERY shipment by submitting its details while PENDING. The backend sets SHIPPED and records the handoff time. For other orders, this endpoint updates details without changing status.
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
 *             anyOf:
 *               - title: Cultivation delivery
 *                 type: object
 *                 required: [carrier, shippingFee]
 *                 properties:
 *                   carrier: { type: string, minLength: 1, maxLength: 100 }
 *                   trackingCode: { type: string, maxLength: 150 }
 *                   shippingFee: { type: number, minimum: 0, maximum: 9999999999.99 }
 *               - title: Other shipments
 *                 type: object
 *                 required: [carrier, trackingCode, shippingFee, shippedAt]
 *                 properties:
 *                   carrier: { type: string, maxLength: 100, nullable: true }
 *                   trackingCode: { type: string, maxLength: 150, nullable: true }
 *                   shippingFee: { type: number, minimum: 0, maximum: 9999999999.99 }
 *                   shippedAt: { type: string, format: date-time, nullable: true }
 *                   deliveredAt: { type: string, format: date-time, nullable: true }
 *     responses:
 *       200: { description: Shipment details saved with SHIPPED status for cultivation delivery }
 *       400: { description: Invalid shipment details or timestamp order }
 *       401: { description: Missing or invalid JWT token }
 *       403: { description: Admin or Farm Operator role required }
 *       404: { description: Shipment not found }
 *       409: { description: Shipment is ineligible for dispatch or the timestamp update conflicts with its status }
 */
router.patch('/:id/details', adminOrFarmOperator, shipmentController.updateDetails);

/**
 * @openapi
 * /api/shipments/{id}/status:
 *   patch:
 *     tags: [Shipments]
 *     summary: Update a shipment status for Admin and Farm Operators
 *     description: Cultivation deliveries become SHIPPED through the details endpoint and DELIVERED through receipt confirmation. Cancellation records a failed delivery. A return clears the delivery result. Staff can use this endpoint for supported cancellation or return transitions.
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
 *             required: [status]
 *             properties:
 *               status: { type: string, enum: [PENDING, SHIPPED, IN_TRANSIT, CANCELLED, RETURNED] }
 *     responses:
 *       200: { description: Shipment status updated }
 *       400: { description: Invalid shipment ID or status }
 *       401: { description: Missing or invalid JWT token }
 *       403: { description: Admin or Farm Operator role required }
 *       404: { description: Shipment not found }
 *       409: { description: Status transition is unavailable for this cultivation shipment }
 */
router.patch('/:id/status', adminOrFarmOperator, shipmentController.updateStatus);

/**
 * @openapi
 * /api/shipments/{id}/confirm-received:
 *   patch:
 *     tags: [Shipments]
 *     summary: Confirm receipt of a shipped cultivation delivery
 *     description: Customers confirm their own eligible delivery. Farm Operators must set deliveryVerified to true after manual verification. Admins may confirm immediately when the currently linked GHN order reports delivered and must provide a verificationNote. No waiting period applies. The backend records the actor, source, and audit event.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer, minimum: 1 }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               deliveryVerified: { type: boolean, enum: [true], description: Required for Farm Operators }
 *               verificationNote: { type: string, minLength: 10, maxLength: 1000, description: Required for Admin override, example: 'Verified GHN delivery status and confirmed shipment details with the Farm.' }
 *     responses:
 *       400: { description: Farm Operator verification is missing }
 *       200: { description: Receipt confirmed }
 *       403: { description: Customer, Farm Operator or Admin role required }
 *       404: { description: Shipment not found for this customer }
 *       409: { description: Shipment is not eligible for receipt confirmation }
 */
router.patch('/:id/confirm-received', authenticate, authorizeRoles(1, 2, 3), shipmentController.confirmReceived);

/**
 * @openapi
 * /api/shipments/{id}/ghn/quote:
 *   post:
 *     tags: [Shipments]
 *     summary: Calculate and save a GHN delivery quote
 *     description: Validates the destination against GHN master data, calculates the fee for a recorded DELIVERY harvest, and creates a 24-hour quote revision. A new quote invalidates earlier approvals.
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
 *             required: [destination, weight, length, width, height, items, requiredNote, serviceTypeId]
 *             properties:
 *               destination:
 *                 type: object
 *                 description: Use provinceId, districtId and wardCode for the legacy catalog, or provinceId and wardId for the new catalog.
 *                 properties:
 *                   provinceId: { type: integer, example: 202 }
 *                   districtId: { type: integer, example: 1444 }
 *                   wardCode: { type: string, example: '20308' }
 *                   wardId: { type: integer, example: 1003646 }
 *               weight: { type: integer, minimum: 1, maximum: 50000, description: Parcel weight in grams, example: 800 }
 *               length: { type: integer, minimum: 1, maximum: 200, description: Parcel length in centimeters, example: 20 }
 *               width: { type: integer, minimum: 1, maximum: 200, description: Parcel width in centimeters, example: 15 }
 *               height: { type: integer, minimum: 1, maximum: 200, description: Parcel height in centimeters, example: 10 }
 *               serviceTypeId: { type: integer, enum: [2, 5], example: 2 }
 *               requiredNote: { type: string, enum: [KHONGCHOXEMHANG, CHOXEMHANGKHONGTHU, CHOTHUHANG], example: CHOXEMHANGKHONGTHU }
 *               items:
 *                 type: array
 *                 minItems: 1
 *                 items:
 *                   type: object
 *                   required: [name, quantity]
 *                   properties:
 *                     name: { type: string, maxLength: 512, example: Fresh mushrooms }
 *                     quantity: { type: integer, minimum: 1, example: 1 }
 *                     weight: { type: integer, description: Required for serviceTypeId 5, example: 800 }
 *                     length: { type: integer, description: Required for serviceTypeId 5, example: 20 }
 *                     width: { type: integer, description: Required for serviceTypeId 5, example: 15 }
 *                     height: { type: integer, description: Required for serviceTypeId 5, example: 10 }
 *           example:
 *             destination: { provinceId: 202, districtId: 1444, wardCode: '20308' }
 *             weight: 800
 *             length: 20
 *             width: 15
 *             height: 10
 *             serviceTypeId: 2
 *             requiredNote: CHOXEMHANGKHONGTHU
 *             items: [{ name: Fresh mushrooms, quantity: 1 }]
 *     responses:
 *       200:
 *         description: Quote saved. The fee is in VND and expires after 24 hours.
 *         content:
 *           application/json:
 *             example: { data: { shipmentId: 42, revision: 2, estimatedShippingFee: 24000, expiresAt: '2026-12-12T10:00:00.000Z', approvalStatus: PENDING } }
 *       400: { description: Invalid quote request or parcel data }
 *       401: { description: Missing or invalid JWT }
 *       403: { description: Admin or Farm Operator role required }
 *       404: { description: Shipment not found }
 *       409: { description: Shipment is ineligible or an unresolved GHN order attempt exists }
 *       422: { description: GHN destination or route rejected }
 *       503: { description: GHN configuration or service unavailable }
 */
router.post('/:id/ghn/quote', adminOrFarmOperator, shipmentController.quoteGhn);

/**
 * @openapi
 * /api/shipments/{id}/ghn/approve:
 *   post:
 *     tags: [Shipments]
 *     summary: Approve a current GHN quote
 *     description: Farm Operator approval is recorded against the supplied quote revision while the quote remains within its 24-hour validity period.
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
 *             required: [revision]
 *             properties:
 *               revision: { type: integer, minimum: 1, example: 2 }
 *           example: { revision: 2 }
 *     responses:
 *       200:
 *         description: Quote approved for the specified revision.
 *         content:
 *           application/json:
 *             example: { data: { shipmentId: 42, revision: 2, estimatedShippingFee: 24000, expiresAt: '2026-12-12T10:00:00.000Z', approvalStatus: APPROVED } }
 *       400: { description: Invalid request or revision }
 *       401: { description: Missing or invalid JWT }
 *       403: { description: Farm Operator role required }
 *       404: { description: Shipment not found }
 *       409: { description: Quote expired, revision is stale, or shipment is ineligible }
 *       503: { description: GHN configuration unavailable }
 */
router.post('/:id/ghn/approve', authenticate, authorizeRoles(2), shipmentController.approveGhn);

/**
 * @openapi
 * /api/shipments/{id}/ghn/create:
 *   post:
 *     tags: [Shipments]
 *     summary: Create or reconcile a GHN order
 *     description: Requires a valid approved quote. The backend persists and reuses a client_order_code, checks GHN Order Info when an earlier result is uncertain, and creates with payment_type_id 2 and cod_amount 0. GHN-reported delivery fees are not treated as paid.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer, minimum: 1 }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema: { type: object, maxProperties: 0 }
 *           example: {}
 *     responses:
 *       200:
 *         description: GHN order created or already linked.
 *         content:
 *           application/json:
 *             example: { data: { shipmentId: 42, state: CREATED, ghnOrderCode: LADFYR, ghnStatus: ready_to_pick } }
 *       202:
 *         description: Creation is pending or requires reconciliation. Retry the same endpoint for this shipment.
 *         content:
 *           application/json:
 *             example: { data: { shipmentId: 42, state: CREATE_UNKNOWN, ghnOrderCode: null, ghnStatus: null, retryReason: GHN_UNAVAILABLE } }
 *       400: { description: Invalid request body }
 *       401: { description: Missing or invalid JWT }
 *       403: { description: Admin or Farm Operator role required }
 *       404: { description: Shipment not found }
 *       409: { description: Shipment is ineligible, quote is stale, or order conflicts with current state }
 *       422: { description: GHN rejected the shipment details or route }
 *       503: { description: GHN configuration or service unavailable }
 */
router.post('/:id/ghn/create', adminOrFarmOperator, shipmentController.createGhn);
router.use('/:id/ghn', (error, req, res, next) => {
  const safe = error instanceof AppError;
  if (safe && error.statusCode < 500) return next(error);
  console.error('GHN shipment request failed', { cause: safe ? error.code : 'GHN_PROCESSING' });
  return res.status(safe ? error.statusCode : 500).json({
    message: safe ? error.message : 'GHN shipment request failed',
    code: safe ? error.code : 'GHN_PROCESSING',
  });
});

module.exports = router;
