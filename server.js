
// oasis_ios_push_diag_v2
function normFlatCode(val) {
  return String(val || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

const crypto = require('crypto');
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { Server } = require('socket.io');
const webpush = require('web-push');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
const activeRingIntervals = new Map();

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'oasisadmin';
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
const USE_SUPABASE = Boolean(SUPABASE_URL && SUPABASE_KEY);

const uploadDir = USE_SUPABASE ? path.join('/tmp', 'uploads') : path.join(__dirname, 'public', 'uploads');
fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '.jpg') || '.jpg';
    cb(null, `visit-${Date.now()}-${Math.round(Math.random() * 1e6)}${ext}`);
  }
});
const upload = multer({ storage, limits: { fileSize: 8 * 1024 * 1024 } });


// oasis_inside_status_normalize_v1

// oasis_nocache_html_v1
app.use((req, res, next) => {
  if (["/guard", "/resident", "/admin", "/guard.html", "/resident.html", "/admin.html"].includes(req.path)) {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
  }
  next();
});

app.use((req, res, next) => {
  if (req.method === "GET" && req.path === "/api/visits") {
    const origJson = res.json.bind(res);
    res.json = (body) => {
      const fixRow = (v) => {
        if (!v || typeof v !== "object") return v;
        const st = String(v.status || "").toLowerCase();
        if ((st === "allowed" || st === "approved") && !v.exited_at && !v.inside_status) {
          return Object.assign({}, v, { inside_status: "inside", entered_at: v.entered_at || v.responded_at || v.created_at });
        }
        return v;
      };
      if (Array.isArray(body)) return origJson(body.map(fixRow));
      if (body && Array.isArray(body.visits)) return origJson(Object.assign({}, body, { visits: body.visits.map(fixRow) }));
      return origJson(body);
    };
  }
  next();
});

app.use(express.json({ limit: '8mb' }));
app.use(express.urlencoded({ extended: true, limit: '8mb' }));
app.use('/uploads', express.static(uploadDir));
app.use(express.static(path.join(__dirname, 'public')));

// VAPID keys
const vapidFile = path.join(__dirname, 'vapid.json');
let vapidKeys;
if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
  vapidKeys = {
    publicKey: process.env.VAPID_PUBLIC_KEY,
    privateKey: process.env.VAPID_PRIVATE_KEY
  };
} else if (fs.existsSync(vapidFile)) {
  vapidKeys = JSON.parse(fs.readFileSync(vapidFile, 'utf8'));
} else {
  vapidKeys = webpush.generateVAPIDKeys();
  fs.writeFileSync(vapidFile, JSON.stringify(vapidKeys, null, 2));
}

webpush.setVapidDetails(
  process.env.VAPID_SUBJECT || 'mailto:admin@oasisgate.org',
  vapidKeys.publicKey,
  vapidKeys.privateKey
);


const admin = require("firebase-admin");
const firebaseServiceAccountPath = path.join(__dirname, "firebase-service-account.json");
let fcmMessaging = null;
if (fs.existsSync(firebaseServiceAccountPath)) {
  try {
    if (!admin.apps.length) {
      admin.initializeApp({
        credential: admin.credential.cert(require(firebaseServiceAccountPath)),
      });
    }
    fcmMessaging = admin.messaging();
    console.log("[FCM] Firebase Admin initialized");
  } catch (err) {
    console.error("[FCM] Init failed:", err.message);
  }
}

async function sendGateFcmNotification(fcmToken, visit) {
  if (!fcmMessaging || !fcmToken) return;
  const flatNumber = visit.flat_number || "";
  const visitorName = visit.visitor_name || "Visitor";
  const visitorType = visit.visitor_type || "Guest";
  await fcmMessaging.send({
    token: fcmToken,
    data: {
      type: "gate_visitor",
      visitId: String(visit.id || ""),
      flatNumber: String(flatNumber),
      visitorName: String(visitorName),
      visitorType: String(visitorType),
      apiBaseUrl: process.env.PUBLIC_APP_URL || "https://oasis-gate-app-1.onrender.com",
    },
    android: {
      priority: "high",
      ttl: 120000,
    },
  });
}
const DEFAULT_FLATS = ['A-101', 'A-102', 'A-103', 'A-104', 'B-201', 'B-202', 'B-203', 'B-204', 'C-301'];

let supabase = null;
let sqliteDb = null;

if (USE_SUPABASE) {
  supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
} else {
  const Database = require('better-sqlite3');
  sqliteDb = new Database(path.join(__dirname, 'oasis-gate.db'));
}

function extractAdminPassword(req) {
  const headerPass = req.headers['x-admin-password'] || req.headers['x-admin-pass'];
  if (headerPass) return String(headerPass).trim();
  const authHeader = String(req.headers.authorization || '');
  if (authHeader.startsWith('Bearer ')) return authHeader.slice(7).trim();
  if (req.body && req.body.password) return String(req.body.password).trim();
  if (req.query && req.query.password) return String(req.query.password).trim();
  return '';
}

