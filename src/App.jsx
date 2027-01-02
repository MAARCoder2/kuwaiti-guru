import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { Mic, CalendarDays, RotateCcw, BarChart3, Flame } from 'lucide-react';
import { auth, signOutUser, normalizeLocalhostUrl } from './lib/firebase';
import {
  getLearnerProfile,
  saveLearnerProfile,
  subscribePhraseProgress,
  subscribeRecentSessions,
} from './lib/store';
import { fetchServerQuota } from './lib/apiClient';
import { createCascadeVoiceAdapter } from './lib/voiceAdapter';
import { DEFAULT_SPACE_ID } from './languagePacks/registry';
import WelcomeScreen from './components/WelcomeScreen';
import OnboardingWizard from './components/OnboardingWizard';
import VoiceTeacherView from './components/VoiceTeacherView';
import PlanView from './components/PlanView';
import RevisionView from './components/RevisionView';
import ProgressView from './components/ProgressView';
import SettingsModal from './components/SettingsModal';

const GEMINI_KEY_STORAGE = 'kuwaiti_guru_gemini_key_v1';
const LATENCY_HUD_STORAGE = 'kuwaiti_guru_show_latency_hud_v1';
const SPEED_MODE_STORAGE = 'kuwaiti_guru_speed_mode_v1';
const TTS_MODEL_STORAGE = 'kuwaiti_guru_tts_model_v1';
const VOICE_NAME_STORAGE = 'kuwaiti_guru_voice_name_v1';
const IELTS_ACCENT_STORAGE = 'ielts_accent_v1';
const IELTS_TARGET_BAND_STORAGE = 'ielts_target_band_v1';

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [savingOnboarding, setSavingOnboarding] = useState(false);
  const [onboardingError, setOnboardingError] = useState('');
  const [editingProfile, setEditingProfile] = useState(false);

  const [progressMap, setProgressMap] = useState({});
  const [sessions, setSessions] = useState([]);
  const [activeTab, setActiveTab] = useState('teacher'); // teacher | plan | revision | progress
  const [activeDay, setActiveDay] = useState(1);

  const [showSettings, setShowSettings] = useState(false);
  const [settingsReason, setSettingsReason] = useState('manual'); // 'manual' | 'exhausted' | 'live_requires_key' | 'full_mock_requires_key'
  const [quota, setQuota] = useState(null); // { freeTurnsLimit, freeTurnsUsed, remaining, role }
  const [quotaError, setQuotaError] = useState('');

  const [geminiKey, setGeminiKey] = useState(() => {
    try {
      return localStorage.getItem(GEMINI_KEY_STORAGE) || '';
    } catch {
      return '';
    }
  });
  const [showLatencyHud, setShowLatencyHud] = useState(() => {
    try {
      return localStorage.getItem(LATENCY_HUD_STORAGE) === '1';
    } catch {
      return false;
    }
  });
  const [speedMode, setSpeedMode] = useState(() => {
    try {
      const saved = localStorage.getItem(SPEED_MODE_STORAGE);
      return saved === 'smart' ? 'smart' : 'fast';
    } catch {
      return 'fast';
    }
  });
  const [ttsModel, setTtsModel] = useState(() => {
    try {
      const saved = localStorage.getItem(TTS_MODEL_STORAGE);
      return saved === 'gemini-3.8-flash-lite-tts' ? 'gemini-3.8-flash-lite-tts' : 'gemini-3.8-flash-tts';
    } catch {
      return 'gemini-3.8-flash-tts';
    }
  });
  const [voiceName, setVoiceName] = useState(() => {
    try {
      return localStorage.getItem(VOICE_NAME_STORAGE) || 'Charon';
    } catch {
      return 'Charon';
    }
  });
  const [ieltsAccent, setIeltsAccent] = useState(() => {
    try {
      return localStorage.getItem(IELTS_ACCENT_STORAGE) || 'british';
    } catch {
      return 'british';
    }
  });
  const [ieltsTargetBand, setIeltsTargetBand] = useState(() => {
    try {
      return Number(localStorage.getItem(IELTS_TARGET_BAND_STORAGE)) || 7.0;
    } catch {
      return 7.0;
    }
  });

  const geminiKeyRef = useRef(geminiKey);
  const speedModeRef = useRef(speedMode);
  const ttsModelRef = useRef(ttsModel);
  const voiceNameRef = useRef(voiceName);
  const userRef = useRef(user);
  geminiKeyRef.current = geminiKey;
  speedModeRef.current = speedMode;
  ttsModelRef.current = ttsModel;
  voiceNameRef.current = voiceName;
  userRef.current = user;

  const activeSpaceId = profile?.activeSpaceId || DEFAULT_SPACE_ID;

  const refreshQuota = useCallback(async (targetUser = null) => {
    const u = targetUser || userRef.current;
    if (!u || typeof u.getIdToken !== 'function') return null;
    try {
      const tok = await u.getIdToken();
      const res = await fetchServerQuota(tok);
      if (res?.ok) {
        setQuota({
          freeTurnsLimit: res.freeTurnsLimit,
          freeTurnsUsed: res.freeTurnsUsed,
          remaining: res.remaining,
          role: res.role,
        });
        setQuotaError('');
        return res;
      }
      setQuotaError(res?.error || 'QUOTA_UNAVAILABLE');
      return res;
    } catch {
      setQuotaError('QUOTA_UNAVAILABLE');
      return null;
    }
  }, []);

  const openSettings = useCallback(
    (reason = 'manual') => {
      const allowed = ['exhausted', 'live_requires_key', 'full_mock_requires_key'].includes(reason)
        ? reason
        : 'manual';
      setSettingsReason(allowed);
      setShowSettings(true);
      refreshQuota();
    },
    [refreshQuota]
  );

  const handleChangeIeltsAccent = (next) => {
    const val = ['british', 'american', 'australian'].includes(next) ? next : 'british';
    setIeltsAccent(val);
    try { localStorage.setItem(IELTS_ACCENT_STORAGE, val); } catch {}
  };

  const handleChangeIeltsTargetBand = (next) => {
    const val = Math.max(5.5, Math.min(8.5, Number(next) || 7.0));
    setIeltsTargetBand(val);
    try { localStorage.setItem(IELTS_TARGET_BAND_STORAGE, String(val)); } catch {}
  };

  const handleSwitchSpace = useCallback(
    async (nextSpaceId) => {
      const safeSpace = nextSpaceId === 'bn__en-ielts' ? 'bn__en-ielts' : 'bn__ar-kw';
      if (safeSpace === activeSpaceId) return;
      const nextDay = Math.max(1, Math.min(30, Number(profile?.spaces?.[safeSpace]?.currentDay) || 1));
      setProgressMap({});
      setSessions([]);
      setActiveDay(nextDay);
      setActiveTab('teacher');
      if (profile) {
        const updated = { ...profile, activeSpaceId: safeSpace };
        setProfile(updated);
        if (userRef.current?.uid) {
          saveLearnerProfile(userRef.current.uid, { activeSpaceId: safeSpace }).catch(() => {});
        }
      }
    },
    [activeSpaceId, profile]
  );

  const getAuthToken = useCallback(async () => {
    const u = userRef.current;
    if (!u || typeof u.getIdToken !== 'function') return '';
    try {
      return await u.getIdToken();
    } catch {
      return '';
    }
  }, []);

  const voiceAdapter = useMemo(
    () =>
      createCascadeVoiceAdapter({
        getAuthToken,
        getGeminiKey: () => geminiKeyRef.current,
        getSpeedMode: () => speedModeRef.current,
        getTtsModel: () => ttsModelRef.current,
        getVoiceName: () => voiceNameRef.current,
        spaceId: activeSpaceId,
      }),
    [getAuthToken, activeSpaceId]
  );

  useEffect(() => {
    normalizeLocalhostUrl();
  }, []);

  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      userRef.current = u;
      setAuthReady(true);
      setOnboardingError('');

      if (!u) {
        setProfile(null);
        setProgressMap({});
        setSessions([]);
        setQuota(null);
        setQuotaError('');
        setEditingProfile(false);
        return;
      }

      setProfileLoading(true);
      try {
        const p = await getLearnerProfile(u.uid);
        setProfile(p);
        if (p?.currentDay) {
          setActiveDay(p.currentDay);
        }
      } catch (err) {
        console.error('Failed to load learner profile:', err);
      } finally {
        setProfileLoading(false);
      }

      // Fetch server-enforced 30 lifetime free voice turns quota (NO localStorage enforcement!)
      refreshQuota(u);
    });

    return () => {
      unsubAuth();
    };
  }, [refreshQuota]);

  useEffect(() => {
    if (!user?.uid) return undefined;
    const unsubProgress = subscribePhraseProgress(
      user.uid,
      (map) => {
        setProgressMap(map);
      },
      activeSpaceId
    );
    const unsubSessions = subscribeRecentSessions(
      user.uid,
      (list) => {
        setSessions(list);
      },
      activeSpaceId
    );
    return () => {
      unsubProgress?.();
      unsubSessions?.();
    };
  }, [user?.uid, activeSpaceId]);

  const handleSaveGeminiKey = (newKey) => {
    setGeminiKey(newKey);
    try {
      if (newKey) localStorage.setItem(GEMINI_KEY_STORAGE, newKey);
      else localStorage.removeItem(GEMINI_KEY_STORAGE);
    } catch {}
  };

  const handleToggleLatencyHud = (next) => {
    const val = Boolean(next);
    setShowLatencyHud(val);
    try {
      localStorage.setItem(LATENCY_HUD_STORAGE, val ? '1' : '0');
    } catch {}
  };

  const handleChangeSpeedMode = (next) => {
    const val = next === 'smart' ? 'smart' : 'fast';
    setSpeedMode(val);
    try {
      localStorage.setItem(SPEED_MODE_STORAGE, val);
    } catch {}
  };

  const handleChangeTtsModel = (next) => {
    const val = next === 'gemini-3.8-flash-lite-tts' ? 'gemini-3.8-flash-lite-tts' : 'gemini-3.8-flash-tts';
    setTtsModel(val);
    try {
      localStorage.setItem(TTS_MODEL_STORAGE, val);
    } catch {}
  };

  const handleChangeVoiceName = (next) => {
    const val = String(next || 'Charon').trim() || 'Charon';
    setVoiceName(val);
    try {
      localStorage.setItem(VOICE_NAME_STORAGE, val);
    } catch {}
  };

  const formatProfileSaveError = (err) => {
    let rawMsg = err instanceof Error ? err.message : String(err || '');
    let parsedErr = '';
    try {
      const parsed = JSON.parse(rawMsg);
      if (parsed?.error) parsedErr = String(parsed.error);
    } catch {}
    const detail = parsedErr || rawMsg;
    if (/permission[-_\s]?denied|Missing or insufficient permissions/i.test(detail)) {
      return `প্রোফাইল সেভ করতে অনুমতি মেলেনি (permission-denied)। আপনার ইন্টারনেট/লগইন ঠিক আছে, তবে Firebase Firestore Rules যাচাই করা প্রয়োজন। বিবরণ: ${detail.slice(0, 140)}`;
    }
    if (/unauthenticated/i.test(detail)) {
      return `লগইন সেশন শেষ হয়ে গেছে। অনুগ্রহ করে আবার Google দিয়ে লগইন করুন। বিবরণ: ${detail.slice(0, 140)}`;
    }
    if (/unavailable|offline|network|failed to fetch/i.test(detail)) {
      return `ইন্টারনেট বা সার্ভারে সংযোগ হচ্ছে না। একটু পর আবার চেষ্টা করুন। বিবরণ: ${detail.slice(0, 140)}`;
    }
    return `প্রোফাইল সেভ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন। বিবরণ: ${detail.slice(0, 160)}`;
  };

  const handleOnboardingComplete = async (formData) => {
    if (!user?.uid) {
      setOnboardingError('লগইন তথ্য পাওয়া যায়নি। অনুগ্রহ করে পেজটি রিফ্রেশ করে আবার চেষ্টা করুন।');
      return;
    }
    setSavingOnboarding(true);
    setOnboardingError('');
    try {
      const saved = await saveLearnerProfile(user.uid, {
        ...formData,
        email: user.email || '',
        onboardingCompleted: true,
      });
      setProfile(saved);
      setActiveDay(saved.currentDay || 1);
      setEditingProfile(false);
      setActiveTab('teacher');
      refreshQuota(user);
    } catch (err) {
      console.error('Failed to save profile:', err);
      setOnboardingError(formatProfileSaveError(err));
    } finally {
      setSavingOnboarding(false);
    }
  };

  const weakCount = Object.values(progressMap).filter((p) => p.status === 'weak' || p.status === 'learning').length;

  if (!authReady || (user && profileLoading)) {
    return (
      <div className="min-h-screen bg-[#FBF9F4] flex flex-col items-center justify-center gap-3">
        <div className="w-12 h-12 rounded-2xl bg-[#0D5B4B] flex items-center justify-center animate-pulse">
          <Mic className="w-6 h-6 text-white" />
        </div>
        <p className="text-sm font-semibold text-[#4F635E]">কুয়েতি গুরু লোড হচ্ছে...</p>
      </div>
    );
  }

  if (!user) {
    return <WelcomeScreen />;
  }

  if (!profile?.onboardingCompleted || editingProfile) {
    return (
      <OnboardingWizard
        user={user}
        initialProfile={profile}
        onComplete={handleOnboardingComplete}
        saving={savingOnboarding}
        saveError={onboardingError}
        isEditing={editingProfile}
        onCancel={() => {
          setOnboardingError('');
          setEditingProfile(false);
        }}
      />
    );
  }

  const tabs = [
    { id: 'teacher', label: 'ক্লাস', icon: Mic },
    { id: 'plan', label: '৩০ দিন', icon: CalendarDays },
    { id: 'revision', label: 'রিভিশন', icon: RotateCcw, badge: weakCount },
    { id: 'progress', label: 'অগ্রগতি', icon: BarChart3 },
  ];

  return (
    <div className="min-h-screen bg-[#FBF9F4] flex flex-col">
      {/* Top App Bar (fixed so scroll never clips sticky backdrop layers) */}
      <header className="fixed top-0 left-0 right-0 z-30 bg-[#FBF9F4]/95 backdrop-blur-md border-b border-[#E6E0D3]">
        <div className="max-w-4xl mx-auto px-4 h-[60px] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#0D5B4B] flex items-center justify-center shrink-0">
              <Mic className="w-4 h-4 text-white" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1 className="text-sm sm:text-base font-bold text-[#0D5B4B] leading-tight truncate">
                  {activeSpaceId === 'bn__en-ielts' ? 'IELTS গুরু' : 'কুয়েতি গুরু'}
                </h1>
                <button
                  type="button"
                  onClick={() =>
                    handleSwitchSpace(activeSpaceId === 'bn__en-ielts' ? 'bn__ar-kw' : 'bn__en-ielts')
                  }
                  className="px-2 py-0.5 rounded-full bg-[#E3F5EE] border border-[#B5DFD2] text-[#0D5B4B] text-[10px] font-bold shrink-0 cursor-pointer hover:bg-[#D5EEE4] transition"
                  title="ভাষা স্পেস পরিবর্তন করুন"
                >
                  {activeSpaceId === 'bn__en-ielts' ? 'কুয়েতি ⇄' : 'IELTS ⇄'}
                </button>
              </div>
              <p className="text-[11px] text-[#4F635E] leading-tight truncate">স্বাগতম, {profile.displayName}</p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Desktop nav */}
            <nav className="hidden sm:flex items-center gap-1 bg-[#EFEAE0] p-1 rounded-xl">
              {tabs.map((t) => {
                const Icon = t.icon;
                const active = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    onClick={() => setActiveTab(t.id)}
                    className={`relative px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition cursor-pointer ${
                      active ? 'bg-white text-[#0D5B4B] shadow-sm' : 'text-[#4F635E] hover:text-[#1A2624]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {t.label}
                    {t.badge > 0 && (
                      <span className="px-1.5 py-0.2 rounded-full bg-[#C84B4B] text-white text-[10px]">
                        {t.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            <div className="px-2.5 py-1 rounded-full bg-[#FDF7E9] border border-[#EEDBB0] text-[#7C5511] text-xs font-bold flex items-center gap-1">
              <Flame className="w-3.5 h-3.5 text-[#C58B2A]" />
              {profile.streakDays || 0}
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-4xl mx-auto w-full px-4 pt-[76px] pb-24 sm:pb-8">
        {activeTab === 'teacher' && (
          <VoiceTeacherView
            user={user}
            profile={profile}
            progressMap={progressMap}
            activeDay={activeDay}
            onChangeDay={setActiveDay}
            onProfileUpdate={setProfile}
            geminiKey={geminiKey}
            quota={quota}
            quotaError={quotaError}
            onQuotaUpdate={(nextQ) => {
              setQuota(nextQ);
              if (nextQ) setQuotaError('');
            }}
            voiceAdapter={voiceAdapter}
            speedMode={speedMode}
            ttsModel={ttsModel}
            voiceName={voiceName}
            spaceId={activeSpaceId}
            ieltsAccent={ieltsAccent}
            onChangeIeltsAccent={handleChangeIeltsAccent}
            ieltsTargetBand={ieltsTargetBand}
            showLatencyHud={showLatencyHud}
            onOpenSettings={openSettings}
          />
        )}
        {activeTab === 'plan' && (
          <PlanView
            progressMap={progressMap}
            currentDay={activeDay}
            spaceId={activeSpaceId}
            onSelectDay={(d) => {
              setActiveDay(d);
              setActiveTab('teacher');
            }}
          />
        )}
        {activeTab === 'revision' && (
          <RevisionView
            user={user}
            progressMap={progressMap}
            voiceAdapter={voiceAdapter}
            voiceName={voiceName}
            spaceId={activeSpaceId}
            ieltsAccent={ieltsAccent}
            onOpenDay={(d) => {
              setActiveDay(d);
              setActiveTab('teacher');
            }}
          />
        )}
        {activeTab === 'progress' && (
          <ProgressView
            user={user}
            profile={profile}
            progressMap={progressMap}
            sessions={sessions}
            geminiKey={geminiKey}
            spaceId={activeSpaceId}
            onEditProfile={() => setEditingProfile(true)}
            onOpenSettings={() => openSettings('manual')}
            onSignOut={signOutUser}
          />
        )}
      </main>

      {/* Mobile Bottom Navigation */}
      <nav className="sm:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-[#E6E0D3] px-2 pt-1.5 pb-2">
        <div className="grid grid-cols-4 gap-1">
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setActiveTab(t.id)}
                className={`relative py-2 rounded-xl flex flex-col items-center justify-center gap-0.5 transition cursor-pointer ${
                  active ? 'text-[#0D5B4B] bg-[#E3F5EE]' : 'text-[#4F635E]'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[11px] font-bold">{t.label}</span>
                {t.badge > 0 && (
                  <span className="absolute top-1 right-4 min-w-[16px] h-4 px-1 rounded-full bg-[#C84B4B] text-white text-[10px] font-bold flex items-center justify-center">
                    {t.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {showSettings && (
        <SettingsModal
          geminiKey={geminiKey}
          quota={quota}
          quotaError={quotaError}
          onRefreshQuota={refreshQuota}
          reason={settingsReason}
          showLatencyHud={showLatencyHud}
          onToggleLatencyHud={handleToggleLatencyHud}
          speedMode={speedMode}
          onChangeSpeedMode={handleChangeSpeedMode}
          ttsModel={ttsModel}
          onChangeTtsModel={handleChangeTtsModel}
          voiceName={voiceName}
          onChangeVoiceName={handleChangeVoiceName}
          activeSpaceId={activeSpaceId}
          onSwitchSpace={handleSwitchSpace}
          ieltsAccent={ieltsAccent}
          onChangeIeltsAccent={handleChangeIeltsAccent}
          ieltsTargetBand={ieltsTargetBand}
          onChangeIeltsTargetBand={handleChangeIeltsTargetBand}
          voiceAdapter={voiceAdapter}
          onSave={handleSaveGeminiKey}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
}
