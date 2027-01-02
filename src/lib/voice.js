// Unified Press-and-Hold MediaRecorder + Zero-Leak Mic Registry + Gemini Native TTS Streaming (PCM/WAV)
// + Persistent IndexedDB Audio Cache + Mobile-Safe Local speechSynthesis Fallback

import {
  unlockPcmAudioContext,
  createPcmStreamPlayer,
  base64ToBytes,
  hasRiffHeader,
  pcmChunksToWavBuffer,
} from './pcmStreamPlayer.js';
import {
  getCachedAudioUrlSync,
  getCachedAudioUrlAsync,
  putCachedAudioBuffer,
  revokeL1AudioUrls,
} from './audioCache.js';

let activeSpeechToken = 0;
let activeWatchdogTimer = null;
let cachedVoices = [];
let voicesListenerAttached = false;
let activeStreamPlayer = null;
let activeStreamAbort = null;

// ---------- Centralized Global Microphone Leak Prevention ----------
const activeMicStreams = new Set();
const activeAudioContexts = new Set();
const activeRecorders = new Set();
const activeRafIds = new Set();
const activeMaxTimers = new Set();
const externalMicCleanups = new Set();

function registerStream(stream) {
  if (stream) activeMicStreams.add(stream);
}

function unregisterStream(stream) {
  if (stream) activeMicStreams.delete(stream);
}

/**
 * Allows external adapters (such as Live Mode WebSocket/AudioWorklet) to register
 * hardware teardown callbacks so releaseAllMicrophoneResources() kills EVERY mic instantly.
 */
export function registerExternalMicResource(cleanupFn) {
  if (typeof cleanupFn !== 'function') return () => {};
  externalMicCleanups.add(cleanupFn);
  return () => externalMicCleanups.delete(cleanupFn);
}

export function unregisterExternalMicResource(cleanupFn) {
  if (cleanupFn) externalMicCleanups.delete(cleanupFn);
}

/**
 * Guarantees Android/iOS/Desktop microphone hardware indicator turns OFF immediately.
 * Safe to call repeatedly from pointerup, pointercancel, lostpointercapture,
 * closeAgentMode, visibilitychange, pagehide, beforeunload, and React unmount.
 */
export function releaseAllMicrophoneResources() {
  for (const cleanup of Array.from(externalMicCleanups)) {
    try {
      cleanup();
    } catch {}
  }
  externalMicCleanups.clear();

  for (const timer of activeMaxTimers) {
    try {
      clearTimeout(timer);
    } catch {}
  }
  activeMaxTimers.clear();

  for (const raf of activeRafIds) {
    try {
      cancelAnimationFrame(raf);
    } catch {}
  }
  activeRafIds.clear();

  for (const rec of activeRecorders) {
    try {
      if (rec.state !== 'inactive') {
        rec.onstop = null;
        rec.stop();
      }
    } catch {}
  }
  activeRecorders.clear();

  for (const stream of activeMicStreams) {
    try {
      stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {}
      });
    } catch {}
  }
  activeMicStreams.clear();

  for (const ctx of activeAudioContexts) {
    try {
      if (ctx.state !== 'closed') {
        ctx.close().catch(() => {});
      }
    } catch {}
  }
  activeAudioContexts.clear();
}

export function getActiveMicResourceCount() {
  return (
    activeMicStreams.size +
    activeAudioContexts.size +
    activeRecorders.size +
    activeRafIds.size +
    activeMaxTimers.size +
    externalMicCleanups.size
  );
}

// ---------- Single Reusable HTMLAudioElement + In-Memory WAV Cache ----------
let sharedAudioEl = null;
let audioUnlocked = false;
const audioUrlCache = new Map(); // legacy fallback map key -> objectUrl
const MAX_CACHE_ENTRIES = 60;

// Tiny 44-byte + 2-byte silent WAV for synchronous autoplay unlock on Opera Mobile / Chrome Android / iOS
const SILENT_WAV_DATA_URL =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

function getSharedAudio() {
  if (typeof window === 'undefined' || typeof window.Audio === 'undefined') return null;
  if (!sharedAudioEl) {
    sharedAudioEl = new window.Audio();
    sharedAudioEl.preload = 'auto';
    sharedAudioEl.playsInline = true;
    try {
      sharedAudioEl.setAttribute('playsinline', 'true');
      sharedAudioEl.setAttribute('webkit-playsinline', 'true');
    } catch {}
  }
  return sharedAudioEl;
}

/**
 * Call synchronously inside user gesture (onPointerUp / tap) so Opera Mobile, Chrome Android,
 * and iOS Safari allow async Gemini Native TTS (streaming PCM + unary WAV) right after API response arrives.
 */
export function unlockAudioPlayback() {
  unlockSpeechSynthesis();
  unlockPcmAudioContext();
  const audio = getSharedAudio();
  if (!audio || audioUnlocked) return;
  try {
    audio.muted = true;
    audio.src = SILENT_WAV_DATA_URL;
    const p = audio.play();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        audio.pause();
        audio.currentTime = 0;
        audio.muted = false;
        audioUnlocked = true;
      }).catch(() => {
        audio.muted = false;
      });
    } else {
      audio.muted = false;
      audioUnlocked = true;
    }
  } catch {
    if (audio) audio.muted = false;
  }
}

