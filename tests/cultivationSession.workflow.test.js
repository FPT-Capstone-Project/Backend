const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');

async function setupDatabase() {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE notifications (user_id INTEGER, notification_type TEXT, title TEXT, message TEXT, reference_type TEXT, reference_id INTEGER, created_by INTEGER);
    CREATE TABLE users (user_id INTEGER PRIMARY KEY, full_name TEXT NOT NULL, email TEXT);
    CREATE TABLE orders (
      order_id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'PROCESSING',
      payment_status TEXT NOT NULL DEFAULT 'PAID'
    );
    CREATE TABLE order_items (
      order_item_id SERIAL PRIMARY KEY,
      order_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL
    );
    CREATE TABLE cultivation_sessions (
      session_id SERIAL PRIMARY KEY,
      order_item_id INTEGER NOT NULL,
      mushroom_type_id INTEGER NOT NULL,
      start_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      end_at TIMESTAMPTZ,
      harvest_date DATE,
      duration_days INTEGER NOT NULL,
      status TEXT NOT NULL,
      harvest_ready_at TIMESTAMPTZ, harvest_ready_by INTEGER,
      harvest_status VARCHAR NOT NULL DEFAULT 'NOT_READY'
    );
    CREATE TABLE cultivation_floors (
      floor_id SERIAL PRIMARY KEY,
      room_id INTEGER NOT NULL DEFAULT 1,
      floor_number INTEGER NOT NULL DEFAULT 1,
      floor_name TEXT NOT NULL DEFAULT 'Floor 1',
      status TEXT NOT NULL
    );
    CREATE TABLE cultivation_rooms (
      room_id SERIAL PRIMARY KEY,
      room_name TEXT NOT NULL
    );
    CREATE TABLE tray_positions (
      position_id INTEGER PRIMARY KEY, floor_id INTEGER, room_id INTEGER,
      row_number INTEGER, column_number INTEGER, status TEXT DEFAULT 'ACTIVE'
    );
    CREATE TABLE iot_auto_control_configs (
      id SERIAL PRIMARY KEY, floor_id INTEGER, config_source TEXT,
      mushroom_type_id INTEGER, profile_approved BOOLEAN, source_profiles JSONB
    );
    CREATE TABLE mushroom_conditions (
      mushroom_type_id INTEGER PRIMARY KEY,
      temperature_min NUMERIC, temperature_max NUMERIC, humidity_min NUMERIC, humidity_max NUMERIC
    );
    CREATE TABLE cultivation_trays (
      tray_id SERIAL PRIMARY KEY,
      room_id INTEGER NOT NULL,
      floor_id INTEGER NOT NULL,
      position_id INTEGER,
      tray_code TEXT,
      tray_name TEXT,
      status TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE cultivation_session_trays (
      session_tray_id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL,
      tray_id INTEGER NOT NULL,
      notes TEXT,
      assigned_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      status TEXT NOT NULL
    );
    CREATE TABLE cultivation_progress (
      progress_id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL,
      current_stage TEXT NOT NULL,
      progress_percent NUMERIC NOT NULL,
      start_date DATE,
      expected_harvest_date DATE,
      description TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE cultivation_progress_configs (
      mushroom_type_id INTEGER NOT NULL,
      stage_code TEXT NOT NULL,
      progress_percent SMALLINT NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      UNIQUE (mushroom_type_id, stage_code)
    );
    CREATE TABLE cultivation_inspection_images (
      image_id SERIAL PRIMARY KEY, inspection_id INTEGER, image_url TEXT, caption TEXT, uploaded_at TIMESTAMPTZ
    );
    CREATE TABLE cultivation_inspections (
      inspection_id SERIAL PRIMARY KEY,
      session_tray_id INTEGER NOT NULL,
      inspected_by INTEGER NOT NULL,
      inspection_date TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      source TEXT DEFAULT 'MANUAL',
      tray_condition TEXT,
      mushroom_condition TEXT,
      growth_status TEXT,
      notes TEXT
    );
    CREATE TABLE cultivation_issues (
      issue_id SERIAL PRIMARY KEY,
      session_tray_id INTEGER NOT NULL,
      inspection_id INTEGER,
      reported_by INTEGER NOT NULL,
      issue_type TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      severity TEXT,
      status TEXT NOT NULL DEFAULT 'OPEN',
      action_taken TEXT,
      next_action TEXT,
      reported_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      resolved_at TIMESTAMPTZ
    );
    CREATE TABLE harvests (
      harvest_id SERIAL PRIMARY KEY,
      session_tray_id INTEGER
    );

    INSERT INTO users (user_id, full_name) VALUES (1, 'Farm Operator');
    INSERT INTO orders (user_id) VALUES (2);
    INSERT INTO order_items (order_id, quantity) VALUES (1, 2), (1, 2);
    INSERT INTO cultivation_sessions (
      order_item_id, mushroom_type_id, duration_days, status
    ) VALUES (1, 1, 20, 'READY_FOR_CULTIVATION');
    INSERT INTO cultivation_rooms (room_name) VALUES ('Room 1');
    INSERT INTO cultivation_floors (floor_number, floor_name, status)
      VALUES (1, 'Floor 1', 'ACTIVE'), (2, 'Floor 2', 'ACTIVE'), (3, 'Floor 3', 'INACTIVE');
    INSERT INTO cultivation_trays (room_id, floor_id, tray_code, status)
      VALUES
        (1, 1, 'F1-TRAY-01', 'AVAILABLE'),
        (1, 1, 'F1-TRAY-02', 'AVAILABLE'),
        (1, 1, 'F1-TRAY-03', 'AVAILABLE'),
        (1, 2, 'F2-TRAY-01', 'AVAILABLE'),
        (1, 3, 'F3-TRAY-01', 'AVAILABLE');
    INSERT INTO tray_positions(position_id,floor_id,room_id,row_number,column_number)
      SELECT tray_id,floor_id,room_id,1,tray_id FROM cultivation_trays;
    UPDATE cultivation_trays SET position_id=tray_id;
    INSERT INTO iot_auto_control_configs(floor_id,config_source,profile_approved,source_profiles)
      SELECT floor_id,'FLOOR',true,'[{"mushroom_type_id":1}]'::jsonb FROM cultivation_floors;
    CREATE UNIQUE INDEX uq_active_tray ON cultivation_session_trays(tray_id) WHERE status='ACTIVE';
    INSERT INTO cultivation_session_trays (session_id, tray_id, status)
      VALUES (999, 3, 'ACTIVE');
    INSERT INTO cultivation_sessions (
      order_item_id, mushroom_type_id, duration_days, status
    ) VALUES (2, 1, 20, 'SPAWN_RESTING');
  `);
  await db.exec(require('node:fs').readFileSync(require('node:path').join(__dirname, '../migrations/018_wf03_growth_condition.sql'), 'utf8'));
  await db.exec(require('node:fs').readFileSync('migrations/043_email_outbox.sql', 'utf8'));
  await db.exec('CREATE TABLE expert_consultations (consultation_id SERIAL PRIMARY KEY)');
  await db.exec(require('node:fs').readFileSync(require.resolve('../migrations/049_cultivation_knowledge_base.sql'), 'utf8'));
  return db;
}

function loadModel(db) {
  const dbPath = require.resolve('../src/config/db');
  const modelPath = require.resolve('../src/models/cultivationSession.model');
  // PGlite has one connection. Queue transactions as a size-one PostgreSQL pool would.
  let tail = Promise.resolve();
  const pool = {
    connect: async () => {
      const previous = tail;
      let release;
      tail = new Promise(resolve => { release = resolve; });
      await previous;
      return {
      query: (query, values = []) => db.query(query, values),
      release,
      };
    },
    query: (query, values = []) => db.query(query, values),
  };
  delete require.cache[dbPath];
  delete require.cache[modelPath];
  require.cache[dbPath] = { exports: pool };
  return require('../src/models/cultivationSession.model');
}

function isConflictOrInputError(error) {
  return [400, 404, 409].includes(error?.statusCode);
}

test('both histories prefer the inspection stage and fall back to session progress at inspection time', async () => {
  const db = await setupDatabase();
  try {
    const model = loadModel(db);
    const { rows: [assignment] } = await db.query(`INSERT INTO cultivation_session_trays (session_id, tray_id, status, assigned_at)
      VALUES (1, 1, 'ACTIVE', '2026-09-30T07:00:00Z') RETURNING session_tray_id`);
    await db.exec(`
      INSERT INTO cultivation_progress
        (session_id, current_stage, progress_percent, updated_at)
      VALUES
        (1, 'SPAWN_PENDING', 0, '2026-09-29T08:00:00Z'),
        (1, 'PINNING', 25, '2026-10-01T08:00:00Z'),
        (1, 'YOUNG_FRUITING', 60, '2026-10-03T08:00:00Z');
      INSERT INTO cultivation_inspections
        (session_tray_id, inspected_by, inspection_date, tray_condition, growth_status)
      VALUES
        (${assignment.session_tray_id}, 1, '2026-09-30T08:00:00Z', 'Initial photo', NULL),
        (${assignment.session_tray_id}, 1, '2026-10-05T08:00:00Z', 'Follow-up photo', NULL),
        (${assignment.session_tray_id}, 1, '2026-10-02T08:00:00Z', 'First check', NULL),
        (${assignment.session_tray_id}, 1, '2026-10-04T08:00:00Z', 'Second check', 'MATURATION');
    `);

    const sessionHistory = await model.findDailyInspectionHistoryForAdmin(1, { limit: 10, offset: 0 });
    const trayHistory = await model.findDailyInspectionHistoryForTray(1, assignment.session_tray_id, { limit: 10, offset: 0 });

    for (const inspections of [sessionHistory.inspections, trayHistory.inspections]) {
      assert.deepEqual(
        inspections.map(({ growthStage, growthProgress }) => [growthStage, growthProgress === null ? null : Number(growthProgress)]),
        [['MATURATION', 60], ['MATURATION', 60], ['PINNING', 25], ['FRUITING_INITIATION', null]],
      );
    }
  } finally {
    await db.close();
  }
});

test('WF-03 lets the Farm Operator assign trays without an approved matching profile', async () => {
  for (const change of [
    'DELETE FROM iot_auto_control_configs',
    'UPDATE iot_auto_control_configs SET profile_approved=false',
    `UPDATE iot_auto_control_configs SET source_profiles='[{"mushroom_type_id":9}]'`,
  ]) {
    const db = await setupDatabase();
    try {
      const model = loadModel(db);
      await db.exec(change);
      const result = await model.assignTraysForAdmin(1, { floorId: 1, trayIds: [1,2] });
      assert.equal(result.status, 'CULTIVATING');
      assert.equal(result.assigned_trays_count, 2);
    } finally { await db.close(); }
  }
});

test('WF-03 checks shared growing conditions before assigning a different species', async () => {
  const db = await setupDatabase();
  try {
    const model = loadModel(db);
    await db.exec(`
      UPDATE cultivation_sessions SET mushroom_type_id=2, status='CULTIVATING' WHERE session_id=2;
      UPDATE cultivation_session_trays SET session_id=2 WHERE tray_id=3;
      UPDATE cultivation_trays SET status='OCCUPIED' WHERE tray_id=3;
      INSERT INTO mushroom_conditions VALUES (1, 20, 25, 75, 85);
    `);
    const assign = () => model.assignTraysForAdmin(1, { floorId: 1, trayIds: [1, 2] });
    for (const change of [
      'INSERT INTO mushroom_conditions VALUES (2, NULL, NULL, 78, 88)',
      'UPDATE mushroom_conditions SET temperature_min=40, temperature_max=45 WHERE mushroom_type_id=2',
      'UPDATE mushroom_conditions SET temperature_min=22, temperature_max=27, humidity_min=45, humidity_max=60 WHERE mushroom_type_id=2',
      'UPDATE mushroom_conditions SET humidity_min=85, humidity_max=95 WHERE mushroom_type_id=2',
      'UPDATE mushroom_conditions SET humidity_min=78, humidity_max=88, temperature_min=25, temperature_max=30 WHERE mushroom_type_id=2',
    ]) {
      await db.exec(change);
      await assert.rejects(assign, { code: 'INCOMPATIBLE_FLOOR_CONDITIONS' });
      assert.equal((await db.query('SELECT status FROM cultivation_sessions WHERE session_id=1')).rows[0].status, 'READY_FOR_CULTIVATION');
      assert.equal((await model.findAvailableTraysForAdmin(1)).length, 2);
    }
    await db.exec('UPDATE mushroom_conditions SET temperature_min=22, temperature_max=27 WHERE mushroom_type_id=2');
    assert.equal((await assign()).assigned_trays_count, 2);
  } finally { await db.close(); }
});

test('WF-03 rejects invalid positions atomically', async () => {
  const db = await setupDatabase();
  try {
    const model = loadModel(db);
    for (const change of [
      'UPDATE cultivation_trays SET position_id=NULL WHERE tray_id=1',
      "UPDATE tray_positions SET status='INACTIVE' WHERE position_id=1",
      'UPDATE tray_positions SET room_id=2 WHERE position_id=1',
      'UPDATE tray_positions SET floor_id=2 WHERE position_id=1',
    ]) {
      await db.exec(change);
      await assert.rejects(() => model.assignTraysForAdmin(1, { floorId: 1, trayIds: [1,2] }), { code: 'TRAY_POSITION_UNAVAILABLE' });
      assert.equal((await model.findAvailableTraysForAdmin(1)).length, 1);
      assert.equal((await db.query("SELECT count(*)::int AS n FROM cultivation_trays WHERE status='OCCUPIED'")).rows[0].n, 0);
      await db.exec("UPDATE cultivation_trays SET position_id=1 WHERE tray_id=1; UPDATE tray_positions SET status='ACTIVE',room_id=1,floor_id=1 WHERE position_id=1");
    }
  } finally { await db.close(); }
});

test('WF-03 concurrent requests cannot assign the same trays twice with a single-session pool', async () => {
  const db = await setupDatabase();
  try {
    await db.exec("UPDATE cultivation_sessions SET status='READY_FOR_CULTIVATION' WHERE session_id=2");
    const model = loadModel(db);
    const results = await Promise.allSettled([1,2].map(id => model.assignTraysForAdmin(id, { floorId: 1, trayIds: [1,2] })));
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.find(result => result.status === 'rejected').reason.code, 'TRAY_UNAVAILABLE');
    assert.equal((await db.query("SELECT count(*)::int AS n FROM cultivation_session_trays WHERE tray_id IN (1,2) AND status='ACTIVE'")).rows[0].n, 2);
  } finally { await db.close(); }
});

test('assigning trays creates one initial FRUITING_INITIATION report per tray', async () => {
  const db = await setupDatabase();
  try {
    const model = loadModel(db);
    const assignment = await model.assignTraysForAdmin(
      1,
      { floorId: 1, trayIds: [1, 2] },
      1,
    );
    const reports = await db.query(
      `SELECT session_tray_id, inspected_by, growth_status, source
       FROM cultivation_inspections
       ORDER BY inspection_id`,
    );
    assert.deepEqual(
      reports.rows.map((report) => ({
        session_tray_id: report.session_tray_id,
        inspected_by: report.inspected_by,
        growth_status: report.growth_status,
        source: report.source,
      })),
      assignment.assigned_trays.map((tray) => ({
        session_tray_id: tray.session_tray_id,
        inspected_by: 1,
        growth_status: 'FRUITING_INITIATION',
        source: 'AUTO',
      })),
    );

    await model.createInspectionForAdmin(
      assignment.assigned_trays[0].session_tray_id,
      { mushroomCondition: 'NORMAL' },
      1,
    );
  } finally {
    await db.close();
  }
});

test('WF-03 assigns only Farm Operator selected trays, activates cultivation, records maturity, and ends harvest-ready', async () => {
  const db = await setupDatabase();
  try {
    const model = loadModel(db);

    const floorOneAvailable = await model.findAvailableTraysForAdmin(1);
    const floorTwoAvailable = await model.findAvailableTraysForAdmin(2);
    const inactiveFloorAvailable = await model.findAvailableTraysForAdmin(3);
    assert.deepEqual(floorOneAvailable.map((tray) => tray.tray_id), [1, 2]);
    assert.deepEqual(floorTwoAvailable.map((tray) => tray.tray_id), [4]);
    assert.deepEqual(inactiveFloorAvailable, []);

    await assert.rejects(
      () => model.assignTraysForAdmin(1, { floorId: 1, trayIds: [1] }),
      isConflictOrInputError,
    );
    await assert.rejects(
      () => model.assignTraysForAdmin(1, { floorId: 1, trayIds: [1, 4] }),
      isConflictOrInputError,
    );
    await assert.rejects(
      () => model.assignTraysForAdmin(1, { floorId: 1, trayIds: [1, 3] }),
      isConflictOrInputError,
    );
    await assert.rejects(
      () => model.assignTraysForAdmin(1, { floorId: 1, trayIds: [1, 999999] }),
      isConflictOrInputError,
    );
    await assert.rejects(
      () => model.assignTraysForAdmin(2, { floorId: 1, trayIds: [1, 2] }),
      isConflictOrInputError,
    );
    assert.equal(
      (await db.query('SELECT COUNT(*)::int AS count FROM cultivation_session_trays WHERE session_id IN (1, 2)'))
        .rows[0].count,
      0,
    );
    assert.deepEqual(
      (await db.query('SELECT status FROM cultivation_trays WHERE tray_id IN (1, 2, 4) ORDER BY tray_id'))
        .rows.map((row) => row.status),
      ['AVAILABLE', 'AVAILABLE', 'AVAILABLE'],
    );

    const assignment = await model.assignTraysForAdmin(1, { floorId: 1, trayIds: [1, 2] });
    assert.equal(assignment.session_id, 1);
    assert.deepEqual(assignment.floor, { floor_id: 1, floor_name: 'Floor 1' });
    assert.equal(assignment.required_trays, 2);
    assert.equal(assignment.assigned_trays_count, 2);
    assert.deepEqual(assignment.assigned_trays.map((tray) => tray.tray_id), [1, 2]);
    assert.deepEqual(assignment.assigned_trays.map((tray) => tray.tray_code), ['F1-TRAY-01', 'F1-TRAY-02']);
    assert.ok(assignment.assigned_trays.every((tray) => tray.status === 'ACTIVE'));
    assert.deepEqual(
      (await db.query('SELECT status FROM cultivation_trays ORDER BY tray_id')).rows.map((row) => row.status),
      ['OCCUPIED', 'OCCUPIED', 'AVAILABLE', 'AVAILABLE', 'AVAILABLE'],
    );
    await db.query("UPDATE cultivation_sessions SET status = 'READY_FOR_CULTIVATION' WHERE session_id = 2");
    await assert.rejects(
      () => model.assignTraysForAdmin(2, { floorId: 1, trayIds: [1, 2] }),
      isConflictOrInputError,
    );
    assert.equal(
      (await db.query('SELECT COUNT(*)::int AS count FROM cultivation_session_trays WHERE session_id = 2')).rows[0].count,
      0,
    );

    const activated = assignment;
    assert.equal(activated.status, 'CULTIVATING');
    assert.equal(activated.harvest_status, 'NOT_READY');
    assert.equal(
      (await db.query('SELECT current_stage FROM cultivation_progress')).rows[0].current_stage,
      'FRUITING_INITIATION',
    );
    assert.equal(
      Number((await db.query('SELECT progress_percent FROM cultivation_progress')).rows[0].progress_percent),
      55,
    );
    const initialReports = await db.query(
      `SELECT session_tray_id, inspected_by, growth_status, notes, source
       FROM cultivation_inspections
       ORDER BY inspection_id`,
    );
    assert.deepEqual(
      initialReports.rows.map((report) => ({
        session_tray_id: report.session_tray_id,
        inspected_by: report.inspected_by,
        growth_status: report.growth_status,
        notes: report.notes,
        source: report.source,
      })),
      assignment.assigned_trays.map((tray) => ({
        session_tray_id: tray.session_tray_id,
        inspected_by: 2,
        growth_status: 'FRUITING_INITIATION',
        notes: 'Initial report created after tray assignment',
        source: 'AUTO',
      })),
    );

    const sessionTrayId = assignment.assigned_trays[0].session_tray_id;
    for (const [growthStage, growthProgress] of [
      ['PINNING', 25],
      ['YOUNG_FRUITING', 65],
      ['MATURATION', 100],
    ]) {
      await model.createInspectionForAdmin(sessionTrayId, { mushroomCondition: 'NORMAL' }, 1);
      await db.exec(
        'UPDATE cultivation_inspections SET inspection_date = inspection_date - INTERVAL \'1 day\'',
      );
      await model.updateGrowthForAdmin(1, { currentStage: growthStage, progressPercent: growthProgress, condition: 'NORMAL' });
    }
    const progressHistory = await model.findProgressForAdmin(1);
    assert.deepEqual(
      progressHistory.map((progress) => progress.current_stage),
      ['FRUITING_INITIATION', 'PINNING', 'YOUNG_FRUITING', 'MATURATION'],
    );
    assert.deepEqual(
      progressHistory.map((progress) => Number(progress.progress_percent)),
      [55, 65, 75, 90],
    );
    await assert.rejects(
      () => model.updateGrowthForAdmin(1, { currentStage: 'PINNING', progressPercent: 100, condition: 'NORMAL' }),
      { statusCode: 409, message: 'Mature growth cannot move back to growing' },
    );

    const harvestReady = await model.updateHarvestReadinessForAdmin(1, { harvestReady: true, notes: 'Ready after assessment' });
    assert.equal(harvestReady.status, 'CULTIVATING');
    assert.equal(harvestReady.harvest_status, 'HARVEST_READY');
    assert.equal(Number((await model.findProgressForAdmin(1)).at(-1).progress_percent), 95);
    assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM harvests')).rows[0].count, 0);

    const incident = await model.createIncidentForAdmin(1, {
      sessionTrayId,
      incidentType: 'SLOW_GROWTH',
      title: 'Slow growth',
      description: 'Observed before maturation.',
      severity: 'MEDIUM',
    }, 1);
    assert.equal(incident.issue_type, 'SLOW_GROWTH');
    assert.equal((await model.findIncidentsForAdmin(1)).length, 1);
  } finally {
    await db.close();
  }
});

test('growth history and separate readiness preserve lifecycle rules and atomicity', async () => {
  const db = await setupDatabase();
  try {
    const model = loadModel(db);
    const growing = { currentStage: 'YOUNG_FRUITING', progressPercent: 100, condition: 'NORMAL', notes: 'Growing' };
    await assert.rejects(() => model.updateGrowthForAdmin(1, growing), { code: 'INVALID_SESSION_STATUS' });
    await assert.rejects(() => model.updateHarvestReadinessForAdmin(1, { harvestReady: false }), { code: 'INVALID_SESSION_STATUS' });
    const assignment = await model.assignTraysForAdmin(1, { floorId: 1, trayIds: [1,2] });
    assert.equal(assignment.status, 'CULTIVATING');
    await assert.rejects(() => model.updateHarvestReadinessForAdmin(1, { harvestReady: false }), { code: 'GROWTH_NOT_RECORDED' });
    await model.updateGrowthForAdmin(1, growing);
    assert.equal((await db.query('SELECT status FROM cultivation_sessions WHERE session_id=1')).rows[0].status, 'CULTIVATING');
    await assert.rejects(() => model.updateHarvestReadinessForAdmin(1, { harvestReady: true }), { code: 'HARVEST_NOT_READY' });
    const notReady = await model.updateHarvestReadinessForAdmin(1, { harvestReady: false, notes: 'Wait for size' });
    assert.equal(notReady.status, 'CULTIVATING');
    assert.equal(notReady.harvest_status, 'NOT_READY');
    const history = await model.findProgressForAdmin(1);
    assert.equal(history.at(-1).description, 'Wait for size');
    assert.equal(history.at(-1).condition, 'NORMAL');
    const ignoredClientPercent = await model.updateGrowthForAdmin(1, { ...growing, progressPercent: 99 });
    assert.equal(Number(ignoredClientPercent.progress_percent), 75);
    await model.updateGrowthForAdmin(1, { ...growing, currentStage: 'MATURATION', notes: 'Mature' });
    const beforeInspection = (await model.findProgressForAdmin(1)).length;
    const sessionTrayId = assignment.assigned_trays[0].session_tray_id;
    await db.query(
      `INSERT INTO cultivation_inspections (session_tray_id, inspected_by, source)
       VALUES ($1, 1, 'AUTO'), ($1, 1, 'AUTO')`,
      [sessionTrayId],
    );
    const dailyInspection = await model.createInspectionForAdmin(sessionTrayId,
      { trayCondition: 'Clean', mushroomCondition: 'Healthy' }, 1);
    const originalInspectionDate = dailyInspection.inspection.inspection_date;
    const updatedInspection = await model.updateInspectionForAdmin(sessionTrayId,
      dailyInspection.inspection.inspection_id,
      { trayCondition: 'Needs cleaning', mushroomCondition: 'Corrected observation' });
    assert.equal(updatedInspection.inspection.tray_condition, 'Needs cleaning');
    assert.equal(updatedInspection.inspection.mushroom_condition, 'Corrected observation');
    assert.equal(
      new Date(updatedInspection.inspection.inspection_date).toISOString(),
      new Date(originalInspectionDate).toISOString(),
    );
    const secondToday = await model.createInspectionForAdmin(sessionTrayId,
      { mushroomCondition: 'Healthy' }, 1);
    assert.ok(secondToday.inspection.inspection_id);
    await assert.rejects(
      () => model.updateInspectionForAdmin(assignment.assigned_trays[1].session_tray_id,
        dailyInspection.inspection.inspection_id,
        { mushroomCondition: 'Healthy' }),
      { statusCode: 404 },
    );
    const otherTraySessionId = assignment.assigned_trays[1].session_tray_id;
    await db.query(
      `INSERT INTO cultivation_inspections (session_tray_id, inspected_by, source)
       VALUES ($1, 1, 'AUTO')`,
      [otherTraySessionId],
    );
    await model.createInspectionForAdmin(otherTraySessionId,
      { mushroomCondition: 'Healthy' }, 1);
    const secondTodayForOtherTray = await model.createInspectionForAdmin(otherTraySessionId,
      { mushroomCondition: 'Healthy' }, 1);
    assert.ok(secondTodayForOtherTray.inspection.inspection_id);
    assert.equal((await model.findProgressForAdmin(1)).length, beforeInspection);
    for (const mutation of [
      "UPDATE cultivation_session_trays SET status='RELEASED' WHERE tray_id=1",
      "UPDATE cultivation_trays SET status='AVAILABLE' WHERE tray_id=1",
    ]) {
      await db.exec(mutation);
      await assert.rejects(() => model.updateHarvestReadinessForAdmin(1, { harvestReady: true }), { code: 'TRAYS_NOT_ASSIGNED' });
      assert.equal((await model.findProgressForAdmin(1)).length, beforeInspection);
      await db.exec("UPDATE cultivation_session_trays SET status='ACTIVE' WHERE tray_id=1; UPDATE cultivation_trays SET status='OCCUPIED' WHERE tray_id=1");
    }
    const ready = await model.updateHarvestReadinessForAdmin(1, { harvestReady: true, confirmedBy: 2, notes: 'Quality confirmed' });
    assert.equal(ready.status, 'CULTIVATING');
    assert.equal(ready.harvest_status, 'HARVEST_READY');
    assert.equal(ready.harvest_ready_by, 2);
    assert.ok(ready.harvest_ready_at);
    assert.ok((await db.query('SELECT * FROM notifications')).rows.length > 0);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM harvests')).rows[0].n, 0);
    assert.equal((await model.findProgressForAdmin(1)).at(-1).description, 'Quality confirmed');
    const originalReadyAt = '2026-11-26T02:00:00.000Z';
    await db.query('UPDATE cultivation_sessions SET harvest_ready_at = $1 WHERE session_id = 1', [originalReadyAt]);
    await db.exec("UPDATE cultivation_sessions SET harvest_date = '2026-11-29' WHERE session_id = 1");
    const confirmedAgain = await model.updateHarvestReadinessForAdmin(1, { harvestReady: true, confirmedBy: 1 });
    assert.equal(confirmedAgain.harvest_ready_at.toISOString(), originalReadyAt);
    assert.equal(confirmedAgain.harvest_ready_by, 2);
    for (const status of ['READY_FOR_CULTIVATION','HARVEST_READY','HARVESTING','COMPLETED','CANCELLED']) {
      await db.query('UPDATE cultivation_sessions SET status=$1 WHERE session_id=1', [status]);
      await assert.rejects(() => model.updateGrowthForAdmin(1, growing), { code: 'INVALID_SESSION_STATUS' });
      await assert.rejects(() => model.updateHarvestReadinessForAdmin(1, { harvestReady: false }), { code: 'INVALID_SESSION_STATUS' });
    }
    await assert.rejects(() => model.updateGrowthForAdmin(999, growing), { statusCode: 404 });
    await assert.rejects(() => model.updateHarvestReadinessForAdmin(999, { harvestReady: true }), { statusCode: 404 });
  } finally { await db.close(); }
});

test('explicit floor is enforced and assignment failures leave lifecycle untouched', async () => {
  const db = await setupDatabase();
  try {
    const model = loadModel(db);
    await assert.rejects(() => model.assignTraysForAdmin(1, { floorId: 2, trayIds: [1,2] }), { code: 'TRAY_FLOOR_MISMATCH' });
    assert.equal((await db.query('SELECT status FROM cultivation_sessions WHERE session_id=1')).rows[0].status, 'READY_FOR_CULTIVATION');
    assert.equal((await model.findProgressForAdmin(1)).length, 0);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM cultivation_trays WHERE status='OCCUPIED'")).rows[0].n, 0);
  } finally { await db.close(); }
});

test('cancelling a session appends its last progress percentage with the cancellation event', async () => {
  const db = await setupDatabase();
  try {
    const model = loadModel(db);
    const cancelled = await model.cancelForAdmin(1, 'Unable to continue');
    assert.equal(cancelled.session.status, 'CANCELLED');
    const latest = (await model.findProgressForAdmin(1)).at(-1);
    assert.equal(latest.current_stage, 'CANCELLED');
    assert.equal(Number(latest.progress_percent), 45);
    assert.match(latest.description, /Unable to continue/);
  } finally { await db.close(); }
});

test('growth progress uses the active mushroom-specific stage configuration', async () => {
  const db = await setupDatabase();
  try {
    const model = loadModel(db);
    await db.query(
      `INSERT INTO cultivation_progress_configs
       (mushroom_type_id, stage_code, progress_percent)
       VALUES (1, 'YOUNG_FRUITING', 77)`,
    );
    await model.assignTraysForAdmin(1, { floorId: 1, trayIds: [1, 2] });
    const updated = await model.updateGrowthForAdmin(1, {
      currentStage: 'YOUNG_FRUITING',
      condition: 'NORMAL',
    });

    assert.equal(Number(updated.progress_percent), 77);
  } finally { await db.close(); }
});

test('WF-03 forecast history, quality blockers and readiness reassessment', async () => {
  const db = await setupDatabase();
  try {
    const model = loadModel(db);
    const assigned = await model.assignTraysForAdmin(1, { floorId: 1, trayIds: [1,2] });
    const observation = { currentStage: 'MATURATION', progressPercent: 90, condition: 'NORMAL', expectedHarvestDate: '2026-12-15' };
    const updated = await model.updateGrowthForAdmin(1, observation);
    assert.equal(updated.growth_status, 'MATURATION');
    assert.equal(new Date(updated.expected_harvest_date).toISOString().slice(0,10), '2026-12-15');
    assert.equal((await db.query('SELECT harvest_date::text AS date FROM cultivation_sessions WHERE session_id=1')).rows[0].date, '2026-12-15');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM notifications')).rows[0].n, 3);
    for (const [issueType, severity] of [['DISEASE','LOW'],['CONTAMINATION','MEDIUM'],['QUALITY_FAILURE','LOW'],['DEVICE_FAILURE','HIGH']]) {
      const issue = await model.createIncidentForAdmin(1, { sessionTrayId: assigned.assigned_trays[0].session_tray_id,
        incidentType: issueType, title: 'Requires assessment', severity }, 2);
      await assert.rejects(() => model.updateHarvestReadinessForAdmin(1, { harvestReady: true, confirmedBy: 2 }), { code: 'UNRESOLVED_QUALITY_ISSUES' });
      assert.equal((await db.query('SELECT harvest_status FROM cultivation_sessions WHERE session_id=1')).rows[0].harvest_status, 'NOT_READY');
      await db.query("UPDATE cultivation_issues SET status='RESOLVED' WHERE issue_id=$1", [issue.issue_id]);
    }
    const ready = await model.updateHarvestReadinessForAdmin(1, { harvestReady: true, confirmedBy: 2 });
    assert.equal(ready.status, 'CULTIVATING');
    assert.equal(ready.harvest_ready_by, 2);
    assert.ok(ready.harvest_ready_at);
    await model.updateGrowthForAdmin(1, observation);
    const reassessment = (await db.query('SELECT harvest_status, harvest_ready_at, harvest_ready_by FROM cultivation_sessions WHERE session_id=1')).rows[0];
    assert.deepEqual(reassessment, { harvest_status: 'NOT_READY', harvest_ready_at: null, harvest_ready_by: null });
    assert.equal((await db.query('SELECT count(*)::int AS n FROM notifications')).rows[0].n, 5);
    const history = await model.findProgressForAdmin(1);
    assert.equal(history.length, 4);
    assert.equal(Number(history.at(-1).progress_percent), 95);
  } finally { await db.close(); }
});
