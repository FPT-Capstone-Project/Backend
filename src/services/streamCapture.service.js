const { spawn } = require('node:child_process');
const ffmpegPath = require('ffmpeg-static');
const AppError = require('../utils/app-error');

const FRAME_MAX_BYTES = 10 * 1024 * 1024;
const FFMPEG_DIAGNOSTIC_MAX_BYTES = 8192;
const FFMPEG_DIAGNOSTIC_MAX_LENGTH = 500;
const FRAME_TIMEOUT_MS = 30000;
const INPUT_READ_TIMEOUT_US = 20000000;

function sanitizeFfmpegDiagnostic(value) {
  return value
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[stream URL]')
    .replace(/\b(token|access_token|signature|password|secret|api_key)\b\s*[:=]\s*[^&,\s]+/gi, '$1=[redacted]')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, FFMPEG_DIAGNOSTIC_MAX_LENGTH);
}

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
      '-threads',
      '1',
      '-i',
      url.toString(),
      '-map',
      '0:v:0',
      '-frames:v',
      '1',
      '-threads',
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
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks = [];
    const diagnosticChunks = [];
    let size = 0;
    let diagnosticSize = 0;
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
    child.stderr.on('data', (chunk) => {
      if (diagnosticSize >= FFMPEG_DIAGNOSTIC_MAX_BYTES) return;
      const boundedChunk = chunk.subarray(
        0,
        FFMPEG_DIAGNOSTIC_MAX_BYTES - diagnosticSize,
      );
      diagnosticChunks.push(boundedChunk);
      diagnosticSize += boundedChunk.length;
    });
    child.on('error', () => {
      finish(new AppError('Unable to start FFmpeg for Imou HD stream capture', 502));
    });
    child.on('close', (code, signal) => {
      if (code !== 0 || size === 0) {
        const diagnostic = sanitizeFfmpegDiagnostic(
          Buffer.concat(diagnosticChunks, diagnosticSize).toString('utf8'),
        );
        const exitReason = code === null
          ? `FFmpeg was terminated${signal ? ` by ${signal}` : ' without an exit status'}`
          : `FFmpeg exited with code ${code}`;
        const reason = code === null && diagnostic
          ? `${exitReason}: ${diagnostic}`
          : diagnostic || exitReason;
        finish(new AppError(
          `Unable to capture a frame from the Imou HD stream: ${reason}`,
          502,
        ));
        return;
      }
      finish(null, Buffer.concat(chunks, size));
    });
  });
}

module.exports = { captureJpegFrame };
