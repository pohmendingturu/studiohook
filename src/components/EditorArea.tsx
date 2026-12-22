import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  acceptCompletion,
  autocompletion,
  Completion,
  CompletionContext,
  CompletionResult,
  completionStatus,
  snippet,
  snippetCompletion,
} from '@codemirror/autocomplete';
import { css } from '@codemirror/lang-css';
import { javascript } from '@codemirror/lang-javascript';
import { json, jsonParseLinter } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { rust } from '@codemirror/lang-rust';
import {
  foldAll,
  HighlightStyle,
  indentUnit,
  LanguageDescription,
  StreamLanguage,
  syntaxHighlighting,
  syntaxTree,
  unfoldAll,
} from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { Diagnostic, forceLinting, lintGutter, linter } from '@codemirror/lint';
import {
  ChangeSpec,
  Compartment,
  EditorSelection,
  EditorState,
  Extension,
  Prec,
  StateEffect,
  StateField,
  Text,
  Transaction,
} from '@codemirror/state';
import {
  EditorView,
  hoverTooltip,
  keymap,
  showTooltip,
  Tooltip,
  ViewUpdate,
  ViewPlugin,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { basicSetup } from 'codemirror';
import { closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel, replaceAll, replaceNext, searchKeymap } from '@codemirror/search';
import { Braces, ChevronRight, Command, FilePlus2, FolderOpen, Pin, Save, Server, Settings, Terminal, PanelLeft, X } from 'lucide-react';
import studiohookLogo from '../assets/studiohook-logo.svg';
import MetallicPaint from './MetallicPaint';
import GradientWaves from './GradientWaves';
import {
  AppSettings,
  DocumentSymbolNode,
  lspCompletion,
  lspDefinition,
  LspDiagnosticItem,
  LspStartStatus,
  LspLocation,
  lspHover,
  TextEditDelta,
  WorkspaceSession,
  WorkspaceSessionTab,
} from '../lib/ipc';
import { GruvboxFileIcon } from './GruvboxFileIcon';
import { ExternalDiffModal } from './ExternalDiffModal';
import { SaveMode } from './SideBar';
import { ThemePreference } from './TitleBar';
import { CompletionDatum, getEmmetCompletions, getLanguageCompletions, getMarkupAttributeCompletions, normalizeSnippetTemplate } from '../lib/completionData';
import { autoRenameTag } from '../lib/autoRenameTag';

export interface OpenDocumentTab {
  path: string;
  name: string;
  language: string;
  content: string;
  isDirty: boolean;
}

export type EditorFileConflict =
  | { kind: 'modified' }
  | { kind: 'deleted' }
  | { kind: 'renamed'; toPath: string };

export type EditorConflictAction =
  | 'reload'
  | 'keep-local'
  | 'restore'
  | 'close'
  | 'load-renamed';

export interface EditorJumpTarget {
  path: string;
  line: number;
  column: number;
  nonce: number;
}

export interface EditorActionRequest {
  id: number;
  type: 'show-hover' | 'fold-all' | 'unfold-all';
}

interface EditorAreaProps {
  splitOrientation: 'horizontal' | 'vertical' | null;
  activePaneId: 'primary' | 'secondary';
  secondaryTabPath: string | null;
  onSetActivePaneId: (value: 'primary' | 'secondary') => void;
  onSetSecondaryTabPath: (value: string | null) => void;
  workspacePath: string | null;
  tabs: OpenDocumentTab[];
  pinnedTabPaths: ReadonlySet<string>;
  activeTabPath: string | null;
  skipEditorFocusPath?: string | null;
  themePreference: ThemePreference;
  editorSettings: AppSettings['editor'];
  saveMode: SaveMode;
  conflict: EditorFileConflict | null;
  externalDiff: {
    path: string;
    localContent: string;
    diskContent: string | null;
    error: string | null;
  } | null;
  diagnostics: LspDiagnosticItem[];
  lspStatusesByPath: Record<string, LspStartStatus>;
  onLspRequestError: (path: string, message: string) => void;
  symbols: DocumentSymbolNode[];
  jumpTarget: EditorJumpTarget | null;
  actionRequest?: EditorActionRequest | null;
  editorNotice: { id: number; message: string } | null;
  pathMigrations: {
    migrations: Array<{
      fromPath: string;
      toPath: string;
      savedContent?: string;
    }>;
    nonce: number;
  } | null;
  sessionRestore: {
    workspacePath: string;
    session: WorkspaceSession;
    nonce: number;
  } | null;
  onSessionPositionsChange: (positions: WorkspaceSessionTab[]) => void;
  onDismissEditorNotice: (id: number) => void;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onTogglePinTab: (path: string) => void;
  onCloseOtherTabs: (keepPath: string) => void;
  onCloseAllTabs: () => void;
  onDirtyChange: (path: string, isDirty: boolean) => void;
  onDocumentChange: (
    path: string,
    content: string,
    edits: TextEditDelta[],
  ) => void;
  onSaveTab: (path: string, content: string) => void;
  onResolveConflict: (path: string, action: EditorConflictAction) => void;
  onOpenExternalDiff: (path: string) => void;
  onCloseExternalDiff: () => void;
  onSaveConflictCopy: (path: string) => void;
  onCursorChange: (line: number, column: number) => void;
  onJumpToLocation: (filePath: string, line: number, column: number) => void;
  onShowDefinitionLocations: (locations: LspLocation[]) => void;
  onOpenWorkspace: () => void;
  recentProjects: Array<{ name: string; path: string }>;
  onOpenRecentProject: (path: string) => void;
  onCreateWelcomeFile: () => void;
  onOpenWelcomeTerminal: () => void;
  onOpenWelcomeSettings: () => void;
  onOpenWelcomePalette: () => void;
  onToggleWelcomeSidebar: () => void;
}

interface EditorContextMenuState {
  x: number;
  y: number;
  kind: 'editor' | 'tab';
  tabPath: string;
}

interface ResolvedLanguageExtension {
  extension: Extension;
  pendingDescription: LanguageDescription | null;
}

const UTF8_ENCODER = new TextEncoder();
const setLspHoverTooltipEffect = StateEffect.define<Tooltip | null>();

const lspHoverTooltipField = StateField.define<Tooltip | null>({
  create() {
    return null;
  },
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setLspHoverTooltipEffect)) {
        return effect.value;
      }
    }
    if (tr.docChanged || tr.selection) {
      return null;
    }
    return value;
  },
  provide: (field) => showTooltip.from(field),
});

const HTML5_BOILERPLATE_TEMPLATE = [
  '<!DOCTYPE html>',
  '<html lang="${1:en}">',
  '<head>',
  '  <meta charset="UTF-8">',
  '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
  '  <title>${2:Document}</title>',
  '</head>',
  '<body>',
  '  ${}',
  '</body>',
  '</html>',
].join('\n');

const HTML5_BOILERPLATE_PREVIEW = [
  '<!DOCTYPE html>',
  '<html lang="en">',
  '<head>',
  '  <meta charset="UTF-8">',
  '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
  '  <title>Document</title>',
  '</head>',
  '<body>',
  '  ',
  '</body>',
  '</html>',
].join('\n');

function isHtmlFilePath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return (
    lower.endsWith('.html') ||
    lower.endsWith('.htm') ||
    lower.endsWith('.xhtml')
  );
}

function isEnvFileName(fileName: string): boolean {
  const name = fileName.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  return name === '.env' || name.startsWith('.env.');
}

const envLanguage = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match(/^export\b(?=\s)/)) return 'keyword';
    if (stream.match(/^[A-Za-z_][A-Za-z0-9_.-]*(?=\s*=)/)) return 'propertyName';
    if (stream.match(/^=/)) return 'operator';
    if (stream.match(/^\$\{[^}\r\n]+\}|^\$[A-Za-z_][A-Za-z0-9_]*/)) {
      return 'variableName';
    }
    if (stream.match(/^#[^\r\n]*/)) return 'comment';
    const first = stream.peek();
    if (first === '"' || first === "'" || first === '`') {
      const quote = stream.next();
      let escaped = false;
      while (!stream.eol()) {
        const character = stream.next();
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === quote) break;
      }
      return 'string';
    }
    if (stream.match(/^(?:true|false)\b/)) return 'bool';
    if (stream.match(/^-?\d+(?:\.\d+)?\b/)) return 'number';
    stream.next();
    return null;
  },
});

const voidHtmlTags = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr',
]);

function autoCloseMarkupTags(fileName: string): Extension {
  if (!isMarkupFileName(fileName)) return [];
  const isHtml = /\.(?:html?|xhtml|svg)$/i.test(fileName);
  return EditorView.inputHandler.of((view, from, to, text) => {
    if (view.composing || from !== to || text !== '>') return false;
    const base = view.state.update({ changes: { from, to, insert: text }, userEvent: 'input.type' });
    const head = base.state.selection.main.head;
    const before = base.state.doc.sliceString(0, head);
    const opening = /<([A-Za-z][\w:.-]*)\b([^<>]*)>$/.exec(before);
    if (!opening) return false;
    const isJsxLike = /\.(?:jsx|tsx)$/i.test(fileName);
    const openingStart = opening.index ?? 0;
    if (isJsxLike && openingStart > 0 && /[\w$)\]]/.test(before[openingStart - 1])) return false;
    const name = opening[1];
    const tail = opening[2];
    if (/\/\s*$/.test(tail) || (isHtml && voidHtmlTags.has(name.toLowerCase()))) return false;
    const after = base.state.doc.sliceString(head);
    if (after.toLowerCase().startsWith(`</${name.toLowerCase()}>`)) return false;
    view.dispatch([
      base,
      base.state.update({
        changes: { from: head, to: head, insert: `</${name}>` },
        selection: { anchor: head },
        userEvent: 'input.complete',
      }),
    ]);
    return true;
  });
}

function isMarkupFileName(fileName: string): boolean {
  const name = fileName.toLowerCase();
  return /\.(?:html?|xhtml|xml|svg|jsx|tsx)$/.test(name);
}

function isMarkupTagNamePosition(state: EditorState, position: number): boolean {
  const line = state.doc.lineAt(position);
  const beforeCursor = line.text.slice(0, position - line.from);
  const openTagStart = beforeCursor.lastIndexOf('<');
  if (openTagStart < 0 || openTagStart < beforeCursor.lastIndexOf('>')) return false;
  return /^\/?[A-Za-z0-9:_-]*$/.test(beforeCursor.slice(openTagStart + 1));
}

