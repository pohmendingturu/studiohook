import { useEffect, useRef, useState } from 'react';
import {
  Columns2,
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
  isCommandPaletteOpen: boolean;
  splitOrientation: 'horizontal' | 'vertical' | null;
  onSelectModule: (module: ActivityModule) => void;
  onToggleTerminal: () => void;
  onOpenWorkspace: () => void;
  onOpenCommandPalette: () => void;
  onOpenSettings: () => void;
  onOpenSplit: (orientation: 'horizontal' | 'vertical') => void;
  onCloseSplit: () => void;
}

export function ActivityBar({
  activeModule,
  isSideBarOpen,
  isBottomPanelOpen,
  gitChangeCount = 0,
  isSettingsOpen,
  isCommandPaletteOpen,
  splitOrientation,
  onSelectModule,
  onToggleTerminal,
  onOpenWorkspace,
  onOpenCommandPalette,
  onOpenSettings,
  onOpenSplit,
  onCloseSplit,
}: ActivityBarProps) {
  const badgeLabel = gitChangeCount > 99 ? '99+' : String(gitChangeCount);
  const splitWrapRef = useRef<HTMLDivElement | null>(null);
  const splitButtonRef = useRef<HTMLButtonElement | null>(null);
  const [splitMenuOpen, setSplitMenuOpen] = useState(false);

  useEffect(() => {
    if (!splitMenuOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !splitWrapRef.current?.contains(event.target)) {
        setSplitMenuOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setSplitMenuOpen(false);
      splitButtonRef.current?.focus();
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [splitMenuOpen]);

  return (
    <nav className="activitybar" aria-label="Navigasi utama">
      <div className="activitybar-group" aria-label="Navigasi workspace">
        <button
          type="button"
          className={`activity-btn${isSideBarOpen && activeModule === 'explorer' ? ' is-active' : ''}`}
          onClick={() => onSelectModule('explorer')}
          aria-label="Explorer"
          aria-pressed={isSideBarOpen && activeModule === 'explorer'}
          title="Explorer (Ctrl+Shift+E; Ctrl+B toggle sidebar)"
        >
          <Files size={21} strokeWidth={1.65} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`activity-btn${isSideBarOpen && activeModule === 'search' ? ' is-active' : ''}`}
          onClick={() => onSelectModule('search')}
          aria-label="Search"
          aria-pressed={isSideBarOpen && activeModule === 'search'}
          title="Search (Ctrl+Shift+F)"
        >
          <Search size={21} strokeWidth={1.65} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`activity-btn${isSideBarOpen && activeModule === 'git' ? ' is-active' : ''}`}
          onClick={() => onSelectModule('git')}
          aria-label={gitChangeCount > 0 ? `Source Control (${gitChangeCount} perubahan)` : 'Source Control'}
          aria-pressed={isSideBarOpen && activeModule === 'git'}
          title="Source Control (Ctrl+Shift+G)"
        >
          <GitBranch size={21} strokeWidth={1.65} aria-hidden="true" />
          {gitChangeCount > 0 ? <span className="activity-badge" aria-hidden="true">{badgeLabel}</span> : null}
        </button>
        <button
          type="button"
          className={`activity-btn${isBottomPanelOpen ? ' is-active' : ''}`}
          onClick={onToggleTerminal}
          aria-label="Terminal"
          aria-pressed={isBottomPanelOpen}
          title="Terminal (Ctrl+`)"
        >
          <Terminal size={21} strokeWidth={1.65} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="activity-btn"
          onClick={onOpenWorkspace}
          aria-label="Workspace"
          title="Buka atau ganti Workspace (Ctrl+O)"
        >
          <FolderOpen size={21} strokeWidth={1.65} aria-hidden="true" />
        </button>
      </div>

      <div className="activitybar-group" aria-label="Tindakan utama">
        <div className="activitybar-split-wrap" ref={splitWrapRef}>
          <button
            ref={splitButtonRef}
            type="button"
            className={`activity-btn${splitOrientation ? ' is-active' : ''}`}
            onClick={() => setSplitMenuOpen((open) => !open)}
            aria-label="Pengaturan Split Editor"
            aria-pressed={Boolean(splitOrientation)}
            aria-haspopup="menu"
            aria-expanded={splitMenuOpen}
            title={splitOrientation ? 'Split Editor aktif' : 'Split Editor'}
          >
            <Columns2 size={19} strokeWidth={1.65} aria-hidden="true" />
          </button>
          {splitMenuOpen ? (
            <div className="activitybar-split-menu" role="menu" aria-label="Pengaturan Split Editor">
              <button type="button" role="menuitem" aria-label="Split kiri dan kanan" title="Split Kiri/Kanan" onClick={() => { onOpenSplit('horizontal'); setSplitMenuOpen(false); }}>Split Kiri/Kanan</button>
              <button type="button" role="menuitem" aria-label="Split atas dan bawah" title="Split Atas/Bawah" onClick={() => { onOpenSplit('vertical'); setSplitMenuOpen(false); }}>Split Atas/Bawah</button>
              {splitOrientation ? <button type="button" role="menuitem" aria-label="Tutup Split Editor" title="Tutup Split" onClick={() => { onCloseSplit(); setSplitMenuOpen(false); }}>Tutup Split</button> : null}
            </div>
          ) : null}
        </div>
        <button
          type="button"
          className={`profile-ring-btn${isCommandPaletteOpen ? ' is-active' : ''}`}
          onClick={onOpenCommandPalette}
          aria-label="Buka Command Palette"
          aria-pressed={isCommandPaletteOpen}
          title="Command Palette (F1 / Ctrl+Shift+P)"
        >
          <Command size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`activity-btn${isSettingsOpen ? ' is-active' : ''}`}
          onClick={onOpenSettings}
          aria-label="Buka Pengaturan"
          aria-pressed={isSettingsOpen}
          title="Settings (Ctrl+,)"
        >
          <Settings size={21} strokeWidth={1.65} aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
}
