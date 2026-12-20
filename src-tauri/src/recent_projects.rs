use crate::workspace::{get_locked_workspace_root, AppState, CommandError};
use serde::{Deserialize, Serialize};
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const RECENT_PROJECTS_FILE_NAME: &str = "recent_projects.json";
const MAX_RECENT_PROJECTS: usize = 10;
const MAX_RECENT_PROJECTS_FILE_BYTES: usize = 64 * 1024;
static RECENT_PROJECTS_LOCK: Mutex<()> = Mutex::new(());
static TEMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentProject {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
struct RecentProjectsFile {
    paths: Vec<String>,
}

enum RecentProjectsFileState {
    Missing,
    Valid(Vec<String>),
    Corrupt,
}

fn recent_projects_path(app: &AppHandle) -> Result<PathBuf, CommandError> {
    app.path()
        .app_config_dir()
        .map(|directory| directory.join(RECENT_PROJECTS_FILE_NAME))
        .map_err(|_| {
            CommandError::new(
                "RECENT_PROJECTS_IO_ERROR",
                "Lokasi konfigurasi proyek terakhir tidak tersedia.",
            )
        })
}

fn lock_recent_projects() -> Result<std::sync::MutexGuard<'static, ()>, CommandError> {
    RECENT_PROJECTS_LOCK.lock().map_err(|_| {
        CommandError::new(
            "RECENT_PROJECTS_IO_ERROR",
            "Gagal mengakses daftar proyek terakhir.",
        )
    })
}

fn read_recent_projects(path: &Path) -> Result<RecentProjectsFileState, CommandError> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(RecentProjectsFileState::Missing)
        }
        Err(_) => {
            return Err(CommandError::new(
                "RECENT_PROJECTS_IO_ERROR",
                "Gagal membaca daftar proyek terakhir.",
            ))
        }
    };

    let mut bytes = Vec::with_capacity(MAX_RECENT_PROJECTS_FILE_BYTES + 1);
    file.take((MAX_RECENT_PROJECTS_FILE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| {
            CommandError::new(
                "RECENT_PROJECTS_IO_ERROR",
                "Gagal membaca daftar proyek terakhir.",
            )
        })?;

    if bytes.len() > MAX_RECENT_PROJECTS_FILE_BYTES {
        return Ok(RecentProjectsFileState::Corrupt);
    }

    match serde_json::from_slice::<RecentProjectsFile>(&bytes) {
        Ok(recent_projects) => Ok(RecentProjectsFileState::Valid(recent_projects.paths)),
        Err(_) => Ok(RecentProjectsFileState::Corrupt),
    }
}

fn recent_projects_for_display(paths: &[String]) -> Vec<RecentProject> {
    let mut projects = Vec::with_capacity(paths.len().min(MAX_RECENT_PROJECTS));
    for path in paths {
        if path.is_empty()
            || projects
                .iter()
                .any(|project: &RecentProject| project.path == *path)
        {
            continue;
        }

        let name = Path::new(path)
            .file_name()
            .and_then(|file_name| file_name.to_str())
            .filter(|file_name| !file_name.is_empty())
            .unwrap_or("Workspace")
            .to_string();
        projects.push(RecentProject {
            name,
            path: path.clone(),
        });
        if projects.len() == MAX_RECENT_PROJECTS {
            break;
        }
    }
    projects
}

fn record_recent_path(paths: Vec<String>, canonical_path: String) -> Vec<String> {
    let mut updated = Vec::with_capacity(MAX_RECENT_PROJECTS);
    updated.push(canonical_path.clone());
    for path in paths {
        if path != canonical_path && !updated.iter().any(|existing| existing == &path) {
            updated.push(path);
            if updated.len() == MAX_RECENT_PROJECTS {
                break;
            }
        }
    }
    updated
}

