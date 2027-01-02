import { getLanguagePack, DEFAULT_SPACE_ID } from '../../src/languagePacks/registry.js';
import {
  buildHardenedAudioPrompt,
  fetchWithTimeout,
  isHallucinatedTranscript,
  stripTimestampArtifacts,
  sanitizeDisplayText,
} from '../../src/lib/textSafety.js';
import { markModelCooldown, orderModelsByHealth } from '../../src/lib/modelHealth.js';
import { normalizeIeltsReport } from '../../src/lib/ieltsScoring.js';

// December 2026 active models — NO deprecated gemini-2.5-flash / gemini-2.0-flash / gemini-1.5-*
export const SERVER_CHAT_MODELS_FAST = [
  'gemini-3.5-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.8-flash',
  'gemini-4-hydrogen',
];

export const SERVER_CHAT_MODELS_SMART = [
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
];

export const SERVER_CHAT_MODELS = SERVER_CHAT_MODELS_FAST;

export const SERVER_TTS_MODELS = [
  'gemini-3.8-flash-tts',
  'gemini-3.8-flash-lite-tts',
  'gemini-3.1-flash-tts-preview',
];

export const DEFAULT_TUTOR_VOICE = 'Charon';
export const DEFAULT_TTS_STYLE = 'warm, friendly, clear tutor tone';

export function sanitizeIeltsMeta(raw = null) {
  if (!raw || typeof raw !== 'object') return null;
  const allowedModes = new Set(['taster', 'full_mock', 'pronunciation', 'voice_lesson', 'roleplay', 'revision']);
  const allowedAccents = new Set(['british', 'american', 'australian']);
  const practiceMode = allowedModes.has(String(raw.practiceMode || '').toLowerCase())
    ? String(raw.practiceMode).toLowerCase()
    : 'voice_lesson';
  const accent = allowedAccents.has(String(raw.accent || '').toLowerCase())
    ? String(raw.accent).toLowerCase()
    : 'british';
  return {
    practiceMode,
    accent,
    targetBand: Math.max(4, Math.min(9, Number(raw.targetBand) || 7.0)),
    mockPart: Math.max(1, Math.min(3, Math.round(Number(raw.mockPart) || 1))),
    mockTurn: Math.max(1, Math.min(20, Math.round(Number(raw.mockTurn) || 1))),
    mockMaxTurns: Math.max(1, Math.min(20, Math.round(Number(raw.mockMaxTurns) || (practiceMode === 'taster' ? 4 : 12)))),
    cueCardTopic: sanitizeDisplayText(String(raw.cueCardTopic || '')).slice(0, 200),
    targetSentence: sanitizeDisplayText(String(raw.targetSentence || '')).slice(0, 280),
    ipaFocus: sanitizeDisplayText(String(raw.ipaFocus || '')).slice(0, 140),
  };
}

export function resolveChatModelOrder(speedMode = 'fast', hasAudio = false) {
  // For short mixed audio turns, prefer gemini-3.8-flash LOW first for transcription accuracy
  if (hasAudio && speedMode !== 'lite_audio') {
    return SERVER_CHAT_MODELS_SMART;
  }
  return speedMode === 'smart' ? SERVER_CHAT_MODELS_SMART : SERVER_CHAT_MODELS_FAST;
}

export function resolveTtsModelOrder(preferredModel = '') {
  const clean = String(preferredModel || '').trim();
  const valid = clean && !/gemini-2\./i.test(clean) && /tts/i.test(clean);
  if (valid) {
    return [clean, ...SERVER_TTS_MODELS.filter((m) => m !== clean)];
  }
  return SERVER_TTS_MODELS;
}

function getThinkingConfig(model, preferMinimal = true) {
  const m = String(model || '').toLowerCase();
  // gemini-3.8-flash & gemini-4-hydrogen -> "LOW" (3.8-flash REJECTS "MINIMAL"!)
  if (m.includes('gemini-3.8-flash') || m.includes('gemini-4-hydrogen')) return { thinkingLevel: 'LOW' };
  if (m.includes('gemini-3.5-flash-lite') || m.includes('gemini-3.6-flash')) {
    return { thinkingLevel: preferMinimal ? 'MINIMAL' : 'LOW' };
  }
  if (/^gemini-(3\.[5-9]|4)/i.test(m)) return { thinkingLevel: 'LOW' };
  return null;
}

