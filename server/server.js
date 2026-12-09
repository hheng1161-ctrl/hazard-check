/**
 * 本機後端（開發／示範用）
 *
 * 為什麼要這個：原本只有 Google Apps Script 後端，沒有網路或沒有部署時就無法展示。
 * 這一支用「完全相同的 API 契約」在本機跑，前端不用改程式碼就能切換。
 *
 *   GET  /api?action=info
 *   GET  /api?action=list&limit=20
 *   POST /api        { ...表單欄位 }               → 新增
 *   POST /api        { action:'status', row, timestamp, status }
 *
 * 執行：node server/server.js        （預設 http://localhost:8787）
 * 依賴：Node 22.5+（內建 node:sqlite），無需 npm install
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const DB_PATH = process.env.DB_PATH || path.join(ROOT, 'data', 'hazard.db');
const PORT = Number(process.env.PORT) || 8787;

const SEVERITIES = ['高', '中', '低'];
const STATUSES = ['待改善', '已改善'];
const MAX_LEN = { site: 50, area: 50, desc: 500, inspector: 30 };

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function now() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

const SEED = [
  ['2026-11-01 19:18:33', '示範工地 B', '地下室 1F 污水坑', '缺氧／中毒（局限空間）', '高',
    '局限空間作業前未先通風與氣體檢測，現場無監測紀錄', '2026-10-29', '示範人員', '待改善'],
  ['2026-11-01 17:18:31', '示範工地 A', 'A 棟 3F 東側', '墜落／開口防護', '高',
    '電梯井開口未設護欄，僅有警示帶', '2026-11-04', '示範人員', '待改善'],
  ['2026-10-31 09:05:12', '示範工地 A', '1F 材料區', '物體飛落／堆置', '中',
    '鋼筋堆置超出安全高度，未設防傾倒措施', '2026-11-07', '示範人員', '待改善'],
  ['2026-10-30 15:40:08', '示範工地 C', 'RF 屋頂', '施工架與支撐', '中',
    '施工架未依規定繫結，部分踏板鬆動', '2026-11-02', '示範人員', '已改善'],
  ['2026-10-29 11:22:45', '示範工地 B', '工務所', '環境衛生', '低',
    '廢料未分類，通道堆放雜物', '2026-11-05', '示範人員', '已改善'],
];

function openDb(dbPath = DB_PATH) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      site TEXT NOT NULL,
      area TEXT NOT NULL,
      item TEXT NOT NULL,
      severity TEXT NOT NULL,
      desc TEXT NOT NULL,
      due_date TEXT NOT NULL DEFAULT '',
      inspector TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT '待改善'
    );
    CREATE INDEX IF NOT EXISTS idx_records_ts ON records(timestamp);
    CREATE INDEX IF NOT EXISTS idx_records_status ON records(status);
  `);
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM records').get();
  if (n === 0) {
    const stmt = db.prepare(`
      INSERT INTO records (timestamp, site, area, item, severity, desc, due_date, inspector, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    db.exec('BEGIN');
    try {
      for (const r of SEED) stmt.run(...r);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  return db;
}

function statsOf(rows) {
  let open = 0;
  let highOpen = 0;
  for (const r of rows) {
    if (r.status === '待改善') {
      open += 1;
      if (r.severity === '高') highOpen += 1;
    }
  }
  return { total: rows.length, open, highOpen };
}

const toItem = r => ({
  _row: r.id,
  timestamp: r.timestamp,
  site: r.site,
  area: r.area,
  item: r.item,
  severity: r.severity,
  desc: r.desc,
  dueDate: r.due_date,
  inspector: r.inspector,
  status: r.status,
});

class ValidationError extends Error {}

function validate(body) {
  const v = {};
  const missing = [];
  const tooLong = [];

  for (const key of ['site', 'area', 'item', 'inspector']) {
    const value = String(body[key] ?? '').trim();
    if (!value) missing.push(key);
    else if (value.length > MAX_LEN[key]) tooLong.push(`${key}（上限 ${MAX_LEN[key]} 字）`);
    v[key] = value;
  }

  const desc = String(body.desc ?? '').trim();
  if (!desc) missing.push('desc');
  else if (desc.length > MAX_LEN.desc) tooLong.push(`desc（上限 ${MAX_LEN.desc} 字）`);
  v.desc = desc;

  const severity = String(body.severity ?? '').trim();
  if (!severity) missing.push('severity');
  else if (!SEVERITIES.includes(severity)) throw new ValidationError('severity 只能是 高 / 中 / 低');
  v.severity = severity;

  const dueDate = String(body.dueDate ?? '').trim();
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    throw new ValidationError('dueDate 格式須為 YYYY-MM-DD');
  }
  v.dueDate = dueDate;

  if (missing.length) throw new ValidationError('缺少必填欄位：' + missing.join('、'));
  if (tooLong.length) throw new ValidationError('欄位過長：' + tooLong.join('、'));
  return v;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 200_000) reject(new ValidationError('請求內容過大'));
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new ValidationError('請求格式錯誤（需為 JSON）'));
      }
    });
    req.on('error', reject);
  });
}

async function handleApi(db, req, res, url) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
    });
    return res.end();
  }

  if (req.method === 'GET') {
    const action = url.searchParams.get('action') || 'info';

    if (action === 'info') {
      const { n } = db.prepare('SELECT COUNT(*) AS n FROM records').get();
      return sendJson(res, 200, {
        ok: true,
        version: 'local-1.0',
        name: '工地危害巡檢記錄（本機）',
        sheet: 'records',
        total: n,
        spreadsheetUrl: '',
      });
    }

    if (action === 'list') {
      const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '20', 10) || 20, 1), 100);
      const rows = db.prepare('SELECT * FROM records ORDER BY timestamp DESC, id DESC').all();
      return sendJson(res, 200, {
        ok: true,
        items: rows.slice(0, limit).map(toItem),
        stats: statsOf(rows),
      });
    }

    return sendJson(res, 400, { ok: false, error: 'UNKNOWN_ACTION', message: `不支援的 action：${action}` });
  }

  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
  }

  return readBody(req).then(body => {
    if (body && body.action === 'status') {
      const row = Number(body.row);
      const timestamp = String(body.timestamp ?? '').trim();
      const status = String(body.status ?? '').trim();

      if (!Number.isInteger(row) || row < 1) throw new ValidationError('row 必須是正整數');
      if (!timestamp) throw new ValidationError('缺少 timestamp');
      if (!STATUSES.includes(status)) throw new ValidationError('status 只能是 待改善 / 已改善');

      const current = db.prepare('SELECT * FROM records WHERE id = ?').get(row);
      if (!current) return sendJson(res, 404, { ok: false, error: 'NOT_FOUND', message: '找不到這筆記錄' });
      if (current.timestamp !== timestamp) {
        return sendJson(res, 409, { ok: false, error: 'CONFLICT', message: '資料已被其他人改動' });
      }

      db.prepare('UPDATE records SET status = ? WHERE id = ?').run(status, row);
      return sendJson(res, 200, { ok: true, row, status });
    }

    const value = validate(body || {});
    const info = db.prepare(`
      INSERT INTO records (timestamp, site, area, item, severity, desc, due_date, inspector, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, '待改善')
    `).run(now(), value.site, value.area, value.item, value.severity, value.desc, value.dueDate, value.inspector);

    const { n } = db.prepare('SELECT COUNT(*) AS n FROM records').get();
    return sendJson(res, 201, { ok: true, count: n, row: Number(info.lastInsertRowid) });
  });
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.join(ROOT, rel);
  if (!file.startsWith(ROOT)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

function createServer({ dbPath } = {}) {
  const db = openDb(dbPath);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (process.env.LOG_REQUESTS) console.log(req.method, url.pathname + url.search);
    if (url.pathname === '/api' || url.pathname === '/api/') {
      return handleApi(db, req, res, url).catch(err => {
        const status = err instanceof ValidationError ? 400 : 500;
        sendJson(res, status, {
          ok: false,
          error: status === 400 ? 'VALIDATION' : 'INTERNAL',
          message: err.message,
        });
      });
    }
    return serveStatic(req, res, url);
  });
  server.on('close', () => db.close());
  return { server, db };
}

if (require.main === module) {
  const { server } = createServer();
  server.listen(PORT, () => {
    console.log(`工地危害巡檢（本機版）已啟動：http://localhost:${PORT}`);
    console.log(`資料庫：${DB_PATH}`);
    console.log('前端會依 hostname 自動切換成本機 API，不需要改設定。');
  });
}

module.exports = { createServer, openDb, validate, statsOf };
