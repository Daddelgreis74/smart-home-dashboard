import { Config } from './config.js';
import { getLangText, playSound } from './utils.js';

export let appointmentsList = [];
export let icsEventsList = [];
export let icsCalendarsList = [];
export let checkedCalendarReminders = new Set();
export let disabledAppointmentReminders = new Set(JSON.parse(localStorage.getItem('disabled_reminders') || '[]'));

export function getLocalTodayStr() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

let lastCalendarDate = getLocalTodayStr();

export const CALENDAR_ICONS = [
  { key: 'calendar', label: 'Standard', src: '/icons/3d/calendar.png' },
  { key: 'family', label: 'Familie', src: '/icons/3d/calendar/family.png' },
  { key: 'birthday', label: 'Geburtstag', src: '/icons/3d/calendar/birthday.png' },
  { key: 'holiday', label: 'Feiertag', src: '/icons/3d/calendar/holiday.png' },
  { key: 'school', label: 'Schule', src: '/icons/3d/calendar/school.png' },
  { key: 'doctor', label: 'Arzt', src: '/icons/3d/calendar/doctor.png' },
  { key: 'work', label: 'Arbeit', src: '/icons/3d/calendar/work.png' },
  { key: 'vacation', label: 'Urlaub', src: '/icons/3d/calendar/vacation.png' },
  { key: 'sport', label: 'Sport', src: '/icons/3d/calendar/sport.png' },
  { key: 'kindergeld', label: 'Kindergeld', src: '/icons/3d/calendar/kindergeld.png' },
  { key: 'buergergeld', label: 'Bürgergeld', src: '/icons/3d/calendar/buergergeld.png' }
];

export function getCalendarIconSrc(iconKey) {
  const found = CALENDAR_ICONS.find(i => i.key === iconKey);
  return found ? found.src : '/icons/3d/calendar.png';
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function setupIconPicker(containerId, hiddenInputId) {
  const container = document.getElementById(containerId);
  const hiddenInput = document.getElementById(hiddenInputId);
  if (!container || !hiddenInput) return;

  const setActive = (key) => {
    hiddenInput.value = key;
    container.querySelectorAll('.calendar-icon-option').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.icon === key);
    });
  };

  container.innerHTML = CALENDAR_ICONS.map(ic => `
    <button type="button" class="calendar-icon-option ${ic.key === (hiddenInput.value || 'calendar') ? 'active' : ''}" data-icon="${ic.key}" title="${escapeHtml(ic.label)}">
      <img src="${ic.src}" alt="${escapeHtml(ic.label)}">
      <span>${escapeHtml(ic.label)}</span>
    </button>
  `).join('');

  container.querySelectorAll('.calendar-icon-option').forEach(btn => {
    btn.addEventListener('click', () => setActive(btn.dataset.icon));
  });

  return setActive;
}

export function saveDisabledReminders() {
  localStorage.setItem('disabled_reminders', JSON.stringify([...disabledAppointmentReminders]));
}

