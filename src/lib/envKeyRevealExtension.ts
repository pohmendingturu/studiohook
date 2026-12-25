import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet } from '@codemirror/view';
import KeyReveal from '../components/KeyReveal';
import { isEnvironmentFile, parseSensitiveValue } from './envSecrets';

class SecretValueWidget extends WidgetType {
  constructor(
    readonly value: string,
    readonly copyValue: string,
    readonly keyName: string,
    readonly from: number,
    readonly to: number,
    readonly fontSize: number,
  ) {
    super();
  }

  eq(other: WidgetType): boolean {
    if (!(other instanceof SecretValueWidget)) return false;
    return this.value === other.value && this.copyValue === other.copyValue && this.keyName === other.keyName &&
      this.from === other.from && this.to === other.to && this.fontSize === other.fontSize;
  }

  toDOM(view: EditorView): HTMLElement {
    const host = document.createElement('span');
    host.className = 'cm-key-reveal-widget';
    const root: Root = createRoot(host);
    root.render(createElement(KeyReveal, {
        value: this.value,
        copyValue: this.copyValue,
        label: this.keyName,
        variant: 'inline',
        showIcon: true,
        copyable: true,
        fontSize: this.fontSize,
        onRequestEdit: () => {
          view.dispatch({ selection: { anchor: this.to }, scrollIntoView: true });
          view.focus();
        },
      }));
    widgetRoots.set(host, root);
    return host;
  }

  destroy(dom: HTMLElement): void {
    const root = widgetRoots.get(dom);
    if (!root) return;
    widgetRoots.delete(dom);
    queueMicrotask(() => root.unmount());
  }

  ignoreEvent(): boolean {
    return true;
  }
}

const widgetRoots = new WeakMap<HTMLElement, Root>();

export function envKeyRevealExtension(path: string, enabled: boolean, fontSize: number) {
  if (!enabled || !isEnvironmentFile(path)) return [];

  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;

    constructor(readonly view: EditorView) {
      this.decorations = this.buildDecorations();
    }

    update(update: import('@codemirror/view').ViewUpdate): void {
      if (update.docChanged || update.selectionSet || update.focusChanged) {
        this.decorations = this.buildDecorations();
      }
    }

    buildDecorations(): DecorationSet {
      const ranges: Array<{ from: number; to: number; decoration: Decoration }> = [];
      const activeLines = new Set<number>();
      for (const range of this.view.state.selection.ranges) {
        if (this.view.hasFocus || !range.empty) {
          const firstLine = this.view.state.doc.lineAt(Math.min(range.from, range.to)).number;
          const lastLine = this.view.state.doc.lineAt(Math.max(range.from, range.to)).number;
          for (let line = firstLine; line <= lastLine; line += 1) activeLines.add(line);
        }
      }
      for (let lineNumber = 1; lineNumber <= this.view.state.doc.lines; lineNumber += 1) {
        if (activeLines.has(lineNumber)) continue;
        const line = this.view.state.doc.line(lineNumber);
        const secret = parseSensitiveValue(line.text, path);
        if (!secret || secret.valueTo <= secret.valueFrom) continue;
        const from = line.from + secret.valueFrom;
        const to = line.from + secret.valueTo;
        ranges.push({
          from,
          to,
          decoration: Decoration.replace({
            widget: new SecretValueWidget(secret.rawValue, secret.copyValue, secret.keyName, from, to, fontSize),
            inclusive: false,
          }),
        });
      }
      return Decoration.set(ranges.map((range) => range.decoration.range(range.from, range.to)), true);
    }
  }, { decorations: (plugin) => plugin.decorations });
}
