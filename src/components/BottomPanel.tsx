import { useEffect, useMemo, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import {
  AlertCircle,
  AlertTriangle,
  Info,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import {
  AppSettings,
  LspDiagnosticItem,
  LspStartStatus,
  onPtyExit,
  onPtyOutput,
  resizePty,
  spawnPty,
  writePty,
  killPty,
  readClipboardText,
  writeClipboardText,
} from '../lib/ipc';
import { ThemePreference } from './TitleBar';

export type BottomPanelTab = 'terminal' | 'problems';

export interface TerminalCommandRequest {
  id: number;
  command: string;
}

interface BottomPanelProps {
  workspacePath: string | null;
  themePreference: ThemePreference;
  terminalSettings: AppSettings['terminal'];
  activeTab: BottomPanelTab;
  diagnostics: LspDiagnosticItem[];
  activeFilePath: string | null;
  lspStatus: LspStartStatus | null;
  commandRequest: TerminalCommandRequest | null;
  terminalFocusNonce?: number;
  onSelectTab: (tab: BottomPanelTab) => void;
  onSelectDiagnostic: (filePath: string, line: number, column: number) => void;
  onClosePanel: () => void;
}

function severityOrder(severity: LspDiagnosticItem['severity']): number {
  switch (severity) {
    case 'error':
      return 0;
    case 'warning':
      return 1;
    case 'info':
      return 2;
    default:
      return 3;
  }
}

function TerminalSessionView({ id, active, settings, theme, commandRequest }: { id: string; active: boolean; settings: AppSettings['terminal']; theme: ThemePreference; commandRequest: TerminalCommandRequest | null }) {
  const host = useRef<HTMLDivElement | null>(null);
  const terminal = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const lastCommand = useRef<number | null>(null);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const term = new Terminal({ fontFamily: "'JetBrains Mono', 'Fira Code', monospace", fontSize: settings.fontSize, lineHeight: 1.4, cursorBlink: true, theme: { background: theme === 'gruvbox-hard' ? '#222425' : '#282828', foreground: '#ebdbb2', cursor: '#FF8C00' } });
    const addon = new FitAddon(); term.loadAddon(addon); term.open(element); terminal.current = term; fit.current = addon;
    let disposed = false; let offOutput: (() => void) | undefined; let offExit: (() => void) | undefined;
    void onPtyOutput((event) => { if (!disposed && event.terminalId === id) term.write(event.data); }).then((off) => { if (disposed) off(); else offOutput = off; });
    void onPtyExit((event) => { if (!disposed && event.terminalId === id) term.writeln('\\r\\n[Sesi shell selesai]'); }).then((off) => { if (disposed) off(); else offExit = off; });
    const data = term.onData((value) => void writePty(id, value));
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown' || !event.ctrlKey || !event.shiftKey || event.altKey) return true;
      const key = event.key.toLowerCase();
      if (key === 'c' && term.hasSelection()) {
        event.preventDefault();
        void writeClipboardText(term.getSelection()).catch(() => {});
        return false;
      }
      if (key === 'v') {
        event.preventDefault();
        void readClipboardText().then((text) => { if (text) return writePty(id, text); }).catch(() => {});
        return false;
      }
      return true;
    });
    const observer = new ResizeObserver(() => { if (!disposed && element.offsetParent !== null) { addon.fit(); void resizePty(id, term.cols, term.rows); } }); observer.observe(element);
    addon.fit(); void spawnPty(id, term.cols, term.rows).catch(() => term.writeln('\\r\\n[Gagal memulai shell terminal.]'));
    return () => { disposed = true; observer.disconnect(); data.dispose(); offOutput?.(); offExit?.(); term.dispose(); terminal.current = null; fit.current = null; void killPty(id); };
  }, [id]);
  useEffect(() => { const term = terminal.current; const addon = fit.current; if (!term || !addon) return; term.options.fontSize = settings.fontSize; term.options.theme = { ...term.options.theme, background: theme === 'gruvbox-hard' ? '#222425' : '#282828' }; if (active) { addon.fit(); void resizePty(id, term.cols, term.rows); term.focus(); } }, [active, id, settings.fontSize, theme]);
  useEffect(() => { if (!active || !commandRequest || lastCommand.current === commandRequest.id) return; lastCommand.current = commandRequest.id; void writePty(id, `${commandRequest.command}\\r`); }, [active, commandRequest, id]);
  return <div ref={host} className={`xterm-host${active ? '' : ' is-hidden'}`} />;
}

