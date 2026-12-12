const express = require('express');
const authController = require('../controllers/auth.controller');
const userController = require('../controllers/user.controller');
const { authenticate, authorizeRoles } = require('../middlewares/auth.middleware');

const router = express.Router();
const adminOnly = [authenticate, authorizeRoles(1)];

/**
 * @openapi
 * /api/users/me:
 *   get:
 *     tags: [Users]
 *     summary: Get the current authenticated user
 *     description: Returns the saved province and ward IDs, canonical names and full delivery address in delivery_address_details. Older profiles may have a null structured address.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Current user
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 user:
 *                   $ref: '#/components/schemas/User'
 *       401:
 *         description: Missing or invalid JWT token
 */
router.get('/me', authenticate, authController.me);

/**
 * @openapi
 * /api/users/me:
 *   patch:
 *     tags: [Users]
 *     summary: Update the current authenticated user's profile
 *     description: Select a province and ward from the GHN catalogue and send the IDs and street address. The backend fills in the canonical names.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/UpdateUserProfileRequest'
 *     responses:
 *       200:
 *         description: Profile updated successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                 data:
 *                   $ref: '#/components/schemas/User'
 *       400:
 *         description: Empty profile, unsupported fields, or invalid field values
 *       401:
 *         description: Missing or invalid JWT token
 *       404:
 *         description: User not found
 *       422:
 *         description: Province or ward is inactive or the ward belongs to another province
 */
router.patch('/me', authenticate, userController.updateProfile);

/**
 * @openapi
 * /api/users:
 *   get:
 *     tags: [Users]
 *     summary: List users with their roles
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: roleId
 *         description: Filter users by role ID
 *         schema:
 *           type: integer
 *           minimum: 1
 *     responses:
 *       200:
 *         description: User list with role information
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/UserWithRole'
 *       400:
 *         description: Invalid role ID
 *       401:
 *         description: Missing or invalid JWT token
 *       403:
 *         description: Admin role is required
 */
router.get('/', adminOnly, userController.list);

/**
 * @openapi
 * /api/users:
 *   post:
 *     tags: [Users]
 *     summary: Create a user account and assign a role
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/CreateManagedUserRequest'
 *     responses:
 *       201:
 *         description: User created successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   $ref: '#/components/schemas/UserAccountDetail'
 *       400:
 *         description: Invalid input or role does not exist
 *       401:
 *         description: Missing or invalid JWT token
 *       403:
 *         description: Admin role is required
 *       409:
 *         description: Email is already registered
 */
router.post('/', adminOnly, userController.create);

/**
 * @openapi
 * /api/users/{userId}:
 *   get:
 *     tags: [Users]
 *     summary: Get an account with role, order count, and cultivation session count
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema:
 *           type: integer
 *           minimum: 1
 *     responses:
 *       200:
 *         description: User account detail
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   $ref: '#/components/schemas/UserAccountDetail'
 *       400:
 *         description: Invalid user ID
 *       401:
 *         description: Missing or invalid JWT token
 *       403:
 *         description: Admin role is required
 *       404:
 *         description: User not found
 */
router.get('/:userId', adminOnly, userController.getById);

/**
 * @openapi
 * /api/users/{userId}/status:
 *   patch:
 *     tags: [Users]
 *     summary: Update a user account status
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema:
 *           type: integer
 *           minimum: 1
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/UpdateUserStatusRequest'
 *     responses:
 *       200:
 *         description: User status updated successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   $ref: '#/components/schemas/User'
 *       400:
 *         description: Invalid user ID or status
 *       401:
 *         description: Missing or invalid JWT token
 *       403:
 *         description: Admin role is required
 *       404:
 *         description: User not found
 */
router.patch('/:userId/status', adminOnly, userController.updateStatus);

/**
 * @openapi
 * /api/users/{userId}/role:
 *   patch:
 *     tags: [Users]
 *     summary: Update a user account role
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema:
 *           type: integer
 *           minimum: 1
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/UpdateUserRoleRequest'
 *     responses:
 *       200:
 *         description: User role updated successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                 data:
 *                   $ref: '#/components/schemas/UserAccountDetail'
 *       400:
 *         description: Invalid user ID or role ID, or role does not exist
 *       401:
 *         description: Missing or invalid JWT token
 *       403:
 *         description: Admin role is required
 *       404:
 *         description: User not found
 */
router.patch('/:userId/role', adminOnly, userController.updateRole);

module.exports = router;
