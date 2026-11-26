# ReliefTrack — AI Insights: setup, safeguards, deployment

## What it is
**Admin Dashboard → AI Insights** shows live data totals and generates five reports (Beneficiary Summary, Inventory Status, Relief Distribution, Purok Distribution, Overall Performance) with **Generate AI Report**, then **Print** or **Download PDF**. Every report has three clearly separated parts:
1. **Database statistics (verified)** – counted by code straight from the database (`js/report-stats.js`). Never produced by AI.
2. **Automatic checks (rule-based)** – deterministic warnings (expired / expiring / out-of-stock items, possible shortages for planned distributions, purok coverage gaps, pending approvals…). Also not AI.
3. **AI observations & recommendations** – written by Claude from the statistics only, labelled as AI, and validated by the server.

## IMPORTANT — local mode vs. online
The build you uploaded runs in **local mode** (no Firebase project), so there is no server to hold an API key. In local mode the page works and reports are generated **with sections 1 and 2 only**; section 3 says plainly that the AI service is not connected. Nothing is faked. To get AI text you need the online Firebase project (see `SMS-SETUP.md`/`CHANGES-AND-DEPLOYMENT.md` for restoring the Firebase SDK + config) **plus** `firebase-functions-compat.js` (same version as the other Firebase scripts) in `dashboard.html`.

## Safeguards (all enforced on the server, `functions/ai-core.js`)
- **Key security:** the Anthropic key is a Secret Manager secret (`ANTHROPIC_API_KEY`); it is only placed in the request header to Anthropic, never returned, logged, stored, or present in any frontend file.
- **Access:** only `admin` / `sysadmin` (role read from `staff/{uid}`) may call it.
- **No client-supplied figures:** the browser sends only a report *type*. The server reads the database itself.
- **Privacy:** the model receives aggregates only (counts, totals, item names, event titles). No resident names, addresses, contact numbers, ids or QR tokens exist in the data sent, in the AI output, or in the PDF.
- **No invented statistics:** each AI sentence is checked – any sentence containing a number that is not in the data it was given (or containing a link/e-mail) is dropped and counted ("N statement(s) were removed").
- **Insufficient data:** if a section has no data (e.g. no households, no inventory) the model is **not called**; the report states "Insufficient data". Trends are only discussed when there are ≥5 claims on ≥2 days.
- **Prompt injection:** item/event names are sanitised; the prompt treats them as data; output is schema- and number-validated.
- **Limits:** 10 reports per admin per hour and 200 per day (`AI_HOURLY_LIMIT`, `AI_DAILY_CAP`). AI failures (timeout, provider error, rate limit) never block the report: sections 1 and 2 are still produced and the reason is shown.
- **Read-only:** the function never writes resident, inventory or distribution records. Generating a report adds one `GENERATE_REPORT` line to the activity log.

## Setup
1. Create an Anthropic API account (console.anthropic.com), add credit, create an **API key**.
2. Firebase project on the **Blaze** plan (Cloud Functions + Secret Manager).
3. Deploy:
```bash
cd functions && npm install && cd ..
firebase functions:secrets:set ANTHROPIC_API_KEY      # paste the key when asked
cp functions/.env.example functions/.env              # optional: AI_MODEL, limits
firebase deploy --only functions,database             # database = publish database.rules.json (adds server-only aiRateLimits)
```
`npm run sync-stats` (runs automatically before deploy) copies `js/report-stats.js` into `functions/` – the two files must stay identical (a test enforces it).
4. `AI_MODEL` defaults to `claude-sonnet-4-6`; set any model ID available to your account. Region `asia-southeast1` (`AI_REGION` in `js/firebase.js`, `REGION` in `functions/index.js` – keep in sync).
5. If you also deploy the earlier SMS functions, merge the two `index.js` exports into one `functions/index.js`.
6. Recommended: enable Firebase **App Check** and `enforceAppCheck: true` on the callable.

## What the AI cannot guarantee
Numbers are verified; wording and judgement are not. A sentence can still be misleading even when every number in it is correct. That is why reports label AI text as advisory and say officials must review it.

## Other changes in this update
- **Purok 1–5 only** (registration, events create/edit, Beneficiaries filter, change-purok, population panel, reports). Existing records with another value (e.g. an old sitio) are **not changed automatically**; they appear under "No valid purok" with a notice and a filter so an admin can assign Purok 1–5. The security rules were left tolerant so old records stay writable.
- **Expiration Date restored** (add, edit, restock; Expired / Expiring Soon ≤30 days / Good; KPI cards, filter, colour badges). **No Batch/Lot.** Old batch values are ignored and dropped when an item is restocked.

## Testing
`cd tests && npm test` → logic 37, pages 45, ai 21 (103). Also exercised in Chromium: purok dropdowns, expiry statuses/filters/edit, AI Insights page, real PDF download (`qpdf --check`, `pdftotext`, `pypdf`), print output, phone layout.
**Not tested:** a real Anthropic call (the model is stubbed in tests), deploying/running the Cloud Function (`functions/index.js` is syntax-checked only), Firebase Emulator, publishing the rules, a real phone/printer.
