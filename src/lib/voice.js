// Unified MediaRecorder + RMS VAD + Mobile-safe Web Speech TTS helper
// Zero SpeechRecognition lock on Android Chrome!

let activeSpeechToken = 0;
let activeWatchdogTimer = null;

function clearWatchdog() {
  if (activeWatchdogTimer) {
    clearTimeout(activeWatchdogTimer);
    activeWatchdogTimer = null;
  }
}

export function pickVoice(langPrefix) {
  if (typeof window === 'undefined' || !window.speechSynthesis) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  const lower = langPrefix.toLowerCase();
  if (lower.startsWith('ar')) {
    return (
      voices.find((v) => v.lang.toLowerCase() === 'ar-kw') ||
      voices.find((v) => v.lang.toLowerCase() === 'ar-ae') ||
      voices.find((v) => v.lang.toLowerCase() === 'ar-sa') ||
      voices.find((v) => v.lang.toLowerCase().startsWith('ar')) ||
      null
    );
  }
  if (lower.startsWith('bn')) {
    return (
      voices.find((v) => v.lang.toLowerCase() === 'bn-bd') ||
      voices.find((v) => v.lang.toLowerCase() === 'bn-in') ||
      voices.find((v) => v.lang.toLowerCase().startsWith('bn')) ||
      null
    );
  }
  return voices.find((v) => v.lang.toLowerCase().startsWith(lower)) || null;
}

export function hasBanglaVoice() {
  return Boolean(pickVoice('bn'));
}