function stripBreakdown(text = '') {
  return String(text || '')
    .split(/\n\s*শব্দার্থ\s*:/)[0]
    .trim();
}

export function buildServerMultiTurnContents(
  recentTurns,
  userMessage,
  { audioBase64 = '', audioMimeType = 'audio/webm', languageFocus = 'bn', spaceId = DEFAULT_SPACE_ID, practiceMode = '' } = {}
) {
  const contents = [];
  const slice = (Array.isArray(recentTurns) ? recentTurns : []).slice(-4);
  const isIelts = String(spaceId || '').toLowerCase() === 'bn__en-ielts';

  for (const t of slice) {
    const role = t?.role === 'user' ? 'user' : 'model';
    let text = '';
    if (role === 'user') {
      text = stripBreakdown(t?.banglaText).slice(0, 260);
    } else {
      const base = stripBreakdown(t?.banglaText).slice(0, 320);
      const interruptedTag =
        t?.turnStatus === 'interrupted'
          ? ` [${isIelts ? 'Interrupted at' : 'ছাত্র মাঝপথে থামিয়েছে:'} ~${Math.round((Number(t.heardRatio) || 0) * 100)}%]`
          : '';
      const targetLine = t?.arabicHarakat ? `${isIelts ? 'Sample' : 'কুয়েতি'}: ${t.arabicHarakat}` : '';
      text = [base + interruptedTag, targetLine]
        .filter(Boolean)
        .join('\n');
    }
    if (!text) continue;
    if (contents.length > 0 && contents[contents.length - 1].role === role) {
      contents[contents.length - 1].parts[0].text += '\n' + text;
    } else {
      contents.push({ role, parts: [{ text }] });
    }
  }

  while (contents.length > 0 && contents[0].role !== 'user') {
    contents.shift();
  }

  if (audioBase64) {
    const audioPrompt = buildHardenedAudioPrompt(recentTurns, languageFocus, { spaceId, practiceMode });

    if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
      contents.push({ role: 'model', parts: [{ text: isIelts ? 'Go ahead, I am listening.' : 'জি, শুনছি।' }] });
    }
    contents.push({
      role: 'user',
      parts: [
        { inlineData: { mimeType: audioMimeType || 'audio/webm', data: audioBase64 } },
        { text: audioPrompt },
      ],
    });
    return contents;
  }

  const cleanUser = String(userMessage || '').trim().slice(0, 1000);
  if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
    contents[contents.length - 1].parts[0].text += '\n' + cleanUser;
  } else {
    contents.push({ role: 'user', parts: [{ text: cleanUser }] });
  }
  return contents;
}

function extractText(data) {
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const visible = parts.filter((p) => !p.thought && typeof p.text === 'string');
  return (visible.length ? visible : parts)
    .map((p) => p.text || '')
    .join('')
    .trim();
}

function safeParseJson(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {}
  const unfenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return JSON.parse(unfenced);
  } catch {}
  const start = unfenced.indexOf('{');
  const end = unfenced.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(unfenced.slice(start, end + 1));
    } catch {}
  }
  return null;
}

function normalizeWordBreakdown(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((w) => w && (w.ar || w.meaning))
    .slice(0, 10)
    .map((w) => ({
      ar: String(w.ar || '').slice(0, 60),
      arPlain: String(w.arPlain || w.ar || '').replace(/[\u064B-\u065F\u0670]/g, '').slice(0, 60),
      bn: String(w.bn || '').slice(0, 60),
      meaning: String(w.meaning || '').slice(0, 80),
    }));
}

