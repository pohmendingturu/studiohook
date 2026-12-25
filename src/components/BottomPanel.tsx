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

const slateTerminalTheme = {
  background: '#262528',
  foreground: '#e6e4e8',
  cursor: '#f2f2f3',
  selectionBackground: '#45444a99',
  black: '#262528',
  red: '#e57a7d',
  green: '#9dc48c',
  yellow: '#dfc28c',
  blue: '#8cb8e0',
  magenta: '#b6a3dc',
  cyan: '#80c4c0',
  white: '#e6e4e8',
  brightBlack: '#9c99a0',
  brightRed: '#f19598',
  brightGreen: '#b4d8a6',
  brightYellow: '#edd3a6',
  brightBlue: '#a7c9e8',
  brightMagenta: '#c8b8e6',
  brightCyan: '#a0d5d0',
  brightWhite: '#f2f2f3',
};
import JellyRadio from './JellyRadio';

export type BottomPanelTab = 'terminal' | 'problems';

export interface TerminalCommandRequest {
  id: number;
  command: string;
  focusTerminal?: boolean;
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
  onCommandSent?: (id: number) => void;
  onCommandError?: (message: string) => void;
  terminalFocusNonce?: number;
  terminalFocusSessionId?: string | null;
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

function TerminalSessionView({ id, active, settings, theme, commandRequest, onCommandSent, onCommandError }: { id: string; active: boolean; settings: AppSettings['terminal']; theme: ThemePreference; commandRequest: TerminalCommandRequest | null; onCommandSent: (id: number) => void; onCommandError: (message: string) => void }) {
  const host = useRef<HTMLDivElement | null>(null);
  const terminal = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const lastCommand = useRef<number | null>(null);
  const commandErrorRef = useRef(onCommandError);
  commandErrorRef.current = onCommandError;
  const commandRequestRef = useRef(commandRequest);
  commandRequestRef.current = commandRequest;
  const [ptyReady, setPtyReady] = useState(false);
  const [commandFeedback, setCommandFeedback] = useState<{ message: string; stage: 'start' | 'send' } | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  useEffect(() => { setCommandFeedback((current) => current?.stage === 'start' ? current : null); }, [commandRequest?.id]);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const term = new Terminal({ fontFamily: "'JetBrains Mono', 'Fira Code', monospace", fontSize: settings.fontSize, lineHeight: 1.4, cursorBlink: true, theme: slateTerminalTheme });
    const addon = new FitAddon(); term.loadAddon(addon); term.open(element); terminal.current = term; fit.current = addon;
    let disposed = false; let offOutput: (() => void) | undefined; let offExit: (() => void) | undefined;
    void onPtyOutput((event) => { if (!disposed && event.terminalId === id) term.write(event.data); }).then((off) => { if (disposed) off(); else offOutput = off; });
    void onPtyExit((event) => { if (!disposed && event.terminalId === id) term.writeln('\r\n[Sesi shell selesai]'); }).then((off) => { if (disposed) off(); else offExit = off; });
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
    addon.fit(); void spawnPty(id, term.cols, term.rows).then(() => { if (!disposed) setPtyReady(true); }).catch((error: unknown) => { const message = error instanceof Error ? error.message : 'Sesi Terminal belum siap. Coba lagi setelah sesi aktif.'; term.writeln(`\r\n[Gagal memulai shell terminal.] ${message}`); setCommandFeedback({ message, stage: 'start' }); if (commandRequestRef.current) commandErrorRef.current(message); });
    return () => { disposed = true; observer.disconnect(); data.dispose(); offOutput?.(); offExit?.(); term.dispose(); terminal.current = null; fit.current = null; void killPty(id); };
  }, [id]);
  useEffect(() => { const term = terminal.current; const addon = fit.current; if (!term || !addon) return; term.options.fontSize = settings.fontSize; term.options.theme = slateTerminalTheme; if (active) { addon.fit(); void resizePty(id, term.cols, term.rows); if (ptyReady && commandRequest?.focusTerminal !== false) term.focus(); } }, [active, commandRequest?.focusTerminal, id, ptyReady, settings.fontSize, theme]);
  useEffect(() => {
    if (!active || !ptyReady || !commandRequest || lastCommand.current === commandRequest.id) return;
    const request = commandRequest;
    lastCommand.current = request.id;
    void writePty(id, `${request.command}\r`).then(() => onCommandSent(request.id)).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'Perintah tidak berhasil dikirim ke Terminal.';
      setCommandFeedback({ message, stage: 'send' });
      onCommandError(message);
    });
  }, [active, commandRequest, id, onCommandError, onCommandSent, ptyReady, retryNonce]);
  return <div className="terminal-session-view">
    <div ref={host} className={`xterm-host${active ? '' : ' is-hidden'}`} />
    {commandRequest && commandFeedback ? <div className="terminal-command-feedback" role="status" aria-live="polite">
      <span>{commandFeedback.message || (commandFeedback.stage === 'start' ? 'Terminal belum siap.' : 'Perintah belum terkirim.')}</span>
      <button type="button" onClick={() => {
        setCommandFeedback(null);
        if (commandFeedback.stage === 'start') {
          const term = terminal.current;
          if (term) void spawnPty(id, term.cols, term.rows).then(() => setPtyReady(true)).catch((error: unknown) => {
            const message = error instanceof Error ? error.message : 'Sesi Terminal belum siap.';
            setCommandFeedback({ message, stage: 'start' });
            onCommandError(message);
          });
        } else {
          lastCommand.current = null;
          setRetryNonce((value) => value + 1);
        }
      }}>{commandFeedback.stage === 'start' ? 'Coba lagi' : 'Kirim ulang'}</button>
      <button type="button" onClick={() => { if (commandRequest) void writeClipboardText(commandRequest.command).catch(() => onCommandError('Perintah tidak dapat disalin ke clipboard.')); }}>Salin perintah</button>
    </div> : null}
  </div>;
}

