export const FREE_TURNS_LIMIT = 30;

async function buildHeaders({ idToken = '', geminiKey = '' } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;
  if (geminiKey) headers['x-gemini-api-key'] = String(geminiKey).trim();
  return headers;
}

export async function fetchServerQuota(idToken) {
  if (!idToken) return { ok: false, status: 0, error: 'NO_AUTH_TOKEN' };
  try {
    const resp = await fetch('/api/quota', {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}` },
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        error: data?.error || `HTTP_${resp.status}`,
        message: data?.message || '',
      };
    }
    return {
      ok: true,
      status: resp.status,
      freeTurnsLimit: Number(data?.freeTurnsLimit) || FREE_TURNS_LIMIT,
      freeTurnsUsed: Math.max(0, Number(data?.freeTurnsUsed) || 0),
      remaining: Math.max(0, Number(data?.remaining ?? FREE_TURNS_LIMIT)),
      role: data?.role || 'learner',
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err?.message || 'NETWORK_ERROR',
    };
  }
}

export async function callServerTeacherChat({ idToken, geminiKey = '', payload, signal = null }) {
  const resp = await fetch('/api/teacher/chat', {
    method: 'POST',
    headers: await buildHeaders({ idToken, geminiKey }),
    body: JSON.stringify(payload),
    ...(signal ? { signal } : {}),
  });
  const data = await resp.json().catch(() => ({}));
  if (resp.status === 402 || data?.error === 'FREE_QUOTA_EXHAUSTED') {
    return {
      ok: false,
      quotaExhausted: true,
      status: 402,
      quota: {
        freeTurnsLimit: Number(data?.freeTurnsLimit) || FREE_TURNS_LIMIT,
        freeTurnsUsed: Number(data?.freeTurnsUsed) || FREE_TURNS_LIMIT,
        remaining: 0,
      },
      error: 'FREE_QUOTA_EXHAUSTED',
    };
  }
  if (resp.status === 422 || data?.error === 'AUDIO_UNCLEAR') {
    return {
      ok: false,
      audioUnclear: true,
      status: 422,
      quotaCharged: false,
      message: data?.message || 'শুরুটা পরিষ্কার শোনা যায়নি — একটু থেমে আরেকবার বলুন।',
      error: 'AUDIO_UNCLEAR',
    };
  }
  if (!resp.ok) {
    return {
      ok: false,
      status: resp.status,
      error: data?.error || data?.message || `HTTP ${resp.status}`,
      quota: data?.quota || null,
    };
  }
  return { ok: true, status: resp.status, ...data };
}

export async function callServerTeacherTts({
  idToken,
  geminiKey = '',
  text,
  voiceName,
  style,
  turnId = '',
  arabicOnly = false,
  ttsModel = '',
}) {
  const resp = await fetch('/api/teacher/tts', {
    method: 'POST',
    headers: await buildHeaders({ idToken, geminiKey }),
    body: JSON.stringify({
      text,
      voiceName,
      style,
      turnId,
      arabicOnly,
      ttsModel,
    }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    return {
      ok: false,
      status: resp.status,
      error: data?.error || `HTTP ${resp.status}`,
    };
  }
  return {
    ok: Boolean(data?.ok && data?.base64),
    base64: data?.base64 || '',
    mimeType: data?.mimeType || 'audio/wav',
    model: data?.model || '',
    ttsMs: Number(data?.ttsMs) || 0,
    status: resp.status,
  };
}

/**
 * Streams headerless 24 kHz 16-bit LE mono PCM chunks from /api/teacher/tts-stream (NDJSON).
 */
export async function callServerTeacherTtsStream({
  idToken,
  geminiKey = '',
  text,
  voiceName,
  style,
  turnId = '',
  arabicOnly = false,
  ttsModel = '',
  signal,
  onChunk,
}) {
  const resp = await fetch('/api/teacher/tts-stream', {
    method: 'POST',
    headers: await buildHeaders({ idToken, geminiKey }),
    body: JSON.stringify({
      text,
      voiceName,
      style,
      turnId,
      arabicOnly,
      ttsModel,
    }),
    signal,
  });

  if (!resp.ok || !resp.body) {
    const data = await resp.json().catch(() => ({}));
    return {
      ok: false,
      status: resp.status,
      error: data?.error || `HTTP ${resp.status}`,
    };
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let chunkCount = 0;
  let lastModel = '';
  let doneEvent = null;
  let errEvent = null;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let evt;
        try {
          evt = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (evt.t === 'chunk' && evt.b64) {
          chunkCount += 1;
          lastModel = evt.model || lastModel;
          onChunk?.({ base64: evt.b64, mimeType: evt.mime || 'audio/l16;codec=pcm;rate=24000', model: lastModel });
        } else if (evt.t === 'done') {
          doneEvent = evt;
        } else if (evt.t === 'error') {
          errEvent = evt;
        }
      }
    }
    if (buffer.trim()) {
      try {
        const evt = JSON.parse(buffer.trim());
        if (evt.t === 'chunk' && evt.b64) {
          chunkCount += 1;
          lastModel = evt.model || lastModel;
          onChunk?.({ base64: evt.b64, mimeType: evt.mime || 'audio/l16;codec=pcm;rate=24000', model: lastModel });
        } else if (evt.t === 'done') doneEvent = evt;
        else if (evt.t === 'error') errEvent = evt;
      } catch {}
    }
  } catch (e) {
    if (signal?.aborted || e?.name === 'AbortError') {
      return { ok: false, aborted: true, status: 499, error: 'Aborted' };
    }
    return { ok: false, status: 0, error: e?.message || 'STREAM_READ_FAILED' };
  }

  if (chunkCount > 0) {
    return {
      ok: true,
      model: doneEvent?.model || lastModel,
      ttsMs: Number(doneEvent?.ttsMs) || 0,
      chunkCount,
      status: 200,
    };
  }
  return {
    ok: false,
    status: Number(errEvent?.status) || 502,
    error: errEvent?.error || 'TTS_STREAM_EMPTY',
  };
}
