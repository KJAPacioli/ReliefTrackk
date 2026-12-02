const vm = require('vm'), fs = require('fs'), assert = require('assert');
const { makeFirebase } = require('./fakefb');

let passed = 0, failed = 0;
async function t(name, fn) { try { await fn(); console.log('PASSED  ' + name); passed++; } catch (e) { console.log('FAILED  ' + name + '\n        ' + (e && e.stack || e)); failed++; } }

function load(opts) {
  const fb = makeFirebase(opts);
  const ctx = vm.createContext({ firebase: fb.firebase, console, crypto: globalThis.crypto, TextEncoder, Promise, Date, setTimeout, setImmediate, Uint8Array, JSON, Math, Object, Array, Set, String, Number, Error, parseInt, isNaN, RegExp });
  // test-only: allow the harness to swap `auth` (it is a const in the real file)
  vm.runInContext(fs.readFileSync(__dirname + '/../js/firebase.js', 'utf8').replace('const auth =', 'var auth ='), ctx);
  const run = (code) => vm.runInContext(code, ctx);
  run("currentStaff = { uid: 'uid_staff1', name: 'Staff One', username: 'staff1', role: 'staff' }; auth = { currentUser: { uid: 'uid_staff1' } };");
  return { fb, ctx, run };
}
function seed(fb) {
  fb.setData({
    events: { evt_1: { id: 'evt_1', title: 'Relief Day', category: 'distribution', status: 'ongoing', eventDate: '2026-10-29', items: { inv_rice: { name: 'Rice', unit: 'kg', qty: 1 }, inv_can: { name: 'Canned', unit: 'pack', qty: 2 } } },
              evt_2: { id: 'evt_2', title: 'Later', category: 'distribution', status: 'upcoming', eventDate: '2026-11-01', items: { inv_rice: { name: 'Rice', unit: 'kg', qty: 1 } } } },
    inventory: { inv_rice: { id: 'inv_rice', name: 'Rice', totalQty: 10, remainingQty: 2, unit: 'kg' }, inv_can: { id: 'inv_can', name: 'Canned', totalQty: 10, remainingQty: 3, unit: 'pack' } },
    residents: {
      res_A: { id: 'res_A', name: 'Ana', address: 'x', eligible: true, qrToken: 'a'.repeat(32), familySize: 3 },
      res_B: { id: 'res_B', name: 'Ben', address: 'y', eligible: true, qrToken: 'b'.repeat(32), familySize: 2 },
      res_C: { id: 'res_C', name: 'Cora', address: 'z', eligible: true, qrToken: 'c'.repeat(32), familySize: 4 },
      res_D: { id: 'res_D', name: 'Dan', address: 'w', eligible: false, familySize: 1 },
      res_E: { id: 'res_E', name: 'Eve', address: 'v', eligible: false, revoked: true, familySize: 1 },
    },
    eligibilityCriteria: { requireIdVerification: false, minFamilySize: 0 },
  });
}
const stock = (fb, id) => fb.getAt('inventory/' + id + '/remainingQty');

