//! Activity snapshots for long-running terminal and agent commands.
//!
//! The Linux process scanner is intentionally read-only. Agent hooks use a
//! private runtime-directory socket and never modify user configuration.

use crate::workspace::CommandError;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

const EXTERNAL_ACTIVITY_DEBOUNCE_MS: u64 = 300;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ActivitySource {
    InternalPty,
    ExternalProc,
    AgentHook,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalActivity {
    pub task_id: String,
    pub session_id: String,
    pub source: ActivitySource,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_name: Option<String>,
    pub icon: String,
    pub name: String,
    pub argument: String,
    pub status: String,
    pub started_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    pub effective_cwd: String,
    pub retryable: bool,
    #[serde(skip)]
    delayed_until_ms: Option<u64>,
    #[serde(skip)]
    raw_command: Option<String>,
    #[serde(skip)]
    had_redaction: bool,
    #[serde(skip)]
    pending_retry: bool,
}

#[derive(Default)]
struct Core {
    tasks: Mutex<HashMap<String, TerminalActivity>>,
    turns: Mutex<HashMap<String, AgentTurn>>,
    roots: Mutex<HashMap<String, u32>>,
    workspace: Mutex<Option<PathBuf>>,
}

#[derive(Default)]
pub struct ActivityState {
    core: Arc<Core>,
    stop: Arc<AtomicBool>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

#[derive(Clone)]
pub struct ActivityHandle(Arc<Core>);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Osc133Marker {
    PromptStart,
    CommandStart,
    ExecutionStart,
    CommandEnd(Option<i32>),
}

#[derive(Default)]
pub(crate) struct Osc133Parser {
    pending: Vec<u8>,
}

impl Osc133Parser {
    fn push(&mut self, chunk: &[u8]) -> Vec<Osc133Marker> {
        const ESC: u8 = 0x1b;
        self.pending.extend_from_slice(chunk);
        if self.pending.len() > 2048 {
            self.pending.drain(..self.pending.len() - 2048);
        }
        let mut markers = Vec::new();
        loop {
            let Some(start) = self
                .pending
                .windows(2)
                .position(|window| window == [ESC, b']'])
            else {
                let preserve_escape = self.pending.last() == Some(&ESC);
                let last = if preserve_escape {
                    vec![ESC]
                } else {
                    Vec::new()
                };
                self.pending = last;
                break;
            };
            if start > 0 {
                self.pending.drain(..start);
            }
            let end = self
                .pending
                .iter()
                .enumerate()
                .skip(2)
                .find_map(|(index, byte)| {
                    if *byte == 0x07 {
                        Some((index, 1))
                    } else if *byte == ESC && self.pending.get(index + 1) == Some(&b'\\') {
                        Some((index, 2))
                    } else {
                        None
                    }
                });
            let Some((end, terminator_len)) = end else {
                break;
            };
            let sequence = String::from_utf8_lossy(&self.pending[2..end]);
            if let Some(payload) = sequence.strip_prefix("133;") {
                let mut fields = payload.split(';');
                match fields.next() {
                    Some("A") => markers.push(Osc133Marker::PromptStart),
                    Some("B") => markers.push(Osc133Marker::CommandStart),
                    Some("C") => markers.push(Osc133Marker::ExecutionStart),
                    Some("D") => markers.push(Osc133Marker::CommandEnd(
                        fields.next().and_then(|code| code.parse().ok()),
                    )),
                    _ => {}
                }
            }
            self.pending.drain(..end + terminator_len);
        }
        markers
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HookMessage {
    version: u8,
    agent: String,
    event: String,
    session_id: String,
    tool_use_id: String,
    cwd: String,
    command: String,
    exit_code: Option<i32>,
    duration_ms: Option<u64>,
    had_redaction: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TurnHookMessage {
    version: u8,
    kind: String,
    agent: String,
    event: String,
    session_id: String,
    turn_id: Option<String>,
    cwd: String,
    duration_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum HookPayload {
    Turn(TurnHookMessage),
    Command(HookMessage),
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTurn {
    turn_key: String,
    agent: String,
    session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    turn_id: Option<String>,
    status: String,
    source: String,
    effective_cwd: String,
    started_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    ended_at_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_ms: Option<u64>,
    #[serde(skip)]
    last_seen_at_ms: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u64::MAX as u128) as u64
}

pub fn canonical_workspace_match(cwd: &Path, workspace: &Path) -> bool {
    match (cwd.canonicalize(), workspace.canonicalize()) {
        (Ok(cwd), Ok(workspace)) => cwd.starts_with(workspace),
        _ => false,
    }
}

fn effective_cwd(cwd: &Path, args: &[String]) -> PathBuf {
    let mut index = 0;
    while index < args.len() {
        let arg = &args[index];
        let (flag, value) = if let Some(value) = arg.strip_prefix("--prefix=") {
            ("--prefix", Some(value))
        } else if let Some(value) = arg.strip_prefix("--cwd=") {
            ("--cwd", Some(value))
        } else if let Some(value) = arg.strip_prefix("--dir=") {
            ("--dir", Some(value))
        } else if let Some(value) = arg.strip_prefix("--manifest-path=") {
            ("--manifest-path", Some(value))
        } else {
            (arg.as_str(), None)
        };
        if matches!(
            flag,
            "-C" | "--prefix" | "--cwd" | "--dir" | "--manifest-path"
        ) {
            let value = value.or_else(|| args.get(index + 1).map(String::as_str));
            if let Some(value) = value {
                let path = if Path::new(value).is_absolute() {
                    PathBuf::from(value)
                } else {
                    cwd.join(value)
                };
                if let Ok(path) = path.canonicalize() {
                    return if flag == "--manifest-path" {
                        path.parent().unwrap_or(&path).to_path_buf()
                    } else {
                        path
                    };
                }
            }
        }
        index += 1;
    }
    cwd.to_path_buf()
}

fn command_tokens(raw: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut token = String::new();
    let mut quote = None;
    let mut escaped = false;
    for character in raw.chars().take(8192) {
        if escaped {
            token.push(character);
            escaped = false;
        } else if character == '\\' && quote.is_some() {
            escaped = true;
        } else if let Some(active_quote) = quote {
            if character == active_quote {
                quote = None;
            } else {
                token.push(character);
            }
        } else if character == '\'' || character == '"' {
            quote = Some(character);
        } else if character.is_whitespace() {
            if !token.is_empty() {
                tokens.push(std::mem::take(&mut token));
            }
            if tokens.len() >= 128 {
                break;
            }
        } else {
            token.push(character);
        }
    }
    if !token.is_empty() && tokens.len() < 128 {
        tokens.push(token);
    }
    tokens
}

fn base_command(tokens: &[String]) -> Option<(String, Vec<String>)> {
    let mut i = 0;
    while let Some(token) = tokens.get(i) {
        if token.contains('=') && !token.starts_with('-') {
            i += 1;
            continue;
        }
        let name = Path::new(token).file_name()?.to_string_lossy().to_string();
        if matches!(name.as_str(), "sudo" | "env" | "time" | "nice" | "timeout") {
            i += 1;
            continue;
        }
        if matches!(name.as_str(), "sh" | "bash" | "zsh")
            && tokens.get(i + 1).is_some_and(|v| v == "-c")
        {
            return tokens.get(i + 2).map(|inner| {
                let inner = command_tokens(inner);
                (
                    inner.first().cloned().unwrap_or_default(),
                    inner.into_iter().skip(1).collect(),
                )
            });
        }
        return Some((name, tokens.iter().skip(i + 1).cloned().collect()));
    }
    None
}

fn is_daemon(command: &str, args: &[String]) -> bool {
    (command == "vite" && !args.iter().any(|arg| arg == "build"))
        || matches!(command, "nodemon" | "tail" | "ts-node-dev" | "chokidar")
        || (matches!(command, "npm" | "pnpm" | "yarn" | "bun") && args.iter().any(|a| a == "dev"))
        || (command == "cargo" && args.first().is_some_and(|a| a == "watch"))
        || (command == "tauri" && args.iter().any(|arg| arg == "dev"))
        || (command == "python"
            && args
                .windows(2)
                .any(|w| w[0] == "-m" && w[1] == "http.server"))
        || (command == "tail" && args.iter().any(|a| a == "-f" || a == "--follow"))
        || is_runtime_daemon(command, args)
}

fn runtime_script_basenames(args: &[String]) -> Vec<String> {
    let mut names = Vec::new();
    for arg in args.iter().filter(|arg| !arg.starts_with('-')) {
        let path = Path::new(arg);
        for component in path.components() {
            let std::path::Component::Normal(value) = component else {
                continue;
            };
            let component = value.to_string_lossy().to_ascii_lowercase();
            let stem = Path::new(&component)
                .file_stem()
                .map(|value| value.to_string_lossy().to_string())
                .unwrap_or_else(|| component.clone());
            names.push(component);
            if !names.iter().any(|existing| existing == &stem) {
                names.push(stem);
            }
        }
    }
    names
}

fn is_language_or_editor_helper(script: &str) -> bool {
    matches!(
        script,
        "typescript-language-server"
            | "tsserver"
            | "eslint_d"
            | "prettierd"
            | "pyright"
            | "pylsp"
            | "rust-analyzer"
            | "clangd"
            | "bash-language-server"
            | "lua-language-server"
            | "taplo"
            | "marksman"
            | "mcp"
            | "mcp-server"
            | "app-server"
    ) || (script.starts_with("vscode-") && script.ends_with("-language-server"))
}

fn is_runtime_daemon(command: &str, args: &[String]) -> bool {
    if !matches!(
        command,
        "node" | "nodejs" | "python" | "python3" | "bun" | "deno"
    ) {
        return false;
    }
    let scripts = runtime_script_basenames(args);
    if scripts
        .iter()
        .any(|script| is_language_or_editor_helper(script))
    {
        return true;
    }

    // Build commands are finite work and must remain visible even when their
    // entry point is a JavaScript CLI such as Vite.
    if args
        .iter()
        .any(|arg| matches!(arg.as_str(), "build" | "check" | "test"))
    {
        return false;
    }

    scripts.iter().any(|script| match script.as_str() {
        "vite" | "nodemon" | "ts-node-dev" | "chokidar" => true,
        "tauri" | "next" | "nuxt" | "astro" => args.iter().any(|arg| arg == "dev"),
        "webpack" => args
            .iter()
            .any(|arg| matches!(arg.as_str(), "serve" | "watch" | "--watch")),
        "esbuild" => args
            .iter()
            .any(|arg| matches!(arg.as_str(), "--watch" | "--serve")),
        "tsx" => args.iter().any(|arg| arg == "watch"),
        "postcss" | "tailwindcss" => args.iter().any(|arg| arg == "--watch"),
        _ => false,
    })
}

fn is_studiohook_dev_runner(command: &str, args: &[String]) -> bool {
    if matches!(command, "npm" | "pnpm" | "yarn" | "bun") {
        return args
            .windows(2)
            .any(|pair| pair[0] == "run" && (pair[1] == "tauri" || pair[1] == "dev"))
            || (args.iter().any(|arg| arg == "tauri") && args.iter().any(|arg| arg == "dev"));
    }
    if command == "tauri" {
        return args.iter().any(|arg| arg == "dev");
    }
    is_runtime_daemon(command, args)
        && runtime_script_basenames(args).iter().any(|script| {
            script == "vite" || (script == "tauri" && args.iter().any(|arg| arg == "dev"))
        })
}

fn is_ignored(command: &str, args: &[String]) -> bool {
    matches!(
        command,
        "bash"
            | "zsh"
            | "fish"
            | "sh"
            | "dash"
            | "nu"
            | "vim"
            | "nvim"
            | "nano"
            | "emacs"
            | "less"
            | "more"
            | "man"
            | "top"
            | "htop"
            | "btop"
            | "tmux"
            | "screen"
            | "ssh"
            | "codex"
            | "claude"
            | "gemini"
            | "aider"
    ) || is_daemon(command, args)
        || is_language_or_editor_helper(command)
        || command.contains("studiohook-agent-hook.py")
}

fn is_fast_layer(command: &str, args: &[String]) -> bool {
    let sub = args.first().map(String::as_str).unwrap_or_default();
    matches!(command, "npm" | "pnpm" | "yarn" | "bun")
        && (matches!(
            sub,
            "install"
                | "i"
                | "ci"
                | "add"
                | "remove"
                | "uninstall"
                | "update"
                | "up"
                | "upgrade"
                | "build"
                | "test"
                | "publish"
        ) || (sub == "run"
            && matches!(args.get(1).map(String::as_str), Some("build" | "test"))))
        || matches!(
            command,
            "dnf"
                | "apt"
                | "apt-get"
                | "pacman"
                | "yay"
                | "paru"
                | "flatpak"
                | "snap"
                | "zypper"
                | "rpm"
        ) && matches!(
            sub,
            "install"
                | "update"
                | "upgrade"
                | "remove"
                | "reinstall"
                | "sync"
                | "dist-upgrade"
                | "distro-sync"
                | "autoremove"
        )
        || matches!(command, "pip" | "pip3" | "uv")
            && matches!(sub, "install" | "sync" | "upgrade" | "uninstall")
        || command == "cargo"
            && matches!(
                sub,
                "build"
                    | "check"
                    | "test"
                    | "clippy"
                    | "doc"
                    | "install"
                    | "update"
                    | "fetch"
                    | "run"
                    | "publish"
            )
        || command == "rustc"
        || command == "make"
        || command == "cmake"
        || command == "ninja"
        || command == "gradle"
        || command == "mvn"
        || command == "go"
            && (matches!(sub, "build" | "test" | "get")
                || (sub == "mod" && args.get(1).is_some_and(|arg| arg == "download")))
        || matches!(command, "docker" | "podman")
            && (matches!(sub, "build" | "pull" | "push")
                || (sub == "compose"
                    && args
                        .get(1)
                        .is_some_and(|arg| matches!(arg.as_str(), "up" | "build" | "pull"))))
        || command == "git"
            && matches!(
                sub,
                "clone" | "pull" | "fetch" | "push" | "submodule" | "gc" | "repack"
            )
        || matches!(
            command,
            "tar" | "unzip" | "zip" | "7z" | "rsync" | "scp" | "curl" | "wget"
        )
}

pub fn redact_command_args(raw: &str) -> (String, bool) {
    let bounded = raw.chars().take(8192).collect::<String>();
    let mut out = Vec::new();
    let mut redact_next = 0usize;
    let mut changed = false;
    for token in command_tokens(&bounded).into_iter().take(256) {
        if redact_next > 0 {
            out.push("[REDACTED]".to_string());
            redact_next -= 1;
            changed = true;
            continue;
        }
        let lower = token.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "--token"
                | "--password"
                | "--passwd"
                | "--pass"
                | "--secret"
                | "--api-key"
                | "--apikey"
                | "--auth"
                | "--bearer"
        ) || lower == "-p"
        {
            out.push(token.to_string());
            redact_next = 1;
            continue;
        }
        if let Some(eq) = token.find('=') {
            let key = token[..eq].to_ascii_lowercase();
            if matches!(
                key.as_str(),
                "--token"
                    | "--password"
                    | "--passwd"
                    | "--pass"
                    | "--secret"
                    | "--api-key"
                    | "--apikey"
                    | "--auth"
                    | "--bearer"
                    | "-p"
            ) {
                out.push(format!("{}=[REDACTED]", &token[..eq]));
                changed = true;
                continue;
            }
        }
        if token.contains("://") && token.contains('@') {
            if let Some(scheme_end) = token.find("://") {
                if let Some(at) = token[scheme_end + 3..].find('@') {
                    out.push(format!(
                        "{}://[REDACTED]{}",
                        &token[..scheme_end],
                        &token[scheme_end + 3 + at..]
                    ));
                    changed = true;
                    continue;
                }
            }
        }
        let sensitive_assignment = lower.split('=').next().is_some_and(|key| {
            key.ends_with("_token")
                || key.contains("password")
                || key.contains("api_key")
                || key.ends_with("_secret")
        });
        if sensitive_assignment {
            if let Some(eq) = token.find('=') {
                out.push(format!("{}=[REDACTED]", &token[..eq]));
                changed = true;
                continue;
            }
        }
        if lower == "authorization:" || lower == "authorization" {
            out.push(token.to_string());
            redact_next = 2;
            continue;
        }
        if let Some(colon) = token.find(':') {
            if token[..colon].eq_ignore_ascii_case("authorization") {
                out.push(format!("{}:[REDACTED]", &token[..colon]));
                changed = true;
                continue;
            }
        }
        out.push(token.to_string());
    }
    while redact_next > 0 {
        out.push("[REDACTED]".to_string());
        redact_next -= 1;
        changed = true;
    }
    (out.join(" "), changed)
}

impl ActivityState {
    pub fn handle(&self) -> ActivityHandle {
        ActivityHandle(self.core.clone())
    }
    pub fn start(&self, app: AppHandle) {
        if let Ok(mut worker) = self.worker.lock() {
            if worker.is_some() {
                return;
            }
            self.stop.store(false, Ordering::SeqCst);
            let core = self.core.clone();
            let stop = self.stop.clone();
            *worker = Some(thread::spawn(move || run_worker(app, core, stop)));
        }
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Ok(mut worker) = self.worker.lock() {
            if let Some(handle) = worker.take() {
                let _ = handle.join();
            }
        }
    }

    pub fn register_pty(&self, terminal_id: String, pid: u32) {
        if let Ok(mut roots) = self.core.roots.lock() {
            roots.insert(terminal_id, pid);
        }
    }

    pub fn unregister_pty(&self, terminal_id: &str) {
        if let Ok(mut roots) = self.core.roots.lock() {
            roots.remove(terminal_id);
        }
    }

    pub fn clear_ptys(&self) {
        if let Ok(mut roots) = self.core.roots.lock() {
            roots.clear();
        }
    }

    pub fn set_workspace(&self, path: Option<PathBuf>) -> Result<(), CommandError> {
        let canonical = match path {
            Some(path) => Some(path.canonicalize().map_err(|_| {
                CommandError::new(
                    "ACTIVITY_WORKSPACE",
                    "Folder workspace tidak dapat diverifikasi.",
                )
            })?),
            None => None,
        };
        if let Ok(mut workspace) = self.core.workspace.lock() {
            *workspace = canonical;
        }
        Ok(())
    }

    pub fn snapshot(&self, path: Option<String>) -> Result<Vec<TerminalActivity>, CommandError> {
        if let Some(path) = path {
            self.set_workspace(Some(PathBuf::from(path)))?;
        }
        let workspace = self
            .core
            .workspace
            .lock()
            .map_err(|_| CommandError::new("ACTIVITY_STATE", "Status aktivitas tidak tersedia."))?
            .clone();
        let tasks =
            self.core.tasks.lock().map_err(|_| {
                CommandError::new("ACTIVITY_STATE", "Status aktivitas tidak tersedia.")
            })?;
        let now = now_ms();
        Ok(tasks
            .values()
            .filter(|task| {
                workspace.as_ref().is_some_and(|root| {
                    canonical_workspace_match(Path::new(&task.effective_cwd), root)
                }) && (task.status == "running"
                    || now.saturating_sub(task.ended_at_ms.unwrap_or(0)) < 3000)
            })
            .cloned()
            .collect())
    }

    pub fn turn_snapshot(&self, path: Option<String>) -> Result<Vec<AgentTurn>, CommandError> {
        if let Some(path) = path {
            self.set_workspace(Some(PathBuf::from(path)))?;
        }
        let workspace = self
            .core
            .workspace
            .lock()
            .map_err(|_| CommandError::new("ACTIVITY_STATE", "Status aktivitas tidak tersedia."))?
            .clone();
        let turns =
            self.core.turns.lock().map_err(|_| {
                CommandError::new("ACTIVITY_STATE", "Status aktivitas tidak tersedia.")
            })?;
        let now = now_ms();
        Ok(turns
            .values()
            .filter(|turn| {
                workspace
                    .as_ref()
                    .is_some_and(|root| Path::new(&turn.effective_cwd).starts_with(root))
                    && (turn.status == "working"
                        || now.saturating_sub(turn.ended_at_ms.unwrap_or(0)) < 3000)
            })
            .cloned()
            .collect())
    }
}

impl ActivityHandle {
    pub(crate) fn observe_pty_output(
        &self,
        app: &AppHandle,
        session_id: &str,
        parser: &mut Osc133Parser,
        chunk: &[u8],
    ) {
        for marker in parser.push(chunk) {
            if !matches!(
                marker,
                Osc133Marker::PromptStart | Osc133Marker::CommandEnd(_)
            ) {
                continue;
            }
            let mut update = None;
            if let Ok(mut tasks) = self.0.tasks.lock() {
                if let Some(task) = tasks
                    .values_mut()
                    .filter(|task| {
                        task.source == ActivitySource::InternalPty && task.session_id == session_id
                    })
                    .max_by_key(|task| task.started_at_ms)
                {
                    match marker {
                        Osc133Marker::CommandEnd(code) => {
                            task.exit_code = code;
                            task.status = if code.is_some_and(|code| code != 0) {
                                "error".into()
                            } else {
                                "done".into()
                            };
                            task.ended_at_ms = Some(now_ms());
                            task.pending_retry = task.status == "error";
                            task.retryable = false;
                        }
                        Osc133Marker::PromptStart => {
                            task.retryable = task.pending_retry
                                && task
                                    .raw_command
                                    .as_deref()
                                    .is_some_and(is_safe_retry_command)
                                && !task.had_redaction;
                            task.pending_retry = false;
                        }
                        _ => {}
                    }
                    update = Some(task.clone());
                }
            }
            if let Some(task) = update {
                let _ = app.emit("terminal-activity-updated", task);
            }
        }
    }

    pub fn retry(
        &self,
        app: &AppHandle,
        state: &crate::workspace::AppState,
        task_id: &str,
    ) -> Result<(), CommandError> {
        let active_workspace = self
            .0
            .workspace
            .lock()
            .map_err(|_| CommandError::new("ACTIVITY_STATE", "Status aktivitas tidak tersedia."))?
            .clone();
        let (session_id, command) = {
            let tasks = self.0.tasks.lock().map_err(|_| {
                CommandError::new("ACTIVITY_STATE", "Status aktivitas tidak tersedia.")
            })?;
            let task = tasks.get(task_id).ok_or_else(|| {
                CommandError::new("ACTIVITY_NOT_FOUND", "Aktivitas tidak ditemukan.")
            })?;
            if !active_workspace
                .as_ref()
                .is_some_and(|root| canonical_workspace_match(Path::new(&task.effective_cwd), root))
            {
                return Err(CommandError::new(
                    "ACTIVITY_WORKSPACE",
                    "Aktivitas bukan dari workspace aktif.",
                ));
            }
            if task.source != ActivitySource::InternalPty
                || task.status != "error"
                || !task.retryable
                || task.had_redaction
            {
                return Err(CommandError::new(
                    "ACTIVITY_NOT_RETRYABLE",
                    "Perintah ini tidak dapat diulang dengan aman dari StudioHook.",
                ));
            }
            let command = task.raw_command.clone().ok_or_else(|| {
                CommandError::new(
                    "ACTIVITY_NOT_RETRYABLE",
                    "Perintah ini tidak dapat diulang dengan aman dari StudioHook.",
                )
            })?;
            (task.session_id.clone(), command)
        };
        if !is_safe_retry_command(&command) {
            return Err(CommandError::new(
                "ACTIVITY_NOT_RETRYABLE",
                "Perintah ini tidak dapat diulang dengan aman dari StudioHook.",
            ));
        }
        crate::pty::write_activity_retry(state, &session_id, &command)?;
        let mut updated = None;
        if let Ok(mut tasks) = self.0.tasks.lock() {
            if let Some(task) = tasks.get_mut(task_id) {
                task.status = "running".into();
                task.started_at_ms = now_ms();
                task.ended_at_ms = None;
                task.exit_code = None;
                task.retryable = false;
                task.pending_retry = false;
                updated = Some(task.clone());
            }
        }
        if let Some(task) = updated {
            let _ = app.emit("terminal-activity-updated", task);
        }
        Ok(())
    }
}

fn is_safe_retry_command(command: &str) -> bool {
    let lower = command.to_ascii_lowercase();
    !redact_command_args(command).1
        && ![
            "rm -rf",
            "dd ",
            "mkfs",
            "shred",
            "git push --force",
            "git reset --hard",
            ":(){",
        ]
        .iter()
        .any(|danger| lower.contains(danger))
        && command
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || " ._/@:=+-".contains(character))
}

fn valid_hook_message(message: &HookMessage) -> bool {
    message.version == 1
        && matches!(message.agent.as_str(), "codex" | "claude" | "gemini")
        && matches!(message.event.as_str(), "start" | "finish" | "error")
        && message.session_id.len() <= 256
        && message.tool_use_id.len() <= 256
        && message.cwd.len() <= 4096
        && message.command.len() <= 8192
        && [
            message.session_id.as_str(),
            message.tool_use_id.as_str(),
            message.cwd.as_str(),
        ]
        .iter()
        .all(|value| !value.chars().any(char::is_control))
        && !message.command.chars().any(char::is_control)
}

fn valid_turn_hook(message: &TurnHookMessage) -> bool {
    message.version == 1
        && message.kind == "turn"
        && matches!(message.agent.as_str(), "codex" | "claude" | "gemini")
        && matches!(
            message.event.as_str(),
            "turn_start" | "turn_done" | "turn_error" | "session_end"
        )
        && !message.session_id.is_empty()
        && message.session_id.len() <= 256
        && message
            .turn_id
            .as_ref()
            .is_none_or(|turn| !turn.is_empty() && turn.len() <= 256)
        && message.cwd.len() <= 4096
        && !message.cwd.chars().any(char::is_control)
        && !message.session_id.chars().any(char::is_control)
        && message
            .turn_id
            .as_ref()
            .is_none_or(|turn| !turn.chars().any(char::is_control))
        && message
            .duration_ms
            .is_none_or(|duration| duration <= 10 * 60 * 1000)
}

fn parse_hook_payload(bytes: &[u8]) -> Option<HookPayload> {
    if bytes.len() > 16_384 {
        return None;
    }
    serde_json::from_slice::<HookPayload>(bytes).ok()
}

fn turn_key(agent: &str, session_id: &str, cwd: &str, turn_id: Option<&str>) -> String {
    format!(
        "{agent}:{session_id}:{cwd}:{}",
        turn_id.unwrap_or("session")
    )
}

fn transition_turn(
    turns: &mut HashMap<String, AgentTurn>,
    message: &TurnHookMessage,
    cwd: &str,
    now: u64,
) -> Vec<AgentTurn> {
    let key = turn_key(
        &message.agent,
        &message.session_id,
        cwd,
        message.turn_id.as_deref(),
    );
    let mut updates = Vec::new();
    match message.event.as_str() {
        "turn_start" => {
            let turn = turns.entry(key.clone()).or_insert_with(|| AgentTurn {
                turn_key: key.clone(),
                agent: message.agent.clone(),
                session_id: message.session_id.clone(),
                turn_id: message.turn_id.clone(),
                status: "working".into(),
                source: "agent_hook".into(),
                effective_cwd: cwd.to_string(),
                started_at_ms: now,
                ended_at_ms: None,
                duration_ms: None,
                last_seen_at_ms: now,
            });
            if turn.status != "working" {
                turn.status = "working".into();
                turn.started_at_ms = now;
                turn.ended_at_ms = None;
                turn.duration_ms = None;
            }
            turn.last_seen_at_ms = now;
            updates.push(turn.clone());
        }
        "turn_done" | "turn_error" => {
            let selected = turns
                .iter_mut()
                .filter(|(_, turn)| {
                    turn.agent == message.agent
                        && turn.session_id == message.session_id
                        && turn.effective_cwd == cwd
                        && turn.status == "working"
                        && message.turn_id.as_ref().is_none_or(|id| {
                            turn.turn_id
                                .as_ref()
                                .is_none_or(|active_id| active_id == id)
                        })
                })
                .max_by_key(|(_, turn)| turn.started_at_ms);
            if let Some((_, turn)) = selected {
                turn.status = if message.event == "turn_error" {
                    "error"
                } else {
                    "done"
                }
                .into();
                turn.ended_at_ms = Some(now);
                turn.duration_ms = message.duration_ms;
                turn.last_seen_at_ms = now;
                updates.push(turn.clone());
            }
        }
        "session_end" => {
            for turn in turns.values_mut().filter(|turn| {
                turn.agent == message.agent
                    && turn.session_id == message.session_id
                    && turn.status == "working"
            }) {
                turn.status = "done".into();
                turn.ended_at_ms = Some(now);
                turn.duration_ms = Some(now.saturating_sub(turn.started_at_ms));
                turn.last_seen_at_ms = now;
                updates.push(turn.clone());
            }
        }
        _ => {}
    }
    turns.retain(|_, turn| {
        turn.status == "working" || now.saturating_sub(turn.ended_at_ms.unwrap_or(0)) < 3000
    });
    updates
}

fn apply_turn_hook(app: &AppHandle, core: &Arc<Core>, message: TurnHookMessage, cwd: PathBuf) {
    if !valid_turn_hook(&message) {
        return;
    }
    let workspace = core.workspace.lock().ok().and_then(|root| root.clone());
    let Some(workspace) = workspace else { return };
    if !cwd.starts_with(&workspace) {
        return;
    }
    let cwd = cwd.to_string_lossy().to_string();
    let now = now_ms();
    let updates = core
        .turns
        .lock()
        .map(|mut turns| transition_turn(&mut turns, &message, &cwd, now))
        .unwrap_or_default();
    for turn in updates {
        let _ = app.emit("agent-turn-updated", turn);
    }
}

fn heartbeat_agent_turn(app: &AppHandle, core: &Arc<Core>, message: &HookMessage, cwd: &Path) {
    let workspace = core.workspace.lock().ok().and_then(|root| root.clone());
    let Some(workspace) = workspace else { return };
    if !cwd.starts_with(&workspace) {
        return;
    }
    let cwd = cwd.to_string_lossy().to_string();
    let now = now_ms();
    let update = core
        .turns
        .lock()
        .ok()
        .map(|mut turns| heartbeat_transition(&mut turns, message, &cwd, now));
    if let Some(turn) = update {
        let _ = app.emit("agent-turn-updated", turn);
    }
}

fn heartbeat_transition(
    turns: &mut HashMap<String, AgentTurn>,
    message: &HookMessage,
    cwd: &str,
    now: u64,
) -> AgentTurn {
    let existing = turns
        .iter_mut()
        .filter(|(_, turn)| {
            turn.agent == message.agent
                && turn.session_id == message.session_id
                && turn.effective_cwd == cwd
                && turn.status == "working"
                && turn.source == "agent_hook"
        })
        .max_by_key(|(_, turn)| turn.started_at_ms);
    if let Some((_, turn)) = existing {
        turn.last_seen_at_ms = now;
        return turn.clone();
    }
    let key = turn_key(&message.agent, &message.session_id, cwd, None);
    let turn = turns.entry(key.clone()).or_insert_with(|| AgentTurn {
        turn_key: key,
        agent: message.agent.clone(),
        session_id: message.session_id.clone(),
        turn_id: None,
        status: "working".into(),
        source: "agent_hook".into(),
        effective_cwd: cwd.to_string(),
        started_at_ms: now,
        ended_at_ms: None,
        duration_ms: None,
        last_seen_at_ms: now,
    });
    turn.last_seen_at_ms = now;
    turn.clone()
}

fn duplicates_agent_hook(
    tasks: &HashMap<String, TerminalActivity>,
    candidate: &TerminalActivity,
    now: u64,
) -> bool {
    tasks.values().any(|existing| {
        existing.source == ActivitySource::AgentHook
            && (existing.status == "running"
                || now.saturating_sub(existing.ended_at_ms.unwrap_or(0)) <= 5000)
            && existing.name == candidate.name
            && existing.effective_cwd == candidate.effective_cwd
    })
}

struct ActivitySeed<'a> {
    id: String,
    session_id: String,
    source: ActivitySource,
    agent_name: Option<String>,
    raw: &'a str,
    cwd: &'a Path,
    started: u64,
    delayed: bool,
}

fn make_activity(seed: ActivitySeed<'_>) -> Option<TerminalActivity> {
    let ActivitySeed {
        id,
        session_id,
        source,
        agent_name,
        raw,
        cwd,
        started,
        delayed,
    } = seed;
    let tokens = command_tokens(raw);
    let (name, args) = base_command(&tokens)?;
    if is_ignored(&name, &args) {
        return None;
    }
    let fast = is_fast_layer(&name, &args);
    let (redacted, had_redaction) = redact_command_args(raw);
    let argument = display_argument(&name, &redacted);
    let flag_args = tokens.clone();
    let effective = effective_cwd(cwd, &flag_args).to_string_lossy().to_string();
    let keep_raw = source == ActivitySource::InternalPty && !had_redaction;
    Some(TerminalActivity {
        task_id: id,
        session_id,
        source,
        agent_name,
        icon: "terminal".into(),
        name,
        argument,
        status: "running".into(),
        started_at_ms: started,
        ended_at_ms: None,
        exit_code: None,
        effective_cwd: effective,
        retryable: false,
        raw_command: if keep_raw {
            Some(raw.to_string())
        } else {
            None
        },
        had_redaction,
        pending_retry: false,
        delayed_until_ms: if fast || !delayed {
            None
        } else {
            Some(started.saturating_add(EXTERNAL_ACTIVITY_DEBOUNCE_MS))
        },
    })
}

fn display_argument(name: &str, redacted_raw: &str) -> String {
    let mut tokens = command_tokens(redacted_raw);
    let command_name = Path::new(name)
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| name.to_string());
    while tokens
        .first()
        .is_some_and(|first| first == name || first == &command_name)
    {
        tokens.remove(0);
    }
    tokens.join(" ")
}

fn run_worker(app: AppHandle, core: Arc<Core>, stop: Arc<AtomicBool>) {
    #[cfg(unix)]
    let socket = bind_hook_socket();
    let mut seen = HashSet::<String>::new();
    let mut pending = HashMap::<String, u64>::new();
    while !stop.load(Ordering::SeqCst) {
        #[cfg(unix)]
        if let Some(listener) = socket.as_ref() {
            for _ in 0..8 {
                match listener.accept() {
                    Ok((stream, _)) => handle_hook_stream(stream, &app, &core),
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => break,
                    Err(_) => break,
                }
            }
        }
        #[cfg(target_os = "linux")]
        scan_processes(&app, &core, &mut seen, &mut pending);
        expire_stale_hooks(&app, &core);
        expire_stale_turns(&app, &core);
        let active = core
            .workspace
            .lock()
            .map(|workspace| workspace.is_some())
            .unwrap_or(false);
        thread::sleep(Duration::from_millis(if active { 550 } else { 1500 }));
    }
    #[cfg(unix)]
    if let Some(path) = hook_socket_path() {
        let _ = std::fs::remove_file(path);
    }
}

fn expire_stale_hooks(app: &AppHandle, core: &Arc<Core>) {
    let now = now_ms();
    if let Ok(mut tasks) = core.tasks.lock() {
        for task in tasks.values_mut() {
            if task.source == ActivitySource::AgentHook
                && task.status == "running"
                && now.saturating_sub(task.started_at_ms) > 10 * 60 * 1000
            {
                task.status = "error".into();
                task.ended_at_ms = Some(now);
                task.retryable = false;
                let _ = app.emit("terminal-activity-updated", task.clone());
            }
        }
    }
}

fn expire_stale_turns(app: &AppHandle, core: &Arc<Core>) {
    let now = now_ms();
    let updates = core
        .turns
        .lock()
        .map(|mut turns| expire_turn_map(&mut turns, now))
        .unwrap_or_default();
    for turn in updates {
        let _ = app.emit("agent-turn-updated", turn);
    }
}

fn expire_turn_map(turns: &mut HashMap<String, AgentTurn>, now: u64) -> Vec<AgentTurn> {
    // Some agent integrations do not deliver a turn-done hook consistently.
    // End the visual turn shortly after its last hook/command heartbeat so the
    // title bar cannot remain stuck on "Bekerja" for two minutes.
    const IDLE_TIMEOUT_MS: u64 = 20_000;
    const MAX_TURN_MS: u64 = 10 * 60 * 1000;
    let mut updates = Vec::new();
    for turn in turns.values_mut() {
        if turn.status == "working"
            && (now.saturating_sub(turn.last_seen_at_ms) >= IDLE_TIMEOUT_MS
                || now.saturating_sub(turn.started_at_ms) >= MAX_TURN_MS)
        {
            turn.status = "done".into();
            turn.ended_at_ms = Some(now);
            turn.duration_ms = Some(now.saturating_sub(turn.started_at_ms));
            updates.push(turn.clone());
        }
    }
    turns.retain(|_, turn| {
        turn.status == "working" || now.saturating_sub(turn.ended_at_ms.unwrap_or(0)) < 3000
    });
    updates
}

#[cfg(unix)]
fn hook_socket_path() -> Option<PathBuf> {
    std::env::var_os("XDG_RUNTIME_DIR")
        .map(PathBuf::from)
        .map(|p| p.join("studiohook").join("agent-hooks.sock"))
}

#[cfg(unix)]
fn bind_hook_socket() -> Option<std::os::unix::net::UnixListener> {
    use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
    let runtime = PathBuf::from(std::env::var_os("XDG_RUNTIME_DIR")?);
    let metadata = runtime.metadata().ok()?;
    if metadata.uid() != unsafe_uid() {
        return None;
    }
    let dir = runtime.join("studiohook");
    std::fs::create_dir_all(&dir).ok()?;
    if dir.metadata().ok()?.uid() != unsafe_uid() {
        return None;
    }
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).ok()?;
    let path = dir.join("agent-hooks.sock");
    if path.exists() {
        let meta = std::fs::symlink_metadata(&path).ok()?;
        if !meta.file_type().is_socket() || meta.uid() != unsafe_uid() {
            return None;
        }
        if std::os::unix::net::UnixStream::connect(&path).is_ok() {
            return None;
        }
        std::fs::remove_file(&path).ok()?;
    }
    let listener = std::os::unix::net::UnixListener::bind(&path).ok()?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).ok()?;
    listener.set_nonblocking(true).ok()?;
    Some(listener)
}

