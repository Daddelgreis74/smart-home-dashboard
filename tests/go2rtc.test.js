const request = require('supertest');
const express = require('express');
const fileStore = require('../src/utils/fileStore');
const camerasRouter = require('../src/routes/cameras');
const {
  isRtspUrl,
  maskRtspUrl,
  streamNameForCamera
} = require('../src/services/go2rtcService');
const { sanitizeCameras } = require('../src/utils/validation');

describe('go2rtc service & RTSP camera API', () => {
  let app;
  let originalCameras;

  beforeAll(() => {
    originalCameras = [...fileStore.camerasRAM];
    jest.spyOn(fileStore, 'saveCameras').mockImplementation(() => {});

    app = express();
    app.use(express.json());
    app.use('/api/cameras', camerasRouter);
  });

  afterEach(() => {
    fileStore.camerasRAM.length = 0;
    fileStore.camerasRAM.push(...originalCameras);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  test('helper functions detect RTSP URLs, mask credentials, and sanitize stream names', () => {
    expect(isRtspUrl('rtsp://192.168.178.50:554/stream1')).toBe(true);
    expect(isRtspUrl('rtsps://user:pass@192.168.178.50/live')).toBe(true);
    expect(isRtspUrl('http://192.168.178.50/mjpeg')).toBe(false);

    expect(maskRtspUrl('rtsp://admin:secret@192.168.178.50:554/stream1'))
      .toBe('rtsp://admin:****@192.168.178.50:554/stream1');
    expect(maskRtspUrl('rtsp://192.168.178.50:554/stream1'))
      .toBe('rtsp://192.168.178.50:554/stream1');
    expect(maskRtspUrl('http://192.168.178.50/mjpeg'))
      .toBe('http://192.168.178.50/mjpeg');

    expect(streamNameForCamera('cam-123.test')).toBe('cam_cam-123_test');
  });

  test('POST /api/cameras accepts local RTSP URL, masks password, and keeps real password in RAM', async () => {
    const res = await request(app)
      .post('/api/cameras')
      .send({
        id: 'rtsp-cam-1',
        name: 'Garten RTSP',
        url: 'rtsp://admin:secret@192.168.178.50:554/stream1',
        interval: 0
      })
      .expect(200);

    expect(res.body.success).toBe(true);
    expect(res.body.camera.isRtsp).toBe(true);
    expect(res.body.camera.url).toBe('rtsp://admin:****@192.168.178.50:554/stream1');

    const stored = fileStore.camerasRAM.find((c) => c.id === 'rtsp-cam-1');
    expect(stored).toBeDefined();
    expect(stored.url).toBe('rtsp://admin:secret@192.168.178.50:554/stream1');

    // Updating camera with masked URL should preserve the original RTSP password
    const updateRes = await request(app)
      .post('/api/cameras')
      .send({
        id: 'rtsp-cam-1',
        name: 'Garten RTSP Neu',
        url: 'rtsp://admin:****@192.168.178.50:554/stream1',
        interval: 0
      })
      .expect(200);

    expect(updateRes.body.camera.url).toBe('rtsp://admin:****@192.168.178.50:554/stream1');
    expect(fileStore.camerasRAM.find((c) => c.id === 'rtsp-cam-1').url)
      .toBe('rtsp://admin:secret@192.168.178.50:554/stream1');
  });

  test('POST /api/cameras rejects public RTSP URLs (SSRF protection)', async () => {
    const res = await request(app)
      .post('/api/cameras')
      .send({
        name: 'Public RTSP Cam',
        url: 'rtsp://8.8.8.8:554/stream1'
      })
      .expect(400);

    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain('Kamera-URL muss eine private/lokale Adresse sein');
  });

  test('GET /api/cameras/go2rtc/status returns available and running booleans', async () => {
    const res = await request(app)
      .get('/api/cameras/go2rtc/status')
      .expect(200);

    expect(typeof res.body.available).toBe('boolean');
    expect(typeof res.body.running).toBe('boolean');
  });

  test('sanitizeCameras preserves local rtsp/rtsps URLs and strips public rtsp URLs', () => {
    const result = sanitizeCameras([
      { id: 'c1', name: 'Local RTSP', url: 'rtsp://user:pass@192.168.178.50:554/stream1' },
      { id: 'c2', name: 'Local RTSPS', url: 'rtsps://192.168.178.51:322/live' },
      { id: 'c3', name: 'Public RTSP', url: 'rtsp://8.8.8.8:554/stream1' },
      { id: 'c4', name: 'Local HTTP', url: 'http://192.168.178.52/mjpeg' }
    ]);

    expect(result.map((c) => c.id)).toEqual(['c1', 'c2', 'c4']);
    expect(result[0].url).toBe('rtsp://user:pass@192.168.178.50:554/stream1');
  });
});
