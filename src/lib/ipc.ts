import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager';
import { startDrag as startWaylandFileDrag, type CallbackPayload as NativeFileDragPayload } from '@vasakgroup/plugin-drag-and-drop-wayland';

export interface CommandError {
  code: string;
  message: string;
}

export interface RuntimeEnvironment {
  appName: string;
  appVersion: string;
  platform: string;
  sessionType: string;
  desktopEnvironment: string;
}

export type SettingsTheme = 'gruvbox-medium' | 'gruvbox-hard';
export type SettingsShell = 'default' | 'bash' | 'zsh' | 'fish' | 'sh';

export interface AppSettings {
  theme: SettingsTheme;
  editor: {
    fontSize: number;
    fontFamily: string;
    ligatures: boolean;
    tabSize: number;
    wordWrap: boolean;
    autoRenameTag: boolean;
    formatOnSave: boolean;
  };
  terminal: {
    fontSize: number;
    shell: SettingsShell;
  };
  workspace: {
    restoreLastProject: boolean;
  };
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  theme: 'gruvbox-medium',
  editor: {
    fontSize: 13.5,
    fontFamily: 'JetBrains Mono',
    ligatures: false,
    tabSize: 2,
    wordWrap: false,
    autoRenameTag: false,
    formatOnSave: false,
  },
  terminal: {
    fontSize: 13.5,
    shell: 'default',
  },
  workspace: {
    restoreLastProject: false,
  },
};

export interface WorkspaceRoot {
  name: string;
  path: string;
}

export interface RecentProject {
  name: string;
  path: string;
}

export interface FileNode {
  name: string;
  path: string;
  kind: 'file' | 'directory';
  language?: string;
  children?: FileNode[];
}

export interface FileDocument {
  path: string;
  name: string;
  language: string;
  content: string;
}

export interface ImageFileData {
  mimeType: string;
  base64: string;
  sizeBytes: number;
}

export interface SaveAsSelection {
  path: string;
  workspacePath: string;
}

export interface SavedFile {
  path: string;
  name: string;
  language: string;
}

export interface WorkspaceSessionTab {
  path: string;
  line: number;
  column: number;
  scrollTop: number;
}

export interface WorkspaceSession {
  tabs: WorkspaceSessionTab[];
  activeTabPath: string | null;
}

export interface TextEditDelta {
  startByte: number;
  oldEndByte: number;
  newEndByte: number;
  startRow: number;
  startColumn: number;
  oldEndRow: number;
  oldEndColumn: number;
  newEndRow: number;
  newEndColumn: number;
}

export interface DocumentSymbolNode {
  name: string;
  kind: string;
  detail?: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  children: DocumentSymbolNode[];
}

export interface WorkspaceSymbolResult {
  name: string;
  kind: string;
  filePath: string;
  line: number;
  column: number;
  detail?: string;
}

export interface LspStartStatus {
  available: boolean;
  serverName: string;
  capabilities: LspServerCapabilities;
  message?: string;
}

export interface LspServerCapabilities {
  diagnostics: boolean;
  completion: boolean;
  hover: boolean;
  definition: boolean;
}

export interface LspServerAvailability {
  language: string;
  available: boolean;
  serverName: string | null;
  capabilities: LspServerCapabilities;
}

export async function listLspServers(): Promise<LspServerAvailability[]> {
  if (!isTauriRuntime()) return [];
  return invoke<LspServerAvailability[]>('lsp_list_servers');
}

