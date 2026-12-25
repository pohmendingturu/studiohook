use crate::lsp::LspManager;
use crate::pty::PtyRegistry;
use crate::recent_projects;
use crate::settings::SettingsStore;
use crate::terminal_activity::ActivityState;
use crate::tree_sitter_outline::TreeSitterManager;
use crate::watcher::{set_workspace_watcher, take_workspace_watcher, WorkspaceWatcher};
use serde::Serialize;
use std::cmp::Ordering;
use std::fs;
use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, PermissionsExt};

const MAX_TREE_DEPTH: usize = 8;
pub(crate) const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
pub(crate) const SAVE_TEMP_FILE_PREFIX: &str = ".studiohook-tmp-";
static SAVE_TEMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(1);
pub(crate) const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    ".next",
    "__pycache__",
];
const DISPLAY_ONLY_IGNORED_DIRS: &[&str] =
    &["node_modules", "dist", "target", ".next", "__pycache__"];
const MAX_DISPLAY_ONLY_SUBDIRS: usize = 500;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandError {
    pub code: String,
    pub message: String,
}

impl CommandError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRoot {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileNode {
    pub name: String,
    pub path: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<FileNode>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDocument {
    pub path: String,
    pub name: String,
    pub language: String,
    pub content: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageFileData {
    pub mime_type: String,
    pub base64: String,
    pub size_bytes: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAsSelection {
    pub path: String,
    pub workspace_path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedFile {
    pub path: String,
    pub name: String,
    pub language: String,
}

#[derive(Default)]
pub struct AppState {
    pub settings: SettingsStore,
    pub workspace_root: Mutex<Option<PathBuf>>,
    pub watcher: Mutex<Option<WorkspaceWatcher>>,
    pub pty: Mutex<PtyRegistry>,
    pub activity: ActivityState,
    pub tree_sitter: Mutex<TreeSitterManager>,
    pub lsp: Mutex<LspManager>,
}

fn detect_language(path: &Path) -> String {
    if let Some(name) = path
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.to_ascii_lowercase())
    {
        match name.as_str() {
            "dockerfile" | "containerfile" => return "Dockerfile".to_string(),
            "makefile" | "gnumakefile" => return "Makefile".to_string(),
            "cmakelists.txt" => return "CMake".to_string(),
            "cargo.lock" => return "TOML".to_string(),
            "gemfile" | "rakefile" => return "Ruby".to_string(),
            ".gitignore" | ".gitattributes" | ".gitmodules" => return "Git Ignore".to_string(),
            ".dockerignore" => return "Docker Ignore".to_string(),
            ".editorconfig" => return "EditorConfig".to_string(),
            ".bashrc" | ".bash_profile" | ".zshrc" | ".profile" => return "Shell".to_string(),
            other if other == ".env" || other.starts_with(".env.") => return "Env".to_string(),
            _ => {}
        }
    }

    match path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .as_deref()
    {
        Some("rs") => "Rust",
        Some("ts") | Some("tsx") | Some("mts") | Some("cts") => "TypeScript",
        Some("js") | Some("jsx") | Some("mjs") | Some("cjs") => "JavaScript",
        Some("css") | Some("scss") => "CSS",
        Some("sass") => "Sass",
        Some("less") => "Less",
        Some("json") | Some("jsonc") => "JSON",
        Some("toml") => "TOML",
        Some("md") | Some("markdown") => "Markdown",
        Some("html") | Some("htm") => "HTML",
        Some("py") | Some("pyi") => "Python",
        Some("sh") | Some("bash") | Some("zsh") | Some("fish") | Some("ksh") => "Shell",
        Some("yaml") | Some("yml") => "YAML",
        Some("go") => "Go",
        Some("c") | Some("h") => "C",
        Some("cpp") | Some("cc") | Some("cxx") | Some("hpp") | Some("hh") | Some("hxx") => "C++",
        Some("cs") => "C#",
        Some("java") => "Java",
        Some("kt") | Some("kts") => "Kotlin",
        Some("scala") => "Scala",
        Some("groovy") => "Groovy",
        Some("php") => "PHP",
        Some("rb") | Some("rake") | Some("gemspec") => "Ruby",
        Some("lua") => "Lua",
        Some("zig") => "Zig",
        Some("swift") => "Swift",
        Some("dart") => "Dart",
        Some("r") => "R",
        Some("pl") | Some("pm") => "Perl",
        Some("hs") | Some("lhs") => "Haskell",
        Some("ex") | Some("exs") => "Elixir",
        Some("erl") | Some("hrl") => "Erlang",
        Some("ml") | Some("mli") => "OCaml",
        Some("clj") | Some("cljs") | Some("cljc") | Some("edn") => "Clojure",
        Some("vue") => "Vue",
        Some("svelte") => "Svelte",
        Some("astro") => "Astro",
        Some("xml") | Some("svg") | Some("xsl") | Some("xsd") | Some("plist") => "XML",
        Some("sql") => "SQL",
        Some("graphql") | Some("gql") => "GraphQL",
        Some("proto") => "Protobuf",
        Some("tf") | Some("tfvars") | Some("hcl") => "HCL",
        Some("nix") => "Nix",
        Some("ini") | Some("cfg") | Some("conf") => "INI",
        Some("ps1") | Some("psm1") => "PowerShell",
        Some("bat") | Some("cmd") => "Batch",
        Some("dockerfile") => "Dockerfile",
        Some("cmake") => "CMake",
        Some("wasm") | Some("wast") | Some("wat") => "WebAssembly",
        Some("diff") | Some("patch") => "Diff",
        Some("tex") | Some("sty") => "LaTeX",
        Some("rst") => "reStructuredText",
        Some("csv") | Some("tsv") => "CSV",
        Some("env") => "Env",
        Some("jinja") | Some("j2") => "Jinja",
        Some("pug") => "Pug",
        Some("liquid") => "Liquid",
        Some("log") => "Log",
        _ => "Plain Text",
    }
    .to_string()
}

pub(crate) fn to_relative_posix(root: &Path, target: &Path) -> Result<String, CommandError> {
    let rel = target
        .strip_prefix(root)
        .map_err(|_| CommandError::new("ACCESS_DENIED", "Jalur berada di luar workspace."))?;
    let mut parts = Vec::new();
    for comp in rel.components() {
        if let Component::Normal(os_str) = comp {
            parts.push(os_str.to_string_lossy().to_string());
        }
    }
    Ok(parts.join("/"))
}

fn validate_file_size(byte_len: u64) -> Result<(), CommandError> {
    if byte_len > MAX_FILE_BYTES {
        return Err(CommandError::new(
            "FILE_TOO_LARGE",
            "Ukuran berkas melebihi batas 2 MiB untuk editor.",
        ));
    }
    Ok(())
}

fn validate_content_size(content: &str) -> Result<(), CommandError> {
    validate_file_size(content.len() as u64)
}

fn canonical_workspace_root(root: &Path) -> Result<PathBuf, CommandError> {
    fs::canonicalize(root)
        .map_err(|_| CommandError::new("INVALID_PATH", "Workspace tidak dapat diakses."))
}

fn relative_posix_utf8(root: &Path, target: &Path) -> Result<String, CommandError> {
    let relative = target.strip_prefix(root).map_err(|_| {
        CommandError::new(
            "OUTSIDE_WORKSPACE",
            "Target harus berada di dalam workspace aktif.",
        )
    })?;
    let mut parts = Vec::new();
    for component in relative.components() {
        match component {
            Component::Normal(part) => parts.push(part.to_str().ok_or_else(|| {
                CommandError::new("INVALID_PATH", "Nama target harus menggunakan UTF-8.")
            })?),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(CommandError::new(
                    "INVALID_PATH",
                    "Jalur target tidak valid.",
                ));
            }
        }
    }
    if parts.is_empty() {
        return Err(CommandError::new(
            "INVALID_PATH",
            "Target harus berupa nama berkas di dalam workspace.",
        ));
    }
    Ok(parts.join("/"))
}

fn validate_save_target_metadata(target: &Path) -> Result<Option<u32>, CommandError> {
    match fs::symlink_metadata(target) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.is_file() {
                return Err(CommandError::new(
                    "INVALID_PATH",
                    "Target harus berupa berkas biasa, bukan tautan atau direktori.",
                ));
            }
            #[cfg(unix)]
            {
                Ok(Some(metadata.mode() & 0o7777))
            }
            #[cfg(not(unix))]
            {
                Ok(None)
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(CommandError::new(
            "IO_ERROR",
            "Gagal memeriksa berkas tujuan.",
        )),
    }
}

fn resolve_save_target(root: &Path, raw_path: &str) -> Result<(PathBuf, String), CommandError> {
    let relative = validate_relative_subpath(raw_path).map_err(|error| {
        if error.code == "ACCESS_DENIED" {
            CommandError::new(
                "OUTSIDE_WORKSPACE",
                "Target harus berada di dalam workspace aktif.",
            )
        } else {
            error
        }
    })?;
    let canonical_root = canonical_workspace_root(root)?;
    let candidate = canonical_root.join(relative);
    let parent = candidate
        .parent()
        .ok_or_else(|| CommandError::new("INVALID_PATH", "Folder induk target tidak valid."))?;
    let canonical_parent = fs::canonicalize(parent)
        .map_err(|_| CommandError::new("INVALID_PATH", "Folder induk target tidak ditemukan."))?;
    if !canonical_parent.starts_with(&canonical_root) {
        return Err(CommandError::new(
            "OUTSIDE_WORKSPACE",
            "Target harus berada di dalam workspace aktif.",
        ));
    }
    let file_name = candidate
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .ok_or_else(|| CommandError::new("INVALID_PATH", "Nama target tidak valid."))?;
    let canonical_target = canonical_parent.join(file_name);
    validate_save_target_metadata(&canonical_target)?;
    let normalized_path = relative_posix_utf8(&canonical_root, &canonical_target)?;
    Ok((canonical_target, normalized_path))
}

fn selected_save_path_to_relative(root: &Path, selected: &Path) -> Result<String, CommandError> {
    if !selected.is_absolute() {
        return Err(CommandError::new(
            "INVALID_PATH",
            "Dialog menghasilkan jalur target yang tidak valid.",
        ));
    }
    let file_name = selected
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .ok_or_else(|| CommandError::new("INVALID_PATH", "Nama target tidak valid."))?;
    let parent = selected
        .parent()
        .ok_or_else(|| CommandError::new("INVALID_PATH", "Folder induk target tidak valid."))?;
    let canonical_root = canonical_workspace_root(root)?;
    let canonical_parent = fs::canonicalize(parent)
        .map_err(|_| CommandError::new("INVALID_PATH", "Folder induk target tidak ditemukan."))?;
    if !canonical_parent.starts_with(&canonical_root) {
        return Err(CommandError::new(
            "OUTSIDE_WORKSPACE",
            "Target harus berada di dalam workspace aktif.",
        ));
    }
    let canonical_target = canonical_parent.join(file_name);
    validate_save_target_metadata(&canonical_target)?;
    relative_posix_utf8(&canonical_root, &canonical_target)
}

struct TempFileCleanup {
    path: PathBuf,
    armed: bool,
}

impl TempFileCleanup {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempFileCleanup {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn write_file_atomically(target: &Path, content: &[u8]) -> Result<(), CommandError> {
    validate_file_size(content.len() as u64)?;
    write_file_atomically_with(target, |temp_file| temp_file.write_all(content))
}

fn write_file_atomically_with(
    target: &Path,
    write_contents: impl FnOnce(&mut fs::File) -> std::io::Result<()>,
) -> Result<(), CommandError> {
    let parent = target
        .parent()
        .ok_or_else(|| CommandError::new("INVALID_PATH", "Folder induk target tidak valid."))?;
    let existing_mode = validate_save_target_metadata(target)?;

    let mut opened_temp = None;
    for _ in 0..32 {
        let counter = SAVE_TEMP_FILE_COUNTER.fetch_add(1, AtomicOrdering::Relaxed);
        let temp_name = format!(
            "{SAVE_TEMP_FILE_PREFIX}{}-{counter}.tmp",
            std::process::id()
        );
        let temp_path = parent.join(temp_name);
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
        {
            Ok(file) => {
                opened_temp = Some((temp_path, file));
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => {
                return Err(CommandError::new(
                    "IO_ERROR",
                    "Gagal menyiapkan berkas sementara untuk penyimpanan.",
                ));
            }
        }
    }

    let (temp_path, mut temp_file) = opened_temp.ok_or_else(|| {
        CommandError::new(
            "IO_ERROR",
            "Gagal membuat berkas sementara untuk penyimpanan.",
        )
    })?;
    let mut cleanup = TempFileCleanup::new(temp_path.clone());

    write_contents(&mut temp_file)
        .map_err(|_| CommandError::new("IO_ERROR", "Gagal menulis berkas sementara."))?;
    #[cfg(unix)]
    if let Some(mode) = existing_mode {
        temp_file
            .set_permissions(fs::Permissions::from_mode(mode))
            .map_err(|_| CommandError::new("IO_ERROR", "Gagal mempertahankan izin berkas."))?;
    }
    #[cfg(not(unix))]
    let _ = existing_mode;
    temp_file
        .sync_all()
        .map_err(|_| CommandError::new("IO_ERROR", "Gagal menyinkronkan berkas sementara."))?;
    drop(temp_file);

    fs::rename(&temp_path, target)
        .map_err(|_| CommandError::new("IO_ERROR", "Gagal menyimpan perubahan berkas."))?;
    cleanup.disarm();
    Ok(())
}

pub(crate) fn validate_relative_subpath(raw_path: &str) -> Result<PathBuf, CommandError> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err(CommandError::new(
            "INVALID_PATH",
            "Jalur berkas tidak boleh kosong.",
        ));
    }

    let path = Path::new(trimmed);
    if path.is_absolute() {
        return Err(CommandError::new(
            "INVALID_PATH",
            "Gunakan jalur relatif terhadap workspace.",
        ));
    }

    let mut clean = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Normal(part) => clean.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(CommandError::new(
                    "ACCESS_DENIED",
                    "Jalur berkas tidak diizinkan keluar dari folder workspace.",
                ));
            }
        }
    }