function getMarkupTagAtPosition(state: EditorState, position: number): string | null {
  const line = state.doc.lineAt(position);
  const beforeCursor = line.text.slice(0, position - line.from);
  const openTagStart = beforeCursor.lastIndexOf('<');
  if (openTagStart < 0 || openTagStart < beforeCursor.lastIndexOf('>')) return null;
  const content = beforeCursor.slice(openTagStart + 1);
  const match = /^([A-Za-z][\w:.-]*)(?:\s+[^<>]*)?$/.exec(content);
  if (!match) return null;
  const attributes = content.slice(match[1].length);
  const quoteCount = (attributes.match(/["']/g) ?? []).length;
  return quoteCount % 2 === 0 ? match[1] : null;
}

function supportsAutoRenameTag(fileName: string): boolean {
  return /\.(?:html?|xhtml|xml|svg)$/i.test(fileName);
}

function isInsideNonHtmlBlock(docTextBefore: string): boolean {
  const lower = docTextBefore.toLowerCase();

  const lastCommentOpen = lower.lastIndexOf('<!--');
  const lastCommentClose = lower.lastIndexOf('-->');
  if (lastCommentOpen > lastCommentClose) return true;

  const isUnclosedRawBlock = (tagName: string): boolean => {
    const openIdx = lower.lastIndexOf(`<${tagName}`);
    if (openIdx === -1) return false;
    const nextChar = lower[openIdx + tagName.length + 1];
    if (
      nextChar !== undefined &&
      nextChar !== '>' &&
      nextChar !== ' ' &&
      nextChar !== '\t' &&
      nextChar !== '\n' &&
      nextChar !== '\r' &&
      nextChar !== '/'
    ) {
      return false;
    }
    const closeIdx = lower.lastIndexOf(`</${tagName}`);
    if (closeIdx > openIdx) return false;
    return lower.indexOf('>', openIdx) !== -1;
  };

  return isUnclosedRawBlock('script') || isUnclosedRawBlock('style');
}

function matchHtmlBoilerplateTrigger(
  doc: Text,
  pos: number,
): { from: number; to: number; text: string } | null {
  const line = doc.lineAt(pos);
  const before = doc.sliceString(line.from, pos);
  const match = /(?:^|\s)(!|html:5)$/.exec(before);
  if (!match) return null;

  const token = match[1];
  const from = pos - token.length;
  const docBefore = doc.sliceString(0, from);
  if (isInsideNonHtmlBlock(docBefore)) return null;

  return { from, to: pos, text: token };
}

function createHtmlBoilerplateInfoDom(): Node {
  const pre = document.createElement('pre');
  pre.textContent = HTML5_BOILERPLATE_PREVIEW;
  pre.style.margin = '0';
  pre.style.padding = '4px 6px';
  pre.style.fontFamily = "'JetBrains Mono', 'Fira Code', 'Source Code Pro', monospace";
  pre.style.fontSize = '13px';
  pre.style.lineHeight = '1.45';
  pre.style.whiteSpace = 'pre';
  pre.style.color = 'var(--gb-fg)';
  return pre;
}

function utf8ByteLength(value: string): number {
  return UTF8_ENCODER.encode(value).length;
}

function utf16OffsetToUtf8Metrics(
  doc: Text,
  offset: number,
): { byte: number; row: number; column: number } {
  const safeOffset = Math.max(0, Math.min(offset, doc.length));
  const line = doc.lineAt(safeOffset);
  const row = line.number - 1;
  const column = utf8ByteLength(doc.sliceString(line.from, safeOffset));
  const byte = utf8ByteLength(doc.sliceString(0, safeOffset));
  return { byte, row, column };
}

function findEnclosingSymbolChain(
  symbols: DocumentSymbolNode[],
  line: number,
): string[] {
  for (const symbol of symbols) {
    if (line >= symbol.startLine && line <= symbol.endLine) {
      const nested = findEnclosingSymbolChain(symbol.children, line);
      return [symbol.name, ...nested];
    }
  }
  return [];
}

function selectCurrentLineCommand(view: EditorView): boolean {
  const doc = view.state.doc;
  const ranges = view.state.selection.ranges.map((range) => {
    const startLine = doc.lineAt(range.from);
    const endLine = doc.lineAt(range.to);
    const isFullLineSelection =
      range.from === startLine.from &&
      range.to === (endLine.number < doc.lines ? endLine.to + 1 : endLine.to);

    if (isFullLineSelection && endLine.number < doc.lines) {
      const nextLine = doc.line(endLine.number + 1);
      const nextTo = nextLine.number < doc.lines ? nextLine.to + 1 : nextLine.to;
      return EditorSelection.range(startLine.from, nextTo);
    }

    const to = endLine.number < doc.lines ? endLine.to + 1 : endLine.to;
    return EditorSelection.range(startLine.from, to);
  });

  view.dispatch({
    selection: EditorSelection.create(ranges, view.state.selection.mainIndex),
    scrollIntoView: true,
  });
  return true;
}

function indentSelectionCommand(view: EditorView): boolean {
  const { state } = view;
  const { doc, selection } = state;
  const indentation = ' '.repeat(state.tabSize);

  if (selection.ranges.length === 1 && selection.main.empty) {
    const pos = selection.main.head;
    view.dispatch({
      changes: { from: pos, to: pos, insert: indentation },
      selection: EditorSelection.cursor(pos + indentation.length),
      scrollIntoView: true,
    });
    return true;
  }

  const lineNumbers = new Set<number>();
  for (const range of selection.ranges) {
    const startLine = doc.lineAt(range.from).number;
    const endPos =
      !range.empty && range.to > range.from && doc.lineAt(range.to).from === range.to
        ? range.to - 1
        : range.to;
    const endLine = doc.lineAt(endPos).number;
    for (let ln = startLine; ln <= endLine; ln += 1) {
      lineNumbers.add(ln);
    }
  }

  const changes: ChangeSpec[] = Array.from(lineNumbers)
    .sort((a, b) => a - b)
    .map((ln) => {
      const line = doc.line(ln);
      return { from: line.from, insert: indentation };
    });

  view.dispatch({
    changes,
    scrollIntoView: true,
  });
  return true;
}

function outdentSelectionCommand(view: EditorView): boolean {
  const { state } = view;
  const { doc, selection } = state;
  const indentation = ' '.repeat(state.tabSize);

  const lineNumbers = new Set<number>();
  for (const range of selection.ranges) {
    const startLine = doc.lineAt(range.from).number;
    const endPos =
      !range.empty && range.to > range.from && doc.lineAt(range.to).from === range.to
        ? range.to - 1
        : range.to;
    const endLine = doc.lineAt(endPos).number;
    for (let ln = startLine; ln <= endLine; ln += 1) {
      lineNumbers.add(ln);
    }
  }

  const changes: ChangeSpec[] = [];
  for (const ln of Array.from(lineNumbers).sort((a, b) => a - b)) {
    const line = doc.line(ln);
    const text = line.text;
    let removeCount = 0;
    if (text.startsWith('\t')) {
      removeCount = 1;
    } else if (text.startsWith(indentation)) {
      removeCount = indentation.length;
    } else if (text.startsWith(' ')) {
      removeCount = 1;
    }
    if (removeCount > 0) {
      changes.push({ from: line.from, to: line.from + removeCount, insert: '' });
    }
  }

  if (changes.length === 0) return true;
  view.dispatch({
    changes,
    scrollIntoView: true,
  });
  return true;
}

const gruvboxHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.controlKeyword], color: 'var(--gb-red)' },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
    color: 'var(--gb-green)',
  },
  { tag: [tags.typeName, tags.className, tags.namespace], color: 'var(--gb-yellow)' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--gb-green)' },
  { tag: [tags.number, tags.bool, tags.atom], color: 'var(--gb-purple)' },
  { tag: [tags.variableName], color: 'var(--gb-fg)' },
  { tag: [tags.definition(tags.variableName), tags.propertyName], color: 'var(--gb-blue)' },
  { tag: [tags.operator, tags.punctuation], color: 'var(--gb-orange-warm)' },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment],
    color: 'var(--gb-fg-muted)',
  },
  { tag: [tags.heading], color: 'var(--gb-green)', fontWeight: '600' },
  { tag: [tags.tagName], color: 'var(--gb-orange-warm)' },
  { tag: [tags.attributeName], color: 'var(--gb-yellow)' },
]);

function getStaticLanguageExtension(fileName: string): Extension | null {
  const lower = fileName.toLowerCase();
  if (isEnvFileName(fileName)) return envLanguage;
  if (lower.endsWith('.tsx')) return javascript({ typescript: true, jsx: true });
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) {
    return javascript({ typescript: true, jsx: false });
  }
  if (lower.endsWith('.jsx')) return javascript({ typescript: false, jsx: true });
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return javascript({ typescript: false, jsx: false });
  }
  if (lower.endsWith('.rs')) return rust();
  if (lower.endsWith('.css')) return css();
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) return json();
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
    return markdown({ codeLanguages: languages });
  }
  return null;
}

function getFallbackLanguageExtension(fileName: string): Extension {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.scss')) return css();
  return [];
}

function resolveInitialLanguageExtension(
  fileName: string,
): ResolvedLanguageExtension {
  const staticExtension = getStaticLanguageExtension(fileName);
  if (staticExtension !== null) {
    return {
      extension: staticExtension,
      pendingDescription: null,
    };
  }

  const matched = LanguageDescription.matchFilename(languages, fileName);
  if (!matched) {
    return {
      extension: getFallbackLanguageExtension(fileName),
      pendingDescription: null,
    };
  }

  if (matched.support) {
    return {
      extension: matched.support,
      pendingDescription: null,
    };
  }

  return {
    extension: getFallbackLanguageExtension(fileName),
    pendingDescription: matched,
  };
}

function getThemeExtension(): Extension {
  const bg = 'var(--surface-editor)';
  return [
    EditorView.theme(
      {
        '&': {
          backgroundColor: bg,
          color: 'var(--gb-fg)',
        },
        '.cm-gutters': {
          backgroundColor: bg,
          color: 'var(--gb-fg-muted)',
        },
        '.cm-tooltip.cm-tooltip-hover': {
          backgroundColor: 'var(--surface-sidebar)',
          border: '1px solid var(--gb-bg2)',
          color: 'var(--gb-fg)',
          borderRadius: '6px',
          padding: '6px 10px',
          maxWidth: '480px',
          maxHeight: '220px',
          overflow: 'auto',
          fontFamily: "'JetBrains Mono', 'Fira Code', 'Source Code Pro', monospace",
          fontSize: '13px',
          lineHeight: '1.5',
          whiteSpace: 'pre-wrap',
        },
        '.cm-tooltip.cm-tooltip-autocomplete': {
          backgroundColor: 'var(--surface-sidebar)',
          border: '1px solid var(--gb-bg2)',
          color: 'var(--gb-fg)',
          borderRadius: '6px',
        },
        '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
          backgroundColor: 'var(--surface-hover)',
          color: 'var(--gb-fg-bright)',
        },
      },
      { dark: true },
    ),
    syntaxHighlighting(gruvboxHighlightStyle),
  ];
}

