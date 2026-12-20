import {
  Command,
  Files,
  FolderOpen,
  GitBranch,
  Search,
  Settings,
  Terminal,
} from 'lucide-react';

export type ActivityModule = 'explorer' | 'search' | 'git';

interface ActivityBarProps {
  activeModule: ActivityModule;
  isSideBarOpen: boolean;
  isBottomPanelOpen: boolean;
  gitChangeCount?: number;
  isSettingsOpen: boolean;
  onSelectModule: (module: ActivityModule) => void;
  onToggleTerminal: () => void;
  onOpenWorkspace: () => void;
  onOpenCommandPalette: () => void;
  onOpenSettings: () => void;
}

export function ActivityBar({
  activeModule,
  isSideBarOpen,
  isBottomPanelOpen,
  gitChangeCount = 0,
  isSettingsOpen,
  onSelectModule,
  onToggleTerminal,
  onOpenWorkspace,
  onOpenCommandPalette,
  onOpenSettings,
}: ActivityBarProps) {
  const badgeLabel = gitChangeCount > 99 ? '99+' : String(gitChangeCount);

  return (
    <nav className="activitybar" aria-label="Navigasi Utama">
      <div className="activitybar-group">
        <button
          type="button"
          className={`activity-btn ${
            isSideBarOpen && activeModule === 'explorer' ? 'is-active' : ''
          }`}
          onClick={() => onSelectModule('explorer')}
          aria-label="Explorer"
          title="Explorer (Ctrl+Shift+E; Ctrl+B toggle sidebar)"
        >
          <Files size={21} strokeWidth={1.65} />
        </button>

        <button
          type="button"
          className={`activity-btn ${
            isSideBarOpen && activeModule === 'search' ? 'is-active' : ''
          }`}
          onClick={() => onSelectModule('search')}
          aria-label="Search"
          title="Search (Ctrl+Shift+F)"
        >
          <Search size={21} strokeWidth={1.65} />
        </button>

        <button
          type="button"
          className={`activity-btn ${
            isSideBarOpen && activeModule === 'git' ? 'is-active' : ''
          }`}
          onClick={() => onSelectModule('git')}
          aria-label={
            gitChangeCount > 0
              ? `Source Control (${gitChangeCount} perubahan)`
              : 'Source Control'
          }
          title="Source Control (Ctrl+Shift+G)"
        >
          <GitBranch size={21} strokeWidth={1.65} />
          {gitChangeCount > 0 ? (
            <span className="activity-badge" aria-hidden="true">
              {badgeLabel}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          className={`activity-btn ${isBottomPanelOpen ? 'is-active' : ''}`}
          onClick={onToggleTerminal}
          aria-label="Terminal"
          title="Terminal (Ctrl+`)"
        >
          <Terminal size={21} strokeWidth={1.65} />
        </button>

        <button
          type="button"
          className="activity-btn"
          onClick={onOpenWorkspace}
          aria-label="Buka Folder Workspace"
          title="Buka Folder Proyek (Ctrl+O)"
        >
          <FolderOpen size={21} strokeWidth={1.65} />
        </button>
      </div>

      <div className="activitybar-group">
        <button
          type="button"
          className="profile-ring-btn"
          onClick={onOpenCommandPalette}
          aria-label="Command Palette"
          title="Command Palette (F1 / Ctrl+Shift+P)"
        >
          <Command size={14} />
        </button>
        <button
          type="button"
          className={`activity-btn ${isSettingsOpen ? 'is-active' : ''}`}
          onClick={onOpenSettings}
          aria-label="Buka Pengaturan"
          title="Settings (Ctrl+,)"
        >
          <Settings size={21} strokeWidth={1.65} />
        </button>
      </div>
    </nav>
  );
}
