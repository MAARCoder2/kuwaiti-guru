import React, { useState, useEffect, useRef } from 'react';
import { X, Mic, Sparkles, KeyRound, Volume2, Award, BookOpen, AudioLines, CheckCircle2 } from 'lucide-react';
import { IELTS_ACCENTS } from '../languagePacks/bn_en_ielts';
import { releaseAllMicrophoneResources, getMicStream } from '../lib/voice';

const MODES = [
  {
    id: 'taster',
    title: 'Taster Mock Test',
    subtitleBn: '৩–৪ টার্নের সংক্ষিপ্ত বাস্তব মক (Part 1 + Mini Part 2/3) + Band Report',
    badge: '৩০টি ফ্রি টার্নে চালু',
    badgeStyle: 'bg-[#E3F5EE] text-[#0D5B4B] border-[#B5DFD2]',
    icon: Sparkles,
  },
  {
    id: 'full_mock',
    title: 'Full Speaking Mock',
    subtitleBn: '১১–১৪ মিনিটের পূর্ণাঙ্গ মক টেস্ট (Part 1, Part 2 Cue Card, Part 3)',
    badge: 'BYO API Key',
    badgeStyle: 'bg-[#FDF7E9] text-[#7C5511] border-[#EEDBB0]',
    icon: KeyRound,
  },
  {
    id: 'pronunciation',
    title: 'Pronunciation Trainer',
    subtitleBn: 'আসল অডিও শুনে th, v/w, f/p ও Word Stress-এ বাংলা টিপস',
    badge: 'ক্লাস / ফ্রি',
    badgeStyle: 'bg-[#E3F5EE] text-[#0D5B4B] border-[#B5DFD2]',
    icon: AudioLines,
  },
  {
    id: 'voice_lesson',
    title: 'Guided Coach Practice',
    subtitleBn: 'বাংলা + ইংরেজি কোচের সাথে Thinking Frameworks অনুশীলন',
    badge: 'ক্লাস / ফ্রি',
    badgeStyle: 'bg-[#E3F5EE] text-[#0D5B4B] border-[#B5DFD2]',
    icon: BookOpen,
  },
];

