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
  restoreTtsTicket,
  acquireInflightGuard,
  releaseInflightGuard,
} from './api/_lib/quota.js';
import {
  buildServerSystemPrompt,
  callServerGeminiTeacher,
  callServerIeltsEval,
  callServerGeminiTts,
  callServerGeminiTtsStream,
  DEFAULT_TUTOR_VOICE,
  DEFAULT_TTS_STYLE,
} from './api/_lib/gemini.js';
import { isHallucinatedTranscript, stripTimestampArtifacts } from './src/lib/textSafety.js';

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
  let inflightAcquired = false;
  const uid = req.user.uid;
  try {
    const {
      action = 'chat',
      turnId = '',
      spaceId = 'bn__ar-kw',
      message = '',
      audioBase64 = '',
      audioMimeType = 'audio/webm',
      languageFocus = 'bn',
      speedMode = 'fast',
      dayNumber = 1,
      phraseId = '',
      mode = 'voice_lesson',
      recentTurns = [],
      profileSnapshot = null,
      progressSummary = [],
      ieltsMeta = null,
      transcripts = [],
      accent = 'british',
      targetBand = 7.0,
      mockType = 'taster',
      topic = 'IELTS Speaking Mock',
    } = req.body || {};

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
      if (currentQuota.freeTurnsUsed >= FREE_TURNS_LIMIT - 2) {
        inflightAcquired = await acquireInflightGuard(uid, 20);
        if (!inflightAcquired) {
          return res.status(429).json({
            error: 'TURN_IN_FLIGHT',
            message: 'আগের উত্তরটি এখনো তৈরি হচ্ছে—একটু অপেক্ষা করুন।',
          });
        }
      }
    }

    if (action === 'ielts_eval') {
      const safeTurnId = String(turnId || `eval_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 96);
      const evalRes = await callServerIeltsEval({
        apiKey,
        transcripts: Array.isArray(transcripts) ? transcripts : [],
        accent,
        targetBand,
        mockType,
        topic,
      });
      if (!evalRes.ok || !evalRes.report) {
        const status = evalRes.status === 429 ? 429 : evalRes.status === 401 || evalRes.status === 403 ? 401 : 502;
        return res.status(status).json({ ok: false, error: evalRes.error || 'IELTS_EVAL_FAILED' });
      }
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
        ok: true,
        report: evalRes.report,
        model: evalRes.model,
        ...(quota ? { quota } : {}),
      });
    }

    const cleanMessage = String(message || '').trim().slice(0, 1000);
    const cleanAudio = String(audioBase64 || '').trim();
    if (!cleanMessage && !cleanAudio) {
      return res.status(400).json({ error: 'EMPTY_INPUT' });
    }

    const systemPrompt = buildServerSystemPrompt({
      spaceId,
      profileSnapshot,
      progressSummary,
      dayNumber,
      phraseId,
      mode,
      ieltsMeta,
    });

    const aiResult = await callServerGeminiTeacher({
      apiKey,
      systemPrompt,
      recentTurns,
      userMessage: cleanMessage,
      audioBase64: cleanAudio,
      audioMimeType,
      languageFocus,
      speedMode: speedMode === 'smart' ? 'smart' : 'fast',
      spaceId,
      ieltsMeta,
    });

    if (!aiResult.ok || !aiResult.banglaReply) {
      const status = aiResult.status === 429 ? 429 : aiResult.status === 401 || aiResult.status === 403 ? 401 : 502;
      return res.status(status).json({
        ok: false,
        error: aiResult.error || 'AI_TEACHER_ERROR',
        llmFailReason: aiResult.llmFailReason || '',
        llmAttempts: aiResult.llmAttempts || 0,
      });
    }

    if (cleanAudio) {
      const cleanedTranscript = stripTimestampArtifacts(aiResult.userTranscript || '');
      if (aiResult.audioUnclear === true || isHallucinatedTranscript(aiResult.userTranscript || '') || !cleanedTranscript) {
        return res.status(422).json({
          ok: false,
          error: 'AUDIO_UNCLEAR',
          quotaCharged: false,
          message: 'শুরুটা পরিষ্কার শোনা যায়নি — একটু থেমে আরেকবার বলুন।',
          llmMs: aiResult.llmMs || 0,
          llmModel: aiResult.model || '',
        });
      }
      aiResult.userTranscript = cleanedTranscript;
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
  } finally {
    if (inflightAcquired) {
      await releaseInflightGuard(uid);
    }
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
      ttsModel = '',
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
      preferredModel: ttsModel,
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

app.post('/api/teacher/tts-stream', requireAuth, async (req, res) => {
  const uid = req.user.uid;
  const {
    text = '',
    turnId = '',
    voiceName = DEFAULT_TUTOR_VOICE,
    style = DEFAULT_TTS_STYLE,
    arabicOnly = false,
    ttsModel = '',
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
    try {
      const validTicket = await consumeTtsTicket(uid, turnId);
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
  res.on('close', handleClose);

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
        await restoreTtsTicket(uid, turnId, 60);
      }
      writeEvent({ t: 'error', status: streamRes.status || 502, error: streamRes.error || 'TTS_STREAM_FAILED' });
    }
  } catch (err) {
    if (!controller.signal.aborted) {
      if (useServerKey && emittedChunks === 0) {
        await restoreTtsTicket(uid, turnId, 60);
      }
      writeEvent({ t: 'error', status: 502, error: err?.message || 'TTS_STREAM_FAILED' });
    }
  } finally {
    res.off('close', handleClose);
    if (!res.writableEnded) res.end();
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
