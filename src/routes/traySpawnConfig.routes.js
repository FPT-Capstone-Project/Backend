const express = require('express');
const controller = require('../controllers/traySpawnConfig.controller');
const { authenticate, authorizeRoles } = require('../middlewares/auth.middleware');

const router = express.Router();
const adminOnly = [authenticate, authorizeRoles(1)];

/**
 * @openapi
 * /api/tray-spawn-config:
 *   get:
 *     tags: [Tray Spawn Config]
 *     summary: Get the global spawn count per tray
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Current tray spawn configuration }
 *       401: { description: Missing or invalid JWT token }
 *       403: { description: Admin or Customer role required }
 */
router.get('/', authenticate, authorizeRoles(1, 3), controller.getCurrent);

/**
 * @openapi
 * /api/tray-spawn-config:
 *   put:
 *     tags: [Tray Spawn Config]
 *     summary: Update the global spawn count per tray
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [spawnCountPerTray]
 *             properties:
 *               spawnCountPerTray: { type: integer, minimum: 1 }
 *     responses:
 *       200: { description: Updated tray spawn configuration }
 *       400: { description: spawnCountPerTray must be a positive integer }
 *       401: { description: Missing or invalid JWT token }
 *       403: { description: Admin role required }
 */
router.put('/', ...adminOnly, controller.update);

module.exports = router;
