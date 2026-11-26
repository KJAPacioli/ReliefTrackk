// Minimal in-memory stand-in for the Firebase compat Realtime Database (enough for firebase.js logic tests)
const TS = { '.sv': 'timestamp' };
function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
function makeFirebase(opts) {
  opts = opts || {};
  let data = {};            // root
  const log = [];
  function getAt(path) { const p = path.split('/').filter(Boolean); let c = data; for (const k of p) { if (c == null || typeof c !== 'object') return null; c = c[k]; } return c === undefined ? null : c; }
  function resolveTs(v) { if (v && typeof v === 'object') { if (v['.sv'] === 'timestamp') return Date.now(); const o = Array.isArray(v) ? [] : {}; for (const k in v) o[k] = resolveTs(v[k]); return o; } return v; }
  function setAt(path, val) {
    const p = path.split('/').filter(Boolean);
    if (!p.length) { data = val || {}; return; }
    let c = data;
    for (let i = 0; i < p.length - 1; i++) { if (c[p[i]] == null || typeof c[p[i]] !== 'object') c[p[i]] = {}; c = c[p[i]]; }
    const last = p[p.length - 1];
    if (val === null || val === undefined) { delete c[last]; prune(p); } else c[last] = val;
  }
  function prune(p) { for (let n = p.length - 1; n > 0; n--) { const parent = getAt(p.slice(0, n).join('/')); if (parent && typeof parent === 'object' && Object.keys(parent).length === 0) { const gp = p.slice(0, n - 1); let c = data; for (const k of gp) c = c[k]; delete c[p[n - 1]]; } else break; } }
  function denied() { const e = new Error('permission_denied'); e.code = 'PERMISSION_DENIED'; return e; }
  // emulate the Security Rule: claims are write-once
  function checkRules(path, newVal) {
    const m = /^claims\/([^/]+)\/([^/]+)$/.exec(path);
    if (m && newVal !== null) {
      if (getAt(path) !== null) throw denied();
      const ev = getAt('events/' + m[1]); const r = getAt('residents/' + m[2]);
      if (!ev || ev.status !== 'ongoing' || !r || r.eligible !== true || r.revoked === true) throw denied();
    }
    if (opts.denyAll && opts.denyAll(path)) throw denied();
  }
  function snap(path) {
    const v = getAt(path);
    const s = {
      key: path.split('/').pop(), exists: () => v !== null, val: () => clone(v),
      forEach: (fn) => { if (v && typeof v === 'object') for (const k of Object.keys(v)) { const child = { key: k, val: () => clone(v[k]), exists: () => true }; if (fn(child)) break; } },
    };
    return s;
  }
  const delay = () => new Promise(r => setImmediate(r));
  function ref(path) {
    path = (path || '').replace(/^\/+|\/+$/g, '');
    const self = {
      path,
      once: async () => { await delay(); return snap(path); },
      set: async (val) => { await delay(); val = resolveTs(clone(val)); checkRules(path, val); log.push(['set', path]); setAt(path, val); },
      update: async (u) => {
        await delay();
        const entries = Object.keys(u).map(k => [ (path ? path + '/' : '') + k, u[k] === undefined ? null : resolveTs(clone(u[k])) ]);
        for (const [p, v] of entries) checkRules(p, v);        // atomic: validate all first
        for (const [p, v] of entries) { log.push(['upd', p]); setAt(p, v); }
      },
      transaction: async (fn) => {
        await delay();
        let cur = getAt(path);
        fn(null);                                               // SDK first runs against an empty local cache
        const res = fn(clone(cur));
        if (res === undefined) return { committed: false, snapshot: snap(path) };
        checkRules(path, res);
        setAt(path, clone(res));
        return { committed: true, snapshot: snap(path) };
      },
      orderByChild: (k) => ({ equalTo: (val) => ({ limitToFirst: () => ({ once: async () => { await delay(); const all = getAt(path) || {}; const hit = {}; Object.keys(all).forEach(id => { if (all[id][k] === val) hit[id] = all[id]; }); const s = { exists: () => Object.keys(hit).length > 0, forEach: (fn) => Object.keys(hit).forEach(id => fn({ key: id, val: () => clone(hit[id]) })) }; return s; } }) }), limitToLast: () => ({ once: async () => snap(path) }) }),
      limitToFirst: () => ({ once: async () => { await delay(); const v = getAt(path); const first = v ? { [Object.keys(v)[0]]: v[Object.keys(v)[0]] } : null; return { exists: () => !!first, val: () => first }; } }),
      on: (ev, cb, errCb) => { setImmediate(() => cb(snap(path))); return cb; }, off: () => {},
    };
    return self;
  }
  const users = opts.users || {};           // email -> { uid, pw }
  let current = opts.signedIn || null;      // { uid, email }
  const authObj = {
    get currentUser() { return current; },
    setPersistence: async () => {},
    onAuthStateChanged(cb) { setImmediate(() => cb(current)); return () => {}; },
    async signInWithEmailAndPassword(email, pw) { const u = users[email]; if (!u || u.pw !== pw) { const e = new Error('bad'); e.code = 'auth/invalid-credential'; throw e; } current = { uid: u.uid, email }; return { user: current }; },
    async createUserWithEmailAndPassword(email, pw) { if (users[email]) { const e = new Error('dup'); e.code = 'auth/email-already-in-use'; throw e; } users[email] = { uid: 'uid_' + email.split('@')[0], pw }; current = { uid: users[email].uid, email, delete: async () => { delete users[email]; } }; return { user: current }; },
    async signOut() { current = null; },
  };
  const fb = {
    auth: Object.assign(() => authObj, { Auth: { Persistence: { SESSION: 'session' } } }),
    apps: [], initializeApp() { fb.apps.push({}); },
    database: Object.assign(() => ({ ref }), { ServerValue: { TIMESTAMP: TS } }),
  };
  return { firebase: fb, getData: () => data, setData: (d) => { data = d; }, getAt, log };
}
module.exports = { makeFirebase };
