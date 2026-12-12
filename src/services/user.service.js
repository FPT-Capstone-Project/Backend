const userModel = require('../models/user.model');
const authService = require('./auth.service');
const AppError = require('../utils/app-error');
const { resolveAddress } = require('./deliveryAddress.service');

const USER_STATUSES = ['ACTIVE', 'INACTIVE', 'BLOCKED'];

function parseId(value, fieldName) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new AppError(`${fieldName} must be a positive integer`, 400);
  }
  return id;
}

function normalizeStatus(value) {
  const status = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!USER_STATUSES.includes(status)) {
    throw new AppError('status must be ACTIVE, INACTIVE, or BLOCKED', 400);
  }
  return status;
}

async function getUsers(query = {}) {
  const roleValue = query.roleId ?? query.role_id;
  const roleId = roleValue === undefined || String(roleValue).trim() === ''
    ? undefined
    : parseId(roleValue, 'roleId');

  return userModel.findAllWithRole({ roleId });
}

async function getUserDetail(userId) {
  const user = await userModel.findDetailById(parseId(userId, 'userId'));
  if (!user) throw new AppError('User not found', 404);
  return user;
}

async function createUser(payload = {}) {
  const roleId = payload.roleId ?? payload.role_id;
  if (roleId === undefined || String(roleId).trim() === '') {
    throw new AppError('roleId is required', 400);
  }

  const { user } = await authService.register({
    ...payload,
    roleId,
    fullName: payload.fullName ?? payload.full_name ?? payload.name,
  });
  return userModel.findDetailById(user.user_id);
}

async function updateUserStatus(userId, payload = {}) {
  const user = await userModel.updateStatusById(
    parseId(userId, 'userId'),
    normalizeStatus(payload.status),
  );
  if (!user) throw new AppError('User not found', 404);
  return user;
}

async function updateUserRole(userId, payload = {}) {
  const parsedUserId = parseId(userId, 'userId');
  const roleId = parseId(payload.roleId ?? payload.role_id, 'roleId');
  if (!await userModel.roleExistsById(roleId)) {
    throw new AppError('Role not found', 400);
  }

  const user = await userModel.updateRoleById(parsedUserId, roleId);
  if (!user) throw new AppError('User not found', 404);
  return getUserDetail(parsedUserId);
}

async function updateProfile(userId, payload = {}) {
  const fields = ['fullName', 'phone', 'address', 'deliveryAddressDetails'];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
      || !Object.keys(payload).length || Object.keys(payload).some((key) => !fields.includes(key))) {
    throw new AppError('Provide at least one of fullName, phone, address or deliveryAddressDetails', 400);
  }

  const profile = {};
  for (const field of Object.keys(payload)) {
    const value = payload[field];
    if (field === 'deliveryAddressDetails') {
      profile[field] = value === null ? null : await resolveAddress(value);
    } else if (field !== 'fullName' && value === null) {
      profile[field] = null;
    } else {
      if (typeof value !== 'string' || (field === 'fullName' && !value.trim())) {
        throw new AppError(`${field} must be ${field === 'fullName' ? 'a non-empty string' : 'a string or null'}`, 400);
      }
      profile[field] = value.trim();
    }
  }

  const user = await userModel.updateProfileById(parseId(userId, 'userId'), profile);
  if (!user) throw new AppError('User not found', 404);
  return user;
}

module.exports = {
  getUsers,
  getUserDetail,
  createUser,
  updateUserStatus,
  updateUserRole,
  updateProfile,
};