export function BottomPanel({ themePreference, terminalSettings, activeTab, diagnostics, activeFilePath, lspStatus, commandRequest, onSelectTab, onSelectDiagnostic, onClosePanel }: BottomPanelProps) {
  const makeId = () => `terminal-${crypto.randomUUID()}`;
  const [sessions, setSessions] = useState<string[]>(() => { const id = makeId(); return [id]; });
  const [activeId, setActiveId] = useState<string>(() => '');
  const [split, setSplit] = useState(false);
  const [secondId, setSecondId] = useState<string | null>(null);
  const [problemsScope, setProblemsScope] = useState<'all' | 'active'>('all');
  useEffect(() => { if (!activeId && sessions[0]) setActiveId(sessions[0]); }, [activeId, sessions]);
  const sortedDiagnostics = useMemo(() => [...diagnostics].sort((a, b) => severityOrder(a.severity) - severityOrder(b.severity) || a.filePath.localeCompare(b.filePath) || a.startLine - b.startLine), [diagnostics]);
  const visibleDiagnostics = useMemo(
    () => problemsScope === 'active' && activeFilePath
      ? sortedDiagnostics.filter((item) => item.filePath === activeFilePath)
      : problemsScope === 'active' ? [] : sortedDiagnostics,
    [activeFilePath, problemsScope, sortedDiagnostics],
  );
  const addSession = () => { const id = makeId(); setSessions((items) => [...items, id]); setActiveId(id); };
  const closeSession = (id: string) => { void killPty(id); setSessions((items) => { const next = items.filter((item) => item !== id); if (!next.length) { const replacement = makeId(); setActiveId(replacement); return [replacement]; } if (activeId === id) setActiveId(next[0]); return next; }); if (secondId === id) setSecondId(null); };
  const toggleSplit = () => { if (split) { setSplit(false); setSecondId(null); } else { const other = sessions.find((id) => id !== activeId); setSecondId(other ?? null); setSplit(true); } };
  const primaryId = activeId;
  const secondaryId = split ? (secondId && sessions.includes(secondId) && secondId !== primaryId ? secondId : sessions.find((id) => id !== primaryId) ?? null) : null;
  useEffect(() => { if (split && secondaryId) setSecondId(secondaryId); }, [split, secondaryId]);
  const pane = (id: string | null, className: string) => id ? <div className={className} key={id}><TerminalSessionView id={id} active={activeTab === 'terminal' && activeId === id} settings={terminalSettings} theme={themePreference} commandRequest={commandRequest} /></div> : <div className={className}><span>Pilih sesi terminal untuk pane ini.</span>{sessions.filter((id) => id !== primaryId).map((id) => <button type="button" key={id} onClick={() => setSecondId(id)}>{id}</button>)}</div>;
  return <section className="bottom-panel" aria-label="Panel Bawah"><div className="bottom-panel-header"><div className="segmented-tabs" role="tablist"><button type="button" role="tab" aria-selected={activeTab === 'terminal'} className={`panel-tab ${activeTab === 'terminal' ? 'is-active' : ''}`} onClick={() => onSelectTab('terminal')}>Terminal</button><button type="button" role="tab" aria-selected={activeTab === 'problems'} className={`panel-tab ${activeTab === 'problems' ? 'is-active' : ''}`} onClick={() => onSelectTab('problems')}>Problems{visibleDiagnostics.length ? <span className="panel-tab-count">{visibleDiagnostics.length}</span> : null}</button></div>{activeTab === 'problems' ? <div className="problems-filter" role="group" aria-label="Filter diagnostik"><button type="button" aria-pressed={problemsScope === 'all'} className={problemsScope === 'all' ? 'is-active' : ''} onClick={() => setProblemsScope('all')}>Semua Berkas</button><button type="button" aria-pressed={problemsScope === 'active'} className={problemsScope === 'active' ? 'is-active' : ''} onClick={() => setProblemsScope('active')}>Berkas Aktif</button><span className="problems-count" aria-live="polite">{visibleDiagnostics.length} ditampilkan · {sortedDiagnostics.length} total</span></div> : null}<div className="bottom-panel-actions">{activeTab === 'terminal' ? <><span className="statusbar-item"><TerminalIcon size={13}/><span>{terminalSettings.shell}</span></span><button type="button" className="icon-btn" aria-label="Tambah sesi terminal" onClick={addSession}>+</button><button type="button" className="icon-btn" aria-label={split ? 'Tutup split terminal' : 'Split terminal'} onClick={toggleSplit}>▥</button></> : null}<button type="button" className="icon-btn" onClick={onClosePanel} aria-label="Tutup panel bawah"><X size={14}/></button></div></div><div className="terminal-session-tabs" role="tablist" aria-label="Sesi terminal">{sessions.map((id) => <div className={`terminal-session-tab${id === activeId ? ' is-active' : ''}`} key={id}><button type="button" role="tab" aria-selected={id === activeId} onClick={() => setActiveId(id)}>{id.slice(-6)}</button><button type="button" aria-label={`Tutup sesi ${id}`} onClick={() => closeSession(id)}>×</button></div>)}</div><div className={`bottom-panel-body${split && activeTab === 'terminal' ? ' terminal-split' : ''}`}>{activeTab === 'terminal' ? <>{pane(primaryId, 'terminal-pane')}{split ? pane(secondaryId, 'terminal-pane') : null}</> : <div className="problems-list" role="list">{lspStatus ? <div className="problems-notice" aria-live="polite"><strong>{lspStatus.available ? `Server aktif: ${lspStatus.serverName}` : `Server tidak tersedia: ${lspStatus.serverName}`}</strong><span>Diagnostik {lspStatus.capabilities.diagnostics ? 'aktif' : 'tidak tersedia'} · Completion {lspStatus.capabilities.completion ? 'aktif' : 'tidak tersedia'} · Hover {lspStatus.capabilities.hover ? 'aktif' : 'tidak tersedia'} · Go to Definition {lspStatus.capabilities.definition ? 'aktif' : 'tidak tersedia'}</span>{lspStatus.message ? <span>{lspStatus.message}</span> : null}</div> : <div className="problems-notice" aria-live="polite">Belum ada status server bahasa untuk berkas aktif.</div>}{visibleDiagnostics.length === 0 ? <div className="problems-empty">{problemsScope === 'active' ? activeFilePath ? 'Tidak ada masalah di berkas aktif. Masalah di berkas lain tetap tercatat pada Semua Berkas.' : `Tidak ada berkas aktif. Ada ${sortedDiagnostics.length} masalah di Semua Berkas.` : 'Tidak ada masalah yang dilaporkan oleh language server.'}</div> : visibleDiagnostics.map((item, index) => <button key={`${item.filePath}-${item.startLine}-${index}`} type="button" role="listitem" className="problem-row" onClick={() => onSelectDiagnostic(item.filePath, item.startLine, item.startColumn)}><span className={`problem-severity is-${item.severity}`}>{item.severity === 'error' ? <AlertCircle size={14}/> : item.severity === 'warning' ? <AlertTriangle size={14}/> : <Info size={14}/>}</span><span className="problem-message">{item.message}</span><span className="problem-location">{item.filePath}:{item.startLine}:{item.startColumn}</span></button>)}</div>}</div></section>;
}
