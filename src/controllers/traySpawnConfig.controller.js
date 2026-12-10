const traySpawnConfigService = require('../services/traySpawnConfig.service');

async function getCurrent(req, res) {
  const config = await traySpawnConfigService.getCurrent();
  res.json({ data: config });
}

async function update(req, res) {
  const config = await traySpawnConfigService.update(req.body || {});
  res.json({ message: 'Tray spawn config updated successfully', data: config });
}

module.exports = { getCurrent, update };
