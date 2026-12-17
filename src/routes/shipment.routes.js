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
 *     summary: Get shipments and chronological tracking history for one order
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
 *     summary: Save parcel measurements or manual shipping details
 *     description: For a recorded cultivation DELIVERY harvest, saves the parcel and keeps the shipment PENDING until GHN reports pickup. Changing the parcel invalidates an existing quote and approval. Manual shipments accept carrier, tracking, fee and handoff details.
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
 *                 additionalProperties: false
 *                 required: [weight, length, width, height]
 *                 properties:
 *                   weight: { type: integer, minimum: 1, maximum: 50000, description: Grams, example: 10000 }
 *                   length: { type: integer, minimum: 1, maximum: 200, description: Centimeters, example: 40 }
 *                   width: { type: integer, minimum: 1, maximum: 200, description: Centimeters, example: 30 }
 *                   height: { type: integer, minimum: 1, maximum: 200, description: Centimeters, example: 25 }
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
 *       200: { description: Shipment details saved. Cultivation delivery remains PENDING. }
 *       400: { description: Invalid shipment details or timestamp order }
 *       401: { description: Missing or invalid JWT token }
 *       403: { description: Admin or Farm Operator role required }
 *       404: { description: Shipment not found }
 *       409: { description: Shipment is ineligible for packaging or the timestamp conflicts with its status }
 */
router.patch('/:id/details', adminOrFarmOperator, shipmentController.updateDetails);

/**
 * @openapi
 * /api/shipments/{id}/delivery-address:
 *   patch:
 *     tags: [Shipments]
 *     summary: Update a completed delivery shipment address
 *     description: Updates the harvest request and shipment snapshots together. GHN province/ward names come from the active two-level catalogue. Linked or unresolved GHN orders are rejected.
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
 *             required: [provinceId, wardId, addressLine]
 *             properties:
 *               provinceId: { type: integer, minimum: 1 }
 *               wardId: { type: integer, minimum: 1 }
 *               addressLine: { type: string, minLength: 1, maxLength: 850 }
 *           example:
 *             provinceId: 1000001
 *             wardId: 1003580
 *             addressLine: "01 Đ. Võ Văn Ngân"
 *     responses:
 *       200: { description: Address snapshots updated }
 *       400: { description: Invalid address payload }
 *       401: { description: Authentication required }
 *       403: { description: Customer does not own the shipment or role is not allowed }
 *       409: { description: Shipment is not eligible or has an unresolved/linked GHN order }
 *       422: { description: Province/ward/address is invalid in the GHN catalogue }
 */
router.patch('/:id/delivery-address', authenticate, authorizeRoles(1, 2, 3), shipmentController.updateDeliveryAddress);

/**
 * @openapi
 * /api/shipments/{id}/status:
 *   patch:
 *     tags: [Shipments]
 *     summary: Update a shipment status for Admin and Farm Operators
 *     description: GHN reports pickup and transit for cultivation deliveries. Receipt confirmation records DELIVERED. Staff can use this endpoint for supported cancellation or return transitions.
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
 * /api/shipments/{id}/manual-status:
 *   patch:
 *     tags: [Shipments]
 *     summary: Record manual tracking for a shipment
 *     description: Admin and Farm Operators record pickup, delivery in progress, and delivery in sequence. PICKED_UP advances shipment status to SHIPPED and DELIVERING advances it to IN_TRANSIT, including shipments with a linked GHN order. DELIVERED remains tracking only; receipt confirmation updates the shipment to DELIVERED.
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
 *             additionalProperties: false
 *             required: [status, reason]
 *             properties:
 *               status: { type: string, enum: [PICKED_UP, DELIVERING, DELIVERED] }
 *               reason: { type: string, minLength: 1, maxLength: 1000 }
 *           examples:
 *             PICKED_UP:
 *               summary: Đã bàn giao cho đơn vị vận chuyển
 *               value:
 *                 status: PICKED_UP
 *                 reason: Đã bàn giao kiện hàng cho nhân viên GHN.
 *             DELIVERING:
 *               summary: Đang giao hàng
 *               value:
 *                 status: DELIVERING
 *                 reason: Đã xác minh đơn hàng đang được vận chuyển.
 *             DELIVERED:
 *               summary: Đã giao hàng thành công
 *               value:
 *                 status: DELIVERED
 *                 reason: Đã xác minh đơn hàng được giao thành công.
 *     responses:
 *       200: { description: Current manual tracking and whether it changed }
 *       400: { description: Invalid shipment ID or request body }
 *       401: { description: Missing or invalid JWT token }
 *       403: { description: Admin or Farm Operator role required }
 *       404: { description: Shipment not found }
 *       409: { description: Shipment closed or manual transition invalid }
 */
router.patch('/:id/manual-status', adminOrFarmOperator, shipmentController.updateManualStatus);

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
 *     description: Quotes the configured farm pickup address, the customer's saved delivery snapshot and the saved parcel. Both GHN address flags are true. Omitting the body uses the default delivery instruction. A new revision expires after 24 hours and requires Farm approval.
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
 *             additionalProperties: false
 *             properties:
 *               requiredNote: { type: string, enum: [KHONGCHOXEMHANG, CHOXEMHANGKHONGTHU, CHOTHUHANG], default: KHONGCHOXEMHANG }
 *           example: {}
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
 *       422: { description: Structured delivery address or parcel is missing, or GHN rejected the route }
 *       503: { description: GHN configuration or service unavailable }
 */
router.post('/:id/ghn/quote', adminOrFarmOperator, shipmentController.quoteGhn);

/**
 * @openapi
 * /api/shipments/{id}/ghn/approve:
 *   post:
 *     tags: [Shipments]
 *     summary: Approve a current GHN quote
 *     description: Farm Operator approval applies to the supplied quote revision for 24 hours from the quote. Changes to the farm address, customer address or parcel require a fresh quote.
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
 *     description: Uses the approved pickup, delivery and parcel snapshots with both GHN two-level address flags set to true, payment_type_id 2 and cod_amount 0. The backend reuses client_order_code and checks GHN Order Info after uncertain outcomes. The customer pays GHN at delivery.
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

/**
 * @openapi
 * /api/shipments/{shipmentId}/sync-ghn-status:
 *   post:
 *     tags: [Shipments]
 *     summary: Synchronize the linked GHN order status
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: shipmentId
 *         required: true
 *         schema: { type: integer, minimum: 1 }
 *     responses:
 *       200: { description: Current shipment and synchronization outcome }
 *       400: { description: Invalid shipment ID or unexpected request fields }
 *       401: { description: Missing or invalid JWT token }
 *       403: { description: Admin or Farm Operator role and matching GHN shop scope required }
 *       404: { description: Shipment or linked GHN order unavailable }
 *       409: { description: Missing GHN linkage or shipment changed during synchronization }
 *       422: { description: GHN rejected the request }
 *       500: { description: Database processing failed }
 *       503: { description: GHN unavailable or returned invalid status information }
 */
router.post('/:shipmentId/sync-ghn-status', adminOrFarmOperator, shipmentController.syncGhnStatus);
router.use(['/:id/ghn', '/:shipmentId/sync-ghn-status'], (error, req, res, next) => {
  const safe = error instanceof AppError;
  if (safe && error.statusCode < 500) return next(error);
  console.error('GHN shipment request failed', { cause: safe ? error.code : 'GHN_PROCESSING' });
  return res.status(safe ? error.statusCode : 500).json({
    message: safe ? error.message : 'GHN shipment request failed',
    code: safe ? error.code : 'GHN_PROCESSING',
  });
});

module.exports = router;
