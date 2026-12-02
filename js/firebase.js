/**
 * ReliefTrack — Firebase Data Module (hardened build)
 *
 * LOCAL MODE: talks to js/local-firebase.js (localStorage) instead of the online Firebase.
 *
 * Data model (see CHANGES.md for the full description):
 *   /staff/{uid}                 role + profile of approved staff (Firebase Auth uid)
 *   /staffRequests/{uid}         sign-up requests waiting for sysadmin approval
 *   /residents/{id}              private household records (staff only)
 *   /portal/{token}              minimal public projection, readable only by exact token
 *   /lookup/{sha256(name|code)}  -> token  (resident "Find My QR")
 *   /events/{id}                 events (distribution events carry items per household)
 *   /claims/{eventId}/{id}       ONE write-once claim per household per event
 *   /inventory/{id}              stock (+ ledger of reservations, makes deduction idempotent)
 *   /stockMovements/{id}         stock history
 *   /scanLogs, /auditTrail, /announcements, /eligibilityCriteria
 *   /admins                      LEGACY plaintext accounts. No longer read by the app.
 */

// ── Firebase configuration ────────────────────────────────────
var firebaseConfig = {
  apiKey:            "AIzaSyA_d_ll0YfGLTyscuMiHnr7Gql-dScFfYo",
  authDomain:        "relieftrack-16eb8.firebaseapp.com",
  databaseURL:       "https://relieftrack-16eb8-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId:         "relieftrack-16eb8",
  storageBucket:     "relieftrack-16eb8.firebasestorage.app",
  messagingSenderId: "400224040480",
  appId:             "1:400224040480:web:f441991038ac3c5129ee45",
  measurementId:     "G-GCVHFJ8BC1"
};

const hasFirebaseSdk = (typeof firebase !== 'undefined' && firebase && Array.isArray(firebase.apps));
if (hasFirebaseSdk && !firebase.apps.length) firebase.initializeApp(firebaseConfig);
const db   = (hasFirebaseSdk && typeof firebase.database === 'function') ? firebase.database() : null;
const auth = (hasFirebaseSdk && typeof firebase.auth === 'function') ? firebase.auth() : null;
const SERVER_TS = (hasFirebaseSdk && typeof firebase.database === 'function' && firebase.database.ServerValue) ? firebase.database.ServerValue.TIMESTAMP : { '.sv': 'timestamp' };

const STAFF_EMAIL_DOMAIN = 'relieftrack.local'; // usernames are mapped to username@this-domain (never emailed)
const ACCEPT_LEGACY_QR   = true;                // old QR codes ({"id":...}) keep working until you turn this off
const LEGACY_EVENT_ID    = 'evt_legacy_import';

// ── Small helpers ─────────────────────────────────────────────
function randBase36(n) {
  var a = new Uint8Array(n); crypto.getRandomValues(a);
  return Array.prototype.map.call(a, function (b) { return (b % 36).toString(36); }).join('');
}
function genId(prefix) { return prefix + '_' + Date.now() + '_' + randBase36(6); }
function now() { return new Date().toISOString(); }
function fail(code, msg) { var e = new Error(msg || code); e.code = 'relief/' + code; return e; }
function esc(s) {
  if (s === null || s === undefined) return '';
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function clean(s, max) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max || 200); }
function newToken() {
  var a = new Uint8Array(16); crypto.getRandomValues(a);
  return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
}
function normName(n) { return String(n || '').toLowerCase().replace(/\s+/g, ' ').trim(); }
/** Order- and punctuation-insensitive name used ONLY for account recovery ("Dela Cruz, Juan" = "Juan Dela Cruz"). */
function normNameLoose(n) { return String(n || '').toLowerCase().replace(/[^a-z0-9\u00f1\s]/g, ' ').split(/\s+/).filter(Boolean).sort().join(' '); }
/** 09XXXXXXXXX form of a Philippine mobile number ('+639…' and spaces/hyphens accepted). */
function normPhone(p) { var s = String(p || '').replace(/[\s-]/g, ''); return /^\+639\d{9}$/.test(s) ? '0' + s.slice(3) : s; }
/** +639XXXXXXXXX (E.164) form of a Philippine mobile number for OpenSMS dispatch. */
function normalizePHPhoneE164(p) {
  var s = String(p == null ? '' : p).replace(/[\s\-().]/g, '');
  if (/^\+639\d{9}$/.test(s)) return s;
  if (/^639\d{9}$/.test(s)) return '+' + s;
  if (/^09\d{9}$/.test(s)) return '+63' + s.slice(1);
  if (/^9\d{9}$/.test(s)) return '+63' + s;
  return '';
}
function sha256Hex(str) {
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(str)).then(function (buf) {
    return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  });
}
/** Recovery index key = SHA-256(name + registered mobile). The raw number is never stored in /lookup. */
function phoneKeyFor(name, phone) { return sha256Hex('ph1|' + normNameLoose(name) + '|' + normPhone(phone)); }
function isValidPHMobile(s) { return /^(09|\+639)\d{9}$/.test(String(s || '').replace(/[\s-]/g, '')); }

function snapToList(snap) { var out = []; snap.forEach(function (c) { out.push(c.val()); }); return out; }
function listen(ref, mapFn, cb, errCb) {
  var h = ref.on('value', function (s) { cb(mapFn(s)); }, function (e) { console.error(e); if (errCb) errCb(e); });
  return function () { ref.off('value', h); };
}

// ── Connection indicator ──────────────────────────────────────
function onConnectionChange(cb) { db.ref('.info/connected').on('value', function (s) { cb(s.val() === true); }); }

// ═════════════════════════════════════════════════════════════
//  STAFF AUTHENTICATION (Firebase Auth + /staff roles, with /admins fallback)
// ═════════════════════════════════════════════════════════════
var currentStaff = null; // { uid, name, username, role }
function normUser(u) { return String(u || '').trim().toLowerCase(); }
function staffEmail(u) { return normUser(u) + '@' + STAFF_EMAIL_DOMAIN; }
function staffName() { return currentStaff ? currentStaff.name : 'Staff'; }
function isAdminRole() { return !!currentStaff && (currentStaff.role === 'admin' || currentStaff.role === 'sysadmin'); }
function isSysadminRole() { return !!currentStaff && currentStaff.role === 'sysadmin'; }

function withDbTimeout(promise, ms) {
  if (typeof setTimeout !== 'function' || typeof clearTimeout !== 'function') return promise;
  return new Promise(function (resolve, reject) {
    var settled = false;
    var t = setTimeout(function () {
      if (settled) return;
      settled = true;
      reject(fail('network-error', 'Database request timed out. Check your connection and try again.'));
    }, ms || 12000);
    Promise.resolve(promise).then(function (v) {
      if (settled) return;
      settled = true; clearTimeout(t); resolve(v);
    }, function (e) {
      if (settled) return;
      settled = true; clearTimeout(t); reject(e);
    });
  });
}

function loadStaffProfile(user) {
  return withDbTimeout(db.ref('staff/' + user.uid).once('value').then(function (s) {
    if (!s.exists()) return null;
    var p = s.val();
    return { uid: user.uid, name: p.name, username: p.username, role: p.role };
  }), 12000);
}
function findStaffInDb(username, password) {
  if (!db) return Promise.reject(fail('network-request-failed', 'Firebase database is unavailable.'));
  var u = normUser(username);
  return sha256Hex(password).then(function (passHash) {
    // 1. Check /staff (approved staff accounts)
    return withDbTimeout(db.ref('staff').once('value'), 12000).then(function (sSnap) {
      var found = null;
      if (sSnap.exists()) {
        sSnap.forEach(function (child) {
          var s = child.val();
          if (s && normUser(s.username) === u) {
            // If account has no password stored yet (e.g. khryzlj, jebs1),
            // bind the password they enter on first login!
            if (!s.password && !s.passwordHash) {
              db.ref('staff/' + child.key).update({
                password: password,
                passwordHash: passHash
              }).catch(console.error);
              found = {
                uid: child.key,
                name: s.name || s.username,
                username: s.username,
                role: s.role || 'staff'
              };
              return true;
            }
            if (String(s.password) === String(password) || s.passwordHash === passHash) {
              found = {
                uid: child.key,
                name: s.name || s.username,
                username: s.username,
                role: s.role || 'staff'
              };
              return true;
            }
          }
        });
      }
      if (found) return found;

      // 2. Check /admins (legacy sysadmin/admin accounts)
      return db.ref('admins').once('value').then(function (snap) {
        if (!snap.exists()) return null;
        var admFound = null;
        snap.forEach(function (child) {
          var a = child.val();
          if (a && normUser(a.username) === u && (String(a.password) === String(password) || a.passwordHash === passHash)) {
            admFound = {
              uid: a.id || child.key,
              name: a.name || a.username,
              username: a.username,
              role: a.role || 'staff'
            };
            return true;
          }
        });
        return admFound;
      });
    });
  });
}
function cacheStaffOfflineSession(p) {
  if (!p || !p.username || !p.role) return;
  try { sessionStorage.setItem('relieftrack_staff_session', JSON.stringify(p)); } catch (e) {}
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('relieftrack_staff_offline_session', JSON.stringify({
        uid: p.uid, name: p.name, username: p.username, role: p.role, cachedAt: Date.now()
      }));
    }
  } catch (e) {}
}
function readStaffOfflineSession() {
  try {
    if (typeof localStorage === 'undefined') return null;
    var raw = JSON.parse(localStorage.getItem('relieftrack_staff_offline_session') || 'null');
    if (raw && raw.uid && raw.username && raw.role) return raw;
  } catch (e) {}
  return null;
}
function clearStaffOfflineSession() {
  try { sessionStorage.removeItem('relieftrack_staff_session'); } catch (e) {}
  try { if (typeof localStorage !== 'undefined') localStorage.removeItem('relieftrack_staff_offline_session'); } catch (e) {}
}

/** Resolves with the staff profile of the signed-in user, or null (signed out / not approved). */
function requireStaff() {
  return new Promise(function (resolve) {
    if (currentStaff) { resolve(currentStaff); return; }
    var saved = null;
    try { saved = JSON.parse(sessionStorage.getItem('relieftrack_staff_session')); } catch (e) {}
    if (saved && saved.username && saved.role) {
      currentStaff = saved;
      resolve(saved);
      return;
    }
    var isNavOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (!auth) {
      var offOnly = isNavOffline ? readStaffOfflineSession() : null;
      if (offOnly) { currentStaff = offOnly; resolve(offOnly); return; }
      resolve(null);
      return;
    }
    var un = auth.onAuthStateChanged(function (user) {
      un();
      if (!user) {
        if (isNavOffline) {
          var offSaved = readStaffOfflineSession();
          if (offSaved) { currentStaff = offSaved; resolve(offSaved); return; }
        } else {
          clearStaffOfflineSession();
        }
        resolve(null);
        return;
      }
      loadStaffProfile(user).then(function (p) {
        if (!p) { auth.signOut().then(function () { clearStaffOfflineSession(); resolve(null); }); return; }
        currentStaff = p;
        cacheStaffOfflineSession(p);
        resolve(p);
      }).catch(function (e) {
        console.error(e);
        var offlineFallback = (typeof window !== 'undefined' && window.ReliefTrackOffline && window.ReliefTrackOffline.isOffline()) || isNavOffline;
        if (offlineFallback) {
          var cached = readStaffOfflineSession();
          if (cached && cached.uid === user.uid) { currentStaff = cached; resolve(cached); return; }
        }
        resolve(null);
      });
    });
  });
}
function staffLogin(username, password) {
  var u = normUser(username);
  function tryDbStaff() {
    return findStaffInDb(u, password).then(function (adm) {
      if (adm) {
        currentStaff = adm;
        cacheStaffOfflineSession(adm);
        return adm;
      }
      throw fail('invalid-credential', 'Invalid username or password.');
    });
  }

  if (!auth) {
    return tryDbStaff();
  }

  var persistMode = (firebase.auth && firebase.auth.Auth && firebase.auth.Auth.Persistence && (firebase.auth.Auth.Persistence.LOCAL || firebase.auth.Auth.Persistence.SESSION)) || 'local';
  return auth.setPersistence(persistMode)
    .catch(function () {})
    .then(function () { return auth.signInWithEmailAndPassword(staffEmail(u), password); })
    .then(function (cred) {
      return loadStaffProfile(cred.user).then(function (p) {
        if (p) {
          currentStaff = p;
          cacheStaffOfflineSession(p);
          return p;
        }
        return db.ref('staffRequests/' + cred.user.uid).once('value').then(function (req) {
          return auth.signOut().then(function () { throw fail(req.exists() ? 'pending' : 'no-profile'); });
        });
      });
    })
    .catch(function (err) {
      if (err && (err.code === 'relief/pending' || err.code === 'relief/no-profile' || err.code === 'auth/wrong-password' || err.code === 'auth/invalid-credential')) {
        throw err;
      }
      return tryDbStaff().catch(function () {
        throw err;
      });
    });
}
function staffLogout() {
  clearStaffOfflineSession();
  currentStaff = null;
  return auth ? auth.signOut() : Promise.resolve();
}