// Call synchronously inside user tap gesture to unlock mobile Chrome/Safari speechSynthesis
export function unlockSpeechSynthesis() {
  if (typeof window === 'undefined' || !window.speechSynthesis) return;
  try {
    window.speechSynthesis.resume?.();
    // Warm up with a silent short utterance only when nothing is actively speaking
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

function estimateSpeechDurationMs(text, rate = 0.9) {
  const len = String(text || '').length;
  // ~75ms per char at rate=1.0, scaled by rate + 6s buffer, capped at 22s
  const raw = Math.round((len * 78) / Math.max(0.45, rate)) + 6000;
  return Math.min(22000, Math.max(7000, raw));
}

export function speakText(text, { lang = 'ar-KW', rate = 0.85, onEnd, cancel = true } = {}) {
  if (typeof window === 'undefined' || !window.speechSynthesis || !text) {
    if (onEnd) onEnd();
    return false;
  }
  try {
    clearWatchdog();
    if (cancel) {
      activeSpeechToken += 1;
      window.speechSynthesis.cancel();
    }
    window.speechSynthesis.resume?.();
    const token = activeSpeechToken;
    const utter = new SpeechSynthesisUtterance(text);
    const chosen = pickVoice(lang);
    if (chosen) {
      utter.voice = chosen;
      utter.lang = chosen.lang;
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
      if (token === activeSpeechToken && onEnd) onEnd();
    };
    utter.onend = finish;
    utter.onerror = finish;

    // Safety watchdog so Android Chrome never hangs stuck in 'speaking'
    activeWatchdogTimer = setTimeout(finish, estimateSpeechDurationMs(text, rate));

    window.speechSynthesis.speak(utter);
    return true;
  } catch {
    clearWatchdog();
    if (onEnd) onEnd();
    return false;
  }
}

// Smoothly speak Bangla teacher reply (if Bangla voice exists) followed by Kuwaiti Arabic sentence
export function speakTutorTurn({ banglaText, arabicPlain, arabicRate = 0.82, onStart, onEnd }) {
  if (typeof window === 'undefined' || !window.speechSynthesis) {
    if (onEnd) onEnd();
    return;
  }
  clearWatchdog();
  activeSpeechToken += 1;
  const token = activeSpeechToken;
  window.speechSynthesis.cancel();
  window.speechSynthesis.resume?.();

  const bnVoice = pickVoice('bn');
  const cleanAr = String(arabicPlain || '').trim();
  const cleanBn = String(banglaText || '')
    .replace(/[*_`#]/g, '')
    .slice(0, 320)
    .trim();

  if (!bnVoice && !cleanAr) {
    if (onEnd) onEnd();
    return;
  }

  if (onStart) onStart();

  const done = () => {
    clearWatchdog();
    if (token === activeSpeechToken && onEnd) onEnd();
  };

  if (bnVoice && cleanBn) {
    speakText(cleanBn, {
      lang: 'bn-BD',
      rate: 0.96,
      cancel: false,
      onEnd: () => {
        if (token !== activeSpeechToken) return;
        if (cleanAr) {
          setTimeout(() => {
            if (token !== activeSpeechToken) return;
            speakText(cleanAr, { lang: 'ar-KW', rate: arabicRate, cancel: false, onEnd: done });
          }, 250);
        } else {
          done();
        }
      },
    });
  } else if (cleanAr) {
    speakText(cleanAr, { lang: 'ar-KW', rate: arabicRate, cancel: false, onEnd: done });
  } else {
    done();
  }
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

// ---------- Unified MediaRecorder + Web Audio RMS VAD ----------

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

function normalizeMimeForGemini(mimeType) {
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
 * Single unified microphone stream for BOTH live Orb wave reactivity and Gemini Native Audio recording.
 * Eliminates the Android Chrome hardware-exclusive lock caused by running getUserMedia + SpeechRecognition together.
 */
export function createAudioRecorder({
  onLevel,
  onAutoStop,
  onError,
  maxDurationMs = 25000,
  silenceMs = 1500,
  noSpeechTimeoutMs = 7000,
  speechThreshold = 0.025,
} = {}) {
  let stream = null;
  let audioCtx = null;
  let analyser = null;
  let mediaRecorder = null;
  let rafId = 0;
  let chunks = [];
  let startedAt = 0;
  let hasSpoken = false;
  let lastSpeechAt = 0;
  let autoStopFired = false;
  let released = false;
  let chosenMimeType = '';
  let stopPromise = null;

  const releaseHardware = () => {
    if (released) return;
    released = true;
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

  const triggerAutoStop = (reason) => {
    if (autoStopFired) return;
    autoStopFired = true;
    if (onAutoStop) onAutoStop(reason);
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
    } catch (err) {
      releaseHardware();
      if (onError) onError(err);
      throw err;
    }

    chosenMimeType = pickBestAudioMimeType();
    try {
      mediaRecorder = chosenMimeType
        ? new window.MediaRecorder(stream, { mimeType: chosenMimeType })
        : new window.MediaRecorder(stream);
    } catch {
      mediaRecorder = new window.MediaRecorder(stream);
      chosenMimeType = mediaRecorder.mimeType || '';
    }

    chunks = [];
    hasSpoken = false;
    autoStopFired = false;
    startedAt = Date.now();
    lastSpeechAt = startedAt;

    mediaRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        chunks.push(event.data);
      }
    };

    mediaRecorder.onerror = (event) => {
      releaseHardware();
      if (onError) onError(event?.error || new Error('MediaRecorder error'));
    };

    // Connect SAME MediaStream to AudioContext + AnalyserNode for wave reactivity + RMS VAD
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
          const now = Date.now();
          const elapsed = now - startedAt;

          // Map RMS cleanly to 0.15..1.0 for organic Orb animation
          const normalized = Math.min(1, Math.max(0.15, rms * 6.5));
          if (onLevel) onLevel(normalized);

          if (rms > speechThreshold) {
            hasSpoken = true;
            lastSpeechAt = now;
          }

          if (!autoStopFired) {
            if (elapsed >= maxDurationMs) {
              triggerAutoStop('max_duration');
              return;
            }
            if (hasSpoken && now - lastSpeechAt >= silenceMs) {
              triggerAutoStop('silence');
              return;
            }
            if (!hasSpoken && elapsed >= noSpeechTimeoutMs) {
              triggerAutoStop('no_speech');
              return;
            }
          }

          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
      } catch {
        // If AudioContext fails, still enforce max duration timeout
        const fallbackTimer = setTimeout(() => {
          if (!released) triggerAutoStop('max_duration');
        }, maxDurationMs);
        const origRelease = mediaRecorder.onstop;
        mediaRecorder.onstop = (...args) => {
          clearTimeout(fallbackTimer);
          if (origRelease) origRelease(...args);
        };
      }
    }

    // Small timeslice guarantees chunks flush promptly even on short Android recordings
    mediaRecorder.start(250);
  };

  const stopAndGetAudio = () => {
    if (stopPromise) return stopPromise;
    autoStopFired = true;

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
    autoStopFired = true;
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
