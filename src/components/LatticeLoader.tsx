import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import type { AgentTurn } from '../lib/ipc';
import './LatticeLoader.css';

interface LatticeLoaderProps {
  agent: AgentTurn['agent'];
  status: AgentTurn['status'];
  elapsed: number;
  title: string;
  agentLabel?: string;
  label?: string;
  doneLabel?: string;
  errorLabel?: string;
  pattern?: 'orbit';
  grid?: 3;
  shape?: 'round';
  color?: string;
  doneColor?: string;
  errorColor?: string;
  cellSize?: number;
  gap?: number;
  fontSize?: number;
  step?: number;
  idleOpacity?: number;
  glow?: boolean;
  showTimer?: boolean;
}

function elapsedLabel(seconds: number): string {
  return `${Math.max(0, seconds).toFixed(1)}s`;
}

export function LatticeLoader({
  agent,
  status,
  elapsed,
  title,
  agentLabel,
  label = 'Bekerja',
  doneLabel = 'Selesai dalam',
  errorLabel = 'Gagal setelah',
  pattern = 'orbit',
  grid = 3,
  shape = 'round',
  color = 'var(--gb-fg)',
  doneColor = 'var(--gb-green)',
  errorColor = 'var(--gb-red)',
  cellSize = 6,
  gap = 2,
  fontSize = 14,
  step = 90,
  idleOpacity = 0.15,
  glow = false,
  showTimer = true,
}: LatticeLoaderProps) {
  const [reducedMotion, setReducedMotion] = useState(false);
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  const statusColor = status === 'done' ? doneColor : status === 'error' ? errorColor : color;
  const statusLabel = status === 'done' ? doneLabel : status === 'error' ? errorLabel : label;
  const announceDuration = elapsed < 60
    ? `${Math.max(0, Math.floor(elapsed))} detik`
    : `${Math.floor(elapsed / 60)} menit ${Math.floor(elapsed % 60)} detik`;
  const announcement = status === 'working'
    ? `${label}, sedang berjalan`
    : `${statusLabel} ${announceDuration}`;
  const style = {
    '--ll-color': statusColor,
    '--ll-idle-opacity': idleOpacity,
    '--ll-cell-size': `${cellSize}px`,
    '--ll-gap': `${gap}px`,
    '--ll-font-size': `${fontSize}px`,
    '--ll-step': `${step}ms`,
  } as CSSProperties;
  const cells = Array.from({ length: grid * grid }, (_, index) => {
    const orbitOrder = [1, 2, 5, 8, 7, 6, 3, 0, 4];
    const delayStep = grid === 3 ? orbitOrder.indexOf(index) : index;
    return <span
      key={index}
      className={`lattice-loader__cell lattice-loader__cell--${pattern}${shape === 'round' ? ' is-round' : ''}${glow ? ' has-glow' : ''}`}
      style={{ '--ll-delay': `${Math.max(0, delayStep) * step}ms` } as CSSProperties}
      aria-hidden="true"
    />;
  });

  return <span className={`lattice-loader lattice-loader--${status}${reducedMotion ? ' is-reduced-motion' : ''}`} style={style} role="status" title={title} aria-label={`${agentLabel ?? `${agent} CLI`}: ${announcement}`}>
    {status === 'working' ? <span className="lattice-loader__grid" aria-hidden="true">{cells}</span> : (
      <span className="lattice-loader__mark" aria-hidden="true">
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          {status === 'done' ? <path d="m4 10 4 4 8-8" /> : <path d="m5 5 10 10M15 5 5 15" />}
        </svg>
      </span>
    )}
    <span className="lattice-loader__copy">
      <span className="lattice-loader__label">{statusLabel}</span>
      {showTimer ? <span className="lattice-loader__timer">{elapsedLabel(elapsed)}</span> : null}
    </span>
  </span>;
}

export default LatticeLoader;
