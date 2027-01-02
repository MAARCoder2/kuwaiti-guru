import React from 'react';
import { Award, AlertTriangle, Sparkles, RotateCcw, BookOpen, X } from 'lucide-react';
import { IELTS_DISCLAIMER_BN } from '../lib/ieltsScoring';

const CRITERIA = [
  { key: 'fluencyCoherence', label: 'Fluency & Coherence', labelBn: 'সাবলীলতা ও ধারাবাহিকতা' },
  { key: 'lexicalResource', label: 'Lexical Resource', labelBn: 'শব্দভাণ্ডার ও প্যারাফ্রেজ' },
  { key: 'grammaticalRange', label: 'Grammatical Range', labelBn: 'ব্যাকরণ ও বাক্যবৈচিত্র্য' },
  { key: 'pronunciation', label: 'Pronunciation', labelBn: 'উচ্চারণ ও স্পষ্টতা' },
];

export default function IeltsBandReport({
  report,
  onNewMock,
  onPracticeWeak,
  onClose,
}) {
  if (!report) return null;

  return (
    <div className="fixed inset-0 z-50 bg-[#1A2624]/55 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5">
      <div className="bg-[#FAF9F4] w-full max-w-xl rounded-3xl border border-[#E6E0D3] shadow-2xl max-h-[92vh] overflow-y-auto p-5 sm:p-6 space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#E3F5EE] border border-[#B5DFD2] text-[#0D5B4B] text-[11px] font-bold mb-1">
              <Award className="w-3.5 h-3.5" /> {report.mockType === 'full_mock' ? 'Full Mock Report' : 'Taster Mock Report'}
            </span>
            <h2 className="text-xl font-bold text-[#1A2624]">আপনার প্র্যাকটিস ব্যান্ড রিপোর্ট</h2>
            <p className="text-xs text-[#4F635E]" dir="ltr">
              Accent: {report.accent} · Target: Band {Number(report.targetBand || 7).toFixed(1)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-full bg-[#EFEAE0] text-[#1A2624] flex items-center justify-center cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Deterministic Overall Band Score */}
        <div className="bg-[#0D5B4B] text-white rounded-3xl p-5 flex items-center justify-between gap-4">
          <div>
            <p className="text-xs text-white/80 font-semibold">Overall Practice Band</p>
            <p className="text-4xl font-extrabold tracking-tight mt-0.5">{report.overallBand}</p>
            {report.topStrengthBn && (
              <p className="text-xs text-[#E3F5EE] mt-2 leading-relaxed flex items-start gap-1.5">
                <Sparkles className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#E0B85D]" />
                {report.topStrengthBn}
              </p>
            )}
          </div>
          <div className="w-20 h-20 rounded-2xl bg-white/10 border border-white/20 flex flex-col items-center justify-center shrink-0">
            <span className="text-[10px] text-white/75">স্কেল</span>
            <span className="text-lg font-bold">1–9</span>
          </div>
        </div>

        {/* Anti-Template Warning */}
        {report.templateWarning && (
          <div className="bg-[#FDF7E9] border border-[#EEDBB0] rounded-2xl p-3.5 flex items-start gap-2.5 text-xs text-[#7C5511]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#C58B2A]" />
            <div>
              <strong className="block mb-0.5">মুখস্থ টেমপ্লেট সতর্কতা</strong>
              <p className="leading-relaxed">{report.templateWarning}</p>
            </div>
          </div>
        )}

        {/* 4 Criteria Breakdown */}
        <div className="space-y-3">
          {CRITERIA.map(({ key, label, labelBn }) => {
            const c = report[key] || { band: 0, evidence: '', fixBn: '', fixEn: '' };
            const pct = Math.max(8, Math.min(100, Math.round((Number(c.band) / 9) * 100)));
            return (
              <div key={key} className="bg-white rounded-2xl p-4 border border-[#E6E0D3] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-[#1A2624]" dir="ltr">{label}</h3>
                    <p className="text-[11px] text-[#4F635E]">{labelBn}</p>
                  </div>
                  <span className="px-2.5 py-1 rounded-xl bg-[#E3F5EE] text-[#0D5B4B] text-sm font-extrabold">
                    {c.band}
                  </span>
                </div>
                <div className="h-2 bg-[#EFEAE0] rounded-full overflow-hidden">
                  <div className="h-full bg-[#0D5B4B] rounded-full transition-all" style={{ width: `${pct}%` }} />
                </div>
                {c.evidence && (
                  <p className="text-xs text-[#4F635E] italic bg-[#FBF9F4] rounded-lg px-2.5 py-1.5" dir="ltr">
                    “{c.evidence}”
                  </p>
                )}
                {c.fixBn && <p className="text-xs text-[#1A2624] leading-relaxed">💡 {c.fixBn}</p>}
                {c.fixEn && (
                  <p className="text-xs font-semibold text-[#0D5B4B] bg-[#F4FBF8] border border-[#B5DFD2] rounded-lg px-2.5 py-1.5" dir="ltr">
                    Upgrade: {c.fixEn}
                  </p>
                )}
              </div>
            );
          })}
        </div>

        {/* Next Week Focus */}
        {report.nextWeekFocusBn && (
          <div className="bg-[#FDF7E9] border border-[#EEDBB0] rounded-2xl p-3.5 text-xs text-[#7C5511]">
            <strong className="block mb-0.5">আগামী সপ্তাহের ফোকাস:</strong>
            <p className="leading-relaxed">{report.nextWeekFocusBn}</p>
          </div>
        )}

        {/* Required Practice Estimate Disclaimer */}
        <p className="text-[11px] text-[#7C5511] bg-[#FDF7E9] border border-[#EEDBB0] rounded-xl px-3 py-2 text-center font-semibold">
          {report.disclaimer || IELTS_DISCLAIMER_BN}
        </p>

        {/* Actions */}
        <div className="grid sm:grid-cols-3 gap-2">
          <button
            type="button"
            onClick={onNewMock}
            className="py-2.5 px-3 rounded-xl bg-[#0D5B4B] hover:bg-[#094438] text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" /> নতুন মক দিন
          </button>
          <button
            type="button"
            onClick={onPracticeWeak}
            className="py-2.5 px-3 rounded-xl bg-[#E3F5EE] text-[#0D5B4B] text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <BookOpen className="w-3.5 h-3.5" /> দুর্বল স্কিল প্র্যাকটিস
          </button>
          <button
            type="button"
            onClick={onClose}
            className="py-2.5 px-3 rounded-xl bg-[#F4F0E5] text-[#1A2624] text-xs font-bold cursor-pointer"
          >
            বন্ধ করুন
          </button>
        </div>
      </div>
    </div>
  );
}