    if clean.as_os_str().is_empty() {
        return Err(CommandError::new(
            "INVALID_PATH",
            "Jalur berkas tidak valid.",
        ));
    }

    Ok(clean)
}

fn ensure_nearest_existing_ancestor_inside_root(
    allowed_root: &Path,
    target: &Path,
) -> Result<(), CommandError> {
    let mut cursor = target.parent();
    while let Some(ancestor) = cursor {
        if ancestor.exists() {
            let canonical = fs::canonicalize(ancestor).map_err(|_| {
                CommandError::new("INVALID_PATH", "Direktori induk tidak dapat diakses.")
            })?;
            if !canonical.starts_with(allowed_root) {
                return Err(CommandError::new(
                    "ACCESS_DENIED",
                    "Jalur tujuan berada di luar folder workspace.",
                ));
            }
            return Ok(());
        }
        cursor = ancestor.parent();
    }

    Err(CommandError::new(
        "INVALID_PATH",
        "Direktori induk tidak valid.",
    ))
}

fn copy_directory_recursive(src: &Path, dst: &Path, depth: usize) -> Result<(), CommandError> {
    if depth > MAX_TREE_DEPTH {
        return Err(CommandError::new(
            "INVALID_PATH",
            "Kedalaman folder melebihi batas yang diizinkan.",
        ));
    }

    fs::create_dir_all(dst)
        .map_err(|_| CommandError::new("IO_ERROR", "Gagal membuat direktori salinan."))?;

    let entries = fs::read_dir(src)
        .map_err(|_| CommandError::new("IO_ERROR", "Gagal membaca isi direktori sumber."))?;

    for entry_result in entries {
        let entry = entry_result
            .map_err(|_| CommandError::new("IO_ERROR", "Gagal membaca entri direktori."))?;
        let file_type = entry
            .file_type()
            .map_err(|_| CommandError::new("IO_ERROR", "Gagal memeriksa tipe entri."))?;

        if file_type.is_symlink() {
            continue;
        }

        let target_child = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_directory_recursive(&entry.path(), &target_child, depth + 1)?;
        } else if file_type.is_file() {
            fs::copy(entry.path(), &target_child)
                .map_err(|_| CommandError::new("IO_ERROR", "Gagal menyalin berkas."))?;
        }
    }