export function buildServerSystemPrompt({
  spaceId = DEFAULT_SPACE_ID,
  profileSnapshot,
  progressSummary = [],
  dayNumber = 1,
  phraseId = '',
  mode = 'voice_lesson',
  ieltsMeta = null,
}) {
  const pack = getLanguagePack(spaceId || DEFAULT_SPACE_ID);
  const dayLesson = pack.getDayLesson(Number(dayNumber) || 1);
  const currentPhrase = (phraseId && pack.getPhraseById(phraseId)) || dayLesson?.phrases?.[0];

  const now = Date.now();
  let masteredCount = 0;
  const dueWeak = [];
  (Array.isArray(progressSummary) ? progressSummary : []).forEach((d) => {
    if (!d) return;
    if (d.status === 'mastered') {
      masteredCount += 1;
      return;
    }
    if (d.status === 'weak' || d.status === 'learning') {
      const isDue = !d.nextReviewAt || Number(d.nextReviewAt) <= now;
      const isToday = Number(d.dayNumber) === Number(dayLesson?.day || 1);
      if (isDue || isToday) {
        const phraseObj = pack.getPhraseById(d.phraseId);
        dueWeak.push({
          phraseId: d.phraseId,
          priority: (d.status === 'weak' ? 0 : 1) + (isDue ? 0 : 2),
          arabicHarakat: phraseObj?.arabicHarakat || '',
          promptEn: phraseObj?.promptEn || '',
          banglaMeaning: phraseObj?.banglaMeaning || '',
        });
      }
    }
  });
  dueWeak.sort((a, b) => a.priority - b.priority);

  return pack.buildSystemPrompt({
    profile: profileSnapshot || {},
    dayLesson,
    currentPhrase,
    weakList: dueWeak.slice(0, 3),
    masteredCount,
    mode,
    ieltsMeta: sanitizeIeltsMeta(ieltsMeta),
  });
}

