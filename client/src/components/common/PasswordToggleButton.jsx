import { useEffect, useRef, useState } from 'react';

const REVEAL_DELAY_MS = 280;
const REVEAL_SETTLE_MS = 400;
const HIDE_DELAY_MS = 210;
const HIDE_SETTLE_MS = 320;

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function PasswordToggleButton({ visible, onToggle, onAnimationChange }) {
  // 'idle' | 'opening' | 'closing'
  const [phase, setPhase] = useState('idle');
  const timersRef = useRef([]);

  useEffect(() => {
    return () => {
      timersRef.current.forEach((id) => clearTimeout(id));
      timersRef.current = [];
    };
  }, []);

  function clearTimers() {
    timersRef.current.forEach((id) => clearTimeout(id));
    timersRef.current = [];
  }

  function handleClick() {
    if (phase !== 'idle') return;

    if (prefersReducedMotion()) {
      onToggle();
      return;
    }

    clearTimers();
    const nextPhase = visible ? 'closing' : 'opening';
    const toggleDelay = visible ? HIDE_DELAY_MS : REVEAL_DELAY_MS;
    const settleDelay = visible ? HIDE_SETTLE_MS : REVEAL_SETTLE_MS;

    setPhase(nextPhase);
    onAnimationChange?.(nextPhase);

    const toggleTimer = setTimeout(() => {
      onToggle();
    }, toggleDelay);

    const settleTimer = setTimeout(() => {
      setPhase('idle');
      onAnimationChange?.('idle');
    }, settleDelay);

    timersRef.current = [toggleTimer, settleTimer];
  }

  const eyeAnimClass =
    phase === 'opening' ? 'animate-eye-open' : phase === 'closing' ? 'animate-eye-close' : '';

  const slashAnimClass =
    phase === 'opening'
      ? 'animate-eye-slash-retract'
      : phase === 'closing'
        ? 'animate-eye-slash-draw'
        : '';

  // Keep slash hidden only when resting visible; animate overrides via strokeDashoffset keyframes.
  const slashRestOffset = visible ? 100 : 0;
  const slashRestOpacity = visible ? 0 : 1;

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-label={visible ? 'Hide password' : 'Show password'}
      aria-pressed={visible}
      title={visible ? 'Hide password' : 'Show password'}
      className={`relative inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-[#D9A760]/45 active:scale-90 dark:focus:ring-blue-500/40 ${
        visible || phase === 'opening'
          ? 'text-[#8C5E2A] hover:bg-[#EADAC3]/70 hover:text-[#2F1F14] dark:text-blue-400 dark:hover:bg-slate-800 dark:hover:text-blue-300'
          : 'text-[#6B503B] hover:bg-[#EADAC3]/70 hover:text-[#2F1F14] dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200'
      }`}
    >
      {phase !== 'idle' && (
        <span
          aria-hidden="true"
          className={`animate-eye-pulse pointer-events-none absolute inset-0 rounded-full border-2 ${
            phase === 'opening'
              ? 'border-[#D9A760] dark:border-blue-400'
              : 'border-[#8A6D54] dark:border-slate-400'
          }`}
        />
      )}
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={`relative h-[18px] w-[18px] ${eyeAnimClass}`}
      >
        {/* Outer eye contour */}
        <path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z" />
        {/* Iris / pupil */}
        <g className={phase === 'opening' ? 'animate-eye-pupil' : ''}>
          <circle cx="12" cy="12" r="3" />
          <circle cx="13.1" cy="10.9" r="0.7" fill="currentColor" stroke="none" />
        </g>
        {/* Animated slash line */}
        <path
          d="M4 4 20 20"
          pathLength="100"
          strokeDasharray="100"
          strokeDashoffset={phase === 'idle' ? slashRestOffset : undefined}
          style={phase === 'idle' ? { opacity: slashRestOpacity } : undefined}
          className={slashAnimClass}
        />
      </svg>
    </button>
  );
}
