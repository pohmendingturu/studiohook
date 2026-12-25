import {
  AlertCircle,
  AlertTriangle,
  Braces,
  Contrast,
  GitBranch,
  Monitor,
  Save,
} from 'lucide-react';
import { SaveMode } from './SideBar';
import { ThemePreference } from './TitleBar';

interface StatusBarProps {
  workspaceName: string | null;
  activeFilePath?: string | null;
  gitBranch?: string | null;
  gitChangeCount?: number;
  sessionType: string;
  desktopEnvironment: string;
  language: string;
  lineEnding: 'LF' | 'CRLF' | 'Mixed' | '—';
  cursorLine: number;
  cursorColumn: number;
  errorCount: number;
  warningCount: number;
  saveMode: SaveMode;
  themePreference: ThemePreference;
  onOpenWorkspace: () => void;
  onOpenGit?: () => void;
  onOpenProblems: () => void;
  onToggleSaveMode: () => void;
  onCycleTheme: () => void;
}

function workspaceInitials(name: string): string {
  const parts = name.trim().split(/[\s._-]+/).filter(Boolean);
  return (parts.length > 1
    ? `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`
    : (parts[0] ?? 'PR').slice(0, 2)).toLocaleUpperCase('id');
}

export function StatusBar({
  workspaceName,
  activeFilePath = null,
  gitBranch = null,
  gitChangeCount = 0,
  sessionType,
  desktopEnvironment,
  language,
  lineEnding,
  cursorLine,
  cursorColumn,
  errorCount,
  warningCount,
  saveMode,
  themePreference,
  onOpenWorkspace,
  onOpenGit,
  onOpenProblems,
  onToggleSaveMode,
  onCycleTheme,
}: StatusBarProps) {
  return (
    <footer className="statusbar">
      <div className="statusbar-group">
        <button
          type="button"
          className="statusbar-btn statusbar-workspace-btn"
          onClick={onOpenWorkspace}
          title="Buka atau ganti folder workspace (Ctrl+O)"
        >
          <span className="statusbar-workspace-initials" aria-hidden="true">{workspaceInitials(workspaceName ?? 'Project')}</span>
          <span>{workspaceName ?? 'No Workspace'}</span>
        </button>

        {activeFilePath ? (
          <span
            className="statusbar-file-path"
            title={activeFilePath}
            aria-label={`Berkas aktif: ${activeFilePath}`}
          >
            {activeFilePath.split(/[\\/]/).filter(Boolean).slice(-3).join(' › ')}
          </span>
        ) : null}

        {gitBranch && onOpenGit ? (
          <button
            type="button"
            className="statusbar-btn"
            onClick={onOpenGit}
            title="Buka panel Source Control Git (Ctrl+Shift+G)"
            aria-label={
              gitChangeCount > 0
                ? `Branch Git ${gitBranch}, ${gitChangeCount} perubahan`
                : `Branch Git ${gitBranch}`
            }
          >
            <GitBranch size={13} />
            <span>
              {gitBranch}
              {gitChangeCount > 0 ? '*' : ''}
            </span>
          </button>
        ) : null}

        <button
          type="button"
          className="statusbar-btn"
          onClick={onOpenProblems}
          title="Buka panel Problems (Diagnostik LSP, Ctrl+Shift+M)"
          aria-label={`${errorCount} error, ${warningCount} peringatan`}
        >
          <AlertCircle size={13} />
          <span>{errorCount}</span>
          <AlertTriangle size={13} />
          <span>{warningCount}</span>
        </button>

        <span className="statusbar-item">
          <Monitor size={13} />
          <span>
            {desktopEnvironment} ({sessionType})
          </span>
        </span>
      </div>

      <div className="statusbar-group">
        <span aria-label={`Posisi kursor: baris ${cursorLine}, kolom ${cursorColumn}`}>
          Ln {cursorLine}, Col {cursorColumn}
        </span>
        <span>Spaces: 2</span>
        <span className="statusbar-item" aria-label="Encoding berkas: UTF-8" title="Encoding berkas: UTF-8">UTF-8</span>
        <span className="statusbar-item" aria-label={`Akhir baris: ${lineEnding}`} title={`Akhir baris: ${lineEnding}`}>{lineEnding}</span>
        <span className="statusbar-item" aria-label={`Bahasa berkas: ${language}`} title={`Bahasa berkas: ${language}`}>
          <Braces size={13} />
          <span>{language}</span>
        </span>
        <button
          type="button"
          className={`statusbar-btn ${
            saveMode === 'afterDelay' ? 'is-accent-text' : ''
          }`}
          onClick={onToggleSaveMode}
          title="Klik untuk beralih antara Auto Save dan Save Manual"
        >
          <Save size={13} />
          <span>{saveMode === 'afterDelay' ? 'Auto Save' : 'Save Manual'}</span>
        </button>
        <button
          type="button"
          className="statusbar-btn"
          onClick={onCycleTheme}
          title="Ganti tampilan Slate Charcoal (Ctrl+K Ctrl+T)"
        >
          <Contrast size={13} />
          <span>
            {themePreference === 'gruvbox-medium' ? 'Slate Charcoal' : 'Slate Charcoal +'}
          </span>
        </button>
      </div>
    </footer>
  );
}
