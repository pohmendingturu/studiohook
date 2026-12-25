import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ActivityBar, ActivityModule } from './components/ActivityBar';
import {
  BottomPanel,
  BottomPanelTab,
  TerminalCommandRequest,
} from './components/BottomPanel';
import { CommandPalette, PaletteAction } from './components/CommandPalette';
import {
  EditorActionRequest,
  EditorArea,
  EditorConflictAction,
  EditorFileConflict,
  EditorJumpTarget,
  OpenDocumentTab,
} from './components/EditorArea';
import { GitPanel } from './components/GitPanel';
import { AgentGate, type AgentGateDecision, type AgentGateScope } from './components/AgentGate';
import { ToastProvider, useToast } from './components/ToastProvider';
import { RecentProjectsModal } from './components/RecentProjectsModal';
import { SearchPanel } from './components/SearchPanel';
import { SymbolPicker, SymbolPickerItem } from './components/SymbolPicker';
import { SettingsModal } from './components/SettingsModal';
import {
  CreateEntryRequest,
  ExplorerClipboard,
  SaveMode,
  SideBar,
} from './components/SideBar';
import { StatusBar } from './components/StatusBar';
import { ThemePreference, TitleBar } from './components/TitleBar';
import { buildRunCommand, isSafeRunCwd, loadRunProfileStore, saveRunProfileStore, suggestedRunProfiles, type RunProfile, type RunProfileStore } from './lib/runProfiles';
import { isPathInsideTrustedFolder, loadTrustedFolderPaths, normalizeTrustedFolderPath, saveTrustedFolderPaths, workspaceFolderAbsolutePath } from './lib/trustedFolders';
import {
  closeDocumentOutline,
  closeWindow,
  copyEntry,
  createDirectory,
  createFile,
  deleteEntry,
  DocumentSymbolNode,
  AppSettings,
  DEFAULT_APP_SETTINGS,
  FileNode,
  getSettings,
  getRecentProjects,
  getGitStatus,
  getRuntimeEnvironment,
  GitStatusSummary,
  isWindowMaximized,
  listDirectoryTree,
  loadWorkspaceSession,
  lspDidChange,
  lspDidClose,
  lspDidOpen,
  lspDidSave,
  LspDiagnosticItem,
  LspStartStatus,
  LspLocation,
  onLspDiagnostics,
  onWindowCloseRequested,
  onWorkspaceFsChange,
  onWindowResized,
  openContainingFolder,
  openRecentProject,
  openWorkspaceFolder,
  pickSaveAsPath,
  parseDocumentOutline,
  readFileContent,
  readImageFile,
  renameEntry,
  recordActiveWorkspace,
  RuntimeEnvironment,
  RecentProject,
  saveSettings,
  formatDocument,
  saveFileAs,
  saveWorkspaceSession,
  TextEditDelta,
  WorkspaceRoot,
  WorkspaceSession,
  WorkspaceSessionTab,
  WorkspaceFsChange,
  WorkspaceFsChangePayload,
  writeFileContent,
  getActiveTerminalActivities,
  onTerminalActivityUpdated,
  getActiveAgentTurns,
  onAgentTurnUpdated,
  retryTerminalActivity,
  TerminalActivity,
  AgentTurn,
} from './lib/ipc';

const SAVE_MODE_STORAGE_KEY = 'studiohook.saveMode';
const AUTO_SAVE_DELAY_MS = 800;
const MAX_OPEN_TABS = 8;
const CHORD_TIMEOUT_MS = 1500;
const WATCHER_BATCH_DELAY_MS = 120;
const SELF_WRITE_SUPPRESSION_MS = 1600;

function isBinaryImagePath(path: string): boolean {
  return /\.(png|jpe?g|webp|gif|bmp|ico|avif)$/i.test(path);
}

interface PendingFolderEdit {
  workspacePath: string;
  folderPath: string;
  title: string;
  description: string;
  run: () => Promise<void>;
  resolve: (allowed: boolean) => void;
}

interface PendingWorkspaceTrust {
  name: string;
  path: string;
  resolve: (trusted: boolean) => void;
}

function parentFolderPath(path: string): string {
  const separator = path.lastIndexOf('/');
  return separator < 0 ? '' : path.slice(0, separator);
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const candidate = (err as { message: unknown }).message;
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate;
    }
  }
  return fallback;
}

function readInitialSaveMode(): SaveMode {
  if (typeof window === 'undefined') return 'manual';
  try {
    const stored = window.localStorage.getItem(SAVE_MODE_STORAGE_KEY);
    return stored === 'afterDelay' ? 'afterDelay' : 'manual';
  } catch {
    return 'manual';
  }
}

function findFirstFilePath(nodes: FileNode[]): string | null {
  for (const node of nodes) {
    if (node.kind === 'file') {
      return node.path;
    }
    if (node.children) {
      const nested = findFirstFilePath(node.children);
      if (nested) return nested;
    }
  }
  return null;
}

function flattenSymbols(nodes: DocumentSymbolNode[], filePath: string): SymbolPickerItem[] {
  return nodes.flatMap((node) => [
    { name: node.name, kind: node.kind, filePath, line: node.startLine, column: node.startColumn, detail: node.detail },
    ...flattenSymbols(node.children, filePath),
  ]);
}

function pathExistsInTree(nodes: FileNode[], targetPath: string): boolean {
  for (const node of nodes) {
    if (node.path === targetPath) return true;
    if (node.children && pathExistsInTree(node.children, targetPath)) {
      return true;
    }
  }
  return false;
}

function buildNonCollidingName(
  nodes: FileNode[],
  targetDir: string,
  originalName: string,
  isSameParent: boolean,
): string {
  const join = (name: string) => (targetDir ? `${targetDir}/${name}` : name);
  if (!isSameParent && !pathExistsInTree(nodes, join(originalName))) {
    return originalName;
  }

  const dotIdx = originalName.lastIndexOf('.');
  const hasExt = dotIdx > 0;
  const base = hasExt ? originalName.slice(0, dotIdx) : originalName;
  const ext = hasExt ? originalName.slice(dotIdx) : '';

  let counter = 1;
  while (counter < 100) {
    const candidate =
      counter === 1 ? `${base} copy${ext}` : `${base} copy ${counter}${ext}`;
    if (!pathExistsInTree(nodes, join(candidate))) {
      return candidate;
    }
    counter += 1;
  }

  return `${base}-${Date.now()}${ext}`;
}

function diagnosticSeverityOrder(
  severity: LspDiagnosticItem['severity'],
): number {
  switch (severity) {
    case 'error':
      return 0;
    case 'warning':
      return 1;
    case 'info':
      return 2;
    default:
      return 3;
  }
}

function isInsideTerminal(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('.xterm-host') !== null;
}

function isEditableField(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return (
    target instanceof HTMLElement &&
    target.isContentEditable &&
    target.closest('.cm-editor') === null
  );
}

async function copyTextToClipboard(value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    // Abaikan jika izin clipboard ditolak lingkungan
  }
}

function isPathOrDescendant(candidate: string, path: string): boolean {
  return candidate === path || candidate.startsWith(`${path}/`);
}

function isFileNotFoundError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: unknown }).code === 'FILE_NOT_FOUND'
  );
}

function workspaceChangePathKeys(change: WorkspaceFsChange): string[] {
  if (change.kind === 'renamed') return [change.fromPath, change.toPath];
  return [change.path];
}

function safeSessionPosition(
  value: number,
  fallback: number,
  maximum: number,
): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.trunc(value), fallback), maximum);
}

