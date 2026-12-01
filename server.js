const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');
const webpush = require('web-push');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const PORT = process.env.PORT || 3000;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
const USE_SUPABASE = Boolean(SUPABASE_URL && SUPABASE_KEY);
const USE_PG = !USE_SUPABASE && Boolean(process.env.DATABASE_URL);

app.use(express.json({ limit: '6mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// VAPID keys (env vars recommended on Render)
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

let supabase = null;
let pgPool = null;
let sqliteDb = null;

if (USE_SUPABASE) {
  supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
} else if (USE_PG) {
  const { Pool } = require('pg');
  const cleanUrl = process.env.DATABASE_URL.replace(/[?&](sslmode|sslrootcert|sslcert|sslkey)=[^&]*/g, '');
  pgPool = new Pool({
    connectionString: cleanUrl,
    ssl: { rejectUnauthorized: false }
  });
} else {
  const Database = require('better-sqlite3');
  sqliteDb = new Database(path.join(__dirname, 'oasis-gate.db'));
}

async function initDb() {
  if (USE_SUPABASE) {
    const { error } = await supabase.from('visits').select('id').limit(1);
    if (error && error.code === '42P01') {
      console.warn('Supabase tables not created yet. Run the SQL snippet in Supabase SQL Editor.');
    }
    return;
  }
  if (USE_PG) {
    await pgPool.query(`
      CREATE TABLE IF NOT EXISTS visits (
        id SERIAL PRIMARY KEY,
        flat_number TEXT NOT NULL,
        visitor_name TEXT NOT NULL,
        visitor_type TEXT NOT NULL,
        photo_url TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        decided_at TIMESTAMPTZ
      );
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id SERIAL PRIMARY KEY,
        flat_number TEXT NOT NULL,
        endpoint TEXT NOT NULL UNIQUE,
        subscription_json TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
  } else {
    sqliteDb.exec(`
      CREATE TABLE IF NOT EXISTS visits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        flat_number TEXT NOT NULL,
        visitor_name TEXT NOT NULL,
        visitor_type TEXT NOT NULL,
        photo_url TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        decided_at TEXT
      );
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        flat_number TEXT NOT NULL,
        endpoint TEXT NOT NULL UNIQUE,
        subscription_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  }
}

async function getAllVisits() {
  if (USE_SUPABASE) {
    const { data, error } = await supabase
      .from('visits')
      .select('*')
      .order('id', { ascending: false })
      .limit(100);
    if (error) throw new Error(error.message);
    return data || [];
  }
  if (USE_PG) {
    const { rows } = await pgPool.query('SELECT * FROM visits ORDER BY id DESC LIMIT 100');
    return rows;
  }
  return sqliteDb.prepare('SELECT * FROM visits ORDER BY id DESC LIMIT 100').all();
}

async function createVisit({ flat_number, visitor_name, visitor_type, photo_url }) {
  if (USE_SUPABASE) {
    const { data, error } = await supabase
      .from('visits')
      .insert([{ flat_number, visitor_name, visitor_type, photo_url: photo_url || null, status: 'pending' }])
      .select()
      .single();
    if (error) throw new Error(error.message);
    return data;
  }
  if (USE_PG) {
    const { rows } = await pgPool.query(
      `INSERT INTO visits (flat_number, visitor_name, visitor_type, photo_url, status)
       VALUES ($1, $2, $3, $4, 'pending') RETURNING *`,
      [flat_number, visitor_name, visitor_type, photo_url || null]
    );
    return rows[0];
  }
  const info = sqliteDb
    .prepare(
      `INSERT INTO visits (flat_number, visitor_name, visitor_type, photo_url, status)
       VALUES (?, ?, ?, ?, 'pending')`
    )
    .run(flat_number, visitor_name, visitor_type, photo_url || null);
  return sqliteDb.prepare('SELECT * FROM visits WHERE id = ?').get(info.lastInsertRowid);
}

async function getVisitById(id) {
  if (USE_SUPABASE) {
    const { data, error } = await supabase.from('visits').select('*').eq('id', id).maybeSingle();
    if (error) throw new Error(error.message);
    return data || null;
  }
  if (USE_PG) {
    const { rows } = await pgPool.query('SELECT * FROM visits WHERE id = $1', [id]);
    return rows[0] || null;
  }
  return sqliteDb.prepare('SELECT * FROM visits WHERE id = ?').get(id) || null;
}

async function updateVisitDecision(id, decision) {
  if (USE_SUPABASE) {
    const { data, error } = await supabase
      .from('visits')
      .update({ status: decision, decided_at: new Date().toISOString() })
      .eq('id', id)
      .select()
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data || null;
  }
  if (USE_PG) {
    const { rows } = await pgPool.query(
      `UPDATE visits SET status = $1, decided_at = NOW() WHERE id = $2 RETURNING *`,
      [decision, id]
    );
    return rows[0] || null;
  }
  sqliteDb
    .prepare(`UPDATE visits SET status = ?, decided_at = datetime('now') WHERE id = ?`)
    .run(decision, id);
  return getVisitById(id);
}

async function savePushSub(flat_number, subscription) {
  const endpoint = subscription.endpoint;
  const subscription_json = JSON.stringify(subscription);
  if (USE_SUPABASE) {
    const { error } = await supabase
      .from('push_subscriptions')
      .upsert([{ flat_number, endpoint, subscription_json }], { onConflict: 'endpoint' });
    if (error) throw new Error(error.message);
    return;
  }
  if (USE_PG) {
    await pgPool.query(
      `INSERT INTO push_subscriptions (flat_number, endpoint, subscription_json)
       VALUES ($1, $2, $3)
       ON CONFLICT (endpoint) DO UPDATE
       SET flat_number = EXCLUDED.flat_number, subscription_json = EXCLUDED.subscription_json`,
      [flat_number, endpoint, subscription_json]
    );
  } else {
    sqliteDb
      .prepare(
        `INSERT INTO push_subscriptions (flat_number, endpoint, subscription_json)
         VALUES (?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE
         SET flat_number = excluded.flat_number, subscription_json = excluded.subscription_json`
      )
      .run(flat_number, endpoint, subscription_json);
  }
}

async function getPushSubsForFlat(flat_number) {
  if (USE_SUPABASE) {
    const { data, error } = await supabase
      .from('push_subscriptions')
      .select('id, subscription_json')
      .eq('flat_number', flat_number);
    if (error) throw new Error(error.message);
    return data || [];
  }
  if (USE_PG) {
    const { rows } = await pgPool.query(
      'SELECT id, subscription_json FROM push_subscriptions WHERE flat_number = $1',
      [flat_number]
    );
    return rows;
  }
  return sqliteDb
    .prepare('SELECT id, subscription_json FROM push_subscriptions WHERE flat_number = ?')
    .all(flat_number);
}

async function deletePushSubById(id) {
  if (USE_SUPABASE) {
    await supabase.from('push_subscriptions').delete().eq('id', id);
    return;
  }
  if (USE_PG) {
    await pgPool.query('DELETE FROM push_subscriptions WHERE id = $1', [id]);
  } else {
    sqliteDb.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(id);
  }
}

async function sendFlatPush(flat_number, payloadObj) {
  const subs = await getPushSubsForFlat(flat_number);
  const payload = JSON.stringify(payloadObj);
  for (const row of subs) {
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
        console.error(`[WebPush] Error #${row.id}:`, err.message);
      }
    }
  }
}

const activeRepeatTimers = new Map();

function startRepeatPush(visit) {
  stopRepeatPush(visit.id);
  let count = 0;
  const timer = setInterval(async () => {
    count += 1;
    if (count > 12) {
      stopRepeatPush(visit.id);
      return;
    }
    try {
      const current = await getVisitById(visit.id);
      if (!current || current.status !== 'pending') {
        stopRepeatPush(visit.id);
        return;
      }
      await sendFlatPush(current.flat_number, {
        visitId: current.id,
        flat_number: current.flat_number,
        title: `Visitor Alert • Flat ${current.flat_number}`,
        body: `${current.visitor_name} (${current.visitor_type}) is waiting at the gate.`
      });
    } catch {}
  }, 5000);
  activeRepeatTimers.set(visit.id, timer);
}

function stopRepeatPush(visitId) {
  const t = activeRepeatTimers.get(visitId);
  if (t) {
    clearInterval(t);
    activeRepeatTimers.delete(visitId);
  }
}

app.get('/api/push/public-key', (req, res) => {
  res.json({ publicKey: vapidKeys.publicKey });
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
    if (!subs.length) {
      return res.status(404).json({ error: 'No push subscription saved for ' + flat_number });
    }
    await sendFlatPush(flat_number, {
      visitId: Date.now(),
      flat_number,
      title: `Test Alert • Flat ${flat_number}`,
      body: 'Background push is working!'
    });
    res.json({ ok: true, count: subs.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/flats', async (req, res) => {
  try {
    const visits = await getAllVisits();
    const flats = [...new Set(visits.map((v) => v.flat_number))];
    res.json(flats.length ? flats : ['A-101', 'A-102', 'B-201']);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/visits', async (req, res) => {
  try {
    res.json(await getAllVisits());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/visits', async (req, res) => {
  try {
    const flat_number = String(req.body.flat_number || '').trim().toUpperCase();
    const visitor_name = String(req.body.visitor_name || '').trim();
    const visitor_type = String(req.body.visitor_type || 'Guest').trim();
    const photo_url = req.body.photo_url || null;

    if (!flat_number || !visitor_name) {
      return res.status(400).json({ error: 'flat_number and visitor_name are required' });
    }

    const visit = await createVisit({ flat_number, visitor_name, visitor_type, photo_url });
    io.emit('new_visitor', visit);
    io.emit('visits_changed');

    await sendFlatPush(flat_number, {
      visitId: visit.id,
      flat_number: visit.flat_number,
      title: `Visitor Alert • Flat ${visit.flat_number}`,
      body: `${visit.visitor_name} (${visit.visitor_type}) is at the gate.`
    });
    startRepeatPush(visit);

    res.status(201).json(visit);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/visits/:id/decision', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const decision = req.body.decision === 'allowed' ? 'allowed' : 'denied';
    const updated = await updateVisitDecision(id, decision);
    if (!updated) return res.status(404).json({ error: 'Visit not found' });
    stopRepeatPush(id);
    io.emit('visit_decided', updated);
    io.emit('visits_changed');
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/resident', (req, res) => res.sendFile(path.join(__dirname, 'public', 'resident.html')));
app.get('/guard', (req, res) => res.sendFile(path.join(__dirname, 'public', 'guard.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

const dbMode = USE_SUPABASE ? 'Supabase JS' : USE_PG ? 'PostgreSQL' : 'SQLite';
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
