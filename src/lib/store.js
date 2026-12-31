import {
  collection,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  getDocs,
} from 'firebase/firestore';
import { db, OperationType, handleFirestoreError } from './firebase';
import { DEFAULT_SPACE_ID } from '../languagePacks/registry';

export function generateClientId(prefix = 'id') {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}_${crypto.randomUUID()}`;
    }
  } catch {}
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function utf8ByteLength(ch) {
  if (utf8Encoder) return utf8Encoder.encode(ch).length;
  return encodeURIComponent(ch).replace(/%[A-F\d]{2}/gi, 'U').length;
}

/**
 * Truncates a string to at most `maxBytes` UTF-8 bytes without splitting
 * surrogate pairs or multi-byte Bengali/Arabic code points.
 * Because every UTF-8 code point uses >= 1 byte, this also guarantees
 * code-point count and UTF-16 `.length` remain <= `maxBytes`.
 */
export function truncateUtf8Bytes(value, maxBytes) {
  const limitBytes = Math.max(0, Math.floor(Number(maxBytes) || 0));
  const str = String(value ?? '').trim();
  if (!str || limitBytes === 0) return '';
  if (str.length * 4 <= limitBytes) return str;

  let totalBytes = 0;
  let out = '';
  for (const ch of str) {
    const size = utf8ByteLength(ch);
    if (totalBytes + size > limitBytes) break;
    out += ch;
    totalBytes += size;
  }
  return out.trimEnd();
}

export function sanitizeStringList(arr, maxItems, maxBytes) {
  return Array.isArray(arr)
    ? arr
        .map((item) => truncateUtf8Bytes(item, maxBytes))
        .filter(Boolean)
        .slice(0, maxItems)
    : [];
}

function sanitizeSpaceEntry(entry) {
  const src = entry && typeof entry === 'object' ? entry : {};
  const clean = {};
  if ('learnerHarness' in src && src.learnerHarness && typeof src.learnerHarness === 'object') {
    clean.learnerHarness = sanitizeLearnerHarness(src.learnerHarness);
  }
  if ('teacherMemorySummary' in src) {
    clean.teacherMemorySummary = truncateUtf8Bytes(src.teacherMemorySummary, 230);
  }
  if ('recentCorrections' in src) {
    clean.recentCorrections = sanitizeStringList(src.recentCorrections, 4, 165);
  }
  if ('unresolvedQuestions' in src) {
    clean.unresolvedQuestions = sanitizeStringList(src.unresolvedQuestions, 3, 165);
  }
  if ('currentDay' in src && src.currentDay != null) {
    clean.currentDay = Math.max(1, Math.min(30, Math.round(Number(src.currentDay) || 1)));
  }
  if ('confidenceScore' in src && src.confidenceScore != null) {
    const score = Number(src.confidenceScore);
    clean.confidenceScore = Number.isFinite(score) ? Math.max(0, Math.min(100, score)) : 12;
  }
  if ('updatedAt' in src && src.updatedAt != null) {
    const ts = Number(src.updatedAt);
    clean.updatedAt = Number.isFinite(ts) && ts >= 0 ? Math.min(9999999999999, Math.round(ts)) : Date.now();
  }
  return clean;
}

function sanitizeProfilePayload(data) {
  const clean = { ...data };
  if ('displayName' in clean) clean.displayName = truncateUtf8Bytes(clean.displayName, 72) || 'বন্ধু';
  if ('workContext' in clean) clean.workContext = truncateUtf8Bytes(clean.workContext, 180);
  if ('mainChallenge' in clean) clean.mainChallenge = truncateUtf8Bytes(clean.mainChallenge, 72);
  if ('lastStudyDate' in clean) clean.lastStudyDate = truncateUtf8Bytes(clean.lastStudyDate, 20);
  if ('teacherMemory' in clean) clean.teacherMemory = truncateUtf8Bytes(clean.teacherMemory, 540);
  if ('teacherMemorySummary' in clean) {
    clean.teacherMemorySummary = truncateUtf8Bytes(clean.teacherMemorySummary, 230);
  }
  if ('recentCorrections' in clean) {
    clean.recentCorrections = sanitizeStringList(clean.recentCorrections, 4, 165);
  }
  if ('unresolvedQuestions' in clean) {
    clean.unresolvedQuestions = sanitizeStringList(clean.unresolvedQuestions, 3, 165);
  }
  if ('learnerHarness' in clean && clean.learnerHarness && typeof clean.learnerHarness === 'object') {
    clean.learnerHarness = sanitizeLearnerHarness(clean.learnerHarness);
  }
  if ('currentDay' in clean && clean.currentDay != null) {
    clean.currentDay = Math.max(1, Math.min(30, Math.round(Number(clean.currentDay) || 1)));
  }
  if ('dailyMinutes' in clean && clean.dailyMinutes != null) {
    clean.dailyMinutes = Math.max(5, Math.min(180, Math.round(Number(clean.dailyMinutes) || 20)));
  }
  if ('daysUntilTravel' in clean && clean.daysUntilTravel != null) {
    const days = Number(clean.daysUntilTravel);
    clean.daysUntilTravel = Number.isFinite(days) ? Math.max(0, Math.min(365, Math.round(days))) : 30;
  }
  if ('streakDays' in clean && clean.streakDays != null) {
    clean.streakDays = Math.max(0, Math.min(5000, Math.round(Number(clean.streakDays) || 0)));
  }
  if ('confidenceScore' in clean && clean.confidenceScore != null) {
    const score = Number(clean.confidenceScore);
    clean.confidenceScore = Number.isFinite(score) ? Math.max(0, Math.min(100, score)) : 12;
  }
  if ('spaces' in clean && clean.spaces && typeof clean.spaces === 'object') {
    const nextSpaces = {};
    for (const [k, v] of Object.entries(clean.spaces).slice(0, 6)) {
      if (/^[a-z0-9][a-z0-9_-]*$/.test(k) && k.length <= 40 && v && typeof v === 'object') {
        nextSpaces[k] = sanitizeSpaceEntry(v);
      }
    }
    clean.spaces = nextSpaces;
  }
  return clean;
}

export async function getLearnerProfile(uid) {
  const path = `learnerProfiles/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'learnerProfiles', uid));
    return snap.exists() ? snap.data() : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveLearnerProfile(uid, data) {
  const path = `learnerProfiles/${uid}`;
  try {
    const payload = sanitizeProfilePayload({
      ...data,
      ownerId: uid,
      updatedAt: Date.now(),
    });
    await setDoc(doc(db, 'learnerProfiles', uid), payload, { merge: true });
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export function sanitizeLearnerHarness(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    weakSounds: sanitizeStringList(src.weakSounds, 6, 72),
    masteredPatterns: sanitizeStringList(src.masteredPatterns, 8, 72),
    learningStyleNotes: truncateUtf8Bytes(src.learningStyleNotes, 180),
    nextSessionFocus: truncateUtf8Bytes(src.nextSessionFocus, 180),
    personalGuardrails: sanitizeStringList(src.personalGuardrails, 4, 108),
    updatedAt: Date.now(),
  };
}

/**
 * Merges structured memory updates without blindly overwriting teacherMemory!
 */
export function mergeStructuredMemory(profile, { spaceId = DEFAULT_SPACE_ID, teacherMemoryNote = '', recentCorrection = '', unresolvedQuestion = '' } = {}) {
  const existingSpace = profile?.spaces?.[spaceId] || {};
  const prevSummary =
    existingSpace.teacherMemorySummary ||
    profile?.teacherMemorySummary ||
    profile?.teacherMemory ||
    '';

  const prevCorrections = sanitizeStringList(
    existingSpace.recentCorrections || profile?.recentCorrections || [],
    4,
    165
  );
  const cleanCorrection = truncateUtf8Bytes(recentCorrection, 165);
  const nextCorrections = cleanCorrection
    ? [cleanCorrection, ...prevCorrections.filter((c) => c !== cleanCorrection)].slice(0, 4)
    : prevCorrections;

  const prevQuestions = sanitizeStringList(
    existingSpace.unresolvedQuestions || profile?.unresolvedQuestions || [],
    3,
    165
  );
  const cleanQuestion = truncateUtf8Bytes(unresolvedQuestion, 165);
  const nextQuestions = cleanQuestion
    ? [cleanQuestion, ...prevQuestions.filter((q) => q !== cleanQuestion)].slice(0, 3)
    : prevQuestions;

  const nextSummary = truncateUtf8Bytes(teacherMemoryNote || prevSummary || '', 230);

  return {
    teacherMemorySummary: nextSummary,
    recentCorrections: nextCorrections,
    unresolvedQuestions: nextQuestions,
    spacePatch: {
      ...sanitizeSpaceEntry(existingSpace),
      teacherMemorySummary: nextSummary,
      recentCorrections: nextCorrections,
      unresolvedQuestions: nextQuestions,
      updatedAt: Date.now(),
    },
  };
}

export async function saveLearnerHarness(uid, rawHarness, spaceId = DEFAULT_SPACE_ID) {
  const sanitized = sanitizeLearnerHarness(rawHarness);
  await saveLearnerProfile(uid, {
    learnerHarness: sanitized,
    spaces: {
      [spaceId]: {
        learnerHarness: sanitized,
        updatedAt: Date.now(),
      },
    },
  });
  return sanitized;
}

export function subscribePhraseProgress(uid, onData, spaceId = DEFAULT_SPACE_ID) {
  const path = 'phraseProgress';
  const q = query(collection(db, path), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snap) => {
      const map = {};
      snap.forEach((d) => {
        const val = d.data();
        const itemSpace = val?.spaceId || DEFAULT_SPACE_ID;
        if (val?.phraseId && itemSpace === spaceId) {
          map[val.phraseId] = { id: d.id, ...val };
        }
      });
      onData(map);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path)
  );
}

