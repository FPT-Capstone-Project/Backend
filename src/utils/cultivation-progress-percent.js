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

function getProgressPercentForStage(stage) {
  return Object.prototype.hasOwnProperty.call(PROGRESS_PERCENT_BY_STAGE, stage)
    ? PROGRESS_PERCENT_BY_STAGE[stage]
    : 0;
}

module.exports = { getProgressPercentForStage };
