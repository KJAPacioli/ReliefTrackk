'use strict';
/**
 * Local development server for ReliefTrack.
 * Serves static assets AND runs the Vercel /api/* handlers locally (including /api/send-sms for OpenSMS)
 * while loading variables from `.env` if present.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PORT = parseInt(process.env.PORT || '3000', 10) || 3000;

function loadEnvFile() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) process.env[key] = val;
  }
}

loadEnvFile();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function wrapRes(res) {
  res.status = function (code) {
    res.statusCode = code;
    return res;
  };
  res.json = function (obj) {
    if (!res.headersSent) res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(obj));
    return res;
  };
  return res;
}

const API_ROUTES = {
  '/api/send-sms': () => require('./api/send-sms'),
  '/api/ai-report': () => require('./api/ai-report'),
  '/api/scan-id': () => require('./api/scan-id')
};

const server = http.createServer((req, res) => {
  const parsed = new URL(req.url || '/', 'http://localhost:' + PORT);
  const pathname = decodeURIComponent(parsed.pathname);

  if (API_ROUTES[pathname]) {
    req.query = Object.fromEntries(parsed.searchParams.entries());
    try {
      const handler = API_ROUTES[pathname]();
      return Promise.resolve(handler(req, wrapRes(res))).catch((err) => {
        console.error('API error:', err);
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Internal server error.' }));
      });
    } catch (err) {
      console.error('API load error:', err);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Failed to load API route.' }));
      return;
    }
  }

  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const fullPath = path.resolve(ROOT, rel);
  if (fullPath !== ROOT && !fullPath.startsWith(ROOT + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  const baseName = path.basename(fullPath);
  if (baseName.startsWith('.env') || rel.startsWith('api/') || rel.startsWith('functions/') || rel.startsWith('tests/')) {
    res.writeHead(404);
    return res.end('Not found');
  }
  fs.stat(fullPath, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404);
      return res.end('Not found');
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(fullPath).pipe(res);
  });
});

server.listen(PORT, () => {
  const hasSms = !!String(process.env.OPENSMS_API_KEY || '').trim();
  console.log('ReliefTrack dev server running at http://localhost:' + PORT);
  console.log('OpenSMS API Key configured:', hasSms ? 'YES' : 'NO (set OPENSMS_API_KEY in .env)');
});
