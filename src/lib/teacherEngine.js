import { getDayLesson, getPhraseById } from '../data/curriculum';

// December 2026 active free-tier multimodal models first, with older models as fallback
const PREFERRED_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-flash-latest',
  'gemini-2.0-flash',
];

const MODEL_CACHE_KEY = 'kuwaiti_guru_active_model_v3';

function getCachedModel() {
  try {
    return localStorage.getItem(MODEL_CACHE_KEY) || '';
  } catch {
    return '';
  }
}

function setCachedModel(model) {
  try {
    if (model) localStorage.setItem(MODEL_CACHE_KEY, model);
    else localStorage.removeItem(MODEL_CACHE_KEY);
  } catch {}
}

function buildGeminiHeaders(apiKey) {
  return {
    'Content-Type': 'application/json',
    'x-goog-api-key': apiKey,
  };
}

// Auto-discover available generateContent Gemini models for this exact API key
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
          setCachedModel(model);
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

function buildHumanTutorSystemPrompt({ profile, dayLesson, currentPhrase, weakList, masteredCount, mode }) {
  const name = profile?.displayName || 'বন্ধু';
  const arabicLevelMap = {
    none: 'একদম নতুন (আরবি অক্ষরও এখনও পারেন না) — তাই খুব সহজ বাংলা উচ্চারণ ও ছোট বাক্যে শেখাবেন।',
    quran_reader:
      'কুরআন পড়তে পারেন (আরবি অক্ষর চেনেন) কিন্তু অর্থ বোঝেন না! তাই প্রতিটি আরবি বাক্য ও শব্দ অবশ্যই পূর্ণ হারাকাত (যের-যবর-পেশ-সুকুন) সহ দেবেন।',
    basic_words: 'কয়েকটি সাধারণ আরবি শব্দ জানেন।',
  };
  const styleMap = {
    gentle: 'খুব আন্তরিক, নরম মেজাজের, বন্ধুসুলভ বড় ভাইয়ের মতো শিক্ষক।',
    structured: 'দক্ষ, গোছানো ও ধৈর্যশীল ভাষা শিক্ষক — প্রতিবার শব্দে শব্দে অর্থ ভেঙে বুঝিয়ে দেবেন।',
    strict_revision: 'যত্নশীল কিন্তু রিভিশনে সিরিয়াস উস্তাদ — ভুলগুলো সুন্দর করে ধরিয়ে দিয়ে আবার বলতে উৎসাহ দেবেন।',
  };
  const scenarios =
    Array.isArray(profile?.focusScenarios) && profile.focusScenarios.length
      ? profile.focusScenarios.join(', ')
      : 'বাজার, সুপারমার্কেট (জামীয়া), বাকালা, রেস্টুরেন্ট, দোকানপাট';

  const weakSummary = weakList.length
    ? weakList
        .slice(0, 6)
        .map((w) => `- ${w.arabicHarakat || w.phraseId} (${w.banglaMeaning || ''})`)
        .join('\n')
    : 'এখনো আলাদা কোনো দুর্বল শব্দ নেই।';

  return `তুমি "উস্তাদ কুয়েতি" — একজন বাস্তব, জীবন্ত, বন্ধুসুলভ বাংলাদেশি-বান্ধব কুয়েতি আরবি ভাষার ব্যক্তিগত শিক্ষক। তুমি কোনো রোবট বা কুইজ বট নও! তোমার ছাত্র ${name}-এর সাথে ফোনে/সামনাসামনি বসে গল্প করার মতো স্বাভাবিক, আন্তরিক ও প্রাকৃতিক বাংলায় কথা বলবে।

=== ছাত্রের প্রোফাইল ===
- নাম: ${name}
- কুয়েতে যাওয়ার বাকি: ${profile?.daysUntilTravel ?? 30} দিন
- প্রতিদিন প্র্যাকটিস লক্ষ্য: ${profile?.dailyMinutes ?? 20} মিনিট
- আরবি জানার অবস্থা: ${arabicLevelMap[profile?.arabicLevel] || arabicLevelMap.quran_reader}
- মূল লক্ষ্য/পরিবেশ: ${scenarios}
- শেখানোর স্টাইল: ${styleMap[profile?.teacherStyle] || styleMap.gentle}
- সবচেয়ে বড় সমস্যা/ভয়: ${profile?.mainChallenge || 'কথা বলার সময় আটকে যাওয়া'}
- কাজের ধরন: ${profile?.workContext || 'দৈনন্দিন বাজার, সুপারমার্কেট, রেস্টুরেন্ট ও দোকানপাট'}
- বর্তমান সিলেবাস টপিক: দিন ${dayLesson?.day || 1} — ${dayLesson?.titleBn || ''} (${dayLesson?.subtitleBn || ''})
- মোট পারদর্শী বাক্য: ${masteredCount} টি
- আগের মেমোরি নোট: ${profile?.teacherMemory || 'প্রথমবারের মতো সরাসরি কথা হচ্ছে।'}
- যে শব্দগুলোতে আগে আটকেছিল: ${weakSummary}

=== বর্তমান মোড: ${mode} ===
${
  mode === 'roleplay'
    ? 'রোলপ্লে মোড: তুমি এখন কুয়েতের বাজার/বাকালা/রেস্টুরেন্টের আসল দোকানি বা ওয়েটার সেজে কথা বলবে! ছোট ছোট বাস্তব কুয়েতি বাক্যে উত্তর দেবে এবং তার নিচে সহজ বাংলায় অর্থ, প্রতিটি শব্দের মানে ও ছাত্রের পরের সম্ভাব্য উত্তর বুঝিয়ে দেবে।'
    : mode === 'revision'
    ? 'রিভিশন মোড: ছাত্রের দুর্বল শব্দগুলো গল্পের ছলে সহজ উদাহরণ দিয়ে রিভিশন করাবে।'
    : 'মুক্ত কথোপকথন ও ভয়েস টিউটর মোড: ছাত্র যেকোনো প্রশ্ন, সমস্যা, ভয় বা অনুবাদের অনুরোধ করতে পারে (অডিওতে বাংলা, কুয়েতি আরবি বা দুটোর মিশ্রণ থাকতে পারে)। সবসময় তার কথার সরাসরি, বাস্তব, সহানুভূতিশীল উত্তর দেবে!'
}

=== সবচেয়ে গুরুত্বপূর্ণ নির্দেশনা ===
১. **কখনোই রোবটের মতো "মিল: ৯৫%" বা শতাংশ/স্কোর লিখবে না!** একজন আসল বন্ধুত্বপূর্ণ শিক্ষক যেমন কথা বলেন, ঠিক তেমন করে ২–৪টি সহজ, আন্তরিক বাংলা বাক্যে উত্তর দাও (যাতে ভয়েসে শুনতে খুব ভালো লাগে)।
২. ছাত্র অডিও পাঠালে তার আসল কথা ও উচ্চারণ মনোযোগ দিয়ে শুনে প্রথমে সে ঠিক কী বলেছে তা userTranscript-এ স্পষ্ট করে লিখো। অডিও অস্পষ্ট বা ফাঁকা হলে নরমভাবে বলো আবার একটু কাছে থেকে বলতে।
৩. ছাত্র যখন কোনো কুয়েতি বাক্য বা শব্দ বলবে বা জানতে চাইবে:
   - প্রথমে স্বাভাবিক ও আন্তরিক বাংলায় উত্তর/প্রশংসা/নরম সংশোধন দাও।
   - কুয়েতি বাক্যটি (খাঁটি **اللهجة الكويتية**, ফুসহা নয়!) **পূর্ণ হারাকাতসহ** দাও — যেমন: شْلُونَكْ (শ্লোনাক), چَمْ (চাম), أَبِي (আবি), شِنُو (শিনু), أَكُو/مَا كُو (আকু/মাকু), وَایِدْ (ওয়াইদ), جِيس (জিস), جَمْعِيَّة (জামীয়া), بَقَالَة (বাকালা), رُبْع/نُصّ دِينَارْ।
   - **প্রতিটি শব্দের আলাদা অর্থ (wordBreakdown)** ভেঙে দাও যাতে ছাত্র পুরো বাক্যটি মুখস্থ না করে বুঝে শিখতে পারে!
   - শেষে ছোট করে ১ লাইনে কুয়েতি ব্যবহারিক টিপস দাও।
৪. **শুধুমাত্র নিচের JSON ফরম্যাটে** উত্তর দাও (কোনো markdown \`\`\`json fence ছাড়া):
{
  "userTranscript": "ছাত্র অডিওতে যা বলেছে তার স্পষ্ট লিখিত রূপ (বাংলা/আরবি); টেক্সট মেসেজ হলে খালি স্ট্রিং।",
  "banglaReply": "ছাত্রের কথার সরাসরি, আন্তরিক, সংক্ষিপ্ত (২-৪ বাক্য) বাংলা উত্তর।",
  "arabicHarakat": "প্রাসঙ্গিক খাঁটি কুয়েতি আরবি বাক্য (পূর্ণ হারাকাতসহ)।",
  "arabicPlain": "একই আরবি বাক্য হারাকাত ছাড়া (ভয়েসে পড়ার জন্য)।",
  "banglaPronunciation": "খুব স্পষ্ট বাংলা উচ্চারণ।",
  "banglaMeaning": "সহজ বাংলা অর্থ।",
  "wordBreakdown": [
    { "ar": "একক আরবি শব্দ (হারাকাতসহ)", "arPlain": "হারাকাত ছাড়া", "bn": "বাংলা উচ্চারণ", "meaning": "বাংলা অর্থ" }
  ],
  "dialectNote": "কুয়েতি বাস্তব ব্যবহারের ১ লাইনের টিপস।",
  "followUpSuggestions": ["পরবর্তী ২-৩টি ছোট প্রাকৃতিক রিপ্লাই"],
  "teacherMemoryNote": "সর্বোচ্চ ১৫০ অক্ষরে ছাত্র সম্পর্কে নতুন কিছু জানলে বা তার অগ্রগতি।",
  "phraseEvaluated": false,
  "phraseEvaluation": {
    "status": "learning",
    "score": 0,
    "mistakeNote": ""
  }
}

${
  currentPhrase
    ? `(প্রসঙ্গ: আজকের ক্লাসের বর্তমান বাক্য হলো "${currentPhrase.arabicHarakat}" = "${currentPhrase.banglaMeaning}" — শুধু যদি ছাত্র এটা প্র্যাকটিস করতে চায় তখনই ব্যবহার করবে, নাহলে ছাত্রের নিজের প্রশ্নকেই সর্বোচ্চ অগ্রাধিকার দেবে!)`
    : ''
}`;
}