    Ok(())
}

fn scan_directory_recursive(
    root: &Path,
    current_dir: &Path,
    depth: usize,
) -> Result<Vec<FileNode>, CommandError> {
    if depth > MAX_TREE_DEPTH {
        return Ok(Vec::new());
    }

    let entries = fs::read_dir(current_dir)
        .map_err(|_| CommandError::new("IO_ERROR", "Gagal membaca isi direktori proyek."))?;

    let mut nodes = Vec::new();
    for entry_result in entries {
        let entry = match entry_result {
            Ok(item) => item,
            Err(_) => continue,
        };

        let file_name = entry.file_name().to_string_lossy().to_string();
        let file_type = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };

        if file_type.is_symlink() {
            continue;
        }

        let entry_path = entry.path();
        let rel_path = to_relative_posix(root, &entry_path)?;

        if file_type.is_dir() {
            if file_name == ".git" {
                continue;
            } else if DISPLAY_ONLY_IGNORED_DIRS.contains(&file_name.as_str()) {
                let children = scan_display_only_subdirs(root, &entry_path, depth + 1)?;
                nodes.push(FileNode {
                    name: file_name,
                    path: rel_path,
                    kind: "directory".to_string(),
                    language: None,
                    children: Some(children),
                });
            } else if IGNORED_DIRS.contains(&file_name.as_str()) {
                continue;
            } else {
                let children = scan_directory_recursive(root, &entry_path, depth + 1)?;
                nodes.push(FileNode {
                    name: file_name,
                    path: rel_path,
                    kind: "directory".to_string(),
                    language: None,
                    children: Some(children),
                });
            }
        } else if file_type.is_file() {
            nodes.push(FileNode {
                name: file_name,
                path: rel_path,
                kind: "file".to_string(),
                language: Some(detect_language(&entry_path)),
                children: None,
            });
        }
    }

    nodes.sort_by(|a, b| match (a.kind.as_str(), b.kind.as_str()) {
        ("directory", "file") => Ordering::Less,
        ("file", "directory") => Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });

    Ok(nodes)
}

