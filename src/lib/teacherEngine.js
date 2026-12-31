import { getLanguagePack, DEFAULT_SPACE_ID } from '../languagePacks/registry.js';

// December 2026 active multimodal models (NO deprecated gemini-2.5-flash / gemini-2.0-flash / gemini-1.5-*)
export const PREFERRED_MODELS_FAST = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-4-hydrogen',
  'gemini-flash-latest',
];

export const PREFERRED_MODELS_SMART = [
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
  'gemini-flash-latest',
];

export const PREFERRED_MODELS = PREFERRED_MODELS_SMART;

// December 2026 active TTS models:
// - gemini-3.8-flash-tts: flagship studio fidelity (default for curriculum/revision & studio replies)
// - gemini-3.8-flash-lite-tts: lower-latency model (optional fast live replies)
// NOTE: Gemini 3.8 TTS lists Bangla, Standard Arabic, and Egyptian Arabic separately —
// Kuwaiti Gulf dialect (اللهجة الكويتية) is NOT listed separately.
export const DEFAULT_STUDIO_TTS_MODEL = 'gemini-3.8-flash-tts';
export const DEFAULT_FAST_TTS_MODEL = 'gemini-3.8-flash-lite-tts';

export const PREFERRED_TTS_MODELS = [
  DEFAULT_STUDIO_TTS_MODEL,
  DEFAULT_FAST_TTS_MODEL,
  'gemini-3.1-flash-tts-preview',
];

const MODEL_CACHE_KEY = 'kuwaiti_guru_active_model_v4';
const TTS_MODEL_CACHE_KEY = 'kuwaiti_guru_active_tts_model_v3';
export const DEFAULT_TUTOR_VOICE = 'Charon';
export const DEFAULT_TTS_STYLE = 'warm, friendly, clear tutor tone';

function nowMs() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
}

function getLS(key) {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) || '' : '';
  } catch {
    return '';
  }
}

function setLS(key, val) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (val) localStorage.setItem(key, val);
    else localStorage.removeItem(key);
  } catch {}
}

function buildGeminiHeaders(apiKey) {
  return {
    'Content-Type': 'application/json',
    'x-goog-api-key': apiKey,
  };
}

/**
 * Returns official Gemini 3.5+/3.8/4 thinkingConfig.
 * - gemini-3.8-flash REJECTS "MINIMAL" and deprecated thinkingBudget -> always use "LOW" for low-latency chat.
 * - gemini-3.5-flash-lite supports "MINIMAL" (fastest) and "LOW".
 */
export function buildThinkingConfigForModel(model, preferMinimal = false) {
  const m = String(model || '').toLowerCase();
  if (m.includes('gemini-3.8-flash')) {
    return { thinkingLevel: 'LOW' };
  }
  if (m.includes('gemini-3.5-flash-lite')) {
    return { thinkingLevel: preferMinimal ? 'MINIMAL' : 'LOW' };
  }
  if (/^gemini-(3\.[5-9]|4)/i.test(m)) {
    return { thinkingLevel: 'LOW' };
  }
  return null;
}

/**
 * Builds an official Gemini 3.8 TTS REST request body.
 * CRITICAL: Gemini 3.8 TTS treats parts[0].text strictly as a VERBATIM transcript.
 * NEVER embed English prompt instructions inside parts[0].text.
 * Put sustained tone/delivery instructions in parts[0].speechMetadata.style.
 * Do NOT send systemInstruction, temperature, topP, or topK.
 */
export function buildTtsRequestPayload({
  text,
  voiceName = DEFAULT_TUTOR_VOICE,
  style = DEFAULT_TTS_STYLE,
  model = 'gemini-3.8-flash-lite-tts',
}) {
  const cleanText = String(text || '').trim().slice(0, 700);
  const isGemini38 = /gemini-3\.8/i.test(String(model || ''));
  const part = isGemini38 && style
    ? { text: cleanText, speechMetadata: { style: String(style).trim().slice(0, 120) } }
    : { text: cleanText };

  return {
    contents: [{ role: 'user', parts: [part] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName,
          },
        },
      },
    },
  };
}

