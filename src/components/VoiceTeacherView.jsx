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
import { getLanguagePack, DEFAULT_SPACE_ID } from '../languagePacks/registry';
import {
  stopSpeaking,
  unlockAudioPlayback,
  playAckChime,
  playOrGenerateCachedSpeech,
  cancelPendingSpeechRequests,
  revokeAllCachedAudioUrls,
  hasBanglaVoice,
  checkMicPermission,
  requestMicPermission,
  isAudioRecordingSupported,
  createAudioRecorder,
  releaseAllMicrophoneResources,
} from '../lib/voice';
import { reflectAndUpdateHarness, extractTutorCardFromLiveTurn } from '../lib/teacherEngine';
import { buildAudioCacheKey } from '../lib/audioCache';
import { createLiveVoiceAdapter } from '../lib/liveVoiceAdapter';
import { sanitizeDisplayText } from '../lib/textSafety';
import { FREE_TURNS_LIMIT } from '../lib/apiClient';
import {
  generateClientId,
  loadRecentChatTurns,
  saveChatTurn,
  updateChatTurnStatus,
  upsertPhraseProgress,
  saveLearnerProfile,
  saveLearnerHarness,
  mergeStructuredMemory,
  logPracticeSession,
  computeUpdatedStreak,
  getTodayISO,
  truncateUtf8Bytes,
} from '../lib/store';
import { AgentModeOverlay } from './AgentModeOverlay';
import { MixedText } from './MixedText';
import IeltsMockSetupSheet from './IeltsMockSetupSheet';
import IeltsCueCard from './IeltsCueCard';
import IeltsBandReport from './IeltsBandReport';
import { getIeltsAccent } from '../languagePacks/bn_en_ielts';
import {
  saveLocalIeltsReport,
  serializeCompactIeltsReport,
} from '../lib/ieltsScoring';

function toBnDigits(n) {
  const map = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  return String(n).replace(/\d/g, (d) => map[Number(d)] ?? d);
}