export interface LspDiagnosticItem {
  filePath: string;
  severity: 'error' | 'warning' | 'info' | 'hint';
  message: string;
  source?: string;
  code?: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export interface LspDiagnosticsPayload {
  filePath: string;
  diagnostics: LspDiagnosticItem[];
}

export interface LspCompletionItem {
  label: string;
  kind: string;
  detail?: string;
  documentation?: string;
  insertText?: string;
}

export interface LspHoverResult {
  contents: string;
  startLine?: number;
  startColumn?: number;
  endLine?: number;
  endColumn?: number;
}

export interface LspLocation {
  filePath: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export interface SearchOptions {
  query: string;
  folderPath?: string;
  caseSensitive: boolean;
  wholeWord: boolean;
}

export interface SearchMatch {
  filePath: string;
  line: number;
  column: number;
  lineText: string;
  matchStart: number;
  matchEnd: number;
}

export interface FileSearchResult {
  filePath: string;
  fileName: string;
  matches: SearchMatch[];
}

export interface SearchWorkspaceResponse {
  files: FileSearchResult[];
  totalMatches: number;
  truncated: boolean;
}

export interface ReplaceWorkspaceResponse {
  modifiedFiles: string[];
  totalReplacements: number;
}

export interface GitFileChange {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
  staged: boolean;
  untracked: boolean;
}

export interface GitStatusSummary {
  isRepo: boolean;
  branch: string;
  staged: GitFileChange[];
  unstaged: GitFileChange[];
  truncated: boolean;
}

export interface GitBranchInfo { name: string; isCurrent: boolean }
export interface GitCommitInfo { hash: string; message: string; author: string; date: string }

export type WorkspaceFsChange =
  | { kind: 'created'; path: string }
  | { kind: 'modified'; path: string }
  | { kind: 'deleted'; path: string }
  | { kind: 'renamed'; fromPath: string; toPath: string };

export interface WorkspaceFsChangePayload {
  changes: WorkspaceFsChange[];
  rescanRequired: boolean;
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function normalizedPreviewSettings(settings: AppSettings): AppSettings {
  const defaults = DEFAULT_APP_SETTINGS;
  const fontFamily = settings.editor.fontFamily.trim();
  const safeFontFamily =
    fontFamily.length >= 1 &&
    fontFamily.length <= 64 &&
    /^[A-Za-z0-9 _-]+$/.test(fontFamily);

  return {
    theme:
      settings.theme === 'gruvbox-hard' || settings.theme === 'gruvbox-medium'
        ? settings.theme
        : defaults.theme,
    editor: {
      fontSize: Number.isFinite(settings.editor.fontSize)
        ? Math.min(28, Math.max(13, settings.editor.fontSize))
        : defaults.editor.fontSize,
      fontFamily: safeFontFamily ? fontFamily : defaults.editor.fontFamily,
      ligatures: settings.editor.ligatures,
      tabSize: Number.isInteger(settings.editor.tabSize)
        ? Math.min(8, Math.max(1, settings.editor.tabSize))
        : defaults.editor.tabSize,
      wordWrap: settings.editor.wordWrap,
      autoRenameTag: settings.editor.autoRenameTag === true,
      formatOnSave: settings.editor.formatOnSave === true,
    },
    terminal: {
      fontSize: Number.isFinite(settings.terminal.fontSize)
        ? Math.min(28, Math.max(13, settings.terminal.fontSize))
        : defaults.terminal.fontSize,
      shell:
        settings.terminal.shell === 'default' ||
        settings.terminal.shell === 'bash' ||
        settings.terminal.shell === 'zsh' ||
        settings.terminal.shell === 'fish' ||
        settings.terminal.shell === 'sh'
          ? settings.terminal.shell
          : defaults.terminal.shell,
    },
    workspace: {
      restoreLastProject: settings.workspace.restoreLastProject,
    },
  };
}

export async function getSettings(): Promise<AppSettings> {
  if (!isTauriRuntime()) {
    return {
      ...DEFAULT_APP_SETTINGS,
      editor: { ...DEFAULT_APP_SETTINGS.editor },
      terminal: { ...DEFAULT_APP_SETTINGS.terminal },
      workspace: { ...DEFAULT_APP_SETTINGS.workspace },
    };
  }
  return invoke<AppSettings>('get_settings');
}

export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  if (!isTauriRuntime()) {
    return normalizedPreviewSettings(settings);
  }
  return invoke<AppSettings>('save_settings', { settings });
}

export interface FormatDocumentResult {
  formatted: boolean;
  content: string;
  message: string | null;
}

export async function formatDocument(filePath: string, content: string): Promise<FormatDocumentResult> {
  if (!isTauriRuntime()) return { formatted: false, content, message: 'Formatter hanya tersedia di aplikasi desktop.' };
  return invoke<FormatDocumentResult>('format_document', { filePath, content });
}

export async function getRuntimeEnvironment(): Promise<RuntimeEnvironment> {
  if (!isTauriRuntime()) {
    return {
      appName: 'StudioHook',
      appVersion: '0.1.0',
      platform: 'linux',
      sessionType: 'web-preview',
      desktopEnvironment: 'GNOME',
    };
  }
  return invoke<RuntimeEnvironment>('get_runtime_environment');
}

export async function startWindowDragging(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().startDragging();
}

export async function startNativeFileDrag(
  absolutePaths: string[],
  onEvent?: (payload: NativeFileDragPayload) => void,
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error('Drag native hanya tersedia di aplikasi desktop StudioHook.');
  }
  if (absolutePaths.length === 0) {
    throw new Error('Tidak ada berkas yang dipilih untuk diseret.');
  }
  await startWaylandFileDrag(absolutePaths, undefined, { mode: 'copy' }, onEvent);
}

export async function minimizeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().minimize();
}

