use crate::workspace::{
    get_locked_workspace_root, to_relative_posix, validate_relative_subpath, AppState,
    CommandError, IGNORED_DIRS, MAX_FILE_BYTES,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_SEARCH_MATCHES: usize = 2000;
const MAX_LINE_PREVIEW_CHARS: usize = 280;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    pub query: String,
    pub folder_path: Option<String>,
    pub case_sensitive: bool,
    pub whole_word: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub file_path: String,
    pub line: usize,
    pub column: usize,
    pub line_text: String,
    pub match_start: usize,
    pub match_end: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchResult {
    pub file_path: String,
    pub file_name: String,
    pub matches: Vec<SearchMatch>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchWorkspaceResponse {
    pub files: Vec<FileSearchResult>,
    pub total_matches: usize,
    pub truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceWorkspaceResponse {
    pub modified_files: Vec<String>,
    pub total_replacements: usize,
}

fn is_word_char(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_'
}

fn chars_match(a: char, b: char, case_sensitive: bool) -> bool {
    if case_sensitive {
        a == b
    } else {
        a.to_lowercase().eq(b.to_lowercase())
    }
}

fn find_char_match_ranges(
    line_chars: &[(usize, char)],
    query_chars: &[char],
    case_sensitive: bool,
    whole_word: bool,
) -> Vec<(usize, usize)> {
    let q_len = query_chars.len();
    if q_len == 0 || line_chars.len() < q_len {
        return Vec::new();
    }

    let mut ranges = Vec::new();
    let mut i = 0;
    while i + q_len <= line_chars.len() {
        let mut matched = true;
        for offset in 0..q_len {
            if !chars_match(
                line_chars[i + offset].1,
                query_chars[offset],
                case_sensitive,
            ) {
                matched = false;
                break;
            }
        }

        if matched && whole_word {
            let left_ok = i == 0 || !is_word_char(line_chars[i - 1].1);
            let right_ok = i + q_len == line_chars.len() || !is_word_char(line_chars[i + q_len].1);
            if !left_ok || !right_ok {
                matched = false;
            }
        }

        if matched {
            ranges.push((i, i + q_len));
            i += q_len;
        } else {
            i += 1;
        }
    }

    ranges
}

fn build_line_preview(
    line_chars: &[(usize, char)],
    start_char: usize,
    end_char: usize,
) -> (String, usize, usize) {
    let total = line_chars.len();
    if total <= MAX_LINE_PREVIEW_CHARS {
        let text: String = line_chars.iter().map(|(_, ch)| *ch).collect();
        return (text, start_char, end_char);
    }

    let context_before = 60usize;
    let window_start = start_char.saturating_sub(context_before);
    let window_end = (window_start + MAX_LINE_PREVIEW_CHARS).min(total);
    let prefix = if window_start > 0 { "…" } else { "" };
    let suffix = if window_end < total { "…" } else { "" };

    let slice_text: String = line_chars[window_start..window_end]
        .iter()
        .map(|(_, ch)| *ch)
        .collect();
    let preview = format!("{prefix}{slice_text}{suffix}");
    let prefix_chars = prefix.chars().count();
    let preview_start = start_char - window_start + prefix_chars;
    let preview_end = (end_char - window_start + prefix_chars).min(preview.chars().count());

    (preview, preview_start, preview_end)
}

fn resolve_search_scope(
    allowed_root: &Path,
    folder_path: Option<&str>,
) -> Result<PathBuf, CommandError> {
    let Some(raw_folder) = folder_path.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(allowed_root.to_path_buf());
    };

    let rel = validate_relative_subpath(raw_folder)?;
    let candidate = allowed_root.join(&rel);
    let canonical = fs::canonicalize(&candidate).map_err(|_| {
        CommandError::new(
            "INVALID_PATH",
            "Folder target pencarian tidak ditemukan di workspace.",
        )
    })?;

    if !canonical.starts_with(allowed_root) {
        return Err(CommandError::new(
            "ACCESS_DENIED",
            "Folder pencarian berada di luar workspace.",
        ));
    }

    if !canonical.is_dir() {
        return Err(CommandError::new(
            "INVALID_PATH",
            "Target pencarian harus berupa folder.",
        ));
    }

    Ok(canonical)
}

fn collect_searchable_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };

    let mut sorted_entries: Vec<_> = entries.filter_map(Result::ok).collect();
    sorted_entries.sort_by_key(|entry| entry.file_name().to_string_lossy().to_lowercase());

    for entry in sorted_entries {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }

        let name = entry.file_name().to_string_lossy().to_string();
        let path = entry.path();
        if file_type.is_dir() {
            if IGNORED_DIRS.contains(&name.as_str()) {
                continue;
            }
            collect_searchable_files(&path, out);
        } else if file_type.is_file() {
            out.push(path);
        }
    }
}

fn read_searchable_text(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return None;
    }

    let bytes = fs::read(path).ok()?;
    let sample_len = bytes.len().min(8192);
    if bytes[..sample_len].contains(&0) {
        return None;
    }

    String::from_utf8(bytes).ok()
}

