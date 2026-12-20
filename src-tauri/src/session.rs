use crate::workspace::{get_locked_workspace_root, AppState, CommandError, MAX_FILE_BYTES};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Manager};

const SESSION_FILE_NAME: &str = "workspace_sessions.json";
const SESSION_FILE_VERSION: u32 = 1;
const MAX_SESSION_FILE_BYTES: usize = 1024 * 1024;
const MAX_SESSION_PROJECTS: usize = 10;
const MAX_SESSION_TABS_PER_PROJECT: usize = 32;
const MAX_SESSION_PATH_BYTES: usize = 4096;
const MAX_SESSION_LINE: u32 = 1_000_000;
const MAX_SESSION_COLUMN: u32 = 100_000;
const MAX_SESSION_SCROLL_TOP: u32 = 10_000_000;

static SESSION_LOCK: Mutex<()> = Mutex::new(());
static SESSION_TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SessionTab {
    pub path: String,
    pub line: u32,
    pub column: u32,
    pub scroll_top: u32,
}

impl Default for SessionTab {
    fn default() -> Self {
        Self {
            path: String::new(),
            line: 1,
            column: 1,
            scroll_top: 0,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WorkspaceSession {
    pub tabs: Vec<SessionTab>,
    pub active_tab_path: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ProjectSession {
    workspace_path: String,
    tabs: Vec<SessionTab>,
    active_tab_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct SessionFile {
    version: u32,
    projects: Vec<ProjectSession>,
}

impl Default for SessionFile {
    fn default() -> Self {
        Self {
            version: SESSION_FILE_VERSION,
            projects: Vec::new(),
        }
    }
}

fn session_file_path(app: &AppHandle) -> Result<PathBuf, CommandError> {
    app.path()
        .app_config_dir()
        .map(|directory| directory.join(SESSION_FILE_NAME))
        .map_err(|_| {
            CommandError::new(
                "SESSION_IO_ERROR",
                "Lokasi konfigurasi sesi tidak tersedia.",
            )
        })
}

fn lock_sessions() -> Result<MutexGuard<'static, ()>, CommandError> {
    SESSION_LOCK
        .lock()
        .map_err(|_| CommandError::new("SESSION_IO_ERROR", "Gagal mengakses penyimpanan sesi."))
}

fn valid_workspace_key(path: &str) -> bool {
    !path.is_empty() && path.len() <= MAX_SESSION_PATH_BYTES && Path::new(path).is_absolute()
}

fn session_relative_path(path: &str) -> Result<PathBuf, CommandError> {
    if path.is_empty()
        || path.len() > MAX_SESSION_PATH_BYTES
        || path.starts_with('/')
        || path.contains('\\')
        || path.contains('\0')
    {
        return Err(CommandError::new(
            "INVALID_PATH",
            "Jalur tab sesi tidak valid.",
        ));
    }

    let mut relative = PathBuf::new();
    for segment in path.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err(CommandError::new(
                "INVALID_PATH",
                "Jalur tab sesi tidak valid.",
            ));
        }
        relative.push(segment);
    }
    if relative.is_absolute() {
        return Err(CommandError::new(
            "INVALID_PATH",
            "Jalur tab sesi tidak valid.",
        ));
    }
    Ok(relative)
}

fn clamp_tab_position(tab: &mut SessionTab) {
    tab.line = tab.line.clamp(1, MAX_SESSION_LINE);
    tab.column = tab.column.clamp(1, MAX_SESSION_COLUMN);
    tab.scroll_top = tab.scroll_top.min(MAX_SESSION_SCROLL_TOP);
}

fn normalize_project(project: &mut ProjectSession) {
    let mut seen_paths =
        HashSet::with_capacity(project.tabs.len().min(MAX_SESSION_TABS_PER_PROJECT));
    project.tabs.retain_mut(|tab| {
        if session_relative_path(&tab.path).is_err() || !seen_paths.insert(tab.path.clone()) {
            return false;
        }
        clamp_tab_position(tab);
        true
    });

    if project.tabs.len() > MAX_SESSION_TABS_PER_PROJECT {
        let active_index = project
            .active_tab_path
            .as_ref()
            .and_then(|active| project.tabs.iter().position(|tab| &tab.path == active));
        let mut retained = project
            .tabs
            .iter()
            .take(MAX_SESSION_TABS_PER_PROJECT)
            .cloned()
            .collect::<Vec<_>>();
        if let Some(active_index) = active_index {
            if active_index >= MAX_SESSION_TABS_PER_PROJECT {
                if let Some(active) = project.tabs.get(active_index) {
                    retained[MAX_SESSION_TABS_PER_PROJECT - 1] = active.clone();
                }
            }
        }
        project.tabs = retained;
    }

    project.active_tab_path = project
        .active_tab_path
        .take()
        .filter(|active| project.tabs.iter().any(|tab| &tab.path == active))
        .or_else(|| project.tabs.first().map(|tab| tab.path.clone()));
}

fn normalize_session_file(mut file: SessionFile) -> SessionFile {
    if file.version != SESSION_FILE_VERSION {
        return SessionFile::default();
    }

    let mut seen_projects = HashSet::with_capacity(file.projects.len().min(MAX_SESSION_PROJECTS));
    file.projects.retain_mut(|project| {
        if !valid_workspace_key(&project.workspace_path)
            || !seen_projects.insert(project.workspace_path.clone())
        {
            return false;
        }
        normalize_project(project);
        true
    });
    file.projects.truncate(MAX_SESSION_PROJECTS);
    file
}

fn read_session_file(path: &Path) -> Result<Option<SessionFile>, CommandError> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => {
            return Err(CommandError::new(
                "SESSION_IO_ERROR",
                "Gagal membaca sesi workspace.",
            ));
        }
    };