export default function IeltsMockSetupSheet({
  isOpen,
  onClose,
  hasByoKey = false,
  accent = 'british',
  onChangeAccent,
  talkMode = 'hold',
  onChangeTalkMode,
  onStart,
  onRequireKey,
}) {
  const [selectedMode, setSelectedMode] = useState('taster');
  const [micState, setMicState] = useState('idle'); // idle | checking | ok | error
  const [micLevel, setMicLevel] = useState(0);
  const [micMsg, setMicMsg] = useState('');
  const checkTimerRef = useRef(null);
  const rafRef = useRef(null);
  const ctxRef = useRef(null);
  const activeStreamRef = useRef(null);

  const stopMicCheck = () => {
    if (checkTimerRef.current) {
      clearTimeout(checkTimerRef.current);
      checkTimerRef.current = null;
    }
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (ctxRef.current) {
      try { ctxRef.current.close(); } catch {}
      ctxRef.current = null;
    }
    if (activeStreamRef.current) {
      try {
        activeStreamRef.current.getTracks().forEach((t) => t.stop());
      } catch {}
      activeStreamRef.current = null;
    }
    releaseAllMicrophoneResources();
  };

  useEffect(() => {
    if (!isOpen) {
      stopMicCheck();
      setMicState('idle');
      setMicLevel(0);
      setMicMsg('');
    }
    return () => stopMicCheck();
  }, [isOpen]);

  if (!isOpen) return null;

  const handleMicCheck = async () => {
    if (micState === 'checking') {
      stopMicCheck();
      setMicState('idle');
      setMicLevel(0);
      return;
    }
    setMicState('checking');
    setMicMsg('কিছু একটা বলুন (৩ সেকেন্ড চেক)...');
    setMicLevel(0);
    try {
      const stream = await getMicStream();
      activeStreamRef.current = stream;
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = new AC();
      ctxRef.current = ctx;
      if (ctx.state === 'suspended') await ctx.resume();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const buf = new Uint8Array(analyser.frequencyBinCount);
      let peak = 0;

      const tick = () => {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i += 1) {
          const v = (buf[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / buf.length);
        const pct = Math.min(100, Math.round(rms * 360));
        if (pct > peak) peak = pct;
        setMicLevel(pct);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);

      checkTimerRef.current = setTimeout(() => {
        stopMicCheck();
        setMicLevel(0);
        if (peak >= 10) {
          setMicState('ok');
          setMicMsg('মাইক্রোফোন দারুণ কাজ করছে! ✓');
        } else {
          setMicState('error');
          setMicMsg('শব্দ খুব কম শোনা গেছে — মাইকের কাছাকাছি এসে আবার চেক করুন।');
        }
      }, 3000);
    } catch {
      stopMicCheck();
      setMicState('error');
      setMicMsg('মাইক্রোফোন অনুমতি পাওয়া যায়নি। ব্রাউজার সেটিংস থেকে Allow করুন।');
    }
  };

  const handleLaunch = () => {
    stopMicCheck();
    if (selectedMode === 'full_mock' && !hasByoKey) {
      onRequireKey?.();
      return;
    }
    onStart?.({ mode: selectedMode, accent, talkMode });
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#1A2624]/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-[#FAF9F4] w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl border border-[#E6E0D3] shadow-xl max-h-[92vh] overflow-y-auto p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#E3F5EE] border border-[#B5DFD2] text-[#0D5B4B] text-[11px] font-bold mb-1">
              <Award className="w-3.5 h-3.5" /> IELTS Speaking Studio
            </span>
            <h2 className="text-lg font-bold text-[#1A2624]">প্র্যাকটিস বা মক টেস্ট সেটআপ</h2>
            <p className="text-xs text-[#4F635E]">আপনার পছন্দের মোড, অ্যাকসেন্ট ও কথা বলার ধরন বেছে নিন</p>
          </div>
          <button
            type="button"
            onClick={() => { stopMicCheck(); onClose?.(); }}
            className="w-9 h-9 rounded-full bg-[#EFEAE0] text-[#1A2624] flex items-center justify-center cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Picker */}
        <div className="space-y-2">
          <p className="text-xs font-bold text-[#1A2624]">১. মোড নির্বাচন করুন</p>
          <div className="grid gap-2">
            {MODES.map((m) => {
              const Icon = m.icon;
              const active = selectedMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setSelectedMode(m.id)}
                  className={`p-3 rounded-2xl border text-left transition flex items-start gap-3 cursor-pointer ${
                    active
                      ? 'bg-white border-[#0D5B4B] ring-1 ring-[#0D5B4B] shadow-sm'
                      : 'bg-white/80 border-[#E6E0D3] hover:border-[#0D5B4B]/50'
                  }`}
                >
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                      active ? 'bg-[#0D5B4B] text-white' : 'bg-[#F4F0E5] text-[#0D5B4B]'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="font-bold text-sm text-[#1A2624]" dir="ltr">{m.title}</span>
                      <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${m.badgeStyle}`}>
                        {m.id === 'full_mock' && hasByoKey ? 'সক্রিয় ✓' : m.badge}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#4F635E] mt-0.5">{m.subtitleBn}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Accent Picker */}
        <div className="space-y-1.5">
          <p className="text-xs font-bold text-[#1A2624]">২. এক্সামিনার অ্যাকসেন্ট</p>
          <div className="grid grid-cols-3 gap-2">
            {IELTS_ACCENTS.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => onChangeAccent?.(a.id)}
                className={`py-2 px-2 rounded-xl border text-xs font-bold transition cursor-pointer ${
                  accent === a.id
                    ? 'bg-[#0D5B4B] text-white border-[#0D5B4B]'
                    : 'bg-white border-[#D8D1C2] text-[#1A2624] hover:border-[#0D5B4B]'
                }`}
              >
                <span dir="ltr">{a.label}</span>
                <span className={`block text-[10px] font-normal ${accent === a.id ? 'text-white/80' : 'text-[#4F635E]'}`}>
                  {a.labelBn}
                </span>
              </button>
            ))}
          </div>
        </div>

        {/* Talk Mode Toggle */}
        <div className="space-y-1.5">
          <p className="text-xs font-bold text-[#1A2624]">৩. কথা বলার ধরন</p>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onChangeTalkMode?.('hold')}
              className={`py-2.5 px-3 rounded-xl border text-xs font-bold transition cursor-pointer ${
                talkMode !== 'hands_free'
                  ? 'bg-[#0D5B4B] text-white border-[#0D5B4B]'
                  : 'bg-white border-[#D8D1C2] text-[#1A2624]'
              }`}
            >
              Tap / Hold (ডিফল্ট)
              <span className={`block text-[10px] font-normal ${talkMode !== 'hands_free' ? 'text-white/80' : 'text-[#4F635E]'}`}>
                নিজের গতিতে নিরাপদ
              </span>
            </button>
            <button
              type="button"
              onClick={() => onChangeTalkMode?.('hands_free')}
              className={`py-2.5 px-3 rounded-xl border text-xs font-bold transition cursor-pointer ${
                talkMode === 'hands_free'
                  ? 'bg-[#0D5B4B] text-white border-[#0D5B4B]'
                  : 'bg-white border-[#D8D1C2] text-[#1A2624]'
              }`}
            >
              Hands-Free (Auto)
              <span className={`block text-[10px] font-normal ${talkMode === 'hands_free' ? 'text-white/80' : 'text-[#4F635E]'}`}>
                ২.২s চুপ থাকলে অটো-নেক্সট
              </span>
            </button>
          </div>
        </div>

        {/* 1-tap Mic Check */}
        <div className="bg-white rounded-2xl p-3.5 border border-[#E6E0D3] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-[#1A2624]">
              <Volume2 className="w-4 h-4 text-[#0D5B4B]" />
              মাইক্রোফোন চেক (ঐচ্ছিক)
            </div>
            <button
              type="button"
              onClick={handleMicCheck}
              className="px-3 py-1.5 rounded-xl bg-[#F4F0E5] hover:bg-[#EFEAE0] text-[#0D5B4B] text-xs font-bold flex items-center gap-1 cursor-pointer"
            >
              <Mic className="w-3.5 h-3.5" />
              {micState === 'checking' ? 'বন্ধ করুন' : 'মাইক চেক করুন'}
            </button>
          </div>
          {micState === 'checking' && (
            <div className="h-2 bg-[#EFEAE0] rounded-full overflow-hidden">
              <div
                className="h-full bg-[#2ED8A7] rounded-full transition-all duration-75"
                style={{ width: `${Math.max(4, micLevel)}%` }}
              />
            </div>
          )}
          {micMsg && (
            <p
              className={`text-[11px] font-semibold flex items-center gap-1 ${
                micState === 'ok'
                  ? 'text-[#0D5B4B]'
                  : micState === 'error'
                  ? 'text-[#9E2A2B]'
                  : 'text-[#4F635E]'
              }`}
            >
              {micState === 'ok' && <CheckCircle2 className="w-3.5 h-3.5" />}
              {micMsg}
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={handleLaunch}
          className="w-full py-3.5 rounded-2xl bg-[#0D5B4B] hover:bg-[#094438] text-white font-bold text-sm shadow-sm cursor-pointer transition"
        >
          {selectedMode === 'full_mock' && !hasByoKey
            ? 'Full Mock-এর জন্য ফ্রি Gemini Key যোগ করুন'
            : 'এখনই শুরু করুন'}
        </button>
      </div>
    </div>
  );
}
