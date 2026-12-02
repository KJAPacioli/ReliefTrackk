'use strict';
/**
 * Adapter bridging Netlify Functions v2 (Web Request / Context -> Response)
 * to ReliefTrack's existing Node (req, res) API handlers in /api/*.js.
 */
var ENV_KEYS = [
  'OPENSMS_API_KEY',
  'OPENSMS_DEVICE_ID',
  'OPENSMS_SIM_SLOT',
  'OPENSMS_API_URL',
  'SMS_HOURLY_LIMIT',
  'SMS_DAILY_CAP',
  'GEMINI_API_KEY',
  'FIREBASE_DATABASE_URL',
  'FIREBASE_WEB_API_KEY'
];

function syncNetlifyEnv() {
  if (typeof process !== 'undefined' && process.env && !process.env.NETLIFY) {
    process.env.NETLIFY = 'true';
  }
  if (typeof Netlify === 'undefined' || !Netlify.env || typeof Netlify.env.get !== 'function') return;
  ENV_KEYS.forEach(function (k) {
    try {
      var val = Netlify.env.get(k);
      if (val !== undefined && val !== null && val !== '' && !process.env[k]) {
        process.env[k] = val;
      }
    } catch (_) {}
  });
}

function createNetlifyAdapter(nodeHandler) {
  return async function netlifyHandler(webReq) {
    syncNetlifyEnv();
    var headers = {};
    if (webReq && webReq.headers && typeof webReq.headers.forEach === 'function') {
      webReq.headers.forEach(function (v, k) {
        headers[String(k).toLowerCase()] = v;
      });
    }
    var urlObj;
    try {
      urlObj = new URL(webReq.url);
    } catch (_) {
      urlObj = new URL(String((webReq && webReq.url) || '/'), 'https://localhost');
    }
    var query = {};
    urlObj.searchParams.forEach(function (v, k) {
      query[k] = v;
    });

    var body = undefined;
    var method = String((webReq && webReq.method) || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD' && webReq && typeof webReq.text === 'function') {
      var raw = await webReq.text();
      if (raw) {
        try { body = JSON.parse(raw); } catch (_) { body = raw; }
      }
    }

    var reqShim = {
      method: method,
      url: urlObj.pathname + urlObj.search,
      headers: headers,
      query: query,
      body: body
    };

    var outCode = 200;
    var outPayload = {};
    var outHeaders = {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    };
    var resShim = {
      setHeader: function (k, v) { outHeaders[String(k).toLowerCase()] = String(v); },
      status: function (code) { outCode = code; return resShim; },
      json: function (payload) { outPayload = payload; return resShim; }
    };

    await nodeHandler(reqShim, resShim);
    return new Response(JSON.stringify(outPayload), {
      status: outCode,
      headers: outHeaders
    });
  };
}

module.exports = { createNetlifyAdapter: createNetlifyAdapter, syncNetlifyEnv: syncNetlifyEnv };