export async function discoverModels(apiKey) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) return [];
  const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', {
    method: 'GET',
    headers: { 'x-goog-api-key': cleanKey },
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`HTTP ${resp.status}: ${errText.slice(0, 180)}`);
  }
  const data = await resp.json();
  const all = Array.isArray(data?.models) ? data.models : [];
  const usable = all
    .filter(
      (m) =>
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes('generateContent') &&
        /gemini/i.test(m.name || '') &&
        !/embedding|imagen|veo|tts|audio|live|computer-use|robotics|deep-research|nano|gemini-1\.5|gemini-2\.0|gemini-2\.5-flash$|gemini-2\.5-pro$/i.test(
          m.name || ''
        )
    )
    .map((m) => String(m.name).replace(/^models\//, ''));

  const ranked = [];
  for (const pref of PREFERRED_MODELS) {
    if (usable.includes(pref)) ranked.push(pref);
  }
  for (const m of usable) {
    if (!ranked.includes(m) && /flash|hydrogen|lite/i.test(m)) ranked.push(m);
  }
  for (const m of usable) {
    if (!ranked.includes(m)) ranked.push(m);
  }
  return ranked;
}

export async function discoverTtsModels(apiKey) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) return PREFERRED_TTS_MODELS;
  const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', {
    method: 'GET',
    headers: { 'x-goog-api-key': cleanKey },
  });
  if (!resp.ok) return PREFERRED_TTS_MODELS;
  const data = await resp.json();
  const all = Array.isArray(data?.models) ? data.models : [];
  const ttsModels = all
    .filter(
      (m) =>
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes('generateContent') &&
        /tts/i.test(m.name || '') &&
        !/gemini-2\.5-flash-preview-tts|gemini-2\.5-pro-preview-tts/i.test(m.name || '')
    )
    .map((m) => String(m.name).replace(/^models\//, ''));

  const ranked = [];
  for (const pref of PREFERRED_TTS_MODELS) {
    if (ttsModels.includes(pref)) ranked.push(pref);
  }
  for (const m of ttsModels) {
    if (!ranked.includes(m)) ranked.push(m);
  }
  return ranked.length ? ranked : PREFERRED_TTS_MODELS;
}

export async function testGeminiKey(apiKey) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    return { ok: false, error: 'কোনো API Key দেওয়া হয়নি।' };
  }
  try {
    const models = await discoverModels(cleanKey);
    const candidates = models.length ? models.slice(0, 4) : PREFERRED_MODELS.slice(0, 4);

    let lastErr = '';
    for (const model of candidates) {
      try {
        const thinkingConfig = buildThinkingConfigForModel(model, true);
        const generationConfig = { maxOutputTokens: 64 };
        if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig;

        const resp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: 'POST',
            headers: buildGeminiHeaders(cleanKey),
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: 'Say OK in one word.' }] }],
              generationConfig,
            }),
          }
        );
        if (resp.ok) {
          setLS(MODEL_CACHE_KEY, model);
          return { ok: true, model };
        }
        const txt = await resp.text().catch(() => '');
        lastErr = formatFriendlyApiError(resp.status, txt);
      } catch (e) {
        lastErr = e.message || 'Network error';
      }
    }
    return { ok: false, error: lastErr || 'কোনো Gemini মডেল রেসপন্স করেনি।' };
  } catch (err) {
    return { ok: false, error: formatFriendlyApiError(0, err.message) };
  }
}

