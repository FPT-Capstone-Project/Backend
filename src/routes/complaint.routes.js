const router = require('express').Router();
const controller = require('../controllers/complaint.controller');
const { authenticate, authorizeRoles } = require('../middlewares/auth.middleware');
const upload = require('../middlewares/upload.middleware');

/**
 * @openapi
 * /api/orders/{orderId}/complaints:
 *   post:
 *     tags: [Complaints]
 *     summary: Customer submits a complaint after a harvest handover
 *     description: Available within 48 hours after delivery confirmation or completed pickup; one complaint per order.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: orderId, required: true, schema: { type: integer, minimum: 1 } }
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [complaintType, description]
 *             properties:
 *               complaintType: { type: string, maxLength: 100 }
 *               description: { type: string, maxLength: 10000 }
 *               images:
 *                 type: array
 *                 maxItems: 10
 *                 items: { type: string, format: binary, description: Image file, maximum 5 MB each }
 *     responses:
 *       201: { description: Complaint created with PENDING status }
 *       400: { description: Invalid content or image files }
 *       404: { description: Order not found or not owned }
 *       409: { description: Ineligible handover or duplicate complaint }
 * /api/complaints:
 *   get:
 *     tags: [Complaints]
 *     summary: Admin lists all; Farm Operators list the unassigned, own assigned or responded complaints
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer, minimum: 1, default: 1 } }
 *       - { in: query, name: pageSize, schema: { type: integer, minimum: 1, maximum: 100, default: 20 } }
 *       - { in: query, name: status, schema: { type: string, enum: [PENDING, UNDER_REVIEW, NEED_MORE_INFO, RESOLVING, RESOLVED, REJECTED, CLOSED] } }
 *       - { in: query, name: queue, schema: { type: string, enum: [UNASSIGNED, ASSIGNED, RESPONDED], description: Farm Operator queue filter } }
 *     responses:
 *       200: { description: Paginated complaint summaries; details are loaded from the complaint detail endpoint }
 * /api/complaints/my:
 *   get:
 *     tags: [Complaints]
 *     summary: Customer lists own complaints using page, pageSize and status filters
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Paginated owned complaints }
 * /api/complaints/my/{id}:
 *   get:
 *     tags: [Complaints]
 *     summary: Customer views own complaint details
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer, minimum: 1 } }
 *     responses:
 *       200: { description: Complaint, order, images, assigned staff and ordered replies }
 *       404: { description: Complaint not found or not owned }
 * /api/complaints/{id}:
 *   get:
 *     tags: [Complaints]
 *     summary: Staff or owning customer views complaint details; operators can access only visible queue items
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer, minimum: 1 } }
 *     responses:
 *       200: { description: Complaint details }
 * /api/complaints/{id}/replies:
 *   post:
 *     tags: [Complaints]
 *     summary: Admin, assigned Farm Operator or owning customer replies to an active complaint
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer, minimum: 1 } }
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [message]
 *             properties:
 *               message: { type: string, maxLength: 10000 }
 *               images:
 *                 type: array
 *                 maxItems: 10
 *                 items: { type: string, format: binary, description: Additional customer evidence image }
 *     responses:
 *       201: { description: Reply created }
 *       409: { description: Complaint is final }
 * /api/complaints/{id}/assign:
 *   patch:
 *     tags: [Complaints]
 *     summary: Admin assigns an active Admin or Farm Operator
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer, minimum: 1 } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [assignedTo]
 *             properties:
 *               assignedTo: { type: integer, nullable: true }
 *     responses:
 *       200: { description: Assignment updated }
 *       400: { description: Ineligible assignee }
 *       403: { description: Admin role required }
 * /api/complaints/{id}/status:
 *   patch:
 *     tags: [Complaints]
 *     summary: Admin updates status; the assigned Farm Operator updates active processing states or submits the resolution
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer, minimum: 1 } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               status: { type: string, enum: [PENDING, UNDER_REVIEW, NEED_MORE_INFO, RESOLVING, RESOLVED, REJECTED, CLOSED] }
 *               resolution: { type: string, maxLength: 10000 }
 *     responses:
 *       200: { description: Complaint updated }
 *       400: { description: Invalid status or missing resolution }
 */
router.use(authenticate);
router.get('/my', authorizeRoles(3), controller.my);
router.get('/my/:complaintId', authorizeRoles(3), controller.detail);
router.get('/', authorizeRoles(1, 2), controller.list);
router.get('/:complaintId', authorizeRoles(1, 2, 3), controller.detail);
router.post('/:complaintId/replies', authorizeRoles(1, 2, 3), upload.array('images', 10), controller.reply);
router.patch('/:complaintId', authorizeRoles(1, 2), controller.update);
router.patch('/:complaintId/assign', authorizeRoles(1), controller.assign);
router.patch('/:complaintId/status', authorizeRoles(1, 2), controller.status);

module.exports = router;