export async function callServerGeminiTeacher({
  apiKey,
  systemPrompt,
  recentTurns,
  userMessage,
  audioBase64,
  audioMimeType,
  languageFocus = 'bn',
  speedMode = 'fast',
  spaceId = DEFAULT_SPACE_ID,
  ieltsMeta = null,
}) {
  const t0 = Date.now();
  const hasAudio = Boolean(audioBase64);
  const safeMeta = sanitizeIeltsMeta(ieltsMeta);
  const contents = buildServerMultiTurnContents(recentTurns, userMessage, {
    audioBase64,
    audioMimeType,
    languageFocus,
    spaceId,
    practiceMode: safeMeta?.practiceMode || '',
  });

  const modelList = orderModelsByHealth(resolveChatModelOrder(speedMode, hasAudio)).slice(0, 3);
  const preferMinimal = speedMode !== 'smart';
  let lastStatus = 0;
  let lastError = '';
  let llmAttempts = 0;
  let llmFailReason = '';

  for (let mIdx = 0; mIdx < modelList.length; mIdx += 1) {
    const model = modelList[mIdx];
    const timeoutMs = mIdx === 0 ? 6500 : 5500;
    const thinkingConfig = getThinkingConfig(model, preferMinimal);
    let generationConfig = {
      responseMimeType: 'application/json',
      maxOutputTokens: 900,
      ...(thinkingConfig ? { thinkingConfig } : {}),
    };

    // Default: 1 primary attempt per model. Only retry once if HTTP 400 explicitly names thinking/responseMimeType.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      llmAttempts += 1;
      const body = {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig,
      };

      try {
        const resp = await fetchWithTimeout(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': apiKey,
            },
            body: JSON.stringify(body),
          },
          timeoutMs
        );

        if (!resp.ok) {
          lastStatus = resp.status;
          const rawErr = (await resp.text().catch(() => '')).slice(0, 260);
          lastError = rawErr.slice(0, 180);

          if (resp.status === 400 && attempt === 0) {
            const lowerErr = rawErr.toLowerCase();
            if (/thinking|thinkinglevel|thinkingconfig/.test(lowerErr) && generationConfig.thinkingConfig) {
              const { thinkingConfig: _removed, ...rest } = generationConfig;
              generationConfig = rest;
              continue;
            }
            if (/responsemimetype|json|schema/.test(lowerErr) && generationConfig.responseMimeType) {
              const { responseMimeType: _removed, ...rest } = generationConfig;
              generationConfig = rest;
              continue;
            }
          }

          // ONLY auth errors (401/403) stop immediately!
          if (resp.status === 401 || resp.status === 403) {
            return {
              ok: false,
              status: resp.status,
              error: lastError || 'Gemini API error',
              llmAttempts,
              llmFallback: mIdx > 0,
              llmFailReason: String(resp.status),
            };
          }
          if ([429, 503, 500, 504, 404].includes(resp.status)) {
            const reason = String(resp.status);
            if (!llmFailReason) llmFailReason = reason;
            markModelCooldown(model, reason);
          }
          break;
        }

        const data = await resp.json();
        const rawText = extractText(data);
        const parsed = safeParseJson(rawText);
        if (!parsed || typeof parsed !== 'object') {
          if (!llmFailReason) llmFailReason = 'empty_json';
          markModelCooldown(model, 'empty_json');
          break;
        }

        const audioUnclear = parsed.audioUnclear === true;
        const rawTranscript = String(parsed.userTranscript || '').slice(0, 400);
        const cleanTranscript = sanitizeDisplayText(stripTimestampArtifacts(rawTranscript));
        const banglaReply = sanitizeDisplayText(String(parsed.banglaReply || '')).slice(0, 1000);

        if (hasAudio && (audioUnclear || isHallucinatedTranscript(rawTranscript))) {
          if (mIdx === 0 && !model.includes('gemini-3.8-flash') && modelList.length > 1) {
            break;
          }
          return {
            ok: true,
            mode: 'gemini',
            model,
            llmModel: model,
            llmMs: Date.now() - t0,
            llmAttempts,
            llmFallback: mIdx > 0,
            llmFailReason,
            audioUnclear: true,
            userTranscript: '',
            banglaReply: banglaReply || 'শুরুটা পরিষ্কার শোনা যায়নি — একটু থেমে আরেকবার বলুন।',
          };
        }

        if (!banglaReply) {
          if (!llmFailReason) llmFailReason = 'empty_reply';
          markModelCooldown(model, 'empty_reply');
          break;
        }

        const allowedStatuses = new Set(['mastered', 'learning', 'weak']);
        const ev =
          parsed.phraseEvaluation && typeof parsed.phraseEvaluation === 'object' ? parsed.phraseEvaluation : {};
        const arabicHarakat = sanitizeDisplayText(String(parsed.arabicHarakat || '')).slice(0, 380);
        const fallbackScript = [banglaReply, arabicHarakat].filter(Boolean).join('. ');

        return {
          ok: true,
          mode: 'gemini',
          model,
          llmModel: model,
          llmMs: Date.now() - t0,
          llmAttempts,
          llmFallback: mIdx > 0,
          llmFailReason,
          audioUnclear: false,
          userTranscript: cleanTranscript || rawTranscript.slice(0, 400),
          banglaReply,
          spokenScript: sanitizeDisplayText(String(parsed.spokenScript || fallbackScript)).slice(0, 560),
          arabicHarakat,
          arabicPlain: sanitizeDisplayText(String(parsed.arabicPlain || arabicHarakat))
            .replace(/[\u064B-\u065F\u0670]/g, '')
            .slice(0, 380),
          banglaPronunciation: sanitizeDisplayText(String(parsed.banglaPronunciation || '')).slice(0, 380),
          banglaMeaning: sanitizeDisplayText(String(parsed.banglaMeaning || '')).slice(0, 380),
          wordBreakdown: normalizeWordBreakdown(parsed.wordBreakdown),
          dialectNote: sanitizeDisplayText(String(parsed.dialectNote || '')).slice(0, 460),
          followUpSuggestions: Array.isArray(parsed.followUpSuggestions)
            ? parsed.followUpSuggestions.map((s) => sanitizeDisplayText(String(s)).slice(0, 80)).slice(0, 3)
            : [],
          teacherMemoryNote: sanitizeDisplayText(String(parsed.teacherMemoryNote || '')).slice(0, 240),
          recentCorrection: sanitizeDisplayText(String(parsed.recentCorrection || '')).trim().slice(0, 180),
          unresolvedQuestion: sanitizeDisplayText(String(parsed.unresolvedQuestion || '')).trim().slice(0, 180),
          ...(parsed.mockPart != null ? { mockPart: Math.max(1, Math.min(3, Number(parsed.mockPart) || 1)) } : {}),
          ...(parsed.mockShouldFinish === true ? { mockShouldFinish: true } : {}),
          phraseEvaluation:
            parsed.phraseEvaluated && allowedStatuses.has(ev.status)
              ? {
                  status: ev.status,
                  score: Math.max(0, Math.min(100, Math.round(Number(ev.score) || 70))),
                  mistakeNote: sanitizeDisplayText(String(ev.mistakeNote || '')).slice(0, 240),
                }
              : null,
        };
      } catch (e) {
        if (e?.isTimeout) {
          lastStatus = 504;
          if (!llmFailReason) llmFailReason = 'timeout';
          markModelCooldown(model, 'timeout');
          lastError = `Timeout (${timeoutMs}ms)`;
        } else {
          if (!llmFailReason) llmFailReason = 'network';
          lastError = e?.message || lastError;
        }
        break; // Immediately move to next healthy fallback model
      }
    }
  }

  return {
    ok: false,
    status: lastStatus || 502,
    error: lastError || 'Gemini API failed',
    llmAttempts,
    llmFallback: modelList.length > 1,
    llmFailReason,
  };
}

