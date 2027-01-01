// Optional Real-Time Live Voice Adapter (gemini-live-1 over v1beta BidiGenerateContent WebSocket)
// STRICT BYO Key mode — keeps Cascade (30 free lifetime turns) untouched as the default.
// Rules verified against Gemini Live 1 docs (Dec 2026):
//  - Always pin apiVersion: v1beta
//  - thinkingLevel MUST be UPPERCASE ('MINIMAL' / 'LOW') on BidiGenerateContent
//  - NEVER send thinkingBudget, XHIGH, enable_affective_dialog, or proactive_audio: false
//  - Read inputTranscription.text / outputTranscription.text (never response.text)
//  - Input: 16 kHz 16-bit LE mono PCM | Output: 24 kHz 16-bit LE mono PCM
//  - Uniform 120s client inactivity timeout (WS close 1008 / goAway) handled gracefully

import { getLanguagePack, DEFAULT_SPACE_ID } from '../languagePacks/registry.js';
import { GEMINI_TUTOR_VOICES } from '../languagePacks/bn_ar_kw.js';
import { createPcmStreamPlayer, unlockPcmAudioContext } from './pcmStreamPlayer.js';
import { registerExternalMicResource } from './voice.js';

export const LIVE_MODEL_ID = 'models/gemini-live-1';
export const LIVE_WS_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const LIVE_INPUT_SAMPLE_RATE = 16000;
const LIVE_OUTPUT_SAMPLE_RATE = 24000;
const IDLE_TIMEOUT_MS = 120000;

export function resolveLiveSafeVoice(voiceName = 'Charon') {
  const match = GEMINI_TUTOR_VOICES.find((v) => v.id === voiceName && v.liveSupported);
  return match ? match.id : 'Fola';
}

/**
 * Downsamples Float32 audio buffer from inputRate to 16 kHz Int16 LE PCM and returns base64.
 */
export function float32ToPcm16Base64(float32, inputRate = 16000, targetRate = LIVE_INPUT_SAMPLE_RATE) {
  if (!float32 || float32.length === 0) return '';
  let samples = float32;
  if (inputRate !== targetRate && inputRate > targetRate) {
    const ratio = inputRate / targetRate;
    const outLen = Math.floor(float32.length / ratio);
    samples = new Float32Array(outLen);
    for (let i = 0; i < outLen; i += 1) {
      const start = Math.floor(i * ratio);
      const end = Math.min(float32.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      let count = 0;
      for (let j = start; j < end; j += 1) {
        sum += float32[j];
        count += 1;
      }
      samples[i] = count > 0 ? sum / count : float32[start] || 0;
    }
  }

  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return typeof btoa === 'function' ? btoa(binary) : '';
}

export const LIVE_CUSTOM_VOCABULARY = [
  'شْلُونَكْ',
  'شلونك',
  'وِإِنْتَ',
  'أنت',
  'شينو',
  'شنو',
  'چم',
  'أبي',
  'وين',
  'وايد',
  'কুয়েতি',
  'শ্লোনাক',
];

export function buildLiveSetupPayload({
  systemPrompt,
  voiceName = 'Charon',
  thinkingLevel = 'MINIMAL',
  includeCustomVocabulary = true,
} = {}) {
  const safeVoice = resolveLiveSafeVoice(voiceName);
  const upperThinking = String(thinkingLevel || 'MINIMAL').toUpperCase() === 'LOW' ? 'LOW' : 'MINIMAL';
  return {
    setup: {
      model: LIVE_MODEL_ID,
      generationConfig: {
        responseModalities: ['AUDIO'],
        thinkingConfig: {
          thinkingLevel: upperThinking,
        },
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: safeVoice,
            },
          },
        },
      },
      inputAudioTranscription: includeCustomVocabulary
        ? { customVocabulary: LIVE_CUSTOM_VOCABULARY }
        : {},
      outputAudioTranscription: {},
      systemInstruction: {
        parts: [{ text: String(systemPrompt || '').trim() }],
      },
    },
  };
}

