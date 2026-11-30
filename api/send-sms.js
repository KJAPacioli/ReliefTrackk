'use strict';
/**
 * Vercel Serverless Endpoint: SMS Notification Dispatcher via OpenSMS (opensms.dev)
 *
 * Designed for Barangay Sta. Fe's single Android phone + registered DITO SIM gateway:
 *  - Verifies caller Firebase ID Token and enforces `admin` / `sysadmin` role in `/staff/{uid}`;
 *  - Normalizes Philippine mobile numbers (`09XXXXXXXXX`, `639XXXXXXXXX`, `9XXXXXXXXX`) to `+639XXXXXXXXX`;
 *  - Keeps `OPENSMS_API_KEY` solely in Vercel Environment Variables (`Authorization: Bearer ...` only);
 *  - Dispatches via `POST https://opensms.dev/api/v1/messages` with hourly & daily caps to protect SIM load.
 */
const { readJsonBody, createRateLimiter, createAuthHelpers } = require('./_auth');

const OPENSMS_API_URL = 'https://opensms.dev/api/v1/messages';

function normalizePHPhoneE164(phone) {
  var raw = String(phone == null ? '' : phone).replace(/[\s\-().]/g, '');
  if (!raw) return '';
  if (/^\+639\d{9}$/.test(raw)) return raw;
  if (/^639\d{9}$/.test(raw)) return '+' + raw;
  if (/^09\d{9}$/.test(raw)) return '+63' + raw.slice(1);
  if (/^9\d{9}$/.test(raw)) return '+63' + raw;
  return '';
}

function sanitizeSmsText(msg) {
  return String(msg == null ? '' : msg)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 480);
}

function createSmsHandler(deps) {
  deps = deps || {};
  var doFetch = deps.fetch || globalThis.fetch;
  var getKey = deps.getApiKey || function () { return process.env.OPENSMS_API_KEY || ''; };
  var smsEndpoint = deps.endpoint || OPENSMS_API_URL;
  var now = deps.now || function () { return Date.now(); };
  var hourlyLimit = deps.hourlyLimit || parseInt(process.env.SMS_HOURLY_LIMIT || '120', 10) || 120;
  var dailyCap = deps.dailyCap || parseInt(process.env.SMS_DAILY_CAP || '500', 10) || 500;
  var timeoutMs = deps.timeoutMs || 15000;
  var consumeLimit = createRateLimiter(now);
  var authH = createAuthHelpers(deps);

  return async function handler(req, res) {
    if (req.method === 'GET') {
      return res.status(200).json({
        ok: true,
        configured: !!String(getKey() || '').trim(),
        provider: 'opensms',
        endpoint: smsEndpoint
      });
    }
    if (req.method !== 'POST') {
      return res.status(405).json({ ok: false, code: 'method-not-allowed', error: 'Method not allowed.' });
    }

    var authRes = await authH.requireAdminStaff(
      req,
      'Sign in as Barangay Admin or Sysadmin to send SMS notifications.',
      'Only barangay administrators can send SMS notifications.'
    );
    if (authRes.errorStatus) {
      return res.status(authRes.errorStatus).json({ ok: false, code: authRes.code, error: authRes.error });
    }

    var body = await readJsonBody(req);
    var recipient = normalizePHPhoneE164(body && (body.to || body.recipient || body.phone));
    if (!recipient) {
      return res.status(400).json({ ok: false, code: 'invalid-argument', error: 'Enter a valid Philippine mobile number (09XXXXXXXXX or +639XXXXXXXXX).' });
    }
    var text = sanitizeSmsText(body && body.message);
    if (!text) {
      return res.status(400).json({ ok: false, code: 'invalid-argument', error: 'SMS message cannot be empty.' });
    }

    var tsNow = now();
    if (!consumeLimit('sms_hour_' + authRes.uid, hourlyLimit, 3600000)) {
      return res.status(429).json({ ok: false, code: 'resource-exhausted', error: 'Hourly SMS sending limit reached. Please wait before sending more messages.' });
    }
    var dayKey = 'sms_day_' + new Date(tsNow).toISOString().slice(0, 10).replace(/-/g, '');
    if (!consumeLimit(dayKey, dailyCap, 86400000)) {
      return res.status(429).json({ ok: false, code: 'resource-exhausted', error: 'Daily SMS sending cap reached to protect SIM load.' });
    }

    var apiKey = String(getKey() || '').trim();
    if (!apiKey) {
      return res.status(200).json({
        ok: true,
        sent: false,
        status: 'not_configured',
        provider: 'opensms',
        to: recipient,
        error: 'OPENSMS_API_KEY is not configured on the server.'
      });
    }

    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, timeoutMs);
    var resp;
    try {
      resp = await doFetch(smsEndpoint, {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'Authorization': 'Bearer ' + apiKey,
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        body: JSON.stringify({ to: recipient, message: text })
      });
    } catch (err) {
      clearTimeout(timer);
      return res.status(502).json({
        ok: false,
        sent: false,
        status: 'failed',
        code: err && err.name === 'AbortError' ? 'timeout' : 'network-error',
        provider: 'opensms',
        error: err && err.name === 'AbortError' ? 'OpenSMS gateway timed out.' : 'Could not reach OpenSMS gateway.'
      });
    }
    clearTimeout(timer);

    var rawBody = await resp.json().catch(function () { return null; });
    if (!resp.ok) {
      var detail = sanitizeSmsText(rawBody && (rawBody.error || rawBody.message));
      if (apiKey && detail) detail = detail.split(apiKey).join('[redacted]');
      return res.status(502).json({
        ok: false,
        sent: false,
        status: 'failed',
        code: 'provider-error',
        provider: 'opensms',
        error: 'OpenSMS returned HTTP ' + resp.status + (detail ? ' (' + detail + ')' : '.')
      });
    }

    var msgData = (rawBody && rawBody.data && typeof rawBody.data === 'object') ? rawBody.data : rawBody;
    return res.status(200).json({
      ok: true,
      sent: true,
      status: 'queued',
      provider: 'opensms',
      to: recipient,
      providerMessageId: String((msgData && msgData.id) || ''),
      providerStatus: String((msgData && msgData.status) || 'pending')
    });
  };
}

var defaultHandler = createSmsHandler();
defaultHandler.createSmsHandler = createSmsHandler;
defaultHandler.normalizePHPhoneE164 = normalizePHPhoneE164;
defaultHandler.sanitizeSmsText = sanitizeSmsText;
defaultHandler.OPENSMS_API_URL = OPENSMS_API_URL;
module.exports = defaultHandler;