function AppContent() {
  const { notify } = useToast();
  const [runtimeEnv, setRuntimeEnv] = useState<RuntimeEnvironment>({
    appName: 'StudioHook',
    appVersion: '0.1.0',
    platform: 'linux',
    sessionType: 'wayland',
    desktopEnvironment: 'GNOME',
  });
  const [isMaximized, setIsMaximized] = useState(false);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [startupRestoreEnabled, setStartupRestoreEnabled] = useState<boolean | null>(
    null,
  );
  const themePreference: ThemePreference = settings.theme;
  const [saveMode, setSaveMode] = useState<SaveMode>(readInitialSaveMode);
  const [activeModule, setActiveModule] = useState<ActivityModule>('explorer');
  const [isSideBarOpen, setIsSideBarOpen] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(226);
  const [isBottomPanelOpen, setIsBottomPanelOpen] = useState(false);
  const [bottomPanelHeight, setBottomPanelHeight] = useState(204);
  const [isBottomPanelResizing, setIsBottomPanelResizing] = useState(false);
  const centerStackRef = useRef<HTMLDivElement | null>(null);
  const bottomPanelDragRef = useRef<{ pointerId: number; startY: number; startHeight: number } | null>(null);
  useEffect(() => {
    const centerStack = centerStackRef.current;
    if (!centerStack) return;
    const clampPanelHeight = () => {
      const maximum = Math.max(120, Math.min(centerStack.clientHeight * 0.75, centerStack.clientHeight - 125));
      setBottomPanelHeight((height) => Math.min(maximum, Math.max(120, height)));
    };
    const observer = new ResizeObserver(clampPanelHeight);
    observer.observe(centerStack);
    clampPanelHeight();
    return () => observer.disconnect();
  }, []);
  const [bottomPanelTab, setBottomPanelTab] =
    useState<BottomPanelTab>('terminal');
  const [isPaletteOpen, setIsPaletteOpen] = useState(false);
  const [symbolPickerMode, setSymbolPickerMode] = useState<'document' | 'workspace' | 'locations' | null>(null);
  const [symbolPickerItems, setSymbolPickerItems] = useState<SymbolPickerItem[]>([]);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isRecentProjectsOpen, setIsRecentProjectsOpen] = useState(false);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);
  const [recentProjectFeedback, setRecentProjectFeedback] = useState<string | null>(
    null,
  );

  useEffect(() => {
    let active = true;
    void getRecentProjects().then((projects) => {
      if (active) setRecentProjects(projects);
    }).catch(() => {
      if (active) setRecentProjects([]);
    });
    return () => { active = false; };
  }, []);

  const [workspace, setWorkspace] = useState<WorkspaceRoot | null>(null);
  const [trustedFolderPaths, setTrustedFolderPaths] = useState<string[]>(loadTrustedFolderPaths);
  const trustedFolderPathsRef = useRef(trustedFolderPaths);
  trustedFolderPathsRef.current = trustedFolderPaths;
  const [workspaceTrustGate, setWorkspaceTrustGate] = useState<PendingWorkspaceTrust | null>(null);
  const activeWorkspaceTrustRef = useRef<PendingWorkspaceTrust | null>(null);
  const [terminalActivities, setTerminalActivities] = useState<TerminalActivity[]>([]);
  const activityRemovalTimersRef = useRef(new Map<string, number>());
  const [agentTurns, setAgentTurns] = useState<AgentTurn[]>([]);
  const agentTurnRemovalTimersRef = useRef(new Map<string, number>());
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const receivedDuringLoad = new Set<string>();
    const workspacePath = workspace?.path ?? null;
    setTerminalActivities([]);
    const accept = (activity: TerminalActivity) => {
      if (disposed) return;
      if (!workspacePath || !(activity.effectiveCwd === workspacePath || activity.effectiveCwd.startsWith(`${workspacePath.replace(/\/$/, '')}/`))) return;
      receivedDuringLoad.add(activity.taskId);
      if (activityRemovalTimersRef.current.has(activity.taskId)) {
        window.clearTimeout(activityRemovalTimersRef.current.get(activity.taskId));
        activityRemovalTimersRef.current.delete(activity.taskId);
      }
      setTerminalActivities((current) => [...current.filter((item) => item.taskId !== activity.taskId), activity]);
      if (activity.status === 'done' || activity.status === 'error') {
        const timer = window.setTimeout(() => {
          activityRemovalTimersRef.current.delete(activity.taskId);
          setTerminalActivities((current) => current.filter((item) => item.taskId !== activity.taskId));
        }, 3000);
        activityRemovalTimersRef.current.set(activity.taskId, timer);
      }
    };
    void getActiveTerminalActivities(workspacePath).then((items) => {
      if (!disposed) {
        for (const item of items) {
          if (!receivedDuringLoad.has(item.taskId)) accept(item);
        }
      }
    }).catch(() => {});
    void onTerminalActivityUpdated(accept).then((off) => { if (disposed) off(); else unlisten = off; });
    return () => {
      disposed = true;
      unlisten?.();
      for (const timer of activityRemovalTimersRef.current.values()) window.clearTimeout(timer);
      activityRemovalTimersRef.current.clear();
    };
  }, [workspace?.path]);
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const receivedDuringLoad = new Set<string>();
    const workspacePath = workspace?.path ?? null;
    setAgentTurns([]);
    const accept = (turn: AgentTurn) => {
      const normalizedWorkspace = workspacePath?.replace(/\/$/, '');
      if (disposed || !normalizedWorkspace || !(turn.effectiveCwd === normalizedWorkspace || turn.effectiveCwd.startsWith(`${normalizedWorkspace}/`))) return;
      receivedDuringLoad.add(turn.turnKey);
      const priorTimer = agentTurnRemovalTimersRef.current.get(turn.turnKey);
      if (priorTimer !== undefined) {
        window.clearTimeout(priorTimer);
        agentTurnRemovalTimersRef.current.delete(turn.turnKey);
      }
      setAgentTurns((current) => [...current.filter((item) => item.turnKey !== turn.turnKey), turn]);
      if (turn.status === 'done' || turn.status === 'error') {
        const timer = window.setTimeout(() => {
          agentTurnRemovalTimersRef.current.delete(turn.turnKey);
          setAgentTurns((current) => current.filter((item) => item.turnKey !== turn.turnKey));
        }, 3000);
        agentTurnRemovalTimersRef.current.set(turn.turnKey, timer);
      }
    };
    if (workspacePath) {
      void getActiveAgentTurns(workspacePath).then((items) => {
        if (!disposed) for (const item of items) if (!receivedDuringLoad.has(item.turnKey)) accept(item);
      }).catch(() => {});
      void onAgentTurnUpdated(accept).then((off) => { if (disposed) off(); else unlisten = off; });
    }
    return () => {
      disposed = true;
      unlisten?.();
      for (const timer of agentTurnRemovalTimersRef.current.values()) window.clearTimeout(timer);
      agentTurnRemovalTimersRef.current.clear();
    };
  }, [workspace?.path]);
  const [folderEditGate, setFolderEditGate] = useState<PendingFolderEdit | null>(null);
  const [folderEditDecision, setFolderEditDecision] = useState<AgentGateDecision>(null);
  const [folderEditScope, setFolderEditScope] = useState<AgentGateScope>('session');
  const [fileTree, setFileTree] = useState<FileNode[]>([]);
  const [runProfileState, setRunProfileState] = useState<{ workspacePath: string | null; store: RunProfileStore }>({ workspacePath: null, store: { profiles: [], activeProfileId: null } });
  const [htmlPreviewRequest, setHtmlPreviewRequest] = useState<{ id: number; path: string; action: 'split' | 'full' | 'refresh' | 'editor' } | null>(null);
  const [openTabs, setOpenTabs] = useState<OpenDocumentTab[]>([]);
  const [pinnedTabPaths, setPinnedTabPaths] = useState<Set<string>>(() => new Set());
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null);
  const [splitOrientation, setSplitOrientation] = useState<'horizontal' | 'vertical' | null>(null);
  const [activePaneId, setActivePaneId] = useState<'primary' | 'secondary'>('primary');
  const [secondaryTabPath, setSecondaryTabPath] = useState<string | null>(null);
  const [conflictsByPath, setConflictsByPath] = useState<
    Record<string, EditorFileConflict>
  >({});
  const [externalDiff, setExternalDiff] = useState<{
    path: string;
    localContent: string;
    diskContent: string | null;
    error: string | null;
  } | null>(null);
  const [cursorPosition, setCursorPosition] = useState({ line: 1, column: 1 });
  const [jumpTarget, setJumpTarget] = useState<EditorJumpTarget | null>(null);
  const [editorActionRequest, setEditorActionRequest] =
    useState<EditorActionRequest | null>(null);
  const [pathMigrations, setPathMigrations] = useState<{
    migrations: Array<{
      fromPath: string;
      toPath: string;
      savedContent?: string;
    }>;
    nonce: number;
  } | null>(null);
  const [sessionRestore, setSessionRestore] = useState<{
    workspacePath: string;
    session: WorkspaceSession;
    nonce: number;
  } | null>(null);

  const [symbolsByPath, setSymbolsByPath] = useState<
    Record<string, DocumentSymbolNode[]>
  >({});
  const [diagnosticsByPath, setDiagnosticsByPath] = useState<
    Record<string, LspDiagnosticItem[]>
  >({});
  const [lspStatusesByPath, setLspStatusesByPath] = useState<
    Record<string, LspStartStatus>
  >({});

  const [gitStatus, setGitStatus] = useState<GitStatusSummary | null>(null);
  const [isGitLoading, setIsGitLoading] = useState(false);
  const [gitError, setGitError] = useState<string | null>(null);

  const [explorerClipboard, setExplorerClipboard] =
    useState<ExplorerClipboard | null>(null);
  const [createRequest, setCreateRequest] = useState<CreateEntryRequest | null>(
    null,
  );
  const [terminalCommandRequest, setTerminalCommandRequest] =
    useState<TerminalCommandRequest | null>(null);
  const terminalRequestSequenceRef = useRef(0);

  const [searchFolderScope, setSearchFolderScope] = useState('');
  const [searchFocusNonce, setSearchFocusNonce] = useState(0);
  const [searchReplaceNonce, setSearchReplaceNonce] = useState(0);
  const [explorerFocusNonce, setExplorerFocusNonce] = useState(0);
  const [skipEditorFocusPath, setSkipEditorFocusPath] = useState<string | null>(null);
  const [terminalFocusNonce, setTerminalFocusNonce] = useState(0);
  const [terminalFocusSessionId, setTerminalFocusSessionId] = useState<string | null>(null);

  const latestContentsRef = useRef(new Map<string, string>());
  const sessionPositionsRef = useRef(new Map<string, WorkspaceSessionTab>());
  const sessionLoadedForWorkspaceRef = useRef<string | null>(null);
  const sessionSaveTimerRef = useRef<number | null>(null);
  const sessionSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const sessionRestoreSequenceRef = useRef(0);
  const workspaceSwitchChainRef = useRef<Promise<void>>(Promise.resolve());
  const workspaceSwitchCountRef = useRef(0);
  const flushSessionRef = useRef<() => Promise<void>>(async () => {});
  const isClosingRef = useRef(false);
  const openTabsRef = useRef(openTabs);
  const pinnedTabPathsRef = useRef(pinnedTabPaths);
  const activeTabPathRef = useRef(activeTabPath);
  const conflictsRef = useRef(new Map<string, EditorFileConflict>());
  const autoSavePausedRef = useRef(new Set<string>());
  const saveAsPendingRef = useRef(new Set<string>());
  const documentEpochsRef = useRef(new Map<string, number>());
  const pathMigrationSequenceRef = useRef(0);
  const selfWritesRef = useRef(
    new Map<string, { expiresAt: number; recursive: boolean }>(),
  );
  const pendingWatcherChangesRef = useRef<WorkspaceFsChange[]>([]);
  const pendingWatcherRescanRef = useRef(false);
  const watcherTimerRef = useRef<number | null>(null);
  const workspacePathRef = useRef<string | null>(workspace?.path ?? null);
  const watcherProcessingRef = useRef<Promise<void>>(Promise.resolve());
  const lspVersionsRef = useRef(new Map<string, number>());
  const autoSaveTimersRef = useRef(new Map<string, number>());
  const saveOperationsRef = useRef(new Map<string, Promise<boolean>>());
  const gitRequestSeqRef = useRef(0);
  const pendingChordRef = useRef<'ctrl-k' | null>(null);
  const chordTimerRef = useRef<number | null>(null);
  const lastDiagnosticIndexRef = useRef(-1);
  const startupRestoreStartedRef = useRef(false);
  const workspaceOperationSequenceRef = useRef(0);
  const manualWorkspaceOpenRequestedRef = useRef(false);
  const folderEditQueueRef = useRef<PendingFolderEdit[]>([]);
  const activeFolderEditRef = useRef<PendingFolderEdit | null>(null);
  const processingFolderEditRef = useRef(false);
  const folderEditCompletedRef = useRef(false);
  const folderEditPermissionsRef = useRef(new Map<string, Set<string>>());
  const processFolderEditQueueRef = useRef<() => void>(() => {});

  openTabsRef.current = openTabs;
  pinnedTabPathsRef.current = pinnedTabPaths;
  activeTabPathRef.current = activeTabPath;
  workspacePathRef.current = workspace?.path ?? null;

  const requestWorkspaceTrust = useCallback((selected: WorkspaceRoot) => {
    const path = normalizeTrustedFolderPath(selected.path);
    if (!path) {
      notify('Folder tidak dapat dipercaya', 'error', 'Path folder tidak valid.');
      return Promise.resolve(false);
    }
    if (trustedFolderPathsRef.current.includes(path)) return Promise.resolve(true);
    if (activeWorkspaceTrustRef.current) return Promise.resolve(false);

    return new Promise<boolean>((resolve) => {
      const request = { name: selected.name, path, resolve };
      activeWorkspaceTrustRef.current = request;
      setWorkspaceTrustGate(request);
    });
  }, [notify]);

  const handleWorkspaceTrustDecision = useCallback((decision: AgentGateDecision) => {
    const request = activeWorkspaceTrustRef.current;
    if (!request) return;
    if (decision !== 'allow') {
      activeWorkspaceTrustRef.current = null;
      setWorkspaceTrustGate(null);
      request.resolve(false);
      notify('Pembukaan folder dibatalkan', 'info', request.name);
      return;
    }

    const nextPaths = [...new Set([...trustedFolderPathsRef.current, request.path])];
    if (!saveTrustedFolderPaths(nextPaths)) {
      activeWorkspaceTrustRef.current = null;
      setWorkspaceTrustGate(null);
      request.resolve(false);
      notify('Folder tidak tersimpan sebagai tepercaya', 'error', 'Penyimpanan lokal tidak tersedia; folder tidak dibuka.');
      return;
    }

    trustedFolderPathsRef.current = nextPaths;
    setTrustedFolderPaths(nextPaths);
    activeWorkspaceTrustRef.current = null;
    setWorkspaceTrustGate(null);
    request.resolve(true);
    notify('Folder dipercaya', 'success', request.name);
  }, [notify]);

  const closeWorkspaceTrustGate = useCallback(() => {
    handleWorkspaceTrustDecision('deny');
  }, [handleWorkspaceTrustDecision]);

  const revokeTrustedFolder = useCallback((path: string) => {
    const normalized = normalizeTrustedFolderPath(path);
    if (!normalized) return;
    const nextPaths = trustedFolderPathsRef.current.filter((entry) => entry !== normalized);
    if (!saveTrustedFolderPaths(nextPaths)) {
      notify('Kepercayaan tidak dicabut', 'error', 'Penyimpanan lokal tidak tersedia.');
      return;
    }
    trustedFolderPathsRef.current = nextPaths;
    setTrustedFolderPaths(nextPaths);
    folderEditPermissionsRef.current.clear();
    notify('Kepercayaan folder dicabut', 'info', normalized);
  }, [notify]);

  const processFolderEditQueue = useCallback(() => {
    if (activeFolderEditRef.current || processingFolderEditRef.current) return;
    const request = folderEditQueueRef.current.shift();
    if (!request) return;
    const grantedFolders = folderEditPermissionsRef.current.get(request.workspacePath);
    const requiresExplicitConfirmation = /hapus|terminal|perintah/i.test(request.title);
    const absoluteTargetFolder = workspaceFolderAbsolutePath(request.workspacePath, request.folderPath);
    const workspaceTrusted = Boolean(absoluteTargetFolder && trustedFolderPathsRef.current.some((trustedPath) =>
      isPathInsideTrustedFolder(absoluteTargetFolder, trustedPath),
    ));
    const sessionAllowed = Boolean(absoluteTargetFolder && grantedFolders && [...grantedFolders].some((folder) =>
      folder === '' || request.folderPath === folder || request.folderPath.startsWith(`${folder}/`),
    ));
    const alreadyAllowed = !requiresExplicitConfirmation && (workspaceTrusted || sessionAllowed);
    if (alreadyAllowed) {
      processingFolderEditRef.current = true;
      void request.run().catch((error: unknown) => {
        notify('Aksi folder gagal', 'error', extractErrorMessage(error, 'Operasi tidak berhasil.'));
      }).finally(() => {
        request.resolve(true);
        processingFolderEditRef.current = false;
        processFolderEditQueueRef.current();
      });
      return;
    }
    activeFolderEditRef.current = request;
    folderEditCompletedRef.current = false;
    setFolderEditGate(request);
    setFolderEditDecision(null);
    setFolderEditScope('session');
  }, [notify]);
  processFolderEditQueueRef.current = processFolderEditQueue;

  const requestFolderEdit = useCallback((
    folderPath: string,
    title: string,
    run: () => Promise<void>,
  ) => {
    const activeWorkspacePath = workspace?.path;
    if (!activeWorkspacePath) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const request: PendingFolderEdit = {
        workspacePath: activeWorkspacePath,
        folderPath,
        title,
        description: `Aksi ini akan mengubah berkas di ${folderPath || workspace?.name || 'folder proyek'}.`,
        run,
        resolve,
      };
      folderEditQueueRef.current.push(request);
      processFolderEditQueueRef.current();
    });
  }, [workspace]);

  useEffect(() => {
    const activeWorkspacePath = workspace?.path ?? null;
    const activeRequest = activeFolderEditRef.current;
    if (activeRequest && activeRequest.workspacePath !== activeWorkspacePath) {
      activeFolderEditRef.current = null;
      activeRequest.resolve(false);
      folderEditCompletedRef.current = false;
      setFolderEditGate(null);
      setFolderEditDecision(null);
    }

    const pendingRequests = folderEditQueueRef.current;
    folderEditQueueRef.current = [];
    for (const request of pendingRequests) {
      if (request.workspacePath === activeWorkspacePath) {
        folderEditQueueRef.current.push(request);
      } else {
        request.resolve(false);
      }
    }
    if (!activeFolderEditRef.current) processFolderEditQueueRef.current();
  }, [workspace?.path]);

  const handleFolderEditDecision = useCallback((decision: AgentGateDecision, scope: AgentGateScope) => {
    const request = activeFolderEditRef.current;
    if (!request) return;
    if (decision === null) {
      if (folderEditDecision === 'allow' && folderEditScope === 'session') {
        const permissions = folderEditPermissionsRef.current.get(request.workspacePath);
        permissions?.delete(request.folderPath);
        if (permissions?.size === 0) folderEditPermissionsRef.current.delete(request.workspacePath);
        notify('Izin folder dicabut', 'info', request.folderPath || workspace?.name || 'Folder proyek');
      }
      setFolderEditDecision(null);
      return;
    }
    if (decision === 'deny') {
      setFolderEditDecision('deny');
      request.resolve(false);
      notify('Aksi folder dibatalkan', 'info', request.title);
      return;
    }
    if (workspacePathRef.current !== request.workspacePath) {
      request.resolve(false);
      setFolderEditDecision('deny');
      notify('Workspace berubah', 'warning', 'Aksi folder tidak dijalankan.');
      return;
    }
    setFolderEditScope(scope);
    setFolderEditDecision('allow');
    if (scope === 'session') {
      const permissions = folderEditPermissionsRef.current.get(request.workspacePath) ?? new Set<string>();
      permissions.add(request.folderPath);
      folderEditPermissionsRef.current.set(request.workspacePath, permissions);
    }
    notify('Izin folder diberikan', 'success', `${request.folderPath || workspace?.name || 'Folder proyek'} · ${scope === 'session' ? 'sesi ini' : 'sekali'}`);
    if (folderEditCompletedRef.current) return;
    folderEditCompletedRef.current = true;
    processingFolderEditRef.current = true;
    void request.run().catch((error: unknown) => {
      notify('Aksi folder gagal', 'error', extractErrorMessage(error, 'Operasi tidak berhasil.'));
    }).finally(() => {
      request.resolve(true);
      processingFolderEditRef.current = false;
      processFolderEditQueueRef.current();
    });
  }, [folderEditDecision, folderEditScope, notify, workspace?.name]);

  const closeFolderEditGate = useCallback(() => {
    const request = activeFolderEditRef.current;
    if (request && folderEditDecision === null) request.resolve(false);
    activeFolderEditRef.current = null;
    folderEditCompletedRef.current = false;
    setFolderEditGate(null);
    setFolderEditDecision(null);
    processFolderEditQueueRef.current();
  }, [folderEditDecision]);

  useEffect(() => {
    setSkipEditorFocusPath(null);
  }, [activeTabPath]);

  const setPathConflict = useCallback(
    (path: string, conflict: EditorFileConflict | null) => {
      if (conflict) conflictsRef.current.set(path, conflict);
      else conflictsRef.current.delete(path);

      setConflictsByPath((previous) => {
        const next = { ...previous };
        if (conflict) next[path] = conflict;
        else delete next[path];
        return next;
      });
    },
    [],
  );

  const showEditorNotice = useCallback((error: unknown, fallback: string) => {
    notify('Operasi editor gagal', 'error', extractErrorMessage(error, fallback));
  }, [notify]);

  const persistSessionSnapshot = useCallback((workspacePath: string) => {
    if (
      sessionLoadedForWorkspaceRef.current !== workspacePath ||
      workspacePathRef.current !== workspacePath
    ) {
      return Promise.resolve();
    }
    const tabs = openTabsRef.current.map((tab) => {
      const position = sessionPositionsRef.current.get(tab.path);
      return {
        path: tab.path,
        line: safeSessionPosition(position?.line ?? 1, 1, 1_000_000),
        column: safeSessionPosition(position?.column ?? 1, 1, 100_000),
        scrollTop: safeSessionPosition(position?.scrollTop ?? 0, 0, 10_000_000),
      };
    });
    const session: WorkspaceSession = {
      tabs,
      activeTabPath: activeTabPathRef.current,
    };
    const operation = sessionSaveChainRef.current
      .catch(() => {})
      .then(() => saveWorkspaceSession(session));
    sessionSaveChainRef.current = operation;
    return operation;
  }, []);

  const clearSessionSaveTimer = useCallback(() => {
    if (sessionSaveTimerRef.current !== null) {
      window.clearTimeout(sessionSaveTimerRef.current);
      sessionSaveTimerRef.current = null;
    }
  }, []);

  const flushCurrentWorkspaceSession = useCallback(async () => {
    const workspacePath = workspacePathRef.current;
    clearSessionSaveTimer();
    if (!workspacePath || sessionLoadedForWorkspaceRef.current !== workspacePath) {
      return;
    }
    await persistSessionSnapshot(workspacePath);
  }, [clearSessionSaveTimer, persistSessionSnapshot]);
  flushSessionRef.current = async () => {
    await workspaceSwitchChainRef.current.catch(() => {});
    await flushCurrentWorkspaceSession();
  };

  const scheduleWorkspaceSessionSave = useCallback((workspacePath: string) => {
    if (
      sessionLoadedForWorkspaceRef.current !== workspacePath ||
      workspacePathRef.current !== workspacePath ||
      workspaceSwitchCountRef.current > 0
    ) {
      return;
    }
    if (sessionSaveTimerRef.current !== null) {
      window.clearTimeout(sessionSaveTimerRef.current);
    }
    sessionSaveTimerRef.current = window.setTimeout(() => {
      sessionSaveTimerRef.current = null;
      if (workspaceSwitchCountRef.current > 0) return;
      void persistSessionSnapshot(workspacePath).catch((error: unknown) => {
        showEditorNotice(error, 'Gagal menyimpan sesi workspace.');
      });
    }, 350);
  }, [persistSessionSnapshot, showEditorNotice]);

  const handleSessionPositionsChange = useCallback(
    (positions: WorkspaceSessionTab[]) => {
      sessionPositionsRef.current = new Map(
        positions.map((position) => [
          position.path,
          {
            path: position.path,
            line: safeSessionPosition(position.line, 1, 1_000_000),
            column: safeSessionPosition(position.column, 1, 100_000),
            scrollTop: safeSessionPosition(position.scrollTop, 0, 10_000_000),
          },
        ]),
      );
      const workspacePath = workspacePathRef.current;
      if (workspacePath) scheduleWorkspaceSessionSave(workspacePath);
    },
    [scheduleWorkspaceSessionSave],
  );

  useEffect(() => {
    const workspacePath = workspace?.path;
    if (workspacePath) scheduleWorkspaceSessionSave(workspacePath);
  }, [activeTabPath, openTabs, scheduleWorkspaceSessionSave, workspace?.path]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    let resolveListenerReady: (() => void) | null = null;
    const listenerReady = new Promise<void>((resolve) => {
      resolveListenerReady = resolve;
    });

    void onWindowCloseRequested((event) => {
      event.preventDefault();
      if (cancelled || isClosingRef.current) return;
      isClosingRef.current = true;

      void (async () => {
        let timeoutId: number | null = null;
        try {
          await Promise.race([
            flushSessionRef.current(),
            new Promise<void>((resolve) => {
              timeoutId = window.setTimeout(resolve, 1500);
            }),
          ]);
        } catch {
          // Tutup tetap dilanjutkan bila sesi tidak bisa disimpan.
        } finally {
          if (timeoutId !== null) window.clearTimeout(timeoutId);
          await listenerReady;
          const stopListening = unlisten;
          unlisten = null;
          try {
            stopListening?.();
          } catch {
            // Tutup tetap dilanjutkan bila listener sudah dilepas.
          }
          if (!cancelled) {
            try {
              await closeWindow();
            } catch {
              // Jendela mungkin sudah ditutup oleh sistem.
            }
          }
        }
      })();
    }).then((stopListening) => {
      if (cancelled) {
        stopListening();
      } else {
        unlisten = stopListening;
      }
      resolveListenerReady?.();
      resolveListenerReady = null;
    }).catch(() => {});

    return () => {
      cancelled = true;
      const stopListening = unlisten;
      unlisten = null;
      stopListening?.();
    };
  }, []);

  const bumpDocumentEpoch = useCallback((path: string) => {
    const nextEpoch = (documentEpochsRef.current.get(path) ?? 0) + 1;
    documentEpochsRef.current.set(path, nextEpoch);
    return nextEpoch;
  }, []);

  const clearSelfWrite = useCallback((path: string) => {
    selfWritesRef.current.delete(path);
  }, []);

  const markSelfWrite = useCallback((path: string, recursive = false) => {
    const now = Date.now();
    for (const [writtenPath, suppression] of selfWritesRef.current) {
      if (suppression.expiresAt <= now) selfWritesRef.current.delete(writtenPath);
    }
    selfWritesRef.current.set(path, {
      expiresAt: now + SELF_WRITE_SUPPRESSION_MS,
      recursive,
    });
  }, []);

  const isSelfWritePath = useCallback((path: string): boolean => {
    const now = Date.now();
    for (const [writtenPath, suppression] of selfWritesRef.current) {
      if (suppression.expiresAt <= now) {
        selfWritesRef.current.delete(writtenPath);
        continue;
      }
      if (
        path === writtenPath ||
        (suppression.recursive && path.startsWith(`${writtenPath}/`))
      ) {
        return true;
      }
    }
    return false;
  }, []);

  const clearPendingChord = useCallback(() => {
    pendingChordRef.current = null;
    if (chordTimerRef.current !== null) {
      window.clearTimeout(chordTimerRef.current);
      chordTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', themePreference);
  }, [themePreference]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SAVE_MODE_STORAGE_KEY, saveMode);
    } catch {
      // Abaikan jika penyimpanan lokal dibatasi
    }
  }, [saveMode]);

  useEffect(() => {
    let isMounted = true;
    void getRuntimeEnvironment().then((env) => {
      if (isMounted) setRuntimeEnv(env);
    });
    void isWindowMaximized().then((maximized) => {
      if (isMounted) setIsMaximized(maximized);
    });
    void getSettings().then((savedSettings) => {
      if (isMounted) {
        setSettings(savedSettings);
        setStartupRestoreEnabled(savedSettings.workspace.restoreLastProject);
      }
    }).catch(() => {
      if (isMounted) {
        setSettings(DEFAULT_APP_SETTINGS);
        setStartupRestoreEnabled(false);
      }
    });
    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let isCancelled = false;

    void onWindowResized(() => {
      void isWindowMaximized().then((maximized) => {
        if (!isCancelled) setIsMaximized(maximized);
      });
    }).then((fn) => {
      if (isCancelled) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      isCancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let isCancelled = false;

    void onLspDiagnostics((payload) => {
      if (isCancelled) return;
      if (
        !openTabsRef.current.some((tab) => tab.path === payload.filePath) &&
        !latestContentsRef.current.has(payload.filePath)
      ) {
        return;
      }
      setDiagnosticsByPath((prev) => ({
        ...prev,
        [payload.filePath]: payload.diagnostics,
      }));
    }).then((fn) => {
      if (isCancelled) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      isCancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  useEffect(() => {
    return () => {
      for (const timerId of autoSaveTimersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      autoSaveTimersRef.current.clear();
      if (watcherTimerRef.current !== null) {
        window.clearTimeout(watcherTimerRef.current);
        watcherTimerRef.current = null;
      }
      clearPendingChord();
    };
  }, [clearPendingChord]);

  useEffect(() => {
    const handleWindowBlur = () => {
      clearPendingChord();
    };
    window.addEventListener('blur', handleWindowBlur);
    return () => window.removeEventListener('blur', handleWindowBlur);
  }, [clearPendingChord]);

  const refreshGitStatus = useCallback(async () => {
    if (!workspace) {
      gitRequestSeqRef.current += 1;
      setGitStatus(null);
      setGitError(null);
      setIsGitLoading(false);
      return;
    }

    const seq = gitRequestSeqRef.current + 1;
    gitRequestSeqRef.current = seq;
    setIsGitLoading(true);

    try {
      const next = await getGitStatus();
      if (gitRequestSeqRef.current !== seq) return;
      setGitStatus(next);
      setGitError(null);
    } catch (err) {
      if (gitRequestSeqRef.current !== seq) return;
      setGitError(extractErrorMessage(err, 'Gagal memuat status Git.'));
    } finally {
      if (gitRequestSeqRef.current === seq) {
        setIsGitLoading(false);
      }
    }
  }, [workspace]);

  useEffect(() => {
    if (!workspace) {
      gitRequestSeqRef.current += 1;
      setGitStatus(null);
      setGitError(null);
      setIsGitLoading(false);
      return;
    }

    void refreshGitStatus();

    return () => {
      gitRequestSeqRef.current += 1;
    };
  }, [workspace, refreshGitStatus]);

  const clearAutoSaveTimer = useCallback((path: string) => {
    const existingTimer = autoSaveTimersRef.current.get(path);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      autoSaveTimersRef.current.delete(path);
    }
  }, []);

  const initializeDocumentIntelligence = useCallback(
    async (path: string, content: string) => {
      const documentEpoch = bumpDocumentEpoch(path);
      latestContentsRef.current.set(path, content);
      lspVersionsRef.current.set(path, 1);

      try {
        const symbols = await parseDocumentOutline(path, content);
        if (documentEpochsRef.current.get(path) !== documentEpoch) return;
        setSymbolsByPath((prev) => ({ ...prev, [path]: symbols }));
      } catch {
        if (documentEpochsRef.current.get(path) === documentEpoch) {
          setSymbolsByPath((prev) => ({ ...prev, [path]: [] }));
        }
      }

      if (documentEpochsRef.current.get(path) !== documentEpoch) return;

      try {
        const status = await lspDidOpen(path, content);
        if (documentEpochsRef.current.get(path) !== documentEpoch) return;
        setLspStatusesByPath((previous) => ({ ...previous, [path]: status }));
      } catch {
        if (documentEpochsRef.current.get(path) === documentEpoch) {
          setLspStatusesByPath((previous) => ({
            ...previous,
            [path]: {
              available: false,
              serverName: 'unknown',
              capabilities: {
                diagnostics: false,
                completion: false,
                hover: false,
                definition: false,
              },
              message: 'Gagal menghubungkan ke server bahasa.',
            },
          }));
        }
      }
    },
    [bumpDocumentEpoch],
  );

  const teardownDocumentIntelligence = useCallback(
    (path: string) => {
      bumpDocumentEpoch(path);
      clearAutoSaveTimer(path);
      autoSavePausedRef.current.delete(path);
      setPathConflict(path, null);
      latestContentsRef.current.delete(path);
      lspVersionsRef.current.delete(path);
      setSymbolsByPath((prev) => {
        const next = { ...prev };
        delete next[path];
        return next;
      });
      setDiagnosticsByPath((prev) => {
        const next = { ...prev };
        delete next[path];
        return next;
      });
      setLspStatusesByPath((previous) => {
        const next = { ...previous };
        delete next[path];
        return next;
      });
      void closeDocumentOutline(path);
      void lspDidClose(path);
    },
    [bumpDocumentEpoch, clearAutoSaveTimer, setPathConflict],
  );

  const addTabWithinLimit = useCallback(
    (tab: OpenDocumentTab) => {
      let nextTabs = openTabsRef.current.filter((item) => item.path !== tab.path);
      while (nextTabs.length >= MAX_OPEN_TABS) {
        const evicted = nextTabs.find(
          (item) => !pinnedTabPathsRef.current.has(item.path) && !item.isDirty,
        );
        if (!evicted) {
          showEditorNotice(
            { message: 'Batas 8 tab tercapai. Semua tab yang tersisa dipin atau memiliki perubahan belum disimpan.' },
            'Simpan atau tutup tab sebelum membuka berkas lain.',
          );
          return false;
        }
        teardownDocumentIntelligence(evicted.path);
        nextTabs = nextTabs.filter((item) => item.path !== evicted.path);
        if (secondaryTabPath === evicted.path) {
          setSecondaryTabPath(null);
          setActivePaneId('primary');
        }
      }
      nextTabs.push(tab);
      openTabsRef.current = nextTabs;
      setOpenTabs(nextTabs);
      return true;
    },
    [secondaryTabPath, setActivePaneId, setSecondaryTabPath, showEditorNotice, teardownDocumentIntelligence],
  );

  const pauseAutoSaveForConflict = useCallback(
    (path: string, conflict: EditorFileConflict, markDirty: boolean) => {
      clearAutoSaveTimer(path);
      autoSavePausedRef.current.add(path);
      setPathConflict(path, conflict);
      if (markDirty) {
        setOpenTabs((previous) =>
          previous.map((tab) =>
            tab.path === path && !tab.isDirty ? { ...tab, isDirty: true } : tab,
          ),
        );
      }
    },
    [clearAutoSaveTimer, setPathConflict],
  );

  const refreshWorkspaceTree = useCallback(async () => {
    if (!workspace) return;
    const tree = await listDirectoryTree(workspace.path);
    setFileTree(tree);
  }, [workspace]);

  const handleOpenFile = useCallback(
    async (filePath: string) => {
      const existing = openTabsRef.current.find((tab) => tab.path === filePath);
      if (existing) {
        setActiveTabPath(filePath);
        return;
      }
      try {
        if (isBinaryImagePath(filePath)) {
          const imagePreview = await readImageFile(filePath);
          const name = filePath.split(/[\\/]/).pop() ?? filePath;
          if (!addTabWithinLimit({
            path: filePath,
            name,
            language: 'Image',
            content: '',
            isDirty: false,
            imagePreview,
          })) return;
          setActiveTabPath(filePath);
          setCursorPosition({ line: 1, column: 1 });
          return;
        }
        const doc = await readFileContent(filePath);
        if (openTabsRef.current.some((tab) => tab.path === doc.path)) {
          setActiveTabPath(doc.path);
          return;
        }
        if (!addTabWithinLimit({
          path: doc.path,
          name: doc.name,
          language: doc.language,
          content: doc.content,
          isDirty: false,
        })) return;
        setActiveTabPath(doc.path);
        setCursorPosition({ line: 1, column: 1 });
        void initializeDocumentIntelligence(doc.path, doc.content);
      } catch (error) {
        showEditorNotice(error, 'Gagal membuka berkas.');
      }
    },
    [addTabWithinLimit, initializeDocumentIntelligence, showEditorNotice],
  );

  const handleWorkspaceOpened = useCallback(async (
    selected: WorkspaceRoot,
    sequence: number,
  ) => {
    if (sequence !== workspaceOperationSequenceRef.current) return;

    clearSessionSaveTimer();
    sessionLoadedForWorkspaceRef.current = null;
    sessionPositionsRef.current.clear();
    setSessionRestore(null);

    for (const timerId of autoSaveTimersRef.current.values()) {
      window.clearTimeout(timerId);
    }
    autoSaveTimersRef.current.clear();
    latestContentsRef.current.clear();
    lspVersionsRef.current.clear();
    documentEpochsRef.current.clear();
    autoSavePausedRef.current.clear();
    saveAsPendingRef.current.clear();
    conflictsRef.current.clear();
    selfWritesRef.current.clear();
    pendingWatcherChangesRef.current = [];
    pendingWatcherRescanRef.current = false;
    if (watcherTimerRef.current !== null) {
      window.clearTimeout(watcherTimerRef.current);
      watcherTimerRef.current = null;
    }
    gitRequestSeqRef.current += 1;
    lastDiagnosticIndexRef.current = -1;

    setWorkspace(selected);
    setOpenTabs([]);
    pinnedTabPathsRef.current = new Set();
    setPinnedTabPaths(new Set());
    setActiveTabPath(null);
    setConflictsByPath({});
    setSymbolsByPath({});
    setDiagnosticsByPath({});
    setLspStatusesByPath({});
    setGitStatus(null);
    setGitError(null);
    setIsGitLoading(false);
    setExplorerClipboard(null);
    setSearchFolderScope('');

    void recordActiveWorkspace()
      .then(() => {
        if (sequence === workspaceOperationSequenceRef.current) {
          setRecentProjectFeedback(null);
        }
      })
      .catch((error: unknown) => {
        if (sequence === workspaceOperationSequenceRef.current) {
          setRecentProjectFeedback(
            `Workspace terbuka, tetapi riwayat gagal disimpan: ${extractErrorMessage(
              error,
              'gagal menulis file riwayat.',
            )}`,
          );
        }
      });

    const tree = await listDirectoryTree(selected.path);
    if (sequence !== workspaceOperationSequenceRef.current) return;
    setFileTree(tree);

    let savedSession: WorkspaceSession | null = null;
    try {
      savedSession = await loadWorkspaceSession();
    } catch {
      // File yang rusak atau tidak tersedia menggunakan pembukaan awal biasa.
    }
    if (sequence !== workspaceOperationSequenceRef.current) return;

    const restorePositions = new Map<string, WorkspaceSessionTab>();
    const restoredTabs: OpenDocumentTab[] = [];
    if (savedSession && Array.isArray(savedSession.tabs)) {
      for (const savedPosition of savedSession.tabs.slice(0, MAX_OPEN_TABS)) {
        if (
          typeof savedPosition.path !== 'string' ||
          !Number.isFinite(savedPosition.line) ||
          !Number.isFinite(savedPosition.column) ||
          !Number.isFinite(savedPosition.scrollTop)
        ) {
          continue;
        }
        try {
          if (isBinaryImagePath(savedPosition.path)) {
            const imagePreview = await readImageFile(savedPosition.path);
            if (sequence !== workspaceOperationSequenceRef.current) return;
            const name = savedPosition.path.split(/[\\/]/).pop() ?? savedPosition.path;
            restoredTabs.push({
              path: savedPosition.path,
              name,
              language: 'Image',
              content: '',
              isDirty: false,
              imagePreview,
            });
            restorePositions.set(savedPosition.path, {
              path: savedPosition.path,
              line: 1,
              column: 1,
              scrollTop: 0,
            });
            continue;
          }
          const doc = await readFileContent(savedPosition.path);
          if (sequence !== workspaceOperationSequenceRef.current) return;
          const position: WorkspaceSessionTab = {
            path: doc.path,
            line: safeSessionPosition(savedPosition.line, 1, 1_000_000),
            column: safeSessionPosition(savedPosition.column, 1, 100_000),
            scrollTop: safeSessionPosition(savedPosition.scrollTop, 0, 10_000_000),
          };
          restorePositions.set(doc.path, position);
          restoredTabs.push({
            path: doc.path,
            name: doc.name,
            language: doc.language,
            content: doc.content,
            isDirty: false,
          });
          latestContentsRef.current.set(doc.path, doc.content);
          void initializeDocumentIntelligence(doc.path, doc.content);
        } catch {
          // Perubahan file setelah validasi backend membatalkan tab itu saja.
        }
      }
    }

    const useSavedEmptySession = savedSession !== null && savedSession.tabs.length === 0;
    const hasRestorableTabs = restoredTabs.length > 0;
    let finalTabs = restoredTabs;
    if (!hasRestorableTabs && !useSavedEmptySession) {
      const readmeNode = tree.find(
        (node) => node.kind === 'file' && node.name.toLowerCase() === 'readme.md',
      );
      const initialFile = readmeNode ? readmeNode.path : findFirstFilePath(tree);
      if (initialFile) {
        try {
          const doc = await readFileContent(initialFile);
          if (sequence !== workspaceOperationSequenceRef.current) return;
          finalTabs = [{
            path: doc.path,
            name: doc.name,
            language: doc.language,
            content: doc.content,
            isDirty: false,
          }];
          latestContentsRef.current.set(doc.path, doc.content);
          void initializeDocumentIntelligence(doc.path, doc.content);
        } catch (error) {
          if (savedSession === null) {
            showEditorNotice(error, 'Gagal membuka berkas awal workspace.');
          }
          finalTabs = [];
        }
      }
    }
    if (sequence !== workspaceOperationSequenceRef.current) return;

    let restoredActivePath: string | null = null;
    if (hasRestorableTabs && savedSession) {
      restoredActivePath =
        savedSession.activeTabPath &&
        restoredTabs.some((tab) => tab.path === savedSession?.activeTabPath)
          ? savedSession.activeTabPath
          : restoredTabs[0]?.path ?? null;
      const restoredSession: WorkspaceSession = {
        tabs: restoredTabs.map((tab) =>
          restorePositions.get(tab.path) ?? {
            path: tab.path,
            line: 1,
            column: 1,
            scrollTop: 0,
          },
        ),
        activeTabPath: restoredActivePath,
      };
      sessionRestoreSequenceRef.current += 1;
      setSessionRestore({
        workspacePath: selected.path,
        session: restoredSession,
        nonce: sessionRestoreSequenceRef.current,
      });
      sessionPositionsRef.current = restorePositions;
    } else {
      sessionPositionsRef.current = new Map(
        finalTabs.map((tab) => [tab.path, {
          path: tab.path,
          line: 1,
          column: 1,
          scrollTop: 0,
        }]),
      );
      if (finalTabs.length > 0) restoredActivePath = finalTabs[0].path;
    }

    sessionLoadedForWorkspaceRef.current = selected.path;
    setOpenTabs(finalTabs);
    setActiveTabPath(restoredActivePath);
    openTabsRef.current = finalTabs;
    activeTabPathRef.current = restoredActivePath;
    scheduleWorkspaceSessionSave(selected.path);
    const activePosition = restoredActivePath
      ? sessionPositionsRef.current.get(restoredActivePath)
      : undefined;
    setCursorPosition({
      line: safeSessionPosition(activePosition?.line ?? 1, 1, 1_000_000),
      column: safeSessionPosition(activePosition?.column ?? 1, 1, 100_000),
    });
  }, [
    clearSessionSaveTimer,
    initializeDocumentIntelligence,
    scheduleWorkspaceSessionSave,
    showEditorNotice,
  ]);

  const openWorkspaceAfterTrust = useCallback(async (selected: WorkspaceRoot, sequence: number) => {
    const trusted = await requestWorkspaceTrust(selected);
    if (!trusted || sequence !== workspaceOperationSequenceRef.current) return false;
    await handleWorkspaceOpened(selected, sequence);
    return true;
  }, [handleWorkspaceOpened, requestWorkspaceTrust]);

  const runWorkspaceSwitch = useCallback(async (operation: () => Promise<void>) => {
    workspaceSwitchCountRef.current += 1;
    const previous = workspaceSwitchChainRef.current;
    let release: () => void = () => {};
    workspaceSwitchChainRef.current = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous.catch(() => {});
    try {
      await operation();
    } finally {
      workspaceSwitchCountRef.current = Math.max(
        0,
        workspaceSwitchCountRef.current - 1,
      );
      release();
      if (
        workspaceSwitchCountRef.current === 0 &&
        workspacePathRef.current &&
        sessionLoadedForWorkspaceRef.current === workspacePathRef.current
      ) {
        scheduleWorkspaceSessionSave(workspacePathRef.current);
      }
    }
  }, [scheduleWorkspaceSessionSave]);

  const handleOpenWorkspace = useCallback(async () => {
    manualWorkspaceOpenRequestedRef.current = true;
    await runWorkspaceSwitch(async () => {
      const sequence = workspaceOperationSequenceRef.current + 1;
      workspaceOperationSequenceRef.current = sequence;
      try {
        await flushCurrentWorkspaceSession();
      } catch (error) {
        showEditorNotice(error, 'Gagal menyimpan sesi sebelum pindah proyek.');
      }
      if (sequence !== workspaceOperationSequenceRef.current) return;
      const selected = await openWorkspaceFolder();
      if (!selected || sequence !== workspaceOperationSequenceRef.current) return;
      await openWorkspaceAfterTrust(selected, sequence);
    });
  }, [
    flushCurrentWorkspaceSession,
    openWorkspaceAfterTrust,
    runWorkspaceSwitch,
    showEditorNotice,
  ]);

  const handleOpenRecentProject = useCallback(
    async (projectPath: string) => {
      manualWorkspaceOpenRequestedRef.current = true;
      await runWorkspaceSwitch(async () => {
        const sequence = workspaceOperationSequenceRef.current + 1;
        workspaceOperationSequenceRef.current = sequence;
        try {
          await flushCurrentWorkspaceSession();
        } catch (error) {
          showEditorNotice(error, 'Gagal menyimpan sesi sebelum pindah proyek.');
        }
        if (sequence !== workspaceOperationSequenceRef.current) return;
        const selected = await openRecentProject(projectPath);
        await openWorkspaceAfterTrust(selected, sequence);
      });
    },
    [
      flushCurrentWorkspaceSession,
      openWorkspaceAfterTrust,
      runWorkspaceSwitch,
      showEditorNotice,
    ],
  );

  useEffect(() => {
    if (startupRestoreEnabled !== true || startupRestoreStartedRef.current) return;
    startupRestoreStartedRef.current = true;
    if (manualWorkspaceOpenRequestedRef.current) return;

    void runWorkspaceSwitch(async () => {
      if (manualWorkspaceOpenRequestedRef.current) return;
      const sequence = workspaceOperationSequenceRef.current + 1;
      workspaceOperationSequenceRef.current = sequence;
      try {
        const recentProjects = await getRecentProjects();
        if (manualWorkspaceOpenRequestedRef.current) return;

        for (const project of recentProjects) {
          if (manualWorkspaceOpenRequestedRef.current) return;
          try {
            const selected = await openRecentProject(project.path);
            // Once Rust changes the active root, finish synchronizing the UI before
            // a queued manual workspace switch can start.
            await openWorkspaceAfterTrust(selected, sequence);
            return;
          } catch (error: unknown) {
            const code =
              typeof error === 'object' &&
              error !== null &&
              'code' in error &&
              typeof error.code === 'string'
                ? error.code
                : null;
            if (code === 'INVALID_PATH' || code === 'RECENT_PROJECT_NOT_FOUND') {
              continue;
            }
            setRecentProjectFeedback(
              extractErrorMessage(error, 'Pemulihan proyek terakhir gagal.'),
            );
            return;
          }
        }
      } catch (error: unknown) {
        if (sequence === workspaceOperationSequenceRef.current) {
          setRecentProjectFeedback(
            extractErrorMessage(error, 'Pemulihan proyek terakhir gagal.'),
          );
        }
      }
    });
  }, [openWorkspaceAfterTrust, runWorkspaceSwitch, startupRestoreEnabled]);

  const handleSelectActivityModule = useCallback(
    (module: ActivityModule) => {
      if (isSideBarOpen && activeModule === module) {
        setIsSideBarOpen(false);
        return;
      }
      setActiveModule(module);
      setIsSideBarOpen(true);
      if (module === 'explorer') {
        setExplorerFocusNonce((prev) => prev + 1);
      } else if (module === 'search') {
        setSearchFocusNonce((prev) => prev + 1);
      } else if (module === 'git') {
        void refreshGitStatus();
      }
    },
    [activeModule, isSideBarOpen, refreshGitStatus],
  );

  const handleFocusExplorer = useCallback(() => {
    setActiveModule('explorer');
    setIsSideBarOpen(true);
    setExplorerFocusNonce((prev) => prev + 1);
  }, []);

  const handleOpenSearchReplace = useCallback(() => {
    setActiveModule('search');
    setIsSideBarOpen(true);
    setSearchReplaceNonce((prev) => prev + 1);
  }, []);

  const handleToggleTerminal = useCallback(() => {
    if (!isBottomPanelOpen || bottomPanelTab !== 'terminal') {
      setIsBottomPanelOpen(true);
      setBottomPanelTab('terminal');
      setTerminalFocusNonce((prev) => prev + 1);
      return;
    }
    setIsBottomPanelOpen(false);
  }, [bottomPanelTab, isBottomPanelOpen]);

  const handleToggleProblems = useCallback(() => {
    if (!isBottomPanelOpen || bottomPanelTab !== 'problems') {
      setIsBottomPanelOpen(true);
      setBottomPanelTab('problems');
      return;
    }
    setIsBottomPanelOpen(false);
  }, [bottomPanelTab, isBottomPanelOpen]);

  const handleFindInFolder = useCallback((relativeDirPath: string) => {
    setSearchFolderScope(relativeDirPath);
    setActiveModule('search');
    setIsSideBarOpen(true);
    setSearchFocusNonce((prev) => prev + 1);
  }, []);

  const handleOpenContainingFolder = useCallback((targetPath?: string) => {
    void openContainingFolder(targetPath);
  }, []);

  const handleCopyActiveFilePath = useCallback(
    (full: boolean) => {
      if (!activeTabPath) return;
      const value =
        full && workspace ? `${workspace.path}/${activeTabPath}` : activeTabPath;
      void copyTextToClipboard(value);
    },
    [activeTabPath, workspace],
  );

  const handleTriggerCreate = useCallback(
    (kind: 'file' | 'directory') => {
      if (!workspace) return;
      setActiveModule('explorer');
      setIsSideBarOpen(true);
      setCreateRequest({ id: Date.now(), kind });
    },
    [workspace],
  );

  const handleTriggerEditorAction = useCallback(
    (type: EditorActionRequest['type']) => {
      if (!activeTabPath) return;
      setEditorActionRequest({ id: Date.now() + Math.random(), type });
    },
    [activeTabPath],
  );

  const handleCreateFile = useCallback(
    async (relativePath: string) => {
      await requestFolderEdit(parentFolderPath(relativePath), 'Buat berkas', async () => {
        const doc = await createFile(relativePath);
        markSelfWrite(doc.path);
        autoSavePausedRef.current.delete(doc.path);
        setPathConflict(doc.path, null);
        await refreshWorkspaceTree();
        void refreshGitStatus();
        const added = addTabWithinLimit({
          path: doc.path,
          name: doc.name,
          language: doc.language,
          content: doc.content,
          isDirty: false,
        });
        if (!added) return;
        setActiveTabPath(doc.path);
        setCursorPosition({ line: 1, column: 1 });
        void initializeDocumentIntelligence(doc.path, doc.content);
      });
    },
    [
      addTabWithinLimit,
      initializeDocumentIntelligence,
      markSelfWrite,
      requestFolderEdit,
      refreshGitStatus,
      refreshWorkspaceTree,
      setPathConflict,
    ],
  );

  const handleCreateDirectory = useCallback(
    async (relativePath: string) => {
      await requestFolderEdit(parentFolderPath(relativePath), 'Buat folder', async () => {
        await createDirectory(relativePath);
        markSelfWrite(relativePath, true);
        await refreshWorkspaceTree();
        void refreshGitStatus();
      });
    },
    [markSelfWrite, refreshGitStatus, refreshWorkspaceTree, requestFolderEdit],
  );

  const handleRenameEntry = useCallback(
    async (oldPath: string, newPath: string): Promise<string> => {
      let normalizedNewPath = newPath;
      const allowed = await requestFolderEdit(parentFolderPath(oldPath), 'Ubah nama berkas/folder', async () => {
        markSelfWrite(oldPath, true);
        markSelfWrite(newPath, true);
        normalizedNewPath = await renameEntry(oldPath, newPath);
        markSelfWrite(normalizedNewPath, true);
        await refreshWorkspaceTree();
        void refreshGitStatus();

        const newName = normalizedNewPath.split('/').pop() ?? normalizedNewPath;
        const tabsBeforeRename = openTabsRef.current;
        const affectedTabs = tabsBeforeRename.filter(
          (tab) => tab.path === oldPath || tab.path.startsWith(`${oldPath}/`),
        );
        const nextPinnedPaths = new Set(pinnedTabPathsRef.current);
        let pinnedPathsChanged = false;
        for (const tab of affectedTabs) {
          if (!nextPinnedPaths.has(tab.path)) continue;
          nextPinnedPaths.delete(tab.path);
          pinnedPathsChanged = true;
          nextPinnedPaths.add(
            tab.path === oldPath
              ? normalizedNewPath
              : `${normalizedNewPath}${tab.path.slice(oldPath.length)}`,
          );
        }
        if (pinnedPathsChanged) {
          pinnedTabPathsRef.current = nextPinnedPaths;
          setPinnedTabPaths(nextPinnedPaths);
        }
      const latestByPath = new Map(
        affectedTabs.map((tab) => [
          tab.path,
          latestContentsRef.current.get(tab.path) ?? tab.content,
        ]),
      );

      for (const tab of affectedTabs) {
        const latestText = latestByPath.get(tab.path) ?? tab.content;
        const nextPath =
          tab.path === oldPath
            ? normalizedNewPath
            : `${normalizedNewPath}${tab.path.slice(oldPath.length)}`;
        teardownDocumentIntelligence(tab.path);
        latestContentsRef.current.delete(tab.path);
        latestContentsRef.current.set(nextPath, latestText);
        void initializeDocumentIntelligence(nextPath, latestText);
      }

      if (affectedTabs.length > 0) {
        pathMigrationSequenceRef.current += 1;
        setPathMigrations({
          migrations: affectedTabs.map((tab) => ({
            fromPath: tab.path,
            toPath: tab.path === oldPath
              ? normalizedNewPath
              : `${normalizedNewPath}${tab.path.slice(oldPath.length)}`,
          })),
          nonce: pathMigrationSequenceRef.current,
        });

        const nextPositions = new Map(sessionPositionsRef.current);
        for (const tab of affectedTabs) {
          const nextPath = tab.path === oldPath
            ? normalizedNewPath
            : `${normalizedNewPath}${tab.path.slice(oldPath.length)}`;
          const position = nextPositions.get(tab.path);
          nextPositions.delete(tab.path);
          if (position) nextPositions.set(nextPath, { ...position, path: nextPath });
        }
        sessionPositionsRef.current = nextPositions;

        const activePath = activeTabPathRef.current;
        if (activePath === oldPath) activeTabPathRef.current = normalizedNewPath;
        else if (activePath?.startsWith(`${oldPath}/`)) {
          activeTabPathRef.current = `${normalizedNewPath}${activePath.slice(oldPath.length)}`;
        }
      }

      const renamedTabs = tabsBeforeRename.map((tab) => {
          if (tab.path === oldPath) {
            return {
              ...tab,
              path: normalizedNewPath,
              name: newName,
              content: latestByPath.get(tab.path) ?? tab.content,
            };
          }
          if (tab.path.startsWith(`${oldPath}/`)) {
            const suffix = tab.path.slice(oldPath.length);
            return {
              ...tab,
              path: `${normalizedNewPath}${suffix}`,
              content: latestByPath.get(tab.path) ?? tab.content,
            };
          }
          return tab;
        });
      openTabsRef.current = renamedTabs;
      setOpenTabs(renamedTabs);

      const activePath = activeTabPathRef.current;
      const nextActivePath = activePath === oldPath
        ? normalizedNewPath
        : activePath?.startsWith(`${oldPath}/`)
          ? `${normalizedNewPath}${activePath.slice(oldPath.length)}`
          : activePath;
      activeTabPathRef.current = nextActivePath;
      setActiveTabPath(nextActivePath);
      if (affectedTabs.length > 0 && workspacePathRef.current) {
        scheduleWorkspaceSessionSave(workspacePathRef.current);
      }
      });
      return allowed ? normalizedNewPath : oldPath;
    },
    [
      initializeDocumentIntelligence,
      refreshGitStatus,
      refreshWorkspaceTree,
      teardownDocumentIntelligence,
      markSelfWrite,
      scheduleWorkspaceSessionSave,
      requestFolderEdit,
      workspace,
      setPathMigrations,
    ],
  );

  const handleDeleteEntry = useCallback(
    async (targetPath: string) => {
      await requestFolderEdit(parentFolderPath(targetPath), 'Hapus berkas/folder', async () => {
        try {
          markSelfWrite(targetPath, true);
          await deleteEntry(targetPath);
          await refreshWorkspaceTree();
          void refreshGitStatus();

          for (const tab of openTabsRef.current) {
            if (isPathOrDescendant(tab.path, targetPath)) {
              pauseAutoSaveForConflict(tab.path, { kind: 'deleted' }, false);
            }
          }

          setExplorerClipboard((prev) =>
            prev &&
            (prev.path === targetPath || prev.path.startsWith(`${targetPath}/`))
              ? null
              : prev,
          );
          notify('Item dihapus', 'warning', targetPath);
        } catch (error) {
          notify('Gagal menghapus item', 'error', error instanceof Error ? error.message : 'Operasi tidak berhasil.');
        }
      });
    },
    [
      markSelfWrite,
      pauseAutoSaveForConflict,
      refreshGitStatus,
      refreshWorkspaceTree,
      notify,
      requestFolderEdit,
    ],
  );

  const handlePasteToDirectory = useCallback(
    async (targetDirPath: string) => {
      if (!explorerClipboard) return;
      const sourceParent = explorerClipboard.path.includes('/')
        ? explorerClipboard.path.slice(
            0,
            explorerClipboard.path.lastIndexOf('/'),
          )
        : '';
      const isSameParent = sourceParent === targetDirPath;
      const finalName = buildNonCollidingName(
        fileTree,
        targetDirPath,
        explorerClipboard.name,
        isSameParent,
      );
      const destPath = targetDirPath
        ? `${targetDirPath}/${finalName}`
        : finalName;

      if (explorerClipboard.mode === 'copy') {
        await requestFolderEdit(targetDirPath, 'Salin berkas/folder', async () => {
          markSelfWrite(destPath, true);
          const copiedPath = await copyEntry(explorerClipboard.path, destPath);
          markSelfWrite(copiedPath, true);
          await refreshWorkspaceTree();
          void refreshGitStatus();
        });
      } else {
        await handleRenameEntry(explorerClipboard.path, destPath);
        setExplorerClipboard(null);
      }
    },
    [
      explorerClipboard,
      fileTree,
      handleRenameEntry,
      refreshGitStatus,
      refreshWorkspaceTree,
      markSelfWrite,
      requestFolderEdit,
    ],
  );

  const handleOpenInTerminal = useCallback(
    (relativeDirPath: string) => {
      if (!workspace) return;
      const targetAbsDir = relativeDirPath
        ? `${workspace.path}/${relativeDirPath}`
        : workspace.path;
      const escaped = targetAbsDir.replace(/"/g, '\\"');
      setIsBottomPanelOpen(true);
      setBottomPanelTab('terminal');
      setTerminalCommandRequest({
        id: Date.now(),
        command: `cd "${escaped}"`,
      });
    },
    [workspace],
  );

  const handleReplaceCompleted = useCallback(
    async (modifiedFiles: string[]) => {
      if (modifiedFiles.length === 0) return;
      for (const path of modifiedFiles) markSelfWrite(path);
      const modifiedSet = new Set(modifiedFiles);
      const cleanOpenTabs = openTabs.filter(
        (tab) => !tab.isDirty && modifiedSet.has(tab.path),
      );

      for (const tab of cleanOpenTabs) {
        const documentEpoch = documentEpochsRef.current.get(tab.path) ?? 0;
        try {
          const freshDoc = await readFileContent(tab.path);
          if (documentEpochsRef.current.get(tab.path) !== documentEpoch) continue;
          latestContentsRef.current.set(tab.path, freshDoc.content);
          const nextVersion = (lspVersionsRef.current.get(tab.path) ?? 1) + 1;
          lspVersionsRef.current.set(tab.path, nextVersion);

          setOpenTabs((prev) =>
            prev.map((item) =>
              item.path === tab.path && !item.isDirty
                ? { ...item, content: freshDoc.content, isDirty: false }
                : item,
            ),
          );

          void parseDocumentOutline(tab.path, freshDoc.content)
            .then((symbols) => {
              if (documentEpochsRef.current.get(tab.path) !== documentEpoch) return;
              setSymbolsByPath((prev) => ({ ...prev, [tab.path]: symbols }));
            })
            .catch(() => {});

          void lspDidChange(tab.path, nextVersion, freshDoc.content);
        } catch {
          // Abaikan jika berkas tidak dapat dibaca ulang
        }
      }

      void refreshGitStatus();
    },
    [markSelfWrite, openTabs, refreshGitStatus],
  );

  const handleGitFilesModified = useCallback(
    async (modifiedPaths: string[]) => {
      if (modifiedPaths.length === 0) return;
      const normalizedTargets = modifiedPaths.map((p) => p.replace(/\/+$/, ''));
      const matchesTarget = (tabPath: string) =>
        normalizedTargets.some(
          (target) =>
            target.length > 0 &&
            (tabPath === target || tabPath.startsWith(`${target}/`)),
        );

      const cleanOpenTabs = openTabs.filter(
        (tab) => !tab.isDirty && matchesTarget(tab.path),
      );

      for (const tab of cleanOpenTabs) {
        const documentEpoch = documentEpochsRef.current.get(tab.path) ?? 0;
        try {
          const freshDoc = await readFileContent(tab.path);
          if (documentEpochsRef.current.get(tab.path) !== documentEpoch) continue;
          latestContentsRef.current.set(tab.path, freshDoc.content);
          const nextVersion = (lspVersionsRef.current.get(tab.path) ?? 1) + 1;
          lspVersionsRef.current.set(tab.path, nextVersion);

          setOpenTabs((prev) =>
            prev.map((item) =>
              item.path === tab.path && !item.isDirty
                ? { ...item, content: freshDoc.content, isDirty: false }
                : item,
            ),
          );

          void parseDocumentOutline(tab.path, freshDoc.content)
            .then((symbols) => {
              if (documentEpochsRef.current.get(tab.path) !== documentEpoch) return;
              setSymbolsByPath((prev) => ({ ...prev, [tab.path]: symbols }));
            })
            .catch(() => {});

          void lspDidChange(tab.path, nextVersion, freshDoc.content);
        } catch (err) {
          if (isFileNotFoundError(err)) {
            pauseAutoSaveForConflict(tab.path, { kind: 'deleted' }, false);
          }
        }
      }
    },
    [openTabs, pauseAutoSaveForConflict],
  );

  const handleCloseTab = useCallback(
    (path: string, closePinned = false) => {
      if (!closePinned && pinnedTabPathsRef.current.has(path)) return;
      teardownDocumentIntelligence(path);
      setOpenTabs((prev) => {
        const next = prev.filter((tab) => tab.path !== path);
        if (secondaryTabPath === path) {
          setSecondaryTabPath(null);
          setActivePaneId('primary');
        }
        if (activeTabPath === path) {
          const lastTab = next[next.length - 1];
          setActiveTabPath(lastTab ? lastTab.path : null);
        }
        return next;
      });
    },
    [activeTabPath, secondaryTabPath, teardownDocumentIntelligence],
  );

  const handleTogglePinTab = useCallback((path: string) => {
    const next = new Set(pinnedTabPathsRef.current);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    pinnedTabPathsRef.current = next;
    setPinnedTabPaths(next);
  }, []);

  const handleCloseOtherTabs = useCallback(
    (keepPath: string) => {
      setOpenTabs((prev) => {
        const pinnedPaths = pinnedTabPathsRef.current;
        const retainedPaths = new Set([keepPath, ...pinnedPaths]);
        for (const tab of prev) {
          if (!retainedPaths.has(tab.path)) {
            teardownDocumentIntelligence(tab.path);
          }
        }
        setSecondaryTabPath((current) =>
          current && current !== keepPath && retainedPaths.has(current)
            ? current
            : null,
        );
        setActivePaneId('primary');
        return prev.filter((tab) => retainedPaths.has(tab.path));
      });
      setActiveTabPath(keepPath);
    },
    [teardownDocumentIntelligence],
  );

  const handleCloseAllTabs = useCallback(() => {
    setOpenTabs((prev) => {
      const pinnedPaths = pinnedTabPathsRef.current;
      const remaining = prev.filter((tab) => pinnedPaths.has(tab.path));
      for (const tab of prev) {
        if (!pinnedPaths.has(tab.path)) teardownDocumentIntelligence(tab.path);
      }
      const nextPrimary =
        remaining.find(
          (tab) => tab.path === activeTabPath && tab.path !== secondaryTabPath,
        ) ??
        remaining.find((tab) => tab.path !== secondaryTabPath) ??
        remaining[0] ??
        null;
      const nextSecondary =
        secondaryTabPath &&
        secondaryTabPath !== nextPrimary?.path &&
        remaining.some((tab) => tab.path === secondaryTabPath)
          ? secondaryTabPath
          : null;
      setActiveTabPath(nextPrimary?.path ?? null);
      setSecondaryTabPath(nextSecondary);
      if (!nextSecondary) setActivePaneId('primary');
      return remaining;
    });
  }, [activeTabPath, secondaryTabPath, teardownDocumentIntelligence]);

  const handleSwitchTabByDelta = useCallback(
    (delta: 1 | -1) => {
      const orderedTabs = [...openTabs].sort(
        (left, right) =>
          Number(pinnedTabPaths.has(right.path)) -
          Number(pinnedTabPaths.has(left.path)),
      );
      if (orderedTabs.length <= 1) return;
      const currentIdx = orderedTabs.findIndex((tab) => tab.path === activeTabPath);
      const nextIdx =
        currentIdx < 0
          ? 0
          : (currentIdx + delta + orderedTabs.length) % orderedTabs.length;
      setActiveTabPath(orderedTabs[nextIdx].path);
    },
    [activeTabPath, openTabs, pinnedTabPaths],
  );

  const handleSwitchTabByIndex = useCallback(
    (index: number) => {
      const orderedTabs = [...openTabs].sort(
        (left, right) =>
          Number(pinnedTabPaths.has(right.path)) -
          Number(pinnedTabPaths.has(left.path)),
      );
      const target = orderedTabs[index];
      if (target) {
        setActiveTabPath(target.path);
      }
    },
    [openTabs, pinnedTabPaths],
  );

  const performSaveTab = useCallback(
    async (path: string, content: string) => {
      clearAutoSaveTimer(path);
      let contentToSave = content;
      let formatNotice: string | null = null;
      if (settings.editor.formatOnSave) {
        try {
          const result = await formatDocument(path, content);
          if (result.formatted) contentToSave = result.content;
          else if (result.message) formatNotice = `${result.message} Isi asli disimpan.`;
        } catch {
          formatNotice = 'Formatter gagal. Isi asli tetap disimpan.';
        }
      }
      markSelfWrite(path);
      try {
        await writeFileContent(path, contentToSave);
      } catch (error) {
        clearSelfWrite(path);
        showEditorNotice(error, 'Gagal menyimpan berkas.');
        return false;
      }
      markSelfWrite(path);
      if (formatNotice) notify('Pemformatan dilewati', 'warning', formatNotice);
      autoSavePausedRef.current.delete(path);
      setPathConflict(path, null);
      const latestText = latestContentsRef.current.get(path) ?? content;
      const stillDirty = latestText !== content;
      if (!stillDirty) latestContentsRef.current.set(path, contentToSave);
      setOpenTabs((prev) =>
        prev.map((tab) =>
          tab.path === path ? { ...tab, content: contentToSave, isDirty: stillDirty } : tab,
        ),
      );
      void lspDidSave(path, contentToSave);
      void refreshGitStatus();
      return true;
    },
    [
      clearAutoSaveTimer,
      settings.editor.formatOnSave,
      clearSelfWrite,
      markSelfWrite,
      refreshGitStatus,
      setPathConflict,
      showEditorNotice,
      notify,
    ],
  );

  const handleSaveTab = useCallback(
    (path: string, content: string) => {
      const previous = saveOperationsRef.current.get(path) ?? Promise.resolve(true);
      const operation = previous.catch(() => false).then(async () => {
        let saved = false;
        const allowed = await requestFolderEdit(
          parentFolderPath(path),
          `Simpan ${path.split('/').pop() ?? path}`,
          async () => {
            const latest = latestContentsRef.current.get(path) ?? content;
            saved = await performSaveTab(path, latest);
          },
        );
        return allowed && saved;
      });
      saveOperationsRef.current.set(path, operation);
      void operation.finally(() => {
        if (saveOperationsRef.current.get(path) === operation) {
          saveOperationsRef.current.delete(path);
        }
      });
      return operation;
    },
    [performSaveTab, requestFolderEdit],
  );

  const scheduleAutoSave = useCallback(
    (path: string) => {
      if (saveMode !== 'afterDelay' || saveAsPendingRef.current.has(path)) return;
      clearAutoSaveTimer(path);
      const timerId = window.setTimeout(() => {
        autoSaveTimersRef.current.delete(path);
        if (
          conflictsRef.current.has(path) ||
          autoSavePausedRef.current.has(path) ||
          saveAsPendingRef.current.has(path)
        ) {
          return;
        }
        const latest = latestContentsRef.current.get(path);
        if (latest !== undefined) void handleSaveTab(path, latest);
      }, AUTO_SAVE_DELAY_MS);
      autoSaveTimersRef.current.set(path, timerId);
    },
    [clearAutoSaveTimer, handleSaveTab, saveMode],
  );

  const handleDirtyChange = useCallback(
    (path: string, isDirty: boolean) => {
      setOpenTabs((prev) =>
        prev.map((tab) =>
          tab.path === path && tab.isDirty !== isDirty
            ? { ...tab, isDirty }
            : tab,
        ),
      );

      if (!isDirty) {
        clearAutoSaveTimer(path);
        return;
      }

      if (conflictsRef.current.has(path)) {
        clearAutoSaveTimer(path);
        autoSavePausedRef.current.add(path);
        return;
      }

      if (saveAsPendingRef.current.has(path)) {
        clearAutoSaveTimer(path);
        return;
      }

      autoSavePausedRef.current.delete(path);

      scheduleAutoSave(path);
    },
    [clearAutoSaveTimer, scheduleAutoSave],
  );

  const handleSaveAs = useCallback(async () => {
    const sourcePath = activeTabPathRef.current;
    const sourceWorkspace = workspace;
    if (!sourcePath || !sourceWorkspace) return;
    if (saveAsPendingRef.current.has(sourcePath)) return;

    const sourceTab = openTabsRef.current.find((tab) => tab.path === sourcePath);
    if (!sourceTab) return;

    saveAsPendingRef.current.add(sourcePath);
    clearAutoSaveTimer(sourcePath);
    let shouldResumeAutoSave = true;
    let targetPathForSuppression: string | null = null;

    try {
      const selection = await pickSaveAsPath(sourceTab.name);
      if (!selection) return;

      if (
        workspacePathRef.current !== sourceWorkspace.path ||
        selection.workspacePath !== sourceWorkspace.path
      ) {
        showEditorNotice(
          { message: 'Workspace berubah saat dialog simpan terbuka.' },
          'Workspace berubah saat dialog simpan terbuka.',
        );
        return;
      }

      const latestContent =
        latestContentsRef.current.get(sourcePath) ?? sourceTab.content;
      if (selection.path === sourcePath) {
        shouldResumeAutoSave = !(await handleSaveTab(sourcePath, latestContent));
        return;
      }

      if (
        openTabsRef.current.some(
          (tab) => tab.path === selection.path && tab.path !== sourcePath,
        )
      ) {
        showEditorNotice(
          {
            message:
              'Target sudah terbuka di tab lain. Tutup tab tersebut atau pilih nama lain.',
          },
          'Target sudah terbuka di tab lain.',
        );
        return;
      }

      const saveResult: { file: Awaited<ReturnType<typeof saveFileAs>> | null } = { file: null };
      const allowed = await requestFolderEdit(
        parentFolderPath(selection.path),
        `Simpan salinan ${selection.path.split('/').pop() ?? selection.path}`,
        async () => {
          markSelfWrite(selection.path);
          targetPathForSuppression = selection.path;
          saveResult.file = await saveFileAs(selection, latestContent);
        },
      );
      if (!allowed || !saveResult.file) return;
      const saved = saveResult.file;
      if (workspacePathRef.current !== sourceWorkspace.path) {
        clearSelfWrite(selection.path);
        targetPathForSuppression = null;
        showEditorNotice(
          { message: 'Workspace berubah setelah berkas tersimpan.' },
          'Workspace berubah setelah berkas tersimpan.',
        );
        shouldResumeAutoSave = false;
        return;
      }

      markSelfWrite(saved.path);
      targetPathForSuppression = null;
      shouldResumeAutoSave = false;

      const stillOpen = openTabsRef.current.some(
        (tab) => tab.path === sourcePath,
      );
      if (stillOpen) {
        const wasActive = activeTabPathRef.current === sourcePath;
        if (pinnedTabPathsRef.current.has(sourcePath)) {
          const nextPinnedPaths = new Set(pinnedTabPathsRef.current);
          nextPinnedPaths.delete(sourcePath);
          nextPinnedPaths.add(saved.path);
          pinnedTabPathsRef.current = nextPinnedPaths;
          setPinnedTabPaths(nextPinnedPaths);
        }
        teardownDocumentIntelligence(sourcePath);
        latestContentsRef.current.delete(sourcePath);
        latestContentsRef.current.set(saved.path, latestContent);
        const savedPosition = sessionPositionsRef.current.get(sourcePath);
        sessionPositionsRef.current.delete(sourcePath);
        if (savedPosition) {
          sessionPositionsRef.current.set(saved.path, {
            ...savedPosition,
            path: saved.path,
          });
        }
        initializeDocumentIntelligence(saved.path, latestContent);
        pathMigrationSequenceRef.current += 1;
        setPathMigrations({
          migrations: [{
            fromPath: sourcePath,
            toPath: saved.path,
            savedContent: latestContent,
          }],
          nonce: pathMigrationSequenceRef.current,
        });
        const migratedTabs = openTabsRef.current.map((tab) =>
            tab.path === sourcePath
              ? {
                  ...tab,
                  path: saved.path,
                  name: saved.name,
                  language: saved.language,
                  content: latestContent,
                  isDirty: false,
                }
              : tab,
          );
        openTabsRef.current = migratedTabs;
        setOpenTabs(migratedTabs);
        if (wasActive) {
          activeTabPathRef.current = saved.path;
          setActiveTabPath(saved.path);
        }
        if (workspacePathRef.current) {
          scheduleWorkspaceSessionSave(workspacePathRef.current);
        }
      }

      void refreshWorkspaceTree().catch(() => {});
      void refreshGitStatus();
    } catch (error) {
      if (targetPathForSuppression) clearSelfWrite(targetPathForSuppression);
      showEditorNotice(error, 'Gagal menyimpan salinan berkas.');
    } finally {
      saveAsPendingRef.current.delete(sourcePath);
      if (shouldResumeAutoSave) {
        const stillDirty = openTabsRef.current.some(
          (tab) => tab.path === sourcePath && tab.isDirty,
        );
        if (stillDirty) scheduleAutoSave(sourcePath);
      }
    }
  }, [
    clearAutoSaveTimer,
    clearSelfWrite,
    handleSaveTab,
    initializeDocumentIntelligence,
    markSelfWrite,
    refreshGitStatus,
    refreshWorkspaceTree,
    scheduleAutoSave,
    showEditorNotice,
    teardownDocumentIntelligence,
    requestFolderEdit,
    workspace,
  ]);

  const handleDocumentChange = useCallback(
    (path: string, content: string, edits: TextEditDelta[]) => {
      const documentEpoch = documentEpochsRef.current.get(path) ?? 0;
      latestContentsRef.current.set(path, content);
      const nextVersion = (lspVersionsRef.current.get(path) ?? 1) + 1;
      lspVersionsRef.current.set(path, nextVersion);

      void parseDocumentOutline(path, content, edits)
        .then((symbols) => {
          if (documentEpochsRef.current.get(path) !== documentEpoch) return;
          setSymbolsByPath((prev) => ({ ...prev, [path]: symbols }));
        })
        .catch(() => {
          // Pertahankan simbol terakhir jika parsing sementara gagal
        });

      void lspDidChange(path, nextVersion, content);
    },
    [],
  );

  const applyDiskDocument = useCallback(
    (
      path: string,
      doc: Awaited<ReturnType<typeof readFileContent>>,
      fromPath?: string,
    ) => {
      if (fromPath && fromPath !== path) {
        teardownDocumentIntelligence(fromPath);
        void initializeDocumentIntelligence(path, doc.content);
        setOpenTabs((previous) =>
          previous.map((tab) =>
            tab.path === fromPath
              ? {
                  path: doc.path,
                  name: doc.name,
                  language: doc.language,
                  content: doc.content,
                  isDirty: false,
                }
              : tab,
          ),
        );
        setActiveTabPath((previous) => (previous === fromPath ? doc.path : previous));
        setPathConflict(fromPath, null);
      } else {
        const documentEpoch = documentEpochsRef.current.get(path) ?? 0;
        latestContentsRef.current.set(path, doc.content);
        const nextVersion = (lspVersionsRef.current.get(path) ?? 1) + 1;
        lspVersionsRef.current.set(path, nextVersion);
        setOpenTabs((previous) =>
          previous.map((tab) =>
            tab.path === path
              ? { ...tab, content: doc.content, isDirty: false }
              : tab,
          ),
        );
        void parseDocumentOutline(path, doc.content)
          .then((symbols) => {
            if (documentEpochsRef.current.get(path) !== documentEpoch) return;
            setSymbolsByPath((previous) => ({ ...previous, [path]: symbols }));
          })
          .catch(() => {
            if (documentEpochsRef.current.get(path) === documentEpoch) {
              setSymbolsByPath((previous) => ({ ...previous, [path]: [] }));
            }
          });
        void lspDidChange(path, nextVersion, doc.content);
      }

      autoSavePausedRef.current.delete(path);
      clearAutoSaveTimer(path);
      setPathConflict(path, null);
      if (fromPath) {
        autoSavePausedRef.current.delete(fromPath);
        clearAutoSaveTimer(fromPath);
      }
    },
    [
      clearAutoSaveTimer,
      initializeDocumentIntelligence,
      setPathConflict,
      teardownDocumentIntelligence,
    ],
  );

  const reconcileOpenFile = useCallback(
    async (path: string) => {
      const workspacePath = workspace?.path;
      if (!workspacePath) return;
      const startingTab = openTabsRef.current.find((tab) => tab.path === path);
      if (!startingTab) return;
      const documentEpoch = documentEpochsRef.current.get(path) ?? 0;

      try {
        const doc = await readFileContent(path);
        if (
          workspacePathRef.current !== workspacePath ||
          documentEpochsRef.current.get(path) !== documentEpoch
        ) {
          return;
        }
        const currentTab = openTabsRef.current.find((tab) => tab.path === path);
        if (!currentTab) return;
        const latest = latestContentsRef.current.get(path) ?? currentTab.content;
        const isDirty = currentTab.isDirty || latest !== currentTab.content;

        if (isDirty && latest !== doc.content) {
          pauseAutoSaveForConflict(path, { kind: 'modified' }, true);
          return;
        }

        if (
          currentTab.content !== doc.content ||
          isDirty ||
          conflictsRef.current.has(path)
        ) {
          applyDiskDocument(path, doc);
        } else {
          autoSavePausedRef.current.delete(path);
        }
      } catch (error) {
        if (
          workspacePathRef.current !== workspacePath ||
          documentEpochsRef.current.get(path) !== documentEpoch
        ) {
          return;
        }
        const currentTab = openTabsRef.current.find((tab) => tab.path === path);
        if (currentTab) {
          pauseAutoSaveForConflict(
            path,
            isFileNotFoundError(error) ? { kind: 'deleted' } : { kind: 'modified' },
            false,
          );
        }
      }
    },
    [applyDiskDocument, pauseAutoSaveForConflict, workspace],
  );

  const handleExternalRename = useCallback(
    async (fromPath: string, toPath: string) => {
      const workspacePath = workspace?.path;
      if (!workspacePath) return;
      const affectedPaths = openTabsRef.current
        .filter((tab) => isPathOrDescendant(tab.path, fromPath))
        .map((tab) => tab.path);

      for (const path of affectedPaths) {
        const documentEpoch = documentEpochsRef.current.get(path) ?? 0;
        const currentTab = openTabsRef.current.find((tab) => tab.path === path);
        if (!currentTab) continue;
        const latest = latestContentsRef.current.get(path) ?? currentTab.content;
        const isDirty = currentTab.isDirty || latest !== currentTab.content;
        const nextPath =
          path === fromPath ? toPath : `${toPath}${path.slice(fromPath.length)}`;

        if (isDirty) {
          pauseAutoSaveForConflict(path, { kind: 'renamed', toPath: nextPath }, true);
          continue;
        }

        if (
          openTabsRef.current.some(
            (tab) => tab.path === nextPath && tab.path !== path,
          )
        ) {
          pauseAutoSaveForConflict(path, { kind: 'renamed', toPath: nextPath }, false);
          continue;
        }

        try {
          const doc = await readFileContent(nextPath);
          if (
            workspacePathRef.current !== workspacePath ||
            documentEpochsRef.current.get(path) !== documentEpoch
          ) {
            return;
          }
          const stillOpen = openTabsRef.current.find((tab) => tab.path === path);
          if (!stillOpen) continue;
          const currentText = latestContentsRef.current.get(path) ?? stillOpen.content;
          if (stillOpen.isDirty || currentText !== stillOpen.content) {
            pauseAutoSaveForConflict(path, { kind: 'renamed', toPath: nextPath }, true);
            continue;
          }
          applyDiskDocument(doc.path, doc, path);
        } catch (error) {
          if (
            workspacePathRef.current !== workspacePath ||
            documentEpochsRef.current.get(path) !== documentEpoch
          ) {
            return;
          }
          if (isFileNotFoundError(error)) {
            pauseAutoSaveForConflict(path, { kind: 'deleted' }, false);
          } else {
            pauseAutoSaveForConflict(path, { kind: 'renamed', toPath: nextPath }, false);
          }
        }
      }
    },
    [applyDiskDocument, pauseAutoSaveForConflict, workspace],
  );

  const handleResolveConflict = useCallback(
    async (path: string, action: EditorConflictAction) => {
      const workspacePath = workspace?.path;
      if (!workspacePath) return;
      const conflict = conflictsRef.current.get(path);
      const tab = openTabsRef.current.find((item) => item.path === path);
      if (!conflict || !tab) return;
      const documentEpoch = documentEpochsRef.current.get(path) ?? 0;

      if (action === 'close') {
        handleCloseTab(path);
        return;
      }
      if (action === 'restore') {
        const content = latestContentsRef.current.get(path) ?? tab.content;
        await handleSaveTab(path, content);
        return;
      }
      if (action === 'keep-local') {
        clearAutoSaveTimer(path);
        autoSavePausedRef.current.add(path);
        setPathConflict(path, null);
        setOpenTabs((previous) =>
          previous.map((item) =>
            item.path === path ? { ...item, isDirty: true } : item,
          ),
        );
        return;
      }

      const targetPath =
        action === 'load-renamed' && conflict.kind === 'renamed'
          ? conflict.toPath
          : path;
      try {
        const doc = await readFileContent(targetPath);
        if (
          workspacePathRef.current !== workspacePath ||
          documentEpochsRef.current.get(path) !== documentEpoch
        ) {
          return;
        }
        if (action === 'load-renamed' && targetPath !== path) {
          const existingTarget = openTabsRef.current.find(
            (item) => item.path === targetPath && item.path !== path,
          );
          if (existingTarget?.isDirty) return;
          if (existingTarget) {
            applyDiskDocument(targetPath, doc);
            handleCloseTab(path);
            setActiveTabPath(targetPath);
          } else {
            applyDiskDocument(doc.path, doc, path);
          }
        } else {
          applyDiskDocument(path, doc);
        }
      } catch (error) {
        if (
          workspacePathRef.current !== workspacePath ||
          documentEpochsRef.current.get(path) !== documentEpoch
        ) {
          return;
        }
        if (isFileNotFoundError(error)) {
          pauseAutoSaveForConflict(path, { kind: 'deleted' }, false);
        } else if (conflict.kind === 'renamed') {
          pauseAutoSaveForConflict(path, conflict, false);
        } else {
          pauseAutoSaveForConflict(path, { kind: 'modified' }, false);
        }
      }
    },
    [
      applyDiskDocument,
      clearAutoSaveTimer,
      handleCloseTab,
      handleSaveTab,
      pauseAutoSaveForConflict,
      setPathConflict,
      workspace,
    ],
  );

  const handleOpenExternalDiff = useCallback(async (path: string) => {
    const workspacePath = workspacePathRef.current;
    const tab = openTabsRef.current.find((item) => item.path === path);
    if (!workspacePath || !tab || !conflictsRef.current.has(path)) return;
    const documentEpoch = documentEpochsRef.current.get(path) ?? 0;
    const localContent = latestContentsRef.current.get(path) ?? tab.content;
    setExternalDiff({ path, localContent, diskContent: null, error: null });
    try {
      const doc = await readFileContent(path);
      if (
        workspacePathRef.current !== workspacePath ||
        documentEpochsRef.current.get(path) !== documentEpoch ||
        !conflictsRef.current.has(path)
      ) return;
      setExternalDiff({ path, localContent, diskContent: doc.content, error: null });
    } catch {
      if (
        workspacePathRef.current !== workspacePath ||
        documentEpochsRef.current.get(path) !== documentEpoch
      ) return;
      setExternalDiff({
        path,
        localContent,
        diskContent: null,
        error: 'Tidak dapat membaca versi di disk. Berkas mungkin dihapus atau aksesnya ditolak. Konflik tetap terbuka; pilih tindakan lain atau coba lagi.',
      });
    }
  }, []);

  const handleWorkspaceFsPayload = useCallback(
    async (payload: WorkspaceFsChangePayload) => {
      const workspacePath = workspace?.path;
      if (!workspacePath || workspacePathRef.current !== workspacePath) return;
      const changes = payload.changes.filter((change) =>
        workspaceChangePathKeys(change).every((path) => !isSelfWritePath(path)),
      );
      if (changes.length === 0 && !payload.rescanRequired) return;

      if (payload.rescanRequired) {
        const paths = Array.from(new Set(openTabsRef.current.map((tab) => tab.path)));
        await Promise.all(paths.map((path) => reconcileOpenFile(path)));
      } else {
        const latestChanges = new Map<string, WorkspaceFsChange>();
        for (const change of changes) {
          const key =
            change.kind === 'renamed'
              ? `rename:${change.fromPath}:${change.toPath}`
              : `path:${change.path}`;
          latestChanges.set(key, change);
        }

        for (const change of latestChanges.values()) {
          if (change.kind === 'renamed') {
            await handleExternalRename(change.fromPath, change.toPath);
          } else if (change.kind === 'deleted') {
            const paths = openTabsRef.current
              .filter((tab) => isPathOrDescendant(tab.path, change.path))
              .map((tab) => tab.path);
            for (const path of paths) {
              pauseAutoSaveForConflict(path, { kind: 'deleted' }, false);
            }
          } else {
            await reconcileOpenFile(change.path);
          }
        }
      }

      if (workspacePathRef.current !== workspacePath) return;
      await Promise.all([refreshWorkspaceTree(), refreshGitStatus()]);
    },
    [
      handleExternalRename,
      isSelfWritePath,
      pauseAutoSaveForConflict,
      reconcileOpenFile,
      refreshGitStatus,
      refreshWorkspaceTree,
      workspace,
    ],
  );

  useEffect(() => {
    if (!workspace) return;

    let isCancelled = false;
    let unlisten: (() => void) | null = null;

    const scheduleBatch = () => {
      if (watcherTimerRef.current !== null) {
        window.clearTimeout(watcherTimerRef.current);
      }
      watcherTimerRef.current = window.setTimeout(() => {
        watcherTimerRef.current = null;
        const batch: WorkspaceFsChangePayload = {
          changes: pendingWatcherChangesRef.current,
          rescanRequired: pendingWatcherRescanRef.current,
        };
        pendingWatcherChangesRef.current = [];
        pendingWatcherRescanRef.current = false;
        watcherProcessingRef.current = watcherProcessingRef.current
          .then(() => handleWorkspaceFsPayload(batch))
          .catch(() => {});
      }, WATCHER_BATCH_DELAY_MS);
    };

    void onWorkspaceFsChange((payload) => {
      if (isCancelled) return;
      const externalChanges = payload.changes.filter((change) =>
        workspaceChangePathKeys(change).every((path) => !isSelfWritePath(path)),
      );
      if (externalChanges.length === 0 && !payload.rescanRequired) return;

      const affectedPaths = new Set<string>();
      if (payload.rescanRequired) {
        for (const tab of openTabsRef.current) affectedPaths.add(tab.path);
      } else {
        for (const change of externalChanges) {
          const recursive = change.kind === 'deleted' || change.kind === 'renamed';
          const changedPath = change.kind === 'renamed' ? change.fromPath : change.path;
          for (const tab of openTabsRef.current) {
            if (
              tab.path === changedPath ||
              (recursive && isPathOrDescendant(tab.path, changedPath))
            ) {
              affectedPaths.add(tab.path);
            }
          }
        }
      }
      for (const path of affectedPaths) {
        clearAutoSaveTimer(path);
        autoSavePausedRef.current.add(path);
      }

      pendingWatcherChangesRef.current.push(...externalChanges);
      pendingWatcherRescanRef.current ||= payload.rescanRequired;
      scheduleBatch();
    }).then((stopListening) => {
      if (isCancelled) stopListening();
      else unlisten = stopListening;
    });

    return () => {
      isCancelled = true;
      if (unlisten) unlisten();
      if (watcherTimerRef.current !== null) {
        window.clearTimeout(watcherTimerRef.current);
        watcherTimerRef.current = null;
      }
      pendingWatcherChangesRef.current = [];
      pendingWatcherRescanRef.current = false;
    };
  }, [clearAutoSaveTimer, handleWorkspaceFsPayload, isSelfWritePath, workspace]);

  const handleSaveModeChange = useCallback(
    (nextMode: SaveMode) => {
      setSaveMode(nextMode);
      if (nextMode === 'manual') {
        for (const timerId of autoSaveTimersRef.current.values()) {
          window.clearTimeout(timerId);
        }
        autoSaveTimersRef.current.clear();
        return;
      }

      for (const tab of openTabs) {
        if (
          tab.isDirty &&
          !conflictsRef.current.has(tab.path) &&
          !autoSavePausedRef.current.has(tab.path)
        ) {
          const latest = latestContentsRef.current.get(tab.path) ?? tab.content;
          void handleSaveTab(tab.path, latest);
        }
      }
    },
    [handleSaveTab, openTabs],
  );

  const handleToggleSaveMode = useCallback(() => {
    handleSaveModeChange(saveMode === 'manual' ? 'afterDelay' : 'manual');
  }, [handleSaveModeChange, saveMode]);

  const handleSaveSettings = useCallback(async (nextSettings: AppSettings) => {
    const savedSettings = await saveSettings(nextSettings);
    setSettings(savedSettings);
    notify('Pengaturan disimpan', 'success');
  }, [notify]);

  const handleOpenSettings = useCallback(() => {
    clearPendingChord();
    setIsPaletteOpen(false);
    setIsSettingsOpen(true);
  }, [clearPendingChord]);

  const handleToggleSettings = useCallback(() => {
    clearPendingChord();
    setIsPaletteOpen(false);
    setIsSettingsOpen((isOpen) => !isOpen);
  }, [clearPendingChord]);

  const handleCycleTheme = useCallback(() => {
    const nextSettings: AppSettings = {
      ...settings,
      theme:
        settings.theme === 'gruvbox-medium' ? 'gruvbox-hard' : 'gruvbox-medium',
    };
    setSettings(nextSettings);
    void saveSettings(nextSettings)
      .then((saved) => { setSettings(saved); notify('Tema diperbarui', 'success'); })
      .catch(() => notify('Gagal menyimpan tema', 'error'));
  }, [notify, settings]);

  const handleJumpToLocation = useCallback(
    async (filePath: string, line: number, column: number) => {
      if (activeTabPath !== filePath) {
        await handleOpenFile(filePath);
      }
      setJumpTarget({
        path: filePath,
        line,
        column,
        nonce: Date.now() + Math.random(),
      });
    },
    [activeTabPath, handleOpenFile],
  );

  const handleShowDefinitionLocations = useCallback((locations: LspLocation[]) => {
    setSymbolPickerItems(locations.map((location) => ({
      name: location.filePath,
      kind: 'Definition',
      filePath: location.filePath,
      line: location.startLine,
      column: location.startColumn,
    })));
    setSymbolPickerMode(locations.length > 1 ? 'locations' : null);
    if (locations.length === 1) void handleJumpToLocation(locations[0].filePath, locations[0].startLine, locations[0].startColumn);
  }, [handleJumpToLocation]);

  const activeDocument =
    openTabs.find((tab) => tab.path === activeTabPath) ?? null;
  const activeLspPath = activePaneId === 'secondary'
    ? secondaryTabPath
    : activeDocument?.path ?? null;
  const activeLspStatus = activeLspPath
    ? lspStatusesByPath[activeLspPath] ?? null
    : null;
  const activeDocumentContent = activeDocument
    ? latestContentsRef.current.get(activeDocument.path) ?? activeDocument.content
    : null;
  const activeRunProfileStore = runProfileState.workspacePath === (workspace?.path ?? null)
    ? runProfileState.store
    : { profiles: [], activeProfileId: null };
  useEffect(() => {
    const workspacePath = workspace?.path ?? null;
    setRunProfileState({ workspacePath, store: workspacePath ? loadRunProfileStore(workspacePath) : { profiles: [], activeProfileId: null } });
  }, [workspace?.path]);
  const runSuggestions = useMemo(() => {
    const rootFiles = new Set(fileTree.filter((node) => node.kind === 'file').map((node) => node.name));
    return suggestedRunProfiles(rootFiles.has('Cargo.toml'), rootFiles.has('package.json'));
  }, [fileTree]);
  const hasCrLf = activeDocumentContent?.includes('\r\n') ?? false;
  const hasLf = activeDocumentContent
    ? activeDocumentContent.replace(/\r\n/g, '').includes('\n')
    : false;
  const lineEnding = !activeDocument
    ? '—'
    : hasCrLf && hasLf
      ? 'Mixed'
      : hasCrLf
        ? 'CRLF'
        : 'LF';

  const activeSymbols = useMemo(
    () => (activeTabPath ? symbolsByPath[activeTabPath] ?? [] : []),
    [activeTabPath, symbolsByPath],
  );

  const activeDiagnostics = useMemo(
    () => (activeTabPath ? diagnosticsByPath[activeTabPath] ?? [] : []),
    [activeTabPath, diagnosticsByPath],
  );

  const allDiagnostics = useMemo(
    () => Object.values(diagnosticsByPath).flat(),
    [diagnosticsByPath],
  );

  const sortedDiagnostics = useMemo(
    () =>
      [...allDiagnostics].sort((a, b) => {
        const sevDiff =
          diagnosticSeverityOrder(a.severity) -
          diagnosticSeverityOrder(b.severity);
        if (sevDiff !== 0) return sevDiff;
        const pathDiff = a.filePath.localeCompare(b.filePath);
        if (pathDiff !== 0) return pathDiff;
        const lineDiff = a.startLine - b.startLine;
        if (lineDiff !== 0) return lineDiff;
        return a.startColumn - b.startColumn;
      }),
    [allDiagnostics],
  );

  const handleStepDiagnostic = useCallback(
    (delta: 1 | -1) => {
      if (sortedDiagnostics.length === 0) {
        lastDiagnosticIndexRef.current = -1;
        return;
      }
      const nextIndex =
        lastDiagnosticIndexRef.current < 0
          ? delta > 0
            ? 0
            : sortedDiagnostics.length - 1
          : (lastDiagnosticIndexRef.current + delta + sortedDiagnostics.length) %
            sortedDiagnostics.length;
      lastDiagnosticIndexRef.current = nextIndex;
      const target = sortedDiagnostics[nextIndex];
      void handleJumpToLocation(
        target.filePath,
        target.startLine,
        target.startColumn,
      );
    },
    [handleJumpToLocation, sortedDiagnostics],
  );

  const diagnosticCounts = useMemo(() => {
    let errors = 0;
    let warnings = 0;
    for (const item of allDiagnostics) {
      if (item.severity === 'error') errors += 1;
      else if (item.severity === 'warning') warnings += 1;
    }
    return { errors, warnings };
  }, [allDiagnostics]);

  const gitChangeCount = useMemo(() => {
    if (!gitStatus || !gitStatus.isRepo) return 0;
    const changedPaths = new Set<string>();
    for (const item of gitStatus.staged) changedPaths.add(item.path);
    for (const item of gitStatus.unstaged) changedPaths.add(item.path);
    return changedPaths.size;
  }, [gitStatus]);

  const activeGitBranch =
    gitStatus && gitStatus.isRepo && gitStatus.branch ? gitStatus.branch : null;

  useEffect(() => {
    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey) return;

      const key = event.key.toLowerCase();
      const inTerminal = isInsideTerminal(event.target);
      const inEditable = isEditableField(event.target);

      if (
        event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey &&
        !inTerminal &&
        !inEditable &&
        (event.key === ',' || event.code === 'Comma')
      ) {
        event.preventDefault();
        handleToggleSettings();
        return;
      }

      if (pendingChordRef.current === 'ctrl-k') {
        if (
          key === 'control' ||
          key === 'shift' ||
          key === 'alt' ||
          key === 'meta'
        ) {
          return;
        }

        clearPendingChord();

        if (key === 'escape') {
          event.preventDefault();
          return;
        }

        if (event.ctrlKey && !event.shiftKey && !event.altKey) {
          if (key === 'w') {
            event.preventDefault();
            handleCloseAllTabs();
            return;
          }
          if (key === 't') {
            event.preventDefault();
            handleCycleTheme();
            return;
          }
          if (key === '0' || event.code === 'Digit0') {
            event.preventDefault();
            handleTriggerEditorAction('fold-all');
            return;
          }
          if (key === 'j') {
            event.preventDefault();
            handleTriggerEditorAction('unfold-all');
            return;
          }
          if (key === 'i') {
            event.preventDefault();
            handleTriggerEditorAction('show-hover');
            return;
          }
        }

        if (!event.shiftKey && !event.altKey) {
          if (key === 'r') {
            event.preventDefault();
            handleOpenContainingFolder(activeTabPath ?? undefined);
            return;
          }
          if (key === 'p') {
            event.preventDefault();
            handleCopyActiveFilePath(true);
            return;
          }
        }
      }

      if (
        (!event.ctrlKey &&
          !event.shiftKey &&
          !event.altKey &&
          event.key === 'F1') ||
        (event.ctrlKey && event.shiftKey && !event.altKey && key === 'p')
      ) {
        event.preventDefault();
        setIsPaletteOpen((prev) => !prev);
        return;
      }

      if (event.ctrlKey && event.shiftKey && !event.altKey && key === 'e') {
        event.preventDefault();
        handleFocusExplorer();
        return;
      }

      if (event.ctrlKey && event.shiftKey && !event.altKey && key === 'f') {
        event.preventDefault();
        setActiveModule('search');
        setIsSideBarOpen(true);
        setSearchFocusNonce((prev) => prev + 1);
        return;
      }

      if (event.ctrlKey && event.shiftKey && !event.altKey && key === 'h') {
        event.preventDefault();
        handleOpenSearchReplace();
        return;
      }

      if (
        event.ctrlKey &&
        event.shiftKey &&
        !event.altKey &&
        key === 's' &&
        !inTerminal &&
        !inEditable
      ) {
        event.preventDefault();
        void handleSaveAs();
        return;
      }

      if (event.ctrlKey && event.shiftKey && !event.altKey && key === 'g') {
        event.preventDefault();
        setActiveModule('git');
        setIsSideBarOpen(true);
        void refreshGitStatus();
        return;
      }

      if (event.ctrlKey && event.shiftKey && !event.altKey && key === 'm') {
        event.preventDefault();
        handleToggleProblems();
        return;
      }

      if (event.ctrlKey && !event.shiftKey && !event.altKey && key === 'b') {
        event.preventDefault();
        setIsSideBarOpen((prev) => !prev);
        return;
      }

      if (event.ctrlKey && !event.shiftKey && !event.altKey && key === 'j') {
        event.preventDefault();
        setIsBottomPanelOpen((prev) => !prev);
        return;
      }

      if (
        event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey &&
        (event.key === '`' || event.code === 'Backquote')
      ) {
        event.preventDefault();
        handleToggleTerminal();
        return;
      }

      if (event.ctrlKey && !event.shiftKey && !event.altKey && key === 'o') {
        event.preventDefault();
        void handleOpenWorkspace();
        return;
      }

      if (event.ctrlKey && !event.shiftKey && !event.altKey && key === 'n') {
        event.preventDefault();
        handleTriggerCreate('file');
        return;
      }

      if (event.ctrlKey && event.shiftKey && !event.altKey && key === 'n') {
        event.preventDefault();
        handleTriggerCreate('directory');
        return;
      }

      if (event.ctrlKey && event.altKey && !event.shiftKey && key === 'r') {
        event.preventDefault();
        handleOpenContainingFolder(activeTabPath ?? undefined);
        return;
      }

      if (event.ctrlKey && event.altKey && !event.shiftKey && key === 'c') {
        if (activeTabPath) {
          event.preventDefault();
          handleCopyActiveFilePath(true);
        }
        return;
      }

      if (event.ctrlKey && event.altKey && event.shiftKey && key === 'c') {
        if (activeTabPath) {
          event.preventDefault();
          handleCopyActiveFilePath(false);
        }
        return;
      }

      if (event.ctrlKey && !event.shiftKey && !event.altKey && key === 'k') {
        if (isPaletteOpen || inTerminal || inEditable) return;
        event.preventDefault();
        if (event.repeat) return;
        clearPendingChord();
        pendingChordRef.current = 'ctrl-k';
        chordTimerRef.current = window.setTimeout(() => {
          pendingChordRef.current = null;
          chordTimerRef.current = null;
        }, CHORD_TIMEOUT_MS);
        return;
      }

      if (
        event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey &&
        !event.metaKey &&
        key === 'w' &&
        !inTerminal
      ) {
        if (activeTabPath) {
          event.preventDefault();
          handleCloseTab(activeTabPath, true);
        }
        return;
      }

      if (
        event.ctrlKey &&
        !event.altKey &&
        event.key === 'Tab' &&
        !inTerminal &&
        openTabs.length > 1
      ) {
        event.preventDefault();
        handleSwitchTabByDelta(event.shiftKey ? -1 : 1);
        return;
      }

      if (
        event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey &&
        (event.key === 'PageDown' || event.key === 'PageUp') &&
        !inTerminal &&
        openTabs.length > 1
      ) {
        event.preventDefault();
        handleSwitchTabByDelta(event.key === 'PageDown' ? 1 : -1);
        return;
      }

      if (
        event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey &&
        /^Digit[1-9]$/.test(event.code) &&
        !inTerminal &&
        !inEditable
      ) {
        const index = Number(event.code.slice(5)) - 1;
        if (openTabs[index]) {
          event.preventDefault();
          handleSwitchTabByIndex(index);
        }
        return;
      }

      if (!event.ctrlKey && !event.altKey && event.key === 'F8') {
        if (sortedDiagnostics.length > 0) {
          event.preventDefault();
          handleStepDiagnostic(event.shiftKey ? -1 : 1);
        }
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [
    activeTabPath,
    clearPendingChord,
    handleCloseAllTabs,
    handleCloseTab,
    handleCopyActiveFilePath,
    handleCycleTheme,
    handleFocusExplorer,
    handleToggleSettings,
    handleSaveAs,
    handleOpenContainingFolder,
    handleOpenSearchReplace,
    handleOpenWorkspace,
    handleStepDiagnostic,
    handleSwitchTabByDelta,
    handleSwitchTabByIndex,
    handleToggleProblems,
    handleToggleTerminal,
    handleTriggerCreate,
    handleTriggerEditorAction,
    isPaletteOpen,
    openTabs,
    refreshGitStatus,
    sortedDiagnostics.length,
  ]);

  const paletteActions: PaletteAction[] = useMemo(
    () => [
      {
        id: 'open-workspace',
        label: 'File: Buka Folder Workspace...',
        shortcut: 'Ctrl+O',
        onExecute: () => void handleOpenWorkspace(),
      },
      {
        id: 'recent-projects',
        label: 'File: Buka Proyek Terakhir...',
        onExecute: () => setIsRecentProjectsOpen(true),
      },
      {
        id: 'go-to-symbol',
        label: 'Navigasi: Go to Symbol dalam Berkas Aktif',
        shortcut: 'Ctrl+Shift+O',
        onExecute: () => { setSymbolPickerItems(activeTabPath ? flattenSymbols(activeSymbols, activeTabPath) : []); setSymbolPickerMode('document'); },
      },
      {
        id: 'search-workspace-symbols',
        label: 'Navigasi: Cari Symbol di Workspace',
        onExecute: () => { setSymbolPickerItems([]); setSymbolPickerMode('workspace'); },
      },
      {
        id: 'new-file',
        label: 'File: Buat File Baru...',
        shortcut: 'Ctrl+N',
        onExecute: () => handleTriggerCreate('file'),
      },
      {
        id: 'new-folder',
        label: 'File: Buat Folder Baru...',
        shortcut: 'Ctrl+Shift+N',
        onExecute: () => handleTriggerCreate('directory'),
      },
      {
        id: 'open-containing-folder',
        label: 'File: Open Containing Folder',
        shortcut: 'Ctrl+K R',
        onExecute: () => handleOpenContainingFolder(activeTabPath ?? undefined),
      },
      {
        id: 'copy-path',
        label: 'File: Copy Path',
        shortcut: 'Ctrl+K P',
        onExecute: () => handleCopyActiveFilePath(true),
      },
      {
        id: 'copy-relative-path',
        label: 'File: Copy Relative Path',
        shortcut: 'Ctrl+Shift+Alt+C',
        onExecute: () => handleCopyActiveFilePath(false),
      },
      {
        id: 'save-file',
        label: 'File: Simpan Berkas Aktif',
        shortcut: 'Ctrl+S',
        onExecute: () => {
          if (activeDocument) {
            const latest =
              latestContentsRef.current.get(activeDocument.path) ??
              activeDocument.content;
            void handleSaveTab(activeDocument.path, latest);
          }
        },
      },
      {
        id: 'save-file-as',
        label: 'File: Simpan Berkas Aktif Sebagai...',
        shortcut: 'Ctrl+Shift+S',
        onExecute: () => void handleSaveAs(),
      },
      {
        id: 'close-tab',
        label: 'File: Tutup Tab Aktif',
        shortcut: 'Ctrl+W',
        onExecute: () => {
          if (activeTabPath) handleCloseTab(activeTabPath);
        },
      },
      {
        id: 'close-all-tabs',
        label: 'File: Tutup Semua Tab',
        shortcut: 'Ctrl+K Ctrl+W',
        onExecute: handleCloseAllTabs,
      },
      {
        id: 'focus-explorer',
        label: 'View: Buka Explorer',
        shortcut: 'Ctrl+Shift+E',
        onExecute: handleFocusExplorer,
      },
      {
        id: 'search-workspace',
        label: 'Search: Cari & Ganti di Proyek',
        shortcut: 'Ctrl+Shift+F',
        onExecute: () => {
          setActiveModule('search');
          setIsSideBarOpen(true);
          setSearchFocusNonce((prev) => prev + 1);
        },
      },
      {
        id: 'replace-workspace',
        label: 'Search: Ganti di Proyek',
        shortcut: 'Ctrl+Shift+H',
        onExecute: handleOpenSearchReplace,
      },
      {
        id: 'source-control',
        label: 'View: Buka Source Control (Git)',
        shortcut: 'Ctrl+Shift+G',
        onExecute: () => {
          setActiveModule('git');
          setIsSideBarOpen(true);
          void refreshGitStatus();
        },
      },
      {
        id: 'toggle-autosave',
        label:
          saveMode === 'afterDelay'
            ? 'Preferences: Ubah ke Save Manual (Ctrl+S)'
            : 'Preferences: Aktifkan Auto Save (800 ms)',
        onExecute: handleToggleSaveMode,
      },
      {
        id: 'open-settings',
        label: 'Preferences: Buka Pengaturan (Settings)',
        shortcut: 'Ctrl+,',
        onExecute: handleOpenSettings,
      },
      {
        id: 'toggle-sidebar',
        label: 'View: Toggle Side Bar (Explorer / Search / Git)',
        shortcut: 'Ctrl+B',
        onExecute: () => setIsSideBarOpen((prev) => !prev),
      },
      {
        id: 'toggle-bottom-panel',
        label: 'View: Toggle Panel Bawah (Terminal / Problems)',
        shortcut: 'Ctrl+J',
        onExecute: () => setIsBottomPanelOpen((prev) => !prev),
      },
      {
        id: 'toggle-terminal',
        label: 'View: Toggle Terminal',
        shortcut: 'Ctrl+`',
        onExecute: handleToggleTerminal,
      },
      {
        id: 'show-problems',
        label: 'View: Buka Panel Problems (Diagnostik LSP)',
        shortcut: 'Ctrl+Shift+M',
        onExecute: () => {
          setIsBottomPanelOpen(true);
          setBottomPanelTab('problems');
        },
      },
      {
        id: 'next-diagnostic',
        label: 'Go: Diagnostik Berikutnya (Next Problem)',
        shortcut: 'F8',
        onExecute: () => handleStepDiagnostic(1),
      },
      {
        id: 'prev-diagnostic',
        label: 'Go: Diagnostik Sebelumnya (Previous Problem)',
        shortcut: 'Shift+F8',
        onExecute: () => handleStepDiagnostic(-1),
      },
      {
        id: 'show-hover',
        label: 'Editor: Show Hover (LSP)',
        shortcut: 'Ctrl+K Ctrl+I',
        onExecute: () => handleTriggerEditorAction('show-hover'),
      },
      {
        id: 'fold-all',
        label: 'Editor: Fold All',
        shortcut: 'Ctrl+K Ctrl+0',
        onExecute: () => handleTriggerEditorAction('fold-all'),
      },
      {
        id: 'unfold-all',
        label: 'Editor: Unfold All',
        shortcut: 'Ctrl+K Ctrl+J',
        onExecute: () => handleTriggerEditorAction('unfold-all'),
      },
      {
        id: 'cycle-theme',
        label: 'Preferences: Ubah tampilan Slate Charcoal',
        shortcut: 'Ctrl+K Ctrl+T',
        onExecute: handleCycleTheme,
      },
    ],
    [
      activeSymbols,
      activeDocument,
      activeTabPath,
      handleCloseAllTabs,
      handleCloseTab,
      handleCopyActiveFilePath,
      handleCycleTheme,
      handleFocusExplorer,
      handleOpenSettings,
      handleOpenContainingFolder,
      handleOpenSearchReplace,
      handleOpenWorkspace,
      handleSaveAs,
      handleSaveTab,
      handleStepDiagnostic,
      handleToggleSaveMode,
      handleToggleTerminal,
      handleTriggerCreate,
      handleTriggerEditorAction,
      refreshGitStatus,
      saveMode,
      setSymbolPickerMode,
      activeTabPath,
    ],
  );

  const handleSaveRunProfile = useCallback((profile: RunProfile) => {
    const workspacePath = workspace?.path;
    if (!workspacePath) return;
    const current = runProfileState.workspacePath === workspacePath ? runProfileState.store : { profiles: [], activeProfileId: null };
    const next: RunProfileStore = {
      profiles: [...current.profiles.filter((item) => item.id !== profile.id), profile],
      activeProfileId: profile.id,
    };
    if (!saveRunProfileStore(workspacePath, next)) {
      notify('Config tidak tersimpan', 'error', 'Penyimpanan browser tidak tersedia.');
      return;
    }
    setRunProfileState({ workspacePath, store: next });
    notify('Config disimpan', 'success', profile.name);
  }, [notify, runProfileState, workspace?.path]);

  const handleSelectRunProfile = useCallback((profileId: string) => {
    const workspacePath = workspace?.path;
    if (!workspacePath) return;
    const current = runProfileState.workspacePath === workspacePath ? runProfileState.store : { profiles: [], activeProfileId: null };
    const next = { ...current, activeProfileId: current.profiles.some((profile) => profile.id === profileId) ? profileId : null };
    if (saveRunProfileStore(workspacePath, next)) setRunProfileState({ workspacePath, store: next });
  }, [runProfileState, workspace?.path]);

  const handleDeleteRunProfile = useCallback((profileId: string) => {
    const workspacePath = workspace?.path;
    if (!workspacePath) return;
    const current = runProfileState.workspacePath === workspacePath ? runProfileState.store : { profiles: [], activeProfileId: null };
    const profiles = current.profiles.filter((profile) => profile.id !== profileId);
    const next: RunProfileStore = { profiles, activeProfileId: current.activeProfileId === profileId ? profiles[0]?.id ?? null : current.activeProfileId };
    if (!saveRunProfileStore(workspacePath, next)) {
      notify('Config tidak dapat dihapus', 'error', 'Penyimpanan browser tidak tersedia.');
      return;
    }
    setRunProfileState({ workspacePath, store: next });
    notify('Config dihapus', 'info');
  }, [notify, runProfileState, workspace?.path]);

  const handleRunProfile = useCallback((profile: RunProfile) => {
    if (!workspace) {
      notify('Workspace belum dibuka', 'warning', 'Buka folder proyek sebelum menjalankan Config.');
      return;
    }
    if (!isSafeRunCwd(profile.cwdMode)) {
      notify('Folder kerja tidak valid', 'error', 'Gunakan subfolder relatif tanpa ..');
      return;
    }
    const command = buildRunCommand(workspace.path, profile);
    if (!command) {
      notify('Folder kerja tidak valid', 'error', 'Gunakan subfolder relatif tanpa ..');
      return;
    }
    terminalRequestSequenceRef.current += 1;
    setTerminalCommandRequest({ id: terminalRequestSequenceRef.current, command, focusTerminal: profile.openTerminalOnRun });
    setBottomPanelTab('terminal');
    setIsBottomPanelOpen(true);
  }, [notify, workspace]);

  const requestHtmlPreview = useCallback((action: 'split' | 'full' | 'refresh' | 'editor') => {
    if (!activeTabPath) return;
    setHtmlPreviewRequest({ id: Date.now() + Math.floor(Math.random() * 1000), path: activeTabPath, action });
  }, [activeTabPath]);

  return (
    <div className={`app-shell ${isMaximized ? 'is-maximized' : ''}`}>
      <TitleBar
        workspaceName={workspace ? workspace.name : 'Buka Folder Proyek'}
        hasWorkspace={Boolean(workspace)}
        hasDirtyActiveTab={Boolean(activeDocument?.isDirty)}
        isMaximized={isMaximized}
        isSideBarOpen={isSideBarOpen}
        isBottomPanelOpen={isBottomPanelOpen}
        isSettingsOpen={isSettingsOpen}
        activeFileName={activeDocument?.name ?? null}
        workspacePath={workspace?.path ?? null}
        diagnosticCount={diagnosticCounts.errors + diagnosticCounts.warnings}
        runProfiles={activeRunProfileStore.profiles}
        activeRunProfileId={activeRunProfileStore.activeProfileId}
        runSuggestions={runSuggestions}
        onToggleSettings={handleToggleSettings}
        onOpenProblems={() => { setBottomPanelTab('problems'); setIsBottomPanelOpen(true); }}
        onRefreshWorkspace={() => { void refreshWorkspaceTree().then(() => refreshGitStatus()).catch((error: unknown) => notify(error instanceof Error ? error.message : 'Workspace tidak dapat dimuat ulang.', 'error')); }}
        onSelectRunProfile={handleSelectRunProfile}
        onSaveRunProfile={handleSaveRunProfile}
        onDeleteRunProfile={handleDeleteRunProfile}
        onRunProfile={handleRunProfile}
        onHtmlPreviewRequest={requestHtmlPreview}
        terminalActivities={terminalActivities}
        agentTurns={agentTurns}
        onOpenWorkspace={() => void handleOpenWorkspace()}
        onNewFile={() => handleTriggerCreate('file')}
        onNewFolder={() => handleTriggerCreate('directory')}
        onSaveActiveFile={() => {
          if (activeDocument) {
            const latest =
              latestContentsRef.current.get(activeDocument.path) ??
              activeDocument.content;
            void handleSaveTab(activeDocument.path, latest);
          }
        }}
        onToggleSideBar={() => setIsSideBarOpen((prev) => !prev)}
        onToggleBottomPanel={() => setIsBottomPanelOpen((prev) => !prev)}
        onOpenCommandPalette={() => setIsPaletteOpen(true)}
        onOpenRecentProjects={() => setIsRecentProjectsOpen(true)}
        onCycleTheme={handleCycleTheme}
        onRetryActivity={(taskId) => {
          const task = terminalActivities.find((item) => item.taskId === taskId);
          if (task?.source === 'internal_pty') {
            setIsBottomPanelOpen(true);
            setBottomPanelTab('terminal');
            setTerminalFocusSessionId(task.sessionId);
            setTerminalFocusNonce((nonce) => nonce + 1);
          }
          void retryTerminalActivity(taskId).catch((error: unknown) => {
            notify(error instanceof Error ? error.message : 'Perintah tidak dapat diulang dengan aman.', 'warning');
          });
        }}
        onFocusTerminal={(sessionId) => {
          setIsBottomPanelOpen(true);
          setBottomPanelTab('terminal');
          setTerminalFocusSessionId(sessionId);
          setTerminalFocusNonce((nonce) => nonce + 1);
        }}
        onUnavailableActivity={() => notify('Perintah ini tidak dapat diulang dengan aman dari StudioHook.', 'info')}
      />

      <div className="workbench-body" style={{ '--sidebar-width': `${sidebarWidth}px` } as CSSProperties}>
        <ActivityBar
          activeModule={activeModule}
          isSideBarOpen={isSideBarOpen}
          isBottomPanelOpen={isBottomPanelOpen}
          isSettingsOpen={isSettingsOpen}
          isCommandPaletteOpen={isPaletteOpen}
          splitOrientation={splitOrientation}
          gitChangeCount={gitChangeCount}
          onSelectModule={handleSelectActivityModule}
          onToggleTerminal={handleToggleTerminal}
          onOpenWorkspace={() => void handleOpenWorkspace()}
          onOpenCommandPalette={() => setIsPaletteOpen(true)}
          onOpenSettings={handleOpenSettings}
          onOpenSplit={(orientation) => {
            setSplitOrientation(orientation);
            const other = openTabs.find((tab) => tab.path !== activeTabPath);
            setSecondaryTabPath(other?.path ?? null);
          }}
          onCloseSplit={() => {
            setSplitOrientation(null);
            setSecondaryTabPath(null);
            setActivePaneId('primary');
          }}
        />

        {isSideBarOpen ? (
          activeModule === 'search' ? (
            <SearchPanel
              workspace={workspace}
              folderScope={searchFolderScope}
              focusNonce={searchFocusNonce}
              replaceOpenNonce={searchReplaceNonce}
              onChangeFolderScope={setSearchFolderScope}
              onOpenWorkspace={() => void handleOpenWorkspace()}
              onSelectMatch={(filePath, line, column) =>
                void handleJumpToLocation(filePath, line, column)
              }
              onReplaceCompleted={handleReplaceCompleted}
              onAuthorizeEdit={requestFolderEdit}
            />
          ) : activeModule === 'git' ? (
            <GitPanel
              workspace={workspace}
              status={gitStatus}
              isLoading={isGitLoading}
              errorMessage={gitError}
              onOpenWorkspace={() => void handleOpenWorkspace()}
              onRefreshStatus={refreshGitStatus}
              onSelectFile={(path) => void handleOpenFile(path)}
              onRefreshWorkspace={refreshWorkspaceTree}
              onFilesModified={handleGitFilesModified}
              onAuthorizeEdit={requestFolderEdit}
              onNotify={notify}
            />
          ) : (
            <SideBar
              workspace={workspace}
              fileTree={fileTree}
              activeFilePath={activeTabPath}
              outlineSymbols={activeSymbols}
              clipboard={explorerClipboard}
              createRequest={createRequest}
              focusNonce={explorerFocusNonce}
              onOpenWorkspace={() => void handleOpenWorkspace()}
              onRefreshTree={() => {
                void refreshWorkspaceTree();
                void refreshGitStatus();
              }}
              onSelectFile={(path, focusEditor = true) => {
                setSkipEditorFocusPath(
                  focusEditor || path === activeTabPath ? null : path,
                );
                void handleOpenFile(path);
              }}
              onSelectSymbol={(line, column) => {
                if (!activeTabPath) return;
                void handleJumpToLocation(activeTabPath, line, column);
              }}
              onCreateFile={handleCreateFile}
              onCreateDirectory={handleCreateDirectory}
              onRenameEntry={handleRenameEntry}
              onDeleteEntry={handleDeleteEntry}
              onSetClipboard={setExplorerClipboard}
              onPasteToDirectory={handlePasteToDirectory}
              onOpenInTerminal={handleOpenInTerminal}
              onFindInFolder={handleFindInFolder}
              onOpenContainingFolder={handleOpenContainingFolder}
              onResizeWidth={setSidebarWidth}
            />
          )
        ) : null}

        <div
          ref={centerStackRef}
          className={`center-stack${isBottomPanelResizing ? ' is-resizing-bottom-panel' : ''}`}
        >
          <div className={`workbench-main${isSettingsOpen ? ' has-settings-panel' : ''}`}>
          <div className="editor-view-slot editor-column">
            <EditorArea
              splitOrientation={splitOrientation}
              activePaneId={activePaneId}
              secondaryTabPath={secondaryTabPath}
              onSetActivePaneId={setActivePaneId}
              onSetSecondaryTabPath={setSecondaryTabPath}
              workspacePath={workspace ? workspace.path : null}
              tabs={openTabs}
              pinnedTabPaths={pinnedTabPaths}
              activeTabPath={activeTabPath}
              htmlPreviewRequest={htmlPreviewRequest}
              skipEditorFocusPath={skipEditorFocusPath}
              themePreference={themePreference}
              editorSettings={settings.editor}
              saveMode={saveMode}
              conflict={activeTabPath ? conflictsByPath[activeTabPath] ?? null : null}
              externalDiff={externalDiff}
              diagnostics={activeDiagnostics}
              lspStatusesByPath={lspStatusesByPath}
              onLspRequestError={(path, message) =>
                setLspStatusesByPath((previous) => {
                  const current = previous[path];
                  if (!current) return previous;
                  return { ...previous, [path]: { ...current, message } };
                })
              }
              symbols={activeSymbols}
              jumpTarget={jumpTarget}
              actionRequest={editorActionRequest}
              pathMigrations={pathMigrations}
              sessionRestore={sessionRestore}
              onSessionPositionsChange={handleSessionPositionsChange}
              onSelectTab={setActiveTabPath}
              onCloseTab={handleCloseTab}
              onTogglePinTab={handleTogglePinTab}
              onCloseOtherTabs={handleCloseOtherTabs}
              onCloseAllTabs={handleCloseAllTabs}
              onDirtyChange={handleDirtyChange}
              onDocumentChange={handleDocumentChange}
              onSaveTab={(path, content) => void handleSaveTab(path, content)}
              onResolveConflict={(path, action) =>
                void handleResolveConflict(path, action)
              }
              onOpenExternalDiff={(path) => void handleOpenExternalDiff(path)}
              onCloseExternalDiff={() => setExternalDiff(null)}
              onSaveConflictCopy={(path) => {
                setActiveTabPath(path);
                void handleSaveAs();
              }}
              onCursorChange={(line, column) => setCursorPosition({ line, column })}
              onJumpToLocation={(filePath, line, column) =>
                void handleJumpToLocation(filePath, line, column)
              }
              onShowDefinitionLocations={handleShowDefinitionLocations}
              onOpenWorkspace={() => void handleOpenWorkspace()}
              recentProjects={recentProjects}
              onOpenRecentProject={(path) => void handleOpenRecentProject(path)}
              onCreateWelcomeFile={() => workspace ? handleTriggerCreate('file') : void handleOpenWorkspace()}
              onOpenWelcomeTerminal={() => { setIsBottomPanelOpen(true); setBottomPanelTab('terminal'); }}
              onOpenWelcomeSettings={handleOpenSettings}
              onOpenWelcomePalette={() => setIsPaletteOpen(true)}
              onToggleWelcomeSidebar={() => setIsSideBarOpen((open) => !open)}
            />
          </div>

          {isSettingsOpen ? (
            <div className="settings-panel-slot">
              <SettingsModal
                settings={settings}
                saveMode={saveMode}
                onChangeSaveMode={handleSaveModeChange}
                onSaveSettings={handleSaveSettings}
                onClose={() => setIsSettingsOpen(false)}
                trustedFolders={trustedFolderPaths}
                onRevokeTrustedFolder={revokeTrustedFolder}
              />
            </div>
          ) : null}
          </div>

          {isBottomPanelOpen ? (
            <div className="bottom-panel-region">
              <div
                className={`bottom-panel-splitter${isBottomPanelResizing ? ' is-dragging' : ''}`}
                role="separator"
                aria-orientation="horizontal"
                aria-label="Ubah tinggi panel terminal"
                aria-valuemin={120}
                aria-valuemax={Math.max(120, Math.min(
                  (centerStackRef.current?.clientHeight ?? window.innerHeight) * 0.75,
                  (centerStackRef.current?.clientHeight ?? window.innerHeight) - 125,
                ))}
                aria-valuenow={bottomPanelHeight}
                aria-valuetext={`${Math.round(bottomPanelHeight)} piksel`}
                tabIndex={0}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.preventDefault();
                  bottomPanelDragRef.current = {
                    pointerId: event.pointerId,
                    startY: event.clientY,
                    startHeight: bottomPanelHeight,
                  };
                  event.currentTarget.setPointerCapture(event.pointerId);
                  setIsBottomPanelResizing(true);
                }}
                onPointerMove={(event) => {
                  const drag = bottomPanelDragRef.current;
                  if (!drag || drag.pointerId !== event.pointerId) return;
                  const availableHeight = centerStackRef.current?.clientHeight ?? window.innerHeight;
                  const maximum = Math.max(120, Math.min(availableHeight * 0.75, availableHeight - 125));
                  const nextHeight = drag.startHeight + drag.startY - event.clientY;
                  setBottomPanelHeight(Math.min(maximum, Math.max(120, nextHeight)));
                }}
                onPointerUp={(event) => {
                  if (bottomPanelDragRef.current?.pointerId !== event.pointerId) return;
                  bottomPanelDragRef.current = null;
                  setIsBottomPanelResizing(false);
                  if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                    event.currentTarget.releasePointerCapture(event.pointerId);
                  }
                }}
                onPointerCancel={() => {
                  bottomPanelDragRef.current = null;
                  setIsBottomPanelResizing(false);
                }}
                onLostPointerCapture={() => {
                  bottomPanelDragRef.current = null;
                  setIsBottomPanelResizing(false);
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                  event.preventDefault();
                  const availableHeight = centerStackRef.current?.clientHeight ?? window.innerHeight;
                  const maximum = Math.max(120, Math.min(availableHeight * 0.75, availableHeight - 125));
                  const delta = event.key === 'ArrowUp' ? 16 : -16;
                  setBottomPanelHeight((height) => Math.min(maximum, Math.max(120, height + delta)));
                }}
              />
              <div className="bottom-panel-slot" style={{ height: bottomPanelHeight }}>
                <BottomPanel
              workspacePath={workspace ? workspace.path : null}
              themePreference={themePreference}
              terminalSettings={settings.terminal}
              activeTab={bottomPanelTab}
              diagnostics={allDiagnostics}
              activeFilePath={activeTabPath}
              lspStatus={activeLspStatus}
              commandRequest={terminalCommandRequest}
              onCommandSent={(id) => setTerminalCommandRequest((current) => current?.id === id ? null : current)}
              onCommandError={(message) => notify('Perintah terminal gagal', 'error', message)}
              terminalFocusNonce={terminalFocusNonce}
              terminalFocusSessionId={terminalFocusSessionId}
              onSelectTab={setBottomPanelTab}
              onSelectDiagnostic={(filePath, line, column) =>
                void handleJumpToLocation(filePath, line, column)
              }
              onClosePanel={() => setIsBottomPanelOpen(false)}
                />
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <StatusBar
        workspaceName={workspace ? workspace.name : null}
        activeFilePath={activeDocument?.path ?? null}
        gitBranch={activeGitBranch}
        gitChangeCount={gitChangeCount}
        sessionType={runtimeEnv.sessionType}
        desktopEnvironment={runtimeEnv.desktopEnvironment}
        language={activeDocument ? activeDocument.language : 'Plain Text'}
        lineEnding={lineEnding}
        cursorLine={cursorPosition.line}
        cursorColumn={cursorPosition.column}
        errorCount={diagnosticCounts.errors}
        warningCount={diagnosticCounts.warnings}
        saveMode={saveMode}
        themePreference={themePreference}
        onOpenWorkspace={() => void handleOpenWorkspace()}
        onOpenGit={() => {
          setActiveModule('git');
          setIsSideBarOpen(true);
          void refreshGitStatus();
        }}
        onOpenProblems={() => {
          setIsBottomPanelOpen(true);
          setBottomPanelTab('problems');
        }}
        onToggleSaveMode={handleToggleSaveMode}
        onCycleTheme={handleCycleTheme}
      />

      <CommandPalette
        isOpen={isPaletteOpen}
        actions={paletteActions}
        onClose={() => setIsPaletteOpen(false)}
      />

      {folderEditGate ? (
        <AgentGate
          title={folderEditGate.title}
          description={folderEditGate.description}
          decision={folderEditDecision}
          defaultScope="once"
          reversible
          surfaceColor="var(--surface-sidebar)"
          color="var(--gb-fg)"
          folderColor="var(--gb-yellow)"
          width={500}
          radius={24}
          duration={280}
          onDecision={handleFolderEditDecision}
          onClose={closeFolderEditGate}
        />
      ) : null}

      {workspaceTrustGate ? (
        <AgentGate
          title="Percayai folder ini?"
          description={`Folder ${workspaceTrustGate.name} belum dipercaya.`}
          trustFolderName={workspaceTrustGate.name}
          trustFolderPath={workspaceTrustGate.path}
          defaultScope="once"
          reversible={false}
          surfaceColor="#2f2e32"
          color="#e6e4e8"
          folderColor="#dfc28c"
          width={460}
          radius={24}
          duration={180}
          onDecision={handleWorkspaceTrustDecision}
          onClose={closeWorkspaceTrustGate}
        />
      ) : null}

      {symbolPickerMode ? <SymbolPicker
        mode={symbolPickerMode}
        items={symbolPickerItems}
        onSelect={(item) => { setSymbolPickerMode(null); void handleJumpToLocation(item.filePath, item.line, item.column); }}
        onClose={() => setSymbolPickerMode(null)}
      /> : null}

      {isRecentProjectsOpen ? (
        <RecentProjectsModal
          feedbackMessage={recentProjectFeedback}
          onOpenProject={handleOpenRecentProject}
          onClose={() => setIsRecentProjectsOpen(false)}
        />
      ) : null}
    </div>
  );
}

export function App() {
  return <ToastProvider><AppContent /></ToastProvider>;
}
