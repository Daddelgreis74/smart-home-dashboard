const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');
const { PORT, HOST, UPLOAD_DIR, CONFIG_FILE } = require('./src/config/env');
const { runMigration } = require('./src/config/migration');
const { initSockets } = require('./src/sockets');
const { initFritzboxConnections, pollPresence } = require('./src/services/fritzboxService');
const { initUdpListener } = require('./src/services/udpService');
const { initGo2rtc, stopGo2rtc, attachGo2rtcWsProxy } = require('./src/services/go2rtcService');

// Globales Error-Handling zur Vermeidung von Abstürzen bei unerwarteten Fehlern
process.on('uncaughtException', (err) => {
  console.error('[CRITICAL] Uncaught Exception:', err.stack || err.message || err);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('[CRITICAL] Unhandled Rejection at:', promise, 'reason:', reason);
});

// 1. Führe eventuelle Migrationen alter Pfade/Dateien durch
runMigration();

// 2. Express App Setup
const app = express();

// Cache index.html at server startup with the correct version
let cachedIndexHtml = '';
try {
  const indexPath = path.join(__dirname, 'public', 'index.html');
  if (fs.existsSync(indexPath)) {
    let html = fs.readFileSync(indexPath, 'utf8');
    const { version } = require('./package.json');
    cachedIndexHtml = html.replace(/\?v=[^"'&\s]+/g, `?v=${version}-${Date.now()}`);
  }
} catch (err) {
  console.error('[Server] Fehler beim Cachen von index.html beim Start:', err.message);
}

app.get(['/', '/index.html', '/setup.html'], (req, res) => {
  let setupCompleted = false;
  if (fs.existsSync(CONFIG_FILE)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      setupCompleted = (cfg.setup_completed === true);
    } catch (e) {
      setupCompleted = false;
    }
  }

  if (!setupCompleted) {
    res.sendFile(path.join(__dirname, 'public', 'setup.html'));
  } else {
    if (req.path === '/setup.html') {
      return res.redirect('/');
    }
    if (cachedIndexHtml) {
      res.send(cachedIndexHtml);
    } else {
      const indexPath = path.join(__dirname, 'public', 'index.html');
      res.sendFile(indexPath);
    }
  }
});

const compression = require('compression');
app.use(compression());
app.use(express.static('public', {
  maxAge: '7d',
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html') || filePath.endsWith('.js') || filePath.endsWith('.css')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));
app.use('/uploads', express.static(UPLOAD_DIR));
app.use('/api/note', express.json({ limit: '5mb' }));
app.use(express.json({ limit: '256kb' }));

// 3. HTTP Server erstellen
const server = http.createServer(app);

// 5. Socket.io initialisieren
const io = new Server(server, { destroyUpgrade: false });
app.set('io', io); // Macht 'io' in Routern über req.app.get('io') verfügbar
attachGo2rtcWsProxy(server);

// 6. API-Routen registrieren
app.use('/api/config', require('./src/routes/config'));
app.use('/api/tasmota', require('./src/routes/tasmota'));
app.use('/api/fritzbox', require('./src/routes/fritzbox'));
app.use('/api/presence', require('./src/routes/presence'));
app.use('/api/radio', require('./src/routes/radio'));
app.use('/api/appointments', require('./src/routes/appointments'));
app.use('/api/cameras', require('./src/routes/cameras'));
app.use('/api/weather', require('./src/routes/weather'));
app.use('/api/note', require('./src/routes/note'));

// Version endpoint – serves current app version from package.json
app.get('/api/version', (req, res) => {
  const { version } = require('./package.json');
  res.json({ version });
});

// 9. Server starten & Services initialisieren (nur wenn direkt gestartet)
if (require.main === module) {
  // Realtime Sockets & Services initialisieren
  initSockets(io);
  initFritzboxConnections(io);
  initUdpListener(io);
  initGo2rtc();

  process.on('SIGINT', () => { stopGo2rtc(); process.exit(0); });
  process.on('SIGTERM', () => { stopGo2rtc(); process.exit(0); });

  // Presence-Polling starten (Fritz!Box-Abfrage)
  setInterval(pollPresence, 30000);
  setTimeout(pollPresence, 5000);

  server.listen(PORT, HOST, () => {
    console.log(`Server läuft auf http://${HOST}:${PORT}`);
  });
}

module.exports = app;
