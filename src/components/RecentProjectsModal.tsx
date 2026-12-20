import { useEffect, useRef, useState } from 'react';
import { FolderOpen, Trash2, X } from 'lucide-react';
import {
  clearRecentProjects,
  getRecentProjects,
  RecentProject,
  removeRecentProject,
} from '../lib/ipc';

interface RecentProjectsModalProps {
  feedbackMessage: string | null;
  onOpenProject: (projectPath: string) => Promise<void>;
  onClose: () => void;
}

function getErrorMessage(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    return error.message;
  }
  return 'Daftar proyek terakhir gagal diperbarui.';
}

function getErrorCode(error: unknown): string | null {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
  ) {
    return error.code;
  }
  return null;
}

export function RecentProjectsModal({
  feedbackMessage,
  onOpenProject,
  onClose,
}: RecentProjectsModalProps) {
  const [projects, setProjects] = useState<RecentProject[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const [isClearing, setIsClearing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(feedbackMessage);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    let isCancelled = false;
    void getRecentProjects()
      .then((nextProjects) => {
        if (!isCancelled) setProjects(nextProjects);
      })
      .catch((error: unknown) => {
        if (!isCancelled) setErrorMessage(getErrorMessage(error));
      })
      .finally(() => {
        if (!isCancelled) setIsLoading(false);
      });
    return () => {
      isCancelled = true;
    };
  }, []);

  useEffect(() => {
    setStatusMessage(feedbackMessage);
  }, [feedbackMessage]);

  useEffect(() => {
    const previouslyFocused = document.activeElement;
    closeButtonRef.current?.focus();
    return () => {
      if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, []);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }

    if (event.key !== 'Tab') return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusableElements = dialog.querySelectorAll<HTMLElement>(
      'button:not(:disabled), [tabindex]:not([tabindex="-1"])',
    );
    const first = focusableElements.item(0);
    const last = focusableElements.item(focusableElements.length - 1);
    if (!first || !last) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const handleOpenProject = async (project: RecentProject) => {
    setBusyPath(project.path);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await onOpenProject(project.path);
      onClose();
    } catch (error: unknown) {
      if (getErrorCode(error) === 'RECENT_PROJECT_NOT_FOUND') {
        try {
          setProjects(await getRecentProjects());
          setStatusMessage('Daftar proyek terakhir telah diperbarui.');
        } catch (refreshError: unknown) {
          setErrorMessage(getErrorMessage(refreshError));
        }
      } else if (getErrorCode(error) === 'INVALID_PATH') {
        setErrorMessage(
          'Folder ini sudah dipindahkan, dihapus, atau tidak dapat dibaca.',
        );
      } else {
        setErrorMessage(getErrorMessage(error));
      }
      setBusyPath(null);
    }
  };

  const handleRemoveProject = async (project: RecentProject) => {
    setBusyPath(project.path);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      setProjects(await removeRecentProject(project.path));
      setStatusMessage('Proyek dihapus dari daftar riwayat.');
    } catch (error: unknown) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setBusyPath(null);
    }
  };

  const handleClearProjects = async () => {
    setIsClearing(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await clearRecentProjects();
      setProjects([]);
      setStatusMessage('Daftar riwayat proyek sudah dibersihkan.');
    } catch (error: unknown) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setIsClearing(false);
    }
  };

  return (
    <div
      className="recent-projects-modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialogRef}
        className="recent-projects-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="recent-projects-title"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <header className="recent-projects-header">
          <div>
            <div className="recent-projects-eyebrow">Workspace</div>
            <h2 id="recent-projects-title">Recent Projects</h2>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Tutup proyek terakhir"
            title="Tutup proyek terakhir"
          >
            <X size={18} />
          </button>
        </header>

        <div className="recent-projects-content">
          <p className="recent-projects-count">
            {projects.length} proyek tersimpan
          </p>
          {isLoading ? (
            <p className="recent-projects-empty" role="status">
              Memuat daftar proyek...
            </p>
          ) : projects.length === 0 ? (
            <p className="recent-projects-empty" role="status">
              Belum ada proyek terakhir.
            </p>
          ) : (
            <ul className="recent-projects-list">
              {projects.map((project) => (
                <li className="recent-project-row" key={project.path}>
                  <button
                    type="button"
                    className="recent-project-open"
                    disabled={busyPath !== null || isClearing}
                    onClick={() => void handleOpenProject(project)}
                    aria-label={`Buka ${project.name}`}
                    title={`Buka ${project.path}`}
                  >
                    <FolderOpen size={16} aria-hidden="true" />
                    <span className="recent-project-details">
                      <span className="recent-project-name">{project.name}</span>
                      <span className="recent-project-path">{project.path}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn recent-project-remove"
                    disabled={busyPath !== null || isClearing}
                    onClick={() => void handleRemoveProject(project)}
                    aria-label={`Hapus ${project.name} dari riwayat`}
                    title={`Hapus ${project.name} dari riwayat`}
                  >
                    <Trash2 size={15} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="recent-projects-help">
            Hapus semua hanya membersihkan daftar riwayat, bukan folder proyek di disk.
          </p>
        </div>

        <footer className="recent-projects-footer">
          <div className="recent-projects-feedback" aria-live="polite">
            {errorMessage ? (
              <span role="alert">{errorMessage}</span>
            ) : statusMessage ? (
              <span role="status">{statusMessage}</span>
            ) : null}
          </div>
          <button
            type="button"
            className="ghost-btn"
            disabled={projects.length === 0 || busyPath !== null || isClearing}
            onClick={() => void handleClearProjects()}
          >
            Hapus semua
          </button>
        </footer>
      </section>
    </div>
  );
}
