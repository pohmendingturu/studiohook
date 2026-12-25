import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { TerminalActivity } from '../lib/ipc';
import './CallChip.css';

interface CallChipProps {
  activities: TerminalActivity[];
  onRetry: (taskId: string) => void;
  onFocusTerminal: (sessionId: string) => void;
  onUnavailable: (taskId: string) => void;
  progressOpacity?: number;
  washOpacity?: number;
}

const statusText: Record<TerminalActivity['status'], string> = {
  running: 'berjalan', done: 'selesai', error: 'gagal', queued: 'antre',
};
const expectedMs = 2500;

function elapsed(startedAtMs: number, now: number): string {
  const ms = Math.max(0, now - startedAtMs);
  return ms < 10_000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} dtk`;
}

function MiniIcon({ kind }: { kind: 'terminal' | 'done' | 'error' | 'retry' }) {
  const paths = {
    terminal: <><path d="m5 7 4 4-4 4"/><path d="M12 15h7"/></>,
    done: <path d="m5 12 4 4L19 6"/>,
    error: <><circle cx="12" cy="12" r="9"/><path d="M12 8v5m0 3h.01"/></>,
    retry: <><path d="M20 7v5h-5"/><path d="M20 12a8 8 0 1 0 2 5"/></>,
  };
  return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[kind]}</svg>;
}

export default function CallChip({ activities, onRetry, onFocusTerminal, onUnavailable, progressOpacity = 1, washOpacity = 1 }: CallChipProps) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const baseTimerRef = useRef<HTMLSpanElement>(null);
  const overlayTimerRef = useRef<HTMLSpanElement>(null);
  const overlayRef = useRef<HTMLSpanElement>(null);
  const wipeAnimationRef = useRef<Animation | null>(null);
  const visible = useMemo(() => activities.filter((item) => item.status === 'running' || (item.endedAtMs && Date.now() - item.endedAtMs < 3000)), [activities]);
  const primary = useMemo(() => [...visible].sort((a, b) => {
    const rank = (item: TerminalActivity) => item.status === 'error' ? 0 : item.source === 'agent_hook' && item.status === 'running' ? 1 : item.source === 'internal_pty' && item.status === 'running' ? 2 : 3;
    return rank(a) - rank(b) || b.startedAtMs - a.startedAtMs;
  })[0], [visible]);

  const write = useCallback((ms: number) => {
    if (!primary || primary.status !== 'running') return;
    const value = elapsed(primary.startedAtMs, ms);
    if (baseTimerRef.current) baseTimerRef.current.textContent = value;
    if (overlayTimerRef.current) overlayTimerRef.current.textContent = value;
    setNow(ms);
  }, [primary]);
  useEffect(() => {
    if (!primary || primary.status !== 'running') return;
    write(Date.now());
    const id = window.setInterval(() => write(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [primary, write]);
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay || !primary) return;
    wipeAnimationRef.current?.cancel();
    wipeAnimationRef.current = null;
    if (primary.status === 'running') {
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reducedMotion) {
        overlay.style.clipPath = 'inset(0 10% 0 0)';
      } else {
        overlay.style.removeProperty('clip-path');
        const animation = overlay.animate(
          [
            { clipPath: 'inset(0 100% 0 0)' },
            { clipPath: 'inset(0 10% 0 0)' },
          ],
          { duration: expectedMs, easing: 'linear', fill: 'forwards' },
        );
        animation.currentTime = Math.min(expectedMs, Math.max(0, Date.now() - primary.startedAtMs));
        wipeAnimationRef.current = animation;
      }
    } else if (primary.status === 'done' || primary.status === 'error') {
      overlay.style.clipPath = 'inset(0 0 0 0)';
    } else {
      overlay.style.clipPath = 'inset(0 100% 0 0)';
    }
    return () => {
      wipeAnimationRef.current?.cancel();
      wipeAnimationRef.current = null;
    };
  }, [primary?.taskId, primary?.status, primary?.startedAtMs]);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!(event.target instanceof Element) || !event.target.closest('.call-chip-wrap')) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', key); };
  }, [open]);
  if (!primary) return null;
  const label = primary.agentName ?? primary.name;
  const timer = primary.status === 'running' ? elapsed(primary.startedAtMs, now) : statusText[primary.status];

  const focusOrRetry = (item: TerminalActivity) => {
    if (item.status === 'error' && item.retryable) onRetry(item.taskId);
    else {
      if (item.status === 'error') onUnavailable(item.taskId);
      if (item.source === 'internal_pty') onFocusTerminal(item.sessionId);
    }
  };

  return <div className="call-chip-wrap">
    <button type="button" data-status={primary.status} style={{ '--cc-progress-opacity': progressOpacity, '--cc-wash-opacity': washOpacity, borderRadius: 'var(--cc-radius)', paddingInline: 0 } as CSSProperties} className={`call-chip${primary.status === 'error' ? ' is-error' : ''}`} onClick={() => focusOrRetry(primary)} aria-label={`${primary.name} ${primary.argument}, ${statusText[primary.status]}`} title={`${primary.name} ${primary.argument} — ${statusText[primary.status]}`}>
      <span className="call-chip__layer call-chip__layer--base">
        <span className="call-chip__icon" aria-hidden="true"><MiniIcon kind={primary.status === 'error' ? 'error' : primary.status === 'done' ? 'done' : 'terminal'} /></span>
        <strong>{label}</strong>
        <span className="call-chip__argument">{primary.argument}</span>
        <span ref={baseTimerRef} className="call-chip__timer">{timer}</span>
      </span>
      <span ref={overlayRef} className="call-chip__layer call-chip__layer--overlay" aria-hidden="true">
        <span className="call-chip__icon"><MiniIcon kind={primary.status === 'error' ? 'error' : primary.status === 'done' ? 'done' : 'terminal'} /></span>
        <strong>{label}</strong>
        <span className="call-chip__argument">{primary.argument}</span>
        <span ref={overlayTimerRef} className="call-chip__timer">{timer}</span>
      </span>
    </button>
    {visible.length > 1 ? <button type="button" className="call-chip-more" style={{ borderRadius: 10, paddingInline: 8 }} aria-label={`Lihat ${visible.length - 1} aktivitas lainnya`} aria-expanded={open} onClick={() => setOpen((value) => !value)}>+{visible.length - 1}</button> : null}
    {open ? <div className="call-chip-popover" role="list" aria-label="Aktivitas perintah">{visible.map((item) => <div className="call-chip-popover__row" role="listitem" key={item.taskId}><button type="button" className="call-chip-popover__main" style={{ borderRadius: 6 }} onClick={() => { focusOrRetry(item); setOpen(false); }}><span><strong>{item.agentName ?? item.name}</strong><small>{item.argument}</small></span><span className="call-chip-popover__status">{item.status === 'running' ? elapsed(item.startedAtMs, now) : statusText[item.status]}</span></button>{item.status === 'error' && item.retryable ? <button type="button" className="call-chip-popover__retry" style={{ borderRadius: 10, paddingInline: 0 }} aria-label={`Ulangi ${item.name}`} onClick={() => { onRetry(item.taskId); setOpen(false); }}><MiniIcon kind="retry" /></button> : null}</div>)}</div> : null}
  </div>;
}