#[cfg(unix)]
fn unsafe_uid() -> u32 {
    // Safe std-only UID lookup from the current process status.
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| {
            s.lines()
                .find(|l| l.starts_with("Uid:"))
                .and_then(|l| l.split_whitespace().nth(1)?.parse().ok())
        })
        .unwrap_or(u32::MAX)
}

#[cfg(unix)]
fn handle_hook_stream(
    mut stream: std::os::unix::net::UnixStream,
    app: &AppHandle,
    core: &Arc<Core>,
) {
    use std::io::Read;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(250)));
    let mut bytes = Vec::new();
    let mut buffer = [0u8; 1024];
    while bytes.len() <= 16_384 {
        match stream.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(n) => bytes.extend_from_slice(&buffer[..n]),
        }
    }
    if bytes.len() > 16_384 {
        return;
    }
    let Some(payload) = parse_hook_payload(&bytes) else {
        return;
    };
    let message = match payload {
        HookPayload::Turn(message) => {
            if !valid_turn_hook(&message) {
                return;
            }
            let Ok(cwd) = PathBuf::from(&message.cwd).canonicalize() else {
                return;
            };
            apply_turn_hook(app, core, message, cwd);
            return;
        }
        HookPayload::Command(message) => message,
    };
    if !valid_hook_message(&message) {
        return;
    }
    let Ok(cwd) = PathBuf::from(&message.cwd).canonicalize() else {
        return;
    };
    heartbeat_agent_turn(app, core, &message, &cwd);
    let id = format!(
        "hook:{}:{}:{}",
        message.agent, message.session_id, message.tool_use_id
    );
    if message.event == "start" {
        if let Some(task) = make_activity(ActivitySeed {
            id,
            session_id: message.session_id,
            source: ActivitySource::AgentHook,
            agent_name: Some(message.agent),
            raw: &message.command,
            cwd: &cwd,
            started: now_ms(),
            delayed: false,
        }) {
            let workspace = core.workspace.lock().ok().and_then(|w| w.clone());
            if workspace.is_some_and(|root| {
                canonical_workspace_match(Path::new(&task.effective_cwd), &root)
            }) {
                if let Ok(mut tasks) = core.tasks.lock() {
                    tasks.insert(task.task_id.clone(), task.clone());
                    trim_history(&mut tasks);
                }
                let _ = app.emit("terminal-activity-updated", task);
            }
        }
    } else if let Ok(mut tasks) = core.tasks.lock() {
        if let Some(task) = tasks.get_mut(&id) {
            task.status = if message.event == "error" || message.exit_code.is_some_and(|c| c != 0) {
                "error".into()
            } else {
                "done".into()
            };
            task.exit_code = message.exit_code;
            task.ended_at_ms = Some(now_ms());
            task.retryable = false;
            let task = task.clone();
            let _ = app.emit("terminal-activity-updated", task);
        }
    }
    let _ = message.duration_ms;
    let _ = message.had_redaction;
}

