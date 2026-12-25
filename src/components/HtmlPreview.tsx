import { useEffect, useMemo, useRef } from 'react';
import { Columns2, Maximize2, RefreshCw, X } from 'lucide-react';
import './HtmlPreview.css';

export type HtmlPreviewMode = 'split' | 'full';

interface HtmlPreviewProps {
  content: string;
  mode: HtmlPreviewMode;
  allowScripts: boolean;
  live: boolean;
  onModeChange: (mode: HtmlPreviewMode) => void;
  onToggleScripts: () => void;
  onToggleLive: () => void;
  onRefresh: () => void;
  onClose: () => void;
}

export function HtmlPreview({ content, mode, allowScripts, live, onModeChange, onToggleScripts, onToggleLive, onRefresh, onClose }: HtmlPreviewProps) {
  const rootRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const observer = new ResizeObserver(([entry]) => {
      root.dataset.narrow = entry.contentRect.width < 560 ? 'true' : 'false';
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, []);
  const notes = useMemo(() => {
    const localAsset = /(?:src|href)\s*=\s*["'](?!data:|#|https?:|\/\/|mailto:|tel:)[^"']+["']/i.test(content);
    const remoteAsset = /(?:src|href)\s*=\s*["'](?:https?:)?\/\//i.test(content);
    const hasScripts = /<script\b/i.test(content);
    return { localAsset, remoteAsset, hasScripts };
  }, [content]);

  return <section ref={rootRef} className={`html-preview${mode === 'split' ? ' is-split' : ' is-full'}`} aria-label="Preview Website">
    <div className="html-preview-toolbar">
      <strong>Preview Website</strong>
      <div className="html-preview-controls">
        <button type="button" className={mode === 'split' ? 'is-active' : ''} aria-pressed={mode === 'split'} onClick={() => onModeChange('split')} title="Preview berdampingan"><Columns2 size={15} /> Split</button>
        <button type="button" className={mode === 'full' ? 'is-active' : ''} aria-pressed={mode === 'full'} onClick={() => onModeChange('full')} title="Preview penuh"><Maximize2 size={14} /> Penuh</button>
        <button type="button" onClick={onRefresh} title="Segarkan Preview"><RefreshCw size={14} /> Refresh</button>
        <button type="button" className={allowScripts ? 'is-active' : ''} aria-pressed={allowScripts} onClick={onToggleScripts} title="Script hanya aktif di sandbox tanpa akses same-origin">Script: {allowScripts ? 'Aktif' : 'Mati'}</button>
        <button type="button" className={live ? 'is-active' : ''} aria-pressed={live} onClick={onToggleLive} title="Sinkronkan perubahan dengan jeda 400 ms">Live: {live ? 'Aktif' : 'Mati'}</button>
        <button type="button" className="html-preview-close" onClick={onClose} aria-label="Tutup Preview" title="Tutup"><X size={15} /></button>
      </div>
    </div>
    {notes.hasScripts && !allowScripts ? <p className="html-preview-note">Berkas ini berisi script. Script sedang mati secara default; aktifkan hanya untuk Preview terisolasi.</p> : null}
    {notes.localAsset || notes.remoteAsset ? <p className="html-preview-note">Aset lokal relatif atau URL eksternal dapat diblokir CSP WebView. Gunakan server Preview backend atau buka berkas di browser untuk halaman multi-file.</p> : null}
    <iframe
      className="html-preview-frame"
      title="Pratinjau HTML"
      srcDoc={content}
      sandbox={allowScripts ? 'allow-scripts allow-forms' : ''}
      referrerPolicy="no-referrer"
    />
  </section>;
}