fn write_recent_projects_atomically(path: &Path, paths: &[String]) -> Result<(), CommandError> {
    let parent = path.parent().ok_or_else(|| {
        CommandError::new(
            "RECENT_PROJECTS_IO_ERROR",
            "Lokasi daftar proyek terakhir tidak valid.",
        )
    })?;
    let file_name = path.file_name().ok_or_else(|| {
        CommandError::new(
            "RECENT_PROJECTS_IO_ERROR",
            "Nama file daftar proyek terakhir tidak valid.",
        )
    })?;
    fs::create_dir_all(parent).map_err(|_| {
        CommandError::new(
            "RECENT_PROJECTS_IO_ERROR",
            "Gagal membuat direktori daftar proyek terakhir.",
        )
    })?;

    let sequence = TEMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let timestamp = match SystemTime::now().duration_since(UNIX_EPOCH) {
        Ok(duration) => duration.as_nanos(),
        Err(_) => 0,
    };
    let mut temporary_name = OsString::from(".");
    temporary_name.push(file_name);
    temporary_name.push(format!(
        ".{}.{}.{}.tmp",
        std::process::id(),
        timestamp,
        sequence
    ));
    let temporary_path = parent.join(temporary_name);
    let mut temporary_created = false;

    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary_path)
            .map_err(|_| {
                CommandError::new(
                    "RECENT_PROJECTS_IO_ERROR",
                    "Gagal membuat file sementara proyek terakhir.",
                )
            })?;
        temporary_created = true;
        serde_json::to_writer_pretty(
            &mut file,
            &RecentProjectsFile {
                paths: paths.to_vec(),
            },
        )
        .map_err(|_| {
            CommandError::new(
                "RECENT_PROJECTS_IO_ERROR",
                "Gagal menyandikan daftar proyek terakhir.",
            )
        })?;
        file.write_all(b"\n").map_err(|_| {
            CommandError::new(
                "RECENT_PROJECTS_IO_ERROR",
                "Gagal menulis daftar proyek terakhir.",
            )
        })?;
        file.sync_all().map_err(|_| {
            CommandError::new(
                "RECENT_PROJECTS_IO_ERROR",
                "Gagal menyinkronkan daftar proyek terakhir.",
            )
        })?;
        drop(file);
        fs::rename(&temporary_path, path).map_err(|_| {
            CommandError::new(
                "RECENT_PROJECTS_IO_ERROR",
                "Gagal mengganti daftar proyek terakhir.",
            )
        })?;
        Ok(())
    })();

    if result.is_err() && temporary_created {
        let _ = fs::remove_file(&temporary_path);
    }
    result
}

pub(crate) fn validate_workspace_directory(path: &Path) -> Result<PathBuf, CommandError> {
    let canonical_path = fs::canonicalize(path)
        .map_err(|_| CommandError::new("INVALID_PATH", "Folder proyek tidak dapat diakses."))?;
    let metadata = fs::metadata(&canonical_path)
        .map_err(|_| CommandError::new("INVALID_PATH", "Folder proyek tidak dapat diakses."))?;
    if !metadata.is_dir() {
        return Err(CommandError::new(
            "INVALID_PATH",
            "Target proyek bukan direktori.",
        ));
    }
    fs::read_dir(&canonical_path)
        .map_err(|_| CommandError::new("INVALID_PATH", "Folder proyek tidak dapat dibaca."))?;
    if canonical_path.to_str().is_none() {
        return Err(CommandError::new(
            "INVALID_PATH",
            "Jalur proyek harus menggunakan teks UTF-8.",
        ));
    }
    Ok(canonical_path)
}

fn validate_recent_project_path(
    recent_projects_path: &Path,
    project_path: &str,
) -> Result<PathBuf, CommandError> {
    {
        let _guard = lock_recent_projects()?;
        let paths = match read_recent_projects(recent_projects_path)? {
            RecentProjectsFileState::Valid(paths) => paths,
            RecentProjectsFileState::Missing | RecentProjectsFileState::Corrupt => Vec::new(),
        };
        if !paths.iter().any(|stored_path| stored_path == project_path) {
            return Err(CommandError::new(
                "RECENT_PROJECT_NOT_FOUND",
                "Proyek tersebut tidak ada di daftar proyek terakhir.",
            ));
        }
    }

    let canonical_path = validate_workspace_directory(Path::new(project_path))?;
    let canonical_text = canonical_path.to_str().ok_or_else(|| {
        CommandError::new("INVALID_PATH", "Jalur proyek harus menggunakan teks UTF-8.")
    })?;
    if canonical_text != project_path {
        return Err(CommandError::new(
            "INVALID_PATH",
            "Jalur proyek berubah sejak terakhir dibuka.",
        ));
    }
    Ok(canonical_path)
}