function requireAdmin(req, res, next) {
  const provided = extractAdminPassword(req);
  if (provided && provided === ADMIN_PASSWORD) {
    return next();
  }
  return res.status(401).json({ error: 'Invalid admin password' });
}

async function initDb() {
  if (USE_SUPABASE) {
    const { data: existingFlats, error } = await supabase.from('flats').select('id').limit(1);
    if (!error && (!existingFlats || existingFlats.length === 0)) {
      await supabase
        .from('flats')
        .upsert(DEFAULT_FLATS.map((flat_number) => ({ flat_number })), { onConflict: 'flat_number' });
    }
    return;
  }

  sqliteDb.exec(`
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
    CREATE TABLE IF NOT EXISTS visit_time_audits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      visit_id TEXT NOT NULL,
      field_changed TEXT NOT NULL,
      old_value TEXT,
      new_value TEXT,
      reason TEXT,
      changed_by TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      flat_number TEXT NOT NULL,
      endpoint TEXT NOT NULL UNIQUE,
      subscription_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  const insertFlat = sqliteDb.prepare('INSERT OR IGNORE INTO flats (flat_number) VALUES (?)');
  for (const f of DEFAULT_FLATS) insertFlat.run(f);
}

async function ensureFlatExists(flat_number) {
  if (!flat_number) return;
  if (USE_SUPABASE) {
    await supabase.from('flats').upsert([{ flat_number }], { onConflict: 'flat_number' });
  } else {
    sqliteDb.prepare('INSERT OR IGNORE INTO flats (flat_number) VALUES (?)').run(flat_number);
  }
}

async function getFlats() {
  if (USE_SUPABASE) {
    const { data, error } = await supabase.from('flats').select('id, flat_number').order('flat_number', { ascending: true });
    if (error) throw new Error(error.message);
    return data || [];
  }
  return sqliteDb.prepare('SELECT id, flat_number FROM flats ORDER BY flat_number ASC').all();
}

async function addFlat(flat_number) {
  if (USE_SUPABASE) {
    const { error } = await supabase.from('flats').upsert([{ flat_number }], { onConflict: 'flat_number' });
    if (error) throw new Error(error.message);
  } else {
    sqliteDb.prepare('INSERT OR IGNORE INTO flats (flat_number) VALUES (?)').run(flat_number);
  }
}

async function deleteFlatById(id) {
  if (USE_SUPABASE) {
    const { error } = await supabase.from('flats').delete().eq('id', id);
    if (error) throw new Error(error.message);
  } else {
    sqliteDb.prepare('DELETE FROM flats WHERE id = ?').run(id);
  }
}

async function getVisits({ flat, date } = {}) {
  if (USE_SUPABASE) {
    let query = supabase.from('visits').select('*').order('id', { ascending: false }).limit(100);
    if (flat) query = query.eq('flat_number', String(flat).trim().toUpperCase());
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    let rows = data || [];
    if (date) {
      const d = String(date).trim();
      rows = rows.filter((r) => String(r.created_at || '').slice(0, 10) === d);
    }
    return rows;
  }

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
  return sqliteDb.prepare(`SELECT * FROM visits ${where} ORDER BY id DESC LIMIT 100`).all(...params);
}

async function createVisit({ flat_number, visitor_name, visitor_type, photo_url }) {
  const created_at = new Date().toISOString();
  await ensureFlatExists(flat_number);

  if (USE_SUPABASE) {
    const { data, error } = await supabase
      .from('visits')
      .insert([{ flat_number, visitor_name, visitor_type, photo_url, status: 'pending', created_at }])
      .select()
      .single();
    if (error) throw new Error(error.message);
    return data;
  }

  const info = sqliteDb
    .prepare(
      'INSERT INTO visits (flat_number, visitor_name, visitor_type, photo_url, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(flat_number, visitor_name, visitor_type, photo_url, 'pending', created_at);
  return sqliteDb.prepare('SELECT * FROM visits WHERE id = ?').get(info.lastInsertRowid);
}

async function getVisitById(id) {
  if (USE_SUPABASE) {
    const { data, error } = await supabase.from('visits').select('*').eq('id', id).maybeSingle();
    if (error) throw new Error(error.message);
    return data || null;
  }
  return sqliteDb.prepare('SELECT * FROM visits WHERE id = ?').get(id) || null;
}

async function updateVisitDecision(id, decision) {
  const responded_at = new Date().toISOString();
  if (USE_SUPABASE) {
    const { data, error } = await supabase
      .from('visits')
      .update({ status: decision, responded_at })
      .eq('id', id)
      .select()
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data || null;
  }
  sqliteDb.prepare('UPDATE visits SET status = ?, responded_at = ? WHERE id = ?').run(decision, responded_at, id);
  return getVisitById(id);
}

async function savePushSub(flat_number, subscription) {
  const endpoint = subscription.endpoint;
  const subscription_json = JSON.stringify(subscription);
  const created_at = new Date().toISOString();

  if (USE_SUPABASE) {
    const { error } = await supabase
      .from('push_subscriptions')
      .upsert([{ flat_number, endpoint, subscription_json, created_at }], { onConflict: 'endpoint' });
    if (error) throw new Error(error.message);
    return;
  }

  sqliteDb
    .prepare(
      `INSERT INTO push_subscriptions (flat_number, endpoint, subscription_json, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE
       SET flat_number = excluded.flat_number, subscription_json = excluded.subscription_json`
    )
    .run(flat_number, endpoint, subscription_json, created_at);
}

async function getPushSubsForFlat(flat_number) {
  if (USE_SUPABASE) {
    const { data, error } = await supabase
      .from('push_subscriptions')
      .select('id, endpoint, subscription_json')
      .eq('flat_number', flat_number);
    if (error) throw new Error(error.message);
    return data || [];
  }
  return sqliteDb
    .prepare('SELECT id, endpoint, subscription_json FROM push_subscriptions WHERE flat_number = ?')
    .all(flat_number);
}

async function deletePushSubById(id) {
  if (USE_SUPABASE) {
    await supabase.from('push_subscriptions').delete().eq('id', id);
  } else {
    sqliteDb.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(id);
  }
}

async function sendBackgroundPush(visit) {
  const rawSubs = await getPushSubsForFlat(visit.flat_number);
  const seenEndpoints = new Set();
  const subs = rawSubs.filter((s) => {
    const ep = String(s.endpoint || s.subscription_json || "");
    if (!ep || seenEndpoints.has(ep)) return false;
    seenEndpoints.add(ep);
    return true;
  });
  const payload = JSON.stringify({
    visitId: visit.id,
    flat_number: visit.flat_number,
    title: `Gate Visitor • Flat ${visit.flat_number}`,
    flat_number: visit.flat_number,
    body: `${visit.visitor_name} (${visit.visitor_type}) is waiting at the gate.`,
  });

  console.log(`[WebPush] Sending to ${subs.length} device(s) for flat ${visit.flat_number}`);
  for (const row of subs) {
      if (typeof row.endpoint === "string" && row.endpoint.startsWith("fcm:")) {
        const fcmToken = row.endpoint.slice(4);
        try {
          await sendGateFcmNotification(fcmToken, visit);
          console.log(`[FCM] Delivered #${row.id} -> gate_ring`);
        } catch (err) {
          const code = err && (err.code || (err.errorInfo && err.errorInfo.code) || "");
          if (String(code).includes("registration-token-not-registered")) {
            await deletePushSubById(row.id);
          } else {
            console.error("[FCM] Send failed:", err.message);
          }
        }
        continue;
      }
    try {
      const subObj = JSON.parse(row.subscription_json);
      const resPush = await webpush.sendNotification(subObj, payload, {
        TTL: 300,
        urgency: 'high'
      });
      console.log(`[WebPush] Delivered #${row.id} -> HTTP ${resPush.statusCode}`);
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        await deletePushSubById(row.id);
      } else {
        console.error('[WebPush] Send failed:', err.message);
      }
    }
  }
}

