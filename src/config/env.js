const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const nodeEnv = process.env.NODE_ENV || 'development';
const defaultCorsOrigins = nodeEnv === 'development' ? '*' : '';

const env = {
  nodeEnv,
  port: Number(process.env.PORT || 3000),
  corsOrigins: (process.env.CORS_ORIGINS || defaultCorsOrigins)
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  databaseUrl: process.env.DATABASE_URL,
  dbHost: process.env.DB_HOST || 'localhost',
  dbPort: Number(process.env.DB_PORT || 5432),
  dbName: process.env.DB_NAME || 'capstone',
  dbUser: process.env.DB_USER || 'postgres',
  dbPassword: process.env.DB_PASSWORD || '',
  jwtSecret: process.env.JWT_SECRET || 'change-this-development-secret',
  accessTokenExpiresIn: process.env.ACCESS_TOKEN_EXPIRES_IN || process.env.JWT_EXPIRES_IN || '15m',
  refreshTokenExpiresInDays: Number(process.env.REFRESH_TOKEN_EXPIRES_DAYS || 30),

  cloudinaryCloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
  cloudinaryApiKey: process.env.CLOUDINARY_API_KEY || '',
  cloudinaryApiSecret: process.env.CLOUDINARY_API_SECRET || '',
  imouAppId: process.env.IMOU_APP_ID || '',
  imouAppSecret: process.env.IMOU_APP_SECRET || '',
  imouRegion: process.env.IMOU_REGION || '',
  autoCaptureInspectedByUserId: process.env.AUTO_CAPTURE_INSPECTED_BY_USER_ID || '',

  smtpHost: process.env.SMTP_HOST || '',
  smtpPort: Number(process.env.SMTP_PORT || 587),
  smtpUser: process.env.SMTP_USER || '',
  smtpPassword: process.env.SMTP_PASSWORD || '',
  smtpFrom: process.env.SMTP_FROM || '',
  otpExpiryMinutes: Number(process.env.OTP_EXPIRY_MINUTES || 10),
  otpMaxAttempts: Number(process.env.OTP_MAX_ATTEMPTS || 5),
  otpResendCooldownSeconds: Number(process.env.OTP_RESEND_COOLDOWN_SECONDS || 60),

  payosClientId: process.env.PAYOS_CLIENT_ID || '',
  payosApiKey: process.env.PAYOS_API_KEY || '',
  payosChecksumKey: process.env.PAYOS_CHECKSUM_KEY || '',
  payosReturnUrl: process.env.PAYOS_RETURN_URL || '',
  payosCancelUrl: process.env.PAYOS_CANCEL_URL || '',
  payosPaymentExpireMinutes: Number(process.env.PAYOS_PAYMENT_EXPIRE_MINUTES || 15),
  cultivationReservationHoldMinutes: Number(
    process.env.CULTIVATION_RESERVATION_HOLD_MINUTES || process.env.PAYOS_PAYMENT_EXPIRE_MINUTES || 15,
  ),
  payosWebhookUrl: process.env.PAYOS_WEBHOOK_URL || '',

  ghnBaseUrl: (process.env.GHN_BASE_URL || '').trim(),
  ghnToken: (process.env.GHN_TOKEN || '').trim(),
  ghnShopId: (process.env.GHN_SHOP_ID || '').trim(),
  ghnWebhookSecret: (process.env.GHN_WEBHOOK_SECRET || '').trim(),
  ghnFrom: {
    name: process.env.GHN_FROM_NAME || '',
    phone: process.env.GHN_FROM_PHONE || '',
    addressLine: process.env.GHN_FROM_ADDRESS_LINE || '',
    provinceId: Number(process.env.GHN_FROM_PROVINCE_ID_V2),
    provinceName: process.env.GHN_FROM_PROVINCE_NAME || '',
    wardId: Number(process.env.GHN_FROM_WARD_ID_V2),
    wardName: process.env.GHN_FROM_WARD_NAME || '',
    isNewAddress: process.env.GHN_IS_NEW_FROM_ADDRESS === 'true',
  },
};

if (env.nodeEnv === 'production' && env.jwtSecret === 'change-this-development-secret') {
  throw new Error('Phải cấu hình JWT_SECRET khi chạy trong môi trường triển khai thực tế');
}

module.exports = env;
