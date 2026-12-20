use crate::workspace::{
    get_locked_workspace_root, validate_relative_subpath, AppState, CommandError,
};
use serde::Serialize;
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Component, Path};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const MAX_GIT_OUTPUT_BYTES: usize = 2 * 1024 * 1024;
const MAX_GIT_STDERR_BYTES: usize = 64 * 1024;
const MAX_UNTRACKED_DIFF_BYTES: u64 = 64 * 1024;
const MAX_STATUS_ENTRIES: usize = 1000;
const GIT_COMMAND_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitFileChange {
    pub path: String,
    pub index_status: String,
    pub worktree_status: String,
    pub staged: bool,
    pub untracked: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusSummary {
    pub is_repo: bool,
    pub branch: String,
    pub staged: Vec<GitFileChange>,
    pub unstaged: Vec<GitFileChange>,
    pub truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchInfo {
    pub name: String,
    pub is_current: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitInfo {
    pub hash: String,
    pub message: String,
    pub author: String,
    pub date: String,
}

fn clamp_history_limit(limit: Option<usize>) -> usize {
    limit.unwrap_or(25).clamp(1, 100)
}

fn parse_git_history(bytes: &[u8]) -> Vec<GitCommitInfo> {
    String::from_utf8_lossy(bytes)
        .split('\u{1e}')
        .filter_map(|record| {
            let fields: Vec<_> = record.trim_matches(['\n', '\r']).split('\u{1f}').collect();
            if fields.len() != 4 || fields[0].is_empty() {
                return None;
            }
            Some(GitCommitInfo {
                hash: fields[0].to_string(),
                message: fields[1].to_string(),
                author: fields[2].to_string(),
                date: fields[3].to_string(),
            })
        })
        .collect()
}

fn require_remote(root: &Path) -> Result<(), CommandError> {
    let out = run_git(root, &["remote"])?;
    if out.success && !out.stdout.is_empty() {
        Ok(())
    } else {
        Err(CommandError::new(
            "GIT_REMOTE_MISSING",
            "Remote Git belum dikonfigurasi.",
        ))
    }
}

fn require_upstream(root: &Path) -> Result<(), CommandError> {
    let out = run_git(
        root,
        &[
            "rev-parse",
            "--abbrev-ref",
            "--symbolic-full-name",
            "@{upstream}",
        ],
    )?;
    if out.success {
        Ok(())
    } else {
        Err(CommandError::new(
            "GIT_UPSTREAM_MISSING",
            "Upstream branch belum disetel.",
        ))
    }
}

fn remote_error() -> CommandError {
    CommandError::new(
        "GIT_REMOTE_ERROR",
        "Operasi remote gagal. Periksa koneksi, autentikasi, remote, atau konflik branch.",
    )
}

#[tauri::command]
pub async fn git_fetch(state: tauri::State<'_, AppState>) -> Result<(), CommandError> {
    let root = get_locked_workspace_root(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        require_remote(&root)?;
        let out = run_git(&root, &["fetch", "--all", "--prune"])?;
        if out.success {
            Ok(())
        } else {
            Err(remote_error())
        }
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal menjalankan fetch."))?
}

#[tauri::command]
pub async fn git_pull(state: tauri::State<'_, AppState>) -> Result<(), CommandError> {
    let root = get_locked_workspace_root(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        require_remote(&root)?;
        require_upstream(&root)?;
        let status = run_git(
            &root,
            &["status", "--porcelain=v1", "--untracked-files=all"],
        )?;
        if !status.success {
            return Err(remote_error());
        }
        if !status.stdout.is_empty() {
            return Err(CommandError::new(
                "GIT_LOCAL_CHANGES",
                "Pull diblokir oleh perubahan lokal. Commit atau stash terlebih dahulu.",
            ));
        }
        let out = run_git(&root, &["pull", "--ff-only"])?;
        if out.success {
            Ok(())
        } else {
            Err(remote_error())
        }
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal menjalankan pull."))?
}

#[tauri::command]
pub async fn git_push(state: tauri::State<'_, AppState>) -> Result<(), CommandError> {
    let root = get_locked_workspace_root(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        require_remote(&root)?;
        require_upstream(&root)?;
        let out = run_git(&root, &["push"])?;
        if out.success {
            Ok(())
        } else {
            Err(remote_error())
        }
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal menjalankan push."))?
}

#[tauri::command]
pub async fn git_get_history(
    state: tauri::State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<GitCommitInfo>, CommandError> {
    let root = get_locked_workspace_root(&state)?;
    let limit = clamp_history_limit(limit);
    tauri::async_runtime::spawn_blocking(move || {
        let count = limit.to_string();
        let out = run_git(
            &root,
            &["log", "-n", &count, "--format=%h%x1f%s%x1f%an%x1f%cI%x1e"],
        )?;
        if out.success {
            Ok(parse_git_history(&out.stdout))
        } else {
            Err(CommandError::new(
                "GIT_HISTORY_ERROR",
                "Gagal membaca riwayat commit.",
            ))
        }
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal membaca riwayat commit."))?
}

fn validate_branch_name(root: &Path, name: &str) -> Result<(), CommandError> {
    if !branch_name_shape_is_valid(name) {
        return Err(CommandError::new(
            "GIT_INVALID_BRANCH",
            "Nama branch tidak valid.",
        ));
    }
    let output = run_git(root, &["check-ref-format", "--branch", name])?;
    if !output.success {
        return Err(CommandError::new(
            "GIT_INVALID_BRANCH",
            "Nama branch tidak valid.",
        ));
    }
    Ok(())
}

fn branch_name_shape_is_valid(name: &str) -> bool {
    !name.trim().is_empty()
        && !name.starts_with('-')
        && !name.chars().any(|c| c.is_whitespace() || c.is_control())
}

#[tauri::command]
pub async fn git_list_branches(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<GitBranchInfo>, CommandError> {
    let root = get_locked_workspace_root(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let output = run_git(
            &root,
            &["for-each-ref", "--format=%(refname:short)", "refs/heads"],
        )?;
        if !output.success {
            return Err(CommandError::new(
                "GIT_ERROR",
                "Gagal membaca daftar branch.",
            ));
        }
        let current = run_git(&root, &["branch", "--show-current"])?;
        let current = String::from_utf8_lossy(&current.stdout).trim().to_string();
        let branches = String::from_utf8_lossy(&output.stdout)
            .lines()
            .filter(|s| !s.is_empty())
            .map(|name| GitBranchInfo {
                name: name.to_string(),
                is_current: name == current,
            })
            .collect();
        Ok(branches)
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal membaca daftar branch."))?
}

#[tauri::command]
pub async fn git_create_branch(
    state: tauri::State<'_, AppState>,
    name: String,
) -> Result<(), CommandError> {
    let root = get_locked_workspace_root(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        validate_branch_name(&root, &name)?;
        let out = run_git(&root, &["branch", "--", &name])?;
        if out.success {
            Ok(())
        } else {
            Err(CommandError::new(
                "GIT_BRANCH_CREATE_ERROR",
                "Gagal membuat branch. Periksa apakah nama sudah digunakan.",
            ))
        }
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal membuat branch."))?
}

#[tauri::command]
pub async fn git_checkout_branch(
    state: tauri::State<'_, AppState>,
    name: String,
) -> Result<(), CommandError> {
    let root = get_locked_workspace_root(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        validate_branch_name(&root, &name)?;
        let status = run_git(&root, &["status", "--porcelain=v1", "--untracked-files=all"])?;
        if !status.success { return Err(CommandError::new("GIT_ERROR", "Gagal memeriksa perubahan lokal.")); }
        if !status.stdout.is_empty() { return Err(CommandError::new("GIT_LOCAL_CHANGES", "Checkout diblokir oleh perubahan lokal. Commit atau stash perubahan terlebih dahulu.")); }
        let out = run_git(&root, &["switch", "--quiet", &name])?;
        if out.success { Ok(()) } else { Err(CommandError::new("GIT_CHECKOUT_ERROR", "Checkout branch gagal.")) }
    }).await.map_err(|_| CommandError::new("IO_ERROR", "Gagal berpindah branch."))?
}

struct GitOutput {
    success: bool,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

fn path_to_posix(path: &Path) -> String {
    let mut parts = Vec::new();
    for comp in path.components() {
        if let Component::Normal(part) = comp {
            parts.push(part.to_string_lossy().to_string());
        }
    }
    parts.join("/")
}

fn read_capped<R: Read>(mut reader: R, limit: usize) -> Vec<u8> {
    let mut collected = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if collected.len() < limit {
                    let remaining = limit - collected.len();
                    let to_copy = n.min(remaining);
                    collected.extend_from_slice(&buf[..to_copy]);
                }
            }
            Err(err) if err.kind() == ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    collected
}

fn run_git(root: &Path, args: &[&str]) -> Result<GitOutput, CommandError> {
    let mut child = Command::new("git")
        .current_dir(root)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| {
            if err.kind() == ErrorKind::NotFound {
                CommandError::new("GIT_NOT_FOUND", "Perintah git tidak ditemukan di sistem.")
            } else {
                CommandError::new("IO_ERROR", "Gagal menjalankan perintah git.")
            }
        })?;

    let stdout_handle = child
        .stdout
        .take()
        .map(|pipe| thread::spawn(move || read_capped(pipe, MAX_GIT_OUTPUT_BYTES)));
    let stderr_handle = child
        .stderr
        .take()
        .map(|pipe| thread::spawn(move || read_capped(pipe, MAX_GIT_STDERR_BYTES)));

    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(exit_status)) => break exit_status,
            Ok(None) => {
                if start.elapsed() >= GIT_COMMAND_TIMEOUT {
                    let _ = child.kill();
                    let _ = child.wait();
                    if let Some(handle) = stdout_handle {
                        let _ = handle.join();
                    }
                    if let Some(handle) = stderr_handle {
                        let _ = handle.join();
                    }
                    return Err(CommandError::new(
                        "GIT_TIMEOUT",
                        "Perintah git melebihi batas waktu.",
                    ));
                }
                thread::sleep(Duration::from_millis(10));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                if let Some(handle) = stdout_handle {
                    let _ = handle.join();
                }
                if let Some(handle) = stderr_handle {
                    let _ = handle.join();
                }
                return Err(CommandError::new(
                    "IO_ERROR",
                    "Gagal menunggu proses git selesai.",
                ));
            }
        }
    };

    let stdout = stdout_handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    let stderr = stderr_handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();

    Ok(GitOutput {
        success: status.success(),
        stdout,
        stderr,
    })
}

fn head_commit_exists(root: &Path) -> bool {
    match run_git(root, &["rev-parse", "--verify", "HEAD"]) {
        Ok(output) => output.success,
        Err(_) => false,
    }
}

fn parse_branch_header(header_line: &str) -> String {
    let raw = header_line
        .strip_prefix("## ")
        .unwrap_or(header_line)
        .trim();
    if let Some(branch) = raw.strip_prefix("No commits yet on ") {
        return branch.trim().to_string();
    }
    if let Some(branch) = raw.strip_prefix("Initial commit on ") {
        return branch.trim().to_string();
    }
    if raw.starts_with("HEAD (no branch)") {
        return "HEAD (detached)".to_string();
    }
    if let Some((local_part, _)) = raw.split_once("...") {
        return local_part.trim().to_string();
    }
    raw.split_whitespace().next().unwrap_or("HEAD").to_string()
}

fn parse_status_z(
    stdout: &[u8],
    rel_prefix: Option<&str>,
) -> (String, Vec<GitFileChange>, Vec<GitFileChange>, bool) {
    let mut branch = String::from("HEAD");
    let mut staged = Vec::new();
    let mut unstaged = Vec::new();
    let mut truncated = false;

    let mut tokens = stdout.split(|b| *b == 0);
    while let Some(raw_token) = tokens.next() {
        if raw_token.is_empty() {
            continue;
        }

        if raw_token.starts_with(b"## ") {
            let header = String::from_utf8_lossy(raw_token);
            branch = parse_branch_header(&header);
            continue;
        }

        if raw_token.len() < 4 || raw_token[2] != b' ' {
            continue;
        }

        let index_ch = raw_token[0] as char;
        let worktree_ch = raw_token[1] as char;
        let mut repo_path = String::from_utf8_lossy(&raw_token[3..]).to_string();

        // Format --porcelain=v1 -z untuk rename/copy adalah "XY NEW\0OLD\0",
        // sehingga token path sumber harus dikonsumsi terlebih dahulu.
        if matches!(index_ch, 'R' | 'C') || matches!(worktree_ch, 'R' | 'C') {
            let _ = tokens.next();
        }

        if repo_path.is_empty() {
            continue;
        }

        if let Some(prefix) = rel_prefix {
            match repo_path.strip_prefix(prefix) {
                Some(inner) if !inner.is_empty() => repo_path = inner.to_string(),
                _ => continue,
            }
        }

        if staged.len() + unstaged.len() >= MAX_STATUS_ENTRIES {
            truncated = true;
            break;
        }

        if index_ch == '?' && worktree_ch == '?' {
            unstaged.push(GitFileChange {
                path: repo_path,
                index_status: "?".to_string(),
                worktree_status: "?".to_string(),
                staged: false,
                untracked: true,
            });
            continue;
        }

        let is_conflict = index_ch == 'U'
            || worktree_ch == 'U'
            || (index_ch == 'A' && worktree_ch == 'A')
            || (index_ch == 'D' && worktree_ch == 'D');

        if is_conflict {
            unstaged.push(GitFileChange {
                path: repo_path,
                index_status: index_ch.to_string(),
                worktree_status: worktree_ch.to_string(),
                staged: false,
                untracked: false,
            });
            continue;
        }

        if index_ch != ' ' && index_ch != '?' {
            staged.push(GitFileChange {
                path: repo_path.clone(),
                index_status: index_ch.to_string(),
                worktree_status: worktree_ch.to_string(),
                staged: true,
                untracked: false,
            });
        }

        if worktree_ch != ' ' && worktree_ch != '?' {
            if staged.len() + unstaged.len() >= MAX_STATUS_ENTRIES {
                truncated = true;
                break;
            }
            unstaged.push(GitFileChange {
                path: repo_path,
                index_status: index_ch.to_string(),
                worktree_status: worktree_ch.to_string(),
                staged: false,
                untracked: false,
            });
        }
    }

    (branch, staged, unstaged, truncated)
}

#[tauri::command]
pub async fn get_git_status(
    state: tauri::State<'_, AppState>,
) -> Result<GitStatusSummary, CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;

    tauri::async_runtime::spawn_blocking(move || {
        let top_out = run_git(&allowed_root, &["rev-parse", "--show-toplevel"])?;
        if !top_out.success {
            return Ok(GitStatusSummary {
                is_repo: false,
                branch: String::new(),
                staged: Vec::new(),
                unstaged: Vec::new(),
                truncated: false,
            });
        }

        let top_raw = String::from_utf8_lossy(&top_out.stdout).trim().to_string();
        let canonical_top = fs::canonicalize(&top_raw).map_err(|_| {
            CommandError::new("GIT_ERROR", "Gagal memverifikasi root repositori Git.")
        })?;

        let rel_prefix = if canonical_top == allowed_root {
            None
        } else {
            let stripped = allowed_root.strip_prefix(&canonical_top).map_err(|_| {
                CommandError::new(
                    "ACCESS_DENIED",
                    "Folder workspace tidak dapat dipetakan ke repositori Git.",
                )
            })?;
            let posix = path_to_posix(stripped);
            if posix.is_empty() {
                None
            } else {
                Some(format!("{posix}/"))
            }
        };

        let output = run_git(
            &allowed_root,
            &[
                "--no-optional-locks",
                "status",
                "--porcelain=v1",
                "-b",
                "-z",
                "--",
                ".",
            ],
        )?;
        if !output.success {
            return Err(CommandError::new(
                "GIT_ERROR",
                "Gagal membaca status repositori Git.",
            ));
        }

        let (branch, staged, unstaged, truncated) =
            parse_status_z(&output.stdout, rel_prefix.as_deref());

        Ok(GitStatusSummary {
            is_repo: true,
            branch,
            staged,
            unstaged,
            truncated,
        })
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal memeriksa status Git."))?
}

#[tauri::command]
pub async fn git_init_repo(state: tauri::State<'_, AppState>) -> Result<(), CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;

    tauri::async_runtime::spawn_blocking(move || {
        let check = run_git(&allowed_root, &["rev-parse", "--is-inside-work-tree"])?;
        if check.success {
            return Err(CommandError::new(
                "ALREADY_EXISTS",
                "Folder workspace ini sudah berada di dalam repositori Git.",
            ));
        }

        let output = run_git(&allowed_root, &["init"])?;
        if !output.success {
            return Err(CommandError::new(
                "GIT_ERROR",
                "Gagal menginisialisasi repositori Git.",
            ));
        }
        Ok(())
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal menginisialisasi repositori Git."))?
}

#[tauri::command]
pub async fn git_stage_file(
    state: tauri::State<'_, AppState>,
    file_path: String,
) -> Result<(), CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&file_path)?;
    let posix_path = path_to_posix(&rel_path);

    tauri::async_runtime::spawn_blocking(move || {
        let output = run_git(&allowed_root, &["add", "--", &posix_path])?;
        if !output.success {
            return Err(CommandError::new(
                "GIT_ERROR",
                "Gagal menambahkan berkas ke staging area.",
            ));
        }
        Ok(())
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal menjalankan git add."))?
}

#[tauri::command]
pub async fn git_unstage_file(
    state: tauri::State<'_, AppState>,
    file_path: String,
) -> Result<(), CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&file_path)?;
    let posix_path = path_to_posix(&rel_path);

    tauri::async_runtime::spawn_blocking(move || {
        let output = if head_commit_exists(&allowed_root) {
            run_git(&allowed_root, &["reset", "HEAD", "--", &posix_path])?
        } else {
            run_git(&allowed_root, &["rm", "--cached", "--", &posix_path])?
        };

        if !output.success {
            return Err(CommandError::new(
                "GIT_ERROR",
                "Gagal mengeluarkan berkas dari staging area.",
            ));
        }
        Ok(())
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal menjalankan unstage Git."))?
}

#[tauri::command]
pub async fn git_stage_all(state: tauri::State<'_, AppState>) -> Result<(), CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;

    tauri::async_runtime::spawn_blocking(move || {
        let output = run_git(&allowed_root, &["add", "-A", "--", "."])?;
        if !output.success {
            return Err(CommandError::new(
                "GIT_ERROR",
                "Gagal men-stage semua perubahan.",
            ));
        }
        Ok(())
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal men-stage semua perubahan."))?
}

#[tauri::command]
pub async fn git_unstage_all(state: tauri::State<'_, AppState>) -> Result<(), CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;

    tauri::async_runtime::spawn_blocking(move || {
        let output = if head_commit_exists(&allowed_root) {
            run_git(&allowed_root, &["reset", "HEAD", "--", "."])?
        } else {
            run_git(&allowed_root, &["rm", "--cached", "-r", "--", "."])?
        };

        if !output.success {
            let stderr = String::from_utf8_lossy(&output.stderr);
            if stderr.contains("did not match any files") {
                return Ok(());
            }
            return Err(CommandError::new(
                "GIT_ERROR",
                "Gagal meng-unstage semua perubahan.",
            ));
        }
        Ok(())
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal meng-unstage semua perubahan."))?
}

#[tauri::command]
pub async fn git_commit(
    state: tauri::State<'_, AppState>,
    message: String,
) -> Result<String, CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;
    let trimmed = message.trim().to_string();
    if trimmed.is_empty() {
        return Err(CommandError::new(
            "INVALID_MESSAGE",
            "Pesan commit tidak boleh kosong.",
        ));
    }

    tauri::async_runtime::spawn_blocking(move || {
        let output = run_git(&allowed_root, &["commit", "-m", &trimmed])?;
        if !output.success {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let hint = if stderr.contains("user.name") || stderr.contains("user.email") {
                "Konfigurasi git user.name dan user.email belum diatur."
            } else if stderr.contains("nothing to commit") {
                "Tidak ada perubahan di staging area untuk di-commit."
            } else {
                "Gagal membuat commit Git."
            };
            return Err(CommandError::new("GIT_COMMIT_ERROR", hint));
        }

        let summary = String::from_utf8_lossy(&output.stdout)
            .lines()
            .next()
            .unwrap_or("Commit berhasil dibuat.")
            .to_string();
        Ok(summary)
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal menjalankan git commit."))?
}

#[tauri::command]
pub async fn git_get_diff(
    state: tauri::State<'_, AppState>,
    file_path: String,
    staged: bool,
) -> Result<String, CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&file_path)?;
    let posix_path = path_to_posix(&rel_path);

    tauri::async_runtime::spawn_blocking(move || {
        let output = if staged {
            run_git(&allowed_root, &["diff", "--cached", "--", &posix_path])?
        } else {
            run_git(&allowed_root, &["diff", "--", &posix_path])?
        };

        if !output.success {
            return Err(CommandError::new(
                "GIT_ERROR",
                "Gagal mengambil diff berkas.",
            ));
        }

        let diff_text = String::from_utf8_lossy(&output.stdout).to_string();
        if !diff_text.trim().is_empty() {
            return Ok(diff_text);
        }

        if !staged {
            let candidate = allowed_root.join(&rel_path);
            if let Ok(link_meta) = fs::symlink_metadata(&candidate) {
                if link_meta.file_type().is_symlink() {
                    return Ok(String::from(
                        "(Pratinjau diff dilewati untuk tautan simbolik)",
                    ));
                }
                if link_meta.is_file() {
                    let canonical = fs::canonicalize(&candidate).map_err(|_| {
                        CommandError::new("FILE_NOT_FOUND", "Berkas tidak ditemukan.")
                    })?;
                    if !canonical.starts_with(&allowed_root) {
                        return Err(CommandError::new(
                            "ACCESS_DENIED",
                            "Akses berkas di luar workspace ditolak.",
                        ));
                    }
                    if link_meta.len() > MAX_UNTRACKED_DIFF_BYTES {
                        return Ok(String::from(
                            "(Berkas baru terlalu besar untuk pratinjau diff)",
                        ));
                    }
                    let bytes = fs::read(&canonical)
                        .map_err(|_| CommandError::new("IO_ERROR", "Gagal membaca isi berkas."))?;
                    if bytes.contains(&0) {
                        return Ok(String::from("(Berkas biner baru)"));
                    }
                    let content = String::from_utf8_lossy(&bytes);
                    let mut preview = format!("--- /dev/null\n+++ b/{posix_path}\n");
                    for line in content.lines() {
                        preview.push('+');
                        preview.push_str(line);
                        preview.push('\n');
                    }
                    return Ok(preview);
                }
            }
        }

        Ok(String::from("(Tidak ada perbedaan teks untuk ditampilkan)"))
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal memuat diff Git."))?
}

#[tauri::command]
pub async fn git_discard_file(
    state: tauri::State<'_, AppState>,
    file_path: String,
    untracked: bool,
) -> Result<(), CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&file_path)?;
    let posix_path = path_to_posix(&rel_path);

    tauri::async_runtime::spawn_blocking(move || {
        if untracked {
            let candidate = allowed_root.join(&rel_path);
            let parent = candidate
                .parent()
                .ok_or_else(|| CommandError::new("INVALID_PATH", "Jalur target tidak valid."))?;
            let canonical_parent = fs::canonicalize(parent).map_err(|_| {
                CommandError::new("FILE_NOT_FOUND", "Folder induk tidak ditemukan.")
            })?;
            if !canonical_parent.starts_with(&allowed_root) {
                return Err(CommandError::new(
                    "ACCESS_DENIED",
                    "Penghapusan di luar workspace ditolak.",
                ));
            }
            let meta = fs::symlink_metadata(&candidate).map_err(|_| {
                CommandError::new("FILE_NOT_FOUND", "Berkas untracked tidak ditemukan.")
            })?;
            if meta.is_dir() && !meta.file_type().is_symlink() {
                let canonical_dir = fs::canonicalize(&candidate).map_err(|_| {
                    CommandError::new("IO_ERROR", "Gagal memverifikasi folder target.")
                })?;
                if !canonical_dir.starts_with(&allowed_root) || canonical_dir == allowed_root {
                    return Err(CommandError::new(
                        "ACCESS_DENIED",
                        "Penghapusan folder utama workspace ditolak.",
                    ));
                }
                fs::remove_dir_all(&canonical_dir).map_err(|_| {
                    CommandError::new("IO_ERROR", "Gagal menghapus folder untracked.")
                })?;
            } else {
                fs::remove_file(&candidate).map_err(|_| {
                    CommandError::new("IO_ERROR", "Gagal menghapus berkas untracked.")
                })?;
            }
            return Ok(());
        }

        let output = run_git(&allowed_root, &["checkout", "--", &posix_path])?;
        if !output.success {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let hint = if stderr.contains("did not match any file") {
                "Berkas belum ada di commit terakhir. Unstage terlebih dahulu."
            } else {
                "Gagal membatalkan perubahan pada berkas."
            };
            return Err(CommandError::new("GIT_ERROR", hint));
        }
        Ok(())
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal membatalkan perubahan berkas."))?
}

#[cfg(test)]
mod tests {
    use super::{
        branch_name_shape_is_valid, clamp_history_limit, parse_branch_header, parse_git_history,
        parse_status_z,
    };

    #[test]
    fn clamps_history_limit_to_safe_range() {
        assert_eq!(clamp_history_limit(None), 25);
        assert_eq!(clamp_history_limit(Some(0)), 1);
        assert_eq!(clamp_history_limit(Some(20)), 20);
        assert_eq!(clamp_history_limit(Some(500)), 100);
    }

    #[test]
    fn parses_git_log_records() {
        let raw = b"abc123\x1fA commit message\x1fAda\x1f2025-02-03T10:00:00+00:00\x1e";
        let commits = parse_git_history(raw);
        assert_eq!(commits.len(), 1);
        assert_eq!(commits[0].hash, "abc123");
        assert_eq!(commits[0].author, "Ada");
    }

    #[test]
    fn validates_branch_name_shape() {
        assert!(branch_name_shape_is_valid("feature/git-panel"));
        assert!(!branch_name_shape_is_valid(""));
        assert!(!branch_name_shape_is_valid("-option"));
        assert!(!branch_name_shape_is_valid("feature branch"));
        assert!(!branch_name_shape_is_valid("feature\nbranch"));
    }

    #[test]
    fn parses_branch_headers() {
        assert_eq!(
            parse_branch_header("## main...origin/main [ahead 1]"),
            "main"
        );
        assert_eq!(parse_branch_header("## No commits yet on master"), "master");
        assert_eq!(parse_branch_header("## Initial commit on main"), "main");
        assert_eq!(
            parse_branch_header("## HEAD (no branch)"),
            "HEAD (detached)"
        );
        assert_eq!(
            parse_branch_header("## feature/git-panel [gone]"),
            "feature/git-panel"
        );
    }

    #[test]
    fn parses_status_z_with_spaces_renames_and_conflicts() {
        let raw = b"## feature/git...origin/feature/git\0\
MM src/file spasi.rs\0\
R  src/nama baru.ts\0src/nama lama.ts\0\
?? catatan baru.md\0\
UU src/konflik.rs\0";

        let (branch, staged, unstaged, truncated) = parse_status_z(raw, None);

        assert_eq!(branch, "feature/git");
        assert!(!truncated);
        assert_eq!(staged.len(), 2);
        assert_eq!(staged[0].path, "src/file spasi.rs");
        assert_eq!(staged[1].path, "src/nama baru.ts");
        assert_eq!(unstaged.len(), 3);
        assert_eq!(unstaged[0].path, "src/file spasi.rs");
        assert_eq!(unstaged[1].path, "catatan baru.md");
        assert!(unstaged[1].untracked);
        assert_eq!(unstaged[2].path, "src/konflik.rs");
        assert_eq!(unstaged[2].index_status, "U");
    }

    #[test]
    fn filters_status_z_to_subdirectory_prefix() {
        let raw = concat!(
            "## main\0",
            " M studiohook/src/App.tsx\0",
            " M other/README.md\0",
            "R  studiohook/src/baru.rs\0other/lama.rs\0",
        );

        let (branch, staged, unstaged, truncated) =
            parse_status_z(raw.as_bytes(), Some("studiohook/"));

        assert_eq!(branch, "main");
        assert!(!truncated);
        assert_eq!(staged.len(), 1);
        assert_eq!(staged[0].path, "src/baru.rs");
        assert_eq!(unstaged.len(), 1);
        assert_eq!(unstaged[0].path, "src/App.tsx");
    }
}
