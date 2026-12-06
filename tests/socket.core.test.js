const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const { io: connect } = require('socket.io-client');
const { createSocketServer, initializeSocketServer, emitToUser,
  publishAutoRun, publishOrderUpdate, publishComplaintUpdate, publishCustomerConsultation } = require('../src/socket');

const JWT_SECRET = 'socket-core-test-secret';

function createToken(userId) {
  return jwt.sign({ sub: String(userId), roleId: 3 }, JWT_SECRET, { expiresIn: '1m' });
}

function waitForConnection(client) {
  return new Promise((resolve, reject) => {
    client.once('connect', resolve);
    client.once('connect_error', reject);
  });
}

function waitForConnectionError(client) {
  return new Promise((resolve) => client.once('connect_error', resolve));
}

test('authenticates sockets, assigns user identity and isolates user rooms', async () => {
  const server = http.createServer();
  const io = initializeSocketServer(server, {
    jwtSecret: JWT_SECRET,
    corsOrigins: ['*'],
    findUserById: async id => ({
      7: { user_id: 7, role_id: 3, status: 'ACTIVE', role_name: 'Customer' },
      9: { user_id: 9, role_id: 2, status: 'ACTIVE', role_name: 'Farm Operator' },
      10: { user_id: 10, role_id: 3, status: 'ACTIVE', role_name: 'Customer' },
    })[id],
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const clients = [];

  function makeClient(options = {}) {
    const client = connect(url, { transports: ['websocket'], reconnection: false, ...options });
    clients.push(client);
    return client;
  }

  try {
    const missingToken = makeClient();
    const missingTokenError = waitForConnectionError(missingToken);
    await assert.rejects(waitForConnection(missingToken), /Authentication required/);
    assert.match((await missingTokenError).message, /Authentication required/);

    const inactiveUser = makeClient({ auth: { token: createToken(8) } });
    const inactiveUserError = waitForConnectionError(inactiveUser);
    await assert.rejects(waitForConnection(inactiveUser), /Invalid or inactive user/);
    assert.match((await inactiveUserError).message, /Invalid or inactive user/);

    const customer = makeClient({ auth: { token: createToken(7) } });
    await waitForConnection(customer);
    const customerSocket = [...io.of('/').sockets.values()][0];
    assert.deepEqual(customerSocket.data.user, { userId: 7, roleId: 3, roleName: 'Customer' });
    assert.equal(customerSocket.rooms.has('user:7'), true);
    assert.equal(customerSocket.rooms.has('user:8'), false);

    const delivered = new Promise((resolve) => customer.once('private:update', resolve));
    emitToUser(7, 'private:update', { value: 'user-only' });
    assert.deepEqual(await delivered, { value: 'user-only' });

    const operator = makeClient({ auth: { token: createToken(9) } });
    const otherCustomer = makeClient({ auth: { token: createToken(10) } });
    await Promise.all([waitForConnection(operator), waitForConnection(otherCustomer)]);
    const recipients = [customer, operator, otherCustomer];
    const events = recipients.map(() => []);
    recipients.forEach((client, index) => client.onAny((name, payload) => {
      if (name !== 'end-of-test') events[index].push([name, payload]);
    }));
    publishOrderUpdate(7, 22);
    publishComplaintUpdate(7);
    publishCustomerConsultation(7, 31);
    publishAutoRun({ id: 17, floor_id: 2, status: 'FAULT', stop_reason: 'sensor offline' });
    // Socket.IO preserves ordering, including this final marker for each client.
    const flushed = recipients.map(client => new Promise(resolve => client.once('end-of-test', resolve)));
    io.emit('end-of-test');
    await Promise.all(flushed);
    const order = ['order:updated', { orderId: 22 }];
    const complaint = ['complaint:updated', {}];
    assert.deepEqual(events, [
      [order, complaint, ['consultation:created', { sessionId: 31 }]],
      [order, complaint, ['iot:auto.updated', { floorId: 2, runId: 17, status: 'FAULT', reason: 'sensor offline' }]],
      [],
    ]);
  } finally {
    for (const client of clients) client.close();
    await new Promise((resolve) => io.close(resolve));
  }
});

test('rejects invalid JWTs before looking up a user', async () => {
  let lookupCount = 0;
  const server = http.createServer();
  const io = createSocketServer(server, {
    jwtSecret: JWT_SECRET,
    corsOrigins: ['*'],
    findUserById: async () => { lookupCount += 1; return null; },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const client = connect(`http://127.0.0.1:${server.address().port}`, {
    auth: { token: 'not-a-valid-token' },
    transports: ['websocket'],
    reconnection: false,
  });

  try {
    const error = waitForConnectionError(client);
    await assert.rejects(waitForConnection(client), /Invalid or expired token/);
    assert.match((await error).message, /Invalid or expired token/);
    assert.equal(lookupCount, 0);
  } finally {
    client.close();
    await new Promise((resolve) => io.close(resolve));
  }
});

test('tracks online users across multiple sockets and exposes presence only to admins', async () => {
  const server = http.createServer();
  const users = {
    1: { user_id: 1, role_id: 1, status: 'ACTIVE', role_name: 'Admin' },
    7: { user_id: 7, role_id: 3, status: 'ACTIVE', role_name: 'Customer' },
  };
  const io = createSocketServer(server, {
    jwtSecret: JWT_SECRET,
    corsOrigins: ['*'],
    findUserById: async (userId) => users[userId] || null,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const clients = [];
  const makeClient = (userId) => {
    const client = connect(url, {
      auth: { token: createToken(userId) },
      transports: ['websocket'],
      reconnection: false,
    });
    clients.push(client);
    return client;
  };

  try {
    const customer = makeClient(7);
    await waitForConnection(customer);
    const admin = makeClient(1);
    const snapshot = new Promise((resolve) => admin.once('user:presence.snapshot', resolve));
    await waitForConnection(admin);
    assert.deepEqual((await snapshot).userIds.sort((a, b) => a - b), [1, 7]);

    let customerReceivedPresence = false;
    customer.on('user:presence.updated', () => { customerReceivedPresence = true; });
    const offline = new Promise((resolve) => {
      admin.on('user:presence.updated', (event) => {
        if (event.userId === 7 && event.online === false) resolve(event);
      });
    });
    const secondCustomerSocket = makeClient(7);
    await waitForConnection(secondCustomerSocket);
    customer.close();
    await new Promise(setImmediate);
    assert.equal(customerReceivedPresence, false);

    secondCustomerSocket.close();
    assert.deepEqual(await offline, { userId: 7, online: false });
    assert.equal(customerReceivedPresence, false);
  } finally {
    for (const client of clients) client.close();
    await new Promise((resolve) => io.close(resolve));
  }
});
