const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs'), path = require('path'), assert = require('assert');
const { makeFirebase } = require('./fakefb');
const OUT = path.join(__dirname, '..');
let passed = 0, failed = 0;
async function t(name, fn) { try { await fn(); console.log('PASSED  ' + name); passed++; } catch (e) { console.log('FAILED  ' + name + '\n        ' + (e && e.stack || e)); failed++; } }
const wait = (ms) => new Promise(r => setTimeout(r, ms));

async function openPage(file, scripts, opts) {
  opts = opts || {};
  const fb = makeFirebase({ users: opts.users, signedIn: opts.signedIn });
  if (opts.seed) fb.setData(opts.seed);
  const filename = file.split('?')[0];
  let html = fs.readFileSync(path.join(OUT, filename), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  const errors = [], navs = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => { if (/Not implemented: navigation/.test(e.message)) navs.push(e.message); else errors.push(e.message); });
  vc.on('error', (...a) => errors.push(a.join(' ')));
  const dom = new JSDOM(html, { url: 'https://relieftrack.test/' + file, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window;
  w.addEventListener('error', (e) => errors.push('window.error: ' + e.message));
  w.firebase = fb.firebase; Object.defineProperty(w, 'crypto', { value: require('crypto').webcrypto, configurable: true }); w.TextEncoder = TextEncoder;
  Object.defineProperty(w, 'isSecureContext', { value: true });
  w.confirm = () => true; w.alert = (m) => { (w.__alerts = w.__alerts || []).push(m); }; w.prompt = () => '5';
  w.QRCode = function (el, o) { el.setAttribute('data-qr', o.text); }; w.QRCode.CorrectLevel = { H: 1 };
  w.Html5Qrcode = function () { }; w.Html5Qrcode.getCameras = async () => [{ id: 1 }];
  w.eval(fs.readFileSync(path.join(OUT, 'js/firebase.js'), 'utf8').replace(/^const /gm, 'var '));
  for (const s of scripts) w.eval(fs.readFileSync(path.join(OUT, s), 'utf8'));
  return { w, d: w.document, fb, errors, navs };
}
const SEED = () => ({
  staff: { uid_admin: { name: 'Ana Admin', username: 'admin1', role: 'admin' }, uid_staff: { name: 'Sam Staff', username: 'staff1', role: 'staff' }, uid_sys: { name: 'Sys Op', username: 'sys1', role: 'sysadmin' } },
  staffRequests: { uid_new: { name: 'New Guy', username: 'newguy', requestedRole: 'staff', createdAt: 1 } },
  residents: {
    res_1700000000000_abcde: { id: 'res_1700000000000_abcde', name: 'Ana <b>Cruz</b>', address: '1 "Main" St', contact: '0912', purok: 'P1', familySize: 4, vulnerabilityStatus: 'senior', eligible: true, idType: 'PhilSys ID', idVerified: false, registeredAt: '2026-01-01T00:00:00Z', qrToken: 'a'.repeat(32) },
    res_1700000000001_fghij: { id: 'res_1700000000001_fghij', name: 'Ben Reyes', address: '2 Side St', contact: '0913', familySize: 2, vulnerabilityStatus: 'none', eligible: false, registeredAt: '2026-01-02T00:00:00Z' },
    res_1700000000002_klmno: { id: 'res_1700000000002_klmno', name: 'Ben Reyes', address: '2 Side St', contact: '0913', familySize: 2, vulnerabilityStatus: 'none', eligible: false, registeredAt: '2026-01-03T00:00:00Z' },
  },
  events: { evt_1: { id: 'evt_1', title: 'Relief <i>Day</i>', category: 'distribution', status: 'ongoing', eventDate: '2026-10-29', location: 'Hall', postedBy: 'Ana', items: { inv_1: { name: 'Rice', unit: 'kg', qty: 1 } } } },
  inventory: { inv_1: { id: 'inv_1', name: 'Rice', category: 'food', totalQty: 100, remainingQty: 10, unit: 'kg' } },
  announcements: { ann_1: { id: 'ann_1', title: '<script>alert(1)</script>', body: 'b"ody', category: 'general', postedBy: 'Ana', createdAt: '2026-10-01T00:00:00Z', active: true } },
  scanLogs: { log_1: { id: 'log_1', name: 'Ana', address: 'x', result: 'duplicate', scannedBy: 'Sam', scannedAt: '2026-10-02T00:00:00Z' } },
  inventoryMovements: {},
});

const fillMembers = (p, fsize, seniorIdx) => {
  const fEl = p.d.getElementById('rFsize');
  fEl.value = String(fsize);
  fEl.dispatchEvent(new p.w.Event('input'));
  const cards = p.d.querySelectorAll('#rMembersWrap .member-row-card');
  cards.forEach((c, idx) => {
    c.querySelector('[data-m="name"]').value = 'Dependent ' + (idx + 2);
    c.querySelector('[data-m="dob"]').value = (seniorIdx === idx) ? '1955-04-10' : '2012-06-15';
    c.querySelector('[data-m="sex"]').value = idx % 2 === 0 ? 'Female' : 'Male';
    c.querySelector('[data-m="cs"]').value = idx === 0 ? 'Married' : 'Single';
  });
};

(async () => {
  await t('dashboard (admin): loads with no runtime errors, renders data, escapes HTML, shows selectors', async () => {
    const p = await openPage('dashboard.html', ['js/dashboard.js'], { seed: SEED(), signedIn: { uid: 'uid_admin' } });
    await wait(400);
    assert.deepStrictEqual(p.errors, []);
    assert.strictEqual(p.d.documentElement.style.visibility, '');
    assert.ok(p.d.getElementById('resTbody').children.length === 3, 'residents rows');
    assert.ok(!p.d.getElementById('resTbody').innerHTML.includes('<b>Cruz'), 'name must be escaped');
    assert.ok(p.d.getElementById('resTbody').innerHTML.includes('possible duplicate'));
    assert.ok(p.d.getElementById('dashEventSel').innerHTML.includes('Relief &lt;i&gt;Day'));
    assert.strictEqual(p.d.getElementById('dashEventSel').value, 'evt_1');
    assert.ok(p.d.getElementById('invCheckboxes').textContent.includes('Rice'));
    assert.ok(p.d.getElementById('lowStockAlert').style.display === 'block');
    assert.ok(/Rejected|Duplicate/.test(p.d.getElementById('recentTbody').textContent), 'duplicate shown as duplicate not Distributed');
    assert.ok(!/✅ Distributed/.test(p.d.getElementById('recentTbody').textContent));
    assert.ok(!p.d.getElementById('annListDash').innerHTML.includes('<script'));
  });
  await t('dashboard (admin): approve button works through delegated click and writes to DB', async () => {
    const p = await openPage('dashboard.html', ['js/dashboard.js'], { seed: SEED(), signedIn: { uid: 'uid_admin' } });
    await wait(300);
    const btn = p.d.querySelector('[data-act="approve"]'); assert.ok(btn, 'approve btn');
    btn.click(); await wait(300);
    const id = btn.dataset.id; assert.strictEqual(p.fb.getAt('residents/' + id + '/eligible'), true);
    assert.ok(Object.values(p.fb.getAt('auditTrail')).some(a => a.action === 'APPROVE' && a.performedBy === 'Ana Admin'));
    assert.deepStrictEqual(p.errors, []);
  });
  await t('dashboard (admin): scanning a new-format QR distributes once, then reports duplicate', async () => {
    const p = await openPage('dashboard.html', ['js/dashboard.js'], { seed: SEED(), signedIn: { uid: 'uid_admin' } });
    await wait(300);
    // Reach the scan handler through the real Html5Qrcode.start callback
    let cb; p.w.Html5Qrcode = function () { this.start = async (c, o, onScan) => { cb = onScan; }; this.pause = () => { }; this.resume = () => { }; this.stop = async () => { }; this.clear = () => { }; }; p.w.Html5Qrcode.getCameras = async () => [{ id: 1 }];
    p.d.getElementById('startBtn').click(); await wait(100);
    assert.ok(cb, 'scanner started');
    cb('RT1:' + 'a'.repeat(32)); await wait(400);
    assert.ok(/Distributed to/.test(p.d.getElementById('scRes').textContent), p.d.getElementById('scRes').textContent);
    assert.strictEqual(p.fb.getAt('inventory/inv_1/remainingQty'), 9);
    cb('garbage'); await wait(50);                      // ignored while busy/debounced or invalid
    await wait(2700); cb('{"id":"res_1700000000000_abcde"}'); await wait(400);   // legacy QR format, same household
    assert.ok(/already claimed/.test(p.d.getElementById('scRes').textContent), p.d.getElementById('scRes').textContent);
    assert.strictEqual(p.fb.getAt('inventory/inv_1/remainingQty'), 9);
    assert.strictEqual(Object.keys(p.fb.getAt('claims/evt_1')).length, 1);
  });
  await t('dashboard (staff): admin-only controls and sections are hidden', async () => {
    const p = await openPage('dashboard.html', ['js/dashboard.js'], { seed: SEED(), signedIn: { uid: 'uid_staff' } });
    await wait(300);
    assert.deepStrictEqual(p.errors, []);
    ['events', 'reports', 'users', 'audit', 'eligibility', 'announcements'].forEach(s => assert.strictEqual(p.d.querySelector('.nl[data-section="' + s + '"]').style.display, 'none', s));
    assert.ok(p.d.querySelector('[data-admin-only]').hidden);
    assert.ok(!p.d.querySelector('[data-act="approve"]') && !p.d.querySelector('[data-act="del"]'), 'no admin buttons for staff');
    assert.ok(p.d.querySelector('[data-act="mark"]'), 'staff can still distribute');
  });
  await t('dashboard (sysadmin): users page lists staff + pending requests, can approve a request', async () => {
    const p = await openPage('dashboard.html', ['js/dashboard.js'], { seed: SEED(), signedIn: { uid: 'uid_sys' } });
    await wait(300); p.d.querySelector('.nl[data-section="users"]').click(); await wait(300);
    assert.ok(p.d.getElementById('reqTbody').textContent.includes('New Guy'));
    assert.ok(p.d.getElementById('usersTbody').textContent.includes('Ana Admin'));
    p.d.querySelector('[data-act="reqApprove"]').click(); await wait(300);
    assert.strictEqual(p.fb.getAt('staff/uid_new/role'), 'staff'); assert.strictEqual(p.fb.getAt('staffRequests/uid_new'), null);
    assert.strictEqual(p.fb.getAt('staff/uid_new/password'), null); assert.strictEqual(p.fb.getAt('staff/uid_new/passwordHash'), null);
    assert.deepStrictEqual(p.errors, []);
  });
  await t('dashboard: signed-out visitor is redirected and sees nothing', async () => {
    const p = await openPage('dashboard.html', ['js/dashboard.js'], { seed: SEED(), signedIn: null });
    await wait(300);
    assert.strictEqual(p.d.documentElement.style.visibility, 'hidden'); assert.ok(p.navs.length >= 1, 'redirect attempted');
  });
  await t('dashboard: signed in but NOT an approved staff member is signed out and redirected', async () => {
    const p = await openPage('dashboard.html', ['js/dashboard.js'], { seed: SEED(), signedIn: { uid: 'uid_stranger' } });
    await wait(300); assert.strictEqual(p.d.documentElement.style.visibility, 'hidden'); assert.ok(p.navs.length >= 1);
  });
  await t('staff-login: wrong password shows a friendly error; correct login for approved staff redirects', async () => {
    const users = { 'admin1@relieftrack.local': { uid: 'uid_admin', pw: 'correct-horse' } };
    const p = await openPage('staff-login.html', ['js/staff-login.js'], { seed: SEED(), users });
    await wait(100);
    p.d.getElementById('lU').value = 'Admin1'; p.d.getElementById('lP').value = 'nope'; p.d.getElementById('lBtn').click(); await wait(400);
    assert.ok(/Invalid username or password/.test(p.d.getElementById('lErr').textContent));
    p.d.getElementById('lP').value = 'correct-horse'; p.d.getElementById('lBtn').click(); await wait(300);
    assert.ok(p.navs.length >= 1, 'redirect to dashboard');
  });
  await t('staff-login: unapproved account is told it is pending; sign-up creates a REQUEST only', async () => {
    const users = { 'newguy@relieftrack.local': { uid: 'uid_new', pw: 'longpassword' } };
    const p = await openPage('staff-login.html', ['js/staff-login.js'], { seed: SEED(), users });
    await wait(100);
    p.d.getElementById('lU').value = 'newguy'; p.d.getElementById('lP').value = 'longpassword'; p.d.getElementById('lBtn').click(); await wait(300);
    assert.ok(/waiting for approval/.test(p.d.getElementById('lErr').textContent), p.d.getElementById('lErr').textContent);
    p.d.getElementById('tabSignup').click();
    p.d.getElementById('sN').value = 'Zed'; p.d.getElementById('sU').value = 'zed99'; p.d.getElementById('sP').value = 'longpassword'; p.d.getElementById('sP2').value = 'longpassword';
    p.d.getElementById('sBtn').click(); await wait(300);
    assert.ok(p.d.getElementById('sSuc').classList.contains('show'));
    assert.strictEqual(p.fb.getAt('staffRequests/uid_zed99/requestedRole'), 'staff'); assert.strictEqual(p.fb.getAt('staff/uid_zed99'), null);
    assert.strictEqual(p.fb.getAt('staffRequests/uid_zed99/password'), null); assert.strictEqual(p.fb.getAt('staffRequests/uid_zed99/passwordHash'), null);
    assert.ok(!/RELIEF2025|admin123|sysadmin123|staff123/.test(fs.readFileSync(path.join(OUT, 'staff-login.html'), 'utf8') + fs.readFileSync(path.join(OUT, 'js/staff-login.js'), 'utf8')));
  });
  await t('resident-register: validates, registers once (Enter key + double click), redirects with token (no recovery code)', async () => {
    const p = await openPage('resident-register.html', ['js/resident-register.js'], { seed: {} });
    await wait(50);
    const set = (id, v) => { p.d.getElementById(id).value = v; };
    p.d.getElementById('rPurokSelect').value = 'Purok 3';
    p.d.getElementById('rPurokSelect').dispatchEvent(new p.w.Event('change'));
    p.d.getElementById('rSitioSelect').value = 'Sitio Ilong';
    p.d.getElementById('rSitioSelect').dispatchEvent(new p.w.Event('change'));
    set('rN', 'Juan Dela Cruz'); set('rA', 'Sitio Ilong, Purok 3, Sta. Fe'); set('rC', '12345'); fillMembers(p, 3);
    p.d.getElementById('rBtn').click(); assert.ok(/valid mobile/.test(p.d.getElementById('rErr').textContent));
    set('rC', '0912 345 6789'); p.d.getElementById('rBtn').click(); assert.ok(/valid ID/.test(p.d.getElementById('rErr').textContent));
    p.d.querySelector('.id-type-btn').click();
    p.d.getElementById('rBtn').click(); p.d.getElementById('rBtn').click(); p.d.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'Enter' }));
    await wait(500);
    assert.strictEqual(Object.keys(p.fb.getAt('residents')).length, 1, 'exactly one record');
    const savedId = Object.keys(p.fb.getAt('residents'))[0];
    const savedRec = p.fb.getAt('residents/' + savedId);
    assert.ok(/^[0-9a-f]{32}$/.test(savedRec.qrToken));
    assert.strictEqual(savedRec.eligible, false, 'not eligible before admin approval');
    assert.strictEqual(savedRec.idVerified, false, 'ID not verified before admin review');
    assert.strictEqual(p.w.sessionStorage.getItem('portalToken'), null, 'unverified registration must NOT create an active portal login session');
    assert.strictEqual(p.w.sessionStorage.getItem('justRegistered'), null, 'does not auto-jump to QR pass before admin verification');
    assert.strictEqual(p.w.sessionStorage.getItem('recoveryCode'), null, 'no recovery code any more');
    assert.ok(!p.d.getElementById('fCode'), 'no recovery-code field on the page');
    assert.ok(p.fb.getAt('portal/' + savedRec.qrToken)); assert.deepStrictEqual(p.errors, []);
    assert.ok(fs.readFileSync(path.join(OUT, 'resident-register.html'), 'utf8').includes('type="file"'), 'has ID photo upload');
    assert.ok(fs.readFileSync(path.join(OUT, 'resident-register.html'), 'utf8').includes('id="openIdCamBtn"'), 'has ID camera scan button');
    assert.ok(fs.readFileSync(path.join(OUT, 'resident-register.html'), 'utf8').includes('id="idCropModal"'), 'has ID-size crop modal');
    assert.ok(fs.readFileSync(path.join(OUT, 'resident-register.html'), 'utf8').includes('id="openSelfieCamBtn"'), 'has live physical camera selfie button');
    assert.ok(!fs.readFileSync(path.join(OUT, 'resident-register.html'), 'utf8').includes('id="rSelfieFile"'), 'selfie uses physical camera only, no gallery upload input');
    assert.ok(fs.readFileSync(path.join(OUT, 'resident-register.html'), 'utf8').includes('id="quickScanIdBtn"'), 'has ID auto-fill scan button');
    assert.ok(p.fb.getAt('residents/' + Object.keys(p.fb.getAt('residents'))[0] + '/selfiePhoto'), 'saves selfiePhoto');
    assert.ok(fs.readFileSync(path.join(OUT, 'resident-register.html'), 'utf8').includes('id="alertModal"'), 'has custom alert modal');
    assert.ok(fs.readFileSync(path.join(OUT, 'resident-register.html'), 'utf8').includes('id="rSitioSelect"'), 'has standardized sitio dropdown');
    assert.ok(fs.readFileSync(path.join(OUT, 'resident-register.html'), 'utf8').includes('id="rStreet"'), 'preserves separate house no / specific street / landmark field');
    assert.ok(fs.readFileSync(path.join(OUT, 'resident-register.html'), 'utf8').includes('Purok sa Barangay Sta. Fe'), 'uses Purok label');
    assert.ok(fs.readFileSync(path.join(OUT, 'resident-register.html'), 'utf8').includes('Sitio sa Napiling Purok'), 'uses Sitio label');
    assert.ok(fs.readFileSync(path.join(OUT, 'resident-register.html'), 'utf8').includes('-- Pumili ng Sitio --'), 'uses Sitio placeholder');
    assert.ok(fs.readFileSync(path.join(OUT, 'resident-register.html'), 'utf8').includes('+63'), 'has +63 phone prefix');
  });
  const findPage = async (opts) => {
    const p = await openPage('resident-register.html', ['js/resident-register.js'], { seed: {} });
    const reg = await p.w.registerResident({ name: 'Maria Santos', address: 'Somewhere 12', contact: '09123456789', purok: '', familySize: 2, vulnerabilityStatus: 'none', idType: 'Voter\'s ID' });
    if (!(opts && opts.unverified)) {
      const patch = { idVerified: true, idPhotoStatus: 'verified', eligible: true, approvedBy: 'Ana Admin' };
      Object.assign(p.fb.getData().residents[reg.rid], patch);
      Object.assign(p.fb.getData().portal[reg.token], patch);
    }
    p.d.getElementById('tabFind').click(); return { p, reg };
  };
  const find = async (p, name, phone) => { p.d.getElementById('fN').value = name; p.d.getElementById('fPhone').value = phone; p.d.getElementById('fBtn').click(); await wait(300); };
  await t('resident-register: unverified, unapproved, and ID-rejected residents cannot log in via Find My QR or open qr-display', async () => {
    const { p, reg } = await findPage({ unverified: true });
    await find(p, 'maria santos', '09123456789');
    assert.strictEqual(p.w.sessionStorage.getItem('portalToken'), null, 'pending resident gets NO portal login session');
    assert.ok(/Pending|awaiting|verification/i.test(p.d.getElementById('fErr').textContent), p.d.getElementById('fErr').textContent);
    // Partial state (eligible:true without idVerified:true) must also be blocked
    p.fb.getData().portal[reg.token].eligible = true;
    await find(p, 'maria santos', '09123456789');
    assert.strictEqual(p.w.sessionStorage.getItem('portalToken'), null, 'idVerified=false still blocks login even if eligible=true');
    // Rejected ID photo must also be blocked
    p.fb.getData().portal[reg.token].idPhotoStatus = 'rejected';
    p.fb.getData().portal[reg.token].idPhotoRejectReason = 'Blurry ID';
    await find(p, 'maria santos', '09123456789');
    assert.strictEqual(p.w.sessionStorage.getItem('portalToken'), null, 'rejected ID blocks login');
    assert.ok(/rejected/i.test(p.d.getElementById('fErr').textContent), p.d.getElementById('fErr').textContent);

    // Direct navigation to qr-display.html with an unverified token renders NO QR code and clears session
    const fbx = makeFirebase({}); fbx.setData({ portal: { [reg.token]: { name: 'Maria Santos', address: 'Addr', contact: '09123456789', familySize: 2, eligible: false, idVerified: false, idPhotoStatus: 'pending', revoked: false } } });
    const html = fs.readFileSync(path.join(OUT, 'qr-display.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
    const d2 = new JSDOM(html, { url: 'https://relieftrack.test/qr-display.html', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = d2.window; w.sessionStorage.setItem('portalToken', reg.token); w.alert = (m) => { (w.__alerts = w.__alerts || []).push(m); };
    w.firebase = fbx.firebase; Object.defineProperty(w, 'crypto', { value: require('crypto').webcrypto, configurable: true }); w.TextEncoder = TextEncoder;
    w.QRCode = function (el, o) { el.setAttribute('data-qr', o.text); }; w.QRCode.CorrectLevel = { H: 1 };
    w.eval(fs.readFileSync(path.join(OUT, 'js/firebase.js'), 'utf8').replace(/^const /gm, 'var '));
    w.eval(fs.readFileSync(path.join(OUT, 'js/qr-display.js'), 'utf8'));
    await wait(250);
    assert.strictEqual(w.document.getElementById('qrc').getAttribute('data-qr'), null, 'QR code must NOT render for unverified resident');
    assert.strictEqual(w.sessionStorage.getItem('portalToken'), null, 'stale unverified portalToken cleared');
    assert.ok((w.__alerts || []).some((m) => /verification/i.test(m)));
  });
  await t('resident-register: Find My QR with name + registered mobile works; every mismatch gets one generic message', async () => {
    const { p, reg } = await findPage();
    assert.ok(!p.d.getElementById('fCode') && /Registered Mobile Number/.test(p.d.getElementById('fFind').textContent), 'phone field replaces the recovery code');
    await find(p, 'maria santos', '09123456780'); const m1 = p.d.getElementById('fErr').textContent; assert.ok(/No matching account/.test(m1));
    await find(p, 'Wrong Person', '09123456789'); assert.strictEqual(p.d.getElementById('fErr').textContent, m1, 'wrong name looks identical to wrong number');
    await find(p, 'maria santos', '12345'); assert.ok(/valid|e\.g\. 09/.test(p.d.getElementById('fErr').textContent) && !/No matching/.test(p.d.getElementById('fErr').textContent));
    await find(p, '', '09123456789'); assert.ok(/full name/.test(p.d.getElementById('fErr').textContent));
    assert.strictEqual(p.w.sessionStorage.getItem('portalToken'), null);
    await find(p, 'maria santos', '0912 345 6789'); assert.strictEqual(p.w.sessionStorage.getItem('portalToken'), reg.token);
    assert.strictEqual(p.w.localStorage.getItem('rtFindFails'), null, 'success clears the failure counter'); assert.deepStrictEqual(p.errors, []);
  });
  await t('resident-register: 5 wrong attempts lock phone recovery for 15 minutes (even a correct entry is refused)', async () => {
    const { p, reg } = await findPage();
    for (let i = 0; i < 5; i++) await find(p, 'maria santos', '09000000000');
    await find(p, 'maria santos', '09123456789');
    assert.ok(/Too many unsuccessful attempts/.test(p.d.getElementById('fErr').textContent), p.d.getElementById('fErr').textContent); assert.strictEqual(p.w.sessionStorage.getItem('portalToken'), null);
    const st = JSON.parse(p.w.localStorage.getItem('rtFindFails')); st.until = Date.now() - 1; p.w.localStorage.setItem('rtFindFails', JSON.stringify(st));    // lock expires
    await find(p, 'maria santos', '09123456789'); assert.strictEqual(p.w.sessionStorage.getItem('portalToken'), reg.token);
  });
  await t('resident-register: registering the same name + number again is refused with a pointer to Find My QR', async () => {
    const { p } = await findPage();
    const set = (id, v) => { p.d.getElementById(id).value = v; };
    p.d.getElementById('tabReg').click();
    set('rN', 'Maria Santos'); set('rC', '09123456789'); fillMembers(p, 2);
    p.d.getElementById('rPurokSelect').value = 'Purok 3';
    p.d.getElementById('rPurokSelect').dispatchEvent(new p.w.Event('change'));
    p.d.getElementById('rSitioSelect').value = 'Sitio Ilong';
    p.d.getElementById('rSitioSelect').dispatchEvent(new p.w.Event('change'));
    set('rA', 'Sitio Ilong, Purok 3, Sta. Fe');
    p.d.querySelector('.id-type-btn').click();
    p.d.getElementById('rBtn').click(); await wait(400);
    assert.ok(/already registered/.test(p.d.getElementById('rErr').textContent) && /Find My QR/.test(p.d.getElementById('rErr').textContent), p.d.getElementById('rErr').textContent);
    assert.strictEqual(Object.keys(p.fb.getAt('residents')).length, 1);
  });
  await t('qr-display: QR encodes only the opaque token; shows live status; no personal data in the QR; escapes text', async () => {
    const token = 'd'.repeat(32);
    const seed = { portal: { [token]: { name: 'Zed <img src=x>', address: 'Addr', purok: 'P', contact: '0912', familySize: 3, vulnerabilityStatus: 'pwd', idType: 'PWD ID', idVerified: true, eligible: true, eligibilityReason: 'Approved by Ana', revoked: false, lastClaimAt: 1700000000000, lastClaimTitle: 'Relief Day' } }, announcements: SEED().announcements };
    const dom = await openPage('qr-display.html', [], { seed });
    // sessionStorage must exist before the script runs: re-open with it pre-set
    const fbx = makeFirebase({}); fbx.setData(seed);
    const html = fs.readFileSync(path.join(OUT, 'qr-display.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
    const d2 = new JSDOM(html, { url: 'https://relieftrack.test/qr-display.html', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = d2.window; w.sessionStorage.setItem('portalToken', token);
    w.firebase = fbx.firebase; Object.defineProperty(w, 'crypto', { value: require('crypto').webcrypto, configurable: true }); w.TextEncoder = TextEncoder;
    w.QRCode = function (el, o) { el.setAttribute('data-qr', o.text); }; w.QRCode.CorrectLevel = { H: 1 };
    w.eval(fs.readFileSync(path.join(OUT, 'js/firebase.js'), 'utf8').replace(/^const /gm, 'var ')); w.eval(fs.readFileSync(path.join(OUT, 'js/qr-display.js'), 'utf8'));
    await wait(300);
    assert.strictEqual(w.document.getElementById('qrc').getAttribute('data-qr'), 'RT1:' + token);
    assert.ok(!w.document.getElementById('qName').innerHTML.includes('<img'));
    assert.strictEqual(w.document.getElementById('qName').textContent, 'Zed <img src=x>');
    assert.strictEqual(w.document.getElementById('recoveryBox'), null, 'no recovery-code box on the portal');
    assert.ok(/Eligible/.test(w.document.getElementById('eligibilityStatus').textContent)); assert.ok(/Received/.test(w.document.getElementById('qStatus').textContent));
    assert.ok(!w.document.getElementById('annList').innerHTML.includes('<script'));
    assert.ok(w.document.getElementById('step1').classList.contains('completed'));
    assert.ok(w.document.getElementById('stepCurrentBadge').textContent.includes('Hakbang'));
  });
  await t('qr-display: Download QR Pass generates PDF file of the printable pass', async () => {
    const token = 'f'.repeat(32);
    const seed = { portal: { [token]: { name: 'Juan Dela Cruz', address: 'Purok 1', purok: '1', contact: '09120000000', familySize: 3, vulnerabilityStatus: 'pwd', idType: 'PhilSys ID', idVerified: true, eligible: true, revoked: false } } };
    const fbx = makeFirebase({}); fbx.setData(seed);
    const html = fs.readFileSync(path.join(OUT, 'qr-display.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
    const d2 = new JSDOM(html, { url: 'https://relieftrack.test/qr-display.html', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = d2.window; w.sessionStorage.setItem('portalToken', token);
    w.firebase = fbx.firebase; Object.defineProperty(w, 'crypto', { value: require('crypto').webcrypto, configurable: true }); w.TextEncoder = TextEncoder;
    w.QRCode = function (el, o) { el.setAttribute('data-qr', o.text); }; w.QRCode.CorrectLevel = { H: 1 };
    w.eval(fs.readFileSync(path.join(OUT, 'js/firebase.js'), 'utf8').replace(/^const /gm, 'var '));
    w.eval(fs.readFileSync(path.join(OUT, 'js/qr-display.js'), 'utf8'));
    await wait(300);

    assert.strictEqual(w.document.getElementById('printStatus'), null, 'printStatus removed from printable pass');
    assert.strictEqual(typeof w.buildPassPdf, 'function');
    const dummyJpeg = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xFF, 0xD9]);
    const pdfBytes = w.buildPassPdf(dummyJpeg, 1000, 760, 'Juan Dela Cruz');
    assert.ok(pdfBytes && pdfBytes.byteLength > 0, 'valid byte array');
    const pdfStr = Buffer.from(pdfBytes).toString('latin1');
    assert.ok(pdfStr.startsWith('%PDF-1.4'));
    assert.ok(pdfStr.includes('/PassImg'));
    assert.ok(pdfStr.includes('/Type /Page'));
    assert.ok(pdfStr.includes('ReliefTrack QR Pass - Juan Dela Cruz'));
    assert.ok(pdfStr.trim().endsWith('%%EOF'));
  });
  await t('qr-display: renders 3 resident portal cards (stepper tracker, events schedule, and claim history)', async () => {
    const token = 'e'.repeat(32);
    const seed = {
      portal: {
        [token]: {
          name: 'Maria Santos', address: 'Purok 2', purok: '2', contact: '09123456789',
          familySize: 4, vulnerabilityStatus: 'indigent', idType: 'PhilSys ID',
          idVerified: true, eligible: true, eligibilityReason: 'Approved by Staff',
          revoked: false, lastClaimAt: 1700000000000, lastClaimTitle: 'Typhoon Relief',
          claims: {
            evt_1: {
              eventId: 'evt_1', eventTitle: 'Typhoon Relief', claimedAt: 1700000000000,
              items: [{ name: 'Rice', qty: 5, unit: 'kg' }, { name: 'Canned Goods', qty: 3, unit: 'packs' }]
            }
          }
        }
      },
      events: {
        evt_next: {
          id: 'evt_next', title: 'Community Distribution', category: 'distribution',
          status: 'ongoing', eventDate: '2026-11-20', eventTime: '09:00', location: 'Barangay Hall',
          items: { inv_rice: { name: 'Rice', qty: 5, unit: 'kg' } }
        }
      },
      announcements: []
    };
    const fbx = makeFirebase({}); fbx.setData(seed);
    const html = fs.readFileSync(path.join(OUT, 'qr-display.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
    const d = new JSDOM(html, { url: 'https://relieftrack.test/qr-display.html', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = d.window; w.sessionStorage.setItem('portalToken', token);
    w.firebase = fbx.firebase; Object.defineProperty(w, 'crypto', { value: require('crypto').webcrypto, configurable: true }); w.TextEncoder = TextEncoder;
    w.QRCode = function (el, o) { el.setAttribute('data-qr', o.text); }; w.QRCode.CorrectLevel = { H: 1 };
    w.eval(fs.readFileSync(path.join(OUT, 'js/firebase.js'), 'utf8').replace(/^const /gm, 'var '));
    w.eval(fs.readFileSync(path.join(OUT, 'js/qr-display.js'), 'utf8'));
    await wait(300);

    // Q1: Stepper tracker
    assert.ok(w.document.getElementById('step1').classList.contains('completed'));
    assert.ok(w.document.getElementById('step2').classList.contains('completed'));
    assert.ok(w.document.getElementById('step3').classList.contains('completed'));
    assert.ok(w.document.getElementById('step4').classList.contains('completed'));
    assert.ok(w.document.getElementById('nextActionText').textContent.length > 10);

    // Q2: Upcoming distribution schedule
    const evList = w.document.getElementById('distEventsList');
    assert.ok(evList.textContent.includes('Community Distribution'));
    assert.ok(evList.textContent.includes('Rice (5 kg)'));

    // Q3: Claim history
    const chList = w.document.getElementById('claimHistoryList');
    assert.ok(chList.textContent.includes('Typhoon Relief'));
    assert.ok(chList.textContent.includes('Rice (5 kg)'));
    assert.ok(chList.textContent.includes('Canned Goods (3 packs)'));
  });
  await t('dashboard: dedicated Residents ID Verification queue displays pending submissions and allows admin approval', async () => {
    const seed = SEED();
    seed.residents.res_pending_photo = {
      id: 'res_pending_photo',
      name: 'Elena Ramos',
      address: 'Purok 5',
      purok: '5',
      contact: '09181234567',
      familySize: 3,
      vulnerabilityStatus: 'senior',
      idType: 'Senior ID',
      idVerified: false,
      eligible: false,
      idPhoto: 'data:image/jpeg;base64,sampleFakePhotoData',
      selfiePhoto: 'data:image/jpeg;base64,sampleFakeSelfieData',
      idPhotoStatus: 'pending',
      idPhotoSubmittedAt: Date.now(),
      registeredAt: Date.now()
    };
    const p = await openPage('dashboard.html', ['js/dashboard.js'], { seed: seed, signedIn: { uid: 'uid_admin' } });
    await wait(300);

    // Check that Beneficiaries table shows full resident address and View ID modal renders both photos
    const queueTbody = p.d.getElementById('idVerifyTbody');
    const pvTbody = p.d.getElementById('pendingVerifTbody');
    assert.ok(p.d.getElementById('resTbody').textContent.includes('2 Side St'), 'Beneficiaries table shows full address');
    assert.ok(queueTbody.textContent.includes('Elena Ramos'));
    assert.ok(queueTbody.textContent.includes('Senior ID'));
    assert.strictEqual(p.d.getElementById('idVerifyBadge').textContent, '1 pending');
    assert.ok(pvTbody.textContent.includes('Elena Ramos'));
    assert.strictEqual(p.d.getElementById('modalVerifyBtn'), null, 'redundant Mark ID Verified removed from View ID modal');
    pvTbody.querySelector('[data-act="verify"]').click();
    assert.strictEqual(p.d.getElementById('modalAddress').textContent, 'Purok 5', 'View ID modal displays resident address');
    assert.strictEqual(p.d.getElementById('modalSelfieImgWrap').style.display, 'block', 'View ID modal displays Selfie with ID');
    p.d.getElementById('modalCloseBtn').click();

    // Click Approve & Generate QR from Pending Verifications queue
    const approveIdBtn = pvTbody.querySelector('[data-act="approveId"]');
    assert.ok(approveIdBtn, 'approve button exists');
    approveIdBtn.click();
    await wait(500);

    // Verify DB update
    assert.strictEqual(p.fb.getAt('residents/res_pending_photo/idVerified'), true);
    assert.strictEqual(p.fb.getAt('residents/res_pending_photo/idPhotoStatus'), 'verified');
    assert.strictEqual(p.fb.getAt('residents/res_pending_photo/eligible'), true);

    // Verify Elena Ramos is removed from BOTH pending queues
    assert.ok(!p.d.getElementById('idVerifyTbody').textContent.includes('Elena Ramos'));
    assert.strictEqual(p.d.getElementById('idVerifyBadge').textContent, '0 pending');
    assert.ok(!p.d.getElementById('pendingVerifTbody').textContent.includes('Elena Ramos'));
  });
  await t('resident-register: validates standardized name and rejects non-Sta. Fe addresses', async () => {
    const p = await openPage('resident-register.html', ['js/resident-register.js'], { seed: {} });
    await wait(50);
    const set = (id, v) => { p.d.getElementById(id).value = v; };

    // 1. Structured name with single-letter initial prompts for full middle surname
    set('rFirstName', 'Maria');
    set('rLastName', 'Santos');
    set('rMiddleName', 'A');
    p.d.getElementById('rMiddleName').dispatchEvent(new p.w.Event('input'));
    p.d.getElementById('rPurokSelect').value = 'Purok 2';
    p.d.getElementById('rPurokSelect').dispatchEvent(new p.w.Event('change'));
    p.d.getElementById('rSitioSelect').value = 'Sitio Ilong';
    p.d.getElementById('rSitioSelect').dispatchEvent(new p.w.Event('change'));
    set('rA', 'Sitio Ilong, Purok 2, Barangay Sta. Fe, San Marcelino, Zambales');
    set('rC', '09123456789');
    p.d.querySelector('.id-type-btn').click();
    p.d.getElementById('rBtn').click();
    assert.ok(/hindi lamang initial/.test(p.d.getElementById('rErr').textContent));

    // 2. Reject address outside Barangay Sta. Fe
    set('rMiddleName', 'Aquino');
    p.d.getElementById('rMiddleName').dispatchEvent(new p.w.Event('input'));
    set('rA', 'Barangay Barretto, Olongapo City');
    p.d.getElementById('rBtn').click();
    assert.ok(/Barangay Sta\. Fe/.test(p.d.getElementById('rErr').textContent));

    // 3. Valid Sta. Fe address succeeds
    set('rA', 'Sitio Ilong, Purok 2, Barangay Sta. Fe, San Marcelino, Zambales');
    p.d.getElementById('rBtn').click();
    await wait(500);
    assert.strictEqual(Object.keys(p.fb.getAt('residents')).length, 1);
  });
  await t('api/scan-id: validates payload, normalizes extracted Philippine ID fields, and drops 1-letter middle initials', async () => {
    const scanMod = require('../api/scan-id');
    let outStatus = 0, outJson = null;
    const mockRes = () => ({ status(c) { outStatus = c; return this; }, json(j) { outJson = j; return this; } });
    const handler = scanMod.createScanHandler({
      getApiKey: () => 'test-secret-key',
      fetch: async () => ({
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({
            idType: 'Philippine National ID',
            firstName: 'JUAN', middleName: 'A.', lastName: 'DELA CRUZ', suffix: 'JR',
            dateOfBirth: '01/15/1980', sexAtBirth: 'M', civilStatus: 'married',
            purok: 'Zone 3', sitio: 'ilong', landmark: 'House 12, Malapit sa Plaza', fullAddress: 'House 12, Sitio Ilong, Purok 3, Sta. Fe, San Marcelino, Zambales'
          }) }] } }]
        })
      })
    });
    await handler({ method: 'GET' }, mockRes());
    assert.strictEqual(outStatus, 405);
    await handler({ method: 'POST', body: { imageDataUrl: 'not-an-image' } }, mockRes());
    assert.strictEqual(outStatus, 400);
    await handler({ method: 'POST', body: { imageDataUrl: 'data:image/jpeg;base64,AAAA' } }, mockRes());
    assert.strictEqual(outStatus, 200);
    assert.strictEqual(outJson.ok, true);
    assert.strictEqual(outJson.fields.idType, 'PhilSys ID', 'normalizes Philippine National ID to PhilSys ID');
    assert.strictEqual(scanMod.normalizeIdType('LTO Driver License'), "Driver's License");
    assert.strictEqual(outJson.fields.firstName, 'JUAN');
    assert.strictEqual(outJson.fields.middleName, '', '1-letter middle initial dropped safely');
    assert.strictEqual(outJson.fields.suffix, 'Jr.');
    assert.strictEqual(outJson.fields.dateOfBirth, '1980-01-15');
    assert.strictEqual(outJson.fields.sexAtBirth, 'Male');
    assert.strictEqual(outJson.fields.civilStatus, 'Married');
    assert.strictEqual(outJson.fields.purok, 'Purok 3');
    assert.strictEqual(outJson.fields.sitio, 'Sitio Ilong');
    assert.strictEqual(outJson.fields.landmark, 'House 12, Malapit sa Plaza');
    assert.strictEqual(scanMod.normalizeSitio('Purok 1', 'Kamanggaan', ''), '', 'rejects sitio from another purok');
    assert.strictEqual(scanMod.normalizeSitio('Purok 5', 'Kamanggaan', ''), 'Sitio Kamanggaan');
  });
  await t('resident-register: captures Date of Birth, Sex-at-Birth, Civil Status, split name fields, and validates DOB', async () => {
    const p = await openPage('resident-register.html', ['js/resident-register.js'], { seed: {} });
    await wait(50);
    const set = (id, v) => { p.d.getElementById(id).value = v; };
    set('rFirstName', 'Nestor'); set('rMiddleName', 'Bulanhigan'); set('rLastName', 'Ignacio'); set('rSuffix', 'Sr.');
    p.d.getElementById('rFirstName').dispatchEvent(new p.w.Event('input'));
    set('rDob', '2099-05-05'); p.d.getElementById('rDob').dispatchEvent(new p.w.Event('change'));
    set('rSex', 'Male'); set('rCivilStatus', 'Married');
    p.d.getElementById('rPurokSelect').value = 'Purok 2';
    p.d.getElementById('rPurokSelect').dispatchEvent(new p.w.Event('change'));
    p.d.getElementById('rSitioSelect').value = 'Sitio Ilong';
    p.d.getElementById('rSitioSelect').dispatchEvent(new p.w.Event('change'));
    set('rA', 'Sitio Ilong, Purok 2, Barangay Sta. Fe, San Marcelino, Zambales'); set('rC', '09171234567'); fillMembers(p, 5);
    p.d.querySelector('.id-type-btn').click();
    p.d.getElementById('rBtn').click();
    assert.ok(/wastong petsa ng kapanganakan/.test(p.d.getElementById('rErr').textContent));
    set('rDob', '1962-05-18'); p.d.getElementById('rDob').dispatchEvent(new p.w.Event('change'));
    assert.ok(/Kasalukuyang Edad:/.test(p.d.getElementById('rAgePreview').textContent));
    p.d.getElementById('rBtn').click(); await wait(500);
    const saved = Object.values(p.fb.getAt('residents') || {})[0];
    assert.strictEqual(saved.firstName, 'Nestor'); assert.strictEqual(saved.middleName, 'Bulanhigan');
    assert.strictEqual(saved.lastName, 'Ignacio'); assert.strictEqual(saved.suffix, 'Sr.');
    assert.strictEqual(saved.dateOfBirth, '1962-05-18'); assert.strictEqual(saved.sexAtBirth, 'Male');
    assert.strictEqual(saved.civilStatus, 'Married');
  });
  await t('qr-display: layout utilizes whitespace with 2-column grid and prominent announcements', async () => {
    const html = fs.readFileSync(path.join(OUT, 'qr-display.html'), 'utf8');
    assert.ok(html.includes('portal-grid'), 'portal-grid layout exists');
    assert.ok(html.includes('portal-col-left'), 'left column exists');
    assert.ok(html.includes('portal-col-right'), 'right column exists');
    // Ensure announcements panel is defined in right column before distEventsPanel
    const annIdx = html.indexOf('id="annPanel"');
    const evtIdx = html.indexOf('id="distEventsPanel"');
    const claimIdx = html.indexOf('id="claimHistoryPanel"');
    const profileIdx = html.indexOf('id="qProfileCard"');
    assert.ok(annIdx !== -1 && evtIdx !== -1 && annIdx < evtIdx, 'announcements are prominent above events');
    assert.ok(claimIdx !== -1 && profileIdx !== -1 && claimIdx < profileIdx, 'profile card is below claim history');
    assert.ok(html.includes('id="annModal"'), 'announcement detail modal exists');
    assert.ok(html.includes('ann-scroll-wrap'), 'scrollable wrap for announcements exists');
  });
  await t('qr-display: announcements can be clicked to open modal with full message and picture', async () => {
    const seed = SEED();
    const token = 'c'.repeat(32);
    seed.portal = {
      [token]: {
        name: 'Maria Clara',
        address: 'Purok 1, Barangay Sta. Fe, San Marcelino, Zambales',
        purok: '1',
        contact: '09123456789',
        familySize: 3,
        vulnerabilityStatus: 'none',
        eligible: true,
        idType: 'PhilSys ID',
        idVerified: true
      }
    };
    seed.announcements = {
      ann_photo: {
        id: 'ann_photo',
        title: 'Bantay Bagyo Advisory',
        body: 'Mangyaring maghanda sa posibleng pagbaha sa Purok 1.',
        category: 'Notice',
        image: 'data:image/jpeg;base64,sampleAnnImageString',
        createdAt: Date.now()
      }
    };
    const fbx = makeFirebase({}); fbx.setData(seed);
    const html = fs.readFileSync(path.join(OUT, 'qr-display.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
    const d = new JSDOM(html, { url: 'https://relieftrack.test/qr-display.html', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = d.window; w.sessionStorage.setItem('portalToken', token);
    w.firebase = fbx.firebase; Object.defineProperty(w, 'crypto', { value: require('crypto').webcrypto, configurable: true }); w.TextEncoder = TextEncoder;
    w.QRCode = function (el, o) { el.setAttribute('data-qr', o.text); }; w.QRCode.CorrectLevel = { H: 1 };
    w.eval(fs.readFileSync(path.join(OUT, 'js/firebase.js'), 'utf8').replace(/^const /gm, 'var '));
    w.eval(fs.readFileSync(path.join(OUT, 'js/qr-display.js'), 'utf8'));
    await wait(400);

    const annItem = w.document.querySelector('.portal-ann-item');
    assert.ok(annItem, 'announcement item rendered');
    assert.ok(annItem.textContent.includes('Bantay Bagyo Advisory'));

    // Modal initially closed
    const modal = w.document.getElementById('annModal');
    assert.ok(!modal.classList.contains('open'));

    // Click announcement item
    annItem.click();
    assert.ok(modal.classList.contains('open'), 'modal opens on click');
    assert.strictEqual(w.document.getElementById('modalAnnTitle').textContent, 'Bantay Bagyo Advisory');
    assert.strictEqual(w.document.getElementById('modalAnnBody').textContent, 'Mangyaring maghanda sa posibleng pagbaha sa Purok 1.');
    assert.strictEqual(w.document.getElementById('modalAnnImg').src, 'data:image/jpeg;base64,sampleAnnImageString');

    // Close modal
    w.document.getElementById('annModalCloseBtn').click();
    assert.ok(!modal.classList.contains('open'), 'modal closes on close button');
  });
  const dayOff = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); };
  await t('dashboard: inventory shows Expiration Date with Expired / Expiring Soon / Good status, KPIs, filters; no Batch/Lot anywhere', async () => {
    const seed = SEED();
    seed.inventory = {
      inv_exp: { id: 'inv_exp', name: 'Old Noodles', category: 'food', totalQty: 100, remainingQty: 90, unit: 'pack', expirationDate: dayOff(-5), batchNo: 'LEGACY-LOT' },
      inv_soon: { id: 'inv_soon', name: 'Fresh Milk', category: 'food', totalQty: 100, remainingQty: 10, unit: 'carton', expirationDate: dayOff(12) },
      inv_good: { id: 'inv_good', name: 'Rice 50kg', category: 'food', totalQty: 100, remainingQty: 80, unit: 'sack', expirationDate: dayOff(400) },
      inv_none: { id: 'inv_none', name: 'Blankets', category: 'non-food', totalQty: 50, remainingQty: 50, unit: 'pc' }
    };
    const p = await openPage('dashboard.html', ['js/dashboard.js'], { seed: seed, signedIn: { uid: 'uid_admin' } }); await wait(300);
    const g = (id) => p.d.getElementById(id), tb = g('invTbody');
    assert.ok(g('invExpiry') && g('invExpiry').type === 'date', 'expiration date field on the add form'); assert.strictEqual(g('invBatch'), null);
    assert.ok(!/batch|\blot\b/i.test(g('sec-inventory').textContent), 'no Batch/Lot wording anywhere (legacy values are not displayed)'); assert.ok(!/LEGACY-LOT/.test(tb.textContent));
    assert.strictEqual(g('invTbody').closest('table').querySelectorAll('thead th').length, 9);
    const rowOf = (name) => [...tb.querySelectorAll('tr')].find((r) => r.textContent.includes(name));
    assert.ok(/Expired/.test(rowOf('Old Noodles').textContent) && rowOf('Old Noodles').classList.contains('row-expired') && /5d ago/.test(rowOf('Old Noodles').textContent));
    assert.ok(/Expiring Soon/.test(rowOf('Fresh Milk').textContent) && rowOf('Fresh Milk').classList.contains('row-expiring') && /12d left/.test(rowOf('Fresh Milk').textContent));
    assert.ok(/Good/.test(rowOf('Rice 50kg').textContent) && rowOf('Rice 50kg').querySelector('.exp-badge.good')); assert.ok(/No expiry date/.test(rowOf('Blankets').textContent));
    assert.ok(rowOf('Old Noodles').textContent.includes(dayOff(-5)), 'the expiration date itself is shown');
    assert.deepStrictEqual([g('statInvTotal').textContent, g('statInvLow').textContent, g('statInvExpiring').textContent, g('statInvExpired').textContent], ['4', '1', '1', '1']);
    const vis = () => [...tb.querySelectorAll('tr')].filter((r) => !r.classList.contains('es')).map((r) => r.children[1].textContent.trim()).sort();
    g('invFilterExpired').click(); assert.deepStrictEqual(vis(), ['Old Noodles']); g('invFilterExpiring').click(); assert.deepStrictEqual(vis(), ['Fresh Milk']);
    g('invFilterGood').click(); assert.deepStrictEqual(vis(), ['Rice 50kg']); g('invFilterLow').click(); assert.deepStrictEqual(vis(), ['Fresh Milk']); g('invFilterAll').click(); assert.strictEqual(vis().length, 4);
    // Stock validity visualization: donut chart, legend filter, FEFO bars, and inline table meters
    assert.ok(g('invValidityPanel') && g('invValidityDonut').querySelector('svg'), 'stock validity donut SVG renders');
    assert.strictEqual(g('invValidPctText').textContent, '75%', '3 of 4 seed items are non-expired');
    assert.strictEqual(g('invValiditySummaryBadge').textContent, '3 / 4 valid');
    assert.strictEqual(g('invValidityDonut').querySelectorAll('circle[data-tier]').length, 4, '4 active validity tiers in donut');
    const barNames = [...g('invValidityBars').querySelectorAll('.inv-life-name')].map((el) => el.textContent.trim());
    assert.deepStrictEqual(barNames, ['Old Noodles', 'Fresh Milk', 'Rice 50kg', 'Blankets'], 'FEFO urgency order: expired -> soon -> high -> non-perishable');
    assert.strictEqual(rowOf('Old Noodles').querySelector('.exp-meter-fill').style.width, '0%');
    assert.ok(parseInt(rowOf('Rice 50kg').querySelector('.exp-meter-fill').style.width, 10) >= 70, 'long shelf-life shows high validity meter');
    g('invValidityLegend').querySelector('[data-tier="soon"]').click();
    assert.deepStrictEqual(vis(), ['Fresh Milk'], 'clicking legend tier filters Current Stock Monitoring');
    g('invValidityLegend').querySelector('[data-tier="soon"]').click();
    assert.strictEqual(vis().length, 4, 'clicking active legend tier again resets to all');
    // add with expiry (and an invalid one is refused)
    g('invName').value = 'Noodles'; g('invQty').value = '30'; g('invExpiry').value = dayOff(200); g('invAddBtn').click(); await wait(300);
    const n = Object.values(p.fb.getAt('inventory')).find((x) => x.name === 'Noodles'); assert.ok(n && n.remainingQty === 30 && n.expirationDate === dayOff(200) && !('batchNo' in n)); assert.strictEqual(g('invExpiry').value, '');
    // edit details incl. expiry
    p.d.querySelector('[data-act="editInv"][data-id="inv_good"]').click(); assert.ok(g('invEditModal').classList.contains('open')); assert.strictEqual(g('invEditExpiry').value, dayOff(400)); assert.ok(/80 of 100/.test(g('invEditInfo').textContent) && /Good/.test(g('invEditInfo').textContent));
    g('invEditExpiry').value = dayOff(3); g('invEditName').value = 'Rice 25kg'; g('invEditSave').click(); await wait(400);
    assert.strictEqual(p.fb.getAt('inventory/inv_good/expirationDate'), dayOff(3)); assert.strictEqual(p.fb.getAt('inventory/inv_good/name'), 'Rice 25kg'); assert.strictEqual(p.fb.getAt('inventory/inv_good/remainingQty'), 80);
    p.d.querySelector('[data-act="editInv"][data-id="inv_good"]').click(); g('invEditExpiry').type = 'text'; g('invEditExpiry').value = '2026-02-31'; g('invEditSave').click();   // (a real date picker cannot produce this; guard anyway) await wait(200); assert.ok((p.w.__alerts || []).some((m) => /valid expiration date/.test(m))); assert.strictEqual(p.fb.getAt('inventory/inv_good/expirationDate'), dayOff(3));
    g('invEditCancel').click();
    // restock with a new expiry
    const answers = ['10', dayOff(500)]; p.w.prompt = () => answers.shift();
    p.d.querySelector('[data-act="restock"][data-id="inv_soon"]').click(); await wait(400);
    assert.strictEqual(p.fb.getAt('inventory/inv_soon/remainingQty'), 20); assert.strictEqual(p.fb.getAt('inventory/inv_soon/expirationDate'), dayOff(500)); assert.deepStrictEqual(p.errors, []);
    const q = await openPage('dashboard.html', ['js/dashboard.js'], { seed: p.fb.getData(), signedIn: { uid: 'uid_admin' } }); await wait(300);   // statuses recompute from the saved dates
    assert.deepStrictEqual([q.d.getElementById('statInvExpiring').textContent, q.d.getElementById('statInvExpired').textContent], ['1', '1']);
    assert.strictEqual(q.d.getElementById('invValidPctText').textContent, '80%', 'validity donut recomputes after adds/edits (4/5)');
    assert.strictEqual(q.d.getElementById('invValiditySummaryBadge').textContent, '4 / 5 valid');
    const qBarNames = [...q.d.getElementById('invValidityBars').querySelectorAll('.inv-life-name')].map((el) => el.textContent.trim());
    assert.deepStrictEqual(qBarNames, ['Old Noodles', 'Rice 25kg', 'Noodles', 'Fresh Milk', 'Blankets'], 'FEFO order sorts within same tier by soonest expiry');
  });
  await t('qr-display: displays target beneficiary group and personal eligibility status for distribution schedules', async () => {
    const seed = SEED();
    const token = 'd'.repeat(32);
    seed.portal = {
      [token]: {
        name: 'Lola Remedios',
        address: 'Purok 1, Barangay Sta. Fe, San Marcelino, Zambales',
        purok: 'Purok 1',
        contact: '09123456789',
        familySize: 2,
        vulnerabilityStatus: 'senior',
        eligible: true,
        idType: 'Senior ID',
        idVerified: true
      }
    };
    seed.events = {
      evt_senior: {
        id: 'evt_senior',
        title: 'Senior Citizen Cash & Food Subsidy',
        category: 'distribution',
        eventDate: '2026-12-01',
        eventTime: '09:00',
        location: 'Barangay Hall',
        targetGroup: 'senior,pwd',
        targetPurok: 'Purok 1,Purok 2',
        status: 'upcoming',
        items: { inv_1: { name: 'Rice', qty: 10, unit: 'kg' } }
      },
      evt_pwd: {
        id: 'evt_pwd',
        title: 'PWD Assistive Relief',
        category: 'distribution',
        eventDate: '2026-12-02',
        eventTime: '10:00',
        location: 'Covered Court',
        targetGroup: 'pwd',
        targetPurok: 'Purok 5',
        status: 'upcoming',
        items: { inv_2: { name: 'Hygiene Kit', qty: 1, unit: 'box' } }
      }
    };
    const fbx = makeFirebase({}); fbx.setData(seed);
    const html = fs.readFileSync(path.join(OUT, 'qr-display.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
    const d = new JSDOM(html, { url: 'https://relieftrack.test/qr-display.html', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = d.window; w.sessionStorage.setItem('portalToken', token);
    w.firebase = fbx.firebase; Object.defineProperty(w, 'crypto', { value: require('crypto').webcrypto, configurable: true }); w.TextEncoder = TextEncoder;
    w.QRCode = function (el, o) { el.setAttribute('data-qr', o.text); }; w.QRCode.CorrectLevel = { H: 1 };
    w.eval(fs.readFileSync(path.join(OUT, 'js/firebase.js'), 'utf8').replace(/^const /gm, 'var '));
    w.eval(fs.readFileSync(path.join(OUT, 'js/qr-display.js'), 'utf8'));
    await wait(400);

    const evList = w.document.getElementById('distEventsList');
    assert.ok(evList.textContent.includes('Senior Citizen Cash & Food Subsidy'));
    assert.ok(evList.textContent.includes('[✓ Kasama ang Inyong Sambahayan]'));

    // PWD event shows resident is not targeted
    assert.ok(evList.textContent.includes('PWD Assistive Relief'));
    assert.ok(evList.textContent.includes('Para sa PWD (May Kapansanan) Lamang'));
    assert.ok(evList.textContent.includes('hindi po kayo kabilang sa batch na ito'));
  });
  await t('index.js: announcements are escaped on the public page', async () => {
    const fbx = makeFirebase({}); fbx.setData({ announcements: SEED().announcements });
    const d = new JSDOM('<div id="greeting"></div><button id="residentBtn"></button><button id="staffBtn"></button><div id="pubAnnouncements" style="display:none"><div id="pubAnnList"></div></div>', { runScripts: 'outside-only', url: 'https://relieftrack.test/' });
    const w = d.window; w.firebase = fbx.firebase; Object.defineProperty(w, 'crypto', { value: require('crypto').webcrypto, configurable: true }); w.TextEncoder = TextEncoder;
    w.eval(fs.readFileSync(path.join(OUT, 'js/firebase.js'), 'utf8').replace(/^const /gm, 'var ')); w.eval(fs.readFileSync(path.join(OUT, 'js/index.js'), 'utf8'));
    await wait(300);
    assert.ok(w.document.getElementById('pubAnnList').innerHTML.includes('&lt;script&gt;')); assert.ok(!w.document.getElementById('pubAnnList').querySelector('script'));
  });

  // ───────────────────────── improvements round: APPROVE ALL, event targets, purok population, phone recovery on staff side ─────────────────────────
  const RID = (n) => 'res_17000000000' + String(n).padStart(2, '0') + '_abcde';
  const mkRes = (n, o) => Object.assign({ id: RID(n), name: 'Resident ' + n, address: n + ' St, Sta. Fe', contact: '09' + String(100000000 + n), purok: 'Purok 1', familySize: 2, vulnerabilityStatus: 'none', eligible: false, registeredAt: '2026-01-0' + n + 'T00:00:00Z' }, o || {});
  const adminPage = async (seed, extra) => {
    const p = await openPage('dashboard.html', ['js/dashboard.js'], Object.assign({ seed: seed, signedIn: { uid: 'uid_admin' } }, extra));
    const want = Object.keys(seed.residents || {}).length;                       // wait until the dashboard has actually rendered its data
    for (let i = 0; i < 60 && want && p.d.getElementById('purokTotal').textContent === '0'; i++) await wait(25);
    return p;
  };
  const baseSeed = (residents, extra) => Object.assign(SEED(), { residents: residents, eligibilityCriteria: { requireIdVerification: false, minFamilySize: 0 } }, extra || {});
  const resMap = (list) => list.reduce((m, r) => { m[r.id] = r; return m; }, {});

  await t('APPROVE ALL: renamed button, confirmation, success message; approves only pending; second click finds nothing; cancel does nothing', async () => {
    const seed = baseSeed(resMap([mkRes(1), mkRes(2), mkRes(3, { eligible: true, approvedBy: 'Ana' }), mkRes(4, { revoked: true }), mkRes(5, { idPhotoStatus: 'rejected' })]));
    const p = await adminPage(seed); await wait(300);
    const btn = p.d.getElementById('bulkApproveBtn'); assert.strictEqual(btn.textContent.trim(), 'APPROVE ALL'); assert.ok(!/Bulk/i.test(p.d.getElementById('sec-residents').textContent));
    const confirms = []; p.w.confirm = (m) => { confirms.push(m); return false; };
    btn.click(); await wait(300); assert.strictEqual(confirms.length, 1); assert.ok(/APPROVE ALL: approve 2 pending/.test(confirms[0]), confirms[0]);
    assert.strictEqual(p.fb.getAt('residents/' + RID(1) + '/eligible'), false, 'cancelled confirmation changes nothing');
    p.w.confirm = (m) => { confirms.push(m); return true; };
    btn.click(); for (let i = 0; i < 40 && p.fb.getAt('residents/' + RID(1) + '/eligible') !== true; i++) await wait(50); await wait(100);
    assert.strictEqual(p.fb.getAt('residents/' + RID(1) + '/eligible'), true); assert.strictEqual(p.fb.getAt('residents/' + RID(2) + '/eligible'), true);
    assert.strictEqual(p.fb.getAt('residents/' + RID(4) + '/eligible'), false); assert.strictEqual(p.fb.getAt('residents/' + RID(5) + '/eligible'), false);
    assert.strictEqual(p.fb.getAt('residents/' + RID(3) + '/approvedBy'), 'Ana', 'already-approved record untouched');
    assert.ok((p.w.__alerts || []).some((m) => /Success: 2 residents approved/.test(m)), JSON.stringify(p.w.__alerts));
    assert.ok(Object.values(p.fb.getAt('auditTrail') || {}).some((a) => a.action === 'BULK_APPROVE'));
    const n = (p.w.__alerts || []).length; btn.click(); await wait(500);
    assert.ok(/no pending residents|No residents were approved/i.test(p.w.__alerts[n]) && !/Success/.test(p.w.__alerts[n]), p.w.__alerts[n]);
    assert.strictEqual(p.fb.getAt('residents/' + RID(3) + '/approvedBy'), 'Ana');
    const q = await adminPage(p.fb.getData()); await wait(300);     // statistics after the change (live in production)
    assert.strictEqual(q.d.getElementById('statElig').textContent, '3'); assert.strictEqual(q.d.getElementById('statPend').textContent, '3', 'approved households now await distribution');
    assert.strictEqual(q.d.getElementById('pendingApprovalAlert').style.display, 'none', 'ID-rejected household does not trigger a false Residents Pending Approval banner'); assert.deepStrictEqual(p.errors, []);
  });
  await t('dashboard: cancelled or missing event shows 0 Pending Distribution, prefers upcoming over cancelled, and hides banner when none pending', async () => {
    const cancelledSeed = baseSeed(resMap([
      mkRes(1, { eligible: true, idVerified: true, approvedBy: 'Ana' }),
      mkRes(2, { eligible: true, idVerified: true, approvedBy: 'Ana' }),
      mkRes(3, { eligible: false, idPhotoStatus: 'rejected' })
    ]));
    cancelledSeed.events = {
      evt_cancel: { id: 'evt_cancel', title: 'Cancelled Aid', category: 'distribution', status: 'cancelled', eventDate: '2026-12-10', items: { inv_1: { name: 'Rice', unit: 'kg', qty: 1 } } }
    };
    const p = await adminPage(cancelledSeed); await wait(300);
    assert.strictEqual(p.d.getElementById('statPendLabel').textContent, 'Pending Distribution');
    assert.strictEqual(p.d.getElementById('statPend').textContent, '0', 'cancelled event does not display pending distributions');
    assert.strictEqual(p.d.getElementById('pendingApprovalAlert').style.display, 'none', 'rejected applicant does not trigger pending approval alert');
    assert.ok(/Distribution Cancelled/.test(p.d.getElementById('progressLabel').textContent));

    const multiEvtSeed = baseSeed(resMap([mkRes(1, { eligible: true, idVerified: true, approvedBy: 'Ana' })]));
    multiEvtSeed.events = {
      evt_cancel: { id: 'evt_cancel', title: 'Old Cancelled', category: 'distribution', status: 'cancelled', eventDate: '2026-12-20', items: { inv_1: { name: 'Rice', unit: 'kg', qty: 1 } } },
      evt_up: { id: 'evt_up', title: 'Next Aid', category: 'distribution', status: 'upcoming', eventDate: '2026-12-05', items: { inv_1: { name: 'Rice', unit: 'kg', qty: 1 } } }
    };
    const m = await adminPage(multiEvtSeed); await wait(300);
    assert.strictEqual(m.d.getElementById('dashEventSel').value, 'evt_up', 'upcoming event preferred over cancelled');
  });
  await t('APPROVE ALL respects "require ID verification" (unverified are skipped and reported)', async () => {
    const seed = baseSeed(resMap([mkRes(1, { idVerified: true }), mkRes(2)])); seed.eligibilityCriteria.requireIdVerification = true;
    const p = await adminPage(seed); await wait(300); p.d.getElementById('bulkApproveBtn').click(); await wait(600);
    assert.strictEqual(p.fb.getAt('residents/' + RID(1) + '/eligible'), true); assert.strictEqual(p.fb.getAt('residents/' + RID(2) + '/eligible'), false);
    assert.ok((p.w.__alerts || []).some((m) => /1 resident approved/.test(m) && /1 skipped/.test(m)), JSON.stringify(p.w.__alerts));
  });

  const wrapState = (p, wrapId) => { const boxes = [...p.d.querySelectorAll('#' + wrapId + ' input[type="checkbox"]')]; return { all: boxes.find((b) => b.value === 'all'), opts: boxes.filter((b) => b.value !== 'all') }; };
  const tick = (p, el, v) => { el.checked = v; el.dispatchEvent(new p.w.Event('change', { bubbles: true })); };
  await t('events: target options match the registration form (one shared list) and everything starts selected', async () => {
    const p = await adminPage(SEED()); await wait(200);
    const reg = [...new JSDOM(fs.readFileSync(path.join(OUT, 'resident-register.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '')).window.document.querySelectorAll('#rPurokSelect option')].map((o) => o.value).filter(Boolean);
    const { all, opts } = wrapState(p, 'evtTargetPuroksWrap');
    assert.deepStrictEqual(opts.map((o) => o.value), reg, 'event puroks == registration puroks'); assert.deepStrictEqual(opts.map((o) => o.value), Array.from(p.w.PUROK_OPTIONS));
    assert.ok(all.checked && opts.every((o) => o.checked)); assert.strictEqual(p.d.getElementById('evtTargetPurok').value, 'all'); assert.strictEqual(wrapState(p, 'evtTargetGroupsWrap').opts.length, 5);
  });
  await t('events: ticking All selects every purok/beneficiary option; unticking one clears All; re-ticking all sets All; hidden value follows', async () => {
    const p = await adminPage(SEED()); await wait(200);
    for (const [wrapId, hid, count] of [['evtTargetPuroksWrap', 'evtTargetPurok', 5], ['evtTargetGroupsWrap', 'evtTargetGroup', 5]]) {
      let w = wrapState(p, wrapId); assert.strictEqual(w.opts.length, count);
      tick(p, w.all, false); assert.ok(w.opts.every((o) => !o.checked), 'unticking All clears the options'); assert.strictEqual(p.d.getElementById(hid).value, '');
      tick(p, w.all, true); assert.ok(w.opts.every((o) => o.checked), 'ticking All selects every option'); assert.strictEqual(p.d.getElementById(hid).value, 'all');
      tick(p, w.opts[1], false); assert.strictEqual(w.all.checked, false, 'unticking one option unticks All');
      assert.strictEqual(p.d.getElementById(hid).value, w.opts.filter((o) => o.checked).map((o) => o.value).join(','));
      assert.ok(w.opts[0].checked && w.opts[2].checked, 'the other options stay ticked');
      tick(p, w.opts[1], true); assert.strictEqual(w.all.checked, true, 'ticking the last missing option ticks All'); assert.strictEqual(p.d.getElementById(hid).value, 'all');
      tick(p, w.all, false); w.opts.forEach((o) => tick(p, o, true)); assert.strictEqual(w.all.checked, true, 'ticking every option by hand ticks All');
    }
  });
  await t('events: creating an event saves the exact selection; "All" saves as all; empty selection is refused', async () => {
    const p = await adminPage(SEED()); await wait(200);
    const set = (id, v) => { p.d.getElementById(id).value = v; };
    set('evtTitle', 'Health Mission'); set('evtCat', 'meeting'); set('evtDate', '2026-12-10');
    const pw = wrapState(p, 'evtTargetPuroksWrap'), gw = wrapState(p, 'evtTargetGroupsWrap');
    tick(p, pw.all, false); tick(p, pw.opts[0], true); tick(p, pw.opts[2], true); tick(p, gw.opts[0], false);   // Purok 1 + Purok 3; all groups but one
    p.d.getElementById('evtAddBtn').click(); await wait(400);
    let ev = Object.values(p.fb.getAt('events')).find((e) => e.title === 'Health Mission'); assert.ok(ev);
    assert.strictEqual(ev.targetPurok, 'Purok 1,Purok 3'); assert.strictEqual(ev.targetGroup, gw.opts.slice(1).map((o) => o.value).join(','));
    assert.ok(pw.all.checked && pw.opts.every((o) => o.checked), 'form resets to All selected');
    set('evtTitle', 'Everyone'); set('evtCat', 'meeting'); set('evtDate', '2026-12-11'); p.d.getElementById('evtAddBtn').click(); await wait(400);
    ev = Object.values(p.fb.getAt('events')).find((e) => e.title === 'Everyone'); assert.strictEqual(ev.targetPurok, 'all'); assert.strictEqual(ev.targetGroup, 'all');
    set('evtTitle', 'Nobody'); tick(p, pw.all, false); const before = Object.keys(p.fb.getAt('events')).length; p.d.getElementById('evtAddBtn').click(); await wait(300);
    assert.strictEqual(Object.keys(p.fb.getAt('events')).length, before); assert.ok((p.w.__alerts || []).some((m) => /at least one target/.test(m)));
  });
  await t('events: editing an existing event shows its saved targets, saves changes, and "All" round-trips', async () => {
    const seed = SEED(); seed.events.evt_1.targetPurok = 'Purok 1,Purok 3'; seed.events.evt_1.targetGroup = 'senior'; seed.events.evt_2 = { id: 'evt_2', title: 'For All', category: 'meeting', status: 'upcoming', eventDate: '2026-12-01', location: 'Hall', targetGroup: 'all', targetPurok: 'all' };
    const p = await adminPage(seed); await wait(300);
    p.d.querySelector('[data-act="editEvt"][data-id="evt_1"]').click(); assert.ok(p.d.getElementById('evtEditModal').classList.contains('open'));
    let pw = wrapState(p, 'evtEditTargetPuroksWrap'), gw = wrapState(p, 'evtEditTargetGroupsWrap');
    assert.deepStrictEqual(pw.opts.filter((o) => o.checked).map((o) => o.value), ['Purok 1', 'Purok 3']); assert.strictEqual(pw.all.checked, false);
    assert.deepStrictEqual(gw.opts.filter((o) => o.checked).map((o) => o.value), ['senior']); assert.strictEqual(p.d.getElementById('evtEditTargetPurok').value, 'Purok 1,Purok 3');
    tick(p, pw.opts[1], true); p.d.getElementById('evtEditSave').click(); await wait(400);
    assert.strictEqual(p.fb.getAt('events/evt_1/targetPurok'), 'Purok 1,Purok 2,Purok 3'); assert.strictEqual(p.fb.getAt('events/evt_1/targetGroup'), 'senior'); assert.ok(!p.d.getElementById('evtEditModal').classList.contains('open'));
    p.d.querySelector('[data-act="editEvt"][data-id="evt_1"]').click(); pw = wrapState(p, 'evtEditTargetPuroksWrap'); tick(p, pw.all, true); p.d.getElementById('evtEditSave').click(); await wait(400);
    assert.strictEqual(p.fb.getAt('events/evt_1/targetPurok'), 'all');
    const q = await adminPage(p.fb.getData()); await wait(300);   // reload: saved values are shown again
    q.d.querySelector('[data-act="editEvt"][data-id="evt_1"]').click(); pw = wrapState(q, 'evtEditTargetPuroksWrap'); assert.ok(pw.all.checked && pw.opts.every((o) => o.checked));
    assert.deepStrictEqual(wrapState(q, 'evtEditTargetGroupsWrap').opts.filter((o) => o.checked).map((o) => o.value), ['senior']);
    q.d.querySelector('[data-act="editEvt"][data-id="evt_2"]').click(); assert.ok(wrapState(q, 'evtEditTargetPuroksWrap').all.checked && wrapState(q, 'evtEditTargetGroupsWrap').all.checked, 'an "all" event opens with everything ticked');
    q.d.getElementById('evtEditSave').click(); await wait(300); assert.ok((q.w.__alerts || []).some((m) => /No changes/.test(m))); assert.deepStrictEqual(q.errors, []);
  });
  await t('events: a distribution is only claimable by residents inside the saved purok target (edit changes who matches)', async () => {
    const seed = baseSeed(resMap([mkRes(1, { eligible: true, purok: 'Purok 2' })])); seed.events.evt_1.targetPurok = 'Purok 1'; seed.inventory.inv_1.remainingQty = 50;
    const p = await adminPage(seed); await wait(200);
    const bad = await p.w.claimRelief('evt_1', RID(1)); assert.strictEqual(bad.status, 'wrongpurok');
    await p.w.updateEvent('evt_1', { title: 'Relief', eventDate: '2026-10-29', location: 'Hall', targetGroup: 'all', targetPurok: ['Purok 2'] });
    const good = await p.w.claimRelief('evt_1', RID(1)); assert.strictEqual(good.status, 'ok');
  });

  await t('dashboard: "Resident Population by Purok" shows Purok 1-5 only, live counts, members, share, a "no valid purok" row with a prompt to fix it, and the total', async () => {
    const list = [mkRes(1, { purok: 'Purok 1', familySize: 4 }), mkRes(2, { purok: 'Purok 1', familySize: 2 }), mkRes(3, { purok: 'Sitio Pasbul', familySize: 3 }), mkRes(4, { purok: '', address: 'Blk 1, Purok 5, Sta. Fe', familySize: 1 }), mkRes(5, { purok: '', address: 'unknown place', familySize: 2 })];
    const p = await adminPage(baseSeed(resMap(list))); await wait(300);
    assert.ok(/Resident Population by Purok/.test(p.d.getElementById('purokPanel').textContent));
    const rows = {}; [...p.d.querySelectorAll('#purokTbody tr')].forEach((tr) => { const c = [...tr.children].map((x) => x.textContent.trim()); rows[c[0]] = c; });
    assert.deepStrictEqual(Object.keys(rows), ['Purok 1', 'Purok 2', 'Purok 3', 'Purok 4', 'Purok 5', 'No valid purok'], 'exactly Purok 1-5 plus the fix-me row');
    assert.strictEqual(rows['Purok 1'][1], '2'); assert.strictEqual(rows['Purok 1'][2], '6'); assert.strictEqual(rows['Purok 5'][1], '1'); assert.strictEqual(rows['Purok 2'][1], '0'); assert.strictEqual(rows['No valid purok'][1], '2'); assert.ok(/40%/.test(rows['Purok 1'][3]));
    assert.strictEqual(p.d.getElementById('purokTotal').textContent, '5'); assert.strictEqual(p.d.getElementById('purokMembers').textContent, '12'); assert.strictEqual(p.d.getElementById('purokTotalBadge').textContent, '5 residents');
    assert.strictEqual(p.d.getElementById('statTotal').textContent, '5', 'total equals the dashboard household total');
    const nt = p.d.getElementById('purokNotice'); assert.ok(!nt.hidden && /2 households have no valid purok/.test(nt.textContent) && /Purok 1–5/.test(nt.textContent));
    p.d.getElementById('purokFixBtn').click(); assert.strictEqual(p.d.getElementById('resPurokFilter').value, 'none'); assert.ok(p.d.getElementById('sec-residents').classList.contains('active') || p.d.getElementById('sec-residents').style.display !== 'none');
    assert.deepStrictEqual([...p.d.querySelectorAll('#resTbody tr')].filter((r) => !r.classList.contains('es')).length, 2, 'the filter lists exactly the two households to fix');
    assert.ok(!/\b(25|30|18|22|15|20)\b Residents/.test(p.d.getElementById('purokPanel').textContent), 'no hard-coded sample numbers');
    const e = await adminPage(baseSeed({})); await wait(200); assert.ok(/No residents registered yet/.test(e.d.getElementById('purokTbody').textContent)); assert.strictEqual(e.d.getElementById('purokTotal').textContent, '0'); assert.ok(e.d.getElementById('purokNotice').hidden);
    assert.deepStrictEqual(p.errors, []);
  });
  await t('beneficiaries purok filter offers only Purok 1-5 (+ "no valid purok") and filters correctly', async () => {
    const list = [mkRes(1, { purok: 'Purok 1' }), mkRes(2, { purok: 'Purok 2' }), mkRes(3, { purok: 'Purok 2' }), mkRes(4, { purok: 'Sitio Old' })];
    const p = await adminPage(baseSeed(resMap(list))); await wait(300); p.d.querySelector('.nl[data-section="residents"]').click();
    const f = p.d.getElementById('resPurokFilter'); assert.deepStrictEqual([...f.options].map((o) => o.value), ['all', 'Purok 1', 'Purok 2', 'Purok 3', 'Purok 4', 'Purok 5', 'none']);
    const names = () => [...p.d.querySelectorAll('#resTbody tr')].filter((r) => !r.classList.contains('es')).map((r) => r.textContent).join('|');
    f.value = 'Purok 2'; f.dispatchEvent(new p.w.Event('change')); assert.ok(/Resident 2/.test(names()) && /Resident 3/.test(names()) && !/Resident 1/.test(names()));
    f.value = 'none'; f.dispatchEvent(new p.w.Event('change')); assert.ok(/Resident 4/.test(names()) && !/Resident 1/.test(names())); f.value = 'all'; f.dispatchEvent(new p.w.Event('change')); assert.ok(/Resident 1/.test(names()) && /Resident 4/.test(names()));
  });
  await t('no placeholder street names or outdated purok options remain; Purok-to-Sitio mapping matches Sta. Fe', async () => {
    for (const f of ['index.html', 'resident-register.html', 'qr-display.html', 'dashboard.html']) { const h = fs.readFileSync(path.join(OUT, f), 'utf8'); assert.ok(!/Main Street|Main Road|Rizal St|Riverside Road|Central Avenue|Maharlika Street|Acacia Street|Purok 6|Purok 7|rStreetSelect/i.test(h), f); }
    for (const f of ['js/firebase.js', 'js/dashboard.js', 'js/resident-register.js', 'js/qr-display.js']) assert.ok(!/Main Street|Main Road|Rizal St|Riverside Road|STREETS_BY_PUROK|Purok 6/.test(fs.readFileSync(path.join(OUT, f), 'utf8')), f);
    const reg = new JSDOM(fs.readFileSync(path.join(OUT, 'resident-register.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '')).window.document;
    assert.deepStrictEqual([...reg.querySelectorAll('#rPurokSelect option')].map((o) => o.value), ['', 'Purok 1', 'Purok 2', 'Purok 3', 'Purok 4', 'Purok 5']);
    assert.strictEqual(reg.querySelector('#rPurokSelect option').textContent, '-- Pumili ng Purok (1-5) --');
    assert.strictEqual(reg.querySelector('#rSitioSelect option').textContent, '-- Pumili ng Sitio --');
    assert.ok(reg.getElementById('rStreet'), 'preserves separate rStreet input');
    const dash = new JSDOM(fs.readFileSync(path.join(OUT, 'dashboard.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '')).window.document;
    for (const w of ['evtTargetPuroksWrap', 'evtEditTargetPuroksWrap']) assert.deepStrictEqual([...dash.querySelectorAll('#' + w + ' input')].map((i) => i.value), ['all', 'Purok 1', 'Purok 2', 'Purok 3', 'Purok 4', 'Purok 5'], w);

    // Registration form dynamically updates #rSitioSelect across all 5 Puroks and clears Sitio on every Purok change
    const pReg = await openPage('resident-register.html', ['js/resident-register.js'], { seed: {} });
    await wait(50);
    const pSel = pReg.d.getElementById('rPurokSelect'), sSel = pReg.d.getElementById('rSitioSelect');
    pSel.value = 'Purok 1'; pSel.dispatchEvent(new pReg.w.Event('change'));
    assert.deepStrictEqual([...sSel.options].map((o) => o.value), ['', 'Sitio Oit']);
    pSel.value = 'Purok 5'; pSel.dispatchEvent(new pReg.w.Event('change'));
    assert.deepStrictEqual([...sSel.options].map((o) => o.value), ['', 'Sitio Kamanggaan', 'Sitio Baliwet', 'Sitio Bagang', 'Sitio Kakilingan', 'Sitio Unwas', 'Sitio Payudpod', 'Sitio Schoolsite']);
    sSel.value = 'Sitio Bagang'; sSel.dispatchEvent(new pReg.w.Event('change'));
    assert.ok(pReg.d.getElementById('rA').value.includes('Sitio Bagang') && !pReg.d.getElementById('rA').value.includes('Sitio Sitio'), 'no double Sitio prefix');
    // Switching back to Purok 2 clears Sitio Bagang because it does not belong to Purok 2
    pSel.value = 'Purok 2'; pSel.dispatchEvent(new pReg.w.Event('change'));
    assert.strictEqual(sSel.value, '');
    assert.deepStrictEqual([...sSel.options].map((o) => o.value), ['', 'Sitio Ilong']);
    // Switching Purok 2 -> Purok 3 -> Purok 4 clears previously selected Sitio even when both map to Sitio Ilong
    sSel.value = 'Sitio Ilong'; sSel.dispatchEvent(new pReg.w.Event('change'));
    pSel.value = 'Purok 3'; pSel.dispatchEvent(new pReg.w.Event('change'));
    assert.strictEqual(sSel.value, '', 'clears Sitio when switching from Purok 2 to Purok 3');
    assert.deepStrictEqual([...sSel.options].map((o) => o.value), ['', 'Sitio Ilong']);
    sSel.value = 'Sitio Ilong'; sSel.dispatchEvent(new pReg.w.Event('change'));
    pSel.value = 'Purok 4'; pSel.dispatchEvent(new pReg.w.Event('change'));
    assert.strictEqual(sSel.value, '', 'clears Sitio when switching from Purok 3 to Purok 4');
    assert.deepStrictEqual([...sSel.options].map((o) => o.value), ['', 'Sitio Ilong']);

    // Submitting without selecting a Sitio fails client-side validation and writes nothing
    pReg.d.getElementById('rFirstName').value = 'Juan';
    pReg.d.getElementById('rLastName').value = 'Dela Cruz';
    pReg.d.getElementById('rFirstName').dispatchEvent(new pReg.w.Event('input'));
    pReg.d.getElementById('rDob').value = '1990-01-01';
    pReg.d.getElementById('rSex').value = 'Male';
    pReg.d.getElementById('rCivilStatus').value = 'Single';
    pReg.d.getElementById('rC').value = '09171234567';
    pReg.d.querySelector('.id-type-btn').click();
    pReg.d.getElementById('rBtn').click();
    assert.ok(/wastong Sitio/.test(pReg.d.getElementById('rErr').textContent), pReg.d.getElementById('rErr').textContent);
    assert.strictEqual(pReg.fb.getAt('residents'), null);
  });
  await t('purok counts follow changes: staff changes a household\'s purok, a new resident registers, one is deleted', async () => {
    const seed = baseSeed(resMap([mkRes(1, { purok: 'Purok 1', sitio: 'Sitio Oit', qrToken: 'a'.repeat(32) }), mkRes(2, { purok: 'Purok 1', sitio: 'Sitio Oit' })])); seed.portal = { ['a'.repeat(32)]: { name: 'Resident 1', purok: 'Purok 1', sitio: 'Sitio Oit' } };
    const p = await adminPage(seed); await wait(300);
    const countOf = (page, name) => { const tr = [...page.d.querySelectorAll('#purokTbody tr')].find((x) => x.children[0].textContent.trim() === name); return tr ? tr.children[1].textContent.trim() : null; };
    assert.strictEqual(countOf(p, 'Purok 1'), '2'); p.d.querySelector('.nl[data-section="residents"]').click();
    p.d.querySelector('[data-act="purok"][data-id="' + RID(1) + '"]').click(); assert.ok(p.d.getElementById('purokModal').classList.contains('open'));
    assert.deepStrictEqual([...p.d.querySelectorAll('#purokSelect option')].map((o) => o.value), Array.from(p.w.PUROK_OPTIONS));
    p.d.getElementById('purokSelect').value = 'Purok 4';
    p.d.getElementById('purokSelect').dispatchEvent(new p.w.Event('change'));
    p.d.getElementById('sitioSelect').value = 'Sitio Ilong';
    p.d.getElementById('purokSave').click(); await wait(400);
    assert.strictEqual(p.fb.getAt('residents/' + RID(1) + '/purok'), 'Purok 4');
    assert.strictEqual(p.fb.getAt('residents/' + RID(1) + '/sitio'), 'Sitio Ilong');
    assert.strictEqual(p.fb.getAt('portal/' + 'a'.repeat(32) + '/purok'), 'Purok 4');
    let q = await adminPage(p.fb.getData()); await wait(300); assert.strictEqual(countOf(q, 'Purok 1'), '1'); assert.strictEqual(countOf(q, 'Purok 4'), '1');
    await q.w.registerResident({ name: 'Newcomer', address: 'Sitio Ilong, Purok 4', contact: '09111111111', purok: 'Purok 4', sitio: 'Sitio Ilong', familySize: 3, vulnerabilityStatus: 'none', idType: 'PhilSys ID' });
    q = await adminPage(q.fb.getData()); await wait(300); assert.strictEqual(countOf(q, 'Purok 4'), '2'); assert.strictEqual(q.d.getElementById('purokTotal').textContent, '3');
    await q.w.deleteResident(RID(2)); q = await adminPage(q.fb.getData()); await wait(300); assert.strictEqual(countOf(q, 'Purok 1'), '0'); assert.strictEqual(q.d.getElementById('purokTotal').textContent, '2');
  });
  await t('staff (non-admin) can see the population but cannot change a purok', async () => {
    const p = await openPage('dashboard.html', ['js/dashboard.js'], { seed: baseSeed(resMap([mkRes(1)])), signedIn: { uid: 'uid_staff' } }); await wait(300);
    assert.strictEqual(p.d.getElementById('purokTotal').textContent, '1'); p.d.querySelector('.nl[data-section="residents"]'); assert.strictEqual(p.d.querySelector('[data-act="purok"]'), null);
  });
  await t('admin dashboard load migrates existing households to phone recovery (staff load does not); resident can then recover by phone', async () => {
    const tok = 'a'.repeat(32), seed = baseSeed(resMap([mkRes(1, { name: 'Juan Dela Cruz', contact: '09123456789', qrToken: tok, lookupKey: 'e'.repeat(64) })])); seed.portal = { [tok]: { name: 'Juan Dela Cruz' } }; seed.lookup = { ['e'.repeat(64)]: tok };
    const st = await openPage('dashboard.html', ['js/dashboard.js'], { seed: JSON.parse(JSON.stringify(seed)), signedIn: { uid: 'uid_staff' } }); await wait(300);
    assert.strictEqual(Object.keys(st.fb.getAt('lookup')).length, 1, 'staff load changes nothing');
    const p = await adminPage(seed); await wait(500);
    const lk = Object.keys(p.fb.getAt('lookup')); assert.strictEqual(lk.length, 1); assert.notStrictEqual(lk[0], 'e'.repeat(64)); assert.strictEqual(p.fb.getAt('lookup/' + lk[0]), tok);
    const f = await p.w.findPortalByPhone('juan dela cruz', '0912 345 6789'); assert.strictEqual(f && f.token, tok);
  });
  await t('staff "Reissue QR": no recovery code is shown; the message explains name + mobile recovery', async () => {
    const tok = 'a'.repeat(32), seed = baseSeed(resMap([mkRes(1, { qrToken: tok })])); seed.portal = { [tok]: { name: 'Resident 1' } };
    const p = await adminPage(seed); await wait(300); p.d.querySelector('.nl[data-section="residents"]').click();
    p.d.querySelector('[data-act="portal"][data-id="' + RID(1) + '"]').click(); await wait(500);
    const m = p.d.getElementById('portalModal'); assert.ok(m.classList.contains('open')); assert.ok(/mobile number/.test(p.d.getElementById('portalModalMsg').textContent));
    assert.ok(!p.d.getElementById('portalModalCode') && !p.d.getElementById('portalCopyBtn') && !/recovery/i.test(m.textContent), 'no recovery code UI');
    const newTok = p.fb.getAt('residents/' + RID(1) + '/qrToken'); assert.notStrictEqual(newTok, tok); assert.strictEqual(p.fb.getAt('portal/' + tok), null);
  });
  await t('no recovery-code wording remains anywhere in the user-facing pages', async () => {
    for (const f of ['index.html', 'resident-register.html', 'qr-display.html', 'dashboard.html']) assert.ok(!/recovery code/i.test(fs.readFileSync(path.join(OUT, f), 'utf8')), f);
  });


  // ───────────────────────── AI Insights ─────────────────────────
  const { createAiCore } = require('../functions/ai-core');
  const AI_SCRIPTS = ['js/report-stats.js', 'js/report-pdf.js', 'js/dashboard.js', 'js/ai-insights.js'];
  const aiSeed = () => {
    const seed = baseSeed(resMap([mkRes(1, { name: 'ZZNAME One', purok: 'Purok 1', familySize: 4, eligible: true, idVerified: true, vulnerabilityStatus: 'senior' }), mkRes(2, { name: 'ZZNAME Two', purok: 'Purok 2', familySize: 2, eligible: true }), mkRes(3, { name: 'ZZNAME Three', purok: 'Purok 2', familySize: 3 }), mkRes(4, { name: 'ZZNAME Four', purok: 'Purok 3', familySize: 1, eligible: true, vulnerabilityStatus: 'pwd' })]));
    seed.inventory = { inv_a: { id: 'inv_a', name: 'Rice', category: 'food', totalQty: 100, remainingQty: 10, unit: 'pack', expirationDate: dayOff(-3) }, inv_b: { id: 'inv_b', name: 'Milk', category: 'food', totalQty: 50, remainingQty: 40, unit: 'pack', expirationDate: dayOff(9) }, inv_c: { id: 'inv_c', name: 'Water', category: 'food', totalQty: 60, remainingQty: 60, unit: 'bottle', expirationDate: dayOff(300) } };
    seed.events = { evt_1: { id: 'evt_1', title: 'Relief Day', category: 'distribution', status: 'completed', eventDate: dayOff(-4), targetGroup: 'all', targetPurok: 'all', items: { inv_a: { name: 'Rice', unit: 'pack', qty: 1 } } } };
    seed.claims = { evt_1: { [RID(1)]: { residentId: RID(1), name: 'ZZNAME One', at: Date.now() - 3 * 86400000 }, [RID(2)]: { residentId: RID(2), name: 'ZZNAME Two', at: Date.now() - 3 * 86400000 } } };
    seed.scanLogs = { s1: { result: 'success' }, s2: { result: 'success' }, s3: { result: 'duplicate' } }; seed.stockMovements = { m1: { type: 'out', itemName: 'Rice', qty: 90 } };
    return seed;
  };
  const insightsPage = async (seed, o) => { o = o || {}; const p = await openPage('dashboard.html', AI_SCRIPTS, { seed: seed, signedIn: { uid: o.uid || 'uid_admin' } });
    for (let i = 0; i < 60 && Object.keys(seed.residents || {}).length && p.d.getElementById('purokTotal').textContent === '0'; i++) await wait(25);
    if (o.model) { const calls = []; const core = createAiCore({ db: p.fb.firebase.database(), config: { apiKey: 'K', model: 'test-model', hourlyLimit: o.limit || 10 }, fetch: async (u, init) => { calls.push(init); if (o.model === 'fail') return { ok: false, status: 500, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(o.model) }] }, finishReason: 'STOP' }] }) }; } });
      p.w.firebase.functions = () => ({ httpsCallable: () => async (data) => { try { return { data: await core.generateAiReport({ auth: { uid: o.uid || 'uid_admin' } }, JSON.parse(JSON.stringify(data))) }; } catch (e) { const er = new Error(e.message); er.code = 'functions/' + e.code; throw er; } } }); p.calls = calls; }
    return p; };
  const reportText = (p) => p.d.getElementById('aiReportView').textContent;

  await t('AI Insights is an admin feature: shown to admins, hidden from plain staff', async () => {
    const a = await insightsPage(aiSeed()); assert.notStrictEqual(a.d.querySelector('.nl[data-section="insights"]').style.display, 'none');
    const st = await insightsPage(aiSeed(), { uid: 'uid_staff' }); assert.strictEqual(st.d.querySelector('.nl[data-section="insights"]').style.display, 'none');
  });
  await t('AI Insights page: live snapshot of real data (households, inventory, claims, per-purok bars, automatic checks)', async () => {
    const p = await insightsPage(aiSeed()); p.d.querySelector('.nl[data-section="insights"]').click(); await wait(300);
    const cards = [...p.d.querySelectorAll('#aiSnapshot .ai-card')].map((c) => c.textContent); assert.strictEqual(cards.length, 4);
    assert.ok(/4Registered households/.test(cards[0]) && /10 members/.test(cards[0])); assert.ok(/3Items in inventory/.test(cards[1]) && /1 expired · 1 expiring soon/.test(cards[1])); assert.ok(/2Claims recorded/.test(cards[2]));
    const bars = [...p.d.querySelectorAll('#aiPurokBars .rp-bar')].map((b) => b.textContent); assert.strictEqual(bars.length, 5); assert.ok(/Purok 1/.test(bars[0]) && /1 household$/.test(bars[0])); assert.ok(/Purok 2.*2 households/.test(bars[1]) && /Purok 5.*0 households/.test(bars[4]));
    const checks = p.d.getElementById('aiChecks').textContent; assert.ok(/past their expiration date/.test(checks) && /Rice/.test(checks)); assert.ok(/not connected/.test(p.d.getElementById('aiGateway').textContent)); assert.deepStrictEqual(p.errors, []);
  });
  await t('Generate AI Report (AI service not connected): verified statistics + automatic checks, date/time, honest AI notice, no personal data, audit entry', async () => {
    const p = await insightsPage(aiSeed()); p.d.querySelector('.nl[data-section="insights"]').click(); await wait(200);
    assert.strictEqual(p.d.getElementById('aiGenBtn').textContent, 'Generate AI Report'); assert.deepStrictEqual([...p.d.querySelectorAll('#aiType option')].map((o) => o.value), ['beneficiary', 'inventory', 'distribution', 'purok', 'overall']);
    assert.ok(p.d.getElementById('aiReportWrap').hidden);
    await p.w.AiInsights.generate('overall'); const txt = reportText(p);
    assert.ok(!p.d.getElementById('aiReportWrap').hidden); assert.ok(/Overall System Performance Report/.test(txt)); assert.ok(/Generated: .*\d{4}.*Philippine time/.test(txt), 'report date and time');
    assert.deepStrictEqual([...p.d.querySelectorAll('#aiReportView .rp-h')].map((h) => h.textContent), ['1. Database statistics (verified)', '2. Automatic checks (rule-based, not AI)', '3. AI observations and recommendations']);
    assert.ok(/Registered households\s*4/.test(txt) && /Total household members \(declared family size\)\s*10/.test(txt) && /Awaiting approval\s*1/.test(txt));
    assert.ok(/Purok 1.*Purok 2.*Purok 3.*Purok 4.*Purok 5/s.test(txt) && !/Purok 6|Sitio/.test(txt)); assert.ok(/Expired items/.test(txt) && /Rice/.test(txt) && /Items expiring soon/.test(txt) && /Milk/.test(txt));
    assert.ok(/Claims per day/.test(txt) && /Trend: Fewer than 5 claims/.test(txt), 'a trend is not invented from too little data'); assert.ok(/AI analysis is not available because the AI service is not connected/.test(txt));
    assert.ok(!/ZZNAME|09\d{9}|St, Sta\. Fe/.test(txt), 'no personal information in the report');
    await wait(150); assert.ok(Object.values(p.fb.getAt('auditTrail') || {}).some((a) => a.action === 'GENERATE_REPORT' && a.entityId === 'overall' && a.entityType === 'report'), 'report generation is recorded in the activity log'); assert.ok(/Report generated/.test(p.d.getElementById('aiStatus').textContent)); assert.deepStrictEqual(p.errors, []);
  });
  await t('all five report types generate and show only their own statistics', async () => {
    const p = await insightsPage(aiSeed()); const heads = {};
    for (const [type, title, has, hasnt] of [['beneficiary', 'Beneficiary Summary Report', /Registered households/, /Stock overview/], ['inventory', 'Inventory Status Report', /Stock overview/, /Registered households/], ['distribution', 'Relief Distribution Report', /Distribution overview/, /Stock overview/], ['purok', 'Purok Distribution Report', /Households per purok/, /Distribution overview/], ['overall', 'Overall System Performance Report', /Stock overview[\s\S]*Distribution overview|Registered households/, /zzzz/]]) {
      await p.w.AiInsights.generate(type); const txt = reportText(p); assert.ok(txt.includes(title), type); assert.ok(has.test(txt), type + ' content'); assert.ok(!hasnt.test(txt), type + ' excludes other sections');
    }
  });
  await t('with the AI service connected: AI observations appear, clearly labelled and separate; unverifiable statements are removed and counted; the database is not changed', async () => {
    const model = { observations: [{ text: '4 households are registered.', basis: ['beneficiaries.households'] }, { text: '9,999 households were reached.' }], trends: [], warnings: [{ text: '1 item(s) are past their expiration date.' }], recommendations: [{ text: 'Remove expired items before the next distribution.' }], areasNeedingAssistance: [{ text: 'Purok 4 and Purok 5 have no registered households.' }], insufficientData: [{ text: 'Trend analysis needs more claims.' }] };
    const seed = aiSeed(), p = await insightsPage(seed, { model: model }); const before = JSON.stringify(Object.assign({}, p.fb.getData(), { aiRateLimits: undefined, auditTrail: undefined }));
    await p.w.AiInsights.generate('overall'); const txt = reportText(p), ai = p.d.querySelector('#aiReportView .rp-ai').textContent;
    assert.ok(/AI-generated \(test-model\)/.test(ai) && /suggestions for barangay officials/.test(ai)); assert.ok(/4 households are registered\./.test(ai) && /Remove expired items/.test(ai) && /Purok 4 and Purok 5/.test(ai) && /Trend analysis needs more claims/.test(ai));
    assert.ok(!/9,999/.test(txt), 'invented figure never reaches the report'); assert.ok(/1 AI statement\(s\) were removed/.test(ai));
    assert.ok(!/9,999|AI statement/.test(p.d.querySelector('#aiReportView .rp-sec').textContent), 'statistics section is unaffected'); assert.ok(/Data source: Read directly from the database by the server; AI narrative: yes/.test(txt));
    assert.strictEqual(p.calls.length, 1); assert.ok(!/ZZNAME|09\d{9}/.test(p.calls[0].body), 'the model never receives personal data'); assert.ok(/gateway|connected/i.test(p.d.getElementById('aiGateway').textContent) && !/not connected/.test(p.d.getElementById('aiGateway').textContent));
    assert.strictEqual(JSON.stringify(Object.assign({}, p.fb.getData(), { aiRateLimits: undefined, auditTrail: undefined })), before, 'generating a report changes no records');
  });
  await t('AI failures never block the report: statistics are shown and the AI section explains why (provider error, rate limit)', async () => {
    const p = await insightsPage(aiSeed(), { model: 'fail' }); await p.w.AiInsights.generate('inventory'); let txt = reportText(p);
    assert.ok(/Stock overview/.test(txt) && /AI analysis is unavailable: The AI service returned an error \(500\)/.test(txt)); assert.ok(/Data source: Read directly from the database by the server; AI narrative: no/.test(txt));
    const q = await insightsPage(aiSeed(), { model: { observations: [] }, limit: 1 }); await q.w.AiInsights.generate('purok'); await q.w.AiInsights.generate('purok'); txt = reportText(q);
    assert.ok(/Households per purok/.test(txt) && /AI analysis is unavailable: Too many AI reports/.test(txt) && /Read from the database by this device/.test(txt));
  });
  await t('INSUFFICIENT DATA is stated plainly; no figures or AI text are invented for an empty system', async () => {
    const p = await insightsPage(baseSeed({}, { inventory: {}, events: {}, claims: {}, scanLogs: {}, stockMovements: {} }), { model: { observations: [{ text: '500 households' }] } }); await p.w.AiInsights.generate('overall'); const txt = reportText(p);
    assert.strictEqual(p.calls.length, 0, 'the model is not called'); assert.ok(/Insufficient data: No households are registered yet\./.test(txt) && /Insufficient data: No inventory items are recorded\./.test(txt) && /No distribution events or claims/.test(txt));
    assert.ok(/AI analysis was skipped\. Insufficient data/.test(txt)); assert.ok(!/500/.test(txt)); assert.ok(!/\b[1-9]\d* households\b/.test(txt));
  });
  await t('PDF: the on-screen report model becomes a valid PDF containing the same content, with no personal data; print mode shows only the report', async () => {
    const p = await insightsPage(aiSeed(), { model: { observations: [{ text: '4 households are registered.' }], recommendations: [{ text: 'Remove expired items.' }] } });
    await p.w.AiInsights.generate('overall'); const pdf = p.w.ReportPDF.build(p.w.AiInsights.buildModel(p.w.AiInsights.state.report), { logo: new Uint8Array(fs.readFileSync(path.join(OUT, 'barangay-logo.jpeg'))) });
    const raw = Buffer.from(pdf).toString('latin1'), str = raw; assert.ok(str.startsWith('%PDF-1.4') && str.trimEnd().endsWith('%%EOF'));
    const x = /startxref\n(\d+)\n/.exec(str), off = parseInt(x[1], 10); assert.ok(str.slice(off, off + 4) === 'xref', 'startxref points at the xref table');
    const count = parseInt(/xref\n0 (\d+)\n/.exec(str)[1], 10), entries = str.slice(off).split('\n').slice(3, 3 + count - 1);
    entries.forEach((e, i) => { const o = parseInt(e.slice(0, 10), 10); assert.ok(new RegExp('^' + (i + 1) + ' 0 obj').test(str.slice(o, o + 12)), 'object ' + (i + 1) + ' is at its xref offset'); });
    ['Overall System Performance Report', 'Database statistics (verified)', 'Automatic checks', 'AI observations and recommendations', 'Registered households', 'Remove expired items', 'Page 1 of'].forEach((w) => assert.ok(raw.replace(/\\([()])/g, '$1').includes(w), w));
    assert.ok(!/ZZNAME|09\d{9}/.test(str)); assert.ok(str.includes('/Subtype /Image') && str.includes('/DCTDecode'), 'barangay logo embedded');
    const css = fs.readFileSync(path.join(OUT, 'css/style.css'), 'utf8'); assert.ok(/@media print\{[\s\S]*body \*\{visibility:hidden\}[\s\S]*#aiReportView[\s\S]*visibility:visible/.test(css));
  });
  await t('dashboard: Barangay Sta. Fe Reports (1.1 Age Bracket, 1.2 Eligibility, 1.3 Sex, 2.1 DSWD Annex N RDS, Head of Families, Demo Modal & PDF)', async () => {
    const seed = baseSeed(resMap([
      mkRes(1, { name: 'Nestor Bulanhigan Ignacio Sr.', firstName: 'Nestor', middleName: 'Bulanhigan', lastName: 'Ignacio', suffix: 'Sr.', dateOfBirth: '1958-05-18', sexAtBirth: 'Male', civilStatus: 'Married', purok: 'Purok 1', familySize: 4, vulnerabilityStatus: 'senior', eligible: true, idVerified: true }),
      mkRes(2, { name: 'Renalyn Flores Carino', firstName: 'Renalyn', middleName: 'Flores', lastName: 'Carino', suffix: '', dateOfBirth: '1992-10-23', sexAtBirth: 'Female', civilStatus: 'Single', purok: 'Purok 3', familySize: 3, vulnerabilityStatus: 'indigent', eligible: true, idVerified: true }),
      mkRes(3, { name: 'Pedro Santos Reyes', purok: 'Purok 3', familySize: 2, vulnerabilityStatus: 'pwd', eligible: false })
    ]));
    seed.events = { evt_rds: { id: 'evt_rds', title: 'Typhoon Relief Ops', category: 'distribution', status: 'ongoing', eventDate: '2026-11-27', location: 'Sta. Fe Gym', targetGroup: 'all', targetPurok: 'all', items: { inv_1: { name: 'Rice', unit: 'kg', qty: 5 } } } };
    seed.claims = { evt_rds: {
      [RID(1)]: { residentId: RID(1), name: 'Nestor Bulanhigan Ignacio Sr.', at: 1700000000000, by: 'Ana Admin', items: [{ name: 'Rice', qty: 5, unit: 'kg' }, { name: 'Noodles', qty: 4, unit: 'pack' }] },
      [RID(2)]: { residentId: RID(2), name: 'Renalyn Flores Carino', at: 1700000005000, by: 'Ana Admin', items: [{ name: 'Rice', qty: 5, unit: 'kg' }] }
    } };
    const p = await openPage('dashboard.html', ['js/report-pdf.js', 'js/xlsx-export.js', 'js/dashboard.js'], { seed: seed, signedIn: { uid: 'uid_admin' } });
    for (let i = 0; i < 60 && p.d.getElementById('purokTotal').textContent === '0'; i++) await wait(25);

    // Edit legacy resident #3 demographics via Admin modal
    p.d.querySelector('[data-act="editDemo"][data-id="' + RID(3) + '"]').click();
    assert.ok(p.d.getElementById('demoModal').classList.contains('open'));
    p.d.getElementById('demoDob').value = '2001-03-10';
    p.d.getElementById('demoSex').value = 'Male';
    p.d.getElementById('demoCivilStatus').value = 'Single';
    p.d.getElementById('demoSave').click();
    await wait(300);
    assert.strictEqual(p.fb.getAt('residents/' + RID(3) + '/dateOfBirth'), '2001-03-10');
    assert.strictEqual(p.fb.getAt('residents/' + RID(3) + '/sexAtBirth'), 'Male');

    // Open Reports section
    p.d.querySelector('.nl[data-section="reports"]').click();
    await wait(250);

    // 1.1 Age Bracket + 1.2 Eligibility + 1.3 Sex
    const ageTxt = p.d.getElementById('repAgeTbody').textContent;
    assert.ok(ageTxt.includes('60+ (Senior Citizens)') && ageTxt.includes('30 - 44 (Adults)') && ageTxt.includes('18 - 29 (Young Adults)'));
    assert.strictEqual(p.d.getElementById('repSexSummaryBadge').textContent, '2 M / 1 F');
    const sexTxt = p.d.getElementById('repSexTbody').textContent;
    assert.ok(/Male.*2/.test(sexTxt) && /Female.*1/.test(sexTxt));
    p.d.getElementById('repEligCatSel').value = 'indigent';
    p.d.getElementById('repEligCatSel').dispatchEvent(new p.w.Event('change'));
    assert.ok(p.d.getElementById('repEligRosterTbody').textContent.includes('Renalyn') && !p.d.getElementById('repEligRosterTbody').textContent.includes('Nestor'));

    // 2.1 DSWD Annex N RDS
    assert.strictEqual(p.d.getElementById('repRdsCountBadge').textContent, '2 claimed');
    const rdsRows = [...p.d.querySelectorAll('#repRdsTbody tr')];
    assert.strictEqual(rdsRows.length, 2);
    assert.ok(rdsRows[0].textContent.includes('Carino') && rdsRows[0].textContent.includes('Renalyn') && rdsRows[0].textContent.includes('1992'));
    assert.ok(rdsRows[1].textContent.includes('Ignacio') && rdsRows[1].textContent.includes('Sr.') && rdsRows[1].textContent.includes('Noodles'));
    assert.ok(p.d.getElementById('repRdsMetaPreview').textContent.includes('San Marcelino') && p.d.getElementById('repRdsSigPreview').textContent.includes('Submitted by:'));

    // Head of the Families filtered by Purok 3
    p.d.getElementById('repHofPurokSel').value = 'Purok 3';
    p.d.getElementById('repHofPurokSel').dispatchEvent(new p.w.Event('change'));
    assert.strictEqual(p.d.getElementById('repHofTitle').textContent, 'HEAD OF THE FAMILIES (PUROK 3)');
    assert.strictEqual(p.d.getElementById('repHofCountBadge').textContent, '2 heads');
    assert.ok(p.d.getElementById('repHofTbody').textContent.includes('10/23/1992') && p.d.getElementById('repHofTbody').textContent.includes('SINGLE'));

    // PDF generation checks (Demographics, Annex N RDS, Head of the Families)
    if (p.w.URL) { p.w.URL.createObjectURL = () => 'blob:mock'; p.w.URL.revokeObjectURL = () => {}; }
    const demoPdf = await p.w.BarangayReports.downloadBrgyPdf(p.w.BarangayReports.buildDemographicsPdfModel('all', seed.claims.evt_rds, 'all'), 'demo.pdf');
    assert.ok(Buffer.from(demoPdf.bytes).toString('latin1').startsWith('%PDF-1.4'));
    const rdsPdf = await p.w.BarangayReports.downloadBrgyPdf(p.w.BarangayReports.buildAnnexNPdfModel(seed.events.evt_rds, { region: 'Region III', province: 'Zambales', city: 'San Marcelino', barangay: 'Sta. Fe', evacCenter: 'Sta. Fe Gym', disaster: 'Typhoon Relief Ops', occurrence: '2026-11-27', distDate: '2026-11-27', submittedBy: 'Ana Admin', certifiedBy: 'Brgy. Capt' }, p.w.BarangayReports.buildRdsRows(seed.claims.evt_rds)), 'rds.pdf');
    const rdsStr = Buffer.from(rdsPdf.bytes).toString('latin1');
    assert.ok(rdsStr.startsWith('%PDF-1.4') && rdsStr.trimEnd().endsWith('%%EOF') && rdsStr.includes('ANNEX N'));
    const hofPdf = await p.w.BarangayReports.downloadBrgyPdf(p.w.BarangayReports.buildHofPdfModel('Purok 3', p.w.BarangayReports.buildHofRows('Purok 3', 'all', {})), 'hof.pdf');
    assert.ok(Buffer.from(hofPdf.bytes).toString('latin1').replace(/\\([()])/g, '$1').includes('HEAD OF THE FAMILIES (PUROK 3)'));

    // XLSX Excel workbook checks (title block, wide Col A, totals, merged headers)
    assert.ok(p.d.getElementById('repDemoScopeLine').textContent.includes('Barangay-StaFe-Demographics-Report.xlsx'));
    const demoData = p.w.BarangayReports.computeDemographicsData('all', seed.claims.evt_rds, 'all');
    const demoXlsx = p.w.BarangayReports.downloadBrgyXlsx(p.w.BarangayReports.buildDemographicsXlsxSheets('Typhoon Relief Ops', 'all', 'all', demoData), 'Barangay-StaFe-Demographics-Report.xlsx');
    const demoZip = Buffer.from(demoXlsx.bytes).toString('utf8');
    assert.strictEqual(demoXlsx.bytes[0], 0x50); assert.strictEqual(demoXlsx.bytes[1], 0x4B);
    assert.ok(demoZip.includes('xl/styles.xml') && demoZip.includes('xl/worksheets/sheet2.xml'));
    assert.ok(demoZip.includes('<col min="1" max="1" width="36" customWidth="1"/>'), 'Column A uses wide custom width');
    assert.ok(demoZip.includes('BARANGAY DEMOGRAPHIC &amp; ELIGIBILITY REPORT') && demoZip.includes('Total (Age Bracket)') && demoZip.includes('Total (Eligibility)') && demoZip.includes('Total (Sex-at-Birth)'));
    const rdsXlsx = p.w.BarangayReports.downloadBrgyXlsx(p.w.BarangayReports.buildAnnexNXlsxSheets({ region: 'Region III', province: 'Zambales', city: 'San Marcelino', barangay: 'Sta. Fe', evacCenter: 'Sta. Fe Gym', disaster: 'Typhoon Relief Ops', occurrence: '2026-11-27', distDate: '2026-11-27', submittedBy: 'Ana Admin', certifiedBy: 'Brgy. Capt' }, p.w.BarangayReports.buildRdsRows(seed.claims.evt_rds)), 'DSWD-Annex-N-RDS.xlsx');
    const rdsZip = Buffer.from(rdsXlsx.bytes).toString('utf8');
    assert.ok(rdsZip.includes('RELIEF DISTRIBUTION SHEET (RDS)') && rdsZip.includes('NAME OF BENEFICIARY') && rdsZip.includes('Submitted by: Ana Admin'));
    const hofXlsx = p.w.BarangayReports.downloadBrgyXlsx(p.w.BarangayReports.buildHofXlsxSheets('Purok 3', p.w.BarangayReports.buildHofRows('Purok 3', 'all', {})), 'Barangay-StaFe-Head-of-Families.xlsx');
    assert.ok(Buffer.from(hofXlsx.bytes).toString('utf8').includes('HEAD OF THE FAMILIES (PUROK 3)'));
    assert.deepStrictEqual(p.errors, []);
  });
  await t('dashboard & portal: Sitio filters, population breakdown, modal Purok-Sitio sync, reports Sitio filter, legacy flagging, and QR profile display', async () => {
    const list = [
      mkRes(1, { name: 'Ana Oit', purok: 'Purok 1', sitio: 'Sitio Oit', familySize: 2, qrToken: 'a'.repeat(32) }),
      mkRes(2, { name: 'Ben Kamanggaan', purok: 'Purok 5', sitio: 'Sitio Kamanggaan', familySize: 5, vulnerabilityStatus: 'indigent', eligible: true, idVerified: true }),
      mkRes(3, { name: 'Clara Bagang', purok: 'Purok 5', sitio: 'Sitio Bagang', familySize: 3, vulnerabilityStatus: 'senior', eligible: true, idVerified: true }),
      mkRes(4, { name: 'Dan Legacy', purok: 'Purok 2', sitio: 'Main Street', address: 'Main Street, Purok 2', familySize: 2 })
    ];
    const seed = baseSeed(resMap(list));
    seed.portal = { ['a'.repeat(32)]: { name: 'Ana Oit', address: 'Sitio Oit, Purok 1', purok: 'Purok 1', sitio: 'Sitio Oit', familySize: 2, eligible: true, idVerified: true, idPhotoStatus: 'verified', revoked: false } };
    const p = await openPage('dashboard.html', ['js/report-pdf.js', 'js/xlsx-export.js', 'js/dashboard.js'], { seed: seed, signedIn: { uid: 'uid_admin' } });
    for (let i = 0; i < 60 && p.d.getElementById('purokTotal').textContent === '0'; i++) await wait(25);

    // Dashboard Sitio breakdown renders all Sta. Fe Sitios and flags legacy invalid Sitio for review
    const sw = p.d.getElementById('sitioSummaryWrap').textContent;
    assert.ok(sw.includes('Sitio Oit: 1') && sw.includes('Sitio Kamanggaan: 1') && sw.includes('Sitio Bagang: 1'));
    assert.ok(!p.d.getElementById('purokNotice').hidden && p.d.getElementById('sitioFixBtn'), 'flags legacy invalid Sitio in purokNotice');
    assert.strictEqual(p.fb.getAt('residents/' + RID(4) + '/sitio'), 'Main Street', 'preserves legacy record without silent mutation');

    // Beneficiaries Purok -> Sitio filter updates options and filters rows + shows review badge
    p.d.querySelector('.nl[data-section="residents"]').click();
    assert.ok(p.d.getElementById('resTbody').textContent.includes('[Needs location review]'));
    const pkFilter = p.d.getElementById('resPurokFilter'), stFilter = p.d.getElementById('resSitioFilter');
    pkFilter.value = 'Purok 5'; pkFilter.dispatchEvent(new p.w.Event('change'));
    assert.deepStrictEqual([...stFilter.options].map((o) => o.value), ['all', 'Sitio Kamanggaan', 'Sitio Baliwet', 'Sitio Bagang', 'Sitio Kakilingan', 'Sitio Unwas', 'Sitio Payudpod', 'Sitio Schoolsite', 'none']);
    stFilter.value = 'Sitio Kamanggaan'; stFilter.dispatchEvent(new p.w.Event('change'));
    const bodyTxt = p.d.getElementById('resTbody').textContent;
    assert.ok(bodyTxt.includes('Ben Kamanggaan') && !bodyTxt.includes('Clara Bagang') && !bodyTxt.includes('Ana Oit'));

    // Update Purok & Sitio modal clears Sitio on Purok change, requires Sitio, and saves valid pairs
    pkFilter.value = 'all'; pkFilter.dispatchEvent(new p.w.Event('change'));
    stFilter.value = 'all'; stFilter.dispatchEvent(new p.w.Event('change'));
    p.d.querySelector('[data-act="purok"][data-id="' + RID(1) + '"]').click();
    const mP = p.d.getElementById('purokSelect'), mS = p.d.getElementById('sitioSelect');
    assert.deepStrictEqual([...mS.options].map((o) => o.value), ['', 'Sitio Oit']);
    mP.value = 'Purok 5'; mP.dispatchEvent(new p.w.Event('change'));
    assert.strictEqual(mS.value, '', 'changing Purok in modal clears Sitio');
    assert.deepStrictEqual([...mS.options].map((o) => o.value), ['', 'Sitio Kamanggaan', 'Sitio Baliwet', 'Sitio Bagang', 'Sitio Kakilingan', 'Sitio Unwas', 'Sitio Payudpod', 'Sitio Schoolsite']);
    // Attempting to save without selecting a Sitio triggers validation and preserves Purok 1 / Sitio Oit
    const alerts = []; p.w.alert = (m) => alerts.push(m);
    p.d.getElementById('purokSave').click(); await wait(100);
    assert.ok(alerts.some((a) => /Sitio/.test(a)), 'saving modal without Sitio alerts user');
    assert.strictEqual(p.fb.getAt('residents/' + RID(1) + '/purok'), 'Purok 1');
    mS.value = 'Sitio Schoolsite'; p.d.getElementById('purokSave').click();
    await wait(350);
    assert.strictEqual(p.fb.getAt('residents/' + RID(1) + '/purok'), 'Purok 5');
    assert.strictEqual(p.fb.getAt('residents/' + RID(1) + '/sitio'), 'Sitio Schoolsite');
    assert.strictEqual(p.fb.getAt('portal/' + 'a'.repeat(32) + '/sitio'), 'Sitio Schoolsite');

    // Reports HOF Sitio filter updates sheet title without duplicate Sitio prefix & filters rows
    p.d.querySelector('.nl[data-section="reports"]').click();
    await wait(200);
    const hofP = p.d.getElementById('repHofPurokSel'), hofS = p.d.getElementById('repHofSitioSel');
    hofP.value = 'Purok 5'; hofP.dispatchEvent(new p.w.Event('change'));
    hofS.value = 'Sitio Bagang'; hofS.dispatchEvent(new p.w.Event('change'));
    assert.strictEqual(p.d.getElementById('repHofTitle').textContent, 'HEAD OF THE FAMILIES (PUROK 5 - SITIO BAGANG)');
    assert.ok(p.d.getElementById('repHofTbody').textContent.includes('Bagang') && !p.d.getElementById('repHofTbody').textContent.includes('Kamanggaan'));

    // Resident QR portal shows Sitio cleanly
    const htmlQ = fs.readFileSync(path.join(OUT, 'qr-display.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
    const dQ = new JSDOM(htmlQ, { url: 'https://relieftrack.test/qr-display.html', runScripts: 'outside-only', pretendToBeVisual: true });
    const wQ = dQ.window; wQ.sessionStorage.setItem('portalToken', 'a'.repeat(32));
    wQ.firebase = p.fb.firebase; Object.defineProperty(wQ, 'crypto', { value: require('crypto').webcrypto, configurable: true }); wQ.TextEncoder = TextEncoder;
    wQ.QRCode = function (el, o) { el.setAttribute('data-qr', o.text); }; wQ.QRCode.CorrectLevel = { H: 1 };
    wQ.eval(fs.readFileSync(path.join(OUT, 'js/firebase.js'), 'utf8').replace(/^const /gm, 'var '));
    wQ.eval(fs.readFileSync(path.join(OUT, 'js/qr-display.js'), 'utf8'));
    await wait(250);
    assert.strictEqual(wQ.document.getElementById('qPurok').textContent, 'Purok 5');
    assert.strictEqual(wQ.document.getElementById('qSitio').textContent, 'Sitio Schoolsite');
    assert.deepStrictEqual(p.errors, []);
  });

  await t('rejected-ID resident resubmits via Find My QR without portal session & Senior age / members validation works on registration', async () => {
    const p = await openPage('resident-register.html', ['js/resident-register.js'], { seed: {} });
    await wait(50);
    const set = (id, v) => { p.d.getElementById(id).value = v; };
    set('rN', 'Carla Dizon'); set('rDob', '1994-05-12'); set('rSex', 'Female'); set('rCivilStatus', 'Married');
    p.d.getElementById('rPurokSelect').value = 'Purok 3';
    p.d.getElementById('rPurokSelect').dispatchEvent(new p.w.Event('change'));
    p.d.getElementById('rSitioSelect').value = 'Sitio Ilong';
    p.d.getElementById('rSitioSelect').dispatchEvent(new p.w.Event('change'));
    set('rA', 'Sitio Ilong, Purok 3, Sta. Fe'); set('rC', '09174445556');
    fillMembers(p, 2); // Dependent #2 is young (2012-06-15)
    p.d.querySelector('input[name="rVtag"][value="senior"]').checked = true;
    p.d.querySelector('input[name="rVtag"][value="senior"]').dispatchEvent(new p.w.Event('change', { bubbles: true }));
    p.d.querySelector('input[name="rVtag"][value="pwd"]').checked = true;
    p.d.querySelector('input[name="rVtag"][value="pwd"]').dispatchEvent(new p.w.Event('change', { bubbles: true }));
    p.d.querySelector('.id-type-btn').click();
    p.d.getElementById('rBtn').click();
    assert.ok(/60/.test(p.d.getElementById('rErr').textContent), 'blocks Senior when no member >= 60');

    // Now set dependent member #2 to Senior (1955-04-10)
    fillMembers(p, 2, 0);
    p.d.getElementById('rBtn').click(); await wait(400);
    const rid = Object.keys(p.fb.getAt('residents'))[0];
    const rec = p.fb.getAt('residents/' + rid);
    assert.strictEqual(rec.vulnerabilityTags, 'pwd,senior');
    assert.strictEqual(rec.members.length, 1);

    // Admin rejects ID photo -> resident uses Find My QR -> sees inline re-submission box (NO qr-display portal login)
    await p.w.rejectIdPhoto(rid, 'Blurry ID photo');
    p.d.getElementById('tabFind').click();
    set('fN', 'Carla Dizon'); set('fPhone', '09174445556');
    p.d.getElementById('fBtn').click(); await wait(350);
    assert.strictEqual(p.w.sessionStorage.getItem('portalToken'), null, 'rejected ID stays out of qr-display portal');
    const resWrap = p.d.getElementById('fResubmitWrap');
    assert.ok(resWrap && resWrap.style.display === 'block', 'inline rejected-ID resubmission panel opens');

    await p.w.submitResidentIdPhoto(rec.qrToken, 'data:image/jpeg;base64,FIXEDID', 'PhilSys ID', '');
    assert.strictEqual(p.fb.getAt('residents/' + rid + '/idPhotoStatus'), 'pending');
    assert.strictEqual(p.fb.getAt('portal/' + rec.qrToken + '/idPhotoStatus'), 'pending');
    assert.deepStrictEqual(Object.keys(p.fb.getAt('idSubmissions/' + rec.qrToken)).sort(), ['idType', 'photo', 'submittedAt']);
  });

  await t('dashboard: household member demographics (1.1/1.3), full profile edit sync, event items/rationing edit, and no RTDB AI key UI', async () => {
    const htmlDash = fs.readFileSync(path.join(OUT, 'dashboard.html'), 'utf8');
    assert.ok(!htmlDash.includes('id="aiConfigKeyBtn"') && !htmlDash.includes('id="aiKeyModal"'), 'no browser AI key config modal');
    const rules = fs.readFileSync(path.join(OUT, 'database.rules.json'), 'utf8');
    assert.ok(/"systemConfig"\s*:\s*\{\s*"\.read"\s*:\s*false\s*,\s*"\.write"\s*:\s*false/s.test(rules), 'systemConfig locked in rules');

    const tok = 'f'.repeat(32);
    const seed = baseSeed({
      [RID(1)]: mkRes(1, {
        name: 'Marco Dela Cruz', firstName: 'Marco', lastName: 'Dela Cruz',
        dateOfBirth: '1988-05-10', sexAtBirth: 'Male', civilStatus: 'Married',
        purok: 'Purok 2', sitio: 'Sitio Ilong', address: 'Sitio Ilong, Purok 2, Sta. Fe',
        contact: '+639175551111', familySize: 3, vulnerabilityStatus: 'senior', vulnerabilityTags: 'senior,pwd',
        eligible: true, idVerified: true, qrToken: tok,
        members: [
          { name: 'Rosa Dela Cruz', dateOfBirth: '1954-02-20', sexAtBirth: 'Female', civilStatus: 'Widowed', relationship: 'Mother' },
          { name: 'Tino Dela Cruz', dateOfBirth: '2016-09-01', sexAtBirth: 'Male', civilStatus: 'Single', relationship: 'Son' }
        ]
      })
    });
    seed.portal = { [tok]: { residentId: RID(1), name: 'Marco Dela Cruz', address: 'Sitio Ilong, Purok 2, Sta. Fe', contact: '+639175551111', purok: 'Purok 2', sitio: 'Sitio Ilong', familySize: 3, vulnerabilityStatus: 'senior', vulnerabilityTags: 'senior,pwd', eligible: true, idVerified: true } };
    seed.inventory = { inv_1: { id: 'inv_1', name: 'Rice', category: 'food', totalQty: 50, remainingQty: 50, unit: 'pack' } };
    seed.events = { evt_edit: { id: 'evt_edit', title: 'Initial Dist', category: 'distribution', status: 'upcoming', eventDate: '2026-12-10', location: 'Hall', targetGroup: 'all', targetPurok: 'all', targetSitio: 'all', rationingMode: 'fixed', items: { inv_1: { name: 'Rice', unit: 'pack', qty: 1 } } } };

    const p = await adminPage(seed); await wait(350);
    // Demographics 1.1 & 1.3 count Head + 2 dependents = 3 individuals (not 1)
    const demo = p.w.BarangayReports.computeDemographicsData('all', {}, 'all');
    assert.strictEqual(demo.total, 1);
    assert.strictEqual(demo.peopleTotal, 3);
    assert.strictEqual(demo.specifiedDobCount, 3);
    assert.strictEqual(demo.sexRows.find((x) => x.label === 'Male').total, 2);
    assert.strictEqual(demo.sexRows.find((x) => x.label === 'Female').total, 1);
    assert.strictEqual(demo.eligRows.find((x) => x.key === 'senior').total, 1);
    assert.strictEqual(demo.eligRows.find((x) => x.key === 'pwd').total, 1);

    // Edit full profile in #demoModal
    p.d.querySelector('.nl[data-section="residents"]').click(); await wait(100);
    p.d.querySelector('[data-act="editDemo"][data-id="' + RID(1) + '"]').click(); await wait(50);
    p.d.getElementById('demoLastName').value = 'Bautista';
    p.d.getElementById('demoContact').value = '09178889900';
    p.d.getElementById('demoLandmark').value = 'Blue Gate';
    p.d.getElementById('demoAddress').value = 'Sitio Ilong, Purok 2, Blue Gate, Sta. Fe';
    p.d.getElementById('demoSave').click(); await wait(350);
    assert.strictEqual(p.fb.getAt('residents/' + RID(1) + '/name'), 'Marco Bautista');
    assert.strictEqual(p.fb.getAt('portal/' + tok + '/name'), 'Marco Bautista');
    assert.strictEqual(p.fb.getAt('portal/' + tok + '/contact'), '09178889900');

    // Edit event items and rationingMode in #evtEditModal (status remains manual upcoming)
    p.d.querySelector('.nl[data-section="events"]').click(); await wait(100);
    p.d.querySelector('[data-act="editEvt"][data-id="evt_edit"]').click(); await wait(50);
    p.d.getElementById('evtEditRationingMode').value = 'tiered';
    p.d.querySelector('#evtEditItemsList input[data-inv="inv_1"]').value = '3';
    p.d.getElementById('evtEditSave').click(); await wait(300);
    assert.strictEqual(p.fb.getAt('events/evt_edit/rationingMode'), 'tiered');
    assert.strictEqual(p.fb.getAt('events/evt_edit/items/inv_1/qty'), 3);
    assert.strictEqual(p.fb.getAt('events/evt_edit/status'), 'upcoming');
    assert.deepStrictEqual(p.errors, []);
  });

  await t('resident-register: surfaces clear database.rules.json diagnostic when RTDB rejects write with PERMISSION_DENIED', async () => {
    const p = await openPage('resident-register.html', ['js/resident-register.js'], { seed: {} });
    await wait(50);
    // Stub db.ref().update to simulate RTDB PERMISSION_DENIED during registration
    const origDb = p.w.db;
    const origRef = origDb.ref.bind(origDb);
    origDb.ref = function (pathArg) {
      const r = origRef(pathArg);
      if (!pathArg) {
        r.update = async () => {
          const e = new Error('PERMISSION_DENIED: Permission denied');
          e.code = 'PERMISSION_DENIED';
          throw e;
        };
      }
      return r;
    };
    const set = (id, v) => { p.d.getElementById(id).value = v; };
    set('rN', 'Pedro Penduko'); set('rC', '09171234567');
    p.d.getElementById('rPurokSelect').value = 'Purok 3';
    p.d.getElementById('rPurokSelect').dispatchEvent(new p.w.Event('change'));
    p.d.getElementById('rSitioSelect').value = 'Sitio Ilong';
    p.d.getElementById('rSitioSelect').dispatchEvent(new p.w.Event('change'));
    set('rA', 'Sitio Ilong, Purok 3, Barangay Sta. Fe, San Marcelino, Zambales');
    fillMembers(p, 2);
    p.d.querySelector('.id-type-btn').click();
    p.d.getElementById('rBtn').click();
    await wait(300);
    assert.ok(/PERMISSION_DENIED/.test(p.d.getElementById('rErr').textContent), p.d.getElementById('rErr').textContent);
    assert.ok(/database\.rules\.json/.test(p.d.getElementById('rErr').textContent));
    assert.ok(p.errors.every((e) => /PERMISSION_DENIED/.test(e)));
  });

  await t('dashboard (admin): OpenSMS gateway status check, approveResident auto-dispatch to /api/send-sms, Test SMS UI, and SMS log table', async () => {
    const smsCalls = [];
    const seed = baseSeed(resMap([mkRes(2, { contact: '09130001111' })]));
    const p = await adminPage(seed);
    const curUser = p.w.firebase.auth().currentUser;
    curUser.getIdToken = async () => 'tok_admin_live';
    p.w.fetch = async (url, init) => {
      smsCalls.push({ url, init });
      if (String(url).includes('/api/send-sms') && (!init || init.method === 'GET')) {
        return { ok: true, json: async () => ({ ok: true, configured: true, provider: 'opensms' }) };
      }
      if (String(url).includes('/api/send-sms') && init && init.method === 'POST') {
        return { ok: true, json: async () => ({ ok: true, sent: true, status: 'queued', provider: 'opensms', providerMessageId: 'osms_live_42', providerStatus: 'pending', to: JSON.parse(init.body).to }) };
      }
      return { ok: false, json: async () => ({}) };
    };

    p.d.querySelector('.nl[data-section="pending-verifications"]').click();
    await wait(250);
    assert.ok(/Connected \(OpenSMS DITO SIM Gateway\)/.test(p.d.getElementById('smsGatewayBadge').textContent), p.d.getElementById('smsGatewayBadge').textContent);

    p.d.getElementById('smsTestPhone').value = '09175551234';
    p.d.getElementById('smsTestMsg').value = 'Test DITO SIM message';
    p.d.getElementById('smsTestBtn').click();
    await wait(250);
    const postCall = smsCalls.find((c) => c.init && c.init.method === 'POST');
    assert.ok(postCall, 'POST /api/send-sms invoked');
    assert.strictEqual(postCall.init.headers.Authorization, 'Bearer tok_admin_live');
    assert.strictEqual(JSON.parse(postCall.init.body).to, '+639175551234');
    assert.ok(/queued via OpenSMS/.test(p.d.getElementById('smsTestStatus').textContent));
    const logsObj = p.fb.getAt('smsNotifications') || {};
    const sentRec = Object.values(logsObj).find((x) => x.providerMessageId === 'osms_live_42');
    assert.ok(sentRec && sentRec.status === 'queued_opensms');
    assert.ok(p.d.getElementById('smsLogTbody').textContent.includes('Queued (OpenSMS)'));

    await p.w.approveResident(RID(2));
    await wait(250);
    assert.ok(Object.values(p.fb.getAt('smsNotifications') || {}).some((x) => x.type === 'APPROVAL' && x.status === 'queued_opensms' && x.recipient === '+639130001111'));
    await p.w.rejectIdPhoto(RID(2), 'Malabo ang ID');
    await wait(250);
    assert.ok(Object.values(p.fb.getAt('smsNotifications') || {}).some((x) => x.type === 'REJECTION' && x.status === 'queued_opensms' && x.recipient === '+639130001111'));
    const reloaded = await adminPage(p.fb.getData());
    await wait(150);
    assert.ok(reloaded.d.getElementById('smsLogTbody').textContent.includes('APPROVAL'));
    assert.ok(reloaded.d.getElementById('smsLogTbody').textContent.includes('+639130001111'));
    assert.deepStrictEqual(p.errors, []);
  });

  await t('dashboard: SMS Blast tab (admin-only gating, Purok/Sitio/Category dedup filters, Event shortcut, OpenSMS blast & delivery status refresh)', async () => {
    const staffView = await openPage('dashboard.html', ['js/dashboard.js'], { seed: SEED(), signedIn: { uid: 'uid_staff' } });
    await wait(250);
    assert.strictEqual(staffView.d.querySelector('.nl[data-section="sms"]').style.display, 'none');
    assert.strictEqual(staffView.d.getElementById('sec-sms').hidden, true);
    assert.deepStrictEqual(staffView.errors, []);

    const seed = baseSeed(resMap([
      mkRes(1, { name: 'Lola Marta', contact: '09171110001', purok: 'Purok 1', sitio: 'Sitio Oit', vulnerabilityStatus: 'senior', eligible: true, idVerified: true }),
      mkRes(2, { name: 'Lolo Jose Dup', contact: '+639171110001', purok: 'Purok 1', sitio: 'Sitio Oit', vulnerabilityStatus: 'senior', eligible: true, idVerified: true }),
      mkRes(3, { name: 'Ana Oit', contact: '09172220002', purok: 'Purok 1', sitio: 'Sitio Oit', vulnerabilityStatus: 'pwd', eligible: true, idVerified: true }),
      mkRes(4, { name: 'Ben Ilong', contact: '09173330003', purok: 'Purok 3', sitio: 'Sitio Ilong', vulnerabilityStatus: 'senior', eligible: true, idVerified: true }),
      mkRes(5, { name: 'Cora Pending', contact: '09174440004', purok: 'Purok 1', sitio: 'Sitio Oit', vulnerabilityStatus: 'senior', eligible: false, idVerified: false })
    ]), {
      events: {
        evt_sitio: {
          id: 'evt_sitio',
          title: 'Sitio Oit Medical Mission',
          category: 'medical',
          status: 'upcoming',
          eventDate: '2026-12-10',
          eventTime: '08:00',
          location: 'Sitio Oit Covered Court',
          targetPurok: 'Purok 1',
          targetSitio: 'Sitio Oit',
          targetGroup: 'all'
        }
      }
    });

    const p = await adminPage(seed);
    const curUser = p.w.firebase.auth().currentUser;
    curUser.getIdToken = async () => 'tok_admin_blast';
    const apiCalls = [];
    let seq = 0;
    p.w.fetch = async (url, init) => {
      apiCalls.push({ url: String(url), method: (init && init.method) || 'GET', body: init && init.body ? JSON.parse(init.body) : null });
      const u = String(url);
      if (u.includes('/api/send-sms?messageId=')) {
        const mid = decodeURIComponent(u.split('messageId=')[1]);
        return { ok: true, json: async () => ({ ok: true, configured: true, provider: 'opensms', providerMessageId: mid, providerStatus: 'sent' }) };
      }
      if (u.includes('/api/send-sms') && (!init || init.method === 'GET')) {
        return { ok: true, json: async () => ({ ok: true, configured: true, provider: 'opensms', hasDeviceId: true, simSlot: 1, hourlyLimit: 120, dailyCap: 500 }) };
      }
      if (u.includes('/api/send-sms') && init && init.method === 'POST') {
        seq++;
        return { ok: true, json: async () => ({ ok: true, sent: true, status: 'queued', provider: 'opensms', providerMessageId: 'osms_blast_' + seq, providerStatus: 'pending', to: JSON.parse(init.body).to }) };
      }
      return { ok: false, json: async () => ({}) };
    };

    p.d.querySelector('.nl[data-section="sms"]').click();
    p.d.getElementById('smsGatewayRecheckBtn').click();
    await wait(250);
    assert.ok(/Connected \(OpenSMS DITO SIM Gateway\)/.test(p.d.getElementById('smsBlastGatewayBadge').textContent));
    assert.ok(/Device pinned · SIM Slot 1/.test(p.d.getElementById('smsGatewaySpecs').textContent));

    // Filter Purok 1 + Sitio Oit (eligible): 3 eligible households matched, 1 duplicate phone skipped -> 2 unique numbers
    p.d.getElementById('smsBlastPurok').value = 'Purok 1';
    p.d.getElementById('smsBlastPurok').dispatchEvent(new p.w.Event('change'));
    p.d.getElementById('smsBlastSitio').value = 'Sitio Oit';
    p.d.getElementById('smsBlastSitio').dispatchEvent(new p.w.Event('change'));
    await wait(100);
    assert.ok(/3 households matched · 2 unique valid PH mobile numbers/.test(p.d.getElementById('smsBlastCountBox').textContent), p.d.getElementById('smsBlastCountBox').textContent);
    assert.ok(/1 shared\/duplicate number skipped/.test(p.d.getElementById('smsBlastCountBox').textContent), p.d.getElementById('smsBlastCountBox').textContent);

    // Quick Event shortcut pre-fills template and targets
    p.d.querySelector('.nl[data-section="events"]').click();
    await wait(150);
    const evSmsBtn = p.d.querySelector('[data-act="smsEvent"]');
    assert.ok(evSmsBtn, 'Event SMS shortcut button rendered');
    evSmsBtn.click();
    await wait(150);
    assert.ok(p.d.getElementById('sec-sms').classList.contains('active'));
    assert.ok(p.d.getElementById('smsBlastMsg').value.includes('Sitio Oit Medical Mission'));

    // Send SMS Blast via OpenSMS
    p.d.getElementById('smsBlastSendBtn').click();
    await wait(350);
    const postCalls = apiCalls.filter((c) => c.method === 'POST' && c.url.includes('/api/send-sms'));
    assert.strictEqual(postCalls.length, 2);
    assert.deepStrictEqual(postCalls.map((c) => c.body.to).sort(), ['+639171110001', '+639172220002']);
    assert.ok(/Completed: 2 queued\/logged, 0 failed out of 2/.test(p.d.getElementById('smsBlastProgressText').textContent), p.d.getElementById('smsBlastProgressText').textContent);
    assert.strictEqual(p.d.getElementById('smsBlastStatus').tagName, 'SELECT');
    assert.ok(p.d.getElementById('smsBlastLogTbody').textContent.includes('Queued (OpenSMS)'));

    // Refresh Delivery Status polls GET /api/send-sms?messageId=... and upgrades badges to Sent (OpenSMS)
    p.d.getElementById('smsRefreshAllBtn').click();
    await wait(300);
    const statusPolls = apiCalls.filter((c) => c.method === 'GET' && c.url.includes('/api/send-sms?messageId='));
    assert.strictEqual(statusPolls.length, 2);
    assert.ok(p.d.getElementById('smsBlastLogTbody').textContent.includes('Sent (OpenSMS)'));
    assert.ok(Object.values(p.fb.getAt('smsNotifications') || {}).every((x) => x.status === 'sent_opensms'));
    assert.deepStrictEqual(p.errors, []);
  });

  await t('dashboard: inventory search (#invSearch) and offline distribution pre-cache, queuing & conflict panel UI', async () => {
    const seed = baseSeed(resMap([
      mkRes(1, { name: 'Ana StaFe', purok: 'Purok 1', sitio: 'Sitio Oit', eligible: true, idVerified: true, qrToken: 'a'.repeat(32) }),
      mkRes(2, { name: 'Ben StaFe', purok: 'Purok 1', sitio: 'Sitio Oit', eligible: true, idVerified: true, qrToken: 'b'.repeat(32) })
    ]), {
      events: {
        evt_off: { id: 'evt_off', title: 'Offline Mobile Drop', category: 'distribution', status: 'ongoing', eventDate: '2026-12-03', location: 'Sitio Oit', targetPurok: 'Purok 1', targetSitio: 'Sitio Oit', targetGroup: 'all', items: { inv_rice: { name: 'Rice', unit: 'pack', qty: 1 } } }
      },
      inventory: {
        inv_rice: { id: 'inv_rice', name: 'Rice Pack', category: 'food', totalQty: 10, remainingQty: 10, unit: 'pack' },
        inv_med: { id: 'inv_med', name: 'Paracetamol', category: 'medicine', totalQty: 10, remainingQty: 10, unit: 'box' }
      }
    });
    const p = await openPage('dashboard.html', ['js/offline.js', 'js/dashboard.js'], { seed, signedIn: { uid: 'uid_staff' } });
    await wait(300);
    assert.deepStrictEqual(p.errors, []);

    // Inventory Search (#invSearch) filters rows cleanly
    p.d.querySelector('.nl[data-section="inventory"]').click();
    await wait(100);
    p.d.getElementById('invSearch').value = 'Paracetamol';
    p.d.getElementById('invSearch').dispatchEvent(new p.w.Event('input'));
    await wait(50);
    assert.ok(p.d.getElementById('invTbody').textContent.includes('Paracetamol'));
    assert.ok(!p.d.getElementById('invTbody').textContent.includes('Rice Pack'));
    p.d.getElementById('invSearch').value = 'NoSuchItemXYZ';
    p.d.getElementById('invSearch').dispatchEvent(new p.w.Event('input'));
    await wait(50);
    assert.ok(p.d.getElementById('invTbody').textContent.includes('No inventory items match'));

    // Prepare Offline Cache in Scanner tab
    p.d.querySelector('.nl[data-section="scanner"]').click();
    await wait(150);
    p.d.getElementById('offPrepareBtn').click();
    await wait(250);
    assert.ok(/Offline Ready/.test(p.d.getElementById('offReadinessText').textContent), p.d.getElementById('offReadinessText').textContent);

    // Drop offline and queue two claims
    Object.defineProperty(p.w.navigator, 'onLine', { value: false, configurable: true });
    p.w.ReliefTrackOffline.firebaseConnected = false;
    p.w.dispatchEvent(new p.w.Event('offline'));
    const offA = await p.w.claimRelief('evt_off', RID(1));
    assert.strictEqual(offA.status, 'pending-offline');
    await wait(150);
    assert.ok(p.d.getElementById('offPendingTbody').textContent.includes('Ana StaFe'));
    assert.ok(/1 pending/.test(p.d.getElementById('rtOfflineStatus').textContent));

    // Another device writes Ana StaFe claim before reconnect -> conflict surfaced cleanly
    p.fb.getData().claims = { evt_off: { [RID(1)]: { residentId: RID(1), eventId: 'evt_off', name: 'Ana StaFe', by: 'Other Team', uid: 'uid_admin', at: Date.now() } } };
    Object.defineProperty(p.w.navigator, 'onLine', { value: true, configurable: true });
    p.w.ReliefTrackOffline.firebaseConnected = true;
    await p.w.ReliefTrackOffline.sync();
    await wait(250);
    assert.strictEqual(p.d.getElementById('offConflictWrap').style.display, '');
    assert.ok(p.d.getElementById('offConflictTbody').textContent.includes('Ana StaFe'));
    p.d.querySelector('[data-act="dismissConflict"]').click();
    await wait(200);
    assert.strictEqual(p.d.getElementById('offConflictWrap').style.display, 'none');
    assert.deepStrictEqual(p.errors, []);
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
