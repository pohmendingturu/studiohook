import { useEffect, useMemo, useRef } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import {
  AlertCircle,
  AlertTriangle,
  Eraser,
  Info,
  RotateCcw,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import {
  AppSettings,
  LspDiagnosticItem,
  onPtyExit,
  onPtyOutput,
  resizePty,
  spawnPty,
  writePty,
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
  lspMessage: string | null;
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

function startTerminalProcess(term: Terminal): void {
  void spawnPty(term.cols, term.rows).catch((error: unknown) => {
    const message =
      typeof error === 'object' &&
      error !== null &&
      'message' in error &&
      typeof error.message === 'string'
        ? error.message
        : 'Gagal memulai shell terminal.';
    term.writeln(`\r\n[${message}]`);
  });
}

export function BottomPanel({
  workspacePath,
  themePreference,
  terminalSettings,
  activeTab,
  diagnostics,
  lspMessage,
  commandRequest,
  terminalFocusNonce,
  onSelectTab,
  onSelectDiagnostic,
  onClosePanel,
}: BottomPanelProps) {
  const terminalContainerRef = useRef<HTMLDivElement | null>(null);
  const terminalInstanceRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const prevWorkspacePathRef = useRef<string | null>(workspacePath);
  const lastCommandIdRef = useRef<number | null>(null);

  useEffect(() => {
    const container = terminalContainerRef.current;
    if (!container) return;

    const term = new Terminal({
      fontFamily: "'JetBrains Mono', 'Fira Code', 'Source Code Pro', monospace",
      fontSize: terminalSettings.fontSize,
      lineHeight: 1.4,
      cursorBlink: true,
      theme: {
        background: themePreference === 'gruvbox-hard' ? '#222425' : '#282828',
        foreground: '#ebdbb2',
        cursor: '#FF8C00',
        cursorAccent: '#1d2021',
        selectionBackground: 'rgba(255, 140, 0, 0.25)',
        black: '#1d2021',
        red: '#fb4934',
        green: '#b8bb26',
        yellow: '#fabd2f',
        blue: '#83a598',
        magenta: '#d3869b',
        cyan: '#8ec07c',
        white: '#ebdbb2',
        brightBlack: '#928374',
        brightRed: '#fb4934',
        brightGreen: '#b8bb26',
        brightYellow: '#fabd2f',
        brightBlue: '#83a598',
        brightMagenta: '#d3869b',
        brightCyan: '#8ec07c',
        brightWhite: '#fbf1c7',
      },
    });

    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true;
      const key = event.key.toLowerCase();

      if (event.ctrlKey && event.shiftKey && !event.altKey && key === 'c') {
        const selection = term.getSelection();
        if (selection) {
          void navigator.clipboard.writeText(selection).catch(() => {});
        }
        event.preventDefault();
        return false;
      }

      if (event.ctrlKey && event.shiftKey && !event.altKey && key === 'v') {
        event.preventDefault();
        void navigator.clipboard
          .readText()
          .then((text) => {
            if (text) {
              void writePty(text);
            }
          })
          .catch(() => {});
        return false;
      }

      return true;
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(container);
    fitAddon.fit();

    terminalInstanceRef.current = term;
    fitAddonRef.current = fitAddon;

    let isDisposed = false;
    let unlistenOutput: (() => void) | null = null;
    let unlistenExit: (() => void) | null = null;

    void onPtyOutput((chunk: string) => {
      if (!isDisposed) {
        term.write(chunk);
      }
    }).then((fn) => {
      if (isDisposed) {
        fn();
      } else {
        unlistenOutput = fn;
      }
    });

    void onPtyExit(() => {
      if (!isDisposed) {
        term.writeln('\r\n[Sesi shell selesai]');
      }
    }).then((fn) => {
      if (isDisposed) {
        fn();
      } else {
        unlistenExit = fn;
      }
    });

    const dataDisposable = term.onData((data: string) => {
      void writePty(data);
    });

    startTerminalProcess(term);

    const resizeObserver = new ResizeObserver(() => {
      if (isDisposed) return;
      if (container.offsetParent === null) return;
      fitAddon.fit();
      void resizePty(term.cols, term.rows);
    });
    resizeObserver.observe(container);

    return () => {
      isDisposed = true;
      resizeObserver.disconnect();
      dataDisposable.dispose();
      if (unlistenOutput) unlistenOutput();
      if (unlistenExit) unlistenExit();
      term.dispose();
      terminalInstanceRef.current = null;
      fitAddonRef.current = null;
    };
  }, []);

  useEffect(() => {
    const term = terminalInstanceRef.current;
    if (!term) return;
    term.options.theme = {
      ...term.options.theme,
      background: themePreference === 'gruvbox-hard' ? '#222425' : '#282828',
    };
  }, [themePreference]);

  useEffect(() => {
    const term = terminalInstanceRef.current;
    const container = terminalContainerRef.current;
    const fitAddon = fitAddonRef.current;
    if (!term || !container || !fitAddon) return;

    term.options.fontSize = terminalSettings.fontSize;
    if (container.offsetParent !== null) {
      fitAddon.fit();
      void resizePty(term.cols, term.rows);
    }
  }, [terminalSettings.fontSize]);

  useEffect(() => {
    if (prevWorkspacePathRef.current === workspacePath) return;
    prevWorkspacePathRef.current = workspacePath;

    const term = terminalInstanceRef.current;
    const fitAddon = fitAddonRef.current;
    if (!term || !fitAddon) return;
    fitAddon.fit();
    startTerminalProcess(term);
  }, [workspacePath]);

  useEffect(() => {
    if (activeTab !== 'terminal') return;
    const term = terminalInstanceRef.current;
    const fitAddon = fitAddonRef.current;
    if (!term || !fitAddon) return;
    const timer = window.setTimeout(() => {
      fitAddon.fit();
      void resizePty(term.cols, term.rows);
      term.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [activeTab, terminalFocusNonce]);

  useEffect(() => {
    if (!commandRequest) return;
    if (lastCommandIdRef.current === commandRequest.id) return;
    lastCommandIdRef.current = commandRequest.id;

    const timer = window.setTimeout(() => {
      if (fitAddonRef.current && terminalInstanceRef.current) {
        fitAddonRef.current.fit();
        void resizePty(
          terminalInstanceRef.current.cols,
          terminalInstanceRef.current.rows,
        );
        terminalInstanceRef.current.focus();
      }
      void writePty(`${commandRequest.command}\r`);
    }, 60);

    return () => window.clearTimeout(timer);
  }, [commandRequest]);

  const sortedDiagnostics = useMemo(
    () =>
      [...diagnostics].sort((a, b) => {
        const sevDiff = severityOrder(a.severity) - severityOrder(b.severity);
        if (sevDiff !== 0) return sevDiff;
        const pathDiff = a.filePath.localeCompare(b.filePath);
        if (pathDiff !== 0) return pathDiff;
        return a.startLine - b.startLine;
      }),
    [diagnostics],
  );

  const handleClearTerminal = () => {
    const term = terminalInstanceRef.current;
    if (!term) return;
    term.clear();
    term.focus();
  };

  const handleRestartTerminal = () => {
    const term = terminalInstanceRef.current;
    const fitAddon = fitAddonRef.current;
    if (!term || !fitAddon) return;
    term.clear();
    fitAddon.fit();
    startTerminalProcess(term);
    term.focus();
  };

  return (
    <section className="bottom-panel" aria-label="Panel Bawah">
      <div className="bottom-panel-header">
        <div className="segmented-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'terminal'}
            className={`panel-tab ${activeTab === 'terminal' ? 'is-active' : ''}`}
            onClick={() => onSelectTab('terminal')}
          >
            Terminal
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'problems'}
            className={`panel-tab ${activeTab === 'problems' ? 'is-active' : ''}`}
            onClick={() => onSelectTab('problems')}
          >
            <span>Problems</span>
            {sortedDiagnostics.length > 0 ? (
              <span className="panel-tab-count">{sortedDiagnostics.length}</span>
            ) : null}
          </button>
        </div>

        <div className="bottom-panel-actions">
          {activeTab === 'terminal' ? (
            <>
              <span className="statusbar-item">
                <TerminalIcon size={13} />
                <span>{terminalSettings.shell}</span>
              </span>

              <button
                type="button"
                className="icon-btn"
                onClick={handleClearTerminal}
                aria-label="Bersihkan layar terminal"
                title="Bersihkan Terminal"
              >
                <Eraser size={13} />
              </button>

              <button
                type="button"
                className="icon-btn"
                onClick={handleRestartTerminal}
                aria-label="Mulai ulang sesi terminal"
                title="Mulai Ulang Terminal"
              >
                <RotateCcw size={13} />
              </button>
            </>
          ) : null}

          <button
            type="button"
            className="icon-btn"
            onClick={onClosePanel}
            aria-label="Tutup panel bawah"
            title="Tutup Panel Bawah (Ctrl+J)"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="bottom-panel-body">
        <div
          ref={terminalContainerRef}
          className={`xterm-host ${activeTab !== 'terminal' ? 'is-hidden' : ''}`}
        />

        {activeTab === 'problems' ? (
          <div className="problems-list" role="list">
            {lspMessage ? (
              <div className="problems-notice">{lspMessage}</div>
            ) : null}

            {sortedDiagnostics.length === 0 ? (
              <div className="problems-empty">
                Tidak ada masalah yang dilaporkan oleh language server.
              </div>
            ) : (
              sortedDiagnostics.map((item, idx) => (
                <button
                  key={`${item.filePath}-${item.startLine}-${item.startColumn}-${idx}`}
                  type="button"
                  role="listitem"
                  className="problem-row"
                  onClick={() =>
                    onSelectDiagnostic(
                      item.filePath,
                      item.startLine,
                      item.startColumn,
                    )
                  }
                >
                  <span className={`problem-severity is-${item.severity}`}>
                    {item.severity === 'error' ? (
                      <AlertCircle size={14} />
                    ) : item.severity === 'warning' ? (
                      <AlertTriangle size={14} />
                    ) : (
                      <Info size={14} />
                    )}
                  </span>
                  <span className="problem-message">{item.message}</span>
                  {item.source || item.code ? (
                    <span className="problem-source">
                      {[item.source, item.code].filter(Boolean).join(' ')}
                    </span>
                  ) : null}
                  <span className="problem-location">
                    {item.filePath}:{item.startLine}:{item.startColumn}
                  </span>
                </button>
              ))
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
}
