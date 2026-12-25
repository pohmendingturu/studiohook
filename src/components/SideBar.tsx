import { useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FilePlus,
  FolderMinus,
  FolderPlus,
  RefreshCw,
} from 'lucide-react';
import {
  DocumentSymbolNode,
  FileNode,
  WorkspaceRoot,
  startNativeFileDrag,
  writeClipboardText,
} from '../lib/ipc';
import { GruvboxFileIcon, GruvboxFolderIcon } from './GruvboxFileIcon';
import { useToast } from './ToastProvider';

export type SaveMode = 'manual' | 'afterDelay';

export interface ExplorerClipboard {
  mode: 'copy' | 'cut';
  path: string;
  name: string;
  kind: 'file' | 'directory';
}

export interface CreateEntryRequest {
  id: number;
  kind: 'file' | 'directory';
}

interface SideBarProps {
  workspace: WorkspaceRoot | null;
  fileTree: FileNode[];
  activeFilePath: string | null;
  outlineSymbols: DocumentSymbolNode[];
  clipboard: ExplorerClipboard | null;
  createRequest: CreateEntryRequest | null;
  focusNonce?: number;
  onOpenWorkspace: () => void;
  onRefreshTree: () => void;
  onSelectFile: (filePath: string, focusEditor?: boolean) => void;
  onSelectSymbol: (line: number, column: number) => void;
  onCreateFile: (relativePath: string) => Promise<void>;
  onCreateDirectory: (relativePath: string) => Promise<void>;
  onRenameEntry: (oldPath: string, newPath: string) => Promise<string>;
  onDeleteEntry: (targetPath: string) => Promise<void>;
  onSetClipboard: (item: ExplorerClipboard) => void;
  onPasteToDirectory: (targetDirPath: string) => Promise<void>;
  onOpenInTerminal: (relativeDirPath: string) => void;
  onFindInFolder: (relativeDirPath: string) => void;
  onOpenContainingFolder: (targetPath?: string) => void;
  onResizeWidth: (width: number) => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  target: FileNode | null;
}

interface InlineDraftState {
  mode: 'create-file' | 'create-directory' | 'rename';
  parentDir: string;
  targetNode: FileNode | null;
  value: string;
}

function getParentDirectory(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx === -1 ? '' : relPath.slice(0, idx);
}

function dropZoneOf(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  return target.closest<HTMLElement>('[data-drop-dir]');
}

type DndDiagnosticDetails = Record<string, string | number | boolean | null>;

function logDnd(phase: string, details: DndDiagnosticDetails = {}): void {
  if (import.meta.env.DEV) console.debug('[dnd]', phase, details);
}

function describeMoveError(name: string, error: unknown): string {
  const raw = typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : 'Operasi tidak berhasil.';
  return raw.includes('ALREADY_EXISTS') || raw.toLowerCase().includes('sudah digunakan di folder tersebut')
    ? `Nama "${name}" sudah ada di folder tujuan.`
    : `${name}: ${raw}`;
}

function joinRelativePath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

function findNodeByPath(nodes: FileNode[], targetPath: string): FileNode | null {
  for (const node of nodes) {
    if (node.path === targetPath) return node;
    if (node.children) {
      const found = findNodeByPath(node.children, targetPath);
      if (found) return found;
    }
  }
  return null;
}

function isDisplayOnlyDirectory(node: FileNode | null | undefined): boolean {
  return node?.kind === 'directory' &&
    ['node_modules', 'dist', 'target', '.next', '__pycache__'].includes(node.name);
}

function isDisplayOnlyPlaceholder(node: FileNode, nodes: FileNode[]): boolean {
  if (isDisplayOnlyDirectory(node)) return (node.children?.length ?? 0) === 0;
  const parent = findNodeByPath(nodes, getParentDirectory(node.path));
  return isDisplayOnlyDirectory(parent);
}

function flattenVisibleNodes(
  nodes: FileNode[],
  expandedDirs: Record<string, boolean>,
): FileNode[] {
  const result: FileNode[] = [];
  for (const node of nodes) {
    result.push(node);
    if (node.kind === 'directory' && expandedDirs[node.path] && node.children) {
      result.push(...flattenVisibleNodes(node.children, expandedDirs));
    }
  }
  return result;
}

function formatSymbolKindShort(kind: string): string {
  switch (kind) {
    case 'function':
      return 'fn';
    case 'method':
      return 'mth';
    case 'struct':
      return 'str';
    case 'enum':
      return 'enm';
    case 'trait':
      return 'trt';
    case 'impl':
      return 'imp';
    case 'interface':
      return 'ifc';
    case 'class':
      return 'cls';
    case 'type':
      return 'typ';
    case 'constant':
      return 'cst';
    case 'module':
      return 'mod';
    default:
      return 'var';
  }
}

