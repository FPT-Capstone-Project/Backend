const PROGRESS_PERCENT_BY_STAGE = Object.freeze({
  PENDING: 0,
  SPAWN_PENDING: 0,
  SPAWN_RESTING: 10,
  MYCELIAL_DEVELOPMENT: 10,
  THERMAL_SHOCK: 20,
  READY_FOR_CULTIVATION: 30,
  CULTIVATING: 35,
  FRUITING_INITIATION: 35,
  PINNING: 50,
  YOUNG_FRUITING: 60,
  MATURATION: 90,
  HARVEST_READY: 95,
  HARVESTING: 98,
  COMPLETED: 100,
});
const SUPPORTED_CULTIVATION_STAGES = Object.freeze(Object.keys(PROGRESS_PERCENT_BY_STAGE));

function getProgressPercentForStage(stage) {
  return Object.prototype.hasOwnProperty.call(PROGRESS_PERCENT_BY_STAGE, stage)
    ? PROGRESS_PERCENT_BY_STAGE[stage]
    : 0;
}

async function getConfiguredProgressPercentForStage(client, mushroomTypeId, stage) {
  const result = await client.query(
    `SELECT progress_percent
     FROM public.cultivation_progress_configs
     WHERE mushroom_type_id = $1 AND stage_code = $2 AND is_active = TRUE`,
    [mushroomTypeId, stage],
  );
  return result.rows[0]
    ? Number(result.rows[0].progress_percent)
    : getProgressPercentForStage(stage);
}

module.exports = {
  getProgressPercentForStage,
  getConfiguredProgressPercentForStage,
  SUPPORTED_CULTIVATION_STAGES,
};
