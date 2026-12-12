const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
const { createRepository } = require('../src/models/autoMisting.model');
const { createService } = require('../src/services/autoMisting.service');

test('room setup claims an unassigned master and scopes each new floor to its master', async () => {
  const db = new PGlite();
  const repo = createRepository(db);
  const service = createService(repo);
  try {
    await db.exec(fs.readFileSync('database.sql', 'utf8'));
    await db.exec("INSERT INTO iot_masters(master_identifier) VALUES('masterA')");
    const room = await service.createRoom({ masterId: 'masterA', room_name: 'Room A' });
    assert.equal(room.room_code, 'masterA');
    const setup = { room_id: room.room_id, floor_number: 1, floor_name: 'Floor 1', node_address: 7, misting_ssr_channel: 2 };
    const floor = await service.map(null, setup);
    assert.equal(floor.room_id, room.room_id);
    assert.equal(floor.node_address, 7);
    await assert.rejects(service.map(null, { ...setup, floor_number: 2, misting_ssr_channel: 3 }), { code: '23505' });
    await assert.rejects(service.map(null, { ...setup, room_id: 999 }), { statusCode: 404 });
    const unmapped = await repo.one("INSERT INTO cultivation_rooms(room_code,room_name) VALUES('R','R') RETURNING room_id");
    await assert.rejects(service.map(null, { ...setup, room_id: unmapped.room_id }), { statusCode: 409 });
    const other = await service.createRoom({ masterId: 'masterB', room_name: 'Room B' });
    const otherFloor = await service.map(null, { ...setup, room_id: other.room_id });
    assert.notEqual(floor.master_id, otherFloor.master_id);
    await assert.rejects(service.map(null, { ...setup, master_id: otherFloor.master_id }), { statusCode: 409 });
    await repo.one("INSERT INTO iot_masters(master_identifier,cultivation_room_id) VALUES('legacy',$1)", [room.room_id]);
    const nextFloor = { ...setup, floor_number: 2, node_address: 8, misting_ssr_channel: 3 };
    await assert.rejects(service.map(null, nextFloor), { statusCode: 409 });
    assert.equal((await service.map(null, { ...nextFloor, master_id: floor.master_id })).master_id, floor.master_id);
    await assert.rejects(service.createRoom({ masterId: 'legacy', room_name: 'Duplicate' }), { statusCode: 409 });
    assert.equal(await repo.one("SELECT 1 FROM cultivation_rooms WHERE room_code='legacy'"), undefined);
    repo.lockFloor = (id, work) => work(); // PGlite uses one connection.
    await assert.rejects(service.deleteRoom(other.room_id), { statusCode: 409 });
    await repo.rows('UPDATE cultivation_floors SET total_rows=1,total_columns=1 WHERE floor_id=$1', [otherFloor.floor_id]);
    await service.generateTrays(otherFloor.floor_id);
    await assert.rejects(service.deleteFloor(otherFloor.floor_id), { statusCode: 409 });
    await service.deleteTrays(otherFloor.floor_id);
    await service.deleteFloor(otherFloor.floor_id);
    await assert.rejects(service.deleteFloor(otherFloor.floor_id), { statusCode: 404 });
    await repo.rows("INSERT INTO cultivation_trays(room_id,tray_code) VALUES($1,'loose')", [other.room_id]);
    await assert.rejects(service.deleteRoom(other.room_id), { statusCode: 409 });
    assert.equal((await repo.one('SELECT cultivation_room_id FROM iot_masters WHERE id=$1', [otherFloor.master_id])).cultivation_room_id, other.room_id);
    await repo.rows("DELETE FROM cultivation_trays WHERE tray_code='loose'");
    await service.deleteRoom(other.room_id);
    assert.equal((await repo.one('SELECT cultivation_room_id FROM iot_masters WHERE id=$1', [otherFloor.master_id])).cultivation_room_id, null);
    await assert.rejects(service.deleteRoom(other.room_id), { statusCode: 404 });
  } finally {
    await db.close();
  }
});