fn scan_display_only_subdirs(
    root: &Path,
    directory: &Path,
    depth: usize,
) -> Result<Vec<FileNode>, CommandError> {
    if depth >= MAX_TREE_DEPTH {
        return Ok(Vec::new());
    }

    let Ok(entries) = fs::read_dir(directory) else {
        return Ok(Vec::new());
    };

    // Inspect at most 5,000 raw entries before sorting and capping visible folders.
    let raw_entry_limit = MAX_DISPLAY_ONLY_SUBDIRS.saturating_mul(10);
    let mut nodes = Vec::new();
    for entry in entries.take(raw_entry_limit).flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_dir() || file_type.is_symlink() {
            continue;
        }

        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".git" {
            continue;
        }
        let path = to_relative_posix(root, &entry.path())?;
        nodes.push(FileNode {
            name,
            path,
            kind: "directory".to_string(),
            language: None,
            children: Some(Vec::new()),
        });
    }

    nodes.sort_by_key(|node| node.name.to_lowercase());
    nodes.truncate(MAX_DISPLAY_ONLY_SUBDIRS);
    Ok(nodes)
}

pub(crate) fn get_locked_workspace_root(state: &AppState) -> Result<PathBuf, CommandError> {
    let guard = state
        .workspace_root
        .lock()
        .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses state workspace."))?;
    guard
        .clone()
        .ok_or_else(|| CommandError::new("NO_WORKSPACE", "Belum ada folder workspace yang dibuka."))
}

async fn activate_workspace_root(
    app: &tauri::AppHandle,
    state: &tauri::State<'_, AppState>,
    canonical_root: PathBuf,
) -> Result<WorkspaceRoot, CommandError> {
    let name = canonical_root
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "workspace".to_string());
    let path_string = canonical_root.to_string_lossy().to_string();

    let watcher_app = app.clone();
    let watcher_root = canonical_root.clone();
    let watcher = tauri::async_runtime::spawn_blocking(move || {
        WorkspaceWatcher::start(watcher_app, watcher_root)
    })
    .await
    .map_err(|_| CommandError::new("WATCHER_ERROR", "Gagal memulai pemantau workspace."))??;
    if let Some(previous) = take_workspace_watcher(state) {
        tauri::async_runtime::spawn_blocking(move || previous.stop())
            .await
            .map_err(|_| {
                CommandError::new(
                    "WATCHER_ERROR",
                    "Gagal menghentikan pemantau workspace lama.",
                )
            })?;
    }
    set_workspace_watcher(state, watcher);

    if let Ok(mut ts_guard) = state.tree_sitter.lock() {
        ts_guard.clear();
    }
    if let Ok(mut lsp_guard) = state.lsp.lock() {
        lsp_guard.stop_all();
    }

    {
        let mut guard = state.workspace_root.lock().map_err(|_| {
            CommandError::new("STATE_LOCK_ERROR", "Gagal menyimpan state workspace.")
        })?;
        *guard = Some(canonical_root);
    }

    Ok(WorkspaceRoot {
        name,
        path: path_string,
    })
}

#[tauri::command]
pub async fn open_workspace_folder(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<Option<WorkspaceRoot>, CommandError> {
    let dialog_app = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        dialog_app.dialog().file().blocking_pick_folder()
    })
    .await
    .map_err(|_| CommandError::new("DIALOG_ERROR", "Gagal menjalankan dialog folder."))?;

    let Some(file_path) = picked else {
        return Ok(None);
    };

    let raw_path = file_path
        .into_path()
        .map_err(|_| CommandError::new("INVALID_PATH", "Folder yang dipilih tidak valid."))?;

    let path_for_validation = raw_path.clone();
    let canonical_root = tauri::async_runtime::spawn_blocking(move || {
        recent_projects::validate_workspace_directory(&path_for_validation)
    })
    .await
    .map_err(|_| CommandError::new("INVALID_PATH", "Folder yang dipilih tidak dapat diakses."))??;

    activate_workspace_root(&app, &state, canonical_root)
        .await
        .map(Some)
}

