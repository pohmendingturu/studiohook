import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import './AgentGate.css';
import JellyRadio from './JellyRadio';

export type AgentGateScope = 'once' | 'session';
export type AgentGateDecision = 'allow' | 'deny' | null;

export interface AgentGateProps {
  title: string;
  description: string;
  decision?: AgentGateDecision;
  defaultScope?: AgentGateScope;
  reversible?: boolean;
  folderColor?: string;
  surfaceColor?: string;
  color?: string;
  duration?: number;
  width?: number;
  radius?: number;
  trustFolderName?: string;
  trustFolderPath?: string;
  onDecision: (decision: AgentGateDecision, scope: AgentGateScope) => void;
  onClose: () => void;
}

function getHeading(title: string): string {
  const action = title.toLocaleLowerCase('id');
  if (action.includes('hapus')) return 'Hapus berkas proyek?';
  if (action.includes('buat berkas')) return 'Buat berkas proyek?';
  if (action.includes('buat folder')) return 'Buat folder proyek?';
  if (action.includes('salin')) return 'Salin berkas proyek?';
  if (action.includes('ubah nama')) return 'Ubah nama berkas atau folder?';
  if (action.includes('terminal') || action.includes('perintah')) return 'Jalankan perintah?';
  if (action.includes('ubah') || action.includes('simpan')) return 'Ubah berkas proyek?';
  return 'Izinkan aksi agen?';
}

export function AgentGate({
  title,
  description,
  decision: controlledDecision,
  defaultScope = 'once',
  reversible = true,
  folderColor = 'var(--gb-yellow)',
  surfaceColor = 'var(--surface-sidebar)',
  color = 'var(--gb-fg)',
  duration = 280,
  width = 500,
  radius = 24,
  trustFolderName,
  trustFolderPath,
  onDecision,
  onClose,
}: AgentGateProps) {
  const [localDecision, setLocalDecision] = useState<AgentGateDecision>(null);
  const [scope, setScope] = useState<AgentGateScope>(defaultScope);
  const titleId = useId();
  const descriptionId = useId();
  const pathId = useId();
  const dialogRef = useRef<HTMLElement | null>(null);
  const denyRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const onDecisionRef = useRef(onDecision);
  const scopeRef = useRef(scope);
  const decision = controlledDecision ?? localDecision;
  const decisionRef = useRef(decision);
  const settled = decision !== null;

  onCloseRef.current = onClose;
  onDecisionRef.current = onDecision;
  scopeRef.current = scope;
  decisionRef.current = decision;

  const respond = (next: AgentGateDecision) => {
    setLocalDecision(next);
    onDecisionRef.current(next, scopeRef.current);
  };
  const respondRef = useRef(respond);
  respondRef.current = respond;

  useEffect(() => {
    if (!previousFocusRef.current) {
      previousFocusRef.current = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    }
    denyRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (decisionRef.current === null) respondRef.current('deny');
      else onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      const previousFocus = previousFocusRef.current;
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, []);

  const chooseScope = (next: AgentGateScope) => {
    setScope(next);
    scopeRef.current = next;
  };

  return (
    <div
      className="agent-gate-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCloseRef.current();
      }}
    >
      <section
        ref={dialogRef}
        className={`agent-gate${trustFolderPath ? ' is-workspace-trust' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={trustFolderPath ? `${descriptionId} ${pathId}` : descriptionId}
        style={{
          '--ag-bg': surfaceColor,
          '--ag-ink': color,
          '--ag-folder': folderColor,
          '--ag-radius': `${radius}px`,
          '--ag-duration': `${duration}ms`,
          width: `min(${width}px, calc(100vw - 32px))`,
        } as CSSProperties}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return;
          const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
          if (focusable.length < 2) return;
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        <div className={`agent-gate__header${settled ? ' is-settled' : ''}`}>
          <div className={`agent-gate__folder${scope === 'session' ? ' is-session' : ''}`} aria-hidden="true">
            <svg viewBox="0 0 68 68">
              <g transform="rotate(-4 34 34)">
                <path className="agent-gate__folder-back" d="M8 18a7 7 0 0 1 7-7h13c5 0 6 7 11 7h17a7 7 0 0 1 7 7v26a7 7 0 0 1-7 7H15a7 7 0 0 1-7-7Z" />
                <g className="agent-gate__papers">
                  <rect x="16" y="22" width="36" height="28" rx="3" />
                  <path d="M23 30h17m-17 7h22m-22 7h14" />
                </g>
                <path className="agent-gate__folder-front" d="M6 34a6 6 0 0 1 6-6h17c5 0 6-4 11-4h16a6 6 0 0 1 6 6l-2 19a8 8 0 0 1-8 7H16a8 8 0 0 1-8-7Z" />
              </g>
            </svg>
          </div>
          <div className="agent-gate__copy" role="status" aria-atomic="true">
            <h2 id={titleId}>{trustFolderPath ? 'Percayai folder ini?' : decision === 'allow' ? 'Akses diizinkan' : decision === 'deny' ? 'Akses ditolak' : getHeading(title)}</h2>
            <p id={descriptionId}>
              {trustFolderPath
                ? `Mengizinkan memberi akses edit berkas proyek di ${trustFolderName || 'folder ini'}.`
                : decision === 'allow'
                ? scope === 'session' ? 'Izin folder aktif sampai aplikasi ditutup.' : 'Aksi ini diizinkan satu kali.'
                : decision === 'deny' ? 'Aksi tidak dijalankan.' : description}
            </p>
          </div>
        </div>

        {trustFolderPath ? <code id={pathId} className="agent-gate__trusted-path">{trustFolderPath}</code> : null}

        {!settled ? (
          <>
            {!trustFolderPath ? <JellyRadio
              className="agent-gate__scope"
              ariaLabel="Cakupan izin"
              value={scope}
              items={[{ value: 'once', label: 'Sekali saja' }, { value: 'session', label: 'Sesi ini' }]}
              onChange={(value) => {
                if (value === 'once' || value === 'session') chooseScope(value);
              }}
              chipColor="var(--surface-editor)"
              activeColor="var(--surface-hover)"
              textColor="var(--gb-fg-muted)"
              activeTextColor="var(--gb-fg)"
              size="md"
              radius={14}
              gap={4}
              swell={0}
              barge={0}
              shrink={0}
              jelly={0}
              bounce={0}
              stagger={18}
            /> : null}
            <div className="agent-gate__actions">
              <button ref={denyRef} type="button" className="agent-gate__deny" onClick={() => respond('deny')}>Tolak</button>
              <button type="button" className="agent-gate__allow" onClick={() => respond('allow')}>Izinkan</button>
            </div>
          </>
        ) : (
          <div className={`agent-gate__receipt${reversible && decision === 'allow' && scope === 'session' ? ' has-undo' : ''}`}>
            {reversible && decision === 'allow' && scope === 'session' ? (
              <button type="button" className="agent-gate__undo" onClick={() => respond(null)}>
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 5H2V2M2.5 5A6 6 0 1 1 2 9" /></svg>
                Cabut izin sesi
              </button>
            ) : null}
            <button type="button" className="agent-gate__allow" onClick={onClose}>Selesai</button>
          </div>
        )}
      </section>
    </div>
  );
}

export default AgentGate;