export function SideBar({
  workspace,
  fileTree,
  activeFilePath,
  outlineSymbols,
  clipboard,
  createRequest,
  focusNonce = 0,
  onOpenWorkspace,
  onRefreshTree,
  onSelectFile,
  onSelectSymbol,
  onCreateFile,
  onCreateDirectory,
  onRenameEntry,
  onDeleteEntry,
  onSetClipboard,
  onPasteToDirectory,
  onOpenInTerminal,
  onFindInFolder,
  onOpenContainingFolder,
  onResizeWidth,
}: SideBarProps) {
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({
    src: true,
  });
  const [isRootExpanded, setIsRootExpanded] = useState(true);
  const [isOutlineExpanded, setIsOutlineExpanded] = useState(true);
  const [selectedPath, setSelectedPath] = useState<string | null>(activeFilePath);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(
    () => new Set(activeFilePath ? [activeFilePath] : []),
  );
  const [anchorPath, setAnchorPath] = useState<string | null>(activeFilePath);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [inlineDraft, setInlineDraft] = useState<InlineDraftState | null>(null);
  const [pendingDeleteNode, setPendingDeleteNode] = useState<FileNode | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [dropDir, setDropDir] = useState<string | null>(null);
  const lastDragTargetRef = useRef<string | null>(null);

  const inlineInputRef = useRef<HTMLInputElement | null>(null);
  const treeContainerRef = useRef<HTMLDivElement | null>(null);
  const draggedPathsRef = useRef<string[]>([]);
  const dropHandledRef = useRef(false);
  const internalDragActiveRef = useRef(false);
  const dragPreviewNodeRef = useRef<HTMLDivElement | null>(null);
  const dragPreviewTimerRef = useRef<number | null>(null);
  const { notify } = useToast();
  const copyFeedbackTimerRef = useRef<number | null>(null);
  const lastCreateRequestIdRef = useRef<number | null>(null);
  const resizePointerRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);

  useEffect(() => () => {
    if (dragPreviewTimerRef.current !== null) window.clearTimeout(dragPreviewTimerRef.current);
    dragPreviewNodeRef.current?.remove();
    if (copyFeedbackTimerRef.current !== null) window.clearTimeout(copyFeedbackTimerRef.current);
  }, []);

  useEffect(() => {
    if (activeFilePath) {
      setSelectedPath(activeFilePath);
      setSelectedPaths(new Set([activeFilePath]));
      setAnchorPath(activeFilePath);
    }
  }, [activeFilePath]);

  useEffect(() => {
    if (!workspace || !focusNonce) return;
    const timer = window.setTimeout(() => {
      treeContainerRef.current?.focus();
    }, 10);
    return () => window.clearTimeout(timer);
  }, [focusNonce, workspace]);

  useEffect(() => {
    if (!inlineDraft) return;
    const draftMode = inlineDraft.mode;
    const initialRenameName = inlineDraft.targetNode?.name ?? '';
    const timer = window.setTimeout(() => {
      const input = inlineInputRef.current;
      if (!input) return;
      input.focus();
      if (draftMode === 'rename') {
        const dotIdx = initialRenameName.lastIndexOf('.');
        if (dotIdx > 0) {
          input.setSelectionRange(0, dotIdx);
        } else {
          input.select();
        }
      }
    }, 10);
    return () => window.clearTimeout(timer);
  }, [inlineDraft?.mode, inlineDraft?.targetNode?.path, inlineDraft?.parentDir]);

  useEffect(() => {
    if (!contextMenu) return;
    const handleCloseMenu = () => setContextMenu(null);
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setContextMenu(null);
      }
    };
    const handleTreeScroll = () => setContextMenu(null);
    const treeContainer = treeContainerRef.current;
    window.addEventListener('click', handleCloseMenu);
    window.addEventListener('keydown', handleEsc);
    window.addEventListener('scroll', handleTreeScroll, true);
    treeContainer?.addEventListener('scroll', handleTreeScroll, { passive: true });
    return () => {
      window.removeEventListener('click', handleCloseMenu);
      window.removeEventListener('keydown', handleEsc);
      window.removeEventListener('scroll', handleTreeScroll, true);
      treeContainer?.removeEventListener('scroll', handleTreeScroll);
    };
  }, [contextMenu]);

  useEffect(
    () => () => {
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current);
      }
    },
    [],
  );

  const resolveTargetDirectory = (target: FileNode | null): string => {
    if (!target) {
      if (!selectedPath) return '';
      const selectedNode = findNodeByPath(fileTree, selectedPath);
      if (!selectedNode) return getParentDirectory(selectedPath);
      return selectedNode.kind === 'directory'
        ? selectedNode.path
        : getParentDirectory(selectedNode.path);
    }
    return target.kind === 'directory' ? target.path : getParentDirectory(target.path);
  };

  const beginCreate = (kind: 'file' | 'directory', target: FileNode | null = null) => {
    if (!workspace) return;
    const parentDir = resolveTargetDirectory(target);
    setIsRootExpanded(true);
    if (parentDir) {
      setExpandedDirs((prev) => ({ ...prev, [parentDir]: true }));
    }
    setFeedbackError(null);
    setPendingDeleteNode(null);
    setInlineDraft({
      mode: kind === 'file' ? 'create-file' : 'create-directory',
      parentDir,
      targetNode: null,
      value: '',
    });
  };

  useEffect(() => {
    if (!createRequest || !workspace) return;
    if (lastCreateRequestIdRef.current === createRequest.id) return;
    lastCreateRequestIdRef.current = createRequest.id;
    beginCreate(createRequest.kind, null);
  }, [createRequest, workspace]);

  const beginRename = (node: FileNode) => {
    setFeedbackError(null);
    setPendingDeleteNode(null);
    setInlineDraft({
      mode: 'rename',
      parentDir: getParentDirectory(node.path),
      targetNode: node,
      value: node.name,
    });
  };

  const commitInlineDraft = async () => {
    if (!inlineDraft) return;
    const trimmed = inlineDraft.value.trim();
    if (!trimmed || trimmed.includes('/') || trimmed.includes('\\')) {
      setInlineDraft(null);
      return;
    }

    const nextRelPath = joinRelativePath(inlineDraft.parentDir, trimmed);
    const draftSnapshot = inlineDraft;
    setInlineDraft(null);

    try {
      setFeedbackError(null);
      if (draftSnapshot.mode === 'create-file') {
        await onCreateFile(nextRelPath);
        selectSinglePath(nextRelPath);
      } else if (draftSnapshot.mode === 'create-directory') {
        await onCreateDirectory(nextRelPath);
        setExpandedDirs((prev) => ({ ...prev, [nextRelPath]: true }));
        selectSinglePath(nextRelPath);
      } else if (draftSnapshot.mode === 'rename' && draftSnapshot.targetNode) {
        if (nextRelPath === draftSnapshot.targetNode.path) return;
        const renamedPath = await onRenameEntry(
          draftSnapshot.targetNode.path,
          nextRelPath,
        );
        selectSinglePath(renamedPath);
      }
    } catch (err) {
      const msg =
        typeof err === 'object' && err !== null && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Operasi berkas gagal dijalankan.';
      setFeedbackError(msg);
    }
  };

  const copyPathToSystemClipboard = async (relPath: string, full: boolean) => {
    if (!workspace) return;
    const relativePath = relPath.replace(/^[\\/]+/, '').replace(/[\\/]+/g, '/');
    const workspacePath = workspace.path.replace(/[\\/]+$/, '');
    const text = full
      ? relativePath
        ? `${workspacePath}/${relativePath}`
        : workspacePath
      : relativePath || '.';
    try {
      await writeClipboardText(text);
    } catch {
      setFeedbackError('Gagal menyalin path ke clipboard.');
    }
  };

  const copySelectedPaths = async (full: boolean, fallbackPath: string) => {
    if (!workspace) return;
    const paths = visiblePaths.filter((path) => selectedPaths.has(path));
    const orderedPaths = paths.length > 0 ? paths : [fallbackPath];
    const rootPath = workspace.path.replace(/[\\/]+$/, '');
    const copied = orderedPaths.map((path) => {
      const relativePath = path.replace(/^[\\/]+/, '').replace(/[\\/]+/g, '/');
      return full
        ? relativePath ? `${rootPath}/${relativePath}` : rootPath
        : relativePath || '.';
    });

    try {
      await writeClipboardText(copied.join('\n'));
      setFeedbackError(null);
      setCopyFeedback(copied.length === 1 ? 'Path disalin.' : `${copied.length} path disalin.`);
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current);
      }
      copyFeedbackTimerRef.current = window.setTimeout(() => {
        setCopyFeedback(null);
        copyFeedbackTimerRef.current = null;
      }, 1800);
    } catch {
      setCopyFeedback(null);
      setFeedbackError('Gagal menyalin path ke clipboard.');
    }
  };

  const toggleDirectory = (dirPath: string) => {
    setExpandedDirs((prev) => ({
      ...prev,
      [dirPath]: !prev[dirPath],
    }));
  };

  const visibleNodes = useMemo(
    () => (isRootExpanded ? flattenVisibleNodes(fileTree, expandedDirs) : []),
    [isRootExpanded, fileTree, expandedDirs],
  );
  const visiblePaths = useMemo(() => visibleNodes.map((node) => node.path), [visibleNodes]);

  const selectAllVisiblePaths = () => {
    const allVisible = new Set(visiblePaths);
    setSelectedPaths(allVisible);
    const focusedPath = selectedPath && allVisible.has(selectedPath)
      ? selectedPath
      : visiblePaths[0] ?? null;
    setSelectedPath(focusedPath);
    setAnchorPath(focusedPath);
  };

  useEffect(() => {
    const handleExplorerSelectAll = (event: KeyboardEvent) => {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.shiftKey ||
        event.altKey ||
        event.key.toLowerCase() !== 'a'
      ) {
        return;
      }

      const container = treeContainerRef.current;
      const activeElement = document.activeElement;
      const isEditable = (element: EventTarget | null) =>
        element instanceof HTMLElement &&
        Boolean(element.closest('input, textarea, [contenteditable="true"], .cm-editor, .xterm'));

      if (
        !container ||
        !(activeElement instanceof Node) ||
        !container.contains(activeElement) ||
        isEditable(event.target) ||
        isEditable(activeElement)
      ) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      selectAllVisiblePaths();
    };

    window.addEventListener('keydown', handleExplorerSelectAll, true);
    return () => window.removeEventListener('keydown', handleExplorerSelectAll, true);
  }, [selectedPath, visiblePaths]);

  const selectSinglePath = (path: string) => {
    setSelectedPath(path);
    setSelectedPaths(new Set([path]));
    setAnchorPath(path);
  };

  const handleTreeItemClick = (
    event: React.MouseEvent<HTMLButtonElement>,
    path: string,
    kind: FileNode['kind'],
    canExpand = true,
  ) => {
    treeContainerRef.current?.focus({ preventScroll: true });
    setSelectedPath(path);
    if (event.shiftKey) {
      const anchor = anchorPath ?? selectedPath ?? path;
      const anchorIndex = visiblePaths.indexOf(anchor);
      const targetIndex = visiblePaths.indexOf(path);
      if (anchorIndex >= 0 && targetIndex >= 0) {
        const start = Math.min(anchorIndex, targetIndex);
        const end = Math.max(anchorIndex, targetIndex);
        setSelectedPaths(new Set(visiblePaths.slice(start, end + 1)));
      } else {
        setSelectedPaths(new Set([path]));
        setAnchorPath(path);
      }
      return;
    }

    if (event.ctrlKey) {
      setSelectedPaths((current) => {
        const next = new Set(current);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        return next;
      });
      setAnchorPath(path);
      return;
    }

    setSelectedPaths(new Set([path]));
    setAnchorPath(path);
    if (kind === 'directory' && canExpand) toggleDirectory(path);
    else onSelectFile(path, false);
  };

  const openItemContextMenu = (
    event: React.MouseEvent<HTMLButtonElement>,
    node: FileNode,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    if (!selectedPaths.has(node.path)) selectSinglePath(node.path);
    setContextMenu({
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - 272)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - 428)),
      target: node,
    });
  };

  const handleTreeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === 'a' &&
      !(event.target instanceof HTMLElement &&
        event.target.closest('input, textarea, [contenteditable="true"], .cm-editor, .xterm'))
    ) {
      event.preventDefault();
      event.stopPropagation();
      selectAllVisiblePaths();
      return;
    }

    if (!workspace || inlineDraft) return;

    const currentNode = selectedPath ? findNodeByPath(fileTree, selectedPath) : null;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (visiblePaths.length === 0) return;
      const idx = visiblePaths.indexOf(selectedPath ?? '');
      const nextIdx = idx < 0 ? 0 : Math.min(visiblePaths.length - 1, idx + 1);
      selectSinglePath(visiblePaths[nextIdx]);
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (visiblePaths.length === 0) return;
      const idx = visiblePaths.indexOf(selectedPath ?? '');
      const prevIdx = idx <= 0 ? 0 : idx - 1;
      selectSinglePath(visiblePaths[prevIdx]);
      return;
    }

    if (
      event.key === 'ArrowRight' &&
      currentNode?.kind === 'directory' &&
      !isDisplayOnlyPlaceholder(currentNode, fileTree)
    ) {
      event.preventDefault();
      if (!expandedDirs[currentNode.path]) {
        setExpandedDirs((prev) => ({ ...prev, [currentNode.path]: true }));
      }
      return;
    }

    if (event.key === 'ArrowLeft' && currentNode) {
      event.preventDefault();
      if (currentNode.kind === 'directory' && expandedDirs[currentNode.path]) {
        setExpandedDirs((prev) => ({ ...prev, [currentNode.path]: false }));
      } else {
        const parent = getParentDirectory(currentNode.path);
        if (parent) selectSinglePath(parent);
      }
      return;
    }

    if (event.key === 'Enter' && currentNode) {
      event.preventDefault();
      if (currentNode.kind === 'directory') {
        if (!isDisplayOnlyPlaceholder(currentNode, fileTree)) toggleDirectory(currentNode.path);
      } else {
        onSelectFile(currentNode.path);
      }
      return;
    }

    if (event.key === 'F2' && currentNode) {
      event.preventDefault();
      beginRename(currentNode);
      return;
    }

    if (event.key === 'Delete' && currentNode) {
      event.preventDefault();
      setPendingDeleteNode(currentNode);
      return;
    }

    if (
      event.shiftKey &&
      event.altKey &&
      !event.ctrlKey &&
      event.key.toLowerCase() === 'f'
    ) {
      event.preventDefault();
      onFindInFolder(resolveTargetDirectory(currentNode));
      return;
    }

    if (
      event.ctrlKey &&
      event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'r'
    ) {
      event.preventDefault();
      onOpenContainingFolder(currentNode?.path);
      return;
    }

    if (
      event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === 'c' &&
      currentNode
    ) {
      event.preventDefault();
      onSetClipboard({
        mode: 'copy',
        path: currentNode.path,
        name: currentNode.name,
        kind: currentNode.kind,
      });
      return;
    }

    if (
      event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === 'x' &&
      currentNode
    ) {
      event.preventDefault();
      onSetClipboard({
        mode: 'cut',
        path: currentNode.path,
        name: currentNode.name,
        kind: currentNode.kind,
      });
      return;
    }

    if (
      event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === 'v' &&
      clipboard
    ) {
      event.preventDefault();
      const targetDir = resolveTargetDirectory(currentNode);
      void onPasteToDirectory(targetDir);
      return;
    }

    if (
      event.ctrlKey &&
      event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'c' &&
      currentNode
    ) {
      event.preventDefault();
      void copyPathToSystemClipboard(currentNode.path, true);
      return;
    }

    if (
      event.ctrlKey &&
      event.altKey &&
      event.shiftKey &&
      event.key.toLowerCase() === 'c' &&
      currentNode
    ) {
      event.preventDefault();
      void copyPathToSystemClipboard(currentNode.path, false);
    }
  };

  const normalizeRelativePath = (path: string) =>
    path.replace(/\\/g, '/').split('/').filter((part) => part && part !== '.').join('/');

  const pathParent = (path: string) => {
    const normalized = normalizeRelativePath(path);
    return normalized.slice(0, Math.max(0, normalized.lastIndexOf('/')));
  };

  const toFileUri = (absolutePath: string) => {
    const normalized = absolutePath.replace(/\\/g, '/');
    return `file://${normalized.split('/').map((part) => encodeURIComponent(part)).join('/')}`;
  };

  const handleEntryDragStart = (event: ReactDragEvent<HTMLButtonElement>, node: FileNode) => {
    if (!workspace || inlineDraft) {
      logDnd('start-cancel', { hasWorkspace: Boolean(workspace), inlineDraft: Boolean(inlineDraft) });
      event.preventDefault();
      return;
    }
    const draggedPath = normalizeRelativePath(node.path);
    const candidates = (selectedPaths.has(draggedPath) ? [...selectedPaths] : [draggedPath])
      .map(normalizeRelativePath)
      .filter((path, index, paths) => path.length > 0 && paths.indexOf(path) === index);
    const normalizedPaths = candidates.filter(
      (path) => !candidates.some((other) => other !== path && path.startsWith(`${other}/`)),
    );
    draggedPathsRef.current = normalizedPaths;
    dropHandledRef.current = false;
    internalDragActiveRef.current = true;
    lastDragTargetRef.current = null;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-studiohook-path', JSON.stringify(normalizedPaths));
    event.dataTransfer.setData(
      'text/uri-list',
      `${normalizedPaths.map((path) => toFileUri(`${workspace.path.replace(/\/+$/, '')}/${path}`)).join('\r\n')}\r\n`,
    );
    const preview = document.createElement('div');
    preview.className = 'explorer-dnd-preview';
    if (normalizedPaths.length > 1) {
      const stack = document.createElement('span');
      stack.className = 'explorer-dnd-preview__stack';
      stack.setAttribute('aria-hidden', 'true');
      stack.textContent = '▤';
      const count = document.createElement('span');
      count.className = 'explorer-dnd-preview__count';
      count.textContent = String(normalizedPaths.length);
      const label = document.createElement('span');
      label.className = 'explorer-dnd-preview__label';
      label.textContent = `${normalizedPaths.length} item`;
      preview.append(stack, count, label);
    } else {
      const label = document.createElement('span');
      label.className = 'explorer-dnd-preview__label';
      label.textContent = node.name;
      preview.append(label);
    }
    document.body.append(preview);
    dragPreviewNodeRef.current = preview;
    event.dataTransfer.setDragImage(preview, 18, 18);
    if (dragPreviewTimerRef.current !== null) window.clearTimeout(dragPreviewTimerRef.current);
    dragPreviewTimerRef.current = window.setTimeout(() => {
      preview.remove();
      if (dragPreviewNodeRef.current === preview) dragPreviewNodeRef.current = null;
      dragPreviewTimerRef.current = null;
    }, 0);
    logDnd('start', { count: normalizedPaths.length, mode: 'internal+external-fallback' });
  };

  const handleEntryDragEnd = (event: ReactDragEvent<HTMLButtonElement>) => {
    const wasHandled = dropHandledRef.current;
    const hadExplorerTarget = lastDragTargetRef.current !== null;
    if (internalDragActiveRef.current && !wasHandled && hadExplorerTarget && event.dataTransfer.dropEffect === 'none') {
      notify(
        'Drop tidak diterima',
        'warning',
        'Folder tujuan menolak pemindahan. Periksa izin folder atau konflik nama.',
      );
      logDnd('cancel', { reason: 'explorer-drop-not-accepted', hadExplorerTarget });
    }
    logDnd('end', { handled: wasHandled, hadExplorerTarget, dropEffect: event.dataTransfer.dropEffect });
    setDropDir(null);
    internalDragActiveRef.current = false;
    draggedPathsRef.current = [];
    lastDragTargetRef.current = null;
    if (dragPreviewTimerRef.current !== null) window.clearTimeout(dragPreviewTimerRef.current);
    dragPreviewNodeRef.current?.remove();
    dragPreviewNodeRef.current = null;
    dragPreviewTimerRef.current = null;
  };

  const moveEntries = async (sourcePaths: string[], targetDir: string) => {
    const normalizedTarget = normalizeRelativePath(targetDir);
    const uniqueSources = [...new Set(sourcePaths.map(normalizeRelativePath).filter(Boolean))];
    const movablePaths: string[] = [];
    let rejectedSelf = 0;
    let rejectedDescendant = 0;
    let alreadyAtTarget = 0;
    for (const sourcePath of uniqueSources) {
      if (sourcePath === normalizedTarget) {
        rejectedSelf += 1;
      } else if (normalizedTarget.startsWith(`${sourcePath}/`)) {
        rejectedDescendant += 1;
      } else if (pathParent(sourcePath) === normalizedTarget) {
        alreadyAtTarget += 1;
      } else {
        movablePaths.push(sourcePath);
      }
    }
    if (movablePaths.length === 0) {
      const reason = uniqueSources.length === 0 ? 'Item yang diseret tidak ditemukan.'
        : rejectedSelf > 0 ? 'Folder tidak dapat dipindahkan ke dirinya sendiri.'
        : rejectedDescendant > 0 ? 'Folder tidak dapat dipindahkan ke dalam turunannya sendiri.'
          : 'Item sudah berada di folder tujuan.';
      logDnd('drop-rejected', { reason: uniqueSources.length === 0 ? 'empty-source' : rejectedSelf > 0 ? 'self' : rejectedDescendant > 0 ? 'descendant' : 'already-at-target', count: uniqueSources.length });
      notify('Pemindahan dibatalkan', 'warning', reason);
      return;
    }

    const movedPaths: string[] = [];
    const failures: string[] = [];
    logDnd('ipc-move-start', { count: movablePaths.length });
    for (const sourcePath of movablePaths) {
      const name = sourcePath.slice(sourcePath.lastIndexOf('/') + 1);
      try {
        const movedPath = normalizeRelativePath(
          await onRenameEntry(sourcePath, joinRelativePath(normalizedTarget, name)),
        );
        if (movedPath === sourcePath) {
          failures.push(`${name}: akses edit belum diberikan atau aksi dibatalkan.`);
          logDnd('ipc-move', { ok: false, reason: 'cancelled-or-not-authorized' });
          continue;
        }
        movedPaths.push(movedPath);
        logDnd('ipc-move', { ok: true });
      } catch (error) {
        failures.push(describeMoveError(name, error));
        logDnd('ipc-move', { ok: false, errorType: error instanceof Error ? 'Error' : typeof error });
      }
    }
    if (movedPaths.length > 0) {
      await onRefreshTree();
      setSelectedPath(movedPaths[movedPaths.length - 1]);
      setSelectedPaths(new Set(movedPaths));
      setAnchorPath(movedPaths[0]);
    }
    if (failures.length > 0 || rejectedSelf > 0 || rejectedDescendant > 0 || alreadyAtTarget > 0) {
      notify(
        movedPaths.length > 0 ? 'Sebagian item gagal dipindahkan' : 'Pemindahan dibatalkan',
        'warning',
        [
          ...failures.slice(0, 3),
          rejectedSelf ? `${rejectedSelf} item ditolak: target adalah item itu sendiri.` : '',
          rejectedDescendant ? `${rejectedDescendant} item ditolak: target berada di dalam item.` : '',
          alreadyAtTarget ? `${alreadyAtTarget} item sudah berada di folder tujuan.` : '',
        ].filter(Boolean).join(' · '),
      );
    } else if (movedPaths.length > 0) {
      notify(
        `${movedPaths.length} ${movedPaths.length === 1 ? 'item' : 'item'} dipindahkan`,
        'success',
        `Tujuan: ${normalizedTarget || 'root workspace'}`,
      );
    }
  };

  const handleTreeDragEnter = (event: ReactDragEvent<HTMLElement>) => {
    if (!internalDragActiveRef.current) return;
    const zone = dropZoneOf(event.target);
    if (!zone || !event.currentTarget.contains(zone)) return;
    const dir = zone.dataset.dropDir ?? '';
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    if (lastDragTargetRef.current !== dir) {
      lastDragTargetRef.current = dir;
      setDropDir(dir);
      logDnd('dragover', { targetChanged: true });
    }
  };

  const handleTreeDragOver = (event: ReactDragEvent<HTMLElement>) => {
    if (!internalDragActiveRef.current) return;
    const zone = dropZoneOf(event.target);
    if (!zone || !event.currentTarget.contains(zone)) return;
    const dir = zone.dataset.dropDir ?? '';
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    if (lastDragTargetRef.current !== dir) {
      lastDragTargetRef.current = dir;
      setDropDir(dir);
      logDnd('dragover', { targetChanged: true });
    }
  };

  const handleTreeDragLeave = (event: ReactDragEvent<HTMLElement>) => {
    event.stopPropagation();
    const zone = event.currentTarget;
    const relatedTarget = event.relatedTarget;
    if (relatedTarget instanceof Node && zone.contains(relatedTarget)) return;
    const dropZone = dropZoneOf(event.target) ?? (zone.hasAttribute('data-drop-dir') ? zone : null);
    if (!dropZone) return;
    const dir = dropZone.dataset.dropDir ?? '';
    setDropDir((current) => current === dir ? null : current);
    if (lastDragTargetRef.current === dir) lastDragTargetRef.current = null;
  };

  const handleTreeDrop = (event: ReactDragEvent<HTMLElement>) => {
    const zone = dropZoneOf(event.target);
    if (!internalDragActiveRef.current) {
      logDnd('drop-early-return', { reason: 'inactive', targetFound: Boolean(zone) });
      return;
    }
    if (dropHandledRef.current) {
      event.preventDefault();
      event.stopPropagation();
      logDnd('drop-early-return', { reason: 'already-handled', targetFound: Boolean(zone) });
      return;
    }
    if (!zone || !event.currentTarget.contains(zone)) {
      event.preventDefault();
      event.stopPropagation();
      dropHandledRef.current = true;
      setDropDir(null);
      logDnd('drop-early-return', { reason: 'target-null' });
      notify('Drop tidak diterima', 'warning', 'Lepaskan item di atas folder atau area root Explorer.');
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const dir = zone.dataset.dropDir ?? '';
    dropHandledRef.current = true;
    setDropDir(null);
    const sources = [...draggedPathsRef.current];
    const selfDrop = sources.some((source) => source === dir);
    const descendantDrop = sources.some((source) => dir.startsWith(`${source}/`));
    if (selfDrop || descendantDrop) {
      logDnd('drop-early-return', { reason: selfDrop ? 'self-drop' : 'descendant-drop', count: sources.length });
    } else {
      logDnd('drop', { count: sources.length, targetFound: true });
    }
    void moveEntries(sources, dir);
  };

  const renderInlineInputRow = (depth: number) => {
    if (!inlineDraft) return null;
    const paddingLeft = 12 + depth * 14 + 18;
    return (
      <div className="tree-inline-row" style={{ paddingLeft }}>
        {inlineDraft.mode === 'create-directory' ? (
          <GruvboxFolderIcon folderName={inlineDraft.value || 'folder'} isOpen={false} size={20} emblemSize={35} />
        ) : (
          <GruvboxFileIcon fileName={inlineDraft.value || 'file.txt'} size={15} />
        )}
        <input
          ref={inlineInputRef}
          type="text"
          className="tree-inline-input"
          value={inlineDraft.value}
          placeholder={
            inlineDraft.mode === 'create-directory' ? 'Nama folder...' : 'Nama berkas...'
          }
          onChange={(event) =>
            setInlineDraft((prev) => (prev ? { ...prev, value: event.target.value } : null))
          }
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void commitInlineDraft();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              setInlineDraft(null);
            }
          }}
          onBlur={() => void commitInlineDraft()}
        />
      </div>
    );
  };

  const renderNodes = (nodes: FileNode[], depth = 0, insideDisplayOnly = false) => {
    return nodes.map((node) => {
      const paddingLeft = 12 + depth * 14;
      const isRenamingThis =
        inlineDraft?.mode === 'rename' && inlineDraft.targetNode?.path === node.path;

      if (isRenamingThis) {
        return <div key={node.path}>{renderInlineInputRow(depth)}</div>;
      }

      const isCut = clipboard?.mode === 'cut' && clipboard.path === node.path;

      if (node.kind === 'directory') {
        const displayOnlyParent = isDisplayOnlyDirectory(node);
        const displayOnly = insideDisplayOnly || displayOnlyParent;
        const canExpand = displayOnlyParent
          ? (node.children?.length ?? 0) > 0
          : !insideDisplayOnly;
        const isExpanded = canExpand && Boolean(expandedDirs[node.path]);
        const isSelected = selectedPaths.has(node.path);
        const isCreatingInsideThis =
          inlineDraft &&
          inlineDraft.mode !== 'rename' &&
          inlineDraft.parentDir === node.path;

        return (
          <div
            key={node.path}
            data-drop-dir={node.path}
            onDragEnter={handleTreeDragEnter}
            onDragOver={handleTreeDragOver}
            onDragLeave={handleTreeDragLeave}
            onDrop={handleTreeDrop}
          >
            <button
              type="button"
              draggable={!inlineDraft}
              data-entry-path={node.path}
              className={`tree-row ${isSelected ? 'is-selected' : ''} ${displayOnly ? 'is-display-only' : ''} ${
                isCut ? 'is-cut' : ''
              } ${dropDir === node.path ? 'is-drop-target' : ''}`}
              aria-selected={isSelected}
              aria-expanded={canExpand ? isExpanded : undefined}
              style={{ paddingLeft }}
              title={displayOnly && !canExpand ? 'Isi folder ini tidak dimuat otomatis' : undefined}
              onDragStart={(event) => handleEntryDragStart(event, node)}
              onDragEnd={handleEntryDragEnd}
              onClick={(event) => handleTreeItemClick(event, node.path, node.kind, canExpand)}
              onContextMenu={(event) => openItemContextMenu(event, node)}
            >
              {displayOnly ? <span className="tree-chevron tree-chevron--placeholder" aria-hidden="true" /> : (
                <span className="tree-chevron">
                  {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </span>
              )}
              <GruvboxFolderIcon folderName={node.name} isOpen={isExpanded} size={20} emblemSize={35} />
              <span className="tree-label">{node.name}</span>
            </button>

            {isExpanded ? (
              <>
                {isCreatingInsideThis ? renderInlineInputRow(depth + 1) : null}
                {node.children ? renderNodes(node.children, depth + 1, displayOnly) : null}
              </>
            ) : null}
          </div>
        );
      }

      const isSelected = selectedPaths.has(node.path);
      return (
        <button
          key={node.path}
          type="button"
          draggable={!inlineDraft}
          data-entry-path={node.path}
          className={`tree-row ${isSelected ? 'is-selected' : ''} ${isCut ? 'is-cut' : ''}`}
          data-drop-dir={getParentDirectory(node.path)}
          aria-selected={isSelected}
          style={{ paddingLeft: paddingLeft + 18 }}
          onDragStart={(event) => handleEntryDragStart(event, node)}
          onDragEnd={handleEntryDragEnd}
          onClick={(event) => handleTreeItemClick(event, node.path, node.kind)}
          onContextMenu={(event) => openItemContextMenu(event, node)}
        >
          <GruvboxFileIcon fileName={node.name} size={15} />
          <span className="tree-label">{node.name}</span>
        </button>
      );
    });
  };

  const renderOutlineItems = (symbols: DocumentSymbolNode[], depth = 0) => {
    return symbols.map((symbol, index) => {
      const paddingLeft = 12 + depth * 12;
      const key = `${symbol.kind}-${symbol.name}-${symbol.startLine}-${index}`;
      return (
        <div key={key}>
          <button
            type="button"
            className="outline-row"
            style={{ paddingLeft }}
            onClick={() => onSelectSymbol(symbol.startLine, symbol.startColumn)}
            title={`${symbol.kind}: ${symbol.name} (Ln ${symbol.startLine})`}
          >
            <span className={`outline-kind-badge is-${symbol.kind}`}>
              {formatSymbolKindShort(symbol.kind)}
            </span>
            <span className="outline-label">{symbol.name}</span>
            <span className="outline-line">:{symbol.startLine}</span>
          </button>
          {symbol.children.length > 0
            ? renderOutlineItems(symbol.children, depth + 1)
            : null}
        </div>
      );
    });
  };

  const contextTarget = contextMenu?.target ?? null;
  const getNativeDragPaths = (fallbackPath: string): string[] => {
    if (!workspace) return [];
    const selectedVisible = visiblePaths.filter((path) => selectedPaths.has(path));
    const candidates = (selectedVisible.includes(fallbackPath) ? selectedVisible : [fallbackPath])
      .map(normalizeRelativePath)
      .filter((path, index, paths) => path.length > 0 && paths.indexOf(path) === index);
    const normalized = candidates.filter(
      (path) => !candidates.some((other) => other !== path && path.startsWith(`${other}/`)),
    );
    const root = workspace.path.replace(/[\\/]+$/, '');
    return normalized.map((path) => `${root}/${path}`);
  };
  const handleNativeDragPointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
    fallbackPath: string,
  ) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    const absolutePaths = getNativeDragPaths(fallbackPath);
    if (absolutePaths.length === 0) {
      notify('Tidak ada item untuk diseret', 'warning');
      return;
    }
    const itemCount = absolutePaths.length;
    void startNativeFileDrag(absolutePaths, (payload) => {
      setContextMenu(null);
      if (payload.result === 'Dropped') {
        notify(
          itemCount === 1 ? 'Berkas diserahkan' : `${itemCount} item diserahkan`,
          'success',
          'Aplikasi tujuan menerima operasi drag.',
        );
      }
    }).catch(() => {
      notify('Drag ke aplikasi lain gagal', 'error', 'Coba ulangi dari menu konteks Explorer.');
    });
  };
  const projectName = workspace?.name ?? 'Project';
  const projectInitials = projectName.trim().split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toLocaleUpperCase('id') ?? '').join('').slice(0, 2) || 'PR';
  const handleResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizePointerRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: event.currentTarget.parentElement?.getBoundingClientRect().width ?? 226,
    };
  };
  const handleResizePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = resizePointerRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    onResizeWidth(Math.max(180, Math.min(420, drag.startWidth + event.clientX - drag.startX)));
  };
  const handleResizePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (resizePointerRef.current?.pointerId !== event.pointerId) return;
    resizePointerRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return (
    <aside className="sidebar" aria-label="Explorer">
      <div className="sidebar-header">
        <button type="button" className="sidebar-project-picker" onClick={onOpenWorkspace} title="Pilih atau buka Workspace">
          <span className="project-initial-chip" aria-hidden="true">{projectInitials}</span>
          <span>{projectName}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
        {workspace ? (
          <div className="sidebar-header-actions">
            <button
              type="button"
              className="icon-btn"
              onClick={() => beginCreate('file', null)}
              aria-label="New File"
              title="New File (Ctrl+N)"
            >
              <FilePlus size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => beginCreate('directory', null)}
              aria-label="New Folder"
              title="New Folder (Ctrl+Shift+N)"
            >
              <FolderPlus size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onRefreshTree}
              aria-label="Refresh Explorer"
              title="Refresh Explorer"
            >
              <RefreshCw size={13} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setExpandedDirs({})}
              aria-label="Collapse All"
              title="Collapse All"
            >
              <FolderMinus size={14} />
            </button>
          </div>
        ) : null}
      </div>

      <div
        className="sidebar-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Ubah lebar Explorer"
        tabIndex={0}
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerEnd}
        onPointerCancel={handleResizePointerEnd}
        onKeyDown={(event) => {
          const width = event.currentTarget.parentElement?.getBoundingClientRect().width ?? 226;
          if (event.key === 'ArrowLeft') onResizeWidth(Math.max(180, width - 10));
          if (event.key === 'ArrowRight') onResizeWidth(Math.min(420, width + 10));
        }}
      />

      {workspace ? (
        <>
          <button
            type="button"
            data-drop-dir=""
            className={`sidebar-section-header${dropDir === '' ? ' is-drop-target-root' : ''}`}
            onClick={() => setIsRootExpanded((prev) => !prev)}
            onDragEnter={handleTreeDragEnter}
            onDragOver={handleTreeDragOver}
            onDragLeave={handleTreeDragLeave}
            onDrop={handleTreeDrop}
            onContextMenu={(event) => {
              event.preventDefault();
              setSelectedPath(null);
              setSelectedPaths(new Set());
              setAnchorPath(null);
              setContextMenu({
                x: Math.min(event.clientX, window.innerWidth - 260),
                y: Math.min(event.clientY, window.innerHeight - 320),
                target: null,
              });
            }}
            aria-expanded={isRootExpanded}
          >
            <span className="sidebar-section-title">
              {isRootExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <span>{workspace.name}</span>
            </span>
          </button>

          {pendingDeleteNode ? (
            <div className="sidebar-notice" role="alert">
              <span>
                Hapus permanen <strong>{pendingDeleteNode.name}</strong>?
              </span>
              <div className="sidebar-notice-actions">
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => setPendingDeleteNode(null)}
                >
                  Batal
                </button>
                <button
                  type="button"
                  className="danger-btn"
                  onClick={() => {
                    const target = pendingDeleteNode;
                    setPendingDeleteNode(null);
                    void onDeleteEntry(target.path);
                  }}
                >
                  Hapus
                </button>
              </div>
            </div>
          ) : null}

          {feedbackError ? (
            <div className="sidebar-notice" role="status">
              <span>{feedbackError}</span>
              <div className="sidebar-notice-actions">
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => setFeedbackError(null)}
                >
                  Tutup
                </button>
              </div>
            </div>
          ) : null}

          {copyFeedback ? (
            <div className="sidebar-copy-feedback" role="status" aria-live="polite">
              {copyFeedback}
            </div>
          ) : null}

          <div
            ref={treeContainerRef}
            data-drop-dir=""
            className={`sidebar-content${dropDir === '' ? ' is-drop-target-root' : ''}`}
            tabIndex={0}
            onKeyDown={handleTreeKeyDown}
            onDragEnter={handleTreeDragEnter}
            onDragOver={handleTreeDragOver}
            onDragLeave={handleTreeDragLeave}
            onDrop={handleTreeDrop}
            onContextMenu={(event) => {
              event.preventDefault();
              setSelectedPath(null);
              setSelectedPaths(new Set());
              setAnchorPath(null);
              setContextMenu({
                x: Math.min(event.clientX, window.innerWidth - 260),
                y: Math.min(event.clientY, window.innerHeight - 300),
                target: null,
              });
            }}
          >
            {isRootExpanded ? (
              <>
                {inlineDraft &&
                inlineDraft.mode !== 'rename' &&
                inlineDraft.parentDir === ''
                  ? renderInlineInputRow(0)
                  : null}
                {renderNodes(fileTree)}
              </>
            ) : null}
          </div>

          <div className="sidebar-pane-block">
            <button
              type="button"
              className="sidebar-section-header is-sub-section"
              onClick={() => setIsOutlineExpanded((prev) => !prev)}
              aria-expanded={isOutlineExpanded}
            >
              <span className="sidebar-section-title">
                {isOutlineExpanded ? (
                  <ChevronDown size={14} />
                ) : (
                  <ChevronRight size={14} />
                )}
                <span>Outline</span>
              </span>
            </button>

            {isOutlineExpanded ? (
              <div className="outline-list">
                {outlineSymbols.length > 0 ? (
                  renderOutlineItems(outlineSymbols)
                ) : (
                  <div className="sidebar-empty-hint">
                    {activeFilePath
                      ? 'Tidak ada simbol struktur pada berkas ini.'
                      : 'Buka berkas Rust atau TypeScript untuk melihat Outline.'}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </>
      ) : (
        <div className="sidebar-content">
          <div className="rh-card">
            <div className="card-subtitle">Workspace</div>
            <span>Belum ada folder workspace yang dibuka.</span>
            <button
              type="button"
              className="primary-action-btn"
              onClick={onOpenWorkspace}
            >
              Buka Folder Proyek
            </button>
          </div>
        </div>
      )}

      {contextMenu ? (
        <div
          className="context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          role="menu"
          onClick={(event) => event.stopPropagation()}
        >
          {contextTarget?.kind === 'file' ? (
            <button
              type="button"
              role="menuitem"
              className="context-menu-item"
              onClick={() => {
                setContextMenu(null);
                onSelectFile(contextTarget.path);
              }}
            >
              <span>Open File</span>
              <span className="shortcut-hint">Enter</span>
            </button>
          ) : null}

          <button
            type="button"
            role="menuitem"
            className="context-menu-item"
            onClick={() => {
              const target = contextTarget;
              setContextMenu(null);
              beginCreate('file', target);
            }}
          >
            <span>New File...</span>
            <span className="shortcut-hint">Ctrl+N</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="context-menu-item"
            onClick={() => {
              const target = contextTarget;
              setContextMenu(null);
              beginCreate('directory', target);
            }}
          >
            <span>New Folder...</span>
            <span className="shortcut-hint">Ctrl+Shift+N</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="context-menu-item"
            onClick={() => {
              const targetDir = resolveTargetDirectory(contextTarget);
              setContextMenu(null);
              onFindInFolder(targetDir);
            }}
          >
            <span>Find in Folder...</span>
            <span className="shortcut-hint">Shift+Alt+F</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="context-menu-item"
            onClick={() => {
              const targetDir = resolveTargetDirectory(contextTarget);
              setContextMenu(null);
              onOpenInTerminal(targetDir);
            }}
          >
            <span>Open in Integrated Terminal</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="context-menu-item"
            onClick={() => {
              const targetRel = contextTarget ? contextTarget.path : undefined;
              setContextMenu(null);
              onOpenContainingFolder(targetRel);
            }}
          >
            <span>Open Containing Folder</span>
            <span className="shortcut-hint">Ctrl+Alt+R / Ctrl+K R</span>
          </button>

          <div className="context-menu-separator" />

          {contextTarget ? (
            <>
              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  onSetClipboard({
                    mode: 'cut',
                    path: contextTarget.path,
                    name: contextTarget.name,
                    kind: contextTarget.kind,
                  });
                  setContextMenu(null);
                }}
              >
                <span>Cut</span>
                <span className="shortcut-hint">Ctrl+X</span>
              </button>

              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  onSetClipboard({
                    mode: 'copy',
                    path: contextTarget.path,
                    name: contextTarget.name,
                    kind: contextTarget.kind,
                  });
                  setContextMenu(null);
                }}
              >
                <span>Copy</span>
                <span className="shortcut-hint">Ctrl+C</span>
              </button>
            </>
          ) : null}

          <button
            type="button"
            role="menuitem"
            className="context-menu-item"
            disabled={!clipboard}
            onClick={() => {
              const targetDir = resolveTargetDirectory(contextTarget);
              setContextMenu(null);
              void onPasteToDirectory(targetDir);
            }}
          >
            <span>Paste</span>
            <span className="shortcut-hint">Ctrl+V</span>
          </button>

          <div className="context-menu-separator" />

          {contextTarget ? (
            <button
              type="button"
              role="menuitem"
              className="context-menu-item"
              aria-label={`Seret ${getNativeDragPaths(contextTarget.path).length} item ke aplikasi lain`}
              title="Tahan lalu seret ke browser atau aplikasi lain"
              onPointerDown={(event) => handleNativeDragPointerDown(event, contextTarget.path)}
              onClick={(event) => event.preventDefault()}
            >
              <span>Seret ke aplikasi lain</span>
              <span className="shortcut-hint">
                {getNativeDragPaths(contextTarget.path).length} item · tahan &amp; seret
              </span>
            </button>
          ) : null}

          <button
            type="button"
            role="menuitem"
            className="context-menu-item"
            onClick={() => {
              const rel = contextTarget ? contextTarget.path : '';
              setContextMenu(null);
              void copySelectedPaths(true, rel);
            }}
          >
            <span>Copy Path</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="context-menu-item"
            onClick={() => {
              const rel = contextTarget ? contextTarget.path : '';
              setContextMenu(null);
              void copySelectedPaths(false, rel);
            }}
          >
            <span>Copy Relative Path</span>
          </button>

          {contextTarget ? (
            <>
              <div className="context-menu-separator" />

              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  const target = contextTarget;
                  setContextMenu(null);
                  beginRename(target);
                }}
              >
                <span>Rename...</span>
                <span className="shortcut-hint">F2</span>
              </button>

              <button
                type="button"
                role="menuitem"
                className="context-menu-item is-danger"
                onClick={() => {
                  const target = contextTarget;
                  setContextMenu(null);
                  setPendingDeleteNode(target);
                }}
              >
                <span>Delete Permanently</span>
                <span className="shortcut-hint">Del</span>
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}
