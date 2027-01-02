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
import {
  PREFERRED_MODELS_FAST,
  PREFERRED_MODELS_SMART,
  resolveModelListSync,
  extractTutorCardFromLiveTurn,
} from '../src/lib/teacherEngine.js';
import {
  isHallucinatedTranscript,
  stripTimestampArtifacts,
  sanitizeDisplayText,
  splitArabicRuns,
  buildHardenedAudioPrompt,
} from '../src/lib/textSafety.js';
import {
  markModelCooldown,
  clearModelCooldowns,
  orderModelsByHealth,
} from '../src/lib/modelHealth.js';
import {
  computeIeltsOverallBand,
  normalizeIeltsReport,
  serializeCompactIeltsReport,
  utf8Length,
} from '../src/lib/ieltsScoring.js';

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
const t36 = buildThinkingConfigForModel('gemini-3.6-flash', true);
assert.equal(t36?.thinkingLevel, 'MINIMAL', 'gemini-3.6-flash supports MINIMAL');
const t4h = buildThinkingConfigForModel('gemini-4-hydrogen', true);
assert.equal(t4h?.thinkingLevel, 'LOW', 'gemini-4-hydrogen must use LOW');
console.log('PASS 2: Gemini 3.8/4 thinkingLevel=LOW & 3.5-lite/3.6 MINIMAL & zero thinkingBudget');

// 3. No Deprecated Models & Fast/Smart/Audio/Studio Model Ordering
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
assert.equal(resolveChatModelOrder('fast', false)[0], 'gemini-3.5-flash-lite');
assert.equal(resolveChatModelOrder('smart', false)[0], 'gemini-3.8-flash');
assert.equal(resolveChatModelOrder('fast', true)[0], 'gemini-3.8-flash', 'Audio turns must prefer 3.8-flash LOW first');
assert.equal(resolveModelListSync('fast', false)[0], 'gemini-3.5-flash-lite');
assert.equal(resolveModelListSync('fast', true)[0], 'gemini-3.8-flash');
assert.equal(resolveTtsModelOrder('gemini-3.8-flash-lite-tts')[0], 'gemini-3.8-flash-lite-tts');
console.log('PASS 3: Zero deprecated models + Fast/Smart/Audio/Studio ordering');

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

// 5. Pluggable Language Pack Contract, spokenScript-first JSON Schema & Anti-Literal/Fusha Rules
assert.equal(DEFAULT_SPACE_ID, 'bn__ar-kw');
const kw = getLanguagePack('bn__ar-kw');
assert.equal(kw.direction, 'rtl');
assert.equal(kw.comingSoon, false);
assert.equal(kw.voiceConfig.voiceName, 'Charon');
assert.equal(kw.voiceConfig.ttsModel, 'gemini-3.8-flash-tts');
assert.ok(Array.isArray(kw.weeks) && kw.weeks.length === 4, 'Kuwaiti pack must expose 4 weeks');
const ielts = getLanguagePack('bn__en-ielts');
assert.equal(ielts.direction, 'ltr');
assert.equal(ielts.comingSoon, false, 'Phase 3 IELTS pack must be active');
assert.equal(ielts.supportsHarakat, false, 'IELTS pack must disable Arabic Harakat');
assert.equal(ielts.days.length, 30, 'IELTS pack must have 30 Speaking days');
assert.ok(Array.isArray(ielts.weeks) && ielts.weeks.length === 4, 'IELTS pack must expose 4 weeks');
assert.equal(ielts.rubric.type, 'ielts_speaking_band_1_9');
assert.equal(listAvailableTargetLangs('bn').length, 2);
// Ensure Kuwaiti pack remains isolated
assert.equal(getLanguagePack('bn__ar-kw').supportsHarakat, true);
assert.equal(getLanguagePack('bn__ar-kw').teacherName, 'উস্তাদ কুয়েতি');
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
assert.ok(sysPrompt.includes('وِإِنْتَ'), 'Must coach Fusha وَأَنْتَ -> Kuwaiti وِإِنْتَ');
assert.ok(sysPrompt.includes('মানসিকভাবে কুয়েতেই থাকি'), 'Must forbid literal virtual presence translation');
assert.ok(sysPrompt.includes('"audioUnclear"'), 'JSON schema must include audioUnclear flag');
assert.ok(
  sysPrompt.indexOf('"spokenScript"') < sysPrompt.indexOf('"banglaReply"'),
  'spokenScript must appear BEFORE banglaReply in JSON schema for lower latency'
);
const livePrompt = kw.buildLiveSystemPrompt({
  profile: { displayName: 'রাকিব' },
  dayLesson: { day: 1, titleBn: 'পরিচয়' },
  currentPhrase: { arabicHarakat: 'شْلُونَكْ', banglaMeaning: 'কেমন আছ?' },
});
assert.ok(livePrompt.includes('وِإِنْتَ'), 'Live prompt must include Kuwaiti وِإِنْتَ coaching');
assert.ok(livePrompt.includes('মানসিকভাবে কুয়েতেই থাকি'), 'Live prompt must forbid literal presence reply');
console.log('PASS 5: Pluggable language packs, spokenScript-first JSON, anti-literal & Fusha->Kuwaiti rules');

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