export async function toggleMaximizeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().toggleMaximize();
}

export async function isWindowMaximized(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return getCurrentWindow().isMaximized();
}

export async function closeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().close();
}

export async function onWindowResized(callback: () => void): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return getCurrentWindow().onResized(() => {
    callback();
  });
}

export async function onWindowCloseRequested(
  callback: (event: { preventDefault: () => void }) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return getCurrentWindow().onCloseRequested(callback);
}

export async function loadWorkspaceSession(): Promise<WorkspaceSession | null> {
  if (!isTauriRuntime()) return null;
  return invoke<WorkspaceSession | null>('load_workspace_session');
}

export async function saveWorkspaceSession(session: WorkspaceSession): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke<void>('save_workspace_session', { session });
}

export async function openWorkspaceFolder(): Promise<WorkspaceRoot | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<WorkspaceRoot | null>('open_workspace_folder');
}

export async function getRecentProjects(): Promise<RecentProject[]> {
  if (!isTauriRuntime()) return [];
  return invoke<RecentProject[]>('get_recent_projects');
}

export async function openRecentProject(projectPath: string): Promise<WorkspaceRoot> {
  if (!isTauriRuntime()) {
    throw {
      code: 'WEB_PREVIEW',
      message: 'Jalankan dengan npm run tauri dev untuk membuka proyek lokal.',
    } satisfies CommandError;
  }
  return invoke<WorkspaceRoot>('open_recent_project', { projectPath });
}

export async function recordActiveWorkspace(): Promise<RecentProject[]> {
  if (!isTauriRuntime()) return [];
  return invoke<RecentProject[]>('record_active_workspace');
}

export async function removeRecentProject(
  projectPath: string,
): Promise<RecentProject[]> {
  if (!isTauriRuntime()) return [];
  return invoke<RecentProject[]>('remove_recent_project', { projectPath });
}

export async function clearRecentProjects(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke<void>('clear_recent_projects');
}

export async function listDirectoryTree(rootPath: string): Promise<FileNode[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invoke<FileNode[]>('list_directory_tree', { rootPath });
}

export async function readFileContent(filePath: string): Promise<FileDocument> {
  if (!isTauriRuntime()) {
    throw {
      code: 'WEB_PREVIEW',
      message: 'Jalankan dengan npm run tauri dev untuk membaca berkas lokal.',
    } satisfies CommandError;
  }
  return invoke<FileDocument>('read_file_content', { filePath });
}

export async function readImageFile(filePath: string): Promise<ImageFileData> {
  if (!isTauriRuntime()) {
    throw {
      code: 'WEB_PREVIEW',
      message: 'Jalankan dengan npm run tauri dev untuk membaca gambar lokal.',
    } satisfies CommandError;
  }
  return invoke<ImageFileData>('read_image_file', { filePath });
}

export async function writeFileContent(
  filePath: string,
  content: string,
): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('write_file_content', { filePath, content });
}

export async function pickSaveAsPath(
  defaultName?: string,
): Promise<SaveAsSelection | null> {
  if (!isTauriRuntime()) return null;
  return invoke<SaveAsSelection | null>('pick_save_as_path', { defaultName });
}

export async function saveFileAs(
  selection: SaveAsSelection,
  content: string,
): Promise<SavedFile> {
  if (!isTauriRuntime()) {
    throw {
      code: 'WEB_PREVIEW',
      message: 'Jalankan dengan npm run tauri dev untuk menyimpan berkas lokal.',
    } satisfies CommandError;
  }
  return invoke<SavedFile>('save_file_as', {
    workspacePath: selection.workspacePath,
    filePath: selection.path,
    content,
  });
}

export async function createFile(filePath: string): Promise<FileDocument> {
  if (!isTauriRuntime()) {
    throw {
      code: 'WEB_PREVIEW',
      message: 'Jalankan dengan npm run tauri dev untuk membuat berkas lokal.',
    } satisfies CommandError;
  }
  return invoke<FileDocument>('create_file', { filePath });
}

export async function createDirectory(dirPath: string): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('create_directory', { dirPath });
}

export async function renameEntry(
  oldPath: string,
  newPath: string,
): Promise<string> {
  if (!isTauriRuntime()) {
    return newPath;
  }
  return invoke<string>('rename_entry', { oldPath, newPath });
}

