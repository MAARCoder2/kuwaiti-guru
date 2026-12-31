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
    const payload = {
      ...data,
      ownerId: uid,
      updatedAt: Date.now(),
    };
    await setDoc(doc(db, 'learnerProfiles', uid), payload, { merge: true });
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export function sanitizeLearnerHarness(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const cleanList = (arr, maxItems, maxLen) =>
    Array.isArray(arr)
      ? arr
          .map((item) => String(item ?? '').trim().slice(0, maxLen))
          .filter(Boolean)
          .slice(0, maxItems)
      : [];

  return {
    weakSounds: cleanList(src.weakSounds, 6, 80),
    masteredPatterns: cleanList(src.masteredPatterns, 8, 80),
    learningStyleNotes: String(src.learningStyleNotes || '').trim().slice(0, 200),
    nextSessionFocus: String(src.nextSessionFocus || '').trim().slice(0, 200),
    personalGuardrails: cleanList(src.personalGuardrails, 4, 120),
    updatedAt: Date.now(),
  };
}

export function sanitizeStringList(arr, maxItems, maxLen) {
  return Array.isArray(arr)
    ? arr
        .map((item) => String(item ?? '').trim().slice(0, maxLen))
        .filter(Boolean)
        .slice(0, maxItems)
    : [];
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
    180
  );
  const nextCorrections = recentCorrection
    ? [String(recentCorrection).trim().slice(0, 180), ...prevCorrections.filter((c) => c !== recentCorrection)].slice(0, 4)
    : prevCorrections;

  const prevQuestions = sanitizeStringList(
    existingSpace.unresolvedQuestions || profile?.unresolvedQuestions || [],
    3,
    180
  );
  const nextQuestions = unresolvedQuestion
    ? [String(unresolvedQuestion).trim().slice(0, 180), ...prevQuestions.filter((q) => q !== unresolvedQuestion)].slice(0, 3)
    : prevQuestions;

  const nextSummary = String(teacherMemoryNote || prevSummary || '').trim().slice(0, 240);

  return {
    teacherMemorySummary: nextSummary,
    recentCorrections: nextCorrections,
    unresolvedQuestions: nextQuestions,
    spacePatch: {
      ...existingSpace,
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
      mistakeNote: String(mistakeNote || '').slice(0, 240),
      nextReviewAt: now + nextIntervalMs,
      updatedAt: now,
      ...(turnId ? { lastAttemptTurnId: String(turnId).slice(0, 100) } : {}),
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
      topic: String(session.topic || '').slice(0, 120),
      mode: session.mode || 'voice_lesson',
      durationMinutes: Math.max(1, Math.min(300, Math.round(Number(session.durationMinutes) || 1))),
      practicedCount: Math.max(0, Math.min(500, Math.round(Number(session.practicedCount) || 0))),
      masteredCount: Math.max(0, Math.min(500, Math.round(Number(session.masteredCount) || 0))),
      weakPhrases: Array.isArray(session.weakPhrases) ? session.weakPhrases.slice(0, 10) : [],
      teacherFeedback: String(session.teacherFeedback || '').slice(0, 390),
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
      ar: String(w.ar || '').slice(0, 60),
      arPlain: String(w.arPlain || '').slice(0, 60),
      bn: String(w.bn || '').slice(0, 60),
      meaning: String(w.meaning || '').slice(0, 80),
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
      banglaText: String(turn.banglaText || '...').slice(0, 1450) || '...',
      arabicHarakat: String(turn.arabicHarakat || '').slice(0, 380),
      arabicPlain: String(turn.arabicPlain || '').slice(0, 380),
      banglaPronunciation: String(turn.banglaPronunciation || '').slice(0, 380),
      banglaMeaning: String(turn.banglaMeaning || '').slice(0, 380),
      dialectNote: String(turn.dialectNote || '').slice(0, 480),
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