    let mut bytes = Vec::with_capacity(MAX_SESSION_FILE_BYTES + 1);
    file.take((MAX_SESSION_FILE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| CommandError::new("SESSION_IO_ERROR", "Gagal membaca sesi workspace."))?;
    if bytes.len() > MAX_SESSION_FILE_BYTES {
        return Ok(None);
    }

    let Ok(file) = serde_json::from_slice::<SessionFile>(&bytes) else {
        return Ok(None);
    };
    if file.version != SESSION_FILE_VERSION {
        return Ok(None);
    }
    Ok(Some(normalize_session_file(file)))
}

fn read_limited_utf8(reader: impl Read) -> Option<String> {
    let mut bytes = Vec::with_capacity(MAX_FILE_BYTES as usize + 1);
    reader
        .take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return None;
    }
    String::from_utf8(bytes).ok()
}

fn session_file_is_readable_regular_file(root: &Path, raw_path: &str) -> bool {
    let Ok(relative) = session_relative_path(raw_path) else {
        return false;
    };
    let mut candidate = root.to_path_buf();
    let components = relative.components().collect::<Vec<_>>();
    for (index, component) in components.iter().enumerate() {
        candidate.push(component.as_os_str());
        let metadata = match fs::symlink_metadata(&candidate) {
            Ok(metadata) => metadata,
            Err(_) => return false,
        };
        if metadata.file_type().is_symlink() {
            return false;
        }
        let is_last = index + 1 == components.len();
        if is_last {
            if !metadata.is_file() || metadata.len() > MAX_FILE_BYTES {
                return false;
            }
        } else if !metadata.is_dir() {
            return false;
        }
    }

    let Ok(canonical_file) = fs::canonicalize(&candidate) else {
        return false;
    };
    if !canonical_file.starts_with(root) {
        return false;
    }
    let Ok(file) = File::open(&canonical_file) else {
        return false;
    };
    let Ok(opened_metadata) = file.metadata() else {
        return false;
    };
    if !opened_metadata.is_file() || opened_metadata.len() > MAX_FILE_BYTES {
        return false;
    }

    let Ok(current_path) = fs::canonicalize(&candidate) else {
        return false;
    };
    if !current_path.starts_with(root) {
        return false;
    }
    let Ok(current_metadata) = fs::symlink_metadata(&candidate) else {
        return false;
    };
    if current_metadata.file_type().is_symlink() || !current_metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if opened_metadata.dev() != current_metadata.dev()
            || opened_metadata.ino() != current_metadata.ino()
        {
            return false;
        }
    }

    read_limited_utf8(file).is_some()
}