#[cfg(target_os = "linux")]
fn scan_processes(
    app: &AppHandle,
    core: &Arc<Core>,
    seen: &mut HashSet<String>,
    pending: &mut HashMap<String, u64>,
) {
    use std::os::unix::fs::MetadataExt;
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return;
    };
    let uid = unsafe_uid();
    let workspace = core.workspace.lock().ok().and_then(|w| w.clone());
    let roots = core.roots.lock().map(|r| r.clone()).unwrap_or_default();
    let mut processes = HashMap::<u32, (u32, PathBuf, Vec<String>)>::new();
    let mut parents = HashMap::<u32, u32>::new();
    for entry in entries.flatten() {
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|s| s.parse::<u32>().ok())
        else {
            continue;
        };
        let base = entry.path();
        // Keep parent links even when cwd/cmdline cannot be read. This allows
        // descendants of StudioHook to be excluded without requiring every
        // intermediate /proc entry to be fully readable.
        let parent = std::fs::read_to_string(base.join("stat"))
            .ok()
            .and_then(|stat| {
                stat.rsplit_once(')')
                    .and_then(|(_, rest)| rest.split_whitespace().nth(1))
                    .and_then(|value| value.parse::<u32>().ok())
            })
            .unwrap_or(0);
        parents.insert(pid, parent);
        let Ok(meta) = base.metadata() else {
            continue;
        };
        if meta.uid() != uid {
            continue;
        }
        let Ok(cwd) = std::fs::read_link(base.join("cwd")) else {
            continue;
        };
        let Ok(command_file) = std::fs::File::open(base.join("cmdline")) else {
            continue;
        };
        let mut raw = Vec::new();
        if command_file.take(16_385).read_to_end(&mut raw).is_err() || raw.len() > 16_384 {
            continue;
        }
        let cmdline = String::from_utf8_lossy(&raw)
            .split('\0')
            .filter(|s| !s.is_empty())
            .take(128)
            .map(str::to_string)
            .collect::<Vec<_>>();
        if cmdline.is_empty() {
            continue;
        }
        processes.insert(pid, (parent, cwd, cmdline));
    }
    let excluded = external_proc_exclusions(std::process::id(), &processes, &parents);
    update_agent_child_turns(
        app,
        core,
        &processes,
        &parents,
        workspace.as_deref(),
        &excluded,
    );
    if let Ok(mut registered_roots) = core.roots.lock() {
        registered_roots.retain(|_, pid| processes.contains_key(pid));
    }
    let pids = processes.keys().copied().collect::<Vec<_>>();
    let mut live = HashSet::new();
    for pid in pids {
        if excluded.contains(&pid) {
            continue;
        }
        let Some((_, cwd, argv)) = processes.get(&pid) else {
            continue;
        };
        let (command, args) = base_command(argv).unwrap_or_default();
        if command.is_empty() || is_ignored(&command, &args) {
            continue;
        }
        let terminal = roots
            .iter()
            .find_map(|(id, root)| is_descendant(pid, *root, &parents).then_some(id.clone()));
        let source = if terminal.is_some() {
            ActivitySource::InternalPty
        } else {
            if !has_shell_parent(pid, &processes, &parents) {
                continue;
            }
            ActivitySource::ExternalProc
        };
        let Some(root) = workspace.as_ref() else {
            continue;
        };
        if !canonical_workspace_match(cwd, root) {
            continue;
        }
        let id = format!(
            "{}:{}",
            if source == ActivitySource::InternalPty {
                "pty"
            } else {
                "proc"
            },
            pid
        );
        live.insert(id.clone());
        if seen.contains(&id) {
            continue;
        }
        let raw = argv.join(" ");
        if raw.len() > 8192 {
            continue;
        }
        let started_at = *pending.entry(id.clone()).or_insert_with(now_ms);
        let Some(mut task) = make_activity(ActivitySeed {
            id: id.clone(),
            session_id: terminal.unwrap_or_else(|| "external".into()),
            source,
            agent_name: None,
            raw: &raw,
            cwd,
            started: started_at,
            delayed: true,
        }) else {
            continue;
        };
        if argv
            .iter()
            .any(|argument| argument.chars().any(char::is_whitespace))
        {
            task.raw_command = None;
        }
        let duplicate_hook = core
            .tasks
            .lock()
            .map(|tasks| duplicates_agent_hook(&tasks, &task, now_ms()))
            .unwrap_or(false);
        if duplicate_hook {
            seen.insert(id);
            continue;
        }
        if task.source == ActivitySource::ExternalProc && external_proc_limit_reached(core) {
            continue;
        }
        if let Some(deadline) = task.delayed_until_ms {
            if now_ms() >= deadline {
                seen.insert(id.clone());
                pending.remove(&id);
                publish_task(app, core, task);
            }
        } else {
            seen.insert(id.clone());
            pending.remove(&id);
            publish_task(app, core, task);
        }
    }
    let now = now_ms();
    if let Ok(mut tasks) = core.tasks.lock() {
        for (id, task) in tasks.iter_mut() {
            if (id.starts_with("proc:") || id.starts_with("pty:"))
                && seen.contains(id)
                && !live.contains(id)
                && task.status == "running"
            {
                task.status = "done".into();
                task.ended_at_ms = Some(now);
                task.retryable = false;
                let _ = app.emit("terminal-activity-updated", task.clone());
            }
        }
    }
    seen.retain(|id| {
        live.contains(id)
            || core
                .tasks
                .lock()
                .ok()
                .and_then(|tasks| tasks.get(id).map(|task| task.status == "running"))
                .unwrap_or(false)
    });
    pending.retain(|id, _| live.contains(id));
}