/** Creates the Auth account and a REQUEST. No access is granted until a sysadmin approves it. */
function staffSignup(name, username, password, requestedRole) {
  var uname = normUser(username);
  if (!/^[a-z0-9._-]{3,30}$/.test(uname)) return Promise.reject(fail('bad-username'));
  function writeDbRequest(uid) {
    return db.ref('staffRequests/' + uid).set({
      name: clean(name, 80), username: uname,
      requestedRole: requestedRole === 'admin' ? 'admin' : 'staff', createdAt: SERVER_TS
    });
  }
  if (!auth) {
    return writeDbRequest(genId('req'));
  }
  return auth.createUserWithEmailAndPassword(staffEmail(uname), password).then(function (cred) {
    return writeDbRequest(cred.user.uid).catch(function (e) {
      return cred.user.delete().catch(function () {}).then(function () { throw e; });
    }).then(function () { return auth.signOut(); });
  });
}
function getStaffList() {
  return db.ref('staff').once('value').then(function (s) {
    var out = []; s.forEach(function (c) { var v = c.val(); v.uid = c.key; out.push(v); }); return out;
  });
}
function getStaffRequests() {
  return db.ref('staffRequests').once('value').then(function (s) {
    var out = []; s.forEach(function (c) { var v = c.val(); v.uid = c.key; out.push(v); }); return out;
  });
}
function approveStaffRequest(uid, role) {
  if (['staff', 'admin', 'sysadmin'].indexOf(role) === -1) return Promise.reject(fail('bad-role'));
  return db.ref('staffRequests/' + uid).once('value').then(function (s) {
    if (!s.exists()) throw fail('missing-request');
    var r = s.val(), up = {};
    var staffObj = {
      name: r.name, username: r.username, role: role, createdAt: SERVER_TS, approvedBy: staffName()
    };
    up['staff/' + uid] = staffObj;
    up['staffRequests/' + uid] = null;
    auditOps(up, 'CREATE_ACCOUNT', 'staff', uid, r.username + ' → ' + role);
    return db.ref().update(up);
  });
}
function rejectStaffRequest(uid) {
  var up = {}; up['staffRequests/' + uid] = null; auditOps(up, 'REJECT_ACCOUNT', 'staff', uid, uid);
  return db.ref().update(up);
}
function updateStaffRole(uid, role) {
  if (['staff', 'admin', 'sysadmin'].indexOf(role) === -1) return Promise.reject(fail('bad-role'));
  var up = {}; up['staff/' + uid + '/role'] = role; auditOps(up, 'CHANGE_ROLE', 'staff', uid, '→ ' + role);
  return db.ref().update(up);
}
function resetStaffPassword(uid, newPassword) {
  return sha256Hex(newPassword).then(function (hash) {
    var up = {};
    up['staff/' + uid + '/password'] = newPassword;
    up['staff/' + uid + '/passwordHash'] = hash;
    auditOps(up, 'RESET_PASSWORD', 'staff', uid, 'Password reset');
    return db.ref().update(up);
  });
}
function removeStaff(uid) {
  var up = {}; up['staff/' + uid] = null; auditOps(up, 'DELETE_ACCOUNT', 'staff', uid, uid);
  return db.ref().update(up);
}

// ═════════════════════════════════════════════════════════════
//  AUDIT (written in the SAME atomic update as the action itself)
// ═════════════════════════════════════════════════════════════
function auditOps(updates, action, entityType, entityId, label) {
  var id = genId('aud');
  updates['auditTrail/' + id] = {
    id: id, action: action, entityType: entityType, entityId: String(entityId || ''),
    label: clean(label, 200), performedBy: staffName(),
    uid: (auth && auth.currentUser) ? auth.currentUser.uid : '', role: currentStaff ? currentStaff.role : '',
    timestamp: SERVER_TS
  };
}
function getAuditTrail() {
  return db.ref('auditTrail').once('value').then(function (s) {
    return snapToList(s).sort(function (a, b) { return new Date(b.timestamp) - new Date(a.timestamp); });
  });
}

// ═════════════════════════════════════════════════════════════
//  PUBLIC RESIDENT PORTAL (no login; private data never readable)
// ═════════════════════════════════════════════════════════════
function portalProjection(r) {
  var tags = normalizeVulnerabilityTags(r && r.vulnerabilityTags, r && r.vulnerabilityStatus);
  var p = {
    residentId: clean(r && r.id, 60),
    name: clean(r.name, 120), address: clean(r.address, 200), purok: clean(r.purok, 80), sitio: clean(r.sitio, 80), contact: clean(r.contact, 30),
    familySize: r.familySize || 1, vulnerabilityStatus: tags.primary, vulnerabilityTags: tags.tagsStr,
    idType: clean(r.idType, 30), idVerified: !!r.idVerified, eligible: !!r.eligible,
    eligibilityReason: clean(r.eligibilityReason, 120), revoked: !!r.revoked,
    idPhotoStatus: r.idPhotoStatus || 'none',
    idPhotoRejectReason: clean(r.idPhotoRejectReason, 200)
  };
  var mems = cleanMembers(r && r.members);
  if (mems && mems.length) p.members = mems;
  if (r.lastClaimTitle) p.lastClaimTitle = clean(r.lastClaimTitle, 150);
  if (r.lastClaimAt) p.lastClaimAt = r.lastClaimAt;
  if (r.claims) p.claims = r.claims;
  return p;
}

var SEX_OPTIONS = ['Male', 'Female'];
var CIVIL_STATUS_OPTIONS = ['Single', 'Married', 'Widowed', 'Separated'];
var VULN_KEYS = ['indigent', 'pwd', 'senior', 'disaster'];
function normalizeVulnerabilityTags(tagsInput, fallbackSingle) {
  var raw = [];
  if (Array.isArray(tagsInput)) raw = tagsInput;
  else if (typeof tagsInput === 'string' && tagsInput.trim()) raw = tagsInput.split(',');
  else if (fallbackSingle && fallbackSingle !== 'none') raw = [fallbackSingle];
  var seen = {}, tags = [];
  raw.forEach(function (x) {
    var k = String(x || '').trim().toLowerCase();
    if (VULN_KEYS.indexOf(k) !== -1 && !seen[k]) { seen[k] = true; tags.push(k); }
  });
  if (!tags.length && fallbackSingle && VULN_KEYS.indexOf(String(fallbackSingle).trim().toLowerCase()) !== -1) {
    tags.push(String(fallbackSingle).trim().toLowerCase());
  }
  return {
    tags: tags.length ? tags : ['none'],
    tagsStr: tags.length ? tags.join(',') : 'none',
    primary: tags.length ? tags[0] : 'none'
  };
}
function residentTags(r) {
  return normalizeVulnerabilityTags(r && r.vulnerabilityTags, r && r.vulnerabilityStatus).tags;
}
function residentTagsString(r) {
  return normalizeVulnerabilityTags(r && r.vulnerabilityTags, r && r.vulnerabilityStatus).tagsStr;
}
function residentHasTag(r, tag) {
  return residentTags(r).indexOf(tag) !== -1;
}
function rationMultiplier(familySize, rationingMode) {
  if (rationingMode !== 'tiered') return 1;
  var sz = Math.max(1, parseInt(familySize, 10) || 1);
  if (sz >= 7) return 3;
  if (sz >= 4) return 2;
  return 1;
}
function arrFromObj(x) {
  if (Array.isArray(x)) return x;
  if (x && typeof x === 'object') return Object.keys(x).sort(function (a, b) { return Number(a) - Number(b); }).map(function (k) { return x[k]; });
  return [];
}
function cleanMembers(rawList) {
  if (rawList === undefined || rawList === null || rawList === '') return [];
  var list = arrFromObj(rawList);
  if (list.length > 29) return null;
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var m = list[i];
    if (!m || typeof m !== 'object') return null;
    var sp = splitResidentName({ firstName: m.firstName, middleName: m.middleName, lastName: m.lastName, suffix: m.suffix, name: m.name });
    var fullName = clean(m.name || [sp.firstName, sp.middleName, sp.lastName, sp.suffix].filter(Boolean).join(' '), 120);
    if (!fullName || fullName.length < 2) return null;
    var dob = cleanDateOfBirth(m.dateOfBirth);
    if (dob === null) return null;
    var sx = String(m.sexAtBirth || '').trim();
    if (sx && SEX_OPTIONS.indexOf(sx) === -1) return null;
    var cs = String(m.civilStatus || '').trim();
    if (cs && CIVIL_STATUS_OPTIONS.indexOf(cs) === -1) return null;
    var row = { name: fullName, dateOfBirth: dob, sexAtBirth: sx };
    if (sp.firstName) row.firstName = sp.firstName;
    if (sp.middleName) row.middleName = sp.middleName;
    if (sp.lastName) row.lastName = sp.lastName;
    if (sp.suffix) row.suffix = sp.suffix;
    if (cs) row.civilStatus = cs;
    var rel = clean(m.relationship, 30);
    if (rel) row.relationship = rel;
    out.push(row);
  }
  return out;
}
function hasKnownMemberAges(headDob, members) {
  if (cleanDateOfBirth(headDob)) return true;
  return arrFromObj(members).some(function (m) { return !!(m && cleanDateOfBirth(m.dateOfBirth)); });
}
function hasSeniorEligibleAge(headDob, members) {
  var hAge = computeAge(headDob);
  if (hAge !== null && hAge >= 60) return true;
  return arrFromObj(members).some(function (m) {
    var a = m ? computeAge(m.dateOfBirth) : null;
    return a !== null && a >= 60;
  });
}
var AGE_BRACKETS = [
  { key: '0-12', label: '0 - 12 (Children)' },
  { key: '13-17', label: '13 - 17 (Youth / Minors)' },
  { key: '18-29', label: '18 - 29 (Young Adults)' },
  { key: '30-44', label: '30 - 44 (Adults)' },
  { key: '45-59', label: '45 - 59 (Middle-Aged)' },
  { key: '60+', label: '60+ (Senior Citizens)' },
  { key: 'Unspecified', label: 'Unspecified (No Birthdate)' }
];

/** Strict YYYY-MM-DD birth date (1900 to today). '' is allowed = not set. Returns normalized string or null when invalid. */
function cleanDateOfBirth(v) {
  v = String(v == null ? '' : v).trim();
  if (!v) return '';
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return null;
  var y = +m[1], mo = +m[2], d = +m[3];
  var dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  if (y < 1900 || dt.getTime() > Date.now()) return null;
  return v;
}

/** Age in completed years relative to refDateStr (YYYY-MM-DD, defaults to local today). Returns integer or null. */
function computeAge(dobStr, refDateStr) {
  var dob = cleanDateOfBirth(dobStr);
  if (!dob) return null;
  var p = dob.split('-'), ref = cleanExpiry(refDateStr) || localDateStr(), r = ref.split('-');
  var age = (+r[0]) - (+p[0]);
  if ((+r[1]) < (+p[1]) || ((+r[1]) === (+p[1]) && (+r[2]) < (+p[2]))) age--;
  return age >= 0 ? age : null;
}

/** Demographic age bracket for Barangay Sta. Fe reports. */
function ageBracketOf(dobStr, refDateStr) {
  var age = computeAge(dobStr, refDateStr);
  if (age === null) return 'Unspecified';
  if (age <= 12) return '0-12';
  if (age <= 17) return '13-17';
  if (age <= 29) return '18-29';
  if (age <= 44) return '30-44';
  if (age <= 59) return '45-59';
  return '60+';
}

/** Returns { lastName, firstName, middleName, suffix } using stored fields or parsed legacy full name. */
function splitResidentName(r) {
  r = r || {};
  var fn = clean(r.firstName, 60), mn = clean(r.middleName, 60), ln = clean(r.lastName, 60), sfx = clean(r.suffix, 15);
  if (ln || fn) return { lastName: ln, firstName: fn, middleName: mn, suffix: sfx };
  var full = clean(r.name, 120);
  if (!full) return { lastName: '', firstName: '', middleName: '', suffix: '' };
  var parts = full.split(/\s+/);
  if (parts.length && /^(jr\.?|sr\.?|ii|iii|iv)$/i.test(parts[parts.length - 1])) {
    var rawSfx = parts.pop().toLowerCase();
    sfx = ({ jr: 'Jr.', 'jr.': 'Jr.', sr: 'Sr.', 'sr.': 'Sr.', ii: 'II', iii: 'III', iv: 'IV' })[rawSfx] || rawSfx;
  }
  if (parts.length === 1) return { lastName: clean(parts[0], 60), firstName: '', middleName: '', suffix: clean(sfx, 15) };
  if (parts.length === 2) return { lastName: clean(parts[1], 60), firstName: clean(parts[0], 60), middleName: '', suffix: clean(sfx, 15) };
  return { lastName: clean(parts[parts.length - 1], 60), firstName: clean(parts[0], 60), middleName: clean(parts.slice(1, -1).join(' '), 60), suffix: clean(sfx, 15) };
}

/**
 * Registers a household. Writes /residents, /portal and /lookup in ONE atomic update.
 * `pending` lets a retry re-use the same ids so a repeated submit cannot create a second record.
 */
function registerResident(data, pending) {
  var rid = pending && pending.rid ? pending.rid : genId('res');
  var token = pending && pending.token ? pending.token : newToken();
  if (data.purok && PUROK_OPTIONS.indexOf(data.purok) === -1) return Promise.reject(fail('bad-purok'));
  var rawSitio = clean(data.sitio, 80);
  var sitioNorm = '';
  if (data.sitio !== undefined || data.purok) {
    if (!data.purok) return Promise.reject(fail('bad-purok'));
    if (!rawSitio) return Promise.reject(fail('bad-sitio'));
    sitioNorm = canonicalSitio(data.purok, rawSitio);
    if (!sitioNorm) return Promise.reject(fail('bad-sitio'));
  }
  var dob = cleanDateOfBirth(data.dateOfBirth);
  if (dob === null) return Promise.reject(fail('bad-dob'));
  var sex = String(data.sexAtBirth || '').trim();
  if (sex && SEX_OPTIONS.indexOf(sex) === -1) return Promise.reject(fail('bad-sex'));
  var civilStatus = String(data.civilStatus || '').trim();
  if (civilStatus && CIVIL_STATUS_OPTIONS.indexOf(civilStatus) === -1) return Promise.reject(fail('bad-civil-status'));
  var fsize = Math.min(30, Math.max(1, parseInt(data.familySize, 10) || 1));
  var members = cleanMembers(data.members);
  if (members === null) return Promise.reject(fail('bad-member'));
  var vt = normalizeVulnerabilityTags(data.vulnerabilityTags, data.vulnerabilityStatus);
  if (vt.tags.indexOf('senior') !== -1 && hasKnownMemberAges(dob, members) && !hasSeniorEligibleAge(dob, members)) {
    return Promise.reject(fail('bad-senior-age', 'Senior Citizen category requires a household head or member aged 60 or above.'));
  }
  var split = splitResidentName({
    firstName: data.firstName, middleName: data.middleName, lastName: data.lastName, suffix: data.suffix, name: data.name
  });
  return phoneKeyFor(data.name, data.contact).then(function (lk) {
    // The same name + mobile number is already registered (a different submission): do not create a second record.
    return db.ref('lookup/' + lk).once('value').then(function (ex) {
      if (ex.exists() && ex.val() !== token) throw fail('already-registered', 'This name and mobile number are already registered.');
      return lk;
    }).catch(function (err) {
      // A brand-new lookup key may not exist in the local cache yet. Queue the
      // registration; synchronization performs the authoritative lookup conflict check.
      if (typeof window !== 'undefined' && window.ReliefTrackOffline && window.ReliefTrackOffline.isOffline() &&
          /No cached data is available/.test(String(err && err.message))) return lk;
      throw err;
    });
  }).then(function (lk) {
    var resName = clean(data.name, 120);
    var resAddr = clean(data.address, 200);
    var resContact = clean(data.contact, 30);
    var resident = {
      id: rid, name: resName, address: resAddr, contact: resContact,
      purok: data.purok || '', sitio: sitioNorm, familySize: fsize,
      vulnerabilityStatus: vt.primary, vulnerabilityTags: vt.tagsStr,
      householdHead: resName, firstName: clean(split.firstName, 60), middleName: clean(split.middleName, 60),
      lastName: clean(split.lastName, 60), suffix: clean(split.suffix, 15),
      dateOfBirth: dob, sexAtBirth: sex, civilStatus: civilStatus,
      idType: clean(data.idType, 30), idVerified: false,
      eligible: false, eligibilityReason: 'Pending admin approval', revoked: false,
      idPhotoStatus: data.idPhoto ? 'pending' : (data.idPhotoStatus || 'pending'),
      idPhotoRejectReason: '',
      qrToken: token, lookupKey: lk, registeredAt: SERVER_TS, updatedAt: SERVER_TS
    };
    if (members.length) resident.members = members;
    var landmarkVal = clean(data.landmark, 140);
    if (landmarkVal) resident.landmark = landmarkVal;
    if (data.idPhoto) {
      resident.idPhoto = data.idPhoto;
      resident.idPhotoSubmittedAt = SERVER_TS;
    }
    if (data.selfiePhoto) {
      resident.selfiePhoto = data.selfiePhoto;
      if (!resident.idPhotoSubmittedAt) resident.idPhotoSubmittedAt = SERVER_TS;
    }
    var portal = portalProjection(resident); portal.registeredAt = SERVER_TS;
    portal.idPhotoStatus = resident.idPhotoStatus;
    var up = {};
    up['residents/' + rid] = resident;
    up['portal/' + token] = portal;
    up['lookup/' + lk] = token;
    return db.ref().update(up).catch(function (err) {
      // A retry after a response was lost: the record may already exist. Treat that as success.
      return db.ref('portal/' + token).once('value').then(function (s) { if (!s.exists()) throw err; });
    }).then(function () { return { rid: rid, token: token }; });
  });
}
/**
 * Resident account recovery: full name + registered mobile number -> own portal token.
 * Returns null for ANY mismatch (never reveals whether a number or name exists) and exposes nothing but the caller's own record.
 */
