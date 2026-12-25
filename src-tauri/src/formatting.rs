use crate::workspace::{
    get_locked_workspace_root, validate_relative_subpath, AppState, CommandError, MAX_FILE_BYTES,
};
use serde::Serialize;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const FORMAT_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_FORMAT_OUTPUT: usize = MAX_FILE_BYTES as usize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FormatDocumentResult {
    pub formatted: bool,
    pub content: String,
    pub message: Option<String>,
}

fn formatter_for(path: &Path) -> Option<(&'static str, Vec<String>)> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "ts" | "tsx" | "js" | "jsx" | "json" | "css" | "html" | "md" | "yaml" | "yml" => Some((
            "prettier",
            vec![
                "--stdin-filepath".into(),
                path.to_string_lossy().into_owned(),
            ],
        )),
        "py" | "pyi" => Some(("ruff", vec!["format".into(), "-".into()])),
        _ => None,
    }
}

#[tauri::command]
pub async fn format_document(
    state: tauri::State<'_, AppState>,
    file_path: String,
    content: String,
) -> Result<FormatDocumentResult, CommandError> {
    if content.len() > MAX_FILE_BYTES as usize {
        return Err(CommandError::new(
            "CONTENT_TOO_LARGE",
            "Berkas terlalu besar untuk diformat.",
        ));
    }
    let root = get_locked_workspace_root(&state)?;
    let relative = validate_relative_subpath(&file_path)?;
    let target = root.join(relative);
    let canonical_root = root
        .canonicalize()
        .map_err(|_| CommandError::new("INVALID_PATH", "Workspace tidak dapat diakses."))?;
    let canonical_target = target
        .canonicalize()
        .map_err(|_| CommandError::new("INVALID_PATH", "Berkas workspace tidak valid."))?;
    if !canonical_target.starts_with(&canonical_root) || !canonical_target.is_file() {
        return Err(CommandError::new(
            "ACCESS_DENIED",
            "Berkas berada di luar workspace.",
        ));
    }
    let Some((program, args)) = formatter_for(&canonical_target) else {
        return Ok(FormatDocumentResult {
            formatted: false,
            content,
            message: Some("Tidak ada formatter untuk jenis berkas ini.".into()),
        });
    };
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(_) => {
            return Ok(FormatDocumentResult {
                formatted: false,
                content,
                message: Some(format!("Formatter {program} tidak tersedia.")),
            })
        }
    };
    let mut stdin = child.stdin.take().ok_or_else(|| {
        CommandError::new("FORMAT_ERROR", "Formatter tidak dapat menerima isi berkas.")
    })?;
    let input = content.into_bytes();
    let writer = thread::spawn(move || {
        let result = stdin.write_all(&input);
        drop(stdin);
        result
    });
    let stdout = child.stdout.take().ok_or_else(|| {
        CommandError::new("FORMAT_ERROR", "Formatter tidak menghasilkan keluaran.")
    })?;
    let reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = stdout
            .take((MAX_FORMAT_OUTPUT + 1) as u64)
            .read_to_end(&mut bytes);
        (result, bytes)
    });
    let deadline = Instant::now() + FORMAT_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            _ => {
                #[cfg(unix)]
                let group = format!("-{}", child.id());
                let _ = Command::new("kill")
                    .args(["-KILL", "--", group.as_str()])
                    .status();
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let _ = writer.join();
    let (read_result, output) = reader
        .join()
        .unwrap_or((Err(std::io::Error::other("reader failed")), Vec::new()));
    let Some(status) = status else {
        return Ok(FormatDocumentResult {
            formatted: false,
            content: String::new(),
            message: Some("Formatter melewati batas waktu 5 detik.".into()),
        });
    };
    if !status.success() || read_result.is_err() || output.len() > MAX_FORMAT_OUTPUT {
        return Ok(FormatDocumentResult {
            formatted: false,
            content: String::new(),
            message: Some("Formatter gagal memproses berkas; isi asli akan disimpan.".into()),
        });
    }
    let output = String::from_utf8(output).map_err(|_| {
        CommandError::new(
            "FORMAT_ERROR",
            "Formatter menghasilkan teks yang tidak valid.",
        )
    })?;
    Ok(FormatDocumentResult {
        formatted: true,
        content: output,
        message: None,
    })
}
