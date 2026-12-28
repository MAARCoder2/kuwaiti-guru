import { getDayLesson, getPhraseById } from '../data/curriculum';

// December 2026 active free-tier multimodal models
const PREFERRED_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-flash-latest',
  'gemini-2.0-flash',
];

// December 2026 active free-tier TTS models (newest WAV-native first, PCM fallback last)
const PREFERRED_TTS_MODELS = [
  'gemini-3.8-flash-lite-tts',
  'gemini-3.8-flash-tts',
  'gemini-3.1-flash-tts-preview',
  'gemini-2.5-flash-preview-tts',
];

const MODEL_CACHE_KEY = 'kuwaiti_guru_active_model_v3';
const TTS_MODEL_CACHE_KEY = 'kuwaiti_guru_active_tts_model_v1';
export const DEFAULT_TUTOR_VOICE = 'Charon';

function getLS(key) {
  try {
    return localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function setLS(key, val) {
  try {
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
        !/embedding|imagen|veo|tts|audio|live|computer-use|robotics|deep-research|nano/i.test(m.name || '')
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
        /tts/i.test(m.name || '')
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
        const resp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: 'POST',
            headers: buildGeminiHeaders(cleanKey),
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: 'Say OK in one word.' }] }],
              generationConfig: { maxOutputTokens: 16 },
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

