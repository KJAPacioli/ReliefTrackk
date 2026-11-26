/**
 * ReliefTrack — LOCAL database (replaces the online Firebase SDK)
 *
 * Gives the app the same `firebase.database()` / `firebase.auth()` API that js/firebase.js
 * already uses, but stores everything in this browser's localStorage. No internet, no
 * Firebase project, no online database.
 *
 * - Data lives in localStorage under "relieftrack_local_db_v1" (per browser, per origin,
 *   e.g. http://localhost:8000). Different tabs of the same browser stay in sync live.
 * - Staff accounts live under "relieftrack_local_auth_v1". The signed-in session lives in
 *   sessionStorage (closes with the tab, like the original SESSION persistence).
 * - A default sysadmin is created on first run:  username  admin   password  admin123
 *   (CHANGE IT: create your own account, approve it as sysadmin, then remove "admin").
 * - Security rules are NOT enforced here — this is a single-machine/localhost setup.
 * - Reset everything: call  ReliefTrackLocal.reset()  in the browser console.
 */
(function (global) {
  'use strict';

  var DB_KEY = 'relieftrack_local_db_v1';
  var AUTH_KEY = 'relieftrack_local_auth_v1';
  var SESSION_KEY = 'relieftrack_local_session_v1';

  // ── storage helpers (never throw) ───────────────────────────
  function lsGet(k) { try { return global.localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { global.localStorage.setItem(k, v); } catch (e) { console.error('Local storage is full or blocked:', e); } }
  function ssGet(k) { try { return global.sessionStorage.getItem(k); } catch (e) { return null; } }
  function ssSet(k, v) { try { global.sessionStorage.setItem(k, v); } catch (e) {} }
  function ssDel(k) { try { global.sessionStorage.removeItem(k); } catch (e) {} }
  function clone(v) { return v === undefined || v === null ? null : JSON.parse(JSON.stringify(v)); }
  function parse(s, fallback) { try { var v = JSON.parse(s); return v == null ? fallback : v; } catch (e) { return fallback; } }

  var memData = null;            // fallback if localStorage is unavailable
  function loadDb() { var s = lsGet(DB_KEY); return s ? parse(s, {}) : (memData || {}); }
  function saveDb(d) { memData = d; lsSet(DB_KEY, JSON.stringify(d)); }
  function loadUsers() { return parse(lsGet(AUTH_KEY), {}); }
  function saveUsers(u) { lsSet(AUTH_KEY, JSON.stringify(u)); }

  // ── path helpers ────────────────────────────────────────────
  function parts(path) { return String(path || '').split('/').filter(Boolean); }
  function getAt(data, path) {
    var c = data, p = parts(path);
    for (var i = 0; i < p.length; i++) { if (c == null || typeof c !== 'object') return null; c = c[p[i]]; }
    return c === undefined ? null : c;
  }
  function setAt(data, path, val) {
    var p = parts(path);
    if (!p.length) return (val && typeof val === 'object') ? val : {};
    var c = data, i;
    for (i = 0; i < p.length - 1; i++) {
      if (c[p[i]] == null || typeof c[p[i]] !== 'object') c[p[i]] = {};
      c = c[p[i]];
    }
    if (val === null || val === undefined) delete c[p[p.length - 1]]; else c[p[p.length - 1]] = val;
    prune(data, p);
    return data;
  }
  function prune(data, p) { // Firebase has no empty nodes
    for (var n = p.length - 1; n > 0; n--) {
      var parent = getAt(data, p.slice(0, n).join('/'));
      if (parent && typeof parent === 'object' && !Object.keys(parent).length) {
        var gp = getAt(data, p.slice(0, n - 1).join('/')) || data;
        delete gp[p[n - 1]];
      } else break;
    }
  }
  function resolveSv(v) {
    if (v && typeof v === 'object') {
      if (v['.sv'] === 'timestamp') return Date.now();
      var o = Array.isArray(v) ? [] : {};
      for (var k in v) { var r = resolveSv(v[k]); if (r !== null && r !== undefined) o[k] = r; }
      return o;
    }
    return v;
  }
  function norm(v) { v = resolveSv(clone(v)); return v === undefined ? null : v; }

  // ── snapshots ───────────────────────────────────────────────
  function makeSnap(key, v) {
    return {
      key: key,
      exists: function () { return v !== null && v !== undefined; },
      val: function () { return clone(v); },
      forEach: function (fn) {
        if (v && typeof v === 'object') {
          var ks = Object.keys(v);
          for (var i = 0; i < ks.length; i++) {
            if (fn(makeSnap(ks[i], v[ks[i]])) === true) return true;
          }
        }
        return false;
      }
    };
  }
  function makeOrderedSnap(key, entries) { // entries: [[key, value], ...] already ordered
    return {
      key: key,
      exists: function () { return entries.length > 0; },
      val: function () { if (!entries.length) return null; var o = {}; entries.forEach(function (e) { o[e[0]] = clone(e[1]); }); return o; },
      forEach: function (fn) { for (var i = 0; i < entries.length; i++) { if (fn(makeSnap(entries[i][0], entries[i][1])) === true) return true; } return false; }
    };
  }

  // ── listeners (live updates, also across tabs) ──────────────
  var listeners = []; // {path, cb, last}
  function notifyAll() {
    var data = loadDb();
    listeners.slice().forEach(function (l) {
      var v = getAt(data, l.path), s = JSON.stringify(v);
      if (s === l.last) return;
      l.last = s;
      try { l.cb(makeSnap(parts(l.path).pop() || null, clone(v))); } catch (e) { console.error(e); }
    });
  }
  if (global.addEventListener) {
    global.addEventListener('storage', function (e) { if (e.key === DB_KEY || e.key === null) notifyAll(); });
  }

  // ── database ────────────────────────────────────────────────
  var TS = { '.sv': 'timestamp' };
  function later(fn) { return new Promise(function (res, rej) { setTimeout(function () { try { res(fn()); } catch (e) { rej(e); } }, 0); }); }
  function applyWrites(writes) { // writes: [[path, value]] — all-or-nothing
    var data = loadDb();
    writes.forEach(function (w) { data = setAt(data, w[0], w[1]); });
    saveDb(data);
    setTimeout(notifyAll, 0);
  }

  function makeQuery(path, o) {
    function run() {
      var all = getAt(loadDb(), path), entries = [];
      if (all && typeof all === 'object') entries = Object.keys(all).map(function (k) { return [k, all[k]]; });
      if (o.orderChild) {
        if (o.eq !== undefined) entries = entries.filter(function (e) { return e[1] && e[1][o.orderChild] === o.eq; });
        entries.sort(function (a, b) {
          var x = a[1] && a[1][o.orderChild], y = b[1] && b[1][o.orderChild];
          return x < y ? -1 : x > y ? 1 : 0;
        });
      } else {
        entries.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; });
      }
      if (o.first != null) entries = entries.slice(0, o.first);
      if (o.last != null) entries = entries.slice(-o.last);
      return makeOrderedSnap(parts(path).pop() || null, entries);
    }
    var q = {
      equalTo: function (v) { return makeQuery(path, Object.assign({}, o, { eq: v })); },
      limitToFirst: function (n) { return makeQuery(path, Object.assign({}, o, { first: n })); },
      limitToLast: function (n) { return makeQuery(path, Object.assign({}, o, { last: n })); },
      once: function () { return later(run); }
    };
    return q;
  }

  function ref(path) {
    path = parts(path).join('/');
    var self = {
      key: parts(path).pop() || null,
      child: function (p) { return ref(path + '/' + p); },
      once: function () { return later(function () { var v = getAt(loadDb(), path); return makeSnap(self.key, clone(v)); }); },
      set: function (val) { return later(function () { applyWrites([[path, norm(val)]]); }); },
      remove: function () { return later(function () { applyWrites([[path, null]]); }); },
      push: function (val) {
        var id = '-L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        var child = ref(path + '/' + id);
        if (val !== undefined) child.set(val);
        return child;
      },
      update: function (u) {
        return later(function () {
          var base = path ? path + '/' : '';
          applyWrites(Object.keys(u || {}).map(function (k) { return [base + k, norm(u[k])]; }));
        });
      },
      transaction: function (fn) {
        return later(function () {
          var cur = clone(getAt(loadDb(), path));
          var res = fn(cur);
          if (res === undefined) return { committed: false, snapshot: makeSnap(self.key, cur) };
          applyWrites([[path, norm(res)]]);
          return { committed: true, snapshot: makeSnap(self.key, clone(getAt(loadDb(), path))) };
        });
      },
      on: function (ev, cb) {
        if (path === '.info/connected') { setTimeout(function () { cb(makeSnap('connected', true)); }, 0); return cb; }
        var l = { path: path, cb: cb, last: undefined, handle: cb };
        listeners.push(l);
        setTimeout(function () { // initial value
          var v = getAt(loadDb(), path); l.last = JSON.stringify(v);
          if (listeners.indexOf(l) >= 0) cb(makeSnap(self.key, clone(v)));
        }, 0);
        return cb;
      },
      off: function (ev, cb) {
        listeners = listeners.filter(function (l) { return !(l.path === path && (!cb || l.handle === cb)); });
      },
      orderByChild: function (k) { return makeQuery(path, { orderChild: k }); },
      orderByKey: function () { return makeQuery(path, {}); },
      limitToFirst: function (n) { return makeQuery(path, { first: n }); },
      limitToLast: function (n) { return makeQuery(path, { last: n }); }
    };
    return self;
  }

  // ── auth (local accounts; passwords stored hashed) ──────────
  function hashPw(pw) { // light obfuscation only — this is a localhost store, not a security boundary
    var h = 5381, s = 'rt|' + String(pw);
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return 'h' + (h >>> 0).toString(16) + ':' + s.length;
  }
  function authErr(code) { var e = new Error(code); e.code = code; return e; }
  var authListeners = [];
  function currentUser() {
    var s = parse(ssGet(SESSION_KEY), null);
    if (!s) return null;
    var users = loadUsers(), u = users[s.email];
    if (!u) return null;
    return makeUser(s.email, u.uid);
  }
  function makeUser(email, uid) {
    return {
      uid: uid, email: email,
      delete: function () { var u = loadUsers(); delete u[email]; saveUsers(u); ssDel(SESSION_KEY); fireAuth(); return Promise.resolve(); }
    };
  }
  function fireAuth() { var u = currentUser(); authListeners.slice().forEach(function (cb) { setTimeout(function () { cb(u); }, 0); }); }

  var authObj = {
    get currentUser() { return currentUser(); },
    setPersistence: function () { return Promise.resolve(); },
    onAuthStateChanged: function (cb) {
      authListeners.push(cb);
      setTimeout(function () { cb(currentUser()); }, 0);
      return function () { authListeners = authListeners.filter(function (x) { return x !== cb; }); };
    },
    signInWithEmailAndPassword: function (email, pw) {
      return later(function () {
        email = String(email || '').toLowerCase();
        var u = loadUsers()[email];
        if (!u || u.pw !== hashPw(pw)) throw authErr('auth/invalid-credential');
        ssSet(SESSION_KEY, JSON.stringify({ email: email }));
        var user = makeUser(email, u.uid); fireAuth();
        return { user: user };
      });
    },
    createUserWithEmailAndPassword: function (email, pw) {
      return later(function () {
        email = String(email || '').toLowerCase();
        var users = loadUsers();
        if (users[email]) throw authErr('auth/email-already-in-use');
        if (String(pw || '').length < 6) throw authErr('auth/weak-password');
        var uid = 'u_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        users[email] = { uid: uid, pw: hashPw(pw) }; saveUsers(users);
        ssSet(SESSION_KEY, JSON.stringify({ email: email }));
        var user = makeUser(email, uid); fireAuth();
        return { user: user };
      });
    },
    signOut: function () { ssDel(SESSION_KEY); fireAuth(); return Promise.resolve(); }
  };

  // ── first-run seed: default sysadmin ────────────────────────
  var SEED_USER = 'admin', SEED_PASS = 'admin123', SEED_EMAIL = SEED_USER + '@relieftrack.local', SEED_UID = 'local_sysadmin';
  (function seed() {
    var users = loadUsers();
    if (Object.keys(users).length === 0) {
      users[SEED_EMAIL] = { uid: SEED_UID, pw: hashPw(SEED_PASS) }; saveUsers(users);
      var data = loadDb();
      data = setAt(data, 'staff/' + SEED_UID, { name: 'System Admin', username: SEED_USER, role: 'sysadmin', createdAt: Date.now() });
      saveDb(data);
    }
  })();

  // ── public: drop-in `firebase` global ───────────────────────
  var fb = {
    apps: [],
    initializeApp: function (cfg) { fb.apps.push(cfg || {}); return {}; },
    database: Object.assign(function () { return { ref: ref }; }, { ServerValue: { TIMESTAMP: TS } }),
    auth: Object.assign(function () { return authObj; }, { Auth: { Persistence: { SESSION: 'session', LOCAL: 'local', NONE: 'none' } } })
  };
  global.firebase = fb;
  global.ReliefTrackLocal = {
    reset: function () { try { global.localStorage.removeItem(DB_KEY); global.localStorage.removeItem(AUTH_KEY); global.sessionStorage.removeItem(SESSION_KEY); } catch (e) {} global.location.reload(); },
    exportJson: function () { return JSON.stringify(loadDb(), null, 2); },
    importJson: function (json) { saveDb(JSON.parse(json)); notifyAll(); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
