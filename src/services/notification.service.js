const notificationModel = require('../models/notification.model');
const notificationRealtime = require('./notificationRealtime.service');
const AppError = require('../utils/app-error');
const { parsePagination } = require('../utils/pagination');

const NOTIFICATION_TYPES = ['OPERATOR_MESSAGE', 'MUSHROOM_DISEASE', 'DEVICE_ISSUE'];
const NOTIFIABLE_SESSION_STATUSES = [
  'PENDING',
  'SPAWN_RESTING',
  'MYCELIAL_DEVELOPMENT',
  'THERMAL_SHOCK',
  'READY_FOR_CULTIVATION',
  'CULTIVATING',
  'HARVEST_READY',
  'HARVESTING',
];

function parseId(value, fieldName) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new AppError(`${fieldName} must be a positive integer`, 400);
  }
  return id;
}

function normalizeMessage(value) {
  const message = typeof value === 'string' ? value.trim() : '';
  if (!message) throw new AppError('message is required', 400);
  if (message.length > 1000) throw new AppError('message must be at most 1000 characters', 400);
  return message;
}

function normalizeTitle(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title || title.length > 100) {
    throw new AppError('title must be between 1 and 100 characters', 400);
  }
  return title;
}

function normalizeType(value) {
  if (value === undefined) return 'OPERATOR_MESSAGE';
  const type = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!NOTIFICATION_TYPES.includes(type)) {
    throw new AppError(`type must be one of: ${NOTIFICATION_TYPES.join(', ')}`, 400);
  }
  return type;
}

function parseIsRead(value) {
  if (value === undefined) return undefined;
  if (value === 'true' || value === true) return true;
  if (value === 'false' || value === false) return false;
  throw new AppError('isRead must be true or false', 400);
}

async function sendCultivationSessionNotification(sessionId, payload = {}, createdBy) {
  const body = payload && typeof payload === 'object' ? payload : {};
  const id = parseId(sessionId, 'sessionId');
  const message = normalizeMessage(body.message);
  const title = normalizeTitle(body.title);
  const type = normalizeType(body.type);
  const operatorId = parseId(createdBy, 'createdBy');
  const recipient = await notificationModel.findSessionRecipient(id);
  if (!recipient) throw new AppError('Cultivation session not found', 404);
  if (!recipient.user_id || Number(recipient.role_id) !== 3) {
    throw new AppError('Customer recipient not found', 404);
  }
  if (!NOTIFIABLE_SESSION_STATUSES.includes(recipient.status)) {
    throw new AppError('Cannot send notifications for a completed or cancelled session', 409);
  }
  if (recipient.user_status !== 'ACTIVE') {
    throw new AppError('Recipient account is not active', 409);
  }

  const notification = await notificationModel.createForSession({
    sessionId: id,
    userId: recipient.user_id,
    message,
    title,
    type,
    createdBy: operatorId,
  });
  notificationRealtime.publishNewNotification(recipient.user_id, notification.notification_id);
  return notification;
}

async function sendOrderNotification(orderId, payload = {}, createdBy) {
  const body = payload && typeof payload === 'object' ? payload : {};
  const id = parseId(orderId, 'orderId');
  const message = body.message === undefined
    ? 'Farm Operator muốn cập nhật tình trạng đơn hàng của bạn.'
    : normalizeMessage(body.message);
  const title = body.title === undefined
    ? 'Thông báo về đơn hàng'
    : normalizeTitle(body.title);
  const type = normalizeType(body.type);
  const operatorId = parseId(createdBy, 'createdBy');
  const recipient = await notificationModel.findOrderRecipient(id);
  if (!recipient) throw new AppError('Order not found', 404);
  if (!recipient.user_id || Number(recipient.role_id) !== 3) {
    throw new AppError('Customer recipient not found', 404);
  }
  if (recipient.user_status !== 'ACTIVE') {
    throw new AppError('Recipient account is not active', 409);
  }

  const notification = await notificationModel.createForOrder({
    orderId: id,
    userId: recipient.user_id,
    message,
    title,
    type,
    createdBy: operatorId,
  });
  notificationRealtime.publishNewNotification(recipient.user_id, notification.notification_id);
  return notification;
}

