const harvestModel = require('../models/harvest.model');
const cultivationRealtime = require('./cultivationRealtime.service');
const AppError = require('../utils/app-error');
const cloudinary = require('./cloudinary.service');

const HARVEST_STATUSES = ['PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'];

function parseId(value, fieldName) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new AppError(`${fieldName} must be a positive integer`, 400);
  }
  return parsed;
}

function parseWeight(value, fieldName) {
  if (typeof value === 'string' && /^\s*\d+(?:\.\d+)?\s*$/.test(value)) value = Number(value);
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new AppError(`${fieldName} must be a non-negative number`, 400);
  }
  return value;
}

function parseText(value, fieldName, maxLength) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new AppError(`${fieldName} must be a string`, 400);
  const text = value.trim();
  if (text.length > maxLength) {
    throw new AppError(`${fieldName} must be at most ${maxLength} characters`, 400);
  }
  return text || undefined;
}

function parseDate(value, fieldName) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new AppError(`${fieldName} must be a valid YYYY-MM-DD date`, 400);
  }
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1
    || date.getUTCDate() !== day) {
    throw new AppError(`${fieldName} must be a valid YYYY-MM-DD date`, 400);
  }
  return value;
}

function parseOptionalStatus(value) {
  if (value === undefined || String(value).trim() === '') return undefined;
  const status = String(value).trim().toUpperCase();
  if (!HARVEST_STATUSES.includes(status)) {
    throw new AppError(`status must be one of: ${HARVEST_STATUSES.join(', ')}`, 400);
  }
  return status;
}

function imageMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length >= 33 && buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    && buffer.readUInt32BE(8) === 13 && buffer.toString('latin1', 12, 16) === 'IHDR') return 'image/png';
  if (buffer.length >= 20 && buffer.toString('latin1', 0, 4) === 'RIFF'
    && buffer.toString('latin1', 8, 12) === 'WEBP'
    && ['VP8 ', 'VP8L', 'VP8X'].includes(buffer.toString('latin1', 12, 16))
    && buffer.readUInt32LE(4) === buffer.length - 8) return 'image/webp';
  return null;
}

function validateImages(files) {
  if (!Array.isArray(files) || files.length < 1 || files.length > 5) {
    throw new AppError('Upload between 1 and 5 harvest photos in the images field', 400);
  }
  for (const file of files) {
    const mime = imageMime(file?.buffer);
    if (!mime || mime !== file.mimetype) {
      throw new AppError('Harvest images must be valid JPEG, PNG or WebP files', 400);
    }
    if (file.buffer.length > 5 * 1024 * 1024) {
      throw new AppError('Harvest images must be at most 5 MB each', 400);
    }
  }
}

async function cleanupImages(images, sessionId) {
  const outcomes = await Promise.allSettled(images.map(async (image) => {
    await cloudinary.deleteMedia(image.public_id, image.resource_type);
  }));
  outcomes.forEach((outcome, index) => {
    if (outcome.status === 'rejected') {
      console.error('Harvest image cleanup failed', { sessionId, publicId: images[index].public_id });
    }
  });
}

async function createHarvest(payload = {}, harvestedBy, files) {
  const fields = ['sessionId', 'totalWeightKg', 'usableWeightKg', 'rejectedWeightKg', 'notes'];
  if (Object.keys(payload).length !== fields.length || !fields.every((field) => Object.hasOwn(payload, field))) {
    throw new AppError(`Harvest quantity requires exactly: ${fields.join(', ')}`, 400);
  }
  if (typeof payload.notes !== 'string') throw new AppError('notes must be a string', 400);

  if (!['number', 'string'].includes(typeof payload.sessionId)
    || (typeof payload.sessionId === 'string' && !/^\s*\d+\s*$/.test(payload.sessionId))) {
    throw new AppError('sessionId must be a positive integer', 400);
  }
  const sessionId = parseId(payload.sessionId, 'sessionId');
  const actorId = parseId(harvestedBy, 'harvestedBy');
  const data = {
    totalWeightKg: parseWeight(payload.totalWeightKg, 'totalWeightKg'),
    usableWeightKg: parseWeight(payload.usableWeightKg, 'usableWeightKg'),
    rejectedWeightKg: parseWeight(payload.rejectedWeightKg, 'rejectedWeightKg'),
    notes: parseText(payload.notes, 'notes', 2000),
  };
  validateImages(files);
  const images = [];
  let harvest;
  try {
    for (const file of files) {
      const image = await cloudinary.uploadMedia(file, 'harvests', { resourceType: 'image' });
      images.push({
        url: image.mediaUrl,
        public_id: image.publicId,
        resource_type: image.resourceType || 'image',
        uploaded_at: new Date().toISOString(),
      });
    }
    harvest = await harvestModel.create(sessionId, { ...data, images }, actorId);
  } catch (error) {
    if (error.code === 'HARVEST_COMMIT_UNKNOWN') {
      console.error('Harvest commit needs reconciliation', { sessionId, publicIds: images.map((image) => image.public_id) });
    } else {
      await cleanupImages(images, sessionId);
    }
    throw error;
  }
  cultivationRealtime.publishSessionUpdate(sessionId, 'HARVEST_COMPLETED', { status: 'COMPLETED' });
  return harvest;
}

async function getHarvest(harvestId) {
  const harvest = await harvestModel.findById(parseId(harvestId, 'harvestId'));
  if (!harvest) throw new AppError('Harvest not found', 404);
  return harvest;
}

async function listHarvests(query = {}) {
  const fromDate = parseDate(query.fromDate ?? query.from_date, 'fromDate');
  const toDate = parseDate(query.toDate ?? query.to_date, 'toDate');
  if (fromDate && toDate && fromDate > toDate) {
    throw new AppError('fromDate must be on or before toDate', 400);
  }
  return harvestModel.findAllForAdmin({
    status: parseOptionalStatus(query.status),
    mushroomTypeId: query.mushroomTypeId === undefined || String(query.mushroomTypeId).trim() === ''
      ? undefined
      : parseId(query.mushroomTypeId, 'mushroomTypeId'),
    fromDate,
    toDate,
    orderId: query.orderId === undefined || String(query.orderId).trim() === ''
      ? undefined
      : parseId(query.orderId, 'orderId'),
  });
}

async function getOrderHarvestHistory(orderId) {
  const history = await harvestModel.findOrderHistory(parseId(orderId, 'orderId'));
  if (!history) throw new AppError('Order not found', 404);
  return history;
}

module.exports = {
  createHarvest,
  getHarvest,
  listHarvests,
  getOrderHarvestHistory,
};