function getEditorSettingsExtension(
  settings: AppSettings['editor'],
  fileName: string,
): Extension {
  const fontFamily = `'${settings.fontFamily}', 'Fira Code', 'Source Code Pro', monospace`;
  const ligatureValue = settings.ligatures ? 'normal' : 'none';
  const featureSettings = settings.ligatures
    ? '"liga" 1, "calt" 1'
    : '"liga" 0, "calt" 0';

  return [
    EditorState.tabSize.of(settings.tabSize),
    indentUnit.of(' '.repeat(settings.tabSize)),
    settings.wordWrap ? EditorView.lineWrapping : [],
    autoCloseMarkupTags(fileName),
    settings.autoRenameTag && supportsAutoRenameTag(fileName) ? autoRenameTag() : [],
    EditorView.theme({
      '&': {
        fontFamily,
        fontSize: `${settings.fontSize}px`,
        fontVariantLigatures: ligatureValue,
        fontFeatureSettings: featureSettings,
      },
      '.cm-scroller': {
        fontFamily: `${fontFamily} !important`,
        fontVariantLigatures: ligatureValue,
        fontFeatureSettings: featureSettings,
      },
      '.cm-content': {
        fontVariantLigatures: ligatureValue,
        fontFeatureSettings: featureSettings,
      },
    }),
  ];
}

function mapLspDiagnosticsToCodeMirror(
  doc: Text,
  items: LspDiagnosticItem[],
): Diagnostic[] {
  const result: Diagnostic[] = [];
  for (const item of items) {
    const startLineNum = Math.min(Math.max(1, item.startLine), doc.lines);
    const startLineObj = doc.line(startLineNum);
    const from = Math.min(
      startLineObj.from + Math.max(0, item.startColumn - 1),
      startLineObj.to,
    );

    const endLineNum = Math.min(
      Math.max(startLineNum, item.endLine),
      doc.lines,
    );
    const endLineObj = doc.line(endLineNum);
    let to = Math.min(
      endLineObj.from + Math.max(0, item.endColumn - 1),
      endLineObj.to,
    );
    if (to <= from && from < doc.length) {
      to = Math.min(from + 1, doc.length);
    }

    result.push({
      from,
      to,
      severity: item.severity,
      message: item.message,
      source: item.source,
    });
  }
  return result;
}

function lspCompletionFailureMessage(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return 'Permintaan auto-completion gagal.';
  }
  const code = error.code;
  if (code === 'LSP_REQUEST_TIMEOUT') {
    return 'Server bahasa tidak merespons auto-completion dalam 5 detik.';
  }
  if (code === 'LSP_DISCONNECTED') {
    return 'Koneksi ke server bahasa terputus saat auto-completion.';
  }
  if (code === 'LSP_UNSUPPORTED_CAPABILITY') {
    return 'Server bahasa aktif tidak menyediakan auto-completion.';
  }
  return 'Permintaan auto-completion gagal pada server bahasa.';
}

function EditorMinimap({
  view,
  activePath,
  diagnostics,
  refreshRef,
}: {
  view: EditorView | null;
  activePath: string | null;
  diagnostics: LspDiagnosticItem[];
  refreshRef: { current: (() => void) | null };
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !view) return;
    const scroller = view.scrollDOM;
    let frameId: number | null = null;
    let dragPointerId: number | null = null;
    let dragOffset = 0;

    const draw = () => {
      frameId = null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const pixelWidth = Math.round(rect.width * dpr);
      const pixelHeight = Math.round(rect.height * dpr);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      const context = canvas.getContext('2d');
      if (!context) return;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, rect.width, rect.height);

      const styles = getComputedStyle(canvas);
      const muted = styles.getPropertyValue('--gb-fg-muted').trim();
      const green = styles.getPropertyValue('--gb-green').trim();
      const yellow = styles.getPropertyValue('--gb-yellow').trim();
      const blue = styles.getPropertyValue('--gb-blue').trim();
      const orange = styles.getPropertyValue('--rh-orange').trim();
      const doc = view.state.doc;
      const lineCount = doc.lines;
      const rowHeight = 3.8;
      const fontSize = 4.2;
      const maxWidth = Math.max(1, rect.width - 8);
      const scrollRange = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const contentHeight = lineCount * rowHeight;
      const contentOverflow = Math.max(0, contentHeight - rect.height);
      const contentOffset = scrollRange > 0
        ? (scroller.scrollTop / scrollRange) * contentOverflow
        : 0;
      const firstVisibleLine = Math.max(1, Math.floor(contentOffset / rowHeight) + 1);
      const lastVisibleLine = Math.min(
        lineCount,
        Math.ceil((contentOffset + rect.height) / rowHeight) + 1,
      );

      context.font = `${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      context.textBaseline = 'top';
      for (let lineNumber = firstVisibleLine; lineNumber <= lastVisibleLine; lineNumber += 1) {
        const text = doc.line(lineNumber).text.trim();
        if (!text) continue;
        const y = (lineNumber - 1) * rowHeight - contentOffset;
        if (y < -rowHeight || y > rect.height) continue;
        const maxCharacters = Math.max(1, Math.floor(maxWidth / (fontSize * 0.62)));
        const preview = text.slice(0, maxCharacters);
        const isComment = /^(\/\/|#|\/\*|<!--)/.test(text);
        const color = isComment
          ? muted
          : /["'`]/.test(text)
            ? green
            : /\b(const|let|var|function|return|class|def|fn|pub|if|else|for|while|import|export|async|await)\b/.test(text)
              ? orange || yellow
              : /[{}()[\];]/.test(text)
                ? blue
                : yellow;
        context.globalAlpha = isComment ? 0.55 : 0.82;
        context.fillStyle = color || muted;
        context.fillText(preview, 4, y, maxWidth);
      }
      context.globalAlpha = 1;

      const minUsefulScrollRange = Math.max(24, scroller.clientHeight * 0.1);
      const viewportRatio = scroller.clientHeight / Math.max(1, scroller.scrollHeight);
      if (scrollRange > minUsefulScrollRange && viewportRatio < 0.9) {
        const viewportHeight = Math.max(14, Math.min(rect.height, (scroller.clientHeight / Math.max(1, scroller.scrollHeight)) * rect.height));
        const viewportTop = (scroller.scrollTop / scrollRange) * Math.max(0, rect.height - viewportHeight);
        context.fillStyle = styles.getPropertyValue('--gb-fg-bright').trim() || muted;
        context.globalAlpha = 0.12;
        context.fillRect(0, viewportTop, rect.width, viewportHeight);
        context.globalAlpha = 0.58;
        context.strokeStyle = orange || yellow;
        context.lineWidth = 1;
        context.strokeRect(0.5, viewportTop + 0.5, Math.max(0, rect.width - 1), Math.max(0, viewportHeight - 1));
      }

      for (const diagnostic of diagnostics) {
        if (diagnostic.severity !== 'error' && diagnostic.severity !== 'warning') continue;
        const y = (diagnostic.startLine - 1) * rowHeight - contentOffset;
        if (y < 0 || y >= rect.height) continue;
        context.globalAlpha = 1;
        context.fillStyle = diagnostic.severity === 'error'
          ? styles.getPropertyValue('--gb-red').trim() || orange
          : yellow;
        context.fillRect(0, Math.floor(y), 3, 2);
      }
      context.globalAlpha = 1;
    };

    const scheduleDraw = () => {
      if (frameId === null) frameId = window.requestAnimationFrame(draw);
    };
    const setScrollAt = (clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      const scrollRange = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      if (rect.height <= 0 || scrollRange <= Math.max(24, scroller.clientHeight * 0.1)) return;
      const viewportHeight = Math.max(14, (scroller.clientHeight / Math.max(1, scroller.scrollHeight)) * rect.height);
      const usableHeight = Math.max(1, rect.height - viewportHeight);
      const trackPosition = Math.max(0, Math.min(usableHeight, clientY - rect.top - dragOffset));
      scroller.scrollTop = (trackPosition / usableHeight) * scrollRange;
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      if (scroller.scrollHeight - scroller.clientHeight <= Math.max(24, scroller.clientHeight * 0.1)) return;
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const viewportHeight = Math.max(14, Math.min(rect.height, (scroller.clientHeight / Math.max(1, scroller.scrollHeight)) * rect.height));
      const scrollRange = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const viewportTop = scrollRange > 0
        ? (scroller.scrollTop / scrollRange) * Math.max(0, rect.height - viewportHeight)
        : 0;
      const pointerY = event.clientY - rect.top;
      dragOffset = pointerY >= viewportTop && pointerY <= viewportTop + viewportHeight
        ? pointerY - viewportTop
        : viewportHeight / 2;
      dragPointerId = event.pointerId;
      canvas.setPointerCapture(event.pointerId);
      setScrollAt(event.clientY);
      scheduleDraw();
    };
    const handlePointerMove = (event: PointerEvent) => {
      if (dragPointerId !== event.pointerId) return;
      setScrollAt(event.clientY);
      scheduleDraw();
    };
    const handlePointerEnd = (event: PointerEvent) => {
      if (dragPointerId !== event.pointerId) return;
      dragPointerId = null;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    };

    refreshRef.current = scheduleDraw;
    scroller.addEventListener('scroll', scheduleDraw, { passive: true });
    canvas.addEventListener('pointerdown', handlePointerDown);
    canvas.addEventListener('pointermove', handlePointerMove);
    canvas.addEventListener('pointerup', handlePointerEnd);
    canvas.addEventListener('pointercancel', handlePointerEnd);
    const observer = new ResizeObserver(scheduleDraw);
    observer.observe(canvas);
    window.addEventListener('resize', scheduleDraw);
    scheduleDraw();

    return () => {
      refreshRef.current = null;
      scroller.removeEventListener('scroll', scheduleDraw);
      canvas.removeEventListener('pointerdown', handlePointerDown);
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('pointerup', handlePointerEnd);
      canvas.removeEventListener('pointercancel', handlePointerEnd);
      observer.disconnect();
      window.removeEventListener('resize', scheduleDraw);
      if (frameId !== null) window.cancelAnimationFrame(frameId);
    };
  }, [activePath, diagnostics, refreshRef, view]);

  return <canvas ref={canvasRef} className="editor-minimap-canvas" aria-label="Minimap editor interaktif, klik atau seret untuk menggulir" />;
}

