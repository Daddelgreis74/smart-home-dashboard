import { Config } from './config.js';
import { getLangText, getTimestampedUrl } from './utils.js';

export let activeCameraIntervals = {};
export let activeMsePlayers = {};
export let currentCameras = [];
export let fullscreenInterval = null;
export let fullscreenMsePlayer = null;
let editingCameraId = null;
let pendingPinCamera = null;
let pendingPinOnSuccess = null;
let enteredCameraPin = '';

function renderPinDots() {
  const dotsEl = document.getElementById('cameraPinDots');
  if (!dotsEl) return;
  dotsEl.innerHTML = '';
  for (let i = 0; i < enteredCameraPin.length; i++) {
    const dot = document.createElement('span');
    dot.className = 'camera-pin-dot';
    dotsEl.appendChild(dot);
  }
}

function closeCameraPinModal() {
  const overlay = document.getElementById('cameraPinOverlay');
  if (overlay) overlay.setAttribute('hidden', '');
  pendingPinCamera = null;
  pendingPinOnSuccess = null;
  enteredCameraPin = '';
  renderPinDots();
  const errEl = document.getElementById('cameraPinError');
  if (errEl) errEl.textContent = '';
}

function openCameraPinModal(camera, onSuccess) {
  const overlay = document.getElementById('cameraPinOverlay');
  const titleEl = document.getElementById('cameraPinTitle');
  const errEl = document.getElementById('cameraPinError');
  if (!overlay) {
    onSuccess();
    return;
  }
  pendingPinCamera = camera;
  pendingPinOnSuccess = onSuccess;
  enteredCameraPin = '';
  if (titleEl) titleEl.textContent = `${camera.name} entsperren`;
  if (errEl) errEl.textContent = '';
  renderPinDots();
  overlay.removeAttribute('hidden');
}

