import { useEffect, useRef, useState } from 'react';
import {
  Check,
  FileCode,
  FolderOpen,
  GitBranch,
  Minus,
  Plus,
  RefreshCw,
  Undo2,
  X,
} from 'lucide-react';
import {
  gitCommit,
  gitFetch,
  gitPull,
  gitPush,
  gitGetHistory,
  GitCommitInfo,
  gitCheckoutBranch,
  gitCreateBranch,
  gitDiscardFile,
  GitFileChange,
  gitGetDiff,
  gitInitRepo,
  gitListBranches,
  gitStageAll,
  gitStageFile,
  GitStatusSummary,
  GitBranchInfo,
  gitUnstageAll,
  gitUnstageFile,
  WorkspaceRoot,
} from '../lib/ipc';
import { GruvboxFileIcon } from './GruvboxFileIcon';
import type { ToastTone } from './SwipeToast';

interface GitPanelProps {
  workspace: WorkspaceRoot | null;
  status: GitStatusSummary | null;
  isLoading: boolean;
  errorMessage: string | null;
  onOpenWorkspace: () => void;
  onRefreshStatus: () => Promise<void>;
  onSelectFile: (filePath: string) => void;
  onRefreshWorkspace: () => Promise<void>;
  onFilesModified: (modifiedPaths: string[]) => Promise<void>;
  onAuthorizeEdit: (folderPath: string, title: string, run: () => Promise<void>) => Promise<boolean>;
  onNotify?: (title: string, tone?: ToastTone, message?: string) => void;
}

interface ActiveDiffState {
  path: string;
  staged: boolean;
  content: string;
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

function formatStatusBadge(item: GitFileChange): {
  label: string;
  tone: 'is-added' | 'is-modified' | 'is-deleted' | 'is-conflict';
} {
  if (item.untracked) {
    return { label: 'U', tone: 'is-added' };
  }
  if (
    item.indexStatus === 'U' ||
    item.worktreeStatus === 'U' ||
    (item.indexStatus === 'A' && item.worktreeStatus === 'A') ||
    (item.indexStatus === 'D' && item.worktreeStatus === 'D')
  ) {
    return { label: '!', tone: 'is-conflict' };
  }
  const code = item.staged ? item.indexStatus : item.worktreeStatus;
  if (code === 'A') return { label: 'A', tone: 'is-added' };
  if (code === 'D') return { label: 'D', tone: 'is-deleted' };
  if (code === 'R') return { label: 'R', tone: 'is-modified' };
  if (code === 'C') return { label: 'C', tone: 'is-added' };
  return { label: 'M', tone: 'is-modified' };
}

export function GitPanel({
  workspace,
  status,
  isLoading,
  errorMessage,
  onOpenWorkspace,
  onRefreshStatus,
  onSelectFile,
  onRefreshWorkspace,
  onFilesModified,
  onAuthorizeEdit,
  onNotify,
}: GitPanelProps) {
  const [commitMessage, setCommitMessage] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [pendingDiscard, setPendingDiscard] = useState<GitFileChange | null>(null);
  const [activeDiff, setActiveDiff] = useState<ActiveDiffState | null>(null);
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [branchName, setBranchName] = useState('');
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [history, setHistory] = useState<GitCommitInfo[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const branchMenuRef = useRef<HTMLDivElement | null>(null);

  const refreshBranches = async () => setBranches(await gitListBranches());
  const refreshHistory = async () => setHistory(await gitGetHistory());
  useEffect(() => { void refreshBranches().catch((err: unknown) => setFeedback(extractErrorMessage(err, 'Gagal memuat branch.'))); }, [workspace?.path]);
  useEffect(() => { void refreshHistory().catch(() => setHistory([])); }, [workspace?.path]);
  const runRemote = async (action: () => Promise<void>, label: string) => {
    setRemoteBusy(true); setFeedback(null);
    try {
      if (label === 'Pull') {
        const allowed = await onAuthorizeEdit('', 'Git Pull', action);
        if (!allowed) return;
      } else {
        await action();
      }
      await Promise.all([onRefreshStatus(), refreshBranches(), refreshHistory()]);
      setFeedback(`${label} selesai.`); onNotify?.(`Git ${label} selesai`, 'success');
    }
    catch (err) { const message = extractErrorMessage(err, `${label} gagal. Periksa remote, autentikasi, upstream, atau perubahan lokal.`); setFeedback(message); onNotify?.(`Git ${label} gagal`, 'error', message); }
    finally { setRemoteBusy(false); }
  };
  useEffect(() => {
    if (!branchMenuOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setBranchMenuOpen(false); };
    const onOutside = (event: MouseEvent) => { if (!branchMenuRef.current?.contains(event.target as Node)) setBranchMenuOpen(false); };
    document.addEventListener('keydown', onKey); document.addEventListener('mousedown', onOutside);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onOutside); };
  }, [branchMenuOpen]);
  const runBranchAction = async (action: () => Promise<void>, message: string) => {
    setIsBusy(true); setFeedback(null);
    try {
      const allowed = await onAuthorizeEdit('', 'Pindah branch Git', action);
      if (!allowed) return;
      await Promise.all([onRefreshStatus(), refreshBranches()]);
      setFeedback(message);
    }
    catch (err) { setFeedback(extractErrorMessage(err, 'Operasi branch gagal. Commit atau stash perubahan lokal jika checkout terhalang.')); }
    finally { setIsBusy(false); }
  };

