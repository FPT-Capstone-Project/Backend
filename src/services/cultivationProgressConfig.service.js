const cultivationProgressConfigModel = require('../models/cultivationProgressConfig.model');
const mushroomTypeModel = require('../models/mushroomType.model');
const AppError = require('../utils/app-error');
const { SUPPORTED_CULTIVATION_STAGES } = require('../utils/cultivation-progress-percent');

function parseId(value, fieldName) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new AppError(`${fieldName} must be a positive integer`, 400);
  }
  return parsed;
}

function parseProgressPercent(value) {
  if (value === null || (typeof value === 'string' && value.trim() === '')) {
    throw new AppError('progressPercent must be an integer between 0 and 100', 400);
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100) {
    throw new AppError('progressPercent must be an integer between 0 and 100', 400);
  }
  return parsed;
}

function parseStageCode(value) {
  if (typeof value !== 'string') {
    throw new AppError('stageCode must be a valid cultivation stage', 400);
  }
  const stageCode = value.trim().toUpperCase();
  if (!SUPPORTED_CULTIVATION_STAGES.includes(stageCode)) {
    throw new AppError('stageCode must be a valid cultivation stage', 400);
  }
  return stageCode;
}

function parseIsActive(value) {
  if (typeof value !== 'boolean') {
    throw new AppError('isActive must be a boolean', 400);
  }
  return value;
}

function readField(payload, camelName, snakeName) {
  return payload[camelName] !== undefined ? payload[camelName] : payload[snakeName];
}

function assertPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AppError('Request body must be an object', 400);
  }
  const allowed = new Set([
    'mushroomTypeId', 'mushroom_type_id',
    'stageCode', 'stage_code',
    'progressPercent', 'progress_percent',
    'isActive', 'is_active',
  ]);
  if (Object.keys(payload).some((key) => !allowed.has(key))) {
    throw new AppError('Request contains unsupported fields', 400);
  }
}

async function ensureMushroomTypeExists(mushroomTypeId) {
  const mushroomType = await mushroomTypeModel.findById(mushroomTypeId);
  if (!mushroomType) throw new AppError('Mushroom type not found', 404);
}

function throwDatabaseError(error) {
  if (error.code === '23505') {
    throw new AppError('A progress config already exists for this mushroom type and stage', 409);
  }
  if (error.code === '23503') {
    throw new AppError('Mushroom type not found', 404);
  }
  throw error;
}

async function list(filters = {}) {
  const parsedFilters = {};
  if (filters.mushroomTypeId !== undefined && String(filters.mushroomTypeId).trim() !== '') {
    parsedFilters.mushroomTypeId = parseId(filters.mushroomTypeId, 'mushroomTypeId');
  }
  if (filters.stageCode !== undefined && String(filters.stageCode).trim() !== '') {
    parsedFilters.stageCode = parseStageCode(filters.stageCode);
  }
  if (filters.isActive !== undefined && String(filters.isActive).trim() !== '') {
    if (!['true', 'false'].includes(String(filters.isActive).toLowerCase())) {
      throw new AppError('isActive must be true or false', 400);
    }
    parsedFilters.isActive = String(filters.isActive).toLowerCase() === 'true';
  }
  return cultivationProgressConfigModel.findAll(parsedFilters);
}

async function getById(value) {
  const id = parseId(value, 'configId');
  const config = await cultivationProgressConfigModel.findById(id);
  if (!config) throw new AppError('Cultivation progress config not found', 404);
  return config;
}

async function create(payload = {}) {
  assertPayload(payload);
  const mushroomTypeId = parseId(
    readField(payload, 'mushroomTypeId', 'mushroom_type_id'),
    'mushroomTypeId',
  );
  const stageCode = parseStageCode(readField(payload, 'stageCode', 'stage_code'));
  const progressValue = readField(payload, 'progressPercent', 'progress_percent');
  const activeValue = readField(payload, 'isActive', 'is_active');
  const data = {
    mushroomTypeId,
    stageCode,
    progressPercent: progressValue === undefined ? 0 : parseProgressPercent(progressValue),
    isActive: activeValue === undefined ? true : parseIsActive(activeValue),
  };

  await ensureMushroomTypeExists(mushroomTypeId);
  try {
    return await cultivationProgressConfigModel.create(data);
  } catch (error) {
    throwDatabaseError(error);
  }
}

async function update(value, payload = {}) {
  assertPayload(payload);
  if (Object.keys(payload).length === 0) {
    throw new AppError('No update data provided', 400);
  }
  const id = parseId(value, 'configId');
  const existing = await cultivationProgressConfigModel.findById(id);
  if (!existing) throw new AppError('Cultivation progress config not found', 404);

  const data = {};
  const mushroomTypeValue = readField(payload, 'mushroomTypeId', 'mushroom_type_id');
  const stageValue = readField(payload, 'stageCode', 'stage_code');
  const progressValue = readField(payload, 'progressPercent', 'progress_percent');
  const activeValue = readField(payload, 'isActive', 'is_active');

  if (mushroomTypeValue !== undefined) {
    data.mushroomTypeId = parseId(mushroomTypeValue, 'mushroomTypeId');
    await ensureMushroomTypeExists(data.mushroomTypeId);
  }
  if (stageValue !== undefined) data.stageCode = parseStageCode(stageValue);
  if (progressValue !== undefined) data.progressPercent = parseProgressPercent(progressValue);
  if (activeValue !== undefined) data.isActive = parseIsActive(activeValue);
  if (Object.keys(data).length === 0) {
    throw new AppError('No valid fields provided for update', 400);
  }

  try {
    const updated = await cultivationProgressConfigModel.updateById(id, data);
    if (!updated) throw new AppError('Cultivation progress config not found', 404);
    return updated;
  } catch (error) {
    throwDatabaseError(error);
  }
}

async function remove(value) {
  const id = parseId(value, 'configId');
  const deleted = await cultivationProgressConfigModel.removeById(id);
  if (!deleted) throw new AppError('Cultivation progress config not found', 404);
  return deleted;
}

module.exports = { list, getById, create, update, remove };
