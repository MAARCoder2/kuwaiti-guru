import { verifyFirebaseRequest, extractByoGeminiKey } from '../_lib/auth.js';
import { isQuotaStoreConfigured, consumeTtsTicket, restoreTtsTicket } from '../_lib/quota.js';
import { callServerGeminiTtsStream, DEFAULT_TUTOR_VOICE, DEFAULT_TTS_STYLE } from '../_lib/gemini.js';

/**
 * Streaming TTS endpoint (NDJSON of headerless 24 kHz audio/l16 PCM chunks).
 * Consumes the exact same one-time quota:tts_ticket:{uid}:{turnId} as /api/teacher/tts
 * so users cannot abuse free server TTS after 30/30 lifetime turns.
 * If Gemini fails upstream before sending any audio, the ticket is briefly restored
 * so the client's unary /api/teacher/tts fallback works seamlessly.
 */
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

  const controller = new AbortController();
  const handleClose = () => {
    if (!res.writableEnded) controller.abort();
  };
  res.on?.('close', handleClose);

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let emittedChunks = 0;
  const writeEvent = (obj) => {
    if (res.writableEnded || controller.signal.aborted) return;
    try {
      res.write(`${JSON.stringify(obj)}\n`);
    } catch {}
  };

  try {
    const streamRes = await callServerGeminiTtsStream({
      apiKey,
      text: cleanText,
      voiceName,
      style,
      arabicOnly,
      preferredModel: ttsModel,
      signal: controller.signal,
      onChunk: ({ base64, mimeType, model }) => {
        emittedChunks += 1;
        writeEvent({ t: 'chunk', b64: base64, mime: mimeType, model });
      },
    });

    if (streamRes.ok && emittedChunks > 0) {
      writeEvent({ t: 'done', model: streamRes.model, ttsMs: streamRes.ttsMs, chunks: emittedChunks });
    } else if (!streamRes.aborted) {
      if (useServerKey && emittedChunks === 0) {
        await restoreTtsTicket(user.uid, turnId, 60);
      }
      writeEvent({
        t: 'error',
        status: streamRes.status || 502,
        error: streamRes.error || 'TTS_STREAM_FAILED',
      });
    }
  } catch (err) {
    if (!controller.signal.aborted) {
      if (useServerKey && emittedChunks === 0) {
        await restoreTtsTicket(user.uid, turnId, 60);
      }
      writeEvent({ t: 'error', status: 502, error: err?.message || 'TTS_STREAM_FAILED' });
    }
  } finally {
    res.off?.('close', handleClose);
    if (!res.writableEnded) {
      try {
        res.end();
      } catch {}
    }
  }
}
