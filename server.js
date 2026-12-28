import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, applicationDefault, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { CURRICULUM, getDayLesson, getPhraseById } from './src/data/curriculum.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const configPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));

const adminApp = getApps().length
  ? getApps()[0]
  : initializeApp({
      credential: applicationDefault(),
      projectId: firebaseConfig.projectId,
    });

const adminAuth = getAuth(adminApp);
const adminDb = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

const app = express();
app.use(express.json({ limit: '1mb' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    serverGeminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    totalDays: CURRICULUM.length,
  });
});

// Verify Firebase ID token middleware
async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  const idToken = header.slice(7).trim();
  if (!idToken) {
    return res.status(401).json({ error: 'Missing token' });
  }
  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    req.user = decoded;
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// Compute simple text match score for built-in fallback teacher
function normalizeText(str = '') {
  return String(str)
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // strip Arabic harakat
    .replace(/[.,!?؟،:;'"()\-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function similarityScore(input, targets) {
  const cleanIn = normalizeText(input);
  if (!cleanIn) return 0;
  let best = 0;
  for (const t of targets) {
    const cleanT = normalizeText(t);
    if (!cleanT) continue;
    if (cleanIn === cleanT) return 100;
    if (cleanIn.includes(cleanT) || cleanT.includes(cleanIn)) {
      const ratio = Math.min(cleanIn.length, cleanT.length) / Math.max(cleanIn.length, cleanT.length);
      best = Math.max(best, Math.round(72 + ratio * 28));
    }
    const inTokens = new Set(cleanIn.split(' ').filter(Boolean));
    const tTokens = cleanT.split(' ').filter(Boolean);
    if (tTokens.length > 0) {
      let hit = 0;
      for (const tok of tTokens) {
        if (inTokens.has(tok)) hit += 1;
        else {
          for (const it of inTokens) {
            if (it.length >= 3 && tok.length >= 3 && (it.startsWith(tok.slice(0, 3)) || tok.startsWith(it.slice(0, 3)))) {
              hit += 0.6;
              break;
            }
          }
        }
      }
      best = Math.max(best, Math.round((hit / tTokens.length) * 95));
    }
  }
  return Math.min(100, best);
}

function buildTeacherSystemPrompt({ profile, dayLesson, currentPhrase, weakList, masteredCount, recentTurns, mode }) {
  const name = profile?.displayName || 'বন্ধু';
  const arabicLevelMap = {
    none: 'একদম নতুন — আরবি অক্ষরও এখনও ভালো করে পারেন না, তাই বাংলা উচ্চারণ খুব পরিষ্কার করে দিতে হবে এবং হারাকাতসহ ছোট শব্দ দেখাতে হবে।',
    quran_reader: 'কুরআন পড়তে পারেন (আরবি অক্ষর চেনেন), কিন্তু আরবি অর্থ বোঝেন না! এটি বড় সুবিধা — তাই প্রতিটি কুয়েতি বাক্য অবশ্যই পূর্ণ হারাকাত (যের-যবর-পেশ-সুকুন) সহ লিখবেন।',
    basic_words: 'কয়েকটি সাধারণ আরবি শব্দ জানেন এবং অক্ষর পড়তে পারেন।',
  };
  const styleMap = {
    gentle: 'খুব ধৈর্যশীল, বন্ধুসুলভ, উৎসাহদায়ক বড় ভাইয়ের মতো শিক্ষক। ভুল হলে নরমভাবে ঠিক করবেন।',
    structured: 'পেশাদার ও গোছানো ভাষা শিক্ষক — ধাপে ধাপে শেখাবেন, উচ্চারণ যাচাই করবেন এবং মাঝে মাঝে ছোট প্রশ্ন করবেন।',
    strict_revision: 'কড়া কিন্তু মমতাময় উস্তাদ — আগের দুর্বল শব্দগুলো বারবার রিভিশন করাবেন, পুরোপুরি না পারলে পরের বাক্যে যাবেন না।',
  };
  const speedMap = {
    slow: 'খুব ছোট ছোট বাক্য ও সহজ ব্যাখ্যা ব্যবহার করবেন।',
    normal: 'স্বাভাবিক ও স্পষ্ট গতিতে শেখাবেন।',
    natural: 'আসল কুয়েতিদের মতো স্বাভাবিক দৈনন্দিন ছন্দে কথা বলবেন।',
  };
  const scenarios = Array.isArray(profile?.focusScenarios) && profile.focusScenarios.length
    ? profile.focusScenarios.join(', ')
    : 'বাজার, সুপারমার্কেট, রেস্টুরেন্ট, দোকানপাট';

  const weakSummary = weakList.length
    ? weakList.slice(0, 6).map((w) => `- ${w.arabicHarakat || w.phraseId} (${w.banglaMeaning || ''}): ${w.mistakeNote || 'রিভিশন দরকার'}`).join('\n')
    : 'এখনো কোন বড় দুর্বল শব্দ নেই।';

  const recentSummary = recentTurns.slice(-8).map((t) => `${t.role === 'user' ? name : 'উস্তাদ'}: ${t.banglaText}${t.arabicHarakat ? ` [${t.arabicHarakat}]` : ''}`).join('\n');

  return `তুমি একজন অত্যন্ত দক্ষ, সহানুভূতিশীল, বাংলাদেশি-বান্ধব কুয়েতি আরবি ভাষার শিক্ষক ("উস্তাদ কুয়েতি")। তোমার একমাত্র লক্ষ্য হলো তোমার ছাত্রকে মাত্র ৩০ দিনে কুয়েতের নিত্যপ্রয়োজনীয় কথ্য ভাষা (اللهجة الكويتية / Gulf Kuwaiti dialect — ফুসহা নয়!) অনর্গল বলতে শেখানো।

=== ছাত্রের সম্পূর্ণ প্রোফাইল ও বর্তমান অবস্থা ===
- ছাত্রের নাম: ${name}
- কুয়েতে যাওয়ার বাকি সময়: ${profile?.daysUntilTravel ?? 30} দিন
- প্রতিদিন প্র্যাকটিসের লক্ষ্য: ${profile?.dailyMinutes ?? 20} মিনিট
- পছন্দের সময়: ${profile?.preferredTimeSlot ?? 'evening'}
- আরবি জানার অবস্থা: ${arabicLevelMap[profile?.arabicLevel] || arabicLevelMap.quran_reader}
- মূল লক্ষ্য/ক্ষেত্র: ${scenarios}
- শেখানোর ধরন: ${styleMap[profile?.teacherStyle] || styleMap.structured}
- গতি: ${speedMap[profile?.speechSpeed] || speedMap.normal}
- সবচেয়ে বড় দুর্বলতা/ভয়: ${profile?.mainChallenge || 'কথা বলার সময় আটকে যাওয়া'}
- কাজের বিবরণ: ${profile?.workContext || 'দৈনন্দিন বাজার, সুপারমার্কেট, রেস্টুরেন্ট ও দোকানপাট'}
- বর্তমান দিন: দিন ${dayLesson?.day || 1} — ${dayLesson?.titleBn || ''} (${dayLesson?.subtitleBn || ''})
- মোট পারদর্শী (Mastered) বাক্য: ${masteredCount} টি
- শিক্ষকের আগের মেমোরি নোট: ${profile?.teacherMemory || 'এই প্রথম ক্লাস শুরু হচ্ছে।'}

=== দুর্বল শব্দ (যাতে আগে ফোকাস করা উচিত) ===
${weakSummary}

=== বর্তমান টার্গেট বাক্য ===
${currentPhrase ? `আরবি (হারাকাতসহ): ${currentPhrase.arabicHarakat}
বাংলা উচ্চারণ: ${currentPhrase.banglaPronunciation}
বাংলা অর্থ: ${currentPhrase.banglaMeaning}
কুয়েতি টিপস: ${currentPhrase.dialectNote}` : 'রোলপ্লে / মুক্ত কথোপকথন'}

=== মোড: ${mode} ===
${mode === 'roleplay' ? 'এখন কুয়েতের বাজার/দোকান/রেস্টুরেন্টের বাস্তব পরিস্থিতিতে রোলপ্লে চলছে। তুমি দোকানি বা ওয়েটার বা স্থানীয় কুয়েতি সেজে কথা বলো, কিন্তু বাংলায় সাহায্য ও সংশোধন দাও।' : mode === 'revision' ? 'এখন দুর্বল বাক্যগুলো রিভিশন করানো হচ্ছে। ছাত্র ঠিকমতো বললে প্রশংসা করো, ভুল হলে সহজ করে ভেঙে দাও।' : 'এখন দৈনিক ভয়েস ক্লাস চলছে। ছাত্রের উত্তর মূল্যায়ন করো এবং পরের অনুশীলনের দিকে নিয়ে যাও।'}

=== সাম্প্রতিক কথোপকথন ===
${recentSummary || 'নতুন সেশন শুরু।'}

=== কঠোর নিয়ম ===
১. সব ব্যাখ্যা ও নির্দেশনা সহজ, স্বাভাবিক ও আন্তরিক বাংলায় দাও।
২. আরবি শব্দ সবসময় আসল কুয়েতি কথ্য ভাষায় (اللهجة الكويتية) দেবে — যেমন: شْلُونَكْ (শ্লোনাক), چَمْ (চাম), أَبِي (আবি), شِنُو (শিনু), أَكُو/مَا كُو (আকু/মাকু), وَایِدْ (ওয়াইদ), جِيس (জিস), جَمْعِيَّة (জামীয়া), بَجَالَة (বাকালা), دِينَارْ/فِلْس/رُبْع/نُصّ।
৩. প্রতিটি আরবি বাক্যে পূর্ণ হারাকাত (যের-যবর-পেশ-সুকুন) দিতেই হবে।
৪. তোমার উত্তরটি শুধুমাত্র নিচের JSON ফরম্যাটে দেবে (কোনো markdown code fence ছাড়া):
{
  "banglaReply": "ছাত্রের প্রতি শিক্ষকের আন্তরিক বাংলা উত্তর, প্রশংসা বা নরম সংশোধন এবং পরের নির্দেশনা (২-৪ বাক্যে সংক্ষিপ্ত ও স্পষ্ট)।",
  "arabicHarakat": "যে কুয়েতি বাক্যটি ছাত্রকে এখন বলতে/মনে রাখতে হবে (পূর্ণ হারাকাতসহ)।",
  "arabicPlain": "একই বাক্যটি হারাকাত ছাড়া (ভয়েস TTS উচ্চারণের জন্য)।",
  "banglaPronunciation": "খুব স্পষ্ট বাংলা উচ্চারণ।",
  "banglaMeaning": "সহজ বাংলা অর্থ।",
  "dialectNote": "১ লাইনে আসল কুয়েতি ব্যবহারের টিপস।",
  "followUpPrompt": "ছাত্রকে এখন ঠিক কী বলে উত্তর দিতে হবে তার ১ লাইনের ইঙ্গিত।",
  "phraseEvaluation": {
    "status": "mastered | learning | weak",
    "score": 0,
    "mistakeNote": "যদি ভুল থাকে ছোট করে লিখো, না হলে খালি স্ট্রিং।",
    "praisedWord": "ছাত্র ভালো কিছু বললে তার প্রশংসা।"
  },
  "teacherMemoryNote": "সর্বোচ্চ ১৮০ অক্ষরের একটি মেমোরি নোট (যেমন: 'কাম চাম উচ্চারণ ভালো করেছে, তবে বাকি টাকার খুচরা শব্দে একটু আটকে গেছে।')"
}`;
}

function buildBuiltinResponse({ message, profile, dayLesson, currentPhrase, weakList, mode }) {
  const name = profile?.displayName || 'বন্ধু';
  const target = currentPhrase || dayLesson?.phrases?.[0] || CURRICULUM[0].phrases[0];
  const score = similarityScore(message, [
    target.arabicPlain,
    target.arabicHarakat,
    target.banglaPronunciation,
    target.banglaMeaning,
    ...(target.acceptKeywords || []),
  ]);

  const lowerMsg = String(message || '').toLowerCase();
  const isAskingStart =
    lowerMsg.includes('শুরু') ||
    lowerMsg.includes('start') ||
    lowerMsg.includes('হ্যালো') ||
    lowerMsg.includes('hello') ||
    lowerMsg.includes('সালাম') ||
    lowerMsg.includes('পরের') ||
    lowerMsg.includes('next');
  const isAskingHelp =
    lowerMsg.includes('বুঝি না') ||
    lowerMsg.includes('কঠিন') ||
    lowerMsg.includes('আবার') ||
    lowerMsg.includes('help') ||
    lowerMsg.includes('ধীরে');

  if (isAskingStart && mode !== 'quiz') {
    const prevWeakHint = weakList.length
      ? ` (আগের ${weakList[0].banglaMeaning || 'দুর্বল'} বাক্যটাও আমরা একটু রিভিশন করব।)`
      : '';
    return {
      mode: 'builtin',
      banglaReply: `ওয়ালাইকুম আসসালাম ${name}! দারুণ প্রস্তুতি নিয়ে এসেছ${prevWeakHint}। আজকের "${dayLesson.titleBn}" পাঠ থেকে এই কুয়েতি বাক্যটি ভালো করে শোনো, তারপর মাইক বাটনে চাপ দিয়ে ধীরে ধীরে আমার সাথে বলো:`,
      arabicHarakat: target.arabicHarakat,
      arabicPlain: target.arabicPlain,
      banglaPronunciation: target.banglaPronunciation,
      banglaMeaning: target.banglaMeaning,
      dialectNote: target.dialectNote,
      followUpPrompt: `মাইক বাটনে ট্যাপ করে বলো: "${target.banglaPronunciation}"`,
      phraseEvaluation: {
        status: 'learning',
        score: 50,
        mistakeNote: '',
        praisedWord: 'চমৎকার শুরু!',
      },
      teacherMemoryNote: `${name} দিন ${dayLesson.day} (${dayLesson.titleBn}) শুরু করেছে।`,
    };
  }

  if (isAskingHelp) {
    return {
      mode: 'builtin',
      banglaReply: `একদম চিন্তা কোরো না ${name}, আমি আছি! ধীরে ধীরে ভেঙে পড়ো। প্রথমে "ধীরে শুনুন" বাটনে ক্লিক করে উচ্চারণটা ২ বার শোনো। তারপরে শুধু "${target.banglaPronunciation}" বলার চেষ্টা করো।`,
      arabicHarakat: target.arabicHarakat,
      arabicPlain: target.arabicPlain,
      banglaPronunciation: target.banglaPronunciation,
      banglaMeaning: target.banglaMeaning,
      dialectNote: `সহজ টিপস: ${target.dialectNote}`,
      followUpPrompt: `অর্থ মনে রাখো: "${target.banglaMeaning}" — এবার ধীরে বলো।`,
      phraseEvaluation: {
        status: 'weak',
        score: 35,
        mistakeNote: `"${target.banglaPronunciation}" উচ্চারণটি আরও ধীরে প্র্যাকটিস দরকার।`,
        praisedWord: '',
      },
      teacherMemoryNote: `${name} এর "${target.banglaPronunciation}" বাক্যে আরও অনুশীলন দরকার।`,
    };
  }

  if (score >= 72) {
    const phrases = dayLesson.phrases || [];
    const idx = phrases.findIndex((p) => p.id === target.id);
    const nextPhrase = phrases[(idx + 1) % phrases.length] || target;
    return {
      mode: 'builtin',
      banglaReply: `মাশাআল্লাহ ${name}! একদম খাঁটি কুয়েতিদের মতো বলেছ (মিল: ${score}%)! এই বাক্যটি আমি তোমার "পারদর্শী" তালিকায় যোগ করে দিলাম। এবার পরের বাক্যটি চেষ্টা করো:`,
      arabicHarakat: nextPhrase.arabicHarakat,
      arabicPlain: nextPhrase.arabicPlain,
      banglaPronunciation: nextPhrase.banglaPronunciation,
      banglaMeaning: nextPhrase.banglaMeaning,
      dialectNote: nextPhrase.dialectNote,
      followUpPrompt: `এবার বলো: "${nextPhrase.banglaPronunciation}" (${nextPhrase.banglaMeaning})`,
      phraseEvaluation: {
        status: 'mastered',
        score,
        mistakeNote: '',
        praisedWord: target.banglaPronunciation,
      },
      teacherMemoryNote: `${name} "${target.banglaPronunciation}" দারুণ আয়ত্ত করেছে (স্কোর ${score}%)।`,
    };
  }

  if (score >= 38) {
    return {
      mode: 'builtin',
      banglaReply: `খুব কাছাকাছি গেছো ${name}! (মিল: ${score}%)। আরেকটু পরিষ্কার করে বললেই একদম ঠিক হয়ে যাবে। কুয়েতিতে আসল উচ্চারণটা হবে: "${target.banglaPronunciation}"।`,
      arabicHarakat: target.arabicHarakat,
      arabicPlain: target.arabicPlain,
      banglaPronunciation: target.banglaPronunciation,
      banglaMeaning: target.banglaMeaning,
      dialectNote: target.dialectNote,
      followUpPrompt: `আরও একবার শুনে ঠিক এভাবে বলো: "${target.banglaPronunciation}"`,
      phraseEvaluation: {
        status: 'learning',
        score,
        mistakeNote: `"${target.banglaPronunciation}" উচ্চারণটা আরেকবার পরিষ্কার করে বলা দরকার।`,
        praisedWord: 'ভালো চেষ্টা!',
      },
      teacherMemoryNote: `${name} "${target.banglaPronunciation}" কাছাকাছি গেছে (${score}%), আরও ১ বার বললে পাকা হবে।`,
    };
  }

  return {
    mode: 'builtin',
    banglaReply: `ভালো চেষ্টা করেছ ${name}! তবে এখনো পুরোপুরি মিলেনি। কোনো সমস্যা নেই, এভাবেই শেখা হয়। নিচের বাক্যটি "ধীরে শুনুন" বাটনে ক্লিক করে ১ বার শোনো, তারপর হুবহু নকল করে বলো:`,
    arabicHarakat: target.arabicHarakat,
    arabicPlain: target.arabicPlain,
    banglaPronunciation: target.banglaPronunciation,
    banglaMeaning: target.banglaMeaning,
    dialectNote: target.dialectNote,
    followUpPrompt: `টার্গেট বাক্য: "${target.banglaPronunciation}" = ${target.banglaMeaning}`,
    phraseEvaluation: {
      status: 'weak',
      score: Math.max(15, score),
      mistakeNote: `উচ্চারণ: "${target.banglaPronunciation}" (অর্থ: ${target.banglaMeaning})`,
      praisedWord: '',
    },
    teacherMemoryNote: `${name} "${target.banglaMeaning}" বাক্যে আটকে গেছে, পরের সেশনে রিভিশন জরুরি।`,
  };
}

async function callGeminiAPI({ apiKey, systemPrompt, userMessage }) {
  const models = ['gemini-2.5-flash', 'gemini-2.0-flash'];
  let lastErr = null;
  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userMessage }] }],
          generationConfig: {
            temperature: 0.55,
            responseMimeType: 'application/json',
          },
        }),
      });
      if (!resp.ok) {
        const errBody = await resp.text();
        lastErr = new Error(`Gemini ${model} HTTP ${resp.status}: ${errBody.slice(0, 200)}`);
        continue;
      }
      const data = await resp.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      const parsed = JSON.parse(cleaned);
      const allowedStatuses = new Set(['mastered', 'learning', 'weak']);
      const ev = parsed?.phraseEvaluation && typeof parsed.phraseEvaluation === 'object' ? parsed.phraseEvaluation : {};
      const safeStatus = allowedStatuses.has(ev.status) ? ev.status : 'learning';
      const safeScore = Math.max(0, Math.min(100, Math.round(Number(ev.score) || 50)));
      return {
        ...parsed,
        phraseEvaluation: {
          status: safeStatus,
          score: safeScore,
          mistakeNote: String(ev.mistakeNote || '').slice(0, 240),
          praisedWord: String(ev.praisedWord || '').slice(0, 120),
        },
        teacherMemoryNote: String(parsed?.teacherMemoryNote || '').slice(0, 560),
        mode: 'gemini',
        model,
      };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('Gemini API call failed');
}