  useEffect(() => {
    setActiveDiff(null);
    setPendingDiscard(null);
    setFeedback(null);
  }, [workspace?.path]);

  const busy = isBusy || isLoading;

  const runGitAction = async (
    action: () => Promise<void>,
    refreshTreeAfter = false,
  ) => {
    setIsBusy(true);
    setFeedback(null);
    try {
      await action();
      await onRefreshStatus();
      if (refreshTreeAfter) {
        await onRefreshWorkspace();
      }
    } catch (err) {
      setFeedback(extractErrorMessage(err, 'Operasi Git gagal dijalankan.'));
    } finally {
      setIsBusy(false);
    }
  };

  const handleOpenDiff = async (item: GitFileChange) => {
    setFeedback(null);
    try {
      const diffText = await gitGetDiff(item.path, item.staged);
      setActiveDiff({
        path: item.path,
        staged: item.staged,
        content: diffText,
      });
    } catch (err) {
      setFeedback(extractErrorMessage(err, 'Gagal memuat diff berkas.'));
    }
  };

  const handleCommit = async () => {
    if (!commitMessage.trim() || !status || status.staged.length === 0) return;
    setIsBusy(true);
    setFeedback(null);
    try {
      const summary = await gitCommit(commitMessage);
      setCommitMessage('');
      setActiveDiff(null);
      setFeedback(summary);
      onNotify?.('Git commit berhasil', 'success', summary);
      await onRefreshStatus();
    } catch (err) {
      const message = extractErrorMessage(err, 'Gagal membuat commit.');
      setFeedback(message);
      onNotify?.('Git commit gagal', 'error', message);
    } finally {
      setIsBusy(false);
    }
  };

  const handleConfirmDiscard = async () => {
    if (!pendingDiscard) return;
    const target = pendingDiscard;
    setPendingDiscard(null);
    await onAuthorizeEdit(target.path.includes('/') ? target.path.slice(0, target.path.lastIndexOf('/')) : '', 'Buang perubahan Git', async () => {
      await runGitAction(async () => {
        await gitDiscardFile(target.path, target.untracked);
        await onFilesModified([target.path]);
        if (activeDiff?.path === target.path) setActiveDiff(null);
      }, true);
    });
  };

  const renderChangeRow = (item: GitFileChange) => {
    const badge = formatStatusBadge(item);
    const fileName = item.path.split('/').pop() ?? item.path;
    const isDiffSelected =
      activeDiff?.path === item.path && activeDiff.staged === item.staged;
    const isDeleted = badge.label === 'D';

    return (
      <div
        key={`${item.staged ? 'staged' : 'unstaged'}:${item.indexStatus}:${item.worktreeStatus}:${item.path}`}
        className={`git-change-row ${isDiffSelected ? 'is-selected' : ''}`}
      >
        <button
          type="button"
          className="git-change-main"
          onClick={() => void handleOpenDiff(item)}
          title={`${item.path} (Klik untuk lihat Diff)`}
        >
          <GruvboxFileIcon fileName={fileName} size={14} />
          <span className="tree-label">{item.path}</span>
        </button>

        <div className="git-change-actions">
          {!isDeleted ? (
            <button
              type="button"
              className="icon-btn"
              onClick={() => onSelectFile(item.path)}
              aria-label={`Buka ${fileName}`}
              title="Buka Berkas di Editor"
            >
              <FileCode size={13} />
            </button>
          ) : null}

          {item.staged ? (
            <button
              type="button"
              className="icon-btn"
              disabled={busy}
              onClick={() =>
                void runGitAction(async () => {
                  await gitUnstageFile(item.path);
                  if (activeDiff?.path === item.path) setActiveDiff(null);
                })
              }
              aria-label={`Unstage ${fileName}`}
              title="Unstage Changes"
            >
              <Minus size={13} />
            </button>
          ) : (
            <>
              <button
                type="button"
                className="icon-btn"
                disabled={busy}
                onClick={() => setPendingDiscard(item)}
                aria-label={`Discard ${fileName}`}
                title="Discard Changes"
              >
                <Undo2 size={13} />
              </button>

              <button
                type="button"
                className="icon-btn"
                disabled={busy}
                onClick={() =>
                  void runGitAction(async () => {
                    await gitStageFile(item.path);
                    if (activeDiff?.path === item.path) setActiveDiff(null);
                  })
                }
                aria-label={`Stage ${fileName}`}
                title="Stage Changes"
              >
                <Plus size={13} />
              </button>
            </>
          )}

          <span className={`git-status-badge ${badge.tone}`}>{badge.label}</span>
        </div>
      </div>
    );
  };

