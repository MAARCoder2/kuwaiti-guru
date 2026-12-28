import React, { useEffect, useRef, useState } from 'react';
import {
  Volume2,
  VolumeX,
  CheckCircle2,
  RotateCcw,
  Sparkles,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Clock,
  Flag,
  KeyRound,
  AlertCircle,
  BookOpen,
} from 'lucide-react';
import { getDayLesson } from '../data/curriculum';
import {
  speakText,
  speakTutorTurn,
  stopSpeaking,
  unlockAudioPlayback,
  pcmOrWavBase64ToUrl,
  getCachedAudioUrl,
  setCachedAudioUrl,
  revokeAllCachedAudioUrls,
  playAudioUrl,
  hasBanglaVoice,
  checkMicPermission,
  requestMicPermission,
  isAudioRecordingSupported,
  createAudioRecorder,
  releaseAllMicrophoneResources,
} from '../lib/voice';
import {
  askTeacher,
  generateTutorSpeech,
  reflectAndUpdateHarness,
  DEFAULT_TUTOR_VOICE,
} from '../lib/teacherEngine';
import {
  loadRecentChatTurns,
  saveChatTurn,
  upsertPhraseProgress,
  saveLearnerProfile,
  saveLearnerHarness,
  logPracticeSession,
  computeUpdatedStreak,
  getTodayISO,
} from '../lib/store';
import { AgentModeOverlay } from './AgentModeOverlay';