function base64ToUint8Array(base64) {
  const clean = String(base64 || '').replace(/^data:[^;]+;base64,/, '').trim();
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function parseSampleRateFromMime(mimeType, fallback = 24000) {
  const match = String(mimeType || '').match(/rate=(\d{4,6})/i);
  const parsed = match ? Number(match[1]) : fallback;
  return Number.isFinite(parsed) && parsed >= 8000 && parsed <= 96000 ? parsed : fallback;
}

function hasRiffWaveHeader(bytes) {
  if (!bytes || bytes.length < 12) return false;
  return (
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x41 && // A
    bytes[10] === 0x56 && // V
    bytes[11] === 0x45 // E
  );
}

/**
 * Converts Gemini TTS base64 audio into a browser-playable WAV Blob URL.
 * Automatically detects whether Gemini already returned a WAV file (e.g., gemini-3.8-*-tts)
 * or raw 16-bit mono PCM (e.g., gemini-2.5-flash-preview-tts) so headers are NEVER double-prepended!
 */
export function pcmOrWavBase64ToUrl(base64, mimeType = 'audio/L16;codec=pcm;rate=24000') {
  const bytes = base64ToUint8Array(base64);
  const lowerMime = String(mimeType || '').toLowerCase();

  if (lowerMime.includes('wav') || hasRiffWaveHeader(bytes)) {
    const blob = new Blob([bytes], { type: 'audio/wav' });
    return URL.createObjectURL(blob);
  }

  // Build standard 44-byte RIFF/WAVE header for mono 16-bit signed little-endian PCM
  const sampleRate = parseSampleRateFromMime(mimeType, 24000);
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = bytes.byteLength;

  const wavBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(wavBuffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  new Uint8Array(wavBuffer, 44).set(bytes);
  const blob = new Blob([wavBuffer], { type: 'audio/wav' });
  return URL.createObjectURL(blob);
}

export function getCachedAudioUrl(key) {
  if (!key) return '';
  return audioUrlCache.get(key) || '';
}

function isUrlStillReferenced(targetUrl) {
  for (const val of audioUrlCache.values()) {
    if (val === targetUrl) return true;
  }
  return false;
}

export function setCachedAudioUrl(key, url) {
  if (!key || !url) return;
  const previous = audioUrlCache.get(key);
  audioUrlCache.set(key, url);
  if (previous && previous !== url && !isUrlStillReferenced(previous)) {
    try {
      URL.revokeObjectURL(previous);
    } catch {}
  }
  // Evict oldest entry if cache grows past limit
  if (audioUrlCache.size > MAX_CACHE_ENTRIES) {
    const firstKey = audioUrlCache.keys().next().value;
    if (firstKey && firstKey !== key) {
      const oldUrl = audioUrlCache.get(firstKey);
      audioUrlCache.delete(firstKey);
      if (oldUrl && !isUrlStillReferenced(oldUrl)) {
        try {
          URL.revokeObjectURL(oldUrl);
        } catch {}
      }
    }
  }
}

export function revokeAllCachedAudioUrls() {
  revokeL1AudioUrls();
  const uniqueUrls = new Set(audioUrlCache.values());
  audioUrlCache.clear();
  for (const url of uniqueUrls) {
    try {
      URL.revokeObjectURL(url);
    } catch {}
  }
}

export function playAudioUrl(url, { playbackRate = 1.0, onStart, onEnd, onError } = {}) {
  const audio = getSharedAudio();
  if (!audio || !url) {
    if (onError) onError(new Error('Audio element unavailable'));
    return false;
  }

  stopSpeaking();
  const token = activeSpeechToken;

  let finished = false;
  const cleanupListeners = () => {
    audio.onended = null;
    audio.onerror = null;
    audio.onplay = null;
  };
  const finish = () => {
    if (finished) return;
    finished = true;
    clearWatchdog();
    cleanupListeners();
    if (token === activeSpeechToken && onEnd) onEnd();
  };

  audio.muted = false;
  audio.src = url;
  const safeRate = Math.max(0.5, Math.min(1.5, Number(playbackRate) || 1.0));
  audio.defaultPlaybackRate = safeRate;
  audio.playbackRate = safeRate;
  try {
    audio.preservesPitch = true;
    audio.mozPreservesPitch = true;
    audio.webkitPreservesPitch = true;
  } catch {}

  audio.onplay = () => {
    if (token === activeSpeechToken && onStart) onStart();
  };
  audio.onended = finish;
  audio.onerror = (e) => {
    if (finished) return;
    finished = true;
    clearWatchdog();
    cleanupListeners();
    if (token === activeSpeechToken) {
      if (onError) onError(e);
      else if (onEnd) onEnd();
    }
  };

  // Watchdog safety timer (max 45s) in case mobile browser misses onended
  activeWatchdogTimer = setTimeout(finish, 45000);

  const playPromise = audio.play();
  if (playPromise && typeof playPromise.catch === 'function') {
    playPromise.catch((err) => {
      if (finished) return;
      finished = true;
      clearWatchdog();
      cleanupListeners();
      if (token === activeSpeechToken) {
        if (onError) onError(err);
        else if (onEnd) onEnd();
      }
    });
  }
  return true;
}

// ---------- Mobile-Safe Local speechSynthesis Fallback ----------

function clearWatchdog() {
  if (activeWatchdogTimer) {
    clearTimeout(activeWatchdogTimer);
    activeWatchdogTimer = null;
  }
}

function normalizeLangTag(lang = '') {
  return String(lang).trim().replace(/_/g, '-').toLowerCase();
}

function refreshVoicesCache() {
  if (typeof window === 'undefined' || !window.speechSynthesis) return [];
  try {
    const list = window.speechSynthesis.getVoices();
    if (Array.isArray(list) && list.length > 0) {
      cachedVoices = list;
    }
  } catch {}
  return cachedVoices;
}

function ensureVoicesListener() {
  if (voicesListenerAttached || typeof window === 'undefined' || !window.speechSynthesis) return;
  voicesListenerAttached = true;
  refreshVoicesCache();
  try {
    window.speechSynthesis.addEventListener?.('voiceschanged', refreshVoicesCache);
  } catch {
    try {
      window.speechSynthesis.onvoiceschanged = refreshVoicesCache;
    } catch {}
  }
}

export function pickVoice(langPrefix) {
  if (typeof window === 'undefined' || !window.speechSynthesis) return null;
  ensureVoicesListener();
  const voices = refreshVoicesCache();
  if (!voices.length) return null;
  const lower = normalizeLangTag(langPrefix);

  if (lower.startsWith('ar')) {
    return (
      voices.find((v) => normalizeLangTag(v.lang) === 'ar-kw') ||
      voices.find((v) => normalizeLangTag(v.lang) === 'ar-ae') ||
      voices.find((v) => normalizeLangTag(v.lang) === 'ar-sa') ||
      voices.find((v) => normalizeLangTag(v.lang).startsWith('ar')) ||
      null
    );
  }
  if (lower.startsWith('bn')) {
    return (
      voices.find((v) => normalizeLangTag(v.lang) === 'bn-bd') ||
      voices.find((v) => normalizeLangTag(v.lang) === 'bn-in') ||
      voices.find((v) => normalizeLangTag(v.lang).startsWith('bn')) ||
      null
    );
  }
  return voices.find((v) => normalizeLangTag(v.lang).startsWith(lower)) || null;
}

export function hasBanglaVoice() {
  return Boolean(pickVoice('bn'));
}

export function unlockSpeechSynthesis() {
  if (typeof window === 'undefined' || !window.speechSynthesis) return;
  ensureVoicesListener();
  try {
    window.speechSynthesis.resume?.();
    if (!window.speechSynthesis.speaking && !window.speechSynthesis.pending) {
      const silent = new SpeechSynthesisUtterance(' ');
      silent.volume = 0;
      silent.rate = 10;
      window.speechSynthesis.speak(silent);
    }
  } catch {}
}

// Strip Arabic script from Bangla fallback text so bn-BD TTS never stalls on silent gaps mid-sentence
export function stripArabicForBanglaTts(text = '') {
  return String(text)
    .replace(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]+/g, ' ')
    .replace(/[()[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function splitIntoChunks(text, maxLen = 175) {
  const clean = String(text || '')
    .replace(/[*_`#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const sentences = clean.split(/(?<=[।.!?؟\n])\s+/);
  const chunks = [];
  let buf = '';

  for (const s of sentences) {
    const part = s.trim();
    if (!part) continue;
    if (part.length > maxLen) {
      if (buf) {
        chunks.push(buf);
        buf = '';
      }
      const words = part.split(/\s+/);
      for (const w of words) {
        if ((buf + ' ' + w).trim().length <= maxLen) {
          buf = (buf + ' ' + w).trim();
        } else {
          if (buf) chunks.push(buf);
          buf = w.slice(0, maxLen);
        }
      }
    } else if ((buf + ' ' + part).trim().length <= maxLen) {
      buf = (buf + ' ' + part).trim();
    } else {
      if (buf) chunks.push(buf);
      buf = part;
    }
  }
  if (buf) chunks.push(buf);
  return chunks;
}

function estimateSpeechDurationMs(text, rate = 0.9) {
  const len = String(text || '').length;
  const raw = Math.round((len * 80) / Math.max(0.45, rate)) + 5500;
  return Math.min(18000, Math.max(5500, raw));
}

function speakSingleChunk(text, { lang = 'ar-KW', rate = 0.85, token, onDone }) {
  if (token !== activeSpeechToken || typeof window === 'undefined' || !window.speechSynthesis || !text) {
    if (onDone) onDone();
    return;
  }
  try {
    clearWatchdog();
    window.speechSynthesis.resume?.();
    const utter = new SpeechSynthesisUtterance(text);
    const chosen = pickVoice(lang);
    if (chosen) {
      utter.voice = chosen;
      utter.lang = normalizeLangTag(chosen.lang);
    } else {
      utter.lang = lang.startsWith('ar') ? 'ar-SA' : 'bn-BD';
    }
    utter.rate = rate;
    utter.pitch = 1.0;

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearWatchdog();
      if (token === activeSpeechToken && onDone) onDone();
    };
    utter.onend = finish;
    utter.onerror = finish;
    activeWatchdogTimer = setTimeout(finish, estimateSpeechDurationMs(text, rate));
    window.speechSynthesis.speak(utter);
  } catch {
    clearWatchdog();
    if (token === activeSpeechToken && onDone) onDone();
  }
}

export function speakText(text, { lang = 'ar-KW', rate = 0.85, onEnd, cancel = true } = {}) {
  if (typeof window === 'undefined' || !window.speechSynthesis || !text) {
    if (onEnd) onEnd();
    return false;
  }
  if (cancel) {
    stopSpeaking();
  }
  const token = activeSpeechToken;
  const cleanText = lang.startsWith('bn') ? stripArabicForBanglaTts(text) : text;
  const chunks = splitIntoChunks(cleanText, 175);
  if (!chunks.length) {
    if (onEnd) onEnd();
    return false;
  }

  let idx = 0;
  const next = () => {
    if (token !== activeSpeechToken) return;
    if (idx >= chunks.length) {
      clearWatchdog();
      if (onEnd) onEnd();
      return;
    }
    const current = chunks[idx];
    idx += 1;
    speakSingleChunk(current, { lang, rate, token, onDone: next });
  };
  next();
  return true;
}

// Local TTS fallback (strips Arabic from Bangla text so zero awkward blank pauses occur)
export function speakTutorTurn({ banglaText, arabicPlain, arabicRate = 0.82, onStart, onEnd }) {
  if (typeof window === 'undefined' || !window.speechSynthesis) {
    if (onEnd) onEnd();
    return { playedBangla: false, playedArabic: false };
  }
  ensureVoicesListener();
  stopSpeaking();
  const token = activeSpeechToken;
  try {
    window.speechSynthesis.resume?.();
  } catch {}

  const bnVoice = pickVoice('bn');
  const bnChunks = bnVoice ? splitIntoChunks(stripArabicForBanglaTts(banglaText), 175) : [];
  const cleanAr = String(arabicPlain || '').trim();

  if (!bnChunks.length && !cleanAr) {
    if (onEnd) onEnd();
    return { playedBangla: false, playedArabic: false };
  }

  if (onStart) onStart();

  const playArabic = () => {
    if (token !== activeSpeechToken) return;
    if (!cleanAr) {
      clearWatchdog();
      if (onEnd) onEnd();
      return;
    }
    setTimeout(() => {
      if (token !== activeSpeechToken) return;
      speakText(cleanAr, {
        lang: 'ar-KW',
        rate: arabicRate,
        cancel: false,
        onEnd: () => {
          if (token === activeSpeechToken && onEnd) onEnd();
        },
      });
    }, 180);
  };

  if (bnChunks.length > 0) {
    let idx = 0;
    const nextBn = () => {
      if (token !== activeSpeechToken) return;
      if (idx >= bnChunks.length) {
        playArabic();
        return;
      }
      const chunk = bnChunks[idx];
      idx += 1;
      speakSingleChunk(chunk, { lang: 'bn-BD', rate: 0.96, token, onDone: nextBn });
    };
    nextBn();
  } else {
    playArabic();
  }

  return { playedBangla: bnChunks.length > 0, playedArabic: Boolean(cleanAr) };
}

export function getActiveAudioPlaybackProgress() {
  if (activeStreamPlayer) {
    const p = activeStreamPlayer.getProgress();
    return {
      currentTime: p.playedSeconds || 0,
      duration: p.totalScheduledSeconds || 0,
      ratio: p.ratio || 0,
      isPlaying: Boolean(p.wasPlaying),
    };
  }
  if (!sharedAudioEl) {
    return { currentTime: 0, duration: 0, ratio: 0, isPlaying: false };
  }
  const currentTime = Number(sharedAudioEl.currentTime) || 0;
  const duration = Number.isFinite(sharedAudioEl.duration) ? Number(sharedAudioEl.duration) : 0;
  const isPlaying = !sharedAudioEl.paused && !sharedAudioEl.ended;
  const ratio = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;
  return { currentTime, duration, ratio, isPlaying };
}

/**
 * Tiny soft acknowledgment chime (~90ms) when recording finishes so silence feels intentional.
 * Never touches mic streams and auto-closes its short-lived AudioContext.
 */
export function playAckChime() {
  if (typeof window === 'undefined') return;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  try {
    const ctx = new AC();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5 soft warm chime
    osc.frequency.exponentialRampToValueAtTime(783.99, ctx.currentTime + 0.08); // G5
    gain.gain.setValueAtTime(0.001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.06, ctx.currentTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.11);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.12);
    setTimeout(() => {
      try {
        ctx.close?.();
      } catch {}
    }, 220);
  } catch {}
}

let sharedPlaySeq = 0;

export function formatTtsFallbackReason(ttsRes) {
  if (!ttsRes) return 'AI ভয়েস অনুপলব্ধ';
  const status = Number(ttsRes.status) || 0;
  const err = String(ttsRes.error || '').toLowerCase();
  if (status === 429 || err.includes('quota') || err.includes('429')) return '429 কোটা লিমিট';
  if (status === 403 || err.includes('ticket')) return 'টিকেট মেয়াদ শেষ';
  if (status === 401) return 'API কী ত্রুটি';
  if (err.includes('network') || err.includes('fetch') || err.includes('offline')) return 'অফলাইন';
  return 'মডেল এরর';
}

function pcmOrWavBase64ToArrayBuffer(base64, mimeType = 'audio/L16;codec=pcm;rate=24000') {
  const bytes = base64ToBytes(base64);
  const lowerMime = String(mimeType || '').toLowerCase();
  if (lowerMime.includes('wav') || hasRiffHeader(bytes)) {
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }
  const rate = parseSampleRateFromMime(mimeType, 24000);
  return pcmChunksToWavBuffer([bytes], rate);
}

/**
 * Shared persistent-cached Gemini Native TTS player used by VoiceTeacherView, AgentModeOverlay & RevisionView.
 * Priority:
 *  1. L1 memory + L2 IndexedDB persistent cache (<50ms, 0 API calls across reloads!)
 *  2. True streaming PCM via streamFn -> Web Audio gapless playback (minimal TTFA!) + saves WAV to IndexedDB
 *  3. Unary WAV fallback via ttsFn -> saves WAV to IndexedDB
 *  4. Local browser speechSynthesis fallback WITH explicit human-readable reason (never silent!)
 */
export async function playOrGenerateCachedSpeech({
  cacheKey,
  text,
  streamFn = null,
  ttsFn = null,
  playbackRate = 1.0,
  fallbackLang = 'ar-KW',
  fallbackText = '',
  onModeChange,
  onStart,
  onEnd,
  onMetrics,
} = {}) {
  const reqId = (sharedPlaySeq += 1);
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  // 1. Check L1 memory (0ms) + L2 IndexedDB persistent cache (~5-25ms across reloads)
  const cachedUrl =
    getCachedAudioUrlSync(cacheKey) ||
    getCachedAudioUrl(cacheKey) ||
    (await getCachedAudioUrlAsync(cacheKey));

  if (sharedPlaySeq !== reqId) {
    return { ok: false, cancelled: true };
  }

  if (cachedUrl) {
    onModeChange?.('gemini', '');
    const hitMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
    onMetrics?.({ ttsMs: 0, firstAudioMs: hitMs, cacheHit: true, streaming: false });
    const ok = playAudioUrl(cachedUrl, {
      playbackRate,
      onStart,
      onEnd,
      onError: () => {
        onModeChange?.('local', 'ক্যাশ প্লেব্যাক এরর');
        speakText(fallbackText || text, {
          lang: fallbackLang,
          rate: playbackRate < 0.9 ? 0.58 : 0.84,
          onEnd,
        });
      },
    });
    if (ok) return { ok: true, cacheHit: true, mode: 'gemini', firstAudioMs: hitMs };
  }

  // 2. True Streaming PCM Playback (kills "download-then-play" delay!)
  let lastTtsRes = null;
  if (typeof streamFn === 'function') {
    stopSpeaking();
    const token = activeSpeechToken;
    const abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    activeStreamAbort = abortCtrl;
    let firstAudioMs = 0;
    let endFired = false;
    let streamPlayer = null;

    const handleStreamEnd = () => {
      if (activeStreamPlayer === streamPlayer) activeStreamPlayer = null;
      if (activeStreamAbort === abortCtrl) activeStreamAbort = null;
      if (!endFired) {
        endFired = true;
        if (token === activeSpeechToken && onEnd) onEnd();
      }
    };

    streamPlayer = createPcmStreamPlayer({
      sampleRate: 24000,
      jitterBufferSec: 0.2,
      playbackRate,
      onFirstAudio: ({ firstAudioWallMs }) => {
        if (firstAudioMs === 0) {
          firstAudioMs = Math.max(1, Math.round(firstAudioWallMs - t0));
          onModeChange?.('gemini', '');
          onStart?.();
          onMetrics?.({ firstAudioMs, cacheHit: false, streaming: true });
        }
      },
      onEnd: handleStreamEnd,
    });

    if (streamPlayer.hasAudioContext()) {
      activeStreamPlayer = streamPlayer;
      const streamRes = await streamFn({
        signal: abortCtrl?.signal,
        onChunk: ({ base64, mimeType }) => {
          if (sharedPlaySeq !== reqId || token !== activeSpeechToken) return;
          streamPlayer.enqueuePcm(base64, mimeType);
        },
      });
      lastTtsRes = streamRes;

      if (sharedPlaySeq !== reqId || token !== activeSpeechToken || streamRes?.aborted) {
        if (activeStreamPlayer === streamPlayer) {
          streamPlayer.stopAndFlush();
          activeStreamPlayer = null;
        }
        if (activeStreamAbort === abortCtrl) activeStreamAbort = null;
        return { ok: false, cancelled: true };
      }

      if (streamRes?.ok && streamPlayer.getTotalChunks() > 0) {
        streamPlayer.finish();
        const totalTtsMs = Math.round(
          streamRes.ttsMs || ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0)
        );
        onMetrics?.({
          ttsMs: totalTtsMs,
          firstAudioMs: firstAudioMs || totalTtsMs,
          cacheHit: false,
          streaming: true,
          model: streamRes.model || '',
        });
        // Wrap accumulated PCM into RIFF/WAVE and persist in IndexedDB asynchronously
        try {
          const wavBuf = streamPlayer.getAccumulatedWavBuffer();
          if (wavBuf && cacheKey) {
            putCachedAudioBuffer(cacheKey, wavBuf, 'audio/wav').catch(() => {});
          }
        } catch {}
        return {
          ok: true,
          cacheHit: false,
          streaming: true,
          mode: 'gemini',
          ttsMs: totalTtsMs,
          firstAudioMs: firstAudioMs || totalTtsMs,
        };
      }

      // Stream returned no audio -> flush & fall through to unary WAV fallback!
      if (activeStreamPlayer === streamPlayer) {
        streamPlayer.stopAndFlush();
        activeStreamPlayer = null;
      }
      if (activeStreamAbort === abortCtrl) activeStreamAbort = null;
    } else {
      streamPlayer.stopAndFlush();
    }
  }

  // 3. Unary WAV Fallback (persisted to IndexedDB so replays cost 0ms!)
  if (typeof ttsFn === 'function') {
    const abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    activeStreamAbort = abortCtrl;
    const unaryT0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const ttsRes = await ttsFn({ signal: abortCtrl?.signal });
    if (activeStreamAbort === abortCtrl) activeStreamAbort = null;
    lastTtsRes = ttsRes;

    const ttsMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - unaryT0);
    onMetrics?.({ ttsMs, firstAudioMs: ttsMs, cacheHit: false, streaming: false });

    if (sharedPlaySeq !== reqId || ttsRes?.aborted) {
      if (onEnd) onEnd();
      return { ok: false, cancelled: true };
    }

    if (ttsRes?.ok && ttsRes.base64) {
      try {
        const wavBuf = pcmOrWavBase64ToArrayBuffer(ttsRes.base64, ttsRes.mimeType);
        const wavUrl = wavBuf
          ? await putCachedAudioBuffer(cacheKey, wavBuf, 'audio/wav')
          : pcmOrWavBase64ToUrl(ttsRes.base64, ttsRes.mimeType);
        if (wavUrl) {
          if (!wavBuf && cacheKey) setCachedAudioUrl(cacheKey, wavUrl);
          onModeChange?.('gemini', '');
          playAudioUrl(wavUrl, {
            playbackRate,
            onStart,
            onEnd,
            onError: () => {
              onModeChange?.('local', 'অডিও প্লেব্যাক এরর');
              speakText(fallbackText || text, {
                lang: fallbackLang,
                rate: playbackRate < 0.9 ? 0.58 : 0.84,
                onEnd,
              });
            },
          });
          return { ok: true, cacheHit: false, streaming: false, mode: 'gemini', ttsMs, firstAudioMs: ttsMs };
        }
      } catch {}
    }
  }

  if (sharedPlaySeq !== reqId) {
    if (onEnd) onEnd();
    return { ok: false, cancelled: true };
  }

  // 4. Local speechSynthesis fallback WITH explicit visible reason
  const fallbackReason =
    typeof ttsFn === 'function' || typeof streamFn === 'function'
      ? formatTtsFallbackReason(lastTtsRes)
      : 'AI কী নেই';
  const fallbackMode = lastTtsRes?.status === 429 ? 'quota' : 'local';
  onModeChange?.(fallbackMode, fallbackReason);

  if (fallbackLang === 'tutor') {
    speakTutorTurn({
      banglaText: fallbackText || text,
      arabicPlain: '',
      onStart,
      onEnd,
    });
  } else {
    if (onStart) onStart();
    speakText(fallbackText || text, {
      lang: fallbackLang,
      rate: playbackRate < 0.9 ? 0.58 : 0.84,
      onEnd,
    });
  }
  return { ok: false, fallback: true, mode: fallbackMode, reason: fallbackReason };
}

export function cancelPendingSpeechRequests() {
  sharedPlaySeq += 1;
  if (activeStreamAbort) {
    try {
      activeStreamAbort.abort();
    } catch {}
    activeStreamAbort = null;
  }
}

export function stopSpeaking() {
  if (activeStreamAbort) {
    try {
      activeStreamAbort.abort();
    } catch {}
    activeStreamAbort = null;
  }

  let progress = { currentTime: 0, duration: 0, ratio: 0, isPlaying: false, playedSeconds: 0, totalScheduledSeconds: 0 };
  let streamWasPlaying = false;
  if (activeStreamPlayer) {
    const sp = activeStreamPlayer;
    activeStreamPlayer = null;
    try {
      const p = sp.stopAndFlush();
      streamWasPlaying = Boolean(p.wasPlaying);
      progress = { ...progress, ...p };
    } catch {}
  } else {
    progress = { ...progress, ...getActiveAudioPlaybackProgress() };
  }

  const speechActive =
    typeof window !== 'undefined' &&
    Boolean(window.speechSynthesis && (window.speechSynthesis.speaking || window.speechSynthesis.pending));
  const wasPlaying = streamWasPlaying || progress.isPlaying || speechActive;

  clearWatchdog();
  activeSpeechToken += 1;
  if (sharedAudioEl) {
    try {
      sharedAudioEl.pause();
      sharedAudioEl.onended = null;
      sharedAudioEl.onerror = null;
      sharedAudioEl.onplay = null;
    } catch {}
  }
  if (typeof window !== 'undefined' && window.speechSynthesis) {
    try {
      window.speechSynthesis.cancel();
    } catch {}
  }
  return { ...progress, wasPlaying };
}

// ---------- One-Time Mic Permission Helpers ----------

const MIC_HINT_KEY = 'kuwaiti_guru_mic_granted_hint';

export async function checkMicPermission() {
  if (typeof navigator === 'undefined' || !navigator?.mediaDevices?.getUserMedia) {
    return 'unsupported';
  }
  try {
    if (navigator.permissions?.query) {
      const status = await navigator.permissions.query({ name: 'microphone' });
      if (status?.state === 'granted') return 'granted';
      if (status?.state === 'denied') return 'denied';
    }
  } catch {}
  try {
    if (localStorage.getItem(MIC_HINT_KEY) === '1') return 'granted';
  } catch {}
  return 'prompt';
}

export async function requestMicPermission() {
  if (typeof navigator === 'undefined' || !navigator?.mediaDevices?.getUserMedia) {
    return { ok: false, state: 'unsupported' };
  }
  let warmStream = null;
  try {
    warmStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    registerStream(warmStream);
    warmStream.getTracks().forEach((t) => t.stop());
    unregisterStream(warmStream);
    try {
      localStorage.setItem(MIC_HINT_KEY, '1');
    } catch {}
    return { ok: true, state: 'granted' };
  } catch (err) {
    if (warmStream) {
      warmStream.getTracks().forEach((t) => t.stop());
      unregisterStream(warmStream);
    }
    const name = err?.name || '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      try {
        localStorage.removeItem(MIC_HINT_KEY);
      } catch {}
      return { ok: false, state: 'denied', error: err };
    }
    return { ok: false, state: 'error', error: err };
  }
}

export async function getMicStream() {
  if (typeof navigator === 'undefined' || !navigator?.mediaDevices?.getUserMedia) {
    const err = new Error('Audio recording is not supported in this browser.');
    err.name = 'NotSupportedError';
    throw err;
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  registerStream(stream);
  return stream;
}

// ---------- Unified Zero-Leak Press-and-Hold MediaRecorder ----------

function pickBestAudioMimeType() {
  if (typeof window === 'undefined' || typeof window.MediaRecorder === 'undefined') {
    return '';
  }
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  for (const type of candidates) {
    try {
      if (window.MediaRecorder.isTypeSupported(type)) return type;
    } catch {}
  }
  return '';
}

export function normalizeMimeForGemini(mimeType) {
  const base = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (base === 'audio/mp4' || base === 'audio/m4a' || base === 'audio/x-m4a') return 'audio/mp4';
  if (base === 'audio/ogg') return 'audio/ogg';
  if (base === 'audio/wav') return 'audio/wav';
  return 'audio/webm';
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to encode audio'));
    reader.readAsDataURL(blob);
  });
}

export function isAudioRecordingSupported() {
  return Boolean(
    typeof window !== 'undefined' &&
      navigator?.mediaDevices?.getUserMedia &&
      typeof window.MediaRecorder !== 'undefined'
  );
}

/**
 * Push-to-Talk recorder with strict zero-leak hardware lifecycle.
 * Stream, AudioContext, RAF, and timer are registered globally so releaseAllMicrophoneResources()
 * instantly turns off the Android/iOS green mic indicator from any lifecycle hook.
 */
export function createAudioRecorder({
  onLevel,
  onRecorderStart,
  onMaxDuration,
  onSilenceEnd,
  onError,
  maxDurationMs = 25000,
  speechThreshold = 0.018,
  silenceMs = 2200,
} = {}) {
  let stream = null;
  let audioCtx = null;
  let analyser = null;
  let mediaRecorder = null;
  let rafId = 0;
  let maxTimer = null;
  let onStartTimer = null;
  let chunks = [];
  let startedAt = 0;
  let hasStarted = false;
  let hasSpoken = false;
  let silenceSince = 0;
  let silenceFired = false;
  let released = false;
  let chosenMimeType = '';
  let stopPromise = null;

  const releaseHardware = () => {
    if (released) return;
    released = true;

    if (onStartTimer) {
      clearTimeout(onStartTimer);
      activeMaxTimers.delete(onStartTimer);
      onStartTimer = null;
    }
    if (maxTimer) {
      clearTimeout(maxTimer);
      activeMaxTimers.delete(maxTimer);
      maxTimer = null;
    }
    if (rafId) {
      cancelAnimationFrame(rafId);
      activeRafIds.delete(rafId);
      rafId = 0;
    }
    if (mediaRecorder) {
      activeRecorders.delete(mediaRecorder);
    }
    if (stream) {
      try {
        stream.getTracks().forEach((track) => {
          try {
            track.stop();
          } catch {}
        });
      } catch {}
      unregisterStream(stream);
      stream = null;
    }
    if (audioCtx) {
      try {
        if (audioCtx.state !== 'closed') {
          audioCtx.close().catch(() => {});
        }
      } catch {}
      activeAudioContexts.delete(audioCtx);
      audioCtx = null;
    }
    analyser = null;
    if (onLevel) onLevel(undefined);
  };

  const start = async () => {
    if (!isAudioRecordingSupported()) {
      const err = new Error('Audio recording is not supported in this browser.');
      err.name = 'NotSupportedError';
      if (onError) onError(err);
      throw err;
    }

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      registerStream(stream);
      try {
        localStorage.setItem(MIC_HINT_KEY, '1');
      } catch {}
    } catch (err) {
      releaseHardware();
      if (onError) onError(err);
      throw err;
    }

    // If cancelled externally while awaiting getUserMedia, release immediately!
    if (released) {
      releaseHardware();
      return { started: false, startedAt: 0 };
    }

    chosenMimeType = pickBestAudioMimeType();
    try {
      const opts = chosenMimeType
        ? { mimeType: chosenMimeType, audioBitsPerSecond: 24000 }
        : { audioBitsPerSecond: 24000 };
      mediaRecorder = new window.MediaRecorder(stream, opts);
    } catch {
      try {
        mediaRecorder = chosenMimeType
          ? new window.MediaRecorder(stream, { mimeType: chosenMimeType })
          : new window.MediaRecorder(stream);
      } catch {
        mediaRecorder = new window.MediaRecorder(stream);
        chosenMimeType = mediaRecorder.mimeType || '';
      }
    }
    activeRecorders.add(mediaRecorder);

    chunks = [];
    hasSpoken = false;
    silenceSince = 0;
    silenceFired = false;
    hasStarted = false;
    startedAt = 0;

    mediaRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        chunks.push(event.data);
      }
    };

    mediaRecorder.onerror = (event) => {
      releaseHardware();
      if (onError) onError(event?.error || new Error('MediaRecorder error'));
    };

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      try {
        audioCtx = new AudioCtx();
        activeAudioContexts.add(audioCtx);
        if (audioCtx.state === 'suspended') {
          audioCtx.resume().catch(() => {});
        }
        const source = audioCtx.createMediaStreamSource(stream);
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);

        const timeData = new Uint8Array(analyser.fftSize);
        const tick = () => {
          if (released || !analyser) return;
          analyser.getByteTimeDomainData(timeData);
          let sumSq = 0;
          for (let i = 0; i < timeData.length; i += 1) {
            const centered = (timeData[i] - 128) / 128;
            sumSq += centered * centered;
          }
          const rms = Math.sqrt(sumSq / timeData.length);
          if (rms > speechThreshold) {
            hasSpoken = true;
            silenceSince = 0;
          } else if (hasSpoken && typeof onSilenceEnd === 'function' && !silenceFired) {
            if (!silenceSince) silenceSince = Date.now();
            else if (Date.now() - silenceSince >= Math.max(800, Number(silenceMs) || 2200)) {
              silenceFired = true;
              try { onSilenceEnd(); } catch {}
              return;
            }
          }
          const normalized = Math.min(1, Math.max(0.15, rms * 6.5));
          if (onLevel) onLevel(normalized);
          if (rafId) activeRafIds.delete(rafId);
          rafId = requestAnimationFrame(tick);
          activeRafIds.add(rafId);
        };
        rafId = requestAnimationFrame(tick);
        activeRafIds.add(rafId);
      } catch {}
    }

    maxTimer = setTimeout(() => {
      if (!released && onMaxDuration) onMaxDuration();
    }, maxDurationMs);
    activeMaxTimers.add(maxTimer);

    // Wait strictly for mediaRecorder.onstart so UI says "শুনছি — এখন বলুন!" only once audio is actually capturing!
    await new Promise((resolve) => {
      let settled = false;
      const markStarted = () => {
        if (settled) return;
        settled = true;
        if (onStartTimer) {
          clearTimeout(onStartTimer);
          activeMaxTimers.delete(onStartTimer);
          onStartTimer = null;
        }
        if (released) {
          resolve();
          return;
        }
        hasStarted = true;
        startedAt = Date.now();
        onRecorderStart?.(startedAt);
        resolve();
      };

      mediaRecorder.onstart = markStarted;
      onStartTimer = setTimeout(markStarted, 1500);
      activeMaxTimers.add(onStartTimer);

      try {
        // Tighter 100ms chunks capture early syllables cleanly on Android Chrome
        mediaRecorder.start(100);
      } catch (err) {
        if (onStartTimer) {
          clearTimeout(onStartTimer);
          activeMaxTimers.delete(onStartTimer);
          onStartTimer = null;
        }
        releaseHardware();
        onError?.(err);
        settled = true;
        resolve();
      }
    });

    return { started: hasStarted && !released, startedAt };
  };

  const stopAndGetAudio = () => {
    if (stopPromise) return stopPromise;

    stopPromise = new Promise((resolve) => {
      const durationMs = startedAt ? Date.now() - startedAt : 0;
      const recordedMime = normalizeMimeForGemini(mediaRecorder?.mimeType || chosenMimeType);

      if (!mediaRecorder || mediaRecorder.state === 'inactive') {
        releaseHardware();
        resolve({ base64: '', mimeType: recordedMime, durationMs, hasSpoken });
        return;
      }

      const rec = mediaRecorder;
      let done = false;
      const finalize = async () => {
        if (done) return;
        done = true;
        const rawBlob = new Blob(chunks, { type: recordedMime });
        chunks = [];
        // Immediately release mic hardware BEFORE encoding/API wait!
        releaseHardware();
        if (rawBlob.size === 0) {
          resolve({ base64: '', mimeType: recordedMime, durationMs, hasSpoken });
          return;
        }
        try {
          const base64 = await blobToBase64(rawBlob);
          resolve({ base64, mimeType: recordedMime, durationMs, hasSpoken });
        } catch {
          resolve({ base64: '', mimeType: recordedMime, durationMs, hasSpoken });
        }
      };

      rec.addEventListener('stop', finalize, { once: true });
      // Release safety timer: guarantee mic turns off within 150ms even if onstop delays
      const safetyStop = setTimeout(finalize, 140);
      activeMaxTimers.add(safetyStop);

      try {
        rec.stop();
      } catch {
        clearTimeout(safetyStop);
        activeMaxTimers.delete(safetyStop);
        finalize();
      }
    });

    return stopPromise;
  };

  const cancel = () => {
    chunks = [];
    if (mediaRecorder) {
      try {
        if (mediaRecorder.state !== 'inactive') {
          mediaRecorder.onstop = null;
          mediaRecorder.stop();
        }
      } catch {}
      activeRecorders.delete(mediaRecorder);
      mediaRecorder = null;
    }
    releaseHardware();
  };

  return { start, stopAndGetAudio, cancel };
}