function findPortalByPhone(name, phone) {
  if (!isValidPHMobile(phone) || !normNameLoose(name)) return Promise.resolve(null);
  return withDbTimeout(phoneKeyFor(name, phone).then(function (k) {
    return db.ref('lookup/' + k).once('value').then(function (s) {
      if (!s.exists()) return null;
      var token = s.val();
      return db.ref('portal/' + token).once('value').then(function (p) { return p.exists() ? { token: token, portal: p.val() } : null; });
    });
  }), 12000);
}
/**
 * One-time, idempotent migration (admin/sysadmin only — the /lookup rules allow only them to overwrite):
 * gives every already-registered household with a QR token and a valid mobile number a phone-based recovery key and
 * drops the old name+recovery-code key. Safe to run on every dashboard load. Returns {migrated, conflicts, noToken, noPhone}.
 */
function ensurePhoneLookups(residents) {
  var out = { migrated: 0, conflicts: 0, noToken: 0, noPhone: 0 };
  var todo = residents.filter(function (r) {
    if (!isValidPHMobile(r.contact)) { out.noPhone++; return false; }
    if (!r.qrToken) { out.noToken++; return false; }
    return true;
  });
  return Promise.all(todo.map(function (r) { return phoneKeyFor(r.name, r.contact).then(function (k) { return { r: r, k: k }; }); })).then(function (list) {
    var pending = list.filter(function (x) { return x.r.lookupKey !== x.k; });
    return Promise.all(pending.map(function (x) { return db.ref('lookup/' + x.k).once('value').then(function (s) { x.taken = s.exists() && s.val() !== x.r.qrToken; return x; }); }));
  }).then(function (pending) {
    var up = {}, seen = {};
    pending.forEach(function (x) {
      if (x.taken || seen[x.k]) { out.conflicts++; return; }     // another household already owns this name+number
      seen[x.k] = 1; out.migrated++;
      up['lookup/' + x.k] = x.r.qrToken; up['residents/' + x.r.id + '/lookupKey'] = x.k;
      if (x.r.lookupKey) up['lookup/' + x.r.lookupKey] = null;
    });
    return out.migrated ? db.ref().update(up).then(function () { return out; }) : out;
  });
}
function onPortalChange(token, cb, errCb) {
  return listen(db.ref('portal/' + token), function (s) { return s.exists() ? s.val() : null; }, cb, errCb);
}

/** Staff: (re)issue portal access for a household. The old QR stops working; the resident recovers the new one with name + mobile. */
function issuePortalAccess(r) {
  var token = newToken();
  var oldToken = r.qrToken;
  var claimsPromise = oldToken ? db.ref('portal/' + oldToken + '/claims').once('value').then(function (s) { return s.val(); }) : Promise.resolve(null);
  var lkPromise = isValidPHMobile(r.contact) ? phoneKeyFor(r.name, r.contact) : Promise.resolve(null);
  return Promise.all([lkPromise, claimsPromise]).then(function (results) {
    var lk = results[0], existingClaims = results[1];
    var up = {};
    if (oldToken) up['portal/' + oldToken] = null;
    if (r.lookupKey) up['lookup/' + r.lookupKey] = null;
    up['residents/' + r.id + '/qrToken'] = token;
    up['residents/' + r.id + '/lookupKey'] = lk;   // null (removed) when the household has no valid mobile on file
    up['residents/' + r.id + '/updatedAt'] = SERVER_TS;
    var p = portalProjection(r); p.registeredAt = r.registeredAt || SERVER_TS;
    if (existingClaims) p.claims = existingClaims;
    up['portal/' + token] = p;
    if (lk) up['lookup/' + lk] = token;
    auditOps(up, 'ISSUE_PORTAL', 'resident', r.id, r.name);
    return db.ref().update(up).then(function () { return { token: token, recoverable: !!lk }; });
  });
}

// ═════════════════════════════════════════════════════════════
//  RESIDENTS (staff)
// ═════════════════════════════════════════════════════════════
var PORTAL_MIRROR = ['residentId', 'name', 'address', 'contact', 'familySize', 'eligible', 'eligibilityReason', 'revoked', 'idVerified', 'idPhotoStatus', 'idPhotoRejectReason', 'idType', 'vulnerabilityStatus', 'vulnerabilityTags', 'members', 'purok', 'sitio'];
/** The ONLY purok choices in the whole system (registration, profiles, events, filters, reports). */
var PUROK_OPTIONS = ['Purok 1', 'Purok 2', 'Purok 3', 'Purok 4', 'Purok 5'];
/**
 * Official Purok-to-Sitio mapping for Barangay Sta. Fe, San Marcelino, Zambales.
 * Note: 'Oit' (Purok 1) and 'Ilong' (Purok 2-4) use the supplied project mapping
 * and require official Barangay confirmation prior to production lock.
 */
