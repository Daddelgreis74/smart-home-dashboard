const express = require('express');
const crypto = require('crypto');
const fileStore = require('../utils/fileStore');
const { cleanName } = require('../utils/validation');
const {
  GO2RTC_HOST,
  GO2RTC_PORT,
  isRtspUrl,
  maskRtspUrl,
  streamNameForCamera,
  syncCameraStream,
  removeCameraStream,
  getStatus
} = require('../services/go2rtcService');

const router = express.Router();

function maskCameraForClient(camera) {
  const cam = { ...camera };
  if (cam.ptzPass) {
    cam.ptzPass = '********';
  }
  cam.privacy = cam.privacy === true;
  cam.hasPrivacyPin = Boolean(cam.privacyPin);
  cam.privacyPin = cam.privacyPin ? '********' : '';
  const rtsp = isRtspUrl(cam.url);
  cam.isRtsp = rtsp;
  if (rtsp) {
    cam.url = maskRtspUrl(cam.url);
  }
  return cam;
}

router.get('/', (req, res) => {
  res.json(fileStore.camerasRAM.map(maskCameraForClient));
});

router.get('/go2rtc/status', (req, res) => {
  res.json(getStatus());
});

router.get('/stream/:id', async (req, res) => {
  try {
    const id = String(req.params.id);
    const camera = fileStore.camerasRAM.find(c => c.id === id);
    if (!camera) {
      return res.status(404).send('Kamera nicht gefunden.');
    }

    let streamUrl = camera.url;

    // SSRF Check: Ensure the host is a private/local IP or hostname
    try {
      const parsedUrl = new URL(streamUrl);
      const host = parsedUrl.hostname;
      const { isPrivateIPv4 } = require('../utils/validation');
      const isLocal = isPrivateIPv4(host) || 
                      host === 'localhost' || 
                      host.endsWith('.local') || 
                      host.endsWith('.lan') || 
                      host.endsWith('.fritz.box');
      if (!isLocal) {
        return res.status(403).send('Zugriff verweigert: Nur private/lokale Adressen erlaubt.');
      }
    } catch(err) {
      return res.status(400).send('Ungültige Stream-URL.');
    }

    if (isRtspUrl(streamUrl)) {
      await syncCameraStream(camera);
      const endpoint = (camera.interval > 0 || req.query.snapshot === '1') ? 'frame.jpeg' : 'stream.mjpeg';
      streamUrl = `http://${GO2RTC_HOST}:${GO2RTC_PORT}/api/${endpoint}?src=${encodeURIComponent(streamNameForCamera(camera.id))}`;
    }

    const http = require('http');
    const https = require('https');
    const httpClient = streamUrl.toLowerCase().startsWith('https') ? https : http;

    const options = {};
    if (streamUrl.toLowerCase().startsWith('https')) {
      options.rejectUnauthorized = false;
    }

    // Forward request to camera/Go2RTC with timeout
    const clientReq = httpClient.get(streamUrl, options, (clientRes) => {
      const contentType = clientRes.headers['content-type'] || '';
      const isMJPEG = contentType.toLowerCase().includes('multipart/x-mixed-replace');

      let bytesReceived = 0;
      const maxSnapshotBytes = 10 * 1024 * 1024; // Limit snapshots to 10MB to prevent memory exhaustion

      // Set response headers to match the camera stream headers
      res.writeHead(clientRes.statusCode, clientRes.headers);

      clientRes.on('data', (chunk) => {
        if (!isMJPEG) {
          bytesReceived += chunk.length;
          if (bytesReceived > maxSnapshotBytes) {
            console.warn(`[Camera Proxy Warning] Snapshot data limit exceeded for ${camera.name}. Closing connection.`);
            clientRes.destroy();
            res.end();
            return;
          }
        }
        res.write(chunk);
      });

      clientRes.on('end', () => {
        res.end();
      });
    });

    // Set connection timeout to 10 seconds to avoid hanging sockets
    clientReq.setTimeout(10000, () => {
      console.warn(`[Camera Proxy Timeout] Connection timed out after 10s for ${camera.name}`);
      clientReq.destroy();
      if (!res.headersSent) {
        res.status(504).send('Zeitüberschreitung bei der Verbindung zur Kamera.');
      }
    });

    clientReq.on('error', (err) => {
      console.error(`[Camera Proxy Error] Failed to fetch stream for ${camera.name}:`, err.message);
      if (!res.headersSent) {
        res.status(502).send('Verbindung zur Kamera fehlgeschlagen.');
      }
    });

    // Close the upstream connection if the client aborts the request
    req.on('close', () => {
      clientReq.destroy();
    });
  } catch(e) {
    console.error('[Camera Proxy Exception]:', e.message);
    if (!res.headersSent) {
      res.status(500).send('Interner Serverfehler im Kamera-Proxy.');
    }
  }
});

