use crate::workspace::{
    get_locked_workspace_root, validate_relative_subpath, AppState, CommandError,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const LSP_REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum LspServerKind {
    Rust,
    TypeScript,
    Python,
    Go,
    CCpp,
    Html,
    Css,
    Json,
    Yaml,
    Toml,
    Bash,
    Lua,
    Zig,
}

impl LspServerKind {
    fn binary_name(self) -> &'static str {
        match self {
            LspServerKind::Rust => "rust-analyzer",
            LspServerKind::TypeScript => "typescript-language-server",
            LspServerKind::Python => "pyright-langserver",
            LspServerKind::Go => "gopls",
            LspServerKind::CCpp => "clangd",
            LspServerKind::Html => "vscode-html-language-server",
            LspServerKind::Css => "vscode-css-language-server",
            LspServerKind::Json => "vscode-json-language-server",
            LspServerKind::Yaml => "yaml-language-server",
            LspServerKind::Toml => "taplo",
            LspServerKind::Bash => "bash-language-server",
            LspServerKind::Lua => "lua-language-server",
            LspServerKind::Zig => "zls",
        }
    }

    fn binary_args(self) -> &'static [&'static str] {
        match self {
            LspServerKind::Rust => &[],
            LspServerKind::TypeScript => &["--stdio"],
            LspServerKind::Python => &["--stdio"],
            LspServerKind::Go => &[],
            LspServerKind::CCpp => &[],
            LspServerKind::Html => &["--stdio"],
            LspServerKind::Css => &["--stdio"],
            LspServerKind::Json => &["--stdio"],
            LspServerKind::Yaml => &["--stdio"],
            LspServerKind::Toml => &["lsp", "stdio"],
            LspServerKind::Bash => &["start"],
            LspServerKind::Lua => &[],
            LspServerKind::Zig => &[],
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspStartStatus {
    pub available: bool,
    pub server_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspDiagnosticItem {
    pub file_path: String,
    pub severity: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    pub start_line: usize,
    pub start_column: usize,
    pub end_line: usize,
    pub end_column: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspDiagnosticsPayload {
    pub file_path: String,
    pub diagnostics: Vec<LspDiagnosticItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspCompletionItem {
    pub label: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub documentation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub insert_text: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspHoverResult {
    pub contents: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_line: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_column: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_line: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_column: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspLocation {
    pub file_path: String,
    pub start_line: usize,
    pub start_column: usize,
    pub end_line: usize,
    pub end_column: usize,
}

struct ActiveLspProcess {
    workspace_root: PathBuf,
    stdin: Arc<Mutex<ChildStdin>>,
    alive: Arc<AtomicBool>,
    pending: Arc<Mutex<HashMap<i64, mpsc::Sender<Value>>>>,
    child: Child,
}

impl ActiveLspProcess {
    fn send_message(&self, payload: &Value) -> Result<(), CommandError> {
        if !self.alive.load(Ordering::SeqCst) {
            return Err(CommandError::new(
                "LSP_DISCONNECTED",
                "Koneksi ke server bahasa terputus.",
            ));
        }

        let body = serde_json::to_string(payload).map_err(|_| {
            CommandError::new("LSP_SERIALIZE_ERROR", "Gagal menyusun pesan JSON-RPC LSP.")
        })?;
        let header = format!("Content-Length: {}\r\n\r\n", body.len());

        let mut stdin_guard = self.stdin.lock().map_err(|_| {
            CommandError::new("STATE_LOCK_ERROR", "Gagal mengunci saluran input LSP.")
        })?;

        stdin_guard.write_all(header.as_bytes()).map_err(|_| {
            self.alive.store(false, Ordering::SeqCst);
            CommandError::new(
                "LSP_IO_ERROR",
                "Gagal mengirim header pesan ke server bahasa.",
            )
        })?;
        stdin_guard.write_all(body.as_bytes()).map_err(|_| {
            self.alive.store(false, Ordering::SeqCst);
            CommandError::new("LSP_IO_ERROR", "Gagal mengirim isi pesan ke server bahasa.")
        })?;
        stdin_guard.flush().map_err(|_| {
            self.alive.store(false, Ordering::SeqCst);
            CommandError::new("LSP_IO_ERROR", "Gagal menyalurkan pesan ke server bahasa.")
        })?;

        Ok(())
    }

    fn register_pending(&self, req_id: i64) -> Result<mpsc::Receiver<Value>, CommandError> {
        let (tx, rx) = mpsc::channel();
        let mut pending_guard = self.pending.lock().map_err(|_| {
            CommandError::new("STATE_LOCK_ERROR", "Gagal mengunci antrean respons LSP.")
        })?;
        pending_guard.insert(req_id, tx);
        Ok(rx)
    }

    fn remove_pending(&self, req_id: i64) {
        if let Ok(mut pending_guard) = self.pending.lock() {
            pending_guard.remove(&req_id);
        }
    }

    fn shutdown_and_kill(&mut self) {
        if let Ok(mut pending_guard) = self.pending.lock() {
            pending_guard.clear();
        }

        if self.alive.swap(false, Ordering::SeqCst) {
            if let Ok(mut stdin_guard) = self.stdin.lock() {
                let shutdown_req = json!({
                    "jsonrpc": "2.0",
                    "id": 999_999,
                    "method": "shutdown",
                    "params": Value::Null
                });
                if let Ok(body) = serde_json::to_string(&shutdown_req) {
                    let frame = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
                    let _ = stdin_guard.write_all(frame.as_bytes());
                }

                let exit_notif = json!({
                    "jsonrpc": "2.0",
                    "method": "exit",
                    "params": Value::Null
                });
                if let Ok(body) = serde_json::to_string(&exit_notif) {
                    let frame = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
                    let _ = stdin_guard.write_all(frame.as_bytes());
                }
                let _ = stdin_guard.flush();
            }
        }

        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct LspManager {
    servers: HashMap<LspServerKind, ActiveLspProcess>,
    missing_binaries: HashMap<LspServerKind, String>,
    open_versions: HashMap<String, i32>,
    next_request_id: i64,
}

impl LspManager {
    pub fn stop_all(&mut self) {
        for (_, mut process) in self.servers.drain() {
            process.shutdown_and_kill();
        }
        self.open_versions.clear();
    }

    fn alloc_request_id(&mut self) -> i64 {
        self.next_request_id += 1;
        self.next_request_id
    }

    fn ensure_server(
        &mut self,
        app: &AppHandle,
        workspace_root: &Path,
        kind: LspServerKind,
    ) -> Result<LspStartStatus, CommandError> {
        let server_name = kind.binary_name().to_string();

        if let Some(reason) = self.missing_binaries.get(&kind) {
            return Ok(LspStartStatus {
                available: false,
                server_name,
                message: Some(reason.clone()),
            });
        }

        let needs_restart = match self.servers.get(&kind) {
            Some(proc) => {
                !proc.alive.load(Ordering::SeqCst) || proc.workspace_root != workspace_root
            }
            None => true,
        };

        if !needs_restart {
            return Ok(LspStartStatus {
                available: true,
                server_name,
                message: None,
            });
        }

        if let Some(mut stale) = self.servers.remove(&kind) {
            stale.shutdown_and_kill();
        }

        let mut cmd = Command::new(kind.binary_name());
        cmd.args(kind.binary_args())
            .current_dir(workspace_root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = match cmd.spawn() {
            Ok(spawned) => spawned,
            Err(err) if err.kind() == ErrorKind::NotFound => {
                let msg = format!(
                    "Binary '{}' tidak ditemukan di PATH Fedora.",
                    kind.binary_name()
                );
                self.missing_binaries.insert(kind, msg.clone());
                return Ok(LspStartStatus {
                    available: false,
                    server_name,
                    message: Some(msg),
                });
            }
            Err(_) => {
                return Err(CommandError::new(
                    "LSP_SPAWN_ERROR",
                    format!("Gagal menjalankan server bahasa '{}'.", kind.binary_name()),
                ));
            }
        };

        let Some(stdin) = child.stdin.take() else {
            let _ = child.kill();
            let _ = child.wait();
            return Err(CommandError::new(
                "LSP_IO_ERROR",
                "Saluran stdin server bahasa tidak tersedia.",
            ));
        };

        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            let _ = child.wait();
            return Err(CommandError::new(
                "LSP_IO_ERROR",
                "Saluran stdout server bahasa tidak tersedia.",
            ));
        };

        if let Some(stderr) = child.stderr.take() {
            thread::spawn(move || {
                let mut reader = BufReader::new(stderr);
                let mut sink = String::new();
                while let Ok(bytes) = reader.read_line(&mut sink) {
                    if bytes == 0 {
                        break;
                    }
                    sink.clear();
                }
            });
        }

        let stdin_arc = Arc::new(Mutex::new(stdin));
        let alive_arc = Arc::new(AtomicBool::new(true));
        let pending_arc = Arc::new(Mutex::new(HashMap::new()));

        let reader_app = app.clone();
        let reader_root = workspace_root.to_path_buf();
        let reader_stdin = Arc::clone(&stdin_arc);
        let reader_alive = Arc::clone(&alive_arc);
        let reader_pending = Arc::clone(&pending_arc);

        thread::spawn(move || {
            run_lsp_stdout_loop(
                stdout,
                reader_app,
                reader_root,
                reader_stdin,
                reader_alive,
                reader_pending,
            );
        });

        let process = ActiveLspProcess {
            workspace_root: workspace_root.to_path_buf(),
            stdin: stdin_arc,
            alive: alive_arc,
            pending: pending_arc,
            child,
        };

        let init_id = self.alloc_request_id();
        let root_uri = path_to_file_uri(workspace_root);
        let workspace_name = workspace_root
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "workspace".to_string());

        let initialize_request = json!({
            "jsonrpc": "2.0",
            "id": init_id,
            "method": "initialize",
            "params": {
                "processId": std::process::id(),
                "rootUri": root_uri,
                "workspaceFolders": [
                    {
                        "uri": path_to_file_uri(workspace_root),
                        "name": workspace_name
                    }
                ],
                "capabilities": {
                    "textDocument": {
                        "synchronization": {
                            "dynamicRegistration": false,
                            "willSave": false,
                            "willSaveWaitUntil": false,
                            "didSave": true
                        },
                        "publishDiagnostics": {
                            "relatedInformation": false
                        },
                        "completion": {
                            "dynamicRegistration": false,
                            "completionItem": {
                                "snippetSupport": false,
                                "documentationFormat": ["markdown", "plaintext"]
                            }
                        },
                        "hover": {
                            "dynamicRegistration": false,
                            "contentFormat": ["markdown", "plaintext"]
                        },
                        "definition": {
                            "dynamicRegistration": false,
                            "linkSupport": true
                        }
                    }
                }
            }
        });

        process.send_message(&initialize_request)?;

        let initialized_notification = json!({
            "jsonrpc": "2.0",
            "method": "initialized",
            "params": {}
        });
        process.send_message(&initialized_notification)?;

        self.servers.insert(kind, process);

        Ok(LspStartStatus {
            available: true,
            server_name,
            message: None,
        })
    }
}

fn run_lsp_stdout_loop(
    stdout: std::process::ChildStdout,
    app: AppHandle,
    workspace_root: PathBuf,
    stdin: Arc<Mutex<ChildStdin>>,
    alive: Arc<AtomicBool>,
    pending: Arc<Mutex<HashMap<i64, mpsc::Sender<Value>>>>,
) {
    let mut reader = BufReader::new(stdout);

    loop {
        let mut content_length: Option<usize> = None;

        loop {
            let mut header_line = String::new();
            match reader.read_line(&mut header_line) {
                Ok(0) | Err(_) => {
                    alive.store(false, Ordering::SeqCst);
                    if let Ok(mut pending_guard) = pending.lock() {
                        pending_guard.clear();
                    }
                    return;
                }
                Ok(_) => {
                    let trimmed = header_line.trim();
                    if trimmed.is_empty() {
                        break;
                    }
                    if let Some((header_name, header_value)) = trimmed.split_once(':') {
                        if header_name.trim().eq_ignore_ascii_case("content-length") {
                            if let Ok(len) = header_value.trim().parse::<usize>() {
                                content_length = Some(len);
                            }
                        }
                    }
                }
            }
        }

        let Some(length) = content_length else {
            continue;
        };

        let mut payload_buf = vec![0u8; length];
        if reader.read_exact(&mut payload_buf).is_err() {
            alive.store(false, Ordering::SeqCst);
            if let Ok(mut pending_guard) = pending.lock() {
                pending_guard.clear();
            }
            return;
        }

        let Ok(message) = serde_json::from_slice::<Value>(&payload_buf) else {
            continue;
        };

        // Balas permintaan dari server (misalnya workspace/configuration atau workDoneProgress/create)
        // agar server bahasa tidak tertahan menunggu respons klien.
        if let (Some(req_id), Some(_method)) = (message.get("id"), message.get("method")) {
            let reply = json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": Value::Null
            });
            if let Ok(body) = serde_json::to_string(&reply) {
                let frame = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
                if let Ok(mut guard) = stdin.lock() {
                    let _ = guard.write_all(frame.as_bytes());
                    let _ = guard.flush();
                }
            }
            continue;
        }

        // Cocokkan respons terhadap permintaan klien yang menunggu
        if message.get("method").is_none() {
            if let Some(resp_id) = message.get("id").and_then(Value::as_i64) {
                let sender = pending.lock().ok().and_then(|mut map| map.remove(&resp_id));
                if let Some(tx) = sender {
                    let _ = tx.send(message);
                }
                continue;
            }
        }

        if message.get("method").and_then(Value::as_str) == Some("textDocument/publishDiagnostics")
        {
            if let Some(params) = message.get("params") {
                if let Some(payload) = parse_publish_diagnostics(params, &workspace_root) {
                    let _ = app.emit("lsp-diagnostics", payload);
                }
            }
        }
    }
}

fn send_lsp_request(
    state: &tauri::State<'_, AppState>,
    kind: LspServerKind,
    normalized_rel: &str,
    method: &str,
    params: Value,
) -> Result<Option<Value>, CommandError> {
    let (req_id, rx, pending_arc) = {
        let mut manager = state.lsp.lock().map_err(|_| {
            CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses state klien LSP.")
        })?;

        if !manager.open_versions.contains_key(normalized_rel) {
            return Ok(None);
        }

        let req_id = manager.alloc_request_id();
        let Some(process) = manager.servers.get(&kind) else {
            return Ok(None);
        };

        let rx = process.register_pending(req_id)?;
        let pending_arc = Arc::clone(&process.pending);

        let payload = json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "method": method,
            "params": params
        });

        if let Err(err) = process.send_message(&payload) {
            process.remove_pending(req_id);
            return Err(err);
        }

        (req_id, rx, pending_arc)
    };

    match rx.recv_timeout(LSP_REQUEST_TIMEOUT) {
        Ok(response) => {
            if let Some(error_obj) = response.get("error") {
                let msg = error_obj
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("Permintaan LSP ditolak oleh server bahasa.");
                return Err(CommandError::new("LSP_REQUEST_ERROR", msg));
            }
            Ok(response.get("result").cloned())
        }
        Err(_) => {
            if let Ok(mut guard) = pending_arc.lock() {
                guard.remove(&req_id);
            }
            Ok(None)
        }
    }
}

fn parse_publish_diagnostics(
    params: &Value,
    workspace_root: &Path,
) -> Option<LspDiagnosticsPayload> {
    let uri = params.get("uri").and_then(Value::as_str)?;
    let file_path = file_uri_to_relative_path(uri, workspace_root)?;
    let raw_items = params.get("diagnostics").and_then(Value::as_array)?;

    let mut diagnostics = Vec::with_capacity(raw_items.len());
    for item in raw_items {
        let Some(message) = item.get("message").and_then(Value::as_str) else {
            continue;
        };
        let Some(range) = item.get("range") else {
            continue;
        };
        let Some(start) = range.get("start") else {
            continue;
        };
        let Some(end) = range.get("end") else {
            continue;
        };

        let start_line = start.get("line").and_then(Value::as_u64).unwrap_or(0) as usize + 1;
        let start_column = start.get("character").and_then(Value::as_u64).unwrap_or(0) as usize + 1;
        let end_line = end.get("line").and_then(Value::as_u64).unwrap_or(0) as usize + 1;
        let end_column = end.get("character").and_then(Value::as_u64).unwrap_or(0) as usize + 1;

        let severity = match item.get("severity").and_then(Value::as_u64).unwrap_or(1) {
            1 => "error",
            2 => "warning",
            3 => "info",
            _ => "hint",
        }
        .to_string();

        let source = item
            .get("source")
            .and_then(Value::as_str)
            .map(|s| s.to_string());

        let code = match item.get("code") {
            Some(Value::String(s)) => Some(s.clone()),
            Some(Value::Number(n)) => Some(n.to_string()),
            _ => None,
        };

        diagnostics.push(LspDiagnosticItem {
            file_path: file_path.clone(),
            severity,
            message: message.to_string(),
            source,
            code,
            start_line,
            start_column,
            end_line,
            end_column,
        });
    }

    Some(LspDiagnosticsPayload {
        file_path,
        diagnostics,
    })
}

fn completion_kind_to_str(kind: u64) -> &'static str {
    match kind {
        1 => "text",
        2 => "method",
        3 => "function",
        4 => "constructor",
        5 => "field",
        6 => "variable",
        7 => "class",
        8 => "interface",
        9 => "module",
        10 => "property",
        11 => "unit",
        12 => "value",
        13 => "enum",
        14 => "keyword",
        15 => "snippet",
        16 => "color",
        17 => "file",
        18 => "reference",
        19 => "folder",
        20 => "enumMember",
        21 => "constant",
        22 => "struct",
        23 => "event",
        24 => "operator",
        25 => "typeParameter",
        _ => "text",
    }
}

fn extract_markup_text(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Value::Object(map) => map
            .get("value")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string),
        Value::Array(items) => {
            let parts: Vec<String> = items.iter().filter_map(extract_markup_text).collect();
            if parts.is_empty() {
                None
            } else {
                Some(parts.join("\n\n"))
            }
        }
        _ => None,
    }
}

fn parse_completion_result(result: Value) -> Vec<LspCompletionItem> {
    let raw_items = if let Some(arr) = result.as_array() {
        arr
    } else if let Some(arr) = result.get("items").and_then(Value::as_array) {
        arr
    } else {
        return Vec::new();
    };

    let mut out = Vec::with_capacity(raw_items.len().min(100));
    for item in raw_items.iter().take(100) {
        let Some(label) = item.get("label").and_then(Value::as_str) else {
            continue;
        };
        let kind_num = item.get("kind").and_then(Value::as_u64).unwrap_or(1);
        let detail = item
            .get("detail")
            .and_then(Value::as_str)
            .map(ToString::to_string);
        let documentation = item.get("documentation").and_then(extract_markup_text);
        let insert_text = item
            .get("insertText")
            .and_then(Value::as_str)
            .map(ToString::to_string);

        out.push(LspCompletionItem {
            label: label.to_string(),
            kind: completion_kind_to_str(kind_num).to_string(),
            detail,
            documentation,
            insert_text,
        });
    }
    out
}

fn parse_hover_result(result: Value) -> Option<LspHoverResult> {
    if result.is_null() {
        return None;
    }
    let contents = result.get("contents").and_then(extract_markup_text)?;
    let (start_line, start_column, end_line, end_column) = match result.get("range") {
        Some(range) => {
            let start = range.get("start");
            let end = range.get("end");
            (
                start
                    .and_then(|s| s.get("line"))
                    .and_then(Value::as_u64)
                    .map(|v| v as usize + 1),
                start
                    .and_then(|s| s.get("character"))
                    .and_then(Value::as_u64)
                    .map(|v| v as usize + 1),
                end.and_then(|e| e.get("line"))
                    .and_then(Value::as_u64)
                    .map(|v| v as usize + 1),
                end.and_then(|e| e.get("character"))
                    .and_then(Value::as_u64)
                    .map(|v| v as usize + 1),
            )
        }
        None => (None, None, None, None),
    };

    Some(LspHoverResult {
        contents,
        start_line,
        start_column,
        end_line,
        end_column,
    })
}

fn parse_single_location(item: &Value, workspace_root: &Path) -> Option<LspLocation> {
    let (uri, range) = if let (Some(u), Some(r)) = (item.get("uri"), item.get("range")) {
        (u.as_str()?, r)
    } else if let (Some(u), Some(r)) = (
        item.get("targetUri"),
        item.get("targetSelectionRange")
            .or_else(|| item.get("targetRange")),
    ) {
        (u.as_str()?, r)
    } else {
        return None;
    };

    let file_path = file_uri_to_relative_path(uri, workspace_root)?;
    let start = range.get("start")?;
    let end = range.get("end")?;

    let start_line = start.get("line").and_then(Value::as_u64).unwrap_or(0) as usize + 1;
    let start_column = start.get("character").and_then(Value::as_u64).unwrap_or(0) as usize + 1;
    let end_line = end.get("line").and_then(Value::as_u64).unwrap_or(0) as usize + 1;
    let end_column = end.get("character").and_then(Value::as_u64).unwrap_or(0) as usize + 1;

    Some(LspLocation {
        file_path,
        start_line,
        start_column,
        end_line,
        end_column,
    })
}

fn parse_definition_result(result: Value, workspace_root: &Path) -> Vec<LspLocation> {
    if result.is_null() {
        return Vec::new();
    }
    if let Some(arr) = result.as_array() {
        arr.iter()
            .filter_map(|item| parse_single_location(item, workspace_root))
            .collect()
    } else {
        parse_single_location(&result, workspace_root)
            .into_iter()
            .collect()
    }
}

fn detect_lsp_target(relative_path: &str) -> Option<(LspServerKind, &'static str)> {
    let path = Path::new(relative_path);
    let file_name = path
        .file_name()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase());

    if let Some(name) = file_name.as_deref() {
        match name {
            ".bashrc" | ".bash_profile" | ".zshrc" | ".profile" => {
                return Some((LspServerKind::Bash, "shellscript"));
            }
            _ => {}
        }
    }

    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())?;

    match ext.as_str() {
        "rs" => Some((LspServerKind::Rust, "rust")),
        "tsx" => Some((LspServerKind::TypeScript, "typescriptreact")),
        "ts" | "mts" | "cts" => Some((LspServerKind::TypeScript, "typescript")),
        "jsx" => Some((LspServerKind::TypeScript, "javascriptreact")),
        "js" | "mjs" | "cjs" => Some((LspServerKind::TypeScript, "javascript")),
        "py" | "pyi" => Some((LspServerKind::Python, "python")),
        "go" => Some((LspServerKind::Go, "go")),
        "c" | "h" => Some((LspServerKind::CCpp, "c")),
        "cpp" | "cc" | "cxx" | "hpp" | "hh" | "hxx" => Some((LspServerKind::CCpp, "cpp")),
        "html" | "htm" => Some((LspServerKind::Html, "html")),
        "css" => Some((LspServerKind::Css, "css")),
        "scss" => Some((LspServerKind::Css, "scss")),
        "less" => Some((LspServerKind::Css, "less")),
        "json" => Some((LspServerKind::Json, "json")),
        "jsonc" => Some((LspServerKind::Json, "jsonc")),
        "yaml" | "yml" => Some((LspServerKind::Yaml, "yaml")),
        "toml" => Some((LspServerKind::Toml, "toml")),
        "sh" | "bash" | "zsh" => Some((LspServerKind::Bash, "shellscript")),
        "lua" => Some((LspServerKind::Lua, "lua")),
        "zig" => Some((LspServerKind::Zig, "zig")),
        _ => None,
    }
}

