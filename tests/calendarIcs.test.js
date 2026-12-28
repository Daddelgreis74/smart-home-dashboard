const path = require('path');
const fs = require('fs');

const testDataDir = path.join(__dirname, 'temp_calendar_ics_test_data');
process.env.DATA_DIR = testDataDir;
process.env.UPLOAD_DIR = path.join(testDataDir, 'uploads');

const request = require('supertest');
const app = require('../server');
const { parseIcsEvents } = require('../src/utils/icsParser');

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toIcsDate(d) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
}

function toYmd(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

describe('ICS Calendar Parser & API Tests', () => {
  afterAll(() => {
    fs.rmSync(testDataDir, { recursive: true, force: true });
  });

  describe('parseIcsEvents()', () => {
    test('parses single timed event, all-day event, line unfolding, and escaped text', () => {
      const now = new Date(2026, 11, 28, 10, 0, 0); // 2026-12-28
      const ics = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:evt-1',
        'DTSTART:20261229T143000',
        'SUMMARY:Zahnarzt\\, Dr. Müller',
        'DESCRIPTION:Erste Zeile\\nZweite ',
        ' Zeile',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:evt-2',
        'DTSTART;VALUE=DATE:20261230',
        'SUMMARY:Schulferien',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:evt-past',
        'DTSTART:20261220T090000',
        'SUMMARY:Vergangener Termin',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\r\n');

      const events = parseIcsEvents(ics, {
        now,
        days: 30,
        maxEvents: 25,
        calendarMeta: { id: 'fam', title: 'Familie', color: '#22c55e', icon: 'family', remind: true }
      });

      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({
        calendarId: 'fam',
        calendarTitle: 'Familie',
        calendarColor: '#22c55e',
        icon: 'family',
        title: 'Zahnarzt, Dr. Müller',
        date: '2026-12-29',
        time: '14:30',
        allDay: false,
        description: 'Erste Zeile Zweite Zeile',
        remind: true,
        source: 'ics'
      });
      expect(events[1]).toMatchObject({
        title: 'Schulferien',
        date: '2026-12-30',
        time: '00:00',
        allDay: true,
        remind: false
      });
    });

    test('expands RRULE:FREQ=YEARLY for birthdays/holidays from past years', () => {
      const now = new Date(2026, 11, 28, 9, 0, 0); // 2026-12-28
      const ics = [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'UID:bday-1',
        'DTSTART;VALUE=DATE:19900105',
        'RRULE:FREQ=YEARLY',
        'SUMMARY:Max Geburtstag',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\n');

      const events = parseIcsEvents(ics, {
        now,
        days: 30,
        maxEvents: 25,
        calendarMeta: { id: 'bday', title: 'Geburtstage', color: '#ec4899', icon: 'birthday' }
      });

      expect(events).toHaveLength(1);
      expect(events[0].date).toBe('2027-01-05');
      expect(events[0].allDay).toBe(true);
      expect(events[0].icon).toBe('birthday');
    });

    test('expands RRULE:FREQ=WEEKLY with BYDAY and enforces 30-day window and maxEvents cap', () => {
      const now = new Date(2026, 11, 28, 8, 0, 0); // Monday 2026-12-28
      const ics = [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'UID:sport-1',
        'DTSTART:20261228T180000',
        'RRULE:FREQ=WEEKLY;BYDAY=MO,WE',
        'SUMMARY:Training',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\n');

      const events = parseIcsEvents(ics, { now, days: 30, maxEvents: 4 });
      expect(events).toHaveLength(4);
      expect(events.map(e => e.date)).toEqual([
        '2026-12-28',
        '2026-12-30',
        '2027-01-04',
        '2027-01-06'
      ]);
    });
  });

  describe('Appointments & ICS Calendars API', () => {
    test('POST /api/appointments saves and validates 3D icon', async () => {
      const resValid = await request(app)
        .post('/api/appointments')
        .send({
          title: 'Hausarzt',
          date: '2026-12-30',
          time: '09:15',
          icon: 'doctor',
          remind: true
        })
        .expect(200);

      expect(resValid.body.success).toBe(true);
      expect(resValid.body.appointment.icon).toBe('doctor');

      const resFallback = await request(app)
        .post('/api/appointments')
        .send({
          title: 'Ungültig Icon Test',
          date: '2026-12-31',
          time: '10:00',
          icon: '../hack'
        })
        .expect(200);

      expect(resFallback.body.appointment.icon).toBe('calendar');
    });

    test('ICS calendars full lifecycle (upload, list, events, metadata update, delete)', async () => {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const tomorrowIcs = toIcsDate(tomorrow);
      const tomorrowYmd = toYmd(tomorrow);

      const icsContent = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:fam-event-1',
        `DTSTART:${tomorrowIcs}T150000`,
        'SUMMARY:Familienausflug',
        'DESCRIPTION:Zoo besuchen',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\r\n');

      // 1. Upload named ICS calendar
      const uploadRes = await request(app)
        .post('/api/appointments/ics-calendars')
        .field('title', 'Familie')
        .field('color', '#22c55e')
        .field('icon', 'family')
        .field('remind', 'true')
        .attach('icsFile', Buffer.from(icsContent, 'utf-8'), 'familie.ics')
        .expect(200);

      expect(uploadRes.body.success).toBe(true);
      const calId = uploadRes.body.calendar.id;
      expect(uploadRes.body.calendar).toMatchObject({
        title: 'Familie',
        color: '#22c55e',
        icon: 'family',
        remind: true
      });

      // 2. List ICS calendars
      const listRes = await request(app).get('/api/appointments/ics-calendars').expect(200);
      expect(listRes.body).toHaveLength(1);
      expect(listRes.body[0].upcomingCount).toBe(1);

      // 3. Get merged upcoming ICS events
      const eventsRes = await request(app).get('/api/appointments/ics-events').expect(200);
      expect(eventsRes.body).toHaveLength(1);
      expect(eventsRes.body[0]).toMatchObject({
        calendarId: calId,
        calendarTitle: 'Familie',
        calendarColor: '#22c55e',
        icon: 'family',
        title: 'Familienausflug',
        date: tomorrowYmd,
        time: '15:00',
        remind: true,
        source: 'ics'
      });

      // 4. Update metadata without re-uploading .ics file
      const updateRes = await request(app)
        .post('/api/appointments/ics-calendars')
        .field('id', calId)
        .field('title', 'Familie & Freunde')
        .field('color', '#ec4899')
        .field('icon', 'holiday')
        .field('remind', 'false')
        .expect(200);

      expect(updateRes.body.calendar).toMatchObject({
        id: calId,
        title: 'Familie & Freunde',
        color: '#ec4899',
        icon: 'holiday',
        remind: false
      });

      const eventsAfterUpdate = await request(app).get('/api/appointments/ics-events').expect(200);
      expect(eventsAfterUpdate.body[0]).toMatchObject({
        calendarTitle: 'Familie & Freunde',
        calendarColor: '#ec4899',
        icon: 'holiday',
        remind: false
      });

      // 5. Delete ICS calendar
      await request(app).delete(`/api/appointments/ics-calendars/${calId}`).expect(200);
      const listAfterDelete = await request(app).get('/api/appointments/ics-calendars').expect(200);
      expect(listAfterDelete.body).toHaveLength(0);
    });

    test('Regression: waste calendar /upload-ics and /ics-data remain intact', async () => {
      const wasteIcs = [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'DTSTART;VALUE=DATE:20261230',
        'SUMMARY:Restmüll',
        'END:VEVENT',
        'END:VCALENDAR'
      ].join('\n');

      await request(app)
        .post('/api/appointments/upload-ics')
        .attach('icsFile', Buffer.from(wasteIcs, 'utf-8'), 'waste.ics')
        .expect(200);

      const dataRes = await request(app).get('/api/appointments/ics-data').expect(200);
      expect(dataRes.body.success).toBe(true);
      expect(dataRes.body.data).toContain('Restmüll');
    });
  });
});