function EditorPane({
  paneId,
  splitOrientation,
  activePaneId,
  workspacePath,
  tabs,
  pinnedTabPaths,
  activeTabPath,
  skipEditorFocusPath,
  themePreference,
  editorSettings,
  saveMode,
  conflict,
  externalDiff,
  diagnostics,
  lspStatusesByPath,
  onLspRequestError,
  symbols,
  jumpTarget,
  actionRequest,
  editorNotice,
  pathMigrations,
  sessionRestore,
  onSessionPositionsChange,
  onDismissEditorNotice,
  onSelectTab,
  onCloseTab,
  onTogglePinTab,
  onCloseOtherTabs,
  onCloseAllTabs,
  onDirtyChange,
  onDocumentChange,
  onSaveTab,
  onResolveConflict,
  onOpenExternalDiff,
  onCursorChange,
  onJumpToLocation,
  onShowDefinitionLocations,
  onOpenWorkspace,
  recentProjects,
  onOpenRecentProject,
  onCreateWelcomeFile,
  onOpenWelcomeTerminal,
  onOpenWelcomeSettings,
  onOpenWelcomePalette,
  onToggleWelcomeSidebar,
}: EditorAreaProps & { paneId: 'primary' | 'secondary' }) {
  const [currentLine, setCurrentLine] = useState(1);
  const [minimapView, setMinimapView] = useState<EditorView | null>(null);
  const [contextMenu, setContextMenu] = useState<EditorContextMenuState | null>(null);
  const isFocusedPane = !splitOrientation || activePaneId === paneId;

  const hostRef = useRef<HTMLDivElement | null>(null);
  const tabDragRef = useRef<{ pointerId: number; startX: number; startScrollLeft: number; dragged: boolean } | null>(null);
  const suppressTabClickRef = useRef(false);
  const [isDraggingTabs, setIsDraggingTabs] = useState(false);
  const lspStatusesRef = useRef(lspStatusesByPath);
  const diagnosticsRef = useRef(diagnostics);
  const onLspRequestErrorRef = useRef(onLspRequestError);
  lspStatusesRef.current = lspStatusesByPath;
  diagnosticsRef.current = diagnostics;
  onLspRequestErrorRef.current = onLspRequestError;
  const viewRef = useRef<EditorView | null>(null);
  const minimapRefreshRef = useRef<(() => void) | null>(null);
  const lastExternalDiffPathRef = useRef<string | null>(null);
  const languageCompartmentRef = useRef(new Compartment());
  const themeCompartmentRef = useRef(new Compartment());
  const editorSettingsCompartmentRef = useRef(new Compartment());
  const docStatesRef = useRef(new Map<string, EditorState>());
  const savedContentsRef = useRef(new Map<string, string>());
  const scrollTopsRef = useRef(new Map<string, number>());
  const tabsRef = useRef(tabs);
  const activePathRef = useRef<string | null>(activeTabPath);
  const lastViewPathRef = useRef<string | null>(activeTabPath);
  const editorWorkspacePathRef = useRef(workspacePath);
  const restoreScrollTopsRef = useRef(new Map<string, number>());
  const restoreScrollInteractedRef = useRef(new Set<string>());
  const restoreScrollFrameRef = useRef<number | null>(null);
  const expectedRestoreScrollTopRef = useRef<number | null>(null);
  const applyingRestoreScrollRef = useRef(false);
  const restoringSessionRef = useRef(false);
  const handledJumpNonceRef = useRef<number | null>(null);
  const handledActionIdRef = useRef<number | null>(null);
  const languageLoadSeqRef = useRef(0);
  const handledPathMigrationRef = useRef<number | null>(null);
  const handledSessionRestoreRef = useRef<number | null>(null);
  const callbacksRef = useRef({
    onDirtyChange,
    onDocumentChange,
    onSaveTab,
    onCursorChange,
    onJumpToLocation,
    onShowDefinitionLocations,
    onSessionPositionsChange,
  });

  callbacksRef.current = {
    onDirtyChange,
    onDocumentChange,
    onSaveTab,
    onCursorChange,
    onJumpToLocation,
    onShowDefinitionLocations,
    onSessionPositionsChange,
  };
  activePathRef.current = activeTabPath;
  tabsRef.current = tabs;

  const activeTab = tabs.find((tab) => tab.path === activeTabPath) ?? null;

  useEffect(() => {
    if (externalDiff?.path === activeTabPath) {
      lastExternalDiffPathRef.current = externalDiff.path;
    } else if (!externalDiff && lastExternalDiffPathRef.current === activeTabPath) {
      lastExternalDiffPathRef.current = null;
      viewRef.current?.focus();
    }
  }, [activeTabPath, externalDiff]);

  useLayoutEffect(() => {
    if (
      !pathMigrations ||
      handledPathMigrationRef.current === pathMigrations.nonce
    ) {
      return;
    }
    handledPathMigrationRef.current = pathMigrations.nonce;
    for (const migration of pathMigrations.migrations) {
      if (migration.fromPath === migration.toPath) continue;
      const savedState = docStatesRef.current.get(migration.fromPath);
      if (savedState) docStatesRef.current.set(migration.toPath, savedState);
      docStatesRef.current.delete(migration.fromPath);
      const savedContent = savedContentsRef.current.get(migration.fromPath);
      savedContentsRef.current.delete(migration.fromPath);
      if (migration.savedContent !== undefined) {
        savedContentsRef.current.set(migration.toPath, migration.savedContent);
      } else if (savedContent !== undefined) {
        savedContentsRef.current.set(migration.toPath, savedContent);
      }
      const scrollTop = scrollTopsRef.current.get(migration.fromPath);
      scrollTopsRef.current.delete(migration.fromPath);
      if (scrollTop !== undefined) scrollTopsRef.current.set(migration.toPath, scrollTop);
    }
  }, [pathMigrations]);

  const emitSessionPositions = () => {
    if (restoringSessionRef.current) return;
    const positions = tabsRef.current.map((tab) => {
      const state = docStatesRef.current.get(tab.path);
      if (state) {
        const lineInfo = state.doc.lineAt(state.selection.main.head);
        return {
          path: tab.path,
          line: lineInfo.number,
          column: state.selection.main.head - lineInfo.from + 1,
          scrollTop: scrollTopsRef.current.get(tab.path) ?? 0,
        };
      }
      return {
        path: tab.path,
        line: 1,
        column: 1,
        scrollTop: scrollTopsRef.current.get(tab.path) ?? 0,
      };
    });
    callbacksRef.current.onSessionPositionsChange(positions);
  };

  const editorNoticeBanner = editorNotice ? (
    <section className="editor-notice-banner" role="alert" aria-live="assertive">
      <span>{editorNotice.message}</span>
      <button
        type="button"
        className="editor-notice-dismiss"
        onClick={() => onDismissEditorNotice(editorNotice.id)}
        aria-label="Tutup pesan editor"
        title="Tutup pesan"
      >
        <X size={15} />
      </button>
    </section>
  ) : null;

  const buildLspExtensions = (): Extension[] => {
    const htmlEmmetCompletionSource = (
      context: CompletionContext,
    ): CompletionResult | null => {
      const path = activePathRef.current;
      if (!path) return null;
      if (isMarkupFileName(path) && isMarkupTagNamePosition(context.state, context.pos)) {
        return null;
      }

      const match = matchHtmlBoilerplateTrigger(context.state.doc, context.pos);
      if (match && isHtmlFilePath(path)) {
        return {
          from: match.from,
          options: [snippetCompletion(normalizeSnippetTemplate(HTML5_BOILERPLATE_TEMPLATE), {
            label: match.text,
            detail: 'Emmet Abbreviation',
            info: createHtmlBoilerplateInfoDom,
            type: 'snippet',
            boost: 99,
          })],
          validFor: /^(?:!|html:5)$/,
        };
      }
      const emmetItems = getEmmetCompletions(path, getMarkupTagAtPosition(context.state, context.pos) ?? undefined);
      if (!emmetItems.length) return null;
      const word = context.matchBefore(/[!\w-]+/);
      if (!word) return null;
      const tagNamePosition = isMarkupTagNamePosition(context.state, word.from);
      const options: Completion[] = emmetItems
        .filter((item) => item.label.toLowerCase().startsWith(word.text.toLowerCase()))
        .map((item) => {
          if (tagNamePosition && item.type === 'class') {
            return { ...item, apply: item.label, boost: 80 };
          }
          return item.apply
            ? snippetCompletion(normalizeSnippetTemplate(item.apply), { label: item.label, type: item.type, detail: item.detail, boost: 80 })
            : { ...item, boost: 80 };
        });
      if (isHtmlFilePath(path) && word.text === '!') {
        options.unshift(snippetCompletion(normalizeSnippetTemplate(HTML5_BOILERPLATE_TEMPLATE), {
          label: '!', detail: 'Emmet Abbreviation', info: createHtmlBoilerplateInfoDom, type: 'snippet', boost: 99,
        }));
      }
      return options.length ? { from: word.from, options, validFor: /^[!\w-]*$/ } : null;
    };

    const localCompletionSource = (context: CompletionContext): CompletionResult | null => {
      const path = activePathRef.current;
      if (!path) return null;
      if (isMarkupFileName(path) && isMarkupTagNamePosition(context.state, context.pos)) {
        return null;
      }
      const markupTagName = isMarkupFileName(path)
        ? getMarkupTagAtPosition(context.state, context.pos)
        : null;
      const languageItems = [
        ...getLanguageCompletions(path),
        ...(markupTagName ? getMarkupAttributeCompletions(markupTagName) : []),
      ];
      const word = context.matchBefore(/[\w$.-]+/);
      if (!word || (!context.explicit && word.from === word.to)) return null;
      const tagNamePosition = isMarkupTagNamePosition(context.state, word.from);
      const document = context.state.doc.toString();
      const documentWords = new Set(document.match(/[A-Za-z_$][\w$.-]{1,}/g) ?? []);
      const prefix = word.text.toLowerCase();
      const seen = new Set<string>();
      const options: Completion[] = [];
      const documentItems: CompletionDatum[] = [...documentWords].map((label) => ({ label, type: 'variable', detail: 'From Document' }));
      for (const item of [...languageItems, ...documentItems]) {
        const normalized = item.label.toLowerCase();
        if (!normalized.startsWith(prefix) || item.label === word.text || seen.has(normalized)) continue;
        seen.add(normalized);
        if (tagNamePosition && item.type === 'class') {
          options.push({ ...item, apply: item.label });
        } else {
          options.push(item.apply
            ? snippetCompletion(normalizeSnippetTemplate(item.apply), { label: item.label, type: item.type, detail: item.detail })
            : item);
        }
        if (options.length >= 120) break;
      }
      return options.length ? { from: word.from, options, validFor: /^[\w$.-]*$/ } : null;
    };

    const completionSource = async (
      context: CompletionContext,
    ): Promise<CompletionResult | null> => {
      const path = activePathRef.current;
      if (!path) return null;
      if (isMarkupFileName(path) && isMarkupTagNamePosition(context.state, context.pos)) {
        return null;
      }
      const serverStatus = lspStatusesRef.current[path];
      if (serverStatus && (!serverStatus.available || !serverStatus.capabilities.completion)) {
        return null;
      }

      const word = context.matchBefore(/[\w$]+/);
      const isTriggerChar =
        context.explicit ||
        Boolean(word) ||
        context.matchBefore(/\.$|::$/) !== null;
      if (!isTriggerChar) return null;

      const lineInfo = context.state.doc.lineAt(context.pos);
      const line = lineInfo.number;
      const column = context.pos - lineInfo.from + 1;

      try {
        const items = await lspCompletion(path, line, column);
        if (activePathRef.current !== path || items.length === 0) return null;

        const options: Completion[] = items.map((item) => {
          const insertText = item.insertText ?? item.label;
          const metadata = {
            label: item.label,
            type: item.kind,
            detail: item.detail,
            info: item.documentation,
          };
          return /(?:\$\d+|\$\{\d+(?::[^}]*)?\})/.test(insertText)
            ? snippetCompletion(normalizeSnippetTemplate(insertText), metadata)
            : { ...metadata, apply: insertText };
        });

        return {
          from: word ? word.from : context.pos,
          options,
        };
      } catch (error) {
        onLspRequestErrorRef.current(path, lspCompletionFailureMessage(error));
        return null;
      }
    };

    const editorShortcutKeymap = Prec.high(
      keymap.of([
        ...searchKeymap,
        { key: 'Mod-f', run: openSearchPanel },
        { key: 'Mod-h', run(view) { openSearchPanel(view); view.dom.parentElement?.querySelector<HTMLInputElement>('.cm-search input[name="replace"]')?.focus(); return true; } },
        { key: 'Enter', run: findNext, scope: 'search-panel' },
        { key: 'Shift-Enter', run: findPrevious, scope: 'search-panel' },
        { key: 'Escape', run: closeSearchPanel, scope: 'editor search-panel' },
        { key: 'Mod-Alt-Enter', run: replaceAll, scope: 'search-panel' },
        { key: 'Mod-Enter', run: replaceNext, scope: 'search-panel' },
        {
          key: 'Tab',
          run(view) {
            if (completionStatus(view.state) === 'active') {
              return acceptCompletion(view);
            }
            const path = activePathRef.current;
            if (path && isHtmlFilePath(path)) {
              const selection = view.state.selection.main;
              if (selection.empty) {
                const match = matchHtmlBoilerplateTrigger(
                  view.state.doc,
                  selection.head,
                );
                if (match) {
                  snippet(normalizeSnippetTemplate(HTML5_BOILERPLATE_TEMPLATE))(
                    view,
                    { label: match.text },
                    match.from,
                    match.to,
                  );
                  return true;
                }
              }
            }
            return indentSelectionCommand(view);
          },
        },
        {
          key: 'Shift-Tab',
          run: outdentSelectionCommand,
        },
        {
          key: 'Ctrl-l',
          run: selectCurrentLineCommand,
        },
      ]),
    );

    const lspHoverExtension = hoverTooltip(async (view, pos) => {
      const path = activePathRef.current;
      if (!path) return null;

      const lineInfo = view.state.doc.lineAt(pos);
      const line = lineInfo.number;
      const column = pos - lineInfo.from + 1;

      try {
        const result = await lspHover(path, line, column);
        if (
          activePathRef.current !== path ||
          !result ||
          !result.contents.trim()
        ) {
          return null;
        }

        return {
          pos,
          above: true,
          create() {
            const dom = document.createElement('div');
            dom.className = 'cm-lsp-hover-content';
            dom.textContent = result.contents;
            return { dom };
          },
        };
      } catch {
        return null;
      }
    });

    const lspDefinitionClickExtension = EditorView.domEventHandlers({
      mousedown(event, view) {
        if (!event.ctrlKey || event.button !== 0) return false;
        const path = activePathRef.current;
        if (!path) return false;

        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos === null) return false;

        const lineInfo = view.state.doc.lineAt(pos);
        const line = lineInfo.number;
        const column = pos - lineInfo.from + 1;

        void lspDefinition(path, line, column)
          .then((locations) => {
            if (activePathRef.current !== path) return;
            if (locations.length > 1) callbacksRef.current.onShowDefinitionLocations(locations);
            else if (locations[0]) {
              const first = locations[0];
              callbacksRef.current.onJumpToLocation(
                first.filePath,
                first.startLine,
                first.startColumn,
              );
            }
          })
          .catch(() => {
            // Abaikan jika server bahasa tidak mengembalikan lokasi
          });

        return true;
      },
    });

    const localLevelZeroLinter = linter((view) => {
      const path = activePathRef.current;
      if (!path) return [];
      if (lspStatusesRef.current[path]?.available) {
        return mapLspDiagnosticsToCodeMirror(view.state.doc, diagnosticsRef.current);
      }
      const name = path.split(/[\\/]/).pop()?.toLowerCase() ?? '';
      if (name.endsWith('.json') || name.endsWith('.jsonc')) {
        return jsonParseLinter()(view);
      }
      if (!/\.(?:html?|xhtml)$/.test(name)) return [];
      const diagnostics: Diagnostic[] = [];
      syntaxTree(view.state).iterate({
        enter(node) {
          if (node.name === 'MismatchedCloseTag') {
            diagnostics.push({
              from: node.from,
              to: Math.max(node.from + 1, node.to),
              severity: 'error',
              message: 'Tag penutup tidak cocok',
              source: 'StudioHook',
            });
          }
        },
      });
      return diagnostics;
    });

    return [
      ViewPlugin.fromClass(class {
        update(update: ViewUpdate) {
          const panel = update.view.dom.parentElement?.querySelector<HTMLElement>('.cm-search');
          if (!panel) return;
          let counter = panel.querySelector<HTMLElement>('.cm-search-count');
          if (!counter) {
            counter = document.createElement('span');
            counter.className = 'cm-search-count';
            counter.setAttribute('aria-live', 'polite');
            panel.append(counter);
          }
          try {
            const query = getSearchQuery(update.state);
            if (!query.search) { counter.textContent = '0 hasil'; return; }
            if (!query.valid) { counter.textContent = 'Regex tidak valid'; return; }
            let count = 0;
            const cursor = query.getCursor(update.state);
            let match = cursor.next();
            while (!match.done && count < 100_000) { count += 1; match = cursor.next(); }
            counter.textContent = `${count}${count === 100_000 ? '+' : ''} hasil`;
          } catch {
            counter.textContent = 'Pola pencarian tidak valid';
          }
        }
      }),
      editorShortcutKeymap,
      localLevelZeroLinter,
      lspHoverTooltipField,
      autocompletion({
        override: [htmlEmmetCompletionSource, completionSource, localCompletionSource],
        activateOnTyping: true,
        maxRenderedOptions: 40,
        closeOnBlur: true,
      }),
      lspHoverExtension,
      lspDefinitionClickExtension,
    ];
  };

  const buildUpdateListener = () =>
    EditorView.updateListener.of((update: ViewUpdate) => {
      const path = activePathRef.current;
      if (!path) return;

      docStatesRef.current.set(path, update.state);

      if (update.docChanged) {
        const text = update.state.doc.toString();
        const baseline = savedContentsRef.current.get(path) ?? '';
        callbacksRef.current.onDirtyChange(path, text !== baseline);
        minimapRefreshRef.current?.();

        const collectedEdits: TextEditDelta[] = [];
        update.changes.iterChanges((fromA, toA, _fromB, toB) => {
          const startPos = utf16OffsetToUtf8Metrics(update.startState.doc, fromA);
          const oldEndPos = utf16OffsetToUtf8Metrics(update.startState.doc, toA);
          const newEndPos = utf16OffsetToUtf8Metrics(update.state.doc, toB);
          collectedEdits.push({
            startByte: startPos.byte,
            oldEndByte: oldEndPos.byte,
            newEndByte: newEndPos.byte,
            startRow: startPos.row,
            startColumn: startPos.column,
            oldEndRow: oldEndPos.row,
            oldEndColumn: oldEndPos.column,
            newEndRow: newEndPos.row,
            newEndColumn: newEndPos.column,
          });
        });

        callbacksRef.current.onDocumentChange(
          path,
          text,
          collectedEdits.length === 1 ? collectedEdits : [],
        );
      }

      if (update.selectionSet || update.docChanged) {
        const head = update.state.selection.main.head;
        const lineInfo = update.state.doc.lineAt(head);
        const line = lineInfo.number;
        const column = head - lineInfo.from + 1;
        setCurrentLine(line);
        callbacksRef.current.onCursorChange(line, column);
        emitSessionPositions();
      }
    });

  useEffect(() => {
    if (editorWorkspacePathRef.current !== workspacePath) {
      editorWorkspacePathRef.current = workspacePath;
      docStatesRef.current.clear();
      savedContentsRef.current.clear();
      scrollTopsRef.current.clear();
      restoreScrollTopsRef.current.clear();
      restoreScrollInteractedRef.current.clear();
      lastViewPathRef.current = null;
      if (restoreScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(restoreScrollFrameRef.current);
        restoreScrollFrameRef.current = null;
      }
    }
    const openPaths = new Set(tabs.map((tab) => tab.path));
    for (const key of docStatesRef.current.keys()) {
      if (!openPaths.has(key)) {
        docStatesRef.current.delete(key);
        savedContentsRef.current.delete(key);
      }
    }
    for (const tab of tabs) {
      if (!tab.isDirty) {
        savedContentsRef.current.set(tab.path, tab.content);
      } else if (!savedContentsRef.current.has(tab.path)) {
        savedContentsRef.current.set(tab.path, tab.content);
      }
    }
  }, [tabs, workspacePath]);

  useEffect(() => {
    const view = viewRef.current;
    for (const tab of tabs) {
      if (tab.isDirty) continue;
      const currentState = docStatesRef.current.get(tab.path);
      if (!currentState || currentState.doc.toString() === tab.content) continue;

      savedContentsRef.current.set(tab.path, tab.content);
      const nextState = currentState.update({
        changes: {
          from: 0,
          to: currentState.doc.length,
          insert: tab.content,
        },
      }).state;
      docStatesRef.current.set(tab.path, nextState);
      if (activeTabPath === tab.path && view) {
        view.setState(nextState);
        const lineInfo = nextState.doc.lineAt(nextState.selection.main.head);
        setCurrentLine(lineInfo.number);
        minimapRefreshRef.current?.();
      }
    }
  }, [activeTabPath, tabs]);

  useEffect(() => {
    if (!contextMenu) return;
    const handleClose = () => setContextMenu(null);
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('click', handleClose);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('click', handleClose);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [contextMenu]);

  useEffect(() => {
    const hostEl = hostRef.current;
    if (!hostEl) return;

    const languageCompartment = languageCompartmentRef.current;
    const themeCompartment = themeCompartmentRef.current;
    const editorSettingsCompartment = editorSettingsCompartmentRef.current;

    const view = new EditorView({
      state: EditorState.create({
        doc: '',
        extensions: [
          basicSetup,
          lintGutter(),
          ...buildLspExtensions(),
          languageCompartment.of([]),
          themeCompartment.of(getThemeExtension()),
          editorSettingsCompartment.of(
            getEditorSettingsExtension(editorSettings, ''),
          ),
          buildUpdateListener(),
        ],
      }),
      parent: hostEl,
    });

    viewRef.current = view;
    setMinimapView(view);

    return () => {
      view.destroy();
      viewRef.current = null;
      setMinimapView(null);
    };
  }, [activeTab === null]);

  useEffect(() => {
    if (
      !sessionRestore ||
      sessionRestore.workspacePath !== workspacePath ||
      handledSessionRestoreRef.current === sessionRestore.nonce
    ) {
      return;
    }

    handledSessionRestoreRef.current = sessionRestore.nonce;
    restoringSessionRef.current = true;
    restoreScrollTopsRef.current.clear();
    restoreScrollInteractedRef.current.clear();

    for (const tab of tabs) {
      const savedPosition = sessionRestore.session.tabs.find(
        (candidate) => candidate.path === tab.path,
      );
      if (!savedPosition) continue;

      const { extension } = resolveInitialLanguageExtension(tab.name);
      const currentState = docStatesRef.current.get(tab.path);
      const baseState =
        currentState ??
        EditorState.create({
          doc: tab.content,
          extensions: [
            basicSetup,
            lintGutter(),
            ...buildLspExtensions(),
            languageCompartmentRef.current.of(extension),
            themeCompartmentRef.current.of(getThemeExtension()),
            editorSettingsCompartmentRef.current.of(
              getEditorSettingsExtension(editorSettings, tab.name),
            ),
            buildUpdateListener(),
          ],
        });
      const line = Math.min(
        Math.max(1, Math.trunc(savedPosition.line)),
        baseState.doc.lines,
      );
      const lineInfo = baseState.doc.line(line);
      const column = Math.min(
        Math.max(1, Math.trunc(savedPosition.column)),
        lineInfo.length + 1,
      );
      const restoredState = baseState.update({
        selection: EditorSelection.cursor(lineInfo.from + column - 1),
        annotations: Transaction.addToHistory.of(false),
      }).state;
      docStatesRef.current.set(tab.path, restoredState);
      savedContentsRef.current.set(tab.path, tab.content);
      const scrollTop = Math.min(
        Math.max(0, Math.trunc(savedPosition.scrollTop)),
        10_000_000,
      );
      scrollTopsRef.current.set(tab.path, scrollTop);
      restoreScrollTopsRef.current.set(tab.path, scrollTop);
    }

    restoringSessionRef.current = false;
    emitSessionPositions();
  }, [
    editorSettings,
    sessionRestore,
    tabs,
    themePreference,
    workspacePath,
  ]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !activeTab) return;

    const targetPath = activeTab.path;
    const targetName = activeTab.name;
    const languageCompartment = languageCompartmentRef.current;
    const themeCompartment = themeCompartmentRef.current;
    const editorSettingsCompartment = editorSettingsCompartmentRef.current;
    const { extension: initialLanguageExt, pendingDescription } =
      resolveInitialLanguageExtension(targetName);

    const previousPath = lastViewPathRef.current;
    if (previousPath && previousPath !== targetPath) {
      scrollTopsRef.current.set(previousPath, view.scrollDOM.scrollTop);
    }

    let nextState = docStatesRef.current.get(targetPath);
    if (!nextState) {
      savedContentsRef.current.set(targetPath, activeTab.content);
      nextState = EditorState.create({
        doc: activeTab.content,
        extensions: [
          basicSetup,
          lintGutter(),
          ...buildLspExtensions(),
          languageCompartment.of(initialLanguageExt),
          themeCompartment.of(getThemeExtension()),
          editorSettingsCompartment.of(
            getEditorSettingsExtension(editorSettings, targetName),
          ),
          buildUpdateListener(),
        ],
      });
      docStatesRef.current.set(targetPath, nextState);
    }

    view.setState(nextState);
    lastViewPathRef.current = targetPath;
    view.dispatch({
      effects: [
        languageCompartment.reconfigure(initialLanguageExt),
        themeCompartment.reconfigure(getThemeExtension()),
        editorSettingsCompartment.reconfigure(
          getEditorSettingsExtension(editorSettings, targetName),
        ),
      ],
    });

    const head = view.state.selection.main.head;
    const lineInfo = view.state.doc.lineAt(head);
    setCurrentLine(lineInfo.number);
    callbacksRef.current.onCursorChange(lineInfo.number, head - lineInfo.from + 1);
    emitSessionPositions();
    minimapRefreshRef.current?.();
    if (skipEditorFocusPath !== targetPath) view.focus();

    const requestId = ++languageLoadSeqRef.current;
    if (!pendingDescription) {
      return;
    }

    let cancelled = false;
    void pendingDescription
      .load()
      .then((support) => {
        if (
          cancelled ||
          languageLoadSeqRef.current !== requestId ||
          viewRef.current !== view ||
          activePathRef.current !== targetPath
        ) {
          return;
        }
        view.dispatch({
          effects: languageCompartment.reconfigure(support),
        });
      })
      .catch(() => {
        // Biarkan fallback tetap aktif jika parser bahasa gagal dimuat
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab?.path]);

  useEffect(() => {
    const view = viewRef.current;
    const path = activeTab?.path;
    if (!view || !path) return;

    const markUserInteraction = () => {
      if (!restoreScrollTopsRef.current.has(path)) return;
      restoreScrollInteractedRef.current.add(path);
      restoreScrollTopsRef.current.delete(path);
      if (restoreScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(restoreScrollFrameRef.current);
        restoreScrollFrameRef.current = null;
      }
    };
    const handleScroll = () => {
      if (restoreScrollTopsRef.current.has(path) && !applyingRestoreScrollRef.current) {
        return;
      }
      if (
        expectedRestoreScrollTopRef.current !== null &&
        Math.abs(view.scrollDOM.scrollTop - expectedRestoreScrollTopRef.current) < 1
      ) {
        expectedRestoreScrollTopRef.current = null;
      }
      scrollTopsRef.current.set(path, view.scrollDOM.scrollTop);
      emitSessionPositions();
    };
    const scroller = view.scrollDOM;
    scroller.addEventListener('scroll', handleScroll, { passive: true });
    scroller.addEventListener('wheel', markUserInteraction, { passive: true });
    scroller.addEventListener('pointerdown', markUserInteraction, { passive: true });
    scroller.addEventListener('touchstart', markUserInteraction, { passive: true });
    scroller.addEventListener('keydown', markUserInteraction);

    return () => {
      scroller.removeEventListener('scroll', handleScroll);
      scroller.removeEventListener('wheel', markUserInteraction);
      scroller.removeEventListener('pointerdown', markUserInteraction);
      scroller.removeEventListener('touchstart', markUserInteraction);
      scroller.removeEventListener('keydown', markUserInteraction);
    };
  }, [activeTab?.path]);

  useEffect(() => {
    const view = viewRef.current;
    const path = activeTab?.path;
    const requestedScrollTop = path ? restoreScrollTopsRef.current.get(path) : undefined;
    if (!view || !path || requestedScrollTop === undefined) return;

    const requestedFrame = window.requestAnimationFrame(() => {
      if (
        restoreScrollInteractedRef.current.has(path) ||
        viewRef.current !== view ||
        activePathRef.current !== path
      ) {
        restoreScrollTopsRef.current.delete(path);
        restoreScrollFrameRef.current = null;
        return;
      }
      const maxScrollTop = Math.max(0, view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight);
      const nextScrollTop = Math.min(requestedScrollTop, maxScrollTop);
      expectedRestoreScrollTopRef.current = nextScrollTop;
      applyingRestoreScrollRef.current = true;
      view.scrollDOM.scrollTop = nextScrollTop;
      scrollTopsRef.current.set(path, nextScrollTop);
      applyingRestoreScrollRef.current = false;
      restoreScrollTopsRef.current.delete(path);
      restoreScrollFrameRef.current = null;
      emitSessionPositions();
    });
    restoreScrollFrameRef.current = requestedFrame;

    return () => {
      window.cancelAnimationFrame(requestedFrame);
      if (restoreScrollFrameRef.current === requestedFrame) {
        restoreScrollFrameRef.current = null;
      }
    };
  }, [activeTab?.path, sessionRestore?.nonce]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !activeTab) return;
    forceLinting(view);
  }, [activeTab?.path, diagnostics, lspStatusesByPath]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !activeTab || !jumpTarget) return;
    if (jumpTarget.path !== activeTab.path) return;
    if (handledJumpNonceRef.current === jumpTarget.nonce) return;

    handledJumpNonceRef.current = jumpTarget.nonce;
    const doc = view.state.doc;
    const targetLine = Math.min(Math.max(1, jumpTarget.line), doc.lines);
    const lineInfo = doc.line(targetLine);
    const targetCol = Math.min(
      Math.max(1, jumpTarget.column),
      lineInfo.length + 1,
    );
    const pos = lineInfo.from + targetCol - 1;

    view.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    });
    view.focus();
  }, [activeTab?.path, jumpTarget]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !activeTab || !actionRequest) return;
    if (handledActionIdRef.current === actionRequest.id) return;
    handledActionIdRef.current = actionRequest.id;

    if (actionRequest.type === 'fold-all') {
      foldAll(view);
      view.focus();
      return;
    }

    if (actionRequest.type === 'unfold-all') {
      unfoldAll(view);
      view.focus();
      return;
    }

    if (actionRequest.type === 'show-hover') {
      const path = activePathRef.current;
      if (!path) return;
      const head = view.state.selection.main.head;
      const lineInfo = view.state.doc.lineAt(head);
      const line = lineInfo.number;
      const column = head - lineInfo.from + 1;

      void lspHover(path, line, column)
        .then((result) => {
          if (viewRef.current !== view || activePathRef.current !== path) return;
          if (!result || !result.contents.trim()) return;
          const hoverContent = result.contents;
          view.dispatch({
            effects: setLspHoverTooltipEffect.of({
              pos: head,
              above: true,
              create() {
                const dom = document.createElement('div');
                dom.className = 'cm-lsp-hover-content';
                dom.textContent = hoverContent;
                return { dom };
              },
            }),
          });
        })
        .catch(() => {
          // Abaikan jika server bahasa tidak mengembalikan hover
        });
    }
  }, [activeTab, actionRequest]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !activeTab) return;
    view.dispatch({
      effects: themeCompartmentRef.current.reconfigure(getThemeExtension()),
    });
  }, [themePreference, activeTab]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !activeTab) return;
    view.dispatch({
      effects: editorSettingsCompartmentRef.current.reconfigure(
        getEditorSettingsExtension(editorSettings, activeTab.name),
      ),
    });
  }, [editorSettings, activeTab]);

  useEffect(() => {
    if (!isFocusedPane) return;
    const handleEditorKeyDown = (event: KeyboardEvent) => {
      if (
        event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === 's'
      ) {
        if (!activeTabPath || !viewRef.current) return;
        event.preventDefault();
        const latestText = viewRef.current.state.doc.toString();
        callbacksRef.current.onSaveTab(activeTabPath, latestText);
        return;
      }

      if (event.key === 'F12') {
        if (!activeTabPath || !viewRef.current) return;
        event.preventDefault();
        const view = viewRef.current;
        const head = view.state.selection.main.head;
        const lineInfo = view.state.doc.lineAt(head);
        const line = lineInfo.number;
        const column = head - lineInfo.from + 1;

        void lspDefinition(activeTabPath, line, column)
          .then((locations) => {
            if (locations.length > 1) callbacksRef.current.onShowDefinitionLocations(locations);
            else if (locations[0]) {
              const first = locations[0];
              callbacksRef.current.onJumpToLocation(
                first.filePath,
                first.startLine,
                first.startColumn,
              );
            }
          })
          .catch(() => {
            // Abaikan jika server bahasa tidak mengembalikan lokasi
          });
      }
    };

    window.addEventListener('keydown', handleEditorKeyDown);
    return () => window.removeEventListener('keydown', handleEditorKeyDown);
  }, [activeTabPath, isFocusedPane]);

  const enclosingSymbols = useMemo(
    () => findEnclosingSymbolChain(symbols, currentLine),
    [symbols, currentLine],
  );

  const handleGoToDefinitionFromMenu = () => {
    const view = viewRef.current;
    const path = activePathRef.current;
    if (!view || !path) return;
    const head = view.state.selection.main.head;
    const lineInfo = view.state.doc.lineAt(head);
    const line = lineInfo.number;
    const column = head - lineInfo.from + 1;

    void lspDefinition(path, line, column)
      .then((locations) => {
        if (locations.length > 1) callbacksRef.current.onShowDefinitionLocations(locations);
        else if (locations[0]) {
          const first = locations[0];
          callbacksRef.current.onJumpToLocation(
            first.filePath,
            first.startLine,
            first.startColumn,
          );
        }
      })
      .catch(() => {
        // Abaikan jika server bahasa tidak mengembalikan lokasi
      });
  };

  const handleEditorCut = async () => {
    const view = viewRef.current;
    if (!view) return;
    const { from, to } = view.state.selection.main;
    if (from === to) return;
    const selected = view.state.sliceDoc(from, to);
    try {
      await navigator.clipboard.writeText(selected);
      view.dispatch({ changes: { from, to, insert: '' } });
    } catch {
      // Abaikan jika clipboard ditolak
    }
    view.focus();
  };

  const handleEditorCopy = async () => {
    const view = viewRef.current;
    if (!view) return;
    const { from, to } = view.state.selection.main;
    if (from === to) return;
    const selected = view.state.sliceDoc(from, to);
    try {
      await navigator.clipboard.writeText(selected);
    } catch {
      // Abaikan jika clipboard ditolak
    }
    view.focus();
  };

  const handleEditorPaste = async () => {
    const view = viewRef.current;
    if (!view) return;
    try {
      const text = await navigator.clipboard.readText();
      const { from, to } = view.state.selection.main;
      view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
      });
    } catch {
      // Abaikan jika clipboard kosong atau ditolak
    }
    view.focus();
  };

  const handleEditorSelectAll = () => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      selection: { anchor: 0, head: view.state.doc.length },
    });
    view.focus();
  };

  const handleCopyFilePath = async (relPath: string, full: boolean) => {
    const value =
      full && workspacePath ? `${workspacePath}/${relPath}` : relPath;
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // Abaikan jika clipboard ditolak
    }
  };

  if (!activeTab) {
    return (
      <main className="editor-area">
        {editorNoticeBanner}
        <div className="editor-welcome">
          <GradientWaves
            horizonColor="#611511"
            waveColor="#B62602"
            crestColor="#FCB42C"
            backgroundColor="transparent"
            quality="medium"
            speed={0.35}
            amplitude={2.2}
            relief={0.9}
            lightAngle={120}
            grain={0.12}
            mouseInteraction
            swellOnClick
            opacity={1}
            brightness={1}
          />
          <div className="welcome-layout">
            <header className="welcome-header">
              <div className="welcome-logo" aria-hidden="true"><MetallicPaint imageSrc={studiohookLogo} color="#fe8019" /></div>
              <div><h1>StudioHook</h1><p>Lightweight Code Editor</p></div>
            </header>
            <div className="welcome-columns">
              <section className="welcome-section" aria-labelledby="welcome-start-heading">
                <h2 id="welcome-start-heading">Start</h2>
                <button className="welcome-action" type="button" onClick={onCreateWelcomeFile}><FilePlus2 size={17}/><span>New File...</span><kbd>Ctrl+N</kbd></button>
                <button className="welcome-action" type="button" onClick={onOpenWorkspace}><FolderOpen size={17}/><span>Open Folder...</span><kbd>Ctrl+O</kbd></button>
                <button className="welcome-action" type="button" onClick={onOpenWelcomeTerminal}><Terminal size={17}/><span>Open Terminal</span><kbd>Ctrl+J</kbd></button>
                <button className="welcome-action" type="button" onClick={onOpenWelcomeSettings}><Settings size={17}/><span>Open Settings...</span><kbd>Ctrl+,</kbd></button>
                <h2 className="welcome-subheading">Recent</h2>
                {recentProjects.length ? recentProjects.slice(0, 8).map((project) => (
                  <button className="welcome-recent" type="button" key={project.path} onClick={() => onOpenRecentProject(project.path)} title={project.path}>
                    <span>{project.name}</span><small>{project.path}</small>
                  </button>
                )) : <p className="welcome-empty">Belum ada folder terbaru.</p>}
              </section>
              <section className="welcome-section" aria-labelledby="welcome-guide-heading">
                <h2 id="welcome-guide-heading">Quick Guide</h2>
                <button className="welcome-guide-card" type="button" onClick={onOpenWelcomePalette}><Command size={18}/><span><strong>Command Palette</strong><small>Jalankan perintah StudioHook</small></span><kbd>F1 / Ctrl+Shift+P</kbd></button>
                <button className="welcome-guide-card" type="button" onClick={onToggleWelcomeSidebar}><PanelLeft size={18}/><span><strong>Toggle Side Bar</strong><small>Buka Explorer, Search, atau Git</small></span><kbd>Ctrl+B</kbd></button>
                <button className="welcome-guide-card" type="button" onClick={onOpenWelcomeSettings}><Server size={18}/><span><strong>Periksa Status Server LSP</strong><small>Lihat server bahasa yang tersedia</small></span><kbd>Settings</kbd></button>
              </section>
            </div>
          </div>
        </div>
      </main>
    );
  }

  const pathSegments = activeTab.path.split('/');

  return (
    <main className="editor-area">
      <div className="editor-tabs">
        <div
          className={`editor-tabs-list${isDraggingTabs ? ' is-dragging' : ''}`}
          role="tablist"
          aria-label="Dokumen Terbuka"
          onPointerDown={(event) => {
            if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
            event.preventDefault();
            tabDragRef.current = {
              pointerId: event.pointerId,
              startX: event.clientX,
              startScrollLeft: event.currentTarget.scrollLeft,
              dragged: false,
            };
            suppressTabClickRef.current = false;
          }}
          onPointerMove={(event) => {
            const drag = tabDragRef.current;
            if (!drag || drag.pointerId !== event.pointerId) return;
            const distance = event.clientX - drag.startX;
            if (!drag.dragged && Math.abs(distance) < 5) return;
            if (!drag.dragged) {
              drag.dragged = true;
              suppressTabClickRef.current = true;
              window.getSelection()?.removeAllRanges();
              event.currentTarget.setPointerCapture(event.pointerId);
              setIsDraggingTabs(true);
            }
            event.currentTarget.scrollLeft = drag.startScrollLeft - distance;
          }}
          onPointerUp={(event) => {
            const drag = tabDragRef.current;
            if (!drag || drag.pointerId !== event.pointerId) return;
            if (drag.dragged && event.currentTarget.hasPointerCapture(event.pointerId)) {
              event.currentTarget.releasePointerCapture(event.pointerId);
            }
            tabDragRef.current = null;
            setIsDraggingTabs(false);
          }}
          onPointerCancel={(event) => {
            if (tabDragRef.current?.pointerId !== event.pointerId) return;
            tabDragRef.current = null;
            suppressTabClickRef.current = false;
            setIsDraggingTabs(false);
          }}
          onClickCapture={(event) => {
            if (!suppressTabClickRef.current) return;
            suppressTabClickRef.current = false;
            event.preventDefault();
            event.stopPropagation();
          }}
          onWheel={(event) => {
            if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
            event.preventDefault();
            event.currentTarget.scrollLeft += event.deltaY;
          }}
        >
          {tabs.map((tab) => {
            const isActive = tab.path === activeTab.path;
            return (
              <div
                key={tab.path}
                role="tab"
                aria-selected={isActive}
                tabIndex={0}
                draggable={false}
                className={`editor-tab ${isActive ? 'is-active' : ''}`}
                onDragStart={(event) => event.preventDefault()}
                onClick={() => onSelectTab(tab.path)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setContextMenu({
                    x: Math.min(event.clientX, window.innerWidth - 250),
                    y: Math.min(event.clientY, window.innerHeight - 220),
                    kind: 'tab',
                    tabPath: tab.path,
                  });
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onSelectTab(tab.path);
                  }
                }}
              >
                <GruvboxFileIcon fileName={tab.name} size={14} />
                <span>{tab.name}</span>
                <button
                  type="button"
                  className={`tab-pin-btn${pinnedTabPaths.has(tab.path) ? ' is-pinned' : ''}`}
                  aria-label={`${pinnedTabPaths.has(tab.path) ? 'Lepas pin' : 'Pin'} tab ${tab.name}`}
                  aria-pressed={pinnedTabPaths.has(tab.path)}
                  title={pinnedTabPaths.has(tab.path) ? 'Lepas pin tab' : 'Pin tab di sisi kiri'}
                  onClick={(event) => {
                    event.stopPropagation();
                    onTogglePinTab(tab.path);
                  }}
                >
                  <Pin size={12} aria-hidden="true" />
                </button>
                {tab.isDirty ? (
                  <span className="tab-dirty-dot" title="Perubahan belum disimpan" />
                ) : null}
                {!pinnedTabPaths.has(tab.path) ? (
                  <button
                    type="button"
                    className="tab-close-btn"
                    onClick={(event) => {
                      event.stopPropagation();
                      onCloseTab(tab.path);
                    }}
                    aria-label={`Tutup ${tab.name}`}
                    title="Tutup Tab (Ctrl+W)"
                  >
                    <X size={13} />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>

      <div className="editor-breadcrumb">
        <div className="breadcrumb-path">
          {pathSegments.map((segment, index) => {
            const isLast = index === pathSegments.length - 1;
            return (
              <span key={`${segment}-${index}`} className="breadcrumb-path">
                {index > 0 ? (
                  <span className="breadcrumb-sep">
                    <ChevronRight size={13} />
                  </span>
                ) : null}
                {isLast ? (
                  <span className="breadcrumb-current">
                    <GruvboxFileIcon fileName={segment} size={14} />
                    <span>{segment}</span>
                  </span>
                ) : (
                  <span>{segment}</span>
                )}
              </span>
            );
          })}
          <span className="breadcrumb-sep">
            <ChevronRight size={13} />
          </span>
          <span className="breadcrumb-symbol">
            <Braces size={13} />
            <span>
              {enclosingSymbols.length > 0
                ? `${enclosingSymbols.join(' › ')} (Ln ${currentLine})`
                : `line ${currentLine}`}
            </span>
          </span>
        </div>

        <div className="breadcrumb-actions">
          {activeTab.isDirty ? (
            <button
              type="button"
              className="save-pill-btn"
              onClick={() => {
                if (!viewRef.current) return;
                const latestText = viewRef.current.state.doc.toString();
                onSaveTab(activeTab.path, latestText);
              }}
              aria-label="Simpan berkas"
              title={
                saveMode === 'afterDelay'
                  ? 'Auto Save aktif (klik untuk simpan sekarang)'
                  : 'Simpan (Ctrl+S)'
              }
            >
              <Save size={13} />
              <span>{saveMode === 'afterDelay' ? 'Menyimpan...' : 'Simpan'}</span>
            </button>
          ) : null}
        </div>
      </div>

      {editorNoticeBanner}

      {conflict ? (
        <section
          className={`editor-conflict-banner is-${conflict.kind}`}
          role="alert"
          aria-live="polite"
        >
          <div className="editor-conflict-copy">
            <strong>
              {conflict.kind === 'modified'
                ? 'Berkas berubah di disk'
                : conflict.kind === 'deleted'
                  ? 'Berkas dihapus dari disk'
                  : 'Berkas dipindahkan di disk'}
            </strong>
            <span>
              {conflict.kind === 'modified'
                ? 'Perubahan lokal belum disimpan dan tetap aman sampai Anda memilih tindakan.'
                : conflict.kind === 'deleted'
                  ? 'Tab dan teks lokal tetap terbuka.'
                  : `Lokasi baru: ${conflict.toPath}`}
            </span>
          </div>
          <div className="editor-conflict-actions">
            {conflict.kind === 'modified' ? (
              <>
                <button
                  type="button"
                  className="editor-conflict-btn"
                  onClick={() => onOpenExternalDiff(activeTab.path)}
                >
                  Bandingkan Lokal dan Disk
                </button>
                <button
                  type="button"
                  className="editor-conflict-btn is-primary"
                  onClick={() => onResolveConflict(activeTab.path, 'reload')}
                >
                  Muat Ulang dari Disk
                </button>
                <button
                  type="button"
                  className="editor-conflict-btn"
                  onClick={() => onResolveConflict(activeTab.path, 'keep-local')}
                >
                  Pertahankan Lokal (belum disimpan)
                </button>
              </>
            ) : conflict.kind === 'deleted' ? (
              <>
                <button
                  type="button"
                  className="editor-conflict-btn is-primary"
                  onClick={() => onResolveConflict(activeTab.path, 'restore')}
                >
                  Simpan Ulang ke Disk
                </button>
                <button
                  type="button"
                  className="editor-conflict-btn"
                  onClick={() => onResolveConflict(activeTab.path, 'close')}
                >
                  Tutup Tab
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="editor-conflict-btn is-primary"
                  onClick={() => onResolveConflict(activeTab.path, 'load-renamed')}
                >
                  Muat dari Lokasi Baru
                </button>
                <button
                  type="button"
                  className="editor-conflict-btn"
                  onClick={() => onResolveConflict(activeTab.path, 'keep-local')}
                >
                  Pertahankan Lokal (belum disimpan)
                </button>
              </>
            )}
          </div>
        </section>
      ) : null}

      <div
        className="editor-surface"
        onContextMenu={(event) => {
          event.preventDefault();
          setContextMenu({
            x: Math.min(event.clientX, window.innerWidth - 250),
            y: Math.min(event.clientY, window.innerHeight - 280),
            kind: 'editor',
            tabPath: activeTab.path,
          });
        }}
      >
        <div ref={hostRef} className="cm-host" />

        <div className="editor-minimap">
          <EditorMinimap
            view={minimapView}
            activePath={activeTab.path}
            diagnostics={diagnostics.filter((item) => item.filePath === activeTab.path)}
            refreshRef={minimapRefreshRef}
          />
        </div>
      </div>

      {contextMenu ? (
        <div
          className="context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          role="menu"
          onClick={(event) => event.stopPropagation()}
        >
          {contextMenu.kind === 'editor' ? (
            <>
              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  setContextMenu(null);
                  handleGoToDefinitionFromMenu();
                }}
              >
                <span>Go to Definition</span>
                <span className="shortcut-hint">F12</span>
              </button>

              <div className="context-menu-separator" />

              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  setContextMenu(null);
                  void handleEditorCut();
                }}
              >
                <span>Cut</span>
                <span className="shortcut-hint">Ctrl+X</span>
              </button>

              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  setContextMenu(null);
                  void handleEditorCopy();
                }}
              >
                <span>Copy</span>
                <span className="shortcut-hint">Ctrl+C</span>
              </button>

              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  setContextMenu(null);
                  void handleEditorPaste();
                }}
              >
                <span>Paste</span>
                <span className="shortcut-hint">Ctrl+V</span>
              </button>

              <div className="context-menu-separator" />

              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  setContextMenu(null);
                  handleEditorSelectAll();
                }}
              >
                <span>Select All</span>
                <span className="shortcut-hint">Ctrl+A</span>
              </button>

              <div className="context-menu-separator" />

              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  setContextMenu(null);
                  void handleCopyFilePath(contextMenu.tabPath, true);
                }}
              >
                <span>Copy Path</span>
                <span className="shortcut-hint">Ctrl+Alt+C</span>
              </button>

              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  setContextMenu(null);
                  void handleCopyFilePath(contextMenu.tabPath, false);
                }}
              >
                <span>Copy Relative Path</span>
                <span className="shortcut-hint">Ctrl+Shift+Alt+C</span>
              </button>

              <div className="context-menu-separator" />

              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  setContextMenu(null);
                  if (!viewRef.current) return;
                  const latestText = viewRef.current.state.doc.toString();
                  onSaveTab(activeTab.path, latestText);
                }}
              >
                <span>Save File</span>
                <span className="shortcut-hint">Ctrl+S</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  const target = contextMenu.tabPath;
                  setContextMenu(null);
                  onTogglePinTab(target);
                }}
              >
                <span>{pinnedTabPaths.has(contextMenu.tabPath) ? 'Unpin Tab' : 'Pin Tab'}</span>
              </button>

              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                disabled={pinnedTabPaths.has(contextMenu.tabPath)}
                onClick={() => {
                  const target = contextMenu.tabPath;
                  setContextMenu(null);
                  onCloseTab(target);
                }}
              >
                <span>Close</span>
                <span className="shortcut-hint">Ctrl+W</span>
              </button>

              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  const target = contextMenu.tabPath;
                  setContextMenu(null);
                  onCloseOtherTabs(target);
                }}
              >
                <span>Close Others</span>
              </button>

              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  setContextMenu(null);
                  onCloseAllTabs();
                }}
              >
                <span>Close All</span>
                <span className="shortcut-hint">Ctrl+K Ctrl+W</span>
              </button>

              <div className="context-menu-separator" />

              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  const target = contextMenu.tabPath;
                  setContextMenu(null);
                  void handleCopyFilePath(target, true);
                }}
              >
                <span>Copy Path</span>
                <span className="shortcut-hint">Ctrl+Alt+C</span>
              </button>

              <button
                type="button"
                role="menuitem"
                className="context-menu-item"
                onClick={() => {
                  const target = contextMenu.tabPath;
                  setContextMenu(null);
                  void handleCopyFilePath(target, false);
                }}
              >
                <span>Copy Relative Path</span>
                <span className="shortcut-hint">Ctrl+Shift+Alt+C</span>
              </button>
            </>
          )}
        </div>
      ) : null}
    </main>
  );
}

