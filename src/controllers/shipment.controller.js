const shipmentService = require('../services/shipment.service');
const AppError = require('../utils/app-error');

async function create(req, res) {
  const shipment = await shipmentService.createShipment(req.body || {});
  res.status(201).json({ message: 'Shipment created successfully', data: shipment });
}

async function adminList(req, res) {
  const result = await shipmentService.listShipments();
  res.json({ data: result.shipments, total: result.total });
}

async function orderList(req, res) {
  const result = await shipmentService.listShipmentsForOrder(req.params.orderId, req.user);
  res.json({ orderId: result.orderId, data: result.shipments, total: result.total });
}

async function updateStatus(req, res) {
  const shipment = await shipmentService.updateShipmentStatus(
    req.params.id,
    req.body?.status,
    req.body?.deliveredAt ?? req.body?.delivered_at,
    req.user,
  );
  res.json({ message: 'Shipment status updated successfully', data: shipment });
}

async function updateDetails(req, res) {
  const shipment = await shipmentService.updateShipmentDetails(
    req.params.id,
    req.body || {},
  );
  res.json({ message: 'Shipment details updated successfully', data: shipment });
}

async function updateDeliveryAddress(req, res) {
  const shipment = await shipmentService.updateDeliveryAddress(req.params.id, req.body || {}, req.user);
  res.json({ message: 'Shipment delivery address updated successfully', data: shipment });
}

async function updateManualStatus(req, res) {
  try {
    res.json({ data: await shipmentService.updateManualStatus(req.params.id, req.body, req.user) });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('Manual shipment status update failed', 500, 'MANUAL_STATUS_PROCESSING');
  }
}

async function confirmReceived(req, res) {
  const shipment = await shipmentService.confirmReceived(
    req.params.id, req.user, req.body?.deliveryVerified, req.body?.verificationNote,
  );
  const fields = [
    'shipment_id', 'order_id', 'address', 'recipient_name', 'recipient_phone', 'status',
    'harvest_request_id', 'shipped_at', 'delivered_at', 'delivery_result', 'confirmed_by',
    'confirmed_by_role_id', 'confirmed_at',
  ];
  const data = Object.fromEntries(fields.filter((field) => Object.hasOwn(shipment, field))
    .map((field) => [field, shipment[field]]));
  res.json({ message: 'Shipment receipt confirmed successfully', data });
}

async function quoteGhn(req, res) {
  res.json({ data: await shipmentService.quoteGhnShipment(req.params.id, req.body) });
}

async function approveGhn(req, res) {
  res.json({ data: await shipmentService.approveGhnQuote(req.params.id, req.body, req.user) });
}

async function createGhn(req, res) {
  const { status, data } = await shipmentService.createGhnOrder(req.params.id, req.body, req.user);
  res.status(status).json({ data });
}

async function syncGhnStatus(req, res) {
  res.json({ data: await shipmentService.syncGhnStatus(req.params.shipmentId, req.body, req.user) });
}

module.exports = { create, adminList, orderList, updateStatus, updateDetails, updateDeliveryAddress,
  updateManualStatus, confirmReceived, quoteGhn, approveGhn, createGhn, syncGhnStatus };
