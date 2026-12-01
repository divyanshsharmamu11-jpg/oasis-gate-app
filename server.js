const express = require('express');
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const Database = require('better-sqlite3');
const webpush = require('web-push');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'oasisadmin';
const uploadDir = path.resolve('./public/uploads');
fs.mkdirSync(uploadDir, { recursive: true });

// Load or auto-generate persistent VAPID keys for Web Push
const vapidFile = path.resolve('./vapid.json');
let vapidKeys;
if (fs.existsSync(vapidFile)) {
  vapidKeys = JSON.parse(fs.readFileSync(vapidFile, 'utf8'));
} else {
  vapidKeys = webpush.generateVAPIDKeys();
  fs.writeFileSync(vapidFile, JSON.stringify(vapidKeys, null, 2));
}

webpush.setVapidDetails(
  'mailto:admin@oasisgate.org',
  vapidKeys.publicKey,
  vapidKeys.privateKey
);

const db = new Database('./gate.db');
db.exec(`
  CREATE TABLE IF NOT EXISTS flats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    flat_number TEXT NOT NULL UNIQUE
  );

  CREATE TABLE IF NOT EXISTS visits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    flat_number TEXT NOT NULL,
    visitor_name TEXT NOT NULL,
    visitor_type TEXT NOT NULL,
    photo_url TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    responded_at TEXT
  );

  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    flat_number TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    subscription_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);

const flatCount = db.prepare('SELECT COUNT(*) AS count FROM flats').get().count;
if (flatCount === 0) {
  const defaultFlats = [
    'A-101', 'A-102', 'A-103', 'A-104',
    'B-201', 'B-202', 'B-203', 'B-204',
    'C-301', 'C-302', 'C-303', 'C-304'
  ];
  const ins = db.prepare('INSERT OR IGNORE INTO flats (flat_number) VALUES (?)');
  defaultFlats.forEach((f) => ins.run(f));
}

const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, uploadDir),
  filename: (_, __, cb) => cb(null, `${Date.now()}-${Math.round(Math.random() * 1e6)}.jpg`)
});
const upload = multer({ storage });

app.use(express.json());
app.use(express.static(path.resolve('./public')));

app.get('/guard', (_, res) => res.sendFile(path.resolve('./public/guard.html')));
app.get('/resident', (_, res) => res.sendFile(path.resolve('./public/resident.html')));
app.get('/admin', (_, res) => res.sendFile(path.resolve('./public/admin.html')));
app.get('/', (_, res) => res.sendFile(path.resolve('./public/resident.html')));

function requireAdmin(req, res, next) {
  const pw = req.headers['x-admin-password'];
  if (!pw || String(pw) !== String(ADMIN_PASSWORD)) {
    return res.status(401).json({ error: 'Invalid admin password' });
  }
  next();
}

app.post('/api/admin/login', (req, res) => {
  if (String(req.body.password || '') !== String(ADMIN_PASSWORD)) {
    return res.status(401).json({ error: 'Invalid admin password' });
  }
  res.json({ ok: true });
});

app.get('/api/push/public-key', (_, res) => {
  res.json({ publicKey: vapidKeys.publicKey });
});

app.post('/api/push/subscribe', (req, res) => {
  const flat_number = String(req.body.flat_number || '').trim().toUpperCase();
  const subscription = req.body.subscription;
  if (!flat_number || !subscription || !subscription.endpoint) {
    return res.status(400).json({ error: 'Flat and valid push subscription required' });
  }

  db.prepare(`
    INSERT INTO push_subscriptions (flat_number, endpoint, subscription_json, created_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET
      flat_number = excluded.flat_number,
      subscription_json = excluded.subscription_json
  `).run(flat_number, subscription.endpoint, JSON.stringify(subscription), new Date().toISOString());

  res.json({ ok: true });
});

async function sendBackgroundPush(visit) {
  const subs = db
    .prepare('SELECT id, endpoint, subscription_json FROM push_subscriptions WHERE flat_number = ?')
    .all(visit.flat_number);

  const payload = JSON.stringify({
    visitId: visit.id,
    flat_number: visit.flat_number,
    title: `Gate Visitor • Flat ${visit.flat_number}`,
    body: `${visit.visitor_name} (${visit.visitor_type}) is waiting at the gate.`,
    photo_url: visit.photo_url || null
  });

  console.log(`[WebPush] Sending to ${subs.length} device(s) for flat ${visit.flat_number}`);
  for (const row of subs) {
    try {
      const subObj = JSON.parse(row.subscription_json);
      const resPush = await webpush.sendNotification(subObj, payload, {
        TTL: 300,
        urgency: "high"
      });
      console.log(`[WebPush] Delivered #${row.id} -> HTTP ${resPush.statusCode} (${new URL(subObj.endpoint).host})`);
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(row.id);
      } else {
        console.error('[WebPush] Send failed:', err.message);
      }
    }
  }
}


