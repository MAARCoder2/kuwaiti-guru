// Shared pure text safety utilities — zero DOM / Node-only imports so both
// React frontend (src/) and Vercel serverless functions (api/) can import cleanly.

const TIMECODE_ONLY_RE =
  /^\s*\[?\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:\s*(?:[-–—]+|\bto\b)\s*\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?)?\]?\s*$/i;

const PUNCT_OR_DIGITS_ONLY_RE = /^\s*[\d:\s\-–—.,\[\]()/؟!?،؛]+\s*$/;

const LEADING_TIMECODE_RE =
  /^\s*(?:\[?\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:\s*(?:[-–—]+|\bto\b)\s*\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?)?\]?\s*)+/i;

const TRAILING_TIMECODE_RE =
  /(?:\s*\[?\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:\s*(?:[-–—]+|\bto\b)\s*\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?)?\]?)+\s*$/i;

// Strips replacement char, control chars (preserving \t \n \r), PUA, and stray bidi marks/isolates
const UNSAFE_GLYPH_RE = /[\uFFFD\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uE000-\uF8FF\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

// Matches Arabic letters, harakat/diacritics, extended Arabic, Arabic punctuation,
// and keeps consecutive Arabic words separated by spaces together as a single RTL run.
const ARABIC_CHAR_CLASS = '\\u0600-\\u06FF\\u0750-\\u077F\\u08A0-\\u08FF';
const ARABIC_RUN_RE = new RegExp(
  `[${ARABIC_CHAR_CLASS}](?:[${ARABIC_CHAR_CLASS}\\u064B-\\u065F\\u0670\\s،؛؟!.,]*(?:[${ARABIC_CHAR_CLASS}؟،؛]))?`,
  'g'
);

/**
 * Strips accidental leading/trailing timestamp prefixes/suffixes like "[00:01] "
 * when real speech text follows.
 */
export function stripTimestampArtifacts(text = '') {
  const raw = String(text ?? '');
  if (!raw.trim()) return '';
  if (TIMECODE_ONLY_RE.test(raw)) return '';
  const cleaned = raw
    .replace(LEADING_TIMECODE_RE, '')
    .replace(TRAILING_TIMECODE_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned;
}

/**
 * Returns true if a transcript is empty, purely punctuation/digits, or a hallucinated
 * timestamp/timecode string (e.g., "00:00:01 - 00:00:03", "[00:02]").
 */
export function isHallucinatedTranscript(text = '') {
  const raw = String(text ?? '').trim();
  if (!raw) return true;
  if (TIMECODE_ONLY_RE.test(raw)) return true;
  if (PUNCT_OR_DIGITS_ONLY_RE.test(raw)) return true;
  const stripped = stripTimestampArtifacts(raw);
  if (!stripped || TIMECODE_ONLY_RE.test(stripped) || PUNCT_OR_DIGITS_ONLY_RE.test(stripped)) {
    return true;
  }
  return false;
}

/**
 * Removes tofu-causing characters (\uFFFD, control chars, PUA, stray bidi marks/isolates)
 * while strictly preserving Bengali (\u0980-\u09FF), Arabic & full harakat, punctuation, and newlines.
 */
export function sanitizeDisplayText(text = '') {
  return String(text ?? '')
    .replace(UNSAFE_GLYPH_RE, '')
    .replace(/\r\n/g, '\n');
}

/**
 * Splits mixed Bangla + Arabic text into typed tokens so React can wrap Arabic runs
 * in isolated RTL spans without dangerouslySetInnerHTML.
 */
export function splitArabicRuns(text = '') {
  const clean = sanitizeDisplayText(text);
  if (!clean) return [];

  const tokens = [];
  let lastIndex = 0;
  ARABIC_RUN_RE.lastIndex = 0;

  let match;
  while ((match = ARABIC_RUN_RE.exec(clean)) !== null) {
    const start = match.index;
    const rawRun = match[0];
    // Trim any trailing ASCII space/punctuation back out into the surrounding plain text token
    const trimmedRun = rawRun.replace(/[\s.,!]+$/, '');
    const trailingLen = rawRun.length - trimmedRun.length;

    if (start > lastIndex) {
      tokens.push({ type: 'text', value: clean.slice(lastIndex, start) });
    }
    if (trimmedRun) {
      tokens.push({ type: 'arabic', value: trimmedRun });
    }
    lastIndex = start + rawRun.length - trailingLen;
    if (trailingLen > 0) {
      ARABIC_RUN_RE.lastIndex = lastIndex;
    }
  }

  if (lastIndex < clean.length) {
    tokens.push({ type: 'text', value: clean.slice(lastIndex) });
  }

  return tokens;
}

/**
 * Extracts the most recent assistant Arabic phrase (with optional Bangla pronunciation)
 * so follow-up questions like "মানে কী?" disambiguate unclear mixed audio cleanly.
 */
export function extractLastAssistantArabic(recentTurns = []) {
  const list = Array.isArray(recentTurns) ? recentTurns : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const t = list[i];
    if (t?.role === 'assistant' && t?.arabicHarakat) {
      return {
        arabicHarakat: sanitizeDisplayText(String(t.arabicHarakat)).trim().slice(0, 180),
        banglaPronunciation: sanitizeDisplayText(String(t.banglaPronunciation || '')).trim().slice(0, 180),
      };
    }
  }
  return null;
}

/**
 * Shared hardened audio prompt used identically by both client BYO path and Vercel serverless API.
 */
export function buildHardenedAudioPrompt(recentTurns = [], languageFocus = 'bn', options = {}) {
  const spaceId = String(options?.spaceId || '').toLowerCase();
  const practiceMode = String(options?.practiceMode || '').toLowerCase();

  if (spaceId === 'bn__en-ielts') {
    if (practiceMode === 'taster' || practiceMode === 'full_mock') {
      return `Listen carefully to the candidate's short English IELTS Speaking response.
Strict examiner transcription rules:
1. Never output timestamps or timecodes (e.g. 00:00:01 - 00:00:03 or [00:01]) in userTranscript.
2. Transcribe accurately in standard English ONLY — zero Bangla, zero coaching, zero scoring.
3. If the audio is truly silent, clipped, or unintelligible noise, set userTranscript: "" and "audioUnclear": true.
4. Keep spokenScript concise (1-2 natural examiner sentences, one question at a time).`;
    }
    return `ছোট ভয়েস ক্লিপটি মনোযোগ দিয়ে শোনো (ইংরেজি, বাংলা বা মিশ্র হতে পারে)। ছাত্র IELTS Speaking অনুশীলন করছে — সরাসরি, উষ্ণ ও কার্যকর উত্তর দাও।

কঠোর ট্রান্সক্রিপশন নিয়ম:
১. userTranscript-এ কখনো টাইমস্ট্যাম্প বা টাইমকোড লিখবে না (যেমন 00:00:01 - 00:00:03 বা [00:01])।
২. ইংরেজি কথা ইংরেজি হরফে ও বাংলা কথা বাংলা হরফে লেখো।
৩. অডিওটি সত্যিই অস্পষ্ট, ফাঁকা বা কেবল নয়েজ হলে অনুমান না করে userTranscript: "" এবং "audioUnclear": true দাও।`;
  }

  const lastAr = extractLastAssistantArabic(recentTurns);
  const contextLine = lastAr
    ? `\nআগের কুয়েতি বাক্য: "${lastAr.arabicHarakat}"${
        lastAr.banglaPronunciation ? ` (${lastAr.banglaPronunciation})` : ''
      }`
    : '';

  const modeLine =
    languageFocus === 'ar'
      ? 'কুয়েতি বলার চেষ্টা করলে নরমভাবে সংশোধন দাও; নতুন প্রশ্ন করলে সরাসরি উত্তর দাও। শেষে ১টি ছোট প্রশ্ন রাখো।'
      : 'ছাত্র যা জানতে চেয়েছে তারই সরাসরি উষ্ণ উত্তর দাও এবং সংক্ষিপ্ত spokenScript দাও।';

  return `ছোট ভয়েস ক্লিপটি মনোযোগ দিয়ে শোনো (বাংলা, কুয়েতি আরবি বা মিশ্র হতে পারে)। ${modeLine}${contextLine}

কঠোর ট্রান্সক্রিপশন নিয়ম:
১. userTranscript-এ কখনো টাইমস্ট্যাম্প বা টাইমকোড লিখবে না (যেমন 00:00:01 - 00:00:03 বা [00:01])।
২. বাংলা শব্দ বাংলা হরফে ও কুয়েতি/আরবি শব্দ আরবি হরফে বা বাংলা উচ্চারণে লিখবে — কখনো ইংরেজি/ল্যাটিন অক্ষরে উচ্চারণ অনুমান করবে না (যেমন "Sounak anta mani ki" নয়)।
৩. ছাত্র যদি কোনো শব্দের অর্থ জানতে চায় ("মানে কী" / "mane ki"), তবে অস্পষ্ট আরবি শব্দটি ঠিক আগের কুয়েতি বাক্যটির সাথে মিলিয়ে বুঝে সঠিক অর্থ বলো।
৪. অডিওটি সত্যিই অস্পষ্ট, ফাঁকা বা কেবল নয়েজ হলে অনুমান না করে userTranscript: "" এবং "audioUnclear": true দাও।`;
}

/**
 * Fetch wrapper with AbortController timeout + optional external abort signal
 * (for barge-in / overlay close cancellation).
 */
export async function fetchWithTimeout(url, options = {}, timeoutMs = 10000, externalSignal = null) {
  const controller = new AbortController();
  let timedOut = false;
  let timer = null;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason || new Error('Aborted'));
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`Timeout after ${timeoutMs}ms`));
    }, timeoutMs);
  }

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      const tErr = new Error(`Request timed out after ${timeoutMs}ms`);
      tErr.name = 'TimeoutError';
      tErr.isTimeout = true;
      throw tErr;
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}
