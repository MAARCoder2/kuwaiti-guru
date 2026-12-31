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
  SERVER_CHAT_MODELS_FAST,
  SERVER_CHAT_MODELS_SMART,
  SERVER_TTS_MODELS,
  resolveChatModelOrder,
  resolveTtsModelOrder,
} from '../api/_lib/gemini.js';
import { buildPrioritizedProgressSummary } from '../src/lib/voiceAdapter.js';
import { buildAudioCacheKey, hashAudioText } from '../src/lib/audioCache.js';
import { isZeroOrTinyPcmChunk, pcmChunksToWavBuffer, hasRiffHeader } from '../src/lib/pcmStreamPlayer.js';
import {
  LIVE_MODEL_ID,
  LIVE_WS_BASE,
  buildLiveSetupPayload,
  resolveLiveSafeVoice,
  float32ToPcm16Base64,
} from '../src/lib/liveVoiceAdapter.js';
import { PREFERRED_MODELS_FAST, PREFERRED_MODELS_SMART } from '../src/lib/teacherEngine.js';

const t0 = performance.now();

// 1. TTS Verbatim Contract
const sampleSpoken = 'شْلُونَكْ! কুয়েতিতে তুমি কী খেয়েছ বলতে বলবে: شِنُو كَلَيْتْ؟';
const ttsPayload = buildTtsRequestPayload({
  text: sampleSpoken,
  voiceName: 'Charon',
  style: 'warm, friendly, clear tutor tone',
  model: 'gemini-3.8-flash-tts',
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
assert.equal(t35?.thinkingLevel, 'MINIMAL', 'gemini-3.5-flash-lite supports MINIMAL for lightweight/fast tasks');
console.log('PASS 2: Gemini 3.8 thinkingLevel=LOW & gemini-3.5-flash-lite MINIMAL & zero thinkingBudget');

// 3. No Deprecated Models & Fast/Smart/Studio Model Ordering
const allModels = [
  ...PREFERRED_MODELS,
  ...PREFERRED_MODELS_FAST,
  ...PREFERRED_MODELS_SMART,
  ...PREFERRED_TTS_MODELS,
  ...SERVER_CHAT_MODELS,
  ...SERVER_CHAT_MODELS_FAST,
  ...SERVER_CHAT_MODELS_SMART,
  ...SERVER_TTS_MODELS,
];
for (const m of allModels) {
  assert.equal(/gemini-2\.5-flash$|gemini-2\.0-flash|gemini-1\.5/i.test(m), false, `Deprecated model found: ${m}`);
}
assert.equal(PREFERRED_MODELS_FAST[0], 'gemini-3.5-flash-lite', 'Fast mode must try gemini-3.5-flash-lite first');
assert.equal(PREFERRED_MODELS_SMART[0], 'gemini-3.8-flash', 'Smart mode must try gemini-3.8-flash first');
assert.equal(PREFERRED_TTS_MODELS[0], 'gemini-3.8-flash-tts', 'Studio flagship TTS must be default #1');
assert.equal(resolveChatModelOrder('fast')[0], 'gemini-3.5-flash-lite');
assert.equal(resolveChatModelOrder('smart')[0], 'gemini-3.8-flash');
assert.equal(resolveTtsModelOrder('gemini-3.8-flash-lite-tts')[0], 'gemini-3.8-flash-lite-tts');
console.log('PASS 3: Zero deprecated models + Fast/Smart/Studio ordering');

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

// 5. Pluggable Language Pack Contract & spokenScript-first JSON Schema
assert.equal(DEFAULT_SPACE_ID, 'bn__ar-kw');
const kw = getLanguagePack('bn__ar-kw');
assert.equal(kw.direction, 'rtl');
assert.equal(kw.comingSoon, false);
assert.equal(kw.voiceConfig.voiceName, 'Charon');
assert.equal(kw.voiceConfig.ttsModel, 'gemini-3.8-flash-tts');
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
assert.ok(
  sysPrompt.indexOf('"spokenScript"') < sysPrompt.indexOf('"banglaReply"'),
  'spokenScript must appear BEFORE banglaReply in JSON schema for lower latency'
);
assert.ok(typeof kw.buildLiveSystemPrompt === 'function', 'Kuwaiti pack must export buildLiveSystemPrompt');
console.log('PASS 5: Pluggable language packs, spokenScript-first JSON, & prompt guardrails');

// 6. Phase 1 Audit Fix: progressSummary MUST sort weak/overdue BEFORE slicing 60!
const manyProgress = {};
for (let i = 1; i <= 75; i += 1) {
  manyProgress[`m_${i}`] = {
    phraseId: `m_${i}`,
    dayNumber: 1,
    status: 'mastered',
    nextReviewAt: Date.now() + 86400000,
  };
}
manyProgress['weak_a'] = { phraseId: 'weak_a', dayNumber: 2, status: 'weak', nextReviewAt: Date.now() - 5000 };
manyProgress['weak_b'] = { phraseId: 'weak_b', dayNumber: 3, status: 'weak', nextReviewAt: Date.now() - 2000 };
manyProgress['learn_due'] = { phraseId: 'learn_due', dayNumber: 4, status: 'learning', nextReviewAt: Date.now() - 1000 };
const prioritized = buildPrioritizedProgressSummary(manyProgress, { maxItems: 60 });
assert.equal(prioritized.length, 60);
assert.equal(prioritized[0].phraseId, 'weak_a', 'Weak phrase #1 must be first after sort-before-slice');
assert.equal(prioritized[1].phraseId, 'weak_b', 'Weak phrase #2 must be second after sort-before-slice');
assert.equal(prioritized[2].phraseId, 'learn_due', 'Overdue learning phrase must be third after sort-before-slice');
console.log('PASS 6: voiceAdapter progressSummary keeps weak/overdue phrases with >60 mastered items');

// 7. Audio Cache Key Determinism & PCM/WAV Helper Integrity
const k1 = buildAudioCacheKey({ ttsModel: 'gemini-3.8-flash-tts', voiceName: 'Charon', arabicOnly: true, text: 'شْلُونَكْ' });
const k2 = buildAudioCacheKey({ ttsModel: 'gemini-3.8-flash-tts', voiceName: 'Charon', arabicOnly: true, text: '  شْلُونَكْ  ' });
const k3 = buildAudioCacheKey({ ttsModel: 'gemini-3.8-flash-lite-tts', voiceName: 'Charon', arabicOnly: true, text: 'شْلُونَكْ' });
assert.equal(k1, k2, 'Normalized text must produce identical cache keys');
assert.notEqual(k1, k3, 'Different TTS models must produce distinct cache keys');
assert.equal(hashAudioText('شْلُونَكْ').length, 8);
assert.equal(isZeroOrTinyPcmChunk(new Uint8Array([0, 0, 0, 0])), true, 'Must filter <=4B zero chunk');
assert.equal(isZeroOrTinyPcmChunk(new Uint8Array(64)), true, 'Must filter all-zero leading chunk');
const nonZeroChunk = new Uint8Array(64);
nonZeroChunk[10] = 42;
assert.equal(isZeroOrTinyPcmChunk(nonZeroChunk), false, 'Must keep non-zero PCM audio chunk');
const wavBuf = pcmChunksToWavBuffer([nonZeroChunk], 24000);
assert.ok(wavBuf && wavBuf.byteLength === 44 + 64, 'WAV wrapper must prepend exactly 44-byte RIFF header');
assert.equal(hasRiffHeader(new Uint8Array(wavBuf)), true, 'Wrapped WAV must have valid RIFF/WAVE header');
console.log('PASS 7: audioCache key determinism & pcmStreamPlayer zero-chunk/RIFF-WAV integrity');

// 8. Live Mode (gemini-live-1) v1beta Contract Check
assert.equal(LIVE_MODEL_ID, 'models/gemini-live-1');
assert.ok(LIVE_WS_BASE.includes('.v1beta.'), 'Live WebSocket must be pinned to v1beta');
const setup = buildLiveSetupPayload({
  systemPrompt: 'Test prompt',
  voiceName: 'Algenib', // unsupported on Live -> must fall back safely to Fola
  thinkingLevel: 'minimal', // lowercase input -> must normalize to UPPERCASE 'MINIMAL'
});
assert.equal(setup.setup.generationConfig.thinkingConfig.thinkingLevel, 'MINIMAL', 'BidiGenerateContent requires UPPERCASE thinkingLevel');
assert.equal(setup.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Fola', 'Unsupported Live voice must fall back to Fola');
assert.equal(resolveLiveSafeVoice('Charon'), 'Charon');
assert.ok('inputAudioTranscription' in setup.setup && 'outputAudioTranscription' in setup.setup, 'Live setup must enable audio transcription');
assert.equal('thinkingBudget' in setup.setup.generationConfig, false);
assert.equal('enableAffectiveDialog' in setup.setup.generationConfig, false);
assert.equal('proactiveAudio' in setup.setup.generationConfig, false);
const pcmB64 = float32ToPcm16Base64(new Float32Array(320), 16000, 16000);
assert.ok(pcmB64.length > 0, '16 kHz PCM encoder must emit base64');
console.log('PASS 8: gemini-live-1 v1beta UPPERCASE MINIMAL + outputAudioTranscription + zero banned fields');

// 9. Static Hygiene: Harakat in TTS, Inflight Guard, tts-stream Route, No Secrets in dist/
const revCode = fs.readFileSync(path.resolve(process.cwd(), 'src/components/RevisionView.jsx'), 'utf8');
assert.ok(revCode.includes('phrase?.arabicHarakat'), 'RevisionView must pass full arabicHarakat to Gemini TTS');
const vtCode = fs.readFileSync(path.resolve(process.cwd(), 'src/components/VoiceTeacherView.jsx'), 'utf8');
assert.ok(vtCode.includes('currentPhrase.arabicHarakat, false, currentPhrase.arabicPlain'), 'VoiceTeacherView curriculum button must pass arabicHarakat first');
assert.ok(vtCode.includes('synthesizeStream'), 'VoiceTeacherView must wire streaming TTS');
const chatApiCode = fs.readFileSync(path.resolve(process.cwd(), 'api/teacher/chat.js'), 'utf8');
assert.ok(chatApiCode.includes('acquireInflightGuard'), 'api/teacher/chat.js must enforce Redis inflight guard near 30/30');
assert.ok(fs.existsSync(path.resolve(process.cwd(), 'api/teacher/tts-stream.js')), 'api/teacher/tts-stream.js must exist');
const serverCode = fs.readFileSync(path.resolve(process.cwd(), 'server.js'), 'utf8');
assert.ok(serverCode.includes('/api/teacher/tts-stream'), 'server.js must mirror /api/teacher/tts-stream route');
const quotaCode = fs.readFileSync(path.resolve(process.cwd(), 'api/_lib/quota.js'), 'utf8');
assert.ok(quotaCode.includes('quota:inflight:'), 'quota.js must define inflight guard key');
console.log('PASS 9: Harakat TTS, streaming route, server.js sync, and Redis inflight guard verified');

// 10. Dist Secret Leakage Check (if built)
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
  console.log('PASS 10: Zero server secret tokens leaked in dist/');
} else {
  console.log('SKIP 10: dist/ not built yet');
}

// 11. vercel.json Rewrite Exclusion
const vercelCfg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8'));
const rewriteSrc = vercelCfg.rewrites?.[0]?.source || '';
assert.ok(rewriteSrc.includes('api'), 'vercel.json rewrite must exclude /api/*');
console.log('PASS 11: vercel.json excludes /api/* from SPA rewrite');

const elapsed = Math.round(performance.now() - t0);
console.log(`ALL PHASE 2 EVAL SMOKE CHECKS PASSED in ${elapsed}ms`);