// 8. Live Mode (gemini-live-1) v1beta Contract + customVocabulary Fallback Check
assert.equal(LIVE_MODEL_ID, 'models/gemini-live-1');
assert.ok(LIVE_WS_BASE.includes('.v1beta.'), 'Live WebSocket must be pinned to v1beta');
const setup = buildLiveSetupPayload({
  systemPrompt: 'Test prompt',
  voiceName: 'Algenib',
  thinkingLevel: 'minimal',
});
assert.equal(setup.setup.generationConfig.thinkingConfig.thinkingLevel, 'MINIMAL', 'BidiGenerateContent requires UPPERCASE thinkingLevel');
assert.equal(setup.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Fola', 'Unsupported Live voice must fall back to Fola');
assert.equal(resolveLiveSafeVoice('Charon'), 'Charon');
assert.ok(Array.isArray(setup.setup.inputAudioTranscription?.customVocabulary), 'Live setup must pass customVocabulary by default');
const setupNoVocab = buildLiveSetupPayload({
  systemPrompt: 'Test prompt',
  voiceName: 'Charon',
  includeCustomVocabulary: false,
});
assert.equal(setupNoVocab.setup.inputAudioTranscription?.customVocabulary, undefined, 'Fallback setup must omit customVocabulary');
assert.ok('outputAudioTranscription' in setup.setup, 'Live setup must enable outputAudioTranscription');
assert.equal('thinkingBudget' in setup.setup.generationConfig, false);
assert.equal('enableAffectiveDialog' in setup.setup.generationConfig, false);
assert.equal('proactiveAudio' in setup.setup.generationConfig, false);
const pcmB64 = float32ToPcm16Base64(new Float32Array(320), 16000, 16000);
assert.ok(pcmB64.length > 0, '16 kHz PCM encoder must emit base64');
console.log('PASS 8: gemini-live-1 v1beta UPPERCASE MINIMAL + customVocabulary fallback + zero banned fields');

// 9. Text Safety & Hallucination Filter Checks (Mobile Bug Fixes #2, #3, #5)
assert.equal(isHallucinatedTranscript('00:00:01 - 00:00:03'), true);
assert.equal(isHallucinatedTranscript('[00:02]'), true);
assert.equal(isHallucinatedTranscript('00:05'), true);
assert.equal(isHallucinatedTranscript('   '), true);
assert.equal(isHallucinatedTranscript('শ্লোনাক আন্তা মানে কী?'), false);
assert.equal(stripTimestampArtifacts('[00:01] শ্লোনাক আন্তা মানে কী?'), 'শ্লোনাক আন্তা মানে কী?');
const sanitized = sanitizeDisplayText('أَنَا \uFFFD\uE001 إِسْمِي');
assert.equal(sanitized.includes('\uFFFD'), false, 'Must drop replacement char');
assert.equal(sanitized.includes('\uE001'), false, 'Must drop PUA tofu char');
assert.ok(sanitized.includes('أَنَا') && sanitized.includes('إِسْمِي'), 'Must preserve Arabic letters & harakat');
const runs = splitArabicRuns('আপনি বলেছেন: شِنُو اِسْمَكْ؟ কেমন?');
assert.ok(runs.some((r) => r.type === 'arabic' && r.value.includes('شِنُو اِسْمَكْ؟')), 'Must isolate consecutive Arabic run');
assert.ok(runs.some((r) => r.type === 'text' && r.value.includes('আপনি বলেছেন')), 'Must preserve Bangla text run');
const audioPromptCtx = buildHardenedAudioPrompt(
  [{ role: 'assistant', arabicHarakat: 'شْلُونَكْ أَنْتَ؟', banglaPronunciation: 'শ্লোনাক আনতা' }],
  'bn'
);
assert.ok(audioPromptCtx.includes('شْلُونَكْ أَنْتَ؟'), 'Hardened audioPrompt must inject previous Arabic phrase');
assert.ok(audioPromptCtx.includes('শ্লোনাক আনতা'), 'Hardened audioPrompt must inject previous pronunciation');
assert.equal(typeof extractTutorCardFromLiveTurn, 'function', 'Live card extractor must be exported');
console.log('PASS 9: textSafety hallucination guard, tofu sanitization, RTL run splitting & hardened audioPrompt');

// 10. Static Hygiene: Harakat TTS, 422 Guard, Mic onstart/100ms, Inflight Guard, tts-stream, MixedText
const revCode = fs.readFileSync(path.resolve(process.cwd(), 'src/components/RevisionView.jsx'), 'utf8');
assert.ok(revCode.includes('phrase?.arabicHarakat'), 'RevisionView must pass full arabicHarakat to Gemini TTS');
const vtCode = fs.readFileSync(path.resolve(process.cwd(), 'src/components/VoiceTeacherView.jsx'), 'utf8');
assert.ok(vtCode.includes('currentPhrase.arabicHarakat, false, currentPhrase.arabicPlain'), 'VoiceTeacherView curriculum button must pass arabicHarakat first');
assert.ok(vtCode.includes('synthesizeStream'), 'VoiceTeacherView must wire streaming TTS');
assert.ok(vtCode.includes('extractTutorCardFromLiveTurn'), 'VoiceTeacherView must enrich Live Mode turns');
assert.ok(vtCode.includes('MixedText'), 'VoiceTeacherView chat bubbles must use MixedText');
assert.ok(vtCode.includes("setOrbState('arming')"), 'VoiceTeacherView must use arming phase before onstart');
const voiceCode = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/voice.js'), 'utf8');
assert.ok(voiceCode.includes('mediaRecorder.onstart'), 'createAudioRecorder must wait for mediaRecorder.onstart');
assert.ok(voiceCode.includes('mediaRecorder.start(100)'), 'createAudioRecorder must use 100ms timeslice');
const chatApiCode = fs.readFileSync(path.resolve(process.cwd(), 'api/teacher/chat.js'), 'utf8');
assert.ok(chatApiCode.includes('acquireInflightGuard'), 'api/teacher/chat.js must enforce Redis inflight guard near 30/30');
assert.ok(chatApiCode.includes('AUDIO_UNCLEAR') && chatApiCode.includes('422'), 'api/teacher/chat.js must return 422 AUDIO_UNCLEAR before charging');
assert.ok(
  chatApiCode.indexOf('AUDIO_UNCLEAR') < chatApiCode.lastIndexOf('chargeTurnAtomically('),
  '422 check must run BEFORE chat chargeTurnAtomically'
);
assert.ok(fs.existsSync(path.resolve(process.cwd(), 'api/teacher/tts-stream.js')), 'api/teacher/tts-stream.js must exist');
const serverCode = fs.readFileSync(path.resolve(process.cwd(), 'server.js'), 'utf8');
assert.ok(serverCode.includes('/api/teacher/tts-stream'), 'server.js must mirror /api/teacher/tts-stream route');
assert.ok(serverCode.includes('AUDIO_UNCLEAR'), 'server.js must mirror 422 AUDIO_UNCLEAR guard');
const quotaCode = fs.readFileSync(path.resolve(process.cwd(), 'api/_lib/quota.js'), 'utf8');
assert.ok(quotaCode.includes('quota:inflight:'), 'quota.js must define inflight guard key');
const indexHtml = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
assert.ok(indexHtml.includes('Noto+Sans+Arabic'), 'index.html must load Noto Sans Arabic fallback');
console.log('PASS 10: Static hygiene (Harakat TTS, 422 before charge, mic onstart/100ms, MixedText, Noto Sans Arabic)');

// 11. Dist Secret Leakage Check (if built)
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
  console.log('PASS 11: Zero server secret tokens leaked in dist/');
} else {
  console.log('SKIP 11: dist/ not built yet');
}

