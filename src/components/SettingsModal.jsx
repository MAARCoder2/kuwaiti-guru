import React, { useState } from 'react';
import { X, KeyRound, ExternalLink, Check, Trash2, Loader2, AlertCircle, Sparkles } from 'lucide-react';
import { testGeminiKey } from '../lib/teacherEngine';

export default function SettingsModal({ geminiKey, onSave, onClose }) {
  const [val, setVal] = useState(geminiKey || '');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null); // { ok: boolean, model?: string, error?: string }
  const [saved, setSaved] = useState(false);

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
      // Quick auto-verify before saving so broken keys are caught immediately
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
    <div className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-xl border border-[#E6E0D3] space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-[#0D5C4B]/10 text-[#0D5C4B] flex items-center justify-center">
              <KeyRound className="w-4 h-4" />
            </div>
            <h3 className="text-lg font-bold text-[#1A2624]">Google Gemini AI সেটিংস</h3>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full hover:bg-[#F3EFE6] flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-sm text-[#4F635E] leading-relaxed">
          একজন <strong>আসল মানুষের মতো</strong> উস্তাদ কুয়েতির সাথে যেকোনো প্রশ্ন, সমস্যা ও মুক্ত কথোপকথনের জন্য আপনার ফ্রি Google AI Studio কী যোগ করুন।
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
            খুলে <strong>Create API key</strong> এ ক্লিক করুন (ফ্রি)
          </li>
          <li>কী-টি কপি করে নিচে পেস্ট করুন (নতুন কী অ্যাক্টিভ হতে ১ মিনিট লাগতে পারে)</li>
          <li><strong>টেস্ট করুন</strong> চেপে কানেকশন নিশ্চিত করে <strong>সেভ করুন</strong></li>
        </ol>

        <div className="space-y-2">
          <label className="block text-xs font-bold text-[#1A2624]">আপনার Gemini API Key</label>
          <input
            type="password"
            value={val}
            onChange={(e) => {
              setVal(e.target.value);
              setTestResult(null);
            }}
            placeholder="AIza..."
            className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D1C2] bg-[#FBF9F4] text-sm focus:outline-none focus:ring-2 focus:ring-[#0D5C4B]/30 focus:border-[#0D5C4B]"
          />
          <button
            type="button"
            onClick={handleTest}
            disabled={testing || !val.trim()}
            className="w-full py-2.5 rounded-xl border border-[#0D5C4B]/35 text-[#0D5C4B] bg-[#0D5C4B]/5 hover:bg-[#0D5C4B]/10 text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            {testing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" /> কানেকশন চেক করা হচ্ছে...
              </>
            ) : (
              <>
                <Sparkles className="w-3.5 h-3.5" /> কানেকশন টেস্ট করুন
              </>
            )}
          </button>
        </div>

        {testResult?.ok && (
          <div className="flex items-start gap-2 text-xs bg-[#E3F5EE] border border-[#B5DFD2] text-[#0D5C4B] px-3.5 py-2.5 rounded-xl font-semibold">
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
              disabled={testing}
              className="px-5 py-2.5 rounded-xl bg-[#0D5C4B] text-white text-sm font-bold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {saved ? <Check className="w-4 h-4" /> : null}
              {saved ? 'সেভ হয়েছে' : 'সেভ ও চালু করুন'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
