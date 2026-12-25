export interface RunProfile {
  id: string;
  name: string;
  command: string;
  cwdMode: string;
  openTerminalOnRun: boolean;
  updatedAt: number;
}

export interface RunProfileStore {
  profiles: RunProfile[];
  activeProfileId: string | null;
}

const EMPTY_STORE: RunProfileStore = { profiles: [], activeProfileId: null };
const STORAGE_PREFIX = 'studiohook.runProfiles.v1:';

export function normalizeWorkspaceKey(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/$/, '');
}

export function runProfileStorageKey(workspacePath: string): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(normalizeWorkspaceKey(workspacePath))}`;
}

export function isSafeRunCwd(value: string): boolean {
  if (value === 'workspace') return true;
  if (!value || value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:/.test(value)) return false;
  const segments = value.replace(/\\/g, '/').split('/');
  return segments.every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

export function buildRunCommand(workspacePath: string, profile: RunProfile): string | null {
  if (!isSafeRunCwd(profile.cwdMode)) return null;
  const relativeCwd = profile.cwdMode === 'workspace' ? '' : profile.cwdMode.replace(/\\/g, '/');
  const targetCwd = relativeCwd ? `${workspacePath.replace(/\\/g, '/').replace(/\/$/, '')}/${relativeCwd}` : workspacePath;
  const shellQuotedCwd = `'${targetCwd.replace(/'/g, "'\\''")}'`;
  return `cd -- ${shellQuotedCwd} && ${profile.command}`;
}

export function requiresRunConfirmation(command: string): boolean {
  return /[;&|><`$\r\n]/.test(command);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseProfile(value: unknown): RunProfile | null {
  if (!isRecord(value)) return null;
  const { id, name, command, cwdMode, openTerminalOnRun, updatedAt } = value;
  if (typeof id !== 'string' || !id || typeof name !== 'string' || !name.trim()) return null;
  if (typeof command !== 'string' || !command.trim() || command.length > 4000) return null;
  if (typeof cwdMode !== 'string' || !isSafeRunCwd(cwdMode)) return null;
  if (typeof openTerminalOnRun !== 'boolean' || typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return null;
  return { id, name: name.trim(), command: command.trim(), cwdMode, openTerminalOnRun, updatedAt };
}

export function loadRunProfileStore(workspacePath: string): RunProfileStore {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(runProfileStorageKey(workspacePath)) ?? 'null');
    if (!isRecord(raw) || !Array.isArray(raw.profiles)) return EMPTY_STORE;
    const profiles = raw.profiles.map(parseProfile).filter((profile): profile is RunProfile => profile !== null);
    const activeProfileId = typeof raw.activeProfileId === 'string' && profiles.some((profile) => profile.id === raw.activeProfileId)
      ? raw.activeProfileId
      : profiles[0]?.id ?? null;
    return { profiles, activeProfileId };
  } catch {
    return EMPTY_STORE;
  }
}

export function saveRunProfileStore(workspacePath: string, store: RunProfileStore): boolean {
  try {
    const profiles = store.profiles.map(parseProfile).filter((profile): profile is RunProfile => profile !== null);
    window.localStorage.setItem(runProfileStorageKey(workspacePath), JSON.stringify({ profiles, activeProfileId: store.activeProfileId }));
    return true;
  } catch {
    return false;
  }
}

export function suggestedRunProfiles(hasCargoToml: boolean, hasPackageJson: boolean): RunProfile[] {
  const suggestions: Array<Pick<RunProfile, 'id' | 'name' | 'command'>> = [];
  if (hasCargoToml) suggestions.push(
    { id: 'suggest-cargo-run', name: 'Cargo Run', command: 'cargo run' },
    { id: 'suggest-cargo-test', name: 'Cargo Test', command: 'cargo test' },
    { id: 'suggest-cargo-check', name: 'Cargo Check', command: 'cargo check' },
  );
  if (hasPackageJson) suggestions.push(
    { id: 'suggest-npm-dev', name: 'Dev Server', command: 'npm run dev' },
    { id: 'suggest-npm-build', name: 'Build', command: 'npm run build' },
    { id: 'suggest-npm-test', name: 'Test', command: 'npm test' },
  );
  return suggestions.map((profile) => ({ ...profile, cwdMode: 'workspace', openTerminalOnRun: true, updatedAt: 0 }));
}
