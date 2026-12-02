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
const { readJsonBody, createRateLimiter, createAuthHelpers } = require('./_auth');

function createAiReportHandler(deps) {
  deps = deps || {};
  var doFetch = deps.fetch || globalThis.fetch;
  var getKey = deps.getApiKey || function () { return process.env.GEMINI_API_KEY || ''; };
  var now = deps.now || function () { return Date.now(); };
  var hourlyLimit = deps.hourlyLimit || 10;
  var dailyCap = deps.dailyCap || 200;
  var timeoutMs = deps.timeoutMs || 45000;
  var consumeLimit = createRateLimiter(now);
  var authH = createAuthHelpers(deps);

  return async function handler(req, res) {
    if (req.method === 'GET') {
      var isNetlify = !!(process.env.NETLIFY || typeof Netlify !== 'undefined');
      return res.status(200).json({ ok: true, configured: !!String(getKey() || '').trim(), backend: isNetlify ? 'netlify' : 'vercel', provider: 'gemini' });
    }
    if (req.method !== 'POST') {
      return res.status(405).json({ ok: false, code: 'method-not-allowed', error: 'Method not allowed.' });
    }

    var authRes = await authH.requireAdminStaff(
      req,
      'Sign in as Barangay Admin or Sysadmin to use AI Insights.',
      'Only barangay administrators can generate AI reports.'
    );
    if (authRes.errorStatus) {
      return res.status(authRes.errorStatus).json({ ok: false, code: authRes.code, error: authRes.error });
    }
    var uid = authRes.uid, idToken = authRes.idToken;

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
          return authH.rtdbGet(p, idToken);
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