export function BottomPanel({ themePreference, terminalSettings, activeTab, diagnostics, activeFilePath, lspStatus, commandRequest, terminalFocusNonce, terminalFocusSessionId, onSelectTab, onSelectDiagnostic, onClosePanel, onCommandSent = () => {}, onCommandError = () => {} }: BottomPanelProps) {
  const makeId = () => `terminal-${crypto.randomUUID()}`;
  const [sessions, setSessions] = useState<string[]>(() => { const id = makeId(); return [id]; });
  const [activeId, setActiveId] = useState<string>(() => '');
  const [split, setSplit] = useState(false);
  const [secondId, setSecondId] = useState<string | null>(null);
  const [problemsScope, setProblemsScope] = useState<'all' | 'active'>('all');
  const [sentCommandId, setSentCommandId] = useState<number | null>(null);
  useEffect(() => { if (!activeId && sessions[0]) setActiveId(sessions[0]); }, [activeId, sessions]);
  useEffect(() => {
    if (!terminalFocusNonce || !terminalFocusSessionId || !sessions.includes(terminalFocusSessionId)) return;
    setActiveId(terminalFocusSessionId);
    onSelectTab('terminal');
  }, [onSelectTab, sessions, terminalFocusNonce, terminalFocusSessionId]);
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
  const pendingCommand = commandRequest && commandRequest.id !== sentCommandId ? commandRequest : null;
  const acknowledgeCommand = (id: number) => { setSentCommandId(id); onCommandSent(id); };
  const pane = (id: string | null, className: string) => id ? <div className={className} key={id}><TerminalSessionView id={id} active={activeTab === 'terminal' && activeId === id} settings={terminalSettings} theme={themePreference} commandRequest={pendingCommand} onCommandSent={acknowledgeCommand} onCommandError={onCommandError} /></div> : <div className={className}><span>Pilih sesi terminal untuk pane ini.</span>{sessions.filter((id) => id !== primaryId).map((id) => <button type="button" key={id} onClick={() => setSecondId(id)}>{id}</button>)}</div>;
  return <section className="bottom-panel" aria-label="Panel Bawah"><div className="bottom-panel-header"><div className="segmented-tabs" role="tablist"><button type="button" role="tab" aria-selected={activeTab === 'terminal'} className={`panel-tab ${activeTab === 'terminal' ? 'is-active' : ''}`} onClick={() => onSelectTab('terminal')}>Terminal</button><button type="button" role="tab" aria-selected={activeTab === 'problems'} className={`panel-tab ${activeTab === 'problems' ? 'is-active' : ''}`} onClick={() => onSelectTab('problems')}>Problems{visibleDiagnostics.length ? <span className="panel-tab-count">{visibleDiagnostics.length}</span> : null}</button></div>{activeTab === 'problems' ? <div className="problems-filter"><JellyRadio className="problems-filter-options" ariaLabel="Filter diagnostik" size="sm" value={problemsScope} items={[{ value: 'all', label: 'Semua Berkas' }, { value: 'active', label: 'Berkas Aktif' }]} onChange={(value) => { if (value === 'all' || value === 'active') setProblemsScope(value); }} chipColor="var(--surface-sidebar)" activeColor="var(--surface-hover)" textColor="var(--gb-fg-muted)" activeTextColor="var(--gb-fg)" radius={999} gap={5} swell={0.06} barge={3} shrink={0.02} jelly={0.75} bounce={0.2} stagger={14} /><span className="problems-count" aria-live="polite">{visibleDiagnostics.length} ditampilkan · {sortedDiagnostics.length} total</span></div> : null}<div className="bottom-panel-actions">{activeTab === 'terminal' ? <><span className="statusbar-item"><TerminalIcon size={13}/><span>{terminalSettings.shell}</span></span><button type="button" className="icon-btn" aria-label="Tambah sesi terminal" onClick={addSession}>+</button><button type="button" className="icon-btn" aria-label={split ? 'Tutup split terminal' : 'Split terminal'} onClick={toggleSplit}>▥</button></> : null}<button type="button" className="icon-btn" onClick={onClosePanel} aria-label="Tutup panel bawah"><X size={14}/></button></div></div><div className="terminal-session-tabs" role="tablist" aria-label="Sesi terminal">{sessions.map((id) => <div className={`terminal-session-tab${id === activeId ? ' is-active' : ''}`} key={id}><button type="button" role="tab" aria-selected={id === activeId} onClick={() => setActiveId(id)}>{id.slice(-6)}</button><button type="button" aria-label={`Tutup sesi ${id}`} onClick={() => closeSession(id)}>×</button></div>)}</div><div className={`bottom-panel-body${split && activeTab === 'terminal' ? ' terminal-split' : ''}`}>{activeTab === 'terminal' ? <>{pane(primaryId, 'terminal-pane')}{split ? pane(secondaryId, 'terminal-pane') : null}</> : <div className="problems-list" role="list">{lspStatus ? <div className={`problems-notice ${lspStatus.available ? 'is-available' : 'is-warning'}`} aria-live="polite"><strong>{lspStatus.available ? `Server aktif: ${lspStatus.serverName}` : `Server tidak tersedia: ${lspStatus.serverName}`}</strong><span>Diagnostik {lspStatus.capabilities.diagnostics ? 'aktif' : 'tidak tersedia'} · Completion {lspStatus.capabilities.completion ? 'aktif' : 'tidak tersedia'} · Hover {lspStatus.capabilities.hover ? 'aktif' : 'tidak tersedia'} · Go to Definition {lspStatus.capabilities.definition ? 'aktif' : 'tidak tersedia'}</span>{lspStatus.message ? <span>{lspStatus.message}</span> : null}</div> : <div className="problems-notice is-neutral" aria-live="polite">Belum ada status server bahasa untuk berkas aktif.</div>}{visibleDiagnostics.length === 0 ? <div className="problems-empty">{problemsScope === 'active' ? activeFilePath ? 'Tidak ada masalah di berkas aktif. Masalah di berkas lain tetap tercatat pada Semua Berkas.' : `Tidak ada berkas aktif. Ada ${sortedDiagnostics.length} masalah di Semua Berkas.` : 'Tidak ada masalah yang dilaporkan oleh language server.'}</div> : visibleDiagnostics.map((item, index) => <button key={`${item.filePath}-${item.startLine}-${index}`} type="button" role="listitem" className="problem-row" onClick={() => onSelectDiagnostic(item.filePath, item.startLine, item.startColumn)}><span className={`problem-severity is-${item.severity}`}>{item.severity === 'error' ? <AlertCircle size={14}/> : item.severity === 'warning' ? <AlertTriangle size={14}/> : <Info size={14}/>}</span><span className="problem-message">{item.message}</span><span className="problem-location">{item.filePath}:{item.startLine}:{item.startColumn}</span></button>)}</div>}</div></section>;
}
