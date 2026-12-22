const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { DATA_DIR } = require('../config/env');
const fileStore = require('../utils/fileStore');
const { isPrivateIPv4 } = require('../utils/validation');

const GO2RTC_HOST = '127.0.0.1';
const GO2RTC_PORT = Number(process.env.GO2RTC_PORT || 1984);

let childProc = null;
let stopping = false;
let restartTimer = null;
let resolvedBinary = null;
const registeredStreams = new Map();

function isRtspUrl(url) {
  return /^rtsps?:\/\//i.test(String(url || '').trim());
}

function maskRtspUrl(url) {
  const raw = String(url || '').trim();
  if (!isRtspUrl(raw)) return raw;
  try {
    const parsed = new URL(raw);
    if (!parsed.password) return raw;
    // Mask password safely without altering encoding of the rest of the URL
    return raw.replace(/:([^:@/]+)@/, ':****@');
  } catch (err) {
    return raw.replace(/:([^:@/]+)@/, ':****@');
  }
}

function streamNameForCamera(camId) {
  return 'cam_' + String(camId).replace(/[^a-zA-Z0-9_-]/g, '_');
}

function isLocalHost(host) {
  const h = String(host || '').toLowerCase();
  return isPrivateIPv4(h) ||
    h === 'localhost' ||
    h.endsWith('.local') ||
    h.endsWith('.lan') ||
    h.endsWith('.fritz.box');
}

function findGo2rtcBinary() {
  if (resolvedBinary && fs.existsSync(resolvedBinary)) {
    return resolvedBinary;
  }
  const candidates = [
    process.env.GO2RTC_BIN,
    '/usr/local/bin/go2rtc',
    '/usr/bin/go2rtc',
    'go2rtc'
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      if (candidate !== 'go2rtc' && fs.existsSync(candidate)) {
        resolvedBinary = candidate;
        return candidate;
      }
    } catch (err) {
      // Ignore invalid paths
    }
  }
  return null;
}

function writeGo2rtcConfig() {
  const configPath = path.join(DATA_DIR, 'go2rtc.yaml');
  const yaml = [
    'api:',
    `  listen: "${GO2RTC_HOST}:${GO2RTC_PORT}"`,
    '  origin: "*"',
    'rtsp:',
    '  listen: ""',
    'webrtc:',
    '  listen: ""',
    'log:',
    '  level: warn',
    ''
  ].join('\n');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(configPath, yaml, 'utf8');
  return configPath;
}

function go2rtcApiRequest(method, apiPath, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: GO2RTC_HOST,
      port: GO2RTC_PORT,
      path: apiPath,
      method,
      timeout: timeoutMs
    }, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        if (body.length < 16384) body += chunk.toString('utf8');
      });
      res.on('end', () => {
        resolve({ statusCode: res.statusCode, body });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('go2rtc API timeout'));
    });
    req.end();
  });
}

