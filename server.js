// server.js — Node + Express + SQLite + Multer (Pure Web, ready for Render.com)
const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const Database = require('better-sqlite3');
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 5050;

// Use persistent disk on Render when available
const DATA_DIR = process.env.DATA_DIR || __dirname; // e.g. /data when using Render persistent disk
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'data.sqlite');
const UPLOAD_ROOT = path.join(DATA_DIR, 'uploads');
if (!fs.existsSync(UPLOAD_ROOT)) fs.mkdirSync(UPLOAD_ROOT, { recursive: true });

// Ensure public dir (static UI)
const PUBLIC_DIR = path.join(__dirname, 'public');
if (!fs.existsSync(PUBLIC_DIR)) fs.mkdirSync(PUBLIC_DIR, { recursive: true });

// DB init
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  date TEXT,
  salesperson TEXT,
  customer TEXT,
  contact_name TEXT,
  contact_phone TEXT,
  channel TEXT,
  address TEXT,
  latitude TEXT,
  longitude TEXT,
  deal_stage TEXT,
  est_value REAL,
  notes TEXT
);
CREATE TABLE IF NOT EXISTS report_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id INTEGER NOT NULL,
  category TEXT,
  name TEXT,
  spec TEXT,
  qty REAL,
  unit TEXT,
  FOREIGN KEY(report_id) REFERENCES reports(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS report_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id INTEGER NOT NULL,
  filename TEXT,
  relpath TEXT,
  url TEXT,
  FOREIGN KEY(report_id) REFERENCES reports(id) ON DELETE CASCADE
);
`);

// Multer storage
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const today = new Date().toISOString().slice(0,10); // YYYY-MM-DD
    const dir = path.join(UPLOAD_ROOT, today);
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const safe = String(file.originalname).replace(/[^a-zA-Z0-9_.\-ก-๙\s]/g, '_');
    cb(null, Date.now() + '_' + safe);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024 }, // 25MB/ไฟล์
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) return cb(new Error('Only image files allowed'));
    cb(null, true);
  }
});

// Middlewares
app.use(cors({ origin: true }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// Static: UI & uploads
app.use('/', express.static(PUBLIC_DIR));
app.use('/uploads', express.static(UPLOAD_ROOT));

app.get('/health', (req, res) => res.json({ ok: true }));

// Create report
app.post('/api/reports', upload.array('images', 15), (req, res) => {
  try {
    const payload = JSON.parse(req.body.payload || '{}');
    const now = new Date().toISOString();

    const insertReport = db.prepare(`INSERT INTO reports
      (created_at, date, salesperson, customer, contact_name, contact_phone, channel, address, latitude, longitude, deal_stage, est_value, notes)
      VALUES (@created_at, @date, @salesperson, @customer, @contact_name, @contact_phone, @channel, @address, @latitude, @longitude, @deal_stage, @est_value, @notes)`);

    const info = insertReport.run({
      created_at: now,
      date: payload.date || null,
      salesperson: payload.salesperson || null,
      customer: payload.customer || null,
      contact_name: payload.contactName || null,
      contact_phone: payload.contactPhone || null,
      channel: payload.channel || null,
      address: payload.address || null,
      latitude: payload.latitude || null,
      longitude: payload.longitude || null,
      deal_stage: payload.dealStage || null,
      est_value: payload.estValue ?? null,
      notes: payload.notes || null
    });
    const reportId = info.lastInsertRowid;

    // Items
    if (Array.isArray(payload.items)) {
      const insItem = db.prepare(`INSERT INTO report_items (report_id, category, name, spec, qty, unit) VALUES (?,?,?,?,?,?)`);
      const tx = db.transaction(items => { for (const it of items) insItem.run(reportId, it.category, it.name, it.spec||null, it.qty||0, it.unit||null); });
      tx(payload.items);
    }

    // Files
    const files = [];
    const insFile = db.prepare(`INSERT INTO report_files (report_id, filename, relpath, url) VALUES (?,?,?,?)`);
    for (const f of (req.files || [])) {
      const rel = path.relative(__dirname, f.path).replace(/\\/g,'/');
      // Serve via /uploads: ensure rel path starts with uploads/...
      const uploadsRel = path.relative(__dirname, f.path).includes('uploads') ? rel : path.join('uploads', path.basename(f.path)).replace(/\\/g,'/');
      const url = '/' + uploadsRel;
      insFile.run(reportId, f.originalname, uploadsRel, url);
      files.push({ filename: f.originalname, url });
    }

    res.json({ ok: true, reportId, files });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: err.message || 'Save failed' });
  }
});

// List reports (ล่าสุด 200 แถว)
app.get('/api/reports', (req, res) => {
  try {
    const rows = db.prepare(`SELECT * FROM reports ORDER BY id DESC LIMIT 200`).all();
    const getItems = db.prepare(`SELECT category,name,spec,qty,unit FROM report_items WHERE report_id=?`);
    const getFiles = db.prepare(`SELECT filename,url FROM report_files WHERE report_id=?`);
    const data = rows.map(r => ({
      ...r,
      items: getItems.all(r.id),
      files: getFiles.all(r.id)
    }));
    res.json({ ok: true, data });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Get one report
app.get('/api/reports/:id', (req, res) => {
  const r = db.prepare(`SELECT * FROM reports WHERE id=?`).get(req.params.id);
  if (!r) return res.status(404).json({ ok:false, error:'Not found' });
  const items = db.prepare(`SELECT category,name,spec,qty,unit FROM report_items WHERE report_id=?`).all(r.id);
  const files = db.prepare(`SELECT filename,url FROM report_files WHERE report_id=?`).all(r.id);
  res.json({ ok:true, data: { ...r, items, files } });
});

app.listen(PORT, () => console.log(`▶ Server running on port ${PORT}`));
