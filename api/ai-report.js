'use strict';
/**
 * Vercel Serverless Endpoint: AI Insights Report Generator
 *
 * Security guarantees:
 *  - Verifies the caller's Firebase ID Token via Identity Toolkit API;
 *  - Reads `/staff/{uid}.json?auth=<idToken>` from RTDB to enforce `admin` / `sysadmin` role;
 *  - Computes anonymized aggregates server-side via ReliefStats from RTDB data (no client figures trusted, no PII sent to AI);
 *  - Keeps `GEMINI_API_KEY` solely in Vercel Environment Variables (`x-goog-api-key` header only);
 *  - Enforces hourly per-admin and daily global caps + validates all AI output numbers against ground truth.
 */
const stats = require('../js/report-stats');
const aiCore = require('../functions/ai-core');

const DEFAULT_DB_URL = 'https://relieftrack-16eb8-default-rtdb.asia-southeast1.firebasedatabase.app';
const DEFAULT_FB_API_KEY = 'AIzaSyA_d_ll0YfGLTyscuMiHnr7Gql-dScFfYo';

function readJsonBody(req) {
  if (req && req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  if (req && typeof req.body === 'string') {
    try { return Promise.resolve(JSON.parse(req.body)); } catch (e) { return Promise.resolve(null); }
  }
  return new Promise(function (resolve) {
    var chunks = [], size = 0;
    req.on('data', function (c) {
      size += c.length;
      if (size <= 32768) chunks.push(c);
    });
    req.on('end', function () {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { resolve(null); }
    });
    req.on('error', function () { resolve(null); });
  });
}

function createAiReportHandler(deps) {
  deps = deps || {};
  var doFetch = deps.fetch || globalThis.fetch;
  var getKey = deps.getApiKey || function () { return process.env.GEMINI_API_KEY || ''; };
  var dbUrl = String(deps.databaseUrl || process.env.FIREBASE_DATABASE_URL || DEFAULT_DB_URL).replace(/\/+$/, '');
  var fbApiKey = String(deps.firebaseApiKey || process.env.FIREBASE_WEB_API_KEY || DEFAULT_FB_API_KEY).trim();
  var now = deps.now || function () { return Date.now(); };
  var hourlyLimit = deps.hourlyLimit || 10;
  var dailyCap = deps.dailyCap || 200;
  var timeoutMs = deps.timeoutMs || 45000;
  var rateBuckets = {};

  function consumeLimit(key, max, windowMs) {
    var t = now(), cur = rateBuckets[key];
    if (!cur || t - cur.start >= windowMs) {
      rateBuckets[key] = { start: t, count: 1 };
      return true;
    }
    if (cur.count >= max) return false;
    cur.count += 1;
    return true;
  }

  async function rtdbGet(path, idToken) {
    var url = dbUrl + '/' + path.replace(/^\/+/, '') + '.json?auth=' + encodeURIComponent(idToken);
    var r = await doFetch(url, { method: 'GET' });
    if (!r.ok) return null;
    return r.json().catch(function () { return null; });
  }

  var verifyToken = deps.verifyToken || async function (idToken) {
    if (!idToken || !fbApiKey) return null;
    var url = 'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(fbApiKey);
    var r = await doFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idToken: idToken })
    });
    if (!r.ok) return null;
    var j = await r.json().catch(function () { return null; });
    var uid = j && Array.isArray(j.users) && j.users[0] && j.users[0].localId;
    return uid || null;
  };

  return async function handler(req, res) {
    if (req.method === 'GET') {
      return res.status(200).json({ ok: true, configured: !!String(getKey() || '').trim(), backend: 'vercel', provider: 'gemini' });
    }
    if (req.method !== 'POST') {
      return res.status(405).json({ ok: false, code: 'method-not-allowed', error: 'Method not allowed.' });
    }

    var authHdr = String((req.headers && (req.headers.authorization || req.headers.Authorization)) || '');
    var m = /^Bearer\s+(.+)$/i.exec(authHdr.trim());
    var idToken = m ? m[1].trim() : '';
    var uid = idToken ? await verifyToken(idToken) : null;
    if (!uid) {
      return res.status(401).json({ ok: false, code: 'unauthenticated', error: 'Sign in as Barangay Admin or Sysadmin to use AI Insights.' });
    }

    var staff = await (deps.getStaff ? deps.getStaff(uid, idToken) : rtdbGet('staff/' + uid, idToken));
    if (!staff || (staff.role !== 'admin' && staff.role !== 'sysadmin')) {
      return res.status(403).json({ ok: false, code: 'permission-denied', error: 'Only barangay administrators can generate AI reports.' });
    }

    var body = await readJsonBody(req);
    var type = body && body.reportType;
    if (!stats.isReportType(type)) {
      return res.status(400).json({ ok: false, code: 'invalid-argument', error: 'Unknown report type.' });
    }

    if (!consumeLimit('hour_' + uid, hourlyLimit, 3600000)) {
      return res.status(429).json({ ok: false, code: 'resource-exhausted', error: 'Too many AI reports requested. Please try again in a while.' });
    }

    var data = deps.loadData
      ? await deps.loadData(idToken)
      : await Promise.all(['residents', 'inventory', 'events', 'claims', 'scanLogs', 'stockMovements'].map(function (p) {
          return rtdbGet(p, idToken);
        })).then(function (a) {
          return { residents: a[0], inventory: a[1], events: a[2], claims: a[3] || {}, scanLogs: a[4], movements: a[5] };
        });

    var tsNow = now();
    var all = stats.build(data, { nowMs: tsNow });
    var part = stats.forReport(all, type);
    var base = { reportType: type, title: stats.REPORT_TYPES[type].title, generatedAtMs: tsNow, stats: part, source: 'server' };

    var secs = stats.REPORT_TYPES[type].sections;
    var okSecs = secs.filter(function (s) { return all.sufficiency[s] && all.sufficiency[s].ok; });
    if (!okSecs.length) {
      return res.status(200).json(Object.assign(base, {
        ai: { skipped: true, reason: 'Insufficient data: ' + secs.map(function (s) { return all.sufficiency[s] && all.sufficiency[s].note; }).filter(Boolean).join(' ') }
      }));
    }

    var apiKey = String(getKey() || '').trim();
    if (!apiKey) {
      return res.status(200).json(Object.assign(base, { ai: null, aiError: 'The AI service is not configured on the server.' }));
    }

    var dayKey = 'day_' + new Date(tsNow).toISOString().slice(0, 10).replace(/-/g, '');
    if (!consumeLimit(dayKey, dailyCap, 86400000)) {
      return res.status(200).json(Object.assign(base, { ai: null, aiError: 'The daily AI report limit was reached. The statistics below are still accurate.' }));
    }

    var json = JSON.stringify(part);
    var payload = aiCore.buildUserPayload(type, part);
    var modelRes = await aiCore.callGeminiModel(doFetch, {
      apiKey: apiKey,
      model: deps.model || 'gemini-2.5-flash',
      timeoutMs: timeoutMs,
      payload: payload,
      allowFallback: deps.allowFallback !== false
    });
    if (modelRes.error) {
      return res.status(200).json(Object.assign(base, { ai: null, aiError: modelRes.error }));
    }

    var allowed = new Set(aiCore.numbersIn(json));
    [0, 1, 2, 3, 4, 5].forEach(function (n) { allowed.add(n); });
    var v = aiCore.validateAiOutput(modelRes.json, allowed);
    return res.status(200).json(Object.assign(base, {
      ai: Object.assign({}, v.lists, { dropped: v.dropped, model: modelRes.modelName || 'gemini-2.5-flash', truncated: modelRes.stopReason === 'MAX_TOKENS' })
    }));
  };
}

var defaultHandler = createAiReportHandler();
defaultHandler.createAiReportHandler = createAiReportHandler;
module.exports = defaultHandler;