async function submitCameraPin() {
  if (!pendingPinCamera || !enteredCameraPin) return;
  const errEl = document.getElementById('cameraPinError');
  try {
    const res = await fetch(`/api/cameras/unlock/${encodeURIComponent(pendingPinCamera.id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: enteredCameraPin })
    });
    const data = await res.json();
    if (res.ok && data && data.success) {
      const cb = pendingPinOnSuccess;
      closeCameraPinModal();
      if (typeof cb === 'function') cb();
    } else {
      if (errEl) errEl.textContent = (data && data.error) ? data.error : 'Falsche PIN.';
      enteredCameraPin = '';
      renderPinDots();
    }
  } catch (err) {
    if (errEl) errEl.textContent = 'Prüfung fehlgeschlagen.';
  }
}

function openCameraFullscreen(c, streamProxyUrl, useMse) {
  const overlay = document.getElementById('cameraFullscreenOverlay');
  const fsImg = document.getElementById('fullscreenCameraImg');
  const fsVideo = document.getElementById('fullscreenCameraVideo');
  const fsTitle = document.getElementById('fullscreenCameraTitle');
  const ptzControls = document.getElementById('cameraFullscreenPtzControls');

  if (!overlay || !fsImg) return;
  if (fullscreenInterval) {
    clearInterval(fullscreenInterval);
    fullscreenInterval = null;
  }
  if (fullscreenMsePlayer) {
    fullscreenMsePlayer.stop();
    fullscreenMsePlayer = null;
  }

  fsImg.dataset.cameraId = c.id;
  if (fsTitle) fsTitle.textContent = c.name;
  if (ptzControls) {
    ptzControls.style.display = (c.ptz === true) ? 'flex' : 'none';
  }

  overlay.removeAttribute('hidden');

  if (useMse && fsVideo) {
    fsImg.style.display = 'none';
    fsImg.src = '';
    fsVideo.style.display = 'block';
    fullscreenMsePlayer = createMsePlayer(fsVideo, c.id);
  } else {
    if (fsVideo) fsVideo.style.display = 'none';
    fsImg.style.display = '';
    fsImg.src = getTimestampedUrl(streamProxyUrl);

    const refreshMs = c.interval > 0 ? (c.interval * 1000) : (240 * 1000);
    fullscreenInterval = setInterval(() => {
      fsImg.src = getTimestampedUrl(streamProxyUrl);
    }, refreshMs);

    fsImg.onerror = () => {
      console.warn(`[Camera Fullscreen Error] Failed to load fullscreen for '${c.name}'.`);
      setTimeout(() => {
        if (!overlay.hasAttribute('hidden')) {
          fsImg.src = getTimestampedUrl(streamProxyUrl);
        }
      }, 3000);
    };
  }
}

function resetCameraForm() {
  const nameInput = document.getElementById('cameraManName');
  const urlInput = document.getElementById('cameraManUrl');
  const intervalSelect = document.getElementById('cameraManInterval');
  const ptzCheckbox = document.getElementById('cameraManPtz');
  const ptzCreds = document.getElementById('cameraManPtzCreds');
  const ptzHostInput = document.getElementById('cameraManPtzHost');
  const ptzPortInput = document.getElementById('cameraManPtzPort');
  const ptzUserInput = document.getElementById('cameraManPtzUser');
  const ptzPassInput = document.getElementById('cameraManPtzPass');
  const privacyCheckbox = document.getElementById('cameraManPrivacy');
  const privacyPinBox = document.getElementById('cameraManPrivacyPinBox');
  const privacyPinInput = document.getElementById('cameraManPrivacyPin');
  const addBtn = document.getElementById('addCameraBtn');
  const cancelBtn = document.getElementById('cancelEditCameraBtn');

  editingCameraId = null;
  if (nameInput) nameInput.value = '';
  if (urlInput) urlInput.value = '';
  if (intervalSelect) intervalSelect.value = '0';
  if (ptzCheckbox) ptzCheckbox.checked = false;
  if (ptzCreds) ptzCreds.style.display = 'none';
  if (ptzHostInput) ptzHostInput.value = '';
  if (ptzPortInput) ptzPortInput.value = '2020';
  if (ptzUserInput) ptzUserInput.value = '';
  if (ptzPassInput) ptzPassInput.value = '';
  if (privacyCheckbox) privacyCheckbox.checked = false;
  if (privacyPinBox) privacyPinBox.style.display = 'none';
  if (privacyPinInput) privacyPinInput.value = '';
  if (cancelBtn) cancelBtn.style.display = 'none';
  if (addBtn) {
    const lang = Config.get('dashboard_lang', 'de');
    const addLabel = (window.translations && window.translations[lang] && window.translations[lang].camera_add_btn)
      ? window.translations[lang].camera_add_btn
      : 'Kamera hinzufügen';
    addBtn.innerHTML = `<i class="fas fa-plus"></i> <span data-i18n="camera_add_btn">${addLabel}</span>`;
  }
}

export function editCamera(id) {
  const cam = currentCameras.find((c) => c.id === id);
  if (!cam) return;

  const nameInput = document.getElementById('cameraManName');
  const urlInput = document.getElementById('cameraManUrl');
  const intervalSelect = document.getElementById('cameraManInterval');
  const ptzCheckbox = document.getElementById('cameraManPtz');
  const ptzCreds = document.getElementById('cameraManPtzCreds');
  const ptzHostInput = document.getElementById('cameraManPtzHost');
  const ptzPortInput = document.getElementById('cameraManPtzPort');
  const ptzUserInput = document.getElementById('cameraManPtzUser');
  const ptzPassInput = document.getElementById('cameraManPtzPass');
  const privacyCheckbox = document.getElementById('cameraManPrivacy');
  const privacyPinBox = document.getElementById('cameraManPrivacyPinBox');
  const privacyPinInput = document.getElementById('cameraManPrivacyPin');
  const addBtn = document.getElementById('addCameraBtn');
  const cancelBtn = document.getElementById('cancelEditCameraBtn');

  editingCameraId = cam.id;
  if (nameInput) nameInput.value = cam.name || '';
  if (urlInput) urlInput.value = cam.url || '';
  if (intervalSelect) intervalSelect.value = String(cam.interval || 0);
  if (ptzCheckbox) ptzCheckbox.checked = cam.ptz === true;
  if (ptzCreds) ptzCreds.style.display = cam.ptz === true ? 'flex' : 'none';
  if (ptzHostInput) ptzHostInput.value = cam.ptzHost || '';
  if (ptzPortInput) ptzPortInput.value = String(cam.ptzPort || 2020);
  if (ptzUserInput) ptzUserInput.value = cam.ptzUser || '';
  if (ptzPassInput) ptzPassInput.value = cam.ptzPass || '';
  if (privacyCheckbox) privacyCheckbox.checked = cam.privacy === true;
  if (privacyPinBox) privacyPinBox.style.display = cam.privacy === true ? 'flex' : 'none';
  if (privacyPinInput) privacyPinInput.value = cam.privacyPin || '';
  if (addBtn) addBtn.innerHTML = '<i class="fas fa-save"></i> <span>Änderungen speichern</span>';
  if (cancelBtn) cancelBtn.style.display = 'inline-flex';
  if (nameInput) {
    nameInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
    nameInput.focus();
  }
}

function isCameraRtsp(cam) {
  return Boolean(cam && (cam.isRtsp || /^rtsps?:\/\//i.test(cam.url || '')));
}

function getSupportedMseCodecs() {
  if (typeof window.MediaSource === 'undefined') return [];
  const candidates = [
    { mime: 'video/mp4; codecs="avc1.640029"', name: 'avc1.640029' },
    { mime: 'video/mp4; codecs="avc1.42E01E"', name: 'avc1.42E01E' },
    { mime: 'video/mp4; codecs="hev1.1.6.L153.B0"', name: 'hev1.1.6.L153.B0' },
    { mime: 'audio/mp4; codecs="mp4a.40.2"', name: 'mp4a.40.2' },
    { mime: 'audio/mp4; codecs="opus"', name: 'opus' }
  ];
  return candidates.filter((c) => MediaSource.isTypeSupported(c.mime)).map((c) => c.name);
}

function createMsePlayer(videoEl, camId) {
  let ws = null;
  let ms = null;
  let sb = null;
  let objectUrl = null;
  let reconnectTimer = null;
  let stopped = false;
  let queue = [];
  let hasInitSegment = false;

  const cleanupMedia = () => {
    queue = [];
    hasInitSegment = false;
    sb = null;
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
    if (videoEl) {
      videoEl.removeAttribute('src');
      videoEl.load();
    }
  };

  const flushQueue = () => {
    if (stopped || !sb || sb.updating || queue.length === 0) return;
    const chunk = queue.shift();
    try {
      sb.appendBuffer(chunk);
      hasInitSegment = true;
    } catch (err) {
      if (err && err.name === 'QuotaExceededError' && videoEl.buffered && videoEl.buffered.length > 0) {
        queue.unshift(chunk);
        try {
          const start = videoEl.buffered.start(0);
          const end = videoEl.buffered.end(videoEl.buffered.length - 1);
          if (end - start > 1) {
            sb.remove(start, end - 1);
            return;
          }
        } catch (trimErr) { /* ignore */ }
      }
      console.warn('[go2rtc MSE] Buffer-Fehler:', err.message);
    }
  };

  const onUpdateEnd = () => {
    if (stopped || !sb || sb.updating) return;
    if (videoEl.buffered && videoEl.buffered.length > 0) {
      const start = videoEl.buffered.start(0);
      const end = videoEl.buffered.end(videoEl.buffered.length - 1);
      if (videoEl.currentTime < start || (end - videoEl.currentTime > 2.5)) {
        videoEl.currentTime = Math.max(start, end - 0.15);
      }
      if (videoEl.paused) {
        videoEl.play().catch(() => {});
      }
      if (end - start > 20) {
        try {
          sb.remove(start, end - 5);
          return;
        } catch (err) { /* ignore */ }
      }
    }
    flushQueue();
  };

  const connect = () => {
    if (stopped || !videoEl || !videoEl.isConnected) return;
    cleanupMedia();

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/api/cameras/ws/${encodeURIComponent(camId)}`;
    ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';

    ws.onopen = () => {
      const codecs = getSupportedMseCodecs();
      ws.send(JSON.stringify({ type: 'mse', value: codecs.join(',') }));
    };

    ws.onmessage = (ev) => {
      if (stopped) return;
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'mse' && msg.value) {
            ms = new MediaSource();
            objectUrl = URL.createObjectURL(ms);
            videoEl.src = objectUrl;
            ms.addEventListener('sourceopen', () => {
              if (stopped || !ms || ms.readyState !== 'open') return;
              try {
                sb = ms.addSourceBuffer(msg.value);
                sb.mode = 'segments';
                sb.addEventListener('updateend', onUpdateEnd);
                flushQueue();
                videoEl.play().catch(() => {});
              } catch (err) {
                console.warn('[go2rtc MSE] SourceBuffer fehlgeschlagen:', err.message);
              }
            }, { once: true });
          } else if (msg.type === 'error') {
            console.warn('[go2rtc MSE] Stream-Fehler:', msg.value);
          }
        } catch (err) {
          console.warn('[go2rtc MSE] Ungültige Nachricht:', err.message);
        }
      } else if (ev.data instanceof ArrayBuffer) {
        if (hasInitSegment && queue.length > 60) {
          queue = [];
        }
        queue.push(ev.data);
        flushQueue();
      }
    };

    const scheduleReconnect = () => {
      if (stopped) return;
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        if (!stopped && videoEl && videoEl.isConnected) {
          connect();
        }
      }, 3000);
    };

    ws.onerror = () => {
      if (ws) ws.close();
    };
    ws.onclose = scheduleReconnect;
  };

  connect();

  return {
    stop() {
      stopped = true;
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      if (ws) {
        ws.onclose = null;
        ws.onerror = null;
        ws.onmessage = null;
        try { ws.close(); } catch (err) { /* ignore */ }
        ws = null;
      }
      cleanupMedia();
    }
  };
}