fn fallback_active_tab(tabs: &[SessionTab], active_path: Option<&str>) -> Option<String> {
    active_path
        .filter(|active| tabs.iter().any(|tab| tab.path == *active))
        .map(str::to_owned)
        .or_else(|| tabs.first().map(|tab| tab.path.clone()))
}

fn serialize_session_file_bounded(mut file: SessionFile) -> Result<Vec<u8>, CommandError> {
    loop {
        let bytes = serde_json::to_vec_pretty(&file)
            .map_err(|_| CommandError::new("SESSION_IO_ERROR", "Gagal menyandikan sesi."))?;
        if bytes.len() <= MAX_SESSION_FILE_BYTES {
            return Ok(bytes);
        }

        if file.projects.len() > 1 {
            file.projects.pop();
            continue;
        }

        let Some(project) = file.projects.first_mut() else {
            return Err(CommandError::new(
                "SESSION_TOO_LARGE",
                "Data sesi workspace melebihi batas ukuran aman.",
            ));
        };
        let removable = project
            .tabs
            .iter()
            .rposition(|tab| Some(tab.path.as_str()) != project.active_tab_path.as_deref());
        let Some(index) = removable else {
            return Err(CommandError::new(
                "SESSION_TOO_LARGE",
                "Data sesi workspace melebihi batas ukuran aman.",
            ));
        };
        project.tabs.remove(index);
        project.active_tab_path =
            fallback_active_tab(&project.tabs, project.active_tab_path.as_deref());
    }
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

fn write_session_file_atomically(path: &Path, bytes: &[u8]) -> Result<(), CommandError> {
    write_session_file_atomically_with(path, |file| file.write_all(bytes))
}

fn write_session_file_atomically_with(
    path: &Path,
    write_contents: impl FnOnce(&mut File) -> std::io::Result<()>,
) -> Result<(), CommandError> {
    let parent = path.parent().ok_or_else(|| {
        CommandError::new("SESSION_IO_ERROR", "Lokasi sesi workspace tidak valid.")
    })?;
    let file_name = path.file_name().ok_or_else(|| {
        CommandError::new("SESSION_IO_ERROR", "Nama file sesi workspace tidak valid.")
    })?;
    fs::create_dir_all(parent)
        .map_err(|_| CommandError::new("SESSION_IO_ERROR", "Gagal membuat direktori sesi."))?;

    let mut opened = None;
    for _ in 0..32 {
        let counter = SESSION_TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let temporary_path = parent.join(format!(
            ".{}.{}-{}.tmp",
            file_name.to_string_lossy(),
            std::process::id(),
            counter
        ));
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary_path)
        {
            Ok(file) => {
                opened = Some((temporary_path, file));
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => {
                return Err(CommandError::new(
                    "SESSION_IO_ERROR",
                    "Gagal membuat file sementara sesi.",
                ));
            }
        }
    }
    let (temporary_path, mut file) = opened.ok_or_else(|| {
        CommandError::new("SESSION_IO_ERROR", "Gagal membuat file sementara sesi.")
    })?;
    let mut cleanup = TempFileCleanup::new(temporary_path.clone());

    write_contents(&mut file)
        .map_err(|_| CommandError::new("SESSION_IO_ERROR", "Gagal menulis sesi workspace."))?;
    file.sync_all().map_err(|_| {
        CommandError::new("SESSION_IO_ERROR", "Gagal menyinkronkan sesi workspace.")
    })?;
    drop(file);
    fs::rename(&temporary_path, path)
        .map_err(|_| CommandError::new("SESSION_IO_ERROR", "Gagal menyimpan sesi workspace."))?;
    cleanup.disarm();
    Ok(())
}

fn save_session_for_workspace(
    path: &Path,
    canonical_workspace: &str,
    session: WorkspaceSession,
) -> Result<(), CommandError> {
    let mut seen_paths =
        HashSet::with_capacity(session.tabs.len().min(MAX_SESSION_TABS_PER_PROJECT));
    let mut tabs = Vec::with_capacity(session.tabs.len().min(MAX_SESSION_TABS_PER_PROJECT));
    for mut tab in session.tabs {
        session_relative_path(&tab.path)?;
        if !seen_paths.insert(tab.path.clone()) {
            continue;
        }
        clamp_tab_position(&mut tab);
        tabs.push(tab);
    }

    let active_tab_path = fallback_active_tab(&tabs, session.active_tab_path.as_deref());
    let mut project = ProjectSession {
        workspace_path: canonical_workspace.to_owned(),
        tabs,
        active_tab_path,
    };
    normalize_project(&mut project);

    let _guard = lock_sessions()?;
    let mut file = read_session_file(path)?.unwrap_or_default();
    file.projects
        .retain(|existing| existing.workspace_path != canonical_workspace);
    file.projects.insert(0, project);
    file.version = SESSION_FILE_VERSION;
    file = normalize_session_file(file);

    let bytes = serialize_session_file_bounded(file)?;
    write_session_file_atomically(path, &bytes)
}

fn load_session_for_workspace(
    path: &Path,
    canonical_root: &Path,
) -> Result<Option<WorkspaceSession>, CommandError> {
    let Some(file) = read_session_file(path)? else {
        return Ok(None);
    };
    let Some(workspace_key) = canonical_root.to_str() else {
        return Err(CommandError::new(
            "INVALID_PATH",
            "Jalur workspace harus menggunakan teks UTF-8.",
        ));
    };
    let Some(project) = file
        .projects
        .into_iter()
        .find(|project| project.workspace_path == workspace_key)
    else {
        return Ok(None);
    };
    if project.tabs.is_empty() {
        return Ok(Some(WorkspaceSession {
            tabs: Vec::new(),
            active_tab_path: None,
        }));
    }

    let tabs = project
        .tabs
        .into_iter()
        .filter(|tab| session_file_is_readable_regular_file(canonical_root, &tab.path))
        .collect::<Vec<_>>();
    if tabs.is_empty() {
        return Ok(None);
    }
    let active_tab_path = fallback_active_tab(&tabs, project.active_tab_path.as_deref());
    Ok(Some(WorkspaceSession {
        tabs,
        active_tab_path,
    }))
}

#[tauri::command]
pub async fn load_workspace_session(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<Option<WorkspaceSession>, CommandError> {
    let workspace_root = get_locked_workspace_root(&state)?;
    let path = session_file_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let canonical_root = fs::canonicalize(workspace_root)
            .map_err(|_| CommandError::new("INVALID_PATH", "Workspace tidak dapat diakses."))?;
        let _guard = lock_sessions()?;
        load_session_for_workspace(&path, &canonical_root)
    })
    .await
    .map_err(|_| CommandError::new("SESSION_IO_ERROR", "Gagal memuat sesi workspace."))?
}

