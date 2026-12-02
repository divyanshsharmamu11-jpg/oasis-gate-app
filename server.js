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
async function sendBackgroundPush(visit) {
  const subs = await getPushSubsForFlat(visit.flat_number);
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

function requireAdmin(req, res, next) {
  const expected = process.env.ADMIN_PIN || process.env.ADMIN_PASSWORD || "";
  if (!expected) return next();
  const provided = req.headers["x-admin-pin"] || req.headers["x-admin-password"] || (req.body && (req.body.pin || req.body.password)) || "";
  if (String(provided) === String(expected)) return next();
  return res.status(401).json({ error: "Unauthorized" });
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
    const ringInterval = setInterval(async () => {
      ringCount++;
      if (ringCount >= 6) {
        clearInterval(ringInterval);
        activeRingIntervals.delete(visitKey);
        return;
      }
      try {
        const current = await getVisitById(visit.id);
        if (!current || current.status !== 'pending') {
          clearInterval(ringInterval);
          activeRingIntervals.delete(visitKey);
          return;
        }
        await sendBackgroundPush(current);
      } catch {
        clearInterval(ringInterval);
        activeRingIntervals.delete(visitKey);
      }
    }, 5000);
    activeRingIntervals.set(visitKey, ringInterval);

    res.json({ ok: true, visit });
  } catch (err) {
    console.error('[POST /api/visits] Error:', err);
    res.status(500).json({ error: err.message });
  }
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
    if (!updated) return res.status(404).json({ error: 'Visit not found' });

    io.emit('visit_decided', updated);
    io.emit('visits_changed', updated);
    res.json({ ok: true, visit: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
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
