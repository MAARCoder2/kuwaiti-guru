import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Volume2,
  Send,
  CheckCircle2,
  RotateCcw,
  Sparkles,
  ChevronLeft,
  ChevronRight,
  Clock,
  Flag,
  KeyRound,
  AlertCircle,
} from 'lucide-react';
import { getDayLesson } from '../data/curriculum';
import { speakText, stopSpeaking, isSpeechRecognitionSupported, createRecognizer } from '../lib/voice';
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
  const [mode, setMode] = useState('voice_lesson'); // voice_lesson | roleplay | revision
  const [turns, setTurns] = useState([]);
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [listening, setListening] = useState(false);
  const [micLang, setMicLang] = useState('ar-KW'); // ar-KW | bn-BD
  const [micError, setMicError] = useState('');
  const [engineBadge, setEngineBadge] = useState(geminiKey ? 'gemini' : 'builtin');
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [practicedCount, setPracticedCount] = useState(0);
  const [sessionSavedMsg, setSessionSavedMsg] = useState('');

  const recognizerRef = useRef(null);
  const chatEndRef = useRef(null);

  const currentPhrase = lesson.phrases[phraseIdx] || lesson.phrases[0];
  const phraseStatus = progressMap[currentPhrase?.id]?.status || 'new';

  // Reset phrase index when day changes & load persistent turns
  useEffect(() => {
    setPhraseIdx(0);
    setSessionSavedMsg('');
    if (!user?.uid) return;
    loadRecentChatTurns(user.uid, activeDay)
      .then((loaded) => {
        if (loaded.length > 0) {
          setTurns(loaded);
        } else {
          setTurns([
            {
              id: 'welcome_' + activeDay,
              role: 'assistant',
              banglaText: `আসসালামু আলাইকুম ${profile?.displayName || 'বন্ধু'}! আজকের দিন ${lesson.day}: "${lesson.titleBn}"। ${
                profile?.teacherMemory ? `আমার মনে আছে: ${profile.teacherMemory} ` : ''
              }প্রথমে নিচের বাক্যটির "শুনুন" বাটনে ক্লিক করো, তারপর মাইক দিয়ে আমার সাথে বলো!`,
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

  // Session practice timer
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

  const handleListen = (text, slow = false) => {
    if (!text) return;
    const baseRate = profile?.speechSpeed === 'slow' ? 0.72 : profile?.speechSpeed === 'natural' ? 0.96 : 0.84;
    speakText(text, { lang: 'ar-KW', rate: slow ? 0.56 : baseRate });
  };

  const handleSendMessage = async (overrideText) => {
    const text = String(overrideText ?? inputText).trim();
    if (!text || sending || !user?.uid) return;
    setInputText('');
    setMicError('');
    setSending(true);
    setPracticedCount((c) => c + 1);

    const userTurn = {
      role: 'user',
      dayNumber: activeDay,
      banglaText: text,
      engineMode: 'user',
      createdAt: Date.now(),
    };
    setTurns((prev) => [...prev, userTurn]);
    saveChatTurn(user.uid, userTurn).catch(() => {});

    try {
      const data = await askTeacher({
        message: text,
        profile,
        progressMap,
        dayNumber: activeDay,
        phraseId: currentPhrase.id,
        mode,
        recentTurns: turns.slice(-6).map((t) => ({
          role: t.role,
          banglaText: t.banglaText,
          arabicHarakat: t.arabicHarakat || '',
        })),
        geminiKey,
      });

      setEngineBadge(data.mode || 'builtin');

      const assistantTurn = {
        role: 'assistant',
        dayNumber: activeDay,
        banglaText: data.banglaReply || 'চমৎকার চেষ্টা!',
        arabicHarakat: data.arabicHarakat || currentPhrase.arabicHarakat,
        arabicPlain: data.arabicPlain || currentPhrase.arabicPlain,
        banglaPronunciation: data.banglaPronunciation || currentPhrase.banglaPronunciation,
        banglaMeaning: data.banglaMeaning || currentPhrase.banglaMeaning,
        dialectNote: data.dialectNote || currentPhrase.dialectNote,
        followUpPrompt: data.followUpPrompt || '',
        phraseEvaluation: data.phraseEvaluation || null,
        engineMode: data.mode || 'builtin',
        createdAt: Date.now(),
      };
      setTurns((prev) => [...prev, assistantTurn]);
      saveChatTurn(user.uid, assistantTurn).catch(() => {});

      // Save phrase mastery evaluation
      if (data.phraseEvaluation?.status) {
        await upsertPhraseProgress(user.uid, {
          phraseId: currentPhrase.id,
          dayNumber: activeDay,
          status: data.phraseEvaluation.status,
          score: data.phraseEvaluation.score,
          mistakeNote: data.phraseEvaluation.mistakeNote || '',
          existing: progressMap[currentPhrase.id],
        });
        if (data.phraseEvaluation.status === 'mastered') {
          setPhraseIdx((idx) => (idx < lesson.phrases.length - 1 ? idx + 1 : idx));
        }
      }

      // Save teacher memory note so future sessions remember today's progress!
      if (data.teacherMemoryNote) {
        const updatedProfile = await saveLearnerProfile(user.uid, {
          teacherMemory: String(data.teacherMemoryNote).slice(0, 580),
        });
        onProfileUpdate?.({ ...profile, ...updatedProfile });
      }

      // Auto-speak the Kuwaiti Arabic sentence gently
      if (assistantTurn.arabicPlain) {
        handleListen(assistantTurn.arabicPlain, false);
      }
    } catch (err) {
      setTurns((prev) => [
        ...prev,
        {
          role: 'assistant',
          banglaText: 'দুঃখিত, সংযোগে একটু সমস্যা হয়েছে। আবার চেষ্টা করো বা সরাসরি নিচের বাটন দিয়ে প্র্যাকটিস করো।',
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
    const mistakeNote =
      status === 'weak' ? `"${currentPhrase.banglaPronunciation}" আবার রিভিশন দরকার।` : '';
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
    const newConfidence = Math.min(100, Math.max(profile?.confidenceScore || 12, Math.round(12 + (allMastered / 120) * 88)));
    const nextDay = masteredToday >= 3 && activeDay === (profile?.currentDay || 1) && activeDay < 30 ? activeDay + 1 : profile?.currentDay || activeDay;

    const updated = await saveLearnerProfile(user.uid, {
      totalPracticeMinutes: (profile?.totalPracticeMinutes || 0) + durationMin,
      streakDays: newStreak,
      lastStudyDate: getTodayISO(),
      confidenceScore: newConfidence,
      currentDay: nextDay,
      teacherMemory: `সর্বশেষ দিন ${activeDay} (${lesson.titleBn}) ${durationMin} মিনিট অনুশীলন করেছে। মোট ${allMastered}টি বাক্য পারদর্শী।`.slice(0, 580),
    });
    onProfileUpdate?.({ ...profile, ...updated });
    setSessionSeconds(0);
    setSessionSavedMsg(
      nextDay > activeDay
        ? `সাবাশ! সেশন সেভ হয়েছে ও দিন ${nextDay} আনলক হয়েছে!`
        : `দারুণ! ${durationMin} মিনিটের প্র্যাকটিস ও অগ্রগতি সেভ হয়েছে।`
    );
  };

  return (
    <div className="space-y-4 pb-6">
      {/* Top Lesson Banner */}
      <div className="bg-[#0D5C4B] text-white rounded-3xl p-4 sm:p-5 shadow-sm">
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="px-2.5 py-0.5 rounded-full bg-white/15 text-xs font-bold">
                দিন {lesson.day} / ৩০
              </span>
              <span className="inline-flex items-center gap-1 text-xs text-white/85">
                <Clock className="w-3.5 h-3.5" />
                {formatTimer(sessionSeconds)} / {profile?.dailyMinutes || 20} মি.
              </span>
            </div>
            <h2 className="text-xl font-bold leading-tight">{lesson.titleBn}</h2>
            <p className="text-xs text-white/80 mt-0.5">{lesson.subtitleBn}</p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => onChangeDay(Math.max(1, activeDay - 1))}
              disabled={activeDay <= 1}
              className="w-9 h-9 rounded-xl bg-white/15 hover:bg-white/25 flex items-center justify-center disabled:opacity-35 cursor-pointer"
              aria-label="আগের দিন"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <button
              onClick={() => onChangeDay(Math.min(30, activeDay + 1))}
              disabled={activeDay >= 30}
              className="w-9 h-9 rounded-xl bg-white/15 hover:bg-white/25 flex items-center justify-center disabled:opacity-35 cursor-pointer"
              aria-label="পরের দিন"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Mode Switcher */}
        <div className="mt-4 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex gap-1.5">
            {[
              { id: 'voice_lesson', label: 'ভয়েস ক্লাস' },
              { id: 'roleplay', label: 'রোলপ্লে' },
              { id: 'revision', label: 'রিভিশন' },
            ].map((m) => (
              <button
                key={m.id}
                onClick={() => setMode(m.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                  mode === m.id ? 'bg-[#E5B95C] text-[#1A2624]' : 'bg-white/12 text-white hover:bg-white/20'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <button
            onClick={onOpenSettings}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white/12 hover:bg-white/20 text-[11px] font-semibold cursor-pointer"
          >
            {engineBadge === 'gemini' ? (
              <>
                <Sparkles className="w-3 h-3 text-[#E5B95C]" /> Gemini AI সক্রিয়
              </>
            ) : (
              <>
                <KeyRound className="w-3 h-3 text-[#E5B95C]" /> স্মার্ট টিউটর (Gemini কী যোগ)
              </>
            )}
          </button>
        </div>
      </div>

      {sessionSavedMsg && (
        <div className="bg-[#EBF7F3] border border-[#B5DFD2] text-[#0D5C4B] px-4 py-3 rounded-2xl text-sm font-semibold flex items-center justify-between">
          <span>{sessionSavedMsg}</span>
          <button onClick={() => setSessionSavedMsg('')} className="text-xs underline cursor-pointer">
            বন্ধ
          </button>
        </div>
      )}

      {/* Active Target Phrase Card (Harakat-focused!) */}
      <div className="bg-white rounded-3xl p-5 border border-[#E6E0D3] shadow-sm">
        <div className="flex items-center justify-between mb-3">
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
                  title={p.banglaPronunciation}
                />
              );
            })}
          </div>
          <span
            className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
              phraseStatus === 'mastered'
                ? 'bg-[#E3F5EE] text-[#0D5C4B]'
                : phraseStatus === 'weak'
                ? 'bg-[#FDECEC] text-[#A83232]'
                : phraseStatus === 'learning'
                ? 'bg-[#FEF6E6] text-[#9A6814]'
                : 'bg-[#F1ECE0] text-[#5C6A67]'
            }`}
          >
            {phraseStatus === 'mastered'
              ? 'পারদর্শী ✓'
              : phraseStatus === 'weak'
              ? 'রিভিশন দরকার'
              : phraseStatus === 'learning'
              ? 'শিখছি'
              : `বাক্য ${phraseIdx + 1}/${lesson.phrases.length}`}
          </span>
        </div>

        <div className="text-center py-2">
          <p className="font-arabic text-3xl sm:text-4xl font-bold text-[#0D5C4B] leading-relaxed">
            {currentPhrase.arabicHarakat}
          </p>
          <p className="text-lg font-bold text-[#1A2624] mt-1">{currentPhrase.banglaPronunciation}</p>
          <p className="text-sm text-[#4F635E]">{currentPhrase.banglaMeaning}</p>
        </div>

        <div className="mt-3 px-3.5 py-2 rounded-xl bg-[#FDF7E9] border border-[#F0DFB7] text-xs text-[#7C5511]">
          <strong className="font-bold">কুয়েতি টিপস:</strong> {currentPhrase.dialectNote}
        </div>

        {/* Audio & Mastery Buttons */}
        <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-2">
          <button
            onClick={() => handleListen(currentPhrase.arabicPlain, false)}
            className="min-h-[44px] rounded-xl bg-[#0D5C4B] text-white text-sm font-semibold flex items-center justify-center gap-1.5 hover:bg-[#0A4A3C] cursor-pointer"
          >
            <Volume2 className="w-4 h-4" /> শুনুন
          </button>
          <button
            onClick={() => handleListen(currentPhrase.arabicPlain, true)}
            className="min-h-[44px] rounded-xl bg-[#F4F0E6] text-[#1A2624] text-sm font-semibold flex items-center justify-center gap-1.5 hover:bg-[#E7E1D3] cursor-pointer"
          >
            <Volume2 className="w-4 h-4" /> ধীরে শুনুন
          </button>
          <button
            onClick={() => handleSelfMark('mastered')}
            className="min-h-[44px] rounded-xl bg-[#E3F5EE] text-[#0D5C4B] border border-[#B7E1D1] text-sm font-bold flex items-center justify-center gap-1.5 hover:bg-[#D2EFE4] cursor-pointer"
          >
            <CheckCircle2 className="w-4 h-4" /> পারি
          </button>
          <button
            onClick={() => handleSelfMark('weak')}
            className="min-h-[44px] rounded-xl bg-[#FDECEC] text-[#A83232] border border-[#F5C7C7] text-sm font-bold flex items-center justify-center gap-1.5 hover:bg-[#FBDADA] cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" /> আবার পড়ব
          </button>
        </div>
      </div>

      {/* Teacher Conversation Area */}
      <div className="bg-white rounded-3xl border border-[#E6E0D3] shadow-sm overflow-hidden flex flex-col">
        <div className="px-4 py-3 border-b border-[#EFEAE0] bg-[#FBF9F4] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-full bg-[#0D5C4B] text-white flex items-center justify-center text-xs font-bold">
              উ
            </div>
            <div>
              <p className="text-sm font-bold text-[#1A2624] leading-tight">উস্তাদ কুয়েতি</p>
              <p className="text-[11px] text-[#4F635E] leading-tight">
                {mode === 'roleplay' ? lesson.roleplayGoal : 'তোমার ব্যক্তিগত ভয়েস শিক্ষক'}
              </p>
            </div>
          </div>
          <button
            onClick={handleCompleteSession}
            className="px-3 py-1.5 rounded-xl bg-[#C58B2A]/12 text-[#8F6116] text-xs font-bold flex items-center gap-1 hover:bg-[#C58B2A]/20 cursor-pointer"
          >
            <Flag className="w-3.5 h-3.5" /> সেশন সেভ
          </button>
        </div>

        <div className="p-4 space-y-3 max-h-[340px] overflow-y-auto">
          {turns.map((t, i) => (
            <div key={t.id || i} className={`flex ${t.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[88%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                  t.role === 'user'
                    ? 'bg-[#0D5C4B] text-white rounded-br-sm'
                    : 'bg-[#F5F1E8] text-[#1A2624] rounded-bl-sm border border-[#E7E0D1]'
                }`}
              >
                <p>{t.banglaText}</p>
                {t.role === 'assistant' && t.arabicHarakat && (
                  <div className="mt-2 pt-2 border-t border-[#E1D9C8] flex items-center justify-between gap-2">
                    <div>
                      <p className="font-arabic text-xl font-bold text-[#0D5C4B]">{t.arabicHarakat}</p>
                      <p className="text-xs font-semibold text-[#1A2624]">{t.banglaPronunciation}</p>
                    </div>
                    <button
                      onClick={() => handleListen(t.arabicPlain || t.arabicHarakat, false)}
                      className="w-9 h-9 rounded-full bg-white border border-[#D8D1C2] text-[#0D5C4B] flex items-center justify-center shrink-0 hover:bg-[#EBF7F3] cursor-pointer"
                      aria-label="উচ্চারণ শুনুন"
                    >
                      <Volume2 className="w-4 h-4" />
                    </button>
                  </div>
                )}
                {t.phraseEvaluation?.status && (
                  <div className="mt-1.5 text-[11px] font-bold text-[#0D5C4B]">
                    মূল্যায়ন: {t.phraseEvaluation.status === 'mastered' ? 'দারুণ পারদর্শী' : t.phraseEvaluation.status === 'learning' ? 'ভালো চেষ্টা, কাছাকাছি' : 'আরেকবার অনুশীলন দরকার'} ({t.phraseEvaluation.score || 0}%)
                  </div>
                )}
              </div>
            </div>
          ))}
          {sending && (
            <div className="flex justify-start">
              <div className="bg-[#F5F1E8] text-[#4F635E] px-4 py-2.5 rounded-2xl text-xs font-semibold animate-pulse">
                উস্তাদ ভাবছেন...
              </div>
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        {/* Quick Prompts */}
        <div className="px-4 pt-2 flex gap-1.5 overflow-x-auto no-scrollbar">
          {[
            'শুরু করি',
            'আমি বুঝিনি, ধীরে বলুন',
            currentPhrase.banglaPronunciation,
            'পরের বাক্য শেখান',
          ].map((chip) => (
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
          <div className="mx-4 mt-2 flex items-center gap-1.5 text-xs text-[#A83232] bg-[#FDECEC] px-3 py-2 rounded-xl">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{micError}</span>
          </div>
        )}

        {/* Voice & Text Input Bar */}
        <div className="p-3 sm:p-4 space-y-2.5">
          <div className="flex items-center gap-2">
            <div className="flex rounded-xl bg-[#F3EFE6] p-0.5 text-[11px] font-bold shrink-0">
              <button
                onClick={() => setMicLang('ar-KW')}
                className={`px-2.5 py-1.5 rounded-lg cursor-pointer transition ${
                  micLang === 'ar-KW' ? 'bg-[#0D5C4B] text-white' : 'text-[#4F635E]'
                }`}
              >
                আরবি
              </button>
              <button
                onClick={() => setMicLang('bn-BD')}
                className={`px-2.5 py-1.5 rounded-lg cursor-pointer transition ${
                  micLang === 'bn-BD' ? 'bg-[#0D5C4B] text-white' : 'text-[#4F635E]'
                }`}
              >
                বাংলা
              </button>
            </div>
            <input
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSendMessage()}
              placeholder={listening ? 'শুনছি... এখন বলুন' : 'বাংলা বা কুয়েতিতে লিখুন...'}
              className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl border border-[#D8D1C2] bg-[#FBF9F4] text-sm focus:outline-none focus:ring-2 focus:ring-[#0D5C4B]/30 focus:border-[#0D5C4B]"
            />
            <button
              onClick={toggleMic}
              className={`relative w-12 h-12 rounded-full flex items-center justify-center shrink-0 transition cursor-pointer ${
                listening ? 'bg-[#C84B4B] text-white mic-pulse' : 'bg-[#0D5C4B] text-white hover:bg-[#0A4A3C]'
              }`}
              aria-label={listening ? 'রেকর্ডিং বন্ধ করুন' : 'ভয়েস বলুন'}
            >
              {listening ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
            </button>
            <button
              onClick={() => handleSendMessage()}
              disabled={sending || !inputText.trim()}
              className="w-11 h-11 rounded-xl bg-[#C58B2A] text-white flex items-center justify-center shrink-0 hover:bg-[#AE7921] disabled:opacity-40 cursor-pointer"
              aria-label="পাঠান"
            >
              <Send className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