var SITIOS_BY_PUROK = {
  'Purok 1': ['Sitio Oit'],
  'Purok 2': ['Sitio Ilong'],
  'Purok 3': ['Sitio Ilong'],
  'Purok 4': ['Sitio Ilong'],
  'Purok 5': [
    'Sitio Kamanggaan',
    'Sitio Baliwet',
    'Sitio Bagang',
    'Sitio Kakilingan',
    'Sitio Unwas',
    'Sitio Payudpod',
    'Sitio Schoolsite'
  ]
};
function sitiosForPurok(purok) {
  return SITIOS_BY_PUROK[purok] ? SITIOS_BY_PUROK[purok].slice() : [];
}
function allSitioOptions() {
  var seen = {}, out = [];
  PUROK_OPTIONS.forEach(function (pk) {
    (SITIOS_BY_PUROK[pk] || []).forEach(function (st) {
      if (!seen[st]) { seen[st] = true; out.push(st); }
    });
  });
  return out;
}
function canonicalSitio(purok, sitio) {
  var p = String(purok || '').trim();
  var raw = String(sitio || '').trim().toLowerCase();
  var bare = raw.replace(/^sitio\s+/i, '').trim();
  if (!p || !bare || !SITIOS_BY_PUROK[p]) return '';
  var list = SITIOS_BY_PUROK[p];
  for (var i = 0; i < list.length; i++) {
    var base = list[i].replace(/^sitio\s+/i, '').toLowerCase();
    if (list[i].toLowerCase() === raw || base === bare) return list[i];
  }
  return '';
}
function isSitioInPurok(purok, sitio) {
  return !!canonicalSitio(purok, sitio);
}
function sitioOf(r) {
  var p = purokOf(r);
  if (!p || !SITIOS_BY_PUROK[p]) return '';
  var s = String((r && r.sitio) || '').trim();
  if (s) return canonicalSitio(p, s);
  var addr = String((r && r.address) || '');
  var list = SITIOS_BY_PUROK[p];
  for (var i = 0; i < list.length; i++) {
    var base = list[i].replace(/^sitio\s+/i, '');
    var re = new RegExp('\\b' + base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i');
    if (re.test(addr)) return list[i];
  }
  return '';
}
function locationReviewStatus(r) {
  var p = purokOf(r);
  var rawSitio = String((r && r.sitio) || '').trim();
  if (!p) {
    return { needsReview: true, reason: 'missing-purok', rawPurok: String((r && r.purok) || ''), rawSitio: rawSitio };
  }
  if (rawSitio && !canonicalSitio(p, rawSitio)) {
    return { needsReview: true, reason: 'invalid-sitio', rawPurok: p, rawSitio: rawSitio };
  }
  var st = sitioOf(r);
  if (!st) {
    return { needsReview: true, reason: 'missing-sitio', rawPurok: p, rawSitio: rawSitio };
  }
  return { needsReview: false, reason: '', purok: p, sitio: st };
}
/**
 * Which purok (1-5) a household belongs to: the stored purok if it is one of the valid options, else 'Purok N' found in the
 * address (older records), else '' (= no valid purok; shown as "needs update"). Outdated values are never returned.
 */
function purokOf(r) {
  var p = String((r && r.purok) || '').trim().replace(/\s+/g, ' '), m = /^purok\s*([1-5])$/i.exec(p);
  if (m) return 'Purok ' + m[1];
  var a = /\bpurok\s*([1-5])\b/i.exec(String((r && r.address) || ''));
  return a ? 'Purok ' + a[1] : '';
}
/**
 * Live population per purok from the resident records. Every registered record counts (records are removed when deleted;
 * there is no separate "inactive" status). Returns { rows:[{purok,residents,members}], total, totalMembers }.
 * Households whose purok is missing or not one of Purok 1-5 are counted under 'Unassigned' ("no valid purok") so totals still add up.
 */
function countByPurok(residents) {
  var map = {}, order = PUROK_OPTIONS.slice();
  PUROK_OPTIONS.forEach(function (p) { map[p] = { purok: p, residents: 0, members: 0 }; });
  var total = 0, totalMembers = 0;
  residents.forEach(function (r) {
    var p = purokOf(r) || 'Unassigned';
    if (!map[p]) map[p] = { purok: p, residents: 0, members: 0 };
    var m = parseInt(r.familySize, 10) || 1;
    map[p].residents++; map[p].members += m; total++; totalMembers += m;
  });
  if (map['Unassigned']) order.push('Unassigned');
  return { rows: order.map(function (p) { return map[p]; }), total: total, totalMembers: totalMembers };
}
function countBySitio(residents) {
  var groups = PUROK_OPTIONS.map(function (pk) {
    var sMap = {}, sList = sitiosForPurok(pk);
    sList.forEach(function (st) { sMap[st] = { purok: pk, sitio: st, residents: 0, members: 0 }; });
    return { purok: pk, sMap: sMap, sList: sList, unassigned: 0, unassignedMembers: 0 };
  });
  var gByPurok = {}; groups.forEach(function (g) { gByPurok[g.purok] = g; });
  var totalNoValid = 0, totalNoValidMembers = 0;
  residents.forEach(function (r) {
    var pk = purokOf(r), m = parseInt(r.familySize, 10) || 1;
    if (!pk || !gByPurok[pk]) { totalNoValid++; totalNoValidMembers += m; return; }
    var st = sitioOf(r);
    if (st && gByPurok[pk].sMap[st]) {
      gByPurok[pk].sMap[st].residents++;
      gByPurok[pk].sMap[st].members += m;
    } else {
      gByPurok[pk].unassigned++;
      gByPurok[pk].unassignedMembers += m;
      totalNoValid++;
      totalNoValidMembers += m;
    }
  });
  return {
    groups: groups.map(function (g) {
      return {
        purok: g.purok,
        sitios: g.sList.map(function (st) { return g.sMap[st]; }),
        unassigned: g.unassigned,
        unassignedMembers: g.unassignedMembers
      };
    }),
    unassignedTotal: totalNoValid,
    unassignedMembers: totalNoValidMembers
  };
}
/** 'all' or a comma list restricted to the valid puroks (outdated names are dropped). '' when nothing valid is selected. */
function cleanPurokTargets(v) {
  var list = (Array.isArray(v) ? v : String(v == null || v === '' ? 'all' : v).split(',')).map(function (x) { return String(x).trim(); }).filter(Boolean);
  if (!list.length || list.indexOf('all') !== -1) return 'all';
  var ok = PUROK_OPTIONS.filter(function (p) { return list.indexOf(p) !== -1; });
  return ok.length === PUROK_OPTIONS.length ? 'all' : ok.join(',');
}
/** 'all' or a comma list restricted to valid Sitios belonging to `targetPurok`. */
function cleanSitioTargets(v, targetPurok) {
  var allowedPuroks = (!targetPurok || targetPurok === 'all') ? PUROK_OPTIONS : String(targetPurok).split(',').map(function (x) { return x.trim(); }).filter(function (x) { return PUROK_OPTIONS.indexOf(x) !== -1; });
  if (!allowedPuroks.length) return '';
  var validSitios = [], seen = {};
  allowedPuroks.forEach(function (pk) {
    sitiosForPurok(pk).forEach(function (st) {
      if (!seen[st]) { seen[st] = true; validSitios.push(st); }
    });
  });
  var list = (Array.isArray(v) ? v : String(v == null || v === '' ? 'all' : v).split(',')).map(function (x) { return String(x).trim(); }).filter(Boolean);
  if (!list.length || list.indexOf('all') !== -1) return 'all';
  var ok = validSitios.filter(function (st) {
    var base = st.replace(/^sitio\s+/i, '').toLowerCase();
    return list.some(function (item) {
      var il = item.toLowerCase();
      return il === st.toLowerCase() || il.replace(/^sitio\s+/i, '').trim() === base;
    });
  });
  return ok.length === validSitios.length ? 'all' : ok.join(',');
}
/** Staff: move a household to another purok and sitio (updates the record and the resident's own portal copy). */
function updateResidentPurok(id, purok, sitio) {
  if (PUROK_OPTIONS.indexOf(purok) === -1) return Promise.reject(fail('bad-purok'));
  var trimmed = String(sitio == null ? '' : sitio).trim();
  if (!trimmed) return Promise.reject(fail('bad-sitio'));
  var nextSitio = canonicalSitio(purok, trimmed);
  if (!nextSitio) return Promise.reject(fail('bad-sitio'));
  return getResidentById(id).then(function (r) {
    if (!r) throw fail('missing-resident');
    var curSitio = r.sitio || '';
    if (r.purok === purok && curSitio === nextSitio) return { changed: false };
    var up = {};
    var patch = { purok: purok, sitio: nextSitio, updatedAt: SERVER_TS };
    addResidentUpdates(up, r, patch);
    var locLabel = purok + ' / ' + nextSitio;
    var oldLabel = (r.purok || '-') + (curSitio ? ' / ' + curSitio : '');
    auditOps(up, 'UPDATE', 'resident', id, r.name + ': location ' + oldLabel + ' -> ' + locLabel);
    return db.ref().update(up).then(function () { return { changed: true }; });
  });
}
/** Admin: update full resident profile (split names + synced full name, DOB/sex/civilStatus, contact + lookupKey, address/landmark, familySize/members, vulnerabilityTags) and sync to portal. */
function updateResidentProfile(id, f) {
  f = f || {};
  var dob = f.dateOfBirth !== undefined ? cleanDateOfBirth(f.dateOfBirth) : undefined;
  if (dob === null) return Promise.reject(fail('bad-dob'));
  var sex = f.sexAtBirth !== undefined ? String(f.sexAtBirth || '').trim() : undefined;
  if (sex && SEX_OPTIONS.indexOf(sex) === -1) return Promise.reject(fail('bad-sex'));
  var cs = f.civilStatus !== undefined ? String(f.civilStatus || '').trim() : undefined;
  if (cs && CIVIL_STATUS_OPTIONS.indexOf(cs) === -1) return Promise.reject(fail('bad-civil-status'));
  var members = f.members !== undefined ? cleanMembers(f.members) : undefined;
  if (members === null) return Promise.reject(fail('bad-member'));

  return getResidentById(id).then(function (r) {
    if (!r) throw fail('missing-resident');
    var hasNameEdit = f.lastName !== undefined || f.firstName !== undefined || f.middleName !== undefined || f.suffix !== undefined || f.name !== undefined;
    var sp = splitResidentName({
      firstName: f.firstName !== undefined ? f.firstName : r.firstName,
      middleName: f.middleName !== undefined ? f.middleName : r.middleName,
      lastName: f.lastName !== undefined ? f.lastName : r.lastName,
      suffix: f.suffix !== undefined ? f.suffix : r.suffix,
      name: f.name !== undefined ? f.name : r.name
    });
    var nextName = hasNameEdit
      ? (clean(f.name || [sp.firstName, sp.middleName, sp.lastName, sp.suffix].filter(Boolean).join(' '), 120) || r.name)
      : r.name;
    if (!nextName || nextName.length < 2) throw fail('bad-name');

    var nextContact = f.contact !== undefined ? clean(f.contact, 30).replace(/[\s-]/g, '') : (r.contact || '');
    if (f.contact !== undefined && nextContact && !isValidPHMobile(nextContact)) {
      throw fail('bad-contact', 'Enter a valid Philippine mobile number (09XXXXXXXXX or +639XXXXXXXXX).');
    }

    var nextDob = dob !== undefined ? dob : (r.dateOfBirth || '');
    var nextSex = sex !== undefined ? sex : (r.sexAtBirth || '');
    var nextCs = cs !== undefined ? cs : (r.civilStatus || '');
    var nextFsize = f.familySize !== undefined ? Math.min(30, Math.max(1, parseInt(f.familySize, 10) || 1)) : (r.familySize || 1);
    var nextMembers = members !== undefined ? members : cleanMembers(r.members);
    var hasVEdit = f.vulnerabilityTags !== undefined || f.vulnerabilityStatus !== undefined;
    var vt = hasVEdit
      ? normalizeVulnerabilityTags(f.vulnerabilityTags, f.vulnerabilityStatus)
      : normalizeVulnerabilityTags(r.vulnerabilityTags, r.vulnerabilityStatus);
    if (vt.tags.indexOf('senior') !== -1 && hasKnownMemberAges(nextDob, nextMembers) && !hasSeniorEligibleAge(nextDob, nextMembers)) {
      throw fail('bad-senior-age', 'Senior Citizen category requires a household head or member aged 60 or above.');
    }

    var fields = {
      firstName: sp.firstName,
      middleName: sp.middleName,
      lastName: sp.lastName,
      suffix: sp.suffix,
      name: nextName,
      householdHead: nextName,
      dateOfBirth: nextDob,
      sexAtBirth: nextSex,
      civilStatus: nextCs,
      familySize: nextFsize,
      vulnerabilityStatus: vt.primary,
      vulnerabilityTags: vt.tagsStr,
      updatedAt: SERVER_TS
    };
    if (f.members !== undefined) fields.members = nextMembers.length ? nextMembers : null;
    if (f.contact !== undefined) fields.contact = nextContact;
    if (f.address !== undefined) {
      var nextAddr = clean(f.address, 200);
      if (nextAddr.length < 5) throw fail('bad-address', 'Address must be at least 5 characters.');
      fields.address = nextAddr;
    }
    if (f.landmark !== undefined) fields.landmark = clean(f.landmark, 140) || null;

    var lookupUpdate = (r.qrToken && isValidPHMobile(nextContact))
      ? phoneKeyFor(nextName, nextContact).then(function (newLk) {
          if (newLk === r.lookupKey) return null;
          return db.ref('lookup/' + newLk).once('value').then(function (ex) {
            if (ex.exists() && ex.val() !== r.qrToken) {
              throw fail('already-registered', 'Another household already uses that name and mobile number.');
            }
            return newLk;
          });
        })
      : Promise.resolve(null);

    return lookupUpdate.then(function (newLk) {
      var up = {};
      if (newLk) {
        if (r.lookupKey) up['lookup/' + r.lookupKey] = null;
        up['lookup/' + newLk] = r.qrToken;
        fields.lookupKey = newLk;
      }
      addResidentUpdates(up, r, fields);
      var actName = (f && f._auditAction) || 'UPDATE_PROFILE';
      auditOps(up, actName, 'resident', id, nextName + ': profile updated');
      return db.ref().update(up).then(function () { return { updated: true, fields: fields }; });
    });
  });
}
function updateResidentDemographics(id, f) { return updateResidentProfile(id, Object.assign({}, f, { _auditAction: 'UPDATE_DEMOGRAPHICS' })); }
function addResidentUpdates(up, r, fields) {
  Object.keys(fields).forEach(function (k) {
    up['residents/' + r.id + '/' + k] = fields[k];
    if (r.qrToken && PORTAL_MIRROR.indexOf(k) !== -1) up['portal/' + r.qrToken + '/' + k] = fields[k];
  });
  if (r.qrToken && r.id) up['portal/' + r.qrToken + '/residentId'] = r.id;
}
function getResidents() { return db.ref('residents').once('value').then(snapToList); }
function onResidentsChange(cb, errCb) { return listen(db.ref('residents'), snapToList, cb, errCb); }
function getResidentById(id) { return db.ref('residents/' + id).once('value').then(function (s) { return s.exists() ? s.val() : null; }); }
function getResidentByToken(token) {
  if (typeof navigator !== 'undefined' && typeof window !== 'undefined' && window.ReliefTrackOffline && window.ReliefTrackOffline.isOffline()) {
    return getResidents().then(function (list) {
      return list.find(function (r) { return r && r.qrToken === token; }) || null;
    });
  }
  return db.ref('residents').orderByChild('qrToken').equalTo(token).limitToFirst(1).once('value').then(function (s) {
    var r = null; s.forEach(function (c) { r = c.val(); }); return r;
  });
}

/**
 * Encodes a canvas as a JPEG data URL bounded below maxChars (default 235,000,
 * safely under database.rules.json's 250,000-char idPhoto/selfiePhoto ceiling).
 */
function canvasToBoundedJpeg(canvas, initialQuality, maxChars) {
  var limit = maxChars || 235000;
  var q = (initialQuality !== undefined) ? initialQuality : 0.72;
  var dataUrl = canvas.toDataURL('image/jpeg', q);
  if (dataUrl.length <= limit) return dataUrl;
  var qualities = [0.6, 0.5, 0.4, 0.32];
  for (var i = 0; i < qualities.length; i++) {
    if (qualities[i] >= q) continue;
    dataUrl = canvas.toDataURL('image/jpeg', qualities[i]);
    if (dataUrl.length <= limit) return dataUrl;
  }
  var curCanvas = canvas;
  for (var step = 0; step < 3 && dataUrl.length > limit; step++) {
    var sw = Math.max(320, Math.round(curCanvas.width * 0.78));
    var sh = Math.max(200, Math.round(curCanvas.height * 0.78));
    var tmp = document.createElement('canvas');
    tmp.width = sw;
    tmp.height = sh;
    var tctx = tmp.getContext('2d');
    tctx.fillStyle = '#ffffff';
    tctx.fillRect(0, 0, sw, sh);
    tctx.drawImage(curCanvas, 0, 0, sw, sh);
    curCanvas = tmp;
    dataUrl = curCanvas.toDataURL('image/jpeg', 0.45);
  }
  return dataUrl;
}

/** Client-side image compression: keeps ID photos bounded under RTDB rules limit */
function compressImageFile(file, maxDim, quality) {
  return new Promise(function (resolve, reject) {
    if (!file) return reject(new Error('No file provided.'));
    if (!file.type || !file.type.match(/^image\//)) {
      return reject(new Error('Please select a valid image file (JPEG or PNG).'));
    }
    var reader = new FileReader();
    reader.onerror = function () { reject(new Error('Failed to read image file.')); };
    reader.onload = function (e) {
      var img = new Image();
      img.onerror = function () { reject(new Error('Failed to load image.')); };
      img.onload = function () {
        maxDim = maxDim || 800;
        quality = (quality !== undefined) ? quality : 0.65;
        var w = img.width, h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }
        var canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        var dataUrl = canvasToBoundedJpeg(canvas, quality, 235000);
        var kb = Math.round(dataUrl.length * 0.75 / 1024);
        resolve({ dataUrl: dataUrl, width: w, height: h, sizeKb: kb });
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

/** Resident submits/re-submits an ID photo (+ optional selfie) using their portal token without exposing /residents reads. */
function submitResidentIdPhoto(token, photoDataUrl, idType, selfieDataUrl, residentIdHint) {
  if (!token || !photoDataUrl) return Promise.reject(fail('bad-photo'));
  return db.ref('portal/' + token).once('value').then(function (pSnap) {
    var p = pSnap.exists() ? pSnap.val() : null;
    var ridPromise = residentIdHint
      ? Promise.resolve(residentIdHint)
      : ((p && p.residentId) ? Promise.resolve(p.residentId) : getResidentByToken(token).then(function (r) { return r ? r.id : ''; }).catch(function () { return ''; }));
    return ridPromise.then(function (rid) {
      if (!p && !rid) throw fail('missing-resident');
      var cleanType = idType ? clean(idType, 30) : ((p && p.idType) || 'Valid ID');
      var up = {};
      if (rid) {
        up['residents/' + rid + '/idPhoto'] = photoDataUrl;
        if (selfieDataUrl) up['residents/' + rid + '/selfiePhoto'] = selfieDataUrl;
        up['residents/' + rid + '/idPhotoStatus'] = 'pending';
        up['residents/' + rid + '/idPhotoSubmittedAt'] = SERVER_TS;
        up['residents/' + rid + '/idPhotoRejectReason'] = '';
        up['residents/' + rid + '/updatedAt'] = SERVER_TS;
        if (idType) up['residents/' + rid + '/idType'] = cleanType;
      }
      up['portal/' + token + '/idPhotoStatus'] = 'pending';
      up['portal/' + token + '/idPhotoRejectReason'] = '';
      if (idType) up['portal/' + token + '/idType'] = cleanType;

      var sub = {
        idType: cleanType,
        photo: photoDataUrl,
        submittedAt: SERVER_TS
      };
      if (selfieDataUrl) sub.selfiePhoto = selfieDataUrl;
      up['idSubmissions/' + token] = sub;
      return db.ref().update(up);
    });
  });
}

function isSmsGatewayConfigured() {
  return !!(typeof window !== 'undefined' && window.__rtSmsService && window.__rtSmsService.configured);
}
function checkSmsServiceStatus() {
  var fallback = { available: false, configured: false, provider: 'none', hasDeviceId: false, simSlot: null, hourlyLimit: 120, dailyCap: 500 };
  if (typeof fetch !== 'function' || typeof window === 'undefined' || !window.location || !/^https?:/.test(window.location.protocol || '')) {
    return Promise.resolve(fallback);
  }
  return fetch('/api/send-sms', { method: 'GET', cache: 'no-store' }).then(function (r) {
    if (!r.ok) { window.__rtSmsService = fallback; return fallback; }
    return r.json().then(function (j) {
      if (!j || typeof j.configured !== 'boolean') { window.__rtSmsService = fallback; return fallback; }
      var st = {
        available: true,
        configured: j.configured,
        provider: (j && j.provider) || 'opensms',
        hasDeviceId: !!(j && j.hasDeviceId),
        simSlot: (j && j.simSlot !== undefined) ? j.simSlot : null,
        hourlyLimit: (j && j.hourlyLimit) || 120,
        dailyCap: (j && j.dailyCap) || 500
      };
      window.__rtSmsService = st;
      return st;
    });
  }).catch(function () { window.__rtSmsService = fallback; return fallback; });
}
function onSmsNotificationsChange(cb, errCb) {
  var baseRef = db.ref('smsNotifications');
  var q = (typeof baseRef.limitToLast === 'function') ? baseRef.limitToLast(60) : baseRef;
  if (!q || typeof q.on !== 'function') q = baseRef;
  return listen(q, function (s) {
    return snapToList(s).sort(function (a, b) {
      var ta = new Date((a && a.timestamp) || 0).getTime() || 0;
      var tb = new Date((b && b.timestamp) || 0).getTime() || 0;
      return tb - ta;
    });
  }, cb, errCb);
}
function formatSmsBody(type, details) {
  var name = (details && details.name) ? clean(details.name, 80) : 'Residente';
  if (type === 'APPROVAL') {
    return 'Barangay Sta. Fe ReliefTrack: Magandang araw ' + name + '! Ang inyong rehistro ay APRUBADO na ng Barangay Admin. Handa na ang inyong Official QR Pass para sa ayuda.';
  }
  if (type === 'REJECTION') {
    var reason = (details && details.reason) ? clean(details.reason, 180) : 'Kailangan ng malinaw na dokumento';
    return 'Barangay Sta. Fe ReliefTrack: Paalala para kay ' + name + '. Hindi na-aprubahan ang inyong ID dahil sa: ' + reason + '. Mangyaring magsumite muli sa Find My QR o magsadya sa Barangay Hall.';
  }
  if (type === 'EVENT' && !(details && details.message)) {
    var evTitle = clean((details && details.title) || 'Relief Event', 100);
    var evWhen = clean((details && details.when) || '', 60);
    var evLoc = clean((details && details.location) || 'Barangay Sta. Fe', 80);
    return clean('Barangay Sta. Fe ReliefTrack: Paalala para sa "' + evTitle + '"' + (evWhen ? ' sa ' + evWhen : '') + ' sa ' + evLoc + '. Dalhin ang inyong Official QR Pass.', 480);
  }
  if (type === 'ANNOUNCEMENT' && !(details && details.message)) {
    var aTitle = clean((details && details.title) || 'Announcement', 100);
    var aBody = clean((details && details.body) || '', 340);
    return clean('Barangay Sta. Fe: ' + aTitle + (aBody ? ' - ' + aBody : ''), 480);
  }
  return clean((details && details.message) || 'Barangay Sta. Fe ReliefTrack Notification', 480);
}
function triggerSmsNotification(phone, type, details) {
  var smsId = genId('sms');
  var e164 = normalizePHPhoneE164(phone);
  var recipient = e164 || clean(phone, 30);
  var msg = formatSmsBody(type, details);
  var canRemoteSend = !!(
    e164 &&
    typeof fetch === 'function' &&
    typeof window !== 'undefined' &&
    window.location &&
    /^https?:/.test(window.location.protocol || '') &&
    auth && auth.currentUser && typeof auth.currentUser.getIdToken === 'function'
  );
  var record = {
    id: smsId,
    recipient: recipient,
    type: clean(type || 'CUSTOM', 30),
    message: msg,
    provider: canRemoteSend ? 'opensms' : 'simulated',
    status: canRemoteSend ? 'sending' : 'sent_simulated',
    timestamp: SERVER_TS
  };
  if (details && details.residentId) record.residentId = clean(details.residentId, 60);
  if (details && details.name) record.residentName = clean(details.name, 120);
  if (details && details.eventId) record.eventId = clean(details.eventId, 60);

  var writeInit;
  try {
    writeInit = db.ref('smsNotifications/' + smsId).set(record).catch(function () {});
  } catch (e) {
    writeInit = Promise.resolve();
  }

  if (!canRemoteSend) {
    return writeInit.then(function () {
      return { smsId: smsId, status: record.status, provider: record.provider, to: recipient };
    });
  }

  return writeInit.then(function () {
    return auth.currentUser.getIdToken();
  }).then(function (idToken) {
    if (!idToken) throw fail('unauthenticated', 'Sign in with Firebase Auth as admin to send SMS.');
    var bodyPayload = {
      to: e164,
      message: msg,
      type: record.type,
      residentId: record.residentId || '',
      residentName: record.residentName || ''
    };
    if (details && details.deviceId) bodyPayload.deviceId = clean(details.deviceId, 100);
    if (details && details.simSlot !== undefined && details.simSlot !== null && details.simSlot !== '') {
      bodyPayload.simSlot = details.simSlot;
    }
    return fetch('/api/send-sms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + idToken },
      body: JSON.stringify(bodyPayload)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        return { ok: r.ok, httpStatus: r.status, data: data || {} };
      });
    });
  }).then(function (resp) {
    var d = resp.data || {};
    var nextStatus = (resp.ok && d.sent) ? 'queued_opensms' : (d.status === 'not_configured' ? 'not_configured' : 'failed');
    var patch = { status: nextStatus, provider: 'opensms', updatedAt: SERVER_TS };
    if (d.providerMessageId) patch.providerMessageId = clean(d.providerMessageId, 100);
    if (d.providerStatus) patch.providerStatus = clean(d.providerStatus, 40);
    if ((!resp.ok || !d.sent) && d.error) patch.error = clean(d.error, 200);
    if (nextStatus === 'queued_opensms') {
      window.__rtSmsService = Object.assign({}, window.__rtSmsService || {}, { configured: true, provider: 'opensms' });
    }
    try {
      return db.ref('smsNotifications/' + smsId).update(patch).catch(function () {}).then(function () {
        return { smsId: smsId, status: nextStatus, provider: 'opensms', providerMessageId: patch.providerMessageId || '', providerStatus: patch.providerStatus || '', error: patch.error || '', to: recipient };
      });
    } catch (e) {
      return { smsId: smsId, status: nextStatus, error: patch.error || '', to: recipient };
    }
  }).catch(function (err) {
    var errMsg = clean((err && err.message) || 'SMS dispatch failed.', 200);
    try {
      return db.ref('smsNotifications/' + smsId).update({ status: 'failed', provider: 'opensms', error: errMsg, updatedAt: SERVER_TS }).catch(function () {}).then(function () {
        return { smsId: smsId, status: 'failed', provider: 'opensms', error: errMsg, to: recipient };
      });
    } catch (e) {
      return { smsId: smsId, status: 'failed', provider: 'opensms', error: errMsg, to: recipient };
    }
  });
}

function mapOpenSmsStatus(providerStatus) {
  var st = String(providerStatus || '').toLowerCase().trim();
  if (st === 'sent' || st === 'delivered') return 'sent_opensms';
  if (st === 'processing' || st === 'claimed') return 'processing_opensms';
  if (st === 'failed' || st === 'error') return 'failed';
  return 'queued_opensms';
}

function refreshOpenSmsStatus(smsId, providerMessageId) {
  if (!smsId || !providerMessageId) return Promise.reject(fail('invalid-argument', 'Missing SMS message reference.'));
  if (typeof fetch !== 'function' || typeof window === 'undefined' || !window.location || !/^https?:/.test(window.location.protocol || '') || !auth || !auth.currentUser || typeof auth.currentUser.getIdToken !== 'function') {
    return Promise.resolve({ smsId: smsId, providerMessageId: providerMessageId, status: 'queued_opensms', providerStatus: 'pending', skipped: true });
  }
  return auth.currentUser.getIdToken().then(function (idToken) {
    if (!idToken) throw fail('unauthenticated', 'Sign in with Firebase Auth as admin to refresh SMS status.');
    return fetch('/api/send-sms?messageId=' + encodeURIComponent(providerMessageId), {
      method: 'GET',
      headers: { 'Authorization': 'Bearer ' + idToken }
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, data: d || {} }; });
    });
  }).then(function (resp) {
    var d = resp.data || {};
    if (!resp.ok) {
      var errTxt = clean(d.error || 'Could not query OpenSMS status.', 200);
      return { smsId: smsId, providerMessageId: providerMessageId, status: 'queued_opensms', error: errTxt, ok: false };
    }
    if (d.status === 'not_configured') {
      return { smsId: smsId, providerMessageId: providerMessageId, status: 'not_configured', configured: false, ok: true };
    }
    var pStatus = clean(d.providerStatus || 'pending', 40).toLowerCase();
    var nextStatus = mapOpenSmsStatus(pStatus);
    var patch = { status: nextStatus, providerStatus: pStatus, updatedAt: SERVER_TS };
    if (nextStatus === 'failed' && d.error) patch.error = clean(d.error, 200);
    else if (nextStatus !== 'failed') patch.error = '';
    return db.ref('smsNotifications/' + smsId).update(patch).catch(function () {}).then(function () {
      return { smsId: smsId, providerMessageId: providerMessageId, providerStatus: pStatus, status: nextStatus, error: patch.error || '', ok: true };
    });
  });
}

