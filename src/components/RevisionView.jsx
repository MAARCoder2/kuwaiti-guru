import React, { useState } from 'react';
import { Volume2, CheckCircle2, RotateCcw, Sparkles, Eye } from 'lucide-react';
import { getLanguagePack, DEFAULT_SPACE_ID } from '../languagePacks/registry';
import { playOrGenerateCachedSpeech, unlockAudioPlayback } from '../lib/voice';
import { buildAudioCacheKey } from '../lib/audioCache';
import { upsertPhraseProgress } from '../lib/store';
import { getIeltsAccent } from '../languagePacks/bn_en_ielts';

export default function RevisionView({
  user,
  progressMap,
  voiceAdapter = null,
  voiceName = 'Charon',
  spaceId = DEFAULT_SPACE_ID,
  ieltsAccent = 'british',
  onOpenDay,
}) {
  const [revealMap, setRevealMap] = useState({});
  const [playingId, setPlayingId] = useState('');
  const pack = getLanguagePack(spaceId);
  const isIelts = pack.supportsHarakat === false;
  const allPhrases = pack.getAllPhrases();
  const studioModel = pack.voiceConfig?.ttsModel || 'gemini-3.8-flash-tts';
  const accentObj = getIeltsAccent(ieltsAccent);

  const weakPhrases = allPhrases.filter((p) => {
    const st = progressMap[p.id]?.status;
    return st === 'weak' || st === 'learning';
  });

  const handleListenPhrase = (phrase, slow = true) => {
    const speakText = isIelts
      ? String(phrase?.ipaSentence || phrase?.sampleBand7 || phrase?.promptEn || '').trim()
      : String(phrase?.arabicHarakat || phrase?.arabicPlain || '').trim();
    const plainFallback = isIelts
      ? speakText
      : String(phrase?.arabicPlain || phrase?.arabicHarakat || '').trim();
    if (!speakText) return;
    unlockAudioPlayback();
    setPlayingId(`${phrase.id}_${slow ? 'slow' : 'norm'}`);
    const cacheKey = buildAudioCacheKey({
      ttsModel: studioModel,
      voiceName: voiceName || pack.voiceConfig?.voiceName || 'Charon',
      arabicOnly: !isIelts,
      text: isIelts ? `${accentObj.id}:${speakText}` : speakText,
    });

    playOrGenerateCachedSpeech({
      cacheKey,
      text: speakText,
      playbackRate: slow ? 0.72 : 1.0,
      fallbackLang: isIelts ? accentObj.fallbackLang : pack.voiceConfig?.fallbackTargetLang || 'ar-KW',
      fallbackText: plainFallback,
      streamFn: voiceAdapter
        ? ({ signal, onChunk }) =>
            voiceAdapter.synthesizeStream({
              text: speakText,
              arabicOnly: !isIelts,
              style: isIelts ? accentObj.ttsStyle : undefined,
              voiceName: voiceName || pack.voiceConfig?.voiceName,
              ttsModel: studioModel,
              signal,
              onChunk,
            })
        : null,
      ttsFn: voiceAdapter
        ? ({ signal } = {}) =>
            voiceAdapter.synthesize({
              text: speakText,
              arabicOnly: !isIelts,
              style: isIelts ? accentObj.ttsStyle : undefined,
              voiceName: voiceName || pack.voiceConfig?.voiceName,
              ttsModel: studioModel,
              signal,
            })
        : null,
      onEnd: () => setPlayingId(''),
    });
  };

  const handleMark = async (phrase, status) => {
    if (!user?.uid) return;
    await upsertPhraseProgress(user.uid, {
      spaceId,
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
        <h2 className="text-2xl font-bold text-[#1A2624]">
          {isIelts ? 'স্মার্ট রিভিশন ও দুর্বল টপিক' : 'স্মার্ট রিভিশন ও দুর্বল শব্দ'}
        </h2>
        <p className="text-sm text-[#4F635E]">
          {isIelts
            ? 'যে IELTS প্রশ্ন ও উচ্চারণ বাক্যগুলোতে আরও অনুশীলন দরকার'
            : 'যে বাক্যগুলো আপনি "আবার পড়ব" চিহ্নিত করেছেন বা যেগুলোতে আটকে গেছেন'}
        </p>
      </div>

      {weakPhrases.length === 0 ? (
        <div className="bg-white rounded-3xl p-8 text-center border border-[#E6E0D3]">
          <div className="w-14 h-14 rounded-2xl bg-[#E3F5EE] text-[#0D5B4B] flex items-center justify-center mx-auto mb-3">
            <Sparkles className="w-7 h-7" />
          </div>
          <h3 className="text-lg font-bold text-[#1A2624] mb-1">
            {isIelts ? 'এই মুহূর্তে কোনো দুর্বল টপিক বাকি নেই!' : 'এই মুহূর্তে কোনো দুর্বল শব্দ বাকি নেই!'}
          </h3>
          <p className="text-sm text-[#4F635E] mb-4">
            "আজকের ক্লাস" থেকে নতুন অনুশীলন শুরু করুন। যে টপিকে সমস্যা হবে সেটি স্বয়ংক্রিয়ভাবে এখানে জমা হবে।
          </p>
          <button
            onClick={() => onOpenDay(1)}
            className="px-5 py-2.5 rounded-xl bg-[#0D5B4B] text-white font-bold text-sm cursor-pointer"
          >
            ক্লাসে ফিরে যান
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {weakPhrases.map((p) => {
            const prog = progressMap[p.id];
            const revealed = Boolean(revealMap[p.id]);
            const isPlayingNorm = playingId === `${p.id}_norm`;
            const isPlayingSlow = playingId === `${p.id}_slow`;
            return (
              <div key={p.id} className="bg-white rounded-2xl p-4 sm:p-5 border border-[#E6E0D3] shadow-sm">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="text-[11px] font-bold text-[#4F635E]">দিন {p.dayNumber}: {p.dayTitleBn}</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                      prog?.status === 'weak'
                        ? 'bg-[#FDECEC] text-[#9E2A2B]'
                        : 'bg-[#FDF7E9] text-[#7C5511] border border-[#EEDBB0]'
                    }`}
                  >
                    {prog?.status === 'weak' ? 'দুর্বল' : 'শিখছি'}
                  </span>
                </div>

                {isIelts ? (
                  <div className="space-y-2 py-1" dir="ltr">
                    <p className="text-base sm:text-lg font-bold text-[#1A2624] leading-snug">{p.promptEn}</p>
                    {revealed ? (
                      <div className="space-y-2 pt-1">
                        <div className="p-3 rounded-xl bg-[#F4FBF8] border border-[#B5DFD2] text-sm text-[#0D5B4B] font-medium leading-relaxed">
                          <span className="block text-[10px] font-bold uppercase tracking-wide text-[#1D9A78] mb-0.5">
                            Sample Band 7
                          </span>
                          {p.ipaSentence || p.sampleBand7}
                        </div>
                        {p.ipaFocus && (
                          <p className="text-xs font-semibold text-[#4F635E]">IPA Focus: {p.ipaFocus}</p>
                        )}
                        {p.banglaTip && (
                          <p className="text-xs text-[#7C5511] bg-[#FDF7E9] border border-[#EEDBB0] rounded-lg px-2.5 py-1.5" dir="auto">
                            টিপস: {p.banglaTip}
                          </p>
                        )}
                      </div>
                    ) : (
                      <button
                        onClick={() => setRevealMap((r) => ({ ...r, [p.id]: true }))}
                        className="w-full py-2 mt-1 rounded-xl bg-[#FBF9F4] border border-dashed border-[#D8D1C2] text-xs font-bold text-[#4F635E] flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" /> আদর্শ উত্তর ও বাংলা টিপস দেখুন
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    <p className="font-arabic text-2xl sm:text-3xl font-bold text-[#0D5B4B] text-center py-1" dir={pack.direction}>
                      {p.arabicHarakat}
                    </p>

                    {revealed ? (
                      <div className="text-center mt-1 space-y-0.5">
                        <p className="font-bold text-base text-[#1A2624]">{p.banglaPronunciation}</p>
                        <p className="text-sm text-[#4F635E]">{p.banglaMeaning}</p>
                        {prog?.mistakeNote && (
                          <p className="text-xs text-[#9E2A2B] mt-1">নোট: {prog.mistakeNote}</p>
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
                  </>
                )}

                <div className={`mt-3 grid ${isIelts ? 'grid-cols-4' : 'grid-cols-3'} gap-2`}>
                  <button
                    onClick={() => handleListenPhrase(p, false)}
                    className={`py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1 cursor-pointer transition ${
                      isPlayingNorm ? 'bg-[#0D5B4B] text-white' : 'bg-[#F4F0E5] text-[#1A2624] hover:bg-[#EFEAE0]'
                    }`}
                  >
                    <Volume2 className="w-3.5 h-3.5" /> {isPlayingNorm ? '...' : 'শুনুন'}
                  </button>
                  {isIelts && (
                    <button
                      onClick={() => handleListenPhrase(p, true)}
                      className={`py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1 cursor-pointer transition ${
                        isPlayingSlow ? 'bg-[#0D5B4B] text-white' : 'bg-[#FDF7E9] text-[#7C5511] border border-[#EEDBB0]'
                      }`}
                    >
                      🐢 {isPlayingSlow ? '...' : 'ধীরে'}
                    </button>
                  )}
                  <button
                    onClick={() => handleMark(p, 'mastered')}
                    className="py-2 rounded-xl bg-[#E3F5EE] text-[#0D5B4B] text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" /> পারি
                  </button>
                  <button
                    onClick={() => {
                      setRevealMap((r) => ({ ...r, [p.id]: false }));
                      handleMark(p, 'weak');
                    }}
                    className="py-2 rounded-xl bg-[#FDECEC] text-[#9E2A2B] text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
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
