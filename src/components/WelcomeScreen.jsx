import React, { useState } from 'react';
import { Volume2, Sparkles, Brain, CalendarCheck, Mic, ArrowRight, ExternalLink, AlertCircle } from 'lucide-react';
import { speakText } from '../lib/voice';
import { signInWithGoogle } from '../lib/firebase';

const PREVIEW_PHRASES = [
  {
    arabicHarakat: 'السَّلَامُ عَلَيْكُمْ، شْلُونَكْ؟',
    arabicPlain: 'السلام عليكم، شلونك؟',
    bn: 'আসসালামু আলাইকুম, শ্লোনাক?',
    meaning: 'সালাম, কেমন আছেন?',
    tip: 'কুয়েতের আসল কথ্য ভাষা — "কাইফা হালুকা" নয়!',
  },
  {
    arabicHarakat: 'چَمْ هٰذَا؟ أَكُو خَصْمْ؟',
    arabicPlain: 'كم هذا؟ أكو خصم؟',
    bn: 'চাম হাযা? আকু খাসম?',
    meaning: 'এটার দাম কত? ডিসকাউন্ট আছে?',
    tip: 'বাজারে সবচেয়ে কাজের শব্দ: চাম (কত), আকু (আছে)!',
  },
  {
    arabicHarakat: 'أَبِي وَاحِدْ مَچْبُوسْ دْيَايْ، سَفَرِي',
    arabicPlain: 'أبي واحد مجبوس دجاج، سفري',
    bn: 'আবি ওয়াহেদ মাচবুস দিয়াই, সাফারি',
    meaning: 'একটা চিকেন মাচবুস চাই, পার্সেল',
    tip: 'দোকানদার জিজ্ঞেস করবে: সাফারি (পার্সেল) নাকি মাহাল্লি (বসে)?',
  },
];