#[cfg(target_os = "linux")]
fn agent_name_for_argv(argv: &[String]) -> Option<&'static str> {
    let (command, args) = base_command(argv)?;
    match command.as_str() {
        "codex" => Some("codex"),
        "claude" => Some("claude"),
        "gemini" => Some("gemini"),
        "aider" => Some("aider"),
        "node" | "nodejs" | "bun" | "deno" => {
            let scripts = runtime_script_basenames(&args);
            if scripts.iter().any(|name| name == "codex") {
                Some("codex")
            } else if scripts.iter().any(|name| name == "claude") {
                Some("claude")
            } else if scripts.iter().any(|name| name == "gemini") {
                Some("gemini")
            } else {
                None
            }
        }
        _ => None,
    }
}

#[cfg(target_os = "linux")]
fn find_agent_parent(
    pid: u32,
    processes: &HashMap<u32, (u32, PathBuf, Vec<String>)>,
    parents: &HashMap<u32, u32>,
) -> Option<(u32, &'static str)> {
    let mut ancestor = parents.get(&pid).copied().unwrap_or(0);
    for _ in 0..32 {
        if ancestor == 0 || ancestor == pid {
            return None;
        }
        let (_, _, argv) = processes.get(&ancestor)?;
        if let Some(agent) = agent_name_for_argv(argv) {
            return Some((ancestor, agent));
        }
        ancestor = parents.get(&ancestor).copied().unwrap_or(0);
    }
    None
}

