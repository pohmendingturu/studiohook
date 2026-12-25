import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

interface ExternalDiffModalProps {
  fileName: string;
  localContent: string;
  diskContent: string | null;
  error: string | null;
  onClose: () => void;
  onReload: () => void;
  onOverwrite: () => void;
  onSaveCopy: () => void;
}

export function ExternalDiffModal({
  fileName,
  localContent,
  diskContent,
  error,
  onClose,
  onReload,
  onOverwrite,
  onSaveCopy,
}: ExternalDiffModalProps) {
  const dialogRef = useRef<HTMLElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    closeButtonRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), [href], input:not(:disabled), [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const localLines = localContent.split('\n');
  const diskLines = diskContent?.split('\n') ?? [];
  const lineCount = Math.max(localLines.length, diskLines.length);
  const displayLimit = 3000;
  const visibleCount = Math.min(lineCount, displayLimit);
  const rows = Array.from({ length: visibleCount }, (_, index) => {
    const local = localLines[index];
    const disk = diskLines[index];
    return {
      line: index + 1,
      local,
      disk,
      changed: local !== disk,
    };
  });

  return (
    <div className="external-diff-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section
        ref={dialogRef}
        className="external-diff-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="external-diff-title"
        tabIndex={-1}
      >
        <header className="external-diff-header">
          <div>
            <h2 id="external-diff-title">Perbandingan Versi Berkas</h2>
            <p>{fileName}</p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="external-diff-close"
            aria-label="Tutup perbandingan dan kembali ke editor"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>

        {error ? (
          <p className="external-diff-error" role="alert">{error}</p>
        ) : diskContent === null ? (
          <p className="external-diff-note" role="status">Membaca versi dari disk…</p>
        ) : diskContent !== null ? (
          <>
            <div className="external-diff-columns" aria-label="Perbandingan baris lokal dan disk">
              <div className="external-diff-column">
                <h3>Lokal</h3>
                <ol>
                  {rows.map((row) => (
                    <li key={row.line} className={row.changed ? 'is-changed' : ''}>
                      <span className="external-diff-line-number">{row.line}</span>
                      <code>{row.local ?? ''}</code>
                    </li>
                  ))}
                </ol>
              </div>
              <div className="external-diff-column">
                <h3>Disk</h3>
                <ol>
                  {rows.map((row) => (
                    <li key={row.line} className={row.changed ? 'is-changed' : ''}>
                      <span className="external-diff-line-number">{row.line}</span>
                      <code>{row.disk ?? ''}</code>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
            {lineCount > displayLimit ? (
              <p className="external-diff-note">Perbandingan dibatasi ke {displayLimit} baris pertama.</p>
            ) : null}
          </>
        ) : null}

        <footer className="external-diff-actions">
          <button type="button" className="external-diff-btn" onClick={onSaveCopy}>
            Simpan Salinan…
          </button>
          <button type="button" className="external-diff-btn" onClick={onOverwrite}>
            Timpa Disk dengan Versi Lokal
          </button>
          <button type="button" className="external-diff-btn is-primary" onClick={onReload}>
            Muat Ulang dari Disk
          </button>
        </footer>
      </section>
    </div>
  );
}
