import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  Folder,
  ReplaceAll,
  RotateCw,
  WholeWord,
  X,
} from 'lucide-react';
import {
  FileSearchResult,
  replaceInWorkspace,
  searchInWorkspace,
  WorkspaceRoot,
} from '../lib/ipc';
import { GruvboxFileIcon } from './GruvboxFileIcon';

interface SearchPanelProps {
  workspace: WorkspaceRoot | null;
  folderScope: string;
  focusNonce: number;
  replaceOpenNonce?: number;
  onChangeFolderScope: (folderPath: string) => void;
  onOpenWorkspace: () => void;
  onSelectMatch: (filePath: string, line: number, column: number) => void;
  onReplaceCompleted: (modifiedFiles: string[]) => Promise<void>;
  onAuthorizeEdit: (folderPath: string, title: string, run: () => Promise<void>) => Promise<boolean>;
}

function getParentFolderLabel(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? '' : filePath.slice(0, idx);
}

function renderHighlightedLine(
  lineText: string,
  matchStart: number,
  matchEnd: number,
) {
  const chars = Array.from(lineText);
  const safeStart = Math.max(0, Math.min(matchStart, chars.length));
  const safeEnd = Math.max(safeStart, Math.min(matchEnd, chars.length));

  const before = chars.slice(0, safeStart).join('');
  const matched = chars.slice(safeStart, safeEnd).join('');
  const after = chars.slice(safeEnd).join('');

  return (
    <span className="search-match-text">
      <span>{before}</span>
      <mark className="search-highlight">{matched}</mark>
      <span>{after}</span>
    </span>
  );
}

