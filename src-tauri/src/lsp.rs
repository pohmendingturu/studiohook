use crate::workspace::{
    get_locked_workspace_root, validate_relative_subpath, AppState, CommandError,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::env;
use std::fs;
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
const LSP_INITIALIZE_TIMEOUT: Duration = Duration::from_secs(5);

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

#[derive(Debug, Clone, Copy)]
struct LspServerCommand {
    name: &'static str,
    args: &'static [&'static str],
    capabilities: LspServerCapabilities,
}

impl LspServerKind {
    fn candidates(self) -> &'static [LspServerCommand] {
        const FULL: LspServerCapabilities = LspServerCapabilities {
            diagnostics: true,
            completion: true,
            hover: true,
            definition: true,
        };
        const DIAGNOSTICS_ONLY: LspServerCapabilities = LspServerCapabilities {
            diagnostics: true,
            completion: false,
            hover: false,
            definition: false,
        };
        const PYTHON: &[LspServerCommand] = &[
            LspServerCommand {
                name: "pyright-langserver",
                args: &["--stdio"],
                capabilities: FULL,
            },
            LspServerCommand {
                name: "pylsp",
                args: &[],
                capabilities: FULL,
            },
            LspServerCommand {
                name: "ruff",
                args: &["server"],
                capabilities: DIAGNOSTICS_ONLY,
            },
        ];
        match self {
            LspServerKind::Python => PYTHON,
            LspServerKind::Rust => &[LspServerCommand {
                name: "rust-analyzer",
                args: &[],
                capabilities: FULL,
            }],
            LspServerKind::TypeScript => &[LspServerCommand {
                name: "typescript-language-server",
                args: &["--stdio"],
                capabilities: FULL,
            }],
            LspServerKind::Go => &[LspServerCommand {
                name: "gopls",
                args: &[],
                capabilities: FULL,
            }],
            LspServerKind::CCpp => &[LspServerCommand {
                name: "clangd",
                args: &[],
                capabilities: FULL,
            }],
            LspServerKind::Html => &[LspServerCommand {
                name: "vscode-html-language-server",
                args: &["--stdio"],
                capabilities: FULL,
            }],
            LspServerKind::Css => &[LspServerCommand {
                name: "vscode-css-language-server",
                args: &["--stdio"],
                capabilities: FULL,
            }],
            LspServerKind::Json => &[LspServerCommand {
                name: "vscode-json-language-server",
                args: &["--stdio"],
                capabilities: FULL,
            }],
            LspServerKind::Yaml => &[LspServerCommand {
                name: "yaml-language-server",
                args: &["--stdio"],
                capabilities: FULL,
            }],
            LspServerKind::Toml => &[LspServerCommand {
                name: "taplo",
                args: &["lsp", "stdio"],
                capabilities: FULL,
            }],
            LspServerKind::Bash => &[LspServerCommand {
                name: "bash-language-server",
                args: &["start"],
                capabilities: FULL,
            }],
            LspServerKind::Lua => &[LspServerCommand {
                name: "lua-language-server",
                args: &[],
                capabilities: FULL,
            }],
            LspServerKind::Zig => &[LspServerCommand {
                name: "zls",
                args: &[],
                capabilities: FULL,
            }],
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct LspLanguageEntry {
    name: &'static str,
    kind: LspServerKind,
}

const LSP_LANGUAGES: &[LspLanguageEntry] = &[
    LspLanguageEntry {
        name: "Rust",
        kind: LspServerKind::Rust,
    },
    LspLanguageEntry {
        name: "TypeScript / JavaScript",
        kind: LspServerKind::TypeScript,
    },
    LspLanguageEntry {
        name: "Python",
        kind: LspServerKind::Python,
    },
    LspLanguageEntry {
        name: "Go",
        kind: LspServerKind::Go,
    },
    LspLanguageEntry {
        name: "C / C++",
        kind: LspServerKind::CCpp,
    },
    LspLanguageEntry {
        name: "HTML",
        kind: LspServerKind::Html,
    },
    LspLanguageEntry {
        name: "CSS",
        kind: LspServerKind::Css,
    },
    LspLanguageEntry {
        name: "JSON",
        kind: LspServerKind::Json,
    },
    LspLanguageEntry {
        name: "YAML",
        kind: LspServerKind::Yaml,
    },
    LspLanguageEntry {
        name: "TOML",
        kind: LspServerKind::Toml,
    },
    LspLanguageEntry {
        name: "Shell",
        kind: LspServerKind::Bash,
    },
    LspLanguageEntry {
        name: "Lua",
        kind: LspServerKind::Lua,
    },
    LspLanguageEntry {
        name: "Zig",
        kind: LspServerKind::Zig,
    },
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspServerAvailability {
    pub language: String,
    pub available: bool,
    pub server_name: Option<String>,
    pub capabilities: LspServerCapabilities,
}

fn executable_on_path(name: &str, paths: &[PathBuf]) -> bool {
    paths.iter().any(|directory| {
        let candidate = directory.join(name);
        let Ok(metadata) = fs::metadata(candidate) else {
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
    })
}

#[tauri::command]
pub fn lsp_list_servers() -> Result<Vec<LspServerAvailability>, CommandError> {
    let path = env::var_os("PATH").ok_or_else(|| {
        CommandError::new(
            "LSP_ENV_ERROR",
            "PATH sistem tidak tersedia; status server tidak dapat diperiksa.",
        )
    })?;
    let paths: Vec<PathBuf> = env::split_paths(&path).collect();
    if paths.is_empty() {
        return Err(CommandError::new(
            "LSP_ENV_ERROR",
            "Daftar lokasi executable kosong; status server tidak dapat diperiksa.",
        ));
    }
    Ok(LSP_LANGUAGES
        .iter()
        .map(|language| {
            let found = language
                .kind
                .candidates()
                .iter()
                .find(|candidate| executable_on_path(candidate.name, &paths));
            LspServerAvailability {
                language: language.name.to_string(),
                available: found.is_some(),
                server_name: found.map(|candidate| candidate.name.to_string()),
                capabilities: found.map_or_else(LspServerCapabilities::none, |candidate| {
                    candidate.capabilities
                }),
            }
        })
        .collect())
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspServerCapabilities {
    pub diagnostics: bool,
    pub completion: bool,
    pub hover: bool,
    pub definition: bool,
}

impl LspServerCapabilities {
    const fn none() -> Self {
        Self {
            diagnostics: false,
            completion: false,
            hover: false,
            definition: false,
        }
    }

    fn diagnostic_only_message(self) -> Option<String> {
        (self.diagnostics && !self.completion).then(|| {
            "Server aktif; hanya diagnostik tersedia, completion tidak didukung.".to_string()
        })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspStartStatus {
    pub available: bool,
    pub server_name: String,
    pub capabilities: LspServerCapabilities,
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
    server_name: String,
    capabilities: LspServerCapabilities,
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
        self.alive.store(false, Ordering::SeqCst);
        if let Ok(mut pending_guard) = self.pending.lock() {
            pending_guard.clear();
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
        if let Some(reason) = self.missing_binaries.get(&kind) {
            return Ok(LspStartStatus {
                available: false,
                server_name: kind
                    .candidates()
                    .first()
                    .map(|candidate| candidate.name.to_string())
                    .unwrap_or_else(|| "none".to_string()),
                capabilities: LspServerCapabilities::none(),
                message: Some(reason.clone()),
            });
        }

        let needs_restart = match self.servers.get(&kind) {
            Some(process) => {
                !process.alive.load(Ordering::SeqCst) || process.workspace_root != workspace_root
            }
            None => true,
        };

        if !needs_restart {
            if let Some(process) = self.servers.get(&kind) {
                return Ok(LspStartStatus {
                    available: true,
                    server_name: process.server_name.clone(),
                    capabilities: process.capabilities,
                    message: None,
                });
            }
        }

        if let Some(mut stale) = self.servers.remove(&kind) {
            stale.shutdown_and_kill();
        }

        let candidates = kind.candidates();
        let mut all_missing = true;
        let mut failures = Vec::new();
        for candidate in candidates {
            let request_id = self.alloc_request_id();
            match start_lsp_candidate(app, workspace_root, *candidate, request_id) {
                Ok(process) => {
                    let status = LspStartStatus {
                        available: true,
                        server_name: process.server_name.clone(),
                        capabilities: process.capabilities,
                        message: process.capabilities.diagnostic_only_message(),
                    };
                    self.servers.insert(kind, process);
                    self.missing_binaries.remove(&kind);
                    return Ok(status);
                }
                Err(StartCandidateError::Missing) => {
                    failures.push(format!("{} tidak ditemukan di PATH.", candidate.name));
                }
                Err(StartCandidateError::Failed(reason)) => {
                    all_missing = false;
                    failures.push(format!(
                        "{} gagal diinisialisasi: {}",
                        candidate.name, reason
                    ));
                }
            }
        }

        let message = if all_missing {
            format!(
                "Tidak ada server LSP yang didukung terpasang. {}",
                failures.join(" ")
            )
        } else {
            failures.join(" ")
        };
        if all_missing {
            self.missing_binaries.insert(kind, message.clone());
        }
        Ok(LspStartStatus {
            available: false,
            server_name: candidates
                .first()
                .map(|candidate| candidate.name.to_string())
                .unwrap_or_else(|| "none".to_string()),
            capabilities: LspServerCapabilities::none(),
            message: Some(message),
        })
    }
}

#[derive(Debug)]
enum StartCandidateError {
    Missing,
    Failed(&'static str),
}

fn start_lsp_candidate(
    app: &AppHandle,
    workspace_root: &Path,
    command: LspServerCommand,
    init_id: i64,
) -> Result<ActiveLspProcess, StartCandidateError> {
    let mut child = match Command::new(command.name)
        .args(command.args)
        .current_dir(workspace_root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(child) => child,
        Err(error) if error.kind() == ErrorKind::NotFound => {
            return Err(StartCandidateError::Missing);
        }
        Err(_) => {
            return Err(StartCandidateError::Failed(
                "proses tidak dapat dijalankan.",
            ))
        }
    };

    let Some(stdin) = child.stdin.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return Err(StartCandidateError::Failed("saluran input tidak tersedia."));
    };
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return Err(StartCandidateError::Failed(
            "saluran output tidak tersedia.",
        ));
    };

    if let Some(stderr) = child.stderr.take() {
        thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            let mut line = String::new();
            while let Ok(bytes) = reader.read_line(&mut line) {
                if bytes == 0 {
                    break;
                }
                line.clear();
            }
        });
    }

    let stdin = Arc::new(Mutex::new(stdin));
    let alive = Arc::new(AtomicBool::new(true));
    let pending = Arc::new(Mutex::new(HashMap::new()));
    let reader_stdin = Arc::clone(&stdin);
    let reader_alive = Arc::clone(&alive);
    let reader_pending = Arc::clone(&pending);
    let reader_app = app.clone();
    let reader_root = workspace_root.to_path_buf();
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

    let mut process = ActiveLspProcess {
        server_name: command.name.to_string(),
        capabilities: command.capabilities,
        workspace_root: workspace_root.to_path_buf(),
        stdin,
        alive,
        pending,
        child,
    };
    let response = match process.register_pending(init_id) {
        Ok(receiver) => {
            let root_uri = path_to_file_uri(workspace_root);
            let workspace_name = workspace_root
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| "workspace".to_string());
            let request = json!({
                "jsonrpc": "2.0",
                "id": init_id,
                "method": "initialize",
                "params": {
                    "processId": std::process::id(),
                    "rootUri": root_uri,
                    "workspaceFolders": [{ "uri": path_to_file_uri(workspace_root), "name": workspace_name }],
                    "capabilities": {
                        "textDocument": {
                            "synchronization": { "dynamicRegistration": false, "willSave": false, "willSaveWaitUntil": false, "didSave": true },
                            "publishDiagnostics": { "relatedInformation": false },
                            "completion": { "dynamicRegistration": false, "completionItem": { "snippetSupport": false, "documentationFormat": ["markdown", "plaintext"] } },
                            "hover": { "dynamicRegistration": false, "contentFormat": ["markdown", "plaintext"] },
                            "definition": { "dynamicRegistration": false, "linkSupport": true }
                        }
                    }
                }
            });
            if process.send_message(&request).is_err() {
                process.shutdown_and_kill();
                return Err(StartCandidateError::Failed("gagal mengirim handshake."));
            }
            match receiver.recv_timeout(LSP_INITIALIZE_TIMEOUT) {
                Ok(response) if response.get("error").is_none() => Ok(()),
                Ok(_) => Err(StartCandidateError::Failed("server menolak handshake.")),
                Err(mpsc::RecvTimeoutError::Timeout) => Err(StartCandidateError::Failed(
                    "handshake timeout setelah 5 detik.",
                )),
                Err(mpsc::RecvTimeoutError::Disconnected) => Err(StartCandidateError::Failed(
                    "server terputus saat handshake.",
                )),
            }
        }
        Err(_) => Err(StartCandidateError::Failed(
            "antrean handshake tidak tersedia.",
        )),
    };
    if let Err(error) = response {
        process.shutdown_and_kill();
        return Err(error);
    }

    let initialized = json!({ "jsonrpc": "2.0", "method": "initialized", "params": {} });
    if process.send_message(&initialized).is_err() {
        process.shutdown_and_kill();
        return Err(StartCandidateError::Failed(
            "gagal menyelesaikan inisialisasi.",
        ));
    }
    Ok(process)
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

        if method == "textDocument/completion" && !process.capabilities.completion {
            return Err(CommandError::new(
                "LSP_UNSUPPORTED_CAPABILITY",
                "Server bahasa aktif tidak menyediakan completion.",
            ));
        }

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
            if response.get("error").is_some() {
                return Err(CommandError::new(
                    "LSP_REQUEST_ERROR",
                    "Server bahasa menolak permintaan.",
                ));
            }
            Ok(response.get("result").cloned())
        }
        Err(mpsc::RecvTimeoutError::Timeout) => {
            if let Ok(mut guard) = pending_arc.lock() {
                guard.remove(&req_id);
            }
            Err(CommandError::new(
                "LSP_REQUEST_TIMEOUT",
                "Server bahasa tidak merespons dalam 5 detik.",
            ))
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => Err(CommandError::new(
            "LSP_DISCONNECTED",
            "Koneksi ke server bahasa terputus.",
        )),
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

    if let Some(".bashrc" | ".bash_profile" | ".zshrc" | ".profile") = file_name.as_deref() {
        return Some((LspServerKind::Bash, "shellscript"));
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
            let high = (bytes[i + 1] as char).to_digit(16);
            let low = (bytes[i + 2] as char).to_digit(16);
            if let (Some(high), Some(low)) = (high, low) {
                out.push(((high << 4) | low) as u8);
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
    let canonical_root = workspace_root
        .canonicalize()
        .map_err(|_| CommandError::new("INVALID_PATH", "Workspace tidak dapat diakses."))?;
    let canonical_target = canonical_root
        .join(&rel_path)
        .canonicalize()
        .map_err(|_| CommandError::new("INVALID_PATH", "Berkas workspace tidak dapat diakses."))?;
    if !canonical_target.starts_with(&canonical_root) || !canonical_target.is_file() {
        return Err(CommandError::new(
            "ACCESS_DENIED",
            "Berkas berada di luar workspace atau bukan berkas valid.",
        ));
    }
    let normalized_rel = canonical_target
        .strip_prefix(&canonical_root)
        .map_err(|_| CommandError::new("ACCESS_DENIED", "Berkas berada di luar workspace."))?
        .to_string_lossy()
        .replace('\\', "/");

    let Some((kind, language_id)) = detect_lsp_target(&normalized_rel) else {
        return Ok(LspStartStatus {
            available: false,
            server_name: "none".to_string(),
            capabilities: LspServerCapabilities::none(),
            message: None,
        });
    };

    let doc_uri = path_to_file_uri(&canonical_target);

    let mut manager = state
        .lsp
        .lock()
        .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses state klien LSP."))?;

    let status = manager.ensure_server(&app, &canonical_root, kind)?;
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
