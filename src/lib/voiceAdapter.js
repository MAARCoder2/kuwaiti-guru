import { getLanguagePack, DEFAULT_SPACE_ID } from '../languagePacks/registry.js';
import { askTeacher, generateTutorSpeech, DEFAULT_TUTOR_VOICE, DEFAULT_TTS_STYLE } from './teacherEngine.js';
import { callServerTeacherChat, callServerTeacherTts } from './apiClient.js';
import { stopSpeaking, cancelPendingSpeechRequests } from './voice.js';

/**
 * Pluggable VoiceAdapter Boundary.
 * Phase 3 (Current): Cascade multimodal turn (Audio -> Gemini 3.8 Flash LOW -> Gemini 3.8 TTS WAV)
 * Phase 4 (Future):  Swap in a `createLiveWebRtcVoiceAdapter()` for gemini-live-1 without touching UI components!
 */
export function createCascadeVoiceAdapter({
  getAuthToken,
  getGeminiKey,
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
      recentTurns = [],
    }) {
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const { geminiKey, idToken } = await resolveKeyAndToken();

      // Priority 1: Signed-in user without BYO key -> Vercel serverless enforces 30 lifetime free turns in Upstash Redis!
      // Also works if server endpoint is available with BYO key forwarding, falling back cleanly to direct BYO call.
      if (idToken && !geminiKey) {
        const res = await callServerTeacherChat({
          idToken,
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
            progressSummary: Object.values(progressMap || {})
              .filter((p) => p && (p.status === 'weak' || p.status === 'learning' || p.status === 'mastered'))
              .slice(0, 60)
              .map((p) => ({
                phraseId: p.phraseId,
                dayNumber: p.dayNumber,
                status: p.status,
                nextReviewAt: p.nextReviewAt || 0,
              })),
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
        recentTurns,
        geminiKey,
        spaceId: pack.spaceId,
      });

      const llmMs = Math.round(
        data.llmMs || ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0)
      );

      return {
        ...data,
        turnId,
        via: geminiKey ? 'byo' : 'offline',
        llmMs,
      };
    },

    async synthesize({ text, turnId = '', arabicOnly = false, voiceName, style }) {
      const { geminiKey, idToken } = await resolveKeyAndToken();
      const chosenVoice = voiceName || pack.voiceConfig?.voiceName || DEFAULT_TUTOR_VOICE;
      const chosenStyle = arabicOnly
        ? 'clear, warm, measured pronunciation'
        : style || pack.voiceConfig?.ttsStyle || DEFAULT_TTS_STYLE;

      // Direct BYO key if available (keeps replays free of server ticket expiry!)
      if (geminiKey) {
        return generateTutorSpeech({
          text,
          apiKey: geminiKey,
          voiceName: chosenVoice,
          style: chosenStyle,
          arabicOnly,
        });
      }

      // Server-side ticketed TTS (uses one-time quota:tts_ticket:{uid}:{turnId})
      if (idToken && turnId) {
        return callServerTeacherTts({
          idToken,
          text,
          voiceName: chosenVoice,
          style: chosenStyle,
          turnId,
          arabicOnly,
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
