import { useEffect, useRef, useState } from 'react';
import { searchWorkspaceSymbols, WorkspaceSymbolResult } from '../lib/ipc';

export interface SymbolPickerItem extends WorkspaceSymbolResult {}

interface SymbolPickerProps {
  mode: 'document' | 'workspace' | 'locations';
  items: SymbolPickerItem[];
  onSelect: (item: SymbolPickerItem) => void;
  onClose: () => void;
}

export function SymbolPicker({ mode, items, onSelect, onClose }: SymbolPickerProps) {
  const [query, setQuery] = useState('');
  const [workspaceItems, setWorkspaceItems] = useState<SymbolPickerItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const requestRef = useRef(0);

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => {
    if (mode !== 'workspace') return;
    const request = ++requestRef.current;
    setError(null);
    if (query.trim().length < 2) { setWorkspaceItems([]); return; }
    const timer = window.setTimeout(() => {
      void searchWorkspaceSymbols(query.trim(), 100)
        .then((result) => { if (requestRef.current === request) setWorkspaceItems(result); })
        .catch(() => { if (requestRef.current === request) setError('Pencarian simbol gagal.'); });
    }, 160);
    return () => window.clearTimeout(timer);
  }, [mode, query]);

  const source = mode === 'workspace' ? workspaceItems : items;
  const normalized = query.trim().toLocaleLowerCase();
  const visible = mode === 'workspace' || !normalized ? source : source.filter((item) => `${item.name} ${item.kind} ${item.filePath} ${item.detail ?? ''}`.toLocaleLowerCase().includes(normalized));
  const close = () => { onClose(); window.requestAnimationFrame(() => document.querySelector<HTMLElement>('.cm-editor')?.focus()); };
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); setActiveIndex((index) => visible.length ? (index + 1) % visible.length : 0); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActiveIndex((index) => visible.length ? (index - 1 + visible.length) % visible.length : 0); }
    else if (event.key === 'Enter' && visible[activeIndex]) { event.preventDefault(); onSelect(visible[activeIndex]); }
  };
  const title = mode === 'document' ? 'Go to Symbol dalam Berkas' : mode === 'workspace' ? 'Cari Symbol di Workspace' : 'Pilih Lokasi Definisi';

  return <div className="symbol-picker-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
    <section className="symbol-picker" role="dialog" aria-modal="true" aria-label={title} onKeyDown={handleKeyDown}>
      <input ref={inputRef} className="symbol-picker-input" value={query} onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }} placeholder={title} aria-label={title} />
      {error ? <div className="symbol-picker-error" role="status">{error}</div> : null}
      <div className="symbol-picker-results" role="listbox" aria-label="Hasil simbol">
        {visible.map((item, index) => <button type="button" role="option" aria-selected={index === activeIndex} className={`symbol-picker-item${index === activeIndex ? ' is-active' : ''}`} key={`${item.filePath}:${item.line}:${item.column}:${item.name}`} onMouseEnter={() => setActiveIndex(index)} onClick={() => onSelect(item)}>
          <span className="symbol-picker-name">{item.name}</span><span className="symbol-picker-kind">{item.kind}</span><span className="symbol-picker-path">{item.filePath}</span><span className="symbol-picker-position">{item.line}:{item.column}</span>
        </button>)}
        {visible.length === 0 && !error ? <div className="symbol-picker-empty">{mode === 'workspace' && query.trim().length < 2 ? 'Ketik minimal 2 karakter.' : 'Tidak ada hasil.'}</div> : null}
      </div>
    </section>
  </div>;
}