export function formatFriendlyApiError(status, rawText = '') {
  const lower = String(rawText).toLowerCase();
  if (
    status === 401 ||
    lower.includes('unauthenticated') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key')
  ) {
    return 'API Key টি সঠিক নয় অথবা নতুন তৈরি হওয়ায় এখনো অ্যাক্টিভ হয়নি (নতুন কী ১ মিনিট পর অ্যাক্টিভ হয়)।';
  }
  if (status === 403 || lower.includes('permission_denied') || lower.includes('unrestricted')) {
    return 'Google AI Studio-তে এই কী-টিতে "Generative Language API" অনুমতি/রেস্ট্রিকশন চেক করুন।';
  }
  if (status === 429 || lower.includes('quota') || lower.includes('resource_exhausted')) {
    return 'ফ্রি কোটার সীমা এই মিনিটে শেষ হয়েছে। ৩০-৬০ সেকেন্ড অপেক্ষা করে আবার চেষ্টা করুন।';
  }
  if (status === 404 || lower.includes('not found')) {
    return 'নির্বাচিত Gemini মডেলটি এই কী-এর জন্য উপলব্ধ নয়। সেটিংস থেকে "টেস্ট করুন" চেপে দেখুন।';
  }
  if (lower.includes('failed to fetch') || lower.includes('network')) {
    return 'ইন্টারনেট সংযোগে সমস্যা হয়েছে বা ব্রাউজার রিকোয়েস্ট ব্লক করেছে।';
  }
  return `Gemini সংযোগে সমস্যা (${status || 'error'}): ${String(rawText).slice(0, 140)}`;
}

export function buildHumanTutorSystemPrompt(params) {
  const pack = getLanguagePack(params?.spaceId || DEFAULT_SPACE_ID);
  return pack.buildSystemPrompt(params);
}

/**
 * Strips any legacy flattened "শব্দার্থ:" breakdown text so reloaded history never bloats prompts.
 */
function stripBreakdownFromText(text = '') {
  return String(text || '')
    .split(/\n\s*শব্দার্থ\s*:/)[0]
    .trim();
}

/**
 * Context engineering budget (< ~1,000 input tokens):
 * - Keeps ONLY the last 4 clean turns (down from 8)
 * - Strips wordBreakdown lines from history
 * - Annotates interrupted assistant turns so the model knows what the learner actually heard
 */
export function buildMultiTurnContents(
  recentTurns,
  userMessage,
  { audioBase64 = '', audioMimeType = 'audio/webm', languageFocus = 'bn' } = {}
) {
  const contents = [];
  const slice = (Array.isArray(recentTurns) ? recentTurns : []).slice(-4);

  for (const t of slice) {
    const role = t.role === 'user' ? 'user' : 'model';
    let text = '';
    if (role === 'user') {
      text = stripBreakdownFromText(t.banglaText).slice(0, 260);
    } else {
      const base = stripBreakdownFromText(t.banglaText).slice(0, 320);
      const interruptedTag =
        t.turnStatus === 'interrupted'
          ? ` [ছাত্র মাঝপথে থামিয়েছে: ~${Math.round((Number(t.heardRatio) || 0) * 100)}% শুনেছে]`
          : '';
      text = [base + interruptedTag, t.arabicHarakat ? `কুয়েতি: ${t.arabicHarakat}` : '']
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
    const audioPrompt =
      languageFocus === 'ar'
        ? 'অডিওটি শোনো। userTranscript-এ লেখো ছাত্র কী বলেছে। কুয়েতি বলার চেষ্টা করলে নরমভাবে সংশোধন দাও; নতুন প্রশ্ন করলে সরাসরি উত্তর দাও। শেষে ১টি ছোট প্রশ্ন রাখো।'
        : 'অডিওটি শোনো (বাংলা/কুয়েতি/মিশ্র)। userTranscript-এ স্পষ্টভাবে লেখো ছাত্র কী বলেছে, সরাসরি সেই প্রশ্নের উত্তর দাও এবং সংক্ষিপ্ত spokenScript দাও।';

    if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
      contents.push({ role: 'model', parts: [{ text: 'জি, শুনছি।' }] });
    }
    contents.push({
      role: 'user',
      parts: [
        {
          inlineData: {
            mimeType: audioMimeType || 'audio/webm',
            data: audioBase64,
          },
        },
        { text: audioPrompt },
      ],
    });
    return contents;
  }

  const cleanUser = String(userMessage || '').trim();
  if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
    contents[contents.length - 1].parts[0].text += '\n' + cleanUser;
  } else {
    contents.push({ role: 'user', parts: [{ text: cleanUser }] });
  }
  return contents;
}

