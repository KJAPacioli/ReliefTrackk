/* ReliefTrack offline support: PWA cache adapter, offline field packet cache,
   per-device queuing, and multi-device conflict reporting. */
(function () {
  'use strict';
  var DB_NAME = 'relieftrack-offline-v2';
  var DB_VERSION = 2;
  var DEVICE_KEY = 'relieftrack_device_id';
  var hasIdb = typeof window !== 'undefined' && 'indexedDB' in window && window.indexedDB;

  var memStores = { snapshots: {}, queue: {}, conflicts: {}, history: {} };
  var fallbackDeviceId = 'dev_' + Math.random().toString(36).slice(2, 8);

  function cloneVal(v) {
    if (v === undefined || v === null) return v;
    try { return JSON.parse(JSON.stringify(v)); } catch (_) { return v; }
  }

  var dbPromise = !hasIdb ? Promise.resolve(null) : new Promise(function (resolve) {
    try {
      var req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function () {
        var d = req.result;
        ['snapshots', 'queue', 'conflicts', 'history'].forEach(function (s) {
          if (!d.objectStoreNames.contains(s)) {
            d.createObjectStore(s, { keyPath: s === 'snapshots' ? 'key' : 'id' });
          }
        });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { resolve(null); };
    } catch (_) {
      resolve(null);
    }
  });

  function keyField(name) { return name === 'snapshots' ? 'key' : 'id'; }

  function storeGet(name, key) {
    return dbPromise.then(function (d) {
      if (!d) return cloneVal(memStores[name][key] || null);
      return new Promise(function (resolve, reject) {
        var tx = d.transaction(name, 'readonly');
        var r = tx.objectStore(name).get(key);
        r.onsuccess = function () { resolve(r.result || null); };
        r.onerror = function () { reject(r.error); };
      });
    });
  }

  function storeGetAll(name) {
    return dbPromise.then(function (d) {
      if (!d) return Object.keys(memStores[name]).map(function (k) { return cloneVal(memStores[name][k]); });
      return new Promise(function (resolve, reject) {
        var tx = d.transaction(name, 'readonly');
        var r = tx.objectStore(name).getAll();
        r.onsuccess = function () { resolve(r.result || []); };
        r.onerror = function () { reject(r.error); };
      });
    });
  }

  function storePut(name, obj) {
    return dbPromise.then(function (d) {
      if (!d) {
        memStores[name][obj[keyField(name)]] = cloneVal(obj);
        return obj;
      }
      return new Promise(function (resolve, reject) {
        var tx = d.transaction(name, 'readwrite');
        tx.objectStore(name).put(obj);
        tx.oncomplete = function () { resolve(obj); };
        tx.onerror = tx.onabort = function () { reject(tx.error || new Error('Local storage write failed')); };
      });
    });
  }

  function storeDelete(name, key) {
    return dbPromise.then(function (d) {
      if (!d) {
        delete memStores[name][key];
        return;
      }
      return new Promise(function (resolve, reject) {
        var tx = d.transaction(name, 'readwrite');
        tx.objectStore(name).delete(key);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = tx.onabort = function () { reject(tx.error || new Error('Local storage delete failed')); };
      });
    });
  }

  function getDeviceId() {
    try {
      var id = window.localStorage && window.localStorage.getItem(DEVICE_KEY);
      if (!id) {
        id = 'dev_' + Date.now().toString(36).slice(-4) + Math.random().toString(36).slice(2, 6);
        if (window.localStorage) window.localStorage.setItem(DEVICE_KEY, id);
      }
      return id;
    } catch (_) {
      return fallbackDeviceId;
    }
  }

  function currentUserKey() {
    try {
      if (typeof auth !== 'undefined' && auth && auth.currentUser && auth.currentUser.uid) return auth.currentUser.uid;
      if (typeof currentStaff !== 'undefined' && currentStaff && currentStaff.uid) return currentStaff.uid;
    } catch (_) {}
    return 'public';
  }

  function pathOf(ref) {
    if (!ref) return '/';
    if (typeof ref.path === 'string') {
      var cleanP = ref.path.replace(/^\/+|\/+$/g, '');
      return cleanP ? '/' + cleanP : '/';
    }
    try { return new URL(ref.toString()).pathname.replace(/\/+$/, '') || '/'; } catch (_) { return '/'; }
  }

  function isBaseRef(ref) {
    return !!(ref && typeof ref.set === 'function' && (!ref.ref || ref.ref === ref));
  }

  function emit() {
    try { window.dispatchEvent(new CustomEvent('relieftrack:offline-state')); } catch (_) {}
  }

  function setStatus(status) {
    api.status = status;
    emit();
  }

  function snapshotLike(value) {
    return {
      val: function () { return cloneVal(value); },
      exists: function () { return value !== null && value !== undefined; },
      forEach: function (cb) {
        if (value && typeof value === 'object') {
          Object.keys(value).some(function (k) {
            return cb({
              key: k,
              val: function () { return cloneVal(value[k]); },
              exists: function () { return value[k] !== null && value[k] !== undefined; }
            }) === true;
          });
        }
        return false;
      }
    };
  }

  function isNetworkError(err) {
    return /network|disconnected|unavailable|timeout|offline|failed to fetch|permission/i.test(
      String((err && err.code) || '') + ' ' + String((err && err.message) || err || '')
    ) && !/permission/i.test(String((err && err.code) || ''));
  }

  function getQueue() {
    var uid = currentUserKey();
    return storeGetAll('queue').then(function (items) {
      return items.filter(function (it) { return it && it.uid === uid; })
        .sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
    });
  }

  function getConflicts() {
    var uid = currentUserKey();
    return storeGetAll('conflicts').then(function (items) {
      return items.filter(function (it) { return it && it.uid === uid && !it.resolved; })
        .sort(function (a, b) { return (b.detectedAt || 0) - (a.detectedAt || 0); });
    });
  }

  function getHistory() {
    var uid = currentUserKey();
    return storeGetAll('history').then(function (items) {
      return items.filter(function (it) { return it && it.uid === uid; })
        .sort(function (a, b) { return (b.syncedAt || 0) - (a.syncedAt || 0); });
    });
  }

  function enqueue(entry) {
    var dev = entry.deviceId || getDeviceId();
    var txId = entry.txId || ('tx_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7));
    entry.id = entry.id || txId;
    entry.txId = txId;
    entry.deviceId = dev;
    entry.uid = currentUserKey();
    entry.createdAt = entry.createdAt || Date.now();
    entry.attempts = entry.attempts || 0;
    return storePut('queue', entry).then(function () {
      return api.refresh().then(function () {
        return { queued: true, id: entry.id, txId: entry.txId, deviceId: entry.deviceId };
      });
    });
  }

  function recordConflict(item, conflictType, reason) {
    var rec = Object.assign({}, item, {
      conflictId: item.id,
      conflictType: conflictType || 'sync-rejected',
      reason: String(reason || 'Sync could not be accepted automatically.').slice(0, 300),
      detectedAt: Date.now(),
      resolved: false
    });
    return storePut('conflicts', rec);
  }

  function recordHistory(item) {
    var rec = {
      id: item.id,
      uid: item.uid,
      txId: item.txId || item.id,
      deviceId: item.deviceId || getDeviceId(),
      kind: item.kind,
      eventId: item.eventId || '',
      eventTitle: item.eventTitle || '',
      residentId: item.residentId || '',
      residentName: item.residentName || '',
      items: item.items || [],
      queuedAt: item.createdAt || Date.now(),
      syncedAt: Date.now()
    };
    return storePut('history', rec);
  }

  function readLocalPath(uid, path) {
    var exactKey = uid + '|' + path;
    return storeGet('snapshots', exactKey).then(function (exact) {
      if (exact && ('value' in exact)) {
        return { found: true, exists: exact.exists !== undefined ? !!exact.exists : (exact.value !== null && exact.value !== undefined), value: cloneVal(exact.value) };
      }
      var parts = path.split('/').filter(Boolean);
      function tryPrefix(idx) {
        if (idx < 1) {
          return storeGet('snapshots', uid + '|/').then(function (rootRec) {
            if (!rootRec || !('value' in rootRec)) return { found: false, exists: false, value: null };
            var cur = rootRec.value;
            for (var j = 0; j < parts.length; j++) {
              if (!cur || typeof cur !== 'object' || !(parts[j] in cur)) return { found: true, exists: false, value: null };
              cur = cur[parts[j]];
            }
            return { found: true, exists: cur !== null && cur !== undefined, value: cloneVal(cur) };
          });
        }
        var prefix = '/' + parts.slice(0, idx).join('/');
        return storeGet('snapshots', uid + '|' + prefix).then(function (anc) {
          if (anc && ('value' in anc)) {
            var cur = anc.value;
            for (var k = idx; k < parts.length; k++) {
              if (!cur || typeof cur !== 'object' || !(parts[k] in cur)) return { found: true, exists: false, value: null };
              cur = cur[parts[k]];
            }
            return { found: true, exists: cur !== null && cur !== undefined, value: cloneVal(cur) };
          }
          return tryPrefix(idx - 1);
        });
      }
      return tryPrefix(parts.length - 1);
    });
  }

  function savePathSnapshot(uid, path, val, existsFlag) {
    return storePut('snapshots', {
      key: uid + '|' + path,
      path: path,
      exists: existsFlag !== undefined ? !!existsFlag : (val !== null && val !== undefined),
      value: val === undefined ? null : val,
      updatedAt: Date.now()
    });
  }

  function describeClaimFailure(res) {
    var st = (res && res.status) || 'unknown';
    switch (st) {
      case 'duplicate':
        return 'Already claimed in Firebase (likely handed out by another device/team while offline). Verify physical goods reconciliation.';
      case 'stock':
        return 'Insufficient central inventory' + (res.item && res.item.name ? ' for ' + res.item.name : '') + ' upon reconnect.';
      case 'eventclosed': return 'Distribution event is no longer marked ongoing.';
      case 'revoked': return 'Household eligibility was revoked on server.';
      case 'ineligible': return 'Household is not marked eligible on server.';
      case 'noid': return 'Household ID verification is required before claiming.';
      case 'wronggroup': return 'Household category does not match event target group.';
      case 'wrongpurok': return 'Household Purok does not match event target Purok.';
      case 'wrongsitio': return 'Household Sitio does not match event target Sitio.';
      case 'denied': return 'Firebase Security Rules rejected claim (check eligibility, event status, or existing claim).';
      default: return 'Distribution rejected during sync (' + st + ').';
    }
  }

  var api = window.ReliefTrackOffline = {
    status: (typeof navigator !== 'undefined' && navigator.onLine === false) ? 'OFFLINE MODE' : 'ONLINE',
    firebaseConnected: null,
    isOffline: function () {
      return (typeof navigator !== 'undefined' && navigator.onLine === false) || api.firebaseConnected === false;
    },
    pendingCount: 0,
    conflictCount: 0,
    getDeviceId: getDeviceId,
    getPending: getQueue,
    getConflicts: getConflicts,
    getHistory: getHistory,
    saveLocal: function (key, value) {
      return storePut('snapshots', {
        key: key,
        exists: value !== null && value !== undefined,
        value: value === undefined ? null : value,
        updatedAt: Date.now()
      });
    },
    readLocal: function (key) {
      return storeGet('snapshots', key).then(function (x) { return x ? cloneVal(x.value) : null; });
    },
    readPathOffline: function (path) {
      return readLocalPath(currentUserKey(), path.charAt(0) === '/' ? path : '/' + path);
    },
    queueLocal: enqueue,
    getQueuedClaimQtyByItem: function (eventId) {
      return getQueue().then(function (items) {
        var totals = {};
        items.forEach(function (it) {
          if (!it || it.kind !== 'claim' || (eventId && it.eventId !== eventId)) return;
          (it.items || []).forEach(function (row) {
            if (row && row.id) totals[row.id] = (totals[row.id] || 0) + (Number(row.qty) || 0);
          });
        });
        return totals;
      });
    },
    getReadinessSummary: function (eventId) {
      var uid = currentUserKey();
      return Promise.all([
        readLocalPath(uid, '/residents'),
        readLocalPath(uid, '/events'),
        readLocalPath(uid, '/inventory'),
        eventId ? readLocalPath(uid, '/claims/' + eventId) : Promise.resolve({ found: false }),
        storeGet('snapshots', uid + '|__meta')
      ]).then(function (res) {
        var rVal = res[0].found && res[0].value ? Object.keys(res[0].value).length : 0;
        var eVal = res[1].found && res[1].value ? Object.keys(res[1].value).length : 0;
        var iVal = res[2].found && res[2].value ? Object.keys(res[2].value).length : 0;
        var cCached = !!res[3].found;
        var meta = res[4] && res[4].value ? res[4].value : null;
        return {
          deviceId: getDeviceId(),
          ready: !!(res[0].found && res[1].found && res[2].found && (!eventId || cCached)),
          residentsCount: rVal,
          eventsCount: eVal,
          inventoryCount: iVal,
          claimsCached: cCached,
          preparedAt: (meta && meta.preparedAt) || null
        };
      });
    },
    prepareFieldCache: function (eventId) {
      if (typeof db === 'undefined') return Promise.reject(new Error('Database unavailable'));
      var uid = currentUserKey();
      var reads = [
        db.ref('events').once('value'),
        db.ref('residents').once('value'),
        db.ref('inventory').once('value'),
        db.ref('eligibilityCriteria').once('value')
      ];
      if (eventId) reads.push(db.ref('claims/' + eventId).once('value'));
      if (uid && uid !== 'public') reads.push(db.ref('staff/' + uid).once('value'));
      return Promise.all(reads).then(function () {
        var meta = { preparedAt: Date.now(), eventId: eventId || '', deviceId: getDeviceId() };
        return storePut('snapshots', { key: uid + '|__meta', exists: true, value: meta, updatedAt: meta.preparedAt })
          .then(function () { return api.getReadinessSummary(eventId); })
          .then(function (sum) { emit(); return sum; });
      });
    },
    retryConflict: function (conflictId) {
      var uid = currentUserKey();
      return storeGet('conflicts', conflictId).then(function (c) {
        if (!c || c.uid !== uid) return false;
        var clone = Object.assign({}, c);
        delete clone.conflictId; delete clone.conflictType; delete clone.reason;
        delete clone.detectedAt; delete clone.resolved;
        clone.attempts = 0; clone.lastError = '';
        return storePut('queue', clone)
          .then(function () { return storeDelete('conflicts', conflictId); })
          .then(function () { return api.refresh(); })
          .then(function () { return !api.isOffline() ? api.sync() : true; });
      });
    },
    dismissConflict: function (conflictId) {
      var uid = currentUserKey();
      return storeGet('conflicts', conflictId).then(function (c) {
        if (!c || c.uid !== uid) return false;
        return storeDelete('conflicts', conflictId).then(function () { return api.refresh(); });
      });
    },
    clearResolvedHistory: function () {
      var uid = currentUserKey();
      return storeGetAll('history').then(function (all) {
        return Promise.all(all.filter(function (h) { return h && h.uid === uid; }).map(function (h) {
          return storeDelete('history', h.id);
        }));
      }).then(function () { return api.refresh(); });
    },
    refresh: function () {
      return Promise.all([getQueue(), getConflicts()]).then(function (res) {
        api.pendingCount = res[0].length;
        api.conflictCount = res[1].length;
        emit();
        return res[0];
      });
    },
    sync: function () {
      if (api.isOffline() || typeof db === 'undefined') return Promise.resolve(false);
      if (api.syncing) return api.syncing;
      api.syncing = getQueue().then(function (items) {
        api.pendingCount = items.length;
        emit();
        if (!items.length) {
          return getConflicts().then(function (c) {
            api.conflictCount = c.length;
            setStatus(c.length ? 'CONFLICT REVIEW' : 'ONLINE');
            return c.length === 0;
          });
        }
        var hasAuthSession = true;
        try {
          if (typeof auth !== 'undefined' && auth && !auth.currentUser) hasAuthSession = false;
        } catch (_) {}
        if (!hasAuthSession) {
          setStatus('AUTH REQUIRED');
          return false;
        }

        setStatus('SYNCING');
        var netErrCount = 0;
        return items.reduce(function (chain, item) {
          return chain.then(function () {
            if (!item || item.uid !== currentUserKey()) return;
            var ref = db.ref(item.path || '/');
            if (item.kind === 'claim') {
              return Promise.resolve().then(function () {
                if (typeof claimRelief !== 'function') throw new Error('Distribution module is not ready.');
                return claimRelief(item.eventId, item.residentId, {
                  _fromOfflineSync: true,
                  _deviceId: item.deviceId || getDeviceId(),
                  _txId: item.txId || item.id
                });
              }).then(function (result) {
                if (result && result.status === 'ok') {
                  return recordHistory(item).then(function () { return storeDelete('queue', item.id); });
                }
                if (result && result.status === 'duplicate') {
                  return recordConflict(item, 'duplicate_multi_device', describeClaimFailure(result))
                    .then(function () { return storeDelete('queue', item.id); });
                }
                var failStatus = (result && result.status) || 'unknown';
                if (failStatus === 'error') {
                  throw new Error('Temporary network error while verifying claim.');
                }
                return recordConflict(item, failStatus, describeClaimFailure(result))
                  .then(function () { return storeDelete('queue', item.id); });
              }).catch(function (err) {
                netErrCount++;
                item.attempts = (item.attempts || 0) + 1;
                item.lastError = String((err && err.message) || err || 'Sync error').slice(0, 300);
                return storePut('queue', item);
              });
            }

            var write;
            if (item.kind === 'update') {
              var createPaths = item.createOnlyPaths || [];
              write = Promise.all(createPaths.map(function (path) {
                return db.ref(path).once('value').then(function (snap) {
                  var expected = item.value[path];
                  if (snap.exists() && snap.val() !== expected) {
                    var ce = new Error('Conflict: ' + path + ' already exists on server.');
                    ce.isConflict = true; throw ce;
                  }
                  if (snap.exists() && /^residents\//.test(path)) {
                    var cr = new Error('Conflict: ' + path + ' already exists on server.');
                    cr.isConflict = true; throw cr;
                  }
                });
              })).then(function () { return ref.update(item.value); });
            } else if (item.kind === 'create') {
              write = ref.transaction(function (current) {
                return current === null ? item.value : undefined;
              }, undefined, false).then(function (result) {
                if (!result.committed) {
                  var ct = new Error('Conflict: target record already exists on server.');
                  ct.isConflict = true; throw ct;
                }
              });
            } else {
              write = Promise.reject(Object.assign(new Error('Unsupported queued operation'), { isConflict: true }));
            }

            return write.then(function () {
              return recordHistory(item).then(function () { return storeDelete('queue', item.id); });
            }).catch(function (err) {
              if (err && err.isConflict) {
                return recordConflict(item, 'registration_conflict', err.message)
                  .then(function () { return storeDelete('queue', item.id); });
              }
              netErrCount++;
              item.attempts = (item.attempts || 0) + 1;
              item.lastError = String((err && err.message) || err || 'Sync error').slice(0, 300);
              return storePut('queue', item);
            });
          });
        }, Promise.resolve()).then(function () {
          return Promise.all([getQueue(), getConflicts()]).then(function (res) {
            api.pendingCount = res[0].length;
            api.conflictCount = res[1].length;
            if (netErrCount > 0 || api.pendingCount > 0) setStatus('SYNC FAILED');
            else if (api.conflictCount > 0) setStatus('CONFLICT REVIEW');
            else setStatus('ONLINE');
            return api.pendingCount === 0 && api.conflictCount === 0;
          });
        });
      }).catch(function (err) {
        console.warn('[ReliefTrack offline] sync failed', err);
        setStatus('SYNC FAILED');
        return false;
      }).finally(function () {
        api.syncing = null;
      });
      return api.syncing;
    }
  };

  function patchRefTarget(target, flagProp) {
    if (!target || target[flagProp]) return target;
    target[flagProp] = true;
    var origOnce = target.once, origUpdate = target.update, origSet = target.set, origOn = target.on;
    target.once = function () {
      var ref = this, args = arguments, path = pathOf(ref), saveable = isBaseRef(ref);
      return Promise.resolve().then(function () {
        if (api.isOffline()) throw new Error('offline');
        return origOnce.apply(ref, args);
      }).then(function (snap) {
        api.firebaseConnected = true;
        if (saveable) savePathSnapshot(currentUserKey(), path, snap.val(), snap.exists()).catch(function () {});
        return snap;
      }).catch(function (err) {
        if (!api.isOffline() && !isNetworkError(err) && String(err && err.message) !== 'offline') throw err;
        if (!api.isOffline()) { api.firebaseConnected = false; setStatus('OFFLINE MODE'); }
        return readLocalPath(currentUserKey(), path).then(function (hit) {
          if (!hit.found) throw new Error('No cached data is available for this section while offline.');
          return snapshotLike(hit.value);
        });
      });
    };
    target.on = function (eventType, callback, cancelCallback, context) {
      var ref = this, path = pathOf(ref), saveable = isBaseRef(ref);
      if (api.isOffline() && eventType === 'value' && typeof callback === 'function') {
        readLocalPath(currentUserKey(), path).then(function (hit) {
          if (hit.found) callback.call(context || null, snapshotLike(hit.value));
          else if (cancelCallback) cancelCallback.call(context || null, new Error('No cached data is available while offline.'));
        });
        return callback;
      }
      if (eventType === 'value' && typeof callback === 'function') {
        var wrapped = function (snap) {
          api.firebaseConnected = true;
          if (saveable) savePathSnapshot(currentUserKey(), path, snap.val(), snap.exists()).catch(function () {});
          callback.call(context || null, snap);
        };
        return origOn.call(ref, eventType, wrapped, cancelCallback, context);
      }
      return origOn.apply(ref, arguments);
    };
    function queueUpdate(ref, values) {
      var path = pathOf(ref), createOnlyPaths = [];
      if (path === '/' && values && typeof values === 'object') {
        Object.keys(values).forEach(function (k) {
          if (/^residents\/[^/]+$/.test(k) || /^lookup\//.test(k)) createOnlyPaths.push(k);
        });
      }
      var stableId = createOnlyPaths.find(function (k) { return /^residents\//.test(k); });
      return enqueue({
        id: stableId ? 'registration_' + stableId.split('/')[1] : undefined,
        kind: 'update',
        path: path,
        value: values,
        createOnlyPaths: createOnlyPaths
      });
    }
    target.update = function (values, callback) {
      var ref = this;
      if (!api.isOffline()) {
        return origUpdate.call(ref, values, callback).then(function (v) {
          api.firebaseConnected = true;
          return v;
        }).catch(function (err) {
          if (!isNetworkError(err)) throw err;
          api.firebaseConnected = false; setStatus('OFFLINE MODE');
          return queueUpdate(ref, values);
        });
      }
      return queueUpdate(ref, values);
    };
    target.set = function (value, callback) {
      var ref = this;
      if (!api.isOffline()) {
        return origSet.call(ref, value, callback).then(function (v) {
          api.firebaseConnected = true;
          return v;
        }).catch(function (err) {
          if (isNetworkError(err)) { api.firebaseConnected = false; setStatus('OFFLINE MODE'); }
          throw err;
        });
      }
      return enqueue({ kind: 'create', path: pathOf(ref), value: value });
    };
    return target;
  }

  function installAdapter() {
    var hasDb = false;
    try { hasDb = !!(typeof db !== 'undefined' && db && typeof db.ref === 'function'); } catch (_) { hasDb = false; }
    if (!hasDb) return false;
    var sampleRef = db.ref();
    var proto = Object.getPrototypeOf(sampleRef);
    var protoHasMethods = !!(proto && Object.prototype.hasOwnProperty.call(proto, 'once') && Object.prototype.hasOwnProperty.call(proto, 'set'));
    var already = !!(db.__rtOfflineAdapterInstalled || (protoHasMethods && proto.__reliefTrackOfflinePatched));
    if (already) return true;
    db.__rtOfflineAdapterInstalled = true;

    var hasEverConnected = false;
    try {
      db.ref('.info/connected').on('value', function (snap) {
        var v = snap.val();
        if (v === true) {
          hasEverConnected = true;
          api.firebaseConnected = true;
          setStatus('ONLINE');
          api.sync();
        } else if (hasEverConnected || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
          api.firebaseConnected = false;
          setStatus('OFFLINE MODE');
        }
      });
    } catch (_) {}

    if (protoHasMethods) {
      patchRefTarget(proto, '__reliefTrackOfflinePatched');
    } else {
      var origDbRef = db.ref.bind(db);
      db.ref = function (p) { return patchRefTarget(origDbRef(p), '__rtOfflineWrapped'); };
    }
    return true;
  }

  installAdapter();
  var tries = 0;
  var timer = setInterval(function () { if (installAdapter() || ++tries > 50) clearInterval(timer); }, 100);

  if (typeof window !== 'undefined') {
    window.addEventListener('online', function () { api.firebaseConnected = null; setStatus('ONLINE'); api.sync(); });
    window.addEventListener('offline', function () { setStatus('OFFLINE MODE'); });
    if (typeof navigator !== 'undefined' && navigator.serviceWorker && window.location && window.location.protocol !== 'file:') {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('./service-worker.js', { updateViaCache: 'none' }).then(function (reg) {
          if (reg && typeof reg.update === 'function' && navigator.onLine !== false) {
            reg.update().catch(function () {});
          }
        }).catch(function (e) { console.warn('PWA registration failed', e); });
      });
    }
    window.addEventListener('relieftrack:offline-state', function () {
      var el = document.getElementById('rtOfflineStatus');
      if (!el) return;
      var status = api.status;
      var txt = status + ' · ' + api.pendingCount + ' pending';
      if (api.conflictCount > 0) txt += ' · ' + api.conflictCount + ' conflict' + (api.conflictCount === 1 ? '' : 's');
      el.textContent = txt;
      el.setAttribute('data-state', status);
    });
    window.addEventListener('load', function () {
      api.refresh().then(function () {
        if (typeof navigator === 'undefined' || navigator.onLine !== false) api.sync();
      });
    });
  }
  api.refresh();
})();
