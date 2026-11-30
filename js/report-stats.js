/**
 * ReliefStats — facts for ReliefTrack reports. Pure functions, no I/O, no DOM.
 *
 * Used in TWO places with the SAME code (functions/report-stats.js is a byte-for-byte copy, enforced by tests):
 *   - the admin dashboard (instant, verified statistics and rule-based checks, works without any AI service)
 *   - the Cloud Function that asks the AI for observations (the AI only ever sees the aggregates built here)
 *
 * PRIVACY: the output contains counts and totals only. It never contains resident names, addresses, contact numbers,
 * ids or QR tokens, even though some inputs (residents, claims) carry them.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ReliefStats = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var PUROKS = ['Purok 1', 'Purok 2', 'Purok 3', 'Purok 4', 'Purok 5'];
  // 'Sitio Oit' (Purok 1) and 'Sitio Ilong' (Purok 2-4) use current project mapping and require Barangay confirmation.
  var SITIOS_BY_PUROK = {
    'Purok 1': ['Sitio Oit'],
    'Purok 2': ['Sitio Ilong'],
    'Purok 3': ['Sitio Ilong'],
    'Purok 4': ['Sitio Ilong'],
    'Purok 5': ['Sitio Kamanggaan', 'Sitio Baliwet', 'Sitio Bagang', 'Sitio Kakilingan', 'Sitio Unwas', 'Sitio Payudpod', 'Sitio Schoolsite']
  };
  var CATEGORIES = ['senior', 'indigent', 'pwd', 'disaster', 'none'];
  var SOON_DAYS = 30, LOW_PCT = 20, DAY = 86400000, PH_OFFSET = 8 * 3600000;

  var REPORT_TYPES = {
    beneficiary: { title: 'Beneficiary Summary Report', sections: ['beneficiaries', 'puroks'] },
    inventory: { title: 'Inventory Status Report', sections: ['inventory'] },
    distribution: { title: 'Relief Distribution Report', sections: ['distribution'] },
    purok: { title: 'Purok Distribution Report', sections: ['puroks'] },
    overall: { title: 'Overall System Performance Report', sections: ['beneficiaries', 'puroks', 'inventory', 'distribution'] }
  };

  // ── small helpers ───────────────────────────────────────────────────────
  function isReportType(t) { return typeof t === 'string' && Object.prototype.hasOwnProperty.call(REPORT_TYPES, t); }
  function arr(x) { return Array.isArray(x) ? x : (x && typeof x === 'object' ? Object.keys(x).map(function (k) { return x[k]; }) : []); }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : (d || 0); }
  function pct(a, b) { return b > 0 ? Math.round(a / b * 100) : 0; }
  function toMs(v) { if (typeof v === 'number') return v; if (typeof v === 'string' && v) { var t = Date.parse(v); return isNaN(t) ? NaN : t; } return NaN; }
  function dayOf(ms) { return new Date(ms + PH_OFFSET).toISOString().slice(0, 10); }
  function monthOf(ms) { return dayOf(ms).slice(0, 7); }
  function addDays(dayStr, n) { var p = dayStr.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]) + n * DAY).toISOString().slice(0, 10); }
  function safeText(s, n) { return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f<>`{}]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n || 60); }

  /** Same rules as the app: stored purok if valid, else "Purok N" found in the address, else '' (no valid purok). */
  function purokOf(r) {
    var p = String((r && r.purok) || '').trim().replace(/\s+/g, ' '), m = /^purok\s*([1-5])$/i.exec(p);
    if (m) return 'Purok ' + m[1];
    var a = /\bpurok\s*([1-5])\b/i.exec(String((r && r.address) || ''));
    return a ? 'Purok ' + a[1] : '';
  }
  function canonicalSitio(purok, sitio) {
    var p = String(purok || '').trim();
    var raw = String(sitio || '').trim().toLowerCase();
    var bare = raw.replace(/^sitio\s+/i, '').trim();
    var list = SITIOS_BY_PUROK[p];
    if (!list || !bare) return '';
    for (var i = 0; i < list.length; i++) {
      var base = list[i].replace(/^sitio\s+/i, '').toLowerCase();
      if (list[i].toLowerCase() === raw || base === bare) return list[i];
    }
    return '';
  }
  function sitioOf(r) {
    var p = purokOf(r), list = SITIOS_BY_PUROK[p];
    if (!list) return '';
    var rawSitio = String((r && r.sitio) || '').trim();
    if (rawSitio) return canonicalSitio(p, rawSitio);
    var addr = String((r && r.address) || '');
    for (var i = 0; i < list.length; i++) {
      var base = list[i].replace(/^sitio\s+/i, '');
      var re = new RegExp('\\b' + base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i');
      if (re.test(addr)) return list[i];
    }
    return '';
  }
  function cleanExpiry(v) {
    v = String(v == null ? '' : v).trim(); if (!v) return '';
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v); if (!m) return null;
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] && +m[1] >= 2000 && +m[1] <= 2100 ? v : null;
  }
  function expiryStatus(item, todayStr) {
    var e = cleanExpiry(item && item.expirationDate); if (!e) return { status: 'none', days: null };
    var a = e.split('-'), b = todayStr.split('-');
    var days = Math.round((Date.UTC(+a[0], +a[1] - 1, +a[2]) - Date.UTC(+b[0], +b[1] - 1, +b[2])) / DAY);
    return { status: days < 0 ? 'expired' : (days <= SOON_DAYS ? 'expiring' : 'good'), days: days };
  }
  function list(str) { return String(str || 'all').split(',').map(function (s) { return s.trim(); }).filter(Boolean); }
  function residentTags(r) {
    var src = r && r.vulnerabilityTags != null && r.vulnerabilityTags !== '' ? r.vulnerabilityTags : (r && r.vulnerabilityStatus);
    var raw = Array.isArray(src) ? src : String(src || '').split(',');
    var seen = {}, out = [];
    raw.forEach(function (x) {
      var k = String(x || '').trim().toLowerCase();
      if (CATEGORIES.indexOf(k) !== -1 && k !== 'none' && !seen[k]) { seen[k] = true; out.push(k); }
    });
    return out.length ? out : ['none'];
  }
  function rationMultiplier(familySize, rationingMode) {
    if (rationingMode !== 'tiered') return 1;
    var sz = Math.max(1, parseInt(familySize, 10) || 1);
    if (sz >= 7) return 3;
    if (sz >= 4) return 2;
    return 1;
  }
  /** Does a household fall inside an event's target group / purok / sitio? (mirrors claimRelief) */
  function inTarget(r, ev) {
    var g = list(ev.targetGroup), rTags = residentTags(r);
    if (!(g.indexOf('all') !== -1 || rTags.some(function (t) { return g.indexOf(t) !== -1; }))) return false;
    var pk = list(ev.targetPurok);
    if (pk.indexOf('all') === -1) {
      var p = purokOf(r);
      if (!p || pk.indexOf(p) === -1) return false;
    }
    if (ev.targetSitio && ev.targetSitio !== 'all') {
      var ts = list(ev.targetSitio);
      if (ts.indexOf('all') === -1) {
        var rp = purokOf(r), st = sitioOf(r);
        if (!st || ts.some(function (x) { return canonicalSitio(rp, x) === st || x.toLowerCase() === st.toLowerCase(); }) === false) return false;
      }
    }
    return true;
  }

  // ── the statistics ──────────────────────────────────────────────────────
  /**
   * data: { residents, inventory, events, claims:{eventId:{residentId:{at}}}, scanLogs, movements }  (arrays or id-keyed objects)
   * opts: { nowMs, barangay }
   */
  function build(data, opts) {
    opts = opts || {}; data = data || {};
    var nowMs = opts.nowMs || Date.now(), today = dayOf(nowMs);
    var residents = arr(data.residents), inventory = arr(data.inventory), events = arr(data.events), logs = arr(data.scanLogs), moves = arr(data.movements);
    var claims = data.claims || {};

    // claims, flattened (only ids + time are kept)
    var claimRows = [], servedIds = {};
    Object.keys(claims).forEach(function (eid) {
      var per = claims[eid] || {};
      Object.keys(per).forEach(function (rid) { var c = per[rid] || {}; claimRows.push({ eid: eid, rid: rid, ms: toMs(c.at != null ? c.at : c.legacyAt) }); servedIds[rid] = true; });
    });
    var claimsByEvent = {}; claimRows.forEach(function (c) { claimsByEvent[c.eid] = (claimsByEvent[c.eid] || 0) + 1; });

    // beneficiaries
    var hh = residents.length, members = 0, eligible = 0, revoked = 0, idv = 0, pendingApproval = 0, vulnerable = 0, byCat = {};
    CATEGORIES.forEach(function (c) { byCat[c] = 0; });
    var months = {};
    residents.forEach(function (r) {
      var listedMembers = arr(r.members).length;
      members += Math.max(listedMembers ? listedMembers + 1 : 1, parseInt(r.familySize, 10) || 1);
      if (r.eligible && !r.revoked) eligible++; if (r.revoked) revoked++; if (r.idVerified) idv++;
      if (!r.eligible && !r.revoked && !r.approvedBy && r.idPhotoStatus !== 'rejected') pendingApproval++;
      var rTags = residentTags(r);
      rTags.forEach(function (c) { byCat[c]++; });
      if (rTags.indexOf('none') === -1) vulnerable++;
      var ms = toMs(r.registeredAt); if (!isNaN(ms)) { var mo = monthOf(ms); months[mo] = (months[mo] || 0) + 1; }
    });
    var beneficiaries = {
      households: hh, members: members, avgFamilySize: hh ? Math.round(members / hh * 10) / 10 : 0,
      eligible: eligible, pendingApproval: pendingApproval, revoked: revoked, idVerified: idv, idVerifiedPct: pct(idv, hh),
      vulnerable: vulnerable, vulnerablePct: pct(vulnerable, hh), byCategory: byCat,
      registrationsByMonth: Object.keys(months).sort().slice(-6).map(function (m) { return { month: m, count: months[m] }; })
    };

    // puroks (1-5 only; anything else is "no valid purok")
    var prow = {}; PUROKS.forEach(function (p) { prow[p] = { purok: p, households: 0, members: 0, eligible: 0, served: 0, vulnerable: 0 }; });
    var none = { households: 0, members: 0 };
    residents.forEach(function (r) {
      var p = purokOf(r), m = Math.max(1, parseInt(r.familySize, 10) || 1);
      if (!p) { none.households++; none.members += m; return; }
      var o = prow[p]; o.households++; o.members += m;
      if (r.eligible && !r.revoked) o.eligible++; if (servedIds[r.id]) o.served++; if ((r.vulnerabilityStatus || 'none') !== 'none') o.vulnerable++;
    });
    var prows = PUROKS.map(function (p) {
      var o = prow[p], target = Math.max(o.eligible, o.served);
      return { purok: p, households: o.households, members: o.members, sharePct: pct(o.households, hh), eligible: o.eligible, served: o.served,
        coveragePct: pct(o.served, target), vulnerable: o.vulnerable, vulnerablePct: pct(o.vulnerable, o.households) };
    });
    var puroks = { rows: prows, noValidPurok: none, total: hh };

    // inventory (quantities are only ever summed within the same unit)
    var units = {}, cats = {}, low = [], expired = [], soon = [], good = 0, noExp = 0, out = 0;
    inventory.forEach(function (it) {
      var tot = num(it.totalQty), rem = num(it.remainingQty), u = safeText(it.unit, 20) || 'unit';
      var o = units[u] || (units[u] = { unit: u, items: 0, total: 0, remaining: 0 }); o.items++; o.total += tot; o.remaining += rem;
      var c = safeText(it.category, 20) || 'other'; cats[c] = (cats[c] || 0) + 1;
      var rp = tot > 0 ? Math.round(rem / tot * 100) : 0;
      if (rem === 0) out++;
      if (rem === 0 || rp <= LOW_PCT) low.push({ name: safeText(it.name), unit: u, remaining: rem, total: tot, remainingPct: rp });
      var es = expiryStatus(it, today), row = { name: safeText(it.name), unit: u, remaining: rem, expirationDate: it.expirationDate, days: es.days };
      if (es.status === 'expired') expired.push(row); else if (es.status === 'expiring') soon.push(row); else if (es.status === 'good') good++; else noExp++;
    });
    soon.sort(function (a, b) { return a.days - b.days; }); expired.sort(function (a, b) { return a.days - b.days; });
    var unitRows = Object.keys(units).sort().map(function (u) { var o = units[u]; return { unit: o.unit, items: o.items, total: o.total, remaining: o.remaining, distributed: o.total - o.remaining, remainingPct: pct(o.remaining, o.total) }; });
    var inv = {
      items: inventory.length, outOfStock: out, byUnit: unitRows, byCategory: cats, lowStock: low,
      expiry: { expired: expired, expiringSoon: soon, good: good, noExpiryDate: noExp, soonDays: SOON_DAYS }
    };

    // distribution
    var evCount = { total: events.length, distribution: 0, completed: 0, ongoing: 0, upcoming: 0, cancelled: 0 }, perEvent = [];
    events.forEach(function (ev) {
      if (ev.category === 'distribution') {
        evCount.distribution++;
        if (evCount[ev.status] != null) evCount[ev.status]++;
        var tgt = residents.filter(function (r) { return r.eligible && !r.revoked && inTarget(r, ev); }).length, got = claimsByEvent[ev.id] || 0;
        perEvent.push({ title: safeText(ev.title), date: String(ev.eventDate || '').slice(0, 10), status: ev.status, claimed: got, targetEligible: tgt, coveragePct: pct(got, Math.max(tgt, got)) });
      }
    });
    perEvent.sort(function (a, b) { return a.date < b.date ? 1 : -1; });
    var byDate = {}; claimRows.forEach(function (c) { if (!isNaN(c.ms)) { var d = dayOf(c.ms); byDate[d] = (byDate[d] || 0) + 1; } });
    var last14 = []; for (var i = 13; i >= 0; i--) { var d = addDays(today, -i); last14.push({ date: d, count: byDate[d] || 0 }); }
    var daysWithClaims = Object.keys(byDate).length, last7 = 0, prev7 = 0;
    last14.forEach(function (x, k) { if (k >= 7) last7 += x.count; else prev7 += x.count; });
    var scans = { total: logs.length, success: 0, duplicate: 0, rejected: 0 };
    logs.forEach(function (l) { if (l.result === 'success') scans.success++; else if (l.result === 'duplicate') scans.duplicate++; else scans.rejected++; });
    scans.rejectedPct = pct(scans.rejected + scans.duplicate, scans.total);
    var outItems = {}; moves.forEach(function (m) { if (m.type === 'out') { var k = safeText(m.itemName) + '|' + (safeText(m.unit, 20) || ''); outItems[k] = (outItems[k] || 0) + num(m.qty); } });
    var distributedItems = Object.keys(outItems).map(function (k) { return { item: k.split('|')[0], qty: outItems[k] }; }).sort(function (a, b) { return b.qty - a.qty; }).slice(0, 12);
    var distribution = {
      events: evCount, perEvent: perEvent.slice(0, 10),
      claims: { total: claimRows.length, householdsServed: Object.keys(servedIds).filter(function (id) { return residents.some(function (r) { return r.id === id; }); }).length, last14Days: last14, last7: last7, previous7: prev7, daysWithClaims: daysWithClaims },
      scans: scans, itemsDistributed: distributedItems
    };

    // sufficiency: where there is not enough data to say anything useful, the report must say so instead of guessing
    var sufficiency = {
      beneficiaries: { ok: hh > 0, note: hh > 0 ? '' : 'No households are registered yet.' },
      puroks: { ok: hh > 0, note: hh > 0 ? '' : 'No households are registered yet.' },
      inventory: { ok: inventory.length > 0, note: inventory.length ? '' : 'No inventory items are recorded.' },
      distribution: { ok: evCount.distribution > 0 || claimRows.length > 0, note: (evCount.distribution > 0 || claimRows.length > 0) ? '' : 'No distribution events or claims are recorded yet.' },
      trend: { ok: claimRows.length >= 5 && daysWithClaims >= 2, note: (claimRows.length >= 5 && daysWithClaims >= 2) ? '' : 'Fewer than 5 claims on fewer than 2 different days: a distribution trend cannot be determined.' }
    };

    var stats = { meta: { todayStr: today, generatedAtMs: nowMs, barangay: opts.barangay || 'Barangay Sta. Fe, San Marcelino, Zambales', lowStockPct: LOW_PCT, soonDays: SOON_DAYS },
      beneficiaries: beneficiaries, puroks: puroks, inventory: inv, distribution: distribution, sufficiency: sufficiency };
    var invById = {}; inventory.forEach(function (i) { if (i && i.id) invById[i.id] = i; });
    inv.possibleShortages = shortages(events, residents, claimsByEvent, invById, claims);
    stats.checks = checks(stats);
    return stats;
  }

  // ── rule-based checks (deterministic; NOT AI) ───────────────────────────
  function names(list, n) { return list.slice(0, n || 4).map(function (x) { return x.name; }).join(', ') + (list.length > (n || 4) ? ' and ' + (list.length - (n || 4)) + ' more' : ''); }
  /** Items still needed by upcoming/ongoing distributions (per-household quantity x eligible households not yet served) vs what is in stock. */
  function shortages(events, residents, claimsByEvent, invById, claimsByEventMap) {
    var need = {}, label = {};
    claimsByEventMap = claimsByEventMap || {};
    events.forEach(function (ev) {
      if (ev.category !== 'distribution' || (ev.status !== 'upcoming' && ev.status !== 'ongoing') || !ev.items) return;
      var targeted = residents.filter(function (r) { return r.eligible && !r.revoked && inTarget(r, ev); });
      var totalUnitsNeeded;
      if (ev.rationingMode === 'tiered') {
        var evClaims = claimsByEventMap[ev.id] || {};
        totalUnitsNeeded = targeted.reduce(function (sum, r) {
          return evClaims[r.id] ? sum : sum + rationMultiplier(r.familySize, 'tiered');
        }, 0);
      } else {
        totalUnitsNeeded = Math.max(0, targeted.length - (claimsByEvent[ev.id] || 0));
      }
      Object.keys(ev.items).forEach(function (k) { var it = ev.items[k] || {}; need[k] = (need[k] || 0) + totalUnitsNeeded * num(it.qty); label[k] = { name: safeText(it.name), unit: safeText(it.unit, 20) }; });
    });
    return Object.keys(need).filter(function (k) { return invById[k] && need[k] > num(invById[k].remainingQty); })
      .map(function (k) { return { name: label[k].name, unit: label[k].unit, need: need[k], remaining: num(invById[k].remainingQty) }; });
  }
  function checks(s) {
    var c = [], B = s.beneficiaries, I = s.inventory, D = s.distribution, P = s.puroks;
    function add(sev, area, id, text) { c.push({ severity: sev, area: area, id: id, text: text }); }
    if (I.expiry.expired.length) add('critical', 'inventory', 'expired', I.expiry.expired.length + ' item(s) are past their expiration date and should not be distributed: ' + names(I.expiry.expired) + '.');
    if (I.expiry.expiringSoon.length) add('warning', 'inventory', 'expiring', I.expiry.expiringSoon.length + ' item(s) expire within ' + I.expiry.soonDays + ' days: ' + names(I.expiry.expiringSoon) + '.');
    var empty = I.lowStock.filter(function (x) { return x.remaining === 0; }), low = I.lowStock.filter(function (x) { return x.remaining > 0; });
    if (empty.length) add('critical', 'inventory', 'out', empty.length + ' item(s) are out of stock: ' + names(empty) + '.');
    if (low.length) add('warning', 'inventory', 'low', low.length + ' item(s) are at or below ' + s.meta.lowStockPct + '% of their stock: ' + names(low) + '.');
    I.possibleShortages.forEach(function (x) { add('warning', 'inventory', 'short', 'Possible shortage for planned distributions: ' + x.name + ' needs about ' + x.need + ' ' + x.unit + ' but only ' + x.remaining + ' remain.'); });
    if (B.pendingApproval > 0) add('info', 'beneficiaries', 'pending', B.pendingApproval + ' household(s) are still waiting for approval.');
    if (B.households > 0 && B.idVerifiedPct < 50) add('warning', 'beneficiaries', 'idlow', 'Only ' + B.idVerifiedPct + '% of registered households have a verified ID.');
    if (P.noValidPurok.households > 0) add('warning', 'puroks', 'nopurok', P.noValidPurok.households + ' household(s) have no valid purok (only Purok 1–5 are allowed) and are left out of the purok figures.');
    var anyDone = D.events.completed > 0 || D.claims.total > 0;
    if (anyDone) P.rows.forEach(function (r) {
      if (r.eligible > 0 && r.served === 0) add('warning', 'puroks', 'uncovered-' + r.purok.slice(-1), r.purok + ': none of its ' + r.eligible + ' eligible household(s) have received relief yet.');
    });
    if (D.scans.total >= 10 && D.scans.rejectedPct >= 20) add('info', 'distribution', 'rejects', D.scans.rejectedPct + '% of QR scans were rejected or duplicates (' + (D.scans.rejected + D.scans.duplicate) + ' of ' + D.scans.total + ').');
    if (!s.sufficiency.distribution.ok && B.households > 0) add('info', 'distribution', 'nodist', 'No distribution has been recorded yet.');
    return c;
  }

  /** The part of the statistics that belongs to one report type (always includes meta, sufficiency and the relevant checks). */
  function forReport(stats, type) {
    var rt = isReportType(type) ? REPORT_TYPES[type] : null; if (!rt) return null;
    var out = { meta: stats.meta, sufficiency: {} };
    rt.sections.forEach(function (k) { out[k] = stats[k]; out.sufficiency[k] = stats.sufficiency[k]; });
    if (rt.sections.indexOf('distribution') !== -1) out.sufficiency.trend = stats.sufficiency.trend;
    out.checks = stats.checks.filter(function (c) { return rt.sections.indexOf(c.area) !== -1; });
    return out;
  }

  return { PUROKS: PUROKS, SITIOS_BY_PUROK: SITIOS_BY_PUROK, CATEGORIES: CATEGORIES, REPORT_TYPES: REPORT_TYPES, SOON_DAYS: SOON_DAYS, build: build, forReport: forReport, isReportType: isReportType, purokOf: purokOf, sitioOf: sitioOf, canonicalSitio: canonicalSitio, residentTags: residentTags, rationMultiplier: rationMultiplier, expiryStatus: expiryStatus, cleanExpiry: cleanExpiry, inTarget: inTarget, safeText: safeText, dayOf: dayOf };
});
