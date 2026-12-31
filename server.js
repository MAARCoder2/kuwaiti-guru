import express from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { verifyFirebaseRequest, extractByoGeminiKey } from './api/_lib/auth.js';
import {
  FREE_TURNS_LIMIT,
  isQuotaStoreConfigured,
  getQuotaStatus,
  chargeTurnAtomically,
  consumeTtsTicket,
} from './api/_lib/quota.js';
import {
  buildServerSystemPrompt,
  callServerGeminiTeacher,
  callServerGeminiTts,
  DEFAULT_TUTOR_VOICE,
  DEFAULT_TTS_STYLE,
} from './api/_lib/gemini.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '8mb' }));

if (!isQuotaStoreConfigured()) {
  console.warn(
    '[Kuwaiti Guru] Warning: UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are not set locally. Server-managed 30 free turns quota endpoints will return 503 until configured (BYO Gemini keys still work).'
  );
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'kuwaiti-guru',
    quotaStoreConfigured: isQuotaStoreConfigured(),
    freeTurnsLimit: FREE_TURNS_LIMIT,
    timestamp: Date.now(),
  });
});

async function requireAuth(req, res, next) {
  try {
    req.user = await verifyFirebaseRequest(req);
    return next();
  } catch (err) {
    return res.status(err.statusCode || 401).json({ error: err.message || 'Unauthorized' });
  }
}

app.get('/api/quota', requireAuth, async (req, res) => {
  if (!isQuotaStoreConfigured()) {
    return res.status(503).json({
      error: 'QUOTA_STORE_NOT_CONFIGURED',
      freeTurnsLimit: FREE_TURNS_LIMIT,
      role: req.user.role,
    });
  }
  try {
    const quota = await getQuotaStatus(req.user.uid);
    return res.json({ ok: true, ...quota, role: req.user.role });
  } catch (err) {
    return res.status(503).json({ error: err.message || 'Quota lookup failed' });
  }
});

app.post('/api/teacher/chat', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const {
      turnId = '',
      spaceId = 'bn__ar-kw',
      message = '',
      audioBase64 = '',
      audioMimeType = 'audio/webm',
      languageFocus = 'bn',
      dayNumber = 1,
      phraseId = '',
      mode = 'voice_lesson',
      recentTurns = [],
      profileSnapshot = null,
      progressSummary = [],
    } = req.body || {};

    const cleanMessage = String(message || '').trim().slice(0, 1000);
    const cleanAudio = String(audioBase64 || '').trim();
    if (!cleanMessage && !cleanAudio) {
      return res.status(400).json({ error: 'EMPTY_INPUT' });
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
      const currentQuota = await getQuotaStatus(uid);
      if (currentQuota.freeTurnsUsed >= FREE_TURNS_LIMIT) {
        return res.status(402).json({
          error: 'FREE_QUOTA_EXHAUSTED',
          freeTurnsUsed: FREE_TURNS_LIMIT,
          freeTurnsLimit: FREE_TURNS_LIMIT,
          remaining: 0,
        });
      }
    }

    const systemPrompt = buildServerSystemPrompt({
      spaceId,
      profileSnapshot,
      progressSummary,
      dayNumber,
      phraseId,
      mode,
    });

    const aiResult = await callServerGeminiTeacher({
      apiKey,
      systemPrompt,
      recentTurns,
      userMessage: cleanMessage,
      audioBase64: cleanAudio,
      audioMimeType,
      languageFocus,
    });

    if (!aiResult.ok || !aiResult.banglaReply) {
      const status = aiResult.status === 429 ? 429 : aiResult.status === 401 || aiResult.status === 403 ? 401 : 502;
      return res.status(status).json({ ok: false, error: aiResult.error || 'AI_TEACHER_ERROR' });
    }

    const safeTurnId = String(turnId || `t_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 96);
    let quota = null;
    if (useServerKey) {
      const chargeRes = await chargeTurnAtomically(uid, safeTurnId);
      if (chargeRes.exhausted) {
        return res.status(402).json({
          error: 'FREE_QUOTA_EXHAUSTED',
          freeTurnsUsed: FREE_TURNS_LIMIT,
          freeTurnsLimit: FREE_TURNS_LIMIT,
          remaining: 0,
        });
      }
      quota = {
        freeTurnsLimit: chargeRes.freeTurnsLimit,
        freeTurnsUsed: chargeRes.freeTurnsUsed,
        remaining: chargeRes.remaining,
      };
    }

    return res.json({
      ...aiResult,
      turnId: safeTurnId,
      ...(quota ? { quota } : {}),
    });
  } catch (err) {
    console.error('Teacher chat error:', err);
    return res.status(500).json({ error: 'Internal teacher error' });
  }
});

app.post('/api/teacher/tts', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const {
      text = '',
      turnId = '',
      voiceName = DEFAULT_TUTOR_VOICE,
      style = DEFAULT_TTS_STYLE,
      arabicOnly = false,
    } = req.body || {};

    const cleanText = String(text || '').trim().slice(0, 700);
    if (!cleanText) return res.status(400).json({ error: 'MISSING_TEXT' });

    const byoKey = extractByoGeminiKey(req);
    const useServerKey = !byoKey;
    const apiKey = byoKey || process.env.GEMINI_API_KEY || '';
    if (!apiKey) return res.status(503).json({ error: 'SERVER_KEY_NOT_CONFIGURED' });

    if (useServerKey) {
      if (!isQuotaStoreConfigured()) {
        return res.status(503).json({ error: 'QUOTA_STORE_NOT_CONFIGURED' });
      }
      const validTicket = await consumeTtsTicket(uid, turnId);
      if (!validTicket) {
        return res.status(403).json({ error: 'INVALID_OR_EXPIRED_TTS_TICKET' });
      }
    }

    const ttsRes = await callServerGeminiTts({
      apiKey,
      text: cleanText,
      voiceName,
      style,
      arabicOnly,
    });
    if (!ttsRes.ok) {
      const status = ttsRes.status === 429 ? 429 : ttsRes.status === 401 || ttsRes.status === 403 ? 401 : 502;
      return res.status(status).json({ ok: false, error: ttsRes.error || 'TTS_FAILED' });
    }
    return res.json(ttsRes);
  } catch (err) {
    console.error('Teacher TTS error:', err);
    return res.status(500).json({ error: 'Internal TTS error' });
  }
});

// Serve built Vite SPA
const distPath = path.join(__dirname, 'dist');
app.use(express.static(distPath));

app.get('*', (_req, res) => {
  const indexHtml = path.join(distPath, 'index.html');
  if (fs.existsSync(indexHtml)) {
    res.sendFile(indexHtml);
  } else {
    res.status(200).send('Kuwaiti Guru is building...');
  }
});

const port = Number(process.env.PORT) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
app.listen(port, host, () => {
  console.log(`Kuwaiti Guru server running at http://localhost:${port}`);
});