export async function loadICS() {
  const lang = Config.get('dashboard_lang', 'de');
  const localeMap = {
    de: 'de-DE',
    en: 'en-US',
    fr: 'fr-FR',
    es: 'es-ES',
    it: 'it-IT',
    nl: 'nl-NL',
    pl: 'pl-PL'
  };
  const locale = localeMap[lang] || 'de-DE';
  const trans = window.translations || {};
  const todayText = trans[lang] ? trans[lang].today_waste_alert.replace(':', '') : 'Heute';
  const tomorrowText = trans[lang] ? trans[lang].tomorrow_waste_alert.replace(':', '') : 'Morgen';

  try {
    const r = await fetch('/api/appointments/ics-data'); // Endpunkt angepasst auf /api/appointments/ics-data
    const d = await r.json();
    if (d.success && d.data) {
      const events = [];
      const lines = d.data.split('\n');
      let inEvent = false, evt = {};
      lines.forEach(l => {
        if (l.startsWith('BEGIN:VEVENT')) { inEvent = true; evt = {}; }
        else if (l.startsWith('END:VEVENT')) { inEvent = false; if(evt.date) events.push(evt); }
        else if (inEvent) {
          if (l.startsWith('SUMMARY:')) evt.summary = l.substring(8).replace('\\,', ',');
          else { const m = l.match(/DTSTART[^:]*:(\d{8})/); if(m) evt.date = m[1]; }
        }
      });
      events.sort((a,b) => a.date.localeCompare(b.date));

      const deduped = [];
      const seen = new Set();
      events.forEach(e => {
        const s = (e.summary || '').toLowerCase();
        let typeKey;
        if (s.includes('bio')) typeKey = 'bio';
        else if (s.includes('papier')) typeKey = 'paper';
        else if (s.includes('gelb') || s.includes('plastik')) typeKey = 'plastic';
        else if (s.includes('schadstoff')) typeKey = 'schadstoff';
        else if (s.includes('restm')) typeKey = 'residual';
        else typeKey = s.replace(/\s+/g, '_').substring(0, 30);
        const key = typeKey + '_' + e.date;
        if (!seen.has(key)) {
          seen.add(key);
          deduped.push(e);
        }
      });

      const list = document.getElementById('wasteBody');
      if(!list) return;
      
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const todayStr = today.getFullYear() + String(today.getMonth()+1).padStart(2,'0') + String(today.getDate()).padStart(2,'0');
      const upcoming = deduped.filter(e => e.date >= todayStr).slice(0, 4);
      
      if(upcoming.length === 0) { 
        list.innerHTML = (trans[lang] && trans[lang].waste_no_dates) ? `<p style="color:var(--text-muted);">${trans[lang].waste_no_dates}</p>` : '<p style="color:var(--text-muted);">Keine Termine.</p>'; 
        const alertContainer = document.getElementById('headerWasteAlert');
        if (alertContainer) { alertContainer.style.display = 'none'; alertContainer.innerHTML = ''; }
        return; 
      }
      
      let html = '<div class="waste-list">';
      const alerts = [];
      
      upcoming.forEach(e => {
        const dt = new Date(e.date.substring(0,4), e.date.substring(4,6)-1, e.date.substring(6,8));
        let type = 'residual'; const s = e.summary.toLowerCase();
        if(s.includes('bio')) type = 'bio'; else if(s.includes('papier')) type = 'paper'; else if(s.includes('gelb')||s.includes('plastik')) type = 'plastic'; else if(s.includes('schadstoff')) type = 'hazardous';
        let dateStr = dt.toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' });
        const diff = Math.round((dt - today) / (1000 * 60 * 60 * 24));
        if(diff === 0) dateStr = todayText; else if(diff === 1) dateStr = tomorrowText;

        html += `
          <div class="waste-item ${type}">
            <div class="waste-title">
              <img class="waste-bin-3d" src="icons/3d/waste/${type}.svg" alt="${type}">
              <span>${e.summary.replace(' in Altenburg', '')}</span>
            </div>
            <span>${dateStr}</span>
          </div>`;
          
        if (diff === 0 || diff === 1) {
          alerts.push({
            summary: e.summary.replace(' in Altenburg', ''),
            type,
            diff,
            dateStr: diff === 0 ? todayText : tomorrowText
          });
        }
      });
      html += '</div>';
      list.innerHTML = html;
      
      const alertContainer = document.getElementById('headerWasteAlert');
      if (alertContainer) {
        if (alerts.length > 0) {
          alertContainer.innerHTML = '';
          alertContainer.style.display = 'flex';
          alerts.forEach(alert => {
            const pill = document.createElement('div');
            pill.className = `waste-alert-pill waste-alert-${alert.type}`;
            
            pill.innerHTML = `
              <img class="waste-alert-bin-3d alert-icon-pulse" src="icons/3d/waste/${alert.type}.svg" alt="">
              <span><strong>${alert.dateStr}:</strong> ${alert.summary}</span>
            `;
            alertContainer.appendChild(pill);
          });
        } else {
          alertContainer.style.display = 'none';
          alertContainer.innerHTML = '';
        }
      }
    } else {
      const alertContainer = document.getElementById('headerWasteAlert');
      if (alertContainer) { alertContainer.style.display = 'none'; alertContainer.innerHTML = ''; }
    }
  } catch(e) {
    const alertContainer = document.getElementById('headerWasteAlert');
    if (alertContainer) { alertContainer.style.display = 'none'; alertContainer.innerHTML = ''; }
  }
}