fn ensure_workspace_matches(state: &AppState, expected_root: &Path) -> Result<(), CommandError> {
    let current_root = get_locked_workspace_root(state).map_err(|error| {
        if error.code == "NO_WORKSPACE" {
            CommandError::new(
                "WORKSPACE_CHANGED",
                "Workspace berubah saat dialog terbuka.",
            )
        } else {
            error
        }
    })?;
    let canonical_current = canonical_workspace_root(&current_root)?;
    if canonical_current != expected_root {
        return Err(CommandError::new(
            "WORKSPACE_CHANGED",
            "Workspace berubah saat dialog terbuka.",
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn pick_save_as_path(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    default_name: Option<String>,
) -> Result<Option<SaveAsSelection>, CommandError> {
    let root = get_locked_workspace_root(&state)?;
    let canonical_root =
        tauri::async_runtime::spawn_blocking(move || canonical_workspace_root(&root))
            .await
            .map_err(|_| CommandError::new("INVALID_PATH", "Workspace tidak dapat diakses."))??;

    let safe_default_name = default_name
        .as_deref()
        .and_then(|name| Path::new(name).file_name())
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .map(str::to_owned);
    let dialog_app = app.clone();
    let dialog_root = canonical_root.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = dialog_app
            .dialog()
            .file()
            .set_directory(&dialog_root)
            .set_title("Simpan Berkas Sebagai");
        if let Some(name) = safe_default_name {
            dialog = dialog.set_file_name(name);
        }
        if let Some(window) = dialog_app.get_webview_window("main") {
            dialog = dialog.set_parent(&window);
        }
        dialog.blocking_save_file()
    })
    .await
    .map_err(|_| CommandError::new("DIALOG_ERROR", "Gagal menjalankan dialog simpan."))?;

    ensure_workspace_matches(&state, &canonical_root)?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let selected = picked
        .into_path()
        .map_err(|_| CommandError::new("INVALID_PATH", "Target simpan tidak valid."))?;
    let validation_root = canonical_root.clone();
    let relative_path = tauri::async_runtime::spawn_blocking(move || {
        selected_save_path_to_relative(&validation_root, &selected)
    })
    .await
    .map_err(|_| CommandError::new("INVALID_PATH", "Target simpan tidak dapat diakses."))??;

    Ok(Some(SaveAsSelection {
        path: relative_path,
        workspace_path: canonical_root.to_string_lossy().into_owned(),
    }))
}

#[tauri::command]
pub async fn save_file_as(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    file_path: String,
    content: String,
) -> Result<SavedFile, CommandError> {
    validate_content_size(&content)?;
    let root = get_locked_workspace_root(&state)?;
    let canonical_root =
        tauri::async_runtime::spawn_blocking(move || canonical_workspace_root(&root))
            .await
            .map_err(|_| CommandError::new("INVALID_PATH", "Workspace tidak dapat diakses."))??;
    if canonical_root.to_string_lossy() != workspace_path {
        return Err(CommandError::new(
            "WORKSPACE_CHANGED",
            "Workspace berubah saat dialog terbuka.",
        ));
    }
    let write_root = canonical_root.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let (target, normalized_path) = resolve_save_target(&write_root, &file_path)?;
        write_file_atomically(&target, content.as_bytes())?;
        let name = target
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| CommandError::new("INVALID_PATH", "Nama target tidak valid."))?
            .to_owned();
        let language = detect_language(&target);
        Ok(SavedFile {
            path: normalized_path,
            name,
            language,
        })
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal menyimpan berkas."))?
}

#[tauri::command]
pub async fn open_recent_project(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    project_path: String,
) -> Result<WorkspaceRoot, CommandError> {
    let validation_app = app.clone();
    let canonical_root = tauri::async_runtime::spawn_blocking(move || {
        recent_projects::validate_recent_project(&validation_app, &project_path)
    })
    .await
    .map_err(|_| CommandError::new("INVALID_PATH", "Folder proyek tidak dapat diakses."))??;

    activate_workspace_root(&app, &state, canonical_root).await
}

#[tauri::command]
pub async fn close_workspace(state: tauri::State<'_, AppState>) -> Result<(), CommandError> {
    if let Some(watcher) = take_workspace_watcher(&state) {
        tauri::async_runtime::spawn_blocking(move || watcher.stop())
            .await
            .map_err(|_| {
                CommandError::new("WATCHER_ERROR", "Gagal menghentikan pemantau workspace.")
            })?;
    }
    let mut guard = state.workspace_root.lock().map_err(|_| {
        CommandError::new("STATE_LOCK_ERROR", "Gagal membersihkan state workspace.")
    })?;
    *guard = None;
    Ok(())
}

#[tauri::command]
pub async fn list_directory_tree(
    state: tauri::State<'_, AppState>,
    root_path: String,
) -> Result<Vec<FileNode>, CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;
    let requested_root = fs::canonicalize(&root_path)
        .map_err(|_| CommandError::new("INVALID_PATH", "Direktori workspace tidak ditemukan."))?;

    if requested_root != allowed_root {
        return Err(CommandError::new(
            "ACCESS_DENIED",
            "Akses direktori di luar workspace aktif ditolak.",
        ));
    }

    tauri::async_runtime::spawn_blocking(move || {
        scan_directory_recursive(&allowed_root, &allowed_root, 0)
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal memindai struktur direktori."))?
}

#[tauri::command]
pub async fn read_file_content(
    state: tauri::State<'_, AppState>,
    file_path: String,
) -> Result<FileDocument, CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&file_path)?;

    tauri::async_runtime::spawn_blocking(move || {
        let candidate = allowed_root.join(&rel_path);
        let canonical_file = fs::canonicalize(&candidate)
            .map_err(|_| CommandError::new("FILE_NOT_FOUND", "Berkas tidak ditemukan."))?;

        if !canonical_file.starts_with(&allowed_root) {
            return Err(CommandError::new(
                "ACCESS_DENIED",
                "Akses berkas di luar workspace ditolak.",
            ));
        }

        let metadata = fs::metadata(&canonical_file)
            .map_err(|_| CommandError::new("IO_ERROR", "Gagal membaca metadata berkas."))?;

        if !metadata.is_file() {
            return Err(CommandError::new(
                "INVALID_PATH",
                "Target yang dibuka bukan berkas teks.",
            ));
        }

        validate_file_size(metadata.len())?;

        let content = fs::read_to_string(&canonical_file).map_err(|_| {
            CommandError::new("INVALID_ENCODING", "Berkas bukan teks UTF-8 yang valid.")
        })?;

        let name = canonical_file
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "untitled".to_string());

        let normalized_rel = to_relative_posix(&allowed_root, &canonical_file)?;
        let language = detect_language(&canonical_file);

        Ok(FileDocument {
            path: normalized_rel,
            name,
            language,
            content,
        })
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal membaca berkas."))?
}

fn image_mime_type(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut encoded = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let first = chunk[0];
        let second = chunk.get(1).copied();
        let third = chunk.get(2).copied();
        encoded.push(TABLE[(first >> 2) as usize] as char);
        encoded.push(TABLE[(((first & 0x03) << 4) | second.unwrap_or(0) >> 4) as usize] as char);
        if let Some(second) = second {
            encoded
                .push(TABLE[(((second & 0x0f) << 2) | third.unwrap_or(0) >> 6) as usize] as char);
        } else {
            encoded.push('=');
        }
        if let Some(third) = third {
            encoded.push(TABLE[(third & 0x3f) as usize] as char);
        } else {
            encoded.push('=');
        }
    }
    encoded
}

