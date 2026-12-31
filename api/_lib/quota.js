export const FREE_TURNS_LIMIT = 30;
export const TTS_TICKET_TTL_SECONDS = 120;

function getRedisConfig() {
  const url = String(process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').replace(/\/+$/, '');
  const token = String(process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '').trim();
  return { url, token, configured: Boolean(url && token) };
}

export function isQuotaStoreConfigured() {
  return getRedisConfig().configured;
}

async function redisCommand(commandArgs) {
  const { url, token, configured } = getRedisConfig();
  if (!configured) {
    const err = new Error('QUOTA_STORE_NOT_CONFIGURED');
    err.statusCode = 503;
    throw err;
  }
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(commandArgs),
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    const err = new Error(`Upstash Redis HTTP ${resp.status}: ${text.slice(0, 140)}`);
    err.statusCode = 503;
    throw err;
  }
  const data = await resp.json();
  if (data?.error) {
    const err = new Error(`Upstash Redis error: ${data.error}`);
    err.statusCode = 503;
    throw err;
  }
  return data.result;
}

function usedKey(uid) {
  return `quota:used:${uid}`;
}

function chargedKey(uid, turnId) {
  return `quota:charged:${uid}:${turnId}`;
}

function ttsTicketKey(uid, turnId) {
  return `quota:tts_ticket:${uid}:${turnId}`;
}

function sanitizeTurnId(turnId) {
  return String(turnId || '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 96);
}

/**
 * Reads lifetime free turns used for a uid (NO TTL — strictly lifetime per Google account!).
 */
export async function getQuotaStatus(uid) {
  const raw = await redisCommand(['GET', usedKey(uid)]);
  const used = Math.max(0, Math.min(FREE_TURNS_LIMIT, Number.parseInt(raw || '0', 10) || 0));
  return {
    freeTurnsLimit: FREE_TURNS_LIMIT,
    freeTurnsUsed: used,
    remaining: Math.max(0, FREE_TURNS_LIMIT - used),
  };
}

/**
 * Atomically charges 1 lifetime free turn (capped at 30) AFTER a valid AI response.
 * - Idempotent on turnId (retrying same turnId will NOT double-charge!)
 * - Mints a short-lived one-time TTS ticket (TTL 120s) for /api/teacher/tts
 * - Never sets a TTL on quota:used:{uid}
 */
export async function chargeTurnAtomically(uid, rawTurnId) {
  const turnId = sanitizeTurnId(rawTurnId) || `t_${Date.now()}`;
  const lua = `
    local usedK = KEYS[1]
    local chargedK = KEYS[2]
    local ticketK = KEYS[3]
    local limitVal = tonumber(ARGV[1])
    local ticketTtl = tonumber(ARGV[2])

    local current = tonumber(redis.call('GET', usedK) or '0')
    if redis.call('EXISTS', chargedK) == 1 then
      return { current, 0 }
    end
    if current >= limitVal then
      return { limitVal, -1 }
    end
    local nextVal = current + 1
    redis.call('SET', usedK, tostring(nextVal))
    redis.call('SET', chargedK, '1')
    redis.call('SET', ticketK, '1', 'EX', ticketTtl)
    return { nextVal, 1 }
  `;

  const res = await redisCommand([
    'EVAL',
    lua,
    '3',
    usedKey(uid),
    chargedKey(uid, turnId),
    ttsTicketKey(uid, turnId),
    String(FREE_TURNS_LIMIT),
    String(TTS_TICKET_TTL_SECONDS),
  ]);

  const used = Math.max(0, Math.min(FREE_TURNS_LIMIT, Number(res?.[0]) || 0));
  const code = Number(res?.[1]);
  return {
    charged: code === 1,
    alreadyCharged: code === 0,
    exhausted: code === -1,
    freeTurnsLimit: FREE_TURNS_LIMIT,
    freeTurnsUsed: used,
    remaining: Math.max(0, FREE_TURNS_LIMIT - used),
    turnId,
  };
}

/**
 * Verifies & consumes a valid one-time TTS ticket issued by /api/teacher/chat.
 * Prevents abusing /api/teacher/tts for free after 30/30 lifetime turns!
 */
export async function consumeTtsTicket(uid, rawTurnId) {
  const turnId = sanitizeTurnId(rawTurnId);
  if (!turnId) return false;
  const lua = `
    local ticketK = KEYS[1]
    if redis.call('EXISTS', ticketK) == 1 then
      redis.call('DEL', ticketK)
      return 1
    end
    return 0
  `;
  const res = await redisCommand(['EVAL', lua, '1', ttsTicketKey(uid, turnId)]);
  return Number(res) === 1;
}

/**
 * Restores a consumed TTS ticket ONLY when streaming TTS fails upstream before emitting any audio,
 * so the client's immediate unary /api/teacher/tts fallback can succeed cleanly.
 */
export async function restoreTtsTicket(uid, rawTurnId, ttlSeconds = 60) {
  const turnId = sanitizeTurnId(rawTurnId);
  if (!turnId) return;
  try {
    await redisCommand([
      'SET',
      ttsTicketKey(uid, turnId),
      '1',
      'NX',
      'EX',
      String(Math.max(15, Math.min(120, Math.round(Number(ttlSeconds) || 60)))),
    ]);
  } catch {}
}

function inflightKey(uid) {
  return `quota:inflight:${uid}`;
}

/**
 * Lightweight Redis in-flight guard used when a user approaches the lifetime cap (e.g., >=28/30).
 * Prevents simultaneous double-taps from firing two parallel Gemini calls past 30/30.
 */
export async function acquireInflightGuard(uid, ttlSeconds = 20) {
  const res = await redisCommand([
    'SET',
    inflightKey(uid),
    '1',
    'NX',
    'EX',
    String(Math.max(5, Math.min(60, Math.round(Number(ttlSeconds) || 20)))),
  ]);
  return res === 'OK';
}

export async function releaseInflightGuard(uid) {
  try {
    await redisCommand(['DEL', inflightKey(uid)]);
  } catch {}
}
