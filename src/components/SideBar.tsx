import { useEffect, useMemo, useRef, useState } from 'react';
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
  writeClipboardText,
} from '../lib/ipc';
import { GruvboxFileIcon, GruvboxFolderIcon } from './GruvboxFileIcon';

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

  const inlineInputRef = useRef<HTMLInputElement | null>(null);
  const treeContainerRef = useRef<HTMLDivElement | null>(null);
  const copyFeedbackTimerRef = useRef<number | null>(null);
  const lastCreateRequestIdRef = useRef<number | null>(null);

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
    const timer = window.setTimeout(() => {
      const input = inlineInputRef.current;
      if (!input) return;
      input.focus();
      if (inlineDraft.mode === 'rename') {
        const dotIdx = inlineDraft.value.lastIndexOf('.');
        if (dotIdx > 0) {
          input.setSelectionRange(0, dotIdx);
        } else {
          input.select();
        }
      }
    }, 10);
    return () => window.clearTimeout(timer);
  }, [inlineDraft]);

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
    if (kind === 'directory') toggleDirectory(path);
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

    if (event.key === 'ArrowRight' && currentNode?.kind === 'directory') {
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
        toggleDirectory(currentNode.path);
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

  const renderNodes = (nodes: FileNode[], depth = 0) => {
    return nodes.map((node) => {
      const paddingLeft = 12 + depth * 14;
      const isRenamingThis =
        inlineDraft?.mode === 'rename' && inlineDraft.targetNode?.path === node.path;

      if (isRenamingThis) {
        return <div key={node.path}>{renderInlineInputRow(depth)}</div>;
      }

      const isCut = clipboard?.mode === 'cut' && clipboard.path === node.path;

      if (node.kind === 'directory') {
        const isExpanded = Boolean(expandedDirs[node.path]);
        const isSelected = selectedPaths.has(node.path);
        const isCreatingInsideThis =
          inlineDraft &&
          inlineDraft.mode !== 'rename' &&
          inlineDraft.parentDir === node.path;

        return (
          <div key={node.path}>
            <button
              type="button"
              className={`tree-row ${isSelected ? 'is-selected' : ''} ${
                isCut ? 'is-cut' : ''
              }`}
              aria-selected={isSelected}
              aria-expanded={isExpanded}
              style={{ paddingLeft }}
              onClick={(event) => handleTreeItemClick(event, node.path, node.kind)}
              onContextMenu={(event) => openItemContextMenu(event, node)}
            >
              <span className="tree-chevron">
                {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </span>
              <GruvboxFolderIcon folderName={node.name} isOpen={isExpanded} size={20} emblemSize={35} />
              <span className="tree-label">{node.name}</span>
            </button>

            {isExpanded ? (
              <>
                {isCreatingInsideThis ? renderInlineInputRow(depth + 1) : null}
                {node.children ? renderNodes(node.children, depth + 1) : null}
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
          className={`tree-row ${isSelected ? 'is-selected' : ''} ${isCut ? 'is-cut' : ''}`}
          aria-selected={isSelected}
          style={{ paddingLeft: paddingLeft + 18 }}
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

  return (
    <aside className="sidebar" aria-label="Explorer">
      <div className="sidebar-header">
        <span>Explorer</span>
        {workspace ? (
          <div className="sidebar-header-actions">
            <button
              type="button"
              className="icon-btn"
              onClick={() => beginCreate('file', null)}
              aria-label="File Baru"
              title="File Baru (Ctrl+N)"
            >
              <FilePlus size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => beginCreate('directory', null)}
              aria-label="Folder Baru"
              title="Folder Baru (Ctrl+Shift+N)"
            >
              <FolderPlus size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onRefreshTree}
              aria-label="Segarkan Explorer"
              title="Segarkan Explorer"
            >
              <RefreshCw size={13} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setExpandedDirs({})}
              aria-label="Tutup semua folder"
              title="Tutup Semua Folder"
            >
              <FolderMinus size={14} />
            </button>
          </div>
        ) : null}
      </div>

      {workspace ? (
        <>
          <button
            type="button"
            className="sidebar-section-header"
            onClick={() => setIsRootExpanded((prev) => !prev)}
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
            className="sidebar-content"
            tabIndex={0}
            onKeyDown={handleTreeKeyDown}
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