#[tauri::command]
pub async fn read_image_file(
    state: tauri::State<'_, AppState>,
    file_path: String,
) -> Result<ImageFileData, CommandError> {
    const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
    let allowed_root = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&file_path)?;

    tauri::async_runtime::spawn_blocking(move || {
        let candidate = allowed_root.join(&rel_path);
        let mime_type = image_mime_type(&candidate).ok_or_else(|| {
            CommandError::new("UNSUPPORTED_IMAGE", "Format gambar tidak didukung.")
        })?;
        let canonical_root = canonical_workspace_root(&allowed_root)?;
        let canonical_file = fs::canonicalize(&candidate)
            .map_err(|_| CommandError::new("FILE_NOT_FOUND", "Berkas gambar tidak ditemukan."))?;
        if !canonical_file.starts_with(&canonical_root) {
            return Err(CommandError::new(
                "ACCESS_DENIED",
                "Akses berkas di luar workspace ditolak.",
            ));
        }

        let metadata = fs::metadata(&canonical_file)
            .map_err(|_| CommandError::new("IO_ERROR", "Gagal membaca metadata gambar."))?;
        if !metadata.is_file() {
            return Err(CommandError::new(
                "INVALID_PATH",
                "Target bukan berkas gambar.",
            ));
        }
        if metadata.len() > MAX_IMAGE_BYTES {
            return Err(CommandError::new(
                "FILE_TOO_LARGE",
                "Ukuran gambar melebihi batas 20 MB.",
            ));
        }
        let file = fs::File::open(&canonical_file)
            .map_err(|_| CommandError::new("IO_ERROR", "Gagal membaca gambar."))?;
        let mut bytes = Vec::with_capacity(metadata.len() as usize);
        file.take(MAX_IMAGE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| CommandError::new("IO_ERROR", "Gagal membaca gambar."))?;
        if bytes.len() as u64 > MAX_IMAGE_BYTES {
            return Err(CommandError::new(
                "FILE_TOO_LARGE",
                "Ukuran gambar melebihi batas 20 MB.",
            ));
        }
        let size_bytes = bytes.len() as u64;
        Ok(ImageFileData {
            mime_type: mime_type.to_string(),
            base64: encode_base64(&bytes),
            size_bytes,
        })
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal membaca gambar."))?
}

#[tauri::command]
pub async fn write_file_content(
    state: tauri::State<'_, AppState>,
    file_path: String,
    content: String,
) -> Result<(), CommandError> {
    validate_content_size(&content)?;
    let allowed_root = get_locked_workspace_root(&state)?;

    tauri::async_runtime::spawn_blocking(move || {
        let (target, _) = resolve_save_target(&allowed_root, &file_path)?;
        write_file_atomically(&target, content.as_bytes())
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal menyimpan berkas."))?
}

#[tauri::command]
pub async fn create_file(
    state: tauri::State<'_, AppState>,
    file_path: String,
) -> Result<FileDocument, CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&file_path)?;

    tauri::async_runtime::spawn_blocking(move || {
        let candidate = allowed_root.join(&rel_path);
        ensure_nearest_existing_ancestor_inside_root(&allowed_root, &candidate)?;

        if candidate.exists() {
            return Err(CommandError::new(
                "ALREADY_EXISTS",
                "Berkas atau folder dengan nama tersebut sudah ada.",
            ));
        }

        if let Some(parent) = candidate.parent() {
            fs::create_dir_all(parent).map_err(|_| {
                CommandError::new("IO_ERROR", "Gagal membuat direktori induk berkas.")
            })?;
        }

        fs::write(&candidate, b"")
            .map_err(|_| CommandError::new("IO_ERROR", "Gagal membuat berkas baru."))?;

        let canonical_file = fs::canonicalize(&candidate)
            .map_err(|_| CommandError::new("IO_ERROR", "Gagal memverifikasi berkas baru."))?;

        if !canonical_file.starts_with(&allowed_root) {
            return Err(CommandError::new(
                "ACCESS_DENIED",
                "Berkas berada di luar workspace.",
            ));
        }

        let name = canonical_file
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "untitled".to_string());
        let normalized_rel = to_relative_posix(&allowed_root, &canonical_file)?;
        let language = detect_language(&canonical_file);

        Ok(FileDocument {
            path: normalized_rel,
            name,
            language,
            content: String::new(),
        })
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal membuat berkas baru."))?
}

#[tauri::command]
pub async fn create_directory(
    state: tauri::State<'_, AppState>,
    dir_path: String,
) -> Result<(), CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&dir_path)?;

    tauri::async_runtime::spawn_blocking(move || {
        let candidate = allowed_root.join(&rel_path);
        ensure_nearest_existing_ancestor_inside_root(&allowed_root, &candidate)?;

        if candidate.exists() {
            return Err(CommandError::new(
                "ALREADY_EXISTS",
                "Folder atau berkas dengan nama tersebut sudah ada.",
            ));
        }

        fs::create_dir_all(&candidate)
            .map_err(|_| CommandError::new("IO_ERROR", "Gagal membuat folder baru."))
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal membuat folder baru."))?
}

#[tauri::command]
pub async fn rename_entry(
    state: tauri::State<'_, AppState>,
    old_path: String,
    new_path: String,
) -> Result<String, CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;
    let old_rel = validate_relative_subpath(&old_path)?;
    let new_rel = validate_relative_subpath(&new_path)?;

    tauri::async_runtime::spawn_blocking(move || {
        let src = allowed_root.join(&old_rel);
        let dst = allowed_root.join(&new_rel);

        let canonical_src = fs::canonicalize(&src).map_err(|_| {
            CommandError::new("FILE_NOT_FOUND", "Target yang akan diubah tidak ditemukan.")
        })?;

        if !canonical_src.starts_with(&allowed_root) || canonical_src == allowed_root {
            return Err(CommandError::new(
                "ACCESS_DENIED",
                "Perubahan nama di luar workspace ditolak.",
            ));
        }

        ensure_nearest_existing_ancestor_inside_root(&allowed_root, &dst)?;

        if dst.exists() {
            return Err(CommandError::new(
                "ALREADY_EXISTS",
                "Nama tujuan sudah digunakan di folder tersebut.",
            ));
        }

        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)
                .map_err(|_| CommandError::new("IO_ERROR", "Gagal menyiapkan folder tujuan."))?;
        }

        fs::rename(&canonical_src, &dst).map_err(|_| {
            CommandError::new("IO_ERROR", "Gagal mengubah nama berkas atau folder.")
        })?;

        let canonical_dst = fs::canonicalize(&dst)
            .map_err(|_| CommandError::new("IO_ERROR", "Gagal memverifikasi jalur tujuan."))?;

        to_relative_posix(&allowed_root, &canonical_dst)
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal mengubah nama."))?
}

#[tauri::command]
pub async fn delete_entry(
    state: tauri::State<'_, AppState>,
    target_path: String,
) -> Result<(), CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&target_path)?;

    tauri::async_runtime::spawn_blocking(move || {
        let candidate = allowed_root.join(&rel_path);
        let parent = candidate
            .parent()
            .ok_or_else(|| CommandError::new("INVALID_PATH", "Jalur target tidak valid."))?;

        let canonical_parent = fs::canonicalize(parent)
            .map_err(|_| CommandError::new("FILE_NOT_FOUND", "Folder induk tidak ditemukan."))?;

        if !canonical_parent.starts_with(&allowed_root) {
            return Err(CommandError::new(
                "ACCESS_DENIED",
                "Penghapusan di luar workspace ditolak.",
            ));
        }

        let meta = fs::symlink_metadata(&candidate).map_err(|_| {
            CommandError::new("FILE_NOT_FOUND", "Berkas atau folder tidak ditemukan.")
        })?;

        if meta.file_type().is_symlink() || meta.is_file() {
            fs::remove_file(&candidate)
                .map_err(|_| CommandError::new("IO_ERROR", "Gagal menghapus berkas."))
        } else if meta.is_dir() {
            let canonical_dir = fs::canonicalize(&candidate)
                .map_err(|_| CommandError::new("IO_ERROR", "Gagal memverifikasi folder target."))?;
            if !canonical_dir.starts_with(&allowed_root) || canonical_dir == allowed_root {
                return Err(CommandError::new(
                    "ACCESS_DENIED",
                    "Penghapusan folder utama workspace ditolak.",
                ));
            }
            fs::remove_dir_all(&canonical_dir)
                .map_err(|_| CommandError::new("IO_ERROR", "Gagal menghapus folder."))
        } else {
            Err(CommandError::new(
                "INVALID_PATH",
                "Tipe target tidak didukung.",
            ))
        }
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal menghapus target."))?
}

#[tauri::command]
pub async fn copy_entry(
    state: tauri::State<'_, AppState>,
    source_path: String,
    dest_path: String,
) -> Result<String, CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;
    let src_rel = validate_relative_subpath(&source_path)?;
    let dst_rel = validate_relative_subpath(&dest_path)?;

    tauri::async_runtime::spawn_blocking(move || {
        let src = allowed_root.join(&src_rel);
        let dst = allowed_root.join(&dst_rel);

        let canonical_src = fs::canonicalize(&src).map_err(|_| {
            CommandError::new(
                "FILE_NOT_FOUND",
                "Berkas atau folder sumber tidak ditemukan.",
            )
        })?;

        if !canonical_src.starts_with(&allowed_root) || canonical_src == allowed_root {
            return Err(CommandError::new(
                "ACCESS_DENIED",
                "Penyalinan dari luar workspace ditolak.",
            ));
        }

        ensure_nearest_existing_ancestor_inside_root(&allowed_root, &dst)?;

        if dst.starts_with(&canonical_src) {
            return Err(CommandError::new(
                "INVALID_PATH",
                "Tidak dapat menyalin folder ke dalam dirinya sendiri.",
            ));
        }

        if dst.exists() {
            return Err(CommandError::new(
                "ALREADY_EXISTS",
                "Target tujuan dengan nama tersebut sudah ada.",
            ));
        }

        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)
                .map_err(|_| CommandError::new("IO_ERROR", "Gagal menyiapkan folder tujuan."))?;
        }

        if canonical_src.is_dir() {
            copy_directory_recursive(&canonical_src, &dst, 0)?;
        } else {
            fs::copy(&canonical_src, &dst)
                .map_err(|_| CommandError::new("IO_ERROR", "Gagal menyalin berkas."))?;
        }

        let canonical_dst = fs::canonicalize(&dst)
            .map_err(|_| CommandError::new("IO_ERROR", "Gagal memverifikasi hasil salinan."))?;

        to_relative_posix(&allowed_root, &canonical_dst)
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal menyalin item."))?
}