app.post('/api/admin/login', (req, res) => {
  const provided = extractAdminPassword(req);
  if (provided && provided === ADMIN_PASSWORD) {
    return res.json({ ok: true });
  }
  return res.status(401).json({ error: 'Invalid admin password' });
});

const FLAT_PHONES_FILE = require("path").join(__dirname, "flat_phones.json");
function getFlatPhones() {
  try {
    if (fs.existsSync(FLAT_PHONES_FILE)) {
      return JSON.parse(fs.readFileSync(FLAT_PHONES_FILE, "utf8")) || {};
    }
  } catch {}
  return {};
}
function setFlatPhone(flatNumber, phone) {
  const map = getFlatPhones();
  const cleanFlat = String(flatNumber || "").trim().toUpperCase();
  const cleanPhone = String(phone || "").trim();
  if (cleanPhone) map[cleanFlat] = cleanPhone;
  else delete map[cleanFlat];
  try { fs.writeFileSync(FLAT_PHONES_FILE, JSON.stringify(map, null, 2), "utf8"); } catch {}
}

function generateFlatCode(flatNumber) {
  const clean = String(flatNumber || "").trim().toUpperCase();
  const sig = crypto
    .createHmac("sha256", String(ADMIN_PASSWORD || "oasisadmin"))
    .update("shreenath-oasis-flat:" + clean)
    .digest("hex")
    .slice(0, 4)
    .toUpperCase();
  return clean.replace(/[^A-Z0-9]/g, "") + "-" + sig;
}