// 12. vercel.json Rewrite Exclusion
const vercelCfg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8'));
const rewriteSrc = vercelCfg.rewrites?.[0]?.source || '';
assert.ok(rewriteSrc.includes('api'), 'vercel.json rewrite must exclude /api/*');
console.log('PASS 12: vercel.json excludes /api/* from SPA rewrite');

// 13. Phase 3 IELTS Deterministic Band Scoring & Compact Persistence (<= 380 / 370 UTF-8 bytes)
assert.equal(computeIeltsOverallBand(6, 6, 6.5, 6.5), 6.5, 'Official IELTS rounding: 6.25 -> 6.5');
assert.equal(computeIeltsOverallBand(7, 6.5, 6.5, 7), 7, 'Official IELTS rounding: 6.75 -> 7.0');
assert.equal(computeIeltsOverallBand(6, 6, 6, 6.5), 6, 'Official IELTS rounding: 6.125 -> 6.0');
const normalizedReport = normalizeIeltsReport(
  {
    overallBand: 9.0, // must be IGNORED!
    fluencyCoherence: { band: 6, evidence: 'I like it', fixBn: 'আরও বড় করুন', fixEn: 'I really enjoy it because...' },
    lexicalResource: { band: 6, evidence: 'very good', fixBn: 'স্বাভাবিক শব্দ ব্যবহার করুন', fixEn: 'remarkably welcoming' },
    grammaticalRange: { band: 6.5, evidence: 'I go yesterday', fixBn: 'পাস্ট টেন্স ঠিক করুন', fixEn: 'I went there yesterday' },
    pronunciation: { band: 6.5, evidence: 'clear overall', fixBn: 'th স্পষ্ট করুন', fixEn: 'think /θɪŋk/' },
    templateWarning: '',
  },
  { mockType: 'taster', accent: 'british', targetBand: 7.0 }
);
assert.equal(normalizedReport.overallBand, 6.5, 'normalizeIeltsReport must NEVER trust LLM overallBand');
const compactJson = serializeCompactIeltsReport(normalizedReport);
const compactBytes = utf8Length(compactJson);
assert.ok(compactBytes <= 370, `Compact IELTS report must fit store.js 370B cap, got ${compactBytes}B`);
assert.ok(compactBytes <= 380, `Compact IELTS report must be <=380B, got ${compactBytes}B`);
console.log(`PASS 13: IELTS deterministic band rounding + compact persistence (${compactBytes}B <= 370B)`);

