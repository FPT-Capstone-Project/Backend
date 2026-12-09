const cultivationProgressConfigService = require('../services/cultivationProgressConfig.service');

async function list(req, res) {
  const configs = await cultivationProgressConfigService.list(req.query || {});
  res.json({ data: configs });
}

async function getById(req, res) {
  const config = await cultivationProgressConfigService.getById(req.params.id);
  res.json({ data: config });
}

async function create(req, res) {
  const config = await cultivationProgressConfigService.create(req.body || {});
  res.status(201).json({ message: 'Cultivation progress config created successfully', data: config });
}

async function update(req, res) {
  const config = await cultivationProgressConfigService.update(req.params.id, req.body || {});
  res.json({ message: 'Cultivation progress config updated successfully', data: config });
}

async function remove(req, res) {
  const config = await cultivationProgressConfigService.remove(req.params.id);
  res.json({ message: 'Cultivation progress config deleted successfully', data: config });
}

module.exports = { list, getById, create, update, remove };
