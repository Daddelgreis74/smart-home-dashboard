const request = require('supertest');
const express = require('express');
const fileStore = require('../src/utils/fileStore');
const camerasRouter = require('../src/routes/cameras');
const { sanitizeCameras } = require('../src/utils/validation');

describe('Camera Privacy Mode & PIN Protection', () => {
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

  test('sanitizeCameras preserves privacy and privacyPin fields', () => {
    const result = sanitizeCameras([
      { id: 'p1', name: 'Schlafzimmer', url: 'http://192.168.178.50/mjpeg', privacy: true, privacyPin: '1234' },
      { id: 'p2', name: 'Flur', url: 'http://192.168.178.51/mjpeg' }
    ]);

    expect(result[0].privacy).toBe(true);
    expect(result[0].privacyPin).toBe('1234');
    expect(result[1].privacy).toBe(false);
    expect(result[1].privacyPin).toBe('');
  });

  test('POST /api/cameras requires a PIN when privacy mode is enabled', async () => {
    const res = await request(app)
      .post('/api/cameras')
      .send({
        name: 'Privat Cam',
        url: 'http://192.168.178.50/mjpeg',
        privacy: true,
        privacyPin: ''
      })
      .expect(400);

    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain('PIN');
  });

  test('POST /api/cameras masks privacyPin, preserves it on edit, and unlocks only with matching PIN', async () => {
    const createRes = await request(app)
      .post('/api/cameras')
      .send({
        id: 'priv-cam-1',
        name: 'Wohnzimmer',
        url: 'http://192.168.178.60/mjpeg',
        privacy: true,
        privacyPin: '4321'
      })
      .expect(200);

    expect(createRes.body.camera.privacy).toBe(true);
    expect(createRes.body.camera.hasPrivacyPin).toBe(true);
    expect(createRes.body.camera.privacyPin).toBe('********');

    // Update name with masked PIN -> should preserve 4321
    await request(app)
      .post('/api/cameras')
      .send({
        id: 'priv-cam-1',
        name: 'Wohnzimmer Neu',
        url: 'http://192.168.178.60/mjpeg',
        privacy: true,
        privacyPin: '********'
      })
      .expect(200);

    // Wrong PIN -> 403
    const wrongRes = await request(app)
      .post('/api/cameras/unlock/priv-cam-1')
      .send({ pin: '9999' })
      .expect(403);
    expect(wrongRes.body.success).toBe(false);

    // Correct PIN -> 200
    const okRes = await request(app)
      .post('/api/cameras/unlock/priv-cam-1')
      .send({ pin: '4321' })
      .expect(200);
    expect(okRes.body.success).toBe(true);
  });
});
