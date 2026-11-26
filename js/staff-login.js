(function () {
  var overlay    = document.getElementById('loadingOverlay');
  var loadingTxt = overlay.querySelector('.loading-txt');
  var busy = false;

  // Already signed in with an approved staff profile? Go straight to the dashboard.
  requireStaff().then(function (p) { if (p) location.replace('dashboard.html'); });

  document.getElementById('backBtn').addEventListener('click', function () { location.href = 'index.html'; });

  function switchTab(t) {
    var isL = t === 'login';
    document.getElementById('tabLogin').classList.toggle('active', isL);
    document.getElementById('tabSignup').classList.toggle('active', !isL);
    document.getElementById('fLogin').style.display  = isL ? 'block' : 'none';
    document.getElementById('fSignup').style.display = isL ? 'none'  : 'block';
    ['lErr', 'sErr', 'sSuc'].forEach(function (id) { document.getElementById(id).classList.remove('show'); });
  }
  document.getElementById('tabLogin').addEventListener('click',  function () { switchTab('login'); });
  document.getElementById('tabSignup').addEventListener('click', function () { switchTab('signup'); });

  function bindToggle(btnId, inputId) {
    document.getElementById(btnId).addEventListener('click', function () {
      var i = document.getElementById(inputId), p = i.type === 'password';
      i.type = p ? 'text' : 'password';
      document.getElementById(btnId).textContent = p ? '🙈' : '👁️';
    });
  }
  bindToggle('toggleLP', 'lP'); bindToggle('toggleSP', 'sP'); bindToggle('toggleSP2', 'sP2');

  function showError(id, msg) {
    var e = document.getElementById(id); e.textContent = '⚠️ ' + msg; e.classList.add('show');
    setTimeout(function () { e.classList.remove('show'); }, 6000);
  }
  function showSuccess(id, msg) { var e = document.getElementById(id); e.textContent = '✅ ' + msg; e.classList.add('show'); }
  function setLoading(s, t) { loadingTxt.textContent = t || 'Please wait...'; overlay.style.display = s ? 'flex' : 'none'; }

  function authMessage(err) {
    var c = (err && err.code) || '';
    if (c === 'relief/pending')    return 'Your account is waiting for approval by the system administrator.';
    if (c === 'relief/no-profile') return 'This account has no staff access. Contact the system administrator.';
    if (c === 'relief/bad-username') return 'Username must be 3–30 characters: letters, numbers, dot, dash or underscore.';
    if (c === 'auth/user-not-found' || c === 'auth/wrong-password' || c === 'auth/invalid-credential' || c === 'auth/invalid-login-credentials') return 'Invalid username or password.';
    if (c === 'auth/too-many-requests') return 'Too many attempts. Please wait a few minutes and try again.';
    if (c === 'auth/network-request-failed') return 'Network problem. Check your internet connection.';
    if (c === 'auth/email-already-in-use') return 'Username already taken.';
    if (c === 'auth/weak-password') return 'Password is too weak (minimum 8 characters).';
    if (c === 'auth/operation-not-allowed') return 'Email/Password sign-in is not enabled in the Firebase console.';
    if (c === 'PERMISSION_DENIED' || /permission/i.test((err && err.message) || '')) return 'Not allowed. Check the database rules.';
    return 'Something went wrong. Please try again.';
  }

  // ── Log in ───────────────────────────────────────────────────
  document.getElementById('lBtn').addEventListener('click', doLogin);
  function doLogin() {
    if (busy) return;
    var u = document.getElementById('lU').value.trim(), p = document.getElementById('lP').value;
    var btn = document.getElementById('lBtn');
    document.getElementById('lErr').classList.remove('show');
    if (!u || !p) return showError('lErr', 'Please fill in all fields.');
    busy = true; btn.textContent = 'Logging in...'; btn.disabled = true; setLoading(true, 'Authenticating...');
    staffLogin(u, p).then(function () {
      location.replace('dashboard.html');
    }).catch(function (err) {
      console.error(err);
      showError('lErr', authMessage(err));
      busy = false; btn.textContent = 'Log In →'; btn.disabled = false; setLoading(false);
    });
  }

  // ── Request an account (a sysadmin must approve it) ───────────
  document.getElementById('sBtn').addEventListener('click', doSignup);
  function doSignup() {
    if (busy) return;
    var name = document.getElementById('sN').value.trim(), user = document.getElementById('sU').value.trim();
    var pass = document.getElementById('sP').value, conf = document.getElementById('sP2').value;
    var role = document.getElementById('sRole').value, btn = document.getElementById('sBtn');
    document.getElementById('sErr').classList.remove('show'); document.getElementById('sSuc').classList.remove('show');
    if (!name || !user || !pass || !conf) return showError('sErr', 'Please fill in all fields.');
    if (pass.length < 8) return showError('sErr', 'Password must be at least 8 characters.');
    if (pass !== conf)   return showError('sErr', 'Passwords do not match.');
    busy = true; btn.textContent = 'Sending...'; btn.disabled = true; setLoading(true, 'Sending request...');
    staffSignup(name, user, pass, role).then(function () {
      showSuccess('sSuc', 'Request sent! A system administrator must approve your account before you can log in.');
      setLoading(false); btn.textContent = 'Create Account →'; btn.disabled = false; busy = false;
      ['sN', 'sU', 'sP', 'sP2'].forEach(function (id) { document.getElementById(id).value = ''; });
    }).catch(function (err) {
      console.error(err);
      showError('sErr', authMessage(err));
      setLoading(false); btn.textContent = 'Create Account →'; btn.disabled = false; busy = false;
    });
  }

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    if (document.getElementById('fLogin').style.display !== 'none') doLogin(); else doSignup();
  });
})();