export default function WelcomeScreen({ authError: externalAuthError }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showOpenLink, setShowOpenLink] = useState(false);
  const [activePreview, setActivePreview] = useState(0);

  const isEmbedded = typeof window !== 'undefined' && window.self !== window.top;
  const standaloneUrl = typeof window !== 'undefined' ? window.location.href : '#';

  const handleSignIn = async () => {
    setError('');
    setLoading(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      const code = err?.code || '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/unauthorized-domain'
      ) {
        setShowOpenLink(true);
      }
      if (code === 'auth/unauthorized-domain') {
        setError('এই ডোমেইনটি সাইন-ইনের জন্য অনুমোদিত নয়। অনুগ্রহ করে মূল লিংকে খুলুন বা কিছুক্ষণ পরে আবার চেষ্টা করুন।');
      } else if (code === 'auth/popup-blocked') {
        setError('ব্রাউজার পপ-আপ ব্লক করেছে। নিচের লিংকে ট্যাপ করে আলাদা ট্যাবে খুলুন।');
      } else if (code === 'auth/popup-closed-by-user') {
        setError('সাইন-ইন বাতিল হয়েছে। শুরু করতে আবার চেষ্টা করুন।');
      } else {
        setError(err?.message || 'সাইন-ইন করতে সমস্যা হয়েছে। আবার চেষ্টা করুন।');
      }
    } finally {
      setLoading(false);
    }
  };

  const p = PREVIEW_PHRASES[activePreview];

  return (
    <div className="min-h-screen bg-[#FBF9F4] flex flex-col">
      {/* Hero Header */}
      <header className="px-5 pt-6 pb-4 flex items-center justify-between max-w-4xl mx-auto w-full">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-[#0D5C4B] flex items-center justify-center shadow-sm">
            <Mic className="w-5 h-5 text-[#FBF9F4]" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-[#0D5C4B] leading-tight">কুয়েতি গুরু</h1>
            <p className="text-xs text-[#4F635E]">৩০ দিনে খাঁটি কুয়েতি আরবি</p>
          </div>
        </div>
        <button
          onClick={handleSignIn}
          disabled={loading}
          className="px-4 py-2 rounded-xl bg-[#0D5C4B] text-white text-sm font-semibold hover:bg-[#0A4A3C] active:scale-[0.98] transition cursor-pointer disabled:opacity-60"
        >
          সাইন ইন
        </button>
      </header>

      <main className="flex-1 px-5 pb-12 max-w-4xl mx-auto w-full flex flex-col justify-center gap-7">
        {/* Main Hero */}
        <section className="text-center space-y-4 pt-3">
          <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#0D5C4B]/10 text-[#0D5C4B] text-xs font-semibold">
            <Sparkles className="w-3.5 h-3.5" />
            কুরআন পড়তে পারলেই হারাকাতসহ দ্রুত শেখা যায়
          </div>
          <h2 className="text-3xl sm:text-4xl font-bold text-[#1A2624] leading-snug">
            একজন দক্ষ উস্তাদের মতো <br className="hidden sm:block" />
            <span className="text-[#0D5C4B]">৩০ দিনে কুয়েতি ভাষা</span> শিখুন
          </h2>
          <p className="text-base text-[#4F635E] max-w-xl mx-auto leading-relaxed">
            সাইন-ইন করার পর প্রথমে আমি আপনার সময়, কাজের ধরন ও বর্তমান অবস্থা জেনে নেব। তারপর প্রতিদিন ঠিক আপনার গতিতে বাজার, সুপারমার্কেট, রেস্টুরেন্ট ও দোকানপাটের আসল কুয়েতি কথা শেখাব।
          </p>

          {(error || externalAuthError) && (
            <div className="max-w-md mx-auto flex items-start gap-2 text-left bg-[#FDF2F2] border border-[#F5C2C2] text-[#9E2A2B] px-4 py-3 rounded-xl text-sm">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error || externalAuthError}</span>
            </div>
          )}

          <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-3">
            <button
              onClick={handleSignIn}
              disabled={loading}
              className="w-full sm:w-auto min-h-[54px] px-7 py-3.5 rounded-2xl bg-[#0D5C4B] text-white font-bold text-base shadow-lg shadow-[#0D5C4B]/20 hover:bg-[#0A4A3C] active:scale-[0.98] transition flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-60"
            >
              <svg className="w-5 h-5" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#fff" d="M21.35 11.1H12v3.2h5.35c-.25 1.4-1.5 4.1-5.35 4.1a6.4 6.4 0 1 1 0-12.8c1.85 0 3.1.8 3.8 1.45l2.6-2.5C16.75 3.05 14.6 2 12 2a10 10 0 1 0 0 20c5.75 0 9.6-4.05 9.6-9.75 0-.65-.07-1.15-.25-1.15Z"/>
              </svg>
              {loading ? 'প্রবেশ করা হচ্ছে...' : 'Google দিয়ে শুরু করুন'}
              <ArrowRight className="w-4 h-4" />
            </button>
            {(isEmbedded || showOpenLink) && (
              <a
                href={standaloneUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full sm:w-auto min-h-[48px] px-5 py-3 rounded-2xl border border-[#0D5C4B]/30 text-[#0D5C4B] font-semibold text-sm flex items-center justify-center gap-2 hover:bg-[#0D5C4B]/5 transition"
              >
                <ExternalLink className="w-4 h-4" />
                Open in Browser to Sign In
              </a>
            )}
          </div>
        </section>

        {/* Interactive Preview Card */}
        <section className="bg-white rounded-3xl p-5 sm:p-6 shadow-sm border border-[#E6E0D3] max-w-2xl mx-auto w-full">
          <div className="flex items-center justify-between gap-2 mb-4 flex-wrap">
            <span className="text-xs font-bold text-[#C58B2A] tracking-wide">নমুনা কুয়েতি পাঠ (শুনে দেখুন)</span>
            <div className="flex gap-1.5">
              {PREVIEW_PHRASES.map((_, idx) => (
                <button
                  key={idx}
                  onClick={() => setActivePreview(idx)}
                  className={`px-3 py-1 rounded-full text-xs font-semibold transition cursor-pointer ${
                    activePreview === idx
                      ? 'bg-[#0D5C4B] text-white'
                      : 'bg-[#F3EFE6] text-[#4F635E] hover:bg-[#E7E1D3]'
                  }`}
                >
                  {idx === 0 ? 'সালাম' : idx === 1 ? 'বাজার' : 'রেস্টুরেন্ট'}
                </button>
              ))}
            </div>
          </div>

          <div className="bg-[#FBF9F4] rounded-2xl p-5 text-center border border-[#EFEADE]">
            <p className="font-arabic text-3xl sm:text-4xl font-bold text-[#0D5C4B] mb-2">{p.arabicHarakat}</p>
            <p className="text-lg font-bold text-[#1A2624]">{p.bn}</p>
            <p className="text-sm text-[#4F635E] mt-0.5">{p.meaning}</p>
            <div className="mt-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#C58B2A]/10 text-[#8F6116] text-xs font-medium">
              {p.tip}
            </div>
            <div className="mt-4 flex items-center justify-center gap-2.5">
              <button
                onClick={() => speakText(p.arabicPlain, { lang: 'ar-KW', rate: 0.85 })}
                className="px-4 py-2 rounded-xl bg-[#0D5C4B] text-white text-sm font-semibold flex items-center gap-1.5 hover:bg-[#0A4A3C] cursor-pointer"
              >
                <Volume2 className="w-4 h-4" />
                শুনুন
              </button>
              <button
                onClick={() => speakText(p.arabicPlain, { lang: 'ar-KW', rate: 0.6 })}
                className="px-4 py-2 rounded-xl bg-white border border-[#D8D1C2] text-[#1A2624] text-sm font-semibold flex items-center gap-1.5 hover:bg-[#F3EFE6] cursor-pointer"
              >
                <Volume2 className="w-4 h-4" />
                ধীরে শুনুন
              </button>
            </div>
          </div>
        </section>

        {/* Feature Highlights */}
        <section className="grid sm:grid-cols-3 gap-4 max-w-3xl mx-auto w-full">
          <div className="bg-white rounded-2xl p-4 border border-[#E6E0D3]">
            <div className="w-10 h-10 rounded-xl bg-[#0D5C4B]/10 text-[#0D5C4B] flex items-center justify-center mb-3">
              <Brain className="w-5 h-5" />
            </div>
            <h3 className="font-bold text-[#1A2624] mb-1">শিক্ষকের মেমোরি ও ট্র্যাকিং</h3>
            <p className="text-sm text-[#4F635E]">কোন শব্দ পারেন, কোথায় আটকে যাচ্ছেন — সব মনে রেখে পরের দিন রিভিশন করায়।</p>
          </div>
          <div className="bg-white rounded-2xl p-4 border border-[#E6E0D3]">
            <div className="w-10 h-10 rounded-xl bg-[#C58B2A]/12 text-[#9B6A18] flex items-center justify-center mb-3">
              <Mic className="w-5 h-5" />
            </div>
            <h3 className="font-bold text-[#1A2624] mb-1">বাংলা ও আরবি ভয়েস প্র্যাকটিস</h3>
            <p className="text-sm text-[#4F635E]">মাইকে বাংলায় প্রশ্ন করুন বা কুয়েতি বলুন — সাথে সাথে ভয়েস ও বাংলায় সংশোধন পাবেন।</p>
          </div>
          <div className="bg-white rounded-2xl p-4 border border-[#E6E0D3]">
            <div className="w-10 h-10 rounded-xl bg-[#117A65]/10 text-[#117A65] flex items-center justify-center mb-3">
              <CalendarCheck className="w-5 h-5" />
            </div>
            <h3 className="font-bold text-[#1A2624] mb-1">আপনার সময় অনুযায়ী ৩০ দিন</h3>
            <p className="text-sm text-[#4F635E]">বাজার, বাকালা, জামীয়া ও রেস্টুরেন্টকে কেন্দ্র করে সাজানো বাস্তব ৩০ দিনের প্ল্যান।</p>
          </div>
        </section>
      </main>
    </div>
  );
}
