const path = require('path');
const fs = require('fs');

const PORT = Number(process.env.PORT || 8443);
const HOST = process.env.HOST || '0.0.0.0';

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data');
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(DATA_DIR, 'uploads');

const TASMOTA_FILE = path.join(DATA_DIR, 'tasmota.json');
const RADIO_FILE = path.join(DATA_DIR, 'radio.json');
const CAMERAS_FILE = path.join(DATA_DIR, 'cameras.json');
const APPOINTMENTS_FILE = path.join(DATA_DIR, 'appointments.json');
const CALENDAR_ICS_FILE = path.join(DATA_DIR, 'calendar_ics.json');
const CALENDAR_ICS_DIR = path.join(UPLOAD_DIR, 'calendars');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const FRITZ_FILE = path.join(DATA_DIR, 'fritzbox.json');
const CALLS_LOG_FILE = path.join(DATA_DIR, 'fritzbox_calls.json');
const PRESENCE_FILE = path.join(DATA_DIR, 'presence.json');
const NOTE_FILE = path.join(DATA_DIR, 'sticky_note.json');

// Bereitet die Ordner vor
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(CALENDAR_ICS_DIR, { recursive: true });

module.exports = {
  PORT,
  HOST,
  DATA_DIR,
  UPLOAD_DIR,
  TASMOTA_FILE,
  RADIO_FILE,
  CAMERAS_FILE,
  APPOINTMENTS_FILE,
  CALENDAR_ICS_FILE,
  CALENDAR_ICS_DIR,
  CONFIG_FILE,
  FRITZ_FILE,
  CALLS_LOG_FILE,
  PRESENCE_FILE,
  NOTE_FILE
};
