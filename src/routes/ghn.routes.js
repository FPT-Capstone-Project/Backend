const express = require('express');
const { authenticate, authorizeRoles } = require('../middlewares/auth.middleware');
const ghn = require('../services/ghnClient.service');
const {
  isAddressId,
  resolveAddress,
  validateNewAddress,
} = require('../services/deliveryAddress.service');
const AppError = require('../utils/app-error');

const router = express.Router();
router.use('/master-data', authenticate, authorizeRoles(1, 2, 3));

router.post('/address/check', authenticate, authorizeRoles(1, 2, 3), async (req, res) => {
  const { provinceId, wardId, addressLine } = req.body ?? {};
  if (!isAddressId(provinceId) || !isAddressId(wardId)
    || typeof addressLine !== 'string' || !addressLine.trim() || addressLine.length > 850) {
    throw new AppError('provinceId, wardId and addressLine are required', 400, 'GHN_ADDRESS');
  }

  const config = ghn.getConfig();
  const address = await resolveAddress({ provinceId, wardId, addressLine }, config);
  const canonical = await validateNewAddress(config, {
    province_id: address.provinceId,
    province_name: address.provinceName,
    ward_id: address.wardId,
    ward_name: address.wardName,
    address_line: address.addressLine,
    full_address: address.fullAddress,
  });

  res.json({
    data: {
      provinceId: canonical.province_id,
      provinceName: canonical.province_name,
      wardId: canonical.ward_id,
      wardName: canonical.ward_name,
      addressLine: canonical.address_line,
      fullAddress: canonical.full_address,
      streetValidatedByGhn: false,
    },
  });
});

/**
 * @openapi
 * /api/ghn/address/check:
 *   post:
 *     tags: [Shipments]
 *     summary: Validate province/ward and build a canonical GHN two-level address
 *     description: Validates province and ward against the active GHN catalogue and normalizes names/full address. It does not prove that an entered street-level address is mapped by GHN.
 *     security: [{ bearerAuth: [] }]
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
 *       200:
 *         description: Canonical province/ward/address. streetValidatedByGhn is always false because this endpoint only validates the GHN catalogue.
 *         content:
 *           application/json:
 *             example:
 *               data:
 *                 provinceId: 1000001
 *                 provinceName: "Hồ Chí Minh"
 *                 wardId: 1003580
 *                 wardName: "Phường Thủ Đức"
 *                 addressLine: "01 Đ. Võ Văn Ngân"
 *                 fullAddress: "01 Đ. Võ Văn Ngân, Phường Thủ Đức, Hồ Chí Minh"
 *                 streetValidatedByGhn: false
 *       400: { description: Invalid address payload }
 *       401: { description: Authentication required }
 *       422: { description: Province or ward is inactive/invalid }
 */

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
