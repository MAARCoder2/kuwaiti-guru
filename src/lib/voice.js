// Free browser Web Speech API wrapper for Arabic/Bangla TTS and STT

let activeSpeechToken = 0;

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

export function speakText(text, { lang = 'ar-KW', rate = 0.85, onEnd, cancel = true } = {}) {
  if (typeof window === 'undefined' || !window.speechSynthesis || !text) {
    if (onEnd) onEnd();
    return false;
  }
  try {
    if (cancel) {
      activeSpeechToken += 1;
      window.speechSynthesis.cancel();
    }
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
      if (token === activeSpeechToken && onEnd) onEnd();
    };
    utter.onend = finish;
    utter.onerror = finish;
    window.speechSynthesis.speak(utter);
    return true;
  } catch {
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
  activeSpeechToken += 1;
  const token = activeSpeechToken;
  window.speechSynthesis.cancel();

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
  activeSpeechToken += 1;
  if (typeof window !== 'undefined' && window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
}

export function isSpeechRecognitionSupported() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function createRecognizer({ lang = 'bn-BD', onResult, onError, onEnd }) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return null;
  const rec = new SR();
  rec.lang = lang;
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  rec.continuous = false;

  rec.onresult = (event) => {
    let transcript = '';
    let isFinal = false;
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      transcript += event.results[i][0].transcript;
      if (event.results[i].isFinal) isFinal = true;
    }
    if (onResult) onResult(transcript.trim(), isFinal);
  };
  rec.onerror = (event) => {
    if (onError) onError(event.error || 'mic_error');
  };
  rec.onend = () => {
    if (onEnd) onEnd();
  };
  return rec;
}