#[cfg(target_os = "linux")]
fn update_agent_child_turns(
    app: &AppHandle,
    core: &Arc<Core>,
    processes: &HashMap<u32, (u32, PathBuf, Vec<String>)>,
    parents: &HashMap<u32, u32>,
    workspace: Option<&Path>,
    excluded: &HashSet<u32>,
) {
    let Some(workspace) = workspace else { return };
    let mut live = HashMap::<String, (String, String, String)>::new();
    for (pid, (_, cwd, _)) in processes {
        if excluded.contains(pid) {
            continue;
        }
        if !canonical_workspace_match(cwd, workspace) {
            continue;
        }
        let Some((agent_pid, agent)) = find_agent_parent(*pid, processes, parents) else {
            continue;
        };
        let cwd = cwd
            .canonicalize()
            .unwrap_or_else(|_| cwd.clone())
            .to_string_lossy()
            .to_string();
        let key = format!("agent-child:{agent}:{agent_pid}:{cwd}");
        live.insert(key, (agent.to_string(), format!("proc-{agent_pid}"), cwd));
    }

    let now = now_ms();
    let mut updates = Vec::new();
    if let Ok(mut turns) = core.turns.lock() {
        for (key, (agent, session_id, cwd)) in &live {
            let hook_active = turns.values().any(|turn| {
                turn.source == "agent_hook"
                    && turn.status == "working"
                    && turn.agent == *agent
                    && turn.effective_cwd == *cwd
            });
            if hook_active {
                if let Some(turn) = turns.get_mut(key).filter(|turn| turn.status == "working") {
                    turn.status = "done".into();
                    turn.ended_at_ms = Some(now);
                    turn.duration_ms = Some(now.saturating_sub(turn.started_at_ms));
                    updates.push(turn.clone());
                }
                continue;
            }
            let turn = turns.entry(key.clone()).or_insert_with(|| AgentTurn {
                turn_key: key.clone(),
                agent: agent.clone(),
                session_id: session_id.clone(),
                turn_id: None,
                status: "working".into(),
                source: "agent_child_proc".into(),
                effective_cwd: cwd.clone(),
                started_at_ms: now,
                ended_at_ms: None,
                duration_ms: None,
                last_seen_at_ms: now,
            });
            if turn.status != "working" {
                turn.status = "working".into();
                turn.started_at_ms = now;
                turn.ended_at_ms = None;
            }
            turn.last_seen_at_ms = now;
            updates.push(turn.clone());
        }
        for (key, turn) in turns.iter_mut() {
            if turn.source == "agent_child_proc"
                && turn.status == "working"
                && !live.contains_key(key)
            {
                turn.status = "done".into();
                turn.ended_at_ms = Some(now);
                turn.duration_ms = Some(now.saturating_sub(turn.started_at_ms));
                updates.push(turn.clone());
            }
        }
        turns.retain(|_, turn| {
            turn.status == "working" || now.saturating_sub(turn.ended_at_ms.unwrap_or(0)) < 3000
        });
    }
    for turn in updates {
        let _ = app.emit("agent-turn-updated", turn);
    }
}