export async function callServerIeltsEval({
  apiKey,
  transcripts = [],
  accent = 'british',
  targetBand = 7.0,
  mockType = 'taster',
  topic = 'IELTS Speaking Mock',
}) {
  const pack = getLanguagePack('bn__en-ielts');
  if (typeof pack.buildMockEvaluationPrompt !== 'function') {
    return { ok: false, status: 500, error: 'IELTS eval prompt unavailable' };
  }
  const prompt = pack.buildMockEvaluationPrompt({ transcripts, accent, targetBand, mockType });
  const models = orderModelsByHealth(SERVER_CHAT_MODELS_SMART).slice(0, 3);
  let lastStatus = 0;
  let lastError = '';

  for (let mIdx = 0; mIdx < models.length; mIdx += 1) {
    const model = models[mIdx];
    const timeoutMs = mIdx === 0 ? 10000 : 8000;
    const thinkingConfig = getThinkingConfig(model, false);
    try {
      const resp = await fetchWithTimeout(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              maxOutputTokens: 1100,
              ...(thinkingConfig ? { thinkingConfig } : {}),
            },
          }),
        },
        timeoutMs
      );
      if (!resp.ok) {
        lastStatus = resp.status;
        lastError = (await resp.text().catch(() => '')).slice(0, 180);
        if (resp.status === 401 || resp.status === 403) break;
        if ([429, 503, 500, 504, 404].includes(resp.status)) markModelCooldown(model, String(resp.status));
        continue;
      }
      const data = await resp.json();
      const parsed = safeParseJson(extractText(data));
      if (!parsed || typeof parsed !== 'object') {
        markModelCooldown(model, 'empty_json');
        continue;
      }
      const report = normalizeIeltsReport(parsed, {
        mockType,
        accent,
        targetBand,
        topic,
        transcripts,
      });
      return { ok: true, report, model };
    } catch (e) {
      lastError = e?.message || lastError;
      if (e?.isTimeout) markModelCooldown(model, 'timeout');
    }
  }
  return { ok: false, status: lastStatus || 502, error: lastError || 'IELTS evaluation failed' };
}

function buildServerTtsBody({ model, text, voiceName, style, arabicOnly }) {
  const effectiveStyle = arabicOnly ? 'clear, warm, measured Gulf Arabic pronunciation' : style || DEFAULT_TTS_STYLE;
  const isGemini38 = /gemini-3\.8/i.test(model);
  const part = isGemini38 && effectiveStyle
    ? { text, speechMetadata: { style: String(effectiveStyle).trim().slice(0, 120) } }
    : { text };
  return {
    contents: [{ role: 'user', parts: [part] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: voiceName || DEFAULT_TUTOR_VOICE },
        },
      },
    },
  };
}

/**
 * Gemini 3.8 TTS unary REST call (returns complete WAV).
 * CRITICAL: Verbatim text ONLY in parts[0].text; sustained delivery in speechMetadata.style.
 * NO systemInstruction, NO temperature/topP/topK.
 */