export function initCalendar(socket) {
  const addEventBtn = document.getElementById('addEventBtn');
  const closeCalendarModal = document.getElementById('closeCalendarModal');
  const cancelApptBtn = document.getElementById('cancelApptBtn');
  const calendarAddForm = document.getElementById('calendarAddForm');
  const calendarAddModal = document.getElementById('calendarAddModal');

  let setApptIcon = null;
  if (document.getElementById('apptIconPicker')) {
    setApptIcon = setupIconPicker('apptIconPicker', 'apptIcon');
  }

  if (addEventBtn) {
    addEventBtn.addEventListener('click', () => {
      const today = new Date().toISOString().split('T')[0];
      const dateInput = document.getElementById('apptDate');
      if (dateInput) dateInput.value = today;

      const titleInput = document.getElementById('apptTitle');
      const descInput = document.getElementById('apptDesc');
      const timeInput = document.getElementById('apptTime');
      const remindInput = document.getElementById('apptRemind');
      if (titleInput) titleInput.value = '';
      if (descInput) descInput.value = '';
      if (timeInput) timeInput.value = '12:00';
      if (remindInput) remindInput.checked = false;
      if (setApptIcon) setApptIcon('calendar');

      if (calendarAddModal) calendarAddModal.removeAttribute('hidden');
    });
  }

  const hideModal = () => {
    if (calendarAddModal) calendarAddModal.setAttribute('hidden', '');
  };

  if (closeCalendarModal) closeCalendarModal.addEventListener('click', hideModal);
  if (cancelApptBtn) cancelApptBtn.addEventListener('click', hideModal);

  if (calendarAddForm) {
    calendarAddForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = document.getElementById('apptTitle')?.value.trim();
      const date = document.getElementById('apptDate')?.value;
      const time = document.getElementById('apptTime')?.value;
      const description = document.getElementById('apptDesc')?.value.trim();
      const remind = document.getElementById('apptRemind')?.checked || false;
      const icon = document.getElementById('apptIcon')?.value || 'calendar';

      if (!title || !date || !time) return;

      try {
        const response = await fetch('/api/appointments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title, date, time, description, remind, icon })
        });
        const data = await response.json();
        if (data.success) {
          hideModal();
          fetchAppointments();
        } else {
          alert(data.error || "Fehler beim Speichern des Termins.");
        }
      } catch (err) {
        console.error("Error saving appointment:", err);
      }
    });
  }

  // Socket Listener für Echtzeit-Updates
  if (socket) {
    socket.on('appointments-updated', (appointments) => {
      appointmentsList = appointments;
      renderAppointments(appointmentsList, icsEventsList);
    });
    socket.on('calendar-ics-updated', () => {
      fetchAppointments();
      fetchIcsCalendars();
    });
  }

  initIcsCalendarSettings();

  // Sound & Loop Settings Felder initialisieren
  const reminderSoundSelector = document.getElementById('reminderSound');
  const reminderLoopSelector = document.getElementById('reminderLoop');
  const testSoundBtn = document.getElementById('testReminderSound');

  if (reminderSoundSelector) {
    reminderSoundSelector.value = Config.get('reminder_sound', 'sound-gong');
    reminderSoundSelector.addEventListener('change', async (e) => {
      await Config.set('reminder_sound', e.target.value);
    });
  }

  if (reminderLoopSelector) {
    reminderLoopSelector.value = Config.get('reminder_loop', 'loop-once');
    reminderLoopSelector.addEventListener('change', async (e) => {
      await Config.set('reminder_loop', e.target.value);
    });
  }

  if (testSoundBtn) {
    testSoundBtn.addEventListener('click', () => {
      const selectedSound = reminderSoundSelector ? reminderSoundSelector.value : 'sound-gong';
      playSound(selectedSound);
    });
  }

  // Initial laden
  fetchAppointments();

  // Erinnerungs-Check & Tageswechsel-Erkennung alle 30 Sekunden starten
  setInterval(checkCalendarReminders, 30000);

  // Hintergrund-Refresh alle 12 Stunden (analog zum Abfallkalender)
  setInterval(fetchAppointments, 12 * 60 * 60 * 1000);

  // Bei Reaktivierung eines Tablets/Tabs sofort auf Tageswechsel prüfen
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      const todayStr = getLocalTodayStr();
      if (todayStr !== lastCalendarDate) {
        lastCalendarDate = todayStr;
        fetchAppointments();
        fetchIcsCalendars();
      }
    }
  });
}

