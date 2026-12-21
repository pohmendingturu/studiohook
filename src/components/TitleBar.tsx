import {
  Columns2,
  Contrast,
  FilePlus,
  FolderOpen,
  FolderPlus,
  History,
  Maximize2,
  Minimize2,
  Minus,
  PanelBottom,
  PanelLeft,
  Save,
  Search,
  X,
} from 'lucide-react';
import studioHookLogo from '../assets/studiohook-logo.svg';
import MetallicPaint from './MetallicPaint';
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
  themePreference: ThemePreference;
  onOpenWorkspace: () => void;
  onNewFile: () => void;
  onNewFolder: () => void;
  onSaveActiveFile: () => void;
  onToggleSideBar: () => void;
  onToggleBottomPanel: () => void;
  onOpenCommandPalette: () => void;
  onOpenRecentProjects: () => void;
  onCycleTheme: () => void;
}

export function TitleBar({
  workspaceName,
  hasWorkspace,
  hasDirtyActiveTab,
  isMaximized,
  isSideBarOpen,
  isBottomPanelOpen,
  themePreference,
  onOpenWorkspace,
  onNewFile,
  onNewFolder,
  onSaveActiveFile,
  onToggleSideBar,
  onToggleBottomPanel,
  onOpenCommandPalette,
  onOpenRecentProjects,
  onCycleTheme,
}: TitleBarProps) {
  const handleTitleBarMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('button')) return;
    if (event.detail === 2) {
      void toggleMaximizeWindow();
    } else {
      void startWindowDragging();
    }
  };

  return (
    <header className="titlebar" onMouseDown={handleTitleBarMouseDown}>
      <div className="titlebar-left">
        <div className="brand-mark" data-tauri-drag-region>
          <div style={{ width: 22, height: 22, flexShrink: 0 }} aria-hidden="true">
            <MetallicPaint
              imageSrc={studioHookLogo}
              color="#fe8019"
              scale={0.95}
              intro={false}
              paused={true}
            />
          </div>
        </div>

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
            <span>{workspaceName}</span>
          </span>
          <span className="shortcut-hint">F1 / Ctrl+Shift+P</span>
        </button>
      </div>

      <div className="titlebar-right">
        <button
          type="button"
          className={`icon-btn ${isSideBarOpen ? 'is-active' : ''}`}
          onClick={onToggleSideBar}
          aria-label="Tampilkan atau sembunyikan Explorer"
          title="Toggle Explorer (Ctrl+B)"
        >
          <PanelLeft size={15} />
        </button>

        <button
          type="button"
          className={`icon-btn ${isBottomPanelOpen ? 'is-active' : ''}`}
          onClick={onToggleBottomPanel}
          aria-label="Tampilkan atau sembunyikan Panel Bawah"
          title="Toggle Panel Bawah (Ctrl+J)"
        >
          <PanelBottom size={15} />
        </button>

        <button
          type="button"
          className={`icon-btn ${themePreference === 'gruvbox-hard' ? 'is-active' : ''}`}
          onClick={onCycleTheme}
          aria-label={`Ubah kontras Gruvbox Material (saat ini: ${themePreference})`}
          title={
            themePreference === 'gruvbox-medium'
              ? 'Kontras: Gruvbox Material Medium (Ctrl+K Ctrl+T)'
              : 'Kontras: Gruvbox Material Hard (Ctrl+K Ctrl+T)'
          }
        >
          {themePreference === 'gruvbox-medium' ? (
            <Columns2 size={15} />
          ) : (
            <Contrast size={15} />
          )}
        </button>

        <div className="window-controls">
          <button
            type="button"
            className="window-btn"
            onClick={() => void minimizeWindow()}
            aria-label="Minimize jendela"
            title="Minimize"
          >
            <Minus size={14} />
          </button>

          <button
            type="button"
            className="window-btn"
            onClick={() => void toggleMaximizeWindow()}
            aria-label={isMaximized ? 'Kembalikan ukuran jendela' : 'Maksimalkan jendela'}
            title={isMaximized ? 'Restore' : 'Maximize'}
          >
            {isMaximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>

          <button
            type="button"
            className="window-btn is-close"
            onClick={() => void closeWindow()}
            aria-label="Tutup aplikasi"
            title="Close"
          >
            <X size={14} />
          </button>
        </div>
      </div>
    </header>
  );
}