export async function callServerGeminiTts({
  apiKey,
  text,
  voiceName = DEFAULT_TUTOR_VOICE,
  style = DEFAULT_TTS_STYLE,
  arabicOnly = false,
  preferredModel = '',
}) {
  const cleanText = String(text || '').trim().slice(0, 700);
  if (!cleanText) return { ok: false, status: 400, error: 'Missing text' };
  const t0 = Date.now();
  const modelList = resolveTtsModelOrder(preferredModel);

  let lastStatus = 0;
  let lastError = '';

  for (const model of modelList) {
    try {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify(
            buildServerTtsBody({ model, text: cleanText, voiceName, style, arabicOnly })
          ),
        }
      );

      if (!resp.ok) {
        lastStatus = resp.status;
        lastError = (await resp.text().catch(() => '')).slice(0, 180);
        if (resp.status === 429 || resp.status === 401 || resp.status === 403) break;
        continue;
      }

      const data = await resp.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const audioPart = parts.find((p) => p?.inlineData?.data);
      if (!audioPart) continue;

      return {
        ok: true,
        base64: audioPart.inlineData.data,
        mimeType: audioPart.inlineData.mimeType || 'audio/wav',
        model,
        ttsMs: Date.now() - t0,
      };
    } catch (e) {
      lastError = e.message || lastError;
    }
  }

  return { ok: false, status: lastStatus || 502, error: lastError || 'TTS unavailable' };
}

/**
 * Gemini 3.8 TTS TRUE STREAMING call via :streamGenerateContent?alt=sse.
 * Streams headerless raw 24 kHz 16-bit signed LE mono PCM (`audio/l16`) chunks!
 */
export async function callServerGeminiTtsStream({
  apiKey,
  text,
  voiceName = DEFAULT_TUTOR_VOICE,
  style = DEFAULT_TTS_STYLE,
  arabicOnly = false,
  preferredModel = '',
  signal,
  onChunk,
}) {
  const cleanText = String(text || '').trim().slice(0, 700);
  if (!cleanText) return { ok: false, status: 400, error: 'Missing text' };
  const t0 = Date.now();
  const modelList = resolveTtsModelOrder(preferredModel);

  let lastStatus = 0;
  let lastError = '';

  for (const model of modelList) {
    if (signal?.aborted) {
      return { ok: false, status: 499, error: 'Aborted', aborted: true };
    }
    try {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify(
            buildServerTtsBody({ model, text: cleanText, voiceName, style, arabicOnly })
          ),
          signal,
        }
      );

      if (!resp.ok || !resp.body) {
        lastStatus = resp.status;
        lastError = (await resp.text().catch(() => '')).slice(0, 180);
        if (resp.status === 429 || resp.status === 401 || resp.status === 403) break;
        continue;
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let chunkCount = 0;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          let obj;
          try {
            obj = JSON.parse(payload);
          } catch {
            continue;
          }
          const parts = obj?.candidates?.[0]?.content?.parts || [];
          for (const p of parts) {
            const b64 = p?.inlineData?.data;
            if (!b64) continue;
            chunkCount += 1;
            onChunk?.({
              base64: b64,
              mimeType: p.inlineData.mimeType || 'audio/l16;codec=pcm;rate=24000',
              model,
            });
          }
        }
      }

      if (buffer.trim().startsWith('data:')) {
        const payload = buffer.trim().slice(5).trim();
        if (payload && payload !== '[DONE]') {
          try {
            const obj = JSON.parse(payload);
            const parts = obj?.candidates?.[0]?.content?.parts || [];
            for (const p of parts) {
              if (p?.inlineData?.data) {
                chunkCount += 1;
                onChunk?.({
                  base64: p.inlineData.data,
                  mimeType: p.inlineData.mimeType || 'audio/l16;codec=pcm;rate=24000',
                  model,
                });
              }
            }
          } catch {}
        }
      }

      if (chunkCount > 0) {
        return { ok: true, model, chunkCount, ttsMs: Date.now() - t0 };
      }
      lastError = 'No audio chunks streamed';
    } catch (e) {
      if (signal?.aborted || e?.name === 'AbortError') {
        return { ok: false, status: 499, error: 'Aborted', aborted: true };
      }
      lastError = e.message || lastError;
    }
  }

  return { ok: false, status: lastStatus || 502, error: lastError || 'Streaming TTS unavailable' };
}