async function waitForGo2rtc(maxWaitMs = 5000) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const res = await go2rtcApiRequest('GET', '/api', 1000);
      if (res.statusCode >= 200 && res.statusCode < 500) {
        return true;
      }
    } catch (err) {
      // Still starting
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function syncCameraStream(camera, force = false) {
  if (!camera || !isRtspUrl(camera.url)) return false;
  if (!force && registeredStreams.get(camera.id) === camera.url) {
    return true;
  }
  const name = streamNameForCamera(camera.id);
  const apiPath = `/api/streams?name=${encodeURIComponent(name)}&src=${encodeURIComponent(camera.url)}`;
  try {
    const res = await go2rtcApiRequest('PUT', apiPath, 3000);
    if (res.statusCode >= 200 && res.statusCode < 300) {
      registeredStreams.set(camera.id, camera.url);
      return true;
    }
    console.warn(`[go2rtc] Stream-Registrierung fehlgeschlagen (${name}): HTTP ${res.statusCode}`);
    return false;
  } catch (err) {
    console.warn(`[go2rtc] Stream-Registrierung fehlgeschlagen (${name}):`, err.message);
    return false;
  }
}

async function removeCameraStream(camId) {
  registeredStreams.delete(camId);
  const name = streamNameForCamera(camId);
  try {
    await go2rtcApiRequest('DELETE', `/api/streams?src=${encodeURIComponent(name)}`, 3000);
  } catch (err) {
    // Ignore cleanup errors when go2rtc is stopped or unavailable
  }
}

async function syncAllCameras(cameras) {
  if (!Array.isArray(cameras)) return;
  for (const cam of cameras) {
    if (isRtspUrl(cam.url)) {
      await syncCameraStream(cam);
    }
  }
}

function startProcess(binary, configPath) {
  if (stopping) return;
  registeredStreams.clear();
  try {
    const proc = spawn(binary, ['-config', configPath], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    childProc = proc;

    if (proc.stderr) {
      proc.stderr.on('data', (chunk) => {
        const msg = chunk.toString('utf8').trim();
        if (msg) console.warn('[go2rtc]', msg);
      });
    }

    proc.on('error', (err) => {
      console.error('[go2rtc] Prozessfehler:', err.message);
    });

    proc.on('exit', (code, signal) => {
      if (childProc === proc) childProc = null;
      if (!stopping) {
        console.warn(`[go2rtc] Beendet (code=${code}, signal=${signal}). Neustart in 3s...`);
        clearTimeout(restartTimer);
        restartTimer = setTimeout(() => startProcess(binary, configPath), 3000);
      }
    });
  } catch (err) {
    console.error('[go2rtc] Konnte Prozess nicht starten:', err.message);
  }
}

async function initGo2rtc() {
  const binary = findGo2rtcBinary();
  if (!binary) {
    console.log('[go2rtc] Binary nicht gefunden – RTSP-Streaming im Docker-Container verfügbar.');
    return false;
  }

  stopping = false;
  const configPath = writeGo2rtcConfig();
  startProcess(binary, configPath);

  const ready = await waitForGo2rtc(5000);
  if (ready) {
    console.log(`[go2rtc] Bereit auf http://${GO2RTC_HOST}:${GO2RTC_PORT}`);
    await syncAllCameras(fileStore.camerasRAM);
  } else {
    console.warn('[go2rtc] API nicht rechtzeitig erreichbar.');
  }
  return ready;
}

function stopGo2rtc() {
  stopping = true;
  registeredStreams.clear();
  clearTimeout(restartTimer);
  restartTimer = null;
  if (childProc && !childProc.killed) {
    try {
      childProc.kill('SIGTERM');
    } catch (err) {
      // Ignore
    }
  }
  childProc = null;
}

function getStatus() {
  return {
    available: Boolean(findGo2rtcBinary()),
    running: Boolean(childProc && !childProc.killed)
  };
}

function attachGo2rtcWsProxy(server) {
  server.on('upgrade', async (req, socket, head) => {
    const reqUrl = req.url || '';
    if (!reqUrl.startsWith('/api/cameras/ws/')) {
      // Do not interfere with Socket.io or other upgrade handlers
      return;
    }

    const rawId = reqUrl.slice('/api/cameras/ws/'.length).split('?')[0];
    const camId = decodeURIComponent(rawId || '');
    const camera = fileStore.camerasRAM.find((c) => c.id === camId);
    if (!camera || !isRtspUrl(camera.url)) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    try {
      const parsed = new URL(camera.url);
      if (!isLocalHost(parsed.hostname)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
    } catch (err) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    await syncCameraStream(camera);

    const streamName = streamNameForCamera(camera.id);
    const upstreamHeaders = {
      host: `${GO2RTC_HOST}:${GO2RTC_PORT}`,
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-version': req.headers['sec-websocket-version'] || '13',
      'sec-websocket-key': req.headers['sec-websocket-key']
    };
    if (req.headers['sec-websocket-protocol']) {
      upstreamHeaders['sec-websocket-protocol'] = req.headers['sec-websocket-protocol'];
    }

    const upstreamReq = http.request({
      host: GO2RTC_HOST,
      port: GO2RTC_PORT,
      path: `/api/ws?src=${encodeURIComponent(streamName)}`,
      method: 'GET',
      headers: upstreamHeaders
    });

    upstreamReq.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
      let responseHead = 'HTTP/1.1 101 Switching Protocols\r\n';
      for (let i = 0; i < upstreamRes.rawHeaders.length; i += 2) {
        responseHead += `${upstreamRes.rawHeaders[i]}: ${upstreamRes.rawHeaders[i + 1]}\r\n`;
      }
      responseHead += '\r\n';
      socket.write(responseHead);

      if (upstreamHead && upstreamHead.length > 0) {
        socket.write(upstreamHead);
      }
      if (head && head.length > 0) {
        upstreamSocket.write(head);
      }

      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);

      const cleanup = () => {
        if (!socket.destroyed) socket.destroy();
        if (!upstreamSocket.destroyed) upstreamSocket.destroy();
      };
      upstreamSocket.on('error', cleanup);
      socket.on('error', cleanup);
      upstreamSocket.on('close', cleanup);
      socket.on('close', cleanup);
    });

    upstreamReq.on('response', (upstreamRes) => {
      console.warn(`[go2rtc WS Proxy] Upstream rejected upgrade for ${streamName}: HTTP ${upstreamRes.statusCode}`);
      if (!socket.destroyed) {
        socket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
        socket.destroy();
      }
    });

    upstreamReq.on('error', (err) => {
      console.warn(`[go2rtc WS Proxy] Upstream error for ${streamName}:`, err.message);
      if (!socket.destroyed) {
        socket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
        socket.destroy();
      }
    });

    upstreamReq.end();
  });
}

module.exports = {
  GO2RTC_HOST,
  GO2RTC_PORT,
  isRtspUrl,
  maskRtspUrl,
  streamNameForCamera,
  findGo2rtcBinary,
  initGo2rtc,
  stopGo2rtc,
  getStatus,
  syncCameraStream,
  removeCameraStream,
  syncAllCameras,
  attachGo2rtcWsProxy
};
