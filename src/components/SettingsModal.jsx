import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  KeyRound,
  ExternalLink,
  Check,
  Trash2,
  Loader2,
  AlertCircle,
  Sparkles,
  BookOpen,
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  ClipboardPaste,
  ShieldCheck,
  Gauge,
  Volume2,
  Zap,
  Database,
  Radio,
} from 'lucide-react';
import { testGeminiKey, DEFAULT_STUDIO_TTS_MODEL, DEFAULT_FAST_TTS_MODEL } from '../lib/teacherEngine';
import { FREE_TURNS_LIMIT } from '../lib/apiClient';
import { GEMINI_TUTOR_VOICES, BN_AR_KW_PACK } from '../languagePacks/bn_ar_kw';
import { getAudioCacheStats, clearPersistentAudioCache, buildAudioCacheKey } from '../lib/audioCache';
import { playOrGenerateCachedSpeech, unlockAudioPlayback } from '../lib/voice';

/**
 * Unified 2-View Modal:
 *  - View 1 ('setup'): Key Setup / Exhausted Popup / Live Key Notice + Speed, Voice Quality, Voice Selector, Audio Cache
 *  - View 2 ('guide'): 4-Step In-App Bangla Guidebook linking straight to Google AI Studio
 */
export default function SettingsModal({
  geminiKey,
  quota = null,
  quotaError = '',
  onRefreshQuota,
  reason = 'manual', // 'manual' | 'exhausted' | 'live_requires_key' | 'full_mock_requires_key'
  showLatencyHud = false,
  onToggleLatencyHud,
  speedMode = 'fast',
  onChangeSpeedMode,
  ttsModel = DEFAULT_STUDIO_TTS_MODEL,
  onChangeTtsModel,
  voiceName = 'Charon',
  onChangeVoiceName,
  activeSpaceId = 'bn__ar-kw',
  onSwitchSpace,
  ieltsAccent = 'british',
  onChangeIeltsAccent,
  ieltsTargetBand = 7.0,
  onChangeIeltsTargetBand,
  voiceAdapter = null,
  onSave,
  onClose,
}) {
  const [view, setView] = useState('setup'); // 'setup' | 'guide'
  const [val, setVal] = useState(geminiKey || '');
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null); // { ok: boolean, model?: string, error?: string }
  const [pasteNotice, setPasteNotice] = useState('');
  const [saved, setSaved] = useState(false);
  const [cacheStats, setCacheStats] = useState({ count: 0, bytes: 0 });
  const [clearingCache, setClearingCache] = useState(false);
  const [playingSample, setPlayingSample] = useState(false);
  const inputRef = useRef(null);

  const isExhausted =
    reason === 'exhausted' || (quota && Number(quota.remaining) <= 0 && !geminiKey);
  const isLiveRequiresKey = reason === 'live_requires_key' && !geminiKey;
  const isFullMockRequiresKey = reason === 'full_mock_requires_key' && !geminiKey;
  const limit = Number(quota?.freeTurnsLimit) || FREE_TURNS_LIMIT;
  const used = Math.min(limit, Math.max(0, Number(quota?.freeTurnsUsed) || (isExhausted ? limit : 0)));
  const remaining = Math.max(0, limit - used);

  const toBn = (n) => String(n).replace(/\d/g, (d) => ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'][Number(d)]);

  useEffect(() => {
    if (view === 'setup') {
      const t = setTimeout(() => inputRef.current?.focus(), 60);
      getAudioCacheStats()
        .then((stats) => setCacheStats(stats || { count: 0, bytes: 0 }))
        .catch(() => {});
      return () => clearTimeout(t);
    }
  }, [view]);

  const handlePlaySample = async () => {
    const sample = BN_AR_KW_PACK.voiceConfig?.samplePhrase || 'আসসালামু আলাইকুম! <short pause> شْلُونَكْ؟';
    unlockAudioPlayback();
    setPlayingSample(true);
    const cacheKey = buildAudioCacheKey({
      ttsModel,
      voiceName,
      arabicOnly: false,
      text: sample,
    });
    const canUseApi = Boolean(voiceAdapter && (geminiKey || val.trim()));
    await playOrGenerateCachedSpeech({
      cacheKey,
      text: sample,
      playbackRate: 1.0,
      fallbackLang: 'tutor',
      fallbackText: 'আসসালামু আলাইকুম! কেমন আছেন?',
      streamFn:
        canUseApi && voiceAdapter?.synthesizeStream
          ? ({ signal, onChunk }) =>
              voiceAdapter.synthesizeStream({
                text: sample,
                voiceName,
                ttsModel,
                arabicOnly: false,
                signal,
                onChunk,
              })
          : null,
      ttsFn:
        canUseApi && voiceAdapter?.synthesize
          ? ({ signal } = {}) =>
              voiceAdapter.synthesize({
                text: sample,
                voiceName,
                ttsModel,
                arabicOnly: false,
                signal,
              })
          : null,
      onEnd: () => {
        setPlayingSample(false);
        getAudioCacheStats().then(setCacheStats).catch(() => {});
      },
    });
  };

  const handleClearCache = async () => {
    setClearingCache(true);
    await clearPersistentAudioCache();
    setCacheStats({ count: 0, bytes: 0 });
    setClearingCache(false);
  };

  const handlePaste = async () => {
    setPasteNotice('');
    try {
      if (navigator?.clipboard?.readText) {
        const txt = await navigator.clipboard.readText();
        const trimmed = String(txt || '').trim();
        if (trimmed) {
          setVal(trimmed);
          setTestResult(null);
          setPasteNotice('পেস্ট হয়েছে ✓');
          setTimeout(() => setPasteNotice(''), 2000);
          return;
        }
      }
      setPasteNotice('ক্লিপবোর্ড খালি — ইনপুট বক্সে চেপে ধরে পেস্ট করুন।');
    } catch {
      setPasteNotice('ব্রাউজার অনুমতি দেয়নি — ইনপুট বক্সে চেপে ধরে পেস্ট করুন।');
      inputRef.current?.focus();
    }
  };

  const handleTest = async () => {
    const key = val.trim();
    if (!key) {
      setTestResult({ ok: false, error: 'প্রথমে আপনার Google AI Studio API Key পেস্ট করুন।' });
      return;
    }
    setTesting(true);
    setTestResult(null);
    const res = await testGeminiKey(key);
    setTesting(false);
    setTestResult(res);
  };

  const handleSave = async () => {
    const key = val.trim();
    if (key && !testResult?.ok) {
      setTesting(true);
      const res = await testGeminiKey(key);
      setTesting(false);
      setTestResult(res);
      if (!res.ok) return;
    }
    onSave(key);
    setSaved(true);
    setTimeout(() => {
      setSaved(false);
      onClose();
    }, 550);
  };

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label={view === 'guide' ? 'ফ্রি API কী গাইডবুক' : 'Google Gemini AI সেটিংস'}
    >
      <div className="bg-white rounded-3xl max-w-md w-full p-5 sm:p-6 shadow-xl border border-[#E6E0D3] space-y-4 my-auto max-h-[92vh] overflow-y-auto">
        {view === 'setup' ? (
          <>
            {/* Header */}
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2.5">
                <div
                  className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                    isExhausted || isLiveRequiresKey || isFullMockRequiresKey
                      ? 'bg-[#FDF7E9] text-[#7C5511] border border-[#EEDBB0]'
                      : 'bg-[#E3F5EE] text-[#0D5B4B]'
                  }`}
                >
                  {isLiveRequiresKey ? <Radio className="w-4.5 h-4.5" /> : <KeyRound className="w-4.5 h-4.5" />}
                </div>
                <div>
                  <h3 className="text-base sm:text-lg font-bold text-[#1A2624] leading-snug">
                    {isExhausted
                      ? 'দারুণ প্র্যাকটিস হয়েছে! আপনার ৩০টি ফ্রি ভয়েস টার্ন শেষ হয়েছে'
                      : isFullMockRequiresKey
                      ? 'Full Speaking Mock — ফ্রি API কী প্রয়োজন'
                      : isLiveRequiresKey
                      ? 'রিয়েল-টাইম লাইভ মোড (BYO কী)'
                      : 'Google Gemini AI সেটিংস'}
                  </h3>
                  {!isExhausted && !isLiveRequiresKey && !isFullMockRequiresKey && (
                    <p className="text-xs text-[#4F635E] mt-0.5">
                      ভয়েস কোয়ালিটি, ভাষা স্পেস ও আনলিমিটেড প্র্যাকটিসের জন্য সেটিংস
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="বন্ধ করুন"
                className="w-8 h-8 rounded-full hover:bg-[#F4F0E5] flex items-center justify-center cursor-pointer shrink-0"
              >
                <X className="w-4 h-4 text-[#4F635E]" />
              </button>
            </div>

            {/* Compact Language Space Switcher */}
            {typeof onSwitchSpace === 'function' && (
              <div className="rounded-2xl p-3 bg-[#FAF9F4] border border-[#E6E0D3] space-y-2">
                <span className="block text-[11px] font-bold text-[#1A2624]">কোর্স / ভাষা স্পেস</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {[
                    { id: 'bn__ar-kw', label: 'কুয়েতি আরবি' },
                    { id: 'bn__en-ielts', label: 'IELTS ইংরেজি' },
                  ].map((sp) => (
                    <button
                      key={sp.id}
                      type="button"
                      onClick={() => onSwitchSpace(sp.id)}
                      className={`py-2 px-2 rounded-xl text-xs font-bold border transition cursor-pointer ${
                        activeSpaceId === sp.id
                          ? 'bg-[#0D5B4B] text-white border-[#0D5B4B]'
                          : 'bg-white text-[#1A2624] border-[#D8D1C2]'
                      }`}
                    >
                      {sp.label}
                    </button>
                  ))}
                </div>
                {activeSpaceId === 'bn__en-ielts' && (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div>
                      <label className="text-[10px] font-bold text-[#4F635E] block mb-0.5">Accent</label>
                      <select
                        value={ieltsAccent}
                        onChange={(e) => onChangeIeltsAccent?.(e.target.value)}
                        className="w-full rounded-lg border border-[#D8D1C2] bg-white px-2 py-1.5 text-xs font-semibold text-[#1A2624]"
                      >
                        <option value="british">British</option>
                        <option value="american">American</option>
                        <option value="australian">Australian</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-[#4F635E] block mb-0.5">Target Band</label>
                      <select
                        value={ieltsTargetBand}
                        onChange={(e) => onChangeIeltsTargetBand?.(Number(e.target.value))}
                        className="w-full rounded-lg border border-[#D8D1C2] bg-white px-2 py-1.5 text-xs font-semibold text-[#1A2624]"
                      >
                        {[5.5, 6.0, 6.5, 7.0, 7.5, 8.0].map((b) => (
                          <option key={b} value={b}>Band {b.toFixed(1)}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
              </div>
            )}

            {isFullMockRequiresKey && (
              <div className="rounded-2xl px-3.5 py-2.5 border border-[#EEDBB0] bg-[#FDF7E9] text-[#7C5511] text-xs leading-relaxed">
                Full Speaking Mock (১১–১৪ মিনিট, ~১০–১৪ টার্ন) চালাতে আপনার নিজের ফ্রি Google AI Studio API কী যোগ করুন। <strong>Taster Mock (৩–৪ টার্ন)</strong> আপনার ৩০টি ফ্রি টার্নেই চালু আছে!
              </div>
            )}

            {isLiveRequiresKey && (
              <div className="rounded-2xl px-3.5 py-2.5 border border-[#EEDBB0] bg-[#FDF7E9] text-[#7C5511] text-xs leading-relaxed">
                রিয়েল-টাইম লাইভ মোড চালাতে আপনার ফ্রি Google AI Studio API কী যোগ করুন (ফ্রি টিয়ারে দৈনিক ২০টি লাইভ সেশন / ৫ RPM)।
              </div>
            )}

            {/* Active Mode & Server Free-Trial Quota Strip (ALWAYS visible!) */}
            {geminiKey && (
              <div className="rounded-2xl p-3 bg-[#E3F5EE]/70 border border-[#B5DFD2] text-xs text-[#0D5B4B] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold">এখন চলছে: নিজের Gemini API কী ✓</span>
                  {quota && (
                    <span className="px-2 py-0.5 rounded-full bg-white border border-[#B5DFD2] text-[10px] font-bold">
                      ফ্রি টার্ন বাকি: {toBn(remaining)}/{toBn(limit)}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-[#364943] leading-snug">
                  নিজের API কী সেভ থাকায় ফ্রি ট্রায়ালের পিল লুকানো আছে। ফ্রি ট্রায়াল ব্যবহার/টেস্ট করতে নিচের বাটনে ট্যাপ করুন:
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setVal('');
                    setTestResult(null);
                    onSave('');
                    onRefreshQuota?.();
                    onClose();
                  }}
                  className="w-full py-2 rounded-xl bg-white hover:bg-[#FAF9F4] border border-[#0D5B4B]/30 text-[#0D5B4B] text-xs font-bold cursor-pointer"
                >
                  ৩০টি ফ্রি ভয়েস টার্নে ফিরে যান (কী সরান)
                </button>
              </div>
            )}

            {(quota || isExhausted) && !geminiKey && (
              <div
                className={`rounded-2xl px-3.5 py-2.5 border text-xs flex items-center justify-between gap-2 ${
                  isExhausted
                    ? 'bg-[#FDECEC] border-[#F5C2C2] text-[#9E2A2B]'
                    : 'bg-[#E3F5EE] border-[#B5DFD2] text-[#0D5B4B]'
                }`}
              >
                <span className="font-bold">
                  ব্যবহৃত ফ্রি টার্ন: {toBn(used)} / {toBn(limit)} ({toBn(Math.round((used / limit) * 100))}%)
                </span>
                <span className="font-semibold">
                  {isExhausted ? 'কী যোগ করলে আনলিমিটেড!' : `বাকি ${toBn(remaining)}টি`}
                </span>
              </div>
            )}

            {!quota && !isExhausted && quotaError && (
              <div className="rounded-2xl px-3.5 py-2.5 border border-[#EEDBB0] bg-[#FDF7E9] text-[#7C5511] text-[11px] flex items-center justify-between gap-2">
                <span>
                  ফ্রি কোটা স্ট্যাটাস পাওয়া যায়নি (<code className="font-mono">{quotaError}</code>)
                </span>
                {onRefreshQuota && (
                  <button
                    type="button"
                    onClick={() => onRefreshQuota()}
                    className="shrink-0 px-2.5 py-1 rounded-lg bg-white border border-[#EEDBB0] font-bold cursor-pointer"
                  >
                    আবার চেক
                  </button>
                )}
              </div>
            )}

            {/* Highlighted Guidebook CTA */}
            <button
              type="button"
              onClick={() => setView('guide')}
              className="w-full py-3 px-4 rounded-2xl bg-[#FDF7E9] hover:bg-[#F9EED2] border border-[#EEDBB0] text-[#7C5511] text-sm font-bold flex items-center justify-center gap-2 transition active:scale-[0.99] cursor-pointer shadow-xs"
            >
              <BookOpen className="w-4 h-4 shrink-0" />
              <span>📘 কীভাবে ফ্রি API কী বানাবেন? (গাইডবুক)</span>
            </button>

            {/* API Key Input with Show/Hide + 1-Tap Paste */}
            <div className="space-y-2">
              <label htmlFor="gemini-api-key-input" className="block text-xs font-bold text-[#1A2624]">
                আপনার Gemini API Key
              </label>
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1">
                  <input
                    ref={inputRef}
                    id="gemini-api-key-input"
                    type={showKey ? 'text' : 'password'}
                    value={val}
                    onChange={(e) => {
                      setVal(e.target.value);
                      setTestResult(null);
                    }}
                    placeholder="AIza..."
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full pl-3.5 pr-10 py-2.5 rounded-xl border border-[#D8D1C2] bg-[#FBF9F4] text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#0D5B4B]/30 focus:border-[#0D5B4B]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((s) => !s)}
                    aria-label={showKey ? 'লুকান' : 'দেখান'}
                    title={showKey ? 'লুকান' : 'দেখান'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-lg text-[#4F635E] hover:bg-[#EFEAE0] cursor-pointer"
                  >
                    {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={handlePaste}
                  className="px-3 py-2.5 rounded-xl bg-[#F4F0E5] hover:bg-[#EAE3D2] border border-[#D8D1C2] text-[#0D5B4B] text-xs font-bold flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  পেস্ট
                </button>
              </div>
              {pasteNotice && <p className="text-[11px] font-semibold text-[#0D5B4B]">{pasteNotice}</p>}

              <button
                type="button"
                onClick={handleTest}
                disabled={testing || !val.trim()}
                className="w-full py-2.5 rounded-xl border border-[#0D5B4B]/35 text-[#0D5B4B] bg-[#E3F5EE]/60 hover:bg-[#E3F5EE] text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {testing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> কানেকশন চেক করা হচ্ছে...
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" /> ✦ টেস্ট করুন
                  </>
                )}
              </button>
            </div>

            {testResult?.ok && (
              <div className="flex items-start gap-2 text-xs bg-[#E3F5EE] border border-[#B5DFD2] text-[#0D5B4B] px-3.5 py-2.5 rounded-xl font-semibold">
                <Check className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  সফলভাবে কানেক্ট হয়েছে! সক্রিয় মডেল: <code className="font-mono">{testResult.model}</code>
                </span>
              </div>
            )}

            {testResult && !testResult.ok && (
              <div className="flex items-start gap-2 text-xs bg-[#FDECEC] border border-[#F5C2C2] text-[#9E2A2B] px-3.5 py-2.5 rounded-xl">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{testResult.error}</span>
              </div>
            )}

            {/* Privacy Note */}
            <div className="flex items-start gap-2 text-[11px] text-[#4F635E] bg-[#FAF9F4] rounded-xl px-3 py-2 border border-[#EFEAE0]">
              <ShieldCheck className="w-4 h-4 text-[#0D5B4B] shrink-0 mt-0.5" />
              <span>আপনার কী শুধু আপনার ব্রাউজারেই থাকবে—অন্য কেউ দেখতে পারবে না।</span>
            </div>

            {/* Speed Mode + Voice Quality + Voice Selector + Audio Cache */}
            <div className="space-y-3 rounded-2xl p-3.5 bg-[#FAF9F4] border border-[#E6E0D3]">
              {/* Speed Mode */}
              {typeof onChangeSpeedMode === 'function' && (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[#1A2624]">
                    <Zap className="w-3.5 h-3.5 text-[#C58B2A]" />
                    উত্তরের গতি (Speed Mode)
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => onChangeSpeedMode('smart')}
                      className={`py-2 px-2.5 rounded-xl text-[11px] font-bold border transition cursor-pointer ${
                        speedMode === 'smart'
                          ? 'bg-[#0D5B4B] text-white border-[#0D5B4B]'
                          : 'bg-white text-[#4F635E] border-[#D8D1C2]'
                      }`}
                    >
                      Smart / Accurate (3.8-flash)
                    </button>
                    <button
                      type="button"
                      onClick={() => onChangeSpeedMode('fast')}
                      className={`py-2 px-2.5 rounded-xl text-[11px] font-bold border transition cursor-pointer ${
                        speedMode === 'fast'
                          ? 'bg-[#0D5B4B] text-white border-[#0D5B4B]'
                          : 'bg-white text-[#4F635E] border-[#D8D1C2]'
                      }`}
                    >
                      Ultra-Fast (3.5-lite)
                    </button>
                  </div>
                  <p className="text-[10px] text-[#4F635E]">
                    মিশ্র বাংলা+আরবি ভয়েসের জন্য <span className="font-semibold">3.8-flash</span> স্বয়ংক্রিয়ভাবে অগ্রাধিকার পায়।
                  </p>
                </div>
              )}

              {/* TTS Voice Quality */}
              {typeof onChangeTtsModel === 'function' && (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[#1A2624]">
                    <Volume2 className="w-3.5 h-3.5 text-[#0D5B4B]" />
                    ভয়েস কোয়ালিটি
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => onChangeTtsModel(DEFAULT_STUDIO_TTS_MODEL)}
                      className={`py-2 px-2.5 rounded-xl text-[11px] font-bold border transition cursor-pointer ${
                        ttsModel === DEFAULT_STUDIO_TTS_MODEL
                          ? 'bg-[#0D5B4B] text-white border-[#0D5B4B]'
                          : 'bg-white text-[#4F635E] border-[#D8D1C2]'
                      }`}
                    >
                      স্টুডিও কণ্ঠ (সুন্দর)
                    </button>
                    <button
                      type="button"
                      onClick={() => onChangeTtsModel(DEFAULT_FAST_TTS_MODEL)}
                      className={`py-2 px-2.5 rounded-xl text-[11px] font-bold border transition cursor-pointer ${
                        ttsModel === DEFAULT_FAST_TTS_MODEL
                          ? 'bg-[#0D5B4B] text-white border-[#0D5B4B]'
                          : 'bg-white text-[#4F635E] border-[#D8D1C2]'
                      }`}
                    >
                      দ্রুত কণ্ঠ (ফাস্ট)
                    </button>
                  </div>
                </div>
              )}

              {/* Voice Selector + 1-Tap Sample */}
              {typeof onChangeVoiceName === 'function' && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="voice-selector" className="text-xs font-bold text-[#1A2624]">
                      শিক্ষকের কণ্ঠ
                    </label>
                    <button
                      type="button"
                      onClick={handlePlaySample}
                      disabled={playingSample}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FDF7E9] hover:bg-[#F7EBCC] border border-[#EEDBB0] text-[#7C5511] text-[11px] font-bold cursor-pointer disabled:opacity-60"
                    >
                      <Volume2 className="w-3 h-3" />
                      {playingSample ? 'চলছে...' : 'নমুনা শুনুন'}
                    </button>
                  </div>
                  <select
                    id="voice-selector"
                    value={voiceName}
                    onChange={(e) => onChangeVoiceName(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-[#D8D1C2] bg-white text-xs font-semibold text-[#1A2624] focus:outline-none focus:ring-2 focus:ring-[#0D5B4B]/25"
                  >
                    {GEMINI_TUTOR_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label} — {v.desc}{v.liveSupported ? ' (লাইভ ✓)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Persistent IndexedDB Audio Cache */}
              <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-[#EAE3D2]">
                <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[#4F635E]">
                  <Database className="w-3.5 h-3.5 text-[#0D5B4B]" />
                  অডিও ক্যাশ: {toBn(cacheStats.count || 0)}টি ক্লিপ
                  {cacheStats.bytes > 0
                    ? ` (${(cacheStats.bytes / (1024 * 1024)).toFixed(1)} MB)`
                    : ''}
                </span>
                <button
                  type="button"
                  onClick={handleClearCache}
                  disabled={clearingCache || !cacheStats.count}
                  className="px-2.5 py-1 rounded-lg bg-white border border-[#D8D1C2] text-[11px] font-bold text-[#9E2A2B] hover:bg-[#FDECEC] disabled:opacity-45 cursor-pointer"
                >
                  {clearingCache ? 'মুছছে...' : 'অডিও ক্যাশ মুছুন'}
                </button>
              </div>
            </div>

            {/* Optional Latency HUD Toggle */}
            {typeof onToggleLatencyHud === 'function' && (
              <label className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#FAF9F4] border border-[#EFEAE0] cursor-pointer">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-[#1A2624]">
                  <Gauge className="w-3.5 h-3.5 text-[#0D5B4B]" />
                  ল্যাটেন্সি HUD দেখান (ডেভ/স্পিড মাপুন)
                </span>
                <input
                  type="checkbox"
                  checked={Boolean(showLatencyHud)}
                  onChange={(e) => onToggleLatencyHud(e.target.checked)}
                  className="accent-[#0D5B4B] w-4 h-4 cursor-pointer"
                />
              </label>
            )}

            {/* Footer Actions */}
            <div className="flex items-center justify-between gap-2 pt-1">
              {geminiKey ? (
                <button
                  type="button"
                  onClick={() => {
                    setVal('');
                    onSave('');
                    onClose();
                  }}
                  className="px-3 py-2.5 rounded-xl text-[#9E2A2B] bg-[#FDECEC] border border-[#F5C2C2] text-xs font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> মুছে ফেলুন
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onClose}
                  className="text-xs font-semibold text-[#4F635E] hover:text-[#0D5B4B] underline underline-offset-2 cursor-pointer"
                >
                  আপাতত অফলাইনে পড়ি
                </button>
              )}

              <div className="flex gap-2">
                {geminiKey && (
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-3.5 py-2.5 rounded-xl border border-[#D8D1C2] text-xs font-semibold text-[#1A2624] cursor-pointer"
                  >
                    বন্ধ
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={testing}
                  className="px-5 py-2.5 rounded-xl bg-[#0D5B4B] hover:bg-[#094438] text-white text-sm font-bold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {saved ? <Check className="w-4 h-4" /> : null}
                  {saved ? 'সেভ হয়েছে' : 'সেভ ও চালু করুন'}
                </button>
              </div>
            </div>
          </>
        ) : (
          /* View 2: In-App 4-Step Bangla Guidebook */
          <>
            <div className="flex items-center justify-between gap-2 pb-1 border-b border-[#EFEAE0]">
              <button
                type="button"
                onClick={() => setView('setup')}
                className="inline-flex items-center gap-1 text-xs font-bold text-[#0D5B4B] hover:bg-[#E3F5EE] px-2.5 py-1.5 rounded-xl cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                ← ফিরে যান
              </button>
              <span className="px-2.5 py-1 rounded-full bg-[#FDF7E9] border border-[#EEDBB0] text-[#7C5511] text-[11px] font-bold">
                গাইডবুক (২ মিনিট)
              </span>
            </div>

            <a
              href="https://aistudio.google.com/apikey"
              target="_blank"
              rel="noopener noreferrer"
              className="w-full py-3 px-4 rounded-2xl bg-[#0D5B4B] hover:bg-[#094438] text-white text-sm font-bold flex items-center justify-center gap-2 shadow-sm transition cursor-pointer"
            >
              Google AI Studio-তে যান <ExternalLink className="w-4 h-4" />
            </a>

            <div className="space-y-2.5">
              {[
                {
                  n: '১',
                  text: 'Google অ্যাকাউন্ট দিয়ে লগইন করুন।',
                },
                {
                  n: '২',
                  text: '"Create API key" বাটনে ট্যাপ করুন (ডিফল্ট প্রজেক্ট বেছে নিন)।',
                },
                {
                  n: '৩',
                  text: 'তৈরি হওয়া AIza... কোডটি Copy করুন (নতুন কী সক্রিয় হতে ৩০–৬০ সেকেন্ড লাগতে পারে)।',
                },
                {
                  n: '৪',
                  text: 'এই অ্যাপে ফিরে এসে Paste করে টেস্ট করুন (সতর্কতা: কী-টি কাউকে শেয়ার করবেন না)।',
                },
              ].map((item) => (
                <div
                  key={item.n}
                  className="flex items-start gap-3 p-3 rounded-2xl bg-[#FAF9F4] border border-[#E6E0D3]"
                >
                  <span className="w-7 h-7 rounded-full bg-[#0D5B4B] text-white text-xs font-bold flex items-center justify-center shrink-0">
                    {item.n}
                  </span>
                  <p className="text-xs sm:text-sm text-[#1A2624] leading-relaxed font-medium">{item.text}</p>
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setView('setup')}
              className="w-full py-3 px-4 rounded-2xl bg-[#E0B85D] hover:bg-[#C58B2A] hover:text-white text-[#1A2624] text-sm font-bold flex items-center justify-center gap-2 transition cursor-pointer"
            >
              কপি করেছি — এবার কী বসাব <ArrowRight className="w-4 h-4" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
