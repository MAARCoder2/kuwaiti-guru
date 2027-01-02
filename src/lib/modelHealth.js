// Pure in-memory Gemini model health & cooldown tracker.
// Zero DOM / Node-only imports so both frontend (src/) and Vercel serverless (api/) can share it.

const cooldownMap = new Map(); // model -> { until: number, reason: string }

export const COOLDOWN_TTL_429_MS = 60000;
export const COOLDOWN_TTL_ERR_MS = 45000;

export function getCooldownTtlForReason(reason = '') {
  const r = String(reason || '').toLowerCase();
  if (r === '429' || r.includes('quota') || r.includes('rate')) {
    return COOLDOWN_TTL_429_MS;
  }
  return COOLDOWN_TTL_ERR_MS;
}

/**
 * Places a model into temporary cooldown so subsequent turns skip throttled/congested models.
 */
export function markModelCooldown(model, reason = 'error', ttlMs = null, now = Date.now()) {
  const key = String(model || '').trim().toLowerCase();
  if (!key) return;
  const duration = ttlMs != null ? Math.max(1000, Number(ttlMs) || COOLDOWN_TTL_ERR_MS) : getCooldownTtlForReason(reason);
  cooldownMap.set(key, {
    until: now + duration,
    reason: String(reason || 'error').slice(0, 32),
  });
}

export function getModelCooldown(model, now = Date.now()) {
  const key = String(model || '').trim().toLowerCase();
  const entry = cooldownMap.get(key);
  if (!entry) return null;
  if (entry.until <= now) {
    cooldownMap.delete(key);
    return null;
  }
  return entry;
}

export function clearModelCooldowns() {
  cooldownMap.clear();
}

/**
 * Moves non-cooled-down models to the front while preserving priority order.
 * If ALL models are currently in cooldown, returns the original priority order so requests still try.
 */
export function orderModelsByHealth(models = [], now = Date.now()) {
  const list = Array.isArray(models) ? models.filter(Boolean) : [];
  if (list.length <= 1) return list;
  const healthy = [];
  const cooling = [];
  for (const m of list) {
    if (getModelCooldown(m, now)) cooling.push(m);
    else healthy.push(m);
  }
  if (healthy.length === 0) return list;
  return [...healthy, ...cooling];
}
