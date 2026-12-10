const pool = require('../config/db');

async function findCurrent(client = pool, lock = false) {
  const result = await client.query(
    `SELECT config_id, spawn_count_per_tray, updated_at
     FROM public.tray_spawn_configs
     WHERE config_id = 1
     ${lock ? 'FOR SHARE' : ''}`,
  );
  return result.rows[0] || null;
}

async function updateSpawnCount(spawnCountPerTray) {
  const result = await pool.query(
    `UPDATE public.tray_spawn_configs
     SET spawn_count_per_tray = $1, updated_at = CURRENT_TIMESTAMP
     WHERE config_id = 1
     RETURNING config_id, spawn_count_per_tray, updated_at`,
    [spawnCountPerTray],
  );
  return result.rows[0] || null;
}

module.exports = { findCurrent, updateSpawnCount };