router.post('/', (req, res) => {
  try {
    const { id, name, url, interval, ptz, ptzHost, ptzPort, ptzUser, ptzPass, privacy, privacyPin } = req.body;
    const cleanId = String(id || Date.now());
    const cleanN = cleanName(name, 'Kamera');
    const cleanU = String(url || '').trim().slice(0, 800);
    if (!/^(https?|rtsps?):\/\//i.test(cleanU)) {
      return res.status(400).json({ success: false, error: 'Ungültige Kamera-URL. Muss mit http://, https:// oder rtsp:// beginnen.' });
    }

    // SSRF Check: Validate host of the saved camera URL
    const { isPrivateIPv4 } = require('../utils/validation');
    try {
      const parsedUrl = new URL(cleanU);
      const host = parsedUrl.hostname;
      const isLocal = isPrivateIPv4(host) || 
                      host === 'localhost' || 
                      host.endsWith('.local') || 
                      host.endsWith('.lan') || 
                      host.endsWith('.fritz.box');
      if (!isLocal) {
        return res.status(400).json({ success: false, error: 'Kamera-URL muss eine private/lokale Adresse sein (z.B. lokale IP oder .local-Domain).' });
      }
    } catch(err) {
      return res.status(400).json({ success: false, error: 'Ungültige Kamera-URL Struktur.' });
    }

    const cleanI = Math.max(0, Number(interval || 0));
    const cleanPtz = ptz === true;
    const cleanPtzHost = String(ptzHost || '').trim().slice(0, 100);
    const cleanPtzPort = Math.min(65535, Math.max(1, Number(ptzPort || 2020)));
    const cleanPtzUser = String(ptzUser || '').trim().slice(0, 100);
    let finalPtzPass = String(ptzPass || '').slice(0, 200);

    if (cleanPtzHost) {
      const isPtzLocal = isPrivateIPv4(cleanPtzHost) || 
                          cleanPtzHost === 'localhost' || 
                          cleanPtzHost.endsWith('.local') || 
                          cleanPtzHost.endsWith('.lan') || 
                          cleanPtzHost.endsWith('.fritz.box');
      if (!isPtzLocal) {
        return res.status(400).json({ success: false, error: 'PTZ-Host muss eine private/lokale Adresse sein.' });
      }
    }

    const camerasRAM = fileStore.camerasRAM;
    const index = camerasRAM.findIndex(c => c.id === cleanId);

    if (finalPtzPass === '********') {
      const existingCam = index >= 0 ? camerasRAM[index] : null;
      finalPtzPass = existingCam ? (existingCam.ptzPass || '') : '';
    }

    const cleanPrivacy = privacy === true;
    let finalPrivacyPin = String(privacyPin || '').trim().slice(0, 12);
    if (finalPrivacyPin === '********') {
      const existingCam = index >= 0 ? camerasRAM[index] : null;
      finalPrivacyPin = existingCam ? (existingCam.privacyPin || '') : '';
    }
    if (cleanPrivacy && !finalPrivacyPin) {
      return res.status(400).json({ success: false, error: 'Bitte eine PIN für den Privatsphäre-Modus festlegen.' });
    }

    let finalUrl = cleanU;
    if (index >= 0 && isRtspUrl(cleanU) && cleanU.includes(':****@')) {
      finalUrl = camerasRAM[index].url;
    }

    const camera = {
      id: cleanId,
      name: cleanN,
      url: finalUrl,
      interval: cleanI,
      ptz: cleanPtz,
      ptzHost: cleanPtzHost,
      ptzPort: cleanPtzPort,
      ptzUser: cleanPtzUser,
      ptzPass: finalPtzPass,
      privacy: cleanPrivacy,
      privacyPin: cleanPrivacy ? finalPrivacyPin : ''
    };

    if (index >= 0) {
      camerasRAM[index] = camera;
    } else {
      camerasRAM.push(camera);
    }

    fileStore.saveCameras(camerasRAM);

    if (isRtspUrl(camera.url)) {
      syncCameraStream(camera, true).catch(() => {});
    } else {
      removeCameraStream(camera.id).catch(() => {});
    }

    res.json({ success: true, camera: maskCameraForClient(camera) });

    const io = req.app.get('io');
    if (io) {
      io.emit('cameras-updated', camerasRAM.map(maskCameraForClient));
    }
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/unlock/:id', (req, res) => {
  try {
    const id = String(req.params.id);
    const camera = fileStore.camerasRAM.find(c => c.id === id);
    if (!camera) {
      return res.status(404).json({ success: false, error: 'Kamera nicht gefunden.' });
    }

    if (!camera.privacy || !camera.privacyPin) {
      return res.json({ success: true });
    }

    const providedBuf = Buffer.from(String(req.body?.pin || '').trim(), 'utf8');
    const expectedBuf = Buffer.from(String(camera.privacyPin), 'utf8');
    const isMatch = providedBuf.length === expectedBuf.length &&
                    crypto.timingSafeEqual(providedBuf, expectedBuf);

    if (!isMatch) {
      return res.status(403).json({ success: false, error: 'Falsche PIN.' });
    }

    return res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/ptz/:id', async (req, res) => {
  try {
    const id = String(req.params.id);
    const camera = fileStore.camerasRAM.find(c => c.id === id);
    if (!camera) {
      return res.status(404).json({ success: false, error: 'Kamera nicht gefunden.' });
    }

    if (!camera.ptz) {
      return res.status(400).json({ success: false, error: 'PTZ ist für diese Kamera nicht aktiviert.' });
    }

    const { direction, speed = 0.5, timeout = 1, durationMs, continuous = false } = req.body;
    if (!['up', 'down', 'left', 'right', 'stop'].includes(direction)) {
      return res.status(400).json({ success: false, error: 'Ungültige Bewegungsrichtung.' });
    }

    const parsedUrl = new URL(camera.url);
    const host = camera.ptzHost || parsedUrl.hostname;
    const port = camera.ptzPort || 2020;

    // SSRF Check: Defense in depth to ensure host is private/local
    const { isPrivateIPv4 } = require('../utils/validation');
    const isHostLocal = isPrivateIPv4(host) || 
                        host === 'localhost' || 
                        host.endsWith('.local') || 
                        host.endsWith('.lan') || 
                        host.endsWith('.fritz.box');
    if (!isHostLocal) {
      return res.status(400).json({ success: false, error: 'PTZ-Host muss eine private/lokale Adresse sein.' });
    }

    // Helper: Legacy unauthenticated Thingino HTTP Motor API fallback
    const tryThinginoMotor = async () => {
      const http = require('http');
      let stepX = 0;
      let stepY = 0;
      const stepMagnitude = 300;
      if (direction === 'left') stepX = -stepMagnitude;
      if (direction === 'right') stepX = stepMagnitude;
      if (direction === 'up') stepY = 200;
      if (direction === 'down') stepY = -200;

      if (direction === 'stop') return true;

      const thinginoUrl = `http://${host}/x/json-motor.cgi?d=g&x=${stepX}&y=${stepY}`;
      return new Promise((resolve, reject) => {
        const req = http.get(thinginoUrl, { timeout: 3000 }, (resp) => {
          let body = '';
          resp.on('data', (chunk) => {
            if (body.length < 4096) body += chunk.toString('utf8');
          });
          resp.on('end', () => {
            if (resp.statusCode === 200 && !/"error"\s*:/.test(body)) {
              resolve(true);
            } else {
              reject(new Error(`Thingino returned HTTP ${resp.statusCode}`));
            }
          });
        });
        req.on('error', reject);
        req.on('timeout', () => { req.destroy(); reject(new Error('Thingino timeout')); });
      });
    };

    // Only try unauthenticated legacy Thingino CGI first when port 80 is set without ONVIF credentials.
    // Thingino 2+ requires API-Key/session for /x/json-motor.cgi and works reliably via authenticated ONVIF on port 80.
    const hasPtzCreds = Boolean(camera.ptzUser || camera.ptzPass);
    if (port === 80 && !hasPtzCreds) {
      try {
        await tryThinginoMotor();
        return res.json({ success: true, direction, type: 'thingino' });
      } catch (e) {
        console.warn('[Thingino PTZ Attempt Failed, trying ONVIF]:', e.message);
      }
    }

    // Try standard ONVIF
    try {
      const onvif = require('node-onvif');
      if (onvif._OnvifSoap && typeof onvif._OnvifSoap.HTTP_TIMEOUT !== 'undefined') {
        onvif._OnvifSoap.HTTP_TIMEOUT = 5000;
      }
      const device = new onvif.OnvifDevice({
        xaddr: `http://${host}:${port}/onvif/device_service`,
        user: camera.ptzUser || '',
        pass: camera.ptzPass || ''
      });

      await device.init();

      if (direction === 'stop') {
        await device.ptzStop();
        return res.json({ success: true, action: 'stop', type: 'onvif' });
      }

      const moveSpeed = { x: 0, y: 0, z: 0 };
      const s = Math.min(1.0, Math.max(0.1, Number(speed) || 0.5));
      if (direction === 'left') moveSpeed.x = -s;
      if (direction === 'right') moveSpeed.x = s;
      if (direction === 'up') moveSpeed.y = s;
      if (direction === 'down') moveSpeed.y = -s;

      const moveDurationMs = Math.min(2000, Math.max(150, Number(durationMs) || 350));
      await device.ptzMove({
        speed: moveSpeed,
        timeout: Math.min(5, Math.max(0.5, Number(timeout) || 1))
      });

      // Many ONVIF cameras (including Thingino) ignore the SOAP ContinuousMove Timeout
      // and keep moving until an explicit Stop command is sent.
      if (continuous !== true) {
        await new Promise((resolve) => setTimeout(resolve, moveDurationMs));
        try {
          await device.ptzStop();
        } catch (stopErr) {
          console.warn('[ONVIF PTZ Stop Warning]:', stopErr.message);
        }
      }

      return res.json({ success: true, direction, type: 'onvif', stopped: continuous !== true });
    } catch (onvifErr) {
      // ONVIF failed - try Thingino motor fallback
      try {
        await tryThinginoMotor();
        return res.json({ success: true, direction, type: 'thingino-fallback' });
      } catch (thinginoErr) {
        throw new Error(`ONVIF (${onvifErr.message}) and Thingino (${thinginoErr.message}) both failed`);
      }
    }
  } catch (err) {
    console.error('[Camera PTZ Error]:', err.message);
    res.status(500).json({ success: false, error: err.message || 'PTZ-Steuerung fehlgeschlagen.' });
  }
});

router.delete('/:id', (req, res) => {
  try {
    const id = String(req.params.id);
    const camerasRAM = fileStore.camerasRAM;
    const index = camerasRAM.findIndex(c => c.id === id);
    if (index >= 0) {
      camerasRAM.splice(index, 1);
      fileStore.saveCameras(camerasRAM);
      removeCameraStream(id).catch(() => {});
      res.json({ success: true });

      const io = req.app.get('io');
      if (io) {
        io.emit('cameras-updated', camerasRAM.map(maskCameraForClient));
      }
    } else {
      res.status(404).json({ success: false, error: 'Kamera nicht gefunden.' });
    }
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;