export default function VoiceTeacherView({
  user,
  profile,
  progressMap,
  activeDay,
  onChangeDay,
  onProfileUpdate,
  geminiKey,
  quota = null,
  quotaError = '',
  onQuotaUpdate,
  voiceAdapter = null,
  speedMode = 'fast',
  ttsModel = 'gemini-3.8-flash-tts',
  voiceName = 'Charon',
  spaceId = DEFAULT_SPACE_ID,
  ieltsAccent = 'british',
  onChangeIeltsAccent,
  ieltsTargetBand = 7.0,
  showLatencyHud = false,
  onOpenSettings,
}) {
  const pack = getLanguagePack(spaceId || profile?.activeSpaceId || DEFAULT_SPACE_ID);
  const isIelts = pack.spaceId === 'bn__en-ielts';
  const accentObj = getIeltsAccent(ieltsAccent);
  const studioTtsModel = pack.voiceConfig?.ttsModel || 'gemini-3.8-flash-tts';
  const lesson = pack.getDayLesson(activeDay);
  const [phraseIdx, setPhraseIdx] = useState(0);
  const [showLessonCard, setShowLessonCard] = useState(false);
  const [mode, setMode] = useState('voice_lesson'); // voice_lesson | roleplay | revision
  const [turns, setTurns] = useState([]);
  const [sending, setSending] = useState(false);
  const [language, setLanguage] = useState('bn'); // 'ar' | 'bn'
  const [talkMode, setTalkMode] = useState('hold'); // 'hold' (default) | 'tap' | 'hands_free'
  const [agentEngineMode, setAgentEngineMode] = useState('cascade'); // 'cascade' (default) | 'live'
  const [liveMuted, setLiveMuted] = useState(false);
  const [autoSpeak, setAutoSpeak] = useState(true);

  // IELTS Speaking Studio State (isolated to bn__en-ielts)
  const [showIeltsSetup, setShowIeltsSetup] = useState(false);
  const [ieltsPracticeMode, setIeltsPracticeMode] = useState('voice_lesson'); // taster | full_mock | pronunciation | voice_lesson
  const [ieltsMockPart, setIeltsMockPart] = useState(1);
  const [ieltsMockTurn, setIeltsMockTurn] = useState(1);
  const [ieltsMockMaxTurns, setIeltsMockMaxTurns] = useState(4);
  const [showCueCard, setShowCueCard] = useState(false);
  const [ieltsReport, setIeltsReport] = useState(null);
  const [ieltsEvaluating, setIeltsEvaluating] = useState(false);

  // Agent Mode Overlay & Native Audio + Gemini Native TTS
  const [agentOpen, setAgentOpen] = useState(false);
  const [orbState, setOrbState] = useState('idle'); // 'idle' | 'arming' | 'listening' | 'thinking' | 'speaking'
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
  const [voiceEngineMode, setVoiceEngineMode] = useState(''); // 'gemini' | 'local' | 'quota' | 'live' | ''
  const [voiceEngineReason, setVoiceEngineReason] = useState('');
  const [bnVoiceAvailable, setBnVoiceAvailable] = useState(true);
  const [latencyMetrics, setLatencyMetrics] = useState(null);

  const [engineStatus, setEngineStatus] = useState(
    geminiKey ? { mode: 'gemini', model: '', error: '' } : { mode: 'server_trial', model: '', error: '' }
  );
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [practicedCount, setPracticedCount] = useState(0);
  const [sessionSavedMsg, setSessionSavedMsg] = useState('');

  const recorderRef = useRef(null);
  const liveAdapterRef = useRef(null);
  const activeTurnAbortRef = useRef(null);
  const recTimerRef = useRef(null);
  const handsFreeTimerRef = useRef(null);
  const pressStartedAtRef = useRef(0);
  const recordingStartedAtRef = useRef(0);
  const holdingRef = useRef(false);
  const tapRecordingRef = useRef(false);
  const finishingRef = useRef(false);
  const agentCancelledRef = useRef(false);
  const playRequestSeqRef = useRef(0);
  const activeAssistantTurnIdRef = useRef('');
  const assistantSavePromisesRef = useRef({});
  const turnsSinceReflectRef = useRef(0);
  const reflectingRef = useRef(false);
  const turnsRef = useRef([]);
  const profileRef = useRef(profile);
  const geminiKeyRef = useRef(geminiKey);
  const talkModeRef = useRef(talkMode);
  const agentOpenRef = useRef(agentOpen);
  const ieltsPracticeModeRef = useRef(ieltsPracticeMode);
  const ieltsMockPartRef = useRef(ieltsMockPart);
  const ieltsMockTurnRef = useRef(ieltsMockTurn);
  const ieltsMockMaxTurnsRef = useRef(ieltsMockMaxTurns);
  const ieltsMockTranscriptsRef = useRef([]);
  const chatEndRef = useRef(null);

  turnsRef.current = turns;
  profileRef.current = profile;
  geminiKeyRef.current = geminiKey;
  talkModeRef.current = talkMode;
  agentOpenRef.current = agentOpen;
  ieltsPracticeModeRef.current = ieltsPracticeMode;
  ieltsMockPartRef.current = ieltsMockPart;
  ieltsMockTurnRef.current = ieltsMockTurn;
  ieltsMockMaxTurnsRef.current = ieltsMockMaxTurns;

  const currentPhrase = lesson.phrases[phraseIdx] || lesson.phrases[0];
  const phraseStatus = progressMap[currentPhrase?.id]?.status || 'new';
  const effectiveSpaceId = pack.spaceId;
  const quotaLimit = Number(quota?.freeTurnsLimit) || FREE_TURNS_LIMIT;
  const quotaUsed = Math.min(quotaLimit, Math.max(0, Number(quota?.freeTurnsUsed) || 0));
  const quotaRemaining = quota ? Math.max(0, Number(quota.remaining ?? quotaLimit - quotaUsed)) : quotaLimit;
  const isQuotaExhausted = !geminiKey && Boolean(quota && quotaRemaining <= 0);

  useEffect(() => {
    setEngineStatus((prev) =>
      geminiKey
        ? prev.mode === 'gemini'
          ? prev
          : { mode: 'gemini', model: prev.model || '', error: '' }
        : { mode: 'server_trial', model: '', error: '' }
    );
    if (geminiKey && (agentErrorType === 'missing_key' || agentErrorType === 'quota_exhausted')) {
      setAgentError('');
      setAgentErrorType('');
    }
  }, [geminiKey, agentErrorType]);

  // Load persistent conversation history (scoped per language space, defaulting to bn__ar-kw)
  useEffect(() => {
    setPhraseIdx(0);
    setSessionSavedMsg('');
    if (!user?.uid) return;
    loadRecentChatTurns(user.uid, activeDay, effectiveSpaceId)
      .then((loaded) => {
        if (loaded.length > 0) {
          setTurns(loaded);
        } else {
          const name = profile?.displayName || 'বন্ধু';
          const first = lesson.phrases[0] || {};
          if (isIelts) {
            setTurns([
              {
                id: 'welcome_ielts_' + activeDay,
                role: 'assistant',
                banglaText: `স্বাগতম ${name}! আমি তোমার IELTS Mentor। উপরের "Mock / Practice Setup" থেকে Taster Mock, Full Mock অথবা Pronunciation Trainer শুরু করো — অথবা সরাসরি নিচের এজেন্ট বাটনে ট্যাপ করো!`,
                arabicHarakat: first.promptEn || first.sampleBand7 || '',
                arabicPlain: first.promptEn || first.sampleBand7 || '',
                banglaPronunciation: first.ipaFocus || '',
                banglaMeaning: first.banglaTip || '',
                dialectNote: lesson.frameworkEn || 'Direct → Reason → Example',
                engineMode: 'builtin',
              },
            ]);
          } else {
            setTurns([
              {
                id: 'welcome_' + activeDay,
                role: 'assistant',
                banglaText: `আসসালামু আলাইকুম ${name}! আমি তোমার উস্তাদ কুয়েতি। নিচের এজেন্ট বাটনে ট্যাপ করে যেকোনো প্রশ্ন বা কুয়েতি বাক্য বলো — আমি একই উষ্ণ কণ্ঠে বুঝিয়ে দেব!`,
                arabicHarakat: first.arabicHarakat || '',
                arabicPlain: first.arabicPlain || '',
                banglaPronunciation: first.banglaPronunciation || '',
                banglaMeaning: first.banglaMeaning || '',
                dialectNote: first.dialectNote || '',
                engineMode: 'builtin',
              },
            ]);
          }
        }
      })
      .catch(() => {});
  }, [activeDay, user?.uid, effectiveSpaceId, isIelts]);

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

  const stopLiveSession = () => {
    if (liveAdapterRef.current) {
      try {
        liveAdapterRef.current.stop();
      } catch {}
      liveAdapterRef.current = null;
    }
    setLiveMuted(false);
  };

  const abortInflightTurn = () => {
    if (activeTurnAbortRef.current) {
      try {
        activeTurnAbortRef.current.abort();
      } catch {}
      activeTurnAbortRef.current = null;
    }
  };

  const clearHandsFreeTimer = () => {
    if (handsFreeTimerRef.current) {
      clearTimeout(handsFreeTimerRef.current);
      handsFreeTimerRef.current = null;
    }
  };

  // Centralized hard mic release — turns off Android/iOS green mic indicator immediately
  const cancelActiveRecorder = () => {
    clearHandsFreeTimer();
    abortInflightTurn();
    stopLiveSession();
    holdingRef.current = false;
    finishingRef.current = false;
    pressStartedAtRef.current = 0;
    recordingStartedAtRef.current = 0;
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

  const handleVoiceModeChange = (nextMode, reason = '') => {
    setVoiceEngineMode(nextMode);
    setVoiceEngineReason(reason || '');
  };

  const safeUpdateTurnStatus = (turnId, patch) => {
    if (!user?.uid || !turnId || turnId.startsWith('welcome_')) return;
    const pending = assistantSavePromisesRef.current[turnId];
    const run = () => {
      delete assistantSavePromisesRef.current[turnId];
      return updateChatTurnStatus(user.uid, turnId, patch).catch(() => {});
    };
    if (pending && typeof pending.finally === 'function') {
      pending.finally(run);
    } else {
      run();
    }
  };

  // Barge-in helper: marks interrupted assistant turn with heardRatio (0..1) so LLM knows what student actually heard
  const stopAndRecordBargeIn = () => {
    cancelPendingSpeechRequests();
    playRequestSeqRef.current += 1;
    const progress = voiceAdapter ? voiceAdapter.stop() : stopSpeaking();
    const activeTurnId = activeAssistantTurnIdRef.current;
    if (progress?.wasPlaying && activeTurnId && !activeTurnId.startsWith('welcome_')) {
      const heardRatio = Math.max(0, Math.min(1, Number(progress.ratio) || 0));
      activeAssistantTurnIdRef.current = '';
      setTurns((prev) =>
        prev.map((t) =>
          t.id === activeTurnId ? { ...t, turnStatus: 'interrupted', heardRatio } : t
        )
      );
      safeUpdateTurnStatus(activeTurnId, { turnStatus: 'interrupted', heardRatio });
    }
    return progress;
  };

  // Persistent IndexedDB + Studio Voice Arabic replay: ALWAYS passes full arabicHarakat to Gemini 3.8 TTS!
  // Keeps plain Arabic strictly for legacy browser speechSynthesis fallback. 0.72x slow = 0 extra API calls!
  const handleListenArabic = (harakatText, slow = false, plainFallback = '') => {
    const cleanHarakat = String(harakatText || plainFallback || '').trim();
    const cleanPlain = String(plainFallback || cleanHarakat).replace(/[\u064B-\u065F\u0670]/g, '').trim();
    if (!cleanHarakat) return;
    unlockAudioPlayback();
    const cacheKey = buildAudioCacheKey({
      ttsModel: studioTtsModel,
      voiceName,
      arabicOnly: true,
      text: cleanHarakat,
    });
    const canUseApi = Boolean(voiceAdapter && geminiKey);
    playOrGenerateCachedSpeech({
      cacheKey,
      text: cleanHarakat,
      playbackRate: slow ? 0.72 : 1.0,
      fallbackLang: pack.voiceConfig?.fallbackTargetLang || 'ar-KW',
      fallbackText: cleanPlain || cleanHarakat,
      streamFn: canUseApi
        ? ({ signal, onChunk }) =>
            voiceAdapter.synthesizeStream({
              text: cleanHarakat,
              arabicOnly: true,
              voiceName,
              ttsModel: studioTtsModel,
              signal,
              onChunk,
            })
        : null,
      ttsFn: canUseApi
        ? ({ signal } = {}) =>
            voiceAdapter.synthesize({
              text: cleanHarakat,
              arabicOnly: true,
              voiceName,
              ttsModel: studioTtsModel,
              signal,
            })
        : null,
      onModeChange: handleVoiceModeChange,
    });
  };

  const handleListenBangla = (text) => {
    const clean = String(text || '').trim().slice(0, 500);
    if (!clean) return;
    unlockAudioPlayback();
    const cacheKey = buildAudioCacheKey({
      ttsModel,
      voiceName,
      arabicOnly: false,
      text: clean,
    });
    const canUseApi = Boolean(voiceAdapter && geminiKey);
    playOrGenerateCachedSpeech({
      cacheKey,
      text: clean,
      playbackRate: 1.0,
      fallbackLang: pack.voiceConfig?.fallbackNativeLang || 'bn-BD',
      fallbackText: clean,
      streamFn: canUseApi
        ? ({ signal, onChunk }) =>
            voiceAdapter.synthesizeStream({
              text: clean,
              arabicOnly: false,
              voiceName,
              ttsModel,
              signal,
              onChunk,
            })
        : null,
      ttsFn: canUseApi
        ? ({ signal } = {}) =>
            voiceAdapter.synthesize({
              text: clean,
              arabicOnly: false,
              voiceName,
              ttsModel,
              signal,
            })
        : null,
      onModeChange: handleVoiceModeChange,
    });
  };

  // Loop 2: Mini Harness² silent non-blocking background reflection (uses ultra-fast gemini-3.5-flash-lite)
  const triggerHarnessReflection = async (minTurns = 3) => {
    if (reflectingRef.current || !geminiKey || !user?.uid) return;
    if (turnsSinceReflectRef.current < minTurns) return;
    reflectingRef.current = true;
    const countSnapshot = turnsSinceReflectRef.current;
    try {
      const updated = await reflectAndUpdateHarness({
        recentTurns: turnsRef.current.slice(-10),
        previousHarness:
          profileRef.current?.spaces?.[effectiveSpaceId]?.learnerHarness ||
          profileRef.current?.learnerHarness ||
          null,
        profile: profileRef.current,
        geminiKey,
      });
      if (updated) {
        await saveLearnerHarness(user.uid, updated, effectiveSpaceId);
        turnsSinceReflectRef.current = Math.max(0, turnsSinceReflectRef.current - countSnapshot);
        onProfileUpdate?.({
          ...profileRef.current,
          learnerHarness: updated,
          spaces: {
            ...(profileRef.current?.spaces || {}),
            [effectiveSpaceId]: {
              ...(profileRef.current?.spaces?.[effectiveSpaceId] || {}),
              learnerHarness: updated,
            },
          },
        });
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

  // Native Audio -> Gemini Multimodal (via VoiceAdapter) -> Parallel Subtitle + Immediate TTS + Background DB Writes
  const sendAudioTurnToTutor = async ({ base64, mimeType, encodeMs = 0 }) => {
    if (!base64 || !user?.uid) {
      setOrbState('idle');
      return;
    }

    const turnStartMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    setSending(true);
    setPracticedCount((c) => c + 1);
    setAgentNotice('');
    setAgentError('');
    setAgentErrorType('');
    setLiveTranscript('');
    setOrbState('thinking');

    const userTurnId = generateClientId('u');
    const assistantTurnId = generateClientId('a');
    // Context engineering budget: last 4 clean turns only (with interrupted annotations + pronunciation!)
    const historyForModel = turnsRef.current.slice(-4).map((t) => ({
      role: t.role,
      banglaText: t.banglaText,
      arabicHarakat: t.arabicHarakat || '',
      banglaPronunciation: t.banglaPronunciation || '',
      turnStatus: t.turnStatus || 'delivered',
      heardRatio: t.heardRatio,
    }));

    setTurns((prev) => [
      ...prev,
      {
        id: userTurnId,
        spaceId: effectiveSpaceId,
        role: 'user',
        dayNumber: activeDay,
        banglaText: '🎤 ভয়েস পাঠানো হয়েছে...',
        engineMode: 'user',
        turnStatus: 'pending',
        createdAt: Date.now(),
      },
    ]);

    abortInflightTurn();
    const turnAbort = typeof AbortController !== 'undefined' ? new AbortController() : null;
    activeTurnAbortRef.current = turnAbort;

    const currentIeltsMode = isIelts ? ieltsPracticeModeRef.current : '';
    const isIeltsMockActive =
      isIelts && (currentIeltsMode === 'taster' || currentIeltsMode === 'full_mock');
    const ieltsMeta = isIelts
      ? {
          practiceMode: currentIeltsMode || 'voice_lesson',
          accent: accentObj.id,
          targetBand: Number(ieltsTargetBand) || 7.0,
          mockPart: ieltsMockPartRef.current,
          mockTurn: ieltsMockTurnRef.current,
          mockMaxTurns: ieltsMockMaxTurnsRef.current,
          cueCardTopic: lesson?.cueCard?.topic || lesson?.titleEn || '',
          targetSentence: currentPhrase?.ipaSentence || currentPhrase?.sampleBand7 || '',
          ipaFocus: currentPhrase?.ipaFocus || '',
        }
      : null;

    try {
      const data = voiceAdapter
        ? await voiceAdapter.sendTurn({
            turnId: assistantTurnId,
            audioBase64: base64,
            audioMimeType: mimeType,
            languageFocus: language,
            profile: profileRef.current,
            progressMap,
            dayNumber: activeDay,
            phraseId: currentPhrase.id,
            mode,
            speedMode,
            ieltsMeta,
            recentTurns: historyForModel,
            signal: turnAbort?.signal || null,
          })
        : { ok: false, mode: 'builtin', geminiError: 'VoiceAdapter অনুপস্থিত।' };

      if (activeTurnAbortRef.current === turnAbort) {
        activeTurnAbortRef.current = null;
      }

      if (agentCancelledRef.current || turnAbort?.signal?.aborted) {
        setTurns((prev) => prev.filter((t) => t.id !== userTurnId));
        setOrbState('idle');
        return;
      }

      const llmMs =
        Number(data.llmMs) ||
        Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - turnStartMs);
      const llmModel = data.llmModel || data.model || '';
      const llmAttempts = Number(data.llmAttempts) || 1;
      const llmFailReason = data.llmFailReason || '';

      // Handle server-enforced 30 lifetime free voice turns exhausted
      if (data.quotaExhausted) {
        if (data.quota) onQuotaUpdate?.(data.quota);
        setTurns((prev) => prev.filter((t) => t.id !== userTurnId));
        setAgentError('দারুণ প্র্যাকটিস হয়েছে! আপনার ৩০টি ফ্রি ভয়েস টার্ন শেষ হয়েছে।');
        setAgentErrorType('quota_exhausted');
        setOrbState('idle');
        onOpenSettings?.('exhausted');
        return;
      }

      // Handle unclear / timestamp-hallucinated audio gently (NO chat pollution, NO quota charged!)
      if (data.audioUnclear || data.errorType === 'audio_unclear') {
        setTurns((prev) => prev.filter((t) => t.id !== userTurnId));
        setAgentNotice(data.message || 'শুরুটা পরিষ্কার শোনা যায়নি — একটু থেমে আরেকবার বলুন।');
        setLatencyMetrics({
          encodeMs,
          llmMs,
          firstAudioMs: 0,
          ttsMs: 0,
          llmModel,
          llmAttempts,
          llmFailReason,
          totalMs: encodeMs + llmMs,
        });
        setOrbState('idle');
        return;
      }

      if (data.quota) {
        onQuotaUpdate?.(data.quota);
      }

      const resolvedTranscript = sanitizeDisplayText((data.userTranscript || '').trim()) || '🎤 ভয়েস বার্তা';
      if (isIeltsMockActive) {
        ieltsMockTranscriptsRef.current = [
          ...ieltsMockTranscriptsRef.current,
          { role: 'user', part: ieltsMockPartRef.current, text: resolvedTranscript },
          { role: 'examiner', part: Number(data.mockPart) || ieltsMockPartRef.current, text: data.spokenScript || data.banglaReply || '' },
        ];
        if (data.mockPart) {
          setIeltsMockPart(Number(data.mockPart));
          ieltsMockPartRef.current = Number(data.mockPart);
        }
        const nextTurnNum = ieltsMockTurnRef.current + 1;
        setIeltsMockTurn(nextTurnNum);
        ieltsMockTurnRef.current = nextTurnNum;
      }
      const finalizedUserTurn = {
        id: userTurnId,
        spaceId: effectiveSpaceId,
        role: 'user',
        dayNumber: activeDay,
        banglaText: resolvedTranscript,
        engineMode: 'user',
        turnStatus: 'delivered',
        createdAt: Date.now(),
      };
      setTurns((prev) => prev.map((t) => (t.id === userTurnId ? finalizedUserTurn : t)));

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
        id: assistantTurnId,
        spaceId: effectiveSpaceId,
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
        turnStatus: 'pending',
        createdAt: Date.now(),
      };

      // 1. Render subtitle card IMMEDIATELY (zero DB blocking!)
      setTurns((prev) => [...prev, assistantTurn]);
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

      // 2. Fire Firestore writes IN PARALLEL in the background — DO NOT await before TTS!
      const bgWrites = [];
      bgWrites.push(saveChatTurn(user.uid, finalizedUserTurn).catch(() => {}));
      const assistantSavePromise = saveChatTurn(user.uid, assistantTurn).catch(() => {});
      assistantSavePromisesRef.current[assistantTurnId] = assistantSavePromise;
      bgWrites.push(assistantSavePromise);

      if (data.phraseEvaluation?.status) {
        bgWrites.push(
          upsertPhraseProgress(user.uid, {
            spaceId: effectiveSpaceId,
            phraseId: currentPhrase.id,
            dayNumber: activeDay,
            status: data.phraseEvaluation.status,
            score: data.phraseEvaluation.score,
            mistakeNote: data.phraseEvaluation.mistakeNote || '',
            existing: progressMap[currentPhrase.id],
            turnId: assistantTurnId,
          }).catch(() => {})
        );
      }

      if (data.teacherMemoryNote || data.recentCorrection || data.unresolvedQuestion) {
        const mem = mergeStructuredMemory(profileRef.current, {
          spaceId: effectiveSpaceId,
          teacherMemoryNote: data.teacherMemoryNote,
          recentCorrection: data.recentCorrection,
          unresolvedQuestion: data.unresolvedQuestion,
        });
        const profilePatch = {
          teacherMemory: truncateUtf8Bytes(mem.teacherMemorySummary, 540),
          teacherMemorySummary: mem.teacherMemorySummary,
          recentCorrections: mem.recentCorrections,
          unresolvedQuestions: mem.unresolvedQuestions,
          spaces: {
            ...(profileRef.current?.spaces || {}),
            [effectiveSpaceId]: mem.spacePatch,
          },
        };
        bgWrites.push(
          saveLearnerProfile(user.uid, profilePatch)
            .then((updated) => onProfileUpdate?.({ ...profileRef.current, ...updated }))
            .catch(() => {})
        );
      }
      Promise.allSettled(bgWrites);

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

      if (!autoSpeak) {
        setLatencyMetrics({
          encodeMs,
          llmMs,
          firstAudioMs: 0,
          ttsMs: 0,
          llmModel,
          llmAttempts,
          totalMs: encodeMs + llmMs,
        });
        setOrbState('idle');
        safeUpdateTurnStatus(assistantTurnId, { turnStatus: 'delivered' });
        return;
      }

      // 3. Kick off Streaming TTS IMMEDIATELY in parallel with background DB writes!
      const fullSpoken = (assistantTurn.spokenScript || assistantTurn.banglaText).trim();
      const cacheKey = buildAudioCacheKey({
        ttsModel,
        voiceName,
        arabicOnly: false,
        text: fullSpoken,
      });
      activeAssistantTurnIdRef.current = assistantTurnId;
      setOrbState('speaking');

      const markDelivered = () => {
        if (activeAssistantTurnIdRef.current === assistantTurnId) {
          activeAssistantTurnIdRef.current = '';
          setTurns((prev) =>
            prev.map((t) =>
              t.id === assistantTurnId && t.turnStatus === 'pending'
                ? { ...t, turnStatus: 'delivered', heardRatio: 1 }
                : t
            )
          );
          safeUpdateTurnStatus(assistantTurnId, { turnStatus: 'delivered', heardRatio: 1 });
        }
        setOrbState('idle');

        // Auto-score Mock test if examiner concluded the final turn
        if (isIeltsMockActive && data.mockShouldFinish) {
          handleFinishIeltsMock();
          return;
        }

        // Safe Hands-Free auto-listen (~350ms after examiner finishes speaking)
        if (
          talkModeRef.current === 'hands_free' &&
          agentOpenRef.current &&
          !agentCancelledRef.current &&
          (typeof document === 'undefined' || !document.hidden)
        ) {
          clearHandsFreeTimer();
          handsFreeTimerRef.current = setTimeout(() => {
            handsFreeTimerRef.current = null;
            if (
              talkModeRef.current === 'hands_free' &&
              agentOpenRef.current &&
              !agentCancelledRef.current &&
              (typeof document === 'undefined' || !document.hidden)
            ) {
              beginRecording(true);
            }
          }, 350);
        }
      };

      const canSynthesize =
        data.mode === 'gemini' && Boolean(fullSpoken) && (Boolean(geminiKey) || Boolean(data.turnId));
      const effectiveTtsStyle = isIelts ? accentObj.ttsStyle : undefined;

      await playOrGenerateCachedSpeech({
        cacheKey,
        text: fullSpoken,
        playbackRate: 1.0,
        fallbackLang: isIelts ? accentObj.fallbackLang : 'tutor',
        fallbackText: assistantTurn.banglaText,
        streamFn: canSynthesize && voiceAdapter?.synthesizeStream
          ? ({ signal, onChunk }) =>
              voiceAdapter.synthesizeStream({
                text: fullSpoken,
                turnId: data.turnId || assistantTurnId,
                arabicOnly: false,
                style: effectiveTtsStyle,
                voiceName,
                ttsModel,
                signal,
                onChunk,
              })
          : null,
        ttsFn: canSynthesize
          ? ({ signal } = {}) =>
              voiceAdapter.synthesize({
                text: fullSpoken,
                turnId: data.turnId || assistantTurnId,
                arabicOnly: false,
                style: effectiveTtsStyle,
                voiceName,
                ttsModel,
                signal,
              })
          : null,
        onModeChange: handleVoiceModeChange,
        onMetrics: ({ ttsMs, firstAudioMs, cacheHit }) => {
          setLatencyMetrics((prev) => {
            const nextTts = ttsMs !== undefined ? ttsMs : prev?.ttsMs ?? 0;
            const nextFirst = firstAudioMs !== undefined ? firstAudioMs : prev?.firstAudioMs ?? nextTts;
            return {
              encodeMs,
              llmMs,
              firstAudioMs: nextFirst,
              ttsMs: nextTts,
              llmModel,
              llmAttempts,
              llmFailReason,
              cacheHit: Boolean(cacheHit),
              totalMs: encodeMs + llmMs + nextTts,
            };
          });
        },
        onEnd: markDelivered,
      });
    } catch (err) {
      if (activeTurnAbortRef.current === turnAbort) {
        activeTurnAbortRef.current = null;
      }
      if (agentCancelledRef.current || err?.name === 'AbortError' || turnAbort?.signal?.aborted) {
        setTurns((prev) => prev.filter((t) => t.id !== userTurnId));
        setOrbState('idle');
        return;
      }
      const errMsg = 'দুঃখিত, এই মুহূর্তে উত্তর আনতে পারিনি। আবার চেষ্টা করো।';
      setTurns((prev) => [
        ...prev.map((t) => (t.id === userTurnId ? { ...t, banglaText: '🎤 ভয়েস বার্তা', turnStatus: 'failed' } : t)),
        {
          id: generateClientId('err'),
          spaceId: effectiveSpaceId,
          role: 'assistant',
          banglaText: errMsg,
          engineMode: 'builtin',
          turnStatus: 'failed',
        },
      ]);
      setAgentError(errMsg);
      setAgentErrorType('api');
      setOrbState('idle');
    } finally {
      if (activeTurnAbortRef.current === turnAbort) {
        activeTurnAbortRef.current = null;
      }
      setSending(false);
    }
  };

  // Finish Press & Hold / Tap -> Release mic IMMEDIATELY -> Guard <650ms / unspoken -> Soft chime -> Send to Gemini
  const finishHoldRecording = async (cancelled = false) => {
    const recStartedAt = recordingStartedAtRef.current;
    const actualRecMs = recStartedAt ? Date.now() - recStartedAt : 0;
    holdingRef.current = false;
    tapRecordingRef.current = false;
    pressStartedAtRef.current = 0;
    recordingStartedAtRef.current = 0;
    stopRecordingTimer();

    if (finishingRef.current || !recorderRef.current) {
      releaseAllMicrophoneResources();
      return;
    }
    finishingRef.current = true;
    const activeRecorder = recorderRef.current;
    recorderRef.current = null;

    const shortHint = 'আরেকটু ধরে রেখে বলুন — মাইক চালু হলেই কথা শুরু করুন';

    try {
      // Released while still arming (before onstart) OR held <650ms after onstart -> abort cleanly with zero error popup!
      if (cancelled || !recStartedAt || actualRecMs < 650) {
        activeRecorder.cancel();
        releaseAllMicrophoneResources();
        setAudioLevel(undefined);
        if (!agentCancelledRef.current) {
          setOrbState('idle');
          if (!cancelled) {
            setAgentNotice(shortHint);
          }
        }
        return;
      }

      const encStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const result = await activeRecorder.stopAndGetAudio();
      const encodeMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - encStart);
      // Double-guard: ensure ZERO microphone resources remain open before waiting on Gemini!
      releaseAllMicrophoneResources();

      if (agentCancelledRef.current) {
        setOrbState('idle');
        return;
      }

      const { base64, mimeType, durationMs, hasSpoken } = result;
      const effectiveDuration = durationMs || actualRecMs;
      if (effectiveDuration < 650 || (!hasSpoken && effectiveDuration < 900) || !base64) {
        setOrbState('idle');
        setAgentNotice(shortHint);
        return;
      }

      // Soft instant acknowledgment chime so silence feels intentional
      playAckChime();
      await sendAudioTurnToTutor({ base64, mimeType, encodeMs });
    } finally {
      finishingRef.current = false;
    }
  };

  const openAgentMode = async () => {
    unlockAudioPlayback();
    stopAndRecordBargeIn();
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

    if (isQuotaExhausted) {
      setAgentError('দারুণ প্র্যাকটিস হয়েছে! আপনার ৩০টি ফ্রি ভয়েস টার্ন শেষ হয়েছে।');
      setAgentErrorType('quota_exhausted');
      return;
    }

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

  const startLiveSession = async () => {
    const key = String(geminiKeyRef.current || '').trim();
    if (!key) {
      stopLiveSession();
      setAgentEngineMode('cascade');
      closeAgentMode();
      onOpenSettings?.('live_requires_key');
      return;
    }

    stopAndRecordBargeIn();
    cancelActiveRecorder();
    agentCancelledRef.current = false;
    setAgentNotice('');
    setAgentError('');
    setAgentErrorType('');
    setLiveTranscript('');
    setBanglaSubtitle('');
    setArabicSubtitle('');
    setVoiceEngineMode('live');
    setVoiceEngineReason('');
    setLiveMuted(false);

    const persistLivePair = ({ userText, modelText, interrupted = false, heardRatio = 1 }) => {
      const now = Date.now();
      const cleanUser = sanitizeDisplayText(String(userText || '')).trim();
      const cleanModel = sanitizeDisplayText(String(modelText || '')).trim();
      const newTurns = [];
      let assistantTurnObj = null;

      if (cleanUser) {
        const uTurn = {
          id: generateClientId('lu'),
          spaceId: effectiveSpaceId,
          role: 'user',
          dayNumber: activeDay,
          banglaText: cleanUser.slice(0, 1200),
          engineMode: 'user',
          turnStatus: 'delivered',
          createdAt: now,
        };
        newTurns.push(uTurn);
        saveChatTurn(user.uid, uTurn).catch(() => {});
      }
      if (cleanModel) {
        assistantTurnObj = {
          id: generateClientId('la'),
          spaceId: effectiveSpaceId,
          role: 'assistant',
          dayNumber: activeDay,
          banglaText: cleanModel.slice(0, 1400),
          spokenScript: cleanModel.slice(0, 560),
          engineMode: 'gemini',
          turnStatus: interrupted ? 'interrupted' : 'delivered',
          heardRatio: interrupted ? Math.max(0, Math.min(1, Number(heardRatio) || 0)) : 1,
          createdAt: now + 1,
        };
        newTurns.push(assistantTurnObj);
        saveChatTurn(user.uid, assistantTurnObj).catch(() => {});
      }
      if (newTurns.length) {
        setTurns((prev) => [...prev, ...newTurns]);
        setPracticedCount((c) => c + 1);
        turnsSinceReflectRef.current += 1;
        if (turnsSinceReflectRef.current >= 3) {
          triggerHarnessReflection(3);
        }
      }

      // Non-blocking background enrichment for Live Mode Arabic Harakat card + wordBreakdown + replay buttons
      if (assistantTurnObj && geminiKeyRef.current && /[\u0600-\u06FF]/.test(cleanModel)) {
        const baseTurn = assistantTurnObj;
        extractTutorCardFromLiveTurn({
          apiKey: geminiKeyRef.current,
          userText: cleanUser,
          modelText: cleanModel,
        })
          .then((card) => {
            if (!card?.arabicHarakat) return;
            const enrichedTurn = {
              ...baseTurn,
              arabicHarakat: card.arabicHarakat,
              arabicPlain: card.arabicPlain,
              banglaPronunciation: card.banglaPronunciation,
              banglaMeaning: card.banglaMeaning,
              wordBreakdown: card.wordBreakdown,
              dialectNote: card.dialectNote,
            };
            setTurns((prev) => prev.map((t) => (t.id === baseTurn.id ? enrichedTurn : t)));
            saveChatTurn(user.uid, enrichedTurn).catch(() => {});
          })
          .catch(() => {});
      }
    };

    const adapter = createLiveVoiceAdapter({
      getGeminiKey: () => geminiKeyRef.current,
      voiceName,
      spaceId: effectiveSpaceId,
      profile: profileRef.current,
      dayLesson: lesson,
      currentPhrase,
      onStateChange: (nextState) => {
        if (!agentCancelledRef.current) setOrbState(nextState);
      },
      onTranscript: ({ userText, modelText }) => {
        if (userText) setLiveTranscript(sanitizeDisplayText(userText));
        if (modelText) setBanglaSubtitle(sanitizeDisplayText(modelText));
      },
      onTurnComplete: ({ userText, modelText }) => {
        persistLivePair({ userText, modelText, interrupted: false, heardRatio: 1 });
      },
      onInterrupted: ({ userText, modelText, heardRatio }) => {
        persistLivePair({ userText, modelText, interrupted: true, heardRatio });
      },
      onLevel: (lvl) => setAudioLevel(lvl),
      onError: (msg, type = 'api') => {
        setAgentError(msg);
        setAgentErrorType(type);
        setOrbState('idle');
      },
      onTimeout: (msg) => {
        setAgentError(msg);
        setAgentErrorType('live_timeout');
        setOrbState('idle');
      },
    });

    liveAdapterRef.current = adapter;
    const ok = await adapter.start();
    if (!ok && liveAdapterRef.current === adapter) {
      liveAdapterRef.current = null;
    }
  };

  const handleAgentEngineModeChange = (nextMode) => {
    if (nextMode === 'live') {
      if (!String(geminiKeyRef.current || '').trim()) {
        closeAgentMode();
        onOpenSettings?.('live_requires_key');
        return;
      }
      setAgentEngineMode('live');
      startLiveSession();
    } else {
      stopLiveSession();
      setAgentEngineMode('cascade');
      setAgentError('');
      setAgentErrorType('');
      setVoiceEngineMode('');
      setVoiceEngineReason('');
      setOrbState('idle');
    }
  };

  const handleToggleLiveMute = () => {
    const next = !liveMuted;
    setLiveMuted(next);
    liveAdapterRef.current?.setMuted(next);
  };

  const closeAgentMode = () => {
    agentCancelledRef.current = true;
    tapRecordingRef.current = false;
    holdingRef.current = false;
    stopLiveSession();
    setAgentEngineMode('cascade');
    cancelActiveRecorder();
    stopAndRecordBargeIn();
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

  const beginRecording = async (isTap = false) => {
    if (orbState === 'speaking') {
      stopAndRecordBargeIn();
      setOrbState('idle');
      return;
    }
    if (orbState === 'thinking' || sending || holdingRef.current) return;

    if (isQuotaExhausted) {
      setAgentError('দারুণ প্র্যাকটিস হয়েছে! আপনার ৩০টি ফ্রি ভয়েস টার্ন শেষ হয়েছে।');
      setAgentErrorType('quota_exhausted');
      setOrbState('idle');
      onOpenSettings?.('exhausted');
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

    stopAndRecordBargeIn();
    cancelActiveRecorder();
    agentCancelledRef.current = false;
    holdingRef.current = true;
    tapRecordingRef.current = isTap;
    pressStartedAtRef.current = Date.now();
    recordingStartedAtRef.current = 0;
    setLiveTranscript('');
    setAgentNotice('');
    setAgentError('');
    setAgentErrorType('');
    // Show 'arming' while getUserMedia initializes so user doesn't speak too early and clip the opening syllable!
    setOrbState('arming');

    const recorder = createAudioRecorder({
      onLevel: (lvl) => setAudioLevel(lvl),
      onRecorderStart: (startedAtTs) => {
        if (agentCancelledRef.current || !holdingRef.current || recorderRef.current !== recorder) {
          return;
        }
        recordingStartedAtRef.current = startedAtTs || Date.now();
        setOrbState('listening');
        startRecordingTimer();
        try {
          navigator.vibrate?.(20);
        } catch {}
      },
      onMaxDuration: () => {
        finishHoldRecording(false);
      },
      onSilenceEnd:
        talkModeRef.current === 'hands_free'
          ? () => {
              if (!agentCancelledRef.current && recorderRef.current === recorder) {
                finishHoldRecording(false);
              }
            }
          : undefined,
      silenceMs: 2200,
      onError: (err) => {
        holdingRef.current = false;
        tapRecordingRef.current = false;
        recordingStartedAtRef.current = 0;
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
      maxDurationMs: isIelts && ieltsMockPartRef.current === 2 ? 120000 : 25000,
    });

    recorderRef.current = recorder;
    try {
      const startRes = await recorder.start();
      if (!holdingRef.current && recorderRef.current === recorder) {
        finishHoldRecording(true);
      } else if (startRes && !startRes.started && recorderRef.current === recorder) {
        recorderRef.current = null;
        holdingRef.current = false;
        tapRecordingRef.current = false;
        recordingStartedAtRef.current = 0;
        stopRecordingTimer();
        releaseAllMicrophoneResources();
        setOrbState('idle');
      }
    } catch {
      if (recorderRef.current === recorder) {
        recorderRef.current = null;
      }
      holdingRef.current = false;
      tapRecordingRef.current = false;
      recordingStartedAtRef.current = 0;
      stopRecordingTimer();
      releaseAllMicrophoneResources();
      setOrbState('idle');
    }
  };

  // Pure Press & Hold Pointer Handlers
  const handleOrbPressStart = () => beginRecording(false);

  const handleOrbPressEnd = () => {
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

  // Tap-to-Speak Toggle Handler
  const handleTapToggle = () => {
    unlockAudioPlayback();
    if (orbState === 'speaking') {
      stopAndRecordBargeIn();
      setOrbState('idle');
      return;
    }
    if ((orbState === 'listening' || orbState === 'arming') && (tapRecordingRef.current || recorderRef.current)) {
      finishHoldRecording(orbState === 'arming');
      return;
    }
    beginRecording(true);
  };

  const handleSelfMark = async (status) => {
    if (!user?.uid) return;
    setPracticedCount((c) => c + 1);
    const score = status === 'mastered' ? 92 : 40;
    const mistakeNote = status === 'weak' ? `"${currentPhrase.banglaPronunciation}" আবার রিভিশন দরকার।` : '';
    await upsertPhraseProgress(user.uid, {
      spaceId: effectiveSpaceId,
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
      id: generateClientId('sess'),
      spaceId: effectiveSpaceId,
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

    // Preserve structured memory fields instead of blindly overwriting teacherMemory!
    const existingSpace = profileRef.current?.spaces?.[effectiveSpaceId] || {};
    const existingSummary =
      existingSpace.teacherMemorySummary ||
      profileRef.current?.teacherMemorySummary ||
      profileRef.current?.teacherMemory ||
      '';
    const sessionSummary =
      existingSummary ||
      `দিন ${activeDay} (${lesson.titleBn}) ${durationMin} মিনিট অনুশীলন। মোট ${allMastered}টি বাক্য পারদর্শী।`;

    const updated = await saveLearnerProfile(user.uid, {
      totalPracticeMinutes: (profile?.totalPracticeMinutes || 0) + durationMin,
      streakDays: newStreak,
      lastStudyDate: getTodayISO(),
      confidenceScore: newConfidence,
      currentDay: nextDay,
      teacherMemory: truncateUtf8Bytes(sessionSummary, 540),
      teacherMemorySummary: truncateUtf8Bytes(sessionSummary, 220),
      spaces: {
        ...(profileRef.current?.spaces || {}),
        [effectiveSpaceId]: {
          ...existingSpace,
          currentDay: nextDay,
          confidenceScore: newConfidence,
          teacherMemorySummary: truncateUtf8Bytes(sessionSummary, 220),
          updatedAt: Date.now(),
        },
      },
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

  const handleStartIeltsSetup = ({ mode: selectedMode, accent: nextAccent, talkMode: nextTalk }) => {
    setShowIeltsSetup(false);
    if (nextAccent && typeof onChangeIeltsAccent === 'function') {
      onChangeIeltsAccent(nextAccent);
    }
    const safeTalk = nextTalk === 'hands_free' ? 'hands_free' : 'hold';
    setTalkMode(safeTalk);
    talkModeRef.current = safeTalk;

    const chosenMode = selectedMode || 'voice_lesson';
    setIeltsPracticeMode(chosenMode);
    ieltsPracticeModeRef.current = chosenMode;

    if (chosenMode === 'taster' || chosenMode === 'full_mock') {
      const maxT = chosenMode === 'taster' ? 4 : 12;
      setIeltsMockPart(1);
      ieltsMockPartRef.current = 1;
      setIeltsMockTurn(1);
      ieltsMockTurnRef.current = 1;
      setIeltsMockMaxTurns(maxT);
      ieltsMockMaxTurnsRef.current = maxT;
      ieltsMockTranscriptsRef.current = [];
      setIeltsReport(null);
      setArabicSubtitle(
        chosenMode === 'taster'
          ? 'Good morning. Let us begin your short speaking mock test. Could you tell me about where you live?'
          : 'Good morning. This is your full IELTS Speaking practice test. Let us start with Part 1: could you tell me your full name and what you do?'
      );
      setArabicPlainSubtitle('');
      setBanglaSubtitle('');
      setBanglaTextForReplay('');
    } else if (chosenMode === 'pronunciation') {
      const target = currentPhrase?.ipaSentence || currentPhrase?.sampleBand7 || currentPhrase?.promptEn || '';
      setArabicSubtitle(target);
      setBanglaSubtitle(currentPhrase?.ipaFocus ? `IPA Focus: ${currentPhrase.ipaFocus}` : 'বাক্যটি স্পষ্টভাবে পড়ে শোনান।');
    }

    openAgentMode();
  };

  const handleFinishIeltsMock = async () => {
    cancelActiveRecorder();
    stopSpeaking();
    setAgentOpen(false);
    const transcripts = ieltsMockTranscriptsRef.current || [];
    if (!transcripts.some((t) => t.role === 'user')) {
      setAgentNotice('মক মূল্যায়নের জন্য কমপক্ষে ১টি উত্তর দিন।');
      return;
    }
    if (!voiceAdapter || typeof voiceAdapter.evaluateMock !== 'function') return;

    setIeltsEvaluating(true);
    try {
      const res = await voiceAdapter.evaluateMock({
        turnId: generateClientId('ielts_eval'),
        transcripts,
        accent: accentObj.id,
        targetBand: Number(ieltsTargetBand) || 7.0,
        mockType: ieltsPracticeModeRef.current === 'full_mock' ? 'full_mock' : 'taster',
        topic: lesson?.titleEn || 'IELTS Speaking Mock',
      });
      if (res?.quota) onQuotaUpdate?.(res.quota);
      if (res?.quotaExhausted) {
        onOpenSettings?.('exhausted');
        return;
      }
      if (res?.ok && res.report) {
        setIeltsReport(res.report);
        if (user?.uid) {
          saveLocalIeltsReport(user.uid, res.report);
          const compact = serializeCompactIeltsReport(res.report);
          logPracticeSession(user.uid, {
            spaceId: 'bn__en-ielts',
            dayNumber: activeDay,
            topic: `${res.report.mockType === 'full_mock' ? 'Full' : 'Taster'} Mock · ${lesson?.titleEn || 'Speaking'}`.slice(0, 110),
            mode: 'quiz',
            durationMinutes: Math.max(1, Math.round(sessionSeconds / 60)),
            practicedCount: transcripts.filter((t) => t.role === 'user').length,
            masteredCount: 0,
            weakPhrases: [],
            teacherFeedback: compact,
          }).catch(() => {});
        }
      } else {
        setAgentError(res?.error || 'ব্যান্ড রিপোর্ট তৈরি করা যায়নি।');
      }
    } catch (e) {
      setAgentError(e?.message || 'ব্যান্ড রিপোর্ট তৈরি করা যায়নি।');
    } finally {
      setIeltsEvaluating(false);
    }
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
              onClick={() => onOpenSettings?.(isQuotaExhausted ? 'exhausted' : 'manual')}
              className={`inline-flex flex-col items-center justify-center px-2.5 py-1 rounded-xl text-[11px] font-bold cursor-pointer transition ${
                engineStatus.error
                  ? 'bg-[#C84B4B] text-white'
                  : geminiKey
                  ? 'bg-[#1D9A78] text-white'
                  : isQuotaExhausted
                  ? 'bg-[#FDECEC] text-[#9E2A2B] border border-[#F5C2C2]'
                  : quota && quotaRemaining <= 5
                  ? 'bg-[#FDF7E9] text-[#7C5511] border border-[#EEDBB0]'
                  : 'bg-[#1D9A78] text-white'
              }`}
            >
              <span className="inline-flex items-center gap-1 leading-tight">
                {engineStatus.error ? (
                  <>
                    <AlertCircle className="w-3 h-3" /> AI এরর — ঠিক করুন
                  </>
                ) : geminiKey ? (
                  <>
                    <Sparkles className="w-3 h-3 text-[#F9D976]" /> নিজের AI কী ✓
                  </>
                ) : quotaError && !quota ? (
                  <>
                    <AlertCircle className="w-3 h-3 text-[#F9D976]" /> কোটা চেক করুন
                  </>
                ) : isQuotaExhausted ? (
                  <>
                    <KeyRound className="w-3 h-3" /> {toBnDigits(0)}/{toBnDigits(quotaLimit)} ফ্রি
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3 h-3 text-[#2ED8A7]" /> {toBnDigits(quotaRemaining)}/{toBnDigits(quotaLimit)} ফ্রি
                  </>
                )}
              </span>
              {!geminiKey && !engineStatus.error && !isQuotaExhausted && !quotaError && quotaRemaining > 5 && (
                <span className="w-full h-1 bg-white/25 rounded-full overflow-hidden mt-0.5">
                  <span
                    className="block h-full bg-[#2ED8A7] rounded-full transition-all"
                    style={{ width: `${Math.max(4, Math.round((quotaRemaining / quotaLimit) * 100))}%` }}
                  />
                </span>
              )}
              {geminiKey && quota && (
                <span className="text-[9px] text-white/85 leading-none mt-0.5">
                  ফ্রি বাকি {toBnDigits(quotaRemaining)}/{toBnDigits(quotaLimit)}
                </span>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Honest Server Quota Error Strip (only when no BYO key and /api/quota failed) */}
      {!geminiKey && !quota && quotaError && (
        <div className="bg-[#FDF7E9] border border-[#EEDBB0] text-[#7C5511] px-4 py-2.5 rounded-2xl text-xs flex items-center justify-between gap-2">
          <span>
            ফ্রি ট্রায়াল সার্ভার স্ট্যাটাস: <code className="font-mono font-bold">{quotaError}</code>
          </span>
          <button
            type="button"
            onClick={() => onOpenSettings?.('manual')}
            className="shrink-0 px-3 py-1 rounded-xl bg-[#0D5B4B] text-white font-bold cursor-pointer"
          >
            সেটিংস
          </button>
        </div>
      )}

      {/* Low Quota Warm Gold Strip (1–5 free turns remaining) */}
      {!geminiKey && quota && quotaRemaining >= 1 && quotaRemaining <= 5 && (
        <div className="bg-[#FDF7E9] border border-[#EEDBB0] text-[#7C5511] px-4 py-2.5 rounded-2xl text-xs flex items-center justify-between gap-2">
          <span className="font-semibold">
            আর মাত্র {toBnDigits(quotaRemaining)}টি ফ্রি ভয়েস টার্ন বাকি!
          </span>
          <button
            type="button"
            onClick={() => onOpenSettings?.('manual')}
            className="shrink-0 px-3 py-1 rounded-xl bg-[#0D5B4B] hover:bg-[#094438] text-white font-bold cursor-pointer"
          >
            কী যোগ
          </button>
        </div>
      )}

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
            onClick={() => onOpenSettings?.('manual')}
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

      {/* IELTS Speaking Studio Bar (shown ONLY in bn__en-ielts space!) */}
      {isIelts && (
        <div className="bg-white rounded-2xl border border-[#E6E0D3] p-3.5 space-y-3 shadow-xs">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#E3F5EE] border border-[#B5DFD2] text-[#0D5B4B] text-[10px] font-bold">
                Part {lesson.examPart || 1} · {accentObj.label}
              </span>
              <p className="text-xs font-bold text-[#1A2624] mt-1">
                {lesson.frameworkEn || 'Direct → Reason → Example'}
              </p>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setShowIeltsSetup(true)}
                className="px-3 py-2 rounded-xl bg-[#0D5B4B] hover:bg-[#094438] text-white text-xs font-bold cursor-pointer"
              >
                Mock / Practice Setup
              </button>
              <button
                type="button"
                onClick={() => setShowCueCard((v) => !v)}
                className="px-3 py-2 rounded-xl bg-[#FDF7E9] border border-[#EEDBB0] text-[#7C5511] text-xs font-bold cursor-pointer"
              >
                {showCueCard ? 'Cue Card লুকান' : 'Part 2 Cue Card'}
              </button>
            </div>
          </div>
          {ieltsEvaluating && (
            <div className="rounded-xl bg-[#FDF7E9] border border-[#EEDBB0] px-3 py-2 text-xs font-semibold text-[#7C5511]">
              আপনার মক টেস্টের উত্তর বিশ্লেষণ করে ৪-পিলার ব্যান্ড রিপোর্ট তৈরি হচ্ছে...
            </div>
          )}
          {showCueCard && (
            <IeltsCueCard
              topic={lesson.cueCard?.topic || currentPhrase?.promptEn || 'Describe a memorable experience in your life.'}
              bullets={lesson.cueCard?.bullets}
              onStartSpeaking={() => {
                setIeltsMockPart(2);
                ieltsMockPartRef.current = 2;
                openAgentMode();
              }}
              onFinishSpeaking={() => {
                setShowCueCard(false);
                setIeltsMockPart(3);
                ieltsMockPartRef.current = 3;
                openAgentMode();
              }}
              onClose={() => setShowCueCard(false)}
            />
          )}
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
                onClick={() => handleListenArabic(currentPhrase.arabicHarakat, false, currentPhrase.arabicPlain)}
                className="py-2 rounded-xl bg-[#0D5B4B] text-white text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5" /> শুনুন
              </button>
              <button
                onClick={() => handleListenArabic(currentPhrase.arabicHarakat, true, currentPhrase.arabicPlain)}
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
                <MixedText text={t.banglaText} className="whitespace-pre-line" />

                {/* Kuwaiti Phrase Card inside Tutor Reply */}
                {t.role === 'assistant' && t.arabicHarakat && (
                  <div className="mt-2.5 p-3 rounded-xl bg-white border border-[#E4DCCC] space-y-2">
                    <div className="text-center">
                      <p className="font-arabic text-2xl font-bold text-[#0D5B4B] leading-relaxed" dir="rtl">
                        {sanitizeDisplayText(t.arabicHarakat)}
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
                              onClick={() => handleListenArabic(w.ar || w.arPlain, true, w.arPlain)}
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

                    {/* Persistent Cached Replay Audio Controls */}
                    <div className="flex items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => handleListenArabic(t.arabicHarakat, false, t.arabicPlain)}
                        className="px-3 py-1.5 rounded-xl bg-[#0D5B4B] text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Volume2 className="w-3.5 h-3.5" /> আরবি শুনুন
                      </button>
                      <button
                        type="button"
                        onClick={() => handleListenArabic(t.arabicHarakat, true, t.arabicPlain)}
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

      {/* Dedicated Full-Screen Agent Mode Overlay (Zero Mic Leak + Streaming PCM + Persistent Cache + Optional Live Mode) */}
      <AgentModeOverlay
        isOpen={agentOpen}
        state={orbState}
        language={language}
        onLanguageChange={(nextLang) => setLanguage(nextLang)}
        isIelts={isIelts}
        teacherName={pack.teacherName || 'উস্তাদ কুয়েতি'}
        ieltsPracticeMode={isIelts ? ieltsPracticeMode : ''}
        ieltsMockPart={ieltsMockPart}
        ieltsMockTurn={ieltsMockTurn}
        ieltsMockMaxTurns={ieltsMockMaxTurns}
        onFinishIeltsMock={handleFinishIeltsMock}
        onExitHandsFree={() => {
          clearHandsFreeTimer();
          if (orbState === 'listening') finishHoldRecording(true);
          setTalkMode('hold');
          talkModeRef.current = 'hold';
        }}
        agentEngineMode={agentEngineMode}
        onAgentEngineModeChange={handleAgentEngineModeChange}
        liveMuted={liveMuted}
        onToggleLiveMute={handleToggleLiveMute}
        onRestartLive={startLiveSession}
        onEndLive={closeAgentMode}
        talkMode={talkMode}
        onTalkModeChange={(nextMode) => {
          clearHandsFreeTimer();
          if (orbState === 'listening') finishHoldRecording(true);
          setTalkMode(nextMode);
          talkModeRef.current = nextMode;
        }}
        micStatus={micStatus}
        onRequestMic={handleRequestMic}
        recordingSeconds={recordingSeconds}
        arabicSubtitle={arabicSubtitle}
        arabicPlainSubtitle={arabicPlainSubtitle}
        banglaSubtitle={banglaSubtitle}
        banglaTextForReplay={banglaTextForReplay}
        hasBanglaTts={bnVoiceAvailable || voiceEngineMode === 'gemini' || voiceEngineMode === 'live'}
        voiceEngineMode={voiceEngineMode}
        voiceEngineReason={voiceEngineReason}
        ttsModel={ttsModel}
        liveTranscript={liveTranscript}
        noticeMessage={agentNotice}
        errorMessage={agentError}
        errorType={agentErrorType}
        audioLevel={audioLevel}
        quota={quota}
        hasByoKey={Boolean(geminiKey)}
        showLatencyHud={showLatencyHud}
        latencyMetrics={latencyMetrics}
        onPressStart={handleOrbPressStart}
        onPressEnd={handleOrbPressEnd}
        onPressCancel={handleOrbPressCancel}
        onTapToggle={handleTapToggle}
        onReplayArabic={handleListenArabic}
        onReplayBangla={handleListenBangla}
        onOpenSettings={(reason = 'manual') => {
          closeAgentMode();
          onOpenSettings?.(reason);
        }}
        onRetry={handleRequestMic}
        onClose={closeAgentMode}
      />

      {isIelts && (
        <IeltsMockSetupSheet
          isOpen={showIeltsSetup}
          onClose={() => setShowIeltsSetup(false)}
          hasByoKey={Boolean(geminiKey)}
          accent={accentObj.id}
          onChangeAccent={onChangeIeltsAccent}
          talkMode={talkMode}
          onChangeTalkMode={(m) => {
            setTalkMode(m);
            talkModeRef.current = m;
          }}
          onStart={handleStartIeltsSetup}
          onRequireKey={() => {
            setShowIeltsSetup(false);
            onOpenSettings?.('full_mock_requires_key');
          }}
        />
      )}

      {isIelts && ieltsReport && (
        <IeltsBandReport
          report={ieltsReport}
          onNewMock={() => {
            setIeltsReport(null);
            setShowIeltsSetup(true);
          }}
          onPracticeWeak={() => {
            setIeltsReport(null);
            setIeltsPracticeMode('voice_lesson');
            ieltsPracticeModeRef.current = 'voice_lesson';
            openAgentMode();
          }}
          onClose={() => setIeltsReport(null)}
        />
      )}
    </div>
  );
}
