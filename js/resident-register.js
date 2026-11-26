(function () {
  var overlay = document.getElementById('loadingOverlay');
  var submitting = false;
  var pending = null; // ids reused on retry so a repeated submit can never create a second record
  try { pending = JSON.parse(sessionStorage.getItem('pendingReg') || 'null'); } catch (e) { pending = null; }

  document.getElementById('backBtn').addEventListener('click', function () { location.href = 'index.html'; });

  function switchTab(tab) {
    var isReg = tab === 'reg';
    document.getElementById('tabReg').classList.toggle('active', isReg);
    document.getElementById('tabFind').classList.toggle('active', !isReg);
    document.getElementById('fReg').style.display  = isReg ? 'block' : 'none';
    document.getElementById('fFind').style.display = isReg ? 'none'  : 'block';
  }
  document.getElementById('tabReg').addEventListener('click',  function () { switchTab('reg'); });
  document.getElementById('tabFind').addEventListener('click', function () { switchTab('find'); });
  if (location.hash === '#find') switchTab('find'); // deep link from the landing page "Resident Login"

  function showError(id, msg) {
    var e = document.getElementById(id); e.textContent = '[!] ' + msg; e.classList.add('show');
    setTimeout(function () { e.classList.remove('show'); }, 5000);
  }
  function showSuccess(id, msg) { var e = document.getElementById(id); e.textContent = '[✓] ' + msg; e.classList.add('show'); }
  function setLoading(s) { overlay.style.display = s ? 'flex' : 'none'; }

  function toTitleCase(s) {
    return String(s || '').toLowerCase().replace(/(?:^|\s|-)\S/g, function (m) { return m.toUpperCase(); });
  }

  // ── Structured Name Synchronization ─────────────────────────
  var elFirst = document.getElementById('rFirstName');
  var elMiddle = document.getElementById('rMiddleName');
  var elNoMiddle = document.getElementById('rNoMiddleName');
  var elLast = document.getElementById('rLastName');
  var elSuffix = document.getElementById('rSuffix');
  var elN = document.getElementById('rN');

  function syncFullName() {
    if (!elN) return;
    var f = elFirst ? elFirst.value.trim() : '';
    var l = elLast ? elLast.value.trim() : '';
    var m = elNoMiddle && elNoMiddle.checked ? '' : (elMiddle ? elMiddle.value.trim() : '');
    var sfx = elSuffix ? elSuffix.value.trim() : '';
    if (f || l) {
      var parts = [f];
      if (m) parts.push(m);
      if (l) parts.push(l);
      if (sfx) parts.push(sfx);
      elN.value = toTitleCase(parts.filter(Boolean).join(' '));
    }
  }

  if (elFirst) elFirst.addEventListener('input', syncFullName);
  if (elMiddle) elMiddle.addEventListener('input', syncFullName);
  if (elLast) elLast.addEventListener('input', syncFullName);
  if (elSuffix) elSuffix.addEventListener('change', syncFullName);
  if (elNoMiddle) {
    elNoMiddle.addEventListener('change', function () {
      if (this.checked && elMiddle) {
        elMiddle.value = '';
        elMiddle.disabled = true;
        elMiddle.placeholder = 'N/A (Walang Gitnang Apelyido)';
      } else if (elMiddle) {
        elMiddle.disabled = false;
        elMiddle.placeholder = 'hal. Santos (buong apelyido)';
      }
      syncFullName();
    });
  }

  // ── Barangay Sta. Fe Address Synchronization ────────────────
  var elPurokSelect = document.getElementById('rPurokSelect');
  var elPurok = document.getElementById('rPurok');
  var elStreet = document.getElementById('rStreet');
  var elA = document.getElementById('rA');

  function syncAddress() {
    if (!elA) return;
    var p = elPurokSelect ? elPurokSelect.value : (elPurok ? elPurok.value : '');
    var st = elStreet ? elStreet.value.trim() : '';
    if (elPurok) elPurok.value = p;
    if (st || p) {
      var parts = [];
      if (st) parts.push(st);
      if (p) parts.push(p);
      parts.push('Barangay Sta. Fe, San Marcelino, Zambales');
      elA.value = parts.join(', ');
    }
  }

  if (elPurokSelect) elPurokSelect.addEventListener('change', syncAddress);
  if (elStreet) elStreet.addEventListener('input', syncAddress);

  // ── ID type selection ───────────────────────────────────────
  document.querySelectorAll('.id-type-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.id-type-btn').forEach(function (b) { b.classList.remove('active'); });
      btn.classList.add('active');
      document.getElementById('rIdType').value = btn.dataset.type;
    });
  });

  // ── Register ──────────────────────────────────────────────
  document.getElementById('rBtn').addEventListener('click', doRegister);

  function doRegister() {
    if (submitting) return;

    // Structured name validation
    if (elFirst && elLast && elFirst.value.trim() && elLast.value.trim()) {
      var fVal = elFirst.value.trim(), lVal = elLast.value.trim();
      if (fVal.length < 2) return showError('rErr', 'Ilagay ang wastong unang pangalan (hindi bababa sa 2 titik).');
      if (lVal.length < 2) return showError('rErr', 'Ilagay ang wastong apelyido (hindi bababa sa 2 titik).');
      if (elMiddle && !elNoMiddle.checked && elMiddle.value.trim()) {
        var mVal = elMiddle.value.trim().replace(/\.$/, '');
        if (mVal.length === 1) {
          return showError('rErr', 'Pakilagay ang buong gitnang apelyido (hal. Santos), hindi lamang initial. Kung walang gitnang apelyido, lagyan ng tsek ang "Walang Gitnang Apelyido".');
        }
      }
      syncFullName();
    }

    var name    = document.getElementById('rN').value.replace(/\s+/g, ' ').trim();
    var address = document.getElementById('rA').value.replace(/\s+/g, ' ').trim();
    var contact = document.getElementById('rC').value.trim();
    var purok   = (document.getElementById('rPurok') ? document.getElementById('rPurok').value : '').replace(/\s+/g, ' ').trim();
    var fsize   = parseInt(document.getElementById('rFsize').value, 10);
    var vstatus = document.getElementById('rVstatus').value;
    var idType  = document.getElementById('rIdType').value;
    var cert    = document.getElementById('rCertify');
    var btn     = document.getElementById('rBtn');

    document.getElementById('rErr').classList.remove('show');
    document.getElementById('rSuc').classList.remove('show');

    // 1. Full name check
    if (name.length < 2 || name.length > 120) return showError('rErr', 'Please enter your full name.');
    var nameParts = name.split(/\s+/).filter(Boolean);
    if (nameParts.length < 2) return showError('rErr', 'Pakilagay ang kumpletong pangalan (Unang Pangalan at Apelyido).');

    // 2. Address & Sta. Fe Residency check
    if (address.length < 5 || address.length > 200) return showError('rErr', 'Please enter your complete address.');
    // Check if address specifies an outside town without mentioning Sta. Fe
    if (/(olongapo|castillejos|subic|angeles|manila|quezon city|makati)/i.test(address) && !/sta\.?\s*fe/i.test(address)) {
      return showError('rErr', 'Ang ReliefTrack ay para lamang sa mga residente ng Barangay Sta. Fe, San Marcelino, Zambales.');
    }

    // 3. Mobile number validation (Philippine standard: 09XXXXXXXXX or +639XXXXXXXXX)
    if (!isValidPHMobile(contact))                  return showError('rErr', 'Enter a valid mobile number, e.g. 09123456789.');

    // 4. Family size check
    if (!(fsize >= 1 && fsize <= 30))               return showError('rErr', 'Family members must be between 1 and 30.');

    // 5. Valid ID check
    if (!idType)                                    return showError('rErr', 'Select the type of valid ID you will present to barangay staff.');

    // 6. Resident certification check
    if (cert && !cert.checked) {
      return showError('rErr', 'Pakilagyan ng tsek ang pagpapatunay na kayo ay lehitimong residente ng Barangay Sta. Fe.');
    }

    // Ids are re-used ONLY when the very same details are re-submitted (retry after a dropped connection).
    var fp = [name, address, contact, fsize, vstatus, idType].join('|');
    if (!pending || pending.fp !== fp) {
      pending = { rid: genId('res'), token: newToken(), fp: fp };
      sessionStorage.setItem('pendingReg', JSON.stringify(pending));
    }

    submitting = true; btn.textContent = 'Saving...'; btn.disabled = true; setLoading(true);

    registerResident({
      name: name, address: address, contact: contact.replace(/[\s-]/g, ''), purok: purok.slice(0, 80),
      familySize: fsize, vulnerabilityStatus: vstatus, idType: idType
    }, pending).then(function (res) {
      sessionStorage.setItem('portalToken', res.token);
      sessionStorage.setItem('justRegistered', '1');
      sessionStorage.removeItem('pendingReg');
      showSuccess('rSuc', 'Registered successfully! Redirecting...');
      setLoading(false);
      setTimeout(function () { location.href = 'qr-display.html'; }, 700);
    }).catch(function (err) {
      console.error(err);
      showError('rErr', err && err.code === 'relief/already-registered'
        ? 'This name and mobile number are already registered. Open the “Find My QR Code” tab to get your account back.'
        : 'Could not save your registration. Please check your connection and try again.');
      submitting = false; btn.textContent = 'Generate My QR Code →'; btn.disabled = false; setLoading(false);
    });
  }

  // ── Find QR (full name + registered mobile number) ─────────
  document.getElementById('fBtn').addEventListener('click', doFind);
  var findBusy = false;
  var FIND_MAX_FAILS = 5, FIND_LOCK_MS = 15 * 60 * 1000;
  function findLockLeft() {
    try { var st = JSON.parse(localStorage.getItem('rtFindFails') || '{}'); return st.until && st.until > Date.now() ? st.until - Date.now() : 0; } catch (e) { return 0; }
  }
  function findFailed() {
    try {
      var st = JSON.parse(localStorage.getItem('rtFindFails') || '{}'); if (st.until && st.until <= Date.now()) st = {};
      st.count = (st.count || 0) + 1; if (st.count >= FIND_MAX_FAILS) { st.until = Date.now() + FIND_LOCK_MS; st.count = 0; }
      localStorage.setItem('rtFindFails', JSON.stringify(st));
    } catch (e) { /* storage unavailable: no local throttle */ }
  }
  function doFind() {
    if (findBusy) return;
    var name = document.getElementById('fN').value.trim();
    var phone = document.getElementById('fPhone').value.trim();
    var btn  = document.getElementById('fBtn');
    document.getElementById('fErr').classList.remove('show');
    var left = findLockLeft();
    if (left) return showError('fErr', 'Too many unsuccessful attempts. Please try again in ' + Math.ceil(left / 60000) + ' minute(s), or ask barangay staff for help.');
    if (!name || name.length < 3) return showError('fErr', 'Enter your full name exactly as you registered it.');
    if (!isValidPHMobile(phone)) return showError('fErr', 'Enter the mobile number you registered with, e.g. 09123456789.');

    findBusy = true; btn.textContent = 'Searching...'; btn.disabled = true; setLoading(true);
    findPortalByPhone(name, phone).then(function (res) {
      if (res) {
        try { localStorage.removeItem('rtFindFails'); } catch (e) { /* ignore */ }
        sessionStorage.setItem('portalToken', res.token);
        location.href = 'qr-display.html';
      } else {
        findFailed();
        // One message for every kind of mismatch: it never reveals whether the number or the name exists.
        showError('fErr', 'No matching account. Check that your name and mobile number are exactly as registered, or ask barangay staff for help.');
        findBusy = false; btn.textContent = 'Find My QR Code →'; btn.disabled = false; setLoading(false);
      }
    }).catch(function (err) {
      console.error(err);
      showError('fErr', 'Error searching. Please check your connection.');
      findBusy = false; btn.textContent = 'Find My QR Code →'; btn.disabled = false; setLoading(false);
    });
  }

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    if (document.getElementById('fReg').style.display !== 'none') doRegister(); else doFind();
  });
})();