export function extractTopDueWeakPhrases(progressMap, { dayLesson, getPhraseById, maxCount = 3 } = {}) {
  const now = Date.now();
  const due = [];
  const activeDayNum = Number(dayLesson?.day) || 1;
  let masteredCount = 0;

  Object.values(progressMap || {}).forEach((d) => {
    if (!d) return;
    if (d.status === 'mastered') {
      masteredCount += 1;
      return;
    }
    if (d.status === 'weak' || d.status === 'learning') {
      const isDue = !d.nextReviewAt || Number(d.nextReviewAt) <= now;
      const isToday = Number(d.dayNumber) === activeDayNum;
      if (isDue || isToday) {
        const phraseObj = typeof getPhraseById === 'function' ? getPhraseById(d.phraseId) : null;
        due.push({
          phraseId: d.phraseId,
          status: d.status,
          priority: (d.status === 'weak' ? 0 : 1) + (isDue ? 0 : 2),
          nextReviewAt: Number(d.nextReviewAt) || 0,
          arabicHarakat: phraseObj?.arabicHarakat || '',
          banglaMeaning: phraseObj?.banglaMeaning || '',
        });
      }
    }
  });

  due.sort((a, b) => a.priority - b.priority || a.nextReviewAt - b.nextReviewAt);
  return {
    masteredCount,
    weakList: due.slice(0, maxCount),
  };
}