app.post("/api/push/test", async (req, res) => {
  const flat_number = String(req.body.flat_number || "A-101").trim().toUpperCase();
  const subs = db.prepare("SELECT id, subscription_json FROM push_subscriptions WHERE flat_number = ?").all(flat_number);
  if (!subs.length) return res.status(404).json({ error: "No push subscription saved for " + flat_number });
  const results = [];
  for (const row of subs) {
    try {
      const r = await webpush.sendNotification(
        JSON.parse(row.subscription_json),
        JSON.stringify({
          visitId: Date.now(),
          flat_number,
          title: "Test Alert • Flat " + flat_number,
          body: "iOS background push is working!"
        }),
        { TTL: 60, urgency: "high" }
      );
      results.push({ id: row.id, statusCode: r.statusCode });
    } catch (e) {
      results.push({ id: row.id, error: e.message, statusCode: e.statusCode });
    }
  }
  res.json({ ok: true, results });
});

app.get('/api/flats', (_, res) => {
  const rows = db.prepare('SELECT id, flat_number FROM flats ORDER BY flat_number ASC').all();
  res.json(rows);
});

app.post('/api/admin/flats', requireAdmin, (req, res) => {
  const flat_number = String(req.body.flat_number || '').trim().toUpperCase();
  if (!flat_number) return res.status(400).json({ error: 'Flat number required' });
  db.prepare('INSERT OR IGNORE INTO flats (flat_number) VALUES (?)').run(flat_number);
  io.emit('flats_changed');
  res.json({ ok: true });
});

app.delete('/api/admin/flats/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM flats WHERE id = ?').run(req.params.id);
  io.emit('flats_changed');
  res.json({ ok: true });
});

app.get('/api/visits', (req, res) => {
  const { flat, date } = req.query;
  const conditions = [];
  const params = [];

  if (flat) {
    conditions.push('flat_number = ?');
    params.push(String(flat).trim().toUpperCase());
  }
  if (date) {
    conditions.push('substr(created_at, 1, 10) = ?');
    params.push(String(date).trim());
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db.prepare(`SELECT * FROM visits ${where} ORDER BY id DESC LIMIT 100`).all(...params);
  res.json(rows);
});

app.post('/api/visits', upload.single('photo'), async (req, res) => {
  const flat_number = String(req.body.flat_number || 'A-101').trim().toUpperCase();
  const visitor_name = String(req.body.visitor_name || 'Visitor').trim();
  const visitor_type = String(req.body.visitor_type || 'Guest').trim();
  const photo_url = req.file ? `/uploads/${req.file.filename}` : null;
  const created_at = new Date().toISOString();

  db.prepare('INSERT OR IGNORE INTO flats (flat_number) VALUES (?)').run(flat_number);

  const info = db
    .prepare(
      'INSERT INTO visits (flat_number, visitor_name, visitor_type, photo_url, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(flat_number, visitor_name, visitor_type, photo_url, 'pending', created_at);

  const visit = db.prepare('SELECT * FROM visits WHERE id = ?').get(info.lastInsertRowid);
  io.emit('new_visitor', visit);
  io.emit('visits_changed', visit);

  // Fire OS-level background Web Push even if the app was swiped away
  sendBackgroundPush(visit).catch(() => {});
  let ringCount = 0;
  const ringInterval = setInterval(() => {
    ringCount++;
    const current = db.prepare("SELECT * FROM visits WHERE id = ?").get(visit.id);
    if (!current || current.status !== "pending" || ringCount >= 6) {
      clearInterval(ringInterval);
      return;
    }
    sendBackgroundPush(current).catch(() => {});
  }, 5000);

  res.json({ ok: true, visit });
});

app.post('/api/visits/:id/decision', (req, res) => {
  const decision = req.body.decision === 'allowed' ? 'allowed' : 'denied';
  const responded_at = new Date().toISOString();

  db.prepare("UPDATE visits SET status = ?, responded_at = ? WHERE id = ? AND status = 'pending'").run(
    decision,
    responded_at,
    req.params.id
  );

  const visit = db.prepare('SELECT * FROM visits WHERE id = ?').get(req.params.id);
  if (!visit) return res.status(404).json({ error: 'Visit not found' });

  io.emit('visit_decided', visit);
  io.emit('visits_changed', visit);
  res.json({ ok: true, visit });
});

function getLanIPs() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) ips.push(net.address);
    }
  }
  return ips;
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log('\n==================================================');
  console.log(' Oasis Gate PWA Running');
  console.log(` Resident App : http://localhost:${PORT}/resident`);
  console.log(` Guard Panel  : http://localhost:${PORT}/guard`);
  console.log(` Admin Panel  : http://localhost:${PORT}/admin`);
  getLanIPs().forEach((ip) => {
    console.log(` Phone LAN    : http://${ip}:${PORT}/resident`);
  });
  console.log('==================================================\n');
});