#[cfg(target_os = "linux")]
fn is_descendant(mut pid: u32, root: u32, parents: &HashMap<u32, u32>) -> bool {
    for _ in 0..64 {
        if pid == root {
            return true;
        }
        let Some(parent) = parents.get(&pid) else {
            return false;
        };
        if *parent == 0 || *parent == pid {
            return false;
        }
        pid = *parent;
    }
    false
}

#[cfg(target_os = "linux")]
fn has_shell_parent(
    pid: u32,
    processes: &HashMap<u32, (u32, PathBuf, Vec<String>)>,
    parents: &HashMap<u32, u32>,
) -> bool {
    let mut current = pid;
    for _ in 0..24 {
        let Some(argv) = processes.get(&current).map(|record| &record.2) else {
            return false;
        };
        if current != pid
            && argv
                .first()
                .and_then(|s| Path::new(s).file_name())
                .is_some_and(|name| {
                    matches!(
                        name.to_string_lossy().as_ref(),
                        "bash" | "zsh" | "fish" | "sh"
                    )
                })
        {
            return true;
        }
        let Some(parent) = parents.get(&current) else {
            return false;
        };
        if *parent == 0 || *parent == current {
            return false;
        }
        current = *parent;
    }
    false
}

const MAX_EXTERNAL_PROC_RUNNING: usize = 4;

