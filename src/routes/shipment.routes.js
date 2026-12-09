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
 *     description: Customers may confirm their own shipment. Farm Operators must set deliveryVerified to true after manually verifying delivery. Confirmation records the user, role, and timestamp.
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
 *     responses:
 *       400: { description: Farm Operator verification is missing }
 *       200: { description: Receipt confirmed }
 *       403: { description: Customer or Farm Operator role required }
 *       404: { description: Shipment not found for this customer }
 *       409: { description: Shipment is not eligible for receipt confirmation }
 */
router.patch('/:id/confirm-received', authenticate, authorizeRoles(2, 3), shipmentController.confirmReceived);

router.post('/:id/ghn/quote', adminOrFarmOperator, shipmentController.quoteGhn);
router.post('/:id/ghn/approve', authenticate, authorizeRoles(2), shipmentController.approveGhn);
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