export async function fetchAppointments() {
  try {
    const [apptRes, icsRes] = await Promise.all([
      fetch('/api/appointments'),
      fetch('/api/appointments/ics-events')
    ]);
    if (apptRes.ok) {
      appointmentsList = await apptRes.json();
    }
    if (icsRes.ok) {
      const parsedIcs = await icsRes.json();
      icsEventsList = Array.isArray(parsedIcs) ? parsedIcs : [];
    }
    renderAppointments(appointmentsList, icsEventsList);
  } catch (err) {
    console.error("Error fetching appointments:", err);
  }
}

export function renderAppointments(appointments = appointmentsList, icsEvents = icsEventsList) {
  const container = document.getElementById('calendarBody');
  if (!container) return;

  container.innerHTML = '';

  const todayStr = getLocalTodayStr();

  const combined = [
    ...(Array.isArray(appointments) ? appointments.map(a => ({ ...a, source: 'manual' })) : []),
    ...(Array.isArray(icsEvents) ? icsEvents : [])
  ]
    .filter(appt => String(appt.date || '') >= todayStr)
    .sort((a, b) => {
    if (a.date !== b.date) return String(a.date).localeCompare(String(b.date));
    const aAllDay = Boolean(a.allDay);
    const bAllDay = Boolean(b.allDay);
    if (aAllDay !== bAllDay) return aAllDay ? -1 : 1;
    if (a.time !== b.time) return String(a.time || '').localeCompare(String(b.time || ''));
    return String(a.title || '').localeCompare(String(b.title || ''));
  });

  if (combined.length === 0) {
    const noEvents = document.createElement('div');
    noEvents.className = 'calendar-no-events';
    noEvents.setAttribute('data-i18n', 'calendar_no_events');
    noEvents.textContent = getLangText('calendar_no_events');
    container.appendChild(noEvents);
    return;
  }

  const list = document.createElement('div');
  list.className = 'calendar-list';

  combined.forEach(appt => {
    const item = document.createElement('div');
    item.className = 'calendar-item';
    if (appt.source === 'ics' && appt.calendarColor) {
      item.style.borderLeftColor = appt.calendarColor;
    }

    const [, month, day] = String(appt.date || '').split('-');
    const formattedDate = day && month ? `${day}.${month}.` : appt.date;
    const iconSrc = getCalendarIconSrc(appt.icon);
    const timeBadge = appt.allDay
      ? '<span class="calendar-item-time calendar-item-allday">Ganztägig</span>'
      : `<span class="calendar-item-time">${escapeHtml(appt.time)}</span>`;

    const calBadge = appt.source === 'ics' && appt.calendarTitle
      ? `<span class="calendar-ics-badge" style="--cal-color:${escapeHtml(appt.calendarColor || '#38bdf8')};">${escapeHtml(appt.calendarTitle)}</span>`
      : '';

    const deleteBtn = appt.source === 'manual'
      ? `<div class="calendar-item-actions">
           <button class="calendar-item-del-btn" onclick="deleteAppointment('${escapeHtml(appt.id)}')" title="Löschen">
             <i class="fas fa-trash-alt"></i>
           </button>
         </div>`
      : '';

    item.innerHTML = `
      <img class="calendar-item-icon" src="${iconSrc}" alt="">
      <div class="calendar-item-info">
        <div class="calendar-item-header">
          ${timeBadge}
          <span class="calendar-item-date">${escapeHtml(formattedDate)}</span>
          ${calBadge}
          <div class="calendar-item-title">${escapeHtml(appt.title)}</div>
        </div>
        ${appt.description ? `<div class="calendar-item-desc">${escapeHtml(appt.description)}</div>` : ''}
      </div>
      ${deleteBtn}
    `;
    list.appendChild(item);
  });

  container.appendChild(list);
}