fn external_proc_limit_reached(core: &Arc<Core>) -> bool {
    core.tasks
        .lock()
        .map(|tasks| {
            tasks
                .values()
                .filter(|task| {
                    task.source == ActivitySource::ExternalProc && task.status == "running"
                })
                .count()
                >= MAX_EXTERNAL_PROC_RUNNING
        })
        .unwrap_or(true)
}

#[cfg(target_os = "linux")]
fn external_proc_exclusions(
    self_pid: u32,
    processes: &HashMap<u32, (u32, PathBuf, Vec<String>)>,
    parents: &HashMap<u32, u32>,
) -> HashSet<u32> {
    let mut excluded = processes
        .keys()
        .copied()
        .filter(|pid| is_descendant(*pid, self_pid, parents))
        .collect::<HashSet<_>>();

    // Only exclude dev/build runners found on StudioHook's own ancestor chain.
    // A user's shell or terminal is left alone unless it is itself a recognized
    // runner, avoiding a broad shell/terminal exclusion.
    let mut current = self_pid;
    for _ in 0..64 {
        let Some(parent) = parents.get(&current).copied() else {
            break;
        };
        if parent == 0 || parent == current {
            break;
        }
        if let Some((_, _, argv)) = processes.get(&parent) {
            let (command, args) = base_command(argv).unwrap_or_default();
            if is_studiohook_dev_runner(&command, &args) {
                excluded.insert(parent);
                excluded.extend(
                    processes
                        .keys()
                        .copied()
                        .filter(|pid| is_descendant(*pid, parent, parents)),
                );
            }
        }
        current = parent;
    }
    excluded
}

fn publish_task(app: &AppHandle, core: &Arc<Core>, task: TerminalActivity) {
    if let Ok(mut tasks) = core.tasks.lock() {
        tasks.insert(task.task_id.clone(), task.clone());
        trim_history(&mut tasks);
    }
    let _ = app.emit("terminal-activity-updated", task);
}

fn trim_history(tasks: &mut HashMap<String, TerminalActivity>) {
    if tasks.len() <= 256 {
        return;
    }
    let now = now_ms();
    tasks.retain(|_, task| {
        task.status == "running" || now.saturating_sub(task.ended_at_ms.unwrap_or(0)) < 30_000
    });
}

#[tauri::command]
pub fn get_active_terminal_activities(
    state: tauri::State<'_, crate::workspace::AppState>,
    active_workspace_path: Option<String>,
) -> Result<Vec<TerminalActivity>, CommandError> {
    state.activity.snapshot(active_workspace_path)
}

#[tauri::command]
pub fn retry_terminal_activity(
    app: AppHandle,
    state: tauri::State<'_, crate::workspace::AppState>,
    task_id: String,
) -> Result<(), CommandError> {
    state.activity.handle().retry(&app, &state, &task_id)
}

#[tauri::command]
pub fn get_active_agent_turns(
    state: tauri::State<'_, crate::workspace::AppState>,
    active_workspace_path: Option<String>,
) -> Result<Vec<AgentTurn>, CommandError> {
    state.activity.turn_snapshot(active_workspace_path)
}

#[cfg(test)]
mod tests {
    use super::{
        base_command, canonical_workspace_match, display_argument, duplicates_agent_hook,
        effective_cwd, expire_turn_map, external_proc_exclusions, find_agent_parent,
        heartbeat_transition, is_daemon, is_fast_layer, is_ignored, is_safe_retry_command,
        make_activity, parse_hook_payload, redact_command_args, transition_turn,
        valid_hook_message, valid_turn_hook, ActivitySeed, ActivitySource, HookMessage,
        HookPayload, Osc133Marker, Osc133Parser, TerminalActivity, TurnHookMessage,
        EXTERNAL_ACTIVITY_DEBOUNCE_MS,
    };
    use std::collections::HashMap;
    use std::path::Path;

    #[test]
    fn classifies_fast_slow_and_ignored_commands() {
        let npm = vec!["install".to_string()];
        assert!(is_fast_layer("npm", &npm));
        assert!(!is_fast_layer("mkdir", &[]));
        assert!(is_daemon("vite", &[]));
        assert!(is_ignored("codex", &[]));
        assert!(is_ignored("bash", &[]));
    }

    #[test]
    fn short_external_commands_use_the_responsive_activity_debounce() {
        let task = make_activity(ActivitySeed {
            id: "proc:1".into(),
            session_id: "external".into(),
            source: ActivitySource::ExternalProc,
            agent_name: None,
            raw: "python scripts/quick-check.py",
            cwd: Path::new("/workspace"),
            started: 1_000,
            delayed: true,
        })
        .expect("ordinary external command should be observable");
        assert_eq!(
            task.delayed_until_ms,
            Some(1_000 + EXTERNAL_ACTIVITY_DEBOUNCE_MS)
        );

        let fast_task = make_activity(ActivitySeed {
            id: "proc:2".into(),
            session_id: "external".into(),
            source: ActivitySource::ExternalProc,
            agent_name: None,
            raw: "npm run build",
            cwd: Path::new("/workspace"),
            started: 1_000,
            delayed: true,
        })
        .expect("known build command should remain immediate");
        assert_eq!(fast_task.delayed_until_ms, None);
    }

    #[test]
    fn ignores_runtime_wrapped_dev_servers_and_language_helpers_only() {
        let args = |values: &[&str]| {
            values
                .iter()
                .map(|value| (*value).to_string())
                .collect::<Vec<_>>()
        };
        assert!(is_ignored("node", &args(&["/path/node_modules/.bin/vite"])));
        assert!(is_ignored(
            "node",
            &args(&["/path/tauri/bin/tauri.js", "dev"])
        ));
        assert!(is_ignored(
            "node",
            &args(&["/path/typescript-language-server", "--stdio"])
        ));
        assert!(is_ignored("node", &args(&["/path/tsserver.js"])));
        assert!(is_ignored(
            "node",
            &args(&["/path/node_modules/tsx/dist/cli.mjs", "watch", "app.ts"])
        ));
        assert!(is_ignored(
            "node",
            &args(&["/path/node_modules/ts-node-dev/lib/bin.js"])
        ));
        assert!(!is_ignored(
            "node",
            &args(&["/path/node_modules/.bin/vite", "build"])
        ));
        assert!(!is_ignored("vite", &args(&["build"])));
        assert!(is_ignored("rust-analyzer", &[]));
        assert!(!is_ignored("node", &args(&["scripts/build-heavy.js"])));
    }

    #[test]
    fn excludes_studiohook_descendants_and_only_its_runner_ancestor_chain() {
        let process = |parent, argv: &[&str]| {
            (
                parent,
                Path::new("/workspace").to_path_buf(),
                argv.iter().map(|value| (*value).to_string()).collect(),
            )
        };
        let processes = HashMap::from([
            (70, process(1, &["gnome-terminal"])),
            (80, process(70, &["bash"])),
            (90, process(80, &["npm", "run", "tauri", "dev"])),
            (100, process(90, &["studiohook"])),
            (101, process(100, &["rust-analyzer"])),
            (102, process(90, &["node", "vite"])),
        ]);
        let parents = processes
            .iter()
            .map(|(pid, (parent, _, _))| (*pid, *parent))
            .collect::<HashMap<_, _>>();
        let excluded = external_proc_exclusions(100, &processes, &parents);
        assert!(excluded.contains(&100));
        assert!(excluded.contains(&101));
        assert!(excluded.contains(&90));
        assert!(excluded.contains(&102));
        assert!(!excluded.contains(&80));
        assert!(!excluded.contains(&70));
    }

