# ReliefTrack Offline & Multi-Device Field Mode

## Architecture Overview
- **`manifest.json`** — PWA install metadata (`standalone` display, icon, theme color).
- **`service-worker.js`** (`relieftrack-shell-v4`) — Precaches all HTML entry points, vendor QR/PDF/UI scripts, and maps extensionless Netlify Pretty URLs (`/dashboard`, `/resident-register`, `/staff-login`, `/qr-display`) while bypassing `/api/` and `/.netlify/` endpoints.
- **`js/offline.js`** — IndexedDB adapter (`relieftrack-offline-v2`) with in-memory fallback when IndexedDB is absent, hierarchical collection-to-child snapshot resolution, persistent `deviceId` (`relieftrack_device_id`), `prepareFieldCache(eventId)`, `queue`, `conflicts`, and `history` stores.
- **`netlify.toml` + `netlify/functions/` (`send-sms.mjs`, `ai-report.mjs`, `scan-id.mjs`)** — Bridges `/api/*` server endpoints cleanly on Netlify via `api/_netlify.js`.

## Field Workflow (Multiple Devices / Intermittent Signal)
1. **Before leaving Barangay Hall (Online):**
   - Sign in as Staff/Admin on each distribution device.
   - Select the active ongoing event in **Scan & Distribute** and click **⬇ Prepare Offline Cache** (downloads `events`, `residents`, `inventory`, `eligibilityCriteria`, `claims/<eventId>`, and `staff/<uid>`).
2. **During Travel / Zero Connectivity:**
   - Reopening the installed PWA offline preserves the cached staff field profile (`localStorage` offline fallback, cleared on `staffLogout()` and strictly unused when online).
   - Scanning a resident QR (or clicking manual Distribute) validates `event.status`, `eligible`, `revoked`, `idVerified`, `targetGroup`, `targetPurok`, `targetSitio`, cached duplicate claims, local pending duplicates on the device, and cached local inventory minus queued items before queuing.
   - Queued operations record `deviceId`, unique `txId`, resident/event metadata, and `items`, displaying `⏳ Pending Sync` in the session scan log and **Offline Field Sync** table.
3. **When Reconnecting:**
   - Automatic (or manual **↻ Sync Pending**) replay executes atomic `claimRelief()` transactions on Firebase.
   - Accepted claims move to `history`.
   - **Multi-device duplicate claims or stock/eligibility rejections** are moved into the **`conflicts`** store and flagged in the **Sync Conflicts Requiring Physical Reconciliation** alert (`[↻ Retry]` / `[✓ Reconciled]`) instead of being silently discarded.
   - Permanent writes still require valid Firebase Auth credentials (`AUTH REQUIRED` status prompts staff to sign in before retrying without discarding queued records).

## Security & Limits
- Real inventory deduction and authoritative single-claim locks (`claims/{eid}/{rid}`) remain enforced server-side by Firebase Security Rules upon sync.
- Secrets (`OPENSMS_API_KEY`, `GEMINI_API_KEY`) must stay in `.env` (gitignored) or Netlify Environment Variables — never in `.env.example` or client JS.
