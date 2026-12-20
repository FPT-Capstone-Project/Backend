const express = require('express');
const controller = require('../controllers/knowledgeBase.controller');
const { authenticate } = require('../middlewares/auth.middleware');

const router = express.Router();

/**
 * @openapi
 * /api/knowledge-base:
 *   post:
 *     tags: [Disease Management]
 *     summary: Create a knowledge-base entry
 *     description: Expert or Admin creates an entry that is automatically approved.
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [issueType, problemTitle, solution]
 *             properties:
 *               issueType: { type: string, maxLength: 100 }
 *               problemTitle: { type: string, maxLength: 255 }
 *               problemDescription: { type: string }
 *               keywords: { type: array, items: { type: string } }
 *               diagnosis: { type: string }
 *               solution: { type: string }
 *               severity: { type: string, enum: [LOW, MEDIUM, HIGH] }
 *     responses:
 *       201:
 *         description: Knowledge created successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message: { type: string }
 *                 data: { type: object }
 *       400: { description: Invalid knowledge payload }
 *       401: { description: Missing or invalid bearer token }
 *       403: { description: Expert or Admin role required }
 *   get:
 *     tags: [Disease Management]
 *     summary: List knowledge-base entries
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: issueType, schema: { type: string } }
 *       - { in: query, name: approvalStatus, schema: { type: string, enum: [PENDING_REVIEW, APPROVED, REJECTED] } }
 *       - { in: query, name: isActive, schema: { type: boolean } }
 *       - { in: query, name: query, schema: { type: string } }
 *       - { in: query, name: page, schema: { type: integer, minimum: 1 } }
 *       - { in: query, name: pageSize, schema: { type: integer, minimum: 1, maximum: 100 } }
 *     responses:
 *       200:
 *         description: Paginated knowledge list
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data: { type: array, items: { type: object } }
 *                 pagination: { type: object }
 *       400: { description: Invalid filter or pagination }
 *       401: { description: Missing or invalid bearer token }
 *       403: { description: Expert or Admin role required }
 * /api/knowledge-base/search:
 *   post:
 *     tags: [Disease Management]
 *     summary: Search knowledge-base entries
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               query: { type: string }
 *               issueType: { type: string }
 *               approvalStatus: { type: string, enum: [PENDING_REVIEW, APPROVED, REJECTED] }
 *               isActive: { type: boolean }
 *               limit: { type: integer, minimum: 1, maximum: 100, default: 20 }
 *     responses:
 *       200:
 *         description: Matching text-search results
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data: { type: array, items: { type: object } }
 *       400: { description: Invalid search payload }
 *       401: { description: Missing or invalid bearer token }
 *       403: { description: Expert or Admin role required }
 * /api/knowledge-base/match:
 *   post:
 *     tags: [Disease Management]
 *     summary: Find knowledge solutions by a problem description
 *     description: Accepts a problem sentence directly without requiring an existing Issue. Returns approved active knowledge with match_score and solution.
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [problemText]
 *             properties:
 *               problemText: { type: string, maxLength: 5000, description: Problem sentence or question to match }
 *               issueType: { type: string, maxLength: 100 }
 *               problemTitle: { type: string, maxLength: 255 }
 *               problemDescription: { type: string, maxLength: 5000 }
 *               limit: { type: integer, minimum: 1, maximum: 10, default: 10 }
 *     responses:
 *       200:
 *         description: Ranked approved active knowledge matches
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       knowledge_id: { type: integer }
 *                       issue_type: { type: string }
 *                       problem_title: { type: string }
 *                       solution: { type: string }
 *                       match_score: { type: number, minimum: 0.45, maximum: 1 }
 *       400: { description: Invalid problem payload }
 *       401: { description: Missing or invalid bearer token }
 *       403: { description: Expert or Admin role required }
 * /api/knowledge-base/{id}:
 *   get:
 *     tags: [Disease Management]
 *     summary: Get knowledge-base entry details
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Knowledge details
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data: { type: object }
 *       401: { description: Missing or invalid bearer token }
 *       403: { description: Expert or Admin role required }
 *       404: { description: Knowledge not found }
 *   put:
 *     tags: [Disease Management]
 *     summary: Update a knowledge-base entry
 *     description: Updating an entry automatically approves it.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Knowledge updated successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message: { type: string }
 *                 data: { type: object }
 *       400: { description: Invalid update payload }
 *       401: { description: Missing or invalid bearer token }
 *       403: { description: Expert or Admin role required }
 *       404: { description: Knowledge not found }
 * /api/knowledge-base/{id}/approve:
 *   patch:
 *     tags: [Disease Management]
 *     summary: Approve a knowledge-base entry
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Knowledge approved successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message: { type: string }
 *                 data: { type: object }
 *       401: { description: Missing or invalid bearer token }
 *       403: { description: Admin role required }
 *       404: { description: Knowledge not found }
 * /api/knowledge-base/{id}/deactivate:
 *   patch:
 *     tags: [Disease Management]
 *     summary: Deactivate a knowledge-base entry
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Knowledge deactivated successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message: { type: string }
 *                 data: { type: object }
 *       401: { description: Missing or invalid bearer token }
 *       403: { description: Admin role required }
 *       404: { description: Knowledge not found }
 * /api/knowledge-base/{id}/inactive:
 *   patch:
 *     tags: [Disease Management]
 *     summary: Inactivate a knowledge-base entry
 *     description: Alias for PATCH /api/knowledge-base/{id}/deactivate. Sets is_active to false.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Knowledge inactivated successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message: { type: string }
 *                 data: { type: object }
 *       401: { description: Missing or invalid bearer token }
 *       403: { description: Admin role required }
 *       404: { description: Knowledge not found }
 */

router.post('/', authenticate, controller.create);
router.get('/', authenticate, controller.list);
router.post('/search', authenticate, controller.search);
router.post('/match', authenticate, controller.matchProblem);
router.get('/:id', authenticate, controller.getById);
router.put('/:id', authenticate, controller.update);
router.patch('/:id/approve', authenticate, controller.approve);
router.patch('/:id/deactivate', authenticate, controller.deactivate);
router.patch('/:id/inactive', authenticate, controller.deactivate);

module.exports = router;
