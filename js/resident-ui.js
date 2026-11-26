/**
 * Resident dashboard UI layer (presentation only).
 * - Switches between dashboard views (profile, QR, claims, announcements, eligibility).
 * - Reads values that qr-display.js already rendered; it never touches the database.
 * Access control is unchanged: the page is only reachable with the resident's own portal token
 * (see qr-display.js); without it the resident is sent back to the registration / Find-My-QR page.
 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var views = ['overview', 'profile', 'qr', 'claims', 'announcements', 'eligibility'];
  var TITLES = { overview: null, profile: 'My Profile', qr: 'My QR Code', claims: 'Claim History', announcements: 'Announcements & Schedule', eligibility: 'Eligibility' };
  var current = 'overview';

  function shown(el) { return !el.hidden && el.style.display !== 'none'; }

  function apply(view) {
    if (views.indexOf(view) === -1) view = 'overview';
    current = view;
    document.querySelectorAll('[data-views]').forEach(function (el) {
      el.hidden = (' ' + el.getAttribute('data-views') + ' ').indexOf(' ' + view + ' ') === -1;
    });
    document.querySelectorAll('[data-view]').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-view') === view); });
    layout();
    var menu = $('rdMenu'); if (menu) menu.classList.remove('open');
    var w = $('rdWelcome'), name = ($('qName') && $('qName').textContent.trim()) || '';
    if (w) w.textContent = TITLES[view] || (name && name !== '—' ? 'Welcome, ' + name + '!' : 'Welcome!');
    try { history.replaceState(null, '', view === 'overview' ? location.pathname + location.search : '#' + view); } catch (e) { /* ignore */ }
    window.scrollTo(0, 0);
  }

  // Use one column when only one of the two columns has anything to show
  function layout() {
    var grid = document.querySelector('.portal-grid'); if (!grid) return;
    var cols = [grid.querySelector('.portal-col-left'), grid.querySelector('.portal-col-right')];
    var used = 0;
    cols.forEach(function (c) {
      if (!c) return;
      var any = Array.prototype.some.call(c.children, shown);
      c.hidden = !any; if (any) used++;
    });
    grid.classList.toggle('single', used <= 1);
  }

  function refresh() {
    var name = ($('qName') && $('qName').textContent.trim()) || '';
    var ok = name && name !== '—';
    if ($('rdUserName')) $('rdUserName').textContent = ok ? name : 'Resident';
    if ($('rdAvatar')) $('rdAvatar').textContent = ok ? name.charAt(0) : 'R';
    if (current === 'overview' && $('rdWelcome')) $('rdWelcome').textContent = ok ? 'Welcome, ' + name + '!' : 'Welcome!';

    var fam = $('qFamily'); if (fam && $('rdKFamily')) { var m = (fam.textContent || '').match(/\d+/); $('rdKFamily').textContent = m ? m[0] : '—'; }
    var claims = document.querySelectorAll('#claimHistoryList .portal-claim-card').length;
    if ($('rdKClaims')) $('rdKClaims').textContent = String(claims);
    var el = $('eligibilityStatus');
    if (el && $('rdKElig')) {
      var t = (el.textContent || '').trim();
      $('rdKElig').textContent = !t || /checking/i.test(t) ? '—' : (/revoked/i.test(t) ? 'Revoked' : (/not currently/i.test(t) ? 'Not yet eligible' : 'Eligible'));
    }
    var first = document.querySelector('#annList .portal-ann-title');
    if ($('rdKAnn')) $('rdKAnn').textContent = first ? first.textContent.trim() : 'None yet';
    layout();
  }

  function logout() {
    try { sessionStorage.removeItem('portalToken'); sessionStorage.removeItem('justRegistered'); } catch (e) { /* ignore */ }
    location.href = 'index.html';
  }

  document.querySelectorAll('[data-view]').forEach(function (b) { b.addEventListener('click', function () { apply(b.getAttribute('data-view')); }); });
  document.querySelectorAll('[data-goto]').forEach(function (b) { b.addEventListener('click', function () { apply(b.getAttribute('data-goto')); }); });
  var burger = $('rdBurger'); if (burger) burger.addEventListener('click', function () { var m = $('rdMenu'); if (m) m.classList.toggle('open'); });
  if ($('rdLogout')) $('rdLogout').addEventListener('click', logout);
  if ($('rdLogoutM')) $('rdLogoutM').addEventListener('click', logout);
  window.addEventListener('hashchange', function () { apply(location.hash.replace('#', '')); });

  // Re-read derived values whenever qr-display.js re-renders (live updates)
  var t = null;
  if (window.MutationObserver) {
    new MutationObserver(function () { clearTimeout(t); t = setTimeout(refresh, 60); })
      .observe(document.querySelector('.rd-main') || document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style'] });
  }
  // Right after registering, open the QR view first so the resident sees their pass
  var fresh = false; try { fresh = !!sessionStorage.getItem('justRegistered'); sessionStorage.removeItem('justRegistered'); } catch (e) { /* ignore */ }
  apply(location.hash.replace('#', '') || (fresh ? 'qr' : 'overview'));
  refresh();
})();
