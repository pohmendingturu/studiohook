import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Bell,
  ChevronDown,
  CircleAlert,
  EllipsisVertical,
  FilePlus,
  FolderOpen,
  FolderPlus,
  Globe2,
  History,
  Maximize2,
  Minimize2,
  Minus,
  Play,
  Save,
  Search,
  Settings as SettingsIcon,
  X,
} from 'lucide-react';
import studioHookLogo from '../assets/studiohook-logo.svg';
import MetallicPaint from './MetallicPaint';
import CallChip from './CallChip';
import LatticeLoader from './LatticeLoader';
import { RunConfigMenu } from './RunConfigMenu';
import './RunConfigMenu.css';
import type { AgentTurn, TerminalActivity } from '../lib/ipc';
import { requiresRunConfirmation, type RunProfile } from '../lib/runProfiles';
import {
  closeWindow,
  minimizeWindow,
  startWindowDragging,
  toggleMaximizeWindow,
} from '../lib/ipc';

export type ThemePreference = 'gruvbox-medium' | 'gruvbox-hard';

interface TitleBarProps {
  workspaceName: string;
  hasWorkspace: boolean;
  hasDirtyActiveTab: boolean;
  isMaximized: boolean;
  isSideBarOpen: boolean;
  isBottomPanelOpen: boolean;
  isSettingsOpen: boolean;
  activeFileName: string | null;
  workspacePath: string | null;
  diagnosticCount: number;
  terminalActivities: TerminalActivity[];
  agentTurns: AgentTurn[];
  runProfiles: RunProfile[];
  activeRunProfileId: string | null;
  runSuggestions: RunProfile[];
  onOpenWorkspace: () => void;
  onNewFile: () => void;
  onNewFolder: () => void;
  onSaveActiveFile: () => void;
  onToggleSideBar: () => void;
  onToggleBottomPanel: () => void;
  onToggleSettings: () => void;
  onOpenCommandPalette: () => void;
  onOpenRecentProjects: () => void;
  onCycleTheme: () => void;
  onRetryActivity: (taskId: string) => void;
  onFocusTerminal: (sessionId: string) => void;
  onUnavailableActivity: (taskId: string) => void;
  onOpenProblems: () => void;
  onRefreshWorkspace: () => void;
  onSelectRunProfile: (profileId: string) => void;
  onSaveRunProfile: (profile: RunProfile) => void;
  onDeleteRunProfile: (profileId: string) => void;
  onRunProfile: (profile: RunProfile) => void;
  onHtmlPreviewRequest: (action: 'split' | 'full' | 'refresh' | 'editor') => void;
}

function workspaceInitials(name: string): string {
  const parts = name.trim().split(/[\s._-]+/).filter(Boolean);
  return (parts.length > 1
    ? `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`
    : (parts[0] ?? 'PR').slice(0, 2)).toLocaleUpperCase('id');
}

