const express = require('express');
const { authenticate, authorizeRoles } = require('../middlewares/auth.middleware');
const ghn = require('../services/ghnClient.service');
const { isAddressId } = require('../services/deliveryAddress.service');
const AppError = require('../utils/app-error');

const router = express.Router();
router.use('/master-data', authenticate, authorizeRoles(1, 2, 3));

/**
 * @openapi
 * /api/ghn/master-data/provinces:
 *   get:
 *     tags: [Shipments]
 *     summary: List active provinces from the GHN two-level catalogue
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: GHN province IDs and canonical names
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/GhnCatalogue' }
 *       401: { description: Authentication required }
 *       503: { description: GHN catalogue unavailable }
 */
router.get('/master-data/provinces', async (req, res) => {
  res.json({ data: await ghn.listProvinces(ghn.getConfig()) });
});

/**
 * @openapi
 * /api/ghn/master-data/provinces/{provinceId}/wards:
 *   get:
 *     tags: [Shipments]
 *     summary: List active GHN wards belonging to a province
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: provinceId
 *         required: true
 *         schema: { type: integer, minimum: 1 }
 *     responses:
 *       200:
 *         description: GHN ward IDs and canonical names
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/GhnCatalogue' }
 *       400: { description: Invalid province ID }
 *       401: { description: Authentication required }
 *       422: { description: Province does not exist or is inactive }
 *       503: { description: GHN catalogue unavailable }
 */
router.get('/master-data/provinces/:provinceId/wards', async (req, res) => {
  const provinceId = Number(req.params.provinceId);
  if (!/^\d+$/.test(req.params.provinceId) || !isAddressId(provinceId)) {
    throw new AppError('provinceId must be a positive integer', 400);
  }
  res.json({ data: await ghn.listWards(ghn.getConfig(), provinceId) });
});

module.exports = router;
