import { getLanguagePack, DEFAULT_SPACE_ID } from '../languagePacks/registry.js';
import {
  askTeacher,
  evaluateIeltsMock,
  generateTutorSpeech,
  generateTutorSpeechStream,
  DEFAULT_TUTOR_VOICE,
  DEFAULT_TTS_STYLE,
  DEFAULT_STUDIO_TTS_MODEL,
} from './teacherEngine.js';
import { callServerTeacherChat, callServerTeacherTts, callServerTeacherTtsStream } from './apiClient.js';
import { stopSpeaking, cancelPendingSpeechRequests } from './voice.js';

/**
 * Prioritizes weak phrases first, then overdue learning, then active learning, then mastered
 * BEFORE slicing to 60 so learners with >60 mastered phrases NEVER lose due weak phrases.
 */
export function buildPrioritizedProgressSummary(progressMap, { maxItems = 60, now = Date.now() } = {}) {
  const rank = (p) => {
    if (p.status === 'weak') return 0;
    if (p.status === 'learning') {
      const isDue = !p.nextReviewAt || Number(p.nextReviewAt) <= now;
      return isDue ? 1 : 2;
    }
    return 3; // mastered
  };

  return Object.values(progressMap || {})
    .filter((p) => p && (p.status === 'weak' || p.status === 'learning' || p.status === 'mastered'))
    .sort((a, b) => rank(a) - rank(b) || (Number(a.nextReviewAt) || 0) - (Number(b.nextReviewAt) || 0))
    .slice(0, maxItems)
    .map((p) => ({
      phraseId: p.phraseId,
      dayNumber: p.dayNumber,
      status: p.status,
      nextReviewAt: p.nextReviewAt || 0,
    }));
}

/**
 * Pluggable VoiceAdapter Boundary.
 * - Cascade (Default): Audio -> Gemini 3.5 Lite MINIMAL / 3.6 Flash MINIMAL / 3.8 Flash LOW -> Gemini 3.8 TTS Streaming PCM
 * - Live (Optional BYO): Swap in `createLiveVoiceAdapter()` for gemini-live-1 WebSocket
 */