#[tauri::command]
pub async fn save_workspace_session(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    session: WorkspaceSession,
) -> Result<(), CommandError> {
    let workspace_root = get_locked_workspace_root(&state)?;
    let path = session_file_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let canonical_root = fs::canonicalize(workspace_root)
            .map_err(|_| CommandError::new("INVALID_PATH", "Workspace tidak dapat diakses."))?;
        let canonical_workspace = canonical_root.to_str().ok_or_else(|| {
            CommandError::new(
                "INVALID_PATH",
                "Jalur workspace harus menggunakan teks UTF-8.",
            )
        })?;
        save_session_for_workspace(&path, canonical_workspace, session)
    })
    .await
    .map_err(|_| CommandError::new("SESSION_IO_ERROR", "Gagal menyimpan sesi workspace."))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new() -> Self {
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.as_nanos())
                .unwrap_or_default();
            let path = std::env::temp_dir().join(format!(
                "studiohook-session-test-{}-{nonce}",
                std::process::id()
            ));
            fs::create_dir_all(&path).expect("test directory should be created");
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

    fn session_tab(path: &str, line: u32) -> SessionTab {
        SessionTab {
            path: path.to_owned(),
            line,
            column: 4,
            scroll_top: 120,
        }
    }

    #[test]
    fn malformed_oversized_and_unsupported_version_sessions_return_no_session() {
        let directory = TestDirectory::new();
        let path = directory.path().join(SESSION_FILE_NAME);
        assert!(read_session_file(&path)
            .expect("missing session should be handled")
            .is_none());

        fs::write(&path, b"{ broken json").expect("corrupt session should be written for the test");
        assert!(read_session_file(&path)
            .expect("corrupt json should fall back safely")
            .is_none());

        fs::write(
            &path,
            serde_json::to_vec(&serde_json::json!({ "version": 2, "projects": [] }))
                .expect("unsupported version json should serialize"),
        )
        .expect("unsupported version session should be written");
        assert!(read_session_file(&path)
            .expect("unsupported version should be ignored")
            .is_none());

        fs::write(&path, vec![b' '; MAX_SESSION_FILE_BYTES + 1])
            .expect("oversized session should be written");
        assert!(read_session_file(&path)
            .expect("oversized session should fall back safely")
            .is_none());
    }

    #[test]
    fn partial_sessions_use_defaults_and_deduplicate_projects_and_tab_paths() {
        let file: SessionFile = serde_json::from_str(
            r#"{"projects":[
                {"workspacePath":"/workspace","tabs":[
                    {"path":"src/main.rs","line":9},
                    {"path":"src/main.rs","line":22}
                ]},
                {"workspacePath":"/workspace","tabs":[
                    {"path":"src/lib.rs","line":3}
                ]}
            ]}"#,
        )
        .expect("partial session should deserialize with defaults");
        let normalized = normalize_session_file(file);

        assert_eq!(normalized.projects.len(), 1);
        assert_eq!(normalized.projects[0].tabs.len(), 1);
        assert_eq!(normalized.projects[0].tabs[0].path, "src/main.rs");
        assert_eq!(normalized.projects[0].tabs[0].column, 1);
        assert_eq!(normalized.projects[0].tabs[0].scroll_top, 0);
        assert_eq!(
            normalized.projects[0].active_tab_path.as_deref(),
            Some("src/main.rs")
        );
    }

    #[test]
    fn session_paths_reject_absolute_backslash_nul_and_dot_segments() {
        for invalid in [
            "/outside/file.rs",
            "src\\main.rs",
            "src/./main.rs",
            "src/../outside.rs",
            "src//main.rs",
            "src/\0main.rs",
        ] {
            assert_eq!(
                session_relative_path(invalid)
                    .expect_err("invalid path must be rejected")
                    .code,
                "INVALID_PATH"
            );
        }
        assert_eq!(
            session_relative_path("src/main.rs")
                .expect("POSIX workspace-relative path should be accepted"),
            PathBuf::from("src/main.rs")
        );
    }

    #[test]
    fn session_restore_skips_missing_directories_symlinks_and_oversized_files() {
        let workspace = TestDirectory::new();
        fs::create_dir(workspace.path().join("src")).expect("source directory should be created");
        fs::write(workspace.path().join("src/main.rs"), "fn main() {}\n")
            .expect("source file should be created");
        fs::create_dir(workspace.path().join("folder"))
            .expect("directory tab target should be created");
        fs::write(
            workspace.path().join("large.txt"),
            vec![b'x'; MAX_FILE_BYTES as usize + 1],
        )
        .expect("oversized file should be written");

        assert!(session_file_is_readable_regular_file(
            workspace.path(),
            "src/main.rs"
        ));
        assert!(!session_file_is_readable_regular_file(
            workspace.path(),
            "missing.rs"
        ));
        assert!(!session_file_is_readable_regular_file(
            workspace.path(),
            "folder"
        ));
        assert!(!session_file_is_readable_regular_file(
            workspace.path(),
            "large.txt"
        ));
    }

    #[cfg(unix)]
    #[test]
    fn session_restore_rejects_symlink_parent_directories_and_symlink_files() {
        use std::os::unix::fs::symlink;

        let workspace = TestDirectory::new();
        let outside = TestDirectory::new();
        fs::write(outside.path().join("secret.rs"), "outside workspace")
            .expect("outside test file should be written");
        symlink(outside.path(), workspace.path().join("linked-dir"))
            .expect("parent symlink should be created");
        symlink(
            outside.path().join("secret.rs"),
            workspace.path().join("linked-file.rs"),
        )
        .expect("file symlink should be created");

        assert!(!session_file_is_readable_regular_file(
            workspace.path(),
            "linked-dir/secret.rs"
        ));
        assert!(!session_file_is_readable_regular_file(
            workspace.path(),
            "linked-file.rs"
        ));
    }

    #[test]
    fn bounded_utf8_read_stops_after_two_mibibytes_plus_one_byte() {
        let oversized = vec![b'a'; MAX_FILE_BYTES as usize + 4096];
        assert!(read_limited_utf8(oversized.as_slice()).is_none());
        assert_eq!(
            read_limited_utf8("hello".as_bytes()).as_deref(),
            Some("hello")
        );
    }

    #[test]
    fn empty_or_invalid_active_path_falls_back_to_first_valid_tab() {
        let tabs = vec![session_tab("src/main.rs", 5), session_tab("src/lib.rs", 8)];
        assert_eq!(
            fallback_active_tab(&tabs, Some("src/lib.rs")).as_deref(),
            Some("src/lib.rs")
        );
        assert_eq!(
            fallback_active_tab(&tabs, Some("missing.rs")).as_deref(),
            Some("src/main.rs")
        );
        assert_eq!(fallback_active_tab(&[], None), None);
    }

    #[test]
    fn session_write_is_atomic_round_trips_and_cleans_temp_after_failure() {
        let directory = TestDirectory::new();
        let path = directory.path().join(SESSION_FILE_NAME);
        let session = WorkspaceSession {
            tabs: vec![session_tab("src/main.rs", 17)],
            active_tab_path: Some("src/main.rs".to_owned()),
        };
        save_session_for_workspace(&path, "/workspace/project", session.clone())
            .expect("session should be written atomically");
        let saved = read_session_file(&path)
            .expect("session file should be readable")
            .expect("session file should exist");
        let saved_project = saved
            .projects
            .first()
            .expect("saved project should be available");
        assert_eq!(saved_project.workspace_path, "/workspace/project");
        assert_eq!(saved_project.tabs, session.tabs);
        assert_eq!(
            saved_project.active_tab_path.as_deref(),
            Some("src/main.rs")
        );

        let failed_path = directory.path().join("failed-sessions.json");
        let error = write_session_file_atomically_with(&failed_path, |_| {
            Err(std::io::Error::other("simulated partial write"))
        })
        .expect_err("injected write failure should be returned");
        assert_eq!(error.code, "SESSION_IO_ERROR");
        assert!(!failed_path.exists());
        assert!(fs::read_dir(directory.path())
            .expect("session directory should remain readable")
            .all(|entry| !entry
                .expect("directory entry should be readable")
                .file_name()
                .to_string_lossy()
                .ends_with(".tmp")));
    }

    #[test]
    fn session_lists_are_clamped_to_safe_project_and_tab_limits() {
        let mut file = SessionFile::default();
        for project_index in 0..MAX_SESSION_PROJECTS + 2 {
            let workspace_path = format!("/workspace/{project_index}");
            file.projects.push(ProjectSession {
                workspace_path,
                tabs: (0..MAX_SESSION_TABS_PER_PROJECT + 2)
                    .map(|index| session_tab(&format!("src/{index}.rs"), 1))
                    .collect(),
                active_tab_path: Some(format!("src/{}.rs", MAX_SESSION_TABS_PER_PROJECT + 1)),
            });
        }
        let normalized = normalize_session_file(file);

        assert_eq!(normalized.projects.len(), MAX_SESSION_PROJECTS);
        assert_eq!(
            normalized.projects[0].tabs.len(),
            MAX_SESSION_TABS_PER_PROJECT
        );
        assert_eq!(
            normalized.projects[0].active_tab_path.as_deref(),
            Some("src/33.rs")
        );
    }
}