  const activeMessage = feedback ?? errorMessage;

  return (
    <aside className="sidebar" aria-label="Source Control (Ctrl+Shift+G)">
      <div className="sidebar-header">
        <span title="Source Control (Ctrl+Shift+G)">Source Control</span>
        {workspace && status?.isRepo ? (
          <div className="sidebar-header-actions">
            <button
              type="button"
              className="icon-btn"
              disabled={busy}
              onClick={() => void onRefreshStatus()}
              aria-label="Segarkan Status Git"
              title="Segarkan Status Git"
            >
              <RefreshCw size={13} />
            </button>
          </div>
        ) : null}
      </div>

      {!workspace ? (
        <div className="sidebar-content">
          <div className="rh-card">
            <div className="card-subtitle">Workspace</div>
            <span>Buka folder proyek untuk mengelola repositori Git.</span>
            <button
              type="button"
              className="primary-action-btn"
              onClick={onOpenWorkspace}
            >
              <FolderOpen size={14} />
              <span>Buka Folder Proyek</span>
            </button>
          </div>
        </div>
      ) : status && !status.isRepo ? (
        <div className="sidebar-content">
          <div className="rh-card">
            <div className="card-subtitle">Repositori Git</div>
            <span>Folder workspace ini belum memiliki repositori Git.</span>
            <button
              type="button"
              className="primary-action-btn"
              disabled={busy}
              onClick={() => void onAuthorizeEdit('', 'Inisialisasi repositori', () => runGitAction(() => gitInitRepo(), true))}
            >
              <GitBranch size={14} />
              <span>Inisialisasi Repositori</span>
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="git-branch-bar" ref={branchMenuRef}>
            <button type="button" className="git-branch-label git-branch-trigger" aria-label="Pilih branch Git" aria-expanded={branchMenuOpen} onClick={() => setBranchMenuOpen((open) => !open)}>
              <GitBranch size={14} />
              <span>{status ? status.branch : 'Memuat...'}</span>
            </button>
            <div className="git-remote-actions" aria-label="Operasi remote Git">
              <button type="button" disabled={busy || remoteBusy} onClick={() => void runRemote(gitFetch, 'Fetch')}>Fetch</button>
              <button type="button" disabled={busy || remoteBusy} onClick={() => void runRemote(gitPull, 'Pull')}>{remoteBusy ? 'Memproses…' : 'Pull'}</button>
              <button type="button" disabled={busy || remoteBusy} onClick={() => void runRemote(gitPush, 'Push')}>Push</button>
            </div>
            {branchMenuOpen ? <div className="git-branch-menu" role="group" aria-label="Branch Git">
              {branches.map((branch) => <button type="button" key={branch.name} disabled={busy || branch.isCurrent} onClick={() => { setBranchMenuOpen(false); void runBranchAction(() => gitCheckoutBranch(branch.name), `Berpindah ke ${branch.name}.`); }}>{branch.isCurrent ? '✓ ' : ''}{branch.name}</button>)}
              <form className="git-branch-create" onSubmit={(event) => { event.preventDefault(); const name = branchName.trim(); if (!name) return; void runBranchAction(async () => { await gitCreateBranch(name); await gitCheckoutBranch(name); setBranchName(''); setBranchMenuOpen(false); }, `Branch ${name} dibuat dan dipilih.`); }}>
                <input value={branchName} onChange={(event) => setBranchName(event.target.value)} aria-label="Nama branch baru" placeholder="Nama branch baru" />
                <button type="submit" disabled={busy || !branchName.trim()} aria-label="Buat dan pindah ke branch">Buat</button>
              </form>
            </div> : null}
          </div>

          <section className="git-history">
            <button type="button" className="git-history-toggle" aria-label="Tampilkan atau sembunyikan riwayat commit" aria-expanded={historyOpen} onClick={() => { setHistoryOpen((open) => !open); if (!history.length) void refreshHistory(); }}>Riwayat commit</button>
            {historyOpen ? <ol className="git-history-list">{history.map((commit) => <li key={commit.hash}><span className="git-history-hash">{commit.hash}</span><span className="git-history-message" title={commit.message}>{commit.message}</span><span className="git-history-meta">{commit.author} · <time dateTime={commit.date}>{commit.date}</time></span></li>)}</ol> : null}
          </section>

          <div className="git-commit-box">
            <input
              type="text"
              className="git-commit-input"
              value={commitMessage}
              placeholder="Pesan commit (Ctrl+Enter)..."
              aria-label="Pesan commit"
              title="Buat commit (Ctrl+Enter)"
              onChange={(event) => setCommitMessage(event.target.value)}
              onKeyDown={(event) => {
                if (event.ctrlKey && event.key === 'Enter') {
                  event.preventDefault();
                  void handleCommit();
                }
              }}
            />

            <button
              type="button"
              className="primary-action-btn"
              disabled={
                busy ||
                !commitMessage.trim() ||
                !status ||
                status.staged.length === 0
              }
              onClick={() => void handleCommit()}
            >
              <Check size={14} />
              <span>Commit ({status ? status.staged.length : 0})</span>
            </button>
          </div>

          {pendingDiscard ? (
            <div className="sidebar-notice" role="alert">
              <span>
                Batalkan perubahan pada <strong>{pendingDiscard.path}</strong>?
              </span>
              <div className="sidebar-notice-actions">
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => setPendingDiscard(null)}
                >
                  Batal
                </button>
                <button
                  type="button"
                  className="danger-btn"
                  onClick={() => void handleConfirmDiscard()}
                >
                  Discard
                </button>
              </div>
            </div>
          ) : null}

          {activeMessage ? (
            <div className="sidebar-notice" role="status">
              <span>{activeMessage}</span>
              {feedback ? (
                <div className="sidebar-notice-actions">
                  <button
                    type="button"
                    className="ghost-btn"
                    onClick={() => setFeedback(null)}
                  >
                    Tutup
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {status?.truncated ? (
            <div className="sidebar-empty-hint">
              Daftar perubahan dibatasi hingga 1000 entri pertama.
            </div>
          ) : null}

          <div className="sidebar-content">
            <div className="git-group-header">
              <span>Staged Changes ({status ? status.staged.length : 0})</span>
              <button
                type="button"
                className="icon-btn"
                disabled={busy || !status || status.staged.length === 0}
                onClick={() =>
                  void runGitAction(async () => {
                    await gitUnstageAll();
                    setActiveDiff(null);
                  })
                }
                aria-label="Unstage All Changes"
                title="Unstage Semua Perubahan"
              >
                <Minus size={13} />
              </button>
            </div>

            {status?.staged.map(renderChangeRow)}

            <div className="git-group-header">
              <span>Changes ({status ? status.unstaged.length : 0})</span>
              <button
                type="button"
                className="icon-btn"
                disabled={busy || !status || status.unstaged.length === 0}
                onClick={() =>
                  void runGitAction(async () => {
                    await gitStageAll();
                    setActiveDiff(null);
                  })
                }
                aria-label="Stage All Changes"
                title="Stage Semua Perubahan"
              >
                <Plus size={13} />
              </button>
            </div>

            {status?.unstaged.map(renderChangeRow)}

            {status &&
            status.staged.length === 0 &&
            status.unstaged.length === 0 ? (
              <div className="sidebar-empty-hint">
                Working tree bersih. Tidak ada perubahan tertunda.
              </div>
            ) : null}
          </div>

          {activeDiff ? (
            <div className="git-diff-drawer">
              <div className="git-diff-header">
                <span className="tree-label">
                  Diff: {activeDiff.path}{' '}
                  {activeDiff.staged ? '(Staged)' : '(Working Tree)'}
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setActiveDiff(null)}
                  aria-label="Tutup Diff"
                  title="Tutup Diff"
                >
                  <X size={13} />
                </button>
              </div>
              <div className="git-diff-body">
                {activeDiff.content.split('\n').map((line, idx) => {
                  let tone = '';
                  if (line.startsWith('+') && !line.startsWith('+++')) {
                    tone = 'is-add';
                  } else if (line.startsWith('-') && !line.startsWith('---')) {
                    tone = 'is-del';
                  } else if (line.startsWith('@@')) {
                    tone = 'is-hunk';
                  }
                  return (
                    <div
                      key={`${idx}:${line.slice(0, 12)}`}
                      className={`git-diff-line ${tone}`}
                    >
                      {line || ' '}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </>
      )}
    </aside>
  );
}
