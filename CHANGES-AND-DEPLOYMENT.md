# ReliefTrack — Repair Report & Deployment Guide

Same website, same Firebase project, same Realtime Database, same compat SDK (10.12), same look.
**Nothing was deployed, deleted, reset or migrated.** Everything below is files for you to review and deploy.

> ⚠️ Read §6 (not tested / limits) and §7 (Console steps) **before** publishing the rules. Publishing the new rules with the *old* code online, or the new code with *old* rules, will break the site. Deploy code and rules together.

---

## 1. Problems found (summary)

| Severity | Problem | Fixed by |
|---|---|---|
| Critical | Staff passwords in plain text in `/admins`, downloaded to every visitor's browser; login was a comparison in JS | Firebase Authentication + `/staff/{uid}` roles |
| Critical | "Logged in" = a `sessionStorage` flag anyone could set; roles editable in the console | Auth session + profile check; Security Rules enforce roles |
| Critical | Default accounts shown on the login page; access code `RELIEF2025` in the JS; self-chosen admin role | Removed. Sign-up is only a *request*; a sysadmin approves and assigns the role |
| Critical | Public portal downloaded **every resident** (names, addresses, phones) | Private `/residents`; public gets only `/portal/{token}` by exact token |
| Critical | ID verification was impossible (image lived in the resident's own browser) | No photos collected; ID verified **in person**; flow reflects that |
| Critical | AI Insights called an AI API from the browser without a key (fails, or would leak a key) | Replaced with local, rule-based insights. No data leaves the system |
| High | Double claims possible; stock deducted fire-and-forget, not atomically; manual "Distribute" never deducted stock | `claimRelief()` — see §3 |
| High | One global "distributed" flag = one claim ever; events not linked | Per-event write-once claims |
| High | Revoke deleted `approvedBy` (Firebase drops `null`) so revoked showed as pending; bulk approve re-approved them; Recompute never changed anyone; ID requirement ignored | Explicit `revoked` flag; bug fixed; ID rule enforced in approve / bulk approve / recompute / scanner |
| High | Stored XSS (announcements, ids in `onclick`) | `esc()` escapes quotes; no inline `onclick`; key patterns enforced in rules |
| High | QR contained name + address; guessable id | QR = `RT1:` + random 128-bit token |
| Medium | Recent Activity / log showed "✅ Distributed" for duplicates | Real result badges |
| Medium | Phone layout (inline grid beat the media query) | CSS class + media queries |
| Medium | Client-clock timestamps; listeners never detached; errors swallowed | Server timestamps; listeners cleaned up; error banner |

## 2. Files

| File | Status | Why |
|---|---|---|
| `js/firebase.js` | rewritten | Auth, portal, claims, inventory ledger, audit-in-same-update, shared `esc()` |
| `js/dashboard.js` | rewritten | Session gate, roles, per-event claims, event selector, delegated actions, local insights, orphan-stock tool, legacy import, users approval |
| `js/staff-login.js`, `staff-login.html` | rewritten | Firebase Auth login; "Request Access"; default-credentials box + access code removed |
| `js/resident-register.js`, `resident-register.html` | rewritten | Validation (PH mobile, 1–30 members, ID type required), retry-safe single submit, Find My QR by **name + recovery code** |
| `js/qr-display.js`, `qr-display.html` | rewritten | Opaque QR, live status from own record, one-time recovery code, escaping |
| `js/index.js` | edited | Escaping |
| `dashboard.html` | patched | Event selectors, event items form, ID modal (no image), portal-code modal, users requests, reports panels, mobile grid, self-hosted scanner |
| `js/vendor/html5-qrcode.min.js` | new | v2.3.8 from npm, replaces the unpkg CDN (works offline, no third-party at run time) |
| `database.rules.json` | new | Security Rules |
| `tests/` | new | Automated tests (§5) |
| **Unchanged** | `index.html`, `css/style.css`, `barangay-logo.jpeg`, firebase config values | |

## 3. How a claim works (duplicate- and stock-safe)

`claimRelief(eventId, residentId)`:
1. Validate: event is a **distribution** and **ongoing**; resident exists, eligible, not revoked, ID verified if required; no claim yet.
2. Reserve stock item-by-item with a **transaction** per item. Each reservation is recorded in a ledger inside the item (`ledger/{eventId__residentId}`), so repeating it can never deduct twice. If any item is short, earlier reservations are rolled back and **nothing** is recorded.
3. Write `/claims/{eventId}/{residentId}`. The **Security Rules make this write-once** and also require (server-side) that the event is ongoing and the resident is eligible and not revoked — so a second phone, a tampered page or a double-tap cannot create a second claim.
4. Log + audit (+ stock-movement history, + portal status).

Failure cases: rules reject after reserving → stock is restored. Network drops mid-claim → stock stays reserved, the screen says "result uncertain, scan again — safe", and a re-scan finishes it without double-deducting. Anything left over appears in **Reports → "Stock reserved but not claimed"** with a Release button (enabled after 2 minutes).

## 4. Database structure (changes)

```
/staff/{uid}                 {name, username, role: staff|admin|sysadmin}        ← sysadmin writes only
/staffRequests/{uid}         {name, username, requestedRole, createdAt}          ← the person creates once
/residents/{id}              as before + revoked, qrToken, lookupKey             ← staff read; public may CREATE a pending record
/portal/{token}              minimal projection (name, status…)                  ← readable only by exact token; never listable
/lookup/{sha256(name|code)}  → token                                             ← exact-key read only
/events/{id}                 + items {invId:{name,unit,qty}} for distributions
/claims/{eventId}/{resId}    write-once claim
/inventory/{id}              + ledger {claimKey:{q,t}}
/stockMovements/{id}         in | out | release | delete
/admins                      LEGACY — locked (no client can read/write). Delete it after §8.
```
Existing residents, inventory, events, scan logs, audit trail, announcements and criteria are **kept as-is** and keep working.

**Rules summary** (`database.rules.json`): default deny; staff read operational data; admins manage residents/events/inventory/criteria/announcements; sysadmin manages staff, reads audit; staff can only move stock inside `[0, total]`; logs are append-only with server timestamps and `uid == auth.uid`; field-level validation on everything; resident ids must match `res_<digits>_<chars>`.

## 5. Tests actually run (in this sandbox)

Run with: `cd tests && npm i && npm test`

| Result | Test |
|---|---|
| PASSED | Claim success; second scan = duplicate; per-event entitlement; ineligible / revoked / unknown / closed event / missing event rejected |
| PASSED | Insufficient stock rolls back everything; two simultaneous scans of one household → 1 claim, 1 deduction; 3 households race for the last stock → never negative |
| PASSED | Crash-retry idempotency; orphan detection + release; claim denied by rules restores stock; network failure keeps stock reserved safely |
| PASSED | Approve / bulk-approve respect ID rule and never re-approve revoked; revoke flag; recompute actually changes people; stats; legacy import (once only) |
| PASSED | Register (private record + portal + lookup atomically); retry creates no duplicate; Find by name+code; wrong code refused; reissue; delete guard |
| PASSED | `esc()` XSS cases; PH mobile validation |
| PASSED | Real HTML pages in a simulated browser: dashboard as admin / staff / sysadmin, signed-out and non-staff redirect, scanner flow (new + legacy QR), staff login/sign-up, resident register (Enter key + double-click → one record), Find My QR, QR display, public announcements escaped |
| **NOT TESTED** | **Security Rules** (the Firebase emulator cannot be downloaded in this sandbox) — the claim-rule behaviour above was simulated, not executed against the real rules |
| **NOT TESTED** | Real Firebase Auth / real Realtime Database / real camera / real phones / deployed site / Hosting headers |

The tests use an in-memory stand-in for Firebase, so they prove the application logic, **not** the rules or the network.

## 6. Unresolved / limits (please read)

1. **Rules not executed.** Before going live run the emulator checks in §9 (≈20 minutes).
2. **Stock can't be made tamper-proof from the browser alone.** A *signed-in staff account* using developer tools can still change a stock figure within `[0,total]`. Every change is traceable (ledger, movements, audit), but full protection needs a Cloud Function (Blaze plan). Fine for a trusted barangay team; not for untrusted users.
3. **Public registration can be spammed** (anyone can create a pending record). Mitigations: pending records change nothing; duplicates are flagged; strong recommendation: enable **App Check** (reCAPTCHA) — not done here.
4. **Recovery code ≈ 40 bits + name** with no rate limit. Reasonable for this use; App Check helps.
5. Staff password reset by email doesn't work (accounts use `username@relieftrack.local`). Reset in Console → Authentication. Removing a staff member removes access, but the Auth account stays until you delete it in the Console.
6. No "void a claim" and no event editing (only status changes) were added.
7. Residents revoked under the *old* code can't be recognised (the old code erased that fact) — they appear as "Pending". Review them.
8. AI answers were replaced by local analysis; a Claude-powered version needs a server-side proxy (never a key in the browser).
9. **Data Privacy Act:** the system now collects less (no ID photos) and hides private data, but you still need a privacy notice on the registration page, a retention policy, and a named data-protection contact. That is a policy task, not code.
10. Firebase SDK and `qrcodejs` still load from Google/cdnjs (version-pinned, no SRI).
11. Hosting config wasn't uploaded, so I did not change it (suggested headers in §10).
12. If Firebase rejects the `@relieftrack.local` login domain, change `STAFF_EMAIL_DOMAIN` at the top of `js/firebase.js` — and use the same value for every account.

## 7. Firebase Console steps (in this order)

1. **Back up:** Realtime Database → ⋮ → Export JSON. Keep it somewhere safe.
2. **Authentication → Sign-in method:** enable **Email/Password**. Do *not* enable Anonymous.
3. **Authentication → Settings → Authorized domains:** only your real domain(s) + `localhost` for testing.
4. **Create the first sysadmin (Console bypasses rules):**
   - Authentication → Users → *Add user*: email `yourname@relieftrack.local`, a long password. Copy the **User UID**.
   - Realtime Database → add `staff/<UID>` = `{ "name": "Your Name", "username": "yourname", "role": "sysadmin" }`.
5. Google Cloud Console → *APIs & Services → Credentials* → your Browser API key → **restrict to HTTP referrers** (your domain) and to: Identity Toolkit, Token Service, Firebase Realtime Database.
6. **Realtime Database → Rules:** paste `database.rules.json` → **Publish** (immediately before/after uploading the new site files — see the warning at the top).
7. Optional but recommended: **App Check** with reCAPTCHA v3 (monitor first, then enforce for Realtime Database).

No environment variables or secrets are needed. The `apiKey` in `firebase.js` is a public identifier; **never** put a service-account key or an AI API key in any file here.

## 8. After deploying — migrate your existing data (all optional, all non-destructive)

1. Log in as the sysadmin → **Users**. Ask each staff member to use *Request Access* with a new password; approve them and set roles. (Old `/admins` logins no longer work.)
2. **Reports → Import legacy distributions** — turns old "distributed" flags into a read-only event so history shows in the new reports (once only).
3. **Residents → 🔑 Issue QR** for existing households that want the new private QR / recovery code. Their **old QR codes keep working** (`ACCEPT_LEGACY_QR = true`). When everyone has new ones, set it to `false`.
4. Create distribution events (Events → items per household) and **▶ Start** one before scanning.
5. After confirming everything works for a week: delete the legacy `/admins` node (it holds plaintext passwords) and stop reusing any of those passwords anywhere.

## 9. Emulator checks to run before going live (NOT yet run)

`npm i -g firebase-tools` → `firebase emulators:start --only database,auth` and verify:
- Signed-out: can create `residents/{res_…}`, `portal/{token}`, `lookup/{hash}` **only** in pending shape (`eligible:false`, `idVerified:false`); cannot read `residents`, list `portal`/`lookup`, or write anything else; cannot overwrite existing records.
- A user with no `/staff` entry: no reads/writes anywhere except own `staffRequests/{uid}` create.
- `staff` role: can create a claim for an eligible resident in an **ongoing** event; second write to the same claim path is denied; claim denied for ineligible / revoked / non-ongoing; cannot approve, verify, delete, edit events/criteria/announcements; can only change inventory remaining within `[0,total]`; cannot read `auditTrail`.
- `admin`: can approve/verify/edit; cannot write `/staff`; cannot read `auditTrail`.
- `sysadmin`: can write `/staff`, read `auditTrail`, delete a claim.
- Audit/scan/movement entries: `uid` must equal `auth.uid`; timestamps must be server time; entries can't be edited.

## 10. Deployment

If you already use Firebase Hosting (public folder = this project folder):
```
firebase login
firebase use relieftrack-16eb8
firebase deploy --only database,hosting
```
Then test **the deployed URL** (not localhost) on a desktop and a phone: staff login, scanner permission prompt, register → QR → Find My QR.

Suggested `firebase.json` headers (starting point — test in the browser, switch CSP to report-only first if unsure):
```json
"headers": [{ "source": "**", "headers": [
  { "key": "Strict-Transport-Security", "value": "max-age=31536000; includeSubDomains" },
  { "key": "X-Content-Type-Options", "value": "nosniff" },
  { "key": "Referrer-Policy", "value": "no-referrer" },
  { "key": "Permissions-Policy", "value": "camera=(self), microphone=(), geolocation=()" },
  { "key": "Content-Security-Policy", "value": "default-src 'self'; script-src 'self' https://www.gstatic.com https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https://*.googleapis.com https://*.firebasedatabase.app wss://*.firebasedatabase.app; frame-src https://relieftrack-16eb8.firebaseapp.com; object-src 'none'; base-uri 'self'" }
]}]
```

## 11. Backup & recovery checklist
- [ ] Export JSON before deploying, and weekly (or enable scheduled backups on the Blaze plan).
- [ ] Keep the last 4 exports off the computer that runs the system.
- [ ] Practise one restore into a **test** Firebase project (Import JSON) — never first on production.
- [ ] Keep the sysadmin password + a second sysadmin account (the UI refuses to remove the last one).
- [ ] After any staff leaves: remove their access (Users) and delete their Auth account in the Console.

## 12. Production-readiness checklist
- [ ] Emulator rule checks (§9) all pass
- [ ] Backup exported; sysadmin created; rules published together with the new site
- [ ] Default/old passwords retired; `/admins` deleted after verification
- [ ] API key restricted by referrer; authorized domains trimmed; App Check considered
- [ ] Deployed site tested on desktop + phone (login, scan with real QR, duplicate scan, low stock, offline banner)
- [ ] One full dress rehearsal: register → verify ID → approve → start event → scan → duplicate → stock check → report
- [ ] Privacy notice + retention policy + data-protection contact in place
- [ ] Staff trained on: "Start event first", "Verify ID in person", "uncertain result → scan again"

---
## UI/UX redesign (landing · resident dashboard · admin dashboard)

Presentation-only. Same seal, same green palette, same Firebase/local data layer, same auth, same element IDs.

- `index.html` rewritten as a public landing page (Home, About, How It Works, Features, FAQ, Login menu, Get Started, footer). Live announcements still load into `#pubAnnList`.
- `qr-display.html` is now the **Resident Dashboard**: sidebar + views (Dashboard, My Profile, My QR Code, Claim History, Announcements, Eligibility). New `js/resident-ui.js` only switches views and reads values already rendered. Residents still reach only their own record via their portal token.
- `dashboard.html` is the **Admin Dashboard**: sidebar, top bar with signed-in user, KPI cards, 7-day Distribution Overview chart (drawn from existing scan logs). All sections/IDs unchanged; role gating still in `dashboard.js`.
- `staff-login.html` / `resident-register.html`: light skin only (`body.auth`).
- `css/style.css`: redesign layer appended at the end (original backed up outside the project).
- Small additive JS: `index.js` (landing menu), `resident-register.js` (`#find` deep link), `dashboard.js` (user chip, chart, plain role labels), `qr-display.js` (text colours for light theme, one class hook).

---
## Improvements round (phone recovery · inventory · APPROVE ALL · event targets · purok population)

- **Resident recovery** now uses full name + registered mobile number (no recovery code anywhere). The public `/lookup` index stores only `SHA-256(name + number)`. Existing households are migrated automatically the first time an **admin/sysadmin opens the dashboard** (staff-role logins cannot write `/lookup`). Households without a valid mobile number or QR token must be fixed/reissued by staff (**Reissue QR**).
  Security note: name + phone is weaker than a random code. A browser-side lockout (5 tries / 15 min) and one generic error message are included, but real protection against guessing needs server-side rate limiting or an SMS one-time code (e.g. with the SMS add-on + App Check).
- **Inventory**: Expiration Date and Batch/Lot removed from the form, KPI cards, filters, table, restock prompt and data functions. Old values in existing records are ignored and are dropped the next time an item is restocked; the database rules still tolerate those two legacy fields on purpose.
- **APPROVE ALL** (was Bulk Approve): confirmation, success message, only pending households (approved / revoked / ID-rejected are never reprocessed).
- **Events**: target checklists keep **All** and the individual boxes in sync; options now come from one list shared with registration (the old list contained sitios nobody could register under). Events can be edited (**Edit**), and saved targets are shown again when editing.
- **Resident Population by Purok** on the admin dashboard, counted live from `/residents`; admins can move a household with **Purok** in the Beneficiaries table.

---
## Purok 1–5 · Expiration Date · AI Insights
See **AI-INSIGHTS-SETUP.md**. Summary: purok choices are limited to Purok 1–5 everywhere; Inventory has Expiration Date again (no Batch/Lot) with Expired / Expiring Soon / Good monitoring; new Admin **AI Insights** with five printable/PDF reports (verified statistics + rule-based checks + validated AI observations via a Cloud Function that keeps the API key on the server). Database: no new fields; one server-only rules path (`aiRateLimits`).