#[tauri::command]
pub async fn open_containing_folder(
    state: tauri::State<'_, AppState>,
    target_path: Option<String>,
) -> Result<(), CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;
    let validated_rel = match target_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => Some(validate_relative_subpath(raw)?),
        None => None,
    };

    tauri::async_runtime::spawn_blocking(move || {
        let folder_to_open = match validated_rel {
            Some(rel) => {
                let candidate = allowed_root.join(&rel);
                let canonical_target = fs::canonicalize(&candidate).map_err(|_| {
                    CommandError::new("FILE_NOT_FOUND", "Berkas atau folder tidak ditemukan.")
                })?;

                if !canonical_target.starts_with(&allowed_root) {
                    return Err(CommandError::new(
                        "ACCESS_DENIED",
                        "Akses folder di luar workspace ditolak.",
                    ));
                }

                if canonical_target.is_dir() {
                    canonical_target
                } else {
                    let parent = canonical_target.parent().ok_or_else(|| {
                        CommandError::new("INVALID_PATH", "Folder induk tidak valid.")
                    })?;
                    if !parent.starts_with(&allowed_root) {
                        return Err(CommandError::new(
                            "ACCESS_DENIED",
                            "Folder induk berada di luar workspace.",
                        ));
                    }
                    parent.to_path_buf()
                }
            }
            None => allowed_root,
        };

        Command::new("xdg-open")
            .arg(&folder_to_open)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| {
                CommandError::new(
                    "IO_ERROR",
                    "Gagal membuka pengelola berkas sistem (xdg-open).",
                )
            })?;

        Ok(())
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal membuka folder di sistem."))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new() -> Self {
            let unique = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.as_nanos())
                .unwrap_or_default();
            let path = std::env::temp_dir().join(format!(
                "studiohook-save-test-{}-{unique}",
                std::process::id()
            ));
            fs::create_dir_all(&path).expect("temporary test directory should be created");
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn tree_shows_ignored_directories_and_only_their_first_level_subdirectories() {
        let workspace = TestDirectory::new();
        for folder in [
            "node_modules",
            "dist",
            ".git",
            "target",
            ".next",
            "__pycache__",
        ] {
            fs::create_dir(workspace.path().join(folder))
                .expect("test directory should be created");
            fs::write(workspace.path().join(folder).join("inside.txt"), "content")
                .expect("test file should be created");
        }
        for folder in ["node_modules", "dist", "target", ".next"] {
            for child in ["react", "vite"] {
                let child_path = workspace.path().join(folder).join(child);
                fs::create_dir(&child_path).expect("first-level directory should be created");
                fs::create_dir(child_path.join("nested"))
                    .expect("second-level directory should be created");
                fs::write(child_path.join("nested").join("deep.txt"), "content")
                    .expect("second-level file should be created");
                fs::write(child_path.join("direct.txt"), "content")
                    .expect("first-level file should be created");
            }
        }
        fs::write(
            workspace.path().join("__pycache__").join("module.pyc"),
            "bytecode",
        )
        .expect("pyc test file should be created");

        let nodes = scan_directory_recursive(workspace.path(), workspace.path(), 0)
            .expect("workspace tree should be scanned");

        for folder in ["node_modules", "dist", "target", ".next", "__pycache__"] {
            let node = nodes
                .iter()
                .find(|node| node.name == folder)
                .expect("display-only directory should be visible");
            assert_eq!(node.kind, "directory");
            let children = node
                .children
                .as_ref()
                .expect("folder children should be present");
            if folder == "__pycache__" {
                assert!(children.is_empty());
                continue;
            }
            assert_eq!(children.len(), 2);
            assert!(children.iter().all(|child| child.kind == "directory"));
            assert!(children
                .iter()
                .all(|child| child.children.as_ref().is_some_and(Vec::is_empty)));
            assert!(!children
                .iter()
                .any(|child| child.path.ends_with("direct.txt")));
        }

        for folder in [".git"] {
            assert!(!nodes.iter().any(|node| node.name == folder));
        }
    }

    #[test]
    fn display_only_subdirectory_scan_is_capped() {
        let workspace = TestDirectory::new();
        let parent = workspace.path().join("node_modules");
        fs::create_dir(&parent).expect("parent directory should be created");
        for index in 0..=MAX_DISPLAY_ONLY_SUBDIRS {
            fs::create_dir(parent.join(format!("sub-{index:04}")))
                .expect("subdirectory should be created");
        }

        let children = scan_display_only_subdirs(workspace.path(), &parent, 1)
            .expect("display-only subdirectories should be scanned");
        assert_eq!(children.len(), MAX_DISPLAY_ONLY_SUBDIRS);
        assert!(children
            .iter()
            .all(|child| child.children.as_ref().is_some_and(Vec::is_empty)));
    }

    #[test]
    fn save_target_rejects_outside_workspace_without_exposing_root_path() {
        let workspace = TestDirectory::new();
        let error = resolve_save_target(workspace.path(), "../outside/file.rs")
            .expect_err("parent traversal should be rejected");

        assert_eq!(error.code, "OUTSIDE_WORKSPACE");
        assert!(!error
            .message
            .contains(workspace.path().to_string_lossy().as_ref()));
    }

    #[test]
    fn save_target_rejects_missing_parent_and_directory_targets() {
        let workspace = TestDirectory::new();
        fs::create_dir(workspace.path().join("folder"))
            .expect("test target directory should be created");

        let missing_parent = resolve_save_target(workspace.path(), "missing/file.rs")
            .expect_err("missing parent should be rejected");
        let directory = resolve_save_target(workspace.path(), "folder")
            .expect_err("directory target should be rejected");

        assert_eq!(missing_parent.code, "INVALID_PATH");
        assert_eq!(directory.code, "INVALID_PATH");
        assert!(resolve_save_target(workspace.path(), "new.rs").is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn save_target_rejects_live_and_dangling_symlinks() {
        use std::os::unix::ffi::OsStringExt;
        use std::os::unix::fs::symlink;

        let workspace = TestDirectory::new();
        let outside = TestDirectory::new();
        fs::write(outside.path().join("external.rs"), "outside")
            .expect("outside target should be created");
        symlink(
            outside.path().join("external.rs"),
            workspace.path().join("live-link.rs"),
        )
        .expect("live symlink should be created");
        symlink(
            workspace.path().join("missing.rs"),
            workspace.path().join("dangling-link.rs"),
        )
        .expect("dangling symlink should be created");

        let live = resolve_save_target(workspace.path(), "live-link.rs")
            .expect_err("live symlink should be rejected");
        let dangling = resolve_save_target(workspace.path(), "dangling-link.rs")
            .expect_err("dangling symlink should be rejected");
        let non_utf8_name = std::ffi::OsString::from_vec(vec![b'f', 0xff]);
        let non_utf8_target = workspace.path().join(non_utf8_name);
        let non_utf8 = selected_save_path_to_relative(workspace.path(), &non_utf8_target)
            .expect_err("non-UTF-8 target should be rejected");

        assert_eq!(live.code, "INVALID_PATH");
        assert_eq!(dangling.code, "INVALID_PATH");
        assert_eq!(non_utf8.code, "INVALID_PATH");
    }

    #[test]
    fn file_reads_and_writes_reject_content_over_two_mibibytes_by_utf8_bytes() {
        let too_large_utf8 = "é".repeat(MAX_FILE_BYTES as usize / 2 + 1);
        assert_eq!(too_large_utf8.len() as u64, MAX_FILE_BYTES + 2);
        assert_eq!(
            validate_content_size(&too_large_utf8)
                .expect_err("oversized UTF-8 content should be rejected")
                .code,
            "FILE_TOO_LARGE"
        );

        let workspace = TestDirectory::new();
        let too_large_target = workspace.path().join("oversized-save.txt");
        assert_eq!(
            write_file_atomically(&too_large_target, too_large_utf8.as_bytes())
                .expect_err("oversized save should be rejected before temp creation")
                .code,
            "FILE_TOO_LARGE"
        );
        assert!(!too_large_target.exists());

        let large_file = workspace.path().join("large.txt");
        fs::write(&large_file, vec![b'x'; MAX_FILE_BYTES as usize + 1])
            .expect("oversized test file should be written");
        let file_size = fs::metadata(&large_file)
            .expect("test file metadata should be available")
            .len();
        assert_eq!(
            validate_file_size(file_size)
                .expect_err("oversized file read should be rejected")
                .code,
            "FILE_TOO_LARGE"
        );
        assert!(validate_file_size(MAX_FILE_BYTES).is_ok());
    }

    #[test]
    fn atomic_write_replaces_file_and_cleans_temp_after_write_failure() {
        let workspace = TestDirectory::new();
        let target = workspace.path().join("script.sh");
        fs::write(&target, "old content").expect("old target should be written");
        #[cfg(unix)]
        fs::set_permissions(&target, fs::Permissions::from_mode(0o755))
            .expect("executable permission should be set");

        write_file_atomically(&target, b"new content").expect("atomic replacement should succeed");

        assert_eq!(
            fs::read_to_string(&target).expect("target should be readable"),
            "new content"
        );
        #[cfg(unix)]
        assert_eq!(
            fs::metadata(&target)
                .expect("target metadata should be available")
                .mode()
                & 0o7777,
            0o755
        );
        assert!(fs::read_dir(workspace.path())
            .expect("workspace should be readable")
            .all(|entry| !entry
                .expect("directory entry should be readable")
                .file_name()
                .to_string_lossy()
                .starts_with(SAVE_TEMP_FILE_PREFIX)));

        let failed_target = workspace.path().join("failed.txt");
        let failed_write = write_file_atomically_with(&failed_target, |_| {
            Err(std::io::Error::other("simulated write failure"))
        })
        .expect_err("failed temp write should return an error");
        assert_eq!(failed_write.code, "IO_ERROR");
        assert!(!failed_target.exists());
        assert!(fs::read_dir(workspace.path())
            .expect("workspace should be readable after failed write")
            .all(|entry| !entry
                .expect("directory entry should be readable")
                .file_name()
                .to_string_lossy()
                .starts_with(SAVE_TEMP_FILE_PREFIX)));
    }
}
