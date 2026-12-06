const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.resolve(__dirname, 'public');
const DB_PATH = path.resolve(process.env.DB_PATH || path.join(__dirname, 'goals.db'));
const APP_PASSWORD = process.env.APP_PASSWORD || '';
const MAX_TEXT = 200;
const MAX_GOALS = 50_000;

// ---------- Database ----------
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true, mode: 0o700 });
const db = new DatabaseSync(DB_PATH);
try { fs.chmodSync(DB_PATH, 0o600); } catch { }
db.exec(`
  PRAGMA journal_mode = DELETE;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS goals (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    text       TEXT NOT NULL,
    done       INTEGER NOT NULL DEFAULT 0,
    due_date   TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    done_at    TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_goals_active ON goals (done, due_date, id DESC);
  CREATE INDEX IF NOT EXISTS idx_goals_done ON goals (done, done_at DESC, id DESC);
`);
if (!db.prepare('PRAGMA table_info(goals)').all().some(c => c.name === 'due_date')) {
  db.exec('ALTER TABLE goals ADD COLUMN due_date TEXT');
}

const q = {
  list: db.prepare(`SELECT * FROM goals ORDER BY done,
    CASE WHEN done = 0 THEN due_date IS NULL END,
    CASE WHEN done = 0 THEN due_date END ASC,
    CASE WHEN done = 1 THEN done_at END DESC,
    id DESC`),
  count: db.prepare('SELECT COUNT(*) AS n FROM goals'),
  get: db.prepare('SELECT * FROM goals WHERE id = ?'),
  insert: db.prepare('INSERT INTO goals (text, due_date) VALUES (?, ?)'),
  update: db.prepare(`UPDATE goals SET text = ?, due_date = ?, done = ?,
    done_at = CASE WHEN ? = 1 THEN COALESCE(done_at, CURRENT_TIMESTAMP) END WHERE id = ?`),
  remove: db.prepare('DELETE FROM goals WHERE id = ?'),
  clearDone: db.prepare('DELETE FROM goals WHERE done = 1'),
};
const toApi = r => ({ ...r, done: !!r.done });

// ---------- Security & Helpers ----------
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

const sha256 = v => crypto.createHash('sha256').update(String(v)).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(sha256(a), sha256(b));

// Brute-force protection for APP_PASSWORD (max 10 failed attempts / 5 min per IP)
const AUTH_WINDOW_MS = 5 * 60 * 1000;
const AUTH_MAX_FAILS = 10;
const authFailures = new Map();

function isPrivateIp(ip) {
  return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|::ffff:(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.))/.test(ip);
}

function clientIp(req) {
  const remote = req.socket.remoteAddress || 'unknown';
  const fwd = req.headers['x-forwarded-for'];
  if (isPrivateIp(remote) && typeof fwd === 'string' && fwd) {
    const parts = fwd.split(',').map(s => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return remote;
}

function checkAuth(req) {
  if (!APP_PASSWORD) return;
  const ip = clientIp(req);
  const now = Date.now();
  const entry = authFailures.get(ip);
  if (entry && now < entry.resetAt && entry.count >= AUTH_MAX_FAILS) {
    throw new HttpError(429, 'Too many failed login attempts. Try again in a few minutes.');
  }

  const header = req.headers.authorization || '';
  if (header.length <= 1024 && header.startsWith('Basic ')) {
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    const pass = sep >= 0 ? decoded.slice(sep + 1) : '';
    if (safeEqual(pass, APP_PASSWORD)) {
      authFailures.delete(ip);
      return;
    }
  }

  if (authFailures.size >= 1000) {
    for (const [k, v] of authFailures) if (now >= v.resetAt) authFailures.delete(k);
    if (authFailures.size >= 1000) authFailures.delete(authFailures.keys().next().value);
  }
  const prev = entry && now < entry.resetAt ? entry.count : 0;
  authFailures.set(ip, { count: prev + 1, resetAt: now + AUTH_WINDOW_MS });

  throw new HttpError(401, 'Authentication required', {
    'WWW-Authenticate': 'Basic realm="SuccessTracker", charset="UTF-8"',
  });
}

function checkCsrf(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return;
  const sfs = req.headers['sec-fetch-site'];
  if (sfs && sfs !== 'same-origin' && sfs !== 'none') {
    throw new HttpError(403, 'Cross-site request blocked');
  }
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin && host) {
    let originHost;
    try { originHost = new URL(origin).host; } catch { throw new HttpError(403, 'Invalid Origin header'); }
    const remote = req.socket.remoteAddress || '';
    const fwdHost = isPrivateIp(remote) && typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim()
      : '';
    if (originHost !== host && (!fwdHost || originHost !== fwdHost)) {
      throw new HttpError(403, 'Origin mismatch');
    }
  }
}

const send = (res, status, data, extraHeaders = {}) => {
  res.writeHead(status, {
    ...SEC_HEADERS,
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
};

const readBody = req => new Promise((resolve, reject) => {
  const ct = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (ct !== 'application/json') {
    reject(new HttpError(415, 'Content-Type must be application/json'));
    req.resume();
    return;
  }
  req.setEncoding('utf8');
  let raw = '';
  let done = false;
  req.on('data', chunk => {
    if (done) return;
    raw += chunk;
    if (Buffer.byteLength(raw, 'utf8') > 10_000) {
      done = true;
      reject(new HttpError(413, 'Payload too large'));
      req.destroy();
    }
  });
  req.on('error', () => {
    if (!done) { done = true; reject(new HttpError(400, 'Connection error')); }
  });
  req.on('end', () => {
    if (done) return;
    done = true;
    try {
      const parsed = raw ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return reject(new HttpError(400, 'Expected a JSON object'));
      }
      resolve(parsed);
    } catch {
      reject(new HttpError(400, 'Invalid JSON'));
    }
  });
});

const cleanText = v => {
  if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, 'Goal text is required');
  const trimmed = v.trim();
  if (trimmed.length > MAX_TEXT) throw new HttpError(400, `Maximum ${MAX_TEXT} characters allowed`);
  return trimmed;
};

const cleanDate = v => {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    throw new HttpError(400, 'Invalid date format (YYYY-MM-DD)');
  }
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) {
    throw new HttpError(400, 'Invalid calendar date');
  }
  return v;
};

