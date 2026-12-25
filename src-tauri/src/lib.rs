mod formatting;
mod git;
mod lsp;
mod pty;
mod recent_projects;
mod search;
mod session;
mod settings;
mod terminal_activity;
mod tree_sitter_outline;
mod watcher;
mod workspace;

use formatting::format_document;
use git::{
    get_git_status, git_checkout_branch, git_commit, git_create_branch, git_discard_file,
    git_fetch, git_get_diff, git_get_history, git_init_repo, git_list_branches, git_pull, git_push,
    git_stage_all, git_stage_file, git_unstage_all, git_unstage_file,
};
use lsp::{
    lsp_completion, lsp_definition, lsp_did_change, lsp_did_close, lsp_did_open, lsp_did_save,
    lsp_hover, lsp_list_servers, lsp_stop_all,
};
use pty::{kill_pty, kill_pty_session, resize_pty, spawn_pty, write_pty};
use recent_projects::{
    clear_recent_projects, get_recent_projects, record_active_workspace, remove_recent_project,
};
use search::{replace_in_workspace, search_in_workspace};
use serde::Serialize;
use session::{load_workspace_session, save_workspace_session};
use settings::{get_settings, save_settings};
use std::env;
use tauri::Manager;
use terminal_activity::{
    get_active_agent_turns, get_active_terminal_activities, retry_terminal_activity,
};
use tree_sitter_outline::{
    close_document_outline, parse_document_outline, search_workspace_symbols,
};
use workspace::{
    close_workspace, copy_entry, create_directory, create_file, delete_entry, list_directory_tree,
    open_containing_folder, open_recent_project, open_workspace_folder, pick_save_as_path,
    read_file_content, read_image_file, rename_entry, save_file_as, write_file_content, AppState,
    CommandError,
};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeEnvironment {
    pub app_name: String,
    pub app_version: String,
    pub platform: String,
    pub session_type: String,
    pub desktop_environment: String,
}

#[tauri::command]
fn get_runtime_environment() -> Result<RuntimeEnvironment, CommandError> {
    let session_type = env::var("XDG_SESSION_TYPE").unwrap_or_else(|_| "unknown".to_string());
    let desktop_environment =
        env::var("XDG_CURRENT_DESKTOP").unwrap_or_else(|_| "GNOME".to_string());

    Ok(RuntimeEnvironment {
        app_name: "StudioHook".to_string(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        platform: env::consts::OS.to_string(),
        session_type,
        desktop_environment,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_drag_and_drop_wayland::init())
        .manage(AppState::default())
        .setup(|app| {
            app.state::<AppState>().activity.start(app.handle().clone());
            let path = settings::settings_path(app.handle())
                .map_err(|error| std::io::Error::other(error.message))?;
            let loaded = settings::load_settings(&path);
            app.state::<AppState>().settings.initialize(loaded);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_runtime_environment,
            get_settings,
            save_settings,
            format_document,
            open_workspace_folder,
            open_recent_project,
            close_workspace,
            get_recent_projects,
            record_active_workspace,
            remove_recent_project,
            clear_recent_projects,
            load_workspace_session,
            save_workspace_session,
            list_directory_tree,
            read_file_content,
            read_image_file,
            write_file_content,
            pick_save_as_path,
            save_file_as,
            create_file,
            create_directory,
            rename_entry,
            delete_entry,
            copy_entry,
            open_containing_folder,
            search_in_workspace,
            replace_in_workspace,
            get_git_status,
            git_list_branches,
            git_create_branch,
            git_checkout_branch,
            git_fetch,
            git_pull,
            git_push,
            git_get_history,
            git_init_repo,
            git_stage_file,
            git_unstage_file,
            git_stage_all,
            git_unstage_all,
            git_commit,
            git_get_diff,
            git_discard_file,
            parse_document_outline,
            search_workspace_symbols,
            close_document_outline,
            lsp_did_open,
            lsp_list_servers,
            lsp_did_change,
            lsp_did_save,
            lsp_did_close,
            lsp_completion,
            lsp_hover,
            lsp_definition,
            lsp_stop_all,
            get_active_terminal_activities,
            get_active_agent_turns,
            retry_terminal_activity,
            spawn_pty,
            write_pty,
            resize_pty,
            kill_pty
        ])
        .build(tauri::generate_context!())
        .expect("error while building StudioHook application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            let state = app_handle.state::<AppState>();
            kill_pty_session(&state);
            state.activity.stop();
            if let Ok(mut lsp_guard) = state.lsp.lock() {
                lsp_guard.stop_all();
            };
            watcher::stop_workspace_watcher(&state);
        }
    });
}
