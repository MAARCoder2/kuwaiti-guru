// Unified Press-and-Hold MediaRecorder + Mobile-Safe Chunked TTS
// Zero SpeechRecognition lock on Android Chrome!

let activeSpeechToken = 0;
let activeWatchdogTimer = null;
let cachedVoices = [];
let voicesListenerAttached = false;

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

// Call synchronously inside user gesture (onPointerUp / tap) to unlock mobile Chrome/Safari speechSynthesis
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
  } catch {
    // Ignore autoplay unlock errors safely
  }
}

// Split long Bangla replies into <180-character sentence chunks so Android Chrome never cuts off at ~15s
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
      // Flush current buffer, then split oversized sentence by spaces/commas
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
    clearWatchdog();
    activeSpeechToken += 1;
    try {
      window.speechSynthesis.cancel();
    } catch {}
  }
  const token = activeSpeechToken;
  const chunks = splitIntoChunks(text, 175);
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

// Smoothly speak chunked Bangla teacher reply (if Bangla voice exists) followed by Kuwaiti Arabic sentence
export function speakTutorTurn({ banglaText, arabicPlain, arabicRate = 0.82, onStart, onEnd }) {
  if (typeof window === 'undefined' || !window.speechSynthesis) {
    if (onEnd) onEnd();
    return { playedBangla: false, playedArabic: false };
  }
  ensureVoicesListener();
  clearWatchdog();
  activeSpeechToken += 1;
  const token = activeSpeechToken;
  try {
    window.speechSynthesis.cancel();
    window.speechSynthesis.resume?.();
  } catch {}

  const bnVoice = pickVoice('bn');
  const bnChunks = bnVoice ? splitIntoChunks(banglaText, 175) : [];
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
    }, 200);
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

export function stopSpeaking() {
  clearWatchdog();
  activeSpeechToken += 1;
  if (typeof window !== 'undefined' && window.speechSynthesis) {
    try {
      window.speechSynthesis.cancel();
    } catch {}
  }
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
  } catch {
    // iOS Safari may throw on permissions.query('microphone')
  }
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
    warmStream.getTracks().forEach((t) => t.stop());
    try {
      localStorage.setItem(MIC_HINT_KEY, '1');
    } catch {}
    return { ok: true, state: 'granted' };
  } catch (err) {
    if (warmStream) warmStream.getTracks().forEach((t) => t.stop());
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

// ---------- Unified Press-and-Hold MediaRecorder ----------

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
 * Unified Push-to-Talk (Press & Hold) recorder using ONE single MediaStream for both
 * recording and live Orb wave reactivity. No auto-silence cutoff — user controls exact duration.
 */
export function createAudioRecorder({
  onLevel,
  onMaxDuration,
  onError,
  maxDurationMs = 25000,
  speechThreshold = 0.018,
} = {}) {
  let stream = null;
  let audioCtx = null;
  let analyser = null;
  let mediaRecorder = null;
  let rafId = 0;
  let maxTimer = null;
  let chunks = [];
  let startedAt = 0;
  let hasSpoken = false;
  let released = false;
  let chosenMimeType = '';
  let stopPromise = null;

  const releaseHardware = () => {
    if (released) return;
    released = true;
    if (maxTimer) {
      clearTimeout(maxTimer);
      maxTimer = null;
    }
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (stream) {
      try {
        stream.getTracks().forEach((track) => track.stop());
      } catch {}
      stream = null;
    }
    if (audioCtx) {
      try {
        audioCtx.close();
      } catch {}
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
      try {
        localStorage.setItem(MIC_HINT_KEY, '1');
      } catch {}
    } catch (err) {
      releaseHardware();
      if (onError) onError(err);
      throw err;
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

    chunks = [];
    hasSpoken = false;
    startedAt = Date.now();

    mediaRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        chunks.push(event.data);
      }
    };

    mediaRecorder.onerror = (event) => {
      releaseHardware();
      if (onError) onError(event?.error || new Error('MediaRecorder error'));
    };

    // Connect same MediaStream to AudioContext + AnalyserNode for live Orb reactivity
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      try {
        audioCtx = new AudioCtx();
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
          if (rms > speechThreshold) hasSpoken = true;
          const normalized = Math.min(1, Math.max(0.15, rms * 6.5));
          if (onLevel) onLevel(normalized);
          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
      } catch {
        // Organic sine animation inside KuwaitiGuruAgentOrb still works cleanly
      }
    }

    maxTimer = setTimeout(() => {
      if (!released && onMaxDuration) onMaxDuration();
    }, maxDurationMs);

    mediaRecorder.start(200);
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

      const finalize = async () => {
        const rawBlob = new Blob(chunks, { type: recordedMime });
        chunks = [];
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

      mediaRecorder.addEventListener('stop', finalize, { once: true });
      try {
        mediaRecorder.stop();
      } catch {
        finalize();
      }
    });

    return stopPromise;
  };

  const cancel = () => {
    chunks = [];
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      try {
        mediaRecorder.onstop = null;
        mediaRecorder.stop();
      } catch {}
    }
    mediaRecorder = null;
    releaseHardware();
  };

  return { start, stopAndGetAudio, cancel };
}
