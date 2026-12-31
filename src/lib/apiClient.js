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

export async function callServerTeacherChat({ idToken, geminiKey = '', payload }) {
  const resp = await fetch('/api/teacher/chat', {
    method: 'POST',
    headers: await buildHeaders({ idToken, geminiKey }),
    body: JSON.stringify(payload),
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

export async function callServerTeacherTts({ idToken, geminiKey = '', text, voiceName, style, turnId = '', arabicOnly = false }) {
  const resp = await fetch('/api/teacher/tts', {
    method: 'POST',
    headers: await buildHeaders({ idToken, geminiKey }),
    body: JSON.stringify({
      text,
      voiceName,
      style,
      turnId,
      arabicOnly,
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