function extractResponseText(data) {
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

function safeParseTutorJson(rawText) {
  const parsed = safeParseJson(rawText);
  if (parsed && typeof parsed === 'object') return parsed;
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;
  return {
    userTranscript: '',
    banglaReply: trimmed.slice(0, 900),
    spokenScript: trimmed.slice(0, 380),
    arabicHarakat: '',
    arabicPlain: '',
    banglaPronunciation: '',
    banglaMeaning: '',
    wordBreakdown: [],
    dialectNote: '',
    followUpSuggestions: [],
    teacherMemoryNote: '',
    recentCorrection: '',
    unresolvedQuestion: '',
    phraseEvaluated: false,
  };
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

function resolveModelListSync(speedMode = 'fast') {
  const ordered = speedMode === 'smart' ? PREFERRED_MODELS_SMART : PREFERRED_MODELS_FAST;
  return ordered;
}

async function resolveModelList(apiKey, speedMode = 'fast') {
  const baseOrder = resolveModelListSync(speedMode);
  const cached = getLS(MODEL_CACHE_KEY);
  if (cached && !/gemini-2\.|gemini-1\.5/i.test(cached)) {
    // Keep speedMode's primary model #1 so switching Fast <-> Smart takes effect immediately!
    const primary = baseOrder[0];
    if (cached === primary) return baseOrder;
    return [primary, cached, ...baseOrder.filter((m) => m !== primary && m !== cached)];
  }
  try {
    const discovered = await discoverModels(apiKey);
    if (!discovered.length) return baseOrder;
    const ranked = [];
    for (const pref of baseOrder) {
      if (discovered.includes(pref)) ranked.push(pref);
    }
    for (const m of discovered) {
      if (!ranked.includes(m)) ranked.push(m);
    }
    return ranked.length ? ranked : baseOrder;
  } catch {
    return baseOrder;
  }
}

async function callGeminiConversational({
  apiKey,
  systemPrompt,
  recentTurns,
  userMessage,
  audioBase64,
  audioMimeType,
  languageFocus,
  speedMode = 'fast',
}) {
  const t0 = nowMs();
  const modelList = await resolveModelList(apiKey, speedMode);
  const preferMinimal = speedMode !== 'smart';
  const contents = buildMultiTurnContents(recentTurns, userMessage, {
    audioBase64,
    audioMimeType,
    languageFocus,
  });
  let lastError = '';
  let lastStatus = 0;

  for (const model of modelList.slice(0, 4)) {
    const thinkingConfig = buildThinkingConfigForModel(model, preferMinimal);
    const primaryConfig = {
      responseMimeType: 'application/json',
      maxOutputTokens: 900,
      ...(thinkingConfig ? { thinkingConfig } : {}),
    };

    const attempts = [
      { systemInstruction: { parts: [{ text: systemPrompt }] }, contents, generationConfig: primaryConfig },
      {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 900 },
      },
      { systemInstruction: { parts: [{ text: systemPrompt }] }, contents },
    ];
    const uniqueAttempts = thinkingConfig ? attempts : [attempts[0], attempts[2]];

    for (const body of uniqueAttempts) {
      try {
        const resp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: 'POST',
            headers: buildGeminiHeaders(apiKey),
            body: JSON.stringify(body),
          }
        );

        if (!resp.ok) {
          lastStatus = resp.status;
          const errText = await resp.text().catch(() => '');
          lastError = formatFriendlyApiError(resp.status, errText);
          if (resp.status === 404 && model === getLS(MODEL_CACHE_KEY)) {
            setLS(MODEL_CACHE_KEY, '');
          }
          if (resp.status === 400 && body.generationConfig) continue;
          if (resp.status === 401 || resp.status === 403) {
            throw new Error(lastError);
          }
          break;
        }

        const data = await resp.json();
        const rawText = extractResponseText(data);
        const parsed = safeParseTutorJson(rawText);
        if (!parsed || !parsed.banglaReply) continue;

        setLS(MODEL_CACHE_KEY, model);
        const allowedStatuses = new Set(['mastered', 'learning', 'weak']);
        const ev =
          parsed.phraseEvaluation && typeof parsed.phraseEvaluation === 'object' ? parsed.phraseEvaluation : {};

        const banglaReply = String(parsed.banglaReply || '').slice(0, 1000);
        const arabicHarakat = String(parsed.arabicHarakat || '').slice(0, 380);
        const fallbackScript = [banglaReply, arabicHarakat].filter(Boolean).join('. ');

        return {
          ok: true,
          mode: 'gemini',
          model,
          llmMs: Math.round(nowMs() - t0),
          userTranscript: String(parsed.userTranscript || '').slice(0, 400),
          banglaReply,
          spokenScript: String(parsed.spokenScript || fallbackScript).slice(0, 560),
          arabicHarakat,
          arabicPlain: String(parsed.arabicPlain || arabicHarakat)
            .replace(/[\u064B-\u065F\u0670]/g, '')
            .slice(0, 380),
          banglaPronunciation: String(parsed.banglaPronunciation || '').slice(0, 380),
          banglaMeaning: String(parsed.banglaMeaning || '').slice(0, 380),
          wordBreakdown: normalizeWordBreakdown(parsed.wordBreakdown),
          dialectNote: String(parsed.dialectNote || '').slice(0, 460),
          followUpSuggestions: Array.isArray(parsed.followUpSuggestions)
            ? parsed.followUpSuggestions.map((s) => String(s).slice(0, 80)).slice(0, 3)
            : [],
          teacherMemoryNote: String(parsed.teacherMemoryNote || '').slice(0, 240),
          recentCorrection: String(parsed.recentCorrection || '').trim().slice(0, 180),
          unresolvedQuestion: String(parsed.unresolvedQuestion || '').trim().slice(0, 180),
          phraseEvaluation:
            parsed.phraseEvaluated && allowedStatuses.has(ev.status)
              ? {
                  status: ev.status,
                  score: Math.max(0, Math.min(100, Math.round(Number(ev.score) || 70))),
                  mistakeNote: String(ev.mistakeNote || '').slice(0, 240),
                }
              : null,
        };
      } catch (e) {
        if (lastStatus === 401 || lastStatus === 403) throw e;
        lastError = e.message || lastError;
      }
    }
  }

  throw new Error(lastError || 'Gemini API থেকে উত্তর পাওয়া যায়নি।');
}

function resolveTtsModelOrder(preferredModel = '', discovered = []) {
  const cleanPref = String(preferredModel || '').trim();
  const base = [...PREFERRED_TTS_MODELS];
  const order = [];
  if (cleanPref && !/gemini-2\.5/i.test(cleanPref)) order.push(cleanPref);
  const cachedTts = getLS(TTS_MODEL_CACHE_KEY);
  if (cachedTts && !/gemini-2\.5/i.test(cachedTts) && !order.includes(cachedTts) && !cleanPref) {
    order.push(cachedTts);
  }
  for (const m of base) {
    if (!order.includes(m)) order.push(m);
  }
  for (const m of discovered) {
    if (!order.includes(m)) order.push(m);
  }
  return order;
}

