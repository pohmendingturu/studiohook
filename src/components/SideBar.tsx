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
  AppSettings,
  DocumentSymbolNode,
  FileNode,
  WorkspaceRoot,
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
  saveMode: SaveMode;
  settings: AppSettings;
  clipboard: ExplorerClipboard | null;
  createRequest: CreateEntryRequest | null;
  focusNonce?: number;
  onOpenWorkspace: () => void;
  onRefreshTree: () => void;
  onSelectFile: (filePath: string) => void;
  onSelectSymbol: (line: number, column: number) => void;
  onChangeSaveMode: (mode: SaveMode) => void;
  onSaveSettings: (settings: AppSettings) => Promise<void>;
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
  saveMode,
  settings,
  clipboard,
  createRequest,
  focusNonce = 0,
  onOpenWorkspace,
  onRefreshTree,
  onSelectFile,
  onSelectSymbol,
  onChangeSaveMode,
  onSaveSettings,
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
  const [isSettingsExpanded, setIsSettingsExpanded] = useState(true);
  const [selectedPath, setSelectedPath] = useState<string | null>(activeFilePath);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [inlineDraft, setInlineDraft] = useState<InlineDraftState | null>(null);
  const [pendingDeleteNode, setPendingDeleteNode] = useState<FileNode | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [settingsDraft, setSettingsDraft] = useState<AppSettings>(settings);
  const [settingsMessage, setSettingsMessage] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  const inlineInputRef = useRef<HTMLInputElement | null>(null);
  const treeContainerRef = useRef<HTMLDivElement | null>(null);
  const lastCreateRequestIdRef = useRef<number | null>(null);

  useEffect(() => {
    setSettingsDraft(settings);
  }, [settings]);

  useEffect(() => {
    if (activeFilePath) {
      setSelectedPath(activeFilePath);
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
        setContextMenu(null);
      }
    };
    window.addEventListener('click', handleCloseMenu);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('click', handleCloseMenu);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [contextMenu]);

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
        setSelectedPath(nextRelPath);
      } else if (draftSnapshot.mode === 'create-directory') {
        await onCreateDirectory(nextRelPath);
        setExpandedDirs((prev) => ({ ...prev, [nextRelPath]: true }));
        setSelectedPath(nextRelPath);
      } else if (draftSnapshot.mode === 'rename' && draftSnapshot.targetNode) {
        if (nextRelPath === draftSnapshot.targetNode.path) return;
        const renamedPath = await onRenameEntry(
          draftSnapshot.targetNode.path,
          nextRelPath,
        );
        setSelectedPath(renamedPath);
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
    const text = full
      ? relPath
        ? `${workspace.path}/${relPath}`
        : workspace.path
      : relPath || '.';
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Abaikan jika izin clipboard ditolak lingkungan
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

  const handleTreeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!workspace || inlineDraft) return;

    const currentNode = selectedPath ? findNodeByPath(fileTree, selectedPath) : null;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (visibleNodes.length === 0) return;
      const idx = visibleNodes.findIndex((n) => n.path === selectedPath);
      const nextIdx = idx < 0 ? 0 : Math.min(visibleNodes.length - 1, idx + 1);
      setSelectedPath(visibleNodes[nextIdx].path);
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (visibleNodes.length === 0) return;
      const idx = visibleNodes.findIndex((n) => n.path === selectedPath);
      const prevIdx = idx <= 0 ? 0 : idx - 1;
      setSelectedPath(visibleNodes[prevIdx].path);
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
        if (parent) setSelectedPath(parent);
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
          <GruvboxFolderIcon folderName={inlineDraft.value || 'folder'} isOpen={false} size={15} />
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
        const isSelected = selectedPath === node.path;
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
              style={{ paddingLeft }}
              onClick={() => {
                setSelectedPath(node.path);
                toggleDirectory(node.path);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setSelectedPath(node.path);
                setContextMenu({
                  x: Math.min(event.clientX, window.innerWidth - 260),
                  y: Math.min(event.clientY, window.innerHeight - 400),
                  target: node,
                });
              }}
            >
              <span className="tree-chevron">
                {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </span>
              <GruvboxFolderIcon folderName={node.name} isOpen={isExpanded} size={15} />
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

      const isSelected = selectedPath === node.path;
      return (
        <button
          key={node.path}
          type="button"
          className={`tree-row ${isSelected ? 'is-selected' : ''} ${isCut ? 'is-cut' : ''}`}
          style={{ paddingLeft: paddingLeft + 18 }}
          onClick={() => {
            setSelectedPath(node.path);
            onSelectFile(node.path);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setSelectedPath(node.path);
            setContextMenu({
              x: Math.min(event.clientX, window.innerWidth - 260),
              y: Math.min(event.clientY, window.innerHeight - 380),
              target: node,
            });
          }}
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

  const handleSaveSettings = async () => {
    setSettingsError(null);
    setSettingsMessage(null);
    try {
      await onSaveSettings(settingsDraft);
      setSettingsMessage('Pengaturan diterapkan.');
    } catch (error: unknown) {
      const message =
        typeof error === 'object' &&
        error !== null &&
        'message' in error &&
        typeof error.message === 'string'
          ? error.message
          : 'Pengaturan gagal disimpan.';
      setSettingsError(message);
    }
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

          <div
            ref={treeContainerRef}
            className="sidebar-content"
            tabIndex={0}
            onKeyDown={handleTreeKeyDown}
            onContextMenu={(event) => {
              event.preventDefault();
              setSelectedPath(null);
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

      <div className="sidebar-pane-block">
        <button
          type="button"
          className="sidebar-section-header is-sub-section"
          onClick={() => setIsSettingsExpanded((prev) => !prev)}
          aria-expanded={isSettingsExpanded}
        >
          <span className="sidebar-section-title">
            {isSettingsExpanded ? (
              <ChevronDown size={14} />
            ) : (
              <ChevronRight size={14} />
            )}
            <span>Settings</span>
          </span>
        </button>

        {isSettingsExpanded ? (
          <div className="sidebar-settings-body">
            <div className="setting-label">Mode Simpan Berkas</div>
            <div
              className="save-mode-control"
              role="radiogroup"
              aria-label="Mode Simpan Berkas"
            >
              <button
                type="button"
                role="radio"
                aria-checked={saveMode === 'manual'}
                className={`save-mode-option ${
                  saveMode === 'manual' ? 'is-active' : ''
                }`}
                onClick={() => onChangeSaveMode('manual')}
              >
                Save Manual
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={saveMode === 'afterDelay'}
                className={`save-mode-option ${
                  saveMode === 'afterDelay' ? 'is-active' : ''
                }`}
                onClick={() => onChangeSaveMode('afterDelay')}
              >
                Auto Save
              </button>
            </div>
            <div className="setting-help-text">
              {saveMode === 'afterDelay'
                ? 'Menyimpan otomatis 800 ms setelah berhenti mengetik.'
                : 'Menyimpan hanya saat menekan Ctrl+S atau tombol Simpan.'}
            </div>
            <div className="settings-group">
              <div className="settings-group-title">Tampilan</div>
              <label className="settings-field">
                <span>Tema</span>
                <select
                  aria-label="Tema warna"
                  value={settingsDraft.theme}
                  onChange={(event) => {
                    const theme = event.currentTarget.value;
                    if (theme === 'gruvbox-medium' || theme === 'gruvbox-hard') {
                      setSettingsDraft((current) => ({ ...current, theme }));
                    }
                  }}
                >
                  <option value="gruvbox-medium">Gruvbox Medium</option>
                  <option value="gruvbox-hard">Gruvbox Hard</option>
                </select>
              </label>
            </div>

            <div className="settings-group">
              <div className="settings-group-title">Editor</div>
              <label className="settings-field">
                <span>Ukuran font (13–28 px)</span>
                <input
                  type="number"
                  min={13}
                  max={28}
                  step={0.5}
                  value={settingsDraft.editor.fontSize}
                  aria-label="Ukuran font editor"
                  onChange={(event) => {
                    const fontSize = Number(event.currentTarget.value);
                    setSettingsDraft((current) => ({
                      ...current,
                      editor: { ...current.editor, fontSize },
                    }));
                  }}
                />
              </label>
              <label className="settings-field">
                <span>Keluarga font</span>
                <input
                  type="text"
                  maxLength={64}
                  value={settingsDraft.editor.fontFamily}
                  aria-label="Keluarga font editor"
                  onChange={(event) => {
                    const fontFamily = event.currentTarget.value;
                    setSettingsDraft((current) => ({
                      ...current,
                      editor: { ...current.editor, fontFamily },
                    }));
                  }}
                />
              </label>
              <label className="settings-check-field">
                <input
                  type="checkbox"
                  checked={settingsDraft.editor.ligatures}
                  onChange={(event) => {
                    const ligatures = event.currentTarget.checked;
                    setSettingsDraft((current) => ({
                      ...current,
                      editor: { ...current.editor, ligatures },
                    }));
                  }}
                />
                <span>Ligatur</span>
              </label>
              <label className="settings-field">
                <span>Ukuran tab</span>
                <select
                  aria-label="Ukuran tab editor"
                  value={settingsDraft.editor.tabSize}
                  onChange={(event) => {
                    const tabSize = Number(event.currentTarget.value);
                    setSettingsDraft((current) => ({
                      ...current,
                      editor: { ...current.editor, tabSize },
                    }));
                  }}
                >
                  {Array.from({ length: 8 }, (_, index) => index + 1).map(
                    (size) => (
                      <option key={size} value={size}>
                        {size} spasi
                      </option>
                    ),
                  )}
                </select>
              </label>
              <label className="settings-check-field">
                <input
                  type="checkbox"
                  checked={settingsDraft.editor.wordWrap}
                  onChange={(event) => {
                    const wordWrap = event.currentTarget.checked;
                    setSettingsDraft((current) => ({
                      ...current,
                      editor: { ...current.editor, wordWrap },
                    }));
                  }}
                />
                <span>Bungkus baris</span>
              </label>
            </div>

            <div className="settings-group">
              <div className="settings-group-title">Terminal</div>
              <label className="settings-field">
                <span>Ukuran font (13–28 px)</span>
                <input
                  type="number"
                  min={13}
                  max={28}
                  step={0.5}
                  value={settingsDraft.terminal.fontSize}
                  aria-label="Ukuran font terminal"
                  onChange={(event) => {
                    const fontSize = Number(event.currentTarget.value);
                    setSettingsDraft((current) => ({
                      ...current,
                      terminal: { ...current.terminal, fontSize },
                    }));
                  }}
                />
              </label>
              <label className="settings-field">
                <span>Shell</span>
                <select
                  aria-label="Shell terminal"
                  value={settingsDraft.terminal.shell}
                  onChange={(event) => {
                    const shell = event.currentTarget.value;
                    if (
                      shell === 'default' ||
                      shell === 'bash' ||
                      shell === 'zsh' ||
                      shell === 'fish' ||
                      shell === 'sh'
                    ) {
                      setSettingsDraft((current) => ({
                        ...current,
                        terminal: { ...current.terminal, shell },
                      }));
                    }
                  }}
                >
                  <option value="default">Default</option>
                  <option value="bash">Bash</option>
                  <option value="zsh">Zsh</option>
                  <option value="fish">Fish</option>
                  <option value="sh">sh</option>
                </select>
              </label>
              <div className="setting-help-text">
                Shell baru digunakan setelah terminal dimulai ulang.
              </div>
            </div>

            <div className="settings-group">
              <div className="settings-group-title">Workspace</div>
              <label className="settings-check-field">
                <input
                  type="checkbox"
                  checked={settingsDraft.workspace.restoreLastProject}
                  onChange={(event) => {
                    const restoreLastProject = event.currentTarget.checked;
                    setSettingsDraft((current) => ({
                      ...current,
                      workspace: { ...current.workspace, restoreLastProject },
                    }));
                  }}
                />
                <span>Ingat proyek terakhir</span>
              </label>
            </div>

            <button
              type="button"
              className="primary-action-btn settings-save-button"
              onClick={() => void handleSaveSettings()}
            >
              Simpan Pengaturan
            </button>
            {settingsMessage ? (
              <div className="setting-help-text" role="status">
                {settingsMessage}
              </div>
            ) : null}
            {settingsError ? (
              <div className="settings-error" role="alert">
                {settingsError}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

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
            <span className="shortcut-hint">Ctrl+Alt+R</span>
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
              void copyPathToSystemClipboard(rel, true);
            }}
          >
            <span>Copy Path</span>
            <span className="shortcut-hint">Ctrl+Alt+C</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="context-menu-item"
            onClick={() => {
              const rel = contextTarget ? contextTarget.path : '';
              setContextMenu(null);
              void copyPathToSystemClipboard(rel, false);
            }}
          >
            <span>Copy Relative Path</span>
            <span className="shortcut-hint">Ctrl+Shift+Alt+C</span>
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
