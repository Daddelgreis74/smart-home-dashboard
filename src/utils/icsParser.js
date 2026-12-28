/**
 * Serverseitiger RFC-5545 ICS-Parser für den Terminkalender.
 * Unterstützt einzelne Termine, Ganztagestermine (VALUE=DATE),
 * UTC/TZID-Zeitstempel sowie RRULE-Wiederholungen (YEARLY, MONTHLY, WEEKLY, DAILY).
 */

const DAY_MAP = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6
};

function pad2(num) {
  return String(num).padStart(2, '0');
}

function formatDateYMD(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatTimeHM(d) {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function unfoldIcsLines(text) {
  return String(text || '')
    .replace(/\r\n[ \t]/g, '')
    .replace(/\n[ \t]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');
}

function decodeIcsText(value) {
  return String(value || '')
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
}

function parseIcsDateTime(rawValue, paramsPart = '') {
  const val = String(rawValue || '').trim();
  const isValueDate = /VALUE=DATE(?:$|;)/i.test(paramsPart) && !/VALUE=DATE-TIME/i.test(paramsPart);

  // Ganztägiges Datum: YYYYMMDD
  const dateOnlyMatch = val.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dateOnlyMatch || isValueDate) {
    const m = dateOnlyMatch || val.match(/^(\d{4})(\d{2})(\d{2})/);
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]) - 1;
    const day = Number(m[3]);
    return {
      allDay: true,
      dateObj: new Date(year, month, day, 0, 0, 0, 0)
    };
  }

  // Datum + Uhrzeit: YYYYMMDDTHHMMSS(Z)?
  const dtMatch = val.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i);
  if (!dtMatch) return null;

  const year = Number(dtMatch[1]);
  const month = Number(dtMatch[2]) - 1;
  const day = Number(dtMatch[3]);
  const hour = Number(dtMatch[4]);
  const minute = Number(dtMatch[5]);
  const second = Number(dtMatch[6] || 0);
  const isUtc = Boolean(dtMatch[7]);

  const dateObj = isUtc
    ? new Date(Date.UTC(year, month, day, hour, minute, second, 0))
    : new Date(year, month, day, hour, minute, second, 0);

  if (Number.isNaN(dateObj.getTime())) return null;
  return {
    allDay: false,
    dateObj
  };
}

function parseRrule(rruleStr) {
  if (!rruleStr) return null;
  const parts = String(rruleStr).trim().split(';');
  const rule = {
    freq: null,
    interval: 1,
    count: null,
    until: null,
    byDay: null
  };

  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim().toUpperCase();
    const val = part.slice(eqIdx + 1).trim().toUpperCase();

    if (key === 'FREQ') {
      rule.freq = val;
    } else if (key === 'INTERVAL') {
      const n = Number.parseInt(val, 10);
      if (Number.isFinite(n) && n >= 1) rule.interval = n;
    } else if (key === 'COUNT') {
      const n = Number.parseInt(val, 10);
      if (Number.isFinite(n) && n >= 1) rule.count = n;
    } else if (key === 'UNTIL') {
      const parsedUntil = parseIcsDateTime(val);
      if (parsedUntil) {
        if (parsedUntil.allDay) {
          parsedUntil.dateObj.setHours(23, 59, 59, 999);
        }
        rule.until = parsedUntil.dateObj;
      }
    } else if (key === 'BYDAY') {
      const days = val
        .split(',')
        .map(d => d.replace(/^[+-]?\d+/, '').trim())
        .filter(d => Object.prototype.hasOwnProperty.call(DAY_MAP, d));
      if (days.length > 0) rule.byDay = days;
    }
  }

  return rule.freq ? rule : null;
}

function expandOccurrences(baseDate, allDay, rrule, windowStart, windowEnd) {
  const results = [];

  if (!rrule) {
    if (baseDate >= windowStart && baseDate <= windowEnd) {
      results.push(new Date(baseDate.getTime()));
    }
    return results;
  }

  const maxIterations = 2000;
  const interval = rrule.interval || 1;
  const maxAllowedDate = rrule.until && rrule.until < windowEnd ? rrule.until : windowEnd;

  if (baseDate > maxAllowedDate) {
    return results;
  }

  // Optimierung für YEARLY ohne COUNT (z.B. alte Geburtstage ab 1985)
  let current = new Date(baseDate.getTime());
  if (rrule.freq === 'YEARLY' && !rrule.count && current.getFullYear() < windowStart.getFullYear() - 1) {
    const yearDiff = windowStart.getFullYear() - 1 - current.getFullYear();
    const steps = Math.floor(yearDiff / interval);
    if (steps > 0) {
      current.setFullYear(current.getFullYear() + steps * interval);
    }
  }

  // Optimierung für WEEKLY mit BYDAY
  if (rrule.freq === 'WEEKLY' && rrule.byDay && rrule.byDay.length > 0) {
    const targetDayNums = [...new Set(rrule.byDay.map(d => DAY_MAP[d]))].sort((a, b) => a - b);
    const startOfBaseWeek = new Date(baseDate.getTime());
    startOfBaseWeek.setDate(startOfBaseWeek.getDate() - startOfBaseWeek.getDay());

    let generatedCount = 0;
    for (let weekIdx = 0; weekIdx < maxIterations; weekIdx++) {
      const weekStart = new Date(startOfBaseWeek.getTime());
      weekStart.setDate(startOfBaseWeek.getDate() + weekIdx * 7 * interval);

      if (weekStart > maxAllowedDate) break;

      for (const dayNum of targetDayNums) {
        const candidate = new Date(weekStart.getTime());
        candidate.setDate(weekStart.getDate() + dayNum);
        candidate.setHours(
          baseDate.getHours(),
          baseDate.getMinutes(),
          baseDate.getSeconds(),
          0
        );

        if (candidate < baseDate) continue;
        if (candidate > maxAllowedDate) return results;

        generatedCount += 1;
        if (rrule.count && generatedCount > rrule.count) return results;

        if (candidate >= windowStart && candidate <= windowEnd) {
          results.push(candidate);
        }
      }
    }
    return results;
  }

  let count = 0;
  for (let i = 0; i < maxIterations; i++) {
    if (current > maxAllowedDate) break;
    count += 1;
    if (rrule.count && count > rrule.count) break;

    if (current >= windowStart && current <= windowEnd) {
      results.push(new Date(current.getTime()));
    }

    const next = new Date(current.getTime());
    if (rrule.freq === 'DAILY') {
      next.setDate(next.getDate() + interval);
    } else if (rrule.freq === 'WEEKLY') {
      next.setDate(next.getDate() + 7 * interval);
    } else if (rrule.freq === 'MONTHLY') {
      next.setMonth(next.getMonth() + interval);
    } else if (rrule.freq === 'YEARLY') {
      next.setFullYear(next.getFullYear() + interval);
    } else {
      break;
    }
    current = next;
  }

  return results;
}

