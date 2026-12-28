import React, { useEffect, useRef } from 'react';
import '../styles/kuwaiti-guru-orb.css';

export function KuwaitiGuruAgentOrb({
  state = 'idle',
  audioLevel,
  onPressStart,
  onPressEnd,
  onPressCancel,
  onClick,
}) {
  const canvasRef = useRef(null);
  const stateRef = useRef(state);
  const levelRef = useRef(audioLevel);
  const activePointerIdRef = useRef(null);
  const spaceHeldRef = useRef(false);

  stateRef.current = state;
  levelRef.current = audioLevel;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let t = 0;

    const draw = () => {
      const st = stateRef.current;
      t += 0.032;
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      if (st === 'listening' || st === 'speaking') {
        const amp =
          typeof levelRef.current === 'number'
            ? Math.min(1, Math.max(0.15, levelRef.current))
            : 0.45 + 0.35 * Math.sin(t * 2.7) + 0.2 * Math.sin(t * 5.9);

        const cx = canvas.width / 2;
        const cy = canvas.height / 2;
        const baseR = st === 'speaking' ? 160 : 152;
        const layers = st === 'speaking' ? 2 : 1;

        for (let l = 0; l < layers; l += 1) {
          ctx.beginPath();
          const pts = 96;
          for (let i = 0; i <= pts; i += 1) {
            const angle = (i / pts) * Math.PI * 2;
            const wA = Math.sin(angle * 4 + t * (st === 'speaking' ? 2.4 : -2.0) + l * 1.4);
            const wB = Math.cos(angle * 7 - t * 1.7 + l);
            const wobble = (wA * 7 + wB * 4) * (0.4 + amp * 0.85);
            const r = baseR + l * 15 + wobble;
            const x = cx + Math.cos(angle) * r;
            const y = cy + Math.sin(angle) * r;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.closePath();

          if (st === 'speaking') {
            ctx.strokeStyle = l === 0 ? 'rgba(249, 217, 118, 0.65)' : 'rgba(46, 216, 167, 0.38)';
            ctx.shadowColor = l === 0 ? 'rgba(224, 184, 93, 0.72)' : 'rgba(46, 216, 167, 0.48)';
            ctx.shadowBlur = 16;
            ctx.lineWidth = l === 0 ? 4 : 2.5;
          } else {
            ctx.strokeStyle = 'rgba(46, 216, 167, 0.58)';
            ctx.shadowColor = 'rgba(46, 216, 167, 0.65)';
            ctx.shadowBlur = 15;
            ctx.lineWidth = 3.5;
          }
          ctx.stroke();
        }
      }

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const handlePointerDown = (e) => {
    // Only respond to primary mouse button (touch/pen always pass)
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (activePointerIdRef.current !== null) return;
    activePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {}
    if (onPressStart) {
      onPressStart(e);
    } else if (onClick) {
      onClick(e);
    }
  };

  const handlePointerUp = (e) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture?.(e.pointerId);
      }
    } catch {}
    if (onPressEnd) onPressEnd(e);
  };

  const handlePointerCancel = (e) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    if (onPressCancel) onPressCancel(e);
    else if (onPressEnd) onPressEnd(e);
  };

  const handleKeyDown = (e) => {
    if (e.code === 'Space' && !e.repeat && !spaceHeldRef.current) {
      e.preventDefault();
      spaceHeldRef.current = true;
      if (onPressStart) onPressStart(e);
    }
  };

  const handleKeyUp = (e) => {
    if (e.code === 'Space' && spaceHeldRef.current) {
      e.preventDefault();
      spaceHeldRef.current = false;
      if (onPressEnd) onPressEnd(e);
    }
  };

  return (
    <div className="kg-orb-stage">
      <canvas ref={canvasRef} width={520} height={520} className="kg-orb-canvas" />
      <button
        type="button"
        onPointerDown={onPressStart ? handlePointerDown : undefined}
        onPointerUp={onPressEnd ? handlePointerUp : undefined}
        onPointerCancel={onPressCancel || onPressEnd ? handlePointerCancel : undefined}
        onLostPointerCapture={onPressCancel || onPressEnd ? handlePointerCancel : undefined}
        onClick={onPressStart ? undefined : onClick}
        onContextMenu={(e) => e.preventDefault()}
        onDragStart={(e) => e.preventDefault()}
        onKeyDown={onPressStart ? handleKeyDown : undefined}
        onKeyUp={onPressEnd ? handleKeyUp : undefined}
        className="kg-agent-orb"
        data-state={state}
        aria-label={`Kuwaiti Guru Agent: ${state}`}
      >
        <span className="kg-wave-ring kg-r1" />
        <span className="kg-wave-ring kg-r2" />
        <span className="kg-wave-ring kg-r3" />
        <span className="kg-aurora-ring" />
        <span className="kg-aurora-sharp" />

        <span className="kg-orb-core">
          <svg viewBox="0 0 200 200" fill="none" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <radialGradient id="kgCircleGrad" cx="30%" cy="25%" r="78%">
                <stop offset="0%" stopColor="#167360" />
                <stop offset="55%" stopColor="#0D5B4B" />
                <stop offset="100%" stopColor="#094438" />
              </radialGradient>
              <filter id="kgDrop" x="-15%" y="-15%" width="130%" height="130%">
                <feDropShadow dx="0" dy="3" stdDeviation="3.2" floodColor="#04241D" floodOpacity="0.45" />
              </filter>
              <linearGradient id="kgGoldGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#F6D57A" />
                <stop offset="100%" stopColor="#D9A844" />
              </linearGradient>
            </defs>
            <circle cx="100" cy="100" r="98" fill="url(#kgCircleGrad)" />
            <circle cx="100" cy="100" r="96.5" stroke="rgba(255,255,255,0.09)" strokeWidth="1.5" />
            <path
              d="M90 50 C96 58, 108 66, 109 73 C110 79, 98 81, 96 87 C95 92, 99 95, 93 99 C87 103, 79 105, 80 110 C81 114, 87 118, 86 125 C84 137, 77 143, 66 143 C58 143, 52 141, 46 140"
              stroke="#FAF9F4"
              strokeWidth="11"
              strokeLinecap="round"
              strokeLinejoin="round"
              filter="url(#kgDrop)"
            />
            <path
              className="kg-arc-1"
              d="M123 92 C133 103, 133 119, 123 130"
              stroke="url(#kgGoldGrad)"
              strokeWidth="10.5"
              strokeLinecap="round"
              filter="url(#kgDrop)"
            />
            <path
              className="kg-arc-2"
              d="M137 77 C154 96, 154 127, 137 145"
              stroke="url(#kgGoldGrad)"
              strokeWidth="10.5"
              strokeLinecap="round"
              filter="url(#kgDrop)"
            />
          </svg>
        </span>
      </button>
    </div>
  );
}
