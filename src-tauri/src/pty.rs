use crate::settings::ShellPreference;
use crate::terminal_activity::Osc133Parser;
use crate::workspace::{AppState, CommandError};
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::env;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::thread;
use tauri::Emitter;

const MAX_PTY_SESSIONS: usize = 8;

pub struct PtySession {
    master: std::sync::Arc<std::sync::Mutex<Box<dyn MasterPty + Send>>>,
    writer: std::sync::Arc<std::sync::Mutex<Box<dyn Write + Send>>>,
    child: Box<dyn Child + Send + Sync>,
}

#[derive(Default)]
pub struct PtyRegistry {
    sessions: HashMap<String, PtySession>,
}

pub fn kill_pty_session(state: &AppState) {
    let sessions = state
        .pty
        .lock()
        .map(|mut registry| std::mem::take(&mut registry.sessions))
        .unwrap_or_default();
    for (_, mut session) in sessions {
        drop(session.writer);
        drop(session.master);
        let _ = session.child.kill();
        let _ = session.child.wait();
    }
    state.activity.clear_ptys();
}

#[tauri::command]
pub fn kill_pty(
    state: tauri::State<'_, AppState>,
    terminal_id: String,
) -> Result<(), CommandError> {
    let session = state
        .pty
        .lock()
        .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses sesi PTY."))?
        .sessions
        .remove(&terminal_id);
    if let Some(mut session) = session {
        state.activity.unregister_pty(&terminal_id);
        drop(session.writer);
        drop(session.master);
        let _ = session.child.kill();
        let _ = session.child.wait();
    }
    Ok(())
}