/**
 * Generates single-voice warm male speech (default: Charon) via Gemini 3.8 Native TTS (unary WAV).
 * Verbatim transcript ONLY in parts[0].text; sustained style in parts[0].speechMetadata.style.
 * Returns { ok: true, base64, mimeType, model, ttsMs } or { ok: false, error, status }.
 */
export async function generateTutorSpeech({
  text,
  apiKey,
  voiceName = DEFAULT_TUTOR_VOICE,
  style = DEFAULT_TTS_STYLE,
  arabicOnly = false,
  preferredModel = '',
  signal,
} = {}) {
  const cleanKey = String(apiKey || '').trim();
  const cleanText = String(text || '').trim().slice(0, 700);
  if (!cleanKey || !cleanText) {
    return { ok: false, error: 'Missing API key or text', status: 0 };
  }

  const t0 = nowMs();
  let modelList = resolveTtsModelOrder(preferredModel);
  if (!preferredModel && !getLS(TTS_MODEL_CACHE_KEY)) {
    try {
      const discovered = await discoverTtsModels(cleanKey);
      modelList = resolveTtsModelOrder('', discovered);
    } catch {}
  }

  const effectiveStyle = arabicOnly ? 'clear, warm, measured pronunciation' : style || DEFAULT_TTS_STYLE;
  let lastError = '';
  let lastStatus = 0;

  for (const model of [...new Set(modelList)].slice(0, 3)) {
    try {
      const body = buildTtsRequestPayload({
        text: cleanText,
        voiceName,
        style: effectiveStyle,
        model,
      });
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: buildGeminiHeaders(cleanKey),
          body: JSON.stringify(body),
          signal,
        }
      );

      if (!resp.ok) {
        lastStatus = resp.status;
        lastError = await resp.text().catch(() => '');
        if (resp.status === 404 && model === getLS(TTS_MODEL_CACHE_KEY)) {
          setLS(TTS_MODEL_CACHE_KEY, '');
        }
        if (resp.status === 429) {
          return { ok: false, error: 'কোটা লিমিট (429)', status: 429 };
        }
        if (resp.status === 401 || resp.status === 403) {
          return { ok: false, error: 'API Key permission error', status: resp.status };
        }
        continue;
      }

      const data = await resp.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const audioPart = parts.find((p) => p?.inlineData?.data);
      if (!audioPart) continue;

      if (!preferredModel) setLS(TTS_MODEL_CACHE_KEY, model);
      return {
        ok: true,
        base64: audioPart.inlineData.data,
        mimeType: audioPart.inlineData.mimeType || 'audio/wav',
        model,
        ttsMs: Math.round(nowMs() - t0),
      };
    } catch (e) {
      if (signal?.aborted || e?.name === 'AbortError') {
        return { ok: false, aborted: true, error: 'Aborted', status: 499 };
      }
      lastError = e.message || lastError;
    }
  }

  return { ok: false, error: lastError || 'TTS audio unavailable', status: lastStatus };
}

/**
 * Streams raw headerless 24 kHz 16-bit LE mono PCM chunks directly from Gemini 3.8 TTS SSE endpoint.
 * Used in BYO key mode for minimal TTFA (Time To First Audio) without waiting for full WAV download.
 */