const cleanDone = v => {
  if (typeof v !== 'boolean') throw new HttpError(400, 'Field "done" must be a boolean');
  return v ? 1 : 0;
};

// ---------- API ----------
async function handleApi(req, res, url) {
  checkCsrf(req);
  const m = url.pathname.match(/^\/api\/goals(?:\/(\d+))?$/);
  if (!m) throw new HttpError(404, 'Not found');
  const id = m[1] ? Number(m[1]) : null;

  if (!id) {
    if (req.method === 'GET') return send(res, 200, q.list.all().map(toApi));
    if (req.method === 'POST') {
      if (q.count.get().n >= MAX_GOALS) {
        throw new HttpError(400, `Maximum limit of ${MAX_GOALS} goals reached`);
      }
      const b = await readBody(req);
      const r = q.insert.run(cleanText(b.text), cleanDate(b.due_date));
      return send(res, 201, toApi(q.get.get(Number(r.lastInsertRowid))));
    }
    if (req.method === 'DELETE') {
      q.clearDone.run();
      return send(res, 200, { ok: true });
    }
    throw new HttpError(405, 'Method not allowed');
  }

  const goal = q.get.get(id);
  if (!goal) throw new HttpError(404, 'Goal not found');

  if (req.method === 'PATCH') {
    const b = await readBody(req);
    const text = 'text' in b ? cleanText(b.text) : goal.text;
    const due = 'due_date' in b ? cleanDate(b.due_date) : goal.due_date;
    const done = 'done' in b ? cleanDone(b.done) : goal.done;
    q.update.run(text, due, done, done, id);
    return send(res, 200, toApi(q.get.get(id)));
  }
  if (req.method === 'DELETE') {
    q.remove.run(id);
    return send(res, 200, { ok: true });
  }
  throw new HttpError(405, 'Method not allowed');
}

// ---------- Static Files ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    throw new HttpError(405, 'Method not allowed');
  }
  let decoded;
  try {
    decoded = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  } catch {
    throw new HttpError(400, 'Malformed URL');
  }
  if (decoded.includes('\0')) throw new HttpError(400, 'Malformed URL');
  const file = path.resolve(PUBLIC_DIR, '.' + decoded);
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) {
    throw new HttpError(403, 'Forbidden');
  }
  let stat;
  try { stat = fs.statSync(file); } catch { throw new HttpError(404, 'Not found'); }
  if (!stat.isFile()) throw new HttpError(404, 'Not found');

  res.writeHead(200, {
    ...SEC_HEADERS,
    'Cache-Control': 'no-cache',
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
  });
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(file);
  stream.on('error', err => {
    console.error(err);
    if (!res.headersSent) send(res, 500, { error: 'Internal server error' });
    else res.destroy();
  });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

// ---------- Server ----------
const server = http.createServer(async (req, res) => {
  try {
    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      throw new HttpError(400, 'Malformed URL');
    }
    if (url.pathname === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
      return send(res, 200, { ok: true });
    }
    checkAuth(req);
    if (req.headers['x-forwarded-proto'] === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (url.pathname === '/favicon.ico') {
      res.writeHead(204, SEC_HEADERS);
      return res.end();
    }
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else serveStatic(req, res, url);
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) {
      send(res, status, { error: status === 500 ? 'Internal server error' : e.message }, e.headers);
    }
  }
});

server.headersTimeout = 10_000;
server.requestTimeout = 15_000;

server.listen(PORT, HOST, () => {
  console.log(`SuccessTracker running at http://localhost:${PORT}`);
});

let shuttingDown = false;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  });
}
