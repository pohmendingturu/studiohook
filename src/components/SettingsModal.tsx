import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, RefreshCw, X } from 'lucide-react';
import { AppSettings, listLspServers, LspServerAvailability } from '../lib/ipc';
import type { SaveMode } from './SideBar';
import SquishSwitch from './SquishSwitch';
import GlideSelect from './GlideSelect';
import ScrubField from './ScrubField';
import JellyRadio from './JellyRadio';

interface SettingsModalProps {
  settings: AppSettings;
  saveMode: SaveMode;
  onChangeSaveMode: (mode: SaveMode) => void;
  onSaveSettings: (settings: AppSettings) => Promise<void>;
  onClose: () => void;
  trustedFolders: readonly string[];
  onRevokeTrustedFolder: (path: string) => void;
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
  trustedFolders,
  onRevokeTrustedFolder,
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

  const setEditorFontSize = (fontSize: number) => setDraft((current) =>
    current.editor.fontSize === fontSize ? current : {
      ...current,
      editor: { ...current.editor, fontSize },
    },
  );

  const setTerminalFontSize = (fontSize: number) => setDraft((current) =>
    current.terminal.fontSize === fontSize ? current : {
      ...current,
      terminal: { ...current.terminal, fontSize },
    },
  );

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
      onClose();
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
            <div className="settings-modal-field">
              <span>Tema warna</span>
              <GlideSelect
                ariaLabel="Tema warna"
                value={draft.theme}
                options={[
                  { value: 'gruvbox-medium', label: 'Slate Charcoal' },
                  { value: 'gruvbox-hard', label: 'Slate Charcoal (Varian)' },
                ]}
                onChange={updateTheme}
                surfaceColor="var(--surface-sidebar)"
                highlightColor="var(--surface-hover)"
                textColor="var(--gb-fg)"
                accentColor="var(--gb-fg-bright)"
                size="md"
                radius={10}
                menuWidth={200}
                popDuration={160}
                glideDuration={180}
              />
            </div>
            <div className="settings-modal-field settings-modal-save-mode">
              <span>Mode Simpan Berkas</span>
              <JellyRadio
                className="save-mode-control"
                ariaLabel="Mode Simpan Berkas"
                value={saveMode}
                items={[
                  { value: 'manual', label: 'Save Manual' },
                  { value: 'afterDelay', label: 'Auto Save' },
                ]}
                onChange={(value) => {
                  if (value === 'manual' || value === 'afterDelay') onChangeSaveMode(value);
                }}
                chipColor="var(--surface-sidebar)"
                activeColor="var(--surface-hover)"
                textColor="var(--gb-fg-muted)"
                activeTextColor="var(--gb-fg)"
                size="md"
                radius={999}
                gap={6}
                swell={0.08}
                barge={4}
                shrink={0.03}
                jelly={0.8}
                bounce={0.22}
                stagger={18}
              />
            </div>
            <p className="settings-modal-help">
              {saveMode === 'afterDelay'
                ? 'Menyimpan otomatis 800 ms setelah berhenti mengetik.'
                : 'Menyimpan hanya saat menekan Ctrl+S atau tombol Simpan.'}
            </p>
          </section>