export async function generateTutorSpeechStream({
  text,
  apiKey,
  voiceName = DEFAULT_TUTOR_VOICE,
  style = DEFAULT_TTS_STYLE,
  arabicOnly = false,
  preferredModel = '',
  signal,
  onChunk,
} = {}) {
  const cleanKey = String(apiKey || '').trim();
  const cleanText = String(text || '').trim().slice(0, 700);
  if (!cleanKey || !cleanText) {
    return { ok: false, error: 'Missing API key or text', status: 0 };
  }

  const t0 = nowMs();
  const modelList = resolveTtsModelOrder(preferredModel);
  const effectiveStyle = arabicOnly ? 'clear, warm, measured pronunciation' : style || DEFAULT_TTS_STYLE;
  let lastError = '';
  let lastStatus = 0;

  for (const model of [...new Set(modelList)].slice(0, 2)) {
    let chunkCount = 0;
    try {
      const body = buildTtsRequestPayload({
        text: cleanText,
        voiceName,
        style: effectiveStyle,
        model,
      });
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
        {
          method: 'POST',
          headers: buildGeminiHeaders(cleanKey),
          body: JSON.stringify(body),
          signal,
        }
      );

      if (!resp.ok || !resp.body) {
        lastStatus = resp.status;
        lastError = await resp.text().catch(() => '');
        if (resp.status === 429) {
          return { ok: false, error: 'কোটা লিমিট (429)', status: 429 };
        }
        if (resp.status === 401 || resp.status === 403) {
          return { ok: false, error: 'API Key permission error', status: resp.status };
        }
        continue;
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
        const lines = sseBuffer.split(/\r?\n/);
        sseBuffer = lines.pop() || '';
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          let json;
          try {
            json = JSON.parse(payload);
          } catch {
            continue;
          }
          const parts = json?.candidates?.[0]?.content?.parts || [];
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
        }
      }

      if (sseBuffer.startsWith('data:')) {
        const payload = sseBuffer.slice(5).trim();
        if (payload && payload !== '[DONE]') {
          try {
            const json = JSON.parse(payload);
            const parts = json?.candidates?.[0]?.content?.parts || [];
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
        return {
          ok: true,
          model,
          chunkCount,
          ttsMs: Math.round(nowMs() - t0),
          status: 200,
        };
      }
      lastError = 'No audio chunks returned';
    } catch (e) {
      if (signal?.aborted || e?.name === 'AbortError') {
        return { ok: false, aborted: true, error: 'Aborted', status: 499 };
      }
      if (chunkCount > 0) {
        return { ok: true, model, chunkCount, ttsMs: Math.round(nowMs() - t0), status: 200 };
      }
      lastError = e.message || lastError;
    }
  }

  return { ok: false, error: lastError || 'TTS stream unavailable', status: lastStatus };
}

function buildOfflineGuidance({ profile, dayLesson, currentPhrase, geminiError }) {
  const name = profile?.displayName || 'বন্ধু';
  const target = currentPhrase || dayLesson?.phrases?.[0];
  return {
    ok: true,
    mode: 'builtin',
    geminiError: geminiError || '',
    userTranscript: '',
    banglaReply: geminiError
      ? `${name}, এই মুহূর্তে Gemini AI সংযুক্ত হয়নি (${geminiError})। ঠিক করতে "AI সেটিংস"-এ গিয়ে একবার "টেস্ট করুন" চেপে দেখুন।`
      : `আসসালামু আলাইকুম ${name}! সরাসরি ভয়েসে বাংলা ও কুয়েতি আরবিতে কথা বলার জন্য আপনার ফ্রি Google AI Studio কী যোগ করুন।`,
    spokenScript: '',
    arabicHarakat: target?.arabicHarakat || '',
    arabicPlain: target?.arabicPlain || '',
    banglaPronunciation: target?.banglaPronunciation || '',
    banglaMeaning: target?.banglaMeaning || '',
    wordBreakdown: [],
    dialectNote: target?.dialectNote || '',
    followUpSuggestions: [],
    teacherMemoryNote: '',
    recentCorrection: '',
    unresolvedQuestion: '',
    phraseEvaluation: null,
  };
}