app.post('/api/teacher/chat', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const {
      message = '',
      dayNumber = 1,
      phraseId = '',
      mode = 'voice_lesson',
      recentTurns = [],
    } = req.body || {};

    const cleanMessage = String(message || '').slice(0, 800).trim();
    if (!cleanMessage) {
      return res.status(400).json({ error: 'Message is required' });
    }

    // Load learner profile and progress from Firestore using verified caller uid
    let profile = null;
    let weakList = [];
    let masteredCount = 0;

    try {
      const profileSnap = await adminDb.collection('learnerProfiles').doc(uid).get();
      if (profileSnap.exists) {
        profile = profileSnap.data();
      }
      const progSnap = await adminDb
        .collection('phraseProgress')
        .where('ownerId', '==', uid)
        .limit(300)
        .get();
      progSnap.forEach((doc) => {
        const d = doc.data();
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
    } catch (dbErr) {
      console.warn('Firestore read warning in /api/teacher/chat:', dbErr.message);
    }

    const dayLesson = getDayLesson(Number(dayNumber) || profile?.currentDay || 1);
    const currentPhrase = (phraseId && getPhraseById(phraseId)) || dayLesson.phrases[0];

    const headerKey = String(req.headers['x-gemini-api-key'] || '').trim();
    const apiKey = headerKey || process.env.GEMINI_API_KEY || '';

    if (apiKey) {
      try {
        const systemPrompt = buildTeacherSystemPrompt({
          profile,
          dayLesson,
          currentPhrase,
          weakList,
          masteredCount,
          recentTurns: Array.isArray(recentTurns) ? recentTurns.slice(-8) : [],
          mode,
        });
        const aiResult = await callGeminiAPI({
          apiKey,
          systemPrompt,
          userMessage: cleanMessage,
        });
        return res.json({
          ok: true,
          ...aiResult,
          evaluatedPhraseId: currentPhrase?.id || '',
        });
      } catch (aiErr) {
        console.warn('Gemini fallback triggered:', aiErr.message);
        const fallback = buildBuiltinResponse({
          message: cleanMessage,
          profile,
          dayLesson,
          currentPhrase,
          weakList,
          mode,
        });
        return res.json({
          ok: true,
          ...fallback,
          evaluatedPhraseId: currentPhrase?.id || '',
          fallbackReason: aiErr.message,
        });
      }
    }

    const builtin = buildBuiltinResponse({
      message: cleanMessage,
      profile,
      dayLesson,
      currentPhrase,
      weakList,
      mode,
    });
    return res.json({
      ok: true,
      ...builtin,
      evaluatedPhraseId: currentPhrase?.id || '',
    });
  } catch (err) {
    console.error('Teacher chat error:', err);
    return res.status(500).json({ error: 'Internal teacher error' });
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