function getSmsBlastRecipients(residents, opts) {
  opts = opts || {};
  var statusMode = opts.status || 'eligible';
  var purokFilter = opts.purok || 'all';
  var sitioFilter = opts.sitio || 'all';
  var groupFilter = opts.group || 'all';
  var purokList = purokFilter === 'all' ? [] : String(purokFilter).split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  var sitioList = sitioFilter === 'all' ? [] : String(sitioFilter).split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  var groupList = groupFilter === 'all' ? [] : String(groupFilter).split(',').map(function (s) { return s.trim(); }).filter(Boolean);

  var seenPhones = {}, recipients = [];
  var matchedHouseholds = 0, skippedNoPhone = 0, skippedDuplicate = 0;

  (residents || []).forEach(function (r) {
    if (!r || r.revoked) return;
    if (statusMode === 'eligible' && !r.eligible) return;
    if (statusMode === 'pending' && r.eligible) return;

    var pk = purokOf(r);
    if (purokList.length && purokList.indexOf('all') === -1 && purokList.indexOf(pk) === -1) return;

    var st = sitioOf(r);
    if (sitioList.length && sitioList.indexOf('all') === -1) {
      var stOk = sitioList.some(function (targetSt) {
        return st && (st.toLowerCase() === targetSt.toLowerCase() || (pk && canonicalSitio(pk, targetSt) === st));
      });
      if (!stOk) return;
    }

    if (groupList.length && groupList.indexOf('all') === -1) {
      var tags = residentTags(r);
      var grpOk = tags.some(function (t) { return groupList.indexOf(t) !== -1; });
      if (!grpOk) return;
    }

    matchedHouseholds++;
    var e164 = normalizePHPhoneE164(r.contact);
    if (!e164) { skippedNoPhone++; return; }
    if (seenPhones[e164]) { skippedDuplicate++; return; }
    seenPhones[e164] = true;
    recipients.push({
      id: r.id,
      name: r.name || 'Residente',
      contact: e164,
      purok: pk || r.purok || '',
      sitio: st || r.sitio || ''
    });
  });

  return {
    recipients: recipients,
    matchedHouseholds: matchedHouseholds,
    skippedNoPhone: skippedNoPhone,
    skippedDuplicate: skippedDuplicate
  };
}

function approveResident(id) {
  return Promise.all([getResidentById(id), getEligibilityCriteria()]).then(function (a) {
    var r = a[0], c = a[1];
    if (!r) throw fail('missing-resident');
    if (c.requireIdVerification && !r.idVerified) throw fail('id-required');
    var up = {};
    addResidentUpdates(up, r, {
      eligible: true,
      eligibilityReason: 'Approved by ' + staffName(),
      approvedBy: staffName(),
      approvedAt: now(),
      revoked: false,
      idVerified: true,
      idPhotoStatus: 'verified',
      updatedAt: SERVER_TS
    });
    auditOps(up, 'APPROVE', 'resident', id, r.name);
    return db.ref().update(up).then(function () {
      triggerSmsNotification(r.contact, 'APPROVAL', { name: r.name, purok: r.purok, residentId: id });
      return { approved: true };
    });
  });
}
function revokeResident(id) {
  return getResidentById(id).then(function (r) {
    if (!r) throw fail('missing-resident');
    var up = {};
    addResidentUpdates(up, r, { eligible: false, eligibilityReason: 'Revoked by ' + staffName(), approvedBy: null, approvedAt: null, revoked: true, revokedBy: staffName(), revokedAt: now(), updatedAt: SERVER_TS });
    auditOps(up, 'REVOKE', 'resident', id, r.name);
    return db.ref().update(up);
  });
}
function markIdVerified(id) {
  return getResidentById(id).then(function (r) {
    if (!r) throw fail('missing-resident');
    var up = {};
    addResidentUpdates(up, r, {
      idVerified: true,
      idPhotoStatus: 'verified',
      idPhotoRejectReason: '',
      idVerifiedBy: staffName(),
      idVerifiedAt: now(),
      updatedAt: SERVER_TS
    });
    auditOps(up, 'VERIFY_ID', 'resident', id, r.name + ' (' + (r.idType || 'ID') + ')');
    return db.ref().update(up);
  });
}
function rejectIdPhoto(id, reason) {
  return getResidentById(id).then(function (r) {
    if (!r) throw fail('missing-resident');
    var reasonClean = clean(reason, 200) || 'Litrato ay malabo o hindi mabasa';
    var up = {};
    addResidentUpdates(up, r, {
      eligible: false,
      idVerified: false,
      idPhotoStatus: 'rejected',
      idPhotoRejectReason: reasonClean,
      updatedAt: SERVER_TS
    });
    auditOps(up, 'REJECT_ID_PHOTO', 'resident', id, r.name + ': ' + reason);
    return db.ref().update(up).then(function () {
      triggerSmsNotification(r.contact, 'REJECTION', { name: r.name, reason: reasonClean, residentId: id });
      return { rejected: true };
    });
  });
}
function rejectResident(id, reason) {
  return getResidentById(id).then(function (r) {
    if (!r) throw fail('missing-resident');
    var reasonClean = clean(reason, 200) || 'Hindi pumasa sa pagsusuri ng dokumento';
    var up = {};
    addResidentUpdates(up, r, {
      eligible: false,
      eligibilityReason: 'Rejected: ' + reasonClean,
      idPhotoStatus: 'rejected',
      idPhotoRejectReason: reasonClean,
      updatedAt: SERVER_TS
    });
    auditOps(up, 'REJECT_RESIDENT', 'resident', id, r.name + ': ' + reasonClean);
    return db.ref().update(up).then(function () {
      triggerSmsNotification(r.contact, 'REJECTION', { name: r.name, reason: reasonClean, residentId: id });
      return { rejected: true };
    });
  });
}
/** True when a household is waiting for approval (not approved, not revoked, ID photo not rejected). */
function isPendingApproval(r) { return !r.eligible && !r.revoked && r.idPhotoStatus !== 'rejected'; }
/** Approves matching PENDING residents only (never re-processes approved, revoked or rejected ones). Respects "require ID verification". Returns {approved, skipped}. */
function bulkApprove(filterFn) {
  return Promise.all([getResidents(), getEligibilityCriteria()]).then(function (a) {
    var c = a[1], targets = a[0].filter(function (r) { return isPendingApproval(r) && filterFn(r); });
    var ok = [], skipped = 0;
    targets.forEach(function (r) { if (c.requireIdVerification && !r.idVerified) skipped++; else ok.push(r); });
    var chunks = []; for (var i = 0; i < ok.length; i += 80) chunks.push(ok.slice(i, i + 80));
    var p = Promise.resolve();
    chunks.forEach(function (ch, idx) {
      p = p.then(function () {
        var up = {};
        ch.forEach(function (r) {
          addResidentUpdates(up, r, { eligible: true, eligibilityReason: 'Approved (Approve All) by ' + staffName(), approvedBy: staffName(), approvedAt: now(), revoked: false, updatedAt: SERVER_TS });
        });
        auditOps(up, 'BULK_APPROVE', 'resident', 'bulk', ch.length + ' residents (batch ' + (idx + 1) + ')');
        return db.ref().update(up);
      });
    });
    return p.then(function () { return { approved: ok.length, skipped: skipped, approvedResidents: ok }; });
  });
}
function deleteResident(id) {
  return Promise.all([getResidentById(id), getEvents()]).then(function (a) {
    var r = a[0], events = a[1];
    if (!r) return;
    return Promise.all(events.map(function (e) { return db.ref('claims/' + e.id + '/' + id).once('value'); })).then(function (snaps) {
      if (snaps.some(function (s) { return s.exists(); })) throw fail('has-claims');
      var up = {};
      up['residents/' + id] = null;
      if (r.qrToken) up['portal/' + r.qrToken] = null;
      if (r.lookupKey) up['lookup/' + r.lookupKey] = null;
      auditOps(up, 'DELETE', 'resident', id, r.name);
      return db.ref().update(up);
    });
  });
}

