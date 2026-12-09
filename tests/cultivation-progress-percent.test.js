const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getProgressPercentForStage,
  getConfiguredProgressPercentForStage,
} = require('../src/utils/cultivation-progress-percent');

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

test('uses an active mushroom-specific progress configuration before the default', async () => {
  const queries = [];
  const client = {
    query: async (sql, values) => {
      queries.push({ sql, values });
      return { rows: [{ progress_percent: 42 }] };
    },
  };

  assert.equal(await getConfiguredProgressPercentForStage(client, 9, 'PINNING'), 42);
  assert.deepEqual(queries[0].values, [9, 'PINNING']);
  assert.match(queries[0].sql, /is_active = TRUE/);
});

test('uses the existing stage default when no active mushroom configuration exists', async () => {
  const client = { query: async () => ({ rows: [] }) };
  assert.equal(await getConfiguredProgressPercentForStage(client, 9, 'PINNING'), 50);
  assert.equal(await getConfiguredProgressPercentForStage(client, 9, 'CANCELLED'), 0);
});
