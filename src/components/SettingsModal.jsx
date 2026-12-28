import React, { useState } from 'react';
import { X, KeyRound, ExternalLink, Check, Trash2 } from 'lucide-react';

export default function SettingsModal({ geminiKey, onSave, onClose }) {
  const [val, setVal] = useState(geminiKey || '');
  const [saved, setSaved] = useState(false);

  const handleSave = () => {
    onSave(val.trim());
    setSaved(true);
    setTimeout(() => {
      setSaved(false);
      onClose();
    }, 600);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-xl border border-[#E6E0D3] space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-[#0D5C4B]/10 text-[#0D5C4B] flex items-center justify-center">
              <KeyRound className="w-4 h-4" />
            </div>
            <h3 className="text-lg font-bold text-[#1A2624]">ফ্রি Gemini API কী সেটিংস</h3>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-full hover:bg-[#F3EFE6] flex items-center justify-center cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-sm text-[#4F635E] leading-relaxed">
          কী না দিলেও অ্যাপটি বিল্ট-ইন স্মার্ট টিউটর দিয়ে পুরোপুরি কাজ করবে। তবে Google-এর ফ্রি Gemini কী দিলে উস্তাদ একদম মানুষের মতো মুক্ত কথোপকথন ও সূক্ষ্ম উচ্চারণ মূল্যায়ন করবেন।
        </p>

        <ol className="text-xs text-[#4F635E] bg-[#FBF9F4] rounded-2xl p-3.5 space-y-1.5 list-decimal list-inside border border-[#EFEADE]">
          <li>
            <a
              href="https://aistudio.google.com/apikey"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#0D5C4B] font-bold underline inline-flex items-center gap-1"
            >
              Google AI Studio <ExternalLink className="w-3 h-3" />
            </a>{' '}
            খুলুন (সম্পূর্ণ ফ্রি)
          </li>
          <li>"Create API key" এ ক্লিক করে কী-টি কপি করুন</li>
          <li>নিচে পেস্ট করে সেভ করুন (এটি শুধু আপনার ফোনেই সেভ থাকবে)</li>
        </ol>

        <div>
          <label className="block text-xs font-bold text-[#1A2624] mb-1.5">আপনার Gemini API Key</label>
          <input
            type="password"
            value={val}
            onChange={(e) => setVal(e.target.value)}
            placeholder="AIza..."
            className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D1C2] bg-[#FBF9F4] text-sm focus:outline-none focus:ring-2 focus:ring-[#0D5C4B]/30 focus:border-[#0D5C4B]"
          />
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          {geminiKey ? (
            <button
              onClick={() => {
                setVal('');
                onSave('');
                onClose();
              }}
              className="px-3 py-2.5 rounded-xl text-[#A83232] bg-[#FDECEC] text-xs font-bold flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" /> মুছে ফেলুন
            </button>
          ) : (
            <div />
          )}
          <div className="flex gap-2">
            <button
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-[#D8D1C2] text-sm font-semibold text-[#1A2624] cursor-pointer"
            >
              বন্ধ
            </button>
            <button
              onClick={handleSave}
              className="px-5 py-2.5 rounded-xl bg-[#0D5C4B] text-white text-sm font-bold flex items-center gap-1.5 cursor-pointer"
            >
              {saved ? <Check className="w-4 h-4" /> : null}
              {saved ? 'সেভ হয়েছে' : 'সেভ করুন'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