// ── Eligibility criteria ──────────────────────────────────────
function getEligibilityCriteria() {
  return db.ref('eligibilityCriteria').once('value').then(function (s) {
    return s.exists() ? s.val() : { includeIndigent: true, includePWD: true, includeSenior: true, includeDisaster: true, requireIdVerification: false, minFamilySize: 0, notes: '' };
  });
}
function saveEligibilityCriteria(c) {
  var up = {};
  up['eligibilityCriteria'] = {
    includeIndigent: !!c.includeIndigent, includePWD: !!c.includePWD, includeSenior: !!c.includeSenior, includeDisaster: !!c.includeDisaster,
    requireIdVerification: !!c.requireIdVerification, minFamilySize: Math.max(0, Math.min(30, parseInt(c.minFamilySize) || 0)), notes: clean(c.notes, 500)
  };
  auditOps(up, 'UPDATE', 'criteria', 'eligibility', 'Eligibility criteria updated');
  return db.ref().update(up);
}
/** Re-evaluates residents that were never manually approved or revoked. Returns how many changed. */
function recomputeEligibility() {
  return Promise.all([getResidents(), getEligibilityCriteria()]).then(function (a) {
    var c = a[1], changed = 0, up = {};
    a[0].forEach(function (r) {
      if (r.approvedBy || r.revoked) return; // manual decisions are never overridden
      var ok = false, reason = 'Pending admin approval', tags = residentTags(r);
      var seniorOk = !hasKnownMemberAges(r.dateOfBirth, r.members) || hasSeniorEligibleAge(r.dateOfBirth, r.members);
      if (tags.indexOf('indigent') !== -1 && c.includeIndigent) { ok = true; reason = 'Auto: Indigent / 4Ps'; }
      else if (tags.indexOf('pwd') !== -1 && c.includePWD) { ok = true; reason = 'Auto: PWD'; }
      else if (tags.indexOf('senior') !== -1 && c.includeSenior && seniorOk) { ok = true; reason = 'Auto: Senior Citizen'; }
      else if (tags.indexOf('disaster') !== -1 && c.includeDisaster) { ok = true; reason = 'Auto: Disaster-affected'; }
      if (!ok && c.minFamilySize > 0 && (r.familySize || 1) >= c.minFamilySize) { ok = true; reason = 'Auto: Family size ' + r.familySize; }
      if (ok && c.requireIdVerification && !r.idVerified) { ok = false; reason = 'ID not yet verified'; }
      if (ok !== !!r.eligible || reason !== r.eligibilityReason) {
        changed++; addResidentUpdates(up, r, { eligible: ok, eligibilityReason: reason, updatedAt: SERVER_TS });
      }
    });
    if (!changed) return 0;
    auditOps(up, 'UPDATE', 'criteria', 'recompute', 'Auto-recompute changed ' + changed + ' residents');
    return db.ref().update(up).then(function () { return changed; });
  });
}

// ═════════════════════════════════════════════════════════════
//  INVENTORY (transactions + ledger)
// ═════════════════════════════════════════════════════════════
function getInventory() { return db.ref('inventory').once('value').then(snapToList); }
function onInventoryChange(cb, errCb) {
  return listen(db.ref('inventory'), function (s) { return snapToList(s).sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); }); }, cb, errCb);
}
function movementOps(up, itemId, itemName, type, qty, ref) {
  var id = genId('mov');
  up['stockMovements/' + id] = { id: id, itemId: itemId, itemName: clean(itemName, 80), type: type, qty: qty, ref: clean(ref, 120), by: staffName(), uid: auth && auth.currentUser ? auth.currentUser.uid : '', at: SERVER_TS };
}
/** Items expiring within this many days are "Expiring Soon". */
var EXPIRY_SOON_DAYS = 30;
/** Strict YYYY-MM-DD (a real calendar date). '' is allowed = no expiry. Returns the normalised string or null when invalid. */
function cleanExpiry(v) {
  v = String(v == null ? '' : v).trim(); if (!v) return '';
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v); if (!m) return null;
  var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] && +m[1] >= 2000 && +m[1] <= 2100 ? v : null;
}
function localDateStr(d) { d = d || new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
/** Expired / Expiring Soon / Good (or 'none' when no date is set). todayStr is YYYY-MM-DD (defaults to the local date). */
function expiryStatusOf(item, todayStr) {
  var e = cleanExpiry(item && item.expirationDate); if (!e) return { status: 'none', days: null };
  var t = todayStr || localDateStr(), a = e.split('-'), b = t.split('-');
  var days = Math.round((Date.UTC(+a[0], +a[1] - 1, +a[2]) - Date.UTC(+b[0], +b[1] - 1, +b[2])) / 86400000);
  return { status: days < 0 ? 'expired' : (days <= EXPIRY_SOON_DAYS ? 'expiring' : 'good'), days: days };
}
function addInventoryItem(name, category, qty, unit, expirationDate) {
  name = clean(name, 80); qty = parseInt(qty, 10);
  if (!name) return Promise.reject(fail('bad-name'));
  if (!(qty >= 1 && qty <= 1000000)) return Promise.reject(fail('bad-qty'));
  var exp = cleanExpiry(expirationDate); if (exp === null) return Promise.reject(fail('bad-date'));
  var id = genId('inv'), up = {};
  var itemData = { id: id, name: name, category: category, totalQty: qty, remainingQty: qty, unit: unit, addedAt: now(), updatedAt: now() };
  if (exp) itemData.expirationDate = exp;
  up['inventory/' + id] = itemData;
  movementOps(up, id, name, 'in', qty, 'Initial stock');
  auditOps(up, 'ADD_INVENTORY', 'inventory', id, name + ' ×' + qty + ' ' + unit + (exp ? ' Exp:' + exp : ''));
  return db.ref().update(up);
}
function restockInventory(itemId, qty, newExpirationDate) {
  qty = parseInt(qty, 10);
  if (!(qty >= 1 && qty <= 1000000)) return Promise.reject(fail('bad-qty'));
  var exp = cleanExpiry(newExpirationDate); if (exp === null) return Promise.reject(fail('bad-date'));
  var name = '';
  return db.ref('inventory/' + itemId).transaction(function (cur) {
    if (cur === null) return cur;
    cur.totalQty = (cur.totalQty || 0) + qty; cur.remainingQty = (cur.remainingQty || 0) + qty;
    if (exp) cur.expirationDate = exp;               // optional: the restocked stock's (new) expiry
    delete cur.batchNo;                              // Batch/Lot numbers are not used any more
    cur.updatedAt = now(); name = cur.name; return cur;
  }, undefined, false).then(function (res) {
    if (!res.committed || !res.snapshot.exists()) throw fail('missing-item');
    var up = {}; movementOps(up, itemId, name, 'in', qty, 'Restock' + (exp ? ' (Exp: ' + exp + ')' : ''));
    auditOps(up, 'RESTOCK', 'inventory', itemId, name + ' +' + qty + (exp ? ' Exp:' + exp : ''));
    return db.ref().update(up);
  });
}
function cleanEventItems(raw) {
  if (!raw || typeof raw !== 'object') return {};
  var out = {};
  Object.keys(raw).forEach(function (k) {
    var it = raw[k];
    if (!it || typeof it !== 'object') return;
    var q = parseInt(it.qty, 10);
    var name = clean(it.name, 80);
    var unit = clean(it.unit, 20);
    if (name && unit && q >= 1 && q <= 100000) out[k] = { name: name, unit: unit, qty: q };
  });
  return out;
}
/** Edit an event's public details, targeting, rationing mode, and items. Returns { id, changed:[fields] }. Targets are stored as 'all' or a comma list. */
function updateEvent(id, f) {
  return db.ref('events/' + id).once('value').then(function (s) {
    if (!s.exists()) throw fail('missing-event');
    var e = s.val(), tg = Array.isArray(f.targetGroup) ? f.targetGroup.join(',') : String(f.targetGroup || 'all'), tp = cleanPurokTargets(f.targetPurok);
    if (!tp) throw fail('bad-event');
    var hasTsArg = f.targetSitio !== undefined;
    var ts = hasTsArg ? cleanSitioTargets(f.targetSitio, tp) : 'all';
    if (hasTsArg && !ts) throw fail('bad-event');
    var next = { title: clean(f.title, 120), description: clean(f.description, 1000), eventDate: f.eventDate, eventTime: f.eventTime || '',
      location: clean(f.location, 150) || 'Barangay Sta. Fe', targetGroup: clean(tg, 250) || 'all', targetPurok: clean(tp, 250) || 'all' };
    if (hasTsArg || (e.targetSitio != null && e.targetSitio !== 'all')) next.targetSitio = clean(ts, 250) || 'all';
    if (f.rationingMode !== undefined) {
      next.rationingMode = (f.rationingMode === 'tiered') ? 'tiered' : 'fixed';
    } else if (e.rationingMode) {
      next.rationingMode = e.rationingMode;
    }
    if (!next.title || !/^\d{4}-\d{2}-\d{2}$/.test(next.eventDate || '') || (next.eventTime && !/^\d{2}:\d{2}$/.test(next.eventTime))) throw fail('bad-event');

    var up = {}, changed = [];
    if (f.items !== undefined && e.category === 'distribution') {
      var nextItems = cleanEventItems(f.items);
      if (!Object.keys(nextItems).length) throw fail('no-items');
      var prevItemsJson = JSON.stringify(cleanEventItems(e.items || {}));
      if (prevItemsJson !== JSON.stringify(nextItems)) {
        changed.push('items');
        up['events/' + id + '/items'] = nextItems;
      }
    }
    Object.keys(next).forEach(function (k) {
      var defVal = (k === 'targetGroup' || k === 'targetPurok' || k === 'targetSitio') ? 'all' : (k === 'rationingMode' ? 'fixed' : '');
      if (String(e[k] == null ? defVal : e[k]) !== String(next[k])) { changed.push(k); up['events/' + id + '/' + k] = next[k]; }
    });
    if (!changed.length) return { id: id, changed: [] };
    up['events/' + id + '/updatedAt'] = SERVER_TS;
    auditOps(up, 'UPDATE_EVENT', 'event', id, next.title + ' (' + changed.join(', ') + ')');
    return db.ref().update(up).then(function () { return { id: id, changed: changed }; });
  });
}
/** Admin: edit an item's details (name, category, unit, expiration date). Stock quantities change only through restock / distribution. */
var INV_CATEGORIES = ['food', 'non-food', 'medicine', 'clothing', 'other'];
function updateInventoryItem(id, f) {
  var name = clean(f.name, 80), exp = cleanExpiry(f.expirationDate), unit = clean(f.unit, 20);
  if (!name) return Promise.reject(fail('bad-name'));
  if (exp === null) return Promise.reject(fail('bad-date'));
  if (INV_CATEGORIES.indexOf(f.category) === -1 || !unit) return Promise.reject(fail('bad-event'));
  return db.ref('inventory/' + id).once('value').then(function (s) {
    if (!s.exists()) throw fail('missing-item');
    var cur = s.val(), up = {}, changed = [];
    if (cur.name !== name) { changed.push('name'); up['inventory/' + id + '/name'] = name; }
    if (cur.category !== f.category) { changed.push('category'); up['inventory/' + id + '/category'] = f.category; }
    if (cur.unit !== unit) { changed.push('unit'); up['inventory/' + id + '/unit'] = unit; }
    if ((cur.expirationDate || '') !== exp) { changed.push('expirationDate'); up['inventory/' + id + '/expirationDate'] = exp || null; }
    if (!changed.length) return { id: id, changed: [] };
    up['inventory/' + id + '/updatedAt'] = now();
    auditOps(up, 'UPDATE_INVENTORY', 'inventory', id, name + ' (' + changed.join(', ') + ')' + (exp ? ' Exp:' + exp : ''));
    return db.ref().update(up).then(function () { return { id: id, changed: changed }; });
  });
}
function deleteInventoryItem(id) {
  return db.ref('inventory/' + id).once('value').then(function (s) {
    if (!s.exists()) return;
    var it = s.val(), up = {};
    up['inventory/' + id] = null; movementOps(up, id, it.name, 'delete', it.remainingQty || 0, 'Item removed');
    auditOps(up, 'DELETE_INVENTORY', 'inventory', id, it.name);
    return db.ref().update(up);
  });
}
function getStockMovements(limit) {
  return db.ref('stockMovements').orderByChild('at').limitToLast(limit || 40).once('value').then(function (s) { return snapToList(s).reverse(); });
}
/**
 * Idempotent, atomic stock reservation for ONE item. Result: 'applied' | 'already' | 'insufficient' | 'missing'.
 * The ledger entry (keyed by eventId__residentId) guarantees a retry can never deduct twice.
 */
function reserveStock(itemId, qty, claimKey) {
  var outcome = 'missing';
  return db.ref('inventory/' + itemId).transaction(function (cur) {
    if (cur === null) { outcome = 'missing'; return cur; }
    if (cur.ledger && cur.ledger[claimKey]) { outcome = 'already'; return; }
    if ((cur.remainingQty || 0) < qty) { outcome = 'insufficient'; return; }
    cur.remainingQty = cur.remainingQty - qty;
    cur.ledger = cur.ledger || {};
    cur.ledger[claimKey] = { q: qty, t: Date.now() };
    cur.updatedAt = now();
    outcome = 'applied'; return cur;
  }, undefined, false).then(function (res) {
    if (outcome === 'applied' && !res.committed) return 'error';
    return outcome;
  });
}
function releaseStock(itemId, claimKey) {
  var outcome = 'none';
  return db.ref('inventory/' + itemId).transaction(function (cur) {
    if (cur === null) return cur;
    if (!cur.ledger || !cur.ledger[claimKey]) { outcome = 'none'; return; }
    cur.remainingQty = Math.min(cur.totalQty || 0, (cur.remainingQty || 0) + cur.ledger[claimKey].q);
    delete cur.ledger[claimKey];
    if (!Object.keys(cur.ledger).length) delete cur.ledger;
    cur.updatedAt = now(); outcome = 'released'; return cur;
  }, undefined, false).then(function () { return outcome; });
}
/** Reservations whose claim record does not exist (e.g. browser closed mid-claim). */
function getOrphanReservations() {
  return getInventory().then(function (inv) {
    var rows = [], evIds = {};
    inv.forEach(function (i) {
      Object.keys(i.ledger || {}).forEach(function (k) {
        var p = k.split('__'); if (p.length !== 2) return;
        evIds[p[0]] = true; rows.push({ item: i, key: k, eid: p[0], rid: p[1] });
      });
    });
    return Promise.all(Object.keys(evIds).map(function (eid) { return getClaims(eid).then(function (m) { return [eid, m]; }); })).then(function (pairs) {
      var map = {}; pairs.forEach(function (p) { map[p[0]] = p[1]; });
      return rows.filter(function (r) { return !(map[r.eid] && map[r.eid][r.rid]); }).map(function (r) {
        var l = r.item.ledger[r.key];
        return { itemId: r.item.id, itemName: r.item.name, unit: r.item.unit, key: r.key, qty: l.q, ageMs: Date.now() - l.t };
      });
    });
  });
}
function releaseOrphan(itemId, claimKey, itemName, qty) {
  var p = claimKey.split('__');
  return db.ref('claims/' + p[0] + '/' + p[1]).once('value').then(function (s) {
    if (s.exists()) throw fail('claim-exists');
    return releaseStock(itemId, claimKey);
  }).then(function (o) {
    var up = {}; movementOps(up, itemId, itemName, 'release', qty, 'Released unclaimed reservation ' + claimKey);
    auditOps(up, 'RELEASE_STOCK', 'inventory', itemId, itemName + ' ' + qty);
    return db.ref().update(up).then(function () { return o; });
  });
}

// ═════════════════════════════════════════════════════════════
//  EVENTS & CLAIMS
// ═════════════════════════════════════════════════════════════
function getEvents() { return db.ref('events').once('value').then(snapToList); }
function getPublicDistributionEvents() {
  return db.ref('events').once('value').then(function (s) {
    return snapToList(s).filter(function (e) {
      return e.category === 'distribution' && (e.status === 'ongoing' || e.status === 'upcoming');
    }).sort(function (a, b) {
      return String(a.eventDate + (a.eventTime || '')).localeCompare(String(b.eventDate + (b.eventTime || '')));
    });
  });
}
function onEventsChange(cb, errCb) {
  return listen(db.ref('events'), function (s) { return snapToList(s).sort(function (a, b) { return String(a.eventDate + (a.eventTime || '')).localeCompare(String(b.eventDate + (b.eventTime || ''))); }); }, cb, errCb);
}
function addEvent(title, description, category, eventDate, eventTime, location, items, targetGroup, targetPurok, targetSitio, rationingMode) {
  title = clean(title, 120);
  if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate || '')) return Promise.reject(fail('bad-event'));
  var cleanItems = cleanEventItems(items);
  if (category === 'distribution' && !Object.keys(cleanItems).length) return Promise.reject(fail('no-items'));
  var id = genId('evt'), up = {};
  var tgStr = Array.isArray(targetGroup) ? targetGroup.join(',') : String(targetGroup || 'all');
  var tpStr = cleanPurokTargets(targetPurok);
  if (!tpStr) return Promise.reject(fail('bad-event'));
  var tsStr = (targetSitio !== undefined) ? cleanSitioTargets(targetSitio, tpStr) : 'all';
  if (targetSitio !== undefined && !tsStr) return Promise.reject(fail('bad-event'));
  var ev = {
    id: id,
    title: title,
    description: clean(description, 1000),
    category: category,
    eventDate: eventDate,
    eventTime: eventTime || '',
    location: clean(location, 150) || 'Barangay Sta. Fe',
    targetGroup: clean(tgStr, 250) || 'all',
    targetPurok: clean(tpStr, 250) || 'all',
    postedBy: staffName(),
    status: 'upcoming',
    createdAt: SERVER_TS
  };
  if (tsStr && tsStr !== 'all') ev.targetSitio = clean(tsStr, 250);
  if (category === 'distribution') {
    ev.items = cleanItems;
    ev.rationingMode = (rationingMode === 'tiered') ? 'tiered' : 'fixed';
  }
  up['events/' + id] = ev;
  auditOps(up, 'ADD_EVENT', 'event', id, title);
  return db.ref().update(up);
}
function updateEventStatus(id, status) {
  return db.ref('events/' + id).once('value').then(function (s) {
    if (!s.exists()) throw fail('missing-event');
    var e = s.val();
    if (status === 'ongoing' && e.category === 'distribution' && !(e.items && Object.keys(e.items).length)) throw fail('no-items');
    var up = {}; up['events/' + id + '/status'] = status; up['events/' + id + '/updatedAt'] = SERVER_TS;
    auditOps(up, 'UPDATE_EVENT', 'event', id, e.title + ' → ' + status);
    return db.ref().update(up);
  });
}
function deleteEvent(id) {
  return db.ref('claims/' + id).limitToFirst(1).once('value').then(function (c) {
    if (c.exists()) throw fail('event-has-claims');
    return db.ref('events/' + id).once('value').then(function (s) {
      var up = {}; up['events/' + id] = null; auditOps(up, 'DELETE_EVENT', 'event', id, s.exists() ? s.val().title : id);
      return db.ref().update(up);
    });
  });
}
function getClaims(eventId) { return db.ref('claims/' + eventId).once('value').then(function (s) { return s.exists() ? s.val() : {}; }); }
function onClaimsChange(eventId, cb, errCb) {
  return listen(db.ref('claims/' + eventId), function (s) { return s.exists() ? s.val() : {}; }, cb, errCb);
}

