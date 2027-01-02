import React from 'react';
import { CheckCircle2, PlayCircle, RotateCcw } from 'lucide-react';
import { getLanguagePack, DEFAULT_SPACE_ID } from '../languagePacks/registry';

export default function PlanView({ progressMap, currentDay, spaceId = DEFAULT_SPACE_ID, onSelectDay }) {
  const pack = getLanguagePack(spaceId);
  const weeks = pack.weeks || [];
  const days = pack.days || [];
  const isIelts = pack.spaceId === 'bn__en-ielts';

  return (
    <div className="space-y-6 pb-8">
      <div>
        <h2 className="text-2xl font-bold text-[#1A2624]">
          {isIelts ? '৩০ দিনের IELTS Speaking প্ল্যান' : '৩০ দিনের কুয়েতি আরবি প্ল্যান'}
        </h2>
        <p className="text-sm text-[#4F635E]">
          {isIelts
            ? 'Part 1, Part 2 Cue Card, Part 3 আলোচনা, উচ্চারণ ও বাস্তব মক টেস্টের পূর্ণাঙ্গ রুটিন'
            : 'বাজার, বাকালা, জামীয়া ও রেস্টুরেন্টকে কেন্দ্র করে সাজানো সম্পূর্ণ যাত্রা'}
        </p>
      </div>

      {weeks.map((w) => {
        const weekDays = days.filter((d) => w.days.includes(d.day));
        return (
          <section key={w.week} className="space-y-3">
            <div>
              <h3 className="text-base font-bold text-[#0D5C4B]">{w.titleBn}</h3>
              <p className="text-xs text-[#4F635E]">{w.subtitleBn}</p>
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              {weekDays.map((d) => {
                const total = d.phrases.length;
                const mastered = d.phrases.filter((p) => progressMap[p.id]?.status === 'mastered').length;
                const weak = d.phrases.filter((p) => progressMap[p.id]?.status === 'weak').length;
                const pct = Math.round((mastered / total) * 100);
                const isCurrent = d.day === currentDay;
                const isDone = mastered === total;

                return (
                  <button
                    key={d.day}
                    onClick={() => onSelectDay(d.day)}
                    className={`text-left bg-white rounded-2xl p-4 border transition cursor-pointer hover:shadow-sm ${
                      isCurrent
                        ? 'border-[#0D5C4B] ring-1 ring-[#0D5C4B]'
                        : isDone
                        ? 'border-[#B5DFD2] bg-[#F4FBF8]'
                        : 'border-[#E6E0D3]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <div>
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-bold mb-1 ${
                            isCurrent
                              ? 'bg-[#0D5C4B] text-white'
                              : isDone
                              ? 'bg-[#E3F5EE] text-[#0D5C4B]'
                              : 'bg-[#F3EFE6] text-[#4F635E]'
                          }`}
                        >
                          দিন {d.day}
                        </span>
                        <h4 className="font-bold text-sm text-[#1A2624] leading-snug">{d.titleBn}</h4>
                        <p className="text-xs text-[#4F635E] mt-0.5">{d.subtitleBn}</p>
                      </div>
                      {isDone ? (
                        <CheckCircle2 className="w-5 h-5 text-[#1D9A78] shrink-0" />
                      ) : weak > 0 ? (
                        <RotateCcw className="w-5 h-5 text-[#C84B4B] shrink-0" />
                      ) : (
                        <PlayCircle className="w-5 h-5 text-[#0D5C4B]/70 shrink-0" />
                      )}
                    </div>

                    <div className="mt-3 flex items-center gap-2">
                      <div className="flex-1 h-1.5 bg-[#EAE4D7] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#0D5C4B] rounded-full transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="text-[11px] font-bold text-[#4F635E]">
                        {mastered}/{total} পারি
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