fn path_to_file_uri(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let mut encoded = String::from("file://");
    for byte in raw.as_bytes() {
        match *byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => {
                encoded.push(*byte as char)
            }
            other => {
                encoded.push_str(&format!("%{other:02X}"));
            }
        }
    }
    encoded
}

fn file_uri_to_relative_path(uri: &str, workspace_root: &Path) -> Option<String> {
    let stripped = uri.strip_prefix("file://")?;
    let decoded = percent_decode_path(stripped);
    let target_path = PathBuf::from(decoded);
    let rel = target_path.strip_prefix(workspace_root).ok()?;
    let mut parts = Vec::new();
    for comp in rel.components() {
        if let Component::Normal(segment) = comp {
            parts.push(segment.to_string_lossy().to_string());
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn percent_decode_path(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = &input[i + 1..i + 3];
            if let Ok(val) = u8::from_str_radix(hex, 16) {
                out.push(val);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

#[tauri::command]
pub async fn lsp_did_open(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    file_path: String,
    content: String,
) -> Result<LspStartStatus, CommandError> {
    let workspace_root = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&file_path)?;
    let normalized_rel = rel_path.to_string_lossy().replace('\\', "/");

    let Some((kind, language_id)) = detect_lsp_target(&normalized_rel) else {
        return Ok(LspStartStatus {
            available: false,
            server_name: "none".to_string(),
            message: None,
        });
    };

    let full_path = workspace_root.join(&rel_path);
    let doc_uri = path_to_file_uri(&full_path);

    let mut manager = state
        .lsp
        .lock()
        .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses state klien LSP."))?;

    let status = manager.ensure_server(&app, &workspace_root, kind)?;
    if !status.available {
        return Ok(status);
    }

    manager.open_versions.insert(normalized_rel, 1);

    let notification = json!({
        "jsonrpc": "2.0",
        "method": "textDocument/didOpen",
        "params": {
            "textDocument": {
                "uri": doc_uri,
                "languageId": language_id,
                "version": 1,
                "text": content
            }
        }
    });

    if let Some(process) = manager.servers.get(&kind) {
        process.send_message(&notification)?;
    }

    Ok(status)
}

#[tauri::command]
pub async fn lsp_did_change(
    state: tauri::State<'_, AppState>,
    file_path: String,
    version: i32,
    content: String,
) -> Result<(), CommandError> {
    let workspace_root = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&file_path)?;
    let normalized_rel = rel_path.to_string_lossy().replace('\\', "/");

    let Some((kind, _)) = detect_lsp_target(&normalized_rel) else {
        return Ok(());
    };

    let full_path = workspace_root.join(&rel_path);
    let doc_uri = path_to_file_uri(&full_path);

    let mut manager = state
        .lsp
        .lock()
        .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses state klien LSP."))?;

    if !manager.open_versions.contains_key(&normalized_rel) {
        return Ok(());
    }
    manager.open_versions.insert(normalized_rel, version);

    let notification = json!({
        "jsonrpc": "2.0",
        "method": "textDocument/didChange",
        "params": {
            "textDocument": {
                "uri": doc_uri,
                "version": version
            },
            "contentChanges": [
                {
                    "text": content
                }
            ]
        }
    });

    if let Some(process) = manager.servers.get(&kind) {
        process.send_message(&notification)?;
    }

    Ok(())
}

#[tauri::command]
pub async fn lsp_did_save(
    state: tauri::State<'_, AppState>,
    file_path: String,
    content: String,
) -> Result<(), CommandError> {
    let workspace_root = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&file_path)?;
    let normalized_rel = rel_path.to_string_lossy().replace('\\', "/");

    let Some((kind, _)) = detect_lsp_target(&normalized_rel) else {
        return Ok(());
    };

    let full_path = workspace_root.join(&rel_path);
    let doc_uri = path_to_file_uri(&full_path);

    let manager = state
        .lsp
        .lock()
        .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses state klien LSP."))?;

    if !manager.open_versions.contains_key(&normalized_rel) {
        return Ok(());
    }

    let notification = json!({
        "jsonrpc": "2.0",
        "method": "textDocument/didSave",
        "params": {
            "textDocument": {
                "uri": doc_uri
            },
            "text": content
        }
    });

    if let Some(process) = manager.servers.get(&kind) {
        process.send_message(&notification)?;
    }

    Ok(())
}

#[tauri::command]
pub async fn lsp_did_close(
    state: tauri::State<'_, AppState>,
    file_path: String,
) -> Result<(), CommandError> {
    let workspace_root = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&file_path)?;
    let normalized_rel = rel_path.to_string_lossy().replace('\\', "/");

    let Some((kind, _)) = detect_lsp_target(&normalized_rel) else {
        return Ok(());
    };

    let full_path = workspace_root.join(&rel_path);
    let doc_uri = path_to_file_uri(&full_path);

    let mut manager = state
        .lsp
        .lock()
        .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses state klien LSP."))?;

    if manager.open_versions.remove(&normalized_rel).is_none() {
        return Ok(());
    }

    let notification = json!({
        "jsonrpc": "2.0",
        "method": "textDocument/didClose",
        "params": {
            "textDocument": {
                "uri": doc_uri
            }
        }
    });

    if let Some(process) = manager.servers.get(&kind) {
        let _ = process.send_message(&notification);
    }

    Ok(())
}

#[tauri::command]
pub async fn lsp_completion(
    state: tauri::State<'_, AppState>,
    file_path: String,
    line: usize,
    column: usize,
) -> Result<Vec<LspCompletionItem>, CommandError> {
    let workspace_root = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&file_path)?;
    let normalized_rel = rel_path.to_string_lossy().replace('\\', "/");

    let Some((kind, _)) = detect_lsp_target(&normalized_rel) else {
        return Ok(Vec::new());
    };

    let full_path = workspace_root.join(&rel_path);
    let doc_uri = path_to_file_uri(&full_path);

    let params = json!({
        "textDocument": { "uri": doc_uri },
        "position": {
            "line": line.saturating_sub(1),
            "character": column.saturating_sub(1)
        }
    });

    let Some(result) = send_lsp_request(
        &state,
        kind,
        &normalized_rel,
        "textDocument/completion",
        params,
    )?
    else {
        return Ok(Vec::new());
    };

    Ok(parse_completion_result(result))
}

