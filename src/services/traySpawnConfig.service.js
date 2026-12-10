const traySpawnConfigModel = require('../models/traySpawnConfig.model');
const AppError = require('../utils/app-error');

async function getCurrent() {
  const config = await traySpawnConfigModel.findCurrent();
  if (!config) throw new AppError('Tray spawn config not found', 500);
  return config;
}

async function update(payload = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AppError('Request body must be an object', 400);
  }
  const allowedFields = new Set(['spawnCountPerTray', 'spawn_count_per_tray']);
  if (Object.keys(payload).some((key) => !allowedFields.has(key))) {
    throw new AppError('Request contains unsupported fields', 400);
  }
  const value = payload.spawnCountPerTray !== undefined
    ? payload.spawnCountPerTray
    : payload.spawn_count_per_tray;
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new AppError('spawnCountPerTray must be a positive integer', 400);
  }
  const spawnCountPerTray = Number(value);
  if (
    value === undefined
    || value === null
    || (typeof value === 'string' && value.trim() === '')
    || !Number.isSafeInteger(spawnCountPerTray)
    || spawnCountPerTray <= 0
    || spawnCountPerTray > 2147483647
  ) {
    throw new AppError('spawnCountPerTray must be a positive integer', 400);
  }
  const config = await traySpawnConfigModel.updateSpawnCount(spawnCountPerTray);
  if (!config) throw new AppError('Tray spawn config not found', 500);
  return config;
}

module.exports = { getCurrent, update };
