export const TRUSTED_FOLDERS_STORAGE_KEY = 'studiohook:trusted-folders:v1';

export function normalizeTrustedFolderPath(value: string): string | null {
  // This is lexical normalization only; backend canonicalization is still needed
  // to verify symlink targets before treating a path as trusted.
  const input = value.trim().replace(/\\/g, '/');
  if (!input || /[*?]/.test(input)) return null;

  const driveMatch = input.match(/^([a-zA-Z]:)\//);
  const isUnixAbsolute = input.startsWith('/');
  if (!isUnixAbsolute && !driveMatch) return null;

  const prefix = driveMatch ? `${driveMatch[1]}/` : '/';
  const body = driveMatch ? input.slice(prefix.length) : input.slice(1);
  const parts: string[] = [];
  for (const part of body.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      parts.pop();
      continue;
    }
    parts.push(part);
  }

  const normalized = `${prefix}${parts.join('/')}`;
  return normalized.length > prefix.length ? normalized.replace(/\/$/, '') : prefix;
}

export function workspaceFolderAbsolutePath(workspacePath: string, relativeFolderPath: string): string | null {
  const root = normalizeTrustedFolderPath(workspacePath);
  if (!root) return null;

  const relative = relativeFolderPath.trim().replace(/\\/g, '/');
  if (/^(?:\/|[a-zA-Z]:\/)/.test(relative) || /[*?]/.test(relative)) return null;
  const parts: string[] = [];
  for (const part of relative.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(part);
  }

  return normalizeTrustedFolderPath(parts.length > 0 ? `${root}/${parts.join('/')}` : root);
}

export function isPathInsideTrustedFolder(candidatePath: string, trustedFolderPath: string): boolean {
  const candidate = normalizeTrustedFolderPath(candidatePath);
  const trusted = normalizeTrustedFolderPath(trustedFolderPath);
  if (!candidate || !trusted) return false;
  return candidate === trusted || candidate.startsWith(trusted.endsWith('/') ? trusted : `${trusted}/`);
}

export function loadTrustedFolderPaths(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(TRUSTED_FOLDERS_STORAGE_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    const normalized = raw
      .filter((entry: unknown): entry is string => typeof entry === 'string')
      .map(normalizeTrustedFolderPath)
      .filter((entry): entry is string => entry !== null);
    return [...new Set(normalized)];
  } catch {
    return [];
  }
}

export function saveTrustedFolderPaths(paths: readonly string[]): boolean {
  try {
    const normalized = paths
      .map(normalizeTrustedFolderPath)
      .filter((entry): entry is string => entry !== null);
    localStorage.setItem(TRUSTED_FOLDERS_STORAGE_KEY, JSON.stringify([...new Set(normalized)]));
    return true;
  } catch {
    return false;
  }
}
