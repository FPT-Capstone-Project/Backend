const { spawn } = require('node:child_process');
const ffmpegPath = require('ffmpeg-static');
const AppError = require('../utils/app-error');

const FRAME_MAX_BYTES = 10 * 1024 * 1024;
const FRAME_TIMEOUT_MS = 30000;
const INPUT_READ_TIMEOUT_US = 20000000;

function captureJpegFrame(streamUrl, spawnProcess = spawn, executable = ffmpegPath) {
  let url;
  try {
    url = new URL(streamUrl);
  } catch {
    throw new AppError('Imou HD stream URL is invalid', 502);
  }
  if (url.protocol !== 'https:') {
    throw new AppError('Imou HD stream URL must use HTTPS', 502);
  }
  if (!executable) {
    throw new AppError('FFmpeg is not available on this server', 503);
  }

  return new Promise((resolve, reject) => {
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-rw_timeout',
      String(INPUT_READ_TIMEOUT_US),
      '-i',
      url.toString(),
      '-map',
      '0:v:0',
      '-frames:v',
      '1',
      '-q:v',
      '2',
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      'pipe:1',
    ];
    const child = spawnProcess(executable, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const chunks = [];
    let size = 0;
    let settled = false;
    const timer = setTimeout(() => {
      child.kill();
      finish(new AppError('Timed out while capturing an Imou HD stream frame', 502));
    }, FRAME_TIMEOUT_MS);

    function finish(error, frame) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(frame);
    }

    child.stdout.on('data', (chunk) => {
      size += chunk.length;
      if (size > FRAME_MAX_BYTES) {
        child.kill();
        finish(new AppError('Imou HD stream frame exceeds the 10 MB limit', 502));
        return;
      }
      chunks.push(chunk);
    });
    child.on('error', () => {
      finish(new AppError('Unable to start FFmpeg for Imou HD stream capture', 502));
    });
    child.on('close', (code) => {
      if (code !== 0 || size === 0) {
        finish(new AppError('Unable to capture a frame from the Imou HD stream', 502));
        return;
      }
      finish(null, Buffer.concat(chunks, size));
    });
  });
}

module.exports = { captureJpegFrame };
