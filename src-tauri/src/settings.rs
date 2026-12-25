use crate::workspace::{AppState, CommandError};
use serde::{Deserialize, Serialize};
use std::ffi::OsString;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};

const SETTINGS_FILE_NAME: &str = "settings.json";
const DEFAULT_FONT_FAMILY: &str = "JetBrains Mono";
const DEFAULT_FONT_SIZE: f64 = 13.5;
const MIN_FONT_SIZE: f64 = 13.0;
const MAX_FONT_SIZE: f64 = 28.0;
const MIN_TAB_SIZE: i64 = 1;
const MAX_TAB_SIZE: i64 = 8;
static TEMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub enum ThemePreference {
    #[serde(rename = "gruvbox-medium")]
    #[default]
    GruvboxMedium,
    #[serde(rename = "gruvbox-hard")]
    GruvboxHard,
}

impl ThemePreference {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "gruvbox-medium" => Some(Self::GruvboxMedium),
            "gruvbox-hard" => Some(Self::GruvboxHard),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ShellPreference {
    #[default]
    Default,
    Bash,
    Zsh,
    Fish,
    Sh,
}

impl ShellPreference {
    pub(crate) fn parse(value: &str) -> Option<Self> {
        match value {
            "default" => Some(Self::Default),
            "bash" => Some(Self::Bash),
            "zsh" => Some(Self::Zsh),
            "fish" => Some(Self::Fish),
            "sh" => Some(Self::Sh),
            _ => None,
        }
    }

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::Bash => "bash",
            Self::Zsh => "zsh",
            Self::Fish => "fish",
            Self::Sh => "sh",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub theme: ThemePreference,
    pub editor: EditorSettings,
    pub terminal: TerminalSettings,
    pub workspace: WorkspaceSettings,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorSettings {
    pub font_size: f64,
    pub font_family: String,
    pub ligatures: bool,
    pub tab_size: u8,
    pub word_wrap: bool,
    pub auto_rename_tag: bool,
    pub format_on_save: bool,
}

impl Default for EditorSettings {
    fn default() -> Self {
        Self {
            font_size: DEFAULT_FONT_SIZE,
            font_family: DEFAULT_FONT_FAMILY.to_string(),
            ligatures: false,
            tab_size: 2,
            word_wrap: false,
            auto_rename_tag: false,
            format_on_save: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSettings {
    pub font_size: f64,
    pub shell: ShellPreference,
}

impl Default for TerminalSettings {
    fn default() -> Self {
        Self {
            font_size: DEFAULT_FONT_SIZE,
            shell: ShellPreference::default(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSettings {
    pub restore_last_project: bool,
}

/// Raw settings accepted at the IPC boundary and from disk before validation.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SettingsInput {
    pub theme: String,
    pub editor: EditorSettingsInput,
    pub terminal: TerminalSettingsInput,
    pub workspace: WorkspaceSettingsInput,
}

impl Default for SettingsInput {
    fn default() -> Self {
        Self {
            theme: "gruvbox-medium".to_string(),
            editor: EditorSettingsInput::default(),
            terminal: TerminalSettingsInput::default(),
            workspace: WorkspaceSettingsInput::default(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EditorSettingsInput {
    pub font_size: f64,
    pub font_family: String,
    pub ligatures: bool,
    pub tab_size: i64,
    pub word_wrap: bool,
    pub auto_rename_tag: bool,
    pub format_on_save: bool,
}

impl Default for EditorSettingsInput {
    fn default() -> Self {
        let defaults = EditorSettings::default();
        Self {
            font_size: defaults.font_size,
            font_family: defaults.font_family,
            ligatures: defaults.ligatures,
            tab_size: i64::from(defaults.tab_size),
            word_wrap: defaults.word_wrap,
            auto_rename_tag: defaults.auto_rename_tag,
            format_on_save: defaults.format_on_save,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TerminalSettingsInput {
    pub font_size: f64,
    pub shell: String,
}

impl Default for TerminalSettingsInput {
    fn default() -> Self {
        Self {
            font_size: DEFAULT_FONT_SIZE,
            shell: "default".to_string(),
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WorkspaceSettingsInput {
    pub restore_last_project: bool,
}

#[derive(Clone, Default)]
pub struct SettingsStore {
    current: Arc<Mutex<AppSettings>>,
}

impl SettingsStore {
    pub(crate) fn snapshot(&self) -> Result<AppSettings, CommandError> {
        self.current
            .lock()
            .map(|settings| settings.clone())
            .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses pengaturan."))
    }

    pub(crate) fn initialize(&self, settings: AppSettings) {
        if let Ok(mut current) = self.current.lock() {
            *current = settings;
        }
    }

    fn save(&self, path: &Path, settings: AppSettings) -> Result<AppSettings, CommandError> {
        let mut current = self
            .current
            .lock()
            .map_err(|_| CommandError::new("STATE_LOCK_ERROR", "Gagal mengakses pengaturan."))?;
        write_settings_atomically(path, &settings)?;
        *current = settings.clone();
        Ok(settings)
    }
}

fn normalize_font_size(value: f64) -> Option<f64> {
    value
        .is_finite()
        .then(|| value.clamp(MIN_FONT_SIZE, MAX_FONT_SIZE))
}

fn normalize_tab_size(value: i64) -> u8 {
    value.clamp(MIN_TAB_SIZE, MAX_TAB_SIZE) as u8
}

fn is_safe_font_family(value: &str) -> bool {
    let trimmed = value.trim();
    (1..=64).contains(&trimmed.len())
        && trimmed.chars().all(|character| {
            character.is_ascii_alphanumeric()
                || character == ' '
                || character == '-'
                || character == '_'
        })
}

fn normalized_disk_settings(input: SettingsInput) -> AppSettings {
    let defaults = AppSettings::default();
    let font_family = input.editor.font_family.trim();
    AppSettings {
        theme: ThemePreference::parse(&input.theme).unwrap_or_default(),
        editor: EditorSettings {
            font_size: normalize_font_size(input.editor.font_size)
                .unwrap_or(defaults.editor.font_size),
            font_family: if is_safe_font_family(font_family) {
                font_family.to_string()
            } else {
                defaults.editor.font_family
            },
            ligatures: input.editor.ligatures,
            tab_size: normalize_tab_size(input.editor.tab_size),
            word_wrap: input.editor.word_wrap,
            auto_rename_tag: input.editor.auto_rename_tag,
            format_on_save: input.editor.format_on_save,
        },
        terminal: TerminalSettings {
            font_size: normalize_font_size(input.terminal.font_size)
                .unwrap_or(defaults.terminal.font_size),
            shell: ShellPreference::parse(&input.terminal.shell).unwrap_or_default(),
        },
        workspace: WorkspaceSettings {
            restore_last_project: input.workspace.restore_last_project,
        },
    }
}

fn validated_settings(input: SettingsInput) -> Result<AppSettings, CommandError> {
    let theme = ThemePreference::parse(&input.theme).ok_or_else(|| {
        CommandError::new("INVALID_SETTINGS", "Tema yang dipilih tidak didukung.")
    })?;
    let shell = ShellPreference::parse(&input.terminal.shell)
        .ok_or_else(|| CommandError::new("INVALID_SETTINGS", "Pilihan shell tidak didukung."))?;
    let font_family = input.editor.font_family.trim();
    if !is_safe_font_family(font_family) {
        return Err(CommandError::new(
            "INVALID_SETTINGS",
            "Nama font harus berisi 1 sampai 64 karakter yang aman.",
        ));
    }

    let editor_font_size = normalize_font_size(input.editor.font_size).ok_or_else(|| {
        CommandError::new(
            "INVALID_SETTINGS",
            "Ukuran font editor harus berupa angka terbatas.",
        )
    })?;
    let terminal_font_size = normalize_font_size(input.terminal.font_size).ok_or_else(|| {
        CommandError::new(
            "INVALID_SETTINGS",
            "Ukuran font terminal harus berupa angka terbatas.",
        )
    })?;

    Ok(AppSettings {
        theme,
        editor: EditorSettings {
            font_size: editor_font_size,
            font_family: font_family.to_string(),
            ligatures: input.editor.ligatures,
            tab_size: normalize_tab_size(input.editor.tab_size),
            word_wrap: input.editor.word_wrap,
            auto_rename_tag: input.editor.auto_rename_tag,
            format_on_save: input.editor.format_on_save,
        },
        terminal: TerminalSettings {
            font_size: terminal_font_size,
            shell,
        },
        workspace: WorkspaceSettings {
            restore_last_project: input.workspace.restore_last_project,
        },
    })
}

pub(crate) fn load_settings(path: &Path) -> AppSettings {
    match fs::read(path) {
        Ok(contents) => serde_json::from_slice::<SettingsInput>(&contents)
            .map(normalized_disk_settings)
            .unwrap_or_default(),
        Err(_) => AppSettings::default(),
    }
}

fn write_settings_atomically(path: &Path, settings: &AppSettings) -> Result<(), CommandError> {
    let parent = path.parent().ok_or_else(|| {
        CommandError::new("SETTINGS_PATH_ERROR", "Lokasi pengaturan tidak valid.")
    })?;
    let file_name = path.file_name().ok_or_else(|| {
        CommandError::new("SETTINGS_PATH_ERROR", "Nama file pengaturan tidak valid.")
    })?;
    fs::create_dir_all(parent).map_err(|_| {
        CommandError::new("SETTINGS_IO_ERROR", "Gagal membuat direktori pengaturan.")
    })?;

    let sequence = TEMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let mut temporary_name = OsString::from(".");
    temporary_name.push(file_name);
    temporary_name.push(format!(".{}.{}.tmp", std::process::id(), sequence));
    let temporary_path = parent.join(temporary_name);
    let mut temporary_created = false;

    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary_path)
            .map_err(|_| {
                CommandError::new(
                    "SETTINGS_IO_ERROR",
                    "Gagal membuat file sementara pengaturan.",
                )
            })?;
        temporary_created = true;
        serde_json::to_writer_pretty(&mut file, settings).map_err(|_| {
            CommandError::new("SETTINGS_IO_ERROR", "Gagal menyandikan pengaturan JSON.")
        })?;
        file.write_all(b"\n").map_err(|_| {
            CommandError::new("SETTINGS_IO_ERROR", "Gagal menulis pengaturan JSON.")
        })?;
        file.sync_all().map_err(|_| {
            CommandError::new("SETTINGS_IO_ERROR", "Gagal menyinkronkan file pengaturan.")
        })?;
        drop(file);
        fs::rename(&temporary_path, path).map_err(|_| {
            CommandError::new("SETTINGS_IO_ERROR", "Gagal mengganti file pengaturan.")
        })?;
        Ok(())
    })();

    if result.is_err() && temporary_created {
        let _ = fs::remove_file(&temporary_path);
    }
    result
}

pub(crate) fn settings_path(app: &AppHandle) -> Result<PathBuf, CommandError> {
    app.path()
        .app_config_dir()
        .map(|directory| directory.join(SETTINGS_FILE_NAME))
        .map_err(|_| CommandError::new("SETTINGS_PATH_ERROR", "Lokasi konfigurasi tidak tersedia."))
}

#[tauri::command]
pub fn get_settings(state: tauri::State<'_, AppState>) -> Result<AppSettings, CommandError> {
    state.settings.snapshot()
}

#[tauri::command]
pub async fn save_settings(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    settings: SettingsInput,
) -> Result<AppSettings, CommandError> {
    let validated = validated_settings(settings)?;
    let settings_path = settings_path(&app)?;
    let store = state.settings.clone();
    tauri::async_runtime::spawn_blocking(move || store.save(&settings_path, validated))
        .await
        .map_err(|_| CommandError::new("SETTINGS_IO_ERROR", "Gagal menyimpan pengaturan."))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn test_settings_path() -> PathBuf {
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or_default();
        std::env::temp_dir()
            .join(format!(
                "studiohook-settings-{}-{timestamp}",
                std::process::id()
            ))
            .join(SETTINGS_FILE_NAME)
    }

    fn remove_test_path(path: &Path) {
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn missing_settings_file_returns_defaults() {
        let path = test_settings_path();

        let settings = load_settings(&path);

        assert_eq!(settings, AppSettings::default());
        remove_test_path(&path);
    }

    #[test]
    fn corrupt_settings_file_returns_defaults() {
        let path = test_settings_path();
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("test directory should be created");
        }
        fs::write(&path, b"{ invalid json").expect("test settings should be written");

        let settings = load_settings(&path);

        assert_eq!(settings, AppSettings::default());
        remove_test_path(&path);
    }

    #[test]
    fn partial_settings_json_uses_defaults_for_missing_fields() {
        let input = br#"{"theme":"gruvbox-hard","editor":{"fontSize":22.0}}"#;

        let parsed = serde_json::from_slice::<SettingsInput>(input)
            .expect("partial settings should deserialize");
        let settings = normalized_disk_settings(parsed);

        assert_eq!(settings.theme, ThemePreference::GruvboxHard);
        assert_eq!(settings.editor.font_size, 22.0);
        assert_eq!(settings.editor.font_family, DEFAULT_FONT_FAMILY);
        assert_eq!(settings.editor.tab_size, 2);
        assert!(!settings.editor.auto_rename_tag);
        assert_eq!(settings.terminal, TerminalSettings::default());
        assert_eq!(settings.workspace, WorkspaceSettings::default());
    }

    #[test]
    fn unknown_disk_theme_and_shell_fall_back_independently() {
        let input = br#"{"theme":"solarized","terminal":{"shell":"sh -c id"},"workspace":{"restoreLastProject":true}}"#;

        let parsed = serde_json::from_slice::<SettingsInput>(input)
            .expect("string settings should deserialize");
        let settings = normalized_disk_settings(parsed);

        assert_eq!(settings.theme, ThemePreference::default());
        assert_eq!(settings.terminal.shell, ShellPreference::default());
        assert!(settings.workspace.restore_last_project);
    }

    #[test]
    fn disk_font_family_with_unsafe_characters_uses_default() {
        let mut input = SettingsInput::default();
        input.editor.font_family = "Mono; url(file:///tmp/x)".to_string();

        let settings = normalized_disk_settings(input);

        assert_eq!(settings.editor.font_family, DEFAULT_FONT_FAMILY);
    }

    #[test]
    fn disk_non_finite_font_sizes_use_defaults_and_finite_sizes_are_clamped() {
        let mut input = SettingsInput::default();
        input.editor.font_size = f64::NAN;
        input.terminal.font_size = f64::INFINITY;

        let non_finite = normalized_disk_settings(input);
        assert_eq!(non_finite.editor.font_size, DEFAULT_FONT_SIZE);
        assert_eq!(non_finite.terminal.font_size, DEFAULT_FONT_SIZE);

        let mut input = SettingsInput::default();
        input.editor.font_size = 2.0;
        input.terminal.font_size = 100.0;
        let clamped = normalized_disk_settings(input);
        assert_eq!(clamped.editor.font_size, MIN_FONT_SIZE);
        assert_eq!(clamped.terminal.font_size, MAX_FONT_SIZE);
    }

    #[test]
    fn tab_size_is_clamped_to_the_supported_range() {
        let mut input = SettingsInput::default();
        input.editor.tab_size = 0;
        let below_minimum = normalized_disk_settings(input);
        assert_eq!(below_minimum.editor.tab_size, 1);

        let mut input = SettingsInput::default();
        input.editor.tab_size = 99;
        let above_maximum = normalized_disk_settings(input);
        assert_eq!(above_maximum.editor.tab_size, 8);
    }

    #[test]
    fn save_validation_rejects_unknown_theme_and_shell() {
        let mut input = SettingsInput::default();
        input.theme = "solarized".to_string();
        assert!(validated_settings(input).is_err());

        let mut input = SettingsInput::default();
        input.terminal.shell = "bash -c id".to_string();
        assert!(validated_settings(input).is_err());
    }

    #[test]
    fn save_validation_rejects_empty_or_unsafe_font_families() {
        let values = [
            String::new(),
            "   ".to_string(),
            "Mono;url(x)".to_string(),
            "'Fira Code'".to_string(),
            "a".repeat(65),
        ];
        for value in values {
            let mut input = SettingsInput::default();
            input.editor.font_family = value;

            assert!(validated_settings(input).is_err());
        }
    }

    #[test]
    fn save_validation_rejects_non_finite_font_sizes() {
        let mut input = SettingsInput::default();
        input.editor.font_size = f64::NAN;
        assert!(validated_settings(input).is_err());

        let mut input = SettingsInput::default();
        input.terminal.font_size = f64::NEG_INFINITY;
        assert!(validated_settings(input).is_err());
    }

    #[test]
    fn settings_round_trip_through_atomic_file_write() {
        let path = test_settings_path();
        let mut input = SettingsInput::default();
        input.theme = "gruvbox-hard".to_string();
        input.editor.font_family = "Fira Code".to_string();
        input.editor.font_size = 18.5;
        input.editor.tab_size = 4;
        input.editor.ligatures = true;
        input.editor.word_wrap = true;
        input.editor.auto_rename_tag = true;
        input.terminal.font_size = 16.0;
        input.terminal.shell = "bash".to_string();
        input.workspace.restore_last_project = true;
        let expected = validated_settings(input).expect("valid settings should be accepted");

        write_settings_atomically(&path, &expected).expect("settings should be written");
        let actual = load_settings(&path);

        assert_eq!(actual, expected);
        remove_test_path(&path);
    }
}
