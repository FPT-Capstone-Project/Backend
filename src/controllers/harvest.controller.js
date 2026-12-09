const harvestService = require('../services/harvest.service');

async function create(req, res) {
  const harvest = await harvestService.createHarvest(req.body || {}, req.user.user_id, req.files);
  res.status(201).json({ message: 'Harvest created successfully', data: harvest });
}

async function getById(req, res) {
  const harvest = await harvestService.getHarvest(req.params.id);
  res.json({ data: harvest });
}

async function adminList(req, res) {
  const result = await harvestService.listHarvests(req.query || {});
  res.json({ data: result.harvests, total: result.total });
}

module.exports = { create, getById, adminList };