export async function deleteEntry(targetPath: string): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('delete_entry', { targetPath });
}

export async function copyEntry(
  sourcePath: string,
  destPath: string,
): Promise<string> {
  if (!isTauriRuntime()) {
    return destPath;
  }
  return invoke<string>('copy_entry', { sourcePath, destPath });
}

export async function openContainingFolder(targetPath?: string): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('open_containing_folder', {
    targetPath: targetPath && targetPath.trim() ? targetPath : null,
  });
}

export async function searchInWorkspace(
  options: SearchOptions,
): Promise<SearchWorkspaceResponse> {
  if (!isTauriRuntime()) {
    return {
      files: [],
      totalMatches: 0,
      truncated: false,
    };
  }
  return invoke<SearchWorkspaceResponse>('search_in_workspace', { options });
}

export async function replaceInWorkspace(
  options: SearchOptions,
  replacement: string,
  targetFiles?: string[],
): Promise<ReplaceWorkspaceResponse> {
  if (!isTauriRuntime()) {
    return {
      modifiedFiles: [],
      totalReplacements: 0,
    };
  }
  return invoke<ReplaceWorkspaceResponse>('replace_in_workspace', {
    options,
    replacement,
    targetFiles: targetFiles ?? null,
  });
}

export async function getGitStatus(): Promise<GitStatusSummary> {
  if (!isTauriRuntime()) {
    return {
      isRepo: false,
      branch: '',
      staged: [],
      unstaged: [],
      truncated: false,
    };
  }
  return invoke<GitStatusSummary>('get_git_status');
}

export async function gitListBranches(): Promise<GitBranchInfo[]> {
  if (!isTauriRuntime()) return [];
  return invoke<GitBranchInfo[]>('git_list_branches');
}

export async function gitCreateBranch(name: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke<void>('git_create_branch', { name });
}

export async function gitCheckoutBranch(name: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke<void>('git_checkout_branch', { name });
}

export async function gitFetch(): Promise<void> { if (isTauriRuntime()) await invoke<void>('git_fetch'); }
export async function gitPull(): Promise<void> { if (isTauriRuntime()) await invoke<void>('git_pull'); }
export async function gitPush(): Promise<void> { if (isTauriRuntime()) await invoke<void>('git_push'); }
export async function gitGetHistory(limit?: number): Promise<GitCommitInfo[]> {
  if (!isTauriRuntime()) return [];
  return invoke<GitCommitInfo[]>('git_get_history', { limit: limit ?? null });
}

export async function gitInitRepo(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('git_init_repo');
}

export async function gitStageFile(filePath: string): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('git_stage_file', { filePath });
}

export async function gitUnstageFile(filePath: string): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('git_unstage_file', { filePath });
}

export async function gitStageAll(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('git_stage_all');
}

export async function gitUnstageAll(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('git_unstage_all');
}

export async function gitCommit(message: string): Promise<string> {
  if (!isTauriRuntime()) {
    return '';
  }
  return invoke<string>('git_commit', { message });
}

export async function gitGetDiff(
  filePath: string,
  staged: boolean,
): Promise<string> {
  if (!isTauriRuntime()) {
    return '';
  }
  return invoke<string>('git_get_diff', { filePath, staged });
}

export async function gitDiscardFile(
  filePath: string,
  untracked: boolean,
): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('git_discard_file', { filePath, untracked });
}

export async function spawnPty(terminalId: string, cols: number, rows: number): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('spawn_pty', { terminalId, cols, rows });
}

export async function writePty(terminalId: string, data: string): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('write_pty', { terminalId, data });
}

export async function resizePty(terminalId: string, cols: number, rows: number): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('resize_pty', { terminalId, cols, rows });
}

export async function killPty(terminalId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke<void>('kill_pty', { terminalId });
}

export async function readClipboardText(): Promise<string> {
  if (!isTauriRuntime()) return '';
  return readText();
}

export async function writeClipboardText(text: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await writeText(text);
}

export async function onPtyOutput(
  callback: (event: { terminalId: string; data: string }) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<{ terminalId: string; data: string }>('pty-output', (event) => {
    callback(event.payload);
  });
}

export async function onPtyExit(callback: (event: { terminalId: string }) => void): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<{ terminalId: string }>('pty-exit', (event) => {
    callback(event.payload);
  });
}

