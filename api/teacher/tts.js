import { verifyFirebaseRequest, extractByoGeminiKey } from '../_lib/auth.js';
import { isQuotaStoreConfigured, consumeTtsTicket } from '../_lib/quota.js';
import { callServerGeminiTts, DEFAULT_TUTOR_VOICE, DEFAULT_TTS_STYLE } from '../_lib/gemini.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  let user;
  try {
    user = await verifyFirebaseRequest(req);
  } catch (err) {
    return res.status(err.statusCode || 401).json({ error: err.message || 'Unauthorized' });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const {
    text = '',
    turnId = '',
    voiceName = DEFAULT_TUTOR_VOICE,
    style = DEFAULT_TTS_STYLE,
    arabicOnly = false,
    ttsModel = '',
  } = body;

  const cleanText = String(text || '').trim().slice(0, 700);
  if (!cleanText) {
    return res.status(400).json({ error: 'MISSING_TEXT' });
  }

  const byoKey = extractByoGeminiKey(req);
  const useServerKey = !byoKey;
  const apiKey = byoKey || process.env.GEMINI_API_KEY || '';

  if (!apiKey) {
    return res.status(503).json({ error: 'SERVER_KEY_NOT_CONFIGURED' });
  }

  // Strictly consume one-time 120s ticket when using server key (prevents free TTS abuse after 30/30!)
  if (useServerKey) {
    if (!isQuotaStoreConfigured()) {
      return res.status(503).json({ error: 'QUOTA_STORE_NOT_CONFIGURED' });
    }
    try {
      const validTicket = await consumeTtsTicket(user.uid, turnId);
      if (!validTicket) {
        return res.status(403).json({ error: 'INVALID_OR_EXPIRED_TTS_TICKET' });
      }
    } catch (err) {
      return res.status(503).json({ error: err.message || 'Ticket verification failed' });
    }
  }

  const ttsRes = await callServerGeminiTts({
    apiKey,
    text: cleanText,
    voiceName,
    style,
    arabicOnly,
    preferredModel: ttsModel,
  });

  if (!ttsRes.ok) {
    const status = ttsRes.status === 429 ? 429 : ttsRes.status === 401 || ttsRes.status === 403 ? 401 : 502;
    return res.status(status).json({
      ok: false,
      error: ttsRes.error || 'TTS_FAILED',
    });
  }

  return res.status(200).json(ttsRes);
}