export function createCascadeVoiceAdapter({
  getAuthToken,
  getGeminiKey,
  getSpeedMode,
  getTtsModel,
  getVoiceName,
  spaceId = DEFAULT_SPACE_ID,
} = {}) {
  const pack = getLanguagePack(spaceId);
  const interruptListeners = new Set();

  async function resolveKeyAndToken() {
    const geminiKey = String((typeof getGeminiKey === 'function' ? getGeminiKey() : '') || '').trim();
    let idToken = '';
    if (typeof getAuthToken === 'function') {
      try {
        idToken = (await getAuthToken()) || '';
      } catch {}
    }
    return { geminiKey, idToken };
  }

  function resolveVoicePrefs(overrideVoice, overrideModel) {
    const prefVoice =
      overrideVoice ||
      (typeof getVoiceName === 'function' ? getVoiceName() : '') ||
      pack.voiceConfig?.voiceName ||
      DEFAULT_TUTOR_VOICE;
    const prefModel =
      overrideModel ||
      (typeof getTtsModel === 'function' ? getTtsModel() : '') ||
      pack.voiceConfig?.ttsModel ||
      DEFAULT_STUDIO_TTS_MODEL;
    return { prefVoice, prefModel };
  }

  return {
    id: 'cascade-gemini-3.8',
    spaceId: pack.spaceId,

    async sendTurn({
      turnId = '',
      message = '',
      audioBase64 = '',
      audioMimeType = 'audio/webm',
      languageFocus = 'bn',
      profile,
      progressMap,
      dayNumber,
      phraseId,
      mode = 'voice_lesson',
      speedMode,
      recentTurns = [],
      ieltsMeta = null,
      signal = null,
    }) {
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const { geminiKey, idToken } = await resolveKeyAndToken();
      const effectiveSpeedMode =
        speedMode || (typeof getSpeedMode === 'function' ? getSpeedMode() : '') || 'fast';

      // Priority 1: Signed-in user without BYO key -> Vercel serverless enforces 30 lifetime free turns in Upstash Redis!
      if (idToken && !geminiKey) {
        const res = await callServerTeacherChat({
          idToken,
          signal,
          payload: {
            turnId,
            spaceId: pack.spaceId,
            message,
            audioBase64,
            audioMimeType,
            languageFocus,
            dayNumber,
            phraseId,
            mode,
            speedMode: effectiveSpeedMode,
            ieltsMeta,
            recentTurns: recentTurns.slice(-4),
            profileSnapshot: profile
              ? {
                  displayName: profile.displayName,
                  arabicLevel: profile.arabicLevel,
                  focusScenarios: profile.focusScenarios,
                  speechSpeed: profile.speechSpeed,
                  teacherStyle: profile.teacherStyle,
                  teacherMemorySummary:
                    profile?.spaces?.[pack.spaceId]?.teacherMemorySummary ||
                    profile.teacherMemorySummary ||
                    profile.teacherMemory ||
                    '',
                  recentCorrections:
                    profile?.spaces?.[pack.spaceId]?.recentCorrections || profile.recentCorrections || [],
                  unresolvedQuestions:
                    profile?.spaces?.[pack.spaceId]?.unresolvedQuestions || profile.unresolvedQuestions || [],
                  learnerHarness:
                    profile?.spaces?.[pack.spaceId]?.learnerHarness || profile.learnerHarness || null,
                }
              : null,
            progressSummary: buildPrioritizedProgressSummary(progressMap, { maxItems: 60 }),
          },
        });

        const llmMs = Math.round(
          res.llmMs || ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0)
        );

        if (res.quotaExhausted) {
          return {
            ok: false,
            mode: 'quota_exhausted',
            quotaExhausted: true,
            quota: res.quota,
            llmMs,
          };
        }

        if (res.audioUnclear) {
          return {
            ok: false,
            audioUnclear: true,
            errorType: 'audio_unclear',
            quotaCharged: false,
            message: res.message || 'শুরুটা পরিষ্কার শোনা যায়নি — একটু থেমে আরেকবার বলুন।',
            llmMs,
          };
        }

        if (res.ok && res.banglaReply) {
          return {
            ...res,
            ok: true,
            mode: 'gemini',
            via: 'server',
            llmMs,
          };
        }

        return {
          ok: false,
          mode: 'builtin',
          via: 'server',
          geminiError: res.error || 'সার্ভারের সাথে সংযোগ করা যায়নি।',
          llmFailReason: res.llmFailReason || '',
          quota: res.quota || null,
          llmMs,
        };
      }

      // Priority 2: Direct BYO Gemini API key (0 server quota impact!)
      const data = await askTeacher({
        message,
        audioBase64,
        audioMimeType,
        languageFocus,
        profile,
        progressMap,
        dayNumber,
        phraseId,
        mode,
        speedMode: effectiveSpeedMode,
        recentTurns,
        geminiKey,
        spaceId: pack.spaceId,
        ieltsMeta,
        signal,
      });

      const llmMs = Math.round(
        data.llmMs || ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0)
      );

      if (data.errorType === 'audio_unclear' || data.audioUnclear) {
        return {
          ...data,
          ok: false,
          audioUnclear: true,
          errorType: 'audio_unclear',
          via: 'byo',
          llmMs,
        };
      }

      return {
        ...data,
        turnId,
        via: geminiKey ? 'byo' : 'offline',
        llmMs,
      };
    },

    async evaluateMock({
      turnId = '',
      transcripts = [],
      accent = 'british',
      targetBand = 7.0,
      mockType = 'taster',
      topic = 'IELTS Speaking Mock',
      signal = null,
    } = {}) {
      const { geminiKey, idToken } = await resolveKeyAndToken();
      if (geminiKey) {
        return evaluateIeltsMock({
          apiKey: geminiKey,
          transcripts,
          accent,
          targetBand,
          mockType,
          topic,
          spaceId: pack.spaceId,
          signal,
        });
      }
      if (idToken) {
        const res = await callServerTeacherChat({
          idToken,
          signal,
          payload: {
            action: 'ielts_eval',
            turnId: turnId || `eval_${Date.now()}`,
            spaceId: pack.spaceId,
            transcripts,
            accent,
            targetBand,
            mockType,
            topic,
          },
        });
        if (res.quotaExhausted) {
          return { ok: false, quotaExhausted: true, quota: res.quota, error: 'FREE_QUOTA_EXHAUSTED' };
        }
        return res;
      }
      return { ok: false, error: 'API Key অথবা লগইন প্রয়োজন।' };
    },

    async synthesize({ text, turnId = '', arabicOnly = false, voiceName, style, ttsModel, signal }) {
      const { geminiKey, idToken } = await resolveKeyAndToken();
      const { prefVoice, prefModel } = resolveVoicePrefs(voiceName, ttsModel);
      const chosenStyle = arabicOnly
        ? 'clear, warm, measured pronunciation'
        : style || pack.voiceConfig?.ttsStyle || DEFAULT_TTS_STYLE;

      // Direct BYO key if available (keeps replays free of server ticket expiry!)
      if (geminiKey) {
        return generateTutorSpeech({
          text,
          apiKey: geminiKey,
          voiceName: prefVoice,
          style: chosenStyle,
          arabicOnly,
          preferredModel: prefModel,
          signal,
        });
      }

      // Server-side ticketed TTS (uses one-time quota:tts_ticket:{uid}:{turnId})
      if (idToken && turnId) {
        return callServerTeacherTts({
          idToken,
          text,
          voiceName: prefVoice,
          style: chosenStyle,
          turnId,
          arabicOnly,
          ttsModel: prefModel,
        });
      }

      return { ok: false, error: 'Missing TTS key or turn ticket', status: 0 };
    },

    async synthesizeStream({
      text,
      turnId = '',
      arabicOnly = false,
      voiceName,
      style,
      ttsModel,
      signal,
      onChunk,
    }) {
      const { geminiKey, idToken } = await resolveKeyAndToken();
      const { prefVoice, prefModel } = resolveVoicePrefs(voiceName, ttsModel);
      const chosenStyle = arabicOnly
        ? 'clear, warm, measured pronunciation'
        : style || pack.voiceConfig?.ttsStyle || DEFAULT_TTS_STYLE;

      if (geminiKey) {
        return generateTutorSpeechStream({
          text,
          apiKey: geminiKey,
          voiceName: prefVoice,
          style: chosenStyle,
          arabicOnly,
          preferredModel: prefModel,
          signal,
          onChunk,
        });
      }

      if (idToken && turnId) {
        return callServerTeacherTtsStream({
          idToken,
          text,
          voiceName: prefVoice,
          style: chosenStyle,
          turnId,
          arabicOnly,
          ttsModel: prefModel,
          signal,
          onChunk,
        });
      }

      return { ok: false, error: 'Missing TTS key or turn ticket', status: 0 };
    },

    stop() {
      cancelPendingSpeechRequests();
      const progress = stopSpeaking();
      if (progress.wasPlaying) {
        interruptListeners.forEach((cb) => {
          try {
            cb(progress);
          } catch {}
        });
      }
      return progress;
    },

    onInterrupt(callback) {
      if (typeof callback !== 'function') return () => {};
      interruptListeners.add(callback);
      return () => interruptListeners.delete(callback);
    },
  };
}