(async () => {
  await t('claim succeeds: claim record written, stock deducted once, ledger entry, log + audit', async () => {
    const { fb, run } = load(); seed(fb);
    const r = await run("claimRelief('evt_1','res_A')");
    assert.strictEqual(r.status, 'ok');
    assert.ok(fb.getAt('claims/evt_1/res_A'));
    assert.strictEqual(stock(fb, 'inv_rice'), 1); assert.strictEqual(stock(fb, 'inv_can'), 1);
    assert.ok(fb.getAt('inventory/inv_rice/ledger/evt_1__res_A'));
    const logs = Object.values(fb.getAt('scanLogs')); assert.strictEqual(logs.length, 1); assert.strictEqual(logs[0].result, 'success'); assert.strictEqual(typeof logs[0].scannedAt, 'number');
    assert.ok(Object.values(fb.getAt('auditTrail')).some(a => a.action === 'DISTRIBUTE'));
    assert.strictEqual(fb.getAt('portal/' + 'a'.repeat(32) + '/lastClaimTitle'), 'Relief Day');
  });
  await t('second scan of the same household in the same event is a duplicate and deducts nothing', async () => {
    const { fb, run } = load(); seed(fb);
    await run("claimRelief('evt_1','res_A')");
    const r = await run("claimRelief('evt_1','res_A')");
    assert.strictEqual(r.status, 'duplicate'); assert.strictEqual(stock(fb, 'inv_rice'), 1); assert.strictEqual(stock(fb, 'inv_can'), 1);
    assert.ok(Object.values(fb.getAt('scanLogs')).some(l => l.result === 'duplicate'));
  });
  await t('insufficient stock on the 2nd item rolls back the 1st item and records no claim', async () => {
    const { fb, run } = load(); seed(fb);
    fb.getData().inventory.inv_can.remainingQty = 1;       // needs 2
    const r = await run("claimRelief('evt_1','res_B')");
    assert.strictEqual(r.status, 'stock'); assert.strictEqual(stock(fb, 'inv_rice'), 2); assert.strictEqual(stock(fb, 'inv_can'), 1);
    assert.strictEqual(fb.getAt('claims/evt_1/res_B'), null); assert.strictEqual(fb.getAt('inventory/inv_rice/ledger'), null);
  });
  await t('two simultaneous scans of the same household: exactly one claim, stock deducted exactly once', async () => {
    const { fb, run } = load(); seed(fb);
    const [a, b] = await Promise.all([run("claimRelief('evt_1','res_C')"), run("claimRelief('evt_1','res_C')")]);
    const st = [a.status, b.status].sort(); assert.deepStrictEqual(st, ['duplicate', 'ok']);
    assert.strictEqual(stock(fb, 'inv_rice'), 1); assert.strictEqual(stock(fb, 'inv_can'), 1);
    assert.strictEqual(Object.keys(fb.getAt('claims/evt_1')).length, 1);
  });
  await t('different households race for the last stock: never goes negative, consistent with claims', async () => {
    const { fb, run } = load(); seed(fb);
    const res = await Promise.all([run("claimRelief('evt_1','res_A')"), run("claimRelief('evt_1','res_B')"), run("claimRelief('evt_1','res_C')")]);
    const ok = res.filter(x => x.status === 'ok').length, bad = res.filter(x => x.status === 'stock').length;
    assert.strictEqual(ok, 1); assert.strictEqual(bad, 2);   // can stock 3, needs 2 each → only one fits
    assert.ok(stock(fb, 'inv_can') >= 0 && stock(fb, 'inv_rice') >= 0);
    assert.strictEqual(Object.keys(fb.getAt('claims/evt_1')).length, ok);
    assert.strictEqual(stock(fb, 'inv_rice'), 2 - ok); assert.strictEqual(stock(fb, 'inv_can'), 3 - 2 * ok);
  });
  await t('same household can claim in a DIFFERENT event (per-event entitlement)', async () => {
    const { fb, run } = load(); seed(fb); fb.getData().events.evt_2.status = 'ongoing';
    await run("claimRelief('evt_1','res_A')");
    const r = await run("claimRelief('evt_2','res_A')");
    assert.strictEqual(r.status, 'ok'); assert.ok(fb.getAt('claims/evt_2/res_A'));
  });
  await t('ineligible, revoked, unknown, closed event, missing event are all rejected without touching stock', async () => {
    const { fb, run } = load(); seed(fb);
    assert.strictEqual((await run("claimRelief('evt_1','res_D')")).status, 'ineligible');
    assert.strictEqual((await run("claimRelief('evt_1','res_E')")).status, 'revoked');
    assert.strictEqual((await run("claimRelief('evt_1','nope')")).status, 'notfound');
    assert.strictEqual((await run("claimRelief('evt_2','res_A')")).status, 'eventclosed');
    assert.strictEqual((await run("claimRelief('zzz','res_A')")).status, 'noevent');
    assert.strictEqual(stock(fb, 'inv_rice'), 2); assert.strictEqual(stock(fb, 'inv_can'), 3);
    assert.strictEqual(fb.getAt('claims'), null);
  });
  await t('"require ID verification" blocks unverified, allows verified', async () => {
    const { fb, run } = load(); seed(fb); fb.getData().eligibilityCriteria.requireIdVerification = true;
    assert.strictEqual((await run("claimRelief('evt_1','res_A')")).status, 'noid');
    fb.getData().residents.res_A.idVerified = true;
    assert.strictEqual((await run("claimRelief('evt_1','res_A')")).status, 'ok');
  });
  await t('target beneficiary group and target purok in events enforce eligibility', async () => {
    const { fb, run } = load(); seed(fb);
    fb.getData().residents.res_A.idVerified = true;
    fb.getData().residents.res_A.vulnerabilityStatus = 'senior';
    fb.getData().residents.res_A.purok = 'Purok 1';

    // 1. Target group mismatch (event is for PWD only)
    fb.getData().events.evt_1.targetGroup = 'pwd';
    assert.strictEqual((await run("claimRelief('evt_1','res_A')")).status, 'wronggroup');
    assert.strictEqual(stock(fb, 'inv_rice'), 2); // stock not touched

    // 2. Matching target group allows claim
    fb.getData().events.evt_1.targetGroup = 'senior';
    assert.strictEqual((await run("claimRelief('evt_1','res_A')")).status, 'ok');
    assert.strictEqual(stock(fb, 'inv_rice'), 1); // stock deducted

    // 3. Multi-group and multi-purok matching
    delete fb.getData().claims; // reset claims
    fb.getData().events.evt_1.targetGroup = 'pwd,indigent,senior';
    fb.getData().events.evt_1.targetPurok = 'Purok 2,Purok 1';
    assert.strictEqual((await run("claimRelief('evt_1','res_A')")).status, 'ok');

    // 4. Multi-purok mismatch
    delete fb.getData().claims;
    fb.getData().events.evt_1.targetPurok = 'Purok 3,Purok 4';
    assert.strictEqual((await run("claimRelief('evt_1','res_A')")).status, 'wrongpurok');
  });
  await t('inventory: expiration date is stored on add, validated strictly, updated on restock and edit; Batch/Lot is never stored', async () => {
    const { fb, run, ctx } = load(); seed(fb); await run("currentStaff.role='admin'");
    await run("addInventoryItem('Canned Milk', 'food', 50, 'can', '2026-12-31')");
    const milk = Object.values(fb.getAt('inventory')).find(x => x.name === 'Canned Milk');
    assert.strictEqual(milk.expirationDate, '2026-12-31'); assert.ok(!('batchNo' in milk)); assert.strictEqual(milk.remainingQty, 50);
    await run("addInventoryItem('Soap', 'non-food', 10, 'bar')"); const soap = Object.values(fb.getAt('inventory')).find(x => x.name === 'Soap'); assert.ok(!('expirationDate' in soap), 'expiry is optional');
    for (const bad of ['2026-13-01', '2026-02-30', '31/12/2026', 'tomorrow', '1999-01-01', '2026-1-5']) { let e = null; ctx.__b = bad; try { await run("addInventoryItem('X','food',1,'pc',__b)"); } catch (x) { e = x; } assert.strictEqual(e && e.code, 'relief/bad-date', bad); }
    await run("restockInventory('" + milk.id + "', 25)"); assert.strictEqual(fb.getAt('inventory/' + milk.id).remainingQty, 75); assert.strictEqual(fb.getAt('inventory/' + milk.id).expirationDate, '2026-12-31', 'blank keeps the current date');
    await run("restockInventory('" + milk.id + "', 5, '2027-03-01')"); assert.strictEqual(fb.getAt('inventory/' + milk.id).expirationDate, '2027-03-01');
    let e1 = null; try { await run("restockInventory('" + milk.id + "', 5, 'soon')"); } catch (x) { e1 = x; } assert.strictEqual(e1 && e1.code, 'relief/bad-date'); assert.strictEqual(fb.getAt('inventory/' + milk.id).remainingQty, 80, 'a bad date changes nothing');
    fb.getData().inventory.inv_rice.batchNo = 'OLD-LOT'; await run("restockInventory('inv_rice', 5)"); assert.ok(!('batchNo' in fb.getAt('inventory/inv_rice')), 'legacy batch numbers are dropped');
    ctx.__f = { name: 'Canned Milk 410g', category: 'food', unit: 'can', expirationDate: '2027-05-05' };
    const u = await run("updateInventoryItem('" + milk.id + "', __f)"); assert.strictEqual(JSON.stringify(Array.from(u.changed).sort()), JSON.stringify(['expirationDate', 'name']));
    assert.strictEqual(fb.getAt('inventory/' + milk.id).expirationDate, '2027-05-05'); assert.strictEqual(fb.getAt('inventory/' + milk.id).remainingQty, 80, 'quantity is untouched by editing details');
    assert.strictEqual((await run("updateInventoryItem('" + milk.id + "', __f)")).changed.length, 0);
    ctx.__f2 = Object.assign({}, ctx.__f, { expirationDate: '' }); await run("updateInventoryItem('" + milk.id + "', __f2)"); assert.ok(fb.getAt('inventory/' + milk.id).expirationDate == null, 'clearing removes the date');
    ctx.__f3 = Object.assign({}, ctx.__f, { expirationDate: '2027-02-31' }); let e2 = null; try { await run("updateInventoryItem('" + milk.id + "', __f3)"); } catch (x) { e2 = x; } assert.strictEqual(e2 && e2.code, 'relief/bad-date');
    ctx.__f4 = Object.assign({}, ctx.__f, { category: 'weapons' }); e2 = null; try { await run("updateInventoryItem('" + milk.id + "', __f4)"); } catch (x) { e2 = x; } assert.ok(e2);
    assert.ok(Object.values(fb.getAt('auditTrail') || {}).some(a => a.action === 'UPDATE_INVENTORY'));
  });
  await t('expiry status: Expired / Expiring Soon / Good with exact day boundaries; no date = none; matches the report module', async () => {
    const { run, ctx } = load(); const S = require('../js/report-stats'); const today = '2026-11-18';
    const cases = [['2026-11-17', 'expired', -1], ['2026-11-18', 'expiring', 0], ['2026-12-18', 'expiring', 30], ['2026-12-19', 'good', 31], ['2027-11-18', 'good', 365], ['', 'none', null], [undefined, 'none', null], ['garbage', 'none', null]];
    for (const [d, st, days] of cases) { ctx.__i = { expirationDate: d }; const r = await run("expiryStatusOf(__i, '" + today + "')"); assert.strictEqual(r.status, st, String(d)); assert.strictEqual(r.days, days, String(d)); const q = S.expiryStatus({ expirationDate: d }, today); assert.strictEqual(q.status, st); assert.strictEqual(q.days, days); }
    assert.strictEqual(await run("localDateStr(new Date(2026, 0, 5))"), '2026-01-05');
  });
  await t('retry after a crash between reserve and claim does not deduct twice (ledger idempotency)', async () => {
    const { fb, run } = load(); seed(fb);
    await run("reserveStock('inv_rice', 1, 'evt_1__res_A')");                     // simulate: stock reserved, claim never written
    assert.strictEqual(stock(fb, 'inv_rice'), 1);
    const r = await run("claimRelief('evt_1','res_A')");
    assert.strictEqual(r.status, 'ok'); assert.strictEqual(stock(fb, 'inv_rice'), 1); assert.strictEqual(stock(fb, 'inv_can'), 1);
  });
  await t('orphan reservation is detected and can be released (stock restored)', async () => {
    const { fb, run } = load(); seed(fb);
    await run("reserveStock('inv_rice', 1, 'evt_1__res_B')");
    const orphans = await run("getOrphanReservations()");
    assert.strictEqual(orphans.length, 1); assert.strictEqual(orphans[0].itemId, 'inv_rice');
    const o = await run("releaseStock('inv_rice','evt_1__res_B')"); assert.strictEqual(o, 'released'); assert.strictEqual(stock(fb, 'inv_rice'), 2);
    assert.strictEqual((await run("getOrphanReservations()")).length, 0);
  });
  await t('claim denied by the database rules after reserving stock restores the stock', async () => {
    const { fb, run } = load({ denyAll: (p) => p.startsWith('claims/') }); seed(fb);
    const r = await run("claimRelief('evt_1','res_A')");
    assert.strictEqual(r.status, 'denied');
    assert.strictEqual(stock(fb, 'inv_rice'), 2); assert.strictEqual(stock(fb, 'inv_can'), 3);
    assert.strictEqual(fb.getAt('claims'), null); assert.strictEqual(fb.getAt('inventory/inv_rice/ledger'), null);
  });
  await t('network failure while writing the claim keeps stock reserved and reports an uncertain result (re-scan is safe)', async () => {
    const { fb, run } = load({ denyAll: (p) => { if (p.startsWith('claims/')) { const e = new Error('network'); e.code = 'network-error'; throw e; } } }); seed(fb);
    const r = await run("claimRelief('evt_1','res_A')");
    assert.strictEqual(r.status, 'error'); assert.strictEqual(r.pending, true);
    assert.strictEqual(stock(fb, 'inv_rice'), 1);                      // still reserved, tracked in the ledger
    assert.strictEqual((await run("getOrphanReservations()")).length, 2);
  });
  await t('approve respects require-ID; bulk approve skips unverified and never re-approves revoked', async () => {
    const { fb, run } = load(); seed(fb); fb.getData().eligibilityCriteria.requireIdVerification = true;
    await run("currentStaff.role='admin'");
    let err = null; try { await run("approveResident('res_D')"); } catch (e) { err = e; }
    assert.strictEqual(err && err.code, 'relief/id-required');
    fb.getData().residents.res_D.idVerified = true;
    const r = await run("bulkApprove(function(r){return true;})");
    assert.strictEqual(r.approved, 1); assert.strictEqual(fb.getAt('residents/res_D/eligible'), true);
    assert.strictEqual(fb.getAt('residents/res_E/eligible'), false);              // revoked stays revoked
  });
  await t('revoke sets an explicit revoked flag (not null) and mirrors to the portal', async () => {
    const { fb, run } = load(); seed(fb); await run("currentStaff.role='admin'");
    await run("revokeResident('res_A')");
    assert.strictEqual(fb.getAt('residents/res_A/revoked'), true); assert.strictEqual(fb.getAt('residents/res_A/eligible'), false);
    assert.strictEqual(fb.getAt('portal/' + 'a'.repeat(32) + '/revoked'), true);
  });
  await t('recompute now actually changes unreviewed residents and skips manual decisions', async () => {
    const { fb, run } = load(); seed(fb); await run("currentStaff.role='admin'");
    fb.getData().residents.res_D.vulnerabilityStatus = 'pwd'; fb.getData().eligibilityCriteria.includePWD = true;
    fb.getData().residents.res_A.approvedBy = 'Admin';
    const n = await run("recomputeEligibility()");
    assert.ok(n >= 1); assert.strictEqual(fb.getAt('residents/res_D/eligible'), true); assert.strictEqual(fb.getAt('residents/res_E/revoked'), true);
  });
  await t('computeStats counts per-event claims, pending = eligible not yet served, pct capped sensibly', async () => {
    const { run } = load();
    const s = run("computeStats([{id:'1',eligible:true},{id:'2',eligible:true},{id:'3',eligible:false},{id:'4',eligible:false,revoked:true,idVerified:true},{id:'5',eligible:false,idPhotoStatus:'rejected'}], {'1':{},'4':{}})");
    assert.strictEqual(s.total, 5); assert.strictEqual(s.eligible, 2); assert.strictEqual(s.distributed, 2); assert.strictEqual(s.pending, 1); assert.ok(s.pct <= 100); assert.strictEqual(s.pendingApproval, 1);
  });
  const REG = (name, contact, extra) => "registerResident({name:'" + name + "',address:'Sitio Ilong, Purok 3',contact:'" + (contact || '09123456789') + "',purok:'" + ((extra && extra.purok) || 'Purok 3') + "',sitio:'" + ((extra && extra.sitio) || 'Sitio Ilong') + "',familySize:" + ((extra && extra.size) || 4) + ",vulnerabilityStatus:'senior',idType:'Barangay ID'})";
  await t('registerResident writes private record + portal + phone lookup atomically (no recovery code any more)', async () => {
    const { fb, run } = load();
    const reg = await run(REG('Juan Dela Cruz'));
    assert.ok(/^[0-9a-f]{32}$/.test(reg.token)); assert.ok(!('code' in reg), 'no recovery code is generated');
    const r = fb.getAt('residents/' + reg.rid); assert.strictEqual(r.eligible, false); assert.strictEqual(r.qrToken, reg.token); assert.ok(/^[0-9a-f]{64}$/.test(r.lookupKey));
    assert.strictEqual(fb.getAt('lookup/' + r.lookupKey), reg.token); assert.strictEqual(fb.getAt('portal/' + reg.token).name, 'Juan Dela Cruz');
    assert.ok(!JSON.stringify(fb.getAt('lookup')).includes('09123456789'), 'the raw number is never stored in the public lookup index');
  });
  await t('phone recovery: name + registered number finds the account; formats/ordering/case are forgiving', async () => {
    const { fb, run, ctx } = load(); const reg = await run(REG('Juan Dela Cruz'));
    for (const [n, ph] of [['Juan Dela Cruz', '09123456789'], ['  juan   DELA cruz ', '0912 345 6789'], ['Dela Cruz, Juan', '0912-345-6789'], ['dela cruz juan', '+639123456789']]) {
      ctx.__n = n; ctx.__p = ph; const f = await run("findPortalByPhone(__n, __p)"); assert.ok(f && f.token === reg.token, n + ' / ' + ph);
      assert.strictEqual(f.portal.name, 'Juan Dela Cruz');
    }
  });
  await t('phone recovery: wrong number, wrong name, other household, malformed input all return the SAME null (nothing leaks)', async () => {
    const { fb, run, ctx } = load(); await run(REG('Juan Dela Cruz')); await run(REG('Maria Santos', '09987654321'));
    for (const [n, ph] of [['Juan Dela Cruz', '09123456780'], ['Juan Cruz', '09123456789'], ['Maria Santos', '09123456789'], ['Juan Dela Cruz', '12345'], ['', '09123456789'], ['Juan Dela Cruz', ''], ['Juan Dela Cruz', null]]) {
      ctx.__n = n; ctx.__p = ph; assert.strictEqual(await run("findPortalByPhone(__n, __p)"), null, n + ' / ' + ph);
    }
  });
  await t('registering the same name + number twice is refused (no duplicate account); a different name on the same phone is allowed', async () => {
    const { fb, run } = load(); await run(REG('Juan Dela Cruz'));
    let err = null; try { await run(REG('juan dela cruz')); } catch (e) { err = e; } assert.strictEqual(err && err.code, 'relief/already-registered');
    assert.strictEqual(Object.keys(fb.getAt('residents')).length, 1);
    await run(REG('Pedro Dela Cruz'));      // family sharing one phone
    assert.strictEqual(Object.keys(fb.getAt('residents')).length, 2);
  });
  await t('reissuing QR access invalidates the old QR, needs no code, and the resident recovers the new one by phone', async () => {
    const { fb, run, ctx } = load(); const reg = await run(REG('Juan Dela Cruz')); ctx.__r = fb.getAt('residents/' + reg.rid);
    await run("currentStaff.role='admin'");
    const res = await run("issuePortalAccess(__r)"); assert.ok(!('code' in res)); assert.strictEqual(res.recoverable, true); assert.notStrictEqual(res.token, reg.token);
    assert.strictEqual(fb.getAt('portal/' + reg.token), null);
    const f = await run("findPortalByPhone('Juan Dela Cruz','09123456789')"); assert.strictEqual(f.token, res.token);
    fb.getData().residents[reg.rid].contact = 'n/a'; ctx.__r2 = fb.getAt('residents/' + reg.rid);
    const res2 = await run("issuePortalAccess(__r2)"); assert.strictEqual(res2.recoverable, false);
    assert.strictEqual(await run("findPortalByPhone('Juan Dela Cruz','09123456789')"), null);
  });
  await t('migration: existing households get a phone recovery key, the old code-based key is removed; idempotent; conflicts/no-token/no-phone reported', async () => {
    const { fb, run, ctx } = load();
    fb.setData({ residents: {
      res_1: { id: 'res_1', name: 'Ana Reyes', contact: '09171112222', qrToken: 'a'.repeat(32), lookupKey: 'f'.repeat(64) },
      res_2: { id: 'res_2', name: 'Ben Cruz', contact: '09173334444', qrToken: 'b'.repeat(32) },
      res_3: { id: 'res_3', name: 'Cora Uy', contact: 'none', qrToken: 'c'.repeat(32) },
      res_4: { id: 'res_4', name: 'Dan Lim', contact: '09175556666' },
      res_5: { id: 'res_5', name: 'Ana Reyes', contact: '09171112222', qrToken: 'e'.repeat(32) } },
      portal: { ['a'.repeat(32)]: { name: 'Ana Reyes' }, ['b'.repeat(32)]: { name: 'Ben Cruz' }, ['e'.repeat(32)]: { name: 'Ana Reyes' } },
      lookup: { ['f'.repeat(64)]: 'a'.repeat(32) } });
    ctx.__all = Object.values(fb.getAt('residents'));
    const out = await run("ensurePhoneLookups(__all)");
    assert.strictEqual(out.migrated, 2); assert.strictEqual(out.conflicts, 1); assert.strictEqual(out.noPhone, 1); assert.strictEqual(out.noToken, 1);
    assert.strictEqual(fb.getAt('lookup/' + 'f'.repeat(64)), null, 'old code-based key removed');
    assert.strictEqual((await run("findPortalByPhone('Ana Reyes','09171112222')")).token, 'a'.repeat(32));
    assert.strictEqual((await run("findPortalByPhone('Ben Cruz','09173334444')")).token, 'b'.repeat(32));
    ctx.__all = Object.values(fb.getAt('residents')); const again = await run("ensurePhoneLookups(__all)"); assert.strictEqual(again.migrated, 0);
  });
  await t('APPROVE ALL: only pending residents; approved, revoked and ID-rejected are never reprocessed; second run approves nobody', async () => {
    const { fb, run } = load(); seed(fb); await run("currentStaff.role='admin'");
    const d = fb.getData().residents; d.res_F = { id: 'res_F', name: 'Fay', address: 'q', eligible: false, idPhotoStatus: 'rejected', familySize: 1 }; d.res_G = { id: 'res_G', name: 'Gus', address: 'r', eligible: false, familySize: 1 };
    const approvedBefore = fb.getAt('residents/res_A/approvedAt');
    const r1 = await run("bulkApprove(function(r){return true;})");
    assert.strictEqual(r1.approved, 2); assert.strictEqual(fb.getAt('residents/res_D/eligible'), true); assert.strictEqual(fb.getAt('residents/res_G/eligible'), true);
    assert.strictEqual(fb.getAt('residents/res_E/eligible'), false); assert.strictEqual(fb.getAt('residents/res_F/eligible'), false);
    assert.strictEqual(fb.getAt('residents/res_A/approvedAt'), approvedBefore, 'already-approved untouched');
    const r2 = await run("bulkApprove(function(r){return true;})"); assert.strictEqual(r2.approved, 0);
    assert.ok(Object.values(fb.getAt('auditTrail') || {}).some(a => a.action === 'BULK_APPROVE'));
    assert.strictEqual(await run("isPendingApproval({eligible:false,revoked:false})"), true); assert.strictEqual(await run("isPendingApproval({eligible:false,revoked:true})"), false);
  });
  await t('purok: only Purok 1-5 exist; anything else counts as "no valid purok"; population follows register / purok change / delete', async () => {
    const { fb, run, ctx } = load(); await run("currentStaff.role='admin'");
    assert.deepStrictEqual(Array.from(await run("PUROK_OPTIONS")), ['Purok 1', 'Purok 2', 'Purok 3', 'Purok 4', 'Purok 5']);
    fb.setData({ residents: {
      r1: { id: 'r1', name: 'A', address: 'x', purok: 'Purok 1', familySize: 4 }, r2: { id: 'r2', name: 'B', address: 'x', purok: 'purok 1', familySize: 2 },
      r3: { id: 'r3', name: 'C', address: 'x', purok: 'Sitio Pasbul', familySize: 3, qrToken: 'c'.repeat(32) }, r4: { id: 'r4', name: 'D', address: 'Blk 2, Purok 5, Sta. Fe', familySize: 1 },
      r5: { id: 'r5', name: 'E', address: 'nowhere', familySize: 2 }, r6: { id: 'r6', name: 'F', address: 'x', purok: 'Purok 6', familySize: 1 }, r7: { id: 'r7', name: 'G', address: 'Purok 10 Road', familySize: 1 } },
      portal: { ['c'.repeat(32)]: { name: 'C', purok: 'Sitio Pasbul' } } });
    const count = async () => { ctx.__l = Object.values(fb.getAt('residents') || {}); return JSON.parse(JSON.stringify(await run("countByPurok(__l)"))); };
    let c = await count(); const row = (p) => c.rows.find(r => r.purok === p) || { residents: 0, members: 0 };
    assert.deepStrictEqual(c.rows.map(r => r.purok), ['Purok 1', 'Purok 2', 'Purok 3', 'Purok 4', 'Purok 5', 'Unassigned'], 'no row for any outdated purok');
    assert.strictEqual(c.total, 7); assert.strictEqual(c.totalMembers, 14);
    assert.deepStrictEqual([row('Purok 1').residents, row('Purok 1').members, row('Purok 5').residents, row('Purok 2').residents, row('Unassigned').residents, row('Unassigned').members], [2, 6, 1, 0, 4, 7], 'sitio, Purok 6, "Purok 10" and unknown all land in no-valid-purok');
    assert.strictEqual(c.rows.reduce((t, r) => t + r.residents, 0), c.total, 'rows add up to the total');
    await run("registerResident({name:'Newcomer One',address:'Sitio Ilong, Purok 2',contact:'09111111111',purok:'Purok 2',sitio:'Sitio Ilong',familySize:5,vulnerabilityStatus:'none',idType:'Barangay ID'})"); c = await count(); assert.strictEqual(row('Purok 2').residents, 1); assert.strictEqual(c.total, 8);
    for (const bad of ['Sitio Pasbul', 'Purok 6', 'purok 2']) { let e = null; ctx.__p = bad; try { await run("registerResident({name:'Bad Purok',address:'x',contact:'09222222222',purok:__p,sitio:'Sitio Ilong',familySize:1,vulnerabilityStatus:'none',idType:'x'})"); } catch (x) { e = x; } assert.strictEqual(e && e.code, 'relief/bad-purok', bad); }
    assert.strictEqual(Object.keys(fb.getAt('residents')).length, 8, 'rejected registrations create nothing');
    // staff assigns a real purok and sitio to an 'Unassigned' household, and cannot assign an old/bogus name
    const mv = await run("updateResidentPurok('r3','Purok 4','Sitio Ilong')"); assert.strictEqual(mv.changed, true); c = await count(); assert.strictEqual(row('Purok 4').residents, 1); assert.strictEqual(row('Unassigned').residents, 3);
    assert.strictEqual((await run("updateResidentPurok('r3','Purok 4','Sitio Ilong')")).changed, false);
    assert.strictEqual(fb.getAt('portal/' + 'c'.repeat(32) + '/purok'), 'Purok 4', "resident's own portal copy follows");
    for (const bad of ['Sitio Pasbul', 'Purok 6', 'Nowhere']) { let err = null; ctx.__p = bad; try { await run("updateResidentPurok('r3', __p, 'Sitio Ilong')"); } catch (e) { err = e; } assert.strictEqual(err && err.code, 'relief/bad-purok', bad); }
    await run("deleteResident('r1')"); c = await count(); assert.strictEqual(row('Purok 1').residents, 1); assert.strictEqual((await run("countByPurok([])")).total, 0);
  });
  await t('event targets keep only Purok 1-5: outdated names are dropped; nothing valid is refused; all five collapse to "all"', async () => {
    const { fb, run, ctx } = load(); seed(fb); await run("currentStaff.role='admin'");
    const cl = async (v) => { ctx.__v = v; return run("cleanPurokTargets(__v)"); };
    assert.strictEqual(await cl('all'), 'all'); assert.strictEqual(await cl(''), 'all'); assert.strictEqual(await cl(undefined), 'all'); assert.strictEqual(await cl('Purok 1,Sitio Loob,Purok 3'), 'Purok 1,Purok 3'); assert.strictEqual(await cl('Sitio Loob,Purok 6'), '');
    assert.strictEqual(await cl(['Purok 1', 'Purok 2', 'Purok 3', 'Purok 4', 'Purok 5']), 'all'); assert.strictEqual(await cl(['Purok 2', 'Purok 4']), 'Purok 2,Purok 4');
    let e = null; try { await run("addEvent('T','d','meeting','2026-12-01','','Hall',{}, 'all', 'Sitio Loob,Purok 6')"); } catch (x) { e = x; } assert.strictEqual(e && e.code, 'relief/bad-event');
    await run("addEvent('Legacy','d','meeting','2026-12-01','','Hall',{}, 'all', 'Purok 2,Sitio Loob')"); assert.strictEqual(Object.values(fb.getAt('events')).find(x => x.title === 'Legacy').targetPurok, 'Purok 2');
    ctx.__f = { title: 'Relief', eventDate: '2026-10-29', location: 'Hall', targetGroup: 'all', targetPurok: ['Sitio Loob', 'Purok 4'] }; await run("updateEvent('evt_1', __f)"); assert.strictEqual(fb.getAt('events/evt_1/targetPurok'), 'Purok 4');
    ctx.__g = Object.assign({}, ctx.__f, { targetPurok: 'Purok 9' }); e = null; try { await run("updateEvent('evt_1', __g)"); } catch (x) { e = x; } assert.strictEqual(e && e.code, 'relief/bad-event');
  });
  await t('report module and app agree on which purok a household belongs to (parity)', async () => {
    const { run, ctx } = load(); const S = require('../js/report-stats');
    for (const r of [{ purok: 'Purok 3' }, { purok: ' purok  2 ' }, { purok: 'Purok 6', address: 'Purok 4 Rd' }, { purok: 'Sitio X', address: 'Blk 1, purok 5, Sta Fe' }, { purok: '', address: 'Purok 10' }, {}, { address: 'PUROK1' }]) { ctx.__r = r; assert.strictEqual(S.purokOf(r), await run("purokOf(__r)"), JSON.stringify(r)); }
  });
  await t('event targeting: a changed purok is honoured (stored purok wins over old address text)', async () => {
    const { fb, run } = load(); seed(fb);
    fb.getData().events.evt_1.targetPurok = 'Purok 1'; fb.getData().residents.res_A.address = 'Purok 1 Main St'; fb.getData().residents.res_A.purok = 'Purok 2';
    const r = await run("claimRelief('evt_1','res_A')"); assert.strictEqual(r.status, 'wrongpurok');
    fb.getData().residents.res_A.purok = 'Purok 1'; fb.getData().residents.res_A.address = 'Purok 2 Elsewhere';      // the stored purok wins over address text
    assert.strictEqual((await run("claimRelief('evt_1','res_A')")).status, 'ok');
  });
  await t('updateEvent: saves title/date/time/location and targets exactly; "all" stays "all"; no change => nothing written; bad input rejected', async () => {
    const { fb, run, ctx } = load(); seed(fb); await run("currentStaff.role='admin'");
    ctx.__f = { title: 'Relief Day 2', description: 'd', eventDate: '2026-11-02', eventTime: '09:30', location: 'Hall', targetGroup: 'senior,pwd', targetPurok: ['Purok 1', 'Purok 2'] };
    const r = await run("updateEvent('evt_1', __f)"); assert.strictEqual(JSON.stringify(Array.from(r.changed).sort()), JSON.stringify(['description', 'eventDate', 'eventTime', 'location', 'targetGroup', 'targetPurok', 'title']));
    const e = fb.getAt('events/evt_1'); assert.strictEqual(e.targetGroup, 'senior,pwd'); assert.strictEqual(e.targetPurok, 'Purok 1,Purok 2'); assert.strictEqual(e.eventTime, '09:30');
    assert.strictEqual((await run("updateEvent('evt_1', __f)")).changed.length, 0);
    ctx.__f2 = Object.assign({}, ctx.__f, { targetGroup: 'all', targetPurok: 'all' }); const r2 = await run("updateEvent('evt_1', __f2)");
    assert.strictEqual(JSON.stringify(Array.from(r2.changed).sort()), JSON.stringify(['targetGroup', 'targetPurok'])); assert.strictEqual(fb.getAt('events/evt_1/targetPurok'), 'all');
    ctx.__bad = Object.assign({}, ctx.__f, { eventDate: 'tomorrow' }); let err = null; try { await run("updateEvent('evt_1', __bad)"); } catch (x) { err = x; } assert.strictEqual(err && err.code, 'relief/bad-event');
    err = null; try { await run("updateEvent('evt_nope', __f)"); } catch (x) { err = x; } assert.strictEqual(err && err.code, 'relief/missing-event');
  });
  await t('registerResident retry with same ids creates NO second record', async () => {
    const { fb, run, ctx } = load();
    const p = await run("registerResident({name:'Maria',address:'Addr 123',contact:'09123456789',purok:'',familySize:2,vulnerabilityStatus:'none',idType:'PhilSys ID'})");
    ctx.__p = p;
    // second submit with the same ids: rules would deny (record exists) -> treated as success
    const origRef = fb.firebase.database;
    const p2 = await run("registerResident({name:'Maria',address:'Addr 123',contact:'09123456789',purok:'',familySize:2,vulnerabilityStatus:'none',idType:'PhilSys ID'}, __p)").catch(e => e);
    assert.ok(!(p2 instanceof Error) || /permission/i.test(p2.message));
    assert.strictEqual(Object.keys(fb.getAt('residents')).length, 1);
  });
  await t('issuePortalAccess replaces old token/lookup and returns a new one-time code', async () => {
    const { fb, run, ctx } = load(); seed(fb); await run("currentStaff.role='admin'");
    const before = fb.getAt('residents/res_A'); ctx.__r = before;
    const out = await run("issuePortalAccess(__r)");
    assert.notStrictEqual(out.token, 'a'.repeat(32)); assert.strictEqual(fb.getAt('portal/' + 'a'.repeat(32)), null); assert.ok(fb.getAt('portal/' + out.token));
    assert.strictEqual(fb.getAt('residents/res_A/qrToken'), out.token);
  });
  await t('deleteResident refuses when claims exist; deletes portal+lookup when none', async () => {
    const { fb, run } = load(); seed(fb); await run("currentStaff.role='admin'");
    await run("claimRelief('evt_1','res_A')");
    let err = null; try { await run("deleteResident('res_A')"); } catch (e) { err = e; }
    assert.strictEqual(err && err.code, 'relief/has-claims'); assert.ok(fb.getAt('residents/res_A'));
    await run("deleteResident('res_B')"); assert.strictEqual(fb.getAt('residents/res_B'), null); assert.strictEqual(fb.getAt('portal/' + 'b'.repeat(32)), null);
  });
  await t('legacy import creates a completed read-only event with claims for eligible distributed households; second run refused', async () => {
    const { fb, run } = load(); seed(fb); await run("currentStaff.role='sysadmin'");
    fb.getData().residents.res_A.distributed = true; fb.getData().residents.res_A.distributedAt = '2026-01-02T00:00:00Z'; fb.getData().residents.res_D.distributed = true;
    const r = await run("importLegacyDistributions()");
    assert.strictEqual(r.imported, 1); assert.strictEqual(r.skipped, 1);
    assert.ok(fb.getAt('claims/evt_legacy_import/res_A')); assert.strictEqual(fb.getAt('events/evt_legacy_import/status'), 'completed');
    assert.strictEqual(fb.getAt('residents/res_A/distributed'), true);               // old flag untouched
    let err = null; try { await run("importLegacyDistributions()"); } catch (e) { err = e; }
    assert.strictEqual(err && err.code, 'relief/already-imported');
  });
  await t('esc() neutralises quotes and tags (XSS)', async () => {
    const { run } = load();
    assert.strictEqual(run(`esc('<img src=x onerror="a()">\\' & ')`), '&lt;img src=x onerror=&quot;a()&quot;&gt;&#39; &amp; ');
  });
  await t('PH mobile validation', async () => {
    const { run } = load();
    assert.strictEqual(run("isValidPHMobile('0912-345-6789')"), true); assert.strictEqual(run("isValidPHMobile('+639123456789')"), true);
    assert.strictEqual(run("isValidPHMobile('12345')"), false); assert.strictEqual(run("isValidPHMobile('0812345678901')"), false);
  });
  await t('demographics: cleanDateOfBirth, computeAge, ageBracketOf, splitResidentName, registerResident & updateResidentDemographics', async () => {
    const { fb, run } = load(); await run("currentStaff.role='admin'");
    assert.strictEqual(run("cleanDateOfBirth('1985-04-20')"), '1985-04-20');
    assert.strictEqual(run("cleanDateOfBirth('2026-02-31')"), null);
    assert.strictEqual(run("cleanDateOfBirth('2099-01-01')"), null);
    assert.strictEqual(run("cleanDateOfBirth('1890-01-01')"), null);
    assert.strictEqual(run("computeAge('2000-06-15','2026-06-14')"), 25);
    assert.strictEqual(run("computeAge('2000-06-15','2026-06-15')"), 26);
    assert.strictEqual(run("ageBracketOf('2018-01-01','2026-06-15')"), '0-12');
    assert.strictEqual(run("ageBracketOf('2011-01-01','2026-06-15')"), '13-17');
    assert.strictEqual(run("ageBracketOf('2002-01-01','2026-06-15')"), '18-29');
    assert.strictEqual(run("ageBracketOf('1986-01-01','2026-06-15')"), '30-44');
    assert.strictEqual(run("ageBracketOf('1970-01-01','2026-06-15')"), '45-59');
    assert.strictEqual(run("ageBracketOf('1958-01-01','2026-06-15')"), '60+');
    assert.strictEqual(run("ageBracketOf('')"), 'Unspecified');
    assert.strictEqual(JSON.stringify(run("splitResidentName({name:'Juan Santos Dela Cruz Jr.'})")), JSON.stringify({ lastName: 'Cruz', firstName: 'Juan', middleName: 'Santos Dela', suffix: 'Jr.' }));
    assert.strictEqual(JSON.stringify(run("splitResidentName({lastName:'Dela Cruz',firstName:'Juan',middleName:'Santos',suffix:'Jr.'})")), JSON.stringify({ lastName: 'Dela Cruz', firstName: 'Juan', middleName: 'Santos', suffix: 'Jr.' }));

    const reg = await run("registerResident({name:'David Dela Cruz Balario',firstName:'David',middleName:'Dela Cruz',lastName:'Balario',dateOfBirth:'1979-07-12',sexAtBirth:'Male',civilStatus:'Married',address:'Sitio Ilong, Purok 3, Sta. Fe',contact:'09171112222',purok:'Purok 3',sitio:'Sitio Ilong',familySize:4,vulnerabilityStatus:'indigent',idType:'Barangay ID'})");
    const rec = fb.getAt('residents/' + reg.rid);
    assert.strictEqual(rec.lastName, 'Balario'); assert.strictEqual(rec.dateOfBirth, '1979-07-12');
    assert.strictEqual(rec.sexAtBirth, 'Male'); assert.strictEqual(rec.civilStatus, 'Married');

    let badDob = null; try { await run("registerResident({name:'Bad Dob',address:'Purok 1',contact:'09179998888',familySize:1,vulnerabilityStatus:'none',dateOfBirth:'2099-05-05'})"); } catch (e) { badDob = e; }
    assert.strictEqual(badDob && badDob.code, 'relief/bad-dob');
    let badSex = null; try { await run("registerResident({name:'Bad Sex',address:'Purok 1',contact:'09179998887',familySize:1,vulnerabilityStatus:'none',sexAtBirth:'Other'})"); } catch (e) { badSex = e; }
    assert.strictEqual(badSex && badSex.code, 'relief/bad-sex');

    await run("updateResidentDemographics('" + reg.rid + "',{firstName:'David',middleName:'Dela Cruz',lastName:'Balario',suffix:'Sr.',dateOfBirth:'1960-01-25',sexAtBirth:'Male',civilStatus:'Widowed'})");
    assert.strictEqual(fb.getAt('residents/' + reg.rid + '/suffix'), 'Sr.');
    assert.strictEqual(fb.getAt('residents/' + reg.rid + '/civilStatus'), 'Widowed');
    assert.ok(Object.values(fb.getAt('auditTrail') || {}).some((a) => a.action === 'UPDATE_DEMOGRAPHICS'));
  });
  await t('sitio mapping & validation: SITIOS_BY_PUROK enforces official Purok-to-Sitio membership, portal sync, update & claim targeting', async () => {
    const { fb, run, ctx } = load(); await run("currentStaff.role='admin'");
    const mapping = JSON.parse(JSON.stringify(run("SITIOS_BY_PUROK")));
    assert.deepStrictEqual(mapping, {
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
    });
    // Valid Purok + Sitio registration persists canonical Sitio name on resident + portal projection
    const r1 = await run("registerResident({name:'Oit Resident',address:'Sitio Oit, Purok 1, Sta. Fe',contact:'09171110001',purok:'Purok 1',sitio:'oit',landmark:'Near Creek',familySize:3,vulnerabilityStatus:'none',idType:'Barangay ID'})");
    assert.strictEqual(fb.getAt('residents/' + r1.rid + '/sitio'), 'Sitio Oit');
    assert.strictEqual(fb.getAt('portal/' + r1.token + '/sitio'), 'Sitio Oit');
    assert.strictEqual(fb.getAt('residents/' + r1.rid + '/landmark'), 'Near Creek');

    const r5 = await run("registerResident({name:'Kamanggaan Resident',address:'Sitio Kamanggaan, Purok 5, Sta. Fe',contact:'09171110005',purok:'Purok 5',sitio:'kamanggaan',familySize:4,vulnerabilityStatus:'indigent',idType:'PhilSys ID'})");
    assert.strictEqual(fb.getAt('residents/' + r5.rid + '/sitio'), 'Sitio Kamanggaan');

    // Empty Sitio, missing Sitio, and cross-Purok Sitio mismatch are rejected cleanly on server
    for (const bad of [
      { purok: 'Purok 1', sitio: 'Sitio Kamanggaan', code: 'relief/bad-sitio' },
      { purok: 'Purok 2', sitio: 'Sitio Oit', code: 'relief/bad-sitio' },
      { purok: 'Purok 5', sitio: 'Main Street', code: 'relief/bad-sitio' },
      { purok: 'Purok 3', sitio: '', code: 'relief/bad-sitio' },
      { purok: 'Purok 4', code: 'relief/bad-sitio' },
      { purok: '', sitio: 'Sitio Oit', code: 'relief/bad-purok' }
    ]) {
      ctx.__b = bad; let err = null;
      const call = Object.prototype.hasOwnProperty.call(bad, 'sitio')
        ? "registerResident({name:'Bad Sitio',address:'Sta. Fe',contact:'09171119999',purok:__b.purok,sitio:__b.sitio,familySize:1,vulnerabilityStatus:'none',idType:'Barangay ID'})"
        : "registerResident({name:'Bad Sitio',address:'Sta. Fe',contact:'09171119999',purok:__b.purok,familySize:1,vulnerabilityStatus:'none',idType:'Barangay ID'})";
      try { await run(call); } catch (e) { err = e; }
      assert.strictEqual(err && err.code, bad.code, JSON.stringify(bad));
    }

    // updateResidentPurok requires valid Sitio belonging to target Purok
    for (const [pk, st] of [['Purok 5', 'Sitio Oit'], ['Purok 5', ''], ['Purok 2', undefined]]) {
      let badMove = null;
      ctx.__up = pk; ctx.__us = st;
      try {
        await run(st === undefined
          ? "updateResidentPurok('" + r1.rid + "', __up)"
          : "updateResidentPurok('" + r1.rid + "', __up, __us)");
      } catch (e) { badMove = e; }
      assert.strictEqual(badMove && badMove.code, 'relief/bad-sitio', pk + '/' + st);
    }
    await run("updateResidentPurok('" + r1.rid + "','Purok 5','Sitio Baliwet')");
    assert.strictEqual(fb.getAt('residents/' + r1.rid + '/purok'), 'Purok 5');
    assert.strictEqual(fb.getAt('residents/' + r1.rid + '/sitio'), 'Sitio Baliwet');
    assert.strictEqual(fb.getAt('portal/' + r1.token + '/sitio'), 'Sitio Baliwet');
    await run("updateResidentPurok('" + r1.rid + "','Purok 2','Sitio Ilong')");
    assert.strictEqual(fb.getAt('residents/' + r1.rid + '/sitio'), 'Sitio Ilong');
    await run("updateResidentPurok('" + r1.rid + "','Purok 3','Sitio Ilong')");
    assert.strictEqual(fb.getAt('residents/' + r1.rid + '/sitio'), 'Sitio Ilong');

    // Legacy invalid/unmapped location is flagged for review and preserved untouched
    fb.getData().residents.r_legacy = {
      id: 'r_legacy', name: 'Legacy Resident', address: 'Sitio Ilong, Purok 2, Sta. Fe',
      contact: '09171110099', purok: 'Purok 2', sitio: 'Main Street',
      familySize: 2, vulnerabilityStatus: 'none', eligible: false, idVerified: false, registeredAt: 1700000000000
    };
    ctx.__legacy = fb.getData().residents.r_legacy;
    const rev = JSON.parse(JSON.stringify(run("locationReviewStatus(__legacy)")));
    assert.strictEqual(rev.needsReview, true);
    assert.strictEqual(rev.reason, 'invalid-sitio');
    assert.strictEqual(rev.rawSitio, 'Main Street');
    await run("approveResident('r_legacy')");
    assert.strictEqual(fb.getAt('residents/r_legacy/sitio'), 'Main Street', 'legacy invalid sitio is preserved instead of overwritten');

    // Event targetSitio filtering enforces Sitio membership on claimRelief
    await run("approveResident('" + r5.rid + "')");
    fb.getData().inventory = { inv_1: { id: 'inv_1', name: 'Rice', category: 'food', totalQty: 10, remainingQty: 10, unit: 'pack' } };
    await run("addEvent('Sitio Relief','d','distribution','2026-12-01','','Brgy Hall',{inv_1:{name:'Rice',unit:'pack',qty:1}},'all','Purok 5','Sitio Baliwet')");
    const evtId = Object.keys(fb.getAt('events'))[0];
    await run("updateEventStatus('" + evtId + "','ongoing')");
    const wrongSitio = await run("claimRelief('" + evtId + "','" + r5.rid + "')");
    assert.strictEqual(wrongSitio.status, 'wrongsitio');
    await run("updateEvent('" + evtId + "',{title:'Sitio Relief',eventDate:'2026-12-01',location:'Hall',targetGroup:'all',targetPurok:'Purok 5',targetSitio:['Sitio Kamanggaan','Sitio Baliwet']})");
    const okSitio = await run("claimRelief('" + evtId + "','" + r5.rid + "')");
    assert.strictEqual(okSitio.status, 'ok');
  });
  await t('household members[], multi-category tags, Senior >= 60 rule, updateResidentProfile sync, rejected ID resubmission, and tiered rationing', async () => {
    const { fb, run } = load();
    await run("currentStaff.role='admin'");

    // 1. Senior category strictly rejected when all known DOBs are under 60
    let errSenior = null;
    try {
      await run("registerResident({name:'Young Head',firstName:'Young',lastName:'Head',dateOfBirth:'1991-03-10',sexAtBirth:'Female',civilStatus:'Married',address:'Sitio Ilong, Purok 3, Sta. Fe',contact:'09172223331',purok:'Purok 3',sitio:'Sitio Ilong',familySize:2,vulnerabilityTags:['senior','pwd'],members:[{name:'Child Member',dateOfBirth:'2015-05-01',sexAtBirth:'Male',civilStatus:'Single',relationship:'Child'}],idType:'PWD ID'})");
    } catch (e) { errSenior = e; }
    assert.strictEqual(errSenior && errSenior.code, 'relief/bad-senior-age');

    // 2. Allowed when dependent member is aged 60+ and stores multi-category tags + members cleanly (no RBI fields)
    const reg = await run("registerResident({name:'Liza Santos',firstName:'Liza',lastName:'Santos',dateOfBirth:'1991-03-10',sexAtBirth:'Female',civilStatus:'Married',address:'Sitio Ilong, Purok 3, Sta. Fe',contact:'09172223332',purok:'Purok 3',sitio:'Sitio Ilong',familySize:2,vulnerabilityTags:['senior','pwd'],members:[{name:'Lolo Tomas Santos',dateOfBirth:'1956-02-01',sexAtBirth:'Male',civilStatus:'Widowed',relationship:'Father'}],idType:'PWD ID'})");
    const rec = fb.getAt('residents/' + reg.rid);
    const por = fb.getAt('portal/' + reg.token);
    assert.strictEqual(rec.vulnerabilityTags, 'senior,pwd');
    assert.strictEqual(rec.vulnerabilityStatus, 'senior');
    assert.strictEqual(rec.members.length, 1);
    assert.strictEqual(rec.members[0].name, 'Lolo Tomas Santos');
    assert.strictEqual(por.residentId, reg.rid);
    assert.strictEqual(por.vulnerabilityTags, 'senior,pwd');
    assert.strictEqual(por.members.length, 1);

    // 3. updateResidentProfile syncs split name, phone lookupKey, address, landmark, members, and categories
    const oldLk = rec.lookupKey;
    await run("updateResidentProfile('" + reg.rid + "',{firstName:'Liza',middleName:'Reyes',lastName:'Mendoza',suffix:'',contact:'09172229999',address:'Sitio Ilong, Purok 3, House 88, Sta. Fe',landmark:'Near Chapel',familySize:5,vulnerabilityTags:['indigent','pwd'],dateOfBirth:'1991-03-10',sexAtBirth:'Female',civilStatus:'Married',members:[{name:'Lolo Tomas',dateOfBirth:'1956-02-01',sexAtBirth:'Male',civilStatus:'Widowed',relationship:'Father'},{name:'Ana',dateOfBirth:'2014-01-01',sexAtBirth:'Female',civilStatus:'Single',relationship:'Child'}]})");
    const updRec = fb.getAt('residents/' + reg.rid);
    const updPor = fb.getAt('portal/' + reg.token);
    assert.strictEqual(updRec.name, 'Liza Reyes Mendoza');
    assert.strictEqual(updRec.householdHead, 'Liza Reyes Mendoza');
    assert.strictEqual(updRec.landmark, 'Near Chapel');
    assert.strictEqual(updRec.familySize, 5);
    assert.strictEqual(updRec.vulnerabilityTags, 'indigent,pwd');
    assert.strictEqual(updPor.name, 'Liza Reyes Mendoza');
    assert.strictEqual(updPor.contact, '09172229999');
    assert.strictEqual(updPor.address, 'Sitio Ilong, Purok 3, House 88, Sta. Fe');
    assert.strictEqual(fb.getAt('lookup/' + oldLk), null);
    assert.strictEqual(fb.getAt('lookup/' + updRec.lookupKey), reg.token);
    const foundUpdated = await run("findPortalByPhone('Liza Reyes Mendoza','09172229999')");
    assert.strictEqual(foundUpdated && foundUpdated.token, reg.token);

    // 4. Rejected-ID unauthenticated re-submission uses portal/{token} without reading /residents or sending forbidden keys
    await run("rejectIdPhoto('" + reg.rid + "','Blurry image')");
    assert.strictEqual(fb.getAt('portal/' + reg.token + '/idPhotoStatus'), 'rejected');
    await run("submitResidentIdPhoto('" + reg.token + "','data:image/jpeg;base64,NEWID','PhilSys ID','data:image/jpeg;base64,NEWSELFIE')");
    assert.strictEqual(fb.getAt('residents/' + reg.rid + '/idPhotoStatus'), 'pending');
    assert.strictEqual(fb.getAt('portal/' + reg.token + '/idPhotoStatus'), 'pending');
    const idSub = fb.getAt('idSubmissions/' + reg.token);
    assert.deepStrictEqual(Object.keys(idSub).sort(), ['idType', 'photo', 'selfiePhoto', 'submittedAt']);

    // 5. Tiered rationing scales by familySize + multi-tag targetGroup match + updateEvent edits items & rationingMode
    await run("markIdVerified('" + reg.rid + "')");
    await run("approveResident('" + reg.rid + "')");
    const rSmall = await run("registerResident({name:'Small Household',dateOfBirth:'1988-01-01',sexAtBirth:'Male',civilStatus:'Single',address:'Sitio Ilong, Purok 3, Sta. Fe',contact:'09173334441',purok:'Purok 3',sitio:'Sitio Ilong',familySize:2,vulnerabilityTags:['pwd'],idType:'PWD ID'})");
    await run("markIdVerified('" + rSmall.rid + "')");
    await run("approveResident('" + rSmall.rid + "')");
    const rBig = await run("registerResident({name:'Big Household',dateOfBirth:'1985-01-01',sexAtBirth:'Female',civilStatus:'Married',address:'Sitio Ilong, Purok 3, Sta. Fe',contact:'09173334442',purok:'Purok 3',sitio:'Sitio Ilong',familySize:8,vulnerabilityTags:['pwd'],idType:'PWD ID'})");
    await run("markIdVerified('" + rBig.rid + "')");
    await run("approveResident('" + rBig.rid + "')");
    fb.getData().inventory = { inv_rice: { id: 'inv_rice', name: 'Rice', category: 'food', totalQty: 30, remainingQty: 30, unit: 'pack' } };
    await run("addEvent('Tiered Relief','desc','distribution','2026-12-05','09:00','Brgy Hall',{inv_rice:{name:'Rice',unit:'pack',qty:2}},'pwd','Purok 3','Sitio Ilong','tiered')");
    const tevtId = Object.keys(fb.getAt('events'))[0];
    await run("updateEventStatus('" + tevtId + "','ongoing')");
    const cMed = await run("claimRelief('" + tevtId + "','" + reg.rid + "')");
    assert.strictEqual(cMed.status, 'ok');
    assert.strictEqual(cMed.multiplier, 2);
    assert.strictEqual(cMed.items[0].qty, 4);
    const cSm = await run("claimRelief('" + tevtId + "','" + rSmall.rid + "')");
    assert.strictEqual(cSm.multiplier, 1);
    assert.strictEqual(cSm.items[0].qty, 2);
    const cLg = await run("claimRelief('" + tevtId + "','" + rBig.rid + "')");
    assert.strictEqual(cLg.multiplier, 3);
    assert.strictEqual(cLg.items[0].qty, 6);
    assert.strictEqual(fb.getAt('inventory/inv_rice/remainingQty'), 18);

    const edt = await run("updateEvent('" + tevtId + "',{title:'Tiered Relief Edited',eventDate:'2026-12-06',location:'Gym',targetGroup:'pwd',targetPurok:'Purok 3',targetSitio:'Sitio Ilong',rationingMode:'fixed',items:{inv_rice:{name:'Rice',unit:'pack',qty:3}}})");
    assert.ok(edt.changed.includes('items') && edt.changed.includes('rationingMode'));
    assert.strictEqual(fb.getAt('events/' + tevtId + '/rationingMode'), 'fixed');
    assert.strictEqual(fb.getAt('events/' + tevtId + '/items/inv_rice/qty'), 3);

    // 6. rejectIdPhoto resets eligible/idVerified to false even if previously eligible; splitResidentName clamps; canvasToBoundedJpeg caps size
    fb.getData().residents[rSmall.rid].eligible = true;
    fb.getData().portal[rSmall.token].eligible = true;
    await run("rejectIdPhoto('" + rSmall.rid + "','Expired ID')");
    assert.strictEqual(fb.getAt('residents/' + rSmall.rid + '/eligible'), false);
    assert.strictEqual(fb.getAt('residents/' + rSmall.rid + '/idVerified'), false);
    assert.strictEqual(fb.getAt('portal/' + rSmall.token + '/eligible'), false);
    const spLong = run("splitResidentName({name:'" + 'A'.repeat(70) + " " + 'B'.repeat(70) + "'})");
    assert.ok(spLong.firstName.length <= 60 && spLong.lastName.length <= 60);
    const bounded = run("(function(){ var mockC = { width: 856, height: 540, toDataURL: function(m, q){ return q > 0.5 ? 'x'.repeat(280000) : 'x'.repeat(120000); } }; return canvasToBoundedJpeg(mockC, 0.72, 235000); })()");
    assert.ok(bounded.length <= 235000);
  });

  await t('OpenSMS helpers: mapOpenSmsStatus, getSmsBlastRecipients deduplication/filtering, and EVENT/ANNOUNCEMENT templates', () => {
    const { run } = load();

    assert.strictEqual(run("mapOpenSmsStatus('pending')"), 'queued_opensms');
    assert.strictEqual(run("mapOpenSmsStatus('processing')"), 'processing_opensms');
    assert.strictEqual(run("mapOpenSmsStatus('sent')"), 'sent_opensms');
    assert.strictEqual(run("mapOpenSmsStatus('delivered')"), 'sent_opensms');
    assert.strictEqual(run("mapOpenSmsStatus('failed')"), 'failed');

    const sampleRes = [
      { id: 'r1', name: 'Juan P1', contact: '09171110001', purok: 'Purok 1', sitio: 'Sitio Oit', vulnerabilityTags: 'senior', eligible: true },
      { id: 'r2', name: 'Maria P1 Dup', contact: '+639171110001', purok: 'Purok 1', sitio: 'Sitio Oit', vulnerabilityTags: 'senior,pwd', eligible: true },
      { id: 'r3', name: 'Pedro P1 BadPhone', contact: '123', purok: 'Purok 1', sitio: 'Sitio Oit', vulnerabilityTags: 'senior', eligible: true },
      { id: 'r4', name: 'Ana P3', contact: '9172220002', purok: 'Purok 3', sitio: 'Sitio Ilong', vulnerabilityTags: '4ps', eligible: true },
      { id: 'r5', name: 'Lito Pending', contact: '09173330003', purok: 'Purok 1', sitio: 'Sitio Oit', vulnerabilityTags: 'pwd', eligible: false },
      { id: 'r6', name: 'Revoked User', contact: '09174440004', purok: 'Purok 1', sitio: 'Sitio Oit', vulnerabilityTags: 'senior', eligible: true, revoked: true }
    ];
    const audP1 = run("getSmsBlastRecipients(" + JSON.stringify(sampleRes) + ", { status: 'eligible', purok: 'Purok 1', sitio: 'Sitio Oit', group: 'senior' })");
    assert.strictEqual(audP1.matchedHouseholds, 3);
    assert.strictEqual(audP1.recipients.length, 1);
    assert.strictEqual(audP1.recipients[0].contact, '+639171110001');
    assert.strictEqual(audP1.skippedDuplicate, 1);
    assert.strictEqual(audP1.skippedNoPhone, 1);

    const audPending = run("getSmsBlastRecipients(" + JSON.stringify(sampleRes) + ", { status: 'pending', purok: 'all', sitio: 'all', group: 'all' })");
    assert.strictEqual(audPending.recipients.length, 1);
    assert.strictEqual(audPending.recipients[0].contact, '+639173330003');

    const evBody = run("formatSmsBody('EVENT', { title: 'Food Pack', when: '2026-12-05 08:00', location: 'Brgy Hall' })");
    assert.ok(evBody.includes('Food Pack') && evBody.includes('2026-12-05 08:00') && evBody.includes('Brgy Hall'));
    const annBody = run("formatSmsBody('ANNOUNCEMENT', { title: 'Advisory', body: 'Dalhin ang QR Pass.' })");
    assert.ok(annBody.includes('Advisory') && annBody.includes('Dalhin ang QR Pass.'));
  });

  await t('offline mode: pre-cache hierarchical reads, target/stock checks offline, same-device dedup, and multi-device conflict reporting on sync', async () => {
    const fb = makeFirebase();
    seed(fb);
    const d = fb.getData();
    d.inventory.inv_rice.remainingQty = 2;
    d.inventory.inv_can.remainingQty = 4;
    d.residents.res_wrong_p = { id: 'res_wrong_p', name: 'Wrong Purok', address: 'Purok 5', purok: 'Purok 5', eligible: true, qrToken: 'w'.repeat(32), familySize: 1 };
    d.events.evt_1.targetPurok = 'Purok 1';
    d.residents.res_A.purok = 'Purok 1'; d.residents.res_A.address = 'Purok 1';
    d.residents.res_B.purok = 'Purok 1'; d.residents.res_B.address = 'Purok 1';
    const lsMap = {};
    const navObj = { onLine: true };
    const winObj = {
      location: { protocol: 'https:', href: 'https://relieftrack.test/dashboard.html' },
      localStorage: { getItem: (k) => (k in lsMap ? lsMap[k] : null), setItem: (k, v) => { lsMap[k] = String(v); }, removeItem: (k) => { delete lsMap[k]; } },
      sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      addEventListener: () => {},
      dispatchEvent: () => {},
      CustomEvent: function (t) { this.type = t; }
    };
    const ctx = vm.createContext({
      firebase: fb.firebase,
      location: winObj.location,
      localStorage: winObj.localStorage,
      sessionStorage: winObj.sessionStorage,
      navigator: navObj,
      document: { getElementById: () => null },
      addEventListener: () => {},
      dispatchEvent: () => {},
      CustomEvent: winObj.CustomEvent,
      console, crypto: globalThis.crypto, TextEncoder, Promise, Date, setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, Uint8Array, JSON, Math, Object, Array, Set, String, Number, Error, parseInt, isNaN, RegExp, URL
    });
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.runInContext(fs.readFileSync(__dirname + '/../js/firebase.js', 'utf8').replace('const auth =', 'var auth ='), ctx);
    vm.runInContext(fs.readFileSync(__dirname + '/../js/offline.js', 'utf8'), ctx);
    const run = (code) => vm.runInContext(code, ctx);
    run("currentStaff = { uid: 'uid_staff1', name: 'Staff One', username: 'staff1', role: 'staff' }; auth = { currentUser: { uid: 'uid_staff1' } };");

    // 1. Pre-cache online
    const sum = await run("ReliefTrackOffline.prepareFieldCache('evt_1')");
    assert.strictEqual(sum.ready, true);
    assert.strictEqual(sum.claimsCached, true);

    // 2. Go offline: verify target validation, hierarchical child lookups, local stock check, and same-device dedup
    navObj.onLine = false;
    run("ReliefTrackOffline.firebaseConnected = false;");
    const badPurok = await run("claimRelief('evt_1', 'res_wrong_p')");
    assert.strictEqual(badPurok.status, 'wrongpurok');

    const okOffA = await run("claimRelief('evt_1', 'res_A')");
    assert.strictEqual(okOffA.status, 'pending-offline');
    assert.ok(okOffA.txId && okOffA.deviceId);

    const dupOffA = await run("claimRelief('evt_1', 'res_A')");
    assert.strictEqual(dupOffA.status, 'pending-offline');
    assert.strictEqual(dupOffA.alreadyQueued, true);

    const okOffB = await run("claimRelief('evt_1', 'res_B')");
    assert.strictEqual(okOffB.status, 'pending-offline');

    // inv_rice had remainingQty = 2; res_A + res_B queued 2 -> res_C must hit offline stock guard
    d.residents.res_C.purok = 'Purok 1';
    run("ReliefTrackOffline.saveLocal('uid_staff1|/residents/res_C', " + JSON.stringify(d.residents.res_C) + ")");
    const noStockOffC = await run("claimRelief('evt_1', 'res_C')");
    assert.strictEqual(noStockOffC.status, 'stock');
    assert.strictEqual(noStockOffC.offline, true);

    // 3. Another team claims res_A online before this device reconnects!
    d.claims = { evt_1: { res_A: { residentId: 'res_A', eventId: 'evt_1', name: 'Ana', by: 'Other Phone', uid: 'uid_other', at: 1 } } };
    navObj.onLine = true;
    run("ReliefTrackOffline.firebaseConnected = true;");
    const syncedAll = await run("ReliefTrackOffline.sync()");
    assert.strictEqual(syncedAll, false, 'sync flags unresolved conflict');

    const leftQ = await run("ReliefTrackOffline.getPending()");
    assert.strictEqual(leftQ.length, 0);
    const conflicts = await run("ReliefTrackOffline.getConflicts()");
    assert.strictEqual(conflicts.length, 1);
    assert.strictEqual(conflicts[0].conflictType, 'duplicate_multi_device');
    assert.strictEqual(conflicts[0].residentId, 'res_A');
    assert.ok(fb.getAt('claims/evt_1/res_B'), 'res_B still synced cleanly despite res_A conflict');
    assert.strictEqual(fb.getAt('inventory/inv_rice/remainingQty'), 1);

    await run("ReliefTrackOffline.dismissConflict('" + conflicts[0].id + "')");
    const leftConf = await run("ReliefTrackOffline.getConflicts()");
    assert.strictEqual(leftConf.length, 0);
  });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