// 14. Phase 3 modelHealth 60s Cooldown Failover & server.js / chat.js Sync
clearModelCooldowns();
const baseNow = 1000000;
markModelCooldown('gemini-3.8-flash', '429', null, baseNow);
const reordered = orderModelsByHealth(['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'], baseNow + 1000);
assert.equal(reordered[0], 'gemini-3.6-flash', '429-cooled model must move behind healthy models during 60s TTL');
assert.equal(reordered[reordered.length - 1], 'gemini-3.8-flash');
const afterCooldown = orderModelsByHealth(['gemini-3.8-flash', 'gemini-3.6-flash'], baseNow + 61000);
assert.equal(afterCooldown[0], 'gemini-3.8-flash', 'Model must recover immediately after 60s cooldown');
clearModelCooldowns();
assert.ok(chatApiCode.includes("action === 'ielts_eval'"), 'api/teacher/chat.js must support metered ielts_eval');
assert.ok(serverCode.includes("action === 'ielts_eval'"), 'server.js must mirror metered ielts_eval');
assert.ok(chatApiCode.includes('llmFailReason') && serverCode.includes('llmFailReason'), 'chat.js and server.js must return llmFailReason');
const geminiLibCode = fs.readFileSync(path.resolve(process.cwd(), 'api/_lib/gemini.js'), 'utf8');
assert.ok(geminiLibCode.includes('markModelCooldown') && geminiLibCode.includes('orderModelsByHealth'), 'api/_lib/gemini.js must use modelHealth cooldown failover');
console.log('PASS 14: modelHealth 60s 429 cooldown failover + server.js / chat.js IELTS eval sync');

const elapsed = Math.round(performance.now() - t0);
console.log(`ALL PHASE 3 EVAL SMOKE CHECKS PASSED in ${elapsed}ms`);