export function createLiveVoiceAdapter({
  getGeminiKey,
  voiceName = 'Charon',
  spaceId = DEFAULT_SPACE_ID,
  profile = null,
  dayLesson = null,
  currentPhrase = null,
  onStateChange,
  onTranscript,
  onTurnComplete,
  onInterrupted,
  onLevel,
  onError,
  onTimeout,
} = {}) {
  const pack = getLanguagePack(spaceId);
  let ws = null;
  let micStream = null;
  let inputCtx = null;
  let sourceNode = null;
  let processorNode = null;
  let player = null;
  let unregisterMic = null;
  let idleTimer = null;
  let active = false;
  let muted = false;
  let closedByUser = false;

  let curUserText = '';
  let curModelText = '';
  let firstAudioSent = false;
  let lastInputAt = 0;

  function resetIdleTimer() {
    if (idleTimer) clearTimeout(idleTimer);
    if (!active) return;
    idleTimer = setTimeout(() => {
      if (active) {
        stop('timeout');
        onTimeout?.('নিষ্ক্রিয়তার কারণে লাইভ সেশন শেষ হয়েছে — আবার চালু করুন।');
      }
    }, IDLE_TIMEOUT_MS + 1500);
  }

  function cleanupHardware() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (processorNode) {
      try {
        processorNode.onaudioprocess = null;
        processorNode.disconnect();
      } catch {}
      processorNode = null;
    }
    if (sourceNode) {
      try {
        sourceNode.disconnect();
      } catch {}
      sourceNode = null;
    }
    if (inputCtx) {
      try {
        if (inputCtx.state !== 'closed') inputCtx.close().catch(() => {});
      } catch {}
      inputCtx = null;
    }
    if (micStream) {
      try {
        micStream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {}
        });
      } catch {}
      micStream = null;
    }
    if (player) {
      try {
        player.stopAndFlush();
      } catch {}
      player = null;
    }
    if (ws) {
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        if (ws.readyState === 0 || ws.readyState === 1) ws.close(1000, 'Session ended');
      } catch {}
      ws = null;
    }
    if (unregisterMic) {
      try {
        unregisterMic();
      } catch {}
      unregisterMic = null;
    }
    onLevel?.(undefined);
  }

  function ensurePlayer() {
    if (!player) {
      player = createPcmStreamPlayer({
        sampleRate: LIVE_OUTPUT_SAMPLE_RATE,
        jitterBufferSec: 0.14,
        playbackRate: 1.0,
        onFirstAudio: () => {
          firstAudioSent = true;
          onStateChange?.('speaking');
        },
        onEnd: () => {
          if (active) onStateChange?.('listening');
        },
      });
    }
    return player;
  }

  async function startMicCapture() {
    if (typeof navigator === 'undefined' || !navigator?.mediaDevices?.getUserMedia) {
      throw new Error('আপনার ব্রাউজার লাইভ মাইক্রোফোন সাপোর্ট করে না।');
    }
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        sampleRate: LIVE_INPUT_SAMPLE_RATE,
      },
    });
    if (!active) {
      cleanupHardware();
      return;
    }

    const AC = window.AudioContext || window.webkitAudioContext;
    try {
      inputCtx = new AC({ sampleRate: LIVE_INPUT_SAMPLE_RATE });
    } catch {
      inputCtx = new AC();
    }
    if (inputCtx.state === 'suspended') {
      inputCtx.resume().catch(() => {});
    }

    sourceNode = inputCtx.createMediaStreamSource(micStream);
    // ScriptProcessor provides universal mobile Safari + Android Chrome compatibility without external worklet files
    processorNode = inputCtx.createScriptProcessor(2048, 1, 1);

    let accum = [];
    let accumLen = 0;
    const targetChunkSamples = Math.max(1200, Math.round(inputCtx.sampleRate * 0.1)); // ~100ms

    processorNode.onaudioprocess = (ev) => {
      if (!active || !ws || ws.readyState !== 1) return;
      const input = ev.inputBuffer.getChannelData(0);
      let sumSq = 0;
      for (let i = 0; i < input.length; i += 1) sumSq += input[i] * input[i];
      const rms = Math.sqrt(sumSq / input.length);
      onLevel?.(muted ? 0.05 : Math.min(1, Math.max(0.12, rms * 6.5)));

      if (muted) return;
      if (rms > 0.015) lastInputAt = Date.now();

      const copy = new Float32Array(input.length);
      copy.set(input);
      accum.push(copy);
      accumLen += copy.length;

      if (accumLen >= targetChunkSamples) {
        const merged = new Float32Array(accumLen);
        let offset = 0;
        for (const seg of accum) {
          merged.set(seg, offset);
          offset += seg.length;
        }
        accum = [];
        accumLen = 0;

        const b64 = float32ToPcm16Base64(merged, inputCtx.sampleRate, LIVE_INPUT_SAMPLE_RATE);
        if (b64) {
          try {
            ws.send(
              JSON.stringify({
                realtimeInput: {
                  audio: {
                    data: b64,
                    mimeType: 'audio/pcm;rate=16000',
                  },
                },
              })
            );
            if (Date.now() - lastInputAt < 2500) resetIdleTimer();
          } catch {}
        }
      }
    };

    const muteSink = inputCtx.createGain();
    muteSink.gain.value = 0;
    sourceNode.connect(processorNode);
    processorNode.connect(muteSink);
    muteSink.connect(inputCtx.destination);
  }

  async function handleServerMessage(rawData) {
    let textData = '';
    if (typeof rawData === 'string') {
      textData = rawData;
    } else if (rawData instanceof Blob) {
      textData = await rawData.text();
    } else {
      return;
    }

    let msg;
    try {
      msg = JSON.parse(textData);
    } catch {
      return;
    }

    if (msg.goAway) {
      stop('timeout');
      onTimeout?.('লাইভ সেশন সময়সীমা শেষ হয়েছে — আবার চালু করুন।');
      return;
    }

    if (msg.setupComplete) {
      onStateChange?.('listening');
      resetIdleTimer();
      return;
    }

    const sc = msg.serverContent;
    if (!sc) return;

    // Hands-free barge-in: immediately flush queued 24 kHz audio!
    if (sc.interrupted) {
      const progress = player ? player.stopAndFlush() : { wasPlaying: false, ratio: 0 };
      player = null;
      const interruptedModel = curModelText.trim();
      const interruptedUser = curUserText.trim();
      curModelText = '';
      curUserText = '';
      firstAudioSent = false;
      if (interruptedUser || interruptedModel) {
        onInterrupted?.({
          userText: interruptedUser,
          modelText: interruptedModel,
          heardRatio: progress.ratio || 0,
        });
      }
      onStateChange?.('listening');
      return;
    }

    if (sc.inputTranscription?.text) {
      curUserText += sc.inputTranscription.text;
      onTranscript?.({ userText: curUserText.trim(), modelText: curModelText.trim() });
      resetIdleTimer();
    }

    if (sc.outputTranscription?.text) {
      curModelText += sc.outputTranscription.text;
      onTranscript?.({ userText: curUserText.trim(), modelText: curModelText.trim() });
    }

    const parts = sc.modelTurn?.parts || [];
    for (const p of parts) {
      if (p?.inlineData?.data && String(p.inlineData.mimeType || '').includes('audio')) {
        ensurePlayer().enqueuePcm(p.inlineData.data, p.inlineData.mimeType || 'audio/pcm;rate=24000');
      }
    }

    if (sc.turnComplete) {
      if (player) {
        player.finish();
        // Reset player handle on next turn so new audio starts clean
        const finishedPlayer = player;
        player = null;
        if (!firstAudioSent) {
          finishedPlayer.stopAndFlush();
          if (active) onStateChange?.('listening');
        }
      } else if (active) {
        onStateChange?.('listening');
      }
      const u = curUserText.trim();
      const m = curModelText.trim();
      curUserText = '';
      curModelText = '';
      firstAudioSent = false;
      if (u || m) {
        onTurnComplete?.({ userText: u, modelText: m });
      }
    }
  }

  async function start() {
    const apiKey = String((typeof getGeminiKey === 'function' ? getGeminiKey() : '') || '').trim();
    if (!apiKey) {
      onError?.('লাইভ মোড চালু করতে আপনার ফ্রি Google AI Studio API কী প্রয়োজন।', 'missing_key');
      return false;
    }

    closedByUser = false;
    active = true;
    curUserText = '';
    curModelText = '';
    firstAudioSent = false;
    onStateChange?.('thinking');
    unlockPcmAudioContext();

    unregisterMic = registerExternalMicResource(() => {
      if (active) {
        active = false;
        closedByUser = true;
        cleanupHardware();
      }
    });

    try {
      const systemPrompt =
        typeof pack.buildLiveSystemPrompt === 'function'
          ? pack.buildLiveSystemPrompt({
              profile,
              spaceProfile: profile?.spaces?.[pack.spaceId],
              dayLesson,
              currentPhrase,
            })
          : 'You are Ustad Kuwaiti, a warm Kuwaiti Arabic tutor speaking Bangla and Kuwaiti Gulf Arabic.';

      await startMicCapture();
      if (!active) return false;

      const wsUrl = `${LIVE_WS_BASE}?key=${encodeURIComponent(apiKey)}`;
      const openSocket = (includeCustomVocabulary) => {
        if (!active) return;
        const socket = new WebSocket(wsUrl);
        ws = socket;

        socket.onopen = () => {
          if (!active || ws !== socket) return;
          const setupPayload = buildLiveSetupPayload({
            systemPrompt,
            voiceName,
            thinkingLevel: 'MINIMAL',
            includeCustomVocabulary,
          });
          socket.send(JSON.stringify(setupPayload));
        };

        socket.onmessage = (ev) => {
          handleServerMessage(ev.data).catch(() => {});
        };

        socket.onerror = () => {
          if (!active || closedByUser || ws !== socket) return;
          if (includeCustomVocabulary) return; // let onclose attempt 1007 fallback if applicable
          active = false;
          cleanupHardware();
          onError?.('লাইভ মোডে সংযোগ করা যায়নি। API কী ও ইন্টারনেট চেক করুন।', 'api');
        };

        socket.onclose = (ev) => {
          if (!active || closedByUser || ws !== socket) return;
          const reasonText = String(ev?.reason || '').toLowerCase();
          if (
            includeCustomVocabulary &&
            (ev?.code === 1007 || reasonText.includes('customvocabulary') || reasonText.includes('custom_vocabulary'))
          ) {
            // Schema-safe fallback: reconnect once immediately without customVocabulary
            ws = null;
            openSocket(false);
            return;
          }
          active = false;
          cleanupHardware();
          if (ev?.code === 1008) {
            onTimeout?.('লাইভ সেশন শেষ হয়েছে — আবার চালু করুন।');
          } else if (ev?.code && ev.code !== 1000) {
            onError?.(`লাইভ সেশন বন্ধ হয়েছে (কোড ${ev.code})। আবার চেষ্টা করুন।`, 'api');
          }
        };
      };

      openSocket(true);

      return true;
    } catch (err) {
      active = false;
      cleanupHardware();
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        onError?.('মাইক্রোফোনের অনুমতি দিন, তারপর লাইভ মোড চালু করুন।', 'permission');
      } else {
        onError?.(err?.message || 'লাইভ মোড শুরু করা যায়নি।', 'api');
      }
      return false;
    }
  }

  function stop() {
    closedByUser = true;
    active = false;
    cleanupHardware();
    onStateChange?.('idle');
  }

  function setMuted(next) {
    muted = Boolean(next);
    return muted;
  }

  return {
    id: 'live-gemini-1',
    spaceId: pack.spaceId,
    start,
    stop,
    setMuted,
    isActive: () => active,
    isMuted: () => muted,
  };
}
