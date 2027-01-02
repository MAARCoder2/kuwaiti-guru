import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, KeyRound, Mic, MicOff, RotateCcw, Gauge, Radio, PhoneOff } from 'lucide-react';
import { KuwaitiGuruAgentOrb } from './KuwaitiGuruAgentOrb';
import { MixedText } from './MixedText';
import { sanitizeDisplayText } from '../lib/textSafety';

function toBn(n) {
  return String(n).replace(/\d/g, (d) => ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'][Number(d)]);
}

function shortModelLabel(model = '') {
  const m = String(model || '').toLowerCase();
  if (m.includes('3.8-flash')) return '3.8-flash';
  if (m.includes('3.6-flash')) return '3.6-flash';
  if (m.includes('3.5-flash-lite')) return '3.5-lite';
  if (m.includes('4-hydrogen')) return '4-hydro';
  return m ? m.replace(/^models\//, '').replace(/^gemini-/, '') : '';
}

function getStatusLabel(state, talkMode, agentEngineMode, liveMuted, teacherName = 'উস্তাদ কুয়েতি', isIeltsMock = false) {
  if (agentEngineMode === 'live') {
    if (liveMuted) return 'মাইক মিউট করা আছে';
    if (state === 'thinking' || state === 'arming') return 'লাইভ সংযোগ তৈরি হচ্ছে...';
    if (state === 'speaking') return `${teacherName} বলছেন (কথা বললে থামবেন)...`;
    if (state === 'listening') return isIeltsMock ? 'Listening live... speak in English' : 'লাইভ শুনছি... সরাসরি কথা বলুন';
    return 'লাইভ সেশন শুরু করতে প্রস্তুত';
  }
  if (state === 'arming') return 'মাইক তৈরি হচ্ছে...';
  if (state === 'listening') {
    if (talkMode === 'hands_free') return isIeltsMock ? 'Listening... (auto-sends after 2.2s pause)' : 'শুনছি — ২.২s চুপ থাকলে অটো-পাঠাবে';
    return talkMode === 'tap'
      ? 'শুনছি — এখন বলুন! শেষ হলে আবার ট্যাপ করুন'
      : 'শুনছি — এখন বলুন! শেষ হলে আঙুল ছাড়ুন';
  }
  if (state === 'thinking') return `${teacherName} শুনছেন ও ভাবছেন...`;
  if (state === 'speaking') return `${teacherName} উত্তর দিচ্ছেন...`;
  return talkMode === 'tap' ? 'কথা বলতে আইকনে একবার ট্যাপ করুন' : 'কথা বলতে চেপে ধরে রাখুন';
}

function getStatusHint(state, agentEngineMode) {
  if (agentEngineMode === 'live') {
    if (state === 'listening') return 'সহজভাবে কথা বলুন — কোনো বাটন চাপতে হবে না';
    if (state === 'speaking') return 'মাঝখানে কথা বললেই উস্তাদ থেমে শুনবেন';
    return '';
  }
  if (state === 'arming') return 'এক মুহূর্ত অপেক্ষা করুন, তারপর বলা শুরু করুন';
  if (state === 'idle') return 'বাংলা বা কুয়েতি আরবি—যেকোনো ভাষায় বলুন';
  if (state === 'speaking') return 'থামাতে আইকনে ট্যাপ করুন';
  return '';
}

function formatDuration(sec = 0) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function AgentModeOverlay({
  isOpen,
  state = 'idle',
  language = 'bn',
  onLanguageChange,
  isIelts = false,
  teacherName = 'উস্তাদ কুয়েতি',
  ieltsPracticeMode = '', // 'taster' | 'full_mock' | 'pronunciation' | 'voice_lesson' | ''
  ieltsMockPart = 1,
  ieltsMockTurn = 1,
  ieltsMockMaxTurns = 4,
  onFinishIeltsMock,
  onExitHandsFree,
  agentEngineMode = 'cascade', // 'cascade' | 'live'
  onAgentEngineModeChange,
  liveMuted = false,
  onToggleLiveMute,
  onRestartLive,
  onEndLive,
  talkMode = 'hold', // 'hold' | 'tap' | 'hands_free'
  onTalkModeChange,
  micStatus = 'prompt', // 'prompt' | 'granted' | 'denied' | 'unsupported'
  onRequestMic,
  recordingSeconds = 0,
  arabicSubtitle = '',
  arabicPlainSubtitle = '',
  banglaSubtitle = '',
  banglaTextForReplay = '',
  hasBanglaTts = true,
  voiceEngineMode = '', // 'gemini' | 'local' | 'quota' | 'live' | ''
  voiceEngineReason = '',
  ttsModel = 'gemini-3.8-flash-tts',
  liveTranscript = '',
  noticeMessage = '',
  errorMessage = '',
  errorType = '', // 'permission' | 'missing_key' | 'quota_exhausted' | 'api' | 'live_timeout' | 'general' | ''
  audioLevel,
  quota = null,
  hasByoKey = false,
  showLatencyHud = false,
  latencyMetrics = null,
  onPressStart,
  onPressEnd,
  onPressCancel,
  onTapToggle,
  onReplayArabic,
  onReplayBangla,
  onOpenSettings,
  onRetry,
  onClose,
}) {
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const isLive = agentEngineMode === 'live';
  const isIeltsMock = isIelts && (ieltsPracticeMode === 'taster' || ieltsPracticeMode === 'full_mock');
  const needsMicSetup =
    !isLive &&
    state === 'idle' &&
    micStatus !== 'granted' &&
    errorType !== 'missing_key' &&
    errorType !== 'quota_exhausted';

  const isStudioTts = String(ttsModel || '').includes('flash-tts') && !String(ttsModel || '').includes('lite');
  const voiceBadgeText =
    isLive || voiceEngineMode === 'live'
      ? 'AI লাইভ'
      : voiceEngineMode === 'gemini'
      ? isStudioTts
        ? 'AI স্টুডিও ভয়েস'
        : 'AI দ্রুত ভয়েস'
      : voiceEngineMode === 'quota'
      ? `লোকাল ভয়েস (${voiceEngineReason || '429 কোটা লিমিট'})`
      : voiceEngineMode === 'local'
      ? `লোকাল ভয়েস${voiceEngineReason ? ` (${voiceEngineReason})` : ''}`
      : '';

  const statusHint = getStatusHint(state, agentEngineMode);
  const isTapMode = talkMode === 'tap' || talkMode === 'hands_free';

  const overlayContent = (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-between bg-[#FAF9F4]/98 backdrop-blur-md p-5 sm:p-6 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label={`${teacherName} এজেন্ট মোড`}
    >
      {/* Top Bar */}
      <div className="w-full max-w-md flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-semibold bg-[#0D5B4B]/10 text-[#0D5B4B]">
              {isLive && <span className="w-2 h-2 rounded-full bg-[#2ED8A7] animate-pulse" />}
              {isIeltsMock ? 'IELTS Examiner' : teacherName}
            </span>
            {isIeltsMock && (
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#FDF7E9] text-[#7C5511] border border-[#EEDBB0]" dir="ltr">
                Part {ieltsMockPart} · {ieltsMockTurn}/{ieltsMockMaxTurns}
              </span>
            )}
            {voiceBadgeText && (
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                  isLive || voiceEngineMode === 'gemini' || voiceEngineMode === 'live'
                    ? 'bg-[#2ED8A7]/18 text-[#094438]'
                    : 'bg-[#FDF7E9] text-[#7C5511] border border-[#EEDBB0]'
                }`}
              >
                {voiceBadgeText}
              </span>
            )}
            {hasByoKey ? (
              <button
                type="button"
                onClick={() => onOpenSettings?.('manual')}
                className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#E3F5EE] text-[#0D5B4B] border border-[#B5DFD2] cursor-pointer"
              >
                নিজের কী ✓{quota ? ` • ফ্রি ${toBn(quota.remaining)}/${toBn(quota.freeTurnsLimit)}` : ''}
              </button>
            ) : quota ? (
              <button
                type="button"
                onClick={() => onOpenSettings?.(quota.remaining <= 0 ? 'exhausted' : 'manual')}
                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold cursor-pointer ${
                  quota.remaining <= 0
                    ? 'bg-[#FDECEC] text-[#9E2A2B] border border-[#F5C2C2]'
                    : quota.remaining <= 5
                    ? 'bg-[#FDF7E9] text-[#7C5511] border border-[#EEDBB0]'
                    : 'bg-[#1D9A78]/15 text-[#0D5B4B]'
                }`}
              >
                {toBn(quota.remaining)}/{toBn(quota.freeTurnsLimit)} ফ্রি
              </button>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="এজেন্ট মোড বন্ধ করুন"
            className="w-10 h-10 rounded-full bg-[#F4F0E5] hover:bg-[#EAE3D2] text-[#0D5B4B] flex items-center justify-center text-lg font-bold transition cursor-pointer shrink-0"
          >
            ✕
          </button>
        </div>

        {/* Mode Switch Pill: Cascade (Default) | Live Mode (BYO) */}
        {typeof onAgentEngineModeChange === 'function' && (
          <div className="flex justify-center">
            <div className="inline-flex bg-[#EFEAE0] p-0.5 rounded-full border border-[#D8D1C2]">
              <button
                type="button"
                onClick={() => onAgentEngineModeChange('cascade')}
                className={`px-3 py-1 rounded-full text-[11px] font-bold transition cursor-pointer ${
                  !isLive ? 'bg-white text-[#0D5B4B] shadow-xs' : 'text-[#4F635E]'
                }`}
              >
                সাধারণ মোড
              </button>
              <button
                type="button"
                onClick={() => onAgentEngineModeChange('live')}
                className={`px-3 py-1 rounded-full text-[11px] font-bold transition inline-flex items-center gap-1 cursor-pointer ${
                  isLive ? 'bg-[#0D5B4B] text-white shadow-xs' : 'text-[#4F635E]'
                }`}
              >
                <Radio className="w-3 h-3" />
                লাইভ মোড (BYO)
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Center Animated Orb + Live Subtitles */}
      <div className="flex flex-col items-center text-center my-auto px-2 max-w-md w-full">
        <KuwaitiGuruAgentOrb
          state={state}
          audioLevel={audioLevel}
          onPressStart={isLive || isTapMode ? undefined : onPressStart}
          onPressEnd={isLive || isTapMode ? undefined : onPressEnd}
          onPressCancel={isLive || isTapMode ? undefined : onPressCancel}
          onClick={isLive ? undefined : isTapMode ? onTapToggle : undefined}
        />

        {/* Live Mode Mute + End Controls */}
        {isLive && errorType !== 'live_timeout' && errorType !== 'missing_key' && (
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleLiveMute}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-bold border transition cursor-pointer ${
                liveMuted
                  ? 'bg-[#FDF7E9] text-[#7C5511] border-[#EEDBB0]'
                  : 'bg-[#E3F5EE] text-[#0D5B4B] border-[#B5DFD2]'
              }`}
            >
              {liveMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
              {liveMuted ? 'আনমিউট করুন' : 'মিউট করুন'}
            </button>
            <button
              type="button"
              onClick={onEndLive}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-bold bg-[#FDECEC] text-[#9E2A2B] border border-[#F5C2C2] cursor-pointer"
            >
              <PhoneOff className="w-3.5 h-3.5" />
              শেষ করুন
            </button>
          </div>
        )}

        {/* Live Recording Timer (Cascade) */}
        {!isLive && state === 'arming' && (
          <div className="mt-1 inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-[#FDF7E9] border border-[#EEDBB0] text-[#7C5511] text-xs font-bold">
            <span className="w-2 h-2 rounded-full bg-[#E0B85D] animate-pulse" />
            মাইক প্রস্তুত হচ্ছে...
          </div>
        )}
        {!isLive && state === 'listening' && (
          <div className="mt-1 inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-[#2ED8A7]/18 border border-[#2ED8A7]/45 text-[#094438] text-xs font-bold tabular-nums">
            <span className="w-2 h-2 rounded-full bg-[#C84B4B] animate-pulse" />
            {formatDuration(recordingSeconds)} / 0:25
          </div>
        )}

        <p className="mt-2 text-sm font-bold tracking-wide text-[#0D5B4B]">
          {getStatusLabel(state, talkMode, agentEngineMode, liveMuted, teacherName, isIeltsMock)}
        </p>

        {/* Visible Hands-Free & Mock Action Controls */}
        {!isLive && (talkMode === 'hands_free' || isIeltsMock) && (
          <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
            {talkMode === 'hands_free' && state === 'listening' && (
              <button
                type="button"
                onClick={() => onTapToggle?.()}
                className="px-3.5 py-1.5 rounded-full bg-[#0D5B4B] text-white text-xs font-bold shadow-xs cursor-pointer"
              >
                আমি শেষ করেছি (Next)
              </button>
            )}
            {talkMode === 'hands_free' && typeof onExitHandsFree === 'function' && (
              <button
                type="button"
                onClick={onExitHandsFree}
                className="px-3.5 py-1.5 rounded-full bg-[#F4F0E5] border border-[#D8D1C2] text-[#1A2624] text-xs font-bold cursor-pointer"
              >
                Hands-Free বন্ধ করুন
              </button>
            )}
            {isIeltsMock && typeof onFinishIeltsMock === 'function' && state !== 'thinking' && (
              <button
                type="button"
                onClick={onFinishIeltsMock}
                className="px-3.5 py-1.5 rounded-full bg-[#FDF7E9] border border-[#EEDBB0] text-[#7C5511] text-xs font-bold cursor-pointer"
              >
                Finish &amp; Score
              </button>
            )}
          </div>
        )}

        {statusHint && !errorMessage && !noticeMessage && !needsMicSetup && (
          <p className="mt-1 text-xs text-[#4F635E]">{statusHint}</p>
        )}

        {/* Optional Latency HUD (shows model, retries, fail reason, and TTFA separately!) */}
        {showLatencyHud && latencyMetrics && !isLive && (
          <div className="mt-2 inline-flex flex-wrap justify-center items-center gap-x-2 gap-y-0.5 px-3 py-1 rounded-full bg-[#EFEAE0] border border-[#D8D1C2] text-[10px] font-mono text-[#1A2624]">
            <Gauge className="w-3 h-3 text-[#0D5B4B]" />
            <span>enc {latencyMetrics.encodeMs ?? 0}ms</span>
            <span>llm {latencyMetrics.llmMs ?? 0}ms</span>
            <strong className="text-[#0D5B4B]">
              ttfa {latencyMetrics.firstAudioMs ?? latencyMetrics.ttsMs ?? 0}ms
            </strong>
            <span>tts {latencyMetrics.ttsMs ?? 0}ms</span>
            <span>tot {latencyMetrics.totalMs ?? 0}ms</span>
            {shortModelLabel(latencyMetrics.llmModel) && (
              <span className="text-[#0D5B4B] font-bold">{shortModelLabel(latencyMetrics.llmModel)}</span>
            )}
            {Number(latencyMetrics.llmAttempts) > 1 && (
              <span className="text-[#7C5511] font-bold">retry:{latencyMetrics.llmAttempts}</span>
            )}
            {latencyMetrics.llmFailReason && (
              <span className="text-[#9E2A2B] font-bold">{latencyMetrics.llmFailReason}→fallback</span>
            )}
            {latencyMetrics.cacheHit && <span className="text-[#1D9A78] font-bold">⚡ক্যাশ</span>}
          </div>
        )}

        {/* One-Time Pre-Permission Gate (Cascade) */}
        {needsMicSetup && micStatus !== 'denied' && micStatus !== 'unsupported' && (
          <button
            type="button"
            onClick={onRequestMic}
            className="mt-3.5 inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[#0D5B4B] hover:bg-[#094438] text-white text-xs font-bold shadow-sm transition active:scale-95 cursor-pointer"
          >
            <Mic className="w-4 h-4" />
            মাইক চালু করুন
          </button>
        )}

        {/* Live Transcript Preview */}
        {liveTranscript && (isLive || state !== 'listening') && (
          <div className="mt-3 w-full rounded-2xl bg-[#0D5B4B]/8 border border-[#0D5B4B]/15 px-4 py-2 text-xs font-semibold text-[#0D5B4B]">
            <MixedText as="span" text={`আপনি বলেছেন: “${liveTranscript}”`} />
          </div>
        )}

        {/* Friendly non-scary hint */}
        {noticeMessage && !errorMessage && (
          <div className="mt-3 w-full rounded-2xl bg-[#FDF7E9] border border-[#EEDBB0] px-4 py-2.5 text-xs font-semibold text-[#7C5511]">
            {noticeMessage}
          </div>
        )}

        {/* 120s Live Idle Timeout Calm Reconnect */}
        {errorType === 'live_timeout' && (
          <div className="mt-3 w-full rounded-2xl bg-[#FDF7E9] border border-[#EEDBB0] px-4 py-3.5 text-xs text-[#7C5511] space-y-2.5">
            <p className="font-semibold leading-relaxed">
              {errorMessage || 'সেশন শেষ হয়েছে — আবার চালু করুন।'}
            </p>
            <button
              type="button"
              onClick={onRestartLive}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#0D5B4B] hover:bg-[#094438] text-white font-bold text-xs cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              আবার চালু করুন
            </button>
          </div>
        )}

        {/* 30 Free Voice Turns Exhausted or Missing Key */}
        {(errorType === 'missing_key' || errorType === 'quota_exhausted') && (
          <div className="mt-3 w-full rounded-2xl bg-[#FDF7E9] border border-[#EEDBB0] px-4 py-3.5 text-xs text-[#7C5511] space-y-2.5">
            <p className="font-semibold leading-relaxed">
              {errorType === 'quota_exhausted'
                ? 'দারুণ প্র্যাকটিস হয়েছে! আপনার ৩০টি ফ্রি ভয়েস টার্ন শেষ হয়েছে। আনলিমিটেড চালিয়ে যেতে ফ্রি Gemini API কী যোগ করুন।'
                : errorMessage || 'ভয়েস সরাসরি বুঝতে একটি ফ্রি Gemini API কী প্রয়োজন।'}
            </p>
            {onOpenSettings && (
              <button
                type="button"
                onClick={() =>
                  onOpenSettings(
                    errorType === 'quota_exhausted'
                      ? 'exhausted'
                      : isLive
                      ? 'live_requires_key'
                      : 'manual'
                  )
                }
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#0D5B4B] hover:bg-[#094438] text-white font-bold text-xs cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                ফ্রি API কী যোগ করুন
              </button>
            )}
          </div>
        )}

        {/* Mic permission denied or API error notice */}
        {errorMessage &&
          errorType !== 'missing_key' &&
          errorType !== 'quota_exhausted' &&
          errorType !== 'live_timeout' && (
            <div className="mt-3 w-full rounded-2xl bg-[#FDECEC] border border-[#F5C2C2] px-4 py-3 text-xs text-[#9E2A2B] space-y-2">
              <div className="flex items-start justify-center gap-2 text-left">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{errorMessage}</span>
              </div>
              <div className="flex items-center justify-center gap-2 pt-0.5">
                {errorType === 'api' && onOpenSettings && (
                  <button
                    type="button"
                    onClick={() => onOpenSettings('manual')}
                    className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-full bg-[#9E2A2B] text-white font-bold text-xs cursor-pointer"
                  >
                    <KeyRound className="w-3 h-3" />
                    কী চেক করুন
                  </button>
                )}
                {onRetry && (
                  <button
                    type="button"
                    onClick={isLive ? onRestartLive : onRetry}
                    className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-full bg-white border border-[#E6B8B8] text-[#9E2A2B] font-bold text-xs cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    আবার চেষ্টা করুন
                  </button>
                )}
              </div>
            </div>
          )}

        {/* Subtitle Card: IELTS LTR English vs Kuwaiti Arabic Harakat + Bangla */}
        {(arabicSubtitle || banglaSubtitle) && (isLive || state !== 'listening') && (
          <div className="mt-4 w-full rounded-2xl bg-white/90 border border-[#E6E0D3] px-5 py-4 shadow-sm max-h-[32vh] overflow-y-auto">
            {isIelts ? (
              <div className="space-y-2 text-left" dir="ltr">
                {arabicSubtitle && (
                  <p className="text-base sm:text-lg font-bold text-[#0D5B4B] leading-relaxed">
                    {sanitizeDisplayText(arabicSubtitle)}
                  </p>
                )}
                {!isLive && arabicSubtitle && onReplayArabic && (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => onReplayArabic(sanitizeDisplayText(arabicSubtitle), false, arabicPlainSubtitle)}
                      className="px-3.5 py-1.5 rounded-full bg-[#0D5B4B] text-white text-xs font-bold hover:bg-[#094438] active:scale-95 transition cursor-pointer"
                    >
                      🔊 শুনুন
                    </button>
                    <button
                      type="button"
                      onClick={() => onReplayArabic(sanitizeDisplayText(arabicSubtitle), true, arabicPlainSubtitle)}
                      className="px-3.5 py-1.5 rounded-full bg-[#F4F0E5] text-[#0D5B4B] border border-[#E5DEC9] text-xs font-bold hover:bg-[#EAE3D2] active:scale-95 transition cursor-pointer"
                    >
                      🐢 ধীরে শুনুন
                    </button>
                  </div>
                )}
                {/* Hide Bangla coaching text strictly during Mock mode (Decision 4ক) */}
                {!isIeltsMock && banglaSubtitle && (
                  <p className="text-sm text-[#1A2624] leading-relaxed whitespace-pre-line" dir="auto">
                    {sanitizeDisplayText(banglaSubtitle)}
                  </p>
                )}
              </div>
            ) : (
              <>
                {arabicSubtitle && (
                  <p className="font-arabic text-2xl font-bold text-[#0D5B4B] leading-relaxed" dir="rtl">
                    {sanitizeDisplayText(arabicSubtitle)}
                  </p>
                )}
                {!isLive && (arabicSubtitle || banglaTextForReplay) && (
                  <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2">
                    {arabicSubtitle && onReplayArabic && (
                      <>
                        <button
                          type="button"
                          onClick={() => onReplayArabic(sanitizeDisplayText(arabicSubtitle), false, arabicPlainSubtitle)}
                          className="px-3.5 py-1.5 rounded-full bg-[#0D5B4B] text-white text-xs font-bold hover:bg-[#094438] active:scale-95 transition cursor-pointer"
                        >
                          🔊 আরবি শুনুন
                        </button>
                        <button
                          type="button"
                          onClick={() => onReplayArabic(sanitizeDisplayText(arabicSubtitle), true, arabicPlainSubtitle)}
                          className="px-3.5 py-1.5 rounded-full bg-[#F4F0E5] text-[#0D5B4B] border border-[#E5DEC9] text-xs font-bold hover:bg-[#EAE3D2] active:scale-95 transition cursor-pointer"
                        >
                          🐢 ধীরে শুনুন
                        </button>
                      </>
                    )}
                    {banglaTextForReplay && onReplayBangla && hasBanglaTts && (
                      <button
                        type="button"
                        onClick={() => onReplayBangla(banglaTextForReplay)}
                        className="px-3.5 py-1.5 rounded-full bg-[#FDF7E9] text-[#7C5511] border border-[#EEDBB0] text-xs font-bold hover:bg-[#F7EBCC] active:scale-95 transition cursor-pointer"
                      >
                        🔊 বাংলা
                      </button>
                    )}
                  </div>
                )}
                {banglaSubtitle && (
                  <MixedText
                    text={banglaSubtitle}
                    className="mt-2.5 text-sm text-[#1A2624] leading-relaxed whitespace-pre-line"
                  />
                )}
                {!isLive && !hasBanglaTts && banglaSubtitle && (
                  <p className="mt-2 text-[11px] text-[#7C5511]">
                    (এই ফোনে বাংলা ভয়েস প্যাক ইনস্টল নেই — তাই আরবি ভয়েসে ও বাংলা লেখায় দেখানো হচ্ছে)
                  </p>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Bottom Controls: Talk Mode Toggle + Language Focus Pill (Arabic only when !isIelts) */}
      <div className="w-full max-w-md flex flex-col items-center gap-2 pb-1">
        {!isLive && typeof onTalkModeChange === 'function' && (
          <div className="inline-flex bg-[#EFEAE0] p-0.5 rounded-full border border-[#D8D1C2]">
            <button
              type="button"
              onClick={() => onTalkModeChange('hold')}
              className={`px-3 py-1 rounded-full text-[11px] font-bold transition cursor-pointer ${
                talkMode === 'hold' ? 'bg-white text-[#0D5B4B] shadow-xs' : 'text-[#4F635E]'
              }`}
            >
              চেপে ধরে বলুন
            </button>
            <button
              type="button"
              onClick={() => onTalkModeChange('tap')}
              className={`px-3 py-1 rounded-full text-[11px] font-bold transition cursor-pointer ${
                talkMode === 'tap' ? 'bg-white text-[#0D5B4B] shadow-xs' : 'text-[#4F635E]'
              }`}
            >
              ট্যাপ করে বলুন
            </button>
            {isIelts && (
              <button
                type="button"
                onClick={() => onTalkModeChange('hands_free')}
                className={`px-3 py-1 rounded-full text-[11px] font-bold transition cursor-pointer ${
                  talkMode === 'hands_free' ? 'bg-white text-[#0D5B4B] shadow-xs' : 'text-[#4F635E]'
                }`}
              >
                Hands-Free
              </button>
            )}
          </div>
        )}

        {!isIelts && (
          <div className="inline-flex bg-[#F4F0E5] p-1 rounded-full border border-[#E5DEC9]">
            <button
              type="button"
              onClick={() => onLanguageChange('ar')}
              className={`px-4 py-1.5 rounded-full text-xs font-semibold transition cursor-pointer ${
                language === 'ar' ? 'bg-[#0D5B4B] text-white shadow-sm' : 'text-[#4F635E]'
              }`}
            >
              আরবি প্র্যাকটিস
            </button>
            <button
              type="button"
              onClick={() => onLanguageChange('bn')}
              className={`px-4 py-1.5 rounded-full text-xs font-semibold transition cursor-pointer ${
                language === 'bn' ? 'bg-[#0D5B4B] text-white shadow-sm' : 'text-[#4F635E]'
              }`}
            >
              বাংলা + আরবি
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(overlayContent, document.body) : overlayContent;
}