export type TerminalActivitySource = 'internal_pty' | 'external_proc' | 'agent_hook';
export type TerminalActivityStatus = 'running' | 'done' | 'error' | 'queued';
export interface TerminalActivity {
  taskId: string;
  sessionId: string;
  source: TerminalActivitySource;
  agentName?: 'codex' | 'claude' | 'gemini';
  icon: string;
  name: string;
  argument: string;
  status: TerminalActivityStatus;
  startedAtMs: number;
  endedAtMs?: number;
  exitCode?: number;
  effectiveCwd: string;
  retryable: boolean;
}

export async function getActiveTerminalActivities(activeWorkspacePath: string | null): Promise<TerminalActivity[]> {
  if (!isTauriRuntime()) return [];
  return invoke<TerminalActivity[]>('get_active_terminal_activities', { activeWorkspacePath });
}

export async function retryTerminalActivity(taskId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke<void>('retry_terminal_activity', { taskId });
}

export async function onTerminalActivityUpdated(callback: (activity: TerminalActivity) => void): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return listen<TerminalActivity>('terminal-activity-updated', (event) => callback(event.payload));
}

export type AgentTurnStatus = 'working' | 'done' | 'error';
export type AgentTurnSource = 'agent_hook' | 'agent_child_proc';
export type AgentName = 'codex' | 'claude' | 'gemini' | 'aider';
export interface AgentTurn {
  turnKey: string;
  agent: AgentName;
  sessionId: string;
  turnId?: string;
  status: AgentTurnStatus;
  source: AgentTurnSource;
  effectiveCwd: string;
  startedAtMs: number;
  endedAtMs?: number;
  durationMs?: number;
}

export async function getActiveAgentTurns(activeWorkspacePath: string | null): Promise<AgentTurn[]> {
  if (!isTauriRuntime()) return [];
  return invoke<AgentTurn[]>('get_active_agent_turns', { activeWorkspacePath });
}

export async function onAgentTurnUpdated(callback: (turn: AgentTurn) => void): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return listen<AgentTurn>('agent-turn-updated', (event) => callback(event.payload));
}

export async function parseDocumentOutline(
  filePath: string,
  content: string,
  edits?: TextEditDelta[],
): Promise<DocumentSymbolNode[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invoke<DocumentSymbolNode[]>('parse_document_outline', {
    filePath,
    content,
    edits,
  });
}

export async function searchWorkspaceSymbols(query: string, limit?: number): Promise<WorkspaceSymbolResult[]> {
  if (!isTauriRuntime()) return [];
  return invoke<WorkspaceSymbolResult[]>('search_workspace_symbols', { query, limit: limit ?? null });
}

export async function closeDocumentOutline(filePath: string): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('close_document_outline', { filePath });
}

export async function lspDidOpen(
  filePath: string,
  content: string,
): Promise<LspStartStatus> {
  if (!isTauriRuntime()) {
    return {
      available: false,
      serverName: 'none',
      capabilities: {
        diagnostics: false,
        completion: false,
        hover: false,
        definition: false,
      },
    };
  }
  return invoke<LspStartStatus>('lsp_did_open', { filePath, content });
}

export async function lspDidChange(
  filePath: string,
  version: number,
  content: string,
): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('lsp_did_change', { filePath, version, content });
}

export async function lspDidSave(
  filePath: string,
  content: string,
): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('lsp_did_save', { filePath, content });
}

export async function lspDidClose(filePath: string): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('lsp_did_close', { filePath });
}

export async function lspCompletion(
  filePath: string,
  line: number,
  column: number,
): Promise<LspCompletionItem[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invoke<LspCompletionItem[]>('lsp_completion', {
    filePath,
    line,
    column,
  });
}

export async function lspHover(
  filePath: string,
  line: number,
  column: number,
): Promise<LspHoverResult | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<LspHoverResult | null>('lsp_hover', {
    filePath,
    line,
    column,
  });
}

export async function lspDefinition(
  filePath: string,
  line: number,
  column: number,
): Promise<LspLocation[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invoke<LspLocation[]>('lsp_definition', {
    filePath,
    line,
    column,
  });
}

export async function lspStopAll(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>('lsp_stop_all');
}

export async function onLspDiagnostics(
  callback: (payload: LspDiagnosticsPayload) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<LspDiagnosticsPayload>('lsp-diagnostics', (event) => {
    callback(event.payload);
  });
}

export async function onWorkspaceFsChange(
  callback: (payload: WorkspaceFsChangePayload) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<WorkspaceFsChangePayload>('workspace-fs-change', (event) => {
    callback(event.payload);
  });
}
