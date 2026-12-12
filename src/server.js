require('dotenv').config();
process.env.TZ = 'Asia/Ho_Chi_Minh';

const http = require('node:http');
const app = require('./app');
const env = require('./config/env');
const { getConfig: getGhnConfig } = require('./services/ghnClient.service');
const { getFarmConfig, resolveFarmPickup } = require('./services/deliveryAddress.service');
const { initializeSocketServer } = require('./socket');
const paymentRealtime = require('./services/paymentRealtime.service');
const iotMqtt = require('./services/iotMqtt.service');
const paymentModel = require('./models/payment.model');
const pool = require('./config/db');
const autoMisting = require('./services/autoMisting.worker');
const deviceIncidents = require('./services/deviceIncident.worker');
const automaticCapture = require('./services/automaticCapture.worker');
const emailOutbox = require('./services/emailOutbox.worker');
const environmentHistory = require('../jobs/environmentHistory.job');
const baseUrl = process.env.SERVER_URL || `http://localhost:${env.port}`;

if ([env.ghnToken, env.ghnShopId, env.ghnWebhookSecret].some(Boolean)) {
  try {
    const config = getGhnConfig();
    getFarmConfig();
    resolveFarmPickup(config).catch((error) => console.warn(error.message));
  } catch (error) {
    console.warn(error.message);
  }
}

const payosPaymentExpiryInterval = setInterval(() => {
  paymentModel.expireStalePayosPayments()
    .then(({ statusChanges }) => {
      for (const change of statusChanges) {
        paymentRealtime.publishOrderPaymentStatus(
          change.user_id,
          change.order_id,
          change.status,
          change.payment_status,
        );
      }
    })
    .catch((error) => console.error('Không thể xử lý thanh toán PayOS hết hạn:', error));
}, 60_000);
payosPaymentExpiryInterval.unref();

const server = http.createServer(app);
const io = initializeSocketServer(server);
// Initialize Socket.IO before MQTT can receive a persisted message to broadcast.
iotMqtt.start();
autoMisting.start();
deviceIncidents.start();
automaticCapture.start();
emailOutbox.start();
environmentHistory.start();
server.listen(env.port, () => {
  console.log(`
=================================
Máy chủ đang chạy trên cổng ${env.port}
Địa chỉ gốc: ${baseUrl}
Swagger: ${baseUrl}/api-docs
Kiểm tra hoạt động: ${baseUrl}/health
=================================
  `);
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Đã nhận tín hiệu ${signal}. Đang đóng máy chủ...`);
  clearInterval(payosPaymentExpiryInterval);
  const deadline = setTimeout(() => process.exit(1), 10000);
  deadline.unref();
  try {
    await autoMisting.stop();
    await deviceIncidents.stop();
    await automaticCapture.stop();
    await emailOutbox.stop();
    await environmentHistory.stop();
    await Promise.all([
      new Promise((resolve) => io.close(resolve)),
      iotMqtt.stop(),
    ]);
    await pool.end();
    clearTimeout(deadline);
    process.exitCode = 0;
  } catch {
    console.error('Không thể tắt máy chủ');
    process.exit(1);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