pub(crate) fn validate_recent_project(
    app: &AppHandle,
    project_path: &str,
) -> Result<PathBuf, CommandError> {
    let path = recent_projects_path(app)?;
    validate_recent_project_path(&path, project_path)
}

fn record_active_workspace_path(
    path: &Path,
    canonical_path: String,
) -> Result<Vec<RecentProject>, CommandError> {
    let _guard = lock_recent_projects()?;
    let paths = match read_recent_projects(path)? {
        RecentProjectsFileState::Valid(paths) => paths,
        RecentProjectsFileState::Missing | RecentProjectsFileState::Corrupt => Vec::new(),
    };
    let updated = record_recent_path(paths, canonical_path);
    write_recent_projects_atomically(path, &updated)?;
    Ok(recent_projects_for_display(&updated))
}

fn remove_recent_project_path(
    path: &Path,
    project_path: &str,
) -> Result<Vec<RecentProject>, CommandError> {
    let _guard = lock_recent_projects()?;
    match read_recent_projects(path)? {
        RecentProjectsFileState::Missing => Ok(Vec::new()),
        RecentProjectsFileState::Corrupt => {
            write_recent_projects_atomically(path, &[])?;
            Ok(Vec::new())
        }
        RecentProjectsFileState::Valid(mut paths) => {
            let previous_len = paths.len();
            paths.retain(|path| path != project_path);
            paths.truncate(MAX_RECENT_PROJECTS);
            if paths.len() != previous_len {
                write_recent_projects_atomically(path, &paths)?;
            }
            Ok(recent_projects_for_display(&paths))
        }
    }
}

fn clear_recent_projects_path(path: &Path) -> Result<(), CommandError> {
    let _guard = lock_recent_projects()?;
    write_recent_projects_atomically(path, &[])
}

#[tauri::command]
pub async fn get_recent_projects(app: AppHandle) -> Result<Vec<RecentProject>, CommandError> {
    let path = recent_projects_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_recent_projects()?;
        match read_recent_projects(&path)? {
            RecentProjectsFileState::Valid(paths) => Ok(recent_projects_for_display(&paths)),
            RecentProjectsFileState::Missing | RecentProjectsFileState::Corrupt => Ok(Vec::new()),
        }
    })
    .await
    .map_err(|_| {
        CommandError::new(
            "RECENT_PROJECTS_IO_ERROR",
            "Gagal membaca daftar proyek terakhir.",
        )
    })?
}

#[tauri::command]
pub async fn record_active_workspace(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<RecentProject>, CommandError> {
    let workspace_root = get_locked_workspace_root(&state)?;
    let canonical_path = validate_workspace_directory(&workspace_root)?;
    let canonical_text = canonical_path.to_str().ok_or_else(|| {
        CommandError::new("INVALID_PATH", "Jalur proyek harus menggunakan teks UTF-8.")
    })?;
    let canonical_text = canonical_text.to_string();
    let path = recent_projects_path(&app)?;

    tauri::async_runtime::spawn_blocking(move || {
        record_active_workspace_path(&path, canonical_text)
    })
    .await
    .map_err(|_| {
        CommandError::new(
            "RECENT_PROJECTS_IO_ERROR",
            "Gagal memperbarui daftar proyek terakhir.",
        )
    })?
}

#[tauri::command]
pub async fn remove_recent_project(
    app: AppHandle,
    project_path: String,
) -> Result<Vec<RecentProject>, CommandError> {
    let path = recent_projects_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || remove_recent_project_path(&path, &project_path))
        .await
        .map_err(|_| {
            CommandError::new(
                "RECENT_PROJECTS_IO_ERROR",
                "Gagal memperbarui daftar proyek terakhir.",
            )
        })?
}

