import type { CSSProperties } from 'react';
import './RewriteDiff.css';

export interface RewriteDiffProps {
  original: string;
  suggestion: string;
  title: string;
  surfaceColor?: string;
  color?: string;
  addedColor?: string;
  removedColor?: string;
  radius?: number;
  fontSize?: number;
  strikeThrough?: boolean;
  width?: number;
  onUndo: () => void;
  onClose: () => void;
}

function preview(text: string): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (!trimmed) return '∅';
  return trimmed.length > 180 ? `${trimmed.slice(0, 177)}…` : trimmed;
}

export default function RewriteDiff({
  original,
  suggestion,
  title,
  surfaceColor = 'var(--surface-sidebar)',
  color = 'var(--gb-fg)',
  addedColor = 'var(--gb-green)',
  removedColor = 'var(--gb-red)',
  radius = 16,
  fontSize = 13,
  strikeThrough = true,
  width = 408,
  onUndo,
  onClose,
}: RewriteDiffProps) {
  const style = {
    '--rewrite-bg': surfaceColor,
    '--rewrite-ink': color,
    '--rewrite-added': addedColor,
    '--rewrite-removed': removedColor,
    '--rewrite-radius': `${radius}px`,
    '--rewrite-font-size': `${fontSize}px`,
    '--rewrite-width': `${width}px`,
    '--rewrite-strike': strikeThrough ? 'line-through' : 'none',
  } as CSSProperties;

  return (
    <section className="rewrite-diff" style={style} aria-label="Ringkasan perubahan penggantian">
      <header className="rewrite-diff__header">
        <strong>{title}</strong>
        <button type="button" className="rewrite-diff__close" aria-label="Tutup ringkasan perubahan" title="Tutup" onClick={onClose}>×</button>
      </header>
      <div className="rewrite-diff__content" aria-live="polite">
        <del>{preview(original)}</del>
        <span className="rewrite-diff__arrow" aria-hidden="true">→</span>
        <ins>{preview(suggestion)}</ins>
      </div>
      <footer className="rewrite-diff__actions">
        <button type="button" className="rewrite-diff__undo" onClick={onUndo}>Urungkan</button>
        <button type="button" className="rewrite-diff__dismiss" onClick={onClose}>Tutup</button>
      </footer>
    </section>
  );
}
