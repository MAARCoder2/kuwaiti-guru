import React, { useState } from 'react';
import { ArrowRight, ArrowLeft, Check, Sparkles, Clock, BookOpen, MessageSquare, User, Globe, AlertCircle } from 'lucide-react';
import {
  DEFAULT_NATIVE_LANG,
  DEFAULT_TARGET_LANG,
  DEFAULT_SPACE_ID,
  listNativeLangs,
  listAvailableTargetLangs,
  makeSpaceId,
} from '../languagePacks/registry';
import { truncateUtf8Bytes, sanitizeStringList } from '../lib/store';

const SCENARIO_OPTIONS = [
  { id: 'market', label: 'বাজার ও কাঁচাবাজার' },
  { id: 'supermarket', label: 'সুপারমার্কেট (জামীয়া) ও বাকালা' },
  { id: 'restaurant', label: 'রেস্টুরেন্ট ও খাবারের দোকান' },
  { id: 'shop_sales', label: 'দোকানে ক্রেতা-বিক্রেতা / সেলস' },
  { id: 'transport', label: 'ট্যাক্সি, রাস্তাঘাট ও ঠিকানা' },
  { id: 'emergency', label: 'হাসপাতাল, ফার্মেসি ও জরুরি' },
  { id: 'workplace', label: 'কর্মক্ষেত্র, বস ও রুমমেট' },
];

const DAILY_MINUTES = [
  { value: 10, label: '১০ মিনিট', desc: 'ব্যস্ত দিনের জন্য হালকা' },
  { value: 15, label: '১৫ মিনিট', desc: 'নিয়মিত ও সহজ' },
  { value: 20, label: '২০ মিনিট', desc: '৩০ দিনের জন্য সেরা' },
  { value: 30, label: '৩০ মিনিট', desc: 'দ্রুত দক্ষ হতে চাই' },
  { value: 45, label: '৪৫+ মিনিট', desc: 'একদম পাকা প্রস্তুতি' },
];

const TIME_SLOTS = [
  { id: 'morning', label: 'সকাল' },
  { id: 'afternoon', label: 'দুপুর' },
  { id: 'evening', label: 'সন্ধ্যা/বিকাল' },
  { id: 'night', label: 'রাত' },
];

const ARABIC_LEVELS = [
  { id: 'quran_reader', label: 'কুরআন পড়তে পারি, কিন্তু অর্থ বুঝি না', desc: 'আপনার জন্য প্রতিটি বাক্যে পূর্ণ হারাকাত (যের-যবর-পেশ) দেব!' },
  { id: 'none', label: 'একদমই নতুন (অক্ষরও পারি না)', desc: 'সহজ বাংলা উচ্চারণ ও ধীরে ধীরে অডিও শুনে শেখাব।' },
  { id: 'basic_words', label: 'কয়েকটা সাধারণ আরবি শব্দ জানি', desc: 'কথ্য কুয়েতি উচ্চারণ ও দ্রুত বাক্য গঠনে বেশি জোর দেব।' },
];

const KNOWN_LANGS = [
  { id: 'bangla', label: 'বাংলা (মূল ভাষা)' },
  { id: 'english', label: 'সাধারণ ইংরেজি' },
  { id: 'hindi_urdu', label: 'হিন্দি / উর্দু' },
];

const TEACHER_STYLES = [
  { id: 'gentle', label: 'বন্ধুসুলভ ও নরম মেজাজের', desc: 'ধৈর্য ধরে প্রশংসা করে শেখাবেন' },
  { id: 'structured', label: 'গোছানো ও পেশাদার শিক্ষক', desc: 'ধাপে ধাপে লক্ষ্য ও মূল্যায়নসহ' },
  { id: 'strict_revision', label: 'রিভিশন-কড়া উস্তাদ', desc: 'ভালো করে না পারলে পরের পাঠে যাবেন না' },
];

const SPEECH_SPEEDS = [
  { id: 'slow', label: 'খুব ধীরে ও সহজ' },
  { id: 'normal', label: 'স্বাভাবিক গতি' },
  { id: 'natural', label: 'আসল কুয়েতি গতি' },
];

