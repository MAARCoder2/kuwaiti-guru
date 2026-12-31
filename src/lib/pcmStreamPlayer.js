// Web Audio API 24 kHz 16-bit Signed LE Mono PCM Streaming Player
// Supports gapless chunked playback with ~200ms jitter buffer, leading zero-byte filtering,
// exact TTFA measurement, barge-in flush with heard-ratio tracking, and WAV assembly for caching.

let sharedOutputCtx = null;

function nowMs() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
}

export function getOrCreateOutputAudioContext(preferredRate = 24000) {
  if (typeof window === 'undefined') return null;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!sharedOutputCtx || sharedOutputCtx.state === 'closed') {
    try {
      sharedOutputCtx = new AC({ sampleRate: preferredRate });
    } catch {
      try {
        sharedOutputCtx = new AC();
      } catch {
        return null;
      }
    }
  }
  return sharedOutputCtx;
}

/**
 * Call synchronously inside a user gesture (pointerdown/pointerup/click)
 * so mobile Chrome / iOS Safari allow Web Audio playback after async API responses.
 */
export function unlockPcmAudioContext() {
  const ctx = getOrCreateOutputAudioContext(24000);
  if (!ctx) return null;
  try {
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const buf = ctx.createBuffer(1, 1, ctx.sampleRate);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start(0);
  } catch {}
  return ctx;
}