export function TitleBar({
  workspaceName,
  hasWorkspace,
  hasDirtyActiveTab,
  isMaximized,
  isSideBarOpen,
  isBottomPanelOpen,
  isSettingsOpen,
  activeFileName,
  workspacePath,
  diagnosticCount,
  terminalActivities,
  agentTurns,
  runProfiles,
  activeRunProfileId,
  runSuggestions,
  onOpenWorkspace,
  onNewFile,
  onNewFolder,
  onSaveActiveFile,
  onToggleSideBar,
  onToggleBottomPanel,
  onToggleSettings,
  onOpenCommandPalette,
  onOpenRecentProjects,
  onCycleTheme,
  onRetryActivity,
  onFocusTerminal,
  onUnavailableActivity,
  onOpenProblems,
  onRefreshWorkspace,
  onSelectRunProfile,
  onSaveRunProfile,
  onDeleteRunProfile,
  onRunProfile,
  onHtmlPreviewRequest,
}: TitleBarProps) {
  const [activityNow, setActivityNow] = useState(() => Date.now());
  const [isActivityOpen, setIsActivityOpen] = useState(false);
  const [openPopover, setOpenPopover] = useState<'config' | 'preview' | 'notifications' | 'more' | null>(null);
  const [compactSubmenu, setCompactSubmenu] = useState<'config' | 'preview' | 'notifications' | null>(null);
  const [isCompact, setIsCompact] = useState(false);
  const [playConfirmProfileId, setPlayConfirmProfileId] = useState<string | null>(null);
  const titleBarRef = useRef<HTMLElement | null>(null);
  const rightRef = useRef<HTMLDivElement | null>(null);
  const configTriggerRef = useRef<HTMLButtonElement | null>(null);
  const previewTriggerRef = useRef<HTMLButtonElement | null>(null);
  const moreTriggerRef = useRef<HTMLButtonElement | null>(null);
  const activityRef = useRef<HTMLDivElement>(null);
  const activityTriggerRef = useRef<HTMLButtonElement>(null);
  const activityPanelId = useId();
  const isHtmlActive = Boolean(activeFileName && /\.html?$/i.test(activeFileName));
  const selectedRunProfile = runProfiles.find((profile) => profile.id === activeRunProfileId) ?? null;
  const activeStatusCount = terminalActivities.filter((item) => item.status === 'running' || ((item.status === 'done' || item.status === 'error') && typeof item.endedAtMs === 'number' && activityNow - item.endedAtMs < 3000)).length + agentTurns.filter((turn) => turn.status === 'working' || (typeof turn.endedAtMs === 'number' && activityNow - turn.endedAtMs < 3000)).length;

  useEffect(() => {
    const root = titleBarRef.current;
    if (!root) return;
    const observer = new ResizeObserver(([entry]) => setIsCompact(entry.contentRect.width < 1180));
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!openPopover) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !rightRef.current?.contains(event.target)) setOpenPopover(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpenPopover(null);
      if (openPopover === 'more') moreTriggerRef.current?.focus();
      else if (openPopover === 'preview' || (openPopover === 'config' && isHtmlActive)) previewTriggerRef.current?.focus();
      else configTriggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [isHtmlActive, openPopover]);
  const hasTimedActivity = agentTurns.some((turn) => turn.status === 'working') || terminalActivities.some((item) => item.status === 'running' || ((item.status === 'done' || item.status === 'error') && typeof item.endedAtMs === 'number' && Date.now() - item.endedAtMs < 3000));
  useEffect(() => {
    if (!hasTimedActivity) return;
    setActivityNow(Date.now());
    const timer = window.setInterval(() => setActivityNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [hasTimedActivity]);

  const visibleTurns = useMemo(() => agentTurns.filter((turn) => turn.status === 'working' || (typeof turn.endedAtMs === 'number' && activityNow - turn.endedAtMs < 3000)), [agentTurns, activityNow]);
  const selectedTurn = useMemo(() => [...visibleTurns].sort((left, right) => {
    const rank = (turn: AgentTurn) => turn.status === 'error' ? 0 : turn.status === 'working' ? 1 : 2;
    return rank(left) - rank(right) || right.startedAtMs - left.startedAtMs;
  })[0], [visibleTurns]);

  const visibleTerminalActivities = useMemo(() => terminalActivities
    .filter((item) => item.status === 'running' || ((item.status === 'done' || item.status === 'error') && typeof item.endedAtMs === 'number' && activityNow - item.endedAtMs < 3000))
    .sort((left, right) => {
      const rank = (item: TerminalActivity) => item.status === 'error' ? 0 : item.status === 'running' && item.source === 'agent_hook' ? 1 : item.status === 'running' && item.source === 'internal_pty' ? 2 : item.status === 'running' ? 3 : 4;
      return rank(left) - rank(right) || right.startedAtMs - left.startedAtMs;
    }), [terminalActivities, activityNow]);
  const recentTurns = useMemo(() => [...agentTurns].sort((left, right) => (right.endedAtMs ?? right.startedAtMs) - (left.endedAtMs ?? left.startedAtMs)).slice(0, 6), [agentTurns]);
  const recentActivities = useMemo(() => [...terminalActivities].sort((left, right) => (right.endedAtMs ?? right.startedAtMs) - (left.endedAtMs ?? left.startedAtMs)).slice(0, 6), [terminalActivities]);
  const primaryTerminalActivity = visibleTerminalActivities[0];
  const hasActivity = visibleTurns.length > 0 || visibleTerminalActivities.length > 0;
  const openConfigForConfirmation = (profileId: string) => {
    setPlayConfirmProfileId(profileId);
    if (isCompact) {
      setOpenPopover('more');
      setCompactSubmenu('config');
    } else setOpenPopover('config');
  };
  useEffect(() => {
    if (!hasActivity) setIsActivityOpen(false);
  }, [hasActivity]);

  useEffect(() => {
    if (!isActivityOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !activityRef.current?.contains(event.target)) setIsActivityOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setIsActivityOpen(false);
      activityTriggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [isActivityOpen]);

  const turnElapsedSeconds = selectedTurn
    ? selectedTurn.status === 'working'
      ? Math.max(0, activityNow - selectedTurn.startedAtMs) / 1000
      : Math.max(0, selectedTurn.durationMs ?? ((selectedTurn.endedAtMs ?? activityNow) - selectedTurn.startedAtMs)) / 1000
    : 0;
  const agentLabel = selectedTurn?.agent === 'codex'
    ? 'Codex CLI'
    : selectedTurn?.agent === 'claude'
      ? 'Claude Code'
      : selectedTurn?.agent === 'gemini'
        ? 'Gemini CLI'
        : 'Agen AI';
  const terminalElapsedSeconds = primaryTerminalActivity
    ? primaryTerminalActivity.status === 'running'
      ? Math.max(0, activityNow - primaryTerminalActivity.startedAtMs) / 1000
      : Math.max(0, (primaryTerminalActivity.endedAtMs ?? activityNow) - primaryTerminalActivity.startedAtMs) / 1000
    : 0;
  const loaderStatus = selectedTurn?.status ?? (primaryTerminalActivity?.status === 'error' ? 'error' : primaryTerminalActivity?.status === 'done' ? 'done' : 'working');
  const loaderElapsed = selectedTurn ? turnElapsedSeconds : terminalElapsedSeconds;
  const activityTitle = selectedTurn ? `${agentLabel}: ${workspaceName}` : `Aktivitas Terminal: ${workspaceName}`;
  const terminalBadgeClass = visibleTerminalActivities.some((item) => item.status === 'error')
    ? 'is-error'
    : visibleTerminalActivities.some((item) => item.status === 'running')
      ? 'is-running'
      : 'is-done';
  const activityAriaLabel = `${selectedTurn ? `${agentLabel}, ${loaderStatus === 'working' ? 'Bekerja' : loaderStatus === 'done' ? 'Selesai' : 'Gagal'}` : 'Aktivitas Terminal'}${visibleTerminalActivities.length ? `, ${visibleTerminalActivities.length} perintah terminal` : ''}. Buka daftar aktivitas.`;
  const activitySourceLabel = (item: TerminalActivity) => item.source === 'agent_hook'
    ? item.agentName === 'codex' ? 'Codex CLI' : item.agentName === 'claude' ? 'Claude Code' : item.agentName === 'gemini' ? 'Gemini CLI' : 'Agen AI'
    : item.source === 'internal_pty' ? 'Terminal internal' : 'Terminal eksternal';

  const handleTitleBarMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('button, input, textarea, select, [role="dialog"], [role="menu"], [role="listbox"], .activity-dropdown__panel')) return;
    if (event.detail === 2) {
      void toggleMaximizeWindow();
    } else {
      void startWindowDragging();
    }
  };

  return (
    <header ref={titleBarRef} className="titlebar" onMouseDown={handleTitleBarMouseDown}>
      <div className="titlebar-left">
        <div className="brand-mark" data-tauri-drag-region>
          <div style={{ width: 22, height: 22, flexShrink: 0 }} aria-hidden="true">
            <MetallicPaint
              imageSrc={studioHookLogo}
              color="#c9c7cf"
              scale={0.95}
              intro={false}
              paused={true}
            />
          </div>
        </div>
        <div className="brand-wordmark" data-tauri-drag-region aria-label="StudioHook">
          <span>Studio</span><span className="brand-hook">Hook</span>
        </div>
        <button
          type="button"
          className="titlebar-project-switcher"
          onClick={onOpenRecentProjects}
          aria-label="Pilih Workspace"
          title="Pilih Workspace atau buka proyek terakhir"
        >
          <span className="titlebar-project-initials" aria-hidden="true">{workspaceInitials(hasWorkspace ? workspaceName : 'Project')}</span>
          <span className="titlebar-project-name">{hasWorkspace ? workspaceName : 'Project'}</span>
          <ChevronDown size={13} aria-hidden="true" />
        </button>

        <div className="toolbar-actions">
          <button
            type="button"
            className="toolbar-btn"
            onClick={onOpenWorkspace}
            title="Buka Folder Proyek (Ctrl+O)"
          >
            <FolderOpen size={14} />
            <span>Open</span>
          </button>

          <button
            type="button"
            className="toolbar-btn"
            onClick={onNewFile}
            disabled={!hasWorkspace}
            title="File Baru (Ctrl+N)"
          >
            <FilePlus size={14} />
            <span>New File</span>
          </button>

          <button
            type="button"
            className="toolbar-btn"
            onClick={onNewFolder}
            disabled={!hasWorkspace}
            title="Folder Baru (Ctrl+Shift+N)"
          >
            <FolderPlus size={14} />
            <span>New Folder</span>
          </button>

          <button
            type="button"
            className="toolbar-btn"
            onClick={onSaveActiveFile}
            disabled={!hasDirtyActiveTab}
            title="Simpan Berkas (Ctrl+S)"
          >
            <Save size={14} />
            <span>Save</span>
          </button>
        </div>
        <button
          type="button"
          className="icon-btn titlebar-recent-btn"
          onClick={onOpenRecentProjects}
          aria-label="Buka proyek terakhir"
          title="Recent Projects"
        >
          <History size={15} />
        </button>
      </div>

      <div className="titlebar-drag-area" data-tauri-drag-region>
        <button
          type="button"
          className="command-trigger"
          onClick={onOpenCommandPalette}
          aria-label="Buka Command Palette"
        >
          <span className="command-trigger-left">
            <Search size={13} />
            <span>Search</span>
          </span>
          <span className="shortcut-hint">F1 / Ctrl+Shift+P</span>
        </button>
      </div>

      <div className={`titlebar-right${isCompact ? ' is-compact' : ''}`} ref={rightRef}>
        {hasActivity ? <div className="titlebar-activity-group" ref={activityRef}>
          <button
            type="button"
            className="activity-dropdown__trigger"
            ref={activityTriggerRef}
            aria-expanded={isActivityOpen}
            aria-haspopup="true"
            aria-controls={activityPanelId}
            aria-label={activityAriaLabel}
            title={activityTitle}
            onClick={() => setIsActivityOpen((open) => !open)}
          >
            <LatticeLoader agent={selectedTurn?.agent ?? 'aider'} agentLabel={selectedTurn ? agentLabel : 'Aktivitas Terminal'} status={loaderStatus} elapsed={loaderElapsed} title={activityTitle} />
            {visibleTerminalActivities.length > 0 ? <span className={`activity-dropdown__count ${terminalBadgeClass}`}>{visibleTerminalActivities.length}</span> : null}
            <ChevronDown className={`activity-dropdown__chevron${isActivityOpen ? ' is-open' : ''}`} size={15} aria-hidden="true" />
          </button>
          {isActivityOpen ? <section className="activity-dropdown__panel" id={activityPanelId} aria-label="Daftar aktivitas">
            <header className="activity-dropdown__header">
              <span>{selectedTurn ? agentLabel : 'Aktivitas Terminal'}</span>
              <span>{workspaceName} · <span className="activity-dropdown__numeric">{visibleTerminalActivities.length}</span> perintah</span>
            </header>
            {visibleTerminalActivities.length > 0 ? <div className="activity-dropdown__list" role="list">
              {visibleTerminalActivities.map((activity) => <div className="activity-dropdown__item" role="listitem" key={activity.taskId}>
                <CallChip activities={[activity]} onRetry={onRetryActivity} onFocusTerminal={onFocusTerminal} onUnavailable={onUnavailableActivity} progressOpacity={1} washOpacity={1} />
                <span className="activity-dropdown__source">{activitySourceLabel(activity)}</span>
              </div>)}
            </div> : <p className="activity-dropdown__empty">Belum ada perintah terminal berat yang berjalan.</p>}
          </section> : null}
        </div> : null}
        {!isCompact ? <div className="titlebar-config-anchor">
          {isHtmlActive ? <>
            <button ref={previewTriggerRef} type="button" className={`titlebar-action-btn titlebar-preview-btn${openPopover === 'preview' ? ' is-open' : ''}`} aria-expanded={openPopover === 'preview'} aria-haspopup="menu" onClick={() => setOpenPopover((value) => value === 'preview' ? null : 'preview')} title="Pratinjau HTML">
              <Globe2 size={16} strokeWidth={1.7} /><span>Preview</span><ChevronDown size={13} className="titlebar-action-chevron" />
            </button>
            {openPopover === 'preview' ? <div className="titlebar-action-menu" role="menu" aria-label="Opsi Preview HTML">
              <button type="button" role="menuitem" onClick={() => { onHtmlPreviewRequest('split'); setOpenPopover(null); }}>Preview berdampingan (Split)</button>
              <button type="button" role="menuitem" onClick={() => { onHtmlPreviewRequest('full'); setOpenPopover(null); }}>Preview penuh</button>
              <button type="button" role="menuitem" onClick={() => { onHtmlPreviewRequest('refresh'); setOpenPopover(null); }}>Segarkan (Refresh)</button>
              <button type="button" role="menuitem" onClick={() => setOpenPopover('config')}>Tampilkan Config proyek</button>
            </div> : null}
            {openPopover === 'config' ? <RunConfigMenu
              profiles={runProfiles}
              activeProfileId={activeRunProfileId}
              suggestions={runSuggestions}
              workspacePath={workspacePath}
              initialConfirmProfileId={playConfirmProfileId}
              onSelect={onSelectRunProfile}
              onSave={onSaveRunProfile}
              onDelete={onDeleteRunProfile}
              onRun={onRunProfile}
              onClose={() => { setOpenPopover(null); setPlayConfirmProfileId(null); }}
            /> : null}
          </> : <>
          <button
            ref={configTriggerRef}
            type="button"
            className={`titlebar-action-btn titlebar-config-btn${openPopover === 'config' ? ' is-open' : ''}`}
            aria-label="Config proyek"
            aria-expanded={openPopover === 'config'}
            aria-haspopup="dialog"
            title="Pilih atau kelola Config proyek"
            onClick={() => setOpenPopover((value) => value === 'config' ? null : 'config')}
          >
            <SettingsIcon size={16} strokeWidth={1.7} />
            <span>{selectedRunProfile?.name ?? 'Config'}</span>
            <ChevronDown size={13} className="titlebar-action-chevron" />
          </button>
          {openPopover === 'config' ? <RunConfigMenu
            profiles={runProfiles}
            activeProfileId={activeRunProfileId}
            suggestions={runSuggestions}
            workspacePath={workspacePath}
            initialConfirmProfileId={playConfirmProfileId}
            onSelect={onSelectRunProfile}
            onSave={onSaveRunProfile}
            onDelete={onDeleteRunProfile}
            onRun={onRunProfile}
            onClose={() => { setOpenPopover(null); setPlayConfirmProfileId(null); }}
          /> : null}
          </>}
        </div> : null}

        {!isCompact ? <>
          <div className="titlebar-config-anchor">
            <button type="button" className={`titlebar-icon-action${openPopover === 'notifications' ? ' is-open' : ''}`} aria-label="Notifikasi" title="Log & status terakhir" aria-expanded={openPopover === 'notifications'} onClick={() => setOpenPopover((value) => value === 'notifications' ? null : 'notifications')}>
              <Bell size={16} strokeWidth={1.65} />{activeStatusCount > 0 ? <span className="titlebar-count-badge">{Math.min(activeStatusCount, 99)}{activeStatusCount > 99 ? '+' : ''}</span> : null}
            </button>
            {openPopover === 'notifications' ? <section className="titlebar-status-popover" role="dialog" aria-label="Log dan status terakhir">
              <strong>Log &amp; status terakhir</strong>
              {recentTurns.length || recentActivities.length ? <div className="titlebar-status-list">
                {recentTurns.map((turn) => <div key={turn.turnKey}><b>{turn.agent === 'codex' ? 'Codex CLI' : turn.agent === 'claude' ? 'Claude Code' : turn.agent}</b><span>{turn.status === 'working' ? 'Bekerja' : turn.status === 'error' ? 'Gagal' : 'Selesai'}</span></div>)}
                {recentActivities.map((item) => <div key={item.taskId}><b>{item.agentName ?? item.name}</b><span>{item.status === 'running' ? 'Bekerja' : item.status === 'error' ? 'Gagal' : item.status === 'queued' ? 'Antre' : 'Selesai'}</span></div>)}
              </div> : <p>Belum ada status terminal atau agen terbaru.</p>}
            </section> : null}
          </div>
          <button type="button" className="titlebar-icon-action titlebar-problems-btn" aria-label={diagnosticCount ? `Problems, ${diagnosticCount} masalah` : 'Problems, tidak ada masalah'} title="Masalah & diagnostik" onClick={onOpenProblems}>
            <CircleAlert size={16} strokeWidth={1.65} />{diagnosticCount > 0 ? <span className="titlebar-count-badge">{diagnosticCount > 99 ? '99+' : diagnosticCount}</span> : null}
          </button>
        </> : null}

        <button type="button" className="titlebar-run-btn" aria-label={isHtmlActive ? 'Buka Preview Website' : selectedRunProfile ? `Jalankan ${selectedRunProfile.name}` : 'Pilih Config untuk dijalankan'} title={isHtmlActive ? 'Pratinjau HTML' : 'Jalankan Config aktif'} onClick={() => {
          if (isHtmlActive) onHtmlPreviewRequest('full');
          else if (selectedRunProfile) {
            if (requiresRunConfirmation(selectedRunProfile.command)) {
              openConfigForConfirmation(selectedRunProfile.id);
            } else onRunProfile(selectedRunProfile);
          }
          else if (isCompact) { setOpenPopover('more'); setCompactSubmenu('config'); }
          else setOpenPopover('config');
        }}>
          <Play size={16} fill="currentColor" strokeWidth={1.5} />
        </button>

        <div className="titlebar-config-anchor">
          <button ref={moreTriggerRef} type="button" className="titlebar-icon-action" aria-label="Aksi lainnya" title="Aksi lainnya" aria-expanded={openPopover === 'more'} onClick={() => setOpenPopover((value) => value === 'more' ? null : 'more')}><EllipsisVertical size={17} /></button>
          {openPopover === 'more' ? <div className="titlebar-action-menu titlebar-more-menu" role="menu" aria-label="Aksi lainnya">
            <button type="button" role="menuitem" onClick={() => { onOpenCommandPalette(); setOpenPopover(null); }}>Command Palette</button>
            <button type="button" role="menuitemcheckbox" aria-checked={isSettingsOpen} onClick={() => { onToggleSettings(); setOpenPopover(null); }}>Settings{isSettingsOpen ? ' (terbuka)' : ''}</button>
            <button type="button" role="menuitem" onClick={() => { onToggleBottomPanel(); setOpenPopover(null); }}>{isBottomPanelOpen ? 'Tutup panel Terminal / Problems' : 'Buka panel Terminal'}</button>
            <button type="button" role="menuitem" onClick={() => { onToggleSideBar(); setOpenPopover(null); }}>{isSideBarOpen ? 'Tutup Explorer' : 'Buka Explorer'}</button>
            <button type="button" role="menuitem" onClick={() => { onRefreshWorkspace(); setOpenPopover(null); }}>Muat ulang tampilan Workspace</button>
            <button type="button" role="menuitem" onClick={() => { onCycleTheme(); setOpenPopover(null); }}>Ganti tema</button>
            {isCompact ? <>
              <div className="titlebar-action-menu__separator" />
              <button type="button" role="menuitem" onClick={() => setCompactSubmenu(isHtmlActive ? 'preview' : 'config')}>{isHtmlActive ? 'Preview HTML' : 'Config proyek'}</button>
              <button type="button" role="menuitem" onClick={() => setCompactSubmenu((value) => value === 'notifications' ? null : 'notifications')}>Notifikasi{activeStatusCount ? ` (${activeStatusCount})` : ''}</button>
              <button type="button" role="menuitem" onClick={() => { onOpenProblems(); setOpenPopover(null); }}>Problems{diagnosticCount ? ` (${diagnosticCount})` : ''}</button>
              {compactSubmenu === 'config' ? <RunConfigMenu profiles={runProfiles} activeProfileId={activeRunProfileId} suggestions={runSuggestions} workspacePath={workspacePath} initialConfirmProfileId={playConfirmProfileId} onSelect={onSelectRunProfile} onSave={onSaveRunProfile} onDelete={onDeleteRunProfile} onRun={onRunProfile} onClose={() => { setCompactSubmenu(null); setPlayConfirmProfileId(null); }} /> : null}
              {compactSubmenu === 'preview' ? <div className="titlebar-compact-submenu" role="group" aria-label="Opsi Preview HTML"><button type="button" onClick={() => { onHtmlPreviewRequest('split'); setOpenPopover(null); }}>Preview berdampingan (Split)</button><button type="button" onClick={() => { onHtmlPreviewRequest('full'); setOpenPopover(null); }}>Preview penuh</button><button type="button" onClick={() => { onHtmlPreviewRequest('refresh'); setOpenPopover(null); }}>Segarkan (Refresh)</button></div> : null}
              {compactSubmenu === 'notifications' ? <div className="titlebar-compact-submenu" role="status"><strong>Log &amp; status terakhir</strong>{visibleTurns.length || visibleTerminalActivities.length ? <>{visibleTurns.map((turn) => <span key={turn.turnKey}>{turn.agent}: {turn.status === 'working' ? 'Bekerja' : turn.status === 'error' ? 'Gagal' : 'Selesai'}</span>)}{visibleTerminalActivities.map((item) => <span key={item.taskId}>{item.agentName ?? item.name}: {item.status === 'running' ? 'Bekerja' : item.status === 'error' ? 'Gagal' : 'Selesai'}</span>)}</> : <span>Belum ada status terminal atau agen terbaru.</span>}</div> : null}
            </> : null}
          </div> : null}
        </div>

        <div className="window-controls">
          <button
            type="button"
            className="window-btn"
            onClick={() => void minimizeWindow()}
            aria-label="Minimize jendela"
            title="Minimalkan"
          >
            <Minus size={14} />
          </button>

          <button
            type="button"
            className="window-btn"
            onClick={() => void toggleMaximizeWindow()}
            aria-label={isMaximized ? 'Kembalikan ukuran jendela' : 'Maksimalkan jendela'}
            title={isMaximized ? 'Kembalikan ukuran' : 'Perbesar'}
          >
            {isMaximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>

          <button
            type="button"
            className="window-btn is-close"
            onClick={() => void closeWindow()}
            aria-label="Tutup aplikasi"
            title="Tutup"
          >
            <X size={14} />
          </button>
        </div>
      </div>
    </header>
  );
}