let setIcsCalIconFn = null;

function updateIcsColorSwatches(color) {
  const normalized = String(color || '').toLowerCase();
  document.querySelectorAll('#icsCalColorSwatches .ics-color-swatch').forEach(btn => {
    btn.classList.toggle('active', String(btn.dataset.color || '').toLowerCase() === normalized);
  });
}

export function resetIcsCalendarForm() {
  const editIdEl = document.getElementById('icsCalEditId');
  const titleEl = document.getElementById('icsCalTitle');
  const colorEl = document.getElementById('icsCalColor');
  const fileEl = document.getElementById('icsCalFile');
  const remindEl = document.getElementById('icsCalRemind');
  const saveBtn = document.getElementById('saveIcsCalBtn');
  const cancelBtn = document.getElementById('cancelEditIcsCalBtn');
  const hintEl = document.getElementById('icsCalFileHint');

  if (editIdEl) editIdEl.value = '';
  if (titleEl) titleEl.value = '';
  if (colorEl) colorEl.value = '#38bdf8';
  updateIcsColorSwatches('#38bdf8');
  if (setIcsCalIconFn) setIcsCalIconFn('calendar');
  if (fileEl) fileEl.value = '';
  if (remindEl) remindEl.checked = false;
  if (saveBtn) saveBtn.innerHTML = '<i class="fas fa-plus"></i> ICS-Kalender hinzufügen';
  if (cancelBtn) cancelBtn.setAttribute('hidden', '');
  if (hintEl) hintEl.style.display = 'none';
}

export function editIcsCalendar(id) {
  const cal = icsCalendarsList.find(c => c.id === id);
  if (!cal) return;

  const editIdEl = document.getElementById('icsCalEditId');
  const titleEl = document.getElementById('icsCalTitle');
  const colorEl = document.getElementById('icsCalColor');
  const fileEl = document.getElementById('icsCalFile');
  const remindEl = document.getElementById('icsCalRemind');
  const saveBtn = document.getElementById('saveIcsCalBtn');
  const cancelBtn = document.getElementById('cancelEditIcsCalBtn');
  const hintEl = document.getElementById('icsCalFileHint');

  if (editIdEl) editIdEl.value = cal.id;
  if (titleEl) titleEl.value = cal.title || '';
  if (colorEl) colorEl.value = cal.color || '#38bdf8';
  updateIcsColorSwatches(cal.color || '#38bdf8');
  if (setIcsCalIconFn) setIcsCalIconFn(cal.icon || 'calendar');
  if (fileEl) fileEl.value = '';
  if (remindEl) remindEl.checked = Boolean(cal.remind);
  if (saveBtn) saveBtn.innerHTML = '<i class="fas fa-save"></i> Änderungen speichern';
  if (cancelBtn) cancelBtn.removeAttribute('hidden');
  if (hintEl) hintEl.style.display = 'block';
}

