import { ensureSyntaxTree } from '@codemirror/language';
import { Annotation, EditorState, Extension } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';

const renameAnnotation = Annotation.define<boolean>();
const tagNamePattern = /^[A-Za-z][\w:.-]*$/;

interface TagToken {
  node: SyntaxNode;
  kind: 'open' | 'close';
  nameFrom: number;
  nameTo: number;
}

function tagToken(node: SyntaxNode): TagToken | null {
  if (node.name === 'TagName') {
    const tag = node.parent;
    if (tag?.name === 'OpenTag') {
      return { node: tag, kind: 'open', nameFrom: node.from, nameTo: node.to };
    }
    if (tag?.name === 'CloseTag') {
      return { node: tag, kind: 'close', nameFrom: node.from, nameTo: node.to };
    }
    return null;
  }

  if (node.name === 'IncompleteTag') {
    return { node, kind: 'open', nameFrom: node.from + 1, nameTo: Math.max(node.from + 1, node.to - 1) };
  }
  if (node.name === 'IncompleteCloseTag') {
    return { node, kind: 'close', nameFrom: node.from + 2, nameTo: Math.max(node.from + 2, node.to - 1) };
  }
  return null;
}

function directTagToken(node: SyntaxNode): TagToken | null {
  if (node.name === 'OpenTag' || node.name === 'CloseTag') {
    const name = node.getChild('TagName');
    if (!name) return null;
    return {
      node,
      kind: node.name === 'OpenTag' ? 'open' : 'close',
      nameFrom: name.from,
      nameTo: name.to,
    };
  }
  return tagToken(node);
}

function isSameTagNode(left: SyntaxNode, right: SyntaxNode): boolean {
  return left.name === right.name && left.from === right.from && left.to === right.to;
}

function tagTokenContaining(state: EditorState, from: number, to: number): TagToken | null {
  const tree = ensureSyntaxTree(state, state.doc.length, 50);
  if (!tree || tree.length < state.doc.length) return null;
  for (const side of [-1, 1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(from, side);
    while (node) {
      const token = tagToken(node);
      if (token && token.nameFrom <= from && to <= token.nameTo) return token;
      node = node.parent;
    }
  }
  return null;
}

function siblingPair(token: TagToken): TagToken | null {
  const container = token.node.name === 'TagName'
    ? token.node.parent?.parent
    : token.node.parent;
  if (!container) return null;

  const openStack: TagToken[] = [];
  for (let child = container.firstChild; child; child = child.nextSibling) {
    const candidate = directTagToken(child);
    if (!candidate) continue;
    if (candidate.kind === 'open') {
      openStack.push(candidate);
      continue;
    }

    const opening = openStack.pop();
    if (opening && isSameTagNode(opening.node, token.node)) return candidate;
    if (isSameTagNode(candidate.node, token.node)) return opening ?? null;
  }
  return null;
}

/** Keep the matching HTML/XML/SVG tag name in sync with a single user edit. */
export function autoRenameTag(): Extension {
  return EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || tr.annotation(renameAnnotation)) return tr;
    if (!tr.isUserEvent('input') && !tr.isUserEvent('delete')) return tr;

    const changedRanges: Array<{ from: number; to: number }> = [];
    tr.changes.iterChangedRanges((from, to) => {
      changedRanges.push({ from, to });
    });
    if (changedRanges.length !== 1) return tr;

    const { from, to } = changedRanges[0];
    const editedToken = tagTokenContaining(tr.startState, from, to);
    if (!editedToken) return tr;

    const pairToken = siblingPair(editedToken);
    if (!pairToken || (from < pairToken.nameTo && pairToken.nameFrom < to)) return tr;

    const map = tr.changes;
    const newName = tr.newDoc.sliceString(
      map.mapPos(editedToken.nameFrom, -1),
      map.mapPos(editedToken.nameTo, 1),
    );
    const validAfterEdit = tagNamePattern.test(newName);
    const validDeletionResult =
      tr.isUserEvent('delete') && /^[A-Za-z0-9_:.-]*$/.test(newName);
    if (!validAfterEdit && !validDeletionResult) return tr;

    const oldPairName = tr.startState.sliceDoc(pairToken.nameFrom, pairToken.nameTo);
    if (oldPairName === newName) return tr;

    return [
      tr,
      {
        changes: {
          from: map.mapPos(pairToken.nameFrom, -1),
          to: map.mapPos(pairToken.nameTo, 1),
          insert: newName,
        },
        sequential: true,
        filter: false,
        userEvent: 'input.rename',
        annotations: renameAnnotation.of(true),
      },
    ];
  });
}
