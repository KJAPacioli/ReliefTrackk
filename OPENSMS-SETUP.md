# OpenSMS Integration Guide for ReliefTrack

ReliefTrack integrates with **OpenSMS** ([https://opensms.dev](https://opensms.dev/dashboard/api-keys)) to turn an Android phone (e.g., with a DITO SIM) into your Barangay Sta. Fe SMS gateway for verification updates, relief distributions, and targeted SMS blasts.

---

## 1. Prerequisites & Phone Pairing

1. Install the **OpenSMS** Android app on the dedicated barangay Android phone and insert your active SIM (e.g., DITO SIM).
2. Sign in to the OpenSMS dashboard and generate an API key at:
   **https://opensms.dev/dashboard/api-keys**
3. Pair/connect the Android device in your OpenSMS dashboard so it appears online.
4. *(Optional)* If your OpenSMS account has multiple Android phones or a dual-SIM phone, note the **Device ID** (`OPENSMS_DEVICE_ID`) and **SIM Slot** (`OPENSMS_SIM_SLOT`, e.g., `0` or `1`).

---

## 2. Environment Variables (`.env`)

> **Security Rule:** Keep `OPENSMS_API_KEY` strictly in server environment variables (`.env` locally or Vercel Environment Variables in production). Never place API keys inside frontend JavaScript/HTML or Firebase Realtime Database `/systemConfig`.

Copy `.env.example` to `.env` in `ReliefTrackk-main`:

```env
OPENSMS_API_KEY=opensms_your_api_key_here
# Optional dual-device / dual-SIM routing:
# OPENSMS_DEVICE_ID=dev_xxxxx
# OPENSMS_SIM_SLOT=0
# Optional rate limits:
# SMS_HOURLY_LIMIT=60
# SMS_DAILY_CAP=500
# Optional Gemini AI key (for AI Reports / ID Scan):
# GEMINI_API_KEY=your_gemini_api_key_here
```

Note: `.gitignore` ignores `.env` and `.env.*` (while keeping `.env.example`) so secrets are never committed.

---

## 3. Running Locally (`dev-server.js`)

Because `/api/send-sms` runs as a Node serverless handler, simple static servers like `python -m http.server` return `404` for `/api/*`. Use the included zero-dependency local dev server instead:

```bash
npm run dev
# or directly:
node dev-server.js
```

This starts a local server on `http://localhost:3000` (loads `.env`, serves static HTML/JS/CSS, and routes `/api/send-sms`, `/api/ai-report`, and `/api/scan-id`).

---

## 4. Deploying to Vercel

1. Deploy the `ReliefTrackk-main` directory to **Vercel** (`vercel.json` is already configured with security headers and CSP).
2. In your Vercel project go to **Settings -> Environment Variables** and add:
   - `OPENSMS_API_KEY` (required)
   - `OPENSMS_DEVICE_ID` (optional)
   - `OPENSMS_SIM_SLOT` (optional)
   - `SMS_HOURLY_LIMIT` / `SMS_DAILY_CAP` (optional)
3. Redeploy so the serverless function `/api/send-sms` picks up the variables.
4. Keep Firebase Hosting CSP in sync if hosting static assets separately (`firebase.json` already allows `cdn.jsdelivr.net` for SweetAlert2).

---

## 5. Features Included in ReliefTrack

1. **Pending Verifications Auto-SMS & Test SMS (`#sec-pending-verifications`)**
   - Single **Approve**, **Reject ID**, **Reject Resident**, and **Bulk Approve** actions automatically send notifications via `/api/send-sms` -> `POST https://opensms.dev/api/v1/messages` with normalized `+639...` numbers.
   - Use the Test SMS box to verify your connected Android gateway before running blasts.
2. **SMS Blast & OpenSMS Gateway Tab (`#sec-sms`, Admin/SysAdmin only)**
   - Filter recipients by **Status**, **Purok**, **Sitio** (Sitio Oit, Sitio Ilong, Sitio Baliwet, etc.), **Beneficiary Category**, or select an **Upcoming Event**.
   - Duplicate phone numbers are automatically deduplicated so each SIM receives one copy.
   - Sends sequentially (~1.1s delay between messages to respect Android SMS gateway pacing) with live progress and **Cancel** support.
   - Click **📲 SMS** directly on any **Event** or **Announcement** card to pre-fill an SMS Blast.
3. **Delivery Status Tracking**
   - OpenSMS initially queues messages (`pending` -> `Queued (OpenSMS)`).
   - Click **↻ Refresh Status** (or the `↻` button on any queued row) to poll `GET /api/send-sms?messageId=<id>` -> `GET https://opensms.dev/api/v1/messages/{id}` and update logs to `Processing (OpenSMS)`, `Sent (OpenSMS)`, or `Failed`.