export async function deleteIcsCalendar(id) {
  if (!confirm('Diesen ICS-Kalender wirklich entfernen?')) return;
  try {
    const res = await fetch(`/api/appointments/ics-calendars/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    });
    const data = await res.json();
    if (data.success) {
      if (document.getElementById('icsCalEditId')?.value === id) {
        resetIcsCalendarForm();
      }
      await Promise.all([fetchIcsCalendars(), fetchAppointments()]);
    } else {
      alert(data.error || 'Fehler beim Löschen des ICS-Kalenders.');
    }
  } catch (err) {
    console.error('Error deleting ICS calendar:', err);
  }
}

export async function fetchIcsCalendars() {
  try {
    const res = await fetch('/api/appointments/ics-calendars');
    if (!res.ok) return;
    const data = await res.json();
    icsCalendarsList = Array.isArray(data) ? data : [];
    renderIcsCalendarsList();
  } catch (err) {
    console.error('Error fetching ICS calendars:', err);
  }
}

function renderIcsCalendarsList() {
  const container = document.getElementById('icsCalendarsList');
  if (!container) return;

  if (!icsCalendarsList || icsCalendarsList.length === 0) {
    container.innerHTML = '<p style="font-size: 0.85rem; color: var(--text-muted); margin: 0;">Noch keine ICS-Kalender importiert.</p>';
    return;
  }

  container.innerHTML = icsCalendarsList.map(cal => `
    <div class="ics-cal-row">
      <div class="ics-cal-main">
        <img class="ics-cal-icon" src="${getCalendarIconSrc(cal.icon)}" alt="">
        <div class="ics-cal-meta">
          <div class="ics-cal-title-row">
            <span class="ics-cal-dot" style="background:${escapeHtml(cal.color || '#38bdf8')};"></span>
            <span class="ics-cal-title">${escapeHtml(cal.title)}</span>
          </div>
          <span class="ics-cal-sub">${Number(cal.upcomingCount || 0)} Termine (30 Tage)${cal.remind ? ' · 🔔 Erinnerung aktiv' : ''}</span>
        </div>
      </div>
      <div class="ics-cal-actions">
        <button type="button" class="ics-cal-btn" onclick="editIcsCalendar('${escapeHtml(cal.id)}')" title="Bearbeiten / .ics ersetzen">
          <i class="fas fa-pen"></i>
        </button>
        <button type="button" class="ics-cal-btn danger" onclick="deleteIcsCalendar('${escapeHtml(cal.id)}')" title="Löschen">
          <i class="fas fa-trash-alt"></i>
        </button>
      </div>
    </div>
  `).join('');
}

function initIcsCalendarSettings() {
  if (document.getElementById('icsCalIconPicker')) {
    setIcsCalIconFn = setupIconPicker('icsCalIconPicker', 'icsCalIcon');
  }

  const colorInput = document.getElementById('icsCalColor');
  if (colorInput) {
    colorInput.addEventListener('input', (e) => updateIcsColorSwatches(e.target.value));
  }

  document.querySelectorAll('#icsCalColorSwatches .ics-color-swatch').forEach(btn => {
    btn.addEventListener('click', () => {
      const c = btn.dataset.color;
      if (colorInput) colorInput.value = c;
      updateIcsColorSwatches(c);
    });
  });

  const saveBtn = document.getElementById('saveIcsCalBtn');
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      const editId = document.getElementById('icsCalEditId')?.value.trim() || '';
      const title = document.getElementById('icsCalTitle')?.value.trim() || '';
      const color = document.getElementById('icsCalColor')?.value || '#38bdf8';
      const icon = document.getElementById('icsCalIcon')?.value || 'calendar';
      const remind = document.getElementById('icsCalRemind')?.checked || false;
      const fileInput = document.getElementById('icsCalFile');
      const file = fileInput?.files?.[0] || null;

      if (!title) {
        alert('Bitte einen Kalender-Titel eingeben.');
        return;
      }
      if (!editId && !file) {
        alert('Bitte eine .ics-Datei auswählen.');
        return;
      }

      const formData = new FormData();
      if (editId) formData.append('id', editId);
      formData.append('title', title);
      formData.append('color', color);
      formData.append('icon', icon);
      formData.append('remind', String(remind));
      if (file) formData.append('icsFile', file);

      try {
        const res = await fetch('/api/appointments/ics-calendars', {
          method: 'POST',
          body: formData
        });
        const data = await res.json();
        if (data.success) {
          resetIcsCalendarForm();
          await Promise.all([fetchIcsCalendars(), fetchAppointments()]);
        } else {
          alert(data.error || 'Fehler beim Speichern des ICS-Kalenders.');
        }
      } catch (err) {
        console.error('Error saving ICS calendar:', err);
      }
    });
  }

  const cancelBtn = document.getElementById('cancelEditIcsCalBtn');
  if (cancelBtn) {
    cancelBtn.addEventListener('click', resetIcsCalendarForm);
  }

  fetchIcsCalendars();
}

window.editIcsCalendar = editIcsCalendar;
window.deleteIcsCalendar = deleteIcsCalendar;

export async function deleteAppointment(id) {
  if (!confirm(getLangText('deletePersonConfirm') || 'Termin wirklich löschen?')) return;
  try {
    const response = await fetch(`/api/appointments/${id}`, {
      method: 'DELETE'
    });
    const data = await response.json();
    if (data.success) {
      fetchAppointments();
    } else {
      alert(data.error || "Fehler beim Löschen des Termins.");
    }
  } catch (err) {
    console.error("Error deleting appointment:", err);
  }
}

// Global verfügbar machen für inline onclick
window.deleteAppointment = deleteAppointment;

export let reminderInterval = null;

export function stopReminderSound() {
  if (reminderInterval) {
    clearInterval(reminderInterval);
    reminderInterval = null;
  }
}



export function checkCalendarReminders() {
  const todayStr = getLocalTodayStr();
  if (todayStr !== lastCalendarDate) {
    lastCalendarDate = todayStr;
    fetchAppointments();
    fetchIcsCalendars();
  }

  const now = new Date();
  const combined = [
    ...(Array.isArray(appointmentsList) ? appointmentsList : []),
    ...(Array.isArray(icsEventsList) ? icsEventsList : [])
  ];

  combined.forEach(appt => {
    if (!appt.remind || appt.allDay || disabledAppointmentReminders.has(appt.id)) return;

    const apptDateTime = new Date(`${appt.date}T${appt.time}`);
    const offsets = [60, 45, 30, 15, 0];

    offsets.forEach(offset => {
      const triggerTime = new Date(apptDateTime.getTime() - offset * 60000);
      const diffMs = now - triggerTime;

      if (diffMs >= 0 && diffMs < 30000) {
        const key = `${appt.id}_${offset}`;
        if (!checkedCalendarReminders.has(key)) {
          checkedCalendarReminders.add(key);
          triggerCalendarReminder(appt, offset);
        }
      }
    });
  });
}

export function triggerCalendarReminder(appt, offset) {
  stopReminderSound();

  const soundType = Config.get('reminder_sound', 'sound-gong');
  const loopType = Config.get('reminder_loop', 'loop-once');

  playSound(soundType);

  if (loopType === 'loop-repeat') {
    reminderInterval = setInterval(() => {
      playSound(soundType);
    }, 5000);
  }

  const modal = document.getElementById('reminderModal');
  const countdownEl = document.getElementById('reminderModalCountdown');
  const titleEl = document.getElementById('reminderModalApptTitle');
  const descEl = document.getElementById('reminderModalDesc');
  const closeBtn = document.getElementById('reminderCloseBtn');
  const disableAllBtn = document.getElementById('reminderDisableAllBtn');

  if (!modal || !countdownEl || !titleEl || !descEl) return;

  if (offset === 0) {
    countdownEl.textContent = getLangText('reminder_now') || 'Findet jetzt statt:';
  } else {
    const textPattern = getLangText('reminder_in_minutes') || 'In {mins} Minuten:';
    countdownEl.textContent = textPattern.replace('{mins}', offset);
  }

  titleEl.textContent = appt.title;
  descEl.textContent = appt.description || '';

  const closeModal = () => {
    modal.setAttribute('hidden', '');
    stopReminderSound();
  };

  closeBtn.onclick = closeModal;

  disableAllBtn.onclick = () => {
    disabledAppointmentReminders.add(appt.id);
    saveDisabledReminders();
    closeModal();
  };

  modal.removeAttribute('hidden');
}