// Older consultation notifications stored the English templates in the database.
const legacyConsultationText = new Map([
  ['Treatment update submitted', ['Trang trại đã gửi kết quả xử lý',
    /^Farm operator submitted a treatment update for issue (\d+)\.$/, 'Trang trại đã gửi kết quả xử lý sự cố #$1 để chuyên gia đánh giá.']],
  ['Treatment approved', ['Chuyên gia đã duyệt kết quả xử lý',
    /^Expert approved the treatment update; issue (\d+) remains under monitoring\.$/, 'Chuyên gia đã duyệt kết quả xử lý. Trang trại tiếp tục theo dõi sự cố #$1.']],
  ['More treatment required', ['Chuyên gia yêu cầu xử lý bổ sung',
    /^Expert requested additional treatment for issue (\d+)\.$/, 'Chuyên gia yêu cầu trang trại tiếp tục xử lý sự cố #$1.']],
  ['Issue resolved', ['Sự cố đã được giải quyết',
    /^Expert confirmed issue (\d+) is resolved\.$/, 'Chuyên gia đã xác nhận sự cố #$1 đã được giải quyết.']],
  ['New mushroom diagnosis request', ['Yêu cầu chẩn đoán mới',
    /^New expert consultation requested for issue (\d+)\.$/, 'Trang trại đã gửi yêu cầu tư vấn cho sự cố #$1.']],
  ['New consultation message', ['Tin nhắn tư vấn mới', /^New photo attached$/, 'Đã gửi ảnh mới.']],
  ['Expert accepted consultation', ['Chuyên gia đã tiếp nhận yêu cầu tư vấn']],
  ['More information requested', ['Chuyên gia cần thêm thông tin']],
  ['Expert diagnosis available', ['Chuyên gia đã gửi chẩn đoán',
    /^Expert provided a diagnosis and treatment plan for issue "([\s\S]*)"\.$/, 'Chuyên gia đã gửi chẩn đoán và hướng xử lý cho sự cố “$1”.']],
]);

function localizeConsultationNotification(notification) {
  if (notification.notification_type !== 'MUSHROOM_DISEASE' ||
      !['EXPERT_CONSULTATION', 'CULTIVATION_ISSUE'].includes(notification.reference_type)) return notification;
  const template = legacyConsultationText.get(notification.title);
  if (!template) return notification;
  const [title, pattern, translation] = template;
  let message = notification.message;
  if (message && pattern) message = message.replace(pattern, translation);
  if (message && notification.title === 'Issue resolved') {
    message = message.replace(/^Expert closed consultation (\d+) and resolved issue (\d+)\.$/,
      'Chuyên gia đã kết thúc tư vấn #$1 và xác nhận sự cố #$2 đã được giải quyết.');
  }
  return { ...notification, title, message };
}

async function getNotifications(userId, query = {}) {
  const pagination = parsePagination(query);
  const result = await notificationModel.findAllByUserId({
    userId: parseId(userId, 'userId'),
    isRead: parseIsRead(query.isRead),
    limit: pagination.limit,
    offset: pagination.offset,
  });
  const incidentIds = result.notifications.filter(n => n.reference_type === 'DEVICE_INCIDENT')
    .map(n => n.reference_id);
  if (incidentIds.length) {
    const incidents = await require('../models/deviceIncident.model').details(Number(userId), incidentIds);
    const byId = new Map(incidents.map(i => [Number(i.incident_id), i]));
    result.notifications = result.notifications.map(n => n.reference_type === 'DEVICE_INCIDENT'
      ? { ...n, device_incident: byId.get(Number(n.reference_id)) || null } : n);
  }
  return {
    notifications: result.notifications.map(localizeConsultationNotification),
    pagination: {
      page: pagination.page,
      pageSize: pagination.pageSize,
      total: result.total,
      totalPages: Math.ceil(result.total / pagination.pageSize),
    },
    unreadCount: result.unreadCount,
  };
}

async function markNotificationAsRead(userId, notificationId) {
  const notification = await notificationModel.markAsReadById(
    parseId(userId, 'userId'),
    parseId(notificationId, 'notificationId'),
  );
  if (!notification) throw new AppError('Notification not found', 404);
  return localizeConsultationNotification(notification);
}

async function markAllNotificationsAsRead(userId) {
  const updated = await notificationModel.markAllAsReadByUserId(parseId(userId, 'userId'));
  return { updated };
}

async function confirmDeviceRepair(userId, notificationId, payload = {}) {
  const note = payload?.repairNote;
  if (note !== undefined && (typeof note !== 'string' || note.trim().length > 1000)) {
    throw new AppError('repairNote must be a string of at most 1000 characters', 400);
  }
  return require('../models/deviceIncident.model').resolve(
    parseId(userId, 'userId'), parseId(notificationId, 'notificationId'), note?.trim() || null,
  );
}

module.exports = {
  confirmDeviceRepair,
  sendOrderNotification,
  sendCultivationSessionNotification,
  getNotifications,
  markNotificationAsRead,
  markAllNotificationsAsRead,
};
