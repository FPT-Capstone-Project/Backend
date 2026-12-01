const pool = require('../config/db');
const model = require('../models/automaticCapture.model');
const captureService = require('./automaticCapture.service');

const LOCK_KEY = 62006;
const MINUTE_MS = 60 * 1000;
const MAX_CONCURRENT_CAPTURES = 3;

function createWorker(
  repository = pool,
  captureModel = model,
  service = captureService,
  logger = console,
  now = () => new Date(),
) {
  let timer;
  let pending;
  let stopping = false;
  let activeCaptures = 0;
  const queue = [];
  const queuedSlots = new Set();

  function run() {
    if (pending) return pending;
    pending = pollSchedule()
      .catch((error) => {
        logger.error('Không thể chạy lịch chụp ảnh tự động:', error);
        return 0;
      })
      .finally(() => { pending = null; });
    return pending;
  }

  function slotKey(cameraId, scheduledAt) {
    return `${cameraId}:${scheduledAt.toISOString()}`;
  }

  function drainQueue() {
    while (activeCaptures < MAX_CONCURRENT_CAPTURES && queue.length > 0) {
      const task = queue.shift();
      activeCaptures += 1;
      Promise.resolve()
        .then(() => service.captureScheduled(task.cameraId, task.scheduledAt))
        .catch((error) => {
          logger.error(`Không thể chụp theo lịch cho camera ${task.cameraId}:`, error);
        })
        .finally(() => {
          activeCaptures -= 1;
          queuedSlots.delete(slotKey(task.cameraId, task.scheduledAt));
          drainQueue();
        });
    }
  }

  function enqueue(cameras, scheduledAt) {
    for (const { camera_id: cameraId } of cameras) {
      const key = slotKey(cameraId, scheduledAt);
      if (queuedSlots.has(key)) continue;
      queuedSlots.add(key);
      queue.push({ cameraId, scheduledAt });
    }
    drainQueue();
  }

  async function pollSchedule() {
    const client = await repository.connect();
    let ownsLock = false;
    let destroyClient = false;
    let cameras = [];
    let scheduledAt;
    try {
      const lock = await client.query(
        'SELECT pg_try_advisory_lock($1, 1) AS acquired',
        [LOCK_KEY],
      );
      ownsLock = lock.rows[0].acquired;
      if (!ownsLock) return 0;

      await captureModel.failStaleCaptureLogs();
      scheduledAt = new Date(
        Math.floor(now().getTime() / MINUTE_MS) * MINUTE_MS,
      );
      cameras = await captureModel.findDueCaptures(scheduledAt);
    } finally {
      if (ownsLock) {
        try {
          await client.query('SELECT pg_advisory_unlock($1, 1)', [LOCK_KEY]);
        } catch (error) {
          destroyClient = true;
          logger.error('Không thể nhả khóa lịch chụp ảnh tự động:', error);
        }
      }
      client.release(destroyClient);
    }
    if (!stopping) enqueue(cameras, scheduledAt);
    return cameras.length;
  }

  function scheduleNext() {
    if (stopping) return;
    const delay = MINUTE_MS - (now().getTime() % MINUTE_MS);
    timer = setTimeout(() => {
      void run();
      scheduleNext();
    }, delay);
    timer.unref();
  }

  return {
    run,
    start() {
      if (timer || stopping) return;
      stopping = false;
      void run();
      scheduleNext();
    },
    async stop() {
      stopping = true;
      clearTimeout(timer);
      timer = null;
      if (pending) await pending;
      while (activeCaptures > 0 || queue.length > 0) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    },
  };
}

module.exports = { ...createWorker(), createWorker };