function logScan(r, ev, result, items, reason) {
  var id = genId('log'), up = {};
  up['scanLogs/' + id] = {
    id: id, residentId: r.id, name: clean(r.name, 120), address: clean(r.address, 200), familySize: r.familySize || 1,
    eventId: ev ? ev.id : '', eventTitle: ev ? ev.title : '', result: result, reason: reason || '',
    items: (items || []).map(function (i) { return { id: i.id, name: i.name, unit: i.unit, qty: i.qty }; }),
    scannedBy: staffName(), uid: auth && auth.currentUser ? auth.currentUser.uid : '', scannedAt: SERVER_TS
  };
  return up;
}

/**
 * THE claim. Order matters and every step is idempotent:
 *   1. validate (event ongoing, resident eligible / not revoked / ID rule, no existing claim)
 *   2. reserve stock item by item (atomic transaction per item, ledger-protected)
 *   3. write /claims/{event}/{resident}  — a write-once record enforced by the Security Rules
 *   4. log + audit
 * A second scan can never deduct twice (ledger) and can never claim twice (rules).
 */
function checkClaimEligibility(ev, r, crit) {
  if (ev.status !== 'ongoing') return { status: 'eventclosed', reason: 'event not ongoing' };
  if (r.revoked) return { status: 'revoked', reason: 'revoked' };
  if (!r.eligible) return { status: 'ineligible', reason: 'not approved' };
  if (crit && crit.requireIdVerification && !r.idVerified) return { status: 'noid', reason: 'ID not verified' };
  if (ev.targetGroup && ev.targetGroup !== 'all') {
    var allowedGroups = ev.targetGroup.split(',').map(function (s) { return s.trim(); });
    var rTags = residentTags(r);
    var groupOk = allowedGroups.indexOf('all') !== -1 || rTags.some(function (t) { return allowedGroups.indexOf(t) !== -1; });
    if (!groupOk) return { status: 'wronggroup', reason: 'Target group mismatch (' + ev.targetGroup + ')' };
  }
  var resPurok = r.purok || '';
  if (ev.targetPurok && ev.targetPurok !== 'all') {
    var allowedPuroks = ev.targetPurok.split(',').map(function (s) { return s.trim(); });
    var resAddr = r.address || '';
    var purokMatch = allowedPuroks.some(function (p) {
      return p === 'all' || (resPurok && resPurok === p) || (!resPurok && resAddr && resAddr.indexOf(p) !== -1);
    });
    if (!purokMatch) return { status: 'wrongpurok', reason: 'Target purok mismatch (' + ev.targetPurok + ')' };
  }
  if (ev.targetSitio && ev.targetSitio !== 'all') {
    var allowedSitios = ev.targetSitio.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    var resSitio = sitioOf(r);
    var sitioMatch = allowedSitios.some(function (st) {
      return st === 'all' || (resSitio && (resSitio.toLowerCase() === st.toLowerCase() || (resPurok && canonicalSitio(resPurok, st) === resSitio)));
    });
    if (!sitioMatch) return { status: 'wrongsitio', reason: 'Target sitio mismatch (' + ev.targetSitio + ')' };
  }
  return null;
}

/**
 * THE claim. Order matters and every step is idempotent:
 *   1. validate (event ongoing, resident eligible / not revoked / ID rule, no existing claim)
 *   2. reserve stock item by item (atomic transaction per item, ledger-protected)
 *   3. write /claims/{event}/{resident}  — a write-once record enforced by the Security Rules
 *   4. log + audit
 * A second scan can never deduct twice (ledger) and can never claim twice (rules).
 */
function claimRelief(eventId, residentId, opts) {
  opts = opts || {};
  var st = currentStaff; if (!st) return Promise.reject(fail('not-staff'));
  var offApi = (typeof window !== 'undefined' && window.ReliefTrackOffline) ? window.ReliefTrackOffline : null;
  var offlineNow = !!(offApi && offApi.isOffline() && !opts._fromOfflineSync);
  var defaultCrit = { includeIndigent: true, includePWD: true, includeSenior: true, includeDisaster: true, requireIdVerification: false, minFamilySize: 0, notes: '' };
  var critP = getEligibilityCriteria().catch(function () { return offlineNow ? defaultCrit : Promise.reject(fail('network-error')); });
  var claimP = db.ref('claims/' + eventId + '/' + residentId).once('value').catch(function (err) {
    if (offlineNow) return { exists: function () { return false; }, val: function () { return null; } };
    throw err;
  });
  return Promise.all([
    db.ref('events/' + eventId).once('value'), getResidentById(residentId), critP, claimP
  ]).then(function (a) {
    var ev = a[0].exists() ? a[0].val() : null, r = a[1], crit = a[2], existing = a[3];
    if (!ev || ev.category !== 'distribution') return { status: 'noevent' };
    if (!r) return { status: 'notfound' };
    var mult = rationMultiplier(r.familySize, ev.rationingMode);
    var items = Object.keys(ev.items || {}).map(function (k) {
      var i = ev.items[k], base = Math.max(1, parseInt(i.qty, 10) || 1);
      return { id: k, name: i.name, unit: i.unit, baseQty: base, multiplier: mult, qty: base * mult };
    });
    var syncNote = opts._fromOfflineSync && opts._deviceId ? (' [offline sync ' + opts._deviceId + ']') : '';

    // Offline distribution: validate cached rules/targets + local stock + local duplicate guard before queuing.
    if (offlineNow && offApi) {
      if (existing.exists()) return { status: 'duplicate', resident: r, event: ev, claim: existing.val() };
      var offInval = checkClaimEligibility(ev, r, crit);
      if (offInval) return { status: offInval.status, resident: r, event: ev };
      return Promise.all([
        offApi.getPending(),
        typeof offApi.getQueuedClaimQtyByItem === 'function' ? offApi.getQueuedClaimQtyByItem(eventId) : Promise.resolve({}),
        db.ref('inventory').once('value').then(function (s) { return s.exists() ? s.val() : {}; }).catch(function () { return null; })
      ]).then(function (oRes) {
        var q = oRes[0] || [], queuedQty = oRes[1] || {}, invMap = oRes[2];
        var dupLocal = q.find(function (x) { return x.kind === 'claim' && x.eventId === eventId && x.residentId === residentId && x.uid === st.uid; });
        if (dupLocal) {
          return { status: 'pending-offline', resident: r, event: ev, items: dupLocal.items || items, multiplier: mult, alreadyQueued: true, txId: dupLocal.txId, deviceId: dupLocal.deviceId };
        }
        if (invMap) {
          for (var j = 0; j < items.length; j++) {
            var it = items[j], invRec = invMap[it.id];
            if (invRec && typeof invRec.remainingQty === 'number') {
              var remLocal = invRec.remainingQty - (queuedQty[it.id] || 0);
              if (remLocal < it.qty) {
                return { status: 'stock', resident: r, event: ev, item: it, why: 'insufficient-offline', offline: true };
              }
            }
          }
        }
        return offApi.queueLocal({
          kind: 'claim',
          eventId: eventId,
          eventTitle: clean(ev.title, 120),
          residentId: residentId,
          residentName: clean(r.name, 120),
          residentAddress: clean(r.address, 180),
          items: items,
          multiplier: mult
        }).then(function (queued) {
          return { status: 'pending-offline', resident: r, event: ev, items: items, multiplier: mult, txId: queued && queued.txId, deviceId: queued && queued.deviceId };
        });
      });
    }

    function rejected(status, reason) {
      return db.ref().update(logScan(r, ev, 'rejected', items, (reason || '') + syncNote)).catch(function () {}).then(function () { return { status: status, resident: r, event: ev }; });
    }
    var inval = checkClaimEligibility(ev, r, crit);
    if (inval) {
      if (inval.status === 'eventclosed') return { status: 'eventclosed', resident: r, event: ev };
      return rejected(inval.status, inval.reason);
    }
    if (existing.exists()) {
      return db.ref().update(logScan(r, ev, 'duplicate', items, syncNote ? 'multi-device offline conflict' + syncNote : '')).catch(function () {}).then(function () {
        return { status: 'duplicate', resident: r, event: ev, claim: existing.val(), conflict: !!opts._fromOfflineSync };
      });
    }

    var claimKey = eventId + '__' + r.id, done = [];
    function rollback() { return Promise.all(done.map(function (it) { return releaseStock(it.id, claimKey).catch(console.error); })); }
    var chain = Promise.resolve(null);
    items.forEach(function (it) {
      chain = chain.then(function (bad) {
        if (bad) return bad;
        return reserveStock(it.id, it.qty, claimKey).then(function (o) {
          if (o === 'applied' || o === 'already') { done.push(it); return null; }
          return { item: it, why: o };
        });
      });
    });
    return chain.then(function (bad) {
      if (bad) {
        return rollback().then(function () { return rejected('stock', 'stock: ' + bad.item.name + ' ' + bad.why).then(function (res) { res.item = bad.item; res.why = bad.why; return res; }); });
      }
      return db.ref('claims/' + eventId + '/' + r.id).set({
        residentId: r.id, eventId: eventId, name: clean(r.name, 120), items: items, by: st.name, uid: st.uid, at: SERVER_TS
      }).then(function () {
        var up = logScan(r, ev, 'success', items, syncNote ? 'synced offline distribution' + syncNote : '');
        if (r.qrToken) {
          up['portal/' + r.qrToken + '/lastClaimTitle'] = clean(ev.title, 150);
          up['portal/' + r.qrToken + '/lastClaimAt'] = SERVER_TS;
          up['portal/' + r.qrToken + '/claims/' + eventId] = {
            eventId: eventId,
            eventTitle: clean(ev.title, 150),
            eventDate: ev.eventDate || '',
            items: items,
            claimedAt: SERVER_TS
          };
        }
        auditOps(up, 'DISTRIBUTE', 'claim', eventId + '/' + r.id, r.name + ' @ ' + ev.title + syncNote);
        var mv = {}; items.forEach(function (it) { movementOps(mv, it.id, it.name, 'out', it.qty, ev.title + ' / ' + r.id); });
        return db.ref().update(up).catch(console.error).then(function () { return db.ref().update(mv).catch(console.error); })
          .then(function () { return { status: 'ok', resident: r, event: ev, items: items, multiplier: mult }; });
      }, function (err) {
        return db.ref('claims/' + eventId + '/' + r.id).once('value').then(function (c) {
          if (c.exists()) return { status: 'duplicate', resident: r, event: ev, claim: c.val(), conflict: !!opts._fromOfflineSync }; // someone else won the race: keep their stock
          if (err && /permission/i.test(err.code + ' ' + err.message)) return rollback().then(function () { return { status: 'denied', resident: r, event: ev }; });
          return { status: 'error', resident: r, event: ev, pending: true }; // unknown: stock stays reserved, re-scan is safe
        }, function () { return { status: 'error', resident: r, event: ev, pending: true }; });
      });
    });
  });
}

