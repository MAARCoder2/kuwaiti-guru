import React from 'react';
import { AlertCircle } from 'lucide-react';
import { KuwaitiGuruAgentOrb } from './KuwaitiGuruAgentOrb';

const STATUS_LABELS = {
  idle: 'কথা বলতে আইকনে ট্যাপ করুন',
  listening: 'শুনছি... কথা শেষ হলে অটো উত্তর দেব',
  thinking: 'উত্তর তৈরি করছি...',
  speaking: 'উস্তাদ কুয়েতি উত্তর দিচ্ছেন...',
};

export function AgentModeOverlay({
  isOpen,
  state = 'idle',
  language = 'bn',
  onLanguageChange,
  arabicSubtitle = '',
  banglaSubtitle = '',
  liveTranscript = '',
  errorMessage = '',
  audioLevel,
  onOrbTap,
  onClose,
}) {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-between bg-[#FAF9F4]/95 backdrop-blur-md p-6"
      role="dialog"
      aria-modal="true"
      aria-label="উস্তাদ কুয়েতি এজেন্ট মোড"
    >
      {/* Top Bar */}
      <div className="w-full max-w-md flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold bg-[#0D5B4B]/10 text-[#0D5B4B]">
            উস্তাদ কুয়েতি • এজেন্ট মোড
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="এজেন্ট মোড বন্ধ করুন"
          className="w-10 h-10 rounded-full bg-[#F4F0E5] hover:bg-[#EAE3D2] text-[#0D5B4B] flex items-center justify-center text-lg font-bold transition cursor-pointer"
        >
          ✕
        </button>
      </div>

      {/* Center Animated Orb + Live Subtitles */}
      <div className="flex flex-col items-center text-center my-auto px-4 max-w-md w-full">
        <KuwaitiGuruAgentOrb
          state={state}
          audioLevel={audioLevel}
          onClick={onOrbTap}
        />

        <p className="mt-2 text-xs font-semibold tracking-wide text-[#0D5B4B]/80">
          {STATUS_LABELS[state] || STATUS_LABELS.idle}
        </p>

        {/* Live User Transcript while listening/thinking */}
        {(state === 'listening' || state === 'thinking') && liveTranscript && (
          <div className="mt-3 w-full rounded-2xl bg-[#0D5B4B]/8 border border-[#0D5B4B]/15 px-4 py-2.5 text-sm font-semibold text-[#0D5B4B]">
            “{liveTranscript}”
          </div>
        )}

        {/* Mic / API Error Notice */}
        {errorMessage && (
          <div className="mt-3 w-full rounded-2xl bg-[#FDECEC] border border-[#F5C2C2] px-4 py-2.5 text-xs text-[#9E2A2B] flex items-center justify-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Live Arabic + Bangla Subtitle Card */}
        {(arabicSubtitle || banglaSubtitle) && state !== 'listening' && (
          <div className="mt-5 w-full rounded-2xl bg-white/90 border border-[#EAE4D6] px-5 py-4 shadow-sm max-h-[34vh] overflow-y-auto">
            {arabicSubtitle && (
              <p className="font-arabic text-2xl font-bold text-[#0D5B4B] leading-relaxed" dir="rtl">
                {arabicSubtitle}
              </p>
            )}
            {banglaSubtitle && (
              <p className="mt-1.5 text-sm text-[#364943] leading-relaxed whitespace-pre-line">
                {banglaSubtitle}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Bottom Controls: Language Toggle */}
      <div className="w-full max-w-md flex items-center justify-center pb-2">
        <div className="inline-flex bg-[#F4F0E5] p-1 rounded-full border border-[#E5DEC9]">
          <button
            type="button"
            onClick={() => onLanguageChange('ar')}
            className={`px-5 py-1.5 rounded-full text-xs font-semibold transition cursor-pointer ${
              language === 'ar' ? 'bg-[#0D5B4B] text-white shadow-sm' : 'text-[#4D635D]'
            }`}
          >
            আরবি
          </button>
          <button
            type="button"
            onClick={() => onLanguageChange('bn')}
            className={`px-5 py-1.5 rounded-full text-xs font-semibold transition cursor-pointer ${
              language === 'bn' ? 'bg-[#0D5B4B] text-white shadow-sm' : 'text-[#4D635D]'
            }`}
          >
            বাংলা
          </button>
        </div>
      </div>
    </div>
  );
}
