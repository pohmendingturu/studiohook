use crate::workspace::{
    get_locked_workspace_root, validate_relative_subpath, AppState, CommandError, IGNORED_DIRS,
    MAX_FILE_BYTES,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use tree_sitter::{InputEdit, Language, Node, Parser, Point, Tree};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextEditDelta {
    pub start_byte: usize,
    pub old_end_byte: usize,
    pub new_end_byte: usize,
    pub start_row: usize,
    pub start_column: usize,
    pub old_end_row: usize,
    pub old_end_column: usize,
    pub new_end_row: usize,
    pub new_end_column: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentSymbolNode {
    pub name: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    pub start_line: usize,
    pub start_column: usize,
    pub end_line: usize,
    pub end_column: usize,
    pub children: Vec<DocumentSymbolNode>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSymbolResult {
    pub name: String,
    pub kind: String,
    pub file_path: String,
    pub line: usize,
    pub column: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

const MAX_SYMBOL_QUERY_CHARS: usize = 128;
const MAX_SYMBOL_RESULTS: usize = 200;
const MAX_SYMBOL_FILES_SCANNED: usize = 10_000;
const MAX_SYMBOL_DEPTH: usize = 32;

fn valid_symbol_query(query: &str) -> bool {
    let len = query.trim().chars().count();
    (1..=MAX_SYMBOL_QUERY_CHARS).contains(&len)
}

struct CachedSyntaxTree {
    language_key: &'static str,
    tree: Tree,
}

#[derive(Default)]
pub struct TreeSitterManager {
    parsers: HashMap<&'static str, Parser>,
    trees: HashMap<String, CachedSyntaxTree>,
}

impl TreeSitterManager {
    pub fn clear(&mut self) {
        self.trees.clear();
    }

    pub fn remove_document(&mut self, relative_path: &str) {
        self.trees.remove(relative_path);
    }

    pub fn parse_document(
        &mut self,
        relative_path: &str,
        content: &str,
        edits: Option<&[TextEditDelta]>,
    ) -> Result<Vec<DocumentSymbolNode>, CommandError> {
        let Some((language_key, language)) = resolve_language_for_path(relative_path) else {
            self.trees.remove(relative_path);
            return Ok(Vec::new());
        };

        if !self.parsers.contains_key(language_key) {
            let mut parser = Parser::new();
            parser.set_language(&language).map_err(|_| {
                CommandError::new(
                    "TREE_SITTER_ERROR",
                    "Gagal memuat grammar Tree-sitter untuk berkas ini.",
                )
            })?;
            self.parsers.insert(language_key, parser);
        }

        let parser = self.parsers.get_mut(language_key).ok_or_else(|| {
            CommandError::new(
                "TREE_SITTER_ERROR",
                "Parser Tree-sitter tidak tersedia di state.",
            )
        })?;

        let previous_tree = match (edits, self.trees.get_mut(relative_path)) {
            (Some(delta_list), Some(cached))
                if !delta_list.is_empty() && cached.language_key == language_key =>
            {
                for delta in delta_list {
                    let input_edit = InputEdit {
                        start_byte: delta.start_byte,
                        old_end_byte: delta.old_end_byte,
                        new_end_byte: delta.new_end_byte,
                        start_position: Point::new(delta.start_row, delta.start_column),
                        old_end_position: Point::new(delta.old_end_row, delta.old_end_column),
                        new_end_position: Point::new(delta.new_end_row, delta.new_end_column),
                    };
                    cached.tree.edit(&input_edit);
                }
                Some(&cached.tree)
            }
            _ => None,
        };

        let next_tree = parser.parse(content, previous_tree).ok_or_else(|| {
            CommandError::new(
                "TREE_SITTER_ERROR",
                "Gagal memproses pohon sintaks dokumen.",
            )
        })?;

        let symbols = extract_symbols_for_tree(language_key, &next_tree, content.as_bytes());

        self.trees.insert(
            relative_path.to_string(),
            CachedSyntaxTree {
                language_key,
                tree: next_tree,
            },
        );

        Ok(symbols)
    }
}

fn resolve_language_for_path(relative_path: &str) -> Option<(&'static str, Language)> {
    let ext = Path::new(relative_path)
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())?;

    match ext.as_str() {
        "rs" => Some(("rust", tree_sitter_rust::LANGUAGE.into())),
        "ts" | "mts" | "cts" => Some((
            "typescript",
            tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
        )),
        "tsx" => Some(("tsx", tree_sitter_typescript::LANGUAGE_TSX.into())),
        "js" | "jsx" | "mjs" | "cjs" => {
            Some(("javascript", tree_sitter_javascript::LANGUAGE.into()))
        }
        _ => None,
    }
}

fn extract_symbols_for_tree(
    language_key: &str,
    tree: &Tree,
    source: &[u8],
) -> Vec<DocumentSymbolNode> {
    let root = tree.root_node();
    match language_key {
        "rust" => collect_rust_symbols(root, source, false),
        "typescript" | "tsx" | "javascript" => collect_js_ts_symbols(root, source, false),
        _ => Vec::new(),
    }
}

fn collect_symbol_matches(
    symbols: &[DocumentSymbolNode],
    query: &str,
    file_path: &str,
    results: &mut Vec<WorkspaceSymbolResult>,
    limit: usize,
) {
    for symbol in symbols {
        if results.len() >= limit {
            return;
        }
        if symbol.name.to_lowercase().contains(query)
            || symbol
                .detail
                .as_deref()
                .is_some_and(|d| d.to_lowercase().contains(query))
        {
            results.push(WorkspaceSymbolResult {
                name: symbol.name.clone(),
                kind: symbol.kind.clone(),
                file_path: file_path.to_string(),
                line: symbol.start_line,
                column: symbol.start_column,
                detail: symbol.detail.clone(),
            });
        }
        collect_symbol_matches(&symbol.children, query, file_path, results, limit);
    }
}

#[allow(clippy::too_many_arguments)]
fn scan_symbol_files(
    root: &Path,
    directory: &Path,
    depth: usize,
    scanned: &mut usize,
    manager: &mut TreeSitterManager,
    query: &str,
    results: &mut Vec<WorkspaceSymbolResult>,
    limit: usize,
) -> Result<(), CommandError> {
    if depth > MAX_SYMBOL_DEPTH || *scanned >= MAX_SYMBOL_FILES_SCANNED || results.len() >= limit {
        return Ok(());
    }
    let entries = fs::read_dir(directory).map_err(|_| {
        CommandError::new(
            "SYMBOL_SEARCH_ERROR",
            "Gagal membaca berkas workspace untuk pencarian simbol.",
        )
    })?;
    for entry in entries {
        if *scanned >= MAX_SYMBOL_FILES_SCANNED || results.len() >= limit {
            break;
        }
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if IGNORED_DIRS.contains(&name) {
                continue;
            }
            scan_symbol_files(
                root,
                &path,
                depth + 1,
                scanned,
                manager,
                query,
                results,
                limit,
            )?;
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let Ok(relative) = path.strip_prefix(root) else {
            continue;
        };
        let Some(relative) = relative.to_str().map(|s| s.replace('\\', "/")) else {
            continue;
        };
        if resolve_language_for_path(&relative).is_none() {
            continue;
        }
        *scanned += 1;
        let Ok(metadata) = fs::metadata(&path) else {
            continue;
        };
        if metadata.len() > MAX_FILE_BYTES {
            continue;
        }
        let Ok(canonical) = fs::canonicalize(&path) else {
            continue;
        };
        if !canonical.starts_with(root) {
            continue;
        }
        let Ok(content) = fs::read_to_string(&canonical) else {
            continue;
        };
        let symbols = manager.parse_document(&relative, &content, None)?;
        collect_symbol_matches(&symbols, query, &relative, results, limit);
    }
    Ok(())
}

#[tauri::command]
pub async fn search_workspace_symbols(
    state: tauri::State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<WorkspaceSymbolResult>, CommandError> {
    let root = get_locked_workspace_root(&state)?;
    let query = query.trim().to_lowercase();
    if !valid_symbol_query(&query) {
        return Err(CommandError::new(
            "SYMBOL_QUERY_INVALID",
            "Query simbol harus berisi 1–128 karakter.",
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let root = fs::canonicalize(&root).map_err(|_| {
            CommandError::new(
                "WORKSPACE_UNAVAILABLE",
                "Workspace tidak tersedia untuk pencarian simbol.",
            )
        })?;
        let result_limit = limit.unwrap_or(100).clamp(1, MAX_SYMBOL_RESULTS);
        let mut manager = TreeSitterManager::default();
        let mut results = Vec::new();
        let mut scanned = 0;
        scan_symbol_files(
            &root,
            &root,
            0,
            &mut scanned,
            &mut manager,
            &query,
            &mut results,
            result_limit,
        )?;
        Ok(results)
    })
    .await
    .map_err(|_| CommandError::new("SYMBOL_SEARCH_ERROR", "Pencarian simbol gagal."))?
}

fn node_text(node: Node<'_>, source: &[u8]) -> Option<String> {
    node.utf8_text(source)
        .ok()
        .map(|raw| raw.trim().to_string())
        .filter(|text| !text.is_empty())
}

fn build_symbol(
    node: Node<'_>,
    name: String,
    kind: &str,
    detail: Option<String>,
    children: Vec<DocumentSymbolNode>,
) -> DocumentSymbolNode {
    let start = node.start_position();
    let end = node.end_position();
    DocumentSymbolNode {
        name,
        kind: kind.to_string(),
        detail,
        start_line: start.row + 1,
        start_column: start.column + 1,
        end_line: end.row + 1,
        end_column: end.column + 1,
        children,
    }
}

fn collect_rust_symbols(
    parent: Node<'_>,
    source: &[u8],
    in_type_container: bool,
) -> Vec<DocumentSymbolNode> {
    let mut symbols = Vec::new();
    let mut cursor = parent.walk();

    for child in parent.named_children(&mut cursor) {
        match child.kind() {
            "function_item" | "function_signature_item" => {
                if let Some(name) = child
                    .child_by_field_name("name")
                    .and_then(|n| node_text(n, source))
                {
                    let detail = child
                        .child_by_field_name("parameters")
                        .and_then(|n| node_text(n, source));
                    let kind = if in_type_container {
                        "method"
                    } else {
                        "function"
                    };
                    symbols.push(build_symbol(child, name, kind, detail, Vec::new()));
                }
            }
            "struct_item" => {
                if let Some(name) = child
                    .child_by_field_name("name")
                    .and_then(|n| node_text(n, source))
                {
                    symbols.push(build_symbol(child, name, "struct", None, Vec::new()));
                }
            }
            "enum_item" => {
                if let Some(name) = child
                    .child_by_field_name("name")
                    .and_then(|n| node_text(n, source))
                {
                    symbols.push(build_symbol(child, name, "enum", None, Vec::new()));
                }
            }
            "trait_item" => {
                if let Some(name) = child
                    .child_by_field_name("name")
                    .and_then(|n| node_text(n, source))
                {
                    let children = child
                        .child_by_field_name("body")
                        .map(|body| collect_rust_symbols(body, source, true))
                        .unwrap_or_default();
                    symbols.push(build_symbol(child, name, "trait", None, children));
                }
            }
            "impl_item" => {
                let type_name = child
                    .child_by_field_name("type")
                    .and_then(|n| node_text(n, source));
                let trait_name = child
                    .child_by_field_name("trait")
                    .and_then(|n| node_text(n, source));
                let label = match (trait_name, type_name) {
                    (Some(tr), Some(ty)) => Some(format!("{tr} for {ty}")),
                    (None, Some(ty)) => Some(ty),
                    _ => None,
                };
                if let Some(name) = label {
                    let children = child
                        .child_by_field_name("body")
                        .map(|body| collect_rust_symbols(body, source, true))
                        .unwrap_or_default();
                    symbols.push(build_symbol(child, name, "impl", None, children));
                }
            }
            "type_item" => {
                if let Some(name) = child
                    .child_by_field_name("name")
                    .and_then(|n| node_text(n, source))
                {
                    symbols.push(build_symbol(child, name, "type", None, Vec::new()));
                }
            }
            "const_item" | "static_item" => {
                if let Some(name) = child
                    .child_by_field_name("name")
                    .and_then(|n| node_text(n, source))
                {
                    symbols.push(build_symbol(child, name, "constant", None, Vec::new()));
                }
            }
            "mod_item" => {
                if let Some(name) = child
                    .child_by_field_name("name")
                    .and_then(|n| node_text(n, source))
                {
                    let children = child
                        .child_by_field_name("body")
                        .map(|body| collect_rust_symbols(body, source, false))
                        .unwrap_or_default();
                    symbols.push(build_symbol(child, name, "module", None, children));
                }
            }
            "macro_definition" => {
                if let Some(name) = child
                    .child_by_field_name("name")
                    .and_then(|n| node_text(n, source))
                {
                    symbols.push(build_symbol(
                        child,
                        format!("{name}!"),
                        "function",
                        None,
                        Vec::new(),
                    ));
                }
            }
            _ => {}
        }
    }

    symbols
}

fn collect_js_ts_symbols(
    parent: Node<'_>,
    source: &[u8],
    in_class_container: bool,
) -> Vec<DocumentSymbolNode> {
    let mut symbols = Vec::new();
    let mut cursor = parent.walk();

    for child in parent.named_children(&mut cursor) {
        if child.kind() == "export_statement" {
            if let Some(decl) = child.child_by_field_name("declaration") {
                collect_single_js_ts_node(decl, source, in_class_container, &mut symbols);
            }
            continue;
        }
        collect_single_js_ts_node(child, source, in_class_container, &mut symbols);
    }

    symbols
}

fn collect_single_js_ts_node(
    node: Node<'_>,
    source: &[u8],
    in_class_container: bool,
    symbols: &mut Vec<DocumentSymbolNode>,
) {
    match node.kind() {
        "function_declaration" | "generator_function_declaration" | "function_signature" => {
            if let Some(name) = node
                .child_by_field_name("name")
                .and_then(|n| node_text(n, source))
            {
                let detail = node
                    .child_by_field_name("parameters")
                    .and_then(|n| node_text(n, source));
                symbols.push(build_symbol(node, name, "function", detail, Vec::new()));
            }
        }
        "class_declaration" | "abstract_class_declaration" => {
            if let Some(name) = node
                .child_by_field_name("name")
                .and_then(|n| node_text(n, source))
            {
                let children = node
                    .child_by_field_name("body")
                    .map(|body| collect_js_ts_symbols(body, source, true))
                    .unwrap_or_default();
                symbols.push(build_symbol(node, name, "class", None, children));
            }
        }
        "method_definition" | "abstract_method_signature" | "method_signature" => {
            if let Some(name) = node
                .child_by_field_name("name")
                .and_then(|n| node_text(n, source))
            {
                let detail = node
                    .child_by_field_name("parameters")
                    .and_then(|n| node_text(n, source));
                symbols.push(build_symbol(node, name, "method", detail, Vec::new()));
            }
        }
        "interface_declaration" => {
            if let Some(name) = node
                .child_by_field_name("name")
                .and_then(|n| node_text(n, source))
            {
                symbols.push(build_symbol(node, name, "interface", None, Vec::new()));
            }
        }
        "type_alias_declaration" => {
            if let Some(name) = node
                .child_by_field_name("name")
                .and_then(|n| node_text(n, source))
            {
                symbols.push(build_symbol(node, name, "type", None, Vec::new()));
            }
        }
        "enum_declaration" => {
            if let Some(name) = node
                .child_by_field_name("name")
                .and_then(|n| node_text(n, source))
            {
                symbols.push(build_symbol(node, name, "enum", None, Vec::new()));
            }
        }
        "lexical_declaration" | "variable_declaration" => {
            let is_const = node
                .child(0)
                .and_then(|kw| node_text(kw, source))
                .as_deref()
                == Some("const");

            let mut decl_cursor = node.walk();
            for item in node.named_children(&mut decl_cursor) {
                if item.kind() != "variable_declarator" {
                    continue;
                }
                let Some(name) = item
                    .child_by_field_name("name")
                    .and_then(|n| node_text(n, source))
                else {
                    continue;
                };

                let value_node = item.child_by_field_name("value");
                let is_callable = value_node
                    .map(|val| {
                        matches!(
                            val.kind(),
                            "arrow_function" | "function_expression" | "function"
                        )
                    })
                    .unwrap_or(false);

                if is_callable {
                    let detail = value_node
                        .and_then(|val| val.child_by_field_name("parameters"))
                        .and_then(|n| node_text(n, source));
                    symbols.push(build_symbol(item, name, "function", detail, Vec::new()));
                } else if !in_class_container {
                    let kind = if is_const { "constant" } else { "variable" };
                    symbols.push(build_symbol(item, name, kind, None, Vec::new()));
                }
            }
        }
        _ => {}
    }
}

#[tauri::command]
pub async fn parse_document_outline(
    state: tauri::State<'_, AppState>,
    file_path: String,
    content: String,
    edits: Option<Vec<TextEditDelta>>,
) -> Result<Vec<DocumentSymbolNode>, CommandError> {
    let _ = get_locked_workspace_root(&state)?;
    let rel_path = validate_relative_subpath(&file_path)?;
    let normalized_path = rel_path.to_string_lossy().replace('\\', "/");

    let mut manager = state.tree_sitter.lock().map_err(|_| {
        CommandError::new(
            "STATE_LOCK_ERROR",
            "Gagal mengakses state parser Tree-sitter.",
        )
    })?;

    manager.parse_document(&normalized_path, &content, edits.as_deref())
}

#[tauri::command]
pub fn close_document_outline(
    state: tauri::State<'_, AppState>,
    file_path: String,
) -> Result<(), CommandError> {
    let normalized_path = file_path.trim().replace('\\', "/");
    let mut manager = state.tree_sitter.lock().map_err(|_| {
        CommandError::new(
            "STATE_LOCK_ERROR",
            "Gagal mengakses state parser Tree-sitter.",
        )
    })?;
    manager.remove_document(&normalized_path);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_workspace_symbol_queries() {
        assert!(valid_symbol_query("main"));
        assert!(valid_symbol_query(&"x".repeat(MAX_SYMBOL_QUERY_CHARS)));
        assert!(!valid_symbol_query("  "));
        assert!(!valid_symbol_query(&"x".repeat(MAX_SYMBOL_QUERY_CHARS + 1)));
    }

    #[test]
    fn extracts_rust_symbols_and_incremental_edits() {
        let mut manager = TreeSitterManager::default();
        let initial_code = "pub struct Config {\n    port: u16,\n}\n\nimpl Config {\n    pub fn new() -> Self {\n        Self { port: 8080 }\n    }\n}\n";
        let symbols = manager
            .parse_document("src/config.rs", initial_code, None)
            .expect("should parse rust source");

        assert_eq!(symbols.len(), 2);
        assert_eq!(symbols[0].name, "Config");
        assert_eq!(symbols[0].kind, "struct");
        assert_eq!(symbols[1].name, "Config");
        assert_eq!(symbols[1].kind, "impl");
        assert_eq!(symbols[1].children.len(), 1);
        assert_eq!(symbols[1].children[0].name, "new");
        assert_eq!(symbols[1].children[0].kind, "method");

        let appended = "\npub fn start_server() {}\n";
        let updated_code = format!("{initial_code}{appended}");
        let start_byte = initial_code.len();
        let delta = TextEditDelta {
            start_byte,
            old_end_byte: start_byte,
            new_end_byte: updated_code.len(),
            start_row: 9,
            start_column: 0,
            old_end_row: 9,
            old_end_column: 0,
            new_end_row: 11,
            new_end_column: 0,
        };

        let updated_symbols = manager
            .parse_document("src/config.rs", &updated_code, Some(&[delta]))
            .expect("should incrementally parse rust source");
        assert_eq!(updated_symbols.len(), 3);
        assert_eq!(updated_symbols[2].name, "start_server");
        assert_eq!(updated_symbols[2].kind, "function");
    }

    #[test]
    fn extracts_typescript_symbols() {
        let mut manager = TreeSitterManager::default();
        let ts_code = "export interface User {\n  id: string;\n}\n\nexport const buildUser = (id: string): User => ({ id });\n";
        let symbols = manager
            .parse_document("src/user.ts", ts_code, None)
            .expect("should parse typescript source");

        assert_eq!(symbols.len(), 2);
        assert_eq!(symbols[0].name, "User");
        assert_eq!(symbols[0].kind, "interface");
        assert_eq!(symbols[1].name, "buildUser");
        assert_eq!(symbols[1].kind, "function");
    }
}