export function EditorArea(props: EditorAreaProps) {
  const orderedTabs = useMemo(
    () =>
      [...props.tabs].sort(
        (left, right) =>
          Number(props.pinnedTabPaths.has(right.path)) -
          Number(props.pinnedTabPaths.has(left.path)),
      ),
    [props.pinnedTabPaths, props.tabs],
  );
  const pane = (id: 'primary' | 'secondary', path: string | null) => (
    <div className={`split-pane${props.activePaneId === id ? ' is-focused' : ''}`} onFocusCapture={() => props.onSetActivePaneId(id)} onMouseDown={() => props.onSetActivePaneId(id)}>
      <EditorPane {...props} paneId={id} tabs={orderedTabs} activeTabPath={path} sessionRestore={id === 'primary' ? props.sessionRestore : null} onSelectTab={(next) => {
        if (id === 'secondary' && next === props.activeTabPath) return;
        if (id === 'primary' && next === props.secondaryTabPath) props.onSetSecondaryTabPath(null);
        if (id === 'primary') props.onSelectTab(next); else props.onSetSecondaryTabPath(next);
      }} />
    </div>
  );
  return <>
  <main className={`editor-area${props.splitOrientation ? ` is-split split-${props.splitOrientation}` : ''}`}>
    {pane('primary', props.activeTabPath)}
    {props.splitOrientation ? (props.secondaryTabPath ? pane('secondary', props.secondaryTabPath) : <div className="split-pane split-empty" onFocusCapture={() => props.onSetActivePaneId('secondary')}><span>Pilih tab untuk membuka di pane ini.</span>{orderedTabs.filter((tab) => tab.path !== props.activeTabPath).map((tab) => <button type="button" key={tab.path} onClick={() => props.onSetSecondaryTabPath(tab.path)}>{tab.name}</button>)}</div>) : null}
  </main>
  {props.externalDiff ? (
    <ExternalDiffModal
      fileName={props.externalDiff.path.split('/').pop() ?? props.externalDiff.path}
      localContent={props.externalDiff.localContent}
      diskContent={props.externalDiff.diskContent}
      error={props.externalDiff.error}
      onClose={props.onCloseExternalDiff}
      onReload={() => {
        props.onResolveConflict(props.externalDiff!.path, 'reload');
        props.onCloseExternalDiff();
      }}
      onOverwrite={() => {
        props.onResolveConflict(props.externalDiff!.path, 'restore');
        props.onCloseExternalDiff();
      }}
      onSaveCopy={() => {
        props.onSaveConflictCopy(props.externalDiff!.path);
        props.onCloseExternalDiff();
      }}
    />
  ) : null}
  </>;
}
