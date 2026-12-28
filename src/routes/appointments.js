const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { UPLOAD_DIR, CALENDAR_ICS_FILE, CALENDAR_ICS_DIR } = require('../config/env');
const fileStore = require('../utils/fileStore');
const { cleanName, sanitizeCalendarIcon, sanitizeHexColor } = require('../utils/validation');
const { parseIcsEvents } = require('../utils/icsParser');

const router = express.Router();

const storage = multer.diskStorage({
  destination: UPLOAD_DIR,
  filename: (req, file, cb) => cb(null, 'calendar.ics')
});

const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const ok = file.originalname.toLowerCase().endsWith('.ics') || file.mimetype === 'text/calendar';
    cb(ok ? null : new Error('Nur .ics-Dateien sind erlaubt.'), ok);
  }
});

const calendarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const ok = file.originalname.toLowerCase().endsWith('.ics') || file.mimetype === 'text/calendar';
    cb(ok ? null : new Error('Nur .ics-Dateien sind erlaubt.'), ok);
  }
});

function readIcsCalendarsMeta() {
  try {
    if (!fs.existsSync(CALENDAR_ICS_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(CALENDAR_ICS_FILE, 'utf-8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveIcsCalendarsMeta(list) {
  fs.mkdirSync(path.dirname(CALENDAR_ICS_FILE), { recursive: true });
  fs.writeFileSync(CALENDAR_ICS_FILE, JSON.stringify(list, null, 2), 'utf-8');
}

function getIcsFilePath(id) {
  const safeId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(CALENDAR_ICS_DIR, `${safeId}.ics`);
}

router.get('/', (req, res) => {
  res.json(fileStore.appointmentsRAM);
});

router.post('/', (req, res) => {
  try {
    const { id, title, date, time, description, remind, icon } = req.body;
    const cleanId = String(id || Date.now());
    const cleanT = cleanName(title, 'Termin');
    const cleanD = String(date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanD)) {
      return res.status(400).json({ success: false, error: 'Ungültiges Datumsformat. YYYY-MM-DD erforderlich.' });
    }
    let cleanTime = String(time || '').trim();
    if (cleanTime && !/^\d{2}:\d{2}$/.test(cleanTime)) {
      cleanTime = '00:00';
    } else if (!cleanTime) {
      cleanTime = '00:00';
    }
    const cleanDesc = String(description || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 500);
    const cleanIcon = sanitizeCalendarIcon(icon);

    const appointmentsRAM = fileStore.appointmentsRAM;
    const index = appointmentsRAM.findIndex(a => a.id === cleanId);
    const appt = {
      id: cleanId,
      title: cleanT,
      date: cleanD,
      time: cleanTime,
      description: cleanDesc,
      remind: Boolean(remind),
      icon: cleanIcon
    };

    if (index >= 0) {
      appointmentsRAM[index] = appt;
    } else {
      appointmentsRAM.push(appt);
    }

    // Nach Datum und Uhrzeit sortieren
    appointmentsRAM.sort((a, b) => {
      const dateTimeA = new Date(`${a.date}T${a.time}`);
      const dateTimeB = new Date(`${b.date}T${b.time}`);
      return dateTimeA - dateTimeB;
    });

    fileStore.saveAppointments(appointmentsRAM);
    res.json({ success: true, appointment: appt });

    const io = req.app.get('io');
    if (io) {
      io.emit('appointments-updated', appointmentsRAM);
    }
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// --- Terminkalender: Mehrere benannte ICS-Kalender (separat vom Abfallkalender) ---
router.get('/ics-calendars', (req, res) => {
  try {
    const calendars = readIcsCalendarsMeta();
    const enriched = calendars.map(cal => {
      const icsPath = getIcsFilePath(cal.id);
      let upcomingCount = 0;
      if (fs.existsSync(icsPath)) {
        const raw = fs.readFileSync(icsPath, 'utf-8');
        upcomingCount = parseIcsEvents(raw, { days: 30, maxEvents: 0, calendarMeta: cal }).length;
      }
      return {
        id: cal.id,
        title: cal.title,
        color: cal.color || '#38bdf8',
        icon: sanitizeCalendarIcon(cal.icon),
        remind: Boolean(cal.remind),
        filename: cal.filename || `${cal.id}.ics`,
        upcomingCount,
        updatedAt: cal.updatedAt || null
      };
    });
    res.json(enriched);
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.get('/ics-events', (req, res) => {
  try {
    const calendars = readIcsCalendarsMeta();
    const allEvents = [];
    calendars.forEach(cal => {
      const icsPath = getIcsFilePath(cal.id);
      if (!fs.existsSync(icsPath)) return;
      const raw = fs.readFileSync(icsPath, 'utf-8');
      const events = parseIcsEvents(raw, {
        days: 30,
        maxEvents: 25,
        calendarMeta: {
          id: cal.id,
          title: cal.title,
          color: cal.color || '#38bdf8',
          icon: sanitizeCalendarIcon(cal.icon),
          remind: Boolean(cal.remind)
        }
      });
      allEvents.push(...events);
    });

    allEvents.sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
      if (a.time !== b.time) return a.time.localeCompare(b.time);
      return a.title.localeCompare(b.title);
    });

    res.json(allEvents.slice(0, 25));
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/ics-calendars', (req, res) => {
  calendarUpload.single('icsFile')(req, res, (err) => {
    if (err) return res.status(400).json({ success: false, error: err.message });
    try {
      const calendars = readIcsCalendarsMeta();
      const requestedId = String(req.body.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
      const existingIdx = requestedId ? calendars.findIndex(c => c.id === requestedId) : -1;
      const isEdit = existingIdx >= 0;

      if (!isEdit && !req.file) {
        return res.status(400).json({ success: false, error: 'Bitte eine .ics-Datei auswählen.' });
      }

      const id = isEdit ? requestedId : `cal_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const title = cleanName(req.body.title, 'ICS-Kalender');
      const color = sanitizeHexColor(req.body.color, '#38bdf8');
      const icon = sanitizeCalendarIcon(req.body.icon);
      const remind = req.body.remind === 'true' || req.body.remind === true;
      const icsPath = getIcsFilePath(id);

      let filename = isEdit ? calendars[existingIdx].filename : `${id}.ics`;
      if (req.file) {
        const content = req.file.buffer.toString('utf-8');
        if (!content.includes('BEGIN:VCALENDAR') && !content.includes('BEGIN:VEVENT')) {
          return res.status(400).json({ success: false, error: 'Ungültige .ics-Datei (kein VCALENDAR/VEVENT gefunden).' });
        }
        fs.mkdirSync(CALENDAR_ICS_DIR, { recursive: true });
        fs.writeFileSync(icsPath, content, 'utf-8');
        filename = cleanName(req.file.originalname, `${id}.ics`);
      }

      const entry = {
        id,
        title,
        color,
        icon,
        remind,
        filename,
        updatedAt: new Date().toISOString()
      };

      if (isEdit) {
        calendars[existingIdx] = entry;
      } else {
        calendars.push(entry);
      }
      saveIcsCalendarsMeta(calendars);

      const io = req.app.get('io');
      if (io) io.emit('calendar-ics-updated', calendars);

      res.json({ success: true, calendar: entry });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });
});

router.delete('/ics-calendars/:id', (req, res) => {
  try {
    const id = String(req.params.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const calendars = readIcsCalendarsMeta();
    const idx = calendars.findIndex(c => c.id === id);
    if (idx < 0) {
      return res.status(404).json({ success: false, error: 'ICS-Kalender nicht gefunden.' });
    }
    calendars.splice(idx, 1);
    saveIcsCalendarsMeta(calendars);

    const icsPath = getIcsFilePath(id);
    if (fs.existsSync(icsPath)) {
      fs.unlinkSync(icsPath);
    }

    const io = req.app.get('io');
    if (io) io.emit('calendar-ics-updated', calendars);

    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.delete('/:id', (req, res) => {
  try {
    const id = String(req.params.id);
    const appointmentsRAM = fileStore.appointmentsRAM;
    const index = appointmentsRAM.findIndex(a => a.id === id);
    if (index >= 0) {
      appointmentsRAM.splice(index, 1);
      fileStore.saveAppointments(appointmentsRAM);
      res.json({ success: true });

      const io = req.app.get('io');
      if (io) {
        io.emit('appointments-updated', appointmentsRAM);
      }
    } else {
      res.status(404).json({ success: false, error: 'Termin nicht gefunden.' });
    }
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/upload-ics', (req, res) => {
  upload.single('icsFile')(req, res, (err) => {
    if (err) return res.status(400).json({ success: false, error: err.message });
    if (!req.file) return res.status(400).json({ success: false, error: 'Keine Datei.' });
    res.json({ success: true });
  });
});

router.get('/ics-data', (req, res) => {
  const icsPath = path.join(UPLOAD_DIR, 'calendar.ics');
  if (fs.existsSync(icsPath)) {
    res.json({ success: true, data: fs.readFileSync(icsPath, 'utf-8') });
  } else {
    res.json({ success: false });
  }
});

module.exports = router;