export function SearchPanel({
  workspace,
  folderScope,
  focusNonce,
  replaceOpenNonce = 0,
  onChangeFolderScope,
  onOpenWorkspace,
  onSelectMatch,
  onReplaceCompleted,
  onAuthorizeEdit,
}: SearchPanelProps) {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [isReplaceOpen, setIsReplaceOpen] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);

  const [results, setResults] = useState<FileSearchResult[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);
  const [isTruncated, setIsTruncated] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>({});
  const [confirmReplaceAll, setConfirmReplaceAll] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const queryRef = useRef(query);
  queryRef.current = query;
  const requestSeqRef = useRef(0);

  useEffect(() => {
    if (!workspace) {
      setResults([]);
      setTotalMatches(0);
      setIsTruncated(false);
      setConfirmReplaceAll(false);
      setStatusNotice(null);
      return;
    }

    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }, 10);
    return () => window.clearTimeout(timer);
  }, [focusNonce, workspace]);

  useEffect(() => {
    if (!workspace || !replaceOpenNonce) return;
    setIsReplaceOpen(true);

    const timer = window.setTimeout(() => {
      if (queryRef.current) {
        replaceInputRef.current?.focus();
        replaceInputRef.current?.select();
      } else {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    }, 25);
    return () => window.clearTimeout(timer);
  }, [replaceOpenNonce, workspace]);

  const executeSearch = useCallback(async () => {
    if (!workspace || !query) {
      setResults([]);
      setTotalMatches(0);
      setIsTruncated(false);
      setIsSearching(false);
      return;
    }

    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    setIsSearching(true);

    try {
      const response = await searchInWorkspace({
        query,
        folderPath: folderScope.trim() || undefined,
        caseSensitive,
        wholeWord,
      });

      if (requestSeqRef.current !== seq) return;
      setResults(response.files);
      setTotalMatches(response.totalMatches);
      setIsTruncated(response.truncated);
      setStatusNotice(null);
    } catch (err) {
      if (requestSeqRef.current !== seq) return;
      const msg =
        typeof err === 'object' && err !== null && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Pencarian gagal dijalankan.';
      setResults([]);
      setTotalMatches(0);
      setIsTruncated(false);
      setStatusNotice(msg);
    } finally {
      if (requestSeqRef.current === seq) {
        setIsSearching(false);
      }
    }
  }, [caseSensitive, folderScope, query, wholeWord, workspace]);

  useEffect(() => {
    setConfirmReplaceAll(false);
    const debounceId = window.setTimeout(() => {
      void executeSearch();
    }, 180);
    return () => window.clearTimeout(debounceId);
  }, [executeSearch]);

  const handleReplaceAll = async () => {
    if (!workspace || !query || totalMatches === 0) return;
    setConfirmReplaceAll(false);

    try {
      const result: { current?: { totalReplacements: number; modifiedFiles: string[] } } = {};
      const allowed = await onAuthorizeEdit(folderScope.trim(), 'Ganti semua teks', async () => {
        const response = await replaceInWorkspace(
          {
            query,
            folderPath: folderScope.trim() || undefined,
            caseSensitive,
            wholeWord,
          },
          replacement,
        );
        result.current = response;
        await onReplaceCompleted(response.modifiedFiles);
      });
      if (!allowed || !result.current) return;
      await executeSearch();
      setStatusNotice(
        `Mengganti ${result.current.totalReplacements} kecocokan di ${result.current.modifiedFiles.length} berkas.`,
      );
    } catch (err) {
      const msg =
        typeof err === 'object' && err !== null && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Penggantian teks gagal dijalankan.';
      setStatusNotice(msg);
    }
  };

  const toggleFileCollapse = (filePath: string) => {
    setCollapsedFiles((prev) => ({
      ...prev,
      [filePath]: !prev[filePath],
    }));
  };

  return (
    <aside className="sidebar" aria-label="Search">
      <div className="sidebar-header">
        <span>Search</span>
        {workspace ? (
          <div className="sidebar-header-actions">
            <button
              type="button"
              className="icon-btn"
              onClick={() => void executeSearch()}
              disabled={!query}
              aria-label="Segarkan Hasil Pencarian"
              title="Segarkan Hasil Pencarian"
            >
              <RotateCw size={13} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                setQuery('');
                setReplacement('');
                setConfirmReplaceAll(false);
                setStatusNotice(null);
              }}
              disabled={!query && !replacement}
              aria-label="Bersihkan Pencarian"
              title="Bersihkan Pencarian"
            >
              <X size={14} />
            </button>
          </div>
        ) : null}
      </div>

      {workspace ? (
        <>
          <div className="search-form">
            <div className="search-main-row">
              <button
                type="button"
                className="search-expand-btn"
                onClick={() => setIsReplaceOpen((prev) => !prev)}
                aria-expanded={isReplaceOpen}
                aria-label="Toggle Replace (Ctrl+Shift+H)"
                title="Toggle Replace (Ctrl+Shift+H)"
              >
                {isReplaceOpen ? (
                  <ChevronDown size={14} />
                ) : (
                  <ChevronRight size={14} />
                )}
              </button>

              <div className="search-inputs-stack">
                <div className="search-input-box">
                  <input
                    ref={searchInputRef}
                    type="text"
                    className="search-input"
                    value={query}
                    placeholder="Cari teks di proyek..."
                    aria-label="Cari teks di proyek"
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        void executeSearch();
                      }
                    }}
                  />
                  <div className="search-input-toggles">
                    <button
                      type="button"
                      className={`search-toggle-btn ${
                        caseSensitive ? 'is-active' : ''
                      }`}
                      onClick={() => setCaseSensitive((prev) => !prev)}
                      aria-pressed={caseSensitive}
                      aria-label="Match Case"
                      title="Match Case"
                    >
                      <CaseSensitive size={14} />
                    </button>
                    <button
                      type="button"
                      className={`search-toggle-btn ${
                        wholeWord ? 'is-active' : ''
                      }`}
                      onClick={() => setWholeWord((prev) => !prev)}
                      aria-pressed={wholeWord}
                      aria-label="Match Whole Word"
                      title="Match Whole Word"
                    >
                      <WholeWord size={14} />
                    </button>
                  </div>
                </div>

                {isReplaceOpen ? (
                  <div className="search-replace-row">
                    <div className="search-input-box">
                      <input
                        ref={replaceInputRef}
                        type="text"
                        className="search-input"
                        value={replacement}
                        placeholder="Ganti dengan..."
                        aria-label="Ganti dengan"
                        onChange={(event) => setReplacement(event.target.value)}
                      />
                    </div>
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={!query || totalMatches === 0}
                      onClick={() => setConfirmReplaceAll(true)}
                      aria-label="Replace All"
                      title="Replace All"
                    >
                      <ReplaceAll size={15} />
                    </button>
                  </div>
                ) : null}
              </div>
            </div>

            <div className="search-folder-row">
              <label className="search-folder-label" htmlFor="search-folder-scope">
                <Folder size={13} />
                <span>Folder Target</span>
              </label>
              <div className="search-input-box">
                <input
                  id="search-folder-scope"
                  type="text"
                  className="search-input"
                  value={folderScope}
                  placeholder="Semua folder workspace (mis. src/components)"
                  onChange={(event) => onChangeFolderScope(event.target.value)}
                />
                {folderScope ? (
                  <button
                    type="button"
                    className="search-toggle-btn"
                    onClick={() => onChangeFolderScope('')}
                    aria-label="Hapus Filter Folder"
                    title="Cari di Seluruh Workspace"
                  >
                    <X size={13} />
                  </button>
                ) : null}
              </div>
            </div>
          </div>

          {confirmReplaceAll ? (
            <div className="sidebar-notice" role="alert">
              <span>
                Ganti <strong>{totalMatches}</strong> kecocokan di{' '}
                <strong>{results.length}</strong> berkas?
              </span>
              <div className="sidebar-notice-actions">
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => setConfirmReplaceAll(false)}
                >
                  Batal
                </button>
                <button
                  type="button"
                  className="primary-action-btn"
                  onClick={() => void handleReplaceAll()}
                >
                  Ganti Semua
                </button>
              </div>
            </div>
          ) : null}

          {statusNotice ? (
            <div className="sidebar-notice" role="status">
              <span>{statusNotice}</span>
              <div className="sidebar-notice-actions">
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => setStatusNotice(null)}
                >
                  Tutup
                </button>
              </div>
            </div>
          ) : null}

          {query ? (
            <div className="search-summary-bar">
              {isSearching
                ? 'Memindai berkas...'
                : `${totalMatches} hasil di ${results.length} berkas${
                    isTruncated ? ' (dibatasi 2000)' : ''
                  }`}
            </div>
          ) : null}

          <div className="sidebar-content">
            {!query ? (
              <div className="sidebar-empty-hint">
                {folderScope
                  ? `Ketik kata kunci untuk mencari di dalam "${folderScope}".`
                  : 'Ketik kata kunci untuk mencari di seluruh berkas proyek (Ctrl+Shift+F).'}
              </div>
            ) : !isSearching && results.length === 0 ? (
              <div className="sidebar-empty-hint">
                Tidak ada kecocokan ditemukan.
              </div>
            ) : (
              results.map((fileGroup) => {
                const isCollapsed = Boolean(collapsedFiles[fileGroup.filePath]);
                const parentLabel = getParentFolderLabel(fileGroup.filePath);

                return (
                  <div key={fileGroup.filePath} className="search-file-group">
                    <button
                      type="button"
                      className="search-file-header"
                      onClick={() => toggleFileCollapse(fileGroup.filePath)}
                      aria-expanded={!isCollapsed}
                      title={fileGroup.filePath}
                    >
                      <span className="tree-chevron">
                        {isCollapsed ? (
                          <ChevronRight size={14} />
                        ) : (
                          <ChevronDown size={14} />
                        )}
                      </span>
                      <GruvboxFileIcon fileName={fileGroup.fileName} size={15} />
                      <span className="search-file-name">{fileGroup.fileName}</span>
                      {parentLabel ? (
                        <span className="search-file-dir">{parentLabel}</span>
                      ) : null}
                      <span className="search-count-badge">
                        {fileGroup.matches.length}
                      </span>
                    </button>

                    {!isCollapsed
                      ? fileGroup.matches.map((item, idx) => (
                          <button
                            key={`${item.filePath}-${item.line}-${item.column}-${idx}`}
                            type="button"
                            className="search-match-row"
                            onClick={() =>
                              onSelectMatch(item.filePath, item.line, item.column)
                            }
                            title={`Ln ${item.line}, Col ${item.column}`}
                          >
                            <span className="search-match-line">{item.line}</span>
                            {renderHighlightedLine(
                              item.lineText,
                              item.matchStart,
                              item.matchEnd,
                            )}
                          </button>
                        ))
                      : null}
                  </div>
                );
              })
            )}
          </div>
        </>
      ) : (
        <div className="sidebar-content">
          <div className="rh-card">
            <div className="card-subtitle">Search</div>
            <span>Buka folder proyek terlebih dahulu untuk mencari teks.</span>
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
    </aside>
  );
}
