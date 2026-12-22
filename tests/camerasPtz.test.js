const express = require('express');
const request = require('supertest');

const mockInit = jest.fn();
const mockPtzMove = jest.fn();
const mockPtzStop = jest.fn();

jest.mock('node-onvif', () => ({
  _OnvifSoap: { HTTP_TIMEOUT: 5000 },
  OnvifDevice: jest.fn().mockImplementation(() => ({
    init: mockInit,
    ptzMove: mockPtzMove,
    ptzStop: mockPtzStop
  }))
}));

const mockFileStore = {
  camerasRAM: [],
  saveCameras: jest.fn()
};

jest.mock('../src/utils/fileStore', () => mockFileStore);

const camerasRouter = require('../src/routes/cameras');

describe('Camera PTZ ONVIF auto-stop behavior', () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    mockInit.mockResolvedValue({ Model: 'tplink_tapo_c200' });
    mockPtzMove.mockResolvedValue();
    mockPtzStop.mockResolvedValue();

    mockFileStore.camerasRAM = [
      {
        id: 'cam-thingino',
        name: 'Flur-Kamera',
        url: 'http://192.168.178.100:8080/stream/1',
        ptz: true,
        ptzHost: '192.168.178.101',
        ptzPort: 80,
        ptzUser: 'thingino',
        ptzPass: 'thingino'
      }
    ];

    app = express();
    app.use(express.json());
    app.use('/api/cameras', camerasRouter);
  });

  test('calls ptzMove followed by ptzStop automatically for single-step clicks (Thingino/ONVIF)', async () => {
    const res = await request(app)
      .post('/api/cameras/ptz/cam-thingino')
      .send({ direction: 'right', durationMs: 150 })
      .expect(200);

    expect(res.body).toMatchObject({
      success: true,
      direction: 'right',
      type: 'onvif',
      stopped: true
    });
    expect(mockInit).toHaveBeenCalledTimes(1);
    expect(mockPtzMove).toHaveBeenCalledWith({
      speed: { x: 0.5, y: 0, z: 0 },
      timeout: 1
    });
    expect(mockPtzStop).toHaveBeenCalledTimes(1);
    expect(mockPtzMove.mock.invocationCallOrder[0]).toBeLessThan(
      mockPtzStop.mock.invocationCallOrder[0]
    );
  });

  test('calls only ptzStop when direction is stop', async () => {
    const res = await request(app)
      .post('/api/cameras/ptz/cam-thingino')
      .send({ direction: 'stop' })
      .expect(200);

    expect(res.body).toMatchObject({
      success: true,
      action: 'stop',
      type: 'onvif'
    });
    expect(mockPtzMove).not.toHaveBeenCalled();
    expect(mockPtzStop).toHaveBeenCalledTimes(1);
  });

  test('skips auto-stop when continuous mode is explicitly requested', async () => {
    const res = await request(app)
      .post('/api/cameras/ptz/cam-thingino')
      .send({ direction: 'left', continuous: true })
      .expect(200);

    expect(res.body).toMatchObject({
      success: true,
      direction: 'left',
      type: 'onvif',
      stopped: false
    });
    expect(mockPtzMove).toHaveBeenCalledTimes(1);
    expect(mockPtzStop).not.toHaveBeenCalled();
  });
});
