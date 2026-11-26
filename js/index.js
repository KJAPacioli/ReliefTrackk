(function () {
  var h = new Date().getHours();
  var el = document.getElementById('greeting');
  if (el) {
    if (h >= 5  && h < 12) el.textContent = 'Magandang Umaga!';
    else if (h >= 12 && h < 18) el.textContent = 'Magandang Hapon!';
    else el.textContent = 'Magandang Gabi!';
  }
  document.getElementById('residentBtn').addEventListener('click', function () { location.href = 'resident-register.html'; });
  document.getElementById('staffBtn').addEventListener('click',   function () { location.href = 'staff-login.html'; });

  function fmtDate(v) {
    if (!v) return '';
    return new Date(v).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
  }
  var CATICONS = { general: '[General]', schedule: '[Schedule]', advisory: '[Advisory]', eligibility: '[Eligibility]' };

  getAnnouncements().then(function (anns) {
    var wrap = document.getElementById('pubAnnouncements');
    var list = document.getElementById('pubAnnList');
    if (!anns || !anns.length) {
      if (list) list.innerHTML = '<div style="padding:12px 0;color:var(--text-pale);font-size:.74rem;font-style:italic;">Walang bagong anunsyo sa kasalukuyan. Regular na subaybayan para sa mga update sa pamamahagi ng ayuda.</div>';
      return;
    }
    if (wrap) wrap.style.display = 'block';
    if (list) {
      list.innerHTML = anns.slice(0, 4).map(function (a) {
        return '<div style="padding:10px 0;border-bottom:1px solid rgba(255,255,255,.07);">' +
          '<div style="font-size:.8rem;font-weight:800;color:var(--white);">' + (CATICONS[a.category] || '[Notice]') + ' ' + esc(a.title) + '</div>' +
          '<div style="font-size:.72rem;color:var(--text-pale);margin-top:3px;line-height:1.4;">' + esc(a.body) + '</div>' +
          '<div style="font-size:.62rem;color:var(--g6);margin-top:4px;">' + fmtDate(a.createdAt) + ' · ' + esc(a.postedBy) + '</div>' +
          '</div>';
      }).join('');
    }
  }).catch(function () {});
})();

/* ── Landing page UI (additive; every lookup is null-safe) ── */
(function () {
  var nav = document.getElementById('lpNav');
  var burger = document.getElementById('lpBurger');
  var login = document.getElementById('lpLogin');
  var loginBtn = document.getElementById('lpLoginBtn');
  if (burger && nav) burger.addEventListener('click', function () { nav.classList.toggle('open'); });
  if (login && loginBtn) {
    loginBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = login.classList.toggle('open');
      loginBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    document.addEventListener('click', function (e) { if (!login.contains(e.target)) { login.classList.remove('open'); loginBtn.setAttribute('aria-expanded', 'false'); } });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') login.classList.remove('open'); });
  }
  var links = document.querySelectorAll('#lpLinks a[href^="#"]');
  links.forEach(function (a) { a.addEventListener('click', function () { if (nav) nav.classList.remove('open'); }); });
  if ('IntersectionObserver' in window && links.length) {
    var map = {};
    links.forEach(function (a) { map[a.getAttribute('href').slice(1)] = a; });
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting && map[en.target.id]) { links.forEach(function (l) { l.classList.remove('active'); }); map[en.target.id].classList.add('active'); }
      });
    }, { rootMargin: '-45% 0px -50% 0px' });
    Object.keys(map).forEach(function (id) { var s = document.getElementById(id); if (s) io.observe(s); });
  }
})();