export async function askTeacher({
  message = '',
  audioBase64 = '',
  audioMimeType = 'audio/webm',
  languageFocus = 'bn',
  profile,
  progressMap,
  dayNumber,
  phraseId,
  mode = 'voice_lesson',
  speedMode = 'fast',
  recentTurns = [],
  geminiKey = '',
  spaceId = DEFAULT_SPACE_ID,
}) {
  const pack = getLanguagePack(spaceId || profile?.activeSpaceId || DEFAULT_SPACE_ID);
  const dayLesson = pack.getDayLesson(Number(dayNumber) || profile?.currentDay || 1);
  const currentPhrase = (phraseId && pack.getPhraseById(phraseId)) || dayLesson?.phrases?.[0];

  const { masteredCount, weakList } = extractTopDueWeakPhrases(progressMap, {
    dayLesson,
    getPhraseById: pack.getPhraseById,
    maxCount: 3,
  });

  const cleanKey = String(geminiKey || '').trim();
  if (!cleanKey) {
    return buildOfflineGuidance({ profile, dayLesson, currentPhrase, geminiError: '' });
  }

  try {
    const systemPrompt = pack.buildSystemPrompt({
      profile,
      spaceProfile: profile?.spaces?.[pack.spaceId],
      dayLesson,
      currentPhrase,
      weakList,
      masteredCount,
      mode,
    });
    return await callGeminiConversational({
      apiKey: cleanKey,
      systemPrompt,
      recentTurns,
      userMessage: String(message || '').slice(0, 1000).trim(),
      audioBase64,
      audioMimeType,
      languageFocus,
      speedMode,
    });
  } catch (err) {
    return buildOfflineGuidance({
      profile,
      dayLesson,
      currentPhrase,
      geminiError: err.message || 'Unknown error',
    });
  }
}

export async function reflectAndUpdateHarness({
  recentTurns = [],
  previousHarness = null,
  profile = null,
  geminiKey = '',
}) {
  const cleanKey = String(geminiKey || '').trim();
  if (!cleanKey) return null;

  const usableTurns = (Array.isArray(recentTurns) ? recentTurns : []).slice(-10);
  if (usableTurns.length < 2) return null;

  const transcript = usableTurns
    .map(
      (t) =>
        `${t.role === 'user' ? 'Student' : 'Tutor'}: ${stripBreakdownFromText(t.banglaText).slice(0, 200)}${
          t.arabicHarakat ? ` [${t.arabicHarakat}]` : ''
        }`
    )
    .join('\n');

  const prompt = `Maintain a compact adaptive tutoring harness (Mini Harness²) for a Bangladeshi student learning spoken Kuwaiti Arabic (اللهجة الكويتية).

Goal: ${Array.isArray(profile?.focusScenarios) ? profile.focusScenarios.slice(0, 5).join(', ') : 'market, supermarket, restaurant'}
Arabic level: ${profile?.arabicLevel || 'quran_reader'}
Previous harness: ${JSON.stringify(previousHarness || {})}

Recent conversation:
${transcript}

Return ONLY valid compact JSON (no markdown fences):
{
  "weakSounds": ["up to 6 short Kuwaiti words/sounds, max 60 chars"],
  "masteredPatterns": ["up to 8 short Kuwaiti phrases/patterns, max 60 chars"],
  "learningStyleNotes": "max 180 chars",
  "nextSessionFocus": "max 180 chars",
  "personalGuardrails": ["up to 4 short teaching rules, max 100 chars"]
}`;

  // Prefer ultra-fast gemini-3.5-flash-lite for background reflection (no deprecated models)
  const candidates = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];

  for (const model of candidates) {
    try {
      const thinkingConfig = buildThinkingConfigForModel(model, true);
      const generationConfig = {
        responseMimeType: 'application/json',
        maxOutputTokens: 512,
        ...(thinkingConfig ? { thinkingConfig } : {}),
      };
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: buildGeminiHeaders(cleanKey),
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig,
          }),
        }
      );
      if (!resp.ok) continue;
      const data = await resp.json();
      const rawText = extractResponseText(data);
      const parsed = safeParseJson(rawText);
      if (!parsed || typeof parsed !== 'object') continue;

      const cleanList = (arr, maxItems, maxLen) =>
        Array.isArray(arr)
          ? arr
              .map((v) => String(v ?? '').trim().slice(0, maxLen))
              .filter(Boolean)
              .slice(0, maxItems)
          : [];

      return {
        weakSounds: cleanList(parsed.weakSounds, 6, 80),
        masteredPatterns: cleanList(parsed.masteredPatterns, 8, 80),
        learningStyleNotes: String(parsed.learningStyleNotes || '').trim().slice(0, 200),
        nextSessionFocus: String(parsed.nextSessionFocus || '').trim().slice(0, 200),
        personalGuardrails: cleanList(parsed.personalGuardrails, 4, 120),
        updatedAt: Date.now(),
      };
    } catch {}
  }
  return null;
}
