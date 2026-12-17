const { createHash } = require('node:crypto');
const env = require('../config/env');
const AppError = require('../utils/app-error');
const ghn = require('./ghnClient.service');

function isAddressId(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
}

function normalizePhone(value) {
  const phone = typeof value === 'string' ? value.trim().replace(/[ ().-]/g, '') : '';
  return /^\+?\d{7,15}$/.test(phone) ? phone : null;
}

function isText(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max && !value.includes('\0');
}

async function resolveAddress(input, config) {
  const { provinceId, wardId, addressLine } = input ?? {};
  if (!isAddressId(provinceId) || !isAddressId(wardId) || !isText(addressLine, 850)) {
    throw new AppError('provinceId, wardId and addressLine are required', 400, 'GHN_ADDRESS');
  }
  config ??= ghn.getConfig();
  const province = await ghn.getProvince(config, provinceId);
  const ward = (await ghn.listWards(config, provinceId)).find((row) => row._id === wardId);
  if (!ward) throw new AppError('Ward is not active in the selected GHN province', 422, 'GHN_WARD');
  const fullAddress = [addressLine.trim(), ward.name, province.name].join(', ');
  if (fullAddress.length > 1024) throw new AppError('Full delivery address exceeds 1024 characters', 400, 'GHN_ADDRESS');
  return { provinceId, provinceName: province.name, wardId, wardName: ward.name, addressLine: addressLine.trim(), fullAddress };
}

async function validateNewAddress(config, address) {
  const provinceId = Number(address?.province_id);
  const wardId = Number(address?.ward_id);
  if (!isAddressId(provinceId) || !isAddressId(wardId)) {
    throw new AppError('Invalid GHN address ID', 422, 'GHN_ADDRESS');
  }

  const [provinces, wards] = await Promise.all([
    ghn.listRawProvinces(config),
    ghn.listRawWards(config, provinceId),
  ]);
  const province = provinces.find((item) => item._id === provinceId);
  const ward = wards.find((item) => item._id === wardId);

  if (!province || !ward) {
    throw new AppError('GHN province or ward is inactive or invalid', 422, 'GHN_ADDRESS');
  }
  if (Number.isInteger(ward.parent_id) && ward.parent_id !== provinceId) {
    throw new AppError('GHN ward does not belong to province', 422, 'GHN_ADDRESS');
  }

  const canonicalProvinceName = province.name;
  const canonicalWardName = ward.name;
  if (address.province_name !== canonicalProvinceName || address.ward_name !== canonicalWardName) {
    throw new AppError('Address names do not match the GHN catalogue', 422, 'GHN_ADDRESS');
  }

  return {
    ...address,
    province_id: provinceId,
    province_name: canonicalProvinceName,
    ward_id: wardId,
    ward_name: canonicalWardName,
  };
}

async function resolveDeliverySnapshot(profile, alternate) {
  const recipientName = profile.customer_name?.trim();
  const recipientPhone = normalizePhone(alternate?.recipientPhone ?? profile.customer_phone);
  if (!isText(recipientName, 150) || !recipientPhone) {
    throw new AppError('Delivery requires a customer profile name and a valid recipient phone', 422, 'DELIVERY_RECIPIENT_REQUIRED');
  }
  if (alternate === undefined && !profile.delivery_address_details) {
    throw new AppError('Update your profile with a GHN province, ward and street address before choosing delivery', 422,
      'DELIVERY_PROFILE_ADDRESS_REQUIRED');
  }
  const address = await resolveAddress(alternate ?? profile.delivery_address_details);
  return { recipientName, recipientPhone, ...address, addressSource: alternate === undefined ? 'PROFILE' : 'ALTERNATE' };
}

function getFarmConfig() {
  const farm = env.ghnFrom;
  if (!farm.isNewAddress || !isAddressId(farm.provinceId) || !isAddressId(farm.wardId)
    || !isText(farm.name, 1024) || !normalizePhone(farm.phone) || !isText(farm.addressLine, 850)
    || !isText(farm.provinceName, 150) || !isText(farm.wardName, 150)) {
    throw new AppError('Incomplete or invalid GHN_FROM_* pickup configuration', 503, 'GHN_FROM_CONFIG');
  }
  const fingerprint = createHash('sha256').update(JSON.stringify([
    farm.name, farm.phone, farm.provinceId, farm.wardId, farm.addressLine, farm.provinceName, farm.wardName,
  ])).digest('hex');
  return { farm, fingerprint };
}

function addressFields(address) {
  return {
    province_id: address.provinceId, province_name: address.provinceName,
    ward_id: address.wardId, ward_name: address.wardName,
    address_line: address.addressLine, full_address: address.fullAddress,
  };
}

function normalizeName(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/đ/g, 'd')
    .trim().replace(/^(?:tp\.?|thanh pho)\s+/, '');
}

async function resolveFarmPickup(config) {
  const { farm, fingerprint } = getFarmConfig();
  const address = await resolveAddress(farm, config).catch((error) => {
    if (error.statusCode >= 500) throw error;
    throw new AppError('Configured GHN farm pickup address is invalid', 503, 'GHN_FROM_CONFIG');
  });
  if (normalizeName(farm.provinceName) !== normalizeName(address.provinceName)
    || normalizeName(farm.wardName) !== normalizeName(address.wardName)) {
    throw new AppError('Configured GHN farm province or ward name does not match its ID', 503, 'GHN_FROM_CONFIG');
  }
  return { fingerprint, pickup: { name: farm.name.trim(), phone: normalizePhone(farm.phone), ...addressFields(address) } };
}

module.exports = {
  isAddressId, resolveAddress, resolveDeliverySnapshot, getFarmConfig,
  resolveFarmPickup, validateNewAddress, addressFields,
};
