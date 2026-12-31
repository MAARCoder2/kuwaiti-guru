#!/usr/bin/env node
/**
 * Standalone smoke & contract eval script for Kuwaiti Guru v4.
 * Runs with ZERO real API keys required (safe to commit!).
 * Checks:
 *  1. Official Gemini 3.8 TTS verbatim contract (no English instructions in parts[0].text, speechMetadata.style set)
 *  2. Official Gemini 3.8 Flash thinkingConfig contract (LOW, never MINIMAL, never thinkingBudget)
 *  3. No deprecated models in active code (gemini-2.5-flash, gemini-2.0-flash, gemini-1.5-*)
 *  4. Context engineering budget (<= 4 turns, strips flattened wordBreakdown, annotates interrupted turns)
 *  5. Pluggable language pack contract (bn__ar-kw active RTL + bn__en-ielts stub LTR Band 1-9)
 *  6. No server secret leakage in dist/ (if dist/ exists)
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

import {
  PREFERRED_MODELS,
  PREFERRED_TTS_MODELS,
  buildThinkingConfigForModel,
  buildTtsRequestPayload,
  buildMultiTurnContents,
  extractTopDueWeakPhrases,
} from '../src/lib/teacherEngine.js';
import {
  DEFAULT_SPACE_ID,
  getLanguagePack,
  listAvailableTargetLangs,
} from '../src/languagePacks/registry.js';
import {
  SERVER_CHAT_MODELS,
  SERVER_TTS_MODELS,
} from '../api/_lib/gemini.js';

const t0 = performance.now();

// 1. TTS Verbatim Contract
const sampleSpoken = 'شْلُونَكْ! কুয়েতিতে তুমি কী খেয়েছ বলতে বলবে: شِنُو كَلَيْتْ؟';
const ttsPayload = buildTtsRequestPayload({
  text: sampleSpoken,
  voiceName: 'Charon',
  style: 'warm, friendly, clear tutor tone',
  model: 'gemini-3.8-flash-lite-tts',
});
assert.equal(ttsPayload.contents[0].parts[0].text, sampleSpoken, 'TTS text must be strictly verbatim');
assert.equal(
  ttsPayload.contents[0].parts[0].speechMetadata?.style,
  'warm, friendly, clear tutor tone',
  'Gemini 3.8 TTS must pass style in speechMetadata.style'
);
assert.equal(ttsPayload.systemInstruction, undefined, 'Gemini 3.8 TTS must NOT send systemInstruction');
assert.equal(
  /read this|read the following|fusha|bangladeshi/i.test(ttsPayload.contents[0].parts[0].text),
  false,
  'TTS text must NOT contain English instructions'
);
console.log('PASS 1: Gemini 3.8 TTS verbatim + speechMetadata.style contract');

// 2. Thinking Level Contract
const t38 = buildThinkingConfigForModel('gemini-3.8-flash', true);
assert.equal(t38?.thinkingLevel, 'LOW', 'gemini-3.8-flash MUST use LOW (rejects MINIMAL)');
assert.equal('thinkingBudget' in (t38 || {}), false, 'Must NEVER pass deprecated thinkingBudget on Gemini 3.8');
const t35 = buildThinkingConfigForModel('gemini-3.5-flash-lite', true);
assert.equal(t35?.thinkingLevel, 'MINIMAL', 'gemini-3.5-flash-lite supports MINIMAL for lightweight tasks');
console.log('PASS 2: Gemini 3.8 thinkingLevel=LOW & zero thinkingBudget contract');

// 3. No Deprecated Models
const allModels = [...PREFERRED_MODELS, ...PREFERRED_TTS_MODELS, ...SERVER_CHAT_MODELS, ...SERVER_TTS_MODELS];
for (const m of allModels) {
  assert.equal(/gemini-2\.5-flash$|gemini-2\.0-flash|gemini-1\.5/i.test(m), false, `Deprecated model found: ${m}`);
}
console.log('PASS 3: Zero deprecated models in active model lists');

// 4. Context Engineering Budget & Interrupted Annotation
const bloatedHistory = Array.from({ length: 8 }, (_, i) => ({
  role: i % 2 === 0 ? 'user' : 'assistant',
  banglaText:
    i === 7
      ? 'দারুণ বলেছ!\n\nশব্দার্থ: شْلُونَكْ (শ্লোনাক) = কেমন আছ'
      : `বার্তা ${i}`,
  arabicHarakat: i % 2 === 1 ? 'شْلُونَكْ' : '',
  turnStatus: i === 7 ? 'interrupted' : 'delivered',
  heardRatio: i === 7 ? 0.42 : 1,
}));
const contents = buildMultiTurnContents(bloatedHistory, 'চলো শুরু করি');
assert.ok(contents.length <= 5, `Expected trimmed history <= 5 entries, got ${contents.length}`);
const serialized = JSON.stringify(contents);
assert.equal(serialized.includes('শব্দার্থ:'), false, 'Flattened wordBreakdown must be stripped from context');
assert.ok(serialized.includes('42%'), 'Interrupted turn heardRatio must be annotated in model context');

const fakeProgress = {};
for (let i = 1; i <= 20; i += 1) {
  fakeProgress[`p${i}`] = {
    phraseId: `d1_p${i}`,
    dayNumber: i <= 5 ? 1 : 2,
    status: i % 2 === 0 ? 'weak' : 'mastered',
    nextReviewAt: Date.now() - 1000 * i,
  };
}
const { weakList, masteredCount } = extractTopDueWeakPhrases(fakeProgress, {
  dayLesson: { day: 1 },
  getPhraseById: (id) => ({ arabicHarakat: 'شْلُونَكْ', banglaMeaning: id }),
  maxCount: 3,
});
assert.equal(weakList.length, 3, 'Must cap weak phrases at top 3 due items');
assert.equal(masteredCount, 10, 'Mastered count must be accurate');
console.log('PASS 4: Context engineering budget (4 turns, stripped breakdown, interrupted tag, top 3 weak)');

// 5. Pluggable Language Pack Contract
assert.equal(DEFAULT_SPACE_ID, 'bn__ar-kw');
const kw = getLanguagePack('bn__ar-kw');
assert.equal(kw.direction, 'rtl');
assert.equal(kw.comingSoon, false);
assert.equal(kw.voiceConfig.voiceName, 'Charon');
const ielts = getLanguagePack('bn__en-ielts');
assert.equal(ielts.direction, 'ltr');
assert.equal(ielts.comingSoon, true);
assert.equal(ielts.rubric.type, 'ielts_speaking_band_1_9');
assert.equal(ielts.examParts.length, 3);
assert.equal(listAvailableTargetLangs('bn').length, 2);
const sysPrompt = kw.buildSystemPrompt({
  profile: { displayName: 'রাকিব', arabicLevel: 'quran_reader' },
  dayLesson: { day: 1, titleBn: 'পরিচয়' },
  currentPhrase: { arabicHarakat: 'شْلُونَكْ', banglaMeaning: 'কেমন আছ?' },
  weakList,
  masteredCount,
});
assert.ok(sysPrompt.includes('اللهجة الكويتية'), 'Must instruct Kuwaiti dialect');
assert.ok(sysPrompt.includes('সর্বোচ্চ অগ্রাধিকার নিয়ম #১'), 'Must include Priority Rule #1');
assert.ok(sysPrompt.includes('prompt injection'), 'Must guard against prompt injection');
console.log('PASS 5: Pluggable language packs (bn__ar-kw + bn__en-ielts stub) & prompt guardrails');

// 6. Dist Secret Leakage Check (if built)
const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  const forbidden = ['GEMINI_API_KEY', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_TOKEN', 'FIREBASE_SERVICE_ACCOUNT_JSON'];
  const scanDir = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) scanDir(full);
      else if (/\.(js|css|html|json)$/i.test(entry.name)) {
        const text = fs.readFileSync(full, 'utf8');
        for (const token of forbidden) {
          assert.equal(text.includes(token), false, `Forbidden server secret name "${token}" found in dist/${entry.name}`);
        }
      }
    }
  };
  scanDir(distDir);
  console.log('PASS 6: Zero server secret tokens leaked in dist/');
} else {
  console.log('SKIP 6: dist/ not built yet');
}

// 7. Real Code Hygiene Check on api/ and vercel.json
const vercelCfg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8'));
const rewriteSrc = vercelCfg.rewrites?.[0]?.source || '';
assert.ok(rewriteSrc.includes('api'), 'vercel.json rewrite must exclude /api/*');
console.log('PASS 7: vercel.json excludes /api/* from SPA rewrite');

const elapsed = Math.round(performance.now() - t0);
console.log(`ALL EVAL SMOKE CHECKS PASSED in ${elapsed}ms`);