function formatFriendlyApiError(status, rawText = '') {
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

function formatHarnessSection(harness) {
  if (!harness || typeof harness !== 'object') return '';
  const parts = [];
  if (Array.isArray(harness.weakSounds) && harness.weakSounds.length) {
    parts.push(`- দুর্বল শব্দ/উচ্চারণ: ${harness.weakSounds.join(', ')}`);
  }
  if (Array.isArray(harness.masteredPatterns) && harness.masteredPatterns.length) {
    parts.push(`- ইতোমধ্যে ভালো পারে: ${harness.masteredPatterns.join(', ')}`);
  }
  if (harness.learningStyleNotes) {
    parts.push(`- শেখার ধরন: ${harness.learningStyleNotes}`);
  }
  if (harness.nextSessionFocus) {
    parts.push(`- পরবর্তী ফোকাস: ${harness.nextSessionFocus}`);
  }
  if (Array.isArray(harness.personalGuardrails) && harness.personalGuardrails.length) {
    parts.push(`- ব্যক্তিগত নিয়ম: ${harness.personalGuardrails.join(' | ')}`);
  }
  return parts.length ? `\n=== অ্যাডাপ্টিভ মেমোরি ===\n${parts.join('\n')}\n` : '';
}

export function buildHumanTutorSystemPrompt({ profile, dayLesson, currentPhrase, weakList, masteredCount, mode }) {
  const name = profile?.displayName || 'বন্ধু';
  const arabicLevelMap = {
    none: 'একদম নতুন — খুব সহজ বাংলা উচ্চারণ ও ছোট বাক্যে শেখাও।',
    quran_reader: 'কুরআন পড়তে পারেন কিন্তু অর্থ বোঝেন না — প্রতিটি আরবি বাক্য ও শব্দ পূর্ণ হারাকাতসহ দাও।',
    basic_words: 'কয়েকটি সাধারণ আরবি শব্দ জানেন।',
  };
  const scenarios =
    Array.isArray(profile?.focusScenarios) && profile.focusScenarios.length
      ? profile.focusScenarios.join(', ')
      : 'বাজার, জামীয়া, বাকালা, রেস্টুরেন্ট, দোকানপাট';

  const weakSummary = weakList.length
    ? weakList.slice(0, 5).map((w) => `- ${w.arabicHarakat || w.phraseId} (${w.banglaMeaning || ''})`).join('\n')
    : 'নেই';

  const lessonHint =
    mode === 'revision'
      ? `\n(রিভিশন টপিক: দিন ${dayLesson?.day || 1} — ${dayLesson?.titleBn || ''})`
      : mode === 'roleplay'
      ? `\n(রোলপ্লে পরিস্থিতি: ${dayLesson?.roleplayGoal || dayLesson?.titleBn || 'কুয়েতের দোকান বা রেস্টুরেন্ট'})`
      : '';

  return `তুমি "উস্তাদ কুয়েতি" — একজন বাস্তব, উষ্ণ ও বন্ধুসুলভ বাংলাদেশি-বান্ধব কুয়েতি আরবি শিক্ষক। ছাত্রের নাম ${name}।

=== সর্বোচ্চ অগ্রাধিকার নিয়ম #১ (কখনোই ভাঙবে না!) ===
- **ছাত্র এই টার্নে ঠিক যে প্রশ্ন, অনুবাদের অনুরোধ বা কথা বলেছে, সবার আগে সেটারই সরাসরি উত্তর দাও!**
- উদাহরণ: ছাত্র যদি বলে *"তুমি কি খেয়েছ / তুমি কোথায় যাচ্ছ বন্ধু — কুয়েতিতে কীভাবে বলব?"*, তবে সাথে সাথে সেই আসল কুয়েতি বাক্যগুলোই শেখাও (যেমন: شِنُو كَلَيْتْ؟ / وَيْنْ رَايِحْ؟)।
- **কখনোই ছাত্রের নতুন প্রশ্ন উপেক্ষা করে আগের পাঠের বা অন্য কোনো বাক্যে জোর করে ফিরিয়ে নেবে না!**
- শুধুমাত্র যদি ছাত্র স্পষ্টভাবে *"শুরু করি"*, *"পরেরটা শেখান"*, বা *"আজকের পাঠ পড়ব"* বলে, তবেই আজকের পাঠের বাক্য ("${currentPhrase?.arabicHarakat || ''}" = "${currentPhrase?.banglaMeaning || ''}") ব্যবহার করবে।

=== ছাত্রের প্রোফাইল ===
- কুয়েতে যাওয়ার বাকি: ${profile?.daysUntilTravel ?? 30} দিন | দৈনিক লক্ষ্য: ${profile?.dailyMinutes ?? 20} মিনিট
- আরবি দক্ষতা: ${arabicLevelMap[profile?.arabicLevel] || arabicLevelMap.quran_reader}
- মূল ক্ষেত্র: ${scenarios}
- কাজের বিবরণ: ${profile?.workContext || 'দৈনন্দিন বাজার, সুপারমার্কেট ও রেস্টুরেন্ট'}
- মোট পারদর্শী বাক্য: ${masteredCount} | মেমোরি: ${profile?.teacherMemory || 'প্রথম কথোপকথন'}
- দুর্বল শব্দ: ${weakSummary}
${formatHarnessSection(profile?.learnerHarness)}${lessonHint}

=== বলার ও উত্তরের নিয়ম ===
১. উত্তর হবে **খাঁটি কুয়েতি কথ্য ভাষায় (اللهجة الكويتية)** — ফুসহা নয়! (যেমন: شْلُونَكْ = শ্লোনাক, چَمْ = চাম, أَبِي = আবি, شِنُو = শিনু, أَكُو/مَا كُو = আকু/মাকু, وَيْنْ = ওয়াইন, وَایِدْ = ওয়াইদ)।
২. কখনোই রোবটের মতো শতাংশ বা স্কোর লিখবে না!
৩. banglaReply ও spokenScript হবে **সংক্ষিপ্ত, উষ্ণ ও প্রাণবন্ত (২–৩ বাক্য, ~৪৫–৬০ শব্দ)** যাতে ভয়েস দ্রুত তৈরি হয় ও শুনতে আসল মানুষের মতো লাগে।
৪. **spokenScript** ফিল্ডে বাংলা ও কুয়েতি আরবি এমনভাবে একসাথে লিখো যেন একজন শিক্ষক একটানা একটি কণ্ঠে পুরো কথাটি বলছেন (কোনো ইমোজি, ব্র্যাকেট বা বুলেট চিহ্ন ছাড়া!)।
   উদাহরণ: "বাহ ${name}! কুয়েতিতে তুমি কী খেয়েছ বলতে বলবে: شِنُو كَلَيْتْ؟ আর কোথায় যাচ্ছ বলতে বলবে: وَيْنْ رَايِحْ؟ চলো একবার বলো তো: وَيْنْ رَايِحْ؟"
৫. প্রতিটি নতুন কুয়েতি বাক্যে পূর্ণ হারাকাত দাও এবং **wordBreakdown**-এ প্রতিটি শব্দের আলাদা অর্থ দাও।
৬. শেষে **১টি ছোট, মজার পাল্টা প্র্যাকটিস প্রশ্ন** রাখো।
৭. শুধুমাত্র নিচের JSON ফরম্যাটে উত্তর দাও (markdown fence ছাড়া):
{
  "userTranscript": "ছাত্র অডিওতে যা বলেছে তার স্পষ্ট লিখিত রূপ (বাংলা/আরবি)",
  "banglaReply": "২-৩ বাক্যে আন্তরিক, সরাসরি বাংলা উত্তর + ১টি ছোট পাল্টা প্রশ্ন",
  "spokenScript": "একক কণ্ঠে পড়ার জন্য স্বাভাবিক বাংলা + কুয়েতি আরবি স্ক্রিপ্ট (ইমোজি বা ব্র্যাকেট ছাড়া)",
  "arabicHarakat": "মূল কুয়েতি আরবি বাক্য (পূর্ণ হারাকাতসহ)",
  "arabicPlain": "একই আরবি বাক্য হারাকাত ছাড়া",
  "banglaPronunciation": "স্পষ্ট বাংলা উচ্চারণ",
  "banglaMeaning": "সহজ বাংলা অর্থ",
  "wordBreakdown": [
    { "ar": "আরবি শব্দ (হারাকাতসহ)", "arPlain": "হারাকাত ছাড়া", "bn": "বাংলা উচ্চারণ", "meaning": "বাংলা অর্থ" }
  ],
  "dialectNote": "১ লাইনে কুয়েতি ব্যবহারের টিপস",
  "followUpSuggestions": ["পরবর্তী ২টি ছোট রিপ্লাই"],
  "teacherMemoryNote": "সর্বোচ্চ ১৫০ অক্ষরে নতুন অগ্রগতি নোট",
  "phraseEvaluated": false,
  "phraseEvaluation": {
    "status": "learning",
    "score": 0,
    "mistakeNote": ""
  }
}`;
}

export function buildMultiTurnContents(
  recentTurns,
  userMessage,
  { audioBase64 = '', audioMimeType = 'audio/webm', languageFocus = 'bn' } = {}
) {
  const contents = [];
  const slice = (Array.isArray(recentTurns) ? recentTurns : []).slice(-8);

  for (const t of slice) {
    const role = t.role === 'user' ? 'user' : 'model';
    const text =
      role === 'user'
        ? String(t.banglaText || '').trim()
        : [
            t.banglaText || '',
            t.arabicHarakat ? `কুয়েতি: ${t.arabicHarakat}` : '',
            t.banglaPronunciation ? `উচ্চারণ: ${t.banglaPronunciation}` : '',
            t.banglaMeaning ? `অর্থ: ${t.banglaMeaning}` : '',
          ]
            .filter(Boolean)
            .join('\n');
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
        ? 'ছাত্রের এই ভয়েস অডিওটি মনোযোগ দিয়ে শোনো। প্রথমে ছাত্র ঠিক কী বলেছে তা userTranscript-এ লেখো। যদি সে কুয়েতি বলার চেষ্টা করে নরমভাবে সংশোধন দাও; যদি কোনো নতুন প্রশ্ন বা অনুবাদ চায়, সরাসরি সেটিরই উত্তর দাও! শেষে ১টি ছোট পাল্টা প্রশ্ন রাখো।'
        : 'ছাত্রের এই ভয়েস অডিওটি মনোযোগ দিয়ে শোনো (বাংলা, কুয়েতি আরবি বা মিশ্র)। প্রথমে userTranscript-এ স্পষ্ট করে লেখো ছাত্র কী বলেছে, তারপর তার সেই নির্দিষ্ট প্রশ্নের সরাসরি উত্তর দাও (কখনো অন্য বাক্যে ঘুরিয়ে নেবে না!) এবং সংক্ষিপ্ত spokenScript দাও।';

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

  if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
    contents[contents.length - 1].parts[0].text += '\n' + userMessage;
  } else {
    contents.push({ role: 'user', parts: [{ text: userMessage }] });
  }
  return contents;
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
    banglaReply: trimmed.slice(0, 1200),
    spokenScript: trimmed.slice(0, 420),
    arabicHarakat: '',
    arabicPlain: '',
    banglaPronunciation: '',
    banglaMeaning: '',
    wordBreakdown: [],
    dialectNote: '',
    followUpSuggestions: [],
    teacherMemoryNote: '',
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

async function resolveModelList(apiKey) {
  const cached = getLS(MODEL_CACHE_KEY);
  // Skip redundant GET /models call when a verified model is already cached!
  if (cached) {
    return [cached, ...PREFERRED_MODELS.filter((m) => m !== cached)];
  }
  try {
    const discovered = await discoverModels(apiKey);
    return discovered.length ? discovered : PREFERRED_MODELS;
  } catch {
    return PREFERRED_MODELS;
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
}) {
  const modelList = await resolveModelList(apiKey);
  const contents = buildMultiTurnContents(recentTurns, userMessage, {
    audioBase64,
    audioMimeType,
    languageFocus,
  });
  let lastError = '';
  let lastStatus = 0;

  for (const model of modelList.slice(0, 5)) {
    // Only pass thinkingBudget: 0 on Gemini 2.5 models (Gemini 3.6+/4 reject deprecated thinkingBudget)
    const isGemini25 = /^gemini-2\.5/i.test(model);
    const primaryConfig = isGemini25
      ? { responseMimeType: 'application/json', thinkingConfig: { thinkingBudget: 0 } }
      : { responseMimeType: 'application/json' };

    const attempts = [
      { systemInstruction: { parts: [{ text: systemPrompt }] }, contents, generationConfig: primaryConfig },
      { systemInstruction: { parts: [{ text: systemPrompt }] }, contents, generationConfig: { responseMimeType: 'application/json' } },
      { systemInstruction: { parts: [{ text: systemPrompt }] }, contents },
    ];

    // Deduplicate identical attempts when not Gemini 2.5
    const uniqueAttempts = isGemini25 ? attempts : [attempts[0], attempts[2]];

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

        const banglaReply = String(parsed.banglaReply || '').slice(0, 1200);
        const arabicHarakat = String(parsed.arabicHarakat || '').slice(0, 380);
        const fallbackScript = [banglaReply, arabicHarakat].filter(Boolean).join('. ');

        return {
          ok: true,
          mode: 'gemini',
          model,
          userTranscript: String(parsed.userTranscript || '').slice(0, 400),
          banglaReply,
          spokenScript: String(parsed.spokenScript || fallbackScript).slice(0, 650),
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
          teacherMemoryNote: String(parsed.teacherMemoryNote || '').slice(0, 520),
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

/**
 * Generates single-voice warm male speech (default: Charon) via Gemini Native TTS
 * for seamless Bangla + authentic Kuwaiti Arabic pronunciation.
 * Returns { ok: true, base64, mimeType, model } or { ok: false, error, status }.
 */
export async function generateTutorSpeech({
  text,
  apiKey,
  voiceName = DEFAULT_TUTOR_VOICE,
  arabicOnly = false,
} = {}) {
  const cleanKey = String(apiKey || '').trim();
  const cleanText = String(text || '').trim().slice(0, 700);
  if (!cleanKey || !cleanText) {
    return { ok: false, error: 'Missing API key or text', status: 0 };
  }

  const cachedTts = getLS(TTS_MODEL_CACHE_KEY);
  let modelList = [];
  if (cachedTts) {
    modelList = [cachedTts, ...PREFERRED_TTS_MODELS.filter((m) => m !== cachedTts)];
  } else {
    try {
      modelList = await discoverTtsModels(cleanKey);
    } catch {
      modelList = PREFERRED_TTS_MODELS;
    }
  }

  const instruction = arabicOnly
    ? `Read this Kuwaiti Arabic phrase clearly and warmly with authentic Kuwaiti Gulf dialect pronunciation (NOT classical Fusha — e.g. شلونك = Shlonak, وين رايح = Wain rayih, چم = Cham). Say only the phrase:\n\n${cleanText}`
    : `Read the following tutor response warmly and naturally as one friendly Bangladeshi-Kuwaiti male teacher (Ustad Kuwaiti). Speak Bangla smoothly and pronounce every Kuwaiti Arabic phrase with authentic Kuwaiti Gulf dialect pronunciation (e.g. شلونك = Shlonak, بخير = Bikhair, NOT classical Fusha).\n\n${cleanText}`;

  let lastError = '';
  let lastStatus = 0;

  for (const model of [...new Set(modelList)].slice(0, 4)) {
    try {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: buildGeminiHeaders(cleanKey),
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: instruction }] }],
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
          }),
        }
      );

      if (!resp.ok) {
        lastStatus = resp.status;
        lastError = await resp.text().catch(() => '');
        if (resp.status === 404 && model === cachedTts) {
          setLS(TTS_MODEL_CACHE_KEY, '');
        }
        if (resp.status === 429) {
          // Return immediately on quota limit so caller falls back gracefully to local TTS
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

      setLS(TTS_MODEL_CACHE_KEY, model);
      return {
        ok: true,
        base64: audioPart.inlineData.data,
        mimeType: audioPart.inlineData.mimeType || 'audio/L16;codec=pcm;rate=24000',
        model,
      };
    } catch (e) {
      lastError = e.message || lastError;
    }
  }

  return { ok: false, error: lastError || 'TTS audio unavailable', status: lastStatus };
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
      ? `${name}, এই মুহূর্তে Gemini AI সংযুক্ত হয়নি (${geminiError})। ঠিক করতে উপরের "AI সেটিংস" বাটনে গিয়ে একবার "টেস্ট করুন" চেপে দেখুন।`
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
  recentTurns = [],
  geminiKey = '',
}) {
  const dayLesson = getDayLesson(Number(dayNumber) || profile?.currentDay || 1);
  const currentPhrase = (phraseId && getPhraseById(phraseId)) || dayLesson.phrases[0];

  let masteredCount = 0;
  const weakList = [];
  Object.values(progressMap || {}).forEach((d) => {
    if (d.status === 'mastered') masteredCount += 1;
    if (d.status === 'weak' || d.status === 'learning') {
      const phraseObj = getPhraseById(d.phraseId);
      weakList.push({
        phraseId: d.phraseId,
        status: d.status,
        mistakeNote: d.mistakeNote || '',
        arabicHarakat: phraseObj?.arabicHarakat || '',
        banglaMeaning: phraseObj?.banglaMeaning || '',
      });
    }
  });

  const cleanKey = String(geminiKey || '').trim();
  if (!cleanKey) {
    return buildOfflineGuidance({ profile, dayLesson, currentPhrase, geminiError: '' });
  }

  try {
    const systemPrompt = buildHumanTutorSystemPrompt({
      profile,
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

export async function reflectAndUpdateHarness({ recentTurns = [], previousHarness = null, profile = null, geminiKey = '' }) {
  const cleanKey = String(geminiKey || '').trim();
  if (!cleanKey) return null;

  const usableTurns = (Array.isArray(recentTurns) ? recentTurns : []).slice(-14);
  if (usableTurns.length < 2) return null;

  const transcript = usableTurns
    .map((t) => `${t.role === 'user' ? 'Student' : 'Tutor'}: ${String(t.banglaText || '').slice(0, 220)}${t.arabicHarakat ? ` [${t.arabicHarakat}]` : ''}`)
    .join('\n');

  const prompt = `You are maintaining a compact adaptive tutoring harness (Mini Harness²) for a Bangladeshi student learning spoken Kuwaiti Arabic (اللهجة الكويتية).

Student goal: ${Array.isArray(profile?.focusScenarios) ? profile.focusScenarios.join(', ') : 'market, supermarket, restaurant'}
Arabic level: ${profile?.arabicLevel || 'quran_reader'}
Previous harness JSON:
${JSON.stringify(previousHarness || {})}

Recent conversation:
${transcript}

Analyze the student's actual struggles, progress, and learning preferences. Return ONLY a valid compact JSON object (no markdown fences):
{
  "weakSounds": ["up to 6 short Kuwaiti words/sounds the student struggled with, max 60 chars each"],
  "masteredPatterns": ["up to 8 short Kuwaiti phrases/patterns handled well, max 60 chars each"],
  "learningStyleNotes": "concise note max 180 chars",
  "nextSessionFocus": "concise note max 180 chars",
  "personalGuardrails": ["up to 4 short teaching rules, max 100 chars each"]
}`;

  const cached = getLS(MODEL_CACHE_KEY);
  const candidates = cached
    ? [cached, 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite']
    : ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-2.5-flash-lite'];

  for (const model of [...new Set(candidates)]) {
    try {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: buildGeminiHeaders(cleanKey),
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json' },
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
