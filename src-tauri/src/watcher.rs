use crate::workspace::{to_relative_posix, CommandError, IGNORED_DIRS, SAVE_TEMP_FILE_PREFIX};
use notify_debouncer_full::notify::event::{EventKind, ModifyKind, RenameMode};
use notify_debouncer_full::notify::{
    Config as NotifyConfig, Event, EventKindMask, RecommendedWatcher, RecursiveMode,
};
use notify_debouncer_full::{
    new_debouncer_opt, Config as DebouncerConfig, DebounceEventResult, Debouncer, RecommendedCache,
};
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub(crate) const WORKSPACE_FS_CHANGE_EVENT: &str = "workspace-fs-change";
const DEBOUNCE_TIMEOUT: Duration = Duration::from_millis(300);

type WorkspaceDebouncer = Debouncer<RecommendedWatcher, RecommendedCache>;

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum WorkspaceFsChange {
    Created { path: String },
    Modified { path: String },
    Deleted { path: String },
    Renamed { from_path: String, to_path: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceFsChangePayload {
    changes: Vec<WorkspaceFsChange>,
    rescan_required: bool,
}

pub(crate) struct WorkspaceWatcher {
    debouncer: WorkspaceDebouncer,
}

impl WorkspaceWatcher {
    pub(crate) fn start(app: AppHandle, workspace_root: PathBuf) -> Result<Self, CommandError> {
        let notify_config = NotifyConfig::default().with_event_kinds(EventKindMask::CORE);
        let config = DebouncerConfig::default()
            .with_timeout(DEBOUNCE_TIMEOUT)
            .with_notify_config(notify_config);
        let event_root = workspace_root.clone();
        let mut debouncer = new_debouncer_opt::<_, RecommendedWatcher, RecommendedCache>(
            config,
            move |result: DebounceEventResult| {
                let payload = match result {
                    Ok(events) => {
                        payload_from_events(events.iter().map(|event| &event.event), &event_root)
                    }
                    Err(_) => WorkspaceFsChangePayload {
                        changes: Vec::new(),
                        rescan_required: true,
                    },
                };

                if payload.changes.is_empty() && !payload.rescan_required {
                    return;
                }

                if let Err(error) = app.emit(WORKSPACE_FS_CHANGE_EVENT, payload) {
                    eprintln!("failed to emit workspace filesystem changes: {error}");
                }
            },
            RecommendedCache::new(),
        )
        .map_err(|_| {
            CommandError::new(
                "WATCHER_ERROR",
                "Gagal memulai pemantau perubahan workspace.",
            )
        })?;

        debouncer
            .watch(&workspace_root, RecursiveMode::Recursive)
            .map_err(|_| CommandError::new("WATCHER_ERROR", "Gagal memantau folder workspace."))?;

        Ok(Self { debouncer })
    }

    pub(crate) fn stop(self) {
        self.debouncer.stop();
    }
}

fn relative_path(root: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(root).ok()?;
    if relative
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
        || is_ignored_path(relative)
        || is_internal_save_temp_path(relative)
    {
        return None;
    }

    let path = to_relative_posix(root, path).ok()?;
    (!path.is_empty()).then_some(path)
}

fn is_internal_save_temp_path(relative_path: &Path) -> bool {
    relative_path.components().any(|component| {
        let Component::Normal(name) = component else {
            return false;
        };
        let Some(name) = name.to_str() else {
            return false;
        };
        let Some(suffix) = name
            .strip_prefix(SAVE_TEMP_FILE_PREFIX)
            .and_then(|name| name.strip_suffix(".tmp"))
        else {
            return false;
        };
        let Some((process_id, counter)) = suffix.split_once('-') else {
            return false;
        };
        !process_id.is_empty()
            && !counter.is_empty()
            && process_id.bytes().all(|byte| byte.is_ascii_digit())
            && counter.bytes().all(|byte| byte.is_ascii_digit())
    })
}

fn is_ignored_path(relative_path: &Path) -> bool {
    relative_path.components().any(|component| {
        let Component::Normal(name) = component else {
            return false;
        };
        IGNORED_DIRS
            .iter()
            .any(|ignored| name.to_string_lossy() == *ignored)
    })
}

fn map_event(event: &Event, workspace_root: &Path) -> Vec<WorkspaceFsChange> {
    match event.kind {
        EventKind::Create(_) => event
            .paths
            .iter()
            .filter_map(|path| relative_path(workspace_root, path))
            .map(|path| WorkspaceFsChange::Created { path })
            .collect(),
        EventKind::Remove(_) => event
            .paths
            .iter()
            .filter_map(|path| relative_path(workspace_root, path))
            .map(|path| WorkspaceFsChange::Deleted { path })
            .collect(),
        EventKind::Modify(ModifyKind::Name(rename_mode)) => {
            map_rename(event, workspace_root, rename_mode)
        }
        EventKind::Modify(_) => event
            .paths
            .iter()
            .filter_map(|path| relative_path(workspace_root, path))
            .map(|path| WorkspaceFsChange::Modified { path })
            .collect(),
        _ => Vec::new(),
    }
}

fn payload_from_events<'a>(
    events: impl IntoIterator<Item = &'a Event>,
    workspace_root: &Path,
) -> WorkspaceFsChangePayload {
    let mut changes = Vec::new();
    let mut rescan_required = false;
    for event in events {
        if event.need_rescan() {
            rescan_required = true;
        }
        changes.extend(map_event(event, workspace_root));
    }
    WorkspaceFsChangePayload {
        changes: coalesce_changes(changes),
        rescan_required,
    }
}

fn map_rename(
    event: &Event,
    workspace_root: &Path,
    rename_mode: RenameMode,
) -> Vec<WorkspaceFsChange> {
    let Some(first_path) = event.paths.first() else {
        return Vec::new();
    };

    if matches!(rename_mode, RenameMode::Both | RenameMode::Any) && event.paths.len() >= 2 {
        let from = relative_path(workspace_root, first_path);
        let to = event
            .paths
            .last()
            .and_then(|path| relative_path(workspace_root, path));
        return match (from, to) {
            (Some(from_path), Some(to_path)) => {
                vec![WorkspaceFsChange::Renamed { from_path, to_path }]
            }
            (None, Some(path)) => vec![WorkspaceFsChange::Created { path }],
            (Some(path), None) => vec![WorkspaceFsChange::Deleted { path }],
            (None, None) => Vec::new(),
        };
    }

    let Some(path) = relative_path(workspace_root, first_path) else {
        return Vec::new();
    };
    match rename_mode {
        RenameMode::From => vec![WorkspaceFsChange::Deleted { path }],
        RenameMode::To => vec![WorkspaceFsChange::Created { path }],
        RenameMode::Any if first_path.exists() => vec![WorkspaceFsChange::Created { path }],
        RenameMode::Any => vec![WorkspaceFsChange::Deleted { path }],
        RenameMode::Both | RenameMode::Other => Vec::new(),
    }
}

fn coalesce_changes(changes: Vec<WorkspaceFsChange>) -> Vec<WorkspaceFsChange> {
    let mut path_changes = BTreeMap::<String, Option<&'static str>>::new();
    let mut renames = Vec::new();

    for change in changes {
        match change {
            WorkspaceFsChange::Created { path } => {
                merge_path_change(&mut path_changes, path, "created");
            }
            WorkspaceFsChange::Modified { path } => {
                merge_path_change(&mut path_changes, path, "modified");
            }
            WorkspaceFsChange::Deleted { path } => {
                merge_path_change(&mut path_changes, path, "deleted");
            }
            rename @ WorkspaceFsChange::Renamed { .. } => {
                if !renames.contains(&rename) {
                    renames.push(rename);
                }
            }
        }
    }

    let mut result = path_changes
        .into_iter()
        .filter_map(|(path, kind)| match kind? {
            "created" => Some(WorkspaceFsChange::Created { path }),
            "modified" => Some(WorkspaceFsChange::Modified { path }),
            "deleted" => Some(WorkspaceFsChange::Deleted { path }),
            _ => None,
        })
        .collect::<Vec<_>>();
    result.extend(renames);
    result
}

fn merge_path_change(
    changes: &mut BTreeMap<String, Option<&'static str>>,
    path: String,
    next: &'static str,
) {
    let previous = changes.remove(&path).flatten();
    let merged = match (previous, next) {
        (None, "created") => Some("created"),
        (None, "modified") => Some("modified"),
        (None, "deleted") => Some("deleted"),
        (Some("created"), "modified" | "created") => Some("created"),
        (Some("created"), "deleted") => None,
        (Some("modified"), "created" | "modified") => Some("modified"),
        (Some("modified"), "deleted") => Some("deleted"),
        (Some("deleted"), "created" | "modified") => Some("modified"),
        (Some("deleted"), "deleted") => Some("deleted"),
        _ => Some(next),
    };
    if merged.is_some() {
        changes.insert(path, merged);
    }
}

pub(crate) fn take_workspace_watcher(
    state: &crate::workspace::AppState,
) -> Option<WorkspaceWatcher> {
    state
        .watcher
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take()
}

pub(crate) fn stop_workspace_watcher(state: &crate::workspace::AppState) {
    if let Some(watcher) = take_workspace_watcher(state) {
        watcher.stop();
    }
}

pub(crate) fn set_workspace_watcher(state: &crate::workspace::AppState, watcher: WorkspaceWatcher) {
    let mut active = state
        .watcher
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    *active = Some(watcher);
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify_debouncer_full::notify::event::RemoveKind;

    #[test]
    fn filters_ignored_directory_names_in_every_path_component() {
        assert!(is_ignored_path(Path::new("src/node_modules/pkg/index.js")));
        assert!(is_ignored_path(Path::new("target/debug/app")));
        assert!(!is_ignored_path(Path::new("src/targeted/file.rs")));
    }

    #[test]
    fn filters_only_generated_save_temp_names_and_keeps_normal_dotfiles() {
        let root = Path::new("/workspace");
        assert_eq!(
            relative_path(root, Path::new("/workspace/.studiohook-tmp-123-45.tmp")),
            None
        );
        assert_eq!(
            relative_path(root, Path::new("/workspace/.env")),
            Some(".env".to_string())
        );
        assert_eq!(
            relative_path(root, Path::new("/workspace/.gitignore")),
            Some(".gitignore".to_string())
        );
        assert_eq!(
            relative_path(root, Path::new("/workspace/.studiohook-tmp-note")),
            Some(".studiohook-tmp-note".to_string())
        );
    }

    #[test]
    fn coalesces_duplicate_and_sequential_changes() {
        let changes = coalesce_changes(vec![
            WorkspaceFsChange::Created {
                path: "new.rs".into(),
            },
            WorkspaceFsChange::Modified {
                path: "new.rs".into(),
            },
            WorkspaceFsChange::Modified {
                path: "edit.rs".into(),
            },
            WorkspaceFsChange::Modified {
                path: "edit.rs".into(),
            },
            WorkspaceFsChange::Created {
                path: "gone.rs".into(),
            },
            WorkspaceFsChange::Deleted {
                path: "gone.rs".into(),
            },
        ]);

        assert_eq!(
            changes,
            vec![
                WorkspaceFsChange::Modified {
                    path: "edit.rs".into(),
                },
                WorkspaceFsChange::Created {
                    path: "new.rs".into(),
                },
            ]
        );
    }

    #[test]
    fn maps_rename_inside_workspace_and_across_ignored_boundary() {
        let root = Path::new("/workspace");
        let inside_rename = Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
            .add_path("/workspace/src/old.rs".into())
            .add_path("/workspace/src/new.rs".into());
        let incoming = Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
            .add_path("/workspace/node_modules/pkg/index.js".into())
            .add_path("/workspace/src/index.js".into());
        let outgoing = Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
            .add_path("/workspace/src/index.js".into())
            .add_path("/workspace/dist/index.js".into());

        assert_eq!(
            map_event(&inside_rename, root),
            vec![WorkspaceFsChange::Renamed {
                from_path: "src/old.rs".into(),
                to_path: "src/new.rs".into(),
            }]
        );
        assert_eq!(
            map_event(&incoming, root),
            vec![WorkspaceFsChange::Created {
                path: "src/index.js".into(),
            }]
        );
        assert_eq!(
            map_event(&outgoing, root),
            vec![WorkspaceFsChange::Deleted {
                path: "src/index.js".into(),
            }]
        );
    }

    #[test]
    fn rejects_paths_outside_workspace_and_maps_deleted_paths_without_canonicalizing() {
        let root = Path::new("/workspace");
        assert_eq!(relative_path(root, Path::new("/outside/file.rs")), None);
        assert_eq!(
            relative_path(root, Path::new("/workspace/../outside/file.rs")),
            None
        );

        let deleted = Event::new(EventKind::Remove(RemoveKind::File))
            .add_path("/workspace/src/already-gone.rs".into());
        assert_eq!(
            map_event(&deleted, root),
            vec![WorkspaceFsChange::Deleted {
                path: "src/already-gone.rs".into(),
            }]
        );
    }

    #[test]
    fn marks_rescan_and_serializes_payload_with_camel_case_fields() {
        let rename = Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
            .add_path("/workspace/src/old.rs".into())
            .add_path("/workspace/src/new.rs".into());
        let rescan =
            Event::new(EventKind::Any).set_flag(notify_debouncer_full::notify::event::Flag::Rescan);
        let payload = payload_from_events([&rename, &rescan], Path::new("/workspace"));
        let json = serde_json::to_value(payload).unwrap();

        assert_eq!(json["rescanRequired"], true);
        assert_eq!(json["changes"][0]["kind"], "renamed");
        assert_eq!(json["changes"][0]["fromPath"], "src/old.rs");
        assert_eq!(json["changes"][0]["toPath"], "src/new.rs");
    }
}
