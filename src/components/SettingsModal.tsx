import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, RefreshCw, X } from 'lucide-react';
import { AppSettings, listLspServers, LspServerAvailability } from '../lib/ipc';
import type { SaveMode } from './SideBar';

interface SettingsModalProps {
  settings: AppSettings;
  saveMode: SaveMode;
  onChangeSaveMode: (mode: SaveMode) => void;
  onSaveSettings: (settings: AppSettings) => Promise<void>;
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
  return 'Pengaturan gagal disimpan.';
}

export function SettingsModal({
  settings,
  saveMode,
  onChangeSaveMode,
  onSaveSettings,
  onClose,
}: SettingsModalProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lspServers, setLspServers] = useState<LspServerAvailability[]>([]);
  const [lspLoading, setLspLoading] = useState(false);
  const [lspError, setLspError] = useState<string | null>(null);
  const lspRequestSequenceRef = useRef(0);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const refreshLspServers = async () => {
    const requestSequence = ++lspRequestSequenceRef.current;
    setLspLoading(true);
    setLspError(null);
    try {
      const servers = await listLspServers();
      if (requestSequence === lspRequestSequenceRef.current) setLspServers(servers);
    } catch {
      if (requestSequence === lspRequestSequenceRef.current) {
        setLspError('Status server LSP tidak dapat diperiksa. Pastikan PATH aplikasi tersedia, lalu coba muat ulang.');
      }
    } finally {
      if (requestSequence === lspRequestSequenceRef.current) setLspLoading(false);
    }
  };

  useEffect(() => {
    void refreshLspServers();
    return () => {
      lspRequestSequenceRef.current += 1;
    };
  }, []);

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
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };

  const handleSave = async () => {
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      await onSaveSettings(draft);
      setStatusMessage('Pengaturan diterapkan.');
    } catch (error: unknown) {
      setErrorMessage(getErrorMessage(error));
    }
  };

  const updateTheme = (theme: string) => {
    if (theme !== 'gruvbox-medium' && theme !== 'gruvbox-hard') return;
    setDraft((current) => ({ ...current, theme }));
  };

  const updateShell = (shell: string) => {
    if (
      shell !== 'default' &&
      shell !== 'bash' &&
      shell !== 'zsh' &&
      shell !== 'fish' &&
      shell !== 'sh'
    ) {
      return;
    }
    setDraft((current) => ({
      ...current,
      terminal: { ...current.terminal, shell },
    }));
  };

  return (
    <section
      className="settings-page"
      role="region"
      aria-labelledby="settings-page-title"
      onKeyDown={handleKeyDown}
    >
      <header className="settings-page-header">
        <h1 className="settings-page-tab-title" id="settings-page-title">Settings</h1>
        <button
          ref={closeButtonRef}
          type="button"
          className="icon-btn"
          onClick={onClose}
          aria-label="Tutup Settings"
          title="Tutup Settings"
        >
          <X size={18} />
        </button>
      </header>

      <div className="settings-page-layout">
        <div className="settings-page-content">
          <section className="settings-modal-section" id="settings-section-appearance">
            <h3>Tampilan &amp; Penyimpanan</h3>
            <label className="settings-modal-field">
              <span>Tema warna</span>
              <select
                aria-label="Tema warna"
                value={draft.theme}
                onChange={(event) => updateTheme(event.currentTarget.value)}
              >
                <option value="gruvbox-medium">Gruvbox Medium</option>
                <option value="gruvbox-hard">Gruvbox Hard</option>
              </select>
            </label>
            <div className="settings-modal-field settings-modal-save-mode">
              <span>Mode Simpan Berkas</span>
              <div
                className="save-mode-control"
                role="radiogroup"
                aria-label="Mode Simpan Berkas"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={saveMode === 'manual'}
                  className={`save-mode-option ${saveMode === 'manual' ? 'is-active' : ''}`}
                  onClick={() => onChangeSaveMode('manual')}
                >
                  Save Manual
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={saveMode === 'afterDelay'}
                  className={`save-mode-option ${saveMode === 'afterDelay' ? 'is-active' : ''}`}
                  onClick={() => onChangeSaveMode('afterDelay')}
                >
                  Auto Save
                </button>
              </div>
            </div>
            <p className="settings-modal-help">
              {saveMode === 'afterDelay'
                ? 'Menyimpan otomatis 800 ms setelah berhenti mengetik.'
                : 'Menyimpan hanya saat menekan Ctrl+S atau tombol Simpan.'}
            </p>
          </section>

          <section className="settings-modal-section" id="settings-section-editor">
            <h3>Editor</h3>
            <label className="settings-modal-field">
              <span>Ukuran font (13–28 px)</span>
              <input
                type="number"
                min={13}
                max={28}
                step={0.5}
                value={draft.editor.fontSize}
                aria-label="Ukuran font editor"
                onChange={(event) => {
                  const fontSize = Number(event.currentTarget.value);
                  setDraft((current) => ({
                    ...current,
                    editor: { ...current.editor, fontSize },
                  }));
                }}
              />
            </label>
            <label className="settings-modal-field">
              <span>Keluarga font</span>
              <input
                type="text"
                maxLength={64}
                value={draft.editor.fontFamily}
                aria-label="Keluarga font editor"
                onChange={(event) => {
                  const fontFamily = event.currentTarget.value;
                  setDraft((current) => ({
                    ...current,
                    editor: { ...current.editor, fontFamily },
                  }));
                }}
              />
            </label>
            <label className="settings-modal-check">
              <input
                type="checkbox"
                checked={draft.editor.ligatures}
                onChange={(event) => {
                  const ligatures = event.currentTarget.checked;
                  setDraft((current) => ({
                    ...current,
                    editor: { ...current.editor, ligatures },
                  }));
                }}
              />
              <span>Ligatur</span>
            </label>
            <label className="settings-modal-field">
              <span>Ukuran tab</span>
              <select
                aria-label="Ukuran tab editor"
                value={draft.editor.tabSize}
                onChange={(event) => {
                  const tabSize = Number(event.currentTarget.value);
                  setDraft((current) => ({
                    ...current,
                    editor: { ...current.editor, tabSize },
                  }));
                }}
              >
                {Array.from({ length: 8 }, (_, index) => index + 1).map((size) => (
                  <option key={size} value={size}>
                    {size} spasi
                  </option>
                ))}
              </select>
            </label>
            <label className="settings-modal-check">
              <input
                type="checkbox"
                checked={draft.editor.wordWrap}
                onChange={(event) => {
                  const wordWrap = event.currentTarget.checked;
                  setDraft((current) => ({
                    ...current,
                    editor: { ...current.editor, wordWrap },
                  }));
                }}
              />
              <span>Bungkus baris</span>
            </label>
            <label className="settings-modal-check">
              <input
                type="checkbox"
                checked={draft.editor.autoRenameTag}
                onChange={(event) => {
                  const autoRenameTag = event.currentTarget.checked;
                  setDraft((current) => ({
                    ...current,
                    editor: { ...current.editor, autoRenameTag },
                  }));
                }}
              />
              <span>Auto Rename Tag (HTML, JSX, XML)</span>
            </label>
            <label className="settings-modal-check">
              <input
                type="checkbox"
                checked={draft.editor.formatOnSave}
                aria-label="Aktifkan Format on Save"
                onChange={(event) => {
                  const formatOnSave = event.currentTarget.checked;
                  setDraft((current) => ({
                    ...current,
                    editor: { ...current.editor, formatOnSave },
                  }));
                }}
              />
              <span>Format on Save</span>
            </label>
          </section>

          <section className="settings-modal-section" id="settings-section-lsp">
            <div className="settings-lsp-heading">
              <h3>Status Server LSP</h3>
              <button type="button" className="icon-btn" onClick={() => void refreshLspServers()} disabled={lspLoading} aria-label="Muat ulang status server LSP" title="Muat ulang status server LSP">
                {lspLoading ? <LoaderCircle size={16} /> : <RefreshCw size={16} />}
              </button>
            </div>
            <p className="settings-modal-help">Pemeriksaan hanya mencari executable di PATH; server tidak dijalankan.</p>
            {lspError ? <p className="settings-lsp-error" role="status">{lspError}</p> : null}
            {lspLoading && lspServers.length === 0 ? <p className="settings-modal-help">Memeriksa server…</p> : null}
            <ul className="settings-lsp-list" aria-label="Ketersediaan server LSP">
              {lspServers.map((server) => (
                <li key={server.language}>
                  <span>{server.language}</span>
                  <span className={server.available ? 'settings-lsp-available' : 'settings-lsp-missing'}>
                    {server.available ? `${server.serverName} · ${[
                      server.capabilities.diagnostics && 'diagnostik',
                      server.capabilities.completion && 'completion',
                      server.capabilities.hover && 'hover',
                      server.capabilities.definition && 'definisi',
                    ].filter(Boolean).join(', ')}` : 'Tidak ditemukan'}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section className="settings-modal-section">
            <h3>Terminal</h3>
            <label className="settings-modal-field">
              <span>Ukuran font (13–28 px)</span>
              <input
                type="number"
                min={13}
                max={28}
                step={0.5}
                value={draft.terminal.fontSize}
                aria-label="Ukuran font terminal"
                onChange={(event) => {
                  const fontSize = Number(event.currentTarget.value);
                  setDraft((current) => ({
                    ...current,
                    terminal: { ...current.terminal, fontSize },
                  }));
                }}
              />
            </label>
            <label className="settings-modal-field">
              <span>Shell</span>
              <select
                aria-label="Shell terminal"
                value={draft.terminal.shell}
                onChange={(event) => updateShell(event.currentTarget.value)}
              >
                <option value="default">Default</option>
                <option value="bash">Bash</option>
                <option value="zsh">Zsh</option>
                <option value="fish">Fish</option>
                <option value="sh">sh</option>
              </select>
            </label>
            <p className="settings-modal-help">
              Shell baru digunakan setelah terminal dimulai ulang.
            </p>
          </section>

          <section className="settings-modal-section">
            <h3>Workspace</h3>
            <label className="settings-modal-check">
              <input
                type="checkbox"
                checked={draft.workspace.restoreLastProject}
                onChange={(event) => {
                  const restoreLastProject = event.currentTarget.checked;
                  setDraft((current) => ({
                    ...current,
                    workspace: { ...current.workspace, restoreLastProject },
                  }));
                }}
              />
              <span>Ingat proyek terakhir</span>
            </label>
            <p className="settings-modal-help">
              Pilihan ini tersimpan untuk penggunaan fitur pemulihan nanti.
            </p>
          </section>

          <p className="settings-modal-location">
            File konfigurasi: <code>~/.config/io.studiohook.ide/settings.json</code>
          </p>
        </div>
      </div>

      <footer className="settings-modal-footer">
        <div className="settings-modal-feedback" aria-live="polite">
          {errorMessage ? (
            <span className="settings-error" role="alert">
              {errorMessage}
            </span>
          ) : statusMessage ? (
            <span>{statusMessage}</span>
          ) : null}
        </div>
        <button
          type="button"
          className="primary-action-btn settings-save-button"
          onClick={() => void handleSave()}
        >
          Simpan Pengaturan
        </button>
      </footer>
    </section>
  );
}
