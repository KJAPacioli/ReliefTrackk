'use strict';
/**
 * Shared Vercel API helpers: JSON body parser, sliding-window rate limiter,
 * and Firebase ID Token + RTDB /staff/{uid} admin role verification.
 */
const DEFAULT_DB_URL = 'https://relieftrack-16eb8-default-rtdb.asia-southeast1.firebasedatabase.app';
const DEFAULT_FB_API_KEY = 'AIzaSyA_d_ll0YfGLTyscuMiHnr7Gql-dScFfYo';

function readJsonBody(req, maxBytes) {
  var limit = maxBytes || 32768;
  if (req && req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  if (req && typeof req.body === 'string') {
    try { return Promise.resolve(JSON.parse(req.body)); } catch (e) { return Promise.resolve(null); }
  }
  return new Promise(function (resolve) {
    var chunks = [], size = 0;
    req.on('data', function (c) {
      size += c.length;
      if (size <= limit) chunks.push(c);
    });
    req.on('end', function () {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { resolve(null); }
    });
    req.on('error', function () { resolve(null); });
  });
}

function createRateLimiter(nowFn) {
  var now = nowFn || function () { return Date.now(); };
  var buckets = {};
  return function consumeLimit(key, max, windowMs) {
    var t = now(), cur = buckets[key];
    if (!cur || t - cur.start >= windowMs) {
      buckets[key] = { start: t, count: 1 };
      return true;
    }
    if (cur.count >= max) return false;
    cur.count += 1;
    return true;
  };
}

function createAuthHelpers(deps) {
  deps = deps || {};
  var doFetch = deps.fetch || globalThis.fetch;
  var dbUrl = String(deps.databaseUrl || process.env.FIREBASE_DATABASE_URL || DEFAULT_DB_URL).replace(/\/+$/, '');
  var fbApiKey = String(deps.firebaseApiKey || process.env.FIREBASE_WEB_API_KEY || DEFAULT_FB_API_KEY).trim();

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

  async function requireAdminStaff(req, unauthMsg, deniedMsg) {
    var authHdr = String((req.headers && (req.headers.authorization || req.headers.Authorization)) || '');
    var m = /^Bearer\s+(.+)$/i.exec(authHdr.trim());
    var idToken = m ? m[1].trim() : '';
    var uid = idToken ? await verifyToken(idToken) : null;
    if (!uid) {
      return { errorStatus: 401, code: 'unauthenticated', error: unauthMsg || 'Sign in as Barangay Admin or Sysadmin.' };
    }
    var staff = await (deps.getStaff ? deps.getStaff(uid, idToken) : rtdbGet('staff/' + uid, idToken));
    if (!staff || (staff.role !== 'admin' && staff.role !== 'sysadmin')) {
      return { errorStatus: 403, code: 'permission-denied', error: deniedMsg || 'Only barangay administrators can perform this action.' };
    }
    return { uid: uid, staff: staff, idToken: idToken };
  }

  return { rtdbGet: rtdbGet, verifyToken: verifyToken, requireAdminStaff: requireAdminStaff };
}

module.exports = {
  DEFAULT_DB_URL: DEFAULT_DB_URL,
  DEFAULT_FB_API_KEY: DEFAULT_FB_API_KEY,
  readJsonBody: readJsonBody,
  createRateLimiter: createRateLimiter,
  createAuthHelpers: createAuthHelpers
};