const VOICE_COMFORT = [
  { id: 'voice_first', label: 'মাইকে সরাসরি কথা বলব' },
  { id: 'listen_then_speak', label: 'আগে শুনে নেব, তারপর বলব' },
  { id: 'text_friendly', label: 'লিখে ও পড়ে শিখতে স্বাচ্ছন্দ্য' },
];

const CHALLENGES = [
  { id: 'pronunciation', label: 'সঠিক উচ্চারণ মনে থাকে না' },
  { id: 'listening', label: 'কুয়েতিদের দ্রুত কথা বুঝতে ভয় লাগে' },
  { id: 'hesitation', label: 'কথা বলার সময় আটকে যাই / লজ্জা লাগে' },
  { id: 'numbers_money', label: 'দিনার-ফিলস ও দামের হিসাব বুঝতে সমস্যা' },
];

export default function OnboardingWizard({
  user,
  initialProfile,
  onComplete,
  saving,
  saveError = '',
  isEditing = false,
  onCancel,
}) {
  const [step, setStep] = useState(0);
  const [form, setForm] = useState({
    nativeLang: initialProfile?.nativeLang || DEFAULT_NATIVE_LANG,
    targetLang: initialProfile?.targetLang || DEFAULT_TARGET_LANG,
    displayName: initialProfile?.displayName || user?.displayName?.split(' ')[0] || '',
    daysUntilTravel: initialProfile?.daysUntilTravel ?? 30,
    dailyMinutes: initialProfile?.dailyMinutes ?? 20,
    preferredTimeSlot: initialProfile?.preferredTimeSlot || 'evening',
    arabicLevel: initialProfile?.arabicLevel || 'quran_reader',
    knownLanguages: initialProfile?.knownLanguages?.length ? initialProfile.knownLanguages : ['bangla'],
    focusScenarios: initialProfile?.focusScenarios?.length
      ? initialProfile.focusScenarios
      : ['market', 'supermarket', 'restaurant'],
    teacherStyle: initialProfile?.teacherStyle || 'structured',
    speechSpeed: initialProfile?.speechSpeed || 'slow',
    voiceComfort: initialProfile?.voiceComfort || 'listen_then_speak',
    mainChallenge: initialProfile?.mainChallenge || 'pronunciation',
    workContext: initialProfile?.workContext || '',
  });

  const [ieltsTargetBand, setIeltsTargetBand] = useState(() => {
    try {
      return Number(localStorage.getItem('ielts_target_band_v1')) || 7.0;
    } catch {
      return 7.0;
    }
  });
  const [ieltsAccent, setIeltsAccent] = useState(() => {
    try {
      return localStorage.getItem('ielts_accent_v1') || 'british';
    } catch {
      return 'british';
    }
  });
  const isIelts = form.targetLang === 'en-IELTS';

  const nativeLangs = listNativeLangs();
  const targetLangs = listAvailableTargetLangs(form.nativeLang);

  const toggleArrayItem = (field, id) => {
    setForm((prev) => {
      const exists = prev[field].includes(id);
      if (exists && prev[field].length === 1) return prev;
      return {
        ...prev,
        [field]: exists ? prev[field].filter((x) => x !== id) : [...prev[field], id],
      };
    });
  };

  const totalSteps = 5; // 4 intake steps + 1 summary

  const handleFinish = () => {
    if (saving) return;
    try {
      localStorage.setItem('ielts_target_band_v1', String(ieltsTargetBand));
      localStorage.setItem('ielts_accent_v1', String(ieltsAccent));
    } catch {}

    const challengeLabel = CHALLENGES.find((c) => c.id === form.mainChallenge)?.label || '';
    const scenarioLabels = form.focusScenarios
      .map((s) => SCENARIO_OPTIONS.find((o) => o.id === s)?.label)
      .filter(Boolean)
      .join(', ');
    const safeName = truncateUtf8Bytes(form.displayName.trim() || 'বন্ধু', 72) || 'বন্ধু';
    const timeLabel = TIME_SLOTS.find((t) => t.id === form.preferredTimeSlot)?.label || '';
    const rawMemory = isIelts
      ? `${safeName} IELTS Speaking প্রস্তুতি নিচ্ছে (টার্গেট Band ${ieltsTargetBand}, অ্যাকসেন্ট: ${ieltsAccent})। প্রতিদিন ${form.dailyMinutes} মিনিট (${timeLabel})।`
      : initialProfile?.teacherMemory ||
        `${safeName} প্রতিদিন ${form.dailyMinutes} মিনিট (${timeLabel}) পড়বে। লক্ষ্য: ${scenarioLabels}। দুর্বলতা: ${challengeLabel}।`;

    const activeSpaceId = makeSpaceId(form.nativeLang, form.targetLang) || DEFAULT_SPACE_ID;
    const existingSpace = initialProfile?.spaces?.[activeSpaceId] || {};

    const rawDays = Number(form.daysUntilTravel);
    const safeDaysUntilTravel = Number.isFinite(rawDays) ? Math.max(0, Math.min(365, Math.round(rawDays))) : 30;
    const safeCurrentDay = Math.max(
      1,
      Math.min(30, Math.round(Number(existingSpace.currentDay ?? initialProfile?.currentDay) || 1))
    );
    const safeConfidence = Number(existingSpace.confidenceScore || initialProfile?.confidenceScore || 12);
    const safeSummary = truncateUtf8Bytes(existingSpace.teacherMemorySummary || rawMemory, 220);

    const nextSpaceEntry = {
      currentDay: safeCurrentDay,
      confidenceScore: Number.isFinite(safeConfidence) ? Math.max(0, Math.min(100, safeConfidence)) : 12,
      teacherMemorySummary: safeSummary,
      recentCorrections: sanitizeStringList(existingSpace.recentCorrections || [], 4, 165),
      unresolvedQuestions: sanitizeStringList(existingSpace.unresolvedQuestions || [], 3, 165),
      updatedAt: Date.now(),
      ...(existingSpace.learnerHarness ? { learnerHarness: existingSpace.learnerHarness } : {}),
    };

    onComplete({
      ...form,
      activeSpaceId,
      displayName: safeName,
      workContext: truncateUtf8Bytes(form.workContext || '', 180),
      daysUntilTravel: safeDaysUntilTravel,
      dailyMinutes: Math.max(5, Math.min(180, Math.round(Number(form.dailyMinutes) || 20))),
      onboardingCompleted: true,
      currentDay: safeCurrentDay,
      totalPracticeMinutes: Math.max(0, Number(initialProfile?.totalPracticeMinutes) || 0),
      streakDays: Math.max(0, Math.min(5000, Math.round(Number(initialProfile?.streakDays) || 0))),
      confidenceScore: nextSpaceEntry.confidenceScore,
      teacherMemory: truncateUtf8Bytes(rawMemory, 540),
      teacherMemorySummary: safeSummary,
      spaces: {
        ...(initialProfile?.spaces || {}),
        [activeSpaceId]: nextSpaceEntry,
      },
      ...(initialProfile?.createdAt != null
        ? { createdAt: initialProfile.createdAt }
        : !isEditing
        ? { createdAt: Date.now() }
        : {}),
    });
  };

  const stepIcons = [User, Clock, BookOpen, MessageSquare, Sparkles];
  const StepIcon = stepIcons[step];

  return (
    <div className="min-h-screen bg-[#FBF9F4] flex flex-col px-4 py-6 sm:py-10">
      <div className="max-w-xl mx-auto w-full flex-1 flex flex-col">
        {/* Progress Header */}
        <div className="mb-6">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold text-[#0D5C4B]">
              {step < 4 ? `ধাপ ${step + 1} / ৪ — আপনাকে চিনে নিচ্ছি` : 'প্রস্তুত! আপনার প্ল্যান তৈরি'}
            </span>
            {isEditing && onCancel && (
              <button onClick={onCancel} className="text-xs font-semibold text-[#4F635E] hover:text-[#1A2624] cursor-pointer">
                বাতিল করুন
              </button>
            )}
          </div>
          <div className="h-2 bg-[#E8E2D5] rounded-full overflow-hidden">
            <div
              className="h-full bg-[#0D5C4B] transition-all duration-300 rounded-full"
              style={{ width: `${((step + 1) / totalSteps) * 100}%` }}
            />
          </div>
        </div>

        {/* Main Card */}
        <div className="bg-white rounded-3xl p-5 sm:p-7 shadow-sm border border-[#E6E0D3] flex-1 flex flex-col justify-between">
          <div className="space-y-5">
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-2xl bg-[#0D5C4B]/10 text-[#0D5C4B] flex items-center justify-center shrink-0">
                <StepIcon className="w-5 h-5" />
              </div>
              <div>
                {step === 0 && (
                  <>
                    <h2 className="text-xl font-bold text-[#1A2624]">আসসালামু আলাইকুম! প্রথমে পরিচয় হোক</h2>
                    <p className="text-sm text-[#4F635E]">
                      {isIelts
                        ? 'আপনার নাম, টার্গেট ব্যান্ড ও পছন্দের অ্যাকসেন্ট নির্বাচন করুন।'
                        : 'আমি আপনাকে কী নামে ডাকব এবং কুয়েত যাত্রার আর কত দিন বাকি?'}
                    </p>
                  </>
                )}
                {step === 1 && (
                  <>
                    <h2 className="text-xl font-bold text-[#1A2624]">প্রতিদিন কতক্ষণ প্র্যাকটিস করবেন?</h2>
                    <p className="text-sm text-[#4F635E]">আপনার সময় অনুযায়ী আমি প্রতিদিন ঠিক ততটুকুই পাঠ সাজাব।</p>
                  </>
                )}
                {step === 2 && (
                  <>
                    <h2 className="text-xl font-bold text-[#1A2624]">
                      {isIelts ? 'আপনার বর্তমান প্রস্তুতি ও লক্ষ্য' : 'আরবি জানার অবস্থা ও মূল লক্ষ্য'}
                    </h2>
                    <p className="text-sm text-[#4F635E]">
                      {isIelts
                        ? 'আপনার বর্তমান অভিজ্ঞতা ও যে পরিবেশে ইংরেজি বলবেন তা নির্বাচন করুন।'
                        : 'কোন জায়গায় সবচেয়ে বেশি কথা বলতে হবে তা নির্বাচন করুন।'}
                    </p>
                  </>
                )}
                {step === 3 && (
                  <>
                    <h2 className="text-xl font-bold text-[#1A2624]">আমি কীভাবে আপনাকে শেখাব?</h2>
                    <p className="text-sm text-[#4F635E]">আপনার পছন্দ ও দুর্বলতা জানলে একজন আসল উস্তাদের মতো পড়াতে পারব।</p>
                  </>
                )}
                {step === 4 && (
                  <>
                    <h2 className="text-xl font-bold text-[#0D5C4B]">দারুণ! আমি আপনার সব তথ্য বুঝে নিয়েছি</h2>
                    <p className="text-sm text-[#4F635E]">
                      {isIelts
                        ? 'এবার আপনার ব্যক্তিগত ৩০ দিনের IELTS Speaking ক্লাস শুরু করা যাক।'
                        : 'এবার আপনার ব্যক্তিগত ৩০ দিনের কুয়েতি ভয়েস ক্লাস শুরু করা যাক।'}
                    </p>
                  </>
                )}
              </div>
            </div>

            {/* Step 0 */}
            {step === 0 && (
              <div className="space-y-4">
                {/* Language Pair Selector (Pluggable Multi-Language Foundation) */}
                <div className="bg-[#FAF9F4] rounded-2xl p-3.5 border border-[#E6E0D3] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-[#0D5B4B]">
                      <Globe className="w-3.5 h-3.5" />
                      আপনার শেখার ভাষা নির্বাচন করুন
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-[#E3F5EE] border border-[#B5DFD2] text-[#0D5B4B] text-[10px] font-bold">
                      ২টি কোর্স চালু
                    </span>
                  </div>
                  <p className="text-[11px] text-[#4F635E] leading-relaxed">
                    <strong className="text-[#1A2624]">কুয়েতি আরবি</strong> অথবা <strong className="text-[#1A2624]">IELTS Speaking</strong> — যেকোনোটি বেছে নিন। পরে হেডার বা সেটিংস থেকেও বদলাতে পারবেন।
                  </p>
                  <div className="grid sm:grid-cols-2 gap-2">
                    {nativeLangs.map((nat) => (
                      <div
                        key={nat.id}
                        className="px-3 py-2.5 rounded-xl bg-white border border-[#B5DFD2] text-xs font-semibold text-[#1A2624] flex items-center justify-between gap-2"
                      >
                        <span>মূল ভাষা: {nat.label}</span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#E3F5EE] text-[#0D5B4B] text-[10px] font-bold shrink-0">
                          নির্বাচিত <Check className="w-3 h-3" />
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="grid sm:grid-cols-2 gap-2">
                    {targetLangs.map((pack) => {
                      const active = form.targetLang === pack.targetLang && !pack.comingSoon;
                      return (
                        <button
                          key={pack.spaceId}
                          type="button"
                          disabled={pack.comingSoon}
                          onClick={() => {
                            if (!pack.comingSoon) setForm({ ...form, targetLang: pack.targetLang });
                          }}
                          className={`px-3 py-2.5 rounded-xl border text-left transition flex items-center justify-between gap-2 ${
                            pack.comingSoon
                              ? 'bg-[#F4F0E5]/70 border-[#D8D1C2] text-[#4F635E] opacity-75 cursor-not-allowed'
                              : active
                              ? 'bg-[#0D5B4B] text-white border-[#0D5B4B] shadow-sm cursor-pointer'
                              : 'bg-white border-[#D8D1C2] text-[#1A2624] cursor-pointer hover:border-[#0D5B4B]'
                          }`}
                        >
                          <span className="text-xs font-bold">{pack.labelBn}</span>
                          {pack.comingSoon ? (
                            <span className="px-2 py-0.5 rounded-full bg-[#FDF7E9] border border-[#EEDBB0] text-[#7C5511] text-[10px] font-bold shrink-0">
                              শীঘ্রই আসছে
                            </span>
                          ) : (
                            active && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/20 text-white text-[10px] font-bold shrink-0">
                                সক্রিয় <Check className="w-3 h-3" />
                              </span>
                            )
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-[#1A2624] mb-1.5">আপনার ডাকনাম</label>
                  <input
                    type="text"
                    maxLength={60}
                    value={form.displayName}
                    onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                    placeholder="যেমন: রাকিব, আরিফ, সুমন..."
                    className="w-full px-4 py-3 rounded-xl border border-[#D8D1C2] bg-[#FBF9F4] focus:outline-none focus:ring-2 focus:ring-[#0D5C4B]/30 focus:border-[#0D5C4B] text-base"
                  />
                </div>

                {isIelts ? (
                  <>
                    <div>
                      <label className="block text-sm font-semibold text-[#1A2624] mb-1.5">আপনার টার্গেট IELTS Speaking ব্যান্ড</label>
                      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                        {[5.5, 6.0, 6.5, 7.0, 7.5, 8.0].map((band) => (
                          <button
                            key={band}
                            type="button"
                            onClick={() => setIeltsTargetBand(band)}
                            className={`px-2 py-2.5 rounded-xl border text-sm font-bold transition cursor-pointer ${
                              Number(ieltsTargetBand) === band
                                ? 'bg-[#0D5B4B] text-white border-[#0D5B4B]'
                                : 'bg-white border-[#D8D1C2] text-[#1A2624] hover:border-[#0D5B4B]'
                            }`}
                          >
                            {band.toFixed(1)}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <label className="block text-sm font-semibold text-[#1A2624] mb-1.5">এক্সামিনার অ্যাকসেন্ট পছন্দ</label>
                      <div className="grid grid-cols-3 gap-2">
                        {[
                          { id: 'british', l: 'British' },
                          { id: 'american', l: 'American' },
                          { id: 'australian', l: 'Australian' },
                        ].map((acc) => (
                          <button
                            key={acc.id}
                            type="button"
                            onClick={() => setIeltsAccent(acc.id)}
                            className={`px-3 py-2.5 rounded-xl border text-sm font-semibold transition cursor-pointer ${
                              ieltsAccent === acc.id
                                ? 'bg-[#0D5B4B] text-white border-[#0D5B4B]'
                                : 'bg-white border-[#D8D1C2] text-[#1A2624] hover:border-[#0D5B4B]'
                            }`}
                          >
                            {acc.l}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <label className="block text-sm font-semibold text-[#1A2624] mb-1.5">কুয়েতে যাওয়ার আর কত দিন বাকি?</label>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-2.5">
                        {[
                          { v: 15, l: '১৫ দিন' },
                          { v: 30, l: '১ মাস (৩০ দিন)' },
                          { v: 60, l: '২ মাস' },
                          { v: 0, l: 'কুয়েতেই আছি' },
                        ].map((opt) => (
                          <button
                            key={opt.v}
                            type="button"
                            onClick={() => setForm({ ...form, daysUntilTravel: opt.v })}
                            className={`px-3 py-2.5 rounded-xl border text-sm font-semibold transition cursor-pointer ${
                              Number(form.daysUntilTravel) === opt.v
                                ? 'bg-[#0D5C4B] text-white border-[#0D5C4B]'
                                : 'bg-white border-[#D8D1C2] text-[#1A2624] hover:border-[#0D5C4B]'
                            }`}
                          >
                            {opt.l}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <label className="block text-sm font-semibold text-[#1A2624] mb-1.5">কুয়েতে কী ধরনের কাজ/রুটিন হবে? (ঐচ্ছিক)</label>
                      <input
                        type="text"
                        maxLength={180}
                        value={form.workContext}
                        onChange={(e) => setForm({ ...form, workContext: e.target.value })}
                        placeholder="যেমন: সুপারমার্কেটে কাজ, নিজে বাজার করা, রেস্টুরেন্টে খাওয়া..."
                        className="w-full px-4 py-3 rounded-xl border border-[#D8D1C2] bg-[#FBF9F4] focus:outline-none focus:ring-2 focus:ring-[#0D5C4B]/30 focus:border-[#0D5C4B] text-sm"
                      />
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Step 1 */}
            {step === 1 && (
              <div className="space-y-4">
                <div className="grid gap-2.5">
                  {DAILY_MINUTES.map((m) => (
                    <button
                      key={m.value}
                      type="button"
                      onClick={() => setForm({ ...form, dailyMinutes: m.value })}
                      className={`p-3.5 rounded-2xl border text-left flex items-center justify-between transition cursor-pointer ${
                        form.dailyMinutes === m.value
                          ? 'bg-[#0D5C4B]/8 border-[#0D5C4B] ring-1 ring-[#0D5C4B]'
                          : 'bg-[#FBF9F4] border-[#E6E0D3] hover:border-[#0D5C4B]/50'
                      }`}
                    >
                      <div>
                        <p className="font-bold text-[#1A2624]">{m.label}</p>
                        <p className="text-xs text-[#4F635E]">{m.desc}</p>
                      </div>
                      {form.dailyMinutes === m.value && (
                        <div className="w-6 h-6 rounded-full bg-[#0D5C4B] text-white flex items-center justify-center">
                          <Check className="w-4 h-4" />
                        </div>
                      )}
                    </button>
                  ))}
                </div>
                <div>
                  <label className="block text-sm font-semibold text-[#1A2624] mb-2">কোন সময় পড়তে বেশি সুবিধা হয়?</label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {TIME_SLOTS.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setForm({ ...form, preferredTimeSlot: t.id })}
                        className={`px-3 py-2.5 rounded-xl border text-sm font-semibold cursor-pointer ${
                          form.preferredTimeSlot === t.id
                            ? 'bg-[#0D5C4B] text-white border-[#0D5C4B]'
                            : 'bg-white border-[#D8D1C2] text-[#1A2624]'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Step 2 */}
            {step === 2 && (
              <div className="space-y-5">
                <div>
                  <label className="block text-sm font-semibold text-[#1A2624] mb-2">বর্তমানে আরবি জানার অবস্থা</label>
                  <div className="grid gap-2">
                    {ARABIC_LEVELS.map((lv) => (
                      <button
                        key={lv.id}
                        type="button"
                        onClick={() => setForm({ ...form, arabicLevel: lv.id })}
                        className={`p-3 rounded-2xl border text-left transition cursor-pointer ${
                          form.arabicLevel === lv.id
                            ? 'bg-[#0D5C4B]/8 border-[#0D5C4B] ring-1 ring-[#0D5C4B]'
                            : 'bg-[#FBF9F4] border-[#E6E0D3]'
                        }`}
                      >
                        <p className="font-bold text-sm text-[#1A2624]">{lv.label}</p>
                        <p className="text-xs text-[#4F635E] mt-0.5">{lv.desc}</p>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-[#1A2624] mb-2">আর কোন ভাষা বোঝেন? (একাধিক)</label>
                  <div className="flex flex-wrap gap-2">
                    {KNOWN_LANGS.map((l) => {
                      const active = form.knownLanguages.includes(l.id);
                      return (
                        <button
                          key={l.id}
                          type="button"
                          onClick={() => toggleArrayItem('knownLanguages', l.id)}
                          className={`px-3.5 py-2 rounded-xl border text-sm font-semibold cursor-pointer ${
                            active ? 'bg-[#0D5C4B] text-white border-[#0D5C4B]' : 'bg-white border-[#D8D1C2] text-[#1A2624]'
                          }`}
                        >
                          {l.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-[#1A2624] mb-2">কোন পরিস্থিতিগুলো সবচেয়ে জরুরি? (একাধিক)</label>
                  <div className="flex flex-wrap gap-2">
                    {SCENARIO_OPTIONS.map((sc) => {
                      const active = form.focusScenarios.includes(sc.id);
                      return (
                        <button
                          key={sc.id}
                          type="button"
                          onClick={() => toggleArrayItem('focusScenarios', sc.id)}
                          className={`px-3.5 py-2 rounded-xl border text-sm font-semibold cursor-pointer ${
                            active ? 'bg-[#C58B2A] text-white border-[#C58B2A]' : 'bg-white border-[#D8D1C2] text-[#1A2624]'
                          }`}
                        >
                          {sc.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* Step 3 */}
            {step === 3 && (
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-semibold text-[#1A2624] mb-2">শিক্ষকের শেখানোর ধরন</label>
                  <div className="grid gap-2">
                    {TEACHER_STYLES.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setForm({ ...form, teacherStyle: st.id })}
                        className={`p-3 rounded-2xl border text-left cursor-pointer ${
                          form.teacherStyle === st.id
                            ? 'bg-[#0D5C4B]/8 border-[#0D5C4B] ring-1 ring-[#0D5C4B]'
                            : 'bg-[#FBF9F4] border-[#E6E0D3]'
                        }`}
                      >
                        <p className="font-bold text-sm text-[#1A2624]">{st.label}</p>
                        <p className="text-xs text-[#4F635E]">{st.desc}</p>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-[#1A2624] mb-2">উচ্চারণের গতি ও ভয়েস পছন্দ</label>
                  <div className="grid grid-cols-3 gap-2 mb-2">
                    {SPEECH_SPEEDS.map((sp) => (
                      <button
                        key={sp.id}
                        type="button"
                        onClick={() => setForm({ ...form, speechSpeed: sp.id })}
                        className={`px-2 py-2.5 rounded-xl border text-xs font-semibold cursor-pointer ${
                          form.speechSpeed === sp.id
                            ? 'bg-[#0D5C4B] text-white border-[#0D5C4B]'
                            : 'bg-white border-[#D8D1C2] text-[#1A2624]'
                        }`}
                      >
                        {sp.label}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {VOICE_COMFORT.map((vc) => (
                      <button
                        key={vc.id}
                        type="button"
                        onClick={() => setForm({ ...form, voiceComfort: vc.id })}
                        className={`px-2 py-2.5 rounded-xl border text-xs font-semibold cursor-pointer ${
                          form.voiceComfort === vc.id
                            ? 'bg-[#C58B2A] text-white border-[#C58B2A]'
                            : 'bg-white border-[#D8D1C2] text-[#1A2624]'
                        }`}
                      >
                        {vc.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-[#1A2624] mb-2">কোন জিনিসটাতে আপনার সবচেয়ে বেশি ভয়/অসুবিধা?</label>
                  <div className="grid sm:grid-cols-2 gap-2">
                    {CHALLENGES.map((ch) => (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => setForm({ ...form, mainChallenge: ch.id })}
                        className={`px-3.5 py-2.5 rounded-xl border text-left text-xs font-semibold cursor-pointer ${
                          form.mainChallenge === ch.id
                            ? 'bg-[#C84B4B]/10 border-[#C84B4B] text-[#8F2727]'
                            : 'bg-white border-[#D8D1C2] text-[#1A2624]'
                        }`}
                      >
                        {ch.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Step 4: Summary */}
            {step === 4 && (
              <div className="bg-[#FBF9F4] rounded-2xl p-4 sm:p-5 border border-[#E6E0D3] space-y-3 text-sm">
                <div className="flex justify-between gap-2 border-b border-[#E6E0D3] pb-2">
                  <span className="text-[#4F635E]">নাম</span>
                  <span className="font-bold text-[#1A2624]">{form.displayName || 'বন্ধু'}</span>
                </div>
                <div className="flex justify-between gap-2 border-b border-[#E6E0D3] pb-2">
                  <span className="text-[#4F635E]">দৈনিক প্র্যাকটিস</span>
                  <span className="font-bold text-[#0D5C4B]">
                    {form.dailyMinutes} মিনিট ({TIME_SLOTS.find((t) => t.id === form.preferredTimeSlot)?.label})
                  </span>
                </div>
                <div className="flex justify-between gap-2 border-b border-[#E6E0D3] pb-2">
                  <span className="text-[#4F635E]">আরবি লেভেল</span>
                  <span className="font-bold text-[#1A2624] text-right">
                    {ARABIC_LEVELS.find((l) => l.id === form.arabicLevel)?.label}
                  </span>
                </div>
                <div className="flex justify-between gap-2 border-b border-[#E6E0D3] pb-2">
                  <span className="text-[#4F635E]">প্রধান লক্ষ্য</span>
                  <span className="font-bold text-[#1A2624] text-right">
                    {form.focusScenarios.map((s) => SCENARIO_OPTIONS.find((o) => o.id === s)?.label).join(', ')}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#4F635E]">বিশেষ ফোকাস</span>
                  <span className="font-bold text-[#8F2727] text-right">
                    {CHALLENGES.find((c) => c.id === form.mainChallenge)?.label}
                  </span>
                </div>
                <p className="text-xs text-[#0D5C4B] bg-[#0D5C4B]/8 p-3 rounded-xl mt-2">
                  এই তথ্যগুলো আপনার অ্যাকাউন্টে নিরাপদে সংরক্ষিত হবে। এখন থেকে প্রতিটি সেশনে আমি আপনার এই অবস্থা ও পূর্ববর্তী অগ্রগতি বিবেচনা করেই পড়াব।
                </p>
              </div>
            )}
          </div>

          {/* Save Error Banner */}
          {saveError && (
            <div
              role="alert"
              className="mt-5 rounded-2xl bg-[#FDECEC] border border-[#F5C2C2] p-3.5 text-[#9E2A2B] flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1 text-xs leading-relaxed">
                <p className="font-bold">তথ্য সেভ করতে সমস্যা হয়েছে</p>
                <p className="break-words">{saveError}</p>
                <p className="text-[11px] opacity-90">
                  আবার &ldquo;ভয়েস এজেন্ট শুরু করুন&rdquo; বাটনে ট্যাপ করুন। সমস্যা না গেলে এই মেসেজটি আমাকে পাঠালেই সাথে সাথে সমাধান করে দেব।
                </p>
              </div>
            </div>
          )}

          {/* Navigation Footer */}
          <div className="mt-7 flex items-center justify-between gap-3">
            {step > 0 ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => setStep((s) => s - 1)}
                className="px-4 py-3 rounded-xl border border-[#D8D1C2] text-[#1A2624] font-semibold text-sm flex items-center gap-1.5 hover:bg-[#F3EFE6] cursor-pointer disabled:opacity-50"
              >
                <ArrowLeft className="w-4 h-4" />
                পিছনে
              </button>
            ) : (
              <div />
            )}

            {step < 4 ? (
              <button
                type="button"
                onClick={() => setStep((s) => s + 1)}
                disabled={step === 0 && !form.displayName.trim()}
                className="px-6 py-3 rounded-xl bg-[#0D5C4B] text-white font-bold text-sm flex items-center gap-2 hover:bg-[#0A4A3C] cursor-pointer disabled:opacity-50"
              >
                পরবর্তী ধাপ
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleFinish}
                disabled={saving}
                className="px-6 py-3 rounded-xl bg-[#0D5C4B] text-white font-bold text-sm flex items-center gap-2 hover:bg-[#0A4A3C] shadow-md shadow-[#0D5C4B]/20 cursor-pointer disabled:opacity-60"
              >
                <Sparkles className="w-4 h-4" />
                {saving ? 'সেভ হচ্ছে...' : 'ভয়েস এজেন্ট শুরু করুন'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