fn replace_in_text_content(
    content: &str,
    query_chars: &[char],
    replacement: &str,
    case_sensitive: bool,
    whole_word: bool,
) -> (String, usize) {
    let mut output = String::with_capacity(content.len());
    let mut replacements_count = 0usize;

    for segment in content.split_inclusive('\n') {
        let (line_body, line_ending) = if let Some(stripped) = segment.strip_suffix("\r\n") {
            (stripped, "\r\n")
        } else if let Some(stripped) = segment.strip_suffix('\n') {
            (stripped, "\n")
        } else {
            (segment, "")
        };

        let line_chars: Vec<(usize, char)> = line_body.char_indices().collect();
        let ranges = find_char_match_ranges(&line_chars, query_chars, case_sensitive, whole_word);

        if ranges.is_empty() {
            output.push_str(line_body);
            output.push_str(line_ending);
            continue;
        }

        let mut last_byte = 0usize;
        for (start_char, end_char) in ranges {
            let start_byte = line_chars[start_char].0;
            let end_byte = if end_char < line_chars.len() {
                line_chars[end_char].0
            } else {
                line_body.len()
            };

            output.push_str(&line_body[last_byte..start_byte]);
            output.push_str(replacement);
            last_byte = end_byte;
            replacements_count += 1;
        }
        output.push_str(&line_body[last_byte..]);
        output.push_str(line_ending);
    }

    (output, replacements_count)
}

#[tauri::command]
pub async fn search_in_workspace(
    state: tauri::State<'_, AppState>,
    options: SearchOptions,
) -> Result<SearchWorkspaceResponse, CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;
    if options.query.is_empty() {
        return Ok(SearchWorkspaceResponse {
            files: Vec::new(),
            total_matches: 0,
            truncated: false,
        });
    }

    let search_root = resolve_search_scope(&allowed_root, options.folder_path.as_deref())?;

    tauri::async_runtime::spawn_blocking(move || {
        let query_chars: Vec<char> = options.query.chars().collect();
        let mut candidate_files = Vec::new();
        collect_searchable_files(&search_root, &mut candidate_files);

        let mut files = Vec::new();
        let mut total_matches = 0usize;
        let mut truncated = false;

        for file_path in candidate_files {
            if total_matches >= MAX_SEARCH_MATCHES {
                truncated = true;
                break;
            }

            let Ok(canonical_file) = fs::canonicalize(&file_path) else {
                continue;
            };
            if !canonical_file.starts_with(&allowed_root) {
                continue;
            }

            let Some(content) = read_searchable_text(&canonical_file) else {
                continue;
            };

            let Ok(rel_path) = to_relative_posix(&allowed_root, &canonical_file) else {
                continue;
            };
            let file_name = canonical_file
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| rel_path.clone());

            let mut file_matches = Vec::new();
            for (line_idx, raw_line) in content.lines().enumerate() {
                if total_matches >= MAX_SEARCH_MATCHES {
                    truncated = true;
                    break;
                }

                let line_chars: Vec<(usize, char)> = raw_line.char_indices().collect();
                let ranges = find_char_match_ranges(
                    &line_chars,
                    &query_chars,
                    options.case_sensitive,
                    options.whole_word,
                );

                for (start_char, end_char) in ranges {
                    if total_matches >= MAX_SEARCH_MATCHES {
                        truncated = true;
                        break;
                    }

                    let (line_text, match_start, match_end) =
                        build_line_preview(&line_chars, start_char, end_char);

                    file_matches.push(SearchMatch {
                        file_path: rel_path.clone(),
                        line: line_idx + 1,
                        column: start_char + 1,
                        line_text,
                        match_start,
                        match_end,
                    });
                    total_matches += 1;
                }
            }

            if !file_matches.is_empty() {
                files.push(FileSearchResult {
                    file_path: rel_path,
                    file_name,
                    matches: file_matches,
                });
            }
        }

        Ok(SearchWorkspaceResponse {
            files,
            total_matches,
            truncated,
        })
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal menjalankan pencarian di workspace."))?
}

#[tauri::command]
pub async fn replace_in_workspace(
    state: tauri::State<'_, AppState>,
    options: SearchOptions,
    replacement: String,
    target_files: Option<Vec<String>>,
) -> Result<ReplaceWorkspaceResponse, CommandError> {
    let allowed_root = get_locked_workspace_root(&state)?;
    if options.query.is_empty() {
        return Err(CommandError::new(
            "INVALID_QUERY",
            "Teks pencarian tidak boleh kosong.",
        ));
    }

    let search_root = resolve_search_scope(&allowed_root, options.folder_path.as_deref())?;

    tauri::async_runtime::spawn_blocking(move || {
        let query_chars: Vec<char> = options.query.chars().collect();
        let mut candidate_files = Vec::new();

        if let Some(rel_paths) = target_files {
            for raw_rel in rel_paths {
                let rel = validate_relative_subpath(&raw_rel)?;
                let candidate = allowed_root.join(&rel);
                let Ok(canonical) = fs::canonicalize(&candidate) else {
                    continue;
                };
                if canonical.starts_with(&search_root) && canonical.is_file() {
                    candidate_files.push(canonical);
                }
            }
        } else {
            collect_searchable_files(&search_root, &mut candidate_files);
        }

        let mut modified_files = Vec::new();
        let mut total_replacements = 0usize;

        for file_path in candidate_files {
            let Ok(meta) = fs::symlink_metadata(&file_path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }

            let Ok(canonical_file) = fs::canonicalize(&file_path) else {
                continue;
            };
            if !canonical_file.starts_with(&allowed_root) {
                continue;
            }

            let Some(content) = read_searchable_text(&canonical_file) else {
                continue;
            };

            let (updated, count) = replace_in_text_content(
                &content,
                &query_chars,
                &replacement,
                options.case_sensitive,
                options.whole_word,
            );

            if count > 0 {
                fs::write(&canonical_file, updated.as_bytes()).map_err(|_| {
                    CommandError::new("IO_ERROR", "Gagal menulis hasil penggantian teks.")
                })?;
                if let Ok(rel_path) = to_relative_posix(&allowed_root, &canonical_file) {
                    modified_files.push(rel_path);
                }
                total_replacements += count;
            }
        }

        Ok(ReplaceWorkspaceResponse {
            modified_files,
            total_replacements,
        })
    })
    .await
    .map_err(|_| CommandError::new("IO_ERROR", "Gagal mengganti teks di workspace."))?
}