          <section className="settings-modal-section" id="settings-section-editor">
            <h3>Editor</h3>
            <div className="settings-modal-field">
              <span>Ukuran font (13–28 px)</span>
              <ScrubField
                min={13}
                max={28}
                step={1}
                value={draft.editor.fontSize}
                ariaLabel="Ukuran font editor"
                suffix="px"
                size="md"
                showFill
                showDelta
                sensitivity={4}
                accent="var(--gb-fg)"
                chipColor="var(--surface-sidebar)"
                onChange={setEditorFontSize}
                onCommit={setEditorFontSize}
              />
            </div>
            <SquishSwitch
              className="settings-modal-check"
              checked={draft.editor.ligatures}
              label="Ligatur"
              onChange={(ligatures) => setDraft((current) => ({
                ...current,
                editor: { ...current.editor, ligatures },
              }))}
            />
            <div className="settings-modal-field">
              <span>Ukuran tab</span>
              <GlideSelect
                ariaLabel="Ukuran tab editor"
                value={String(draft.editor.tabSize)}
                options={Array.from({ length: 8 }, (_, index) => index + 1).map((tabSize) => ({
                  value: String(tabSize),
                  label: `${tabSize} spasi`,
                }))}
                onChange={(value) => setDraft((current) => ({
                  ...current,
                  editor: { ...current.editor, tabSize: Number(value) },
                }))}
                surfaceColor="var(--surface-sidebar)"
                highlightColor="var(--surface-hover)"
                textColor="var(--gb-fg)"
                accentColor="var(--gb-fg-bright)"
                size="md"
                radius={10}
                menuWidth={200}
                popDuration={160}
                glideDuration={180}
              />
            </div>
            <SquishSwitch
              className="settings-modal-check"
              checked={draft.editor.wordWrap}
              label="Bungkus baris"
              onChange={(wordWrap) => setDraft((current) => ({
                ...current,
                editor: { ...current.editor, wordWrap },
              }))}
            />
            <SquishSwitch
              className="settings-modal-check"
              checked={draft.editor.autoRenameTag}
              label="Auto Rename Tag (HTML, JSX, XML)"
              onChange={(autoRenameTag) => setDraft((current) => ({
                ...current,
                editor: { ...current.editor, autoRenameTag },
              }))}
            />
            <SquishSwitch
              className="settings-modal-check"
              checked={draft.editor.formatOnSave}
              label="Format on Save"
              ariaLabel="Aktifkan Format on Save"
              onChange={(formatOnSave) => setDraft((current) => ({
                ...current,
                editor: { ...current.editor, formatOnSave },
              }))}
            />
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
            <div className="settings-modal-field">
              <span>Ukuran font (13–28 px)</span>
              <ScrubField
                min={13}
                max={28}
                step={1}
                value={draft.terminal.fontSize}
                ariaLabel="Ukuran font terminal"
                suffix="px"
                size="md"
                showFill
                showDelta
                sensitivity={4}
                accent="var(--gb-fg)"
                chipColor="var(--surface-sidebar)"
                onChange={setTerminalFontSize}
                onCommit={setTerminalFontSize}
              />
            </div>
            <div className="settings-modal-field">
              <span>Shell</span>
              <GlideSelect
                ariaLabel="Shell terminal"
                value={draft.terminal.shell}
                options={[
                  { value: 'default', label: 'Default' },
                  { value: 'bash', label: 'Bash' },
                  { value: 'zsh', label: 'Zsh' },
                  { value: 'fish', label: 'Fish' },
                  { value: 'sh', label: 'sh' },
                ]}
                onChange={updateShell}
                surfaceColor="var(--surface-sidebar)"
                highlightColor="var(--surface-hover)"
                textColor="var(--gb-fg)"
                accentColor="var(--gb-fg-bright)"
                size="md"
                radius={10}
                menuWidth={200}
                popDuration={160}
                glideDuration={180}
              />
            </div>
            <p className="settings-modal-help">
              Shell baru digunakan setelah terminal dimulai ulang.
            </p>
          </section>

          <section className="settings-modal-section">
            <h3>Workspace</h3>
            <SquishSwitch
              className="settings-modal-check"
              checked={draft.workspace.restoreLastProject}
              label="Ingat proyek terakhir"
              onChange={(restoreLastProject) => setDraft((current) => ({
                ...current,
                workspace: { ...current.workspace, restoreLastProject },
              }))}
            />
            <p className="settings-modal-help">
              Pilihan ini tersimpan untuk penggunaan fitur pemulihan nanti.
            </p>
            <div className="settings-trusted-folders">
              <h4>Folder Tepercaya</h4>
              {trustedFolders.length > 0 ? (
                <ul aria-label="Daftar folder tepercaya">
                  {trustedFolders.map((path) => (
                    <li key={path}>
                      <code title={path}>{path}</code>
                      <button type="button" onClick={() => onRevokeTrustedFolder(path)} aria-label={`Cabut kepercayaan folder ${path}`}>
                        Cabut
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <p className="settings-modal-help">Belum ada folder tepercaya.</p>}
            </div>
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
