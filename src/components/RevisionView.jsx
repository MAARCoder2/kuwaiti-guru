import React, { useState } from 'react';
import { Volume2, CheckCircle2, RotateCcw, Sparkles, Eye, EyeOff } from 'lucide-react';
import { getAllPhrases } from '../data/curriculum';
import { speakText } from '../lib/voice';
import { upsertPhraseProgress } from '../lib/store';

export default function RevisionView({ user, progressMap, onOpenDay }) {
  const [revealMap, setRevealMap] = useState({});
  const allPhrases = getAllPhrases();

  const weakPhrases = allPhrases.filter((p) => {
    const st = progressMap[p.id]?.status;
    return st === 'weak' || st === 'learning';
  });

  const handleMark = async (phrase, status) => {
    if (!user?.uid) return;
    await upsertPhraseProgress(user.uid, {
      phraseId: phrase.id,
      dayNumber: phrase.dayNumber,
      status,
      score: status === 'mastered' ? 92 : 35,
      mistakeNote: status === 'weak' ? 'রিভিশনে আবারও আটকে গেছে।' : '',
      existing: progressMap[phrase.id],
    });
  };

  return (
    <div className="space-y-5 pb-8">
      <div>
        <h2 className="text-2xl font-bold text-[#1A2624]">স্মার্ট রিভিশন ও দুর্বল শব্দ</h2>
        <p className="text-sm text-[#4F635E]">যে বাক্যগুলো আপনি "আবার পড়ব" চিহ্নিত করেছেন বা যেগুলোতে আটকে গেছেন</p>
      </div>

      {weakPhrases.length === 0 ? (
        <div className="bg-white rounded-3xl p-8 text-center border border-[#E6E0D3]">
          <div className="w-14 h-14 rounded-2xl bg-[#E3F5EE] text-[#0D5C4B] flex items-center justify-center mx-auto mb-3">
            <Sparkles className="w-7 h-7" />
          </div>
          <h3 className="text-lg font-bold text-[#1A2624] mb-1">এই মুহূর্তে কোনো দুর্বল শব্দ বাকি নেই!</h3>
          <p className="text-sm text-[#4F635E] mb-4">
            "আজকের ক্লাস" থেকে নতুন বাক্য প্র্যাকটিস করুন। যে বাক্যে সমস্যা হবে সেটি স্বয়ংক্রিয়ভাবে এখানে জমা হবে।
          </p>
          <button
            onClick={() => onOpenDay(1)}
            className="px-5 py-2.5 rounded-xl bg-[#0D5C4B] text-white font-bold text-sm cursor-pointer"
          >
            ক্লাসে ফিরে যান
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {weakPhrases.map((p) => {
            const prog = progressMap[p.id];
            const revealed = Boolean(revealMap[p.id]);
            return (
              <div key={p.id} className="bg-white rounded-2xl p-4 sm:p-5 border border-[#E6E0D3] shadow-sm">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="text-[11px] font-bold text-[#4F635E]">দিন {p.dayNumber}: {p.dayTitleBn}</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                      prog?.status === 'weak' ? 'bg-[#FDECEC] text-[#A83232]' : 'bg-[#FEF6E6] text-[#9A6814]'
                    }`}
                  >
                    {prog?.status === 'weak' ? 'দুর্বল' : 'শিখছি'}
                  </span>
                </div>

                <p className="font-arabic text-2xl sm:text-3xl font-bold text-[#0D5C4B] text-center py-1">
                  {p.arabicHarakat}
                </p>

                {revealed ? (
                  <div className="text-center mt-1 space-y-0.5">
                    <p className="font-bold text-base text-[#1A2624]">{p.banglaPronunciation}</p>
                    <p className="text-sm text-[#4F635E]">{p.banglaMeaning}</p>
                    {prog?.mistakeNote && (
                      <p className="text-xs text-[#A83232] mt-1">নোট: {prog.mistakeNote}</p>
                    )}
                  </div>
                ) : (
                  <button
                    onClick={() => setRevealMap((r) => ({ ...r, [p.id]: true }))}
                    className="w-full py-2 mt-1 rounded-xl bg-[#FBF9F4] border border-dashed border-[#D8D1C2] text-xs font-bold text-[#4F635E] flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" /> উচ্চারণ ও অর্থ দেখুন
                  </button>
                )}

                <div className="mt-3 grid grid-cols-3 gap-2">
                  <button
                    onClick={() => speakText(p.arabicPlain, { lang: 'ar-KW', rate: 0.72 })}
                    className="py-2 rounded-xl bg-[#F3EFE6] text-[#1A2624] text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <Volume2 className="w-3.5 h-3.5" /> শুনুন
                  </button>
                  <button
                    onClick={() => handleMark(p, 'mastered')}
                    className="py-2 rounded-xl bg-[#E3F5EE] text-[#0D5C4B] text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" /> এখন পারি
                  </button>
                  <button
                    onClick={() => {
                      setRevealMap((r) => ({ ...r, [p.id]: false }));
                      handleMark(p, 'weak');
                    }}
                    className="py-2 rounded-xl bg-[#FDECEC] text-[#A83232] text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> আবার
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
