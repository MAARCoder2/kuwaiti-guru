import {
  collection,
  doc,
  getDoc,
  setDoc,
  addDoc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  getDocs,
} from 'firebase/firestore';
import { db, OperationType, handleFirestoreError } from './firebase';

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

export async function saveLearnerHarness(uid, rawHarness) {
  const sanitized = sanitizeLearnerHarness(rawHarness);
  await saveLearnerProfile(uid, { learnerHarness: sanitized });
  return sanitized;
}

export function subscribePhraseProgress(uid, onData) {
  const path = 'phraseProgress';
  const q = query(collection(db, path), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snap) => {
      const map = {};
      snap.forEach((d) => {
        const val = d.data();
        if (val?.phraseId) {
          map[val.phraseId] = { id: d.id, ...val };
        }
      });
      onData(map);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path)
  );
}

export async function upsertPhraseProgress(uid, { phraseId, dayNumber, status, score, mistakeNote, existing }) {
  const docId = `${uid}_${phraseId}`;
  const path = `phraseProgress/${docId}`;
  try {
    const now = Date.now();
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
      phraseId,
      dayNumber: Number(dayNumber) || 1,
      status,
      attempts: prevAttempts + 1,
      correctCount: prevCorrect + (isGood ? 1 : 0),
      lastScore: Math.max(0, Math.min(100, Math.round(Number(score) || 0))),
      mistakeNote: String(mistakeNote || '').slice(0, 240),
      nextReviewAt: now + nextIntervalMs,
      updatedAt: now,
    };
    await setDoc(doc(db, 'phraseProgress', docId), payload, { merge: true });
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function logPracticeSession(uid, session) {
  const path = 'practiceSessions';
  try {
    const payload = {
      ownerId: uid,
      dayNumber: Number(session.dayNumber) || 1,
      topic: String(session.topic || '').slice(0, 120),
      mode: session.mode || 'voice_lesson',
      durationMinutes: Math.max(1, Math.min(300, Math.round(Number(session.durationMinutes) || 1))),
      practicedCount: Math.max(0, Math.min(500, Math.round(Number(session.practicedCount) || 0))),
      masteredCount: Math.max(0, Math.min(500, Math.round(Number(session.masteredCount) || 0))),
      weakPhrases: Array.isArray(session.weakPhrases) ? session.weakPhrases.slice(0, 10) : [],
      teacherFeedback: String(session.teacherFeedback || '').slice(0, 390),
      createdAt: Date.now(),
    };
    await addDoc(collection(db, path), payload);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export function subscribeRecentSessions(uid, onData) {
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
      snap.forEach((d) => items.push({ id: d.id, ...d.data() }));
      onData(items);
    },
    (err) => {
      // Fallback without orderBy if composite index isn't ready yet
      console.warn('Session listener fallback:', err.message);
      const q2 = query(collection(db, path), where('ownerId', '==', uid), limit(20));
      getDocs(q2)
        .then((s2) => {
          const items = [];
          s2.forEach((d) => items.push({ id: d.id, ...d.data() }));
          items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
          onData(items);
        })
        .catch((e2) => handleFirestoreError(e2, OperationType.LIST, path));
    }
  );
}

export async function saveChatTurn(uid, turn) {
  const path = 'chatTurns';
  try {
    const payload = {
      ownerId: uid,
      dayNumber: Number(turn.dayNumber) || 1,
      role: turn.role === 'user' ? 'user' : 'assistant',
      banglaText: String(turn.banglaText || '').slice(0, 1450),
      arabicHarakat: String(turn.arabicHarakat || '').slice(0, 380),
      arabicPlain: String(turn.arabicPlain || '').slice(0, 380),
      banglaPronunciation: String(turn.banglaPronunciation || '').slice(0, 380),
      banglaMeaning: String(turn.banglaMeaning || '').slice(0, 380),
      dialectNote: String(turn.dialectNote || '').slice(0, 480),
      engineMode: turn.engineMode || (turn.role === 'user' ? 'user' : 'builtin'),
      createdAt: Date.now(),
    };
    await addDoc(collection(db, path), payload);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function loadRecentChatTurns(uid, dayNumber) {
  const path = 'chatTurns';
  try {
    const q = query(collection(db, path), where('ownerId', '==', uid), limit(150));
    const snap = await getDocs(q);
    const all = [];
    snap.forEach((d) => all.push({ id: d.id, ...d.data() }));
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