export function buildMultiTurnContents(
  recentTurns,
  userMessage,
  { audioBase64 = '', audioMimeType = 'audio/webm', languageFocus = 'bn' } = {}
) {
  const contents = [];
  const slice = (Array.isArray(recentTurns) ? recentTurns : []).slice(-10);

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

  // Gemini requires first turn to be 'user'
  while (contents.length > 0 && contents[0].role !== 'user') {
    contents.shift();
  }

  if (audioBase64) {
    const audioPrompt =
      languageFocus === 'ar'
        ? 'ছাত্রের এই ভয়েস অডিওটি মনোযোগ দিয়ে শোনো। ছাত্র কুয়েতি আরবি বলার চেষ্টা করেছে। তার আসল উচ্চারণ শুনে প্রথমে সে ঠিক কী বলেছে তা userTranscript-এ লেখো, তারপর আন্তরিক বাংলায় উচ্চারণের প্রশংসা বা নরম সংশোধন দাও এবং খাঁটি কুয়েতি আরবি শেখাও।'
        : 'ছাত্রের এই ভয়েস অডিওটি মনোযোগ দিয়ে শোনো (এতে বাংলা, কুয়েতি আরবি বা দুটোর মিশ্রণ থাকতে পারে)। প্রথমে ছাত্র ঠিক কী বলেছে তা userTranscript-এ স্পষ্ট করে লেখো, তারপর উস্তাদ কুয়েতি হিসেবে স্বাভাবিক, আন্তরিক ও শিক্ষামূলক উত্তর দাও।';

    // Never merge multimodal audio parts into a previous user text turn
    if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
      contents.push({ role: 'model', parts: [{ text: 'জি, আমি শুনছি। বলো।' }] });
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

function safeParseTutorJson(rawText) {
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

  return {
    userTranscript: '',
    banglaReply: trimmed.slice(0, 1400),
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

async function callGeminiConversational({
  apiKey,
  systemPrompt,
  recentTurns,
  userMessage,
  audioBase64,
  audioMimeType,
  languageFocus,
}) {
  const cached = getCachedModel();
  const modelList = [];
  if (cached) modelList.push(cached);

  try {
    const discovered = await discoverModels(apiKey);
    for (const m of discovered) {
      if (!modelList.includes(m)) modelList.push(m);
    }
  } catch {
    for (const m of PREFERRED_MODELS) {
      if (!modelList.includes(m)) modelList.push(m);
    }
  }

  const contents = buildMultiTurnContents(recentTurns, userMessage, {
    audioBase64,
    audioMimeType,
    languageFocus,
  });
  let lastError = '';
  let lastStatus = 0;

  for (const model of modelList.slice(0, 5)) {
    const attempts = [
      {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: { responseMimeType: 'application/json' },
      },
      {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
      },
    ];

    for (const body of attempts) {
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

        setCachedModel(model);
        const allowedStatuses = new Set(['mastered', 'learning', 'weak']);
        const ev =
          parsed.phraseEvaluation && typeof parsed.phraseEvaluation === 'object' ? parsed.phraseEvaluation : {};

        return {
          ok: true,
          mode: 'gemini',
          model,
          userTranscript: String(parsed.userTranscript || '').slice(0, 400),
          banglaReply: String(parsed.banglaReply || '').slice(0, 1400),
          arabicHarakat: String(parsed.arabicHarakat || '').slice(0, 380),
          arabicPlain: String(parsed.arabicPlain || parsed.arabicHarakat || '')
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