/** One-off import of old per-household "distributed" flags into a read-only legacy event. Non-destructive. */
function importLegacyDistributions() {
  return db.ref('events/' + LEGACY_EVENT_ID).once('value').then(function (s) {
    if (s.exists()) throw fail('already-imported');
    return getResidents();
  }).then(function (all) {
    var legacy = all.filter(function (r) { return r.distributed === true && r.eligible === true && r.revoked !== true; });
    var skipped = all.filter(function (r) { return r.distributed === true; }).length - legacy.length;
    var today = new Date().toISOString().slice(0, 10);
    var ev = { id: LEGACY_EVENT_ID, title: 'Legacy distributions (before system update)', description: 'Imported from the old per-household "distributed" flag.', category: 'distribution', eventDate: today, eventTime: '', location: 'Barangay Sta. Fe', postedBy: staffName(), status: 'ongoing', createdAt: SERVER_TS };
    var up0 = {}; up0['events/' + LEGACY_EVENT_ID] = ev;
    return db.ref().update(up0).then(function () {
      var chunks = []; for (var i = 0; i < legacy.length; i += 80) chunks.push(legacy.slice(i, i + 80));
      var p = Promise.resolve();
      chunks.forEach(function (ch) {
        p = p.then(function () {
          var up = {};
          ch.forEach(function (r) {
            var c = { residentId: r.id, eventId: LEGACY_EVENT_ID, name: clean(r.name, 120), items: r.claimedItems || [], by: 'legacy import', uid: auth.currentUser.uid, at: SERVER_TS };
            if (r.distributedAt) c.legacyAt = String(r.distributedAt);
            up['claims/' + LEGACY_EVENT_ID + '/' + r.id] = c;
          });
          return db.ref().update(up);
        });
      });
      return p;
    }).then(function () {
      var up = {}; up['events/' + LEGACY_EVENT_ID + '/status'] = 'completed';
      auditOps(up, 'IMPORT_LEGACY', 'event', LEGACY_EVENT_ID, legacy.length + ' claims imported, ' + skipped + ' skipped');
      return db.ref().update(up);
    }).then(function () { return { imported: legacy.length, skipped: skipped }; });
  });
}

// ═════════════════════════════════════════════════════════════
//  SCAN LOGS, ANNOUNCEMENTS, STATS, EXPORT
// ═════════════════════════════════════════════════════════════
function sortByTimeDesc(list, key) { return list.sort(function (a, b) { return new Date(b[key]) - new Date(a[key]); }); }
function getScanLogs() { return db.ref('scanLogs').once('value').then(function (s) { return sortByTimeDesc(snapToList(s), 'scannedAt'); }); }
function onScanLogsChange(cb, errCb) { return listen(db.ref('scanLogs'), function (s) { return sortByTimeDesc(snapToList(s), 'scannedAt'); }, cb, errCb); }

function getAnnouncements() {
  return db.ref('announcements').once('value').then(function (s) {
    return sortByTimeDesc(snapToList(s).filter(function (a) { return a.active !== false; }), 'createdAt');
  });
}
function onAnnouncementsChange(cb, errCb) { return listen(db.ref('announcements'), function (s) { return sortByTimeDesc(snapToList(s), 'createdAt'); }, cb, errCb); }
function addAnnouncement(title, body, category, image) {
  title = clean(title, 120); body = String(body || '').trim().slice(0, 2000);
  if (!title || !body) return Promise.reject(fail('bad-announcement'));
  var id = genId('ann'), up = {};
  var record = { id: id, title: title, body: body, category: category, postedBy: staffName(), createdAt: SERVER_TS, active: true };
  if (image && typeof image === 'string') record.image = image;
  up['announcements/' + id] = record;
  auditOps(up, 'POST_ANNOUNCEMENT', 'announcement', id, title);
  return db.ref().update(up);
}
function updateAnnouncement(id, title, body, image) {
  title = clean(title, 120); body = String(body || '').trim().slice(0, 2000);
  if (!title || !body) return Promise.reject(fail('bad-announcement'));
  var up = {}; up['announcements/' + id + '/title'] = title; up['announcements/' + id + '/body'] = body; up['announcements/' + id + '/updatedAt'] = SERVER_TS;
  if (image !== undefined) up['announcements/' + id + '/image'] = image || null;
  auditOps(up, 'UPDATE', 'announcement', id, title);
  return db.ref().update(up);
}
function deleteAnnouncement(id) {
  var up = {}; up['announcements/' + id] = null; auditOps(up, 'DELETE', 'announcement', id, id);
  return db.ref().update(up);
}

/** claims = { residentId: claim } for the selected event. */
function computeStats(residents, claims) {
  claims = claims || {};
  var total = residents.length;
  var eligibleList = residents.filter(function (r) { return r.eligible && !r.revoked; });
  var served = residents.filter(function (r) { return claims[r.id]; });
  var target = residents.filter(function (r) { return (r.eligible && !r.revoked) || claims[r.id]; }).length;
  return {
    total: total, eligible: eligibleList.length, distributed: served.length, pending: Math.max(0, target - served.length),
    pct: target > 0 ? Math.round((served.length / target) * 100) : 0,
    totalMembers: residents.reduce(function (s, r) { return s + (r.familySize || 1); }, 0),
    idVerified: residents.filter(function (r) { return r.idVerified; }).length,
    pendingApproval: residents.filter(function (r) { return !r.eligible && !r.revoked && !r.approvedBy && r.idPhotoStatus !== 'rejected'; }).length
  };
}
function sanitizeResident(r) { var c = Object.assign({}, r); delete c.qrToken; delete c.lookupKey; return c; }
/** Admin export. Never includes QR tokens, lookup keys, stock ledgers, or credentials. */
function exportAll() {
  return Promise.all([getResidents(), getScanLogs(), getInventory(), getEvents(), db.ref('announcements').once('value')]).then(function (a) {
    var dist = a[3].filter(function (e) { return e.category === 'distribution'; });
    return Promise.all(dist.map(function (e) { return getClaims(e.id).then(function (m) { return [e.id, m]; }); })).then(function (pairs) {
      var claims = {}; pairs.forEach(function (p) { claims[p[0]] = p[1]; });
      var up = {}; auditOps(up, 'EXPORT', 'report', 'full', 'Data export'); db.ref().update(up).catch(function () {});
      return {
        exportedAt: now(), exportedBy: staffName(),
        residents: a[0].map(sanitizeResident), claims: claims, scanLogs: a[1],
        inventory: a[2].map(function (i) { var c = Object.assign({}, i); delete c.ledger; return c; }),
        events: a[3], announcements: snapToList(a[4])
      };
    });
  });
}

// ═════════════════════════════════════════════════════════════
//  AI INSIGHTS — statistics are computed from the database (js/report-stats.js);
//  AI observations run server-side via /api/ai-report (Vercel GEMINI_API_KEY) or Cloud Function `generateAiReport`.
// ═════════════════════════════════════════════════════════════
var AI_REGION = 'asia-southeast1';
try { if (typeof localStorage !== 'undefined') localStorage.removeItem('relieftrack_gemini_key'); } catch (e) {}

function aiFunctions() {
  try {
    var app = (typeof firebase.app === 'function') ? firebase.app() : null;
    if (app && typeof app.functions === 'function') return app.functions(AI_REGION);
    if (typeof firebase.functions === 'function') return firebase.functions(AI_REGION);
  } catch (e) { /* not available */ }
  return null;
}
function isAiGatewayAvailable() {
  var status = typeof window !== 'undefined' && window.__rtAiService;
  return (status && status.available) ? !!status.configured : !!(aiFunctions() || (status && status.configured));
}
function checkAiServiceStatus() {
  var fallback = { available: false, configured: false, backend: aiFunctions() ? 'cloud-function' : 'none' };
  if (typeof fetch !== 'function' || typeof window === 'undefined' || !window.location || !/^https?:/.test(window.location.protocol || '')) {
    return Promise.resolve(fallback);
  }
  return fetch('/api/ai-report', { method: 'GET', cache: 'no-store' }).then(function (r) {
    if (!r.ok) return fallback;
    return r.json().then(function (j) {
      if (!j || typeof j.configured !== 'boolean') return fallback;
      return { available: true, configured: j.configured || !!aiFunctions(), backend: j.backend || 'server' };
    });
  }).catch(function () { return fallback; }).then(function (status) {
    window.__rtAiService = status;
    return status;
  });
}
/** Everything the statistics need, read fresh from the database. */
function getReportData() {
  function rd(path) { return db.ref(path).once('value').then(function (s) { return s.exists() ? s.val() : null; }); }
  return Promise.all(['residents', 'inventory', 'events', 'claims', 'scanLogs', 'stockMovements'].map(rd)).then(function (a) {
    return { residents: a[0], inventory: a[1], events: a[2], claims: a[3] || {}, scanLogs: a[4], movements: a[5] };
  });
}
/** Verified statistics + rule-based checks computed on this device from the live database. */
function buildLocalReportStats() {
  return getReportData().then(function (d) { return ReliefStats.build(d, { nowMs: Date.now() }); });
}
/** Asks the authenticated server endpoint (/api/ai-report or Cloud Function) for statistics + validated AI observations. */
function requestAiReport(reportType) {
  function callSiteApi() {
    if (typeof fetch !== 'function') return Promise.reject(fail('ai-offline', 'The AI service is not connected.'));
    var tokP = (auth && auth.currentUser && typeof auth.currentUser.getIdToken === 'function')
      ? auth.currentUser.getIdToken()
      : Promise.resolve('');
    return tokP.then(function (idToken) {
      if (!idToken) throw fail('unauthenticated', 'Sign in with Firebase Auth as admin or sysadmin to generate AI reports.');
      return fetch('/api/ai-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + idToken },
        body: JSON.stringify({ reportType: reportType })
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) {
            var code = (data && data.code) || (res.status === 401 ? 'unauthenticated' : res.status === 403 ? 'permission-denied' : 'error');
            var err = new Error((data && data.error) || ('AI request failed (' + res.status + ').'));
            err.code = 'ai/' + code;
            throw err;
          }
          return data;
        });
      });
    });
  }
  var fns = aiFunctions();
  var canFetchHttp = typeof fetch === 'function' && typeof window !== 'undefined' && window.location && /^https?:/.test(window.location.protocol || '');
  if (canFetchHttp && auth && auth.currentUser && typeof auth.currentUser.getIdToken === 'function') {
    return callSiteApi().catch(function (err) {
      if (fns && err && /404|not found|ai-offline/i.test(err.message || err.code || '')) {
        return fns.httpsCallable('generateAiReport')({ reportType: reportType }).then(function (r) { return r.data; });
      }
      throw err;
    });
  }
  if (!fns) return Promise.reject(fail('ai-offline', 'The AI service is not connected.'));
  return fns.httpsCallable('generateAiReport')({ reportType: reportType }).then(function (r) { return r.data; }).catch(function (e) {
    var err = new Error((e && e.message) || 'The AI request failed.'); err.code = 'ai/' + String((e && e.code) || 'error').replace('functions/', ''); throw err;
  });
}
function logReportGenerated(reportType, title) {
  var up = {}; auditOps(up, 'GENERATE_REPORT', 'report', reportType, title);
  return db.ref().update(up);
}