export default function VoiceTeacherView({
  user,
  profile,
  progressMap,
  activeDay,
  onChangeDay,
  onProfileUpdate,
  geminiKey,
  onOpenSettings,
}) {
  const lesson = getDayLesson(activeDay);
  const [phraseIdx, setPhraseIdx] = useState(0);
  const [showLessonCard, setShowLessonCard] = useState(false);
  const [mode, setMode] = useState('voice_lesson'); // voice_lesson | roleplay | revision
  const [turns, setTurns] = useState([]);
  const [sending, setSending] = useState(false);
  const [language, setLanguage] = useState('bn'); // 'ar' | 'bn'
  const [autoSpeak, setAutoSpeak] = useState(true);

  // Agent Mode Overlay & Pure Press-and-Hold Native Audio + Gemini Native TTS
  const [agentOpen, setAgentOpen] = useState(false);
  const [orbState, setOrbState] = useState('idle'); // 'idle' | 'listening' | 'thinking' | 'speaking'
  const [micStatus, setMicStatus] = useState('prompt'); // 'prompt' | 'granted' | 'denied' | 'unsupported'
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [liveTranscript, setLiveTranscript] = useState('');
  const [agentNotice, setAgentNotice] = useState('');
  const [agentError, setAgentError] = useState('');
  const [agentErrorType, setAgentErrorType] = useState('');
  const [audioLevel, setAudioLevel] = useState(undefined);
  const [arabicSubtitle, setArabicSubtitle] = useState('');
  const [arabicPlainSubtitle, setArabicPlainSubtitle] = useState('');
  const [banglaSubtitle, setBanglaSubtitle] = useState('');
  const [banglaTextForReplay, setBanglaTextForReplay] = useState('');
  const [voiceEngineMode, setVoiceEngineMode] = useState(''); // 'gemini' | 'local' | 'quota' | ''
  const [bnVoiceAvailable, setBnVoiceAvailable] = useState(true);

  const [engineStatus, setEngineStatus] = useState(
    geminiKey ? { mode: 'gemini', model: '', error: '' } : { mode: 'builtin', model: '', error: '' }
  );
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [practicedCount, setPracticedCount] = useState(0);
  const [sessionSavedMsg, setSessionSavedMsg] = useState('');

  const recorderRef = useRef(null);
  const recTimerRef = useRef(null);
  const pressStartedAtRef = useRef(0);
  const holdingRef = useRef(false);
  const finishingRef = useRef(false);
  const agentCancelledRef = useRef(false);
  const playRequestSeqRef = useRef(0);
  const turnsSinceReflectRef = useRef(0);
  const reflectingRef = useRef(false);
  const turnsRef = useRef([]);
  const profileRef = useRef(profile);
  const chatEndRef = useRef(null);

  turnsRef.current = turns;
  profileRef.current = profile;

  const currentPhrase = lesson.phrases[phraseIdx] || lesson.phrases[0];
  const phraseStatus = progressMap[currentPhrase?.id]?.status || 'new';

  useEffect(() => {
    setEngineStatus((prev) =>
      geminiKey
        ? prev.mode === 'gemini'
          ? prev
          : { mode: 'gemini', model: prev.model || '', error: '' }
        : { mode: 'builtin', model: '', error: '' }
    );
    if (geminiKey && agentErrorType === 'missing_key') {
      setAgentError('');
      setAgentErrorType('');
    }
  }, [geminiKey, agentErrorType]);

  // Load persistent conversation history
  useEffect(() => {
    setPhraseIdx(0);
    setSessionSavedMsg('');
    if (!user?.uid) return;
    loadRecentChatTurns(user.uid, activeDay)
      .then((loaded) => {
        if (loaded.length > 0) {
          setTurns(loaded);
        } else {
          const name = profile?.displayName || 'বন্ধু';
          setTurns([
            {
              id: 'welcome_' + activeDay,
              role: 'assistant',
              banglaText: `আসসালামু আলাইকুম ${name}! আমি তোমার উস্তাদ কুয়েতি। নিচের এজেন্ট বাটনে ট্যাপ করে আইকনটি চেপে ধরে যেকোনো প্রশ্ন বা কুয়েতি বাক্য বলো — আমি একই উষ্ণ কণ্ঠে বুঝিয়ে দেব!`,
              arabicHarakat: lesson.phrases[0].arabicHarakat,
              arabicPlain: lesson.phrases[0].arabicPlain,
              banglaPronunciation: lesson.phrases[0].banglaPronunciation,
              banglaMeaning: lesson.phrases[0].banglaMeaning,
              dialectNote: lesson.phrases[0].dialectNote,
              engineMode: 'builtin',
            },
          ]);
        }
      })
      .catch(() => {});
  }, [activeDay, user?.uid]);

  useEffect(() => {
    const id = setInterval(() => setSessionSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns, sending]);

  const stopRecordingTimer = () => {
    if (recTimerRef.current) {
      clearInterval(recTimerRef.current);
      recTimerRef.current = null;
    }
    setRecordingSeconds(0);
  };

  const startRecordingTimer = () => {
    stopRecordingTimer();
    const startMs = Date.now();
    recTimerRef.current = setInterval(() => {
      setRecordingSeconds(Math.floor((Date.now() - startMs) / 1000));
    }, 250);
  };

  // Centralized hard mic release — turns off Android/iOS green mic indicator immediately
  const cancelActiveRecorder = () => {
    holdingRef.current = false;
    finishingRef.current = false;
    pressStartedAtRef.current = 0;
    stopRecordingTimer();
    if (recorderRef.current) {
      recorderRef.current.cancel();
      recorderRef.current = null;
    }
    releaseAllMicrophoneResources();
    setAudioLevel(undefined);
  };

  // Mandatory Zero-Leak Lifecycle Hooks (visibilitychange, pagehide, beforeunload, unmount)
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.hidden) {
        cancelActiveRecorder();
        stopSpeaking();
        setOrbState((prev) => (prev === 'listening' || prev === 'speaking' ? 'idle' : prev));
      }
    };
    const handlePageLeave = () => {
      cancelActiveRecorder();
      stopSpeaking();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageLeave);
    window.addEventListener('beforeunload', handlePageLeave);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageLeave);
      window.removeEventListener('beforeunload', handlePageLeave);
      agentCancelledRef.current = true;
      playRequestSeqRef.current += 1;
      stopSpeaking();
      cancelActiveRecorder();
      revokeAllCachedAudioUrls();
    };
  }, []);

  const formatTimer = (sec) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const getArabicRate = (slow = false) => {
    if (slow) return 0.58;
    if (profile?.speechSpeed === 'slow') return 0.74;
    if (profile?.speechSpeed === 'natural') return 0.94;
    return 0.84;
  };

  // Cached Single-Voice Gemini Native TTS Helper (0 extra API calls on replay / slow replay!)
  const playOrGenerateCachedSpeech = async ({
    cacheKey,
    text,
    arabicOnly = false,
    playbackRate = 1.0,
    fallbackLang = 'ar-KW',
    fallbackText = '',
    onStart,
    onEnd,
  }) => {
    const reqId = (playRequestSeqRef.current += 1);
    const existingUrl = getCachedAudioUrl(cacheKey);
    if (existingUrl) {
      setVoiceEngineMode('gemini');
      const ok = playAudioUrl(existingUrl, {
        playbackRate,
        onStart,
        onEnd,
        onError: () => {
          setVoiceEngineMode('local');
          speakText(fallbackText || text, {
            lang: fallbackLang,
            rate: playbackRate < 0.9 ? 0.58 : 0.84,
            onEnd,
          });
        },
      });
      if (ok) return;
    }

    if (geminiKey) {
      const ttsRes = await generateTutorSpeech({
        text,
        apiKey: geminiKey,
        voiceName: DEFAULT_TUTOR_VOICE,
        arabicOnly,
      });

      if (playRequestSeqRef.current !== reqId) {
        if (onEnd) onEnd();
        return;
      }

      if (ttsRes.ok && ttsRes.base64) {
        try {
          const wavUrl = pcmOrWavBase64ToUrl(ttsRes.base64, ttsRes.mimeType);
          setCachedAudioUrl(cacheKey, wavUrl);
          setVoiceEngineMode('gemini');
          playAudioUrl(wavUrl, {
            playbackRate,
            onStart,
            onEnd,
            onError: () => {
              setVoiceEngineMode('local');
              speakText(fallbackText || text, {
                lang: fallbackLang,
                rate: playbackRate < 0.9 ? 0.58 : 0.84,
                onEnd,
              });
            },
          });
          return;
        } catch {}
      } else {
        setVoiceEngineMode(ttsRes.status === 429 ? 'quota' : 'local');
      }
    } else {
      setVoiceEngineMode('local');
    }

    if (playRequestSeqRef.current !== reqId) {
      if (onEnd) onEnd();
      return;
    }

    // Graceful automatic fallback to local TTS (with Arabic stripped from Bangla chunks!)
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
  };

  // Zero-token cached Arabic replay: 1.0x normal / 0.72x slow with pitch preservation!
  const handleListenArabic = (text, slow = false) => {
    const clean = String(text || '').trim();
    if (!clean) return;
    unlockAudioPlayback();
    playOrGenerateCachedSpeech({
      cacheKey: `ar:${clean}`,
      text: clean,
      arabicOnly: true,
      playbackRate: slow ? 0.72 : 1.0,
      fallbackLang: 'ar-KW',
      fallbackText: clean,
    });
  };

  const handleListenBangla = (text) => {
    const clean = String(text || '').trim();
    if (!clean) return;
    unlockAudioPlayback();
    playOrGenerateCachedSpeech({
      cacheKey: `bn:${clean.slice(0, 180)}`,
      text: clean.slice(0, 500),
      arabicOnly: false,
      playbackRate: 1.0,
      fallbackLang: 'bn-BD',
      fallbackText: clean,
    });
  };

  // Loop 2: Mini Harness² silent non-blocking background reflection
  const triggerHarnessReflection = async (minTurns = 3) => {
    if (reflectingRef.current || !geminiKey || !user?.uid) return;
    if (turnsSinceReflectRef.current < minTurns) return;
    reflectingRef.current = true;
    const countSnapshot = turnsSinceReflectRef.current;
    try {
      const updated = await reflectAndUpdateHarness({
        recentTurns: turnsRef.current.slice(-14),
        previousHarness: profileRef.current?.learnerHarness || null,
        profile: profileRef.current,
        geminiKey,
      });
      if (updated) {
        await saveLearnerHarness(user.uid, updated);
        turnsSinceReflectRef.current = Math.max(0, turnsSinceReflectRef.current - countSnapshot);
        onProfileUpdate?.({ ...profileRef.current, learnerHarness: updated });
      }
    } catch {
      // Silent background reflection — never disturb the user's active session
    } finally {
      reflectingRef.current = false;
    }
  };

  // One-time Mic Permission Gate
  const handleRequestMic = async () => {
    setAgentError('');
    setAgentErrorType('');
    setAgentNotice('');
    const res = await requestMicPermission();
    setMicStatus(res.state);
    if (res.state === 'denied') {
      setAgentError(
        'মাইক্রোফোনের অনুমতি বন্ধ আছে। ব্রাউজারের অ্যাড্রেস বারের বাম পাশে তালা/মাইক আইকনে ট্যাপ করে Microphone "Allow" করে দিন।'
      );
      setAgentErrorType('permission');
    } else if (res.state === 'unsupported') {
      setAgentError('আপনার ব্রাউজার অডিও রেকর্ডিং সাপোর্ট করে না — Google Chrome ব্যবহার করুন।');
      setAgentErrorType('general');
    } else if (res.state === 'error') {
      setAgentError('মাইক্রোফোন চালু করা যায়নি। ডিভাইসের মাইক চেক করে আবার চেষ্টা করুন।');
      setAgentErrorType('general');
    }
  };

  // Native Audio -> Gemini Multimodal -> Synced Chat + Single-Voice Gemini Native TTS (Charon)
  const sendAudioTurnToTutor = async ({ base64, mimeType }) => {
    if (!base64 || !user?.uid) {
      setOrbState('idle');
      return;
    }

    setSending(true);
    setPracticedCount((c) => c + 1);
    setAgentNotice('');
    setAgentError('');
    setAgentErrorType('');
    setLiveTranscript('');
    setOrbState('thinking');

    const tempUserTurnId = 'u_audio_' + Date.now();
    const historyForModel = turnsRef.current.slice(-8).map((t) => ({
      role: t.role,
      banglaText: t.banglaText,
      arabicHarakat: t.arabicHarakat || '',
    }));

    setTurns((prev) => [
      ...prev,
      {
        id: tempUserTurnId,
        role: 'user',
        dayNumber: activeDay,
        banglaText: '🎤 ভয়েস পাঠানো হয়েছে...',
        engineMode: 'user',
        createdAt: Date.now(),
      },
    ]);

    try {
      const data = await askTeacher({
        audioBase64: base64,
        audioMimeType: mimeType,
        languageFocus: language,
        profile: profileRef.current,
        progressMap,
        dayNumber: activeDay,
        phraseId: currentPhrase.id,
        mode,
        recentTurns: historyForModel,
        geminiKey,
      });

      const resolvedTranscript = (data.userTranscript || '').trim() || '🎤 ভয়েস বার্তা';

      const finalizedUserTurn = {
        id: tempUserTurnId,
        role: 'user',
        dayNumber: activeDay,
        banglaText: resolvedTranscript,
        engineMode: 'user',
        createdAt: Date.now(),
      };
      setTurns((prev) => prev.map((t) => (t.id === tempUserTurnId ? finalizedUserTurn : t)));
      saveChatTurn(user.uid, finalizedUserTurn).catch(() => {});

      if (data.mode === 'gemini') {
        setEngineStatus({ mode: 'gemini', model: data.model || '', error: '' });
      } else {
        setEngineStatus({ mode: 'builtin', model: '', error: data.geminiError || '' });
        if (data.geminiError) {
          setAgentError(data.geminiError);
          setAgentErrorType('api');
        }
      }

      const assistantTurn = {
        id: 'a_' + Date.now(),
        role: 'assistant',
        dayNumber: activeDay,
        banglaText: data.banglaReply || 'চলো আবার চেষ্টা করি!',
        spokenScript: data.spokenScript || data.banglaReply || '',
        arabicHarakat: data.arabicHarakat || '',
        arabicPlain: data.arabicPlain || '',
        banglaPronunciation: data.banglaPronunciation || '',
        banglaMeaning: data.banglaMeaning || '',
        wordBreakdown: Array.isArray(data.wordBreakdown) ? data.wordBreakdown : [],
        dialectNote: data.dialectNote || '',
        followUpSuggestions: Array.isArray(data.followUpSuggestions) ? data.followUpSuggestions : [],
        engineMode: data.mode || 'builtin',
        createdAt: Date.now(),
      };

      setTurns((prev) => [...prev, assistantTurn]);

      const persistText =
        assistantTurn.wordBreakdown.length > 0
          ? `${assistantTurn.banglaText}\n\nশব্দার্থ: ${assistantTurn.wordBreakdown
              .map((w) => `${w.ar} (${w.bn}) = ${w.meaning}`)
              .join(' | ')}`.slice(0, 1440)
          : assistantTurn.banglaText;

      saveChatTurn(user.uid, {
        ...assistantTurn,
        banglaText: persistText,
      }).catch(() => {});

      if (data.phraseEvaluation?.status) {
        await upsertPhraseProgress(user.uid, {
          phraseId: currentPhrase.id,
          dayNumber: activeDay,
          status: data.phraseEvaluation.status,
          score: data.phraseEvaluation.score,
          mistakeNote: data.phraseEvaluation.mistakeNote || '',
          existing: progressMap[currentPhrase.id],
        });
      }

      if (data.teacherMemoryNote) {
        const updatedProfile = await saveLearnerProfile(user.uid, {
          teacherMemory: String(data.teacherMemoryNote).slice(0, 580),
        });
        onProfileUpdate?.({ ...profileRef.current, ...updatedProfile });
      }

      if (data.mode === 'gemini') {
        turnsSinceReflectRef.current += 1;
        if (turnsSinceReflectRef.current >= 6) {
          triggerHarnessReflection(6);
        }
      }

      if (agentCancelledRef.current) {
        setOrbState('idle');
        return;
      }

      // Immediately show live subtitle card so the learner can read while TTS audio loads (~1s)
      setLiveTranscript(data.userTranscript ? data.userTranscript : '');
      setArabicSubtitle(assistantTurn.arabicHarakat || '');
      setArabicPlainSubtitle(assistantTurn.arabicPlain || assistantTurn.arabicHarakat || '');
      setBanglaTextForReplay(assistantTurn.spokenScript || assistantTurn.banglaText);
      const bnSub = [
        assistantTurn.banglaPronunciation ? `উচ্চারণ: ${assistantTurn.banglaPronunciation}` : '',
        assistantTurn.banglaMeaning ? `অর্থ: ${assistantTurn.banglaMeaning}` : '',
        assistantTurn.banglaText,
      ]
        .filter(Boolean)
        .join('\n');
      setBanglaSubtitle(bnSub);
      setBnVoiceAvailable(hasBanglaVoice());

      if (!autoSpeak) {
        setOrbState('idle');
        return;
      }

      const fullSpoken = (assistantTurn.spokenScript || assistantTurn.banglaText).trim();
      setOrbState('speaking');

      if (geminiKey && data.mode === 'gemini' && fullSpoken) {
        const ttsRes = await generateTutorSpeech({
          text: fullSpoken,
          apiKey: geminiKey,
          voiceName: DEFAULT_TUTOR_VOICE,
          arabicOnly: false,
        });

        if (agentCancelledRef.current) {
          setOrbState('idle');
          return;
        }

        if (ttsRes.ok && ttsRes.base64) {
          try {
            const wavUrl = pcmOrWavBase64ToUrl(ttsRes.base64, ttsRes.mimeType);
            setCachedAudioUrl(`turn:${assistantTurn.id}`, wavUrl);
            setCachedAudioUrl(`bn:${fullSpoken.slice(0, 180)}`, wavUrl);
            setVoiceEngineMode('gemini');
            playAudioUrl(wavUrl, {
              playbackRate: 1.0,
              onEnd: () => setOrbState('idle'),
              onError: () => {
                setVoiceEngineMode('local');
                speakTutorTurn({
                  banglaText: assistantTurn.banglaText,
                  arabicPlain: assistantTurn.arabicPlain,
                  arabicRate: getArabicRate(false),
                  onEnd: () => setOrbState('idle'),
                });
              },
            });
            return;
          } catch {}
        } else {
          setVoiceEngineMode(ttsRes.status === 429 ? 'quota' : 'local');
        }
      } else {
        setVoiceEngineMode('local');
      }

      // Automatic local fallback (Arabic stripped from Bangla chunks so zero awkward gaps)
      speakTutorTurn({
        banglaText: assistantTurn.banglaText,
        arabicPlain: assistantTurn.arabicPlain,
        arabicRate: getArabicRate(false),
        onEnd: () => setOrbState('idle'),
      });
    } catch {
      const errMsg = 'দুঃখিত, এই মুহূর্তে উত্তর আনতে পারিনি। আবার চেষ্টা করো।';
      setTurns((prev) => [
        ...prev.map((t) => (t.id === tempUserTurnId ? { ...t, banglaText: '🎤 ভয়েস বার্তা' } : t)),
        {
          id: 'err_' + Date.now(),
          role: 'assistant',
          banglaText: errMsg,
          engineMode: 'builtin',
        },
      ]);
      setAgentError(errMsg);
      setAgentErrorType('api');
      setOrbState('idle');
    } finally {
      setSending(false);
    }
  };

  // Finish Press & Hold -> Release mic IMMEDIATELY -> Guard <350ms -> Send to Gemini
  const finishHoldRecording = async (cancelled = false) => {
    const startedAt = pressStartedAtRef.current;
    const holdMs = startedAt ? Date.now() - startedAt : 0;
    holdingRef.current = false;
    pressStartedAtRef.current = 0;
    stopRecordingTimer();

    if (finishingRef.current || !recorderRef.current) {
      releaseAllMicrophoneResources();
      return;
    }
    finishingRef.current = true;
    const activeRecorder = recorderRef.current;
    recorderRef.current = null;

    try {
      if (cancelled || holdMs < 350) {
        activeRecorder.cancel();
        releaseAllMicrophoneResources();
        setAudioLevel(undefined);
        if (!agentCancelledRef.current) {
          setOrbState('idle');
          setAgentNotice('কথা বলতে বাটনটি চেপে ধরে রাখুন');
        }
        return;
      }

      const result = await activeRecorder.stopAndGetAudio();
      // Double-guard: ensure ZERO microphone resources remain open before waiting on Gemini!
      releaseAllMicrophoneResources();

      if (agentCancelledRef.current) {
        setOrbState('idle');
        return;
      }

      const { base64, mimeType, durationMs } = result;
      if (durationMs < 350 || !base64) {
        setOrbState('idle');
        setAgentNotice('কথা বলতে বাটনটি চেপে ধরে রাখুন');
        return;
      }

      await sendAudioTurnToTutor({ base64, mimeType });
    } finally {
      finishingRef.current = false;
    }
  };

  const openAgentMode = async () => {
    unlockAudioPlayback();
    playRequestSeqRef.current += 1;
    stopSpeaking();
    cancelActiveRecorder();
    agentCancelledRef.current = false;
    setAgentNotice('');
    setAgentError('');
    setAgentErrorType('');
    setLiveTranscript('');
    setOrbState('idle');
    setBnVoiceAvailable(hasBanglaVoice());

    const latest = [...turnsRef.current].reverse().find((t) => t.role === 'assistant');
    if (latest) {
      setArabicSubtitle(latest.arabicHarakat || '');
      setArabicPlainSubtitle(latest.arabicPlain || latest.arabicHarakat || '');
      setBanglaTextForReplay(latest.spokenScript || latest.banglaText || '');
      setBanglaSubtitle(latest.banglaPronunciation || latest.banglaText || '');
    } else {
      setArabicSubtitle('');
      setArabicPlainSubtitle('');
      setBanglaTextForReplay('');
      setBanglaSubtitle('');
    }
    setAgentOpen(true);

    const status = await checkMicPermission();
    setMicStatus(status);
    if (status === 'denied') {
      setAgentError(
        'মাইক্রোফোনের অনুমতি বন্ধ আছে। ব্রাউজারের অ্যাড্রেস বারের বাম পাশে তালা/মাইক আইকনে ট্যাপ করে Microphone "Allow" করে দিন।'
      );
      setAgentErrorType('permission');
    } else if (status === 'unsupported') {
      setAgentError('আপনার ব্রাউজার অডিও রেকর্ডিং সাপোর্ট করে না — Google Chrome ব্যবহার করুন।');
      setAgentErrorType('general');
    }
  };

  const closeAgentMode = () => {
    agentCancelledRef.current = true;
    playRequestSeqRef.current += 1;
    cancelActiveRecorder();
    stopSpeaking();
    setLiveTranscript('');
    setAgentNotice('');
    setAgentError('');
    setAgentErrorType('');
    setOrbState('idle');
    setAgentOpen(false);
    if (turnsSinceReflectRef.current >= 3) {
      triggerHarnessReflection(3);
    }
  };

  // Pure Press & Hold Pointer Handlers
  const handleOrbPressStart = async () => {
    if (orbState === 'speaking') {
      stopSpeaking();
      setOrbState('idle');
      return;
    }
    if (orbState === 'thinking' || sending || holdingRef.current) return;

    if (!geminiKey) {
      setAgentError('সরাসরি বাংলা ও কুয়েতি আরবি ভয়েস বুঝতে একটি ফ্রি Gemini API কী সেট করা প্রয়োজন।');
      setAgentErrorType('missing_key');
      setOrbState('idle');
      return;
    }

    if (!isAudioRecordingSupported()) {
      setAgentError('আপনার ব্রাউজার অডিও রেকর্ডিং সাপোর্ট করে না — Google Chrome ব্যবহার করুন।');
      setAgentErrorType('general');
      setOrbState('idle');
      return;
    }

    if (micStatus !== 'granted') {
      await handleRequestMic();
      return;
    }

    stopSpeaking();
    playRequestSeqRef.current += 1;
    cancelActiveRecorder();
    agentCancelledRef.current = false;
    holdingRef.current = true;
    pressStartedAtRef.current = Date.now();
    setLiveTranscript('');
    setAgentNotice('');
    setAgentError('');
    setAgentErrorType('');
    setOrbState('listening');
    startRecordingTimer();

    try {
      navigator.vibrate?.(15);
    } catch {}

    const recorder = createAudioRecorder({
      onLevel: (lvl) => setAudioLevel(lvl),
      onMaxDuration: () => {
        finishHoldRecording(false);
      },
      onError: (err) => {
        holdingRef.current = false;
        stopRecordingTimer();
        recorderRef.current = null;
        releaseAllMicrophoneResources();
        setAudioLevel(undefined);
        const name = err?.name || '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setMicStatus('denied');
          setAgentError(
            'মাইক্রোফোনের অনুমতি বন্ধ আছে। ব্রাউজারের অ্যাড্রেস বারের বাম পাশে তালা/মাইক আইকনে ট্যাপ করে Microphone "Allow" করে দিন।'
          );
          setAgentErrorType('permission');
        } else {
          setAgentError('মাইক্রোফোন চালু করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।');
          setAgentErrorType('general');
        }
        setOrbState('idle');
      },
      maxDurationMs: 25000,
    });

    recorderRef.current = recorder;
    try {
      await recorder.start();
      if (!holdingRef.current && recorderRef.current === recorder) {
        finishHoldRecording(true);
      }
    } catch {
      if (recorderRef.current === recorder) {
        recorderRef.current = null;
      }
      holdingRef.current = false;
      stopRecordingTimer();
      releaseAllMicrophoneResources();
      setOrbState('idle');
    }
  };

  const handleOrbPressEnd = () => {
    // Unlock BOTH HTMLAudioElement (for Gemini Native TTS) and speechSynthesis (fallback) synchronously!
    unlockAudioPlayback();
    if (!holdingRef.current && !recorderRef.current) {
      releaseAllMicrophoneResources();
      return;
    }
    finishHoldRecording(false);
  };

  const handleOrbPressCancel = () => {
    if (!holdingRef.current && !recorderRef.current) {
      releaseAllMicrophoneResources();
      return;
    }
    finishHoldRecording(true);
  };

  const handleSelfMark = async (status) => {
    if (!user?.uid) return;
    setPracticedCount((c) => c + 1);
    const score = status === 'mastered' ? 92 : 40;
    const mistakeNote = status === 'weak' ? `"${currentPhrase.banglaPronunciation}" আবার রিভিশন দরকার।` : '';
    await upsertPhraseProgress(user.uid, {
      phraseId: currentPhrase.id,
      dayNumber: activeDay,
      status,
      score,
      mistakeNote,
      existing: progressMap[currentPhrase.id],
    });
    if (status === 'mastered' && phraseIdx < lesson.phrases.length - 1) {
      setPhraseIdx((i) => i + 1);
    }
  };

  const handleCompleteSession = async () => {
    if (!user?.uid) return;
    const durationMin = Math.max(1, Math.round(sessionSeconds / 60));
    const masteredToday = lesson.phrases.filter((p) => progressMap[p.id]?.status === 'mastered').length;
    const weakIds = lesson.phrases
      .filter((p) => progressMap[p.id]?.status === 'weak')
      .map((p) => p.banglaPronunciation);

    await logPracticeSession(user.uid, {
      dayNumber: activeDay,
      topic: lesson.titleBn,
      mode,
      durationMinutes: durationMin,
      practicedCount: Math.max(1, practicedCount),
      masteredCount: masteredToday,
      weakPhrases: weakIds,
      teacherFeedback:
        weakIds.length > 0
          ? `আজ ${durationMin} মিনিট চমৎকার অনুশীলন হয়েছে। ${weakIds.slice(0, 2).join(', ')} আবার রিভিশন করবে।`
          : `মাশাআল্লাহ! আজ ${durationMin} মিনিটে দিন ${activeDay} দারুণভাবে সম্পন্ন করেছ।`,
    });

    const newStreak = computeUpdatedStreak(profile?.lastStudyDate, profile?.streakDays || 0);
    const allMastered = Object.values(progressMap).filter((p) => p.status === 'mastered').length;
    const newConfidence = Math.min(
      100,
      Math.max(profile?.confidenceScore || 12, Math.round(12 + (allMastered / 120) * 88))
    );
    const nextDay =
      masteredToday >= 3 && activeDay === (profile?.currentDay || 1) && activeDay < 30
        ? activeDay + 1
        : profile?.currentDay || activeDay;

    const updated = await saveLearnerProfile(user.uid, {
      totalPracticeMinutes: (profile?.totalPracticeMinutes || 0) + durationMin,
      streakDays: newStreak,
      lastStudyDate: getTodayISO(),
      confidenceScore: newConfidence,
      currentDay: nextDay,
      teacherMemory: `সর্বশেষ দিন ${activeDay} (${lesson.titleBn}) ${durationMin} মিনিট অনুশীলন করেছে। মোট ${allMastered}টি বাক্য পারদর্শী।`.slice(
        0,
        580
      ),
    });
    onProfileUpdate?.({ ...profile, ...updated });
    setSessionSeconds(0);
    setSessionSavedMsg(
      nextDay > activeDay
        ? `সাবাশ! সেশন সেভ হয়েছে ও দিন ${nextDay} আনলক হয়েছে!`
        : `দারুণ! ${durationMin} মিনিটের প্র্যাকটিস ও অগ্রগতি সেভ হয়েছে।`
    );

    triggerHarnessReflection(1);
  };

  return (
    <div className="space-y-3 pb-4">
      {/* Compact Header Banner */}
      <div className="bg-[#0D5B4B] text-white rounded-3xl px-4 py-3.5 shadow-sm space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-full bg-white/15 text-[11px] font-bold">
                দিন {lesson.day}/৩০
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] text-white/85">
                <Clock className="w-3 h-3" />
                {formatTimer(sessionSeconds)}
              </span>
            </div>
            <h2 className="text-base sm:text-lg font-bold truncate mt-0.5">{lesson.titleBn}</h2>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={() => onChangeDay(Math.max(1, activeDay - 1))}
              disabled={activeDay <= 1}
              className="w-8 h-8 rounded-xl bg-white/15 hover:bg-white/25 flex items-center justify-center disabled:opacity-35 cursor-pointer"
              aria-label="আগের দিন"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              onClick={() => onChangeDay(Math.min(30, activeDay + 1))}
              disabled={activeDay >= 30}
              className="w-8 h-8 rounded-xl bg-white/15 hover:bg-white/25 flex items-center justify-center disabled:opacity-35 cursor-pointer"
              aria-label="পরের দিন"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex gap-1.5">
            {[
              { id: 'voice_lesson', label: 'মুক্ত কথা' },
              { id: 'roleplay', label: 'রোলপ্লে' },
              { id: 'revision', label: 'রিভিশন' },
            ].map((m) => (
              <button
                key={m.id}
                onClick={() => setMode(m.id)}
                className={`px-3 py-1 rounded-xl text-xs font-bold transition cursor-pointer ${
                  mode === m.id ? 'bg-[#E0B85D] text-[#1A2624]' : 'bg-white/12 text-white hover:bg-white/20'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={() => setAutoSpeak((v) => !v)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-[11px] font-bold cursor-pointer ${
                autoSpeak ? 'bg-white/22 text-white' : 'bg-white/10 text-white/70'
              }`}
              title="অটো ভয়েস"
            >
              {autoSpeak ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
              {autoSpeak ? 'ভয়েস অন' : 'মিউট'}
            </button>
            <button
              onClick={onOpenSettings}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-[11px] font-bold cursor-pointer ${
                engineStatus.error
                  ? 'bg-[#C84B4B] text-white'
                  : engineStatus.mode === 'gemini'
                  ? 'bg-[#1D9A78] text-white'
                  : 'bg-white/15 text-white'
              }`}
            >
              {engineStatus.error ? (
                <>
                  <AlertCircle className="w-3 h-3" /> AI এরর — ঠিক করুন
                </>
              ) : engineStatus.mode === 'gemini' ? (
                <>
                  <Sparkles className="w-3 h-3 text-[#F9D976]" /> Gemini লাইভ
                </>
              ) : (
                <>
                  <KeyRound className="w-3 h-3 text-[#F9D976]" /> AI কী যোগ করুন
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Explicit Gemini Error Banner */}
      {engineStatus.error && (
        <div className="bg-[#FDECEC] border border-[#F5C2C2] text-[#9E2A2B] px-4 py-3 rounded-2xl text-xs flex items-start justify-between gap-2">
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              <strong>Gemini AI কাজ করছে না:</strong> {engineStatus.error}
            </span>
          </div>
          <button
            onClick={onOpenSettings}
            className="shrink-0 px-2.5 py-1 rounded-lg bg-[#9E2A2B] text-white font-bold cursor-pointer"
          >
            টেস্ট করুন
          </button>
        </div>
      )}

      {sessionSavedMsg && (
        <div className="bg-[#EBF7F3] border border-[#B5DFD2] text-[#0D5B4B] px-4 py-2.5 rounded-2xl text-sm font-semibold flex items-center justify-between">
          <span>{sessionSavedMsg}</span>
          <button onClick={() => setSessionSavedMsg('')} className="text-xs underline cursor-pointer">
            বন্ধ
          </button>
        </div>
      )}

      {/* Collapsible Lesson Phrase Reference Strip */}
      <div className="bg-white rounded-2xl border border-[#E6E0D3] overflow-hidden">
        <button
          onClick={() => setShowLessonCard((v) => !v)}
          className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-bold text-[#0D5B4B] hover:bg-[#FAF9F4] cursor-pointer"
        >
          <span className="flex items-center gap-1.5 truncate">
            <BookOpen className="w-4 h-4 shrink-0" />
            আজকের পাঠের বাক্য ({phraseIdx + 1}/{lesson.phrases.length}): {currentPhrase.banglaPronunciation}
          </span>
          {showLessonCard ? <ChevronUp className="w-4 h-4 shrink-0" /> : <ChevronDown className="w-4 h-4 shrink-0" />}
        </button>

        {showLessonCard && (
          <div className="px-4 pb-4 pt-1 border-t border-[#F0EAE0] space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                {lesson.phrases.map((p, idx) => {
                  const st = progressMap[p.id]?.status;
                  return (
                    <button
                      key={p.id}
                      onClick={() => setPhraseIdx(idx)}
                      className={`h-2.5 rounded-full transition-all cursor-pointer ${
                        idx === phraseIdx ? 'w-7 bg-[#0D5B4B]' : 'w-2.5'
                      } ${
                        idx !== phraseIdx
                          ? st === 'mastered'
                            ? 'bg-[#2ED8A7]'
                            : st === 'weak'
                            ? 'bg-[#C84B4B]'
                            : 'bg-[#DDD6C6]'
                          : ''
                      }`}
                    />
                  );
                })}
              </div>
              <span className="text-[11px] font-bold text-[#4F635E]">
                {phraseStatus === 'mastered' ? 'পারদর্শী ✓' : phraseStatus === 'weak' ? 'রিভিশন দরকার' : 'নতুন'}
              </span>
            </div>

            <div className="text-center">
              <p className="font-arabic text-2xl sm:text-3xl font-bold text-[#0D5B4B]">
                {currentPhrase.arabicHarakat}
              </p>
              <p className="text-base font-bold text-[#1A2624]">{currentPhrase.banglaPronunciation}</p>
              <p className="text-xs text-[#4F635E]">{currentPhrase.banglaMeaning}</p>
            </div>

            <div className="grid grid-cols-4 gap-1.5">
              <button
                onClick={() => handleListenArabic(currentPhrase.arabicPlain, false)}
                className="py-2 rounded-xl bg-[#0D5B4B] text-white text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5" /> শুনুন
              </button>
              <button
                onClick={() => handleListenArabic(currentPhrase.arabicPlain, true)}
                className="py-2 rounded-xl bg-[#F4F0E5] text-[#1A2624] text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5" /> ধীরে
              </button>
              <button
                onClick={() => handleSelfMark('mastered')}
                className="py-2 rounded-xl bg-[#E3F5EE] text-[#0D5B4B] text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" /> পারি
              </button>
              <button
                onClick={() => handleSelfMark('weak')}
                className="py-2 rounded-xl bg-[#FDECEC] text-[#A83232] text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" /> আবার
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Main Real Conversation Classroom */}
      <div className="bg-white rounded-3xl border border-[#E6E0D3] shadow-sm overflow-hidden flex flex-col">
        <div className="px-4 py-2.5 border-b border-[#EFEAE0] bg-[#FAF9F4] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="relative w-8 h-8 rounded-full bg-[#0D5B4B] text-white flex items-center justify-center text-xs font-bold shrink-0">
              উ
              <span
                className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-[#FAF9F4] ${
                  engineStatus.mode === 'gemini' && !engineStatus.error ? 'bg-[#2ED8A7]' : 'bg-[#E0B85D]'
                }`}
              />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold text-[#1A2624] leading-tight">উস্তাদ কুয়েতি</p>
              <p className="text-[11px] text-[#4F635E] leading-tight truncate">
                {engineStatus.mode === 'gemini' && !engineStatus.error
                  ? `সরাসরি কথা চলছে${engineStatus.model ? ` · ${engineStatus.model}` : ''}`
                  : mode === 'roleplay'
                  ? lesson.roleplayGoal
                  : 'তোমার ব্যক্তিগত ভয়েস শিক্ষক'}
              </p>
            </div>
          </div>
          <button
            onClick={handleCompleteSession}
            className="shrink-0 px-3 py-1.5 rounded-xl bg-[#E0B85D]/18 text-[#7C5511] text-xs font-bold flex items-center gap-1 hover:bg-[#E0B85D]/30 cursor-pointer"
          >
            <Flag className="w-3.5 h-3.5" /> সেভ
          </button>
        </div>

        {/* Spacious Chat Feed */}
        <div className="p-4 space-y-3.5 min-h-[320px] max-h-[56vh] overflow-y-auto">
          {turns.map((t, i) => (
            <div key={t.id || i} className={`flex ${t.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[92%] sm:max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                  t.role === 'user'
                    ? 'bg-[#0D5B4B] text-white rounded-br-sm'
                    : 'bg-[#F4F0E5] text-[#1A2624] rounded-bl-sm border border-[#E7E0D1]'
                }`}
              >
                <p className="whitespace-pre-line">{t.banglaText}</p>

                {/* Kuwaiti Phrase Card inside Tutor Reply */}
                {t.role === 'assistant' && t.arabicHarakat && (
                  <div className="mt-2.5 p-3 rounded-xl bg-white border border-[#E4DCCC] space-y-2">
                    <div className="text-center">
                      <p className="font-arabic text-2xl font-bold text-[#0D5B4B] leading-relaxed" dir="rtl">
                        {t.arabicHarakat}
                      </p>
                      {t.banglaPronunciation && (
                        <p className="text-sm font-bold text-[#1A2624] mt-0.5">{t.banglaPronunciation}</p>
                      )}
                      {t.banglaMeaning && <p className="text-xs text-[#4F635E]">{t.banglaMeaning}</p>}
                    </div>

                    {/* Word-by-Word Tappable Breakdown */}
                    {Array.isArray(t.wordBreakdown) && t.wordBreakdown.length > 0 && (
                      <div className="pt-2 border-t border-[#F0EAE0]">
                        <p className="text-[11px] font-bold text-[#7C5511] mb-1.5">
                          শব্দে শব্দে অর্থ (যেকোনো শব্দে ট্যাপ করে উচ্চারণ শুনুন):
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {t.wordBreakdown.map((w, wi) => (
                            <button
                              key={wi}
                              type="button"
                              onClick={() => handleListenArabic(w.arPlain || w.ar, true)}
                              className="px-2.5 py-1.5 rounded-xl bg-[#FAF9F4] border border-[#E1D9C8] hover:border-[#0D5B4B] text-left transition cursor-pointer"
                            >
                              <span className="font-arabic text-base font-bold text-[#0D5B4B] block leading-snug">
                                {w.ar}
                              </span>
                              <span className="text-[11px] font-semibold text-[#1A2624] block leading-tight">
                                {w.bn}
                              </span>
                              <span className="text-[10px] text-[#4F635E] block leading-tight">{w.meaning}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Zero-Token Cached Replay Audio Controls */}
                    <div className="flex items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => handleListenArabic(t.arabicPlain || t.arabicHarakat, false)}
                        className="px-3 py-1.5 rounded-xl bg-[#0D5B4B] text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Volume2 className="w-3.5 h-3.5" /> আরবি শুনুন
                      </button>
                      <button
                        type="button"
                        onClick={() => handleListenArabic(t.arabicPlain || t.arabicHarakat, true)}
                        className="px-3 py-1.5 rounded-xl bg-[#F4F0E5] text-[#1A2624] text-xs font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Volume2 className="w-3.5 h-3.5" /> ধীরে
                      </button>
                      <button
                        type="button"
                        onClick={() => handleListenBangla(t.spokenScript || t.banglaText)}
                        className="px-3 py-1.5 rounded-xl bg-[#FDF7E9] text-[#7C5511] border border-[#EEDBB0] text-xs font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Volume2 className="w-3.5 h-3.5" /> বাংলা
                      </button>
                    </div>
                  </div>
                )}

                {t.role === 'assistant' && t.dialectNote && (
                  <p className="mt-2 text-xs text-[#7C5511] bg-[#FDF7E9] border border-[#F0DFB7] px-2.5 py-1.5 rounded-xl">
                    <strong>টিপস:</strong> {t.dialectNote}
                  </p>
                )}
              </div>
            </div>
          ))}

          {sending && (
            <div className="flex justify-start">
              <div className="bg-[#F4F0E5] text-[#4F635E] px-4 py-2.5 rounded-2xl text-xs font-semibold animate-pulse">
                উস্তাদ কুয়েতি শুনছেন ও উত্তর তৈরি করছেন...
              </div>
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        {/* Clean Bottom Bar — ONLY [আরবি | বাংলা] Toggle Pill + Agent Mode Activation Button */}
        <div className="px-5 py-3.5 border-t border-[#EFEAE0] bg-[#FAF9F4] flex items-center justify-between gap-4">
          <div className="inline-flex bg-[#F4F0E5] p-1 rounded-full border border-[#E5DEC9]">
            <button
              type="button"
              onClick={() => setLanguage('ar')}
              className={`px-5 py-2 rounded-full text-xs font-bold transition cursor-pointer ${
                language === 'ar' ? 'bg-[#0D5B4B] text-white shadow-sm' : 'text-[#4D635D] hover:text-[#0D5B4B]'
              }`}
            >
              আরবি
            </button>
            <button
              type="button"
              onClick={() => setLanguage('bn')}
              className={`px-5 py-2 rounded-full text-xs font-bold transition cursor-pointer ${
                language === 'bn' ? 'bg-[#0D5B4B] text-white shadow-sm' : 'text-[#4D635D] hover:text-[#0D5B4B]'
              }`}
            >
              বাংলা
            </button>
          </div>

          <button
            type="button"
            onClick={openAgentMode}
            aria-label="উস্তাদ কুয়েতি এজেন্ট মোড চালু করুন"
            className="w-14 h-14 rounded-full overflow-hidden shadow-md shadow-[#0D5B4B]/25 hover:scale-105 active:scale-95 transition-transform duration-150 focus:outline-none focus:ring-2 focus:ring-[#E0B85D] focus:ring-offset-2 focus:ring-offset-[#FAF9F4] cursor-pointer shrink-0"
          >
            <img
              src="/icons/agent-mode-icon.png"
              alt="Agent Mode"
              className="w-full h-full object-cover block"
            />
          </button>
        </div>
      </div>

      {/* Dedicated Full-Screen Agent Mode Overlay (Zero Mic Leak + Gemini Native TTS Charon) */}
      <AgentModeOverlay
        isOpen={agentOpen}
        state={orbState}
        language={language}
        onLanguageChange={(nextLang) => setLanguage(nextLang)}
        micStatus={micStatus}
        onRequestMic={handleRequestMic}
        recordingSeconds={recordingSeconds}
        arabicSubtitle={arabicSubtitle}
        arabicPlainSubtitle={arabicPlainSubtitle}
        banglaSubtitle={banglaSubtitle}
        banglaTextForReplay={banglaTextForReplay}
        hasBanglaTts={bnVoiceAvailable || voiceEngineMode === 'gemini'}
        voiceEngineMode={voiceEngineMode}
        liveTranscript={liveTranscript}
        noticeMessage={agentNotice}
        errorMessage={agentError}
        errorType={agentErrorType}
        audioLevel={audioLevel}
        onPressStart={handleOrbPressStart}
        onPressEnd={handleOrbPressEnd}
        onPressCancel={handleOrbPressCancel}
        onReplayArabic={handleListenArabic}
        onReplayBangla={handleListenBangla}
        onOpenSettings={() => {
          closeAgentMode();
          onOpenSettings?.();
        }}
        onRetry={handleRequestMic}
        onClose={closeAgentMode}
      />
    </div>
  );
}
