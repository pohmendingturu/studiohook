use crate::lsp::LspManager;
use crate::pty::PtySession;
use crate::settings::SettingsStore;
use crate::tree_sitter_outline::TreeSitterManager;
use crate::watcher::{set_workspace_watcher, take_workspace_watcher, WorkspaceWatcher};
use serde::Serialize;
use std::cmp::Ordering;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use tauri_plugin_dialog::DialogExt;

const MAX_TREE_DEPTH: usize = 8;
pub(crate) const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
pub(crate) const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    ".next",
    "__pycache__",
];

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

#[derive(Default)]
pub struct AppState {
    pub settings: SettingsStore,
    pub workspace_root: Mutex<Option<PathBuf>>,
    pub watcher: Mutex<Option<WorkspaceWatcher>>,
    pub pty: Mutex<Option<PtySession>>,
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
            if IGNORED_DIRS.contains(&file_name.as_str()) {
                continue;
            }
            let children = scan_directory_recursive(root, &entry_path, depth + 1)?;
            nodes.push(FileNode {
                name: file_name,
                path: rel_path,
                kind: "directory".to_string(),
                language: None,
                children: Some(children),
            });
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

pub(crate) fn get_locked_workspace_root(state: &AppState) -> Result<PathBuf, CommandError> {
    let guard = state
        .workspace_root
        .lock()
        .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses state workspace."))?;
    guard
        .clone()
        .ok_or_else(|| CommandError::new("NO_WORKSPACE", "Belum ada folder workspace yang dibuka."))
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

    let canonical_root = fs::canonicalize(&raw_path).map_err(|_| {
        CommandError::new("INVALID_PATH", "Folder yang dipilih tidak dapat diakses.")
    })?;

    if !canonical_root.is_dir() {
        return Err(CommandError::new(
            "INVALID_PATH",
            "Target yang dipilih bukan direktori.",
        ));
    }

    let name = canonical_root
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "workspace".to_string());

    let path_string = canonical_root.to_string_lossy().to_string();

    let watcher_app = app.clone();
    let watcher_root = canonical_root.clone();
    let watcher = tauri::async_runtime::spawn_blocking(move || {
        WorkspaceWatcher::start(watcher_app, watcher_root)
    })
    .await
    .map_err(|_| CommandError::new("WATCHER_ERROR", "Gagal memulai pemantau workspace."))??;
    if let Some(previous) = take_workspace_watcher(&state) {
        tauri::async_runtime::spawn_blocking(move || previous.stop())
            .await
            .map_err(|_| {
                CommandError::new(
                    "WATCHER_ERROR",
                    "Gagal menghentikan pemantau workspace lama.",
                )
            })?;
    }
    set_workspace_watcher(&state, watcher);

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

    Ok(Some(WorkspaceRoot {
        name,
        path: path_string,
    }))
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

        if metadata.len() > MAX_FILE_BYTES {
            return Err(CommandError::new(
                "FILE_TOO_LARGE",
                "Ukuran berkas melebihi batas 2 MB untuk editor.",
            ));
        }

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

#[tauri::command]
pub async fn write_file_content(
    state: tauri::State<'_, AppState>,
    file_path: String,
    content: String,
) -> Result<(), CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&file_path)?;

    tauri::async_runtime::spawn_blocking(move || {
        let candidate = allowed_root.join(&rel_path);
        let parent = candidate.parent().ok_or_else(|| {
            CommandError::new("INVALID_PATH", "Direktori induk berkas tidak valid.")
        })?;

        let canonical_parent = fs::canonicalize(parent).map_err(|_| {
            CommandError::new("FILE_NOT_FOUND", "Direktori tujuan tidak ditemukan.")
        })?;

        if !canonical_parent.starts_with(&allowed_root) {
            return Err(CommandError::new(
                "ACCESS_DENIED",
                "Penulisan berkas di luar workspace ditolak.",
            ));
        }

        if candidate.exists() {
            let canonical_target = fs::canonicalize(&candidate)
                .map_err(|_| CommandError::new("IO_ERROR", "Gagal memverifikasi berkas tujuan."))?;
            if !canonical_target.starts_with(&allowed_root) {
                return Err(CommandError::new(
                    "ACCESS_DENIED",
                    "Penulisan melalui tautan di luar workspace ditolak.",
                ));
            }
        }

        fs::write(&candidate, content.as_bytes())
            .map_err(|_| CommandError::new("IO_ERROR", "Gagal menyimpan perubahan berkas."))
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