export function base64ToBytes(base64) {
  const clean = String(base64 || '').replace(/^data:[^;]+;base64,/, '').trim();
  if (!clean) return new Uint8Array(0);
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function hasRiffHeader(bytes) {
  if (!bytes || bytes.length < 12) return false;
  return (
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x41 && // A
    bytes[10] === 0x56 && // V
    bytes[11] === 0x45 // E
  );
}

/**
 * Filters empty, <=4-byte, or all-zero PCM chunks (Gemini Live/TTS can emit tiny zero preamble chunks).
 */
export function isZeroOrTinyPcmChunk(bytes, checkAllZeros = true) {
  if (!bytes || bytes.byteLength <= 4) return true;
  if (!checkAllZeros) return false;
  // Inspect up to first 64 bytes (and entire chunk if small)
  const len = bytes.byteLength;
  const step = len > 256 ? Math.floor(len / 64) : 1;
  for (let i = 0; i < len; i += step) {
    if (bytes[i] !== 0) return false;
  }
  return true;
}

export function parsePcmSampleRate(mimeType, fallback = 24000) {
  const m = String(mimeType || '').match(/rate=(\d{4,6})/i);
  const r = m ? Number(m[1]) : fallback;
  return Number.isFinite(r) && r >= 8000 && r <= 96000 ? r : fallback;
}

/**
 * Wraps raw 16-bit signed LE mono PCM chunk array into a valid 44-byte RIFF/WAVE ArrayBuffer.
 */
export function pcmChunksToWavBuffer(chunks, sampleRate = 24000) {
  let totalBytes = 0;
  for (const c of chunks) {
    if (c && c.byteLength) totalBytes += c.byteLength;
  }
  if (totalBytes <= 0) return null;
  // Ensure even byte length for 16-bit PCM
  const dataSize = totalBytes - (totalBytes % 2);
  if (dataSize <= 0) return null;

  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const dst = new Uint8Array(buffer, 44);
  let offset = 0;
  for (const c of chunks) {
    if (!c || !c.byteLength) continue;
    const take = Math.min(c.byteLength, dataSize - offset);
    if (take <= 0) break;
    dst.set(c.subarray(0, take), offset);
    offset += take;
  }
  return buffer;
}

function int16LeBytesToFloat32(bytes) {
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const out = new Float32Array(sampleCount);
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  for (let i = 0; i < sampleCount; i += 1) {
    const s = view.getInt16(i * 2, true);
    out[i] = s < 0 ? s / 32768 : s / 32767;
  }
  return out;
}

/**
 * Creates a gapless streaming PCM player instance.
 * Multiple turns can call stopAndFlush() cleanly without closing the reusable AudioContext.
 */
export function createPcmStreamPlayer({
  sampleRate = 24000,
  jitterBufferSec = 0.2,
  playbackRate = 1.0,
  onFirstAudio,
  onEnd,
} = {}) {
  const ctx = getOrCreateOutputAudioContext(sampleRate);
  const activeSources = new Set();
  const rawChunks = []; // Accumulated headerless PCM chunks for IndexedDB WAV cache

  let started = false;
  let ended = false;
  let finishedReceiving = false;
  let firstAudioFired = false;
  let stopped = false;
  let currentSampleRate = sampleRate;
  let nextPlayTime = 0;
  let playbackOriginCtxTime = 0;
  let totalScheduledSeconds = 0;
  let startWallMs = 0;
  let endTimer = null;
  let oddTrailingByte = null;

  const safeRate = Math.max(0.5, Math.min(1.5, Number(playbackRate) || 1.0));

  function clearEndTimer() {
    if (endTimer) {
      clearTimeout(endTimer);
      endTimer = null;
    }
  }

  function fireEnd() {
    if (ended) return;
    ended = true;
    clearEndTimer();
    onEnd?.();
  }

  function scheduleEndCheck() {
    clearEndTimer();
    if (!finishedReceiving || ended || stopped) return;
    if (!ctx || totalScheduledSeconds <= 0) {
      fireEnd();
      return;
    }
    const remainingSec = Math.max(0, nextPlayTime - ctx.currentTime);
    endTimer = setTimeout(() => {
      if (!stopped && activeSources.size === 0) {
        fireEnd();
      } else if (!stopped) {
        scheduleEndCheck();
      }
    }, Math.ceil(remainingSec * 1000) + 60);
  }

  function getProgress() {
    const playedSeconds =
      started && ctx && playbackOriginCtxTime > 0
        ? Math.max(0, Math.min(totalScheduledSeconds, (ctx.currentTime - playbackOriginCtxTime) * safeRate))
        : 0;
    const ratio = totalScheduledSeconds > 0 ? Math.max(0, Math.min(1, playedSeconds / totalScheduledSeconds)) : 0;
    return {
      wasPlaying: activeSources.size > 0 || (started && !ended && ctx && ctx.currentTime < nextPlayTime),
      playedSeconds,
      totalScheduledSeconds,
      ratio,
      currentTime: playedSeconds,
      duration: totalScheduledSeconds,
    };
  }

  function enqueuePcm(chunk, mimeType = '') {
    if (stopped || !ctx) return false;
    let bytes = chunk instanceof Uint8Array ? chunk : base64ToBytes(chunk);
    if (!bytes || bytes.byteLength === 0) return false;

    if (mimeType) {
      currentSampleRate = parsePcmSampleRate(mimeType, currentSampleRate);
    }

    // If a WAV container somehow slipped into the first chunk, strip its 44-byte RIFF header
    if (rawChunks.length === 0 && hasRiffHeader(bytes) && bytes.byteLength > 44) {
      bytes = bytes.subarray(44);
    }

    // Filter empty or <=4-byte all-zero leading chunks before TTFA & scheduling
    if (!firstAudioFired && isZeroOrTinyPcmChunk(bytes, true)) {
      return false;
    }

    // Re-align odd byte boundaries across streamed network chunks
    if (oddTrailingByte !== null) {
      const merged = new Uint8Array(1 + bytes.byteLength);
      merged[0] = oddTrailingByte;
      merged.set(bytes, 1);
      bytes = merged;
      oddTrailingByte = null;
    }
    if (bytes.byteLength % 2 === 1) {
      oddTrailingByte = bytes[bytes.byteLength - 1];
      bytes = bytes.subarray(0, bytes.byteLength - 1);
    }
    if (bytes.byteLength < 2) return false;

    // Copy into standalone slice for caching (avoids retaining huge parent ArrayBuffers)
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    rawChunks.push(copy);

    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const floats = int16LeBytesToFloat32(copy);
    if (floats.length === 0) return false;

    const audioBuf = ctx.createBuffer(1, floats.length, currentSampleRate);
    audioBuf.getChannelData(0).set(floats);

    const src = ctx.createBufferSource();
    src.buffer = audioBuf;
    src.playbackRate.value = safeRate;
    src.connect(ctx.destination);

    const nowCtx = ctx.currentTime;
    if (!started) {
      started = true;
      startWallMs = nowMs();
      nextPlayTime = nowCtx + jitterBufferSec;
      playbackOriginCtxTime = nextPlayTime;
    } else if (nextPlayTime < nowCtx + 0.02) {
      nextPlayTime = nowCtx + 0.04;
    }

    const startAt = nextPlayTime;
    const chunkDur = audioBuf.duration / safeRate;
    nextPlayTime += chunkDur;
    totalScheduledSeconds += audioBuf.duration;

    activeSources.add(src);
    src.onended = () => {
      activeSources.delete(src);
      if (finishedReceiving && activeSources.size === 0 && !stopped) {
        fireEnd();
      }
    };

    try {
      src.start(startAt);
    } catch {
      activeSources.delete(src);
      return false;
    }

    if (!firstAudioFired) {
      firstAudioFired = true;
      onFirstAudio?.({
        firstAudioWallMs: nowMs(),
        jitterBufferMs: Math.round(jitterBufferSec * 1000),
      });
    }
    if (finishedReceiving) {
      scheduleEndCheck();
    }
    return true;
  }

  function finish() {
    finishedReceiving = true;
    if (stopped) return;
    if (!started && activeSources.size === 0) {
      fireEnd();
      return;
    }
    scheduleEndCheck();
  }

  function stopAndFlush() {
    const progress = getProgress();
    stopped = true;
    ended = true;
    clearEndTimer();
    for (const src of activeSources) {
      try {
        src.onended = null;
        src.stop(0);
        src.disconnect();
      } catch {}
    }
    activeSources.clear();
    return progress;
  }

  function getAccumulatedWavBuffer() {
    if (rawChunks.length === 0) return null;
    return pcmChunksToWavBuffer(rawChunks, currentSampleRate);
  }

  function getTotalChunks() {
    return rawChunks.length;
  }

  function getStartWallMs() {
    return startWallMs;
  }

  return {
    enqueuePcm,
    finish,
    stopAndFlush,
    getProgress,
    getAccumulatedWavBuffer,
    getTotalChunks,
    getStartWallMs,
    getSampleRate: () => currentSampleRate,
    hasAudioContext: () => Boolean(ctx),
  };
}
