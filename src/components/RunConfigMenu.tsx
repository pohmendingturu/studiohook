import { useEffect, useRef, useState } from 'react';
import { Pencil, Play, Plus, Trash2 } from 'lucide-react';
import SquishSwitch from './SquishSwitch';
import { buildRunCommand, isSafeRunCwd, requiresRunConfirmation, type RunProfile } from '../lib/runProfiles';

interface RunConfigMenuProps {
  profiles: RunProfile[];
  activeProfileId: string | null;
  suggestions: RunProfile[];
  workspacePath: string | null;
  initialConfirmProfileId?: string | null;
  onSelect: (profileId: string) => void;
  onSave: (profile: RunProfile) => void;
  onDelete: (profileId: string) => void;
  onRun: (profile: RunProfile) => void;
  onClose: () => void;
}

export function RunConfigMenu({ profiles, activeProfileId, suggestions, workspacePath, initialConfirmProfileId, onSelect, onSave, onDelete, onRun, onClose }: RunConfigMenuProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<RunProfile | null>(null);
  const [confirmProfileId, setConfirmProfileId] = useState<string | null>(null);
  const [validationError, setValidationError] = useState('');

  useEffect(() => {
    if (initialConfirmProfileId && profiles.some((profile) => profile.id === initialConfirmProfileId)) setConfirmProfileId(initialConfirmProfileId);
  }, [initialConfirmProfileId, profiles]);

  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) onClose();
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [onClose]);

  const saveDraft = () => {
    if (!workspacePath) {
      setValidationError('Buka folder proyek sebelum menyimpan Config.');
      return;
    }
    if (!draft?.name.trim() || !draft.command.trim()) {
      setValidationError('Nama dan perintah wajib diisi.');
      return;
    }
    if (!isSafeRunCwd(draft.cwdMode)) {
      setValidationError('Folder kerja harus relatif dan tidak boleh memuat ..');
      return;
    }
    onSave({ ...draft, name: draft.name.trim(), command: draft.command.trim(), updatedAt: Date.now() });
    setDraft(null);
    setValidationError('');
  };

  const requestRun = (profile: RunProfile) => {
    if (requiresRunConfirmation(profile.command)) {
      setConfirmProfileId(profile.id);
      return;
    }
    onRun(profile);
    onClose();
  };

  return <div ref={rootRef} className="run-config-menu" role="dialog" aria-label="Manajemen Config Run" onKeyDown={(event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const buttons = Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
    if (!buttons.length) return;
    event.preventDefault();
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'ArrowDown' ? (current + 1 + buttons.length) % buttons.length : (current - 1 + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }}>
    <div className="run-config-menu__header"><strong>Config proyek</strong><span>{profiles.length} profil</span></div>
    {draft ? <form className="run-config-form" onSubmit={(event) => { event.preventDefault(); saveDraft(); }}>
      <label>Nama profil<input autoFocus value={draft.name} maxLength={80} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
      <label>Perintah<input value={draft.command} maxLength={4000} spellCheck={false} onChange={(event) => setDraft({ ...draft, command: event.target.value })} /></label>
      <label>Folder kerja relatif<input value={draft.cwdMode === 'workspace' ? '' : draft.cwdMode} placeholder="Kosongkan untuk root workspace" onChange={(event) => setDraft({ ...draft, cwdMode: event.target.value.trim() || 'workspace' })} /></label>
      <div className="run-config-form__check"><span>Fokuskan Terminal saat Run</span><SquishSwitch checked={draft.openTerminalOnRun} onChange={(checked) => setDraft({ ...draft, openTerminalOnRun: checked })} ariaLabel="Fokuskan Terminal saat Run" width={44} height={24} radius={999} /></div>
      {validationError ? <p className="run-config-error" role="alert">{validationError}</p> : null}
      <div className="run-config-menu__actions"><button type="button" onClick={() => { setDraft(null); setValidationError(''); }}>Batal</button><button type="submit" className="is-primary">Simpan Config</button></div>
    </form> : <>
      {profiles.length ? <div className="run-config-list" role="list" aria-label="Config tersimpan">{profiles.map((profile) => <div className={`run-config-row${profile.id === activeProfileId ? ' is-active' : ''}`} role="listitem" key={profile.id}>
        <button type="button" className="run-config-row__select" aria-pressed={profile.id === activeProfileId} onClick={() => onSelect(profile.id)}><strong>{profile.name}</strong><code>{profile.command}</code></button>
        <button type="button" className="run-config-icon" aria-label={`Edit ${profile.name}`} title={`Edit ${profile.name}`} onClick={() => { setDraft(profile); setConfirmProfileId(null); }}><Pencil size={14} /></button>
        <button type="button" className="run-config-icon" aria-label={`Hapus ${profile.name}`} title={`Hapus ${profile.name}`} onClick={() => onDelete(profile.id)}><Trash2 size={14} /></button>
      </div>)}</div> : null}
      {suggestions.length ? <section className="run-config-suggestions"><strong>Saran, pilih untuk mengedit</strong>{suggestions.map((suggestion) => <button type="button" key={suggestion.id} onClick={() => { setDraft({ ...suggestion, id: crypto.randomUUID(), updatedAt: Date.now() }); setConfirmProfileId(null); }}><span>{suggestion.name}</span><code>{suggestion.command}</code></button>)}</section> : null}
      {!profiles.length && !suggestions.length ? <p className="run-config-empty">{workspacePath ? 'Belum ada Config. Tambahkan perintah yang ingin dijalankan secara eksplisit.' : 'Buka folder proyek untuk menyimpan Config per workspace.'}</p> : null}
      {confirmProfileId ? (() => {
        const profile = profiles.find((item) => item.id === confirmProfileId);
        if (!profile) return null;
        const command = workspacePath ? buildRunCommand(workspacePath, profile) : profile.command;
        return <div className="run-config-confirm" role="alert"><strong>Periksa perintah lengkap</strong><code>{command ?? profile.command}</code><div className="run-config-menu__actions"><button type="button" onClick={() => setConfirmProfileId(null)}>Batal</button><button type="button" className="is-primary" onClick={() => { onRun(profile); onClose(); }}>Jalankan sekarang</button></div></div>;
      })() : null}
      <div className="run-config-menu__footer"><button type="button" className="run-config-add" disabled={!workspacePath} onClick={() => { setDraft({ id: crypto.randomUUID(), name: '', command: '', cwdMode: 'workspace', openTerminalOnRun: true, updatedAt: Date.now() }); setValidationError(''); }}><Plus size={14} /> Tambah Config</button>{activeProfileId ? <button type="button" className="run-config-run" onClick={() => { const active = profiles.find((profile) => profile.id === activeProfileId); if (active) requestRun(active); }}><Play size={13} fill="currentColor" /> Jalankan sekarang</button> : null}</div>
    </>}
  </div>;
}