/**
 * Parst eine ICS-Datei und liefert sortierte kommende Termine im Zeitfenster.
 */
function parseIcsEvents(icsText, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const days = Number.isFinite(options.days) ? options.days : 30;
  const maxEvents = Number.isFinite(options.maxEvents) ? options.maxEvents : 25;
  const calendarMeta = options.calendarMeta || {};

  const windowStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const windowEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 23, 59, 59, 999);

  const lines = unfoldIcsLines(icsText);
  const rawEvents = [];
  let inEvent = false;
  let currentEvt = null;

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      inEvent = true;
      currentEvt = { uid: '', summary: '', description: '', dtstartRaw: '', dtstartParams: '', rrule: '' };
    } else if (line === 'END:VEVENT') {
      if (inEvent && currentEvt && currentEvt.dtstartRaw) {
        rawEvents.push(currentEvt);
      }
      inEvent = false;
      currentEvt = null;
    } else if (inEvent && currentEvt) {
      const colonIdx = line.indexOf(':');
      if (colonIdx <= 0) continue;
      const propPart = line.slice(0, colonIdx);
      const valPart = line.slice(colonIdx + 1);
      const semiIdx = propPart.indexOf(';');
      const propName = (semiIdx >= 0 ? propPart.slice(0, semiIdx) : propPart).toUpperCase();
      const paramsPart = semiIdx >= 0 ? propPart.slice(semiIdx + 1) : '';

      if (propName === 'UID') currentEvt.uid = valPart.trim();
      else if (propName === 'SUMMARY') currentEvt.summary = decodeIcsText(valPart);
      else if (propName === 'DESCRIPTION') currentEvt.description = decodeIcsText(valPart);
      else if (propName === 'DTSTART') {
        currentEvt.dtstartRaw = valPart.trim();
        currentEvt.dtstartParams = paramsPart;
      } else if (propName === 'RRULE') {
        currentEvt.rrule = valPart.trim();
      }
    }
  }

  const calId = String(calendarMeta.id || 'cal');
  const calTitle = String(calendarMeta.title || 'Kalender');
  const calColor = String(calendarMeta.color || '#38bdf8');
  const calIcon = String(calendarMeta.icon || 'calendar');
  const calRemind = Boolean(calendarMeta.remind);

  const normalized = [];

  rawEvents.forEach((evt, idx) => {
    const parsedStart = parseIcsDateTime(evt.dtstartRaw, evt.dtstartParams);
    if (!parsedStart) return;

    const rrule = parseRrule(evt.rrule);
    const occurrences = expandOccurrences(
      parsedStart.dateObj,
      parsedStart.allDay,
      rrule,
      windowStart,
      windowEnd
    );

    const title = (evt.summary || 'Termin').slice(0, 120);
    const description = (evt.description || '').slice(0, 500);

    occurrences.forEach(occ => {
      const dateStr = formatDateYMD(occ);
      const timeStr = parsedStart.allDay ? '00:00' : formatTimeHM(occ);
      const safeUid = (evt.uid || `evt${idx}`).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);

      normalized.push({
        id: `ics_${calId}_${safeUid}_${dateStr}_${timeStr}`,
        calendarId: calId,
        calendarTitle: calTitle,
        calendarColor: calColor,
        icon: calIcon,
        title,
        date: dateStr,
        time: timeStr,
        allDay: parsedStart.allDay,
        description,
        remind: calRemind && !parsedStart.allDay,
        source: 'ics'
      });
    });
  });

  normalized.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    if (a.time !== b.time) return a.time.localeCompare(b.time);
    return a.title.localeCompare(b.title);
  });

  return maxEvents > 0 ? normalized.slice(0, maxEvents) : normalized;
}

module.exports = {
  parseIcsEvents,
  parseIcsDateTime,
  parseRrule
};
