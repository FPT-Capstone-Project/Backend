const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorker } = require('../src/services/automaticCapture.worker');

test('scheduled capture worker aligns to minutes, serializes ticks, and releases its lock', async () => {
  const calls = [];
  const errors = [];
  const client = {
    async query(sql, params) {
      calls.push([sql, params]);
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ acquired: true }] };
      return { rows: [] };
    },
    release() {},
  };
  const worker = createWorker(
    { connect: async () => client },
    {
      async failStaleCaptureLogs() { calls.push(['failStaleCaptureLogs']); },
      async findDueCaptures(scheduledAt) {
        calls.push(['findDueCaptures', scheduledAt]);
        return [{ camera_id: 1 }, { camera_id: 2 }];
      },
    },
    {
      async captureScheduled(cameraId, scheduledAt) {
        calls.push(['captureScheduled', cameraId, scheduledAt]);
        if (cameraId === 2) throw new Error('test camera failure');
      },
    },
    { error: (...args) => errors.push(args) },
    () => new Date('2026-11-30T01:39:42.000Z'),
  );

  const firstRun = worker.run();
  assert.equal(worker.run(), firstRun);
  assert.equal(await firstRun, 2);
  await worker.stop();
  const scheduledAt = new Date('2026-11-30T01:39:00.000Z');
  assert.deepEqual(
    calls.find(([name]) => name === 'findDueCaptures'),
    ['findDueCaptures', scheduledAt],
  );
  assert.deepEqual(
    calls.filter(([name]) => name === 'captureScheduled'),
    [
      ['captureScheduled', 1, scheduledAt],
      ['captureScheduled', 2, scheduledAt],
    ],
  );
  assert.ok(calls.some(([sql]) => sql.includes('pg_advisory_unlock')));
  assert.equal(errors.length, 1);
  assert.match(errors[0][0], /camera 2/);
});

test('scheduled capture worker skips polling when another instance owns the lock', async () => {
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      return { rows: [{ acquired: false }] };
    },
    release() {},
  };
  const worker = createWorker(
    { connect: async () => client },
    {
      async failStaleCaptureLogs() { assert.fail('should not query without the lock'); },
      async findDueCaptures() { assert.fail('should not query without the lock'); },
    },
    { async captureScheduled() { assert.fail('should not capture without the lock'); } },
    { error: assert.fail },
  );

  assert.equal(await worker.run(), 0);
  assert.equal(calls.length, 1);
  await worker.stop();
});