    #[test]
    fn display_arguments_do_not_repeat_the_command_and_redact_first() {
        assert_eq!(
            display_argument("node", "node /home/user/script.js"),
            "/home/user/script.js"
        );
        assert_eq!(
            display_argument("node", "node node /home/user/script.js"),
            "/home/user/script.js"
        );
        assert_eq!(display_argument("cargo", "cargo cargo build"), "build");
        let (redacted, changed) = redact_command_args("node --token secret /home/user/script.js");
        assert!(changed);
        assert_eq!(
            display_argument("node", &redacted),
            "--token [REDACTED] /home/user/script.js"
        );
    }
    #[test]
    fn parses_wrappers_and_effective_directory_flags() {
        let command = vec!["sudo".into(), "npm".into(), "install".into()];
        assert_eq!(base_command(&command).map(|v| v.0), Some("npm".into()));
        assert_eq!(
            base_command(&["sh".into(), "-c".into(), "npm install".into()]).map(|v| v.0),
            Some("npm".into())
        );
        let root = std::env::current_dir().unwrap_or_default();
        assert_eq!(
            effective_cwd(&root, &["--prefix".into(), ".".into()]),
            root.canonicalize().unwrap_or(root)
        );
    }
    #[test]
    fn path_filter_uses_components_not_string_prefix() {
        let base =
            std::env::temp_dir().join(format!("studiohook-workspace-check-{}", std::process::id()));
        let root = base.join("studiohook");
        let nested = root.join("src");
        let sibling = base.join("studiohook-2");
        let other = base.join("razorhook");
        let _ = std::fs::create_dir_all(&nested);
        let _ = std::fs::create_dir_all(&sibling);
        let _ = std::fs::create_dir_all(&other);
        assert!(canonical_workspace_match(&root, &root));
        assert!(canonical_workspace_match(&nested, &root));
        assert!(!canonical_workspace_match(&sibling, &root));
        assert!(!canonical_workspace_match(&other, &root));
        let _ = std::fs::remove_dir_all(base);
        assert!(Path::new("/").is_absolute());
    }

    fn turn_message(
        event: &str,
        turn_id: Option<&str>,
        duration_ms: Option<u64>,
    ) -> TurnHookMessage {
        TurnHookMessage {
            version: 1,
            kind: "turn".into(),
            agent: "codex".into(),
            event: event.into(),
            session_id: "session".into(),
            turn_id: turn_id.map(str::to_string),
            cwd: "/workspace/project".into(),
            duration_ms,
        }
    }

    #[test]
    fn turn_start_done_and_error_keep_timing_and_terminal_status() {
        let mut turns = HashMap::new();
        let start = turn_message("turn_start", Some("t1"), None);
        transition_turn(&mut turns, &start, "/workspace/project", 100);
        transition_turn(&mut turns, &start, "/workspace/project", 140);
        let active = turns.values().next().expect("turn started");
        assert_eq!(active.started_at_ms, 100);
        assert_eq!(active.last_seen_at_ms, 140);

        let done = turn_message("turn_done", Some("t1"), Some(70));
        let update = transition_turn(&mut turns, &done, "/workspace/project", 170);
        assert_eq!(update[0].status, "done");
        assert_eq!(update[0].ended_at_ms, Some(170));
        assert_eq!(update[0].duration_ms, Some(70));

        let error = turn_message("turn_start", Some("t2"), None);
        transition_turn(&mut turns, &error, "/workspace/project", 200);
        let error = turn_message("turn_error", Some("t2"), None);
        let update = transition_turn(&mut turns, &error, "/workspace/project", 240);
        assert_eq!(update[0].status, "error");
        assert_eq!(update[0].ended_at_ms, Some(240));
    }

    #[test]
    fn tool_heartbeats_preserve_start_and_extend_last_seen() {
        let command = HookMessage {
            version: 1,
            agent: "claude".into(),
            event: "start".into(),
            session_id: "session".into(),
            tool_use_id: "tool".into(),
            cwd: "/workspace/project".into(),
            command: "npm test".into(),
            exit_code: None,
            duration_ms: None,
            had_redaction: None,
        };
        let mut turns = HashMap::new();
        let first = heartbeat_transition(&mut turns, &command, "/workspace/project", 100);
        let second = heartbeat_transition(&mut turns, &command, "/workspace/project", 900);
        assert_eq!(second.started_at_ms, first.started_at_ms);
        assert_eq!(second.last_seen_at_ms, 900);
    }

    #[test]
    fn session_end_and_watchdog_close_stale_working_turns_neutrally() {
        let mut turns = HashMap::new();
        let start = turn_message("turn_start", Some("t1"), None);
        transition_turn(&mut turns, &start, "/workspace/project", 100);
        let end = turn_message("session_end", None, None);
        let update = transition_turn(&mut turns, &end, "/workspace/project", 400);
        assert_eq!(update[0].status, "done");
        assert_eq!(update[0].duration_ms, Some(300));

        let start = turn_message("turn_start", Some("t2"), None);
        transition_turn(&mut turns, &start, "/workspace/project", 1000);
        let update = expire_turn_map(&mut turns, 21_000);
        assert_eq!(update.len(), 1);
        assert_eq!(update[0].status, "done");
        assert_eq!(update[0].ended_at_ms, Some(21_000));
    }

    #[test]
    fn turn_payloads_are_strict_and_bounded() {
        let valid = br#"{"version":1,"kind":"turn","agent":"codex","event":"turn_start","sessionId":"s","turnId":"t","cwd":"/workspace"}"#;
        let parsed = parse_hook_payload(valid).expect("valid turn payload");
        let HookPayload::Turn(turn) = parsed else {
            panic!("expected turn payload")
        };
        assert!(valid_turn_hook(&turn));
        let unexpected = br#"{"version":1,"kind":"turn","agent":"codex","event":"turn_start","sessionId":"s","cwd":"/workspace","prompt":"private"}"#;
        assert!(parse_hook_payload(unexpected).is_none());
        assert!(parse_hook_payload(&vec![b' '; 16_385]).is_none());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn idle_agent_process_itself_does_not_count_as_agent_child_fallback() {
        let process = |parent, argv: &[&str]| {
            (
                parent,
                Path::new("/workspace/project").to_path_buf(),
                argv.iter().map(|value| (*value).to_string()).collect(),
            )
        };
        let processes = HashMap::from([
            (20, process(1, &["codex"])),
            (21, process(20, &["bash", "-c", "npm test"])),
        ]);
        let parents = HashMap::from([(20, 1), (21, 20)]);
        assert!(find_agent_parent(20, &processes, &parents).is_none());
        assert_eq!(
            find_agent_parent(21, &processes, &parents),
            Some((20, "codex"))
        );
    }
    #[test]
    fn redacts_auth_tokens_passwords_and_url_credentials() {
        assert!(redact_command_args("npm --token secret install").1);
        assert!(redact_command_args("PASSWORD=hunter2 npm test").1);
        assert!(redact_command_args("curl -H Authorization: Bearer-secret").1);
        assert!(redact_command_args("curl https://u:p@host/path").1);
    }

    #[test]
    fn parses_split_osc_133_sequences_without_losing_marker_payload() {
        let mut parser = Osc133Parser::default();
        assert!(parser.push(b"output\x1b]").is_empty());
        assert_eq!(
            parser.push(b"133;D;7\x1b\\tail"),
            vec![Osc133Marker::CommandEnd(Some(7))]
        );
        assert_eq!(
            parser.push(b"\x1b]133;A\x07"),
            vec![Osc133Marker::PromptStart]
        );
    }

    #[test]
    fn retry_policy_rejects_redacted_or_destructive_shell_commands() {
        assert!(is_safe_retry_command("cargo check"));
        assert!(!is_safe_retry_command("git reset --hard"));
        assert!(!is_safe_retry_command("npm install; rm -rf /"));
        assert!(!is_safe_retry_command("npm --token secret install"));
    }

    #[test]
    fn hook_payload_validation_and_proc_dedup_are_bounded() {
        let valid = HookMessage {
            version: 1,
            agent: "codex".into(),
            event: "start".into(),
            session_id: "session".into(),
            tool_use_id: "tool".into(),
            cwd: "/tmp".into(),
            command: "npm install".into(),
            exit_code: None,
            duration_ms: None,
            had_redaction: None,
        };
        assert!(valid_hook_message(&valid));
        let mut invalid = HookMessage {
            version: 2,
            ..valid
        };
        assert!(!valid_hook_message(&invalid));
        invalid.version = 1;
        invalid.command = "bad\ncommand".into();
        assert!(!valid_hook_message(&invalid));

        let task = TerminalActivity {
            task_id: "hook".into(),
            session_id: "session".into(),
            source: ActivitySource::AgentHook,
            agent_name: Some("codex".into()),
            icon: "terminal".into(),
            name: "npm".into(),
            argument: "npm install".into(),
            status: "running".into(),
            started_at_ms: 1,
            ended_at_ms: None,
            exit_code: None,
            effective_cwd: "/workspace".into(),
            retryable: false,
            delayed_until_ms: None,
            raw_command: None,
            had_redaction: false,
            pending_retry: false,
        };
        let tasks = std::collections::HashMap::from([("hook".into(), task.clone())]);
        assert!(duplicates_agent_hook(&tasks, &task, 10));
    }
}
