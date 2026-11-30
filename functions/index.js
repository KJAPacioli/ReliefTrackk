'use strict';
/**
 * ReliefTrack — Cloud Function for AI Insights (2nd gen).
 *
 * Secrets / config (NEVER in frontend code):
 *   GEMINI_API_KEY      Secret Manager secret   -> firebase functions:secrets:set GEMINI_API_KEY
 *   AI_MODEL            parameter (default gemini-2.5-flash)
 *   AI_HOURLY_LIMIT     parameter: AI reports per admin per hour (default 10)
 *   AI_DAILY_CAP        parameter: AI reports per day for the whole barangay (default 200)
 */
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret, defineString, defineInt } = require('firebase-functions/params');
const admin = require('firebase-admin');
const { createAiCore, AiError } = require('./ai-core');

admin.initializeApp();
const REGION = 'asia-southeast1';   // keep in sync with AI_REGION in js/firebase.js
const API_KEY = defineSecret('GEMINI_API_KEY');
const MODEL = defineString('AI_MODEL', { default: 'gemini-2.5-flash' });
const HOURLY = defineInt('AI_HOURLY_LIMIT', { default: 10 });
const DAILY = defineInt('AI_DAILY_CAP', { default: 200 });

exports.generateAiReport = onCall({ region: REGION, secrets: [API_KEY], maxInstances: 3, timeoutSeconds: 120, memory: '512MiB', cors: true }, async (req) => {
  try {
    const core = createAiCore({ db: admin.database(), fetch: (...a) => fetch(...a),
      config: { apiKey: API_KEY.value(), model: MODEL.value(), hourlyLimit: HOURLY.value(), dailyCap: DAILY.value() } });
    return await core.generateAiReport({ auth: req.auth }, req.data);
  } catch (e) {
    if (e instanceof AiError) throw new HttpsError(e.code, e.message);
    console.error('AI report failure:', e && e.message);          // never log request data or the key
    throw new HttpsError('internal', 'Something went wrong while building the report.');
  }
});
