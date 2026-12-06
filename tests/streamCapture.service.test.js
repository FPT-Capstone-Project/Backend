const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { captureJpegFrame } = require('../src/services/streamCapture.service');

function createChildProcess(onSpawn) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => {
    child.killed = true;
  };
  onSpawn(child);
  return child;
}

test('captures one JPEG frame from an HTTPS stream using FFmpeg', async () => {
  const frame = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  let command;
  const spawnProcess = (executable, args, options) => {
    command = { executable, args, options };
    return createChildProcess((child) => {
      process.nextTick(() => {
        child.stdout.end(frame);
        child.emit('close', 0);
      });
    });
  };

  assert.deepEqual(
    await captureJpegFrame('https://stream.example/live.m3u8', spawnProcess, 'ffmpeg'),
    frame,
  );
  assert.equal(command.executable, 'ffmpeg');
  assert.equal(command.args[command.args.indexOf('-i') + 1], 'https://stream.example/live.m3u8');
  assert.equal(command.args[command.args.indexOf('-frames:v') + 1], '1');
  assert.equal(
    command.args.filter((value, index) => (
      value === '-threads' && command.args[index + 1] === '1'
    )).length,
    2,
  );
  assert.deepEqual(command.options.stdio, ['ignore', 'pipe', 'pipe']);
});

test('rejects non-HTTPS URLs before starting FFmpeg', async () => {
  let started = false;
  assert.throws(
    () => captureJpegFrame('http://stream.example/live.m3u8', () => { started = true; }, 'ffmpeg'),
    /must use HTTPS/,
  );
  assert.equal(started, false);
});

test('fails when FFmpeg exits without producing a frame', async () => {
  const spawnProcess = () => createChildProcess((child) => {
    process.nextTick(() => {
      child.stderr.end(
        'HTTP error 403 from https://stream.example/playlist.m3u8?token=private',
      );
      child.emit('close', 1);
    });
  });
  await assert.rejects(
    captureJpegFrame('https://stream.example/live.m3u8', spawnProcess, 'ffmpeg'),
    (error) => {
      assert.match(error.message, /HTTP error 403/);
      assert.doesNotMatch(error.message, /private|token=/);
      return true;
    },
  );
});

test('reports when FFmpeg is terminated by a signal', async () => {
  const spawnProcess = () => createChildProcess((child) => {
    process.nextTick(() => child.emit('close', null, 'SIGKILL'));
  });
  await assert.rejects(
    captureJpegFrame('https://stream.example/live.m3u8', spawnProcess, 'ffmpeg'),
    /terminated by SIGKILL/,
  );
});

test('stops FFmpeg and rejects when the frame exceeds the size limit', async () => {
  let childProcess;
  const spawnProcess = () => createChildProcess((child) => {
    childProcess = child;
    process.nextTick(() => child.stdout.write(Buffer.alloc(10 * 1024 * 1024 + 1)));
  });
  await assert.rejects(
    captureJpegFrame('https://stream.example/live.m3u8', spawnProcess, 'ffmpeg'),
    /exceeds the 10 MB limit/,
  );
  assert.equal(childProcess.killed, true);
});
