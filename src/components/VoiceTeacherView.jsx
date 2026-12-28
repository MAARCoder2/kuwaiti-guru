import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Send,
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
  isSpeechRecognitionSupported,
  createRecognizer,
} from '../lib/voice';
import { askTeacher } from '../lib/teacherEngine';
import {
  loadRecentChatTurns,
  saveChatTurn,
  upsertPhraseProgress,
  saveLearnerProfile,
  logPracticeSession,
  computeUpdatedStreak,
  getTodayISO,
} from '../lib/store';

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
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [listening, setListening] = useState(false);
  const [micLang, setMicLang] = useState('bn-BD'); // bn-BD default so learner can speak freely in Bangla!
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [micError, setMicError] = useState('');
  const [engineStatus, setEngineStatus] = useState(
    geminiKey ? { mode: 'gemini', model: '', error: '' } : { mode: 'builtin', model: '', error: '' }
  );
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [practicedCount, setPracticedCount] = useState(0);
  const [sessionSavedMsg, setSessionSavedMsg] = useState('');

  const recognizerRef = useRef(null);
  const chatEndRef = useRef(null);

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
  }, [geminiKey]);

  // Load persistent conversation history (day-scoped with warm welcome if empty)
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
              banglaText: `আসসালামু আলাইকুম ${name}! আমি তোমার উস্তাদ কুয়েতি। কোনো মুখস্থ পরীক্ষা নয় — আমার সাথে ঠিক একজন আসল মানুষের মতো কথা বলো! বাংলায় যেকোনো প্রশ্ন, সমস্যা বা ভয় জানাতে পারো, অথবা বলো "আমাকে একটা দরকারি কুয়েতি বাক্য শেখান" — আমি শব্দে শব্দে অর্থ ভেঙে বুঝিয়ে দেব।`,
              arabicHarakat: lesson.phrases[0].arabicHarakat,
              arabicPlain: lesson.phrases[0].arabicPlain,
              banglaPronunciation: lesson.phrases[0].banglaPronunciation,
              banglaMeaning: lesson.phrases[0].banglaMeaning,
              dialectNote: lesson.phrases[0].dialectNote,
              followUpSuggestions: [
                'আমাকে একটা দরকারি বাক্য শেখান ও শব্দে শব্দে অর্থ বলুন',
                'দোকানে গিয়ে কীভাবে দাম কমাব?',
                'চলো বাজারে রোলপ্লে করি!',
              ],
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

  useEffect(() => {
    return () => {
      stopSpeaking();
      if (recognizerRef.current) {
        try {
          recognizerRef.current.stop();
        } catch {}
      }
    };
  }, []);

  const formatTimer = (sec) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const getArabicRate = (slow = false) => {
    if (slow) return 0.56;
    if (profile?.speechSpeed === 'slow') return 0.72;
    if (profile?.speechSpeed === 'natural') return 0.94;
    return 0.82;
  };

  const handleListenArabic = (text, slow = false) => {
    if (!text) return;
    speakText(text, { lang: 'ar-KW', rate: getArabicRate(slow) });
  };

  const handleListenBangla = (text) => {
    if (!text) return;
    speakText(String(text).slice(0, 320), { lang: 'bn-BD', rate: 0.96 });
  };

  const handleSendMessage = async (overrideText) => {
    const text = String(overrideText ?? inputText).trim();
    if (!text || sending || !user?.uid) return;
    setInputText('');
    setMicError('');
    setSending(true);
    setPracticedCount((c) => c + 1);
    stopSpeaking();

    const userTurn = {
      id: 'u_' + Date.now(),
      role: 'user',
      dayNumber: activeDay,
      banglaText: text,
      engineMode: 'user',
      createdAt: Date.now(),
    };
    const nextTurns = [...turns, userTurn];
    setTurns(nextTurns);
    saveChatTurn(user.uid, userTurn).catch(() => {});

    try {
      const data = await askTeacher({
        message: text,
        profile,
        progressMap,
        dayNumber: activeDay,
        phraseId: currentPhrase.id,
        mode,
        recentTurns: turns.slice(-10).map((t) => ({
          role: t.role,
          banglaText: t.banglaText,
          arabicHarakat: t.arabicHarakat || '',
        })),
        geminiKey,
      });

      if (data.mode === 'gemini') {
        setEngineStatus({ mode: 'gemini', model: data.model || '', error: '' });
      } else {
        setEngineStatus({ mode: 'builtin', model: '', error: data.geminiError || '' });
      }

      const assistantTurn = {
        id: 'a_' + Date.now(),
        role: 'assistant',
        dayNumber: activeDay,
        banglaText: data.banglaReply || 'চলো আবার চেষ্টা করি!',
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

      // Persist readable word-by-word notes inside banglaText so Firestore schema stays untouched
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

      // Quietly track progress when Gemini evaluated the learner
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
        onProfileUpdate?.({ ...profile, ...updatedProfile });
      }

      if (autoSpeak) {
        speakTutorTurn({
          banglaText: assistantTurn.banglaText,
          arabicPlain: assistantTurn.arabicPlain,
          arabicRate: getArabicRate(false),
        });
      }
    } catch (err) {
      setTurns((prev) => [
        ...prev,
        {
          id: 'err_' + Date.now(),
          role: 'assistant',
          banglaText: 'দুঃখিত, এই মুহূর্তে উত্তর আনতে পারিনি। আবার একটু চেষ্টা করো।',
          engineMode: 'builtin',
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const toggleMic = () => {
    setMicError('');
    if (listening && recognizerRef.current) {
      try {
        recognizerRef.current.stop();
      } catch {}
      setListening(false);
      return;
    }
    if (!isSpeechRecognitionSupported()) {
      setMicError('আপনার ব্রাউজার ভয়েস মাইক সাপোর্ট করে না — অনুগ্রহ করে Chrome ব্যবহার করুন বা নিচে লিখে পাঠান।');
      return;
    }
    stopSpeaking();
    let finalTranscript = '';
    const rec = createRecognizer({
      lang: micLang === 'ar-KW' ? 'ar-SA' : 'bn-BD',
      onResult: (transcript, isFinal) => {
        setInputText(transcript);
        if (isFinal) finalTranscript = transcript;
      },
      onError: (code) => {
        setListening(false);
        if (code === 'not-allowed') {
          setMicError('মাইক্রোফোন অনুমতি দেওয়া হয়নি। ব্রাউজার সেটিংস থেকে মাইক Allow করুন।');
        } else if (code !== 'no-speech') {
          setMicError('ভয়েস বুঝতে পারিনি — আরেকটু কাছে থেকে স্পষ্ট করে বলুন।');
        }
      },
      onEnd: () => {
        setListening(false);
        if (finalTranscript.trim()) {
          handleSendMessage(finalTranscript.trim());
        }
      },
    });
    if (!rec) return;
    recognizerRef.current = rec;
    setListening(true);
    try {
      rec.start();
    } catch {
      setListening(false);
    }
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
  };

  const lastAssistant = [...turns].reverse().find((t) => t.role === 'assistant');
  const suggestionChips =
    lastAssistant?.followUpSuggestions?.length > 0
      ? lastAssistant.followUpSuggestions
      : [
          'আমাকে একটা দরকারি বাক্য শেখান ও শব্দে শব্দে অর্থ বলুন',
          'দোকানে গিয়ে কীভাবে দাম কমাব?',
          'আমার উচ্চারণে ভয় লাগছে, সাহায্য করুন',
          'চলো বাজারে রোলপ্লে করি!',
        ];

  return (
    <div className="space-y-3 pb-4">
      {/* Compact Header Banner */}
      <div className="bg-[#0D5C4B] text-white rounded-3xl px-4 py-3.5 shadow-sm space-y-2.5">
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
                  mode === m.id ? 'bg-[#E5B95C] text-[#1A2624]' : 'bg-white/12 text-white hover:bg-white/20'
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
                  <Sparkles className="w-3 h-3 text-[#FFE08A]" /> Gemini লাইভ
                </>
              ) : (
                <>
                  <KeyRound className="w-3 h-3 text-[#FFE08A]" /> AI কী যোগ করুন
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Explicit Gemini Error Banner (NEVER silently hide API failures!) */}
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
        <div className="bg-[#EBF7F3] border border-[#B5DFD2] text-[#0D5C4B] px-4 py-2.5 rounded-2xl text-sm font-semibold flex items-center justify-between">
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
          className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-bold text-[#0D5C4B] hover:bg-[#FBF9F4] cursor-pointer"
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
                        idx === phraseIdx ? 'w-7 bg-[#0D5C4B]' : 'w-2.5'
                      } ${
                        idx !== phraseIdx
                          ? st === 'mastered'
                            ? 'bg-[#1D9A78]'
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
              <p className="font-arabic text-2xl sm:text-3xl font-bold text-[#0D5C4B]">
                {currentPhrase.arabicHarakat}
              </p>
              <p className="text-base font-bold text-[#1A2624]">{currentPhrase.banglaPronunciation}</p>
              <p className="text-xs text-[#4F635E]">{currentPhrase.banglaMeaning}</p>
            </div>

            <div className="grid grid-cols-4 gap-1.5">
              <button
                onClick={() => handleListenArabic(currentPhrase.arabicPlain, false)}
                className="py-2 rounded-xl bg-[#0D5C4B] text-white text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5" /> শুনুন
              </button>
              <button
                onClick={() => handleListenArabic(currentPhrase.arabicPlain, true)}
                className="py-2 rounded-xl bg-[#F4F0E6] text-[#1A2624] text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5" /> ধীরে
              </button>
              <button
                onClick={() => handleSelfMark('mastered')}
                className="py-2 rounded-xl bg-[#E3F5EE] text-[#0D5C4B] text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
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
        <div className="px-4 py-2.5 border-b border-[#EFEAE0] bg-[#FBF9F4] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="relative w-8 h-8 rounded-full bg-[#0D5C4B] text-white flex items-center justify-center text-xs font-bold shrink-0">
              উ
              <span
                className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-[#FBF9F4] ${
                  engineStatus.mode === 'gemini' && !engineStatus.error ? 'bg-[#22C55E]' : 'bg-[#F59E0B]'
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
                  : 'তোমার ব্যক্তিগত কুয়েতি শিক্ষক'}
              </p>
            </div>
          </div>
          <button
            onClick={handleCompleteSession}
            className="shrink-0 px-3 py-1.5 rounded-xl bg-[#C58B2A]/12 text-[#8F6116] text-xs font-bold flex items-center gap-1 hover:bg-[#C58B2A]/20 cursor-pointer"
          >
            <Flag className="w-3.5 h-3.5" /> সেভ
          </button>
        </div>

        {/* Spacious Chat Feed */}
        <div className="p-4 space-y-3.5 min-h-[300px] max-h-[52vh] overflow-y-auto">
          {turns.map((t, i) => (
            <div key={t.id || i} className={`flex ${t.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[92%] sm:max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                  t.role === 'user'
                    ? 'bg-[#0D5C4B] text-white rounded-br-sm'
                    : 'bg-[#F6F2E9] text-[#1A2624] rounded-bl-sm border border-[#E7E0D1]'
                }`}
              >
                <p className="whitespace-pre-line">{t.banglaText}</p>

                {/* Kuwaiti Phrase Card inside Tutor Reply */}
                {t.role === 'assistant' && t.arabicHarakat && (
                  <div className="mt-2.5 p-3 rounded-xl bg-white border border-[#E4DCCC] space-y-2">
                    <div className="text-center">
                      <p className="font-arabic text-2xl font-bold text-[#0D5C4B] leading-relaxed">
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
                              className="px-2.5 py-1.5 rounded-xl bg-[#FBF9F4] border border-[#E1D9C8] hover:border-[#0D5C4B] text-left transition cursor-pointer"
                            >
                              <span className="font-arabic text-base font-bold text-[#0D5C4B] block leading-snug">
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

                    {/* Audio Controls */}
                    <div className="flex items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => handleListenArabic(t.arabicPlain || t.arabicHarakat, false)}
                        className="px-3 py-1.5 rounded-xl bg-[#0D5C4B] text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Volume2 className="w-3.5 h-3.5" /> আরবি শুনুন
                      </button>
                      <button
                        type="button"
                        onClick={() => handleListenArabic(t.arabicPlain || t.arabicHarakat, true)}
                        className="px-3 py-1.5 rounded-xl bg-[#F3EFE6] text-[#1A2624] text-xs font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Volume2 className="w-3.5 h-3.5" /> ধীরে
                      </button>
                      <button
                        type="button"
                        onClick={() => handleListenBangla(t.banglaText)}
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
              <div className="bg-[#F6F2E9] text-[#4F635E] px-4 py-2.5 rounded-2xl text-xs font-semibold animate-pulse">
                উস্তাদ কুয়েতি উত্তর লিখছেন...
              </div>
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        {/* Context-Aware Natural Suggestions */}
        <div className="px-3.5 pt-2 flex gap-1.5 overflow-x-auto no-scrollbar">
          {suggestionChips.map((chip) => (
            <button
              key={chip}
              onClick={() => handleSendMessage(chip)}
              disabled={sending}
              className="shrink-0 px-3 py-1.5 rounded-full bg-[#FBF9F4] border border-[#DFD8C8] text-xs font-semibold text-[#1A2624] hover:border-[#0D5C4B] cursor-pointer disabled:opacity-50"
            >
              {chip}
            </button>
          ))}
        </div>

        {micError && (
          <div className="mx-3.5 mt-2 flex items-center gap-1.5 text-xs text-[#A83232] bg-[#FDECEC] px-3 py-2 rounded-xl">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{micError}</span>
          </div>
        )}

        {/* Spacious Two-Row Mobile Composer */}
        <div className="p-3 sm:p-4 space-y-2 border-t border-[#F2ECE0] mt-2">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSendMessage()}
              placeholder={
                listening
                  ? micLang === 'bn-BD'
                    ? 'শুনছি... বাংলায় বলুন'
                    : 'শুনছি... আরবিতে বলুন'
                  : 'বাংলায় প্রশ্ন, সমস্যা বা যেকোনো বাক্য লিখুন...'
              }
              className="flex-1 min-w-0 px-4 py-3 rounded-2xl border border-[#D8D1C2] bg-[#FBF9F4] text-sm focus:outline-none focus:ring-2 focus:ring-[#0D5C4B]/30 focus:border-[#0D5C4B]"
            />
            <button
              onClick={() => handleSendMessage()}
              disabled={sending || !inputText.trim()}
              className="w-11 h-11 rounded-2xl bg-[#C58B2A] text-white flex items-center justify-center shrink-0 hover:bg-[#AE7921] disabled:opacity-40 cursor-pointer"
              aria-label="পাঠান"
            >
              <Send className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-bold text-[#4F635E]">মাইক:</span>
              <div className="flex rounded-xl bg-[#F3EFE6] p-0.5 text-xs font-bold">
                <button
                  onClick={() => setMicLang('bn-BD')}
                  className={`px-3 py-1 rounded-lg cursor-pointer transition ${
                    micLang === 'bn-BD' ? 'bg-[#0D5C4B] text-white' : 'text-[#4F635E]'
                  }`}
                >
                  বাংলা
                </button>
                <button
                  onClick={() => setMicLang('ar-KW')}
                  className={`px-3 py-1 rounded-lg cursor-pointer transition ${
                    micLang === 'ar-KW' ? 'bg-[#0D5C4B] text-white' : 'text-[#4F635E]'
                  }`}
                >
                  আরবি
                </button>
              </div>
            </div>

            <button
              onClick={toggleMic}
              className={`relative px-5 py-2.5 rounded-full font-bold text-sm flex items-center gap-2 transition cursor-pointer shadow-sm ${
                listening ? 'bg-[#C84B4B] text-white mic-pulse' : 'bg-[#0D5C4B] text-white hover:bg-[#0A4A3C]'
              }`}
              aria-label={listening ? 'রেকর্ডিং বন্ধ করুন' : 'ভয়েসে কথা বলুন'}
            >
              {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              {listening ? 'থামান' : 'কথা বলুন'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
