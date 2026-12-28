import React from 'react';
import { Flame, Clock, Brain, Award, UserCog, KeyRound, LogOut, Calendar } from 'lucide-react';
import { getAllPhrases } from '../data/curriculum';

export default function ProgressView({
  user,
  profile,
  progressMap,
  sessions,
  geminiKey,
  onEditProfile,
  onOpenSettings,
  onSignOut,
}) {
  const totalPhrases = getAllPhrases().length;
  const values = Object.values(progressMap);
  const mastered = values.filter((v) => v.status === 'mastered').length;
  const weak = values.filter((v) => v.status === 'weak').length;
  const confidence = Math.min(100, Math.max(profile?.confidenceScore || 12, Math.round((mastered / totalPhrases) * 100)));

  return (
    <div className="space-y-5 pb-8">
      {/* Header Profile Card */}
      <div className="bg-white rounded-3xl p-5 border border-[#E6E0D3] shadow-sm flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          {user?.photoURL ? (
            <img src={user.photoURL} alt={profile?.displayName || 'User'} className="w-12 h-12 rounded-2xl object-cover" />
          ) : (
            <div className="w-12 h-12 rounded-2xl bg-[#0D5C4B] text-white flex items-center justify-center font-bold text-lg">
              {(profile?.displayName || 'ব')[0]}
            </div>
          )}
          <div>
            <h2 className="text-lg font-bold text-[#1A2624]">{profile?.displayName || 'বন্ধু'}</h2>
            <p className="text-xs text-[#4F635E]">
              দৈনিক লক্ষ্য: {profile?.dailyMinutes || 20} মিনিট · কুয়েত যাত্রা: {profile?.daysUntilTravel ?? 30} দিন বাকি
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          <button
            onClick={onEditProfile}
            className="px-3 py-2 rounded-xl bg-[#F3EFE6] text-[#1A2624] text-xs font-bold flex items-center gap-1.5 hover:bg-[#E7E1D3] cursor-pointer"
          >
            <UserCog className="w-3.5 h-3.5" /> প্রোফাইল আপডেট
          </button>
          <button
            onClick={onSignOut}
            className="px-3 py-2 rounded-xl bg-[#FDECEC] text-[#A83232] text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" /> বের হন
          </button>
        </div>
      </div>

      {/* Stats Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl p-4 border border-[#E6E0D3]">
          <Flame className="w-5 h-5 text-[#C58B2A] mb-1.5" />
          <p className="text-2xl font-bold text-[#1A2624]">{profile?.streakDays || 0}</p>
          <p className="text-xs text-[#4F635E]">দিন একটানা স্ট্রিক</p>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-[#E6E0D3]">
          <Clock className="w-5 h-5 text-[#0D5C4B] mb-1.5" />
          <p className="text-2xl font-bold text-[#1A2624]">{profile?.totalPracticeMinutes || 0}</p>
          <p className="text-xs text-[#4F635E]">মোট প্র্যাকটিস মিনিট</p>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-[#E6E0D3]">
          <Award className="w-5 h-5 text-[#1D9A78] mb-1.5" />
          <p className="text-2xl font-bold text-[#1A2624]">
            {mastered}/{totalPhrases}
          </p>
          <p className="text-xs text-[#4F635E]">পারদর্শী বাক্য</p>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-[#E6E0D3]">
          <Calendar className="w-5 h-5 text-[#C84B4B] mb-1.5" />
          <p className="text-2xl font-bold text-[#1A2624]">{weak}</p>
          <p className="text-xs text-[#4F635E]">রিভিশন বাকি</p>
        </div>
      </div>

      {/* Confidence Meter */}
      <div className="bg-white rounded-2xl p-5 border border-[#E6E0D3]">
        <div className="flex items-center justify-between mb-2">
          <h3 className="font-bold text-[#1A2624]">কুয়েতি কথা বলার প্রস্তুতি</h3>
          <span className="text-base font-bold text-[#0D5C4B]">{confidence}%</span>
        </div>
        <div className="h-3 bg-[#EAE4D7] rounded-full overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-[#0D5C4B] to-[#C58B2A] rounded-full transition-all duration-500"
            style={{ width: `${confidence}%` }}
          />
        </div>
        <p className="text-xs text-[#4F635E] mt-2">
          প্রতিটি বাক্য পারদর্শী করলে ও সেশন সেভ করলে আপনার প্রস্তুতির স্কোর বাড়তে থাকবে।
        </p>
      </div>

      {/* Teacher Memory & Mini Harness² Card */}
      <div className="bg-[#FDF8EC] rounded-2xl p-5 border border-[#EEDBB0] space-y-3">
        <div className="flex items-center gap-2">
          <Brain className="w-5 h-5 text-[#9B6A18]" />
          <h3 className="font-bold text-[#7C5511]">উস্তাদের মেমোরি ও অ্যাডাপ্টিভ লার্নিং</h3>
        </div>
        <p className="text-sm text-[#4F390F] leading-relaxed">
          {profile?.teacherMemory || 'এখনো কোনো সেশন নোট নেই। প্রথম ক্লাস শুরু করলেই আমি আপনার অগ্রগতি লিখে রাখব!'}
        </p>

        {profile?.learnerHarness && (
          <div className="pt-3 border-t border-[#EEDBB0] space-y-2 text-xs text-[#4F390F]">
            {profile.learnerHarness.nextSessionFocus && (
              <p>
                <strong>পরবর্তী ফোকাস:</strong> {profile.learnerHarness.nextSessionFocus}
              </p>
            )}
            {profile.learnerHarness.learningStyleNotes && (
              <p>
                <strong>শেখার ধরন:</strong> {profile.learnerHarness.learningStyleNotes}
              </p>
            )}
            {Array.isArray(profile.learnerHarness.weakSounds) && profile.learnerHarness.weakSounds.length > 0 && (
              <div className="flex flex-wrap gap-1.5 items-center">
                <strong className="text-[#9E2A2B]">রিভিশন দরকার:</strong>
                {profile.learnerHarness.weakSounds.map((w, i) => (
                  <span key={i} className="px-2 py-0.5 rounded-full bg-[#FDECEC] text-[#9E2A2B] font-semibold">
                    {w}
                  </span>
                ))}
              </div>
            )}
            {Array.isArray(profile.learnerHarness.masteredPatterns) && profile.learnerHarness.masteredPatterns.length > 0 && (
              <div className="flex flex-wrap gap-1.5 items-center">
                <strong className="text-[#0D5B4B]">আয়ত্ত হয়েছে:</strong>
                {profile.learnerHarness.masteredPatterns.map((m, i) => (
                  <span key={i} className="px-2 py-0.5 rounded-full bg-[#E3F5EE] text-[#0D5B4B] font-semibold">
                    {m}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Gemini Free API Settings Card */}
      <div className="bg-white rounded-2xl p-5 border border-[#E6E0D3] flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#0D5C4B]/10 text-[#0D5C4B] flex items-center justify-center shrink-0">
            <KeyRound className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-bold text-sm text-[#1A2624]">
              এআই ইঞ্জিন: {geminiKey ? 'Gemini AI সক্রিয় ✓' : 'বিল্ট-ইন স্মার্ট টিউটর'}
            </h3>
            <p className="text-xs text-[#4F635E]">
              ফ্রি Gemini API কী যোগ করলে উস্তাদ আরও জীবন্ত ও মুক্ত কথোপকথন করতে পারবেন।
            </p>
          </div>
        </div>
        <button
          onClick={onOpenSettings}
          className="px-4 py-2 rounded-xl bg-[#0D5C4B] text-white text-xs font-bold cursor-pointer"
        >
          {geminiKey ? 'কী পরিবর্তন' : 'ফ্রি কী যোগ করুন'}
        </button>
      </div>

      {/* Recent Sessions */}
      <div className="bg-white rounded-2xl p-5 border border-[#E6E0D3]">
        <h3 className="font-bold text-[#1A2624] mb-3">সাম্প্রতিক প্র্যাকটিস ইতিহাস</h3>
        {sessions.length === 0 ? (
          <p className="text-sm text-[#4F635E]">এখনো কোনো সেশন সেভ করা হয়নি। ক্লাস শেষে "সেশন সেভ" বাটনে চাপ দিন।</p>
        ) : (
          <div className="space-y-2.5">
            {sessions.slice(0, 8).map((s) => (
              <div key={s.id} className="p-3 rounded-xl bg-[#FBF9F4] border border-[#EFEADE] text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#1A2624]">
                    দিন {s.dayNumber}: {s.topic}
                  </span>
                  <span className="text-xs font-bold text-[#0D5C4B]">{s.durationMinutes} মিনিট</span>
                </div>
                {s.teacherFeedback && <p className="text-xs text-[#4F635E] mt-1">{s.teacherFeedback}</p>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
