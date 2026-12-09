const express = require('express');
const controller = require('../controllers/cultivationProgressConfig.controller');
const { authenticate, authorizeRoles } = require('../middlewares/auth.middleware');

const router = express.Router();
const adminOnly = [authenticate, authorizeRoles(1)];

/**
 * @openapi
 * /api/cultivation-progress-configs:
 *   get:
 *     tags: [Cultivation Progress Configs]
 *     summary: List cultivation progress configurations
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: mushroomTypeId
 *         schema: { type: integer }
 *       - in: query
 *         name: stageCode
 *         schema: { type: string }
 *       - in: query
 *         name: isActive
 *         schema: { type: boolean }
 *     responses:
 *       200:
 *         description: Configurations with mushroom names
 *       401:
 *         description: Missing or invalid JWT token
 *       403:
 *         description: Admin role required
 */
router.get('/', ...adminOnly, controller.list);

/**
 * @openapi
 * /api/cultivation-progress-configs/{id}:
 *   get:
 *     tags: [Cultivation Progress Configs]
 *     summary: Get a cultivation progress configuration
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: Configuration detail
 *       404:
 *         description: Configuration not found
 */
router.get('/:id', ...adminOnly, controller.getById);

/**
 * @openapi
 * /api/cultivation-progress-configs:
 *   post:
 *     tags: [Cultivation Progress Configs]
 *     summary: Create a stage configuration for a mushroom type
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [mushroomTypeId, stageCode]
 *             properties:
 *               mushroomTypeId: { type: integer }
 *               stageCode: { type: string }
 *               progressPercent: { type: integer, minimum: 0, maximum: 100, default: 0 }
 *               isActive: { type: boolean, default: true }
 *     responses:
 *       201:
 *         description: Configuration created
 *       400:
 *         description: Invalid configuration data
 *       409:
 *         description: Configuration already exists for that mushroom type and stage
 */
router.post('/', ...adminOnly, controller.create);

/**
 * @openapi
 * /api/cultivation-progress-configs/{id}:
 *   put:
 *     tags: [Cultivation Progress Configs]
 *     summary: Update a cultivation progress configuration
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               mushroomTypeId: { type: integer }
 *               stageCode: { type: string }
 *               progressPercent: { type: integer, minimum: 0, maximum: 100 }
 *               isActive: { type: boolean }
 *     responses:
 *       200:
 *         description: Configuration updated
 *       400:
 *         description: Invalid configuration data
 *       404:
 *         description: Configuration not found
 *       409:
 *         description: Another configuration already uses that mushroom type and stage
 */
router.put('/:id', ...adminOnly, controller.update);

/**
 * @openapi
 * /api/cultivation-progress-configs/{id}:
 *   delete:
 *     tags: [Cultivation Progress Configs]
 *     summary: Delete a cultivation progress configuration
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: Configuration deleted
 *       404:
 *         description: Configuration not found
 */
router.delete('/:id', ...adminOnly, controller.remove);

module.exports = router;
