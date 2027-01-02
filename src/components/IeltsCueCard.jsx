import React, { useState, useEffect } from 'react';
import { Clock, Mic, SkipForward, CheckCircle2 } from 'lucide-react';

export default function IeltsCueCard({
  topic = 'Describe a memorable journey you have taken.',
  bullets = [
    'where you went and when',
    'who travelled with you',
    'what made the journey memorable',
    'and explain how you felt about it afterwards',
  ],
  onStartSpeaking,
  onFinishSpeaking,
  onClose,
}) {
  const [phase, setPhase] = useState('prep'); // prep (60s) | speak (120s)
  const [secondsLeft, setSecondsLeft] = useState(60);
  const [notes, setNotes] = useState('');

  useEffect(() => {
    setPhase('prep');
    setSecondsLeft(60);
    setNotes('');
  }, [topic]);

  useEffect(() => {
    const id = setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          if (phase === 'prep') {
            setPhase('speak');
            onStartSpeaking?.();
            return 120;
          }
          clearInterval(id);
          onFinishSpeaking?.();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [phase]);

  const mins = Math.floor(secondsLeft / 60);
  const secs = String(secondsLeft % 60).padStart(2, '0');
  const isUrgent = phase === 'speak' && secondsLeft <= 15;

  return (
    <div className="bg-white rounded-3xl border border-[#E6E0D3] shadow-sm p-5 space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#E3F5EE] border border-[#B5DFD2] text-[#0D5B4B] text-[11px] font-bold">
          Part 2 · Cue Card
        </span>
        <span
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border transition ${
            isUrgent
              ? 'bg-[#FDF7E9] border-[#E0B85D] text-[#7C5511] animate-pulse'
              : phase === 'speak'
              ? 'bg-[#E3F5EE] border-[#B5DFD2] text-[#0D5B4B]'
              : 'bg-[#F4F0E5] border-[#D8D1C2] text-[#1A2624]'
          }`}
        >
          <Clock className="w-3.5 h-3.5" />
          {phase === 'prep' ? 'প্রস্তুতি' : 'কথা বলুন'}: {mins}:{secs}
        </span>
      </div>

      <div className="bg-[#FAF9F4] rounded-2xl p-4 border border-[#E6E0D3] space-y-2.5" dir="ltr">
        <h3 className="text-base font-bold text-[#1A2624] leading-snug">{topic}</h3>
        <p className="text-xs font-semibold text-[#4F635E]">You should say:</p>
        <ul className="list-disc pl-5 space-y-1 text-sm text-[#1A2624]">
          {bullets.map((b, i) => (
            <li key={i}>{b}</li>
          ))}
        </ul>
      </div>

      {/* Client-only scratchpad notes (never persisted to Firestore!) */}
      <div className="space-y-1">
        <label className="text-[11px] font-bold text-[#4F635E] block">
          রাফ নোট (PPF / কী-ওয়ার্ড লিখুন — শুধু এই স্ক্রিনে থাকবে):
        </label>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={3}
          placeholder="Past: ... / Present: ... / Future: ... / Feelings: ..."
          dir="ltr"
          className="w-full rounded-xl border border-[#D8D1C2] bg-[#FBF9F4] px-3 py-2 text-sm text-[#1A2624] focus:outline-none focus:ring-2 focus:ring-[#0D5B4B]/25 focus:border-[#0D5B4B]"
        />
      </div>

      <div className="flex gap-2">
        {phase === 'prep' ? (
          <button
            type="button"
            onClick={() => {
              setPhase('speak');
              setSecondsLeft(120);
              onStartSpeaking?.();
            }}
            className="flex-1 py-2.5 rounded-xl bg-[#0D5B4B] hover:bg-[#094438] text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Mic className="w-4 h-4" /> এখনই বলব (Skip Prep)
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onFinishSpeaking?.()}
            className="flex-1 py-2.5 rounded-xl bg-[#0D5B4B] hover:bg-[#094438] text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <CheckCircle2 className="w-4 h-4" /> বলা শেষ · Part 3-এ যান
          </button>
        )}
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2.5 rounded-xl bg-[#F4F0E5] text-[#4F635E] text-xs font-bold flex items-center gap-1 cursor-pointer"
          >
            <SkipForward className="w-3.5 h-3.5" /> বন্ধ
          </button>
        )}
      </div>
    </div>
  );
}