export async function upsertPhraseProgress(
  uid,
  { phraseId, dayNumber, status, score, mistakeNote, existing, spaceId = DEFAULT_SPACE_ID, turnId = '' }
) {
  const docId = `${uid}_${phraseId}`;
  const path = `phraseProgress/${docId}`;
  try {
    const now = Date.now();
    // Idempotency guard: never double-count attempts if retrying the same turnId
    const isDuplicateTurn = Boolean(turnId && existing?.lastAttemptTurnId === turnId);
    const prevAttempts = Number(existing?.attempts || 0);
    const prevCorrect = Number(existing?.correctCount || 0);
    const isGood = status === 'mastered';
    const nextIntervalMs =
      status === 'mastered'
        ? 3 * 24 * 60 * 60 * 1000
        : status === 'learning'
        ? 12 * 60 * 60 * 1000
        : 2 * 60 * 60 * 1000;

    const payload = {
      ownerId: uid,
      spaceId: spaceId || DEFAULT_SPACE_ID,
      phraseId,
      dayNumber: Math.max(1, Math.min(30, Math.round(Number(dayNumber) || 1))),
      status,
      attempts: Math.round(isDuplicateTurn ? prevAttempts : prevAttempts + 1),
      correctCount: Math.round(
        Math.min(
          isDuplicateTurn ? prevAttempts : prevAttempts + 1,
          isDuplicateTurn ? prevCorrect : prevCorrect + (isGood ? 1 : 0)
        )
      ),
      lastScore: Math.max(0, Math.min(100, Math.round(Number(score) || 0))),
      mistakeNote: truncateUtf8Bytes(mistakeNote, 230),
      nextReviewAt: now + nextIntervalMs,
      updatedAt: now,
      ...(turnId ? { lastAttemptTurnId: truncateUtf8Bytes(turnId, 96) } : {}),
    };
    await setDoc(doc(db, 'phraseProgress', docId), payload, { merge: true });
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function logPracticeSession(uid, session) {
  const sessionId = session?.id || generateClientId('sess');
  const path = `practiceSessions/${sessionId}`;
  try {
    const payload = {
      ownerId: uid,
      spaceId: session.spaceId || DEFAULT_SPACE_ID,
      dayNumber: Math.max(1, Math.min(30, Math.round(Number(session.dayNumber) || 1))),
      topic: truncateUtf8Bytes(session.topic, 110),
      mode: session.mode || 'voice_lesson',
      durationMinutes: Math.max(1, Math.min(300, Math.round(Number(session.durationMinutes) || 1))),
      practicedCount: Math.max(0, Math.min(500, Math.round(Number(session.practicedCount) || 0))),
      masteredCount: Math.max(0, Math.min(500, Math.round(Number(session.masteredCount) || 0))),
      weakPhrases: sanitizeStringList(session.weakPhrases || [], 10, 100),
      teacherFeedback: truncateUtf8Bytes(session.teacherFeedback, 370),
      createdAt: Number(session.createdAt) || Date.now(),
    };
    // Idempotent setDoc prevents duplicate session logs on retry
    await setDoc(doc(db, 'practiceSessions', sessionId), payload, { merge: false });
    return { id: sessionId, ...payload };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export function subscribeRecentSessions(uid, onData, spaceId = DEFAULT_SPACE_ID) {
  const path = 'practiceSessions';
  const q = query(
    collection(db, path),
    where('ownerId', '==', uid),
    orderBy('createdAt', 'desc'),
    limit(20)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = [];
      snap.forEach((d) => {
        const val = d.data();
        if ((val?.spaceId || DEFAULT_SPACE_ID) === spaceId) {
          items.push({ id: d.id, ...val });
        }
      });
      onData(items);
    },
    (err) => {
      console.warn('Session listener fallback:', err.message);
      const q2 = query(collection(db, path), where('ownerId', '==', uid), limit(20));
      getDocs(q2)
        .then((s2) => {
          const items = [];
          s2.forEach((d) => {
            const val = d.data();
            if ((val?.spaceId || DEFAULT_SPACE_ID) === spaceId) {
              items.push({ id: d.id, ...val });
            }
          });
          items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
          onData(items);
        })
        .catch((e2) => handleFirestoreError(e2, OperationType.LIST, path));
    }
  );
}

function sanitizeWordBreakdown(arr) {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((w) => w && (w.ar || w.meaning))
    .slice(0, 10)
    .map((w) => ({
      ar: truncateUtf8Bytes(w.ar, 54),
      arPlain: truncateUtf8Bytes(w.arPlain, 54),
      bn: truncateUtf8Bytes(w.bn, 54),
      meaning: truncateUtf8Bytes(w.meaning, 72),
    }));
}

export async function saveChatTurn(uid, turn) {
  const turnId = turn?.id || generateClientId(turn?.role === 'user' ? 'u' : 'a');
  const path = `chatTurns/${turnId}`;
  try {
    const allowedStatuses = new Set(['pending', 'delivered', 'interrupted', 'failed']);
    const allowedEngines = new Set(['gemini', 'builtin', 'user']);
    const turnStatus = allowedStatuses.has(turn?.turnStatus) ? turn.turnStatus : 'delivered';
    const fallbackEngine = turn?.role === 'user' ? 'user' : 'builtin';
    const engineMode = allowedEngines.has(turn?.engineMode) ? turn.engineMode : fallbackEngine;
    const breakdown = sanitizeWordBreakdown(turn?.wordBreakdown);
    const hasHeard = typeof turn?.heardRatio === 'number' && Number.isFinite(turn.heardRatio);
    const payload = {
      ownerId: uid,
      spaceId: turn.spaceId || DEFAULT_SPACE_ID,
      dayNumber: Math.max(1, Math.min(30, Math.round(Number(turn.dayNumber) || 1))),
      role: turn.role === 'user' ? 'user' : 'assistant',
      // Keep banglaText clean — NEVER flatten wordBreakdown into banglaText!
      banglaText: truncateUtf8Bytes(turn.banglaText || '...', 1400) || '...',
      arabicHarakat: truncateUtf8Bytes(turn.arabicHarakat, 360),
      arabicPlain: truncateUtf8Bytes(turn.arabicPlain, 360),
      banglaPronunciation: truncateUtf8Bytes(turn.banglaPronunciation, 360),
      banglaMeaning: truncateUtf8Bytes(turn.banglaMeaning, 360),
      dialectNote: truncateUtf8Bytes(turn.dialectNote, 450),
      engineMode,
      turnStatus,
      createdAt: Number(turn.createdAt) || Date.now(),
      ...(breakdown.length > 0 ? { wordBreakdown: breakdown } : {}),
      ...(hasHeard
        ? { heardRatio: Math.max(0, Math.min(1, Number(turn.heardRatio.toFixed(2)))) }
        : {}),
    };
    // Idempotent setDoc prevents duplicate chat turns on retry
    await setDoc(doc(db, 'chatTurns', turnId), payload, { merge: true });
    return { id: turnId, ...payload };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updateChatTurnStatus(uid, turnId, { turnStatus, heardRatio } = {}) {
  if (!uid || !turnId) return;
  const path = `chatTurns/${turnId}`;
  try {
    const allowed = new Set(['pending', 'delivered', 'interrupted', 'failed']);
    if (!allowed.has(turnStatus)) return;
    const patch = { turnStatus };
    if (typeof heardRatio === 'number' && Number.isFinite(heardRatio)) {
      patch.heardRatio = Math.max(0, Math.min(1, Number(heardRatio.toFixed(2))));
    }
    await updateDoc(doc(db, 'chatTurns', turnId), patch);
  } catch {
    // Best-effort status update
  }
}

export async function loadRecentChatTurns(uid, dayNumber, spaceId = DEFAULT_SPACE_ID) {
  const path = 'chatTurns';
  try {
    const q = query(collection(db, path), where('ownerId', '==', uid), limit(150));
    const snap = await getDocs(q);
    const all = [];
    snap.forEach((d) => {
      const val = d.data();
      if ((val?.spaceId || DEFAULT_SPACE_ID) === spaceId) {
        all.push({ id: d.id, ...val });
      }
    });
    all.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    if (dayNumber) {
      return all.filter((t) => t.dayNumber === Number(dayNumber)).slice(-30);
    }
    return all.slice(-30);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
    return [];
  }
}

export function getTodayISO() {
  const d = new Date();
  return d.toISOString().slice(0, 10);
}

export function computeUpdatedStreak(lastStudyDate, currentStreak = 0) {
  const today = getTodayISO();
  if (!lastStudyDate) return 1;
  if (lastStudyDate === today) return Math.max(1, currentStreak);
  const last = new Date(lastStudyDate + 'T00:00:00Z');
  const now = new Date(today + 'T00:00:00Z');
  const diffDays = Math.round((now - last) / (24 * 60 * 60 * 1000));
  if (diffDays === 1) return Math.max(1, currentStreak) + 1;
  return 1;
}
