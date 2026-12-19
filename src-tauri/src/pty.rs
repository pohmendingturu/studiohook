use crate::settings::ShellPreference;
use crate::workspace::{AppState, CommandError};
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use std::env;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::thread;
use tauri::Emitter;

pub struct PtySession {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

pub fn kill_pty_session(state: &AppState) {
    let existing = match state.pty.lock() {
        Ok(mut guard) => guard.take(),
        Err(_) => None,
    };

    if let Some(mut session) = existing {
        drop(session.writer);
        drop(session.master);
        let _ = session.child.kill();
        let _ = session.child.wait();
    }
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
    cols: u16,
    rows: u16,
) -> Result<(), CommandError> {
    kill_pty_session(&state);

    // Snapshot settings before starting the child; no settings lock is held while spawning.
    let shell_preference = state.settings.snapshot()?.terminal.shell;
    let shell = resolve_shell(shell_preference)?;

    let pty_system = native_pty_system();
    let size = PtySize {
        rows: rows.max(4),
        cols: cols.max(10),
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
        *guard = Some(PtySession {
            master: pair.master,
            writer,
            child,
        });
    }

    thread::spawn(move || {
        let mut buf = [0u8; 4096];
        let mut pending_utf8: Vec<u8> = Vec::new();

        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => {
                    if !pending_utf8.is_empty() {
                        let tail = String::from_utf8_lossy(&pending_utf8).to_string();
                        let _ = app.emit("pty-output", tail);
                    }
                    let _ = app.emit("pty-exit", ());
                    break;
                }
                Ok(n) => {
                    pending_utf8.extend_from_slice(&buf[..n]);
                    match std::str::from_utf8(&pending_utf8) {
                        Ok(valid) => {
                            let _ = app.emit("pty-output", valid.to_string());
                            pending_utf8.clear();
                        }
                        Err(err) => {
                            let valid_up_to = err.valid_up_to();
                            if valid_up_to > 0 {
                                let valid_str =
                                    String::from_utf8_lossy(&pending_utf8[..valid_up_to])
                                        .to_string();
                                let _ = app.emit("pty-output", valid_str);
                            }

                            match err.error_len() {
                                None => {
                                    pending_utf8.drain(..valid_up_to);
                                }
                                Some(invalid_len) => {
                                    let _ = app.emit("pty-output", "\u{FFFD}".to_string());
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
pub fn write_pty(state: tauri::State<'_, AppState>, data: String) -> Result<(), CommandError> {
    let mut guard = state
        .pty
        .lock()
        .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses sesi PTY."))?;

    let Some(ref mut session) = *guard else {
        return Err(CommandError::new(
            "PTY_NOT_RUNNING",
            "Sesi terminal belum aktif.",
        ));
    };

    session
        .writer
        .write_all(data.as_bytes())
        .map_err(|_| CommandError::new("PTY_WRITE_ERROR", "Gagal mengirim input ke terminal."))?;

    let _ = session.writer.flush();
    Ok(())
}

#[tauri::command]
pub fn resize_pty(
    state: tauri::State<'_, AppState>,
    cols: u16,
    rows: u16,
) -> Result<(), CommandError> {
    let guard = state
        .pty
        .lock()
        .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses sesi PTY."))?;

    let Some(ref session) = *guard else {
        return Ok(());
    };

    session
        .master
        .resize(PtySize {
            rows: rows.max(4),
            cols: cols.max(10),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|_| CommandError::new("PTY_RESIZE_ERROR", "Gagal mengubah ukuran PTY."))?;

    Ok(())
}
