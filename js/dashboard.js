/**
 * ReliefTrack Dashboard (hardened build)
 * - Staff must be signed in with Firebase Auth AND have an approved /staff/{uid} profile.
 * - Roles are enforced by the database Security Rules; hiding buttons here is only a convenience.
 * - Claims are per distribution event and written through claimRelief() (atomic, duplicate-proof).
 */
(function () {
  'use strict';
  var rootEl = document.documentElement;
  rootEl.style.visibility = 'hidden'; // nothing is shown until the session is verified

  requireStaff().then(function (profile) {
    if (!profile) { location.replace('staff-login.html'); return; }
    try { init(profile); } catch (e) { console.error(e); }
    rootEl.style.visibility = '';
  }).catch(function (e) { console.error(e); location.replace('staff-login.html'); });

  function init(profile) {
    var adminName = profile.name, role = profile.role;
    var isAdmin = role === 'admin' || role === 'sysadmin', isSys = role === 'sysadmin';
    var $ = function (id) { return document.getElementById(id); };

    var roleAccess = {
      staff:    ['dashboard', 'residents', 'scanner', 'inventory'],
      admin:    ['dashboard', 'residents', 'pending-verifications', 'scanner', 'inventory', 'events', 'announcements', 'sms', 'ai', 'insights', 'reports', 'eligibility'],
      sysadmin: ['dashboard', 'residents', 'pending-verifications', 'scanner', 'inventory', 'events', 'announcements', 'sms', 'ai', 'insights', 'reports', 'eligibility', 'users', 'audit']
    };
    var allowed = roleAccess[role] || roleAccess.staff;
    document.querySelectorAll('.nl[data-section], .mm-link[data-section]').forEach(function (b) { if (allowed.indexOf(b.dataset.section) === -1) b.style.display = 'none'; });
    document.querySelectorAll('[data-admin-only]').forEach(function (el) { if (!isAdmin) el.hidden = true; });
    document.querySelectorAll('[data-sysadmin-only]').forEach(function (el) { if (!isSys) el.hidden = true; });

    // ── State ────────────────────────────────────────────────
    var allResidents = [], allScanLogs = [], allInventory = [], allAnnouncements = [], allEvents = [], allClaims = {}, allSmsLogs = [];
    var sessionScans = [], scanning = false, qrScanner = null, scanBusy = false, lastText = '', lastTextAt = 0;
    var resFilter = 'all', resSearch = '', resPurok = 'all', resSitio = 'all', evtFilter = 'all', currentModalResId = null;
    var activeEventId = sessionStorage.getItem('rtActiveEvent') || '', offClaims = null;
    var dupCounts = {}, evtQtyDraft = {};
    var unsubs = [];

    var overlay = $('loadingOverlay'), overlayTxt = $('loadingTxt');
    function setLoading(s, t) { overlayTxt.textContent = t || 'Loading...'; overlay.style.display = s ? 'flex' : 'none'; }

    var VSTATUS     = { none: 'None', indigent: 'Indigent', pwd: 'PWD', senior: 'Senior', disaster: 'Disaster' };
    var CATICONS    = { general: '📢', schedule: '📅', advisory: '⚠️', eligibility: '📋' };
    var EVTICONS    = { distribution: '🎁', meeting: '📋', advisory: '⚠️', other: '📌' };
    var ROLE_LABELS = { staff: 'Staff', admin: 'Admin', sysadmin: 'Sysadmin' };
    // Top-bar identity chip (presentation only)
    try {
      var PLAIN_ROLES = { staff: 'Relief Staff', admin: 'Barangay Admin', sysadmin: 'System Administrator' };
      if ($('userName')) $('userName').textContent = adminName || 'Admin';
      if ($('userRole')) $('userRole').textContent = PLAIN_ROLES[role] || role;
      if ($('userAvatar')) $('userAvatar').textContent = String(adminName || 'A').trim().charAt(0) || 'A';
    } catch (e) { /* cosmetic only */ }

    function fmtDate(v) {
      if (!v) return '—';
      var d = new Date(v); if (isNaN(d)) return '—';
      return d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    }
    function formatTime12(t) { if (!t) return ''; var p = t.split(':'), h = parseInt(p[0], 10), ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return h + ':' + p[1] + ' ' + ap; }
    function fmtEventDate(d, t) {
      if (!d) return '—';
      var dt = new Date(d + 'T' + (t || '00:00'));
      return dt.toLocaleDateString('en-PH', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) + (t ? ' · ' + formatTime12(t) : '');
    }
    function countUp(id, t) {
      var el = $(id); if (!el) return;
      if (el._iv && el._target === t) return;
      el._target = t;
      clearInterval(el._iv);
      var c = parseInt(el.textContent, 10) || 0, step = Math.max(1, Math.ceil(Math.abs(t - c) / 20));
      if (c === t) { el._iv = null; return; }
      el._iv = setInterval(function () { c = c < t ? Math.min(c + step, t) : Math.max(c - step, t); el.textContent = c; if (c === t) { clearInterval(el._iv); el._iv = null; } }, 25);
    }
    function activeEvent() { return allEvents.find(function (e) { return e.id === activeEventId; }) || null; }
    function errText(e) {
      var c = (e && e.code) || '', m = (e && e.message) || '';
      if (c === 'relief/id-required') return 'This resident’s ID must be verified first (Eligibility settings require it).';
      if (c === 'relief/event-has-claims') return 'Cannot delete this event: relief goods have already been claimed by residents for this event. To preserve distribution and inventory audit records, keep it marked as Cancelled or Completed.';
      if (c === 'relief/has-claims')  return 'Cannot delete: there are existing distribution records associated with this entry. If deleting a resident, revoke their eligibility instead.';
      if (c === 'relief/no-items')    return 'A distribution event needs at least one item.';
      if (c === 'relief/bad-date')    return 'Enter a valid expiration date (e.g. 2026-12-31).';
      if (c === 'relief/bad-qty')     return 'Enter a whole number between 1 and 1,000,000.';
      if (c === 'relief/already-imported') return 'The legacy import was already done.';
      if (c === 'relief/claim-exists') return 'A claim exists for this reservation, so it was not released.';
      if (c === 'relief/bad-purok')  return 'Choose a valid purok (Purok 1 to 5).';
      if (c === 'relief/bad-sitio')  return 'Choose a valid Sitio for the selected Purok.';
      if (c === 'relief/bad-event')  return 'Please check the event title, date and time.';
      if (c === 'relief/missing-event' || c === 'relief/missing-resident') return 'That record no longer exists.';
      if (/permission/i.test(c + ' ' + m)) return 'You do not have permission for this action.';
      return 'Something went wrong. Please try again.';
    }
    function run(label, fn, okFn) {
      setLoading(true, label);
      return Promise.resolve().then(fn).then(function (r) { setLoading(false); if (okFn) okFn(r); }).catch(function (e) { console.error(e); setLoading(false); alert(errText(e)); });
    }
    function showDbError(err) {
      var b = $('dbErrorBanner'); if (!b) return;
      b.textContent = '⚠️ ' + ((err && /permission/i.test((err.code || '') + ' ' + (err.message || ''))) ? 'Some data could not be loaded: your account does not have permission. Contact the system administrator.' : 'Connection problem — the data on screen may be out of date.');
      b.classList.add('show');
    }
    function hideDbError() { var b = $('dbErrorBanner'); if (b) b.classList.remove('show'); }
    function track(off) { unsubs.push(off); }

    // ── Navigation ────────────────────────────────────────────
    function showSection(name) {
      if (allowed.indexOf(name) === -1) return;
      document.querySelectorAll('.ds').forEach(function (s) { s.classList.remove('active'); });
      document.querySelectorAll('.nl[data-section]').forEach(function (l) { l.classList.toggle('active', l.dataset.section === name); });
      document.querySelectorAll('.mm-link[data-section]').forEach(function (l) { l.classList.toggle('active', l.dataset.section === name); });
      var sec = $('sec-' + name); if (sec) sec.classList.add('active');
      if (name !== 'scanner' && scanning) stopScan();
      $('mobileMenu').classList.remove('open');
      if (name === 'insights' && window.AiInsights) AiInsights.onShow();
      if (name === 'reports')     renderReports();
      if (name === 'users')       renderUsers();
      if (name === 'audit')       renderAudit();
      if (name === 'eligibility') loadEligibilityCriteria();
      if (name === 'ai')          updateAiStats();
      if (name === 'inventory')   renderMovements();
      if (name === 'scanner')     renderOfflinePanel();
      if (name === 'pending-verifications' || name === 'residents') renderIdVerificationQueue();
      if ((name === 'pending-verifications' || name === 'sms') && isAdmin) { refreshSmsGatewayStatus(); renderSmsLogs(); }
      if (name === 'sms' && isAdmin) { renderSmsBlastEventOptions(); renderSmsBlastAudience(); }
    }
    document.querySelectorAll('.nl[data-section]').forEach(function (b) { b.addEventListener('click', function () { showSection(b.dataset.section); }); });
    document.querySelectorAll('.mm-link[data-section]').forEach(function (l) { l.addEventListener('click', function () { showSection(l.dataset.section); }); });
    $('hamburgerBtn').addEventListener('click', function () { $('mobileMenu').classList.toggle('open'); });

    function cleanup() { unsubs.forEach(function (f) { try { f(); } catch (e) {} }); unsubs = []; if (offClaims) { offClaims(); offClaims = null; } }
    function doLogout() {
      if (scanning) stopScan();
      cleanup();
      staffLogout().catch(function () {}).then(function () { location.href = 'index.html'; });
    }
    $('logoutBtn').addEventListener('click', doLogout);
    $('mobileLogout').addEventListener('click', doLogout);
    window.addEventListener('pagehide', cleanup);
    if ($('rtOfflineStatus')) $('rtOfflineStatus').addEventListener('click', function () { showSection('scanner'); });
    if (typeof getEligibilityCriteria === 'function') getEligibilityCriteria().catch(function () {});

    onConnectionChange(function (online) {
      var b = $('fbStatus'), t = $('fbStatusTxt');
      b.className = 'fb-status ' + (online ? 'fb-online' : 'fb-offline'); t.textContent = online ? 'Live' : 'Offline';
      if (online) hideDbError();
    });

    var phoneMigrationDone = false;
    // ═══ REAL-TIME LISTENERS (each registered once, detached on logout / page close) ═══
    track(onResidentsChange(function (r) {
      allResidents = r.sort(function (a, b) { return new Date(b.registeredAt) - new Date(a.registeredAt); });
      dupCounts = {};
      allResidents.forEach(function (x) { var k = normName(x.name) + '|' + normName(x.address); dupCounts[k] = (dupCounts[k] || 0) + 1; });
      renderDashboard(); renderResidents(); renderSummaryTable(); updateAiStats();
      if (isAdmin) renderSmsBlastAudience();
      if ($('sec-reports') && $('sec-reports').classList.contains('active')) renderReports();
      if (isAdmin && !phoneMigrationDone) {   // give already-registered households a phone-based recovery key (idempotent)
        phoneMigrationDone = true;
        ensurePhoneLookups(allResidents).then(function (res) { if (res.migrated || res.conflicts) console.info('Phone recovery index:', res); }).catch(function (e) { phoneMigrationDone = false; console.warn('Phone recovery migration skipped:', e && e.message); });
      }
    }, showDbError));
    track(onScanLogsChange(function (l) { allScanLogs = l; renderRecentActivity(); renderLogTable(); }, showDbError));
    track(onInventoryChange(function (i) { allInventory = i; renderInventory(); renderScanEventInfo(); renderEvtItemsForm(); renderLowStock(); countUp('statInvItems', i.length); }, showDbError));
    track(onAnnouncementsChange(function (a) { allAnnouncements = a; renderAnnouncements(); }, showDbError));
    track(onEventsChange(function (e) {
      allEvents = e; renderEvents(); renderUpcomingEvents();
      if (isAdmin) renderSmsBlastEventOptions();
      var dist = distEvents();
      if (!activeEventId || !dist.some(function (x) { return x.id === activeEventId; })) setActiveEvent(pickDefaultEvent()); else renderEventSelectors();
    }, showDbError));
    if (isAdmin && typeof onSmsNotificationsChange === 'function') {
      track(onSmsNotificationsChange(function (s) { allSmsLogs = s || []; renderSmsLogs(); }, showDbError));
    }

    // ── Active distribution event & its claims ───────────────
    function distEvents() { return allEvents.filter(function (e) { return e.category === 'distribution'; }).sort(function (a, b) { return String(b.eventDate).localeCompare(String(a.eventDate)); }); }
    function pickDefaultEvent() {
      var d = distEvents();
      var ongoing = d.filter(function (e) { return e.status === 'ongoing'; });
      if (ongoing.length) return ongoing[0].id;
      var upcoming = d.filter(function (e) { return e.status === 'upcoming'; });
      if (upcoming.length) return upcoming[0].id;
      var completed = d.filter(function (e) { return e.status === 'completed'; });
      if (completed.length) return completed[0].id;
      return d.length ? d[0].id : '';
    }
    function setActiveEvent(id) {
      if (id === activeEventId && offClaims) { renderEventSelectors(); return; }
      activeEventId = id || ''; sessionStorage.setItem('rtActiveEvent', activeEventId);
      if (offClaims) { offClaims(); offClaims = null; }
      allClaims = {};
      if (activeEventId) {
        offClaims = onClaimsChange(activeEventId, function (m) { allClaims = m || {}; rerenderClaimViews(); }, showDbError);
      }
      renderEventSelectors(); rerenderClaimViews();
    }
    function rerenderClaimViews() {
      renderDashboard(); renderResidents(); renderSummaryTable(); renderScanEventInfo(); updateAiStats();
      if ($('sec-reports') && $('sec-reports').classList.contains('active')) renderReports();
    }
    function renderEventSelectors() {
      var d = distEvents(), labels = { upcoming: 'upcoming', ongoing: 'ONGOING', completed: 'completed', cancelled: 'cancelled' };
      var html = d.length ? d.map(function (e) { return '<option value="' + esc(e.id) + '"' + (e.id === activeEventId ? ' selected' : '') + '>' + esc(e.title) + ' (' + (labels[e.status] || e.status) + ')</option>'; }).join('') : '<option value="">No distribution event yet</option>';
      ['dashEventSel', 'scanEventSel'].forEach(function (id) { var s = $(id); if (s) s.innerHTML = html; });
      ['repDemoEventSel', 'repRdsEventSel'].forEach(function (id) {
        var s = $(id); if (!s) return;
        var prev = s.value;
        var hasPrev = prev && d.some(function (e) { return e.id === prev; });
        var selId = hasPrev ? prev : activeEventId;
        s.innerHTML = d.length ? d.map(function (e) { return '<option value="' + esc(e.id) + '"' + (e.id === selId ? ' selected' : '') + '>' + esc(e.title) + ' (' + (labels[e.status] || e.status) + ')</option>'; }).join('') : '<option value="">No distribution event yet</option>';
      });
    }
    ['dashEventSel', 'scanEventSel'].forEach(function (id) { $(id).addEventListener('change', function (e) { setActiveEvent(e.target.value); }); });

    // ═══ DASHBOARD ═══
    function renderDashboard() {
      var s = computeStats(allResidents, allClaims), ev = activeEvent();
      var noActiveDist = !ev || ev.status === 'cancelled' || ev.status === 'completed';
      var pendingDist = noActiveDist ? 0 : s.pending;
      var progPct = (!ev || ev.status === 'cancelled') ? 0 : s.pct;
      countUp('statTotal', s.total); countUp('statDist', s.distributed); countUp('statPend', pendingDist); countUp('statElig', s.eligible);
      countUp('statMembers', s.totalMembers); countUp('statIdVerified', s.idVerified);
      var bar = $('progressBar'); if (bar) bar.style.width = progPct + '%';
      var pct = $('progressPct'); if (pct) pct.textContent = progPct + '%';
      var pl = $('progressLabel');
      if (pl) {
        if (!ev) pl.textContent = 'Distribution Progress (no event selected)';
        else if (ev.status === 'cancelled') pl.textContent = 'Distribution Cancelled — ' + ev.title;
        else if (ev.status === 'completed') pl.textContent = 'Distribution Completed — ' + ev.title;
        else pl.textContent = 'Distribution Progress — ' + ev.title;
      }
      var sub = $('dashSubtitle'); if (sub) sub.textContent = 'Welcome, ' + adminName + ' (' + (ROLE_LABELS[role] || role) + ') — ' + s.total + ' households registered';
      renderPurokCounts();
      var pa = $('pendingApprovalAlert');
      if (pa) { if (isAdmin && s.pendingApproval > 0) { pa.style.display = 'flex'; pa.querySelector('.pa-count').textContent = s.pendingApproval; } else pa.style.display = 'none'; }
    }
    function renderPurokCounts() {
      var tb = $('purokTbody'); if (!tb) return;
      var c = countByPurok(allResidents);
      $('purokTotalBadge').textContent = c.total + (c.total === 1 ? ' resident' : ' residents');
      $('purokTotal').textContent = c.total; $('purokMembers').textContent = c.totalMembers;
      if (!c.total) { tb.innerHTML = '<tr class="es"><td colspan="4">No residents registered yet.</td></tr>'; return; }
      var bad = c.rows.filter(function (r) { return r.purok === 'Unassigned'; })[0], nt = $('purokNotice');
      var badSitioCount = typeof sitioOf === 'function' ? allResidents.filter(function (r) { return purokOf(r) && !sitioOf(r); }).length : 0;
      if (nt) {
        var hasNotice = (bad && bad.residents) || badSitioCount > 0;
        nt.hidden = !hasNotice;
        if (hasNotice) {
          var noticeParts = [];
          if (bad && bad.residents) noticeParts.push(bad.residents + (bad.residents === 1 ? ' household has' : ' households have') + ' no valid purok (only Purok 1–5 are allowed) <button type="button" id="purokFixBtn">Review now</button>');
          if (badSitioCount > 0) noticeParts.push(badSitioCount + (badSitioCount === 1 ? ' household has' : ' households have') + ' an unmapped or invalid Sitio flagged for review <button type="button" id="sitioFixBtn">Review Sitios</button>');
          nt.innerHTML = noticeParts.join(' &nbsp;|&nbsp; ');
          var fb = $('purokFixBtn'); if (fb) fb.onclick = function () { resPurok = 'none'; $('resPurokFilter').value = 'none'; resSitio = populateSitioFilterSelect($('resSitioFilter'), 'none', 'all', 'No valid sitio'); showSection('residents'); renderResidents(); };
          var sfb = $('sitioFixBtn'); if (sfb) sfb.onclick = function () { resPurok = 'all'; $('resPurokFilter').value = 'all'; resSitio = populateSitioFilterSelect($('resSitioFilter'), 'all', 'none', 'No valid sitio'); showSection('residents'); renderResidents(); };
        }
      }
      tb.innerHTML = c.rows.filter(function (r) { return r.residents > 0 || PUROK_OPTIONS.indexOf(r.purok) !== -1; }).map(function (r) {
        var pct = Math.round(r.residents / c.total * 100);
        return '<tr><td><strong>' + esc(r.purok === 'Unassigned' ? 'No valid purok' : r.purok) + '</strong></td><td><strong>' + r.residents + '</strong></td><td>' + r.members + '</td>' +
          '<td><div class="purok-bar"><span style="width:' + pct + '%"></span></div><small>' + pct + '%</small></td></tr>';
      }).join('');
      var sw = $('sitioSummaryWrap');
      if (sw && typeof countBySitio === 'function') {
        var cs = countBySitio(allResidents);
        sw.innerHTML = '<div style="font-weight:800;color:var(--g2);margin-bottom:6px;">Sitio Breakdown by Purok</div>' +
          '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:8px;">' +
          cs.groups.map(function (g) {
            var lines = g.sitios.map(function (s) {
              return '<div>' + esc(s.sitio) + ': <strong>' + s.residents + '</strong>' + (s.members ? ' <small style="color:var(--text-muted);">(' + s.members + 'm)</small>' : '') + '</div>';
            }).join('');
            if (g.unassigned) lines += '<div style="color:#8a5500;">Needs Review / Unassigned Sitio: <strong>' + g.unassigned + '</strong></div>';
            return '<div style="background:#fff;border:1px solid #e1eed6;border-radius:8px;padding:7px 10px;"><div style="font-weight:800;color:var(--g3);margin-bottom:3px;">' + esc(g.purok) + '</div>' + lines + '</div>';
          }).join('') +
          '</div>';
      }
    }
    $('pendingApprovalAlert').addEventListener('click', function () { showSection('pending-verifications'); });

    function resultBadge(l) {
      if (l.result === 'success')   return '<span class="ba bok">✅ Distributed</span>';
      if (l.result === 'duplicate') return '<span class="ba bdu">⚠️ Duplicate</span>';
      return '<span class="ba ber" title="' + esc(l.reason || '') + '">⛔ Rejected</span>';
    }
    // ── Distribution Overview chart (successful distributions per day, last 7 days) ──
    function renderDistChart() {
      var host = $('distChart'); if (!host) return;
      var days = [], i;
      for (i = 6; i >= 0; i--) { var d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i); days.push({ t: d.getTime(), label: d.toLocaleDateString('en-PH', { weekday: 'short' }), n: 0 }); }
      allScanLogs.forEach(function (l) {
        if (l.result !== 'success') return;
        var x = new Date(l.scannedAt); if (isNaN(x)) return; x.setHours(0, 0, 0, 0);
        for (var k = 0; k < days.length; k++) if (days[k].t === x.getTime()) { days[k].n++; break; }
      });
      var max = Math.max.apply(null, days.map(function (x) { return x.n; }));
      if (!max) { host.innerHTML = '<div class="chart-empty">No distributions recorded in the last 7 days.</div>'; return; }
      var top = max <= 4 ? 4 : Math.ceil(max / 4) * 4, W = 420, H = 210, L = 34, B = 26, T = 10, ph = H - B - T, bw = (W - L - 8) / 7, out = '';
      for (i = 0; i <= 4; i++) {
        var y = T + ph - (ph * i / 4);
        out += '<line x1="' + L + '" x2="' + W + '" y1="' + y + '" y2="' + y + '" stroke="#e1eed4"/><text x="' + (L - 6) + '" y="' + (y + 3) + '" font-size="10" fill="#5a7a40" text-anchor="end">' + Math.round(top * i / 4) + '</text>';
      }
      days.forEach(function (x, idx) {
        var h = ph * x.n / top, bx = L + idx * bw + bw * 0.2, w = bw * 0.6;
        out += '<rect x="' + bx + '" y="' + (T + ph - h) + '" width="' + w + '" height="' + h + '" rx="4" fill="' + (idx === 6 ? '#3d7a26' : '#6ec247') + '"><title>' + x.label + ': ' + x.n + ' claim(s)</title></rect>' +
               '<text x="' + (bx + w / 2) + '" y="' + (H - 8) + '" font-size="10" fill="#5a7a40" text-anchor="middle">' + x.label + '</text>';
      });
      host.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Successful distributions per day, last 7 days">' + out + '</svg>';
    }
    function renderRecentActivity() {
      var tbody = $('recentTbody'), badge = $('recentBadge'); if (!tbody) return;
      try { renderDistChart(); } catch (e) { /* chart is cosmetic */ }
      var okCount = allScanLogs.filter(function (l) { return l.result === 'success'; }).length;
      badge.textContent = okCount + ' distributions · ' + allScanLogs.length + ' scans';
      var recent = allScanLogs.slice(0, 10);
      if (!recent.length) { tbody.innerHTML = '<tr class="es"><td colspan="7">No recent scans.</td></tr>'; return; }
      tbody.innerHTML = recent.map(function (l, i) {
        return '<tr><td>' + (i + 1) + '</td><td><strong>' + esc(l.name) + '</strong></td><td>' + esc(l.address) + '</td><td>' + (l.familySize || 1) + ' member(s)</td><td>' + esc(l.scannedBy) + '</td><td>' + fmtDate(l.scannedAt) + '</td><td>' + resultBadge(l) + '</td></tr>';
      }).join('');
    }
    function renderUpcomingEvents() {
      var wrap = $('upcomingEventsList'), badge = $('upcomingBadge'); if (!wrap) return;
      var today = new Date(); today.setHours(0, 0, 0, 0);
      var up = allEvents.filter(function (e) { return e.status === 'upcoming' && new Date(e.eventDate + 'T00:00') >= today; }).slice(0, 3);
      badge.textContent = up.length + ' upcoming';
      if (!up.length) { wrap.innerHTML = '<p style="font-size:.78rem;color:var(--text-muted);font-style:italic;padding:4px 0;">No upcoming events scheduled.</p>'; return; }
      wrap.innerHTML = up.map(function (e) {
        return '<div style="display:flex;align-items:center;gap:12px;padding:8px 0;border-bottom:1px solid #f4f9ef;"><span style="font-size:1.2rem;">' + (EVTICONS[e.category] || '📌') + '</span>' +
          '<div style="flex:1;"><div style="font-size:.82rem;font-weight:700;color:var(--g2);">' + esc(e.title) + '</div><div style="font-size:.7rem;color:var(--text-muted);">' + esc(fmtEventDate(e.eventDate, e.eventTime)) + ' · ' + esc(e.location) + '</div></div><span class="ev-status-badge evs-upcoming">Upcoming</span></div>';
      }).join('');
    }
    function renderLowStock() {
      var el = $('lowStockAlert'); if (!el) return;
      var low = allInventory.filter(function (i) { return i.totalQty > 0 && (i.remainingQty / i.totalQty) <= 0.2; });
      if (!low.length) { el.style.display = 'none'; return; }
      el.style.display = 'block';
      el.textContent = '⚠️ Low stock: ' + low.map(function (i) { return i.name + ' (' + i.remainingQty + '/' + i.totalQty + ' ' + i.unit + ')'; }).join(', ');
    }

    // ═══ RESIDENTS ═══
    function sitioListForFilter(purokVal) {
      if (purokVal === 'none') return [];
      if (!purokVal || purokVal === 'all') return typeof allSitioOptions === 'function' ? allSitioOptions() : [];
      return typeof sitiosForPurok === 'function' ? sitiosForPurok(purokVal) : [];
    }
    function populateSitioFilterSelect(el, purokVal, currentVal, noneLabel) {
      if (!el) return 'all';
      var list = sitioListForFilter(purokVal);
      var html = '<option value="all">All Sitios</option>' +
        list.map(function (st) { return '<option value="' + esc(st) + '">' + esc(st) + '</option>'; }).join('') +
        '<option value="none">' + esc(noneLabel || 'No valid sitio') + '</option>';
      el.innerHTML = html;
      var validVals = ['all', 'none'].concat(list);
      var nextVal = validVals.indexOf(currentVal) !== -1 ? currentVal : 'all';
      el.value = nextVal;
      return nextVal;
    }
    $('resSearch').addEventListener('input', function (e) { resSearch = e.target.value.toLowerCase(); renderResidents(); });
    $('resPurokFilter').addEventListener('change', function (e) {
      resPurok = e.target.value;
      resSitio = populateSitioFilterSelect($('resSitioFilter'), resPurok, resSitio, 'No valid sitio');
      renderResidents();
    });
    if ($('resSitioFilter')) {
      populateSitioFilterSelect($('resSitioFilter'), resPurok, resSitio, 'No valid sitio');
      $('resSitioFilter').addEventListener('change', function (e) { resSitio = e.target.value; renderResidents(); });
    }
    var filterMap = { filterAll: 'all', filterPend: 'pending', filterDist: 'distributed', filterElig: 'eligible', filterInelig: 'ineligible', filterNoId: 'noid', filterIndig: 'indigent', filterPWD: 'pwd', filterSenior: 'senior' };
    Object.keys(filterMap).forEach(function (id) {
      var btn = $(id); if (!btn) return;
      btn.addEventListener('click', function () {
        resFilter = filterMap[id];
        Object.keys(filterMap).forEach(function (bid) { var b = $(bid); if (b) { b.style.background = ''; b.style.color = ''; } });
        btn.style.background = 'var(--g4)'; btn.style.color = '#fff'; renderResidents();
      });
    });
    function actBtn(act, id, label, style, cls) { return '<button class="tbn' + (cls ? ' ' + cls : '') + '"' + (style ? ' style="' + style + '"' : '') + ' data-act="' + act + '" data-id="' + esc(id) + '">' + label + '</button>'; }

    function fmtSitioLabel(s) {
      var v = String(s || '').trim();
      if (!v) return '';
      return /^sitio\s+/i.test(v) ? v : ('Sitio ' + v);
    }
    function residentCategoryList(r) {
      return typeof residentTags === 'function' ? residentTags(r) : [(r && r.vulnerabilityStatus) || 'none'];
    }
    function fmtResidentCategories(r) {
      return residentCategoryList(r).map(function (t) { return VSTATUS[t] || t; }).join(', ');
    }
    function residentHasCategory(r, cat) {
      return typeof residentHasTag === 'function' ? residentHasTag(r, cat) : (r && r.vulnerabilityStatus === cat);
    }
    function residentAddrLine(r) {
      var addr = r.address ? esc(r.address) : '';
      var pur = r.purok ? esc(r.purok) : '';
      var sit = (typeof sitioOf === 'function' ? sitioOf(r) : '') || (r.sitio ? String(r.sitio).trim() : '');
      var sitLabel = fmtSitioLabel(sit);
      var prefix = [];
      if (pur && (!addr || addr.toLowerCase().indexOf(pur.toLowerCase()) === -1)) prefix.push(pur);
      if (sitLabel && (!addr || addr.toLowerCase().indexOf(sitLabel.replace(/^sitio\s+/i, '').toLowerCase()) === -1)) prefix.push(esc(sitLabel));
      if (addr && prefix.length) return prefix.join(' · ') + ' · ' + addr;
      return addr || prefix.join(' · ') || '—';
    }
    function photoThumbsHtml(r, w, h) {
      var out = [];
      if (r.idPhoto) out.push('<img src="' + esc(r.idPhoto) + '" style="height:' + h + 'px;width:' + w + 'px;object-fit:cover;border-radius:5px;cursor:pointer;border:1px solid #b8dfa8;" data-act="verify" data-id="' + esc(r.id) + '" title="ID Photo — click to review"/>');
      if (r.selfiePhoto) out.push('<img src="' + esc(r.selfiePhoto) + '" style="height:' + h + 'px;width:' + w + 'px;object-fit:cover;border-radius:5px;cursor:pointer;border:1px solid #8ec8ea;" data-act="verify" data-id="' + esc(r.id) + '" title="Selfie with ID — click to review"/>');
      return out.length ? '<div class="pv-thumbs">' + out.join('') + '</div>' : '<span style="font-size:.68rem;color:var(--text-muted);">Walang litrato</span>';
    }

    function renderIdVerificationQueue() {
      var tbody = $('idVerifyTbody'), badge = $('idVerifyBadge');
      var pvTbody = $('pendingVerifTbody'), pvBadge = $('pendingVerifBadge'), navBadge = $('navPendingBadge');

      var photoQueue = allResidents.filter(function (r) {
        return r.idPhoto && !r.idVerified && !r.revoked && r.idPhotoStatus !== 'rejected';
      });
      var pendingQueue = allResidents.filter(function (r) {
        return (!r.idVerified || !r.eligible) && !r.revoked && r.idPhotoStatus !== 'rejected';
      });

      if (badge) badge.textContent = photoQueue.length + ' pending';
      if (pvBadge) pvBadge.textContent = pendingQueue.length + ' pending';
      if (navBadge) {
        navBadge.textContent = pendingQueue.length;
        navBadge.style.display = pendingQueue.length > 0 ? 'inline-block' : 'none';
      }

      if (tbody) {
        if (!photoQueue.length) {
          tbody.innerHTML = '<tr class="es"><td colspan="8">No pending ID photo submissions.</td></tr>';
        } else {
          tbody.innerHTML = photoQueue.map(function (r, i) {
            var vst = '<span class="ba" style="background:#e8f5e0;color:var(--g3);">' + esc(fmtResidentCategories(r)) + '</span>';
            var thumb = photoThumbsHtml(r, 52, 36);
            var acts = actBtn('verify', r.id, 'Review ID', 'background:#d4eeff;color:#1a6aaa;') + ' ' +
                       actBtn('approveId', r.id, 'Approve', 'background:#d4f4e0;color:#0e7a35;') + ' ' +
                       actBtn('rejectPhoto', r.id, 'Reject', 'background:#ffeaea;color:#cc3030;');
            return '<tr><td>' + (i + 1) + '</td>' +
              '<td><strong>' + esc(r.name) + '</strong><br/><span style="font-size:.65rem;color:var(--text-muted);">' + residentAddrLine(r) + '</span></td>' +
              '<td>' + vst + '</td>' +
              '<td><strong>' + esc(r.idType || 'Valid ID') + '</strong></td>' +
              '<td>' + thumb + '</td>' +
              '<td>' + fmtDate(r.idPhotoSubmittedAt || r.registeredAt) + '</td>' +
              '<td><span class="ba bpd" style="background:#e8f4fc;color:#1a6aaa;">Pending Review</span></td>' +
              '<td style="white-space:nowrap;">' + acts + '</td></tr>';
          }).join('');
        }
      }

      if (pvTbody) {
        if (!pendingQueue.length) {
          pvTbody.innerHTML = '<tr class="es"><td colspan="6">Walang pending na aplikasyon para sa beripikasyon sa kasalukuyan.</td></tr>';
        } else {
          pvTbody.innerHTML = pendingQueue.map(function (r, i) {
            var vst = '<span class="ba" style="background:#e8f5e0;color:var(--g3);">' + esc(fmtResidentCategories(r)) + '</span>';
            var thumb = photoThumbsHtml(r, 56, 40);
            var acts = '<div class="pv-actions">' +
                       actBtn('verify', r.id, 'View ID', 'background:#d4eeff;color:#1a6aaa;font-weight:700;') +
                       actBtn('approveId', r.id, 'Approve &amp; Generate QR', 'background:#27ae60;color:#fff;font-weight:800;') +
                       actBtn('rejectPhoto', r.id, 'Reject', 'background:#ffeaea;color:#c0392b;font-weight:700;') +
                       '</div>';
            return '<tr><td data-label="#">' + (i + 1) + '</td>' +
              '<td data-label="Residente"><strong>' + esc(r.name) + '</strong><br/><span style="font-size:.68rem;color:var(--text-muted);">' + residentAddrLine(r) + '</span><br/><span style="font-size:.68rem;font-weight:700;color:var(--g2);">' + esc(r.contact || '—') + '</span></td>' +
              '<td data-label="Kategorya / ID">' + vst + '<br/><strong style="font-size:.74rem;display:inline-block;margin-top:4px;">' + esc(r.idType || 'Valid ID') + '</strong></td>' +
              '<td data-label="Litrato ng ID">' + thumb + '</td>' +
              '<td data-label="Naisumite / Status"><span style="font-size:.72rem;">' + fmtDate(r.idPhotoSubmittedAt || r.registeredAt) + '</span><br/><span class="ba bpd" style="background:#e8f4fc;color:#1a6aaa;margin-top:4px;display:inline-block;">Pending Verification</span></td>' +
              '<td data-label="Aksyon">' + acts + '</td></tr>';
          }).join('');
        }
      }
    }

    function refreshSmsGatewayStatus() {
      var badges = [$('smsGatewayBadge'), $('smsBlastGatewayBadge')].filter(Boolean);
      var specsEl = $('smsGatewaySpecs');
      if (!badges.length || typeof checkSmsServiceStatus !== 'function') return;
      checkSmsServiceStatus().then(function (st) {
        if (st && st.configured) {
          badges.forEach(function (b) {
            b.className = 'ba bok';
            b.textContent = 'Connected (OpenSMS DITO SIM Gateway)';
          });
          if (specsEl) {
            var extras = [];
            if (st.hasDeviceId) extras.push('Device pinned');
            if (st.simSlot !== null && st.simSlot !== undefined) extras.push('SIM Slot ' + st.simSlot);
            extras.push('Limits: ' + (st.hourlyLimit || 120) + '/hr · ' + (st.dailyCap || 500) + '/day');
            specsEl.textContent = 'OpenSMS v1 · ' + extras.join(' · ');
          }
        } else {
          badges.forEach(function (b) {
            b.className = 'ba bdu';
            b.textContent = (st && st.available) ? 'Not Configured (OPENSMS_API_KEY missing)' : 'Gateway Status Unavailable';
          });
          if (specsEl) specsEl.textContent = (st && st.available) ? 'Add OPENSMS_API_KEY in Netlify/Vercel Environment Variables.' : 'API: /api/send-sms unavailable (requires server deployment).';
        }
      }).catch(function () {
        badges.forEach(function (b) {
          b.className = 'ba bpd';
          b.textContent = 'Offline / Local Mode';
        });
      });
    }

    function renderSmsLogs() {
      var pairs = [
        { tbody: $('smsLogTbody'), badge: $('smsLogBadge') },
        { tbody: $('smsBlastLogTbody'), badge: $('smsBlastLogBadge') }
      ];
      var statusMap = {
        sent_opensms: { cls: 'bok', label: 'Sent (OpenSMS)' },
        processing_opensms: { cls: 'bpd', label: 'Sending on Phone' },
        queued_opensms: { cls: 'bok', label: 'Queued (OpenSMS)' },
        sending: { cls: 'bpd', label: 'Sending...' },
        not_configured: { cls: 'bdu', label: 'API Key Not Set' },
        sent_simulated: { cls: 'bpd', label: 'Logged (Local/Sim)' },
        failed: { cls: 'ber', label: 'Failed' }
      };
      var rowsHtml = allSmsLogs.length ? allSmsLogs.slice(0, 40).map(function (item) {
        var meta = statusMap[item.status] || { cls: 'bpd', label: item.status || 'unknown' };
        var canCheck = !!(item.providerMessageId && (item.status === 'queued_opensms' || item.status === 'processing_opensms'));
        var checkBtn = canCheck
          ? ' <button type="button" class="tbn" data-act="refreshSms" data-id="' + esc(item.id) + '" data-mid="' + esc(item.providerMessageId) + '" style="font-size:.62rem;padding:2px 6px;margin-left:4px;" title="Check delivery status on OpenSMS">↻</button>'
          : '';
        var errNote = item.error ? '<br/><small style="color:#a93226;">' + esc(item.error) + '</small>' : (item.providerMessageId ? '<br/><small style="color:var(--text-muted);">ID: ' + esc(item.providerMessageId) + (item.providerStatus ? ' · ' + esc(item.providerStatus) : '') + '</small>' : '');
        return '<tr><td>' + fmtDate(item.timestamp) + '</td><td><strong>' + esc(item.recipient || '-') + '</strong>' + (item.residentName ? '<br/><small style="color:var(--text-muted);">' + esc(item.residentName) + '</small>' : '') + '</td><td>' + esc(item.type || 'SMS') + '</td><td style="max-width:300px;font-size:.72rem;">' + esc(item.message || '') + '</td><td><span class="ba ' + meta.cls + '">' + esc(meta.label) + '</span>' + checkBtn + errNote + '</td></tr>';
      }).join('') : '<tr class="es"><td colspan="5">No SMS notifications logged yet.</td></tr>';

      pairs.forEach(function (pair) {
        if (pair.badge) pair.badge.textContent = allSmsLogs.length + ' logged';
        if (pair.tbody) pair.tbody.innerHTML = rowsHtml;
      });
    }

    function refreshQueuedSmsStatuses(targets) {
      if (typeof refreshOpenSmsStatus !== 'function') return Promise.resolve();
      var list = (targets || allSmsLogs.filter(function (x) {
        return x && x.providerMessageId && (x.status === 'queued_opensms' || x.status === 'processing_opensms');
      })).slice(0, 15);
      if (!list.length) return Promise.resolve({ checked: 0 });
      var p = Promise.resolve(), checked = 0;
      list.forEach(function (item) {
        p = p.then(function () {
          return refreshOpenSmsStatus(item.id, item.providerMessageId).then(function (res) {
            if (res && res.ok) {
              checked++;
              var cur = allSmsLogs.find(function (x) { return x && x.id === item.id; });
              if (cur) {
                cur.status = res.status || cur.status;
                if (res.providerStatus) cur.providerStatus = res.providerStatus;
                if (res.error !== undefined) cur.error = res.error;
              }
            }
          }).catch(function () {});
        });
      });
      return p.then(function () {
        renderSmsLogs();
        return { checked: checked };
      });
    }

    // ── Targeted SMS Blast (OpenSMS Broadcast) ────────────────
    var smsBlastActiveEvent = null;
    var smsBlastRunning = false;
    var smsBlastCancelFlag = false;

    function populateSmsBlastSitios(purokVal) {
      var sel = $('smsBlastSitio');
      if (!sel) return;
      var list = (!purokVal || purokVal === 'all')
        ? (typeof allSitioOptions === 'function' ? allSitioOptions() : [])
        : (typeof sitiosForPurok === 'function' ? sitiosForPurok(purokVal) : []);
      var prev = sel.value || 'all';
      sel.innerHTML = '<option value="all">All Sitios</option>' +
        list.map(function (st) { return '<option value="' + esc(st) + '">' + esc(st) + '</option>'; }).join('');
      sel.value = (prev === 'all' || list.indexOf(prev) !== -1) ? prev : 'all';
    }

    function renderSmsBlastEventOptions() {
      var sel = $('smsBlastEventSel');
      if (!sel) return;
      var prev = sel.value || '';
      var evs = (allEvents || []).filter(function (e) { return e && (e.status === 'upcoming' || e.status === 'ongoing'); });
      sel.innerHTML = '<option value="">— Custom Filter / Manual Message —</option>' +
        evs.map(function (e) {
          return '<option value="' + esc(e.id) + '">' + esc(e.title) + ' (' + esc(e.eventDate || '') + ' · ' + esc(e.targetPurok || 'all') + ')</option>';
        }).join('');
      if (prev && evs.some(function (e) { return e.id === prev; })) sel.value = prev;
    }

    function computeCurrentBlastAudience() {
      if (typeof getSmsBlastRecipients !== 'function') {
        return { recipients: [], matchedHouseholds: 0, skippedNoPhone: 0, skippedDuplicate: 0 };
      }
      var status = ($('smsBlastStatus') && $('smsBlastStatus').value) || 'eligible';
      var purok = ($('smsBlastPurok') && $('smsBlastPurok').value) || 'all';
      var sitio = ($('smsBlastSitio') && $('smsBlastSitio').value) || 'all';
      var group = ($('smsBlastGroup') && $('smsBlastGroup').value) || 'all';
      if (smsBlastActiveEvent) {
        if (purok === 'all' && smsBlastActiveEvent.targetPurok && smsBlastActiveEvent.targetPurok !== 'all') purok = smsBlastActiveEvent.targetPurok;
        if (sitio === 'all' && smsBlastActiveEvent.targetSitio && smsBlastActiveEvent.targetSitio !== 'all') sitio = smsBlastActiveEvent.targetSitio;
        if (group === 'all' && smsBlastActiveEvent.targetGroup && smsBlastActiveEvent.targetGroup !== 'all') group = smsBlastActiveEvent.targetGroup;
      }
      return getSmsBlastRecipients(allResidents, { status: status, purok: purok, sitio: sitio, group: group });
    }

    function renderSmsBlastAudience() {
      var countBox = $('smsBlastCountBox'), badge = $('smsBlastMatchedBadge'), sendBtn = $('smsBlastSendBtn'), previewList = $('smsBlastPreviewList');
      if (!countBox) return { recipients: [] };
      var res = computeCurrentBlastAudience();
      var n = res.recipients.length;
      if (badge) badge.textContent = n + ' recipient' + (n === 1 ? '' : 's');
      var skipNotes = [];
      if (res.skippedNoPhone) skipNotes.push(res.skippedNoPhone + ' no/invalid mobile');
      if (res.skippedDuplicate) skipNotes.push(res.skippedDuplicate + ' shared/duplicate number');
      countBox.textContent = res.matchedHouseholds + ' household' + (res.matchedHouseholds === 1 ? '' : 's') + ' matched · ' + n + ' unique valid PH mobile number' + (n === 1 ? '' : 's') + (skipNotes.length ? ' (' + skipNotes.join(', ') + ' skipped)' : '');
      if (sendBtn && !smsBlastRunning) {
        sendBtn.textContent = 'Send SMS Blast (' + n + ' recipient' + (n === 1 ? '' : 's') + ')';
        sendBtn.disabled = n === 0;
      }
      if (previewList) {
        previewList.innerHTML = n
          ? res.recipients.slice(0, 60).map(function (r) {
              return '<div style="display:flex;justify-content:space-between;padding:3px 0;border-bottom:1px solid #f0f5ea;"><span><strong>' + esc(r.name) + '</strong> <small style="color:var(--text-muted);">(' + esc([r.purok, r.sitio].filter(Boolean).join(' · ') || 'Sta. Fe') + ')</small></span><span style="font-weight:700;color:var(--g2);">' + esc(r.contact) + '</span></div>';
            }).join('') + (n > 60 ? '<div style="padding-top:5px;color:var(--text-muted);font-style:italic;">...and ' + (n - 60) + ' more recipients</div>' : '')
          : '<span style="color:var(--text-muted);font-style:italic;">No matching households with valid PH mobile numbers.</span>';
      }
      return res;
    }

    function updateSmsBlastCharCount() {
      var msgEl = $('smsBlastMsg'), cntEl = $('smsBlastCharCount');
      if (!msgEl || !cntEl) return;
      var len = msgEl.value.length;
      var segs = len <= 160 ? 1 : Math.ceil(len / 153);
      cntEl.textContent = len + ' / 480 characters · ' + segs + ' SMS segment' + (segs === 1 ? '' : 's');
    }

    function applyEventToSmsBlast(ev) {
      if (!ev) return;
      smsBlastActiveEvent = ev;
      if ($('smsBlastStatus')) $('smsBlastStatus').value = 'eligible';
      var tp = ev.targetPurok || 'all';
      var pkSingle = (tp !== 'all' && tp.indexOf(',') === -1) ? tp : 'all';
      if ($('smsBlastPurok')) $('smsBlastPurok').value = pkSingle;
      populateSmsBlastSitios(pkSingle);
      var ts = ev.targetSitio || 'all';
      var stSingle = (ts !== 'all' && ts.indexOf(',') === -1) ? ts : 'all';
      if ($('smsBlastSitio')) $('smsBlastSitio').value = stSingle;
      var tg = ev.targetGroup || 'all';
      var gpSingle = (tg !== 'all' && tg.indexOf(',') === -1) ? tg : 'all';
      if ($('smsBlastGroup')) $('smsBlastGroup').value = gpSingle;
      if ($('smsBlastMsg') && typeof formatSmsBody === 'function') {
        $('smsBlastMsg').value = formatSmsBody('EVENT', {
          title: ev.title,
          when: fmtEventDate(ev.eventDate, ev.eventTime),
          location: ev.location || 'Barangay Sta. Fe'
        });
        updateSmsBlastCharCount();
      }
      renderSmsBlastAudience();
    }

    if (isAdmin) {
      refreshSmsGatewayStatus();
      populateSmsBlastSitios('all');
    }

    if ($('smsGatewayRecheckBtn')) $('smsGatewayRecheckBtn').addEventListener('click', refreshSmsGatewayStatus);
    if ($('smsRefreshAllBtn')) $('smsRefreshAllBtn').addEventListener('click', function () {
      var b = this; b.disabled = true; b.textContent = 'Checking...';
      refreshQueuedSmsStatuses().then(function () { b.disabled = false; b.textContent = '↻ Refresh Delivery Status'; });
    });
    if ($('smsPendingRefreshBtn')) $('smsPendingRefreshBtn').addEventListener('click', function () {
      var b = this; b.disabled = true; b.textContent = 'Checking...';
      refreshQueuedSmsStatuses().then(function () { b.disabled = false; b.textContent = '↻ Refresh Status'; });
    });

    if ($('smsBlastEventSel')) {
      $('smsBlastEventSel').addEventListener('change', function () {
        var evId = this.value;
        var ev = evId ? allEvents.find(function (x) { return x.id === evId; }) : null;
        if (ev) {
          applyEventToSmsBlast(ev);
        } else {
          smsBlastActiveEvent = null;
          renderSmsBlastAudience();
        }
      });
    }
    if ($('smsBlastPurok')) {
      $('smsBlastPurok').addEventListener('change', function () {
        smsBlastActiveEvent = null;
        populateSmsBlastSitios(this.value);
        renderSmsBlastAudience();
      });
    }
    ['smsBlastStatus', 'smsBlastSitio', 'smsBlastGroup'].forEach(function (id) {
      if ($(id)) $(id).addEventListener('change', function () {
        if (id !== 'smsBlastStatus') smsBlastActiveEvent = null;
        renderSmsBlastAudience();
      });
    });
    if ($('smsBlastPreviewToggle')) {
      $('smsBlastPreviewToggle').addEventListener('click', function () {
        var w = $('smsBlastPreviewWrap');
        if (!w) return;
        var open = w.style.display === 'none' || !w.style.display;
        w.style.display = open ? 'block' : 'none';
        this.textContent = open ? 'Hide Recipients' : 'Preview Recipients';
      });
    }
    if ($('smsBlastMsg')) {
      $('smsBlastMsg').addEventListener('input', updateSmsBlastCharCount);
      updateSmsBlastCharCount();
    }
    document.querySelectorAll('.sms-tpl-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var tpl = btn.dataset.tpl;
        var templates = {
          schedule: 'Barangay Sta. Fe ReliefTrack: Magandang araw! May nakatakdang pamamahagi ng ayuda sa Barangay Hall. Pakidala ang inyong Official QR Pass at Valid ID.',
          verify: 'Barangay Sta. Fe ReliefTrack: Paalala sa mga residenteng nagrehistro: paki-check ang inyong ID verification status sa portal o magsadya sa Barangay Hall.',
          advisory: 'Barangay Sta. Fe Advisory: Magandang araw mga ka-barangay! Pinapayuhan ang lahat na mag-ingat at antabayanan ang mga opisyal na anunsyo ng Barangay.'
        };
        if ($('smsBlastMsg') && templates[tpl]) {
          $('smsBlastMsg').value = templates[tpl];
          updateSmsBlastCharCount();
        }
      });
    });
    if ($('smsBlastCancelBtn')) {
      $('smsBlastCancelBtn').addEventListener('click', function () {
        smsBlastCancelFlag = true;
      });
    }
    if ($('smsBlastSendBtn')) {
      $('smsBlastSendBtn').addEventListener('click', function () {
        if (smsBlastRunning) return;
        var msg = ($('smsBlastMsg') && $('smsBlastMsg').value || '').trim();
        if (!msg) return alert('Please enter an SMS message before sending.');
        var aud = computeCurrentBlastAudience();
        var targets = aud.recipients || [];
        if (!targets.length) return alert('No matching households with valid PH mobile numbers.');
        var evSel = $('smsBlastEventSel') && $('smsBlastEventSel').value;
        var blastType = evSel ? 'EVENT_BLAST' : 'BLAST';
        if (!confirm('Send SMS Blast via OpenSMS to ' + targets.length + ' unique Philippine mobile number(s)?')) return;

        smsBlastRunning = true;
        smsBlastCancelFlag = false;
        var sendBtn = $('smsBlastSendBtn'), cancelBtn = $('smsBlastCancelBtn');
        var progWrap = $('smsBlastProgressWrap'), progBar = $('smsBlastProgressBar'), stEl = $('smsBlastProgressText');
        if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = 'Sending Blast...'; }
        if (cancelBtn) cancelBtn.style.display = 'inline-block';
        if (progWrap) progWrap.style.display = 'block';
        if (progBar) progBar.style.width = '0%';

        var isJsDom = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '');
        var paceMs = (!isJsDom && isSmsGatewayConfigured()) ? 1100 : 0;
        var sentCount = 0, failCount = 0;

        var chain = Promise.resolve();
        targets.forEach(function (rec, idx) {
          chain = chain.then(function () {
            if (smsBlastCancelFlag) return;
            if (stEl) stEl.textContent = 'Sending ' + (idx + 1) + ' of ' + targets.length + ' (' + rec.contact + ')...';
            return triggerSmsNotification(rec.contact, blastType, {
              message: msg,
              residentId: rec.id,
              name: rec.name,
              eventId: evSel || ''
            }).then(function (res) {
              if (res && (res.status === 'queued_opensms' || res.status === 'sent_opensms' || res.status === 'sent_simulated')) {
                sentCount++;
              } else {
                failCount++;
              }
              if (res && res.smsId) {
                var entry = {
                  id: res.smsId,
                  recipient: res.to || rec.contact,
                  residentName: rec.name,
                  type: blastType,
                  message: msg,
                  status: res.status || 'sent_simulated',
                  providerMessageId: res.providerMessageId || '',
                  providerStatus: res.providerStatus || '',
                  error: res.error || '',
                  timestamp: Date.now()
                };
                allSmsLogs = [entry].concat(allSmsLogs.filter(function (x) { return x && x.id !== entry.id; })).slice(0, 60);
                renderSmsLogs();
              }
              if (progBar) progBar.style.width = Math.round(((idx + 1) / targets.length) * 100) + '%';
              if (paceMs > 0 && idx < targets.length - 1 && !smsBlastCancelFlag) {
                return new Promise(function (resolve) { setTimeout(resolve, paceMs); });
              }
            }).catch(function () { failCount++; });
          });
        });

        chain.then(function () {
          smsBlastRunning = false;
          if (cancelBtn) cancelBtn.style.display = 'none';
          if (sendBtn) { sendBtn.disabled = false; }
          renderSmsBlastAudience();
          if (stEl) {
            stEl.textContent = (smsBlastCancelFlag ? 'Stopped: ' : 'Completed: ') + sentCount + ' queued/logged, ' + failCount + ' failed out of ' + targets.length + '.';
          }
        });
      });
    }

    if ($('smsTestBtn')) {
      $('smsTestBtn').addEventListener('click', function () {
        var phoneEl = $('smsTestPhone'), msgEl = $('smsTestMsg'), stEl = $('smsTestStatus'), btn = $('smsTestBtn');
        var rawPhone = phoneEl ? phoneEl.value.trim() : '';
        var e164 = typeof normalizePHPhoneE164 === 'function' ? normalizePHPhoneE164(rawPhone) : rawPhone;
        var msg = (msgEl && msgEl.value.trim()) || 'Barangay Sta. Fe ReliefTrack: Test notification from OpenSMS DITO SIM gateway.';
        if (!e164) {
          if (stEl) { stEl.style.display = 'block'; stEl.style.color = '#b3261e'; stEl.textContent = 'Enter a valid PH mobile number (09XXXXXXXXX or +639XXXXXXXXX).'; }
          return;
        }
        btn.disabled = true; btn.textContent = 'Sending...';
        if (stEl) { stEl.style.display = 'block'; stEl.style.color = 'var(--g3)'; stEl.textContent = 'Dispatching SMS via OpenSMS...'; }
        triggerSmsNotification(e164, 'TEST', { message: msg }).then(function (res) {
          btn.disabled = false; btn.textContent = 'Send SMS';
          if (res && res.smsId) {
            var entry = {
              id: res.smsId,
              recipient: res.to || e164,
              type: 'TEST',
              message: msg,
              status: res.status || 'sent_simulated',
              providerMessageId: res.providerMessageId || '',
              providerStatus: res.providerStatus || '',
              error: res.error || '',
              timestamp: Date.now()
            };
            allSmsLogs = [entry].concat(allSmsLogs.filter(function (x) { return x && x.id !== entry.id; })).slice(0, 60);
            renderSmsLogs();
          }
          if (!stEl) return;
          stEl.style.display = 'block';
          if (res && res.status === 'queued_opensms') {
            stEl.style.color = '#1e7a38';
            stEl.textContent = 'SMS queued via OpenSMS (' + (res.providerMessageId || res.to) + '). Your DITO phone will deliver it shortly.';
            if (msgEl) msgEl.value = '';
          } else if (res && res.status === 'not_configured') {
            stEl.style.color = '#9a6a00';
            stEl.textContent = 'OpenSMS API key not configured on the server (OPENSMS_API_KEY). Logged to SMS history.';
          } else if (res && res.status === 'sent_simulated') {
            stEl.style.color = '#1a6aaa';
            stEl.textContent = 'Logged in local/test mode (requires Firebase Auth + live Netlify/server API to reach OpenSMS).';
          } else {
            stEl.style.color = '#b3261e';
            stEl.textContent = 'SMS dispatch failed: ' + ((res && res.error) || 'Unknown error');
          }
        }).catch(function (err) {
          btn.disabled = false; btn.textContent = 'Send SMS';
          if (stEl) {
            stEl.style.display = 'block';
            stEl.style.color = '#b3261e';
            stEl.textContent = 'SMS dispatch failed: ' + ((err && err.message) || 'Unknown error');
          }
        });
      });
    }

    function renderResidents() {
      renderIdVerificationQueue();
      var tbody = $('resTbody'), badge = $('resBadge'); if (!tbody) return;
      var list = allResidents.slice();
      if (resFilter === 'pending')     list = list.filter(function (r) { return r.eligible && !allClaims[r.id]; });
      if (resFilter === 'distributed') list = list.filter(function (r) { return allClaims[r.id]; });
      if (resFilter === 'eligible')    list = list.filter(function (r) { return r.eligible; });
      if (resFilter === 'ineligible')  list = list.filter(function (r) { return !r.eligible; });
      if (resFilter === 'noid')        list = list.filter(function (r) { return !r.idVerified; });
      if (resFilter === 'indigent' || resFilter === 'pwd' || resFilter === 'senior') list = list.filter(function (r) { return residentHasCategory(r, resFilter); });
      if (resPurok !== 'all') list = list.filter(function (r) { return resPurok === 'none' ? !purokOf(r) : purokOf(r) === resPurok; });
      if (resSitio !== 'all') list = list.filter(function (r) { var s = typeof sitioOf === 'function' ? sitioOf(r) : ''; return resSitio === 'none' ? !s : s === resSitio; });
      if (resSearch) list = list.filter(function (r) {
        var s = typeof sitioOf === 'function' ? sitioOf(r) : (r.sitio || '');
        return [r.name, r.address, r.purok, r.sitio, s, r.contact].some(function (v) { return String(v || '').toLowerCase().indexOf(resSearch) !== -1; });
      });
      badge.textContent = list.length + ' total';
      if (!list.length) { tbody.innerHTML = '<tr class="es"><td colspan="10">No residents found.</td></tr>'; return; }
      var ev = activeEvent(), canClaim = ev && ev.status === 'ongoing';
      tbody.innerHTML = list.map(function (r, i) {
        var dup = dupCounts[normName(r.name) + '|' + normName(r.address)] > 1 ? '<span class="dup-badge" title="Another record has the same name and address">[possible duplicate]</span>' : '';
        var vst = '<span class="ba" style="background:#e8f5e0;color:var(--g3);">' + esc(fmtResidentCategories(r)) + '</span>';
        var idCell;
        if (r.idVerified) idCell = '<span class="ba bok">[✓] Verified</span><br/><span style="font-size:.62rem;color:var(--text-muted);">' + esc(r.idType || 'ID') + '</span>';
        else if (r.idPhoto && r.idPhotoStatus === 'pending') idCell = '<span class="ba bpd" style="background:#e8f4fc;color:#1a6aaa;">[Photo Submitted]</span><br/><span style="font-size:.62rem;color:var(--text-muted);">' + esc(r.idType || 'ID') + '</span>';
        else if (r.idPhotoStatus === 'rejected') idCell = '<span class="ba ber" title="' + esc(r.idPhotoRejectReason || '') + '">[Photo Rejected]</span><br/><span style="font-size:.62rem;color:var(--text-muted);">' + esc(r.idType || 'ID') + '</span>';
        else if (r.idType) idCell = '<span class="ba bpd">[Pending] ' + esc(r.idType) + '</span><br/><span style="font-size:.62rem;color:var(--text-muted);">In-Person Check</span>';
        else idCell = '<span class="ba ber">[No ID]</span>';
        var eligCell;
        if (r.revoked) eligCell = '<span class="ba ber">[Revoked]</span>';
        else if (r.eligible) eligCell = '<span class="ba bok">[Approved]</span><br/><span style="font-size:.62rem;color:var(--text-muted);">by ' + esc(r.approvedBy || 'Admin') + '</span>';
        else eligCell = '<span class="ba bpd">[Pending]</span>';
        var claimed = allClaims[r.id];
        var statusBadge = claimed ? '<span class="ba bok">[Received]</span>' : (r.eligible ? '<span class="ba bpd">[Pending]</span>' : '<span class="ba" style="background:#eee;color:#777;">—</span>');
        var btns = '';
        if (isAdmin) {
          if (!r.idVerified) btns += actBtn('verify', r.id, r.idPhoto ? 'Review Photo' : 'Verify ID', 'background:#d4eeff;color:#1a6aaa;margin-bottom:3px;') + '<br/>';
          btns += !r.eligible ? actBtn('approve', r.id, 'Approve', 'background:#d4f4e0;color:#0e7a35;') : actBtn('revoke', r.id, 'Revoke', 'background:#fff0cc;color:#996600;');
          btns += ' ' + actBtn('portal', r.id, r.qrToken ? 'Reissue QR' : 'Issue QR', 'background:#eee;color:#444;') + ' ' + actBtn('purok', r.id, 'Purok', 'background:#eef5e8;color:#2d5a1b;') + ' ' + actBtn('editDemo', r.id, 'Info / DOB', 'background:#e8f4fc;color:#1a6aaa;');
        }
        if (r.eligible && !claimed && canClaim) btns += ' ' + actBtn('mark', r.id, 'Distribute', '', 'mk');
        if (isAdmin) btns += ' ' + actBtn('del', r.id, 'Delete', '', 'dl');
        var ageVal = typeof computeAge === 'function' ? computeAge(r.dateOfBirth) : null;
        var memberList = typeof arrFromObj === 'function' ? arrFromObj(r.members) : (Array.isArray(r.members) ? r.members : []);
        var demoParts = [];
        if (ageVal !== null) demoParts.push('Age ' + ageVal);
        if (r.sexAtBirth) demoParts.push(r.sexAtBirth === 'Male' ? 'M' : r.sexAtBirth === 'Female' ? 'F' : r.sexAtBirth);
        if (r.civilStatus) demoParts.push(r.civilStatus);
        if (memberList.length) demoParts.push(memberList.length + ' dep.');
        var demoLine = demoParts.length ? esc(demoParts.join(' · ')) : 'Demographics not set';
        var locRev = typeof locationReviewStatus === 'function' ? locationReviewStatus(r) : null;
        var locFlag = (locRev && locRev.needsReview)
          ? '<span class="ba bpd" style="background:#fff3cd;color:#8a5500;margin-left:4px;" title="' + esc(locRev.rawSitio ? 'Legacy location: ' + (locRev.rawPurok || '-') + ' / ' + locRev.rawSitio : 'Location requires Sitio assignment') + '">[Needs location review]</span>'
          : '';
        return '<tr><td>' + (i + 1) + '</td><td><strong>' + esc(r.name) + '</strong>' + dup + locFlag + '<br/><span style="font-size:.66rem;color:var(--text-muted);display:inline-block;max-width:240px;line-height:1.35;">' + residentAddrLine(r) + '</span><br/><span style="font-size:.63rem;color:#4a6a35;">' + demoLine + '</span></td>' +
          '<td style="text-align:center;">' + (r.familySize || 1) + '</td><td>' + vst + '</td><td>' + idCell + '</td><td>' + eligCell + '</td><td>' + statusBadge + '</td>' +
          '<td>' + esc(r.contact || '—') + '</td><td>' + fmtDate(r.registeredAt) + '</td><td style="white-space:nowrap;">' + btns + '</td></tr>';
      }).join('');
    }

    // ── ID verification modal ────────────────────
    function openIdModal(id) {
      var r = allResidents.find(function (x) { return x.id === id; }); if (!r) return;
      currentModalResId = id;
      $('modalName').textContent = r.name || '—';
      if ($('modalAddress')) $('modalAddress').textContent = residentAddrLine(r).replace(/<[^>]+>/g, '') || '—';
      $('modalIdType').textContent = r.idType || '— (not specified)';
      $('modalCategory').textContent = fmtResidentCategories(r);
      $('modalIdStatus').textContent = r.idVerified ? '[✓] Verified' : (r.idPhoto ? 'Photo Submitted — Pending Review' : 'Pending In-Person Verification');

      var photosGrid = $('modalPhotosGrid');
      var imgWrap = $('modalIdImgWrap'), img = $('modalIdImg'), link = $('modalIdImgLink');
      var selfieWrap = $('modalSelfieImgWrap'), selfieImg = $('modalSelfieImg'), selfieLink = $('modalSelfieImgLink');
      var rejBtn = $('modalRejectBtn'), instr = $('modalInstr');
      var hasAny = !!(r.idPhoto || r.selfiePhoto);

      if (photosGrid) photosGrid.style.display = hasAny ? 'grid' : 'none';
      if (imgWrap) imgWrap.style.display = r.idPhoto ? 'block' : 'none';
      if (r.idPhoto) {
        if (img) img.src = r.idPhoto;
        if (link) link.href = r.idPhoto;
      }
      if (selfieWrap) selfieWrap.style.display = r.selfiePhoto ? 'block' : 'none';
      if (r.selfiePhoto) {
        if (selfieImg) selfieImg.src = r.selfiePhoto;
        if (selfieLink) selfieLink.href = r.selfiePhoto;
      }

      if (hasAny) {
        if (rejBtn) rejBtn.style.display = r.idVerified ? 'none' : 'inline-block';
        if (instr) instr.innerHTML = 'Review the uploaded Valid ID and Selfie with ID below. Confirm the <strong>face, name, and address</strong> match this household record, then use <strong>Approve &amp; Generate QR</strong> in the table.';
      } else {
        if (rejBtn) rejBtn.style.display = 'none';
        if (instr) instr.innerHTML = 'Resident has not uploaded photos yet. Ask resident to present the <strong>original ' + esc(r.idType || 'ID') + '</strong> in person, then use <strong>Approve &amp; Generate QR</strong>.';
      }

      $('idModal').classList.add('open');
    }
    $('modalCloseBtn').addEventListener('click', function () { $('idModal').classList.remove('open'); });
    $('idModal').addEventListener('click', function (e) { if (e.target === this) this.classList.remove('open'); });
    var rejBtnEl = $('modalRejectBtn');
    if (rejBtnEl) {
      rejBtnEl.addEventListener('click', function () {
        if (!currentModalResId) return;
        var reason = prompt('Reason for rejecting ID photo (e.g. Blurry photo, expired ID, name does not match):', 'Malabo o hindi mabasa ang litrato ng ID');
        if (!reason) return;
        run('Rejecting ID photo...', function () { return rejectIdPhoto(currentModalResId, reason); }, function () {
          var r = allResidents.find(function (x) { return x.id === currentModalResId; });
          if (r) { r.idPhotoStatus = 'rejected'; r.idPhotoRejectReason = reason; r.eligible = false; }
          renderDashboard();
          renderResidents();
          $('idModal').classList.remove('open');
        });
      });
    }

    // ── Change purok and sitio modal ──────────────────────────
    var purokEditId = null;
    function populateModalSitioSelect(purokVal, selectedSitio) {
      var sSel = $('sitioSelect'); if (!sSel) return;
      var list = (typeof sitiosForPurok === 'function' ? sitiosForPurok(purokVal) : []) || [];
      sSel.innerHTML = '<option value="">-- Pumili ng Sitio --</option>' + list.map(function (st) {
        return '<option value="' + esc(st) + '">' + esc(st) + '</option>';
      }).join('');
      var matched = (selectedSitio && typeof canonicalSitio === 'function')
        ? canonicalSitio(purokVal, selectedSitio)
        : (selectedSitio && list.indexOf(selectedSitio) !== -1 ? selectedSitio : '');
      sSel.value = matched || '';
    }
    if ($('purokSelect')) {
      $('purokSelect').addEventListener('change', function () {
        populateModalSitioSelect(this.value, '');
      });
    }
    $('purokCancel').addEventListener('click', function () { $('purokModal').classList.remove('open'); purokEditId = null; });
    $('purokSave').addEventListener('click', function () {
      var id = purokEditId; if (!id) return; var v = $('purokSelect').value;
      var st = $('sitioSelect') ? $('sitioSelect').value : '';
      if (!v || PUROK_OPTIONS.indexOf(v) === -1) {
        return alert('Please select a valid Purok (Purok 1 to Purok 5).');
      }
      if (!st || (typeof isSitioInPurok === 'function' && !isSitioInPurok(v, st))) {
        return alert('Please select a valid Sitio belonging to ' + v + '.');
      }
      run('Saving...', function () { return updateResidentPurok(id, v, st); }, function () { $('purokModal').classList.remove('open'); purokEditId = null; });
    });

    // ── Edit demographics & split name modal ─────────────────
    var demoEditId = null;
    function readDemoMemberRows() {
      var wrap = $('demoMembersWrap'); if (!wrap) return [];
      return Array.prototype.slice.call(wrap.querySelectorAll('.demo-member-row')).map(function (row) {
        return {
          name: (row.querySelector('.demo-m-name') ? row.querySelector('.demo-m-name').value : '').trim(),
          dateOfBirth: (row.querySelector('.demo-m-dob') ? row.querySelector('.demo-m-dob').value : '').trim(),
          sexAtBirth: row.querySelector('.demo-m-sex') ? row.querySelector('.demo-m-sex').value : '',
          civilStatus: row.querySelector('.demo-m-cs') ? row.querySelector('.demo-m-cs').value : '',
          relationship: (row.querySelector('.demo-m-rel') ? row.querySelector('.demo-m-rel').value : '').trim()
        };
      });
    }
    function renderDemoMembers(targetDeps, initialList) {
      var sec = $('demoMembersSection'), wrap = $('demoMembersWrap');
      if (!sec || !wrap) return;
      var count = Math.max(0, Math.min(29, parseInt(targetDeps, 10) || 0));
      var cur = Array.isArray(initialList) ? initialList : readDemoMemberRows();
      if (!count) { sec.style.display = 'none'; wrap.innerHTML = ''; return; }
      sec.style.display = 'block';
      var html = '';
      for (var idx = 0; idx < count; idx++) {
        var m = cur[idx] || {};
        html += '<div class="demo-member-row" style="border:1px solid var(--line);border-radius:8px;padding:8px;background:#fafdf7;display:grid;grid-template-columns:1fr 130px;gap:6px;">' +
          '<div style="grid-column:span 2;font-size:.72rem;font-weight:800;color:var(--g3);">Member #' + (idx + 2) + '</div>' +
          '<input class="dash-input demo-m-name" placeholder="Full Name" maxlength="100" value="' + esc(m.name || '') + '"/>' +
          '<input class="dash-input demo-m-rel" placeholder="Relation (e.g. Spouse, Child)" maxlength="40" value="' + esc(m.relationship || '') + '"/>' +
          '<input class="dash-input demo-m-dob" type="date" value="' + esc(m.dateOfBirth || '') + '"/>' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">' +
          '<select class="dash-input demo-m-sex"><option value="">Sex</option><option value="Male"' + (m.sexAtBirth === 'Male' ? ' selected' : '') + '>Male</option><option value="Female"' + (m.sexAtBirth === 'Female' ? ' selected' : '') + '>Female</option></select>' +
          '<select class="dash-input demo-m-cs"><option value="">Status</option><option value="Single"' + (m.civilStatus === 'Single' ? ' selected' : '') + '>Single</option><option value="Married"' + (m.civilStatus === 'Married' ? ' selected' : '') + '>Married</option><option value="Widowed"' + (m.civilStatus === 'Widowed' ? ' selected' : '') + '>Widowed</option><option value="Separated"' + (m.civilStatus === 'Separated' ? ' selected' : '') + '>Separated</option></select>' +
          '</div></div>';
      }
      wrap.innerHTML = html;
    }
    function setDemoVtags(r) {
      var wrap = $('demoVtagsWrap'); if (!wrap) return;
      var tags = residentCategoryList(r);
      Array.prototype.slice.call(wrap.querySelectorAll('.demo-vtag-cb')).forEach(function (cb) {
        cb.checked = tags.indexOf(cb.value) !== -1;
      });
    }
    function getDemoVtags() {
      var wrap = $('demoVtagsWrap'); if (!wrap) return ['none'];
      var chosen = Array.prototype.slice.call(wrap.querySelectorAll('.demo-vtag-cb')).filter(function (cb) { return cb.checked; }).map(function (cb) { return cb.value; });
      if (!chosen.length) return ['none'];
      if (chosen.indexOf('none') !== -1 && chosen.length > 1) chosen = chosen.filter(function (t) { return t !== 'none'; });
      return chosen;
    }
    if ($('demoVtagsWrap')) {
      $('demoVtagsWrap').addEventListener('change', function (e) {
        if (!e.target || !e.target.classList.contains('demo-vtag-cb')) return;
        var boxes = Array.prototype.slice.call($('demoVtagsWrap').querySelectorAll('.demo-vtag-cb'));
        var noneCb = boxes.filter(function (b) { return b.value === 'none'; })[0];
        if (e.target.value === 'none' && e.target.checked) boxes.forEach(function (b) { if (b.value !== 'none') b.checked = false; });
        else if (e.target.checked && noneCb) noneCb.checked = false;
      });
    }
    if ($('demoFamilySize')) {
      var onDemoFsizeChange = function () {
        var sz = Math.min(30, Math.max(1, parseInt($('demoFamilySize').value, 10) || 1));
        renderDemoMembers(sz - 1);
      };
      $('demoFamilySize').addEventListener('input', onDemoFsizeChange);
      $('demoFamilySize').addEventListener('change', onDemoFsizeChange);
    }
    if ($('demoCancel')) $('demoCancel').addEventListener('click', function () { $('demoModal').classList.remove('open'); demoEditId = null; });
    if ($('demoSave')) $('demoSave').addEventListener('click', function () {
      var id = demoEditId; if (!id) return;
      var dob = $('demoDob').value.trim();
      if (dob && typeof cleanDateOfBirth === 'function' && cleanDateOfBirth(dob) === null) {
        return alert('Enter a valid birth date (YYYY-MM-DD, not in the future).');
      }
      var contact = $('demoContact') ? $('demoContact').value.trim().replace(/[\s-]/g, '') : undefined;
      if (contact && typeof isValidPHMobile === 'function' && !isValidPHMobile(contact)) {
        return alert('Enter a valid Philippine mobile number (09XXXXXXXXX or +639XXXXXXXXX).');
      }
      var address = $('demoAddress') ? $('demoAddress').value.trim() : undefined;
      if (address !== undefined && address && address.length < 5) {
        return alert('Address must be at least 5 characters.');
      }
      var rawMembers = readDemoMemberRows(), members = [];
      for (var i = 0; i < rawMembers.length; i++) {
        var m = rawMembers[i];
        var anyVal = m.name || m.dateOfBirth || m.sexAtBirth || m.civilStatus || m.relationship;
        if (!anyVal) continue;
        if (!m.name || !m.dateOfBirth || !m.sexAtBirth || !m.civilStatus) {
          return alert('Complete Name, Birthdate, Sex-at-Birth, and Civil Status for Member #' + (i + 2) + ', or clear that row.');
        }
        if (typeof cleanDateOfBirth === 'function' && cleanDateOfBirth(m.dateOfBirth) === null) {
          return alert('Enter a valid birthdate for Member #' + (i + 2) + '.');
        }
        members.push(m);
      }
      var tags = getDemoVtags();
      if (tags.indexOf('senior') !== -1 && typeof hasKnownMemberAges === 'function' && hasKnownMemberAges(dob, members) && !hasSeniorEligibleAge(dob, members)) {
        return alert('Senior Citizen category requires the household head or a listed member aged 60 or above.');
      }
      var fsize = $('demoFamilySize') ? Math.min(30, Math.max(1, parseInt($('demoFamilySize').value, 10) || 1)) : undefined;
      run('Saving resident profile...', function () {
        var payload = {
          lastName: $('demoLastName').value,
          firstName: $('demoFirstName').value,
          middleName: $('demoMiddleName').value,
          suffix: $('demoSuffix').value,
          dateOfBirth: dob,
          sexAtBirth: $('demoSex').value,
          civilStatus: $('demoCivilStatus').value,
          vulnerabilityTags: tags,
          members: members
        };
        if ($('demoContact')) payload.contact = contact;
        if ($('demoLandmark')) payload.landmark = $('demoLandmark').value.trim();
        if ($('demoAddress') && address) payload.address = address;
        if (fsize !== undefined) payload.familySize = fsize;
        var updater = typeof updateResidentProfile === 'function' ? updateResidentProfile : updateResidentDemographics;
        return updater(id, payload).then(function (res) {
          var r = allResidents.find(function (x) { return x.id === id; });
          if (r && res && res.fields) {
            Object.assign(r, res.fields);
            if (!res.fields.members) delete r.members;
          }
          renderResidents();
          if ($('sec-reports') && $('sec-reports').classList.contains('active')) renderReports();
        });
      }, function () {
        $('demoModal').classList.remove('open'); demoEditId = null;
      });
    });

    // ── Portal access modal ──────────────────────────────────
    $('portalCloseBtn').addEventListener('click', function () { $('portalModal').classList.remove('open'); });

    // ── Claim result messages (shared by scanner + manual button) ──
    function claimMessage(res) {
      var n = res.resident ? esc(res.resident.name) : '', ev = res.event ? esc(res.event.title) : '';
      switch (res.status) {
        case 'ok': var its = (res.items || []).map(function (i) { return esc(i.name) + ' x' + i.qty; }).join(', ');
          var tierTag = (res.multiplier && res.multiplier > 1) ? (' (Tier ' + res.multiplier + 'x)') : '';
          return { type: 'ok', html: 'Distributed to <strong>' + n + '</strong> — ' + esc(res.resident.address) + tierTag + (its ? ' | ' + its : ''), text: 'Distributed to ' + res.resident.name + tierTag };
        case 'pending-offline': return { type: 'dup', html: '⏳ Distribution for <strong>' + n + '</strong> is saved on this device and is waiting for Firebase synchronization. Do not distribute again until synchronization confirms the result.', text: 'Saved offline. Pending synchronization; do not distribute again yet.' };
        case 'duplicate': return { type: 'dup', html: '⚠️ <strong>' + n + '</strong> already claimed for “' + ev + '”' + (res.claim && res.claim.at ? ' on ' + fmtDate(res.claim.at) : '') + '.', text: res.resident.name + ' already claimed for this event.' };
        case 'revoked':   return { type: 'err', html: '🚫 <strong>' + n + '</strong> has been revoked.', text: 'Resident was revoked.' };
        case 'ineligible':return { type: 'err', html: '⏳ <strong>' + n + '</strong> is not yet approved. Ask an admin to approve first.', text: 'Resident is not approved.' };
        case 'noid':      return { type: 'err', html: '🪪 <strong>' + n + '</strong>’s ID is not verified yet. Verification is required.', text: 'ID not verified.' };
        case 'wronggroup':return { type: 'err', html: '[Target Beneficiary Mismatch] <strong>' + n + '</strong> belongs to category <em>' + esc(fmtResidentCategories(res.resident)) + '</em>, but this event is designated specifically for <strong>' + esc(res.event.targetGroup) + '</strong>.', text: 'Beneficiary group mismatch.' };
        case 'wrongpurok': return { type: 'err', html: '[Purok Mismatch] <strong>' + n + '</strong> is from <em>' + esc(res.resident.purok || res.resident.address) + '</em>, but this event is designated for <strong>' + esc(res.event.targetPurok) + '</strong>.', text: 'Purok mismatch.' };
        case 'wrongsitio': return { type: 'err', html: '[Sitio Mismatch] <strong>' + n + '</strong> is from Sitio <em>' + esc((typeof sitioOf === 'function' ? sitioOf(res.resident) : '') || res.resident.sitio || 'Unspecified') + '</em>, but this event is designated for <strong>' + esc(res.event.targetSitio) + '</strong>.', text: 'Sitio mismatch.' };
        case 'stock':     return { type: 'err', html: '📦 Not enough stock of <strong>' + esc(res.item ? res.item.name : 'an item') + '</strong>. Nothing was recorded.', text: 'Not enough stock. Nothing was recorded.' };
        case 'eventclosed': return { type: 'err', html: '⏸ The event “' + ev + '” is not ongoing. Start it in Events first.', text: 'Event is not ongoing.' };
        case 'noevent':   return { type: 'err', html: '⚠️ Select a distribution event first.', text: 'Select a distribution event first.' };
        case 'notfound':  return { type: 'err', html: '❌ Resident not found.', text: 'Resident not found.' };
        case 'denied':    return { type: 'err', html: '⛔ The database rejected this claim (event closed or resident no longer eligible). Stock was restored.', text: 'Claim rejected. Stock restored.' };
        default:          return { type: 'err', html: '❌ The result is uncertain (connection problem). Scan again — it is safe, nothing is counted twice.', text: 'Uncertain result. Try again; it is safe.' };
      }
    }

    // ── Delegated button actions (no inline onclick; ids are never put into JS strings) ──
    document.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('[data-act]') : null; if (!t) return;
      var act = t.dataset.act, id = t.dataset.id;
      if (act === 'verify') return openIdModal(id);
      if (act === 'approveId') {
        return run('Approving resident & generating QR...', function () {
          return markIdVerified(id).then(function () {
            return approveResident(id);
          });
        }, function () {
          var r = allResidents.find(function (x) { return x.id === id; });
          if (r) {
            r.idVerified = true;
            r.idPhotoStatus = 'verified';
            r.eligible = true;
            r.approvedBy = adminName;
          }
          renderDashboard();
          renderResidents();
        });
      }
      if (act === 'rejectPhoto') {
        var reason = prompt('Reason for rejecting ID photo (e.g. Blurry photo, expired ID, mismatch):', 'Malabo o hindi mabasa ang litrato ng ID');
        if (!reason) return;
        return run('Rejecting ID photo...', function () { return rejectIdPhoto(id, reason); }, function () {
          var r = allResidents.find(function (x) { return x.id === id; });
          if (r) { r.idPhotoStatus = 'rejected'; r.idPhotoRejectReason = reason; r.eligible = false; }
          renderDashboard();
          renderResidents();
        });
      }
      if (act === 'approve') return run('Approving...', function () { return approveResident(id); });
      if (act === 'revoke') { if (!confirm('Revoke eligibility for this resident?')) return; return run('Revoking...', function () { return revokeResident(id); }); }
      if (act === 'del') { if (!confirm('Delete this resident? This cannot be undone.')) return; return run('Deleting...', function () { return deleteResident(id); }); }
      if (act === 'purok') {
        var pr = allResidents.find(function (x) { return x.id === id; }); if (!pr) return;
        purokEditId = id;
        var curPk = purokOf(pr), curSt = typeof sitioOf === 'function' ? sitioOf(pr) : '';
        var locSt = typeof locationReviewStatus === 'function' ? locationReviewStatus(pr) : null;
        var curLoc = curPk
          ? (curSt ? curPk + ' - ' + fmtSitioLabel(curSt) : curPk + (locSt && locSt.rawSitio ? ' - [Invalid Sitio: ' + locSt.rawSitio + ']' : ' - [Sitio not set]'))
          : (pr.purok ? pr.purok + ' (not a valid purok)' : 'not set');
        $('purokModalSub').textContent = pr.name + ' — currently ' + curLoc;
        var sel = $('purokSelect'); sel.innerHTML = PUROK_OPTIONS.map(function (o) { return '<option value="' + esc(o) + '">' + esc(o) + '</option>'; }).join('');
        if (PUROK_OPTIONS.indexOf(curPk) !== -1) sel.value = curPk;
        populateModalSitioSelect(sel.value || PUROK_OPTIONS[0], curSt);
        $('purokModal').classList.add('open'); return;
      }
      if (act === 'editDemo') {
        var dr = allResidents.find(function (x) { return x.id === id; }); if (!dr) return;
        demoEditId = id;
        var sp = typeof splitResidentName === 'function' ? splitResidentName(dr) : { lastName: '', firstName: '', middleName: '', suffix: '' };
        var demoSt = typeof sitioOf === 'function' ? sitioOf(dr) : '';
        $('demoModalSub').textContent = dr.name + ' (' + (purokOf(dr) || 'No valid purok') + (demoSt ? ' · ' + fmtSitioLabel(demoSt) : '') + ')';
        $('demoLastName').value = sp.lastName || '';
        $('demoFirstName').value = sp.firstName || '';
        $('demoMiddleName').value = sp.middleName || '';
        $('demoSuffix').value = sp.suffix || '';
        $('demoDob').value = dr.dateOfBirth || '';
        $('demoSex').value = dr.sexAtBirth || '';
        $('demoCivilStatus').value = dr.civilStatus || '';
        if ($('demoContact')) $('demoContact').value = dr.contact || '';
        if ($('demoLandmark')) $('demoLandmark').value = dr.landmark || '';
        if ($('demoAddress')) $('demoAddress').value = dr.address || '';
        var fsz = Math.min(30, Math.max(1, parseInt(dr.familySize, 10) || 1));
        if ($('demoFamilySize')) $('demoFamilySize').value = fsz;
        setDemoVtags(dr);
        var existingMembers = typeof arrFromObj === 'function' ? arrFromObj(dr.members) : (Array.isArray(dr.members) ? dr.members : []);
        renderDemoMembers(fsz - 1, existingMembers);
        $('demoModal').classList.add('open'); return;
      }
      if (act === 'portal') {
        var r = allResidents.find(function (x) { return x.id === id; }); if (!r) return;
        if (!confirm('Issue new QR access for ' + r.name + '? Their current QR code will stop working. They can get the new one with their full name and registered mobile number.')) return;
        return run('Issuing access...', function () { return issuePortalAccess(r); }, function (res) {
          $('portalModalSub').textContent = r.name;
          $('portalModalMsg').textContent = res.recoverable ? 'A new QR code was issued and the old one no longer works. The resident opens “Find My QR Code” and enters their full name and registered mobile number to get it.' : 'A new QR code was issued, but this household has no valid mobile number on file, so it cannot be recovered online. Correct the number first, then reissue.';
          $('portalModal').classList.add('open');
        });
      }
      if (act === 'mark') {
        if (!activeEventId) return alert('Select a distribution event first.');
        if (!confirm('Record distribution for this household in “' + (activeEvent() ? activeEvent().title : '') + '”?')) return;
        return run('Recording...', function () { return claimRelief(activeEventId, id); }, function (res) { alert(claimMessage(res).text); });
      }
      if (act === 'restock') {
        var q = prompt('Quantity to add to stock:'); if (q === null) return;
        var it = allInventory.find(function (x) { return x.id === id; }), newExp = '';
        if (it && (it.category === 'food' || it.category === 'medicine' || it.expirationDate)) {
          var ep = prompt('Expiration date of the restocked items (YYYY-MM-DD), or leave blank to keep the current one (' + (it.expirationDate || 'none') + '):', it.expirationDate || '');
          if (ep === null) return; newExp = (ep || '').trim();
          if (newExp && cleanExpiry(newExp) === null) return alert('Enter a valid expiration date, e.g. 2026-12-31.');
        }
        return run('Updating stock...', function () { return restockInventory(id, q, newExp); });
      }
      if (act === 'editInv') {
        var ei = allInventory.find(function (x) { return x.id === id; }); if (!ei) return;
        invEditId = id; var est = expiryStatusOf(ei);
        $('invEditSub').textContent = ei.name; $('invEditName').value = ei.name || ''; $('invEditCat').value = ei.category || 'other'; $('invEditUnit').value = ei.unit || ''; $('invEditExpiry').value = ei.expirationDate || '';
        $('invEditInfo').textContent = 'Stock: ' + ei.remainingQty + ' of ' + ei.totalQty + ' ' + (ei.unit || '') + ' · Status: ' + ({ expired: 'Expired', expiring: 'Expiring Soon', good: 'Good', none: 'No expiry date' })[est.status];
        $('invEditModal').classList.add('open'); return;
      }
      if (act === 'delInv') { if (!confirm('Remove this item from inventory?')) return; return run('Removing...', function () { return deleteInventoryItem(id); }); }
      if (act === 'evtStatus') return run('Updating...', function () { return updateEventStatus(id, t.dataset.status); });
      if (act === 'delEvt') { if (!confirm('Delete this event?')) return; return run('Deleting...', function () { return deleteEvent(id); }); }
      if (act === 'editAnn') {
        var a = allAnnouncements.find(function (x) { return x.id === id; }); if (!a) return;
        var nt = prompt('Title:', a.title); if (nt === null) return;
        var nb = prompt('Message:', a.body); if (nb === null) return;
        return run('Saving...', function () { return updateAnnouncement(id, nt, nb); });
      }
      if (act === 'editEvt') return openEventEdit(id);
      if (act === 'delAnn') { if (!confirm('Delete this announcement?')) return; return run('Deleting...', function () { return deleteAnnouncement(id); }); }
      if (act === 'reqApprove') { var sel = document.querySelector('select[data-req-role="' + id + '"]'); return run('Approving...', function () { return approveStaffRequest(id, sel ? sel.value : 'staff'); }, renderUsers); }
      if (act === 'reqReject') { if (!confirm('Reject this request?')) return; return run('Rejecting...', function () { return rejectStaffRequest(id); }, renderUsers); }
      if (act === 'delUser') { if (!confirm('Remove access for “' + t.dataset.name + '”?')) return; return run('Removing...', function () { return removeStaff(id); }, renderUsers); }
      if (act === 'resetPass') {
        var np = prompt('Enter new password for “' + t.dataset.name + '” (minimum 8 characters):');
        if (!np) return;
        if (np.length < 8) return alert('Password must be at least 8 characters.');
        return run('Updating password...', function () { return resetStaffPassword(id, np); }, function () { alert('Password updated for ' + t.dataset.name); });
      }
      if (act === 'releaseOrphan') return run('Releasing...', function () { return releaseOrphan(id, t.dataset.key, t.dataset.name, parseInt(t.dataset.qty, 10)); }, renderOrphans);
      if (act === 'refreshSms') {
        var mid = t.dataset.mid;
        if (!id || !mid) return;
        t.disabled = true; t.textContent = '...';
        return refreshQueuedSmsStatuses([{ id: id, providerMessageId: mid }]).then(function () { t.disabled = false; });
      }
      if (act === 'smsEvent') {
        var evObj = allEvents.find(function (x) { return x.id === id; }); if (!evObj) return;
        showSection('sms');
        if ($('smsBlastEventSel')) $('smsBlastEventSel').value = evObj.id;
        applyEventToSmsBlast(evObj);
        return;
      }
      if (act === 'smsAnn') {
        var annObj = allAnnouncements.find(function (x) { return x.id === id; }); if (!annObj) return;
        showSection('sms');
        smsBlastActiveEvent = null;
        if ($('smsBlastEventSel')) $('smsBlastEventSel').value = '';
        if ($('smsBlastMsg') && typeof formatSmsBody === 'function') {
          $('smsBlastMsg').value = formatSmsBody('ANNOUNCEMENT', { title: annObj.title, body: annObj.body });
          updateSmsBlastCharCount();
        }
        renderSmsBlastAudience();
        return;
      }
      if (act === 'retryConflict') {
        if (window.ReliefTrackOffline && typeof window.ReliefTrackOffline.retryConflict === 'function') {
          run('Retrying queued distribution...', function () { return window.ReliefTrackOffline.retryConflict(id); }, renderOfflinePanel);
        }
        return;
      }
      if (act === 'dismissConflict') {
        if (window.ReliefTrackOffline && typeof window.ReliefTrackOffline.dismissConflict === 'function') {
          if (!confirm('Mark this conflict as reconciled/resolved on paper and remove it from alerts?')) return;
          window.ReliefTrackOffline.dismissConflict(id).then(renderOfflinePanel);
        }
        return;
      }
    });
    document.addEventListener('change', function (e) {
      var t = e.target;
      if (t && t.dataset && t.dataset.roleUid) {
        run('Updating role...', function () { return updateStaffRole(t.dataset.roleUid, t.value); }, renderUsers);
      }
    });

    // Approve All (only residents who are still pending; approved, revoked and ID-rejected ones are never touched)
    var bulkBtn = $('bulkApproveBtn');
    if (bulkBtn) bulkBtn.addEventListener('click', function () {
      if (bulkBtn.disabled) return;
      var mode = $('bulkApproveMode').value;
      var fns = { all: function () { return true; }, vulnerable: function (r) { return r.vulnerabilityStatus !== 'none'; } };
      ['indigent', 'pwd', 'senior', 'disaster'].forEach(function (c) { fns[c] = function (r) { return r.vulnerabilityStatus === c; }; });
      var pending = allResidents.filter(function (r) { return isPendingApproval(r) && fns[mode](r); });
      var needId = pending.filter(function (r) { return !r.idVerified; }).length;
      if (!pending.length) return alert('There are no pending residents to approve. (Approved, revoked and ID-rejected residents are never processed again.)');
      var msg = 'APPROVE ALL: approve ' + pending.length + ' pending resident' + (pending.length === 1 ? '' : 's') + ' now?';
      msg += '\n\nResidents whose ID is not yet verified will be skipped if ID verification is required in the Eligibility settings.';
      msg += '\nAlready approved, revoked or ID-rejected residents are not affected.';
      if (!confirm(msg)) return;
      bulkBtn.disabled = true;
      run('Approving residents...', function () { return bulkApprove(fns[mode]); }, function (r) {
        bulkBtn.disabled = false;
        if (!r.approved && !r.skipped) return alert('No residents were approved — nobody was pending any more (someone may have just processed them).');
        alert('✅ Success: ' + r.approved + ' resident' + (r.approved === 1 ? '' : 's') + ' approved.' + (r.skipped ? '\n' + r.skipped + ' skipped because their ID is not verified yet.' : ''));
        if (r.approved > 0 && Array.isArray(r.approvedResidents) && r.approvedResidents.length && isSmsGatewayConfigured()) {
          var smsChain = Promise.resolve();
          r.approvedResidents.forEach(function (resObj) {
            if (!resObj || !resObj.contact) return;
            smsChain = smsChain.then(function () {
              return triggerSmsNotification(resObj.contact, 'APPROVAL', { name: resObj.name, purok: resObj.purok, residentId: resObj.id }).catch(function () {});
            });
          });
        }
      });
      setTimeout(function () { bulkBtn.disabled = false; }, 15000);   // never leave the button locked if a request hangs
    });

    // ═══ SCANNER & OFFLINE SYNC PANEL ═══
    function renderOfflinePanel() {
      var off = window.ReliefTrackOffline;
      if (!off) return;
      if ($('offDeviceBadge') && typeof off.getDeviceId === 'function') {
        $('offDeviceBadge').textContent = 'Device: ' + off.getDeviceId();
      }
      var p1 = typeof off.getPending === 'function' ? off.getPending() : Promise.resolve([]);
      var p2 = typeof off.getConflicts === 'function' ? off.getConflicts() : Promise.resolve([]);
      var p3 = typeof off.getReadinessSummary === 'function' ? off.getReadinessSummary(activeEventId) : Promise.resolve(null);
      Promise.all([p1, p2, p3]).then(function (arr) {
        var pending = arr[0] || [], conflicts = arr[1] || [], sum = arr[2];
        if ($('offPendingBadge')) $('offPendingBadge').textContent = pending.length + ' pending';
        if ($('offReadinessText') && sum) {
          $('offReadinessText').innerHTML =
            (sum.ready ? '✅ <strong>Offline Ready</strong>' : '⚠️ <strong>Not fully cached for active event</strong>') +
            ' · ' + sum.residentsCount + ' households · ' + sum.inventoryCount + ' inventory items · ' +
            (activeEventId ? (sum.claimsCached ? 'Active event claims cached' : 'Tap <em>Prepare Offline Cache</em> while online') : 'No active distribution event selected') +
            (sum.preparedAt ? ' · Prepared ' + esc(fmtDate(sum.preparedAt)) : '');
        }
        if ($('offPendingTbody')) {
          $('offPendingTbody').innerHTML = pending.length ? pending.map(function (item) {
            var nameTxt = esc(item.residentName || item.kind || 'Queued update');
            var evtTxt = esc(item.eventTitle || item.path || '');
            var itemTxt = Array.isArray(item.items) && item.items.length ? item.items.map(function (i) { return esc(i.name) + ' x' + i.qty; }).join(', ') : '—';
            var stTxt = item.lastError ? '<span class="ba ber">⚠️ ' + esc(item.lastError) + '</span>' : '<span class="ba bpd">⏳ Pending Upload</span>';
            return '<tr><td><strong>' + nameTxt + '</strong></td><td>' + evtTxt + '<br><small style="color:var(--text-muted);">' + itemTxt + '</small></td><td><small>' + esc(item.deviceId || '') + '<br>' + esc(item.txId || item.id) + '</small></td><td>' + stTxt + '</td></tr>';
          }).join('') : '<tr class="es"><td colspan="4">No queued offline operations on this device.</td></tr>';
        }
        if ($('offConflictWrap') && $('offConflictTbody')) {
          $('offConflictWrap').style.display = conflicts.length ? '' : 'none';
          if ($('offConflictCount')) $('offConflictCount').textContent = String(conflicts.length);
          $('offConflictTbody').innerHTML = conflicts.map(function (c) {
            var itemTxt = Array.isArray(c.items) && c.items.length ? c.items.map(function (i) { return esc(i.name) + ' x' + i.qty; }).join(', ') : '—';
            return '<tr><td><strong>' + esc(c.residentName || c.residentId || 'Record') + '</strong></td>' +
              '<td>' + esc(c.eventTitle || c.eventId || '') + '<br><small style="color:var(--text-muted);">' + itemTxt + '</small></td>' +
              '<td style="color:#b3261e;font-weight:700;font-size:.74rem;">' + esc(c.reason || c.conflictType || 'Conflict') + '</td>' +
              '<td><small>' + esc(c.deviceId || '') + '<br>' + esc(c.txId || c.id) + '</small></td>' +
              '<td>' + actBtn('retryConflict', c.id, '↻ Retry', 'background:#d4eeff;color:#1a6aaa;') + ' ' + actBtn('dismissConflict', c.id, '✓ Reconciled', '', 'dl') + '</td></tr>';
          }).join('');
        }
      }).catch(function () {});
    }
    if ($('offPrepareBtn')) {
      $('offPrepareBtn').addEventListener('click', function () {
        if (!window.ReliefTrackOffline || typeof window.ReliefTrackOffline.prepareFieldCache !== 'function') return;
        if (window.ReliefTrackOffline.isOffline()) return alert('Connect to the internet first to download the latest Barangay records before heading offline.');
        run('Downloading offline field packet...', function () { return window.ReliefTrackOffline.prepareFieldCache(activeEventId); }, function (sum) {
          renderOfflinePanel();
          alert('✅ Offline cache ready (' + (sum ? sum.residentsCount : 0) + ' households, ' + (sum ? sum.inventoryCount : 0) + ' inventory items). You can now switch devices/travel offline.');
        });
      });
    }
    if ($('offSyncNowBtn')) {
      $('offSyncNowBtn').addEventListener('click', function () {
        if (!window.ReliefTrackOffline || typeof window.ReliefTrackOffline.sync !== 'function') return;
        if (window.ReliefTrackOffline.isOffline()) return alert('Still offline. Sync will start automatically once connectivity returns.');
        run('Syncing offline records...', function () { return window.ReliefTrackOffline.sync(); }, function () { renderOfflinePanel(); });
      });
    }
    window.addEventListener('relieftrack:offline-state', function () { renderOfflinePanel(); });
    renderOfflinePanel();

    function renderScanEventInfo() {
      var wrap = $('invCheckboxes'), badge = $('selItemsBadge'); if (!wrap) return;
      var ev = activeEvent();
      if (!ev) { wrap.innerHTML = '<p style="font-size:.78rem;color:var(--text-muted);font-style:italic;">No distribution event selected. An admin must create one in Events.</p>'; badge.textContent = '0 items'; return; }
      var items = Object.keys(ev.items || {}).map(function (k) { return { id: k, i: ev.items[k] }; });
      badge.textContent = items.length + ' items';
      var warn = ev.status !== 'ongoing' ? '<div style="background:#fff3cd;color:#7a5a00;border-radius:8px;padding:7px 11px;font-size:.74rem;font-weight:700;margin-bottom:8px;">⏸ This event is “' + esc(ev.status) + '”. Scanning works only while it is ongoing' + (isAdmin ? ' (Events → ▶ Start).' : '. Ask an admin to start it.') + '</div>' : '';
      wrap.innerHTML = warn + (items.length ? items.map(function (x) {
        var inv = allInventory.find(function (v) { return v.id === x.id; });
        var left = inv ? inv.remainingQty : 0, ok = left >= x.i.qty;
        return '<span style="display:inline-flex;gap:7px;margin:4px 8px 4px 0;background:' + (ok ? '#e8f5e0' : '#ffe8e8') + ';border-radius:8px;padding:5px 11px;font-size:.75rem;font-weight:700;color:var(--g2);">' +
          esc(x.i.name) + ' ×' + x.i.qty + ' ' + esc(x.i.unit) + ' <span style="font-weight:600;color:' + (ok ? 'var(--text-muted)' : '#cc2200') + ';">(stock ' + left + ')</span></span>';
      }).join('') : '<p style="font-size:.78rem;color:var(--text-muted);font-style:italic;">This event has no items.</p>');
    }
    $('startBtn').addEventListener('click', startScan);
    $('stopBtn').addEventListener('click', stopScan);
    function setScanButtons(on) { $('startBtn').style.display = on ? 'none' : 'inline-flex'; $('stopBtn').style.display = on ? 'inline-flex' : 'none'; }
    function startScan() {
      if (scanning) return;
      if (typeof Html5Qrcode === 'undefined') return showScanRes('❌ The scanner library did not load. Reload the page.', 'err');
      if (!window.isSecureContext) return showScanRes('❌ The camera only works on a secure (https) page.', 'err');
      Html5Qrcode.getCameras().then(function (cams) {
        if (!cams || !cams.length) throw { name: 'NoCamera' };
        qrScanner = new Html5Qrcode('qr-reader');
        return qrScanner.start({ facingMode: 'environment' }, { fps: 10, qrbox: { width: 220, height: 220 } }, onQRScanned);
      }).then(function () { scanning = true; setScanButtons(true); })
        .catch(function (err) {
          var n = (err && (err.name || err)) + '';
          var m = /NotAllowed|Permission/i.test(n) ? 'Camera permission was denied. Allow camera access in your browser settings.'
                : /NoCamera|NotFound/i.test(n) ? 'No camera was found on this device.'
                : /NotReadable|InUse/i.test(n) ? 'The camera is being used by another app.' : 'Could not start the camera.';
          showScanRes('❌ ' + m, 'err');
        });
    }
    function stopScan() {
      if (!scanning || !qrScanner) return;
      qrScanner.stop().then(function () { qrScanner.clear(); scanning = false; setScanButtons(false); }).catch(function (e) { console.error(e); });
    }
    function resumeScanner() { setTimeout(function () { if (qrScanner && scanning) { try { qrScanner.resume(); } catch (e) {} } }, 2500); }

    function resolveResidentFromQR(text) {
      var t = String(text || '').trim();
      if (/^RT1:[0-9a-f]{32}$/.test(t)) return getResidentByToken(t.slice(4));
      if (ACCEPT_LEGACY_QR) {
        try { var d = JSON.parse(t); if (d && typeof d.id === 'string' && /^[A-Za-z0-9_]{3,60}$/.test(d.id)) return getResidentById(d.id); } catch (e) {}
      }
      return Promise.resolve(null);
    }
    function onQRScanned(text) {
      var ts = Date.now();
      if (scanBusy || (text === lastText && ts - lastTextAt < 4000)) return; // ignore repeated scan events
      scanBusy = true; lastText = text; lastTextAt = ts;
      if (qrScanner) { try { qrScanner.pause(); } catch (e) {} }
      resolveResidentFromQR(text).then(function (r) {
        if (!r) { showScanRes('⚠️ Unknown or invalid QR code.', 'err'); return; }
        if (!activeEventId) { showScanRes('⚠️ Select a distribution event first.', 'err'); return; }
        return claimRelief(activeEventId, r.id).then(function (res) {
          var m = claimMessage(res); showScanRes(m.html, m.type);
          if (res.resident) pushSessionScan(res);
        });
      }).catch(function (e) { console.error(e); showScanRes('❌ ' + errText(e), 'err'); })
        .then(function () { scanBusy = false; resumeScanner(); });
    }
    function showScanRes(msg, type) { var el = $('scRes'); el.innerHTML = msg; el.className = 'sr2 ' + type; el.style.display = 'block'; clearTimeout(el._t); el._t = setTimeout(function () { el.style.display = 'none'; }, 8000); }
    function pushSessionScan(res) {
      sessionScans.unshift({ res: res, time: new Date().toISOString() });
      $('sessionBadge').textContent = sessionScans.length + ' scans';
      $('scanTbody').innerHTML = sessionScans.map(function (s, i) {
        var its = s.res.items && s.res.items.length ? s.res.items.map(function (it) { return it.name + ' ×' + it.qty; }).join(', ') : '—';
        var b = s.res.status === 'ok' ? '<span class="ba bok">✅ Distributed</span>'
              : s.res.status === 'pending-offline' ? '<span class="ba bpd">⏳ Pending Sync</span>'
              : s.res.status === 'duplicate' ? '<span class="ba bdu">⚠️ Duplicate</span>'
              : '<span class="ba ber">⛔ ' + esc(s.res.status) + '</span>';
        return '<tr class="' + (i === 0 ? 'snw' : '') + '"><td>' + (i + 1) + '</td><td><strong>' + esc(s.res.resident.name) + '</strong></td><td>' + esc(s.res.resident.address) + '</td><td style="font-size:.72rem;">' + esc(its) + '</td><td>' + b + '</td><td>' + fmtDate(s.time) + '</td></tr>';
      }).join('');
    }

    // ═══ INVENTORY ═══
    var invEditId = null;
    $('invEditCancel').addEventListener('click', function () { $('invEditModal').classList.remove('open'); invEditId = null; });
    $('invEditSave').addEventListener('click', function () {
      var id = invEditId; if (!id) return;
      var f = { name: $('invEditName').value, category: $('invEditCat').value, unit: $('invEditUnit').value, expirationDate: $('invEditExpiry').value };
      if (!f.name.trim() || !f.unit.trim()) return alert('Item name and unit are required.');
      if (cleanExpiry(f.expirationDate) === null) return alert('Enter a valid expiration date.');
      var result = null;
      run('Saving...', function () { return updateInventoryItem(id, f).then(function (r) { result = r; }); }, function () {
        $('invEditModal').classList.remove('open'); invEditId = null; if (result && !result.changed.length) alert('No changes to save.');
      });
    });
    var currentInvFilter = 'all', invSearch = '';
    var invBtn = $('invAddBtn');
    if (invBtn) invBtn.addEventListener('click', function () {
      var name = $('invName').value.trim(), qty = $('invQty').value;
      if (!name || !(parseInt(qty, 10) >= 1)) return alert('Please fill in item name and a quantity of at least 1.');
      var expiry = $('invExpiry') ? $('invExpiry').value : '';
      if (cleanExpiry(expiry) === null) return alert('Enter a valid expiration date.');
      run('Adding...', function () {
        return addInventoryItem(name, $('invCat').value, qty, $('invUnit').value, expiry);
      }, function () {
        $('invName').value = ''; $('invQty').value = '100'; if ($('invExpiry')) $('invExpiry').value = '';
      });
    });

    var invSearchEl = $('invSearch');
    if (invSearchEl) invSearchEl.addEventListener('input', function (e) { invSearch = e.target.value.toLowerCase().trim(); renderInventory(); });

    var INV_FILTERS = ['invFilterAll', 'invFilterLow', 'invFilterExpiring', 'invFilterExpired', 'invFilterGood'];
    INV_FILTERS.forEach(function (fid) {
      var btn = $(fid);
      if (btn) {
        btn.addEventListener('click', function () {
          currentInvFilter = btn.dataset.invFilter;
          INV_FILTERS.forEach(function (x) {
            var b = $(x); if (b) b.classList.remove('active');
          });
          btn.classList.add('active');
          renderInventory();
        });
      }
    });

    function validityTierOf(item) {
      var es = expiryStatusOf(item);
      if (es.status === 'none' || es.days === null) {
        return { key: 'none', rank: 4, label: 'No Expiry Date', shortLabel: 'Non-Perishable', pct: 100, color: '#5c7c8a', pillBg: '#ecf2f5', pillColor: '#365463', filterBtn: 'invFilterAll', filterKey: 'all', days: null, statusText: 'No expiration date' };
      }
      if (es.days < 0) {
        return { key: 'expired', rank: 0, label: 'Expired (< 0d)', shortLabel: 'Expired', pct: 0, color: '#e74c3c', pillBg: '#fdeaea', pillColor: '#b71c1c', filterBtn: 'invFilterExpired', filterKey: 'expired', days: es.days, statusText: 'Expired ' + Math.abs(es.days) + 'd ago' };
      }
      if (es.days <= 30) {
        return { key: 'soon', rank: 1, label: 'Low Validity (<= 30d)', shortLabel: 'Low Validity', pct: Math.max(8, Math.round(8 + (es.days / 30) * 22)), color: '#f39c12', pillBg: '#fef5e7', pillColor: '#9c5a00', filterBtn: 'invFilterExpiring', filterKey: 'expiring', days: es.days, statusText: es.days + 'd left' };
      }
      if (es.days <= 90) {
        return { key: 'moderate', rank: 2, label: 'Moderate Validity (31-90d)', shortLabel: 'Moderate', pct: Math.round(35 + ((es.days - 30) / 60) * 30), color: '#6ec247', pillBg: '#edf9e6', pillColor: '#2d6a1a', filterBtn: 'invFilterGood', filterKey: 'good', days: es.days, statusText: es.days + 'd left' };
      }
      return { key: 'high', rank: 3, label: 'High Validity (> 90d)', shortLabel: 'High Validity', pct: Math.min(100, Math.round(70 + (Math.min(275, es.days - 90) / 275) * 30)), color: '#2e841c', pillBg: '#e4f5dc', pillColor: '#1a4f0f', filterBtn: 'invFilterGood', filterKey: 'good', days: es.days, statusText: es.days + 'd left' };
    }

    function renderInventoryValidity(items) {
      var donutEl = $('invValidityDonut'), legendEl = $('invValidityLegend'), barsEl = $('invValidityBars');
      var pctEl = $('invValidPctText'), summaryEl = $('invValiditySummaryBadge'), timelineEl = $('invTimelineBadge');
      if (!donutEl || !legendEl || !barsEl) return;

      var tiers = [
        { key: 'high', label: 'High Validity (> 90d)', color: '#2e841c', filterBtn: 'invFilterGood', filterKey: 'good', count: 0, qty: 0 },
        { key: 'moderate', label: 'Moderate (31-90d)', color: '#6ec247', filterBtn: 'invFilterGood', filterKey: 'good', count: 0, qty: 0 },
        { key: 'soon', label: 'Low / Urgent (<= 30d)', color: '#f39c12', filterBtn: 'invFilterExpiring', filterKey: 'expiring', count: 0, qty: 0 },
        { key: 'expired', label: 'Expired (< 0d)', color: '#e74c3c', filterBtn: 'invFilterExpired', filterKey: 'expired', count: 0, qty: 0 },
        { key: 'none', label: 'No Expiry Date', color: '#5c7c8a', filterBtn: 'invFilterAll', filterKey: 'all', count: 0, qty: 0 }
      ];
      var tierMap = {};
      tiers.forEach(function (t) { tierMap[t.key] = t; });

      var enriched = (items || []).map(function (it) {
        var vt = validityTierOf(it);
        var b = tierMap[vt.key];
        b.count++;
        b.qty += Number(it.remainingQty) || 0;
        return { item: it, vt: vt };
      });

      var total = enriched.length;
      var validItems = total - tierMap.expired.count;
      var validPct = total > 0 ? Math.round((validItems / total) * 100) : 0;
      if (pctEl) pctEl.textContent = total > 0 ? (validPct + '%') : '0%';
      if (summaryEl) summaryEl.textContent = validItems + ' / ' + total + ' valid';
      if (timelineEl) timelineEl.textContent = total > 0 ? ('FEFO · ' + total + ' items') : 'FEFO Priority';

      var r = 66, c = 2 * Math.PI * r, offset = 0;
      var segs = '<circle cx="90" cy="90" r="' + r + '" fill="none" stroke="#e9f1e4" stroke-width="20"/>';
      if (total > 0) {
        tiers.forEach(function (t) {
          if (!t.count) return;
          var dash = (t.count / total) * c;
          var sharePct = Math.round((t.count / total) * 100);
          segs += '<circle cx="90" cy="90" r="' + r + '" fill="none" stroke="' + t.color + '" stroke-width="20" stroke-linecap="butt" stroke-dasharray="' + dash.toFixed(2) + ' ' + c.toFixed(2) + '" stroke-dashoffset="' + (-offset).toFixed(2) + '" data-tier="' + t.key + '"><title>' + esc(t.label) + ': ' + t.count + ' items (' + sharePct + '%)</title></circle>';
          offset += dash;
        });
      }
      donutEl.innerHTML = '<svg class="inv-donut-svg" viewBox="0 0 180 180" role="img" aria-label="Stock validity distribution chart">' + segs + '</svg>';

      legendEl.innerHTML = tiers.map(function (t) {
        var share = total > 0 ? Math.round((t.count / total) * 100) : 0;
        var isActive = (t.filterKey !== 'all' && currentInvFilter === t.filterKey);
        return '<button type="button" class="inv-legend-item' + (isActive ? ' active' : '') + '" data-inv-filter-btn="' + t.filterBtn + '" data-inv-filter-key="' + t.filterKey + '" data-tier="' + t.key + '">' +
          '<span class="inv-legend-dot" style="background:' + t.color + ';"></span>' +
          '<div class="inv-legend-info">' +
            '<div class="inv-legend-top"><span>' + esc(t.label) + '</span><span>' + t.count + ' (' + share + '%)</span></div>' +
            '<div class="inv-legend-sub">' + t.qty + ' remaining units</div>' +
            '<div class="inv-legend-bar"><div class="inv-legend-fill" style="width:' + share + '%;background:' + t.color + ';"></div></div>' +
          '</div></button>';
      }).join('');

      if (!legendEl.dataset.bound) {
        legendEl.dataset.bound = '1';
        legendEl.addEventListener('click', function (ev) {
          var row = ev.target.closest('.inv-legend-item');
          if (!row) return;
          var btnId = row.getAttribute('data-inv-filter-btn');
          var nextKey = row.getAttribute('data-inv-filter-key');
          var targetId = (nextKey !== 'all' && currentInvFilter === nextKey) ? 'invFilterAll' : btnId;
          var btn = $(targetId);
          if (btn) btn.click();
        });
      }

      if (!enriched.length) {
        barsEl.innerHTML = '<div class="inv-life-empty">No inventory items yet.</div>';
        return;
      }

      enriched.sort(function (a, b) {
        if (a.vt.rank !== b.vt.rank) return a.vt.rank - b.vt.rank;
        if (a.vt.days !== null && b.vt.days !== null && a.vt.days !== b.vt.days) return a.vt.days - b.vt.days;
        return String(a.item.name || '').localeCompare(String(b.item.name || ''));
      });

      barsEl.innerHTML = enriched.map(function (entry) {
        var it = entry.item, vt = entry.vt;
        var expDateTxt = it.expirationDate ? esc(it.expirationDate) + ' · ' : '';
        return '<div class="inv-life-row tier-' + vt.key + '" data-inv-id="' + esc(it.id || '') + '" data-tier="' + vt.key + '">' +
          '<div class="inv-life-head">' +
            '<span class="inv-life-name">' + esc(it.name) + '</span>' +
            '<span class="inv-life-meta">' + it.remainingQty + ' / ' + it.totalQty + ' ' + esc(it.unit) + '</span>' +
          '</div>' +
          '<div class="inv-life-track"><div class="inv-life-fill" style="width:' + vt.pct + '%;background:' + vt.color + ';"></div></div>' +
          '<div class="inv-life-foot">' +
            '<span class="inv-tier-pill" style="background:' + vt.pillBg + ';color:' + vt.pillColor + ';">' + esc(vt.shortLabel) + ' · ' + vt.pct + '%</span>' +
            '<span>' + expDateTxt + esc(vt.statusText) + '</span>' +
          '</div></div>';
      }).join('');
    }

    function renderInventory() {
      var tbody = $('invTbody'), badge = $('invBadge'); if (!tbody) return;
      badge.textContent = allInventory.length + ' items';

      // Stock + expiry KPI metrics
      var totalCount = allInventory.length, lowCount = 0, expiringCount = 0, expiredCount = 0;
      allInventory.forEach(function (it) {
        var pct = it.totalQty > 0 ? (it.remainingQty / it.totalQty) : 0;
        if (pct <= 0.2 || it.remainingQty === 0) lowCount++;
        var es = expiryStatusOf(it); if (es.status === 'expiring') expiringCount++; if (es.status === 'expired') expiredCount++;
      });
      if ($('statInvTotal')) $('statInvTotal').textContent = totalCount;
      if ($('statInvLow')) $('statInvLow').textContent = lowCount;
      if ($('statInvExpiring')) $('statInvExpiring').textContent = expiringCount;
      if ($('statInvExpired')) $('statInvExpired').textContent = expiredCount;

      renderInventoryValidity(allInventory);

      var filtered = allInventory.slice();
      if (currentInvFilter === 'low') {
        filtered = filtered.filter(function (it) {
          var pct = it.totalQty > 0 ? (it.remainingQty / it.totalQty) : 0;
          return pct <= 0.2 || it.remainingQty === 0;
        });
      } else if (['expiring', 'expired', 'good'].indexOf(currentInvFilter) !== -1) {
        filtered = filtered.filter(function (it) { return expiryStatusOf(it).status === currentInvFilter; });
      }

      if (invSearch) {
        filtered = filtered.filter(function (it) {
          return [it.name, it.category, it.unit].some(function (v) { return String(v || '').toLowerCase().indexOf(invSearch) !== -1; });
        });
      }

      if (!filtered.length) { tbody.innerHTML = '<tr class="es"><td colspan="9">' + (invSearch ? 'No inventory items match "' + esc(invSearch) + '".' : 'No inventory items matching filter.') + '</td></tr>'; return; }
      tbody.innerHTML = filtered.map(function (item, i) {
        var pct = item.totalQty > 0 ? Math.round((item.remainingQty / item.totalQty) * 100) : 0;
        var sc = pct > 50 ? 'bok' : pct > 20 ? 'bdu' : 'ber', sl = pct > 50 ? '[Good]' : pct > 20 ? '[Low]' : '[Critical]';
        var es = expiryStatusOf(item), EXL = { expired: 'Expired', expiring: 'Expiring Soon', good: 'Good', none: 'No expiry date' };
        var vt = validityTierOf(item);
        var expCell = '<span class="exp-badge ' + es.status + '">' + EXL[es.status] + '</span>' +
          (es.status === 'none' ? '' : '<span class="exp-date">' + esc(item.expirationDate) + (es.status === 'expired' ? ' · ' + Math.abs(es.days) + 'd ago' : ' · ' + es.days + 'd left') + '</span>') +
          '<div class="exp-meter" title="' + esc(vt.label) + ' (' + vt.pct + '%)"><div class="exp-meter-track"><div class="exp-meter-fill" style="width:' + vt.pct + '%;background:' + vt.color + ';"></div></div><span class="exp-meter-lbl">' + esc(vt.shortLabel) + ' (' + vt.pct + '%)</span></div>';
        var acts = isAdmin ? actBtn('restock', item.id, '+ Restock', 'background:#d4f4e0;color:#0e7a35;') + ' ' + actBtn('editInv', item.id, 'Edit', 'background:#d4eeff;color:#1a6aaa;') + ' ' + actBtn('delInv', item.id, 'Delete', '', 'dl') : '<span style="font-size:.68rem;color:var(--text-muted);">view only</span>';

        return '<tr class="' + (es.status === 'expired' ? 'row-expired' : es.status === 'expiring' ? 'row-expiring' : '') + '"><td>' + (i + 1) + '</td><td><strong>' + esc(item.name) + '</strong></td><td>' + esc(item.category) + '</td><td>' + item.totalQty + '</td><td><strong>' + item.remainingQty + '</strong></td><td>' + esc(item.unit) + '</td><td><span class="ba ' + sc + '">' + sl + ' (' + pct + '%)</span></td><td>' + expCell + '</td><td>' + acts + '</td></tr>';
      }).join('');
    }
    function renderMovements() {
      if (!isAdmin) return;
      var tbody = $('movTbody'); if (!tbody) return;
      getStockMovements(40).then(function (list) {
        $('movBadge').textContent = list.length;
        if (!list.length) { tbody.innerHTML = '<tr class="es"><td colspan="6">No movements yet.</td></tr>'; return; }
        var tl = { in: '[In] Added', out: '[Out] Distributed', release: '[Release] Restored', adjust: '[Adjust]', delete: '[Del] Removed' };
        tbody.innerHTML = list.map(function (m) { return '<tr><td>' + fmtDate(m.at) + '</td><td>' + esc(m.itemName) + '</td><td>' + (tl[m.type] || esc(m.type)) + '</td><td>' + m.qty + '</td><td style="font-size:.7rem;">' + esc(m.ref) + '</td><td>' + esc(m.by) + '</td></tr>'; }).join('');
      }).catch(function (e) { console.error(e); });
    }

    // ═══ EVENTS ═══
    var evtDate = $('evtDate'); if (evtDate) evtDate.valueAsDate = new Date();
    function renderEventItemInputs(wrapId, selectedMap) {
      var wrap = $(wrapId); if (!wrap) return;
      var map = selectedMap || {}, rendered = {};
      var rows = allInventory.map(function (i) {
        rendered[i.id] = true;
        var cur = map[i.id];
        var q = cur !== undefined ? (typeof cur === 'object' ? (cur.qty || 0) : cur) : 0;
        return '<span>' + esc(i.name) + ' <small style="color:var(--text-muted);">(' + esc(i.unit) + ', stock: ' + i.remainingQty + (i.expirationDate ? ' | Exp: ' + esc(i.expirationDate) + (expiryStatusOf(i).status === 'expired' ? ' — EXPIRED' : '') : '') + ')</small></span><input class="dash-input" type="number" min="0" max="1000" data-inv="' + esc(i.id) + '" data-name="' + esc(i.name) + '" data-unit="' + esc(i.unit) + '" value="' + esc(q || 0) + '"/>';
      });
      Object.keys(map).forEach(function (id) {
        if (rendered[id]) return;
        var cur = map[id];
        if (!cur || typeof cur !== 'object' || !(cur.qty > 0)) return;
        rows.push('<span>' + esc(cur.name || id) + ' <small style="color:var(--text-muted);">(' + esc(cur.unit || 'unit') + ', archived)</small></span><input class="dash-input" type="number" min="0" max="1000" data-inv="' + esc(id) + '" data-name="' + esc(cur.name || id) + '" data-unit="' + esc(cur.unit || 'unit') + '" value="' + esc(cur.qty) + '"/>');
      });
      if (!rows.length) { wrap.innerHTML = '<span style="grid-column:span 2;font-weight:600;font-style:italic;color:var(--text-muted);">Add inventory items first.</span>'; return; }
      wrap.innerHTML = rows.join('');
    }
    function collectEventItems(wrapId) {
      var wrap = $(wrapId), items = {}; if (!wrap) return items;
      wrap.querySelectorAll('input[data-inv]').forEach(function (inp) {
        var q = parseInt(inp.value, 10), inv = allInventory.find(function (v) { return v.id === inp.dataset.inv; });
        var name = inv ? inv.name : (inp.dataset.name || '');
        var unit = inv ? inv.unit : (inp.dataset.unit || 'unit');
        if (q > 0 && name) items[inp.dataset.inv] = { name: name, unit: unit, qty: Math.min(q, 1000) };
      });
      return items;
    }
    function renderEvtItemsForm() {
      var wrap = $('evtItemsList'); if (!wrap) return;
      wrap.querySelectorAll('input[data-inv]').forEach(function (i) { evtQtyDraft[i.dataset.inv] = i.value; });
      renderEventItemInputs('evtItemsList', evtQtyDraft);
    }
    function toggleEvtItems() {
      var show = $('evtCat').value === 'distribution';
      if ($('evtItemsWrap')) $('evtItemsWrap').style.display = show ? 'block' : 'none';
      if ($('evtRationingWrap')) $('evtRationingWrap').style.display = show ? 'block' : 'none';
    }
    $('evtCat').addEventListener('change', toggleEvtItems); toggleEvtItems();

    // "All" and the individual boxes stay in step: All checks/unchecks everything; ticking every box ticks All; unticking one unticks All.
    // The hidden input holds 'all' (when All is ticked), a comma list, or '' (nothing chosen).
    function checklistParts(wrapId, allVal) {
      var wrap = $(wrapId); if (!wrap) return null;
      var boxes = Array.prototype.slice.call(wrap.querySelectorAll('input[type="checkbox"]'));
      return { wrap: wrap, all: boxes.filter(function (c) { return c.value === allVal; })[0], opts: boxes.filter(function (c) { return c.value !== allVal; }) };
    }
    function updateChecklistHidden(wrapId, allVal, inputId) {
      var P = checklistParts(wrapId, allVal), h = $(inputId); if (!P || !h) return;
      var chosen = P.opts.filter(function (c) { return c.checked; }).map(function (c) { return c.value; });
      h.value = (P.all && P.all.checked) || (P.opts.length && chosen.length === P.opts.length) ? allVal : chosen.join(',');
    }
    function syncChecklist(wrapId, allVal, inputId) {
      var P = checklistParts(wrapId, allVal); if (!P) return;
      P.wrap.addEventListener('change', function (e) {
        if (!e.target || e.target.type !== 'checkbox') return;
        var Q = checklistParts(wrapId, allVal);
        if (e.target.value === allVal) Q.opts.forEach(function (c) { c.checked = Q.all.checked; });
        else if (Q.all) Q.all.checked = Q.opts.every(function (c) { return c.checked; });
        updateChecklistHidden(wrapId, allVal, inputId);
      });
      updateChecklistHidden(wrapId, allVal, inputId);
    }
    /** Pre-fills a checklist from a stored value ('all' or 'Purok 1,Purok 2'). */
    function setChecklist(wrapId, allVal, inputId, stored) {
      var P = checklistParts(wrapId, allVal); if (!P) return;
      var list = String(stored || 'all').split(',').map(function (x) { return x.trim(); }).filter(Boolean), isAll = !list.length || list.indexOf(allVal) !== -1;
      P.opts.forEach(function (c) { c.checked = isAll || list.indexOf(c.value) !== -1; });
      if (P.all) P.all.checked = P.opts.every(function (c) { return c.checked; });
      updateChecklistHidden(wrapId, allVal, inputId);
    }
    function sitiosForTargetPurok(targetP) {
      var pks = (!targetP || targetP === 'all') ? PUROK_OPTIONS : String(targetP).split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      var out = [], seen = {};
      pks.forEach(function (pk) {
        (typeof sitiosForPurok === 'function' ? sitiosForPurok(pk) : []).forEach(function (st) {
          if (!seen[st]) { seen[st] = true; out.push(st); }
        });
      });
      return out;
    }
    function renderTargetSitioChecklist(wrapId, inputId, purokInputId, storedSitios) {
      var wrap = $(wrapId), inp = $(inputId), pInp = $(purokInputId);
      if (!wrap || !inp || !pInp) return;
      var available = sitiosForTargetPurok(pInp.value);
      var storedVal = storedSitios !== undefined ? storedSitios : inp.value;
      var list = String(storedVal || 'all').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
      var isAll = !list.length || list.indexOf('all') !== -1;
      if (!available.length) {
        wrap.innerHTML = '<span style="font-size:.72rem;color:var(--text-muted);font-style:italic;">Select at least one Target Purok first.</span>';
        inp.value = 'all';
        return;
      }
      var allHtml = '<label style="display:inline-flex;align-items:center;gap:5px;font-size:.76rem;cursor:pointer;font-weight:700;color:var(--g3);"><input type="checkbox" value="all"' + (isAll ? ' checked' : '') + '/> [All] All Sitios</label>';
      var itemsHtml = available.map(function (st) {
        var base = st.replace(/^sitio\s+/i, '').toLowerCase();
        var chk = isAll || list.some(function (x) { return x.toLowerCase() === st.toLowerCase() || x.replace(/^sitio\s+/i, '').trim().toLowerCase() === base; });
        return '<label style="display:inline-flex;align-items:center;gap:5px;font-size:.75rem;cursor:pointer;"><input type="checkbox" value="' + esc(st) + '"' + (chk ? ' checked' : '') + '/> ' + esc(st) + '</label>';
      }).join('');
      wrap.innerHTML = allHtml + itemsHtml;
      var allCb = wrap.querySelector('input[value="all"]'), optCbs = Array.prototype.slice.call(wrap.querySelectorAll('input:not([value="all"])'));
      if (allCb) allCb.checked = optCbs.length > 0 && optCbs.every(function (c) { return c.checked; });
      updateChecklistHidden(wrapId, 'all', inputId);
    }
    function bindTargetSitioChecklist(wrapId, inputId, purokWrapId, purokInputId) {
      var wrap = $(wrapId), pWrap = $(purokWrapId);
      if (wrap) {
        wrap.addEventListener('change', function (e) {
          if (!e.target || e.target.type !== 'checkbox') return;
          var P = checklistParts(wrapId, 'all'); if (!P) return;
          if (e.target.value === 'all') P.opts.forEach(function (c) { c.checked = P.all.checked; });
          else if (P.all) P.all.checked = P.opts.length > 0 && P.opts.every(function (c) { return c.checked; });
          updateChecklistHidden(wrapId, 'all', inputId);
        });
      }
      if (pWrap) {
        pWrap.addEventListener('change', function () {
          renderTargetSitioChecklist(wrapId, inputId, purokInputId);
        });
      }
      renderTargetSitioChecklist(wrapId, inputId, purokInputId, 'all');
    }
    syncChecklist('evtTargetGroupsWrap', 'all', 'evtTargetGroup');
    syncChecklist('evtTargetPuroksWrap', 'all', 'evtTargetPurok');
    syncChecklist('evtEditTargetGroupsWrap', 'all', 'evtEditTargetGroup');
    syncChecklist('evtEditTargetPuroksWrap', 'all', 'evtEditTargetPurok');
    bindTargetSitioChecklist('evtTargetSitiosWrap', 'evtTargetSitio', 'evtTargetPuroksWrap', 'evtTargetPurok');
    bindTargetSitioChecklist('evtEditTargetSitiosWrap', 'evtEditTargetSitio', 'evtEditTargetPuroksWrap', 'evtEditTargetPurok');

    function resetChecklist(wrapId, allVal, inputId) { setChecklist(wrapId, allVal, inputId, 'all'); }

    $('evtAddBtn').addEventListener('click', function () {
      var title = $('evtTitle').value.trim(), cat = $('evtCat').value, date = $('evtDate').value;
      var targetG = $('evtTargetGroup') ? $('evtTargetGroup').value : 'all';
      var targetP = $('evtTargetPurok') ? $('evtTargetPurok').value : 'all';
      var targetS = $('evtTargetSitio') ? $('evtTargetSitio').value : 'all';
      var rationingMode = ($('evtRationingMode') && $('evtRationingMode').value === 'tiered') ? 'tiered' : 'fixed';
      if (!title || !date) return alert('Please fill in at least the Event Title and Date.');
      if (!targetG || !targetP || !targetS) return alert('Select at least one target beneficiary group, purok, and sitio (or tick All).');
      var items = null;
      if (cat === 'distribution') {
        items = collectEventItems('evtItemsList');
        if (!Object.keys(items).length) return alert('Enter a quantity (1 or more) for at least one item.');
      }
      run('Posting event...', function () {
        return addEvent(title, $('evtDesc').value, cat, date, $('evtTime').value, $('evtLocation').value, items, targetG, targetP, targetS, rationingMode);
      }, function () {
        ['evtTitle', 'evtDesc', 'evtLocation', 'evtTime'].forEach(function (id) { $(id).value = ''; });
        if ($('evtRationingMode')) $('evtRationingMode').value = 'fixed';
        resetChecklist('evtTargetGroupsWrap', 'all', 'evtTargetGroup');
        resetChecklist('evtTargetPuroksWrap', 'all', 'evtTargetPurok');
        renderTargetSitioChecklist('evtTargetSitiosWrap', 'evtTargetSitio', 'evtTargetPurok', 'all');
        evtQtyDraft = {}; renderEvtItemsForm();
      });
    });
    function setEvtFilterActive(activeId) {
      ['evtFilterAll', 'evtFilterUp', 'evtFilterDone'].forEach(function (id) { var b = $(id); if (b) { b.style.background = ''; b.style.color = ''; } });
      var ab = $(activeId); if (ab) { ab.style.background = 'var(--g4)'; ab.style.color = '#fff'; }
    }
    $('evtFilterAll').addEventListener('click', function () { evtFilter = 'all'; setEvtFilterActive('evtFilterAll'); renderEvents(); });
    $('evtFilterUp').addEventListener('click', function () { evtFilter = 'upcoming'; setEvtFilterActive('evtFilterUp'); renderEvents(); });
    $('evtFilterDone').addEventListener('click', function () { evtFilter = 'completed'; setEvtFilterActive('evtFilterDone'); renderEvents(); });

    var VSTATUS_LABELS_FULL = { all: 'All Residents', none: 'Regular Residents', senior: 'Senior Citizens', indigent: 'Indigent / 4Ps', pwd: 'PWD', disaster: 'Disaster-Affected' };
    function fmtTargetGroups(str) {
      if (!str || str === 'all') return 'All Residents';
      var parts = str.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      if (!parts.length || parts.indexOf('all') !== -1) return 'All Residents';
      return parts.map(function (p) { return VSTATUS_LABELS_FULL[p] || p; }).join(', ');
    }
    var editingEvt = null;
    function openEventEdit(id) {
      var e = allEvents.find(function (x) { return x.id === id; }); if (!e) return; editingEvt = id;
      $('evtEditSub').textContent = e.title; $('evtEditTitle').value = e.title || ''; $('evtEditDate').value = e.eventDate || ''; $('evtEditTime').value = e.eventTime || '';
      $('evtEditLoc').value = e.location || ''; $('evtEditDesc').value = e.description || '';
      setChecklist('evtEditTargetGroupsWrap', 'all', 'evtEditTargetGroup', e.targetGroup);     // saved targets are shown exactly as stored
      setChecklist('evtEditTargetPuroksWrap', 'all', 'evtEditTargetPurok', e.targetPurok);
      renderTargetSitioChecklist('evtEditTargetSitiosWrap', 'evtEditTargetSitio', 'evtEditTargetPurok', e.targetSitio || 'all');
      var isDist = e.category === 'distribution';
      if ($('evtEditRationingWrap')) $('evtEditRationingWrap').style.display = isDist ? 'block' : 'none';
      if ($('evtEditItemsWrap')) $('evtEditItemsWrap').style.display = isDist ? 'block' : 'none';
      if ($('evtEditRationingMode')) $('evtEditRationingMode').value = e.rationingMode === 'tiered' ? 'tiered' : 'fixed';
      if (isDist) renderEventItemInputs('evtEditItemsList', e.items || {});
      $('evtEditModal').classList.add('open');
    }
    $('evtEditCancel').addEventListener('click', function () { $('evtEditModal').classList.remove('open'); editingEvt = null; });
    $('evtEditSave').addEventListener('click', function () {
      var id = editingEvt; if (!id) return;
      var curEvt = allEvents.find(function (x) { return x.id === id; });
      var f = { title: $('evtEditTitle').value, eventDate: $('evtEditDate').value, eventTime: $('evtEditTime').value, location: $('evtEditLoc').value, description: $('evtEditDesc').value,
        targetGroup: $('evtEditTargetGroup').value, targetPurok: $('evtEditTargetPurok').value,
        targetSitio: $('evtEditTargetSitio') ? $('evtEditTargetSitio').value : 'all' };
      if (!f.title.trim() || !f.eventDate) return alert('Please fill in at least the Event Title and Date.');
      if (!f.targetGroup || !f.targetPurok || !f.targetSitio) return alert('Select at least one target beneficiary group, purok, and sitio (or tick All).');
      if (curEvt && curEvt.category === 'distribution') {
        f.rationingMode = ($('evtEditRationingMode') && $('evtEditRationingMode').value === 'tiered') ? 'tiered' : 'fixed';
        if ($('evtEditItemsList')) {
          f.items = collectEventItems('evtEditItemsList');
          if (!Object.keys(f.items).length) return alert('Enter a quantity (1 or more) for at least one item.');
        }
      }
      var result = null;
      run('Saving...', function () { return updateEvent(id, f).then(function (r) { result = r; }); }, function () {
        $('evtEditModal').classList.remove('open'); editingEvt = null;
        if (!result.changed.length) alert('No changes to save.');
      });
    });
    function fmtTargetPuroks(str) {
      if (!str || str === 'all') return 'All Puroks';
      var parts = str.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      if (!parts.length || parts.indexOf('all') !== -1) return 'All Puroks';
      return parts.join(', ');
    }

    function renderEvents() {
      var wrap = $('evtList'), badge = $('evtBadge'); if (!wrap) return;
      var list = allEvents.slice().reverse();
      if (evtFilter === 'upcoming')  list = list.filter(function (e) { return e.status === 'upcoming'; });
      if (evtFilter === 'completed') list = list.filter(function (e) { return e.status === 'completed'; });
      badge.textContent = list.length + ' events';
      if (!list.length) { wrap.innerHTML = '<p style="color:var(--text-muted);font-size:.8rem;font-style:italic;">No events found.</p>'; return; }
      wrap.innerHTML = list.map(function (e) {
        var dt = new Date(e.eventDate + 'T00:00'), day = dt.getDate(), month = dt.toLocaleString('en-PH', { month: 'short' }), time = e.eventTime ? formatTime12(e.eventTime) : 'All day';
        var sc = { upcoming: 'evs-upcoming', ongoing: 'evs-ongoing', completed: 'evs-completed', cancelled: 'evs-cancelled' }[e.status] || 'evs-upcoming';
        var sl = { upcoming: '[Upcoming]', ongoing: '[Ongoing]', completed: '[Completed]', cancelled: '[Cancelled]' }[e.status] || '[Upcoming]';
        var b = '';
        function sb(st, label, style) { return '<button class="tbn mk" data-act="evtStatus" data-id="' + esc(e.id) + '" data-status="' + st + '"' + (style ? ' style="' + style + '"' : '') + '>' + label + '</button> '; }
        if (e.status === 'upcoming') b += sb('ongoing', 'Start') + sb('completed', 'Done', 'background:#e8e8e8;color:#555;') + sb('cancelled', 'Cancel', 'background:#ffe8e8;color:#cc2200;');
        if (e.status === 'ongoing')  b += sb('completed', 'Complete', 'background:#d4f4e0;color:#0e7a35;') + sb('cancelled', 'Cancel', 'background:#ffe8e8;color:#cc2200;');
        if (isAdmin && (e.status === 'upcoming' || e.status === 'ongoing')) b += actBtn('smsEvent', e.id, '📲 SMS', 'background:#e8f5e0;color:#1e7a38;font-weight:700;') + ' ';
        b += actBtn('editEvt', e.id, 'Edit', 'background:#d4eeff;color:#1a6aaa;') + actBtn('delEvt', e.id, 'Delete', '', 'dl');
        var rationLbl = e.rationingMode === 'tiered' ? 'Base 1x pack (Family tiers 1-3: 1x, 4-6: 2x, 7+: 3x): ' : 'Per household (1x): ';
        var items = e.items ? '<div style="font-size:.72rem;color:var(--g3);font-weight:700;margin-bottom:6px;">' + rationLbl + Object.keys(e.items).map(function (k) { return esc(e.items[k].name) + ' ×' + e.items[k].qty + ' ' + esc(e.items[k].unit); }).join(', ') + '</div>' : '';
        var tg = fmtTargetGroups(e.targetGroup);
        var tp = fmtTargetPuroks(e.targetPurok);
        var ts = (e.targetSitio && e.targetSitio !== 'all') ? (' · Sitio: ' + e.targetSitio.split(',').join(', ')) : '';
        var targetBadge = '<span class="ba" style="background:#eaf2fd;color:#1e40af;font-weight:700;margin-left:6px;">Target: ' + esc(tg) + ' | ' + esc(tp + ts) + '</span>';

        return '<div class="event-card ev-' + esc(e.category) + '"><div class="event-date-box"><div class="event-date-day">' + day + '</div><div class="event-date-month">' + esc(month) + '</div><div class="event-date-time">' + esc(time) + '</div></div>' +
          '<div class="event-body"><div class="event-title">[' + esc(e.category.toUpperCase()) + '] ' + esc(e.title) + targetBadge + '</div>' + (e.description ? '<div class="event-desc">' + esc(e.description) + '</div>' : '') + items +
          '<div class="event-meta"><span>Lugar: ' + esc(e.location) + '</span><span>By: ' + esc(e.postedBy) + '</span><span class="ev-status-badge ' + sc + '">' + sl + '</span></div><div style="margin-top:10px;">' + b + '</div></div></div>';
      }).join('');
    }

    // ═══ ANNOUNCEMENTS ═══
    var currentAnnImage = null;
    var annImgInput = $('annImageInput');
    if (annImgInput) {
      annImgInput.addEventListener('change', function (e) {
        var file = e.target.files && e.target.files[0];
        if (!file) return;
        compressImageFile(file, 800, 0.65).then(function (res) {
          currentAnnImage = res.dataUrl;
          if ($('annImageName')) $('annImageName').textContent = file.name + ' (' + res.sizeKb + ' KB)';
          if ($('annImagePreview')) $('annImagePreview').src = res.dataUrl;
          if ($('annImagePreviewWrap')) $('annImagePreviewWrap').style.display = 'block';
          if ($('annImageRemoveBtn')) $('annImageRemoveBtn').style.display = 'inline-block';
        }).catch(function (err) {
          alert('Could not attach image: ' + err.message);
        });
      });
    }
    var annImgRemBtn = $('annImageRemoveBtn');
    if (annImgRemBtn) {
      annImgRemBtn.addEventListener('click', function () {
        currentAnnImage = null;
        if (annImgInput) annImgInput.value = '';
        if ($('annImageName')) $('annImageName').textContent = 'No picture attached';
        if ($('annImagePreview')) $('annImagePreview').src = '';
        if ($('annImagePreviewWrap')) $('annImagePreviewWrap').style.display = 'none';
        this.style.display = 'none';
      });
    }

    $('annPostBtn').addEventListener('click', function () {
      var title = $('annTitle').value.trim(), body = $('annBody').value.trim();
      if (!title || !body) return alert('Please fill in title and message.');
      run('Posting...', function () { return addAnnouncement(title, body, $('annCat').value, currentAnnImage); }, function () {
        $('annTitle').value = ''; $('annBody').value = '';
        if (annImgRemBtn) annImgRemBtn.click();
      });
    });
    function renderAnnouncements() {
      var wrap = $('annListDash'), badge = $('annBadge'); if (!wrap) return;
      badge.textContent = allAnnouncements.length + ' posts';
      if (!allAnnouncements.length) { wrap.innerHTML = '<p style="padding:16px 20px;color:var(--text-muted);font-size:.8rem;font-style:italic;">No announcements yet.</p>'; return; }
      wrap.innerHTML = allAnnouncements.map(function (a) {
        var imgHtml = a.image ? '<div style="margin-top:8px;"><img src="' + esc(a.image) + '" style="max-height:90px;max-width:150px;object-fit:cover;border-radius:6px;border:1px solid #c8e8a0;cursor:pointer;" onclick="window.open(\'' + esc(a.image) + '\',\'_blank\')" title="Click to view full photo"/></div>' : '';
        return '<div style="padding:14px 20px;border-bottom:1.5px solid #edf5e0;"><div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;"><div>' +
          '<div style="font-size:.85rem;font-weight:800;color:var(--g2);">' + (CATICONS[a.category] || '[Notice]') + ' ' + esc(a.title) + '</div>' +
          '<div style="font-size:.76rem;color:var(--text-mid);margin-top:4px;line-height:1.5;">' + esc(a.body) + '</div>' +
          imgHtml +
          '<div style="font-size:.65rem;color:var(--text-muted);margin-top:5px;">Posted by ' + esc(a.postedBy) + ' · ' + fmtDate(a.createdAt) + '</div></div>' +
          '<div style="white-space:nowrap;">' + (isAdmin ? actBtn('smsAnn', a.id, '📲 SMS', 'background:#e8f5e0;color:#1e7a38;font-weight:700;') + ' ' : '') + actBtn('editAnn', a.id, 'Edit', 'background:#d4eeff;color:#1a6aaa;') + ' ' + actBtn('delAnn', a.id, 'Delete', '', 'dl') + '</div></div></div>';
      }).join('');
    }

    // ═══ INSIGHTS (computed locally; nothing is sent to any outside service) ═══
    var CHIP_TITLES = { overview: '📊 Distribution Overview', recommend: '💡 Recommendations', risk: '⚠️ At-Risk Households', inventory: '📦 Inventory Analysis', progress: '📈 Progress Report', equity: '⚖️ Equity & Fairness' };
    var CATS = ['indigent', 'pwd', 'senior', 'disaster', 'none'];
    var CATLABELS = { indigent: 'Indigent/4Ps', pwd: 'PWD', senior: 'Senior Citizen', disaster: 'Disaster-Affected', none: 'None/Other' };
    function catStats() {
      return CATS.map(function (c) {
        var g = allResidents.filter(function (r) { return residentHasCategory(r, c); });
        var el = g.filter(function (r) { return r.eligible && !r.revoked; }), sv = g.filter(function (r) { return allClaims[r.id]; });
        var target = g.filter(function (r) { return (r.eligible && !r.revoked) || allClaims[r.id]; }).length;
        return { c: c, total: g.length, eligible: el.length, served: sv.length, target: target, pct: target ? Math.round(sv.length / target * 100) : 0, unserved: el.filter(function (r) { return !allClaims[r.id]; }) };
      });
    }
    function insight(key) {
      var s = computeStats(allResidents, allClaims), ev = activeEvent(), L = [], cs = catStats();
      var evName = ev ? '“' + ev.title + '”' : '(no event selected)';
      if (key === 'overview') {
        L.push('Event: ' + evName); L.push('Households registered: ' + s.total + ' (' + s.totalMembers + ' people)'); L.push('Eligible households: ' + s.eligible);
        L.push('Served: ' + s.distributed + ' (' + s.pct + '%)'); L.push('Still waiting: ' + s.pending); L.push('Awaiting approval: ' + s.pendingApproval); L.push('IDs verified: ' + s.idVerified + ' of ' + s.total);
      } else if (key === 'recommend') {
        if (s.pendingApproval) L.push('• ' + s.pendingApproval + ' households are waiting for approval — review them in Residents.');
        if (s.total - s.idVerified > 0) L.push('• ' + (s.total - s.idVerified) + ' households have no verified ID. Schedule in-person ID checking at the barangay hall.');
        cs.filter(function (x) { return x.target > 0 && x.pct < 50; }).forEach(function (x) { L.push('• ' + CATLABELS[x.c] + ' households have only ' + x.pct + '% coverage — prioritise them.'); });
        var low = allInventory.filter(function (i) { return i.totalQty > 0 && i.remainingQty / i.totalQty <= 0.2; });
        if (low.length) L.push('• Restock soon: ' + low.map(function (i) { return i.name; }).join(', ') + '.');
        if (ev && ev.status !== 'ongoing') L.push('• The selected event is “' + ev.status + '”. Start it before distributing.');
        var dups = Object.keys(dupCounts).filter(function (k) { return dupCounts[k] > 1; }).length;
        if (dups) L.push('• ' + dups + ' possible duplicate household records — check Residents.');
        if (!L.length) L.push('Nothing urgent. Keep scanning and monitor stock.');
      } else if (key === 'risk') {
        var risky = [];
        cs.forEach(function (x) { if (x.c !== 'none') x.unserved.forEach(function (r) { risky.push(r); }); });
        L.push('Eligible vulnerable households not yet served in ' + evName + ': ' + risky.length);
        risky.slice(0, 15).forEach(function (r) { L.push('• ' + r.name + ' — ' + (r.purok || r.address) + ' (' + CATLABELS[r.vulnerabilityStatus] + ', ' + (r.familySize || 1) + ' members)'); });
        if (risky.length > 15) L.push('… and ' + (risky.length - 15) + ' more.');
        var ni = allResidents.filter(function (r) { return !r.eligible && !r.revoked && r.vulnerabilityStatus !== 'none'; }).length;
        if (ni) L.push('Also: ' + ni + ' vulnerable households are not yet approved.');
      } else if (key === 'inventory') {
        if (!allInventory.length) L.push('No inventory recorded.');
        allInventory.forEach(function (i) {
          var per = ev && ev.items && ev.items[i.id] ? ev.items[i.id].qty : 0, can = per ? Math.floor(i.remainingQty / per) : null;
          var pct = i.totalQty ? Math.round(i.remainingQty / i.totalQty * 100) : 0;
          L.push('• ' + i.name + ': ' + i.remainingQty + '/' + i.totalQty + ' ' + i.unit + ' (' + pct + '%)' + (can !== null ? ' — enough for ' + can + ' more households' : '') + (pct <= 20 ? '  ⚠ LOW' : ''));
        });
        if (ev) L.push('Households still waiting: ' + s.pending);
      } else if (key === 'progress') {
        L.push('RELIEF DISTRIBUTION PROGRESS — Barangay Sta. Fe, San Marcelino, Zambales'); L.push('Event: ' + evName + ' · Report date: ' + new Date().toLocaleDateString('en-PH'));
        L.push('Registered households: ' + s.total + ' · Eligible: ' + s.eligible); L.push('Households served: ' + s.distributed + ' (' + s.pct + '% coverage) · Pending: ' + s.pending);
        cs.filter(function (x) { return x.target; }).forEach(function (x) { L.push('  - ' + CATLABELS[x.c] + ': ' + x.served + ' of ' + x.target + ' (' + x.pct + '%)'); });
      } else if (key === 'equity') {
        var totSrv = cs.reduce(function (a, x) { return a + x.served; }, 0);
        L.push('Share of registered households vs share of those served in ' + evName + ':');
        cs.forEach(function (x) { if (!x.total) return; L.push('• ' + CATLABELS[x.c] + ': ' + Math.round(x.total / Math.max(1, s.total) * 100) + '% of registered, ' + (totSrv ? Math.round(x.served / totSrv * 100) : 0) + '% of served, coverage ' + x.pct + '%'); });
        var weak = cs.filter(function (x) { return x.c !== 'none' && x.target && x.pct < s.pct - 10; });
        L.push(weak.length ? 'Gap: ' + weak.map(function (x) { return CATLABELS[x.c]; }).join(', ') + ' are below the overall coverage.' : 'No vulnerable group is lagging far behind the overall coverage.');
      }
      return L.join('\n');
    }
    document.querySelectorAll('.insight-chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        document.querySelectorAll('.insight-chip').forEach(function (c) { c.classList.remove('active'); }); chip.classList.add('active');
        $('aiCardTitle').textContent = CHIP_TITLES[chip.dataset.prompt] || 'Insights';
        var el = $('aiResponse'); el.className = 'ai-response'; el.textContent = insight(chip.dataset.prompt);
      });
    });
    function updateAiStats() {
      var s = computeStats(allResidents, allClaims), cs = catStats();
      var cov = $('aiCoverageRate'); if (cov) cov.textContent = s.pct + '%';
      var cd = $('aiCoverageDesc'); if (cd) cd.textContent = s.distributed + ' of ' + (s.distributed + s.pending) + ' eligible households served';
      var av = $('aiAvgFamily'); if (av) av.textContent = s.total ? (s.totalMembers / s.total).toFixed(1) : '—';
      var top = cs.slice().sort(function (a, b) { return b.total - a.total; })[0];
      if ($('aiTopCategory') && top) $('aiTopCategory').textContent = CATLABELS[top.c];
      if ($('aiTopCategoryCount') && top) $('aiTopCategoryCount').textContent = top.total + ' households';
    }

    // ═══ REPORTS (Barangay Sta. Fe Demographics, DSWD Annex N RDS, Head of Families, & Logs) ═══
    var repRdsLastEvtId = null;
    function shortSex(s) { return s === 'Male' ? 'M' : (s === 'Female' ? 'F' : '—'); }
    function fmtDobSlash(dobStr) {
      var d = typeof cleanDateOfBirth === 'function' ? cleanDateOfBirth(dobStr) : '';
      if (!d) return '—';
      var p = d.split('-');
      return p[1] + '/' + p[2] + '/' + p[0];
    }
    function resLookupMap() {
      var m = {};
      allResidents.forEach(function (r) { if (r && r.id) m[r.id] = r; });
      return m;
    }
    function loadClaimsForRepEvent(evId, cb) {
      if (!evId) return cb({});
      if (evId === activeEventId) return cb(allClaims || {});
      getClaims(evId).then(function (m) { cb(m || {}); }).catch(function () { cb({}); });
    }
    function filterByPurokScope(list, purokScope, sitioScope) {
      var out = (!purokScope || purokScope === 'all')
        ? list.slice()
        : list.filter(function (r) { return purokScope === 'none' ? !purokOf(r) : purokOf(r) === purokScope; });
      if (sitioScope && sitioScope !== 'all') {
        out = out.filter(function (r) {
          var st = typeof sitioOf === 'function' ? sitioOf(r) : (r.sitio || '');
          return sitioScope === 'none' ? !st : st === sitioScope;
        });
      }
      return out;
    }
    function printBrgySheet(html) {
      var host = $('repPrintSheet');
      if (!host) return;
      host.innerHTML = html;
      document.body.classList.add('printing-brgy-report');
      var cleanupPrint = function () { document.body.classList.remove('printing-brgy-report'); };
      window.addEventListener('afterprint', cleanupPrint, { once: true });
      setTimeout(cleanupPrint, 2000);
      if (typeof window.print === 'function') window.print();
    }
    function downloadBrgyPdf(model, filename) {
      if (typeof ReportPDF === 'undefined' || typeof ReportPDF.build !== 'function') {
        return Promise.reject(new Error('PDF generator is unavailable.'));
      }
      var logoP = typeof fetch === 'function'
        ? fetch('barangay-logo.jpeg').then(function (r) { return r && r.ok ? r.arrayBuffer() : null; }).then(function (b) { return b ? new Uint8Array(b) : null; }).catch(function () { return null; })
        : Promise.resolve(null);
      return logoP.then(function (logo) {
        var bytes = ReportPDF.build(model, { logo: logo });
        dlBlob(new Blob([bytes], { type: 'application/pdf' }), filename);
        return { name: filename, bytes: bytes };
      });
    }

    function computeDemographicsData(purokScope, claimsMap, eligFilter, sitioScope) {
      var list = filterByPurokScope(allResidents, purokScope, sitioScope);
      var claims = claimsMap || {};
      var ageMap = {};
      var ageOrder = (typeof AGE_BRACKETS !== 'undefined' ? AGE_BRACKETS : [
        { key: '0-12', label: '0 - 12 (Children)' }, { key: '13-17', label: '13 - 17 (Youth / Minors)' },
        { key: '18-29', label: '18 - 29 (Young Adults)' }, { key: '30-44', label: '30 - 44 (Adults)' },
        { key: '45-59', label: '45 - 59 (Middle-Aged)' }, { key: '60+', label: '60+ (Senior Citizens)' },
        { key: 'Unspecified', label: 'Unspecified (No Birthdate)' }
      ]);
      ageOrder.forEach(function (b) { ageMap[b.key] = { key: b.key, label: b.label, male: 0, female: 0, unspec: 0, total: 0, eligible: 0, claimed: 0 }; });

      var sexMap = {
        Male: { label: 'Male', total: 0, eligible: 0, verified: 0, claimed: 0 },
        Female: { label: 'Female', total: 0, eligible: 0, verified: 0, claimed: 0 },
        Unspecified: { label: 'Unspecified', total: 0, eligible: 0, verified: 0, claimed: 0 }
      };
      var eligKeys = ['indigent', 'pwd', 'senior', 'disaster', 'none'];
      var eligMap = {};
      eligKeys.forEach(function (k) { eligMap[k] = { key: k, label: CATLABELS[k], total: 0, verified: 0, eligible: 0, claimed: 0 }; });

      var specifiedDobCount = 0, peopleTotal = 0;
      list.forEach(function (r) {
        var isElig = !!(r.eligible && !r.revoked), isClaimed = !!claims[r.id], isVer = !!r.idVerified;
        var members = typeof arrFromObj === 'function' ? arrFromObj(r.members) : (Array.isArray(r.members) ? r.members : []);
        var people = [{ dateOfBirth: r.dateOfBirth, sexAtBirth: r.sexAtBirth }].concat(members);
        people.forEach(function (person) {
          peopleTotal++;
          var sx = person && person.sexAtBirth === 'Male' ? 'Male' : (person && person.sexAtBirth === 'Female' ? 'Female' : 'Unspecified');
          var br = typeof ageBracketOf === 'function' ? ageBracketOf(person && person.dateOfBirth) : 'Unspecified';
          if (br !== 'Unspecified') specifiedDobCount++;
          var ab = ageMap[br] || ageMap.Unspecified;
          if (sx === 'Male') ab.male++; else if (sx === 'Female') ab.female++; else ab.unspec++;
          ab.total++; if (isElig) ab.eligible++; if (isClaimed) ab.claimed++;

          var sb = sexMap[sx];
          sb.total++; if (isElig) sb.eligible++; if (isVer) sb.verified++; if (isClaimed) sb.claimed++;
        });

        var seenTags = {};
        residentCategoryList(r).forEach(function (tag) {
          var ek = eligMap[tag] ? tag : 'none';
          if (seenTags[ek]) return;
          seenTags[ek] = true;
          var eb = eligMap[ek];
          eb.total++; if (isVer) eb.verified++; if (isElig) eb.eligible++; if (isClaimed) eb.claimed++;
        });
      });

      var roster = list.filter(function (r) {
        var tags = residentCategoryList(r);
        if (!eligFilter || eligFilter === 'all') return tags.some(function (t) { return t && t !== 'none'; });
        return residentHasCategory(r, eligFilter);
      });
      return { total: list.length, peopleTotal: peopleTotal, specifiedDobCount: specifiedDobCount, ageRows: ageOrder.map(function (b) { return ageMap[b.key]; }), sexRows: ['Male', 'Female', 'Unspecified'].map(function (k) { return sexMap[k]; }), eligRows: eligKeys.map(function (k) { return eligMap[k]; }), roster: roster, claims: claims };
    }

    var repDemoToken = 0;
    function renderDemographicReports() {
      var ageTb = $('repAgeTbody'), eligTb = $('repEligTbody'), rosterTb = $('repEligRosterTbody'), sexTb = $('repSexTbody');
      if (!ageTb || !eligTb || !sexTb) return;
      var evId = ($('repDemoEventSel') && $('repDemoEventSel').value) || activeEventId;
      var pkScope = ($('repDemoPurokSel') && $('repDemoPurokSel').value) || 'all';
      var stScope = ($('repDemoSitioSel') && $('repDemoSitioSel').value) || 'all';
      var catFilter = ($('repEligCatSel') && $('repEligCatSel').value) || 'all';
      var tk = ++repDemoToken;
      loadClaimsForRepEvent(evId, function (claimsMap) {
        if (tk !== repDemoToken) return;
        var d = computeDemographicsData(pkScope, claimsMap, catFilter, stScope);
        var popDen = d.peopleTotal || d.total;
        if ($('repDemoTotalBadge')) $('repDemoTotalBadge').textContent = d.total + ' households (' + popDen + ' individuals)';
        if ($('repAgeSummaryBadge')) $('repAgeSummaryBadge').textContent = d.specifiedDobCount + ' / ' + popDen + ' with birthdate';
        if ($('repSexSummaryBadge')) $('repSexSummaryBadge').textContent = d.sexRows[0].total + ' M / ' + d.sexRows[1].total + ' F';
        if ($('repDemoScopeLine')) {
          var demoEv = allEvents.find(function (e) { return e.id === evId; });
          var scopeTxt = pkScope === 'all' ? 'All Puroks (1-5)' : (pkScope === 'none' ? 'No valid purok' : pkScope);
          if (stScope && stScope !== 'all') scopeTxt += ' · ' + (stScope === 'none' ? 'No valid sitio' : fmtSitioLabel(stScope));
          $('repDemoScopeLine').textContent = 'Event: ' + (demoEv ? demoEv.title : 'All Events') + ' | Scope: ' + scopeTxt + ' | Total: ' + d.total + ' households (' + popDen + ' individuals) | Excel file: Barangay-StaFe-Demographics-Report.xlsx';
        }

        var sumAge = d.ageRows.reduce(function (a, x) { a.m += x.male; a.f += x.female; a.u += x.unspec; a.t += x.total; a.e += x.eligible; a.c += x.claimed; return a; }, { m: 0, f: 0, u: 0, t: 0, e: 0, c: 0 });
        ageTb.innerHTML = d.ageRows.map(function (x) {
          var sh = popDen ? Math.round(x.total / popDen * 100) : 0;
          return '<tr><td><strong>' + esc(x.label) + '</strong></td><td>' + x.male + '</td><td>' + x.female + '</td><td>' + x.unspec + '</td><td><strong>' + x.total + '</strong></td><td>' + x.eligible + '</td><td>' + x.claimed + '</td><td><div class="rep-mini-bar"><div class="rep-mini-track"><div class="rep-mini-fill" style="width:' + sh + '%;"></div></div><span>' + sh + '%</span></div></td></tr>';
        }).join('') + '<tr style="background:#eef7e6;font-weight:800;"><td>Total</td><td>' + sumAge.m + '</td><td>' + sumAge.f + '</td><td>' + sumAge.u + '</td><td>' + sumAge.t + '</td><td>' + sumAge.e + '</td><td>' + sumAge.c + '</td><td>' + (popDen ? '100%' : '0%') + '</td></tr>';

        var sumEl = d.eligRows.reduce(function (a, x) { a.t += x.total; a.v += x.verified; a.e += x.eligible; a.c += x.claimed; return a; }, { t: 0, v: 0, e: 0, c: 0 });
        eligTb.innerHTML = d.eligRows.map(function (x) {
          var pend = Math.max(0, x.eligible - x.claimed), cov = x.eligible ? Math.round(x.claimed / x.eligible * 100) : 0;
          return '<tr><td><strong>' + esc(x.label) + '</strong></td><td>' + x.total + '</td><td>' + x.verified + '</td><td>' + x.eligible + '</td><td>' + x.claimed + '</td><td>' + pend + '</td><td>' + cov + '%</td></tr>';
        }).join('') + '<tr style="background:#eef7e6;font-weight:800;"><td>Total</td><td>' + sumEl.t + '</td><td>' + sumEl.v + '</td><td>' + sumEl.e + '</td><td>' + sumEl.c + '</td><td>' + Math.max(0, sumEl.e - sumEl.c) + '</td><td>' + (sumEl.e ? Math.round(sumEl.c / sumEl.e * 100) : 0) + '%</td></tr>';

        if (rosterTb) {
          rosterTb.innerHTML = d.roster.length ? d.roster.map(function (r, idx) {
            var age = typeof computeAge === 'function' ? computeAge(r.dateOfBirth) : null;
            var st = claimsMap[r.id] ? 'Claimed' : (r.revoked ? 'Revoked' : (r.eligible ? 'Eligible' : 'Pending'));
            var sit = typeof sitioOf === 'function' ? sitioOf(r) : (r.sitio || '');
            return '<tr><td>' + (idx + 1) + '</td><td><strong>' + esc(r.name) + '</strong></td><td>' + esc(purokOf(r) || 'Unassigned') + '</td><td>' + esc(sit || '—') + '</td><td>' + (age !== null ? age : '—') + '</td><td>' + shortSex(r.sexAtBirth) + '</td><td>' + esc(fmtResidentCategories(r)) + '</td><td>' + (r.idVerified ? 'Yes' : 'No') + '</td><td>' + esc(st) + '</td></tr>';
          }).join('') : '<tr class="es"><td colspan="9">No matching households for this category filter.</td></tr>';
        }

        var sumSex = d.sexRows.reduce(function (a, x) { a.t += x.total; a.e += x.eligible; a.v += x.verified; a.c += x.claimed; return a; }, { t: 0, e: 0, v: 0, c: 0 });
        sexTb.innerHTML = d.sexRows.map(function (x) {
          var sh = popDen ? Math.round(x.total / popDen * 100) : 0;
          return '<tr><td><strong>' + esc(x.label) + '</strong></td><td>' + x.total + '</td><td>' + x.eligible + '</td><td>' + x.verified + '</td><td>' + x.claimed + '</td><td><div class="rep-mini-bar"><div class="rep-mini-track"><div class="rep-mini-fill" style="width:' + sh + '%;"></div></div><span>' + sh + '%</span></div></td></tr>';
        }).join('') + '<tr style="background:#eef7e6;font-weight:800;"><td>Total</td><td>' + sumSex.t + '</td><td>' + sumSex.e + '</td><td>' + sumSex.v + '</td><td>' + sumSex.c + '</td><td>' + (popDen ? '100%' : '0%') + '</td></tr>';
      });
    }

    function getRdsMeta(ev) {
      return {
        region: ($('repRdsRegion') && $('repRdsRegion').value.trim()) || 'Region III',
        province: ($('repRdsProvince') && $('repRdsProvince').value.trim()) || 'Zambales',
        city: ($('repRdsCity') && $('repRdsCity').value.trim()) || 'San Marcelino',
        barangay: ($('repRdsBarangay') && $('repRdsBarangay').value.trim()) || 'Sta. Fe',
        evacCenter: ($('repRdsEvacCenter') && $('repRdsEvacCenter').value.trim()) || (ev && ev.location) || 'Barangay Sta. Fe Hall',
        disaster: ($('repRdsDisaster') && $('repRdsDisaster').value.trim()) || (ev && ev.title) || 'Relief Distribution',
        occurrence: ($('repRdsOccurrence') && $('repRdsOccurrence').value.trim()) || (ev && ev.eventDate) || '—',
        distDate: (ev && ev.eventDate) || (typeof localDateStr === 'function' ? localDateStr() : ''),
        submittedBy: ($('repRdsSubmittedBy') && $('repRdsSubmittedBy').value.trim()) || (adminName + ' / Barangay Staff'),
        certifiedBy: ($('repRdsCertifiedBy') && $('repRdsCertifiedBy').value.trim()) || 'LSWDO Head / Punong Barangay'
      };
    }

    function buildRdsRows(claimsMap) {
      var byId = resLookupMap(), entries = [];
      Object.keys(claimsMap || {}).forEach(function (rid) {
        var c = claimsMap[rid] || {}, r = byId[rid] || null;
        var baseName = r ? r : { name: c.name || '' };
        var sp = typeof splitResidentName === 'function' ? splitResidentName(baseName) : { lastName: '', firstName: baseName.name || '', middleName: '', suffix: '' };
        var dob = r && typeof cleanDateOfBirth === 'function' ? cleanDateOfBirth(r.dateOfBirth) : '';
        var dParts = dob ? dob.split('-') : ['', '', ''];
        var memDeps = r && r.members ? (typeof cleanMembers === 'function' ? cleanMembers(r.members).length : (Array.isArray(r.members) ? r.members.length : 0)) : 0;
        var deps = Math.max(memDeps, Math.max(0, (Number(r ? r.familySize : c.familySize) || 1) - 1));
        var items = Array.isArray(c.items) ? c.items : [];
        var kind = items.map(function (it) { return it.name; }).filter(Boolean).join(', ') || '—';
        var qtyUnit = items.map(function (it) { return it.qty + ' ' + (it.unit || ''); }).filter(Boolean).join(', ') || '—';
        entries.push({
          rid: rid,
          lastName: sp.lastName || '—',
          firstName: sp.firstName || '—',
          middleName: sp.middleName || '',
          suffix: sp.suffix || '',
          yyyy: dParts[0] || '',
          mm: dParts[1] || '',
          dd: dParts[2] || '',
          dependents: deps,
          kindType: kind,
          qtyUnit: qtyUnit,
          claimedAt: c.at || c.legacyAt || '',
          claimedByStaff: c.by || ''
        });
      });
      entries.sort(function (a, b) {
        var cmp = a.lastName.localeCompare(b.lastName);
        return cmp !== 0 ? cmp : a.firstName.localeCompare(b.firstName);
      });
      return entries;
    }

    var repRdsToken = 0;
    function renderRdsReport() {
      var tbody = $('repRdsTbody'), metaHost = $('repRdsMetaPreview'), sigHost = $('repRdsSigPreview'), badge = $('repRdsCountBadge');
      if (!tbody) return;
      var evId = ($('repRdsEventSel') && $('repRdsEventSel').value) || activeEventId;
      var ev = allEvents.find(function (e) { return e.id === evId; }) || null;
      if (evId !== repRdsLastEvtId) {
        repRdsLastEvtId = evId;
        if ($('repRdsEvacCenter')) $('repRdsEvacCenter').value = (ev && ev.location) || 'Barangay Sta. Fe Hall';
        if ($('repRdsDisaster')) $('repRdsDisaster').value = (ev && ev.title) || '';
        if ($('repRdsOccurrence') && !$('repRdsOccurrence').value) $('repRdsOccurrence').value = (ev && ev.eventDate) || '';
        if ($('repRdsSubmittedBy') && !$('repRdsSubmittedBy').value) $('repRdsSubmittedBy').value = adminName + ' / Barangay Staff';
        if ($('repRdsCertifiedBy') && !$('repRdsCertifiedBy').value) $('repRdsCertifiedBy').value = 'Punong Barangay / LSWDO Head';
      }
      var meta = getRdsMeta(ev);
      if (metaHost) {
        metaHost.innerHTML = '<div><strong>Region:</strong><span>' + esc(meta.region) + '</span></div>' +
          '<div><strong>Name of Evacuation Center:</strong><span>' + esc(meta.evacCenter) + '</span></div>' +
          '<div><strong>Province:</strong><span>' + esc(meta.province) + '</span></div>' +
          '<div><strong>Type of Disaster:</strong><span>' + esc(meta.disaster) + '</span></div>' +
          '<div><strong>City/Municipality:</strong><span>' + esc(meta.city) + '</span></div>' +
          '<div><strong>Date of Occurrence:</strong><span>' + esc(meta.occurrence) + '</span></div>' +
          '<div><strong>Barangay:</strong><span>' + esc(meta.barangay) + '</span></div>' +
          '<div><strong>Date of Relief Distribution:</strong><span>' + esc(meta.distDate || '—') + '</span></div>';
      }
      if (sigHost) {
        sigHost.innerHTML = '<div class="lgu-sig-block"><div>Submitted by:</div><div class="lgu-sig-line">' + esc(meta.submittedBy) + '</div><div class="lgu-sig-role">Signature over printed Name · LSWDO Staff / Brgy. Captain</div></div>' +
          '<div class="lgu-sig-block"><div>Certified True &amp; Correct:</div><div class="lgu-sig-line">' + esc(meta.certifiedBy) + '</div><div class="lgu-sig-role">Signature over printed Name · LSWDO Head / Requesting Party</div></div>';
      }
      if (!evId) {
        if (badge) badge.textContent = '0 claimed';
        tbody.innerHTML = '<tr class="es"><td colspan="12">Select a distribution event to generate DSWD Annex N.</td></tr>';
        return;
      }
      var tk = ++repRdsToken;
      loadClaimsForRepEvent(evId, function (claimsMap) {
        if (tk !== repRdsToken) return;
        var rows = buildRdsRows(claimsMap);
        if (badge) badge.textContent = rows.length + ' claimed';
        if (!rows.length) {
          tbody.innerHTML = '<tr class="es"><td colspan="12">No beneficiaries have claimed for this event yet.</td></tr>';
          return;
        }
        tbody.innerHTML = rows.map(function (r, i) {
          return '<tr><td style="text-align:center;">' + (i + 1) + '</td><td>' + esc(r.lastName) + '</td><td>' + esc(r.firstName) + '</td><td>' + esc(r.middleName) + '</td><td>' + esc(r.suffix) + '</td>' +
            '<td style="text-align:center;">' + esc(r.yyyy) + '</td><td style="text-align:center;">' + esc(r.mm) + '</td><td style="text-align:center;">' + esc(r.dd) + '</td>' +
            '<td style="text-align:center;">' + r.dependents + '</td><td>' + esc(r.kindType) + '</td><td>' + esc(r.qtyUnit) + '</td>' +
            '<td class="sig-cell"><div style="border-bottom:1px solid #888;height:14px;margin-bottom:2px;"></div><span>QR Claimed' + (r.claimedAt ? ' · ' + esc(fmtDate(r.claimedAt)) : '') + '</span></td></tr>';
        }).join('');
      });
    }

    function buildHofRows(purokScope, statusMode, claimsMap, sitioScope) {
      var list = filterByPurokScope(allResidents, purokScope, sitioScope);
      if (statusMode === 'eligible') list = list.filter(function (r) { return r.eligible && !r.revoked; });
      else if (statusMode === 'claimed') list = list.filter(function (r) { return !!(claimsMap && claimsMap[r.id]); });

      var rows = list.map(function (r) {
        var sp = typeof splitResidentName === 'function' ? splitResidentName(r) : { lastName: '', firstName: r.name || '', middleName: '', suffix: '' };
        var age = typeof computeAge === 'function' ? computeAge(r.dateOfBirth) : null;
        return {
          lastName: sp.lastName || '—',
          firstName: sp.firstName || '—',
          middleName: sp.middleName || '',
          suffix: sp.suffix || '',
          dobDisplay: fmtDobSlash(r.dateOfBirth),
          ageDisplay: age !== null ? String(age) : '—',
          sexDisplay: shortSex(r.sexAtBirth),
          civilStatusDisplay: r.civilStatus ? r.civilStatus.toUpperCase() : '—',
          purok: purokOf(r) || 'Unassigned'
        };
      });
      rows.sort(function (a, b) {
        var cmp = a.lastName.localeCompare(b.lastName);
        return cmp !== 0 ? cmp : a.firstName.localeCompare(b.firstName);
      });
      return rows;
    }

    var repHofToken = 0;
    function hofScopeTitleText(pkScope, stScope) {
      var base = pkScope === 'all' ? 'ALL PUROKS' : (pkScope === 'none' ? 'UNASSIGNED PUROK' : pkScope.toUpperCase());
      if (stScope && stScope !== 'all') {
        base += ' - ' + (stScope === 'none' ? 'UNASSIGNED SITIO' : fmtSitioLabel(stScope).toUpperCase());
      }
      return base;
    }
    function renderHofReport() {
      var tbody = $('repHofTbody'), titleEl = $('repHofTitle'), badge = $('repHofCountBadge');
      if (!tbody) return;
      var pkScope = ($('repHofPurokSel') && $('repHofPurokSel').value) || 'all';
      var stScope = ($('repHofSitioSel') && $('repHofSitioSel').value) || 'all';
      var scopeTxt = hofScopeTitleText(pkScope, stScope);
      var stMode = ($('repHofStatusSel') && $('repHofStatusSel').value) || 'all';
      if (titleEl) titleEl.textContent = 'HEAD OF THE FAMILIES (' + scopeTxt + ')';

      var renderWith = function (claimsMap) {
        var rows = buildHofRows(pkScope, stMode, claimsMap, stScope);
        if (badge) badge.textContent = rows.length + (rows.length === 1 ? ' head' : ' heads');
        tbody.innerHTML = rows.length ? rows.map(function (r, i) {
          return '<tr><td style="text-align:center;">' + (i + 1) + '</td><td><strong>' + esc(r.lastName) + '</strong></td><td>' + esc(r.firstName) + '</td><td>' + esc(r.middleName) + '</td><td>' + esc(r.suffix) + '</td>' +
            '<td style="text-align:center;">' + esc(r.dobDisplay) + '</td><td style="text-align:center;">' + esc(r.ageDisplay) + '</td><td style="text-align:center;">' + esc(r.sexDisplay) + '</td><td style="text-align:center;">' + esc(r.civilStatusDisplay) + '</td></tr>';
        }).join('') : '<tr class="es"><td colspan="9">No household records matching this filter.</td></tr>';
      };
      if (stMode !== 'claimed') return renderWith({});
      var evId = ($('repRdsEventSel') && $('repRdsEventSel').value) || activeEventId;
      var tk = ++repHofToken;
      loadClaimsForRepEvent(evId, function (m) { if (tk === repHofToken) renderWith(m); });
    }

    function locationScopeLabel(purokScope, sitioScope) {
      var lbl = purokScope === 'all' ? 'All Puroks (1-5)' : (purokScope === 'none' ? 'Unassigned Purok' : purokScope);
      if (sitioScope && sitioScope !== 'all') lbl += ' - ' + (sitioScope === 'none' ? 'Unassigned Sitio' : fmtSitioLabel(sitioScope));
      return lbl;
    }
    function buildDemographicsPdfModel(purokScope, claimsMap, catFilter, sitioScope) {
      var d = computeDemographicsData(purokScope, claimsMap, catFilter, sitioScope);
      var scopeLbl = locationScopeLabel(purokScope, sitioScope);
      var popDen = d.peopleTotal || d.total;
      return {
        title: 'Barangay Sta. Fe Demographic & Eligibility Report',
        subtitle: 'Scope: ' + scopeLbl,
        lines: ['Barangay Sta. Fe, San Marcelino, Zambales', 'Total Registered Households: ' + d.total + ' (' + popDen + ' Individuals) | With Birthdate: ' + d.specifiedDobCount],
        sections: [
          {
            heading: '1.1 Beneficiaries by Age Bracket',
            blocks: [{
              type: 'table',
              headers: ['Age Bracket', 'Male', 'Female', 'Unspec.', 'Total', 'Eligible', 'Claimed', 'Share'],
              widths: [0.3, 0.09, 0.1, 0.1, 0.1, 0.1, 0.1, 0.11],
              rows: d.ageRows.map(function (x) {
                var sh = popDen ? Math.round(x.total / popDen * 100) : 0;
                return [x.label, String(x.male), String(x.female), String(x.unspec), String(x.total), String(x.eligible), String(x.claimed), sh + '%'];
              })
            }]
          },
          {
            heading: '1.2 Beneficiaries by Eligibility (4Ps, PWDs, Senior Citizen)',
            blocks: [{
              type: 'table',
              headers: ['Eligibility Group', 'Total', 'Verified', 'Eligible', 'Claimed', 'Pending', 'Coverage'],
              widths: [0.34, 0.1, 0.11, 0.11, 0.11, 0.11, 0.12],
              rows: d.eligRows.map(function (x) {
                var pend = Math.max(0, x.eligible - x.claimed), cov = x.eligible ? Math.round(x.claimed / x.eligible * 100) : 0;
                return [x.label, String(x.total), String(x.verified), String(x.eligible), String(x.claimed), String(pend), cov + '%'];
              })
            }]
          },
          {
            heading: '1.3 Beneficiaries by Sex-at-Birth',
            blocks: [{
              type: 'table',
              headers: ['Sex-at-Birth', 'Total', 'Eligible', 'Verified', 'Claimed', 'Share'],
              widths: [0.3, 0.14, 0.14, 0.14, 0.14, 0.14],
              rows: d.sexRows.map(function (x) {
                var sh = popDen ? Math.round(x.total / popDen * 100) : 0;
                return [x.label, String(x.total), String(x.eligible), String(x.verified), String(x.claimed), sh + '%'];
              })
            }]
          }
        ],
        footer: 'Generated by ReliefTrack Admin Portal'
      };
    }

    function buildAnnexNPdfModel(ev, meta, rows) {
      return {
        title: 'ANNEX N - RELIEF DISTRIBUTION SHEET (RDS)',
        subtitle: 'Department of Social Welfare and Development',
        lines: [
          'Region: ' + meta.region + ' | Province: ' + meta.province + ' | City/Municipality: ' + meta.city + ' | Barangay: ' + meta.barangay,
          'Evacuation Center / Venue: ' + meta.evacCenter + ' | Type of Disaster: ' + meta.disaster,
          'Date of Occurrence: ' + meta.occurrence + ' | Date of Relief Distribution: ' + meta.distDate + ' | Total Served: ' + rows.length
        ],
        sections: [
          {
            heading: 'Beneficiaries Who Claimed',
            blocks: rows.length ? [{
              type: 'table',
              headers: ['No.', 'Last', 'First', 'Middle', 'Ext.', 'YYYY-MM-DD', 'Dep.', 'Kind/Type', 'Qty Unit', 'Remarks'],
              widths: [0.05, 0.13, 0.13, 0.11, 0.06, 0.12, 0.06, 0.13, 0.11, 0.1],
              rows: rows.map(function (r, i) {
                var bday = r.yyyy ? (r.yyyy + '-' + r.mm + '-' + r.dd) : '-';
                return [String(i + 1), r.lastName, r.firstName, r.middleName, r.suffix, bday, String(r.dependents), r.kindType, r.qtyUnit, 'QR Claimed'];
              })
            }] : [{ type: 'p', text: 'No beneficiaries claimed in this distribution event yet.', tone: 'note' }]
          },
          {
            heading: 'Certification & Signatories',
            blocks: [
              { type: 'p', text: 'Submitted by (LSWDO Staff / Brgy. Captain): ' + meta.submittedBy },
              { type: 'p', text: 'Certified True & Correct (LSWDO Head / Requesting Party): ' + meta.certifiedBy }
            ]
          }
        ],
        footer: 'DSWD Annex N Relief Distribution Sheet - Barangay Sta. Fe, San Marcelino, Zambales'
      };
    }

    function buildHofPdfModel(purokScope, rows, sitioScope) {
      var scopeTxt = (sitioScope && sitioScope !== 'all')
        ? hofScopeTitleText(purokScope, sitioScope)
        : (purokScope === 'all' ? 'ALL PUROKS' : (purokScope === 'none' ? 'UNASSIGNED' : purokScope.toUpperCase()));
      return {
        title: 'HEAD OF THE FAMILIES (' + scopeTxt + ')',
        subtitle: 'Barangay Sta. Fe, San Marcelino, Zambales',
        lines: ['Total Households Listed: ' + rows.length],
        sections: [{
          heading: 'Registered Household Heads',
          blocks: rows.length ? [{
            type: 'table',
            headers: ['No.', 'Last Name', 'First Name', 'Middle Name', 'Ext', 'Date of Birth', 'Age', 'Sex', 'Civil Status'],
            widths: [0.06, 0.16, 0.16, 0.15, 0.06, 0.14, 0.07, 0.07, 0.13],
            rows: rows.map(function (r, i) {
              return [String(i + 1), r.lastName, r.firstName, r.middleName, r.suffix, r.dobDisplay, r.ageDisplay, r.sexDisplay, r.civilStatusDisplay];
            })
          }] : [{ type: 'p', text: 'No household records found for this purok filter.', tone: 'note' }]
        }],
        footer: 'Barangay Sta. Fe Official Registry Extract'
      };
    }

    if ($('repDemoPurokSel')) {
      $('repDemoPurokSel').addEventListener('change', function () {
        if ($('repDemoSitioSel')) populateSitioFilterSelect($('repDemoSitioSel'), this.value, $('repDemoSitioSel').value, 'No valid sitio');
        renderDemographicReports();
      });
    }
    if ($('repDemoSitioSel')) populateSitioFilterSelect($('repDemoSitioSel'), 'all', 'all', 'No valid sitio');
    ['repDemoEventSel', 'repDemoSitioSel', 'repEligCatSel'].forEach(function (id) {
      var el = $(id); if (el) el.addEventListener('change', renderDemographicReports);
    });
    if ($('repRdsEventSel')) $('repRdsEventSel').addEventListener('change', function () { renderRdsReport(); if ($('repHofStatusSel') && $('repHofStatusSel').value === 'claimed') renderHofReport(); });
    ['repRdsRegion', 'repRdsProvince', 'repRdsCity', 'repRdsBarangay', 'repRdsEvacCenter', 'repRdsDisaster', 'repRdsOccurrence', 'repRdsSubmittedBy', 'repRdsCertifiedBy'].forEach(function (id) {
      var el = $(id); if (el) el.addEventListener('input', renderRdsReport);
    });
    if ($('repHofPurokSel')) {
      $('repHofPurokSel').addEventListener('change', function () {
        if ($('repHofSitioSel')) populateSitioFilterSelect($('repHofSitioSel'), this.value, $('repHofSitioSel').value, 'Unassigned');
        renderHofReport();
      });
    }
    if ($('repHofSitioSel')) populateSitioFilterSelect($('repHofSitioSel'), 'all', 'all', 'Unassigned');
    ['repHofSitioSel', 'repHofStatusSel'].forEach(function (id) {
      var el = $(id); if (el) el.addEventListener('change', renderHofReport);
    });

    function buildDemographicsXlsxSheets(evTitle, pkScope, catFilter, d, stScope) {
      var scopeTxt = locationScopeLabel(pkScope, stScope);
      var todayTxt = typeof localDateStr === 'function' ? localDateStr() : '';
      var popDen = d.peopleTotal || d.total;
      var sumAge = d.ageRows.reduce(function (a, x) { a.m += x.male; a.f += x.female; a.u += x.unspec; a.t += x.total; a.e += x.eligible; a.c += x.claimed; return a; }, { m: 0, f: 0, u: 0, t: 0, e: 0, c: 0 });
      var sumEl = d.eligRows.reduce(function (a, x) { a.t += x.total; a.v += x.verified; a.e += x.eligible; a.c += x.claimed; return a; }, { t: 0, v: 0, e: 0, c: 0 });
      var sumSex = d.sexRows.reduce(function (a, x) { a.t += x.total; a.e += x.eligible; a.v += x.verified; a.c += x.claimed; return a; }, { t: 0, e: 0, v: 0, c: 0 });

      var rows = [
        { height: 28, cells: [{ v: 'REPUBLIC OF THE PHILIPPINES - BARANGAY STA. FE, SAN MARCELINO, ZAMBALES', s: 1 }] },
        { height: 24, cells: [{ v: 'BARANGAY DEMOGRAPHIC & ELIGIBILITY REPORT (SECTIONS 1.1 - 1.3)', s: 2 }] },
        { height: 22, cells: [{ v: 'Report File: Barangay-StaFe-Demographics-Report.xlsx  |  Event: ' + evTitle + '  |  Scope: ' + scopeTxt + '  |  Generated: ' + todayTxt, s: 10 }] },
        { height: 10, cells: [] },
        { height: 22, cells: [{ v: 'SECTION 1.1: BENEFICIARIES BY AGE BRACKET', s: 3 }] },
        { height: 24, cells: ['Age Bracket', 'Male', 'Female', 'Unspecified', 'Total', 'Eligible', 'Claimed', 'Share %'].map(function (h) { return { v: h, s: 4 }; }) }
      ];
      var merges = [
        { r1: 0, c1: 0, r2: 0, c2: 7 },
        { r1: 1, c1: 0, r2: 1, c2: 7 },
        { r1: 2, c1: 0, r2: 2, c2: 7 },
        { r1: 4, c1: 0, r2: 4, c2: 7 }
      ];

      d.ageRows.forEach(function (x) {
        var sh = popDen ? Math.round(x.total / popDen * 100) + '%' : '0%';
        rows.push({ height: 20, cells: [{ v: x.label, s: 7 }, { v: x.male, s: 6 }, { v: x.female, s: 6 }, { v: x.unspec, s: 6 }, { v: x.total, s: 6 }, { v: x.eligible, s: 6 }, { v: x.claimed, s: 6 }, { v: sh, s: 6 }] });
      });
      rows.push({ height: 22, cells: [{ v: 'Total (Age Bracket)', s: 8 }, { v: sumAge.m, s: 9 }, { v: sumAge.f, s: 9 }, { v: sumAge.u, s: 9 }, { v: sumAge.t, s: 9 }, { v: sumAge.e, s: 9 }, { v: sumAge.c, s: 9 }, { v: popDen ? '100%' : '0%', s: 9 }] });
      rows.push({ height: 12, cells: [] });

      var sec2Row = rows.length;
      merges.push({ r1: sec2Row, c1: 0, r2: sec2Row, c2: 6 });
      rows.push({ height: 22, cells: [{ v: 'SECTION 1.2: BENEFICIARIES BY ELIGIBILITY (4Ps, PWDs, SENIOR CITIZEN, DISASTER)', s: 3 }] });
      rows.push({ height: 24, cells: ['Eligibility Group', 'Total Registered', 'ID Verified', 'Eligible', 'Claimed', 'Pending', 'Coverage %'].map(function (h) { return { v: h, s: 4 }; }) });
      d.eligRows.forEach(function (x) {
        var pend = Math.max(0, x.eligible - x.claimed), cov = (x.eligible ? Math.round(x.claimed / x.eligible * 100) : 0) + '%';
        rows.push({ height: 20, cells: [{ v: x.label, s: 7 }, { v: x.total, s: 6 }, { v: x.verified, s: 6 }, { v: x.eligible, s: 6 }, { v: x.claimed, s: 6 }, { v: pend, s: 6 }, { v: cov, s: 6 }] });
      });
      rows.push({ height: 22, cells: [{ v: 'Total (Eligibility)', s: 8 }, { v: sumEl.t, s: 9 }, { v: sumEl.v, s: 9 }, { v: sumEl.e, s: 9 }, { v: sumEl.c, s: 9 }, { v: Math.max(0, sumEl.e - sumEl.c), s: 9 }, { v: (sumEl.e ? Math.round(sumEl.c / sumEl.e * 100) : 0) + '%', s: 9 }] });
      rows.push({ height: 12, cells: [] });

      var sec3Row = rows.length;
      merges.push({ r1: sec3Row, c1: 0, r2: sec3Row, c2: 5 });
      rows.push({ height: 22, cells: [{ v: 'SECTION 1.3: BENEFICIARIES BY SEX-AT-BIRTH', s: 3 }] });
      rows.push({ height: 24, cells: ['Sex-at-Birth', 'Total Registered', 'Eligible', 'ID Verified', 'Claimed', 'Share %'].map(function (h) { return { v: h, s: 4 }; }) });
      d.sexRows.forEach(function (x) {
        var sh = (popDen ? Math.round(x.total / popDen * 100) : 0) + '%';
        rows.push({ height: 20, cells: [{ v: x.label, s: 7 }, { v: x.total, s: 6 }, { v: x.eligible, s: 6 }, { v: x.verified, s: 6 }, { v: x.claimed, s: 6 }, { v: sh, s: 6 }] });
      });
      rows.push({ height: 22, cells: [{ v: 'Total (Sex-at-Birth)', s: 8 }, { v: sumSex.t, s: 9 }, { v: sumSex.e, s: 9 }, { v: sumSex.v, s: 9 }, { v: sumSex.c, s: 9 }, { v: popDen ? '100%' : '0%', s: 9 }] });

      var rosterSheet = buildEligibilityRosterSheet(evTitle, pkScope, catFilter, d, stScope);
      return [
        { name: 'Demographics 1.1-1.3', colWidths: [36, 15, 14, 15, 14, 14, 15, 16], rows: rows, merges: merges, orientation: 'landscape' },
        rosterSheet
      ];
    }

    function buildEligibilityRosterSheet(evTitle, pkScope, catFilter, d, stScope) {
      var scopeTxt = locationScopeLabel(pkScope, stScope);
      var catLbl = (!catFilter || catFilter === 'all') ? 'All Priority Groups' : (CATLABELS[catFilter] || catFilter);
      var rows = [
        { height: 28, cells: [{ v: 'BARANGAY STA. FE - BENEFICIARY ELIGIBILITY ROSTER', s: 1 }] },
        { height: 22, cells: [{ v: 'Category Filter: ' + catLbl + '  |  Scope: ' + scopeTxt + '  |  Event: ' + evTitle + '  |  Count: ' + d.roster.length, s: 2 }] },
        { height: 10, cells: [] },
        { height: 24, cells: ['No.', 'Full Name', 'Purok', 'Sitio', 'Date of Birth', 'Age', 'Sex', 'Civil Status', 'Eligibility Group', 'ID Verified', 'Status'].map(function (h) { return { v: h, s: 4 }; }) }
      ];
      d.roster.forEach(function (r, idx) {
        var age = typeof computeAge === 'function' ? computeAge(r.dateOfBirth) : null;
        var st = d.claims[r.id] ? 'Claimed' : (r.revoked ? 'Revoked' : (r.eligible ? 'Eligible' : 'Pending'));
        var sit = (typeof sitioOf === 'function' ? sitioOf(r) : '') || (r.sitio || '-');
        rows.push({ height: 20, cells: [
          { v: idx + 1, s: 6 }, { v: r.name || '', s: 7 }, { v: purokOf(r) || 'Unassigned', s: 5 }, { v: sit, s: 5 },
          { v: r.dateOfBirth || '-', s: 6 }, { v: age !== null ? age : '-', s: 6 }, { v: shortSex(r.sexAtBirth), s: 6 },
          { v: r.civilStatus || '-', s: 6 }, { v: fmtResidentCategories(r), s: 5 },
          { v: r.idVerified ? 'Yes' : 'No', s: 6 }, { v: st, s: 6 }
        ] });
      });
      return {
        name: 'Eligibility Roster',
        colWidths: [8, 32, 13, 18, 16, 10, 10, 15, 24, 13, 14],
        rows: rows,
        merges: [{ r1: 0, c1: 0, r2: 0, c2: 10 }, { r1: 1, c1: 0, r2: 1, c2: 10 }],
        orientation: 'landscape'
      };
    }

    function buildAnnexNXlsxSheets(meta, rdsRows) {
      var rows = [
        { height: 24, cells: [{ v: 'ANNEX N - DEPARTMENT OF SOCIAL WELFARE AND DEVELOPMENT', s: 1 }] },
        { height: 22, cells: [{ v: 'RELIEF DISTRIBUTION SHEET (RDS) - BARANGAY STA. FE, SAN MARCELINO, ZAMBALES', s: 2 }] },
        { height: 20, cells: [{ v: 'Region:', s: 10 }, { v: meta.region, s: 5 }, '', { v: 'Evacuation Center:', s: 10 }, { v: meta.evacCenter, s: 5 }, '', '', { v: 'Type of Disaster:', s: 10 }, { v: meta.disaster, s: 5 }] },
        { height: 20, cells: [{ v: 'Province:', s: 10 }, { v: meta.province, s: 5 }, '', { v: 'City/Municipality:', s: 10 }, { v: meta.city, s: 5 }, '', '', { v: 'Date of Distribution:', s: 10 }, { v: meta.distDate, s: 5 }] },
        { height: 10, cells: [] },
        { height: 22, cells: [{ v: 'No.', s: 4 }, { v: 'NAME OF BENEFICIARY', s: 4 }, '', '', '', { v: 'BIRTHDAY', s: 4 }, '', '', { v: 'NO. OF DEPENDENT(s)', s: 4 }, { v: 'ASSISTANCE PROVIDED', s: 4 }, '', { v: 'SIGNATURE / THUMBMARK', s: 4 }] },
        { height: 22, cells: ['', { v: 'LAST', s: 4 }, { v: 'FIRST', s: 4 }, { v: 'MIDDLE', s: 4 }, { v: 'EXT.', s: 4 }, { v: 'yyyy', s: 4 }, { v: 'mm', s: 4 }, { v: 'Dd', s: 4 }, '', { v: 'Kind / Type', s: 4 }, { v: 'Quantity / Unit', s: 4 }, ''] }
      ];
      var merges = [
        { r1: 0, c1: 0, r2: 0, c2: 11 },
        { r1: 1, c1: 0, r2: 1, c2: 11 },
        { r1: 2, c1: 1, r2: 2, c2: 2 }, { r1: 2, c1: 4, r2: 2, c2: 6 }, { r1: 2, c1: 8, r2: 2, c2: 11 },
        { r1: 3, c1: 1, r2: 3, c2: 2 }, { r1: 3, c1: 4, r2: 3, c2: 6 }, { r1: 3, c1: 8, r2: 3, c2: 11 },
        { r1: 5, c1: 0, r2: 6, c2: 0 },
        { r1: 5, c1: 1, r2: 5, c2: 4 },
        { r1: 5, c1: 5, r2: 5, c2: 7 },
        { r1: 5, c1: 8, r2: 6, c2: 8 },
        { r1: 5, c1: 9, r2: 5, c2: 10 },
        { r1: 5, c1: 11, r2: 6, c2: 11 }
      ];
      rdsRows.forEach(function (r, i) {
        rows.push({ height: 22, cells: [
          { v: i + 1, s: 6 }, { v: r.lastName, s: 7 }, { v: r.firstName, s: 5 }, { v: r.middleName, s: 5 }, { v: r.suffix, s: 6 },
          { v: r.yyyy, s: 6 }, { v: r.mm, s: 6 }, { v: r.dd, s: 6 }, { v: r.dependents, s: 6 },
          { v: r.kindType, s: 5 }, { v: r.qtyUnit, s: 5 }, { v: 'QR Claimed', s: 6 }
        ] });
      });
      rows.push({ height: 12, cells: [] });
      var sig1 = rows.length, sig2 = rows.length + 1;
      merges.push({ r1: sig1, c1: 0, r2: sig1, c2: 5 }, { r1: sig1, c1: 6, r2: sig1, c2: 11 });
      merges.push({ r1: sig2, c1: 0, r2: sig2, c2: 5 }, { r1: sig2, c1: 6, r2: sig2, c2: 11 });
      rows.push({ height: 22, cells: [{ v: 'Submitted by: ' + meta.submittedBy, s: 10 }, '', '', '', '', '', { v: 'Certified True & Correct: ' + meta.certifiedBy, s: 10 }] });
      rows.push({ height: 20, cells: [{ v: 'Signature over Printed Name (LSWDO Staff / Brgy. Captain)', s: 5 }, '', '', '', '', '', { v: 'Signature over Printed Name (LSWDO Head / Requesting Party)', s: 5 }] });

      return [{
        name: 'DSWD Annex N (RDS)',
        colWidths: [7, 22, 22, 20, 9, 9, 7, 7, 16, 26, 20, 26],
        rows: rows,
        merges: merges,
        orientation: 'landscape'
      }];
    }

    function buildHofXlsxSheets(pkScope, hofRows, stScope) {
      var scopeTxt = hofScopeTitleText(pkScope, stScope);
      var rows = [
        { height: 26, cells: [{ v: 'BARANGAY STA. FE, SAN MARCELINO, ZAMBALES', s: 1 }] },
        { height: 24, cells: [{ v: 'HEAD OF THE FAMILIES (' + scopeTxt + ')', s: 2 }] },
        { height: 10, cells: [] },
        { height: 22, cells: [{ v: 'NO.', s: 4 }, { v: 'NAME', s: 4 }, '', '', '', { v: 'DATE OF BIRTH', s: 4 }, { v: 'AGE', s: 4 }, { v: 'SEX', s: 4 }, { v: 'CIVIL STATUS', s: 4 }] },
        { height: 22, cells: ['', { v: 'LAST NAME', s: 4 }, { v: 'FIRST NAME', s: 4 }, { v: 'MIDDLE NAME', s: 4 }, { v: 'EXT', s: 4 }, '', '', '', ''] }
      ];
      var merges = [
        { r1: 0, c1: 0, r2: 0, c2: 8 },
        { r1: 1, c1: 0, r2: 1, c2: 8 },
        { r1: 3, c1: 0, r2: 4, c2: 0 },
        { r1: 3, c1: 1, r2: 3, c2: 4 },
        { r1: 3, c1: 5, r2: 4, c2: 5 },
        { r1: 3, c1: 6, r2: 4, c2: 6 },
        { r1: 3, c1: 7, r2: 4, c2: 7 },
        { r1: 3, c1: 8, r2: 4, c2: 8 }
      ];
      hofRows.forEach(function (r, i) {
        rows.push({ height: 20, cells: [
          { v: i + 1, s: 6 }, { v: r.lastName, s: 7 }, { v: r.firstName, s: 5 }, { v: r.middleName, s: 5 }, { v: r.suffix, s: 6 },
          { v: r.dobDisplay, s: 6 }, { v: r.ageDisplay === '—' ? '-' : Number(r.ageDisplay), s: 6 }, { v: r.sexDisplay, s: 6 }, { v: r.civilStatusDisplay, s: 6 }
        ] });
      });
      return [{
        name: safeHeadSheetName(scopeTxt),
        colWidths: [8, 24, 24, 22, 10, 16, 10, 10, 16],
        rows: rows,
        merges: merges,
        orientation: 'landscape'
      }];
    }
    function safeHeadSheetName(scopeTxt) {
      return ('HOF ' + scopeTxt).replace(/[:\\/?*\[\]]/g, ' ').slice(0, 31);
    }

    function downloadBrgyXlsx(sheets, filename) {
      if (typeof XlsxExport === 'undefined' || typeof XlsxExport.buildWorkbook !== 'function') {
        throw new Error('Excel exporter is unavailable.');
      }
      var bytes = XlsxExport.buildWorkbook(sheets);
      dlBlob(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filename);
      return { name: filename, bytes: bytes };
    }

    if ($('repDemoPrintBtn')) $('repDemoPrintBtn').addEventListener('click', function () {
      var bannerHtml = $('repDemoBanner') ? $('repDemoBanner').outerHTML : '<div class="lgu-doc-head"><div>Barangay Sta. Fe, San Marcelino, Zambales</div><div class="lgu-doc-title">BARANGAY DEMOGRAPHIC &amp; ELIGIBILITY REPORT</div></div>';
      var bodyHtml = bannerHtml + ($('repDemoPanel') ? $('repDemoPanel').querySelector('.rep-demo-grid').innerHTML : '');
      printBrgySheet(bodyHtml);
    });
    if ($('repDemoPdfBtn')) $('repDemoPdfBtn').addEventListener('click', function () {
      var evId = ($('repDemoEventSel') && $('repDemoEventSel').value) || activeEventId;
      var pkScope = ($('repDemoPurokSel') && $('repDemoPurokSel').value) || 'all';
      var stScope = ($('repDemoSitioSel') && $('repDemoSitioSel').value) || 'all';
      var catFilter = ($('repEligCatSel') && $('repEligCatSel').value) || 'all';
      loadClaimsForRepEvent(evId, function (m) {
        downloadBrgyPdf(buildDemographicsPdfModel(pkScope, m, catFilter, stScope), 'barangay-demographics-report.pdf').catch(function (e) { alert(e.message); });
      });
    });
    if ($('repDemoCsvBtn')) $('repDemoCsvBtn').addEventListener('click', function () {
      var evId = ($('repDemoEventSel') && $('repDemoEventSel').value) || activeEventId;
      var pkScope = ($('repDemoPurokSel') && $('repDemoPurokSel').value) || 'all';
      var stScope = ($('repDemoSitioSel') && $('repDemoSitioSel').value) || 'all';
      var catFilter = ($('repEligCatSel') && $('repEligCatSel').value) || 'all';
      var evObj = allEvents.find(function (e) { return e.id === evId; });
      loadClaimsForRepEvent(evId, function (m) {
        var d = computeDemographicsData(pkScope, m, catFilter, stScope);
        downloadBrgyXlsx(buildDemographicsXlsxSheets(evObj ? evObj.title : 'All Events', pkScope, catFilter, d, stScope), 'Barangay-StaFe-Demographics-Report.xlsx');
      });
    });
    if ($('repEligRosterCsvBtn')) $('repEligRosterCsvBtn').addEventListener('click', function () {
      var evId = ($('repDemoEventSel') && $('repDemoEventSel').value) || activeEventId;
      var pkScope = ($('repDemoPurokSel') && $('repDemoPurokSel').value) || 'all';
      var stScope = ($('repDemoSitioSel') && $('repDemoSitioSel').value) || 'all';
      var catFilter = ($('repEligCatSel') && $('repEligCatSel').value) || 'all';
      var evObj = allEvents.find(function (e) { return e.id === evId; });
      loadClaimsForRepEvent(evId, function (m) {
        var d = computeDemographicsData(pkScope, m, catFilter, stScope);
        downloadBrgyXlsx([buildEligibilityRosterSheet(evObj ? evObj.title : 'All Events', pkScope, catFilter, d, stScope)], 'Barangay-StaFe-Eligibility-Roster.xlsx');
      });
    });

    if ($('repRdsPrintBtn')) $('repRdsPrintBtn').addEventListener('click', function () {
      if ($('repRdsSheetPreview')) printBrgySheet($('repRdsSheetPreview').innerHTML);
    });
    if ($('repRdsPdfBtn')) $('repRdsPdfBtn').addEventListener('click', function () {
      var evId = ($('repRdsEventSel') && $('repRdsEventSel').value) || activeEventId;
      var ev = allEvents.find(function (e) { return e.id === evId; }) || null;
      loadClaimsForRepEvent(evId, function (m) {
        downloadBrgyPdf(buildAnnexNPdfModel(ev, getRdsMeta(ev), buildRdsRows(m)), 'dswd-annex-n-rds.pdf').catch(function (e) { alert(e.message); });
      });
    });
    if ($('repRdsCsvBtn')) $('repRdsCsvBtn').addEventListener('click', function () {
      var evId = ($('repRdsEventSel') && $('repRdsEventSel').value) || activeEventId;
      var ev = allEvents.find(function (e) { return e.id === evId; }) || null;
      var meta = getRdsMeta(ev);
      loadClaimsForRepEvent(evId, function (m) {
        downloadBrgyXlsx(buildAnnexNXlsxSheets(meta, buildRdsRows(m)), 'DSWD-Annex-N-RDS.xlsx');
      });
    });

    if ($('repHofPrintBtn')) $('repHofPrintBtn').addEventListener('click', function () {
      if ($('repHofSheetPreview')) printBrgySheet($('repHofSheetPreview').innerHTML);
    });
    if ($('repHofPdfBtn')) $('repHofPdfBtn').addEventListener('click', function () {
      var pkScope = ($('repHofPurokSel') && $('repHofPurokSel').value) || 'all';
      var stScope = ($('repHofSitioSel') && $('repHofSitioSel').value) || 'all';
      var stMode = ($('repHofStatusSel') && $('repHofStatusSel').value) || 'all';
      var evId = ($('repRdsEventSel') && $('repRdsEventSel').value) || activeEventId;
      loadClaimsForRepEvent(stMode === 'claimed' ? evId : '', function (m) {
        downloadBrgyPdf(buildHofPdfModel(pkScope, buildHofRows(pkScope, stMode, m, stScope), stScope), 'head-of-the-families.pdf').catch(function (e) { alert(e.message); });
      });
    });
    if ($('repHofCsvBtn')) $('repHofCsvBtn').addEventListener('click', function () {
      var pkScope = ($('repHofPurokSel') && $('repHofPurokSel').value) || 'all';
      var stScope = ($('repHofSitioSel') && $('repHofSitioSel').value) || 'all';
      var stMode = ($('repHofStatusSel') && $('repHofStatusSel').value) || 'all';
      var evId = ($('repRdsEventSel') && $('repRdsEventSel').value) || activeEventId;
      loadClaimsForRepEvent(stMode === 'claimed' ? evId : '', function (m) {
        downloadBrgyXlsx(buildHofXlsxSheets(pkScope, buildHofRows(pkScope, stMode, m, stScope), stScope), 'Barangay-StaFe-Head-of-Families.xlsx');
      });
    });

    window.BarangayReports = {
      render: renderReports,
      computeDemographicsData: computeDemographicsData,
      buildRdsRows: buildRdsRows,
      buildHofRows: buildHofRows,
      buildDemographicsPdfModel: buildDemographicsPdfModel,
      buildAnnexNPdfModel: buildAnnexNPdfModel,
      buildHofPdfModel: buildHofPdfModel,
      downloadBrgyPdf: downloadBrgyPdf,
      buildDemographicsXlsxSheets: buildDemographicsXlsxSheets,
      buildAnnexNXlsxSheets: buildAnnexNXlsxSheets,
      buildHofXlsxSheets: buildHofXlsxSheets,
      downloadBrgyXlsx: downloadBrgyXlsx
    };

    function renderReports() { renderSummaryTable(); renderLogTable(); renderEventSummary(); renderOrphans(); renderDemographicReports(); renderRdsReport(); renderHofReport(); }
    function renderSummaryTable() {
      var tbody = $('summaryTbody'); if (!tbody) return;
      tbody.innerHTML = catStats().map(function (x) {
        var pend = Math.max(0, x.target - x.served);
        return '<tr><td><strong>' + CATLABELS[x.c] + '</strong></td><td>' + x.total + '</td><td>' + x.eligible + '</td><td>' + x.served + '</td><td>' + pend + '</td><td><span class="ba ' + (x.pct >= 80 ? 'bok' : x.pct >= 40 ? 'bdu' : 'bpd') + '">' + x.pct + '%</span></td></tr>';
      }).join('');
    }
    function renderLogTable() {
      var tbody = $('logTbody'), badge = $('logBadge'); if (!tbody) return;
      badge.textContent = allScanLogs.length + ' entries';
      if (!allScanLogs.length) { tbody.innerHTML = '<tr class="es"><td colspan="8">No scan logs yet.</td></tr>'; return; }
      tbody.innerHTML = allScanLogs.slice(0, 500).map(function (l, i) {
        var its = l.items && l.items.length ? l.items.map(function (it) { return it.name; }).join(', ') : '—';
        return '<tr><td>' + (i + 1) + '</td><td><strong>' + esc(l.name) + '</strong></td><td>' + esc(l.address) + '</td><td>' + (l.familySize || 1) + '</td><td style="font-size:.72rem;">' + esc(its) + '</td><td>' + esc(l.scannedBy) + '</td><td>' + resultBadge(l) + '</td><td>' + fmtDate(l.scannedAt) + '</td></tr>';
      }).join('');
    }
    var evSumToken = 0;
    function renderEventSummary() {
      var tbody = $('eventSummaryTbody'); if (!tbody) return;
      var d = distEvents(), tk = ++evSumToken;
      if (!d.length) { tbody.innerHTML = '<tr class="es"><td colspan="5">No distribution events yet.</td></tr>'; return; }
      Promise.all(d.map(function (e) { return getClaims(e.id).then(function (m) { return { e: e, m: m }; }); })).then(function (rows) {
        if (tk !== evSumToken) return;
        tbody.innerHTML = rows.map(function (x) {
          var tot = {}, n = 0;
          Object.keys(x.m).forEach(function (k) { n++; (x.m[k].items || []).forEach(function (it) { var key = it.name + ' ' + (it.unit || ''); tot[key] = (tot[key] || 0) + (it.qty || 0); }); });
          var items = Object.keys(tot).map(function (k) { return esc(k) + ': ' + tot[k]; }).join('<br/>') || '—';
          return '<tr><td><strong>' + esc(x.e.title) + '</strong></td><td>' + esc(x.e.eventDate) + '</td><td>' + esc(x.e.status) + '</td><td>' + n + '</td><td style="font-size:.72rem;">' + items + '</td></tr>';
        }).join('');
      }).catch(function (e) { console.error(e); tbody.innerHTML = '<tr class="es"><td colspan="5">Could not load.</td></tr>'; });
    }
    function renderOrphans() {
      if (!isAdmin) return;
      var tbody = $('orphanTbody'); if (!tbody) return;
      getOrphanReservations().then(function (rows) {
        $('orphanBadge').textContent = rows.length;
        if (!rows.length) { tbody.innerHTML = '<tr class="es"><td colspan="5">None. Stock and claims are consistent.</td></tr>'; return; }
        tbody.innerHTML = rows.map(function (r) {
          var mins = Math.round(r.ageMs / 60000), ready = r.ageMs > 120000;
          var btn = ready ? '<button class="tbn mk" data-act="releaseOrphan" data-id="' + esc(r.itemId) + '" data-key="' + esc(r.key) + '" data-name="' + esc(r.itemName) + '" data-qty="' + r.qty + '">↩ Release</button>' : '<span style="font-size:.68rem;color:var(--text-muted);">wait (in progress?)</span>';
          return '<tr><td>' + esc(r.itemName) + '</td><td>' + r.qty + ' ' + esc(r.unit) + '</td><td style="font-size:.68rem;">' + esc(r.key) + '</td><td>' + mins + ' min</td><td>' + btn + '</td></tr>';
        }).join('');
      }).catch(function (e) { console.error(e); });
    }
    function csvCell(c) { var s = String(c == null ? '' : c); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; }
    function toCsv(rows) { return rows.map(function (r) { return r.map(csvCell).join(','); }).join('\n'); }
    function dlBlob(blob, name) {
      if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
      var a = document.createElement('a'), url = URL.createObjectURL(blob);
      a.href = url; a.download = name;
      if (document.body) document.body.appendChild(a);
      a.click();
      if (document.body && a.parentNode === document.body) document.body.removeChild(a);
      setTimeout(function () { if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url); }, 1000);
    }
    var expC = $('exportCSV'), expJ = $('exportJSON'), expL = $('exportLog');
    if (expC) expC.addEventListener('click', function () {
      run('Exporting...', exportAll, function (data) {
        var perRes = {}; Object.keys(data.claims).forEach(function (eid) { Object.keys(data.claims[eid]).forEach(function (rid) { perRes[rid] = (perRes[rid] || 0) + 1; }); });
        var rows = [['ID', 'Full Name', 'Last Name', 'First Name', 'Middle Name', 'Ext', 'Date of Birth', 'Age', 'Age Bracket', 'Sex-at-Birth', 'Civil Status', 'Address', 'Purok', 'Sitio', 'Contact', 'Family Size', 'Category', 'ID Type', 'ID Verified', 'Eligible', 'Revoked', 'Approved By', 'Events Claimed', 'Registered At']].concat(
          data.residents.map(function (r) {
            var sp = typeof splitResidentName === 'function' ? splitResidentName(r) : { lastName: '', firstName: '', middleName: '', suffix: '' };
            var age = typeof computeAge === 'function' ? computeAge(r.dateOfBirth) : null;
            var br = typeof ageBracketOf === 'function' ? ageBracketOf(r.dateOfBirth) : '';
            var st = (typeof sitioOf === 'function' ? sitioOf(r) : '') || r.sitio || '';
            return [r.id, r.name, sp.lastName, sp.firstName, sp.middleName, sp.suffix, r.dateOfBirth || '', age !== null ? age : '', br, r.sexAtBirth || '', r.civilStatus || '', r.address, r.purok || '', st, r.contact || '', r.familySize || 1, r.vulnerabilityStatus || 'none', r.idType || '', r.idVerified ? 'Yes' : 'No', r.eligible ? 'Yes' : 'No', r.revoked ? 'Yes' : 'No', r.approvedBy || '', perRes[r.id] || 0, r.registeredAt];
          }));
        dlBlob(new Blob([toCsv(rows)], { type: 'text/csv' }), 'relieftrack-residents.csv');
      });
    });
    if (expL) expL.addEventListener('click', function () {
      run('Exporting...', getScanLogs, function (logs) {
        var rows = [['ID', 'Name', 'Address', 'Family Size', 'Event', 'Items', 'Scanned By', 'Result', 'Scanned At']].concat(logs.map(function (l) { return [l.id, l.name, l.address, l.familySize || 1, l.eventTitle || '', (l.items || []).map(function (i) { return i.name; }).join('; '), l.scannedBy, l.result, l.scannedAt]; }));
        dlBlob(new Blob([toCsv(rows)], { type: 'text/csv' }), 'relieftrack-scanlog.csv');
      });
    });
    if (expJ) expJ.addEventListener('click', function () {
      run('Exporting...', exportAll, function (data) { dlBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), 'relieftrack-full.json'); });
    });
    var impBtn = $('importLegacyBtn');
    if (impBtn) impBtn.addEventListener('click', function () {
      if (!confirm('Import households marked "distributed" by the old system into a read-only legacy event? Nothing is deleted. This can be done only once.')) return;
      run('Importing...', importLegacyDistributions, function (r) { alert('Imported ' + r.imported + ' claims. Skipped ' + r.skipped + ' (not currently eligible).'); renderEventSummary(); });
    });

    // ═══ ELIGIBILITY CRITERIA ═══
    function loadEligibilityCriteria() {
      getEligibilityCriteria().then(function (c) {
        $('critIndigent').checked = c.includeIndigent !== false; $('critPWD').checked = c.includePWD !== false;
        $('critSenior').checked = c.includeSenior !== false; $('critDisaster').checked = c.includeDisaster !== false;
        $('critRequireId').checked = c.requireIdVerification === true; $('critFsize').value = c.minFamilySize || 0; $('critNotes').value = c.notes || '';
      }).catch(function (e) { console.error(e); showDbError(e); });
    }
    function showCriteriaMsg(msg, color) { var el = $('criteriaMsg'); el.textContent = msg; el.style.cssText = 'margin-top:10px;font-size:.78rem;font-weight:700;color:' + color; setTimeout(function () { el.textContent = ''; }, 5000); }
    $('saveCriteriaBtn').addEventListener('click', function () {
      var c = { includeIndigent: $('critIndigent').checked, includePWD: $('critPWD').checked, includeSenior: $('critSenior').checked, includeDisaster: $('critDisaster').checked, requireIdVerification: $('critRequireId').checked, minFamilySize: parseInt($('critFsize').value, 10) || 0, notes: $('critNotes').value.trim() };
      run('Saving...', function () { return saveEligibilityCriteria(c); }, function () { showCriteriaMsg('✅ Criteria saved!', '#27ae60'); });
    });
    $('recomputeBtn').addEventListener('click', function () {
      var n = allResidents.filter(function (r) { return !r.approvedBy && !r.revoked; }).length;
      if (!confirm('Re-evaluate ' + n + ' residents that were never manually approved or revoked?')) return;
      run('Recomputing...', recomputeEligibility, function (changed) { showCriteriaMsg('✅ Done. ' + changed + ' of ' + n + ' residents changed.', '#27ae60'); });
    });

    // ═══ USERS (sysadmin) ═══
    function renderUsers() {
      if (!isSys) return;
      var tbody = $('usersTbody'), badge = $('usersBadge'), rt = $('reqTbody'), rb = $('reqBadge'); if (!tbody) return;
      Promise.all([getStaffList(), getStaffRequests()]).then(function (a) {
        var staff = a[0], reqs = a[1], sysCount = staff.filter(function (x) { return x.role === 'sysadmin'; }).length;
        rb.textContent = reqs.length + ' requests';
        rt.innerHTML = reqs.length ? reqs.map(function (q, i) {
          var sel = '<select class="dash-input" data-req-role="' + esc(q.uid) + '" style="padding:4px 8px;height:32px;font-size:.72rem;">' + ['staff', 'admin', 'sysadmin'].map(function (r) { return '<option value="' + r + '"' + (q.requestedRole === r ? ' selected' : '') + '>' + r + '</option>'; }).join('') + '</select>';
          return '<tr><td>' + (i + 1) + '</td><td><strong>' + esc(q.name) + '</strong></td><td>' + esc(q.username) + '</td><td>' + esc(q.requestedRole) + '</td><td>' + sel + '</td><td>' + actBtn('reqApprove', q.uid, '✅ Approve', 'background:#d4f4e0;color:#0e7a35;') + ' ' + actBtn('reqReject', q.uid, 'Reject', '', 'dl') + '</td></tr>';
        }).join('') : '<tr class="es"><td colspan="6">No pending requests.</td></tr>';
        badge.textContent = staff.length + ' accounts';
        tbody.innerHTML = staff.length ? staff.map(function (s, i) {
          var isMe = s.uid === profile.uid, lastSys = s.role === 'sysadmin' && sysCount <= 1;
          var roleSel = '<select class="dash-input" style="padding:4px 8px;height:32px;font-size:.72rem;"' + ((isMe || lastSys) ? ' disabled' : ' data-role-uid="' + esc(s.uid) + '"') + '>' + ['staff', 'admin', 'sysadmin'].map(function (r) { return '<option value="' + r + '"' + (s.role === r ? ' selected' : '') + '>' + r + '</option>'; }).join('') + '</select>';
          var resetBtn = '<button class="tbn" data-act="resetPass" data-id="' + esc(s.uid) + '" data-name="' + esc(s.username) + '" style="margin-right:6px;font-size:.7rem;padding:4px 8px;">🔑 Set Password</button>';
          var del = (isMe || lastSys) ? '<span style="font-size:.68rem;color:var(--text-muted);">' + (isMe ? 'Current user' : 'Last sysadmin') + '</span>' : resetBtn + '<button class="tbn dl" data-act="delUser" data-id="' + esc(s.uid) + '" data-name="' + esc(s.username) + '">Remove access</button>';
          return '<tr><td>' + (i + 1) + '</td><td><strong>' + esc(s.name) + '</strong></td><td>' + esc(s.username) + '</td><td>' + roleSel + '</td><td>' + fmtDate(s.createdAt) + '</td><td>' + del + '</td></tr>';
        }).join('') : '<tr class="es"><td colspan="6">No accounts.</td></tr>';
      }).catch(function (e) { console.error(e); showDbError(e); });
    }

    // ═══ AUDIT (sysadmin) ═══
    function renderAudit() {
      if (!isSys) return;
      var tbody = $('auditTbody'), badge = $('auditBadge'); if (!tbody) return;
      getAuditTrail().then(function (logs) {
        badge.textContent = logs.length + ' entries';
        if (!logs.length) { tbody.innerHTML = '<tr class="es"><td colspan="6">No entries.</td></tr>'; return; }
        var cm = { REGISTER: '#3498db', DISTRIBUTE: '#27ae60', DELETE: '#e74c3c', APPROVE: '#27ae60', REVOKE: '#e67e22', BULK_APPROVE: '#2980b9', VERIFY_ID: '#1abc9c', UPDATE: '#f39c12', UPDATE_DEMOGRAPHICS: '#2980b9', ADD_EVENT: '#9b59b6', UPDATE_EVENT: '#8e44ad', DELETE_EVENT: '#c0392b', POST_ANNOUNCEMENT: '#9b59b6', ADD_INVENTORY: '#16a085', RESTOCK: '#16a085', DELETE_INVENTORY: '#c0392b', RELEASE_STOCK: '#e67e22', CREATE_ACCOUNT: '#2980b9', CHANGE_ROLE: '#8e44ad', DELETE_ACCOUNT: '#c0392b', EXPORT: '#d35400', ISSUE_PORTAL: '#2c3e50', IMPORT_LEGACY: '#7f8c8d' };
        tbody.innerHTML = logs.slice(0, 1000).map(function (l, i) {
          var col = cm[l.action] || '#7f8c8d';
          return '<tr><td>' + (i + 1) + '</td><td><span style="background:' + col + '22;color:' + col + ';padding:2px 8px;border-radius:6px;font-size:.68rem;font-weight:800;">' + esc(l.action) + '</span></td><td>' + esc(l.entityType) + '</td><td>' + esc(l.label) + '</td><td>' + esc(l.performedBy) + '</td><td>' + fmtDate(l.timestamp) + '</td></tr>';
        }).join('');
      }).catch(function (e) { console.error(e); showDbError(e); });
    }
  }
})();
