const test = require('node:test');
const assert = require('node:assert/strict');
const { getProgressPercentForStage } = require('../src/utils/cultivation-progress-percent');

test('maps each cultivation stage to its assigned progress percentage', () => {
  for (const [stage, progressPercent] of [
    ['PENDING', 0],
    ['SPAWN_PENDING', 0],
    ['SPAWN_RESTING', 10],
    ['MYCELIAL_DEVELOPMENT', 10],
    ['THERMAL_SHOCK', 20],
    ['READY_FOR_CULTIVATION', 30],
    ['CULTIVATING', 35],
    ['FRUITING_INITIATION', 35],
    ['PINNING', 50],
    ['YOUNG_FRUITING', 60],
    ['MATURATION', 90],
    ['HARVEST_READY', 95],
    ['HARVESTING', 98],
    ['COMPLETED', 100],
  ]) {
    assert.equal(getProgressPercentForStage(stage), progressPercent, stage);
  }
});
