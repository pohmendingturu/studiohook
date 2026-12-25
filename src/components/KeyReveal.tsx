import { useEffect, useRef, useState, type CSSProperties, type FocusEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Copy, Eye, EyeOff, KeyRound } from 'lucide-react';
import { writeClipboardText } from '../lib/ipc';
import './KeyReveal.css';

export interface KeyRevealProps {
  value: string;
  copyValue?: string;
  label: string;
  mode?: 'toggle' | 'hold';
  hideAfter?: number;
  prefix?: number;
  suffix?: number;
  copyable?: boolean;
  showIcon?: boolean;
  disabled?: boolean;
  width?: number | string;
  radius?: number;
  background?: string;
  color?: string;
  accent?: string;
  stagger?: number;
  className?: string;
  variant?: 'standalone' | 'inline';
  fontSize?: number;
  onRequestEdit?: () => void;
  onCopy?: () => void;
  onCopyError?: () => void;
}

export default function KeyReveal({
  value,
  copyValue,
  label,
  mode = 'toggle',
  hideAfter = 5000,
  prefix = 0,
  suffix = 0,
  copyable = true,
  showIcon = true,
  disabled = false,
  width = 'auto',
  radius = 999,
  background = 'var(--gb-bg-2)',
  color = 'var(--gb-fg)',
  accent = 'var(--rh-orange)',
  stagger = 18,
  className = '',
  variant = 'standalone',
  fontSize = 13,
  onRequestEdit,
  onCopy,
  onCopyError,
}: KeyRevealProps) {
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const hideTimerRef = useRef<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const previousValueRef = useRef(value);
  const visibleCount = Math.min(32, Math.max(1, value.length - prefix - suffix));
  const visibleValue = revealed
    ? value
    : `${value.slice(0, Math.min(prefix, value.length))}${'•'.repeat(visibleCount)}${suffix > 0 ? value.slice(Math.max(prefix, value.length - suffix)) : ''}`;
  const style = {
    '--key-reveal-radius': `${radius}px`,
    '--key-reveal-bg': background,
    '--key-reveal-color': color,
    '--key-reveal-accent': accent,
    '--key-reveal-width': typeof width === 'number' ? `${width}px` : width,
    '--key-reveal-font-size': `${Math.max(13, fontSize)}px`,
    '--key-reveal-stagger': `${Math.max(0, stagger)}ms`,
    '--key-reveal-duration': `${Math.max(0, hideAfter)}ms`,
  } as CSSProperties;

  const clearHideTimer = () => {
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = null;
  };

  useEffect(() => {
    if (previousValueRef.current !== value) {
      previousValueRef.current = value;
      setRevealed(false);
      clearHideTimer();
    }
  }, [value]);

  useEffect(() => {
    if (!revealed || hideAfter <= 0 || mode === 'hold') return;
    clearHideTimer();
    hideTimerRef.current = window.setTimeout(() => setRevealed(false), hideAfter);
    const hide = () => setRevealed(false);
    const visibility = () => { if (document.hidden) hide(); };
    const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape') hide(); };
    window.addEventListener('blur', hide);
    document.addEventListener('visibilitychange', visibility);
    document.addEventListener('keydown', keydown);
    return () => {
      clearHideTimer();
      window.removeEventListener('blur', hide);
      document.removeEventListener('visibilitychange', visibility);
      document.removeEventListener('keydown', keydown);
    };
  }, [hideAfter, mode, revealed]);

  useEffect(() => () => {
    clearHideTimer();
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
  }, []);

  const toggleReveal = () => {
    if (disabled) return;
    if (revealed) {
      setRevealed(false);
      clearHideTimer();
    } else {
      setRevealed(true);
    }
  };

  const copy = async () => {
    if (!copyable || disabled) return;
    try {
      await writeClipboardText(copyValue ?? value);
      setCopied(true);
      setCopyFailed(false);
      onCopy?.();
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1400);
    } catch {
      setCopied(false);
      setCopyFailed(true);
      onCopyError?.();
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setCopyFailed(false), 1800);
    }
  };

  const handleBlur = (event: FocusEvent<HTMLSpanElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setRevealed(false);
  };

  const handleRevealPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (mode === 'hold' && !disabled) setRevealed(true);
  };
  const handleRevealPointerEnd = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (mode === 'hold') setRevealed(false);
  };

  return (
    <span className={`key-reveal key-reveal--${variant} ${className}`} style={style} data-revealed={revealed} onBlurCapture={handleBlur}>
      {showIcon ? (
        <button
          type="button"
          className="key-reveal__key-trigger"
          aria-label={`Edit ${label}`}
          title={`Edit ${label}`}
          disabled={disabled}
          onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); }}
          onClick={() => (onRequestEdit ? onRequestEdit() : toggleReveal())}
        >
          <KeyRound className="key-reveal__key-icon" size={15} aria-hidden="true" />
        </button>
      ) : null}
      <button
        type="button"
        className="key-reveal__value"
        aria-label={revealed ? `Sembunyikan ${label}` : `Tampilkan ${label}`}
        title={revealed ? `Sembunyikan ${label}` : `Tampilkan ${label}`}
        disabled={disabled}
        onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); }}
        onClick={() => (onRequestEdit ? onRequestEdit() : toggleReveal())}
      >
        <span aria-hidden="true">{visibleValue || '••••'}</span>
      </button>
      <button
        type="button"
        className="key-reveal__action"
        aria-label={revealed ? `Sembunyikan ${label}` : `Tampilkan ${label}`}
        title={revealed ? `Sembunyikan ${label}` : `Tampilkan ${label}`}
        disabled={disabled}
        onPointerDown={handleRevealPointerDown}
        onPointerUp={handleRevealPointerEnd}
        onPointerCancel={handleRevealPointerEnd}
        onPointerLeave={handleRevealPointerEnd}
        onClick={() => { if (mode === 'toggle') toggleReveal(); }}
      >
        {hideAfter > 0 && revealed && mode === 'toggle' ? (
          <svg className="key-reveal__countdown" viewBox="0 0 20 20" aria-hidden="true">
            <circle cx="10" cy="10" r="8" />
          </svg>
        ) : null}
        {revealed ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
      </button>
      {copyable ? (
        <button
          type="button"
          className="key-reveal__action"
          aria-label={`Salin ${label}`}
          title={copied ? 'Tersalin' : copyFailed ? 'Gagal menyalin' : `Salin ${label}`}
          disabled={disabled}
          onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); }}
          onClick={() => { void copy(); }}
        ><Copy size={14} aria-hidden="true" /></button>
      ) : null}
      <span className="key-reveal__status" role="status" aria-live="polite">{copied ? 'Tersalin' : copyFailed ? 'Gagal menyalin' : ''}</span>
    </span>
  );
}