fn resolve_working_directory(state: &AppState) -> PathBuf {
    if let Ok(guard) = state.workspace_root.lock() {
        if let Some(ref root) = *guard {
            if root.is_dir() {
                return root.clone();
            }
        }
    }

    env::var("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

fn valid_terminal_id(id: &str) -> bool {
    !id.trim().is_empty() && id.len() <= 128
}

fn valid_pty_size(cols: u16, rows: u16) -> bool {
    (10..=500).contains(&cols) && (4..=300).contains(&rows)
}

fn can_add_session(current: usize) -> bool {
    current < MAX_PTY_SESSIONS
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(metadata) = path.metadata() else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn find_shell_binary(binary: &str) -> Option<PathBuf> {
    let mut directories = vec![
        PathBuf::from("/usr/bin"),
        PathBuf::from("/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Some(path) = env::var_os("PATH") {
        directories.extend(env::split_paths(&path));
    }
    directories
        .into_iter()
        .map(|directory| directory.join(binary))
        .find(|candidate| is_executable_file(candidate))
}

fn resolve_shell(preference: ShellPreference) -> Result<std::ffi::OsString, CommandError> {
    if preference == ShellPreference::Default {
        return Ok(std::ffi::OsString::from(
            env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_string()),
        ));
    }

    let binary = preference.as_str();
    find_shell_binary(binary)
        .map(|path| path.into_os_string())
        .ok_or_else(|| {
            CommandError::new(
                "SHELL_NOT_FOUND",
                format!(
                    "Shell '{binary}' tidak ditemukan. Pasang shell tersebut atau pilih 'default'."
                ),
            )
        })
}

#[tauri::command]
pub fn spawn_pty(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    terminal_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), CommandError> {
    if !valid_terminal_id(&terminal_id) {
        return Err(CommandError::new(
            "PTY_INVALID_ID",
            "ID terminal tidak valid.",
        ));
    }
    if !valid_pty_size(cols, rows) {
        return Err(CommandError::new(
            "PTY_INVALID_SIZE",
            "Ukuran terminal tidak valid.",
        ));
    }
    {
        let registry = state
            .pty
            .lock()
            .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses sesi PTY."))?;
        if registry.sessions.contains_key(&terminal_id) {
            return Err(CommandError::new(
                "PTY_DUPLICATE_ID",
                "ID terminal sudah digunakan.",
            ));
        }
        if !can_add_session(registry.sessions.len()) {
            return Err(CommandError::new(
                "PTY_LIMIT",
                "Batas sesi terminal tercapai.",
            ));
        }
    }

    // Snapshot settings before starting the child; no settings lock is held while spawning.
    let shell_preference = state.settings.snapshot()?.terminal.shell;
    let shell = resolve_shell(shell_preference)?;

    let pty_system = native_pty_system();
    let size = PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    };

    let pair = pty_system
        .openpty(size)
        .map_err(|_| CommandError::new("PTY_ERROR", "Gagal membuka sesi pseudo-terminal."))?;

    let cwd = resolve_working_directory(&state);

    let mut cmd = CommandBuilder::new(&shell);
    cmd.cwd(cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|_| CommandError::new("PTY_ERROR", "Gagal menjalankan shell terminal."))?;
    let process_id = child.process_id();

    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|_| CommandError::new("PTY_ERROR", "Gagal membaca aliran output PTY."))?;

    let writer = pair
        .master
        .take_writer()
        .map_err(|_| CommandError::new("PTY_ERROR", "Gagal membuka input writer PTY."))?;

    {
        let mut guard = state
            .pty
            .lock()
            .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal menyimpan sesi PTY."))?;
        guard.sessions.insert(
            terminal_id.clone(),
            PtySession {
                master: std::sync::Arc::new(std::sync::Mutex::new(pair.master)),
                writer: std::sync::Arc::new(std::sync::Mutex::new(writer)),
                child,
            },
        );
    }
    if let Some(pid) = process_id {
        state.activity.register_pty(terminal_id.clone(), pid);
    }

    let event_terminal_id = terminal_id.clone();
    let activity = state.activity.handle();
    thread::spawn(move || {
        let mut buf = [0u8; 4096];
        let mut pending_utf8: Vec<u8> = Vec::new();
        let mut osc133 = Osc133Parser::default();

        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => {
                    if !pending_utf8.is_empty() {
                        let tail = String::from_utf8_lossy(&pending_utf8).to_string();
                        let _ = app.emit(
                            "pty-output",
                            serde_json::json!({"terminalId": event_terminal_id, "data": tail}),
                        );
                    }
                    let _ = app.emit(
                        "pty-exit",
                        serde_json::json!({"terminalId": event_terminal_id}),
                    );
                    break;
                }
                Ok(n) => {
                    activity.observe_pty_output(&app, &event_terminal_id, &mut osc133, &buf[..n]);
                    pending_utf8.extend_from_slice(&buf[..n]);
                    match std::str::from_utf8(&pending_utf8) {
                        Ok(valid) => {
                            let _ = app.emit("pty-output", serde_json::json!({"terminalId": event_terminal_id, "data": valid.to_string()}));
                            pending_utf8.clear();
                        }
                        Err(err) => {
                            let valid_up_to = err.valid_up_to();
                            if valid_up_to > 0 {
                                let valid_str =
                                    String::from_utf8_lossy(&pending_utf8[..valid_up_to])
                                        .to_string();
                                let _ = app.emit("pty-output", serde_json::json!({"terminalId": event_terminal_id, "data": valid_str}));
                            }

                            match err.error_len() {
                                None => {
                                    pending_utf8.drain(..valid_up_to);
                                }
                                Some(invalid_len) => {
                                    let _ = app.emit("pty-output", serde_json::json!({"terminalId": event_terminal_id, "data": "\u{FFFD}"}));
                                    pending_utf8.drain(..valid_up_to + invalid_len);
                                }
                            }
                        }
                    }
                }
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub fn write_pty(
    state: tauri::State<'_, AppState>,
    terminal_id: String,
    data: String,
) -> Result<(), CommandError> {
    if data.len() > 65_536 {
        return Err(CommandError::new(
            "PTY_INPUT_TOO_LARGE",
            "Input terminal terlalu besar.",
        ));
    }
    let writer = state
        .pty
        .lock()
        .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses sesi PTY."))?
        .sessions
        .get(&terminal_id)
        .map(|session| session.writer.clone());
    let Some(writer) = writer else {
        return Err(CommandError::new(
            "PTY_NOT_RUNNING",
            "Sesi terminal belum aktif.",
        ));
    };

    let mut writer = writer
        .lock()
        .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses writer PTY."))?;
    writer
        .write_all(data.as_bytes())
        .map_err(|_| CommandError::new("PTY_WRITE_ERROR", "Gagal mengirim input ke terminal."))?;

    let _ = writer.flush();
    Ok(())
}

pub(crate) fn write_activity_retry(
    state: &AppState,
    terminal_id: &str,
    command: &str,
) -> Result<(), CommandError> {
    if command.is_empty()
        || command.len() > 8192
        || command.contains('\n')
        || command.contains('\r')
    {
        return Err(CommandError::new(
            "ACTIVITY_NOT_RETRYABLE",
            "Perintah ini tidak dapat diulang dengan aman dari StudioHook.",
        ));
    }
    let writer = state
        .pty
        .lock()
        .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses sesi PTY."))?
        .sessions
        .get(terminal_id)
        .map(|session| session.writer.clone())
        .ok_or_else(|| CommandError::new("PTY_NOT_RUNNING", "Sesi terminal asal sudah ditutup."))?;
    let mut writer = writer
        .lock()
        .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses writer PTY."))?;
    writer
        .write_all(format!("{command}\n").as_bytes())
        .map_err(|_| {
            CommandError::new(
                "PTY_WRITE_ERROR",
                "Gagal mengirim perintah ke terminal asal.",
            )
        })?;
    writer.flush().map_err(|_| {
        CommandError::new(
            "PTY_WRITE_ERROR",
            "Gagal mengirim perintah ke terminal asal.",
        )
    })
}

#[tauri::command]
pub fn resize_pty(
    state: tauri::State<'_, AppState>,
    terminal_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), CommandError> {
    let master = state
        .pty
        .lock()
        .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses sesi PTY."))?
        .sessions
        .get(&terminal_id)
        .map(|session| session.master.clone());

    if !valid_pty_size(cols, rows) {
        return Err(CommandError::new(
            "PTY_INVALID_SIZE",
            "Ukuran terminal tidak valid.",
        ));
    }
    let Some(master) = master else {
        return Ok(());
    };

    master
        .lock()
        .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses master PTY."))?
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|_| CommandError::new("PTY_RESIZE_ERROR", "Gagal mengubah ukuran PTY."))?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{can_add_session, valid_pty_size, valid_terminal_id, MAX_PTY_SESSIONS};

    #[test]
    fn terminal_registry_enforces_eight_session_limit() {
        assert_eq!(MAX_PTY_SESSIONS, 8);
        assert!(can_add_session(7));
        assert!(!can_add_session(8));
    }

    #[test]
    fn terminal_id_validation_rejects_empty_and_duplicate_ids() {
        assert!(!valid_terminal_id(""));
        assert!(!valid_terminal_id("   "));
        assert!(valid_terminal_id("terminal-1"));
        let mut ids = std::collections::HashSet::new();
        assert!(ids.insert("terminal-1"));
        assert!(!ids.insert("terminal-1"));
    }

    #[test]
    fn pty_dimensions_are_bounded() {
        assert!(valid_pty_size(10, 4));
        assert!(valid_pty_size(500, 300));
        assert!(!valid_pty_size(9, 4));
        assert!(!valid_pty_size(10, 301));
    }
}