#[tauri::command]
pub async fn clear_recent_projects(app: AppHandle) -> Result<(), CommandError> {
    let path = recent_projects_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || clear_recent_projects_path(&path))
        .await
        .map_err(|_| {
            CommandError::new(
                "RECENT_PROJECTS_IO_ERROR",
                "Gagal membersihkan daftar proyek terakhir.",
            )
        })?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new(name: &str) -> Self {
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.as_nanos())
                .unwrap_or_default();
            let path = std::env::temp_dir().join(format!(
                "studiohook-recent-projects-{name}-{}-{nonce}",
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

    #[test]
    fn recording_recent_paths_deduplicates_and_caps_the_list() {
        let initial = (0..=MAX_RECENT_PROJECTS)
            .map(|index| format!("/projects/project-{index}"))
            .collect::<Vec<_>>();

        let updated = record_recent_path(initial, "/projects/project-4".to_string());

        assert_eq!(updated.len(), MAX_RECENT_PROJECTS);
        assert_eq!(updated[0], "/projects/project-4");
        assert_eq!(
            updated
                .iter()
                .filter(|path| *path == "/projects/project-4")
                .count(),
            1
        );
        assert!(!updated.contains(&"/projects/project-10".to_string()));
    }

    #[test]
    fn recent_project_membership_rejects_unlisted_paths_before_path_validation() {
        let directory = TestDirectory::new("allowlist");
        let recent_file = directory.path().join(RECENT_PROJECTS_FILE_NAME);
        write_recent_projects_atomically(&recent_file, &["/allowed/project".to_string()])
            .expect("recent list should be written");

        let result = validate_recent_project_path(&recent_file, "/not-present/and/not-readable");

        assert_eq!(
            result.err().map(|error| error.code),
            Some("RECENT_PROJECT_NOT_FOUND".to_string())
        );
    }

    #[test]
    fn workspace_validation_rejects_missing_and_non_directory_paths() {
        let directory = TestDirectory::new("invalid-paths");
        let missing = directory.path().join("missing-project");
        let file = directory.path().join("project-file");
        fs::write(&file, b"not a directory").expect("project file should be created");

        let missing_result = validate_workspace_directory(&missing);
        let file_result = validate_workspace_directory(&file);

        assert_eq!(
            missing_result.err().map(|error| error.code),
            Some("INVALID_PATH".to_string())
        );
        assert_eq!(
            file_result.err().map(|error| error.code),
            Some("INVALID_PATH".to_string())
        );
    }

    #[test]
    fn workspace_validation_rejects_non_utf8_canonical_paths() {
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStringExt;

            let directory = TestDirectory::new("non-utf8");
            let mut path = directory.path().as_os_str().to_os_string().into_vec();
            path.extend_from_slice(b"/project-\xFF");
            let project_path = PathBuf::from(OsString::from_vec(path));
            fs::create_dir(&project_path).expect("non-UTF-8 project should be created");

            let result = validate_workspace_directory(&project_path);

            assert_eq!(
                result.err().map(|error| error.code),
                Some("INVALID_PATH".to_string())
            );
        }
    }

    #[test]
    fn recent_project_validation_rejects_a_changed_symlink_target() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;

            let directory = TestDirectory::new("symlink");
            let original = directory.path().join("project");
            let moved = directory.path().join("project-original");
            let replacement = directory.path().join("replacement");
            fs::create_dir(&original).expect("original project should be created");
            fs::create_dir(&replacement).expect("replacement should be created");
            let canonical_text = fs::canonicalize(&original)
                .expect("original path should canonicalize")
                .to_str()
                .expect("canonical project path should be UTF-8")
                .to_string();
            let recent_file = directory.path().join(RECENT_PROJECTS_FILE_NAME);
            write_recent_projects_atomically(&recent_file, &[canonical_text.clone()])
                .expect("recent project should be allowlisted");
            fs::rename(&original, &moved).expect("original project should move");
            symlink(&replacement, &original).expect("replacement symlink should be created");

            let result = validate_recent_project_path(&recent_file, &canonical_text);

            assert_eq!(
                result.err().map(|error| error.code),
                Some("INVALID_PATH".to_string())
            );
        }
    }

    #[test]
    fn project_display_uses_safe_name_when_path_has_no_file_name() {
        let projects = recent_projects_for_display(&["/".to_string()]);

        assert_eq!(projects[0].name, "Workspace");
        assert_eq!(projects[0].path, "/");
    }

    #[test]
    fn malformed_and_oversized_recent_json_is_bounded_and_rejected() {
        let directory = TestDirectory::new("corrupt");
        let recent_file = directory.path().join(RECENT_PROJECTS_FILE_NAME);
        fs::write(&recent_file, b"{broken json").expect("corrupt JSON should be written");
        assert!(matches!(
            read_recent_projects(&recent_file),
            Ok(RecentProjectsFileState::Corrupt)
        ));

        let oversized = vec![b' '; MAX_RECENT_PROJECTS_FILE_BYTES + 1];
        fs::write(&recent_file, oversized).expect("oversized JSON should be written");
        assert!(matches!(
            read_recent_projects(&recent_file),
            Ok(RecentProjectsFileState::Corrupt)
        ));
    }

    #[test]
    fn partial_recent_json_uses_default_paths() {
        let directory = TestDirectory::new("partial");
        let recent_file = directory.path().join(RECENT_PROJECTS_FILE_NAME);
        fs::write(&recent_file, b"{}").expect("partial JSON should be written");

        let parsed = read_recent_projects(&recent_file);

        assert!(matches!(
            parsed,
            Ok(RecentProjectsFileState::Valid(paths)) if paths.is_empty()
        ));
    }

    #[test]
    fn get_recent_projects_keeps_missing_paths_for_removal() {
        let paths = vec![
            "/missing/first-project".to_string(),
            "/missing/second-project".to_string(),
        ];

        let projects = recent_projects_for_display(&paths);

        assert_eq!(projects.len(), 2);
        assert_eq!(projects[0].name, "first-project");
        assert_eq!(projects[0].path, "/missing/first-project");
    }

    #[test]
    fn record_and_clear_repair_corrupt_recent_json() {
        let directory = TestDirectory::new("repair");
        let recent_file = directory.path().join(RECENT_PROJECTS_FILE_NAME);
        fs::write(&recent_file, b"not json").expect("corrupt JSON should be written");

        let recorded = record_active_workspace_path(&recent_file, "/projects/active".to_string())
            .expect("record should replace corrupt JSON");

        assert_eq!(recorded[0].path, "/projects/active");
        assert!(matches!(
            read_recent_projects(&recent_file),
            Ok(RecentProjectsFileState::Valid(paths)) if paths == vec!["/projects/active"]
        ));

        fs::write(&recent_file, b"not json").expect("corrupt JSON should be restored");
        clear_recent_projects_path(&recent_file).expect("clear should replace corrupt JSON");
        assert!(matches!(
            read_recent_projects(&recent_file),
            Ok(RecentProjectsFileState::Valid(paths)) if paths.is_empty()
        ));
    }

    #[test]
    fn remove_and_clear_are_idempotent_when_file_is_missing() {
        let directory = TestDirectory::new("idempotent");
        let recent_file = directory.path().join(RECENT_PROJECTS_FILE_NAME);

        assert!(remove_recent_project_path(&recent_file, "/missing/project")
            .expect("remove should allow a missing file")
            .is_empty());
        assert!(remove_recent_project_path(&recent_file, "/missing/project")
            .expect("repeated remove should succeed")
            .is_empty());
        clear_recent_projects_path(&recent_file).expect("clear should allow a missing file");
        clear_recent_projects_path(&recent_file).expect("repeated clear should succeed");
        assert!(matches!(
            read_recent_projects(&recent_file),
            Ok(RecentProjectsFileState::Valid(paths)) if paths.is_empty()
        ));
    }

    #[test]
    fn recent_projects_round_trip_through_atomic_write() {
        let directory = TestDirectory::new("round-trip");
        let recent_file = directory.path().join(RECENT_PROJECTS_FILE_NAME);
        let paths = vec![
            "/projects/first".to_string(),
            "/projects/second".to_string(),
        ];

        write_recent_projects_atomically(&recent_file, &paths)
            .expect("recent projects should be atomically written");

        assert!(matches!(
            read_recent_projects(&recent_file),
            Ok(RecentProjectsFileState::Valid(actual)) if actual == paths
        ));
    }
}
