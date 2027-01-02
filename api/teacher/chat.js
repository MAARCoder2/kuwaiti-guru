import { verifyFirebaseRequest, extractByoGeminiKey } from '../_lib/auth.js';
import {
  FREE_TURNS_LIMIT,
  isQuotaStoreConfigured,
  getQuotaStatus,
  chargeTurnAtomically,
  acquireInflightGuard,
  releaseInflightGuard,
} from '../_lib/quota.js';
import {
  buildServerSystemPrompt,
  callServerGeminiTeacher,
  callServerIeltsEval,
} from '../_lib/gemini.js';
import { isHallucinatedTranscript, stripTimestampArtifacts } from '../../src/lib/textSafety.js';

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
  } = body;

  const byoKey = extractByoGeminiKey(req);
  const useServerKey = !byoKey;
  const apiKey = byoKey || process.env.GEMINI_API_KEY || '';

  if (!apiKey) {
    return res.status(503).json({ error: 'SERVER_KEY_NOT_CONFIGURED' });
  }

  let inflightAcquired = false;

  try {
    // Enforce 30 lifetime free turns ONLY when using the server's GEMINI_API_KEY
    if (useServerKey) {
      if (!isQuotaStoreConfigured()) {
        return res.status(503).json({
          error: 'QUOTA_STORE_NOT_CONFIGURED',
          message: 'Upstash Redis environment variables are required for server quota enforcement.',
        });
      }
      const currentQuota = await getQuotaStatus(user.uid);
      if (currentQuota.freeTurnsUsed >= FREE_TURNS_LIMIT) {
        return res.status(402).json({
          error: 'FREE_QUOTA_EXHAUSTED',
          freeTurnsUsed: FREE_TURNS_LIMIT,
          freeTurnsLimit: FREE_TURNS_LIMIT,
          remaining: 0,
        });
      }
      // Concurrent 29/30 race guard: serialize requests near the lifetime cap
      if (currentQuota.freeTurnsUsed >= FREE_TURNS_LIMIT - 2) {
        inflightAcquired = await acquireInflightGuard(user.uid, 20);
        if (!inflightAcquired) {
          return res.status(429).json({
            error: 'TURN_IN_FLIGHT',
            message: 'আগের উত্তরটি এখনো তৈরি হচ্ছে—একটু অপেক্ষা করুন।',
          });
        }
      }
    }

    // Metered IELTS Speaking Mock Band Evaluation (requires BYO key or consumes 1 valid turn on server key)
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
        const chargeRes = await chargeTurnAtomically(user.uid, safeTurnId);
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
      return res.status(200).json({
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

    // Guard against absurdly huge payloads (~6MB base64 max)
    if (cleanAudio.length > 6 * 1024 * 1024) {
      return res.status(413).json({ error: 'AUDIO_TOO_LARGE' });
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

    // NEVER decrement free turns on 429, invalid API key, empty output, timeout, or server error!
    if (!aiResult.ok || !aiResult.banglaReply) {
      const status =
        aiResult.status === 429 ? 429 : aiResult.status === 401 || aiResult.status === 403 ? 401 : 502;
      return res.status(status).json({
        ok: false,
        error: aiResult.error || 'AI_TEACHER_ERROR',
        llmFailReason: aiResult.llmFailReason || '',
        llmAttempts: aiResult.llmAttempts || 0,
      });
    }

    // NEVER charge quota for hallucinated timestamp transcripts or unclear audio!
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
      const chargeRes = await chargeTurnAtomically(user.uid, safeTurnId);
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

    return res.status(200).json({
      ...aiResult,
      turnId: safeTurnId,
      ...(quota ? { quota } : {}),
    });
  } catch (err) {
    return res.status(503).json({ error: err.message || 'Quota check failed' });
  } finally {
    if (inflightAcquired) {
      await releaseInflightGuard(user.uid);
    }
  }
}