app.get("/api/admin/flats", requireAdmin, async (req, res) => {
  try {
    const flats = await getFlats();
    const phones = getFlatPhones();
    res.json(flats.map((f) => ({ ...f, access_code: generateFlatCode(f.flat_number), resident_phone: phones[f.flat_number] || "" })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/resident/login", async (req, res) => {
  try {
    const rawCode = String((req.body && req.body.code) || "").trim().toUpperCase();
    if (!rawCode) return res.status(400).json({ error: "Allotment code is required" });
    const flats = await getFlats();
    const match = flats.find((f) => generateFlatCode(f.flat_number) === rawCode);
    if (!match) {
      return res.status(401).json({ error: "Invalid allotment code. Contact Shreenath Oasis Admin." });
    }
    return res.json({ ok: true, flat_number: match.flat_number });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.get('/api/push/public-key', (req, res) => {
  res.json({ publicKey: vapidKeys.publicKey });
});


app.post("/api/register-device", async (req, res) => {
try {
const flatNumber = String((req.body && req.body.flat_number) || "").trim().toUpperCase();
const fcmToken = String((req.body && req.body.fcm_token) || "").trim();
if (!flatNumber || !fcmToken) {
  return res.status(400).json({ ok: false, error: "flat_number and fcm_token are required" });
}
    await ensureFlatExists(flatNumber);
    const endpoint = `fcm:${fcmToken}`;
    if (USE_SUPABASE) {
  const { error } = await supabase
    .from("push_subscriptions")
    .upsert(
      { flat_number: flatNumber, endpoint, subscription_json: JSON.stringify({ type: "fcm", token: fcmToken }) },
      { onConflict: "endpoint" }
    );
  if (error) throw new Error(error.message);
} else {
  sqliteDb
    .prepare("INSERT INTO push_subscriptions (flat_number, endpoint, subscription_json) VALUES (?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET flat_number = excluded.flat_number, subscription_json = excluded.subscription_json")
    .run(flatNumber, endpoint, JSON.stringify({ type: "fcm", token: fcmToken }));
}
return res.json({ ok: true, flat_number: flatNumber });
} catch (err) {
console.error("[FCM] /api/register-device error:", err.message);
return res.status(500).json({ ok: false, error: err.message });
}
});

app.post('/api/push/subscribe', async (req, res) => {
  try {
    const flat_number = String(req.body.flat_number || '').trim().toUpperCase();
    const subscription = req.body.subscription;
    if (!flat_number || !subscription || !subscription.endpoint) {
      return res.status(400).json({ error: 'flat_number and valid subscription required' });
    }
    await savePushSub(flat_number, subscription);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/push/test', async (req, res) => {
  try {
    const flat_number = String(req.body.flat_number || 'A-101').trim().toUpperCase();
    const subs = await getPushSubsForFlat(flat_number);
    if (!subs.length) return res.status(404).json({ error: 'No push subscription saved for ' + flat_number });
    const results = [];
    for (const row of subs) {
      try {
        const r = await webpush.sendNotification(
          JSON.parse(row.subscription_json),
          JSON.stringify({
            visitId: Date.now(),
            flat_number,
            title: 'Test Alert • Flat ' + flat_number,
            body: 'Background push is working!'
          }),
          { TTL: 60, urgency: 'high' }
        );
        results.push({ id: row.id, statusCode: r.statusCode });
      } catch (e) {
        results.push({ id: row.id, error: e.message, statusCode: e.statusCode });
      }
    }
    res.json({ ok: true, results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/flats', async (req, res) => {
  try {
    res.json(await getFlats());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/flats', requireAdmin, async (req, res) => {
  try {
    const flat_number = String(req.body.flat_number || '').trim().toUpperCase();
    if (!flat_number) return res.status(400).json({ error: 'Flat number required' });
    await addFlat(flat_number);
    if (req.body && req.body.resident_phone !== undefined) {
      setFlatPhone(flat_number, req.body.resident_phone);
    }
    io.emit('flats_changed');
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/admin/flats/:id', requireAdmin, async (req, res) => {
  try {
    await deleteFlatById(req.params.id);
    io.emit('flats_changed');
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/visits', async (req, res) => {
  try {
    res.json(await getVisits(req.query));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/visits', upload.single('photo'), async (req, res) => {
  try {
    const flat_number = String(req.body.flat_number || 'A-101').trim().toUpperCase();
    const visitor_name = String(req.body.visitor_name || 'Visitor').trim() || 'Visitor';
    const visitor_type = String(req.body.visitor_type || 'Guest').trim() || 'Guest';

    let photo_url = null;
    if (req.file) {
      if (USE_SUPABASE) {
        const mime = req.file.mimetype || 'image/jpeg';
        const b64 = fs.readFileSync(req.file.path).toString('base64');
        photo_url = `data:${mime};base64,${b64}`;
        fs.unlink(req.file.path, () => {});
      } else {
        photo_url = `/uploads/${req.file.filename}`;
      }
    }

    const visit = await createVisit({ flat_number, visitor_name, visitor_type, photo_url });
    io.emit('new_visitor', visit);
    io.emit('visits_changed', visit);

    sendBackgroundPush(visit).catch(() => {});
    const visitKey = String(visit.id);
    if (activeRingIntervals.has(visitKey)) {
      clearInterval(activeRingIntervals.get(visitKey));
      activeRingIntervals.delete(visitKey);
    }

    let ringCount = 0;
    // Single push per visit (no 5s repeat spam after user sees/answers call)

    
    try {
      const bodyObj = req.body || {};
      const vNum = String(bodyObj.vehicle_number || "").toUpperCase().replace(/\s+/g, "").trim() || null;
      const rawVType = String(bodyObj.vehicle_type || "").toLowerCase().trim();
      const vType = ["bike", "car", "auto", "truck", "other"].includes(rawVType) ? rawVType : (vNum ? "other" : null);
      let vPhotoPath = String(bodyObj.vehicle_photo_path || "").trim() || null;

      if (!vPhotoPath && bodyObj.vehicle_photo_data && String(bodyObj.vehicle_photo_data).startsWith("data:image/")) {
        const uploadsDir = path.join(__dirname, "public", "uploads");
        if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
        const b64 = String(bodyObj.vehicle_photo_data).split(",")[1] || "";
        const fname = "veh_" + visit.id + "_" + Date.now() + ".jpg";
        fs.writeFileSync(path.join(uploadsDir, fname), Buffer.from(b64, "base64"));
        vPhotoPath = "/uploads/" + fname;
      }

      if (vNum || vType || vPhotoPath) {
        visit.vehicle_number = vNum;
        visit.vehicle_type = vType;
        visit.vehicle_photo_path = vPhotoPath;
        if (!USE_SUPABASE && sqliteDb) {
          sqliteDb.prepare("UPDATE visits SET vehicle_number = ?, vehicle_type = ?, vehicle_photo_path = ? WHERE id = ?")
            .run(vNum, vType, vPhotoPath, visit.id);
        } else if (USE_SUPABASE && supabase) {
          await supabase
            .from("visits")
            .update({ vehicle_number: vNum, vehicle_type: vType, vehicle_photo_path: vPhotoPath })
            .eq("id", visit.id);
        }
      }
    } catch (_) {}

    res.json({ ok: true, visit });
  } catch (err) {
    console.error('[POST /api/visits] Error:', err);
    res.status(500).json({ error: err.message });
  }
  try { if (typeof notifyFlatPush === 'function') { const createdVisit = (typeof visit !== 'undefined' && visit) || (typeof newVisit !== 'undefined' && newVisit) || (typeof row !== 'undefined' && row) || req.body; Promise.resolve(notifyFlatPush(createdVisit)).catch(() => {}); } } catch (_) {}

});

app.post('/api/visits/:id/decision', async (req, res) => {
  try {
    const visitKey = String(req.params.id);
    if (activeRingIntervals.has(visitKey)) {
      clearInterval(activeRingIntervals.get(visitKey));
      activeRingIntervals.delete(visitKey);
    }

    const rawDec = String((req.body && req.body.decision) || "").trim().toLowerCase();
    const decision = rawDec === "allowed" ? "allowed" : rawDec === "leave_at_gate" ? "leave_at_gate" : "denied";
    const updated = await updateVisitDecision(req.params.id, decision);
    if (updated) {
      const nextInsideStatus = decision === "allowed" ? "inside" : "not_entered";
      const nextEnteredAt = decision === "allowed" ? (updated.entered_at || new Date().toISOString()) : null;
      updated.inside_status = nextInsideStatus;
      updated.entered_at = nextEnteredAt;
      updated.exited_at = updated.exited_at || null;
      updated.exited_marked_by = updated.exited_marked_by || null;
      try {
        if (!USE_SUPABASE && sqliteDb) {
          sqliteDb.prepare("UPDATE visits SET inside_status = ?, entered_at = ? WHERE id = ?").run(nextInsideStatus, nextEnteredAt, req.params.id);
        } else if (USE_SUPABASE && supabase) {
          await supabase.from("visits").update({ inside_status: nextInsideStatus, entered_at: nextEnteredAt }).eq("id", req.params.id);
        }
      } catch (_) {}
    }
    if (!updated) return res.status(404).json({ error: 'Visit not found' });

    io.emit('visit_decided', updated);
    io.emit('visits_changed', updated);
    res.json({ ok: true, visit: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


app.post("/api/visits/:id/exit", async (req, res) => {
  try {
    const id = req.params.id;
    const exitedAt = new Date().toISOString();
    const markedBy = String((req.body && (req.body.guard_id || req.body.exited_marked_by || req.body.guard)) || "guard").trim() || "guard";

    let visit = null;
    if (!USE_SUPABASE && sqliteDb) {
      visit = sqliteDb.prepare("SELECT * FROM visits WHERE id = ?").get(id);
      if (!visit) return res.status(404).json({ error: "Visit not found" });
      sqliteDb.prepare("UPDATE visits SET inside_status = 'exited', exited_at = ?, exited_marked_by = ? WHERE id = ?")
        .run(exitedAt, markedBy, id);
      visit = sqliteDb.prepare("SELECT * FROM visits WHERE id = ?").get(id);
    } else if (USE_SUPABASE && supabase) {
      const { data: rows, error: selErr } = await supabase.from("visits").select("*").eq("id", id).limit(1);
      if (selErr) throw selErr;
      if (!rows || !rows[0]) return res.status(404).json({ error: "Visit not found" });
      const { data: updRows, error: updErr } = await supabase
        .from("visits")
        .update({ inside_status: "exited", exited_at: exitedAt, exited_marked_by: markedBy })
        .eq("id", id)
        .select("*");
      if (updErr) throw updErr;
      visit = (updRows && updRows[0]) || Object.assign({}, rows[0], { inside_status: "exited", exited_at: exitedAt, exited_marked_by: markedBy });
    }

    if (visit) {
      io.emit("visit_exited", visit);
      try {
        const flatKey = String(visit.flat_number || "").trim().toUpperCase();
        const prefs = Object.assign(getDefaultLeavePrefs(), flatLeavePrefsMem.get(flatKey) || {});
        const cat = classifyVisitorLeaveCategory(visit.visitor_type);
        if (prefs[cat] && typeof sendBackgroundPush === "function") {
          const leaveNotice = Object.assign({}, visit, {
            visitor_name: (visit.visitor_name || "Visitor") + " has left the premises.",
            status: "exited"
          });
          await sendBackgroundPush(leaveNotice);
        }
      } catch (_) {}
      io.emit("visits_changed", visit);
    }
    res.json({ ok: true, visit });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/visits/:id/undo-exit", async (req, res) => {
  try {
    const id = req.params.id;
    let visit = null;
    if (!USE_SUPABASE && sqliteDb) {
      visit = sqliteDb.prepare("SELECT * FROM visits WHERE id = ?").get(id);
      if (!visit) return res.status(404).json({ error: "Visit not found" });
      if (visit.exited_at) {
        const ageMs = Date.now() - Date.parse(visit.exited_at);
        if (Number.isFinite(ageMs) && ageMs > 5500) {
          return res.status(409).json({ error: "Undo window (5s) expired" });
        }
      }
      sqliteDb.prepare("UPDATE visits SET inside_status = 'inside', exited_at = NULL, exited_marked_by = NULL WHERE id = ?").run(id);
      visit = sqliteDb.prepare("SELECT * FROM visits WHERE id = ?").get(id);
    } else if (USE_SUPABASE && supabase) {
      const { data: rows, error: selErr } = await supabase.from("visits").select("*").eq("id", id).limit(1);
      if (selErr) throw selErr;
      if (!rows || !rows[0]) return res.status(404).json({ error: "Visit not found" });
      const cur = rows[0];
      if (cur.exited_at) {
        const ageMs = Date.now() - Date.parse(cur.exited_at);
        if (Number.isFinite(ageMs) && ageMs > 5500) {
          return res.status(409).json({ error: "Undo window (5s) expired" });
        }
      }
      const { data: updRows, error: updErr } = await supabase
        .from("visits")
        .update({ inside_status: "inside", exited_at: null, exited_marked_by: null })
        .eq("id", id)
        .select("*");
      if (updErr) throw updErr;
      visit = (updRows && updRows[0]) || Object.assign({}, cur, { inside_status: "inside", exited_at: null, exited_marked_by: null });
    }

    if (visit) {
      io.emit("visit_exited", visit);
      io.emit("visits_changed", visit);
    }
    res.json({ ok: true, visit });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


app.get("/api/vehicles/lookup", async (req, res) => {
  try {
    const q = String((req.query && req.query.q) || "").toUpperCase().replace(/\s+/g, "");
    let rows = [];
    if (!USE_SUPABASE && sqliteDb) {
      rows = sqliteDb.prepare("SELECT vehicle_number, vehicle_type, visitor_name, flat_number, created_at FROM visits WHERE vehicle_number IS NOT NULL AND vehicle_number != '' ORDER BY id DESC LIMIT 200").all();
    } else if (USE_SUPABASE && supabase) {
      const { data, error } = await supabase
        .from("visits")
        .select("vehicle_number, vehicle_type, visitor_name, flat_number, created_at")
        .not("vehicle_number", "is", null)
        .neq("vehicle_number", "")
        .order("id", { ascending: false })
        .limit(200);
      if (error) throw error;
      rows = data || [];
    }
    const seen = new Set();
    const matches = [];
    for (const r of rows) {
      const norm = String(r.vehicle_number || "").toUpperCase().replace(/\s+/g, "");
      if (!norm || seen.has(norm)) continue;
      if (q && !norm.includes(q)) continue;
      seen.add(norm);
      matches.push({
        vehicle_number: norm,
        vehicle_type: r.vehicle_type || "other",
        visitor_name: r.visitor_name || "",
        flat_number: r.flat_number || ""
      });
      if (matches.length >= 8) break;
    }
    res.json({ ok: true, vehicles: matches });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function cleanupOldPhotos30Days() {
  try {
    const cutoffIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const uploadsDir = path.join(__dirname, "public", "uploads");
    if (fs.existsSync(uploadsDir)) {
      const files = fs.readdirSync(uploadsDir);
      const cutoffMs = Date.now() - 30 * 24 * 60 * 60 * 1000;
      for (const f of files) {
        const fp = path.join(uploadsDir, f);
        try {
          const st = fs.statSync(fp);
          if (st.isFile() && st.mtimeMs < cutoffMs) {
            fs.unlinkSync(fp);
          }
        } catch (_) {}
      }
    }
    if (!USE_SUPABASE && sqliteDb) {
      sqliteDb.prepare("UPDATE visits SET photo_url = NULL, vehicle_photo_path = NULL WHERE created_at < ?").run(cutoffIso);
    } else if (USE_SUPABASE && supabase) {
      await supabase
        .from("visits")
        .update({ photo_url: null, vehicle_photo_path: null })
        .lt("created_at", cutoffIso);
    }
  } catch (_) {}
}
setTimeout(cleanupOldPhotos30Days, 15000);
setInterval(cleanupOldPhotos30Days, 12 * 60 * 60 * 1000);


const flatLeavePrefsMem = new Map();
function getDefaultLeavePrefs() {
  return { guest: true, daily_help: true, delivery: false };
}
function classifyVisitorLeaveCategory(vType) {
  const t = String(vType || "").toLowerCase();
  if (t.includes("deliver") || t.includes("swiggy") || t.includes("zomato") || t.includes("amazon") || t.includes("courier")) return "delivery";
  if (t.includes("help") || t.includes("maid") || t.includes("cook") || t.includes("driver") || t.includes("milk") || t.includes("clean")) return "daily_help";
  return "guest";
}

app.get("/api/flats/:flat/leave-prefs", (req, res) => {
  const flat = String(req.params.flat || "").trim().toUpperCase();
  const prefs = Object.assign(getDefaultLeavePrefs(), flatLeavePrefsMem.get(flat) || {});
  res.json({ ok: true, flat_number: flat, prefs });
});

app.post("/api/flats/:flat/leave-prefs", (req, res) => {
  const flat = String(req.params.flat || "").trim().toUpperCase();
  const body = req.body || {};
  const next = Object.assign(getDefaultLeavePrefs(), flatLeavePrefsMem.get(flat) || {});
  if (typeof body.guest === "boolean") next.guest = body.guest;
  if (typeof body.daily_help === "boolean") next.daily_help = body.daily_help;
  if (typeof body.delivery === "boolean") next.delivery = body.delivery;
  flatLeavePrefsMem.set(flat, next);
  res.json({ ok: true, flat_number: flat, prefs: next });
});

app.post("/api/admin/visits/:id/correct-time", async (req, res) => {
  try {
    const id = req.params.id;
    const body = req.body || {};
    const field = body.field === "entered_at" ? "entered_at" : (body.field === "exited_at" ? "exited_at" : "");
    const newValue = String(body.new_value || "").trim();
    const reason = String(body.reason || "").trim();
    const changedBy = String(body.changed_by || "admin").trim() || "admin";

    if (!field) return res.status(400).json({ error: "field must be entered_at or exited_at" });
    if (!newValue) return res.status(400).json({ error: "new_value is required" });
    if (!reason) return res.status(400).json({ error: "reason is required" });

    let visit = null;
    if (!USE_SUPABASE && sqliteDb) {
      visit = sqliteDb.prepare("SELECT * FROM visits WHERE id = ?").get(id);
      if (!visit) return res.status(404).json({ error: "Visit not found" });
      const oldValue = visit[field] || null;
      const nextInside = field === "exited_at" ? "exited" : (visit.exited_at ? "exited" : "inside");
      sqliteDb.prepare("UPDATE visits SET " + field + " = ?, inside_status = ? WHERE id = ?").run(newValue, nextInside, id);
      sqliteDb.prepare("INSERT INTO visit_time_audits (visit_id, field_changed, old_value, new_value, reason, changed_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(String(id), field, oldValue, newValue, reason, changedBy, new Date().toISOString());
      visit = sqliteDb.prepare("SELECT * FROM visits WHERE id = ?").get(id);
    } else if (USE_SUPABASE && supabase) {
      const { data: rows, error: selErr } = await supabase.from("visits").select("*").eq("id", id).limit(1);
      if (selErr) throw selErr;
      if (!rows || !rows[0]) return res.status(404).json({ error: "Visit not found" });
      const oldValue = rows[0][field] || null;
      const nextInside = field === "exited_at" ? "exited" : (rows[0].exited_at ? "exited" : "inside");
      const { data: updRows, error: updErr } = await supabase
        .from("visits")
        .update({ [field]: newValue, inside_status: nextInside })
        .eq("id", id)
        .select("*");
      if (updErr) throw updErr;
      await supabase.from("visit_time_audits").insert([{
        visit_id: String(id),
        field_changed: field,
        old_value: oldValue,
        new_value: newValue,
        reason,
        changed_by: changedBy,
        created_at: new Date().toISOString()
      }]);
      visit = (updRows && updRows[0]) || rows[0];
    }

    if (visit) io.emit("visits_changed", visit);
    res.json({ ok: true, visit });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/admin/time-audits", async (req, res) => {
  try {
    let audits = [];
    if (!USE_SUPABASE && sqliteDb) {
      audits = sqliteDb.prepare("SELECT * FROM visit_time_audits ORDER BY id DESC LIMIT 100").all();
    } else if (USE_SUPABASE && supabase) {
      const { data, error } = await supabase.from("visit_time_audits").select("*").order("id", { ascending: false }).limit(100);
      if (error) throw error;
      audits = data || [];
    }
    res.json({ ok: true, audits });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// oasis_ios_push_handler_v1
const webPushLib = (() => {
  try { return require("web-push"); } catch (_) { return null; }
})();
const VAPID_PUB = process.env.VAPID_PUBLIC_KEY || "";
const VAPID_PRV = process.env.VAPID_PRIVATE_KEY || "";
const VAPID_SUB = process.env.VAPID_SUBJECT || "mailto:admin@oasisgate.local";
if (webPushLib && VAPID_PUB && VAPID_PRV) {
  try { webPushLib.setVapidDetails(VAPID_SUB, VAPID_PUB, VAPID_PRV); } catch (_) {}
}
const oasisPushSubs = global.__oasisPushSubs || [];
global.__oasisPushSubs = oasisPushSubs;

app.post("/api/push/subscribe", (req, res) => {
  try {
    const sub = (req.body && req.body.subscription) || req.body;
    const flat = String((req.body && (req.body.flat_number || req.body.flat)) || "").trim().toUpperCase();
    if (!sub || !sub.endpoint) return res.status(400).json({ error: "Invalid subscription" });
    const idx = oasisPushSubs.findIndex((x) => x.subscription && x.subscription.endpoint === sub.endpoint);
    const entry = { subscription: sub, flat_number: flat, updated_at: Date.now() };
    if (idx >= 0) oasisPushSubs[idx] = entry;
    else oasisPushSubs.push(entry);
    res.json({ ok: true, count: oasisPushSubs.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function notifyFlatPush(visit) {
  if (!webPushLib || !VAPID_PUB || !VAPID_PRV || !oasisPushSubs.length) return;
  const targetFlat = String((visit && (visit.flat_number || visit.flat)) || "").trim().toUpperCase();
  const payload = JSON.stringify({
    title: "Visitor at Gate" + (targetFlat ? (" · " + targetFlat) : ""),
    body: (visit.visitor_name || "Visitor") + " (" + (visit.visitor_type || "Guest") + ") is waiting for approval",
    flat_number: targetFlat,
    visit_id: visit.id
  });
  for (let i = oasisPushSubs.length - 1; i >= 0; i--) {
    const item = oasisPushSubs[i];
    if (targetFlat && item.flat_number && normFlatCode(item.flat_number) !== normFlatCode(targetFlat)) continue;
    try {
      console.log('[PUSH] Sending to flat:', item.flat_number, 'endpoint:', item.subscription && item.subscription.endpoint && item.subscription.endpoint.slice(0, 48)); await webPushLib.sendNotification(item.subscription, payload); console.log('[PUSH] Sent OK');
    } catch (err) { console.error('[PUSH] Error:', err && err.statusCode, err && err.message); if (err && (err.statusCode === 404 || err.statusCode === 410)) {
        oasisPushSubs.splice(i, 1);
      }
    }
  }
}


// oasis_push_wire_v3
app.post("/api/push/test", async (req, res) => {
  try {
    const flat = String((req.body && (req.body.flat_number || req.body.flat)) || "B-710").trim().toUpperCase();
    const subs = (global.__oasisPushSubs || []).filter((item) => {
      if (!flat || !item.flat_number) return true;
      const n1 = String(item.flat_number).toUpperCase().replace(/[^A-Z0-9]/g, "");
      const n2 = flat.replace(/[^A-Z0-9]/g, "");
      return n1 === n2;
    });
    if (typeof notifyFlatPush === "function") {
      await notifyFlatPush({
        id: "test-" + Date.now(),
        visitor_name: (req.body && req.body.visitor_name) || "Test Visitor",
        visitor_type: (req.body && req.body.visitor_type) || "Delivery",
        flat_number: flat
      });
    }
    res.json({ ok: true, flat, matching_subscriptions: subs.length, total_subscriptions: (global.__oasisPushSubs || []).length });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/resident', (req, res) => res.sendFile(path.join(__dirname, 'public', 'resident.html')));
app.get('/guard', (req, res) => res.sendFile(path.join(__dirname, 'public', 'guard.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

const dbMode = USE_SUPABASE ? 'Supabase JS' : 'SQLite';
initDb()
  .then(() => {
    server.listen(PORT, () => {
      console.log(`Oasis Gate running on port ${PORT} (${dbMode})`);
    });
  })
  .catch((err) => {
    console.error('Database init failed:', err);
    process.exit(1);
  });
