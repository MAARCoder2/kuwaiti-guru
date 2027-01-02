// Deterministic IELTS Speaking Band Scoring & Compact Persistence Helpers
// Zero DOM / Node-only imports so both frontend and tests can import cleanly.

export const IELTS_DISCLAIMER_BN = 'এই ব্যান্ড স্কোরগুলো প্র্যাকটিস এস্টিমেট — অফিসিয়াল IELTS রেজাল্ট নয়।';
export const IELTS_REPORTS_STORAGE_PREFIX = 'ielts_mock_reports_v1_';
export const MAX_LOCAL_IELTS_REPORTS = 25;

const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

export function utf8Length(str = '') {
  const s = String(str ?? '');
  if (utf8Encoder) return utf8Encoder.encode(s).length;
  return encodeURIComponent(s).replace(/%[A-F\d]{2}/gi, 'U').length;
}

/**
 * Clamps a single IELTS criterion score to [1.0, 9.0] rounded to nearest 0.5 step.
 */
export function clampCriterionBand(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 5.5;
  const clamped = Math.max(1.0, Math.min(9.0, n));
  return Math.round(clamped * 2) / 2;
}

/**
 * Official IELTS Speaking overall band calculation & rounding:
 *  - Average all 4 criteria: (fc + lr + gra + p) / 4
 *  - decimal < 0.25  -> .0
 *  - 0.25 <= d < 0.75 -> .5
 *  - d >= 0.75       -> next whole integer
 */
export function computeIeltsOverallBand(fc, lr, gra, p) {
  const c1 = clampCriterionBand(fc);
  const c2 = clampCriterionBand(lr);
  const c3 = clampCriterionBand(gra);
  const c4 = clampCriterionBand(p);
  const avg = (c1 + c2 + c3 + c4) / 4;
  const whole = Math.floor(avg);
  const dec = avg - whole;
  if (dec < 0.25) return whole;
  if (dec < 0.75) return whole + 0.5;
  return Math.min(9, whole + 1);
}

/**
 * Normalizes a raw LLM mock evaluation JSON into a deterministic, UI-safe Band Report.
 * NEVER trusts an LLM-provided overall band — always computes via computeIeltsOverallBand().
 */
export function normalizeIeltsReport(raw = {}, meta = {}) {
  const normCrit = (c = {}) => ({
    band: clampCriterionBand(c?.band ?? 5.5),
    evidence: String(c?.evidence || '').trim().slice(0, 220),
    fixBn: String(c?.fixBn || '').trim().slice(0, 260),
    fixEn: String(c?.fixEn || '').trim().slice(0, 220),
  });

  const fluencyCoherence = normCrit(raw?.fluencyCoherence);
  const lexicalResource = normCrit(raw?.lexicalResource);
  const grammaticalRange = normCrit(raw?.grammaticalRange);
  const pronunciation = normCrit(raw?.pronunciation);
  const overallBand = computeIeltsOverallBand(
    fluencyCoherence.band,
    lexicalResource.band,
    grammaticalRange.band,
    pronunciation.band
  );

  return {
    id: meta.id || `ielts_${Date.now()}`,
    createdAt: Number(meta.createdAt) || Date.now(),
    mockType: meta.mockType === 'full_mock' ? 'full_mock' : 'taster',
    accent: ['british', 'american', 'australian'].includes(meta.accent) ? meta.accent : 'british',
    targetBand: Number(meta.targetBand) || 7.0,
    topic: String(meta.topic || 'IELTS Speaking Mock').slice(0, 110),
    overallBand,
    fluencyCoherence,
    lexicalResource,
    grammaticalRange,
    pronunciation,
    templateWarning: String(raw?.templateWarning || '').trim().slice(0, 260),
    topStrengthBn: String(raw?.topStrengthBn || '').trim().slice(0, 220),
    nextWeekFocusBn: String(raw?.nextWeekFocusBn || '').trim().slice(0, 220),
    transcripts: Array.isArray(meta.transcripts)
      ? meta.transcripts.slice(-24).map((t) => ({
          role: t.role === 'user' ? 'user' : 'examiner',
          part: Number(t.part) || 1,
          text: String(t.text || '').slice(0, 500),
        }))
      : [],
    disclaimer: IELTS_DISCLAIMER_BN,
  };
}

/**
 * Serializes a compact JSON summary strictly <= 380 UTF-8 bytes
 * so it fits Firestore practiceSessions.teacherFeedback WITHOUT changing firestore.rules!
 */
export function serializeCompactIeltsReport(report = {}) {
  const payload = {
    t: 'ielts',
    v: 1,
    o: Number(report.overallBand) || 0,
    fc: Number(report.fluencyCoherence?.band) || 0,
    lr: Number(report.lexicalResource?.band) || 0,
    gr: Number(report.grammaticalRange?.band) || 0,
    pr: Number(report.pronunciation?.band) || 0,
    m: report.mockType === 'full_mock' ? 'full' : 'taste',
    a: report.accent === 'american' ? 'us' : report.accent === 'australian' ? 'au' : 'uk',
    ts: Number(report.createdAt) || Date.now(),
  };
  let json = JSON.stringify(payload);
  if (utf8Length(json) > 380) {
    delete payload.a;
    json = JSON.stringify(payload);
  }
  return json.slice(0, 380);
}

export function parseCompactIeltsReport(str = '') {
  try {
    const obj = JSON.parse(String(str || ''));
    if (obj?.t === 'ielts') return obj;
  } catch {}
  return null;
}

export function saveLocalIeltsReport(uid, report) {
  if (!uid || !report || typeof localStorage === 'undefined') return [];
  const key = `${IELTS_REPORTS_STORAGE_PREFIX}${uid}`;
  try {
    const prev = loadLocalIeltsReports(uid);
    const deduped = [report, ...prev.filter((r) => r.id !== report.id)].slice(0, MAX_LOCAL_IELTS_REPORTS);
    localStorage.setItem(key, JSON.stringify(deduped));
    return deduped;
  } catch {
    return [];
  }
}

export function loadLocalIeltsReports(uid) {
  if (!uid || typeof localStorage === 'undefined') return [];
  const key = `${IELTS_REPORTS_STORAGE_PREFIX}${uid}`;
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