export async function initCameraWidget(socket) {
  const addBtn = document.getElementById('addCameraBtn');
  const cancelBtn = document.getElementById('cancelEditCameraBtn');
  const ptzCheckbox = document.getElementById('cameraManPtz');
  const ptzCreds = document.getElementById('cameraManPtzCreds');
  const privacyCheckbox = document.getElementById('cameraManPrivacy');
  const privacyPinBox = document.getElementById('cameraManPrivacyPinBox');

  if (cancelBtn) {
    cancelBtn.addEventListener('click', resetCameraForm);
  }

  // PTZ-Optionen ein-/ausblenden
  if (ptzCheckbox && ptzCreds) {
    ptzCheckbox.addEventListener('change', () => {
      ptzCreds.style.display = ptzCheckbox.checked ? 'flex' : 'none';
    });
  }

  // Privatsphäre-PIN ein-/ausblenden
  if (privacyCheckbox && privacyPinBox) {
    privacyCheckbox.addEventListener('change', () => {
      privacyPinBox.style.display = privacyCheckbox.checked ? 'flex' : 'none';
    });
  }

  // 1. Kamera hinzufügen Handler
  if (addBtn) {
    addBtn.addEventListener('click', async () => {
      const nameInput = document.getElementById('cameraManName');
      const urlInput = document.getElementById('cameraManUrl');
      const intervalSelect = document.getElementById('cameraManInterval');
      const ptzHostInput = document.getElementById('cameraManPtzHost');
      const ptzPortInput = document.getElementById('cameraManPtzPort');
      const ptzUserInput = document.getElementById('cameraManPtzUser');
      const ptzPassInput = document.getElementById('cameraManPtzPass');
      const privacyPinInput = document.getElementById('cameraManPrivacyPin');

      if (!nameInput || !urlInput) return;

      const name = nameInput.value.trim();
      const url = urlInput.value.trim();
      const interval = Number(intervalSelect ? intervalSelect.value : 0);
      const ptz = ptzCheckbox ? ptzCheckbox.checked : false;
      const ptzHost = ptzHostInput ? ptzHostInput.value.trim() : '';
      const ptzPort = ptzPortInput ? (Number(ptzPortInput.value) || 2020) : 2020;
      const ptzUser = ptzUserInput ? ptzUserInput.value.trim() : '';
      const ptzPass = ptzPassInput ? ptzPassInput.value : '';
      const privacy = privacyCheckbox ? privacyCheckbox.checked : false;
      const privacyPin = privacyPinInput ? privacyPinInput.value.trim() : '';

      if (!name || !url) {
        alert(getLangText('enterCamera'));
        return;
      }

      if (privacy && !privacyPin) {
        alert('Bitte eine PIN für den Privatsphäre-Modus eingeben.');
        return;
      }

      try {
        const payload = {
          ...(editingCameraId ? { id: editingCameraId } : {}),
          name,
          url,
          interval,
          ptz,
          ptzHost,
          ptzPort,
          ptzUser,
          ptzPass,
          privacy,
          privacyPin
        };
        const res = await fetch('/api/cameras', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (data && data.success) {
          resetCameraForm();
        } else {
          alert('Fehler beim Speichern: ' + (data.error || 'Unbekannter Fehler'));
        }
      } catch (err) {
        console.error('Fehler beim Speichern der Kamera:', err);
        alert('Fehler beim Speichern der Kamera: ' + err.message);
      }
    });
  }

  // 2. Vollbild Schließen Handler
  const closeOverlayBtn = document.getElementById('closeCameraFullscreen');
  const overlay = document.getElementById('cameraFullscreenOverlay');
  if (closeOverlayBtn && overlay) {
    const closeOverlay = () => {
      overlay.setAttribute('hidden', '');
      const fsImg = document.getElementById('fullscreenCameraImg');
      const fsVideo = document.getElementById('fullscreenCameraVideo');
      const ptzControls = document.getElementById('cameraFullscreenPtzControls');
      if (ptzControls) ptzControls.style.display = 'none';
      if (fullscreenMsePlayer) {
        fullscreenMsePlayer.stop();
        fullscreenMsePlayer = null;
      }
      if (fsVideo) {
        fsVideo.style.display = 'none';
      }
      if (fsImg) {
        fsImg.style.display = '';
        fsImg.src = '';
        delete fsImg.dataset.cameraId;
      }
      if (fullscreenInterval) {
        clearInterval(fullscreenInterval);
        fullscreenInterval = null;
      }
    };
    closeOverlayBtn.addEventListener('click', closeOverlay);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay || e.target.classList.contains('fullscreen-content')) {
        closeOverlay();
      }
    });
  }

  // 2b. Privacy PIN-Pad Handler
  const pinOverlay = document.getElementById('cameraPinOverlay');
  const closePinBtn = document.getElementById('closeCameraPinOverlay');
  const pinPad = document.getElementById('cameraPinPad');

  if (closePinBtn && pinOverlay) {
    closePinBtn.addEventListener('click', closeCameraPinModal);
    pinOverlay.addEventListener('click', (e) => {
      if (e.target === pinOverlay) closeCameraPinModal();
    });
  }
  if (pinPad) {
    pinPad.addEventListener('click', (e) => {
      const btn = e.target.closest('.camera-pin-key');
      if (!btn) return;
      const key = btn.dataset.key;
      const errEl = document.getElementById('cameraPinError');
      if (errEl) errEl.textContent = '';
      if (key === 'back') {
        enteredCameraPin = enteredCameraPin.slice(0, -1);
        renderPinDots();
      } else if (key === 'submit') {
        submitCameraPin();
      } else if (/^\d$/.test(key) && enteredCameraPin.length < 12) {
        enteredCameraPin += key;
        renderPinDots();
      }
    });
  }
  document.addEventListener('keydown', (e) => {
    if (!pinOverlay || pinOverlay.hasAttribute('hidden')) return;
    if (/^\d$/.test(e.key) && enteredCameraPin.length < 12) {
      enteredCameraPin += e.key;
      renderPinDots();
    } else if (e.key === 'Backspace') {
      enteredCameraPin = enteredCameraPin.slice(0, -1);
      renderPinDots();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      submitCameraPin();
    } else if (e.key === 'Escape') {
      closeCameraPinModal();
    }
  });

  // 3. PTZ Steuerungs-Buttons Initialisierung
  let ptzBusy = false;
  const sendPtz = async (dir) => {
    const fsImg = document.getElementById('fullscreenCameraImg');
    const camId = fsImg ? fsImg.dataset.cameraId : null;
    if (!camId || (ptzBusy && dir !== 'stop')) return;

    ptzBusy = true;
    try {
      await fetch(`/api/cameras/ptz/${camId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ direction: dir })
      });
    } catch (err) {
      console.error('[PTZ Error] Senden fehlgeschlagen:', err);
    } finally {
      ptzBusy = false;
    }
  };

  const btnUp = document.getElementById('ptzBtnMoveUp');
  const btnDown = document.getElementById('ptzBtnMoveDown');
  const btnLeft = document.getElementById('ptzBtnMoveLeft');
  const btnRight = document.getElementById('ptzBtnMoveRight');

  if (btnUp) btnUp.addEventListener('click', (e) => { e.stopPropagation(); sendPtz('up'); });
  if (btnDown) btnDown.addEventListener('click', (e) => { e.stopPropagation(); sendPtz('down'); });
  if (btnLeft) btnLeft.addEventListener('click', (e) => { e.stopPropagation(); sendPtz('left'); });
  if (btnRight) btnRight.addEventListener('click', (e) => { e.stopPropagation(); sendPtz('right'); });

  // 4. Socket-Event Registrierung
  socket.on('cameras-updated', (cameras) => {
    currentCameras = cameras;
    renderCameraSettings(cameras);
    renderCameraWidget(cameras);
  });

  // 5. Initialer Abruf
  try {
    const res = await fetch('/api/cameras');
    const cameras = await res.json();
    if (Array.isArray(cameras)) {
      currentCameras = cameras;
      renderCameraSettings(cameras);
      renderCameraWidget(cameras);
    }
  } catch (err) {
    console.error('Initialer Kamera-Abruf fehlgeschlagen:', err);
  }

  // 6. Watchdogs für Tab-Aktivierung & Online-Status
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && currentCameras.length > 0) {
      console.log('[Camera Watchdog] Tab aktiv - aktualisiere Feeds...');
      renderCameraWidget(currentCameras);
      
      const overlayEl = document.getElementById('cameraFullscreenOverlay');
      const fsImg = document.getElementById('fullscreenCameraImg');
      if (overlayEl && !overlayEl.hasAttribute('hidden') && fsImg) {
        const activeFullscreenCameraId = fsImg.dataset.cameraId;
        const activeCam = currentCameras.find(c => c.id === activeFullscreenCameraId);
        if (activeCam) {
          const fsVideo = document.getElementById('fullscreenCameraVideo');
          if (isCameraRtsp(activeCam) && activeCam.interval === 0 && typeof window.MediaSource !== 'undefined' && fsVideo) {
            if (fullscreenMsePlayer) {
              fullscreenMsePlayer.stop();
            }
            fullscreenMsePlayer = createMsePlayer(fsVideo, activeCam.id);
          } else {
            fsImg.src = getTimestampedUrl(`/api/cameras/stream/${activeCam.id}`);
          }
        }
      }
    }
  });

  window.addEventListener('online', () => {
    if (currentCameras.length > 0) {
      console.log('[Camera Watchdog] Netzwerk wieder online - aktualisiere Feeds...');
      renderCameraWidget(currentCameras);
    }
  });
}

export function renderCameraSettings(cameras) {
  const list = document.getElementById('cameraSettingsList');
  if (!list) return;
  list.innerHTML = '';

  if (cameras.length === 0) {
    const lang = Config.get('dashboard_lang', 'de');
    list.innerHTML = `<div style="font-size: 11px; color: var(--text-muted); text-align: center; padding: 10px;">${(window.translations && window.translations[lang]) ? window.translations[lang].camera_no_cameras || 'Keine Kameras registriert.' : 'Keine Kameras registriert.'}</div>`;
    return;
  }

  cameras.forEach(c => {
    const row = document.createElement('div');
    row.className = 'tasmota-row';
    row.style.cssText = 'display: flex; align-items: center; justify-content: space-between; padding: 8px; background: rgba(255,255,255,0.02); border-radius: 8px; border: 1px solid rgba(255,255,255,0.05);';
    
    let modeText = isCameraRtsp(c) ? 'RTSP Live (go2rtc)' : 'Live-Video (MJPEG)';
    if (c.interval === 1) modeText = isCameraRtsp(c) ? 'RTSP Snapshot: 1s' : 'Aktualisierung: 1s';
    else if (c.interval > 1) modeText = isCameraRtsp(c) ? `RTSP Snapshot: ${c.interval}s` : `Aktualisierung: ${c.interval}s`;

    const ptzBadge = c.ptz ? '<span style="font-size: 8.5px; background: rgba(0,240,255,0.15); color: var(--primary); padding: 2px 6px; border-radius: 4px; border: 1px solid rgba(0,240,255,0.3); font-weight: 600; width: fit-content;">ONVIF PTZ</span>' : '';
    const privacyBadge = c.privacy ? '<span style="font-size: 8.5px; background: rgba(245,158,11,0.16); color: #fbbf24; padding: 2px 6px; border-radius: 4px; border: 1px solid rgba(245,158,11,0.35); font-weight: 600; width: fit-content;"><i class="fas fa-lock"></i> Privat</span>' : '';

    row.innerHTML = `
      <div style="display: flex; flex-direction: column; text-align: left; gap: 3px;">
        <div style="display: flex; align-items: center; gap: 6px;">
          <span class="t-name" style="font-weight: 700;">${c.name}</span>
          ${ptzBadge}
          ${privacyBadge}
        </div>
        <span class="t-ip" style="font-size: 9px; color: var(--text-muted); word-break: break-all; max-width: 250px;">${c.url.substring(0, 50)}${c.url.length > 50 ? '...' : ''}</span>
        <span style="font-size: 9px; color: var(--primary); font-weight: 600;">${modeText}</span>
      </div>
      <div style="display: flex; gap: 6px; flex-shrink: 0;">
        <button class="t-btn" style="padding: 6px 10px;" title="Kamera bearbeiten" onclick="editCamera('${c.id}')"><i class="fas fa-pen"></i></button>
        <button class="t-btn danger" style="padding: 6px 10px;" title="Kamera löschen" onclick="removeCamera('${c.id}')"><i class="fas fa-trash"></i></button>
      </div>
    `;
    list.appendChild(row);
  });
}

export async function removeCamera(id) {
  if (!confirm(getLangText('deleteCameraConfirm'))) return;
  try {
    const res = await fetch('/api/cameras/' + id, { method: 'DELETE' });
    const data = await res.json();
    if (data.success && editingCameraId === id) {
      resetCameraForm();
    } else if (!data.success) {
      alert(getLangText('deleteCameraError') + ' ' + (data.error || 'Error'));
    }
  } catch (err) {
    console.error('Delete camera failed:', err);
  }
}

// Make globally accessible
window.removeCamera = removeCamera;
window.editCamera = editCamera;

export function renderCameraWidget(cameras) {
  const grid = document.getElementById('cameraGrid');
  if (!grid) return;

  Object.values(activeCameraIntervals).forEach(clearInterval);
  activeCameraIntervals = {};
  Object.values(activeMsePlayers).forEach((player) => player.stop());
  activeMsePlayers = {};

  grid.className = 'camera-grid';
  grid.innerHTML = '';

  if (cameras.length === 0) {
    const lang = Config.get('dashboard_lang', 'de');
    grid.innerHTML = `<div class="no-cameras">${(window.translations && window.translations[lang]) ? window.translations[lang].camera_no_cameras || 'Keine Kameras eingerichtet.' : 'Keine Kameras eingerichtet.'}</div>`;
    return;
  }

  if (cameras.length === 1) grid.classList.add('cols-1');
  else if (cameras.length === 2) grid.classList.add('cols-2');
  else grid.classList.add('cols-4');

  cameras.forEach(c => {
    const card = document.createElement('div');
    card.className = c.privacy ? 'camera-card camera-private' : 'camera-card';
    card.style.cssText = 'position: relative; border-radius: 12px; overflow: hidden; background: rgba(0,0,0,0.4); aspect-ratio: 16/9; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: all var(--transition); border: 1px solid rgba(255,255,255,0.06);';
    
    const streamProxyUrl = `/api/cameras/stream/${c.id}`;
    const useMse = isCameraRtsp(c) && c.interval === 0 && typeof window.MediaSource !== 'undefined';

    let mediaEl;
    if (useMse) {
      const video = document.createElement('video');
      video.className = 'camera-feed-video';
      video.autoplay = true;
      video.muted = true;
      video.playsInline = true;
      video.style.cssText = 'width: 100%; height: 100%; object-fit: cover;';
      mediaEl = video;
    } else {
      const img = document.createElement('img');
      img.className = 'camera-feed-img';
      img.style.cssText = 'width: 100%; height: 100%; object-fit: cover; transition: filter var(--transition);';
      img.alt = c.name;
      img.src = streamProxyUrl;
      mediaEl = img;
    }

    const liveDot = document.createElement('div');
    liveDot.className = 'camera-live-dot';
    liveDot.style.cssText = 'position: absolute; top: 10px; right: 10px; display: flex; align-items: center; gap: 6px; padding: 4px 8px; background: rgba(0,0,0,0.6); border-radius: 20px; font-size: 8px; font-weight: 700; color: #fff; text-transform: uppercase; z-index: 2; border: 1px solid rgba(255,255,255,0.08);';
    liveDot.innerHTML = '<span class="led-dot red blinking"></span><span>Live</span>';

    const nameBadge = document.createElement('div');
    nameBadge.className = 'camera-name-badge';
    nameBadge.style.cssText = 'position: absolute; bottom: 8px; left: 8px; padding: 4px 8px; background: rgba(15, 18, 37, 0.75); backdrop-filter: blur(8px); border-radius: 6px; font-size: 10px; font-weight: 600; color: #fff; z-index: 2; border: 1px solid rgba(255,255,255,0.08);';
    nameBadge.textContent = c.name;

    card.append(mediaEl, liveDot, nameBadge);

    if (c.privacy) {
      const privOverlay = document.createElement('div');
      privOverlay.className = 'camera-privacy-overlay';
      privOverlay.innerHTML = '<div class="camera-privacy-pill"><i class="fas fa-lock"></i><span>Privat</span></div>';
      card.appendChild(privOverlay);
    }

    card.addEventListener('click', () => {
      if (c.privacy) {
        openCameraPinModal(c, () => openCameraFullscreen(c, streamProxyUrl, useMse));
      } else {
        openCameraFullscreen(c, streamProxyUrl, useMse);
      }
    });

    grid.appendChild(card);

    if (useMse) {
      activeMsePlayers[c.id] = createMsePlayer(mediaEl, c.id);
    } else {
      mediaEl.onerror = () => {
        console.warn(`[Camera Error] Failed to load feed for '${c.name}'. Reconnecting...`);
        setTimeout(() => {
          if (mediaEl.isConnected) {
            mediaEl.src = getTimestampedUrl(streamProxyUrl);
          }
        }, 3000);
      };

      if (c.interval > 0) {
        const intervalMs = c.interval * 1000;
        activeCameraIntervals[c.id] = setInterval(() => {
          mediaEl.src = getTimestampedUrl(streamProxyUrl);
        }, intervalMs);
      } else {
        activeCameraIntervals[c.id] = setInterval(() => {
          console.log(`[Camera Watchdog] Periodic auto-refresh for live camera '${c.name}'`);
          mediaEl.src = getTimestampedUrl(streamProxyUrl);
        }, 270000);
      }
    }
  });
}