#[tauri::command]
pub async fn lsp_hover(
    state: tauri::State<'_, AppState>,
    file_path: String,
    line: usize,
    column: usize,
) -> Result<Option<LspHoverResult>, CommandError> {
    let workspace_root = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&file_path)?;
    let normalized_rel = rel_path.to_string_lossy().replace('\\', "/");

    let Some((kind, _)) = detect_lsp_target(&normalized_rel) else {
        return Ok(None);
    };

    let full_path = workspace_root.join(&rel_path);
    let doc_uri = path_to_file_uri(&full_path);

    let params = json!({
        "textDocument": { "uri": doc_uri },
        "position": {
            "line": line.saturating_sub(1),
            "character": column.saturating_sub(1)
        }
    });

    let Some(result) =
        send_lsp_request(&state, kind, &normalized_rel, "textDocument/hover", params)?
    else {
        return Ok(None);
    };

    Ok(parse_hover_result(result))
}

#[tauri::command]
pub async fn lsp_definition(
    state: tauri::State<'_, AppState>,
    file_path: String,
    line: usize,
    column: usize,
) -> Result<Vec<LspLocation>, CommandError> {
    let workspace_root = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&file_path)?;
    let normalized_rel = rel_path.to_string_lossy().replace('\\', "/");

    let Some((kind, _)) = detect_lsp_target(&normalized_rel) else {
        return Ok(Vec::new());
    };

    let full_path = workspace_root.join(&rel_path);
    let doc_uri = path_to_file_uri(&full_path);

    let params = json!({
        "textDocument": { "uri": doc_uri },
        "position": {
            "line": line.saturating_sub(1),
            "character": column.saturating_sub(1)
        }
    });

    let Some(result) = send_lsp_request(
        &state,
        kind,
        &normalized_rel,
        "textDocument/definition",
        params,
    )?
    else {
        return Ok(Vec::new());
    };

    Ok(parse_definition_result(result, &workspace_root))
}

#[tauri::command]
pub fn lsp_stop_all(state: tauri::State<'_, AppState>) -> Result<(), CommandError> {
    let mut manager = state
        .lsp
        .lock()
        .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses state klien LSP."))?;
    manager.stop_all();
    Ok(())
}
