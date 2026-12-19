import { EditorState, Compartment, Annotation } from '@codemirror/state';
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  placeholder as cmPlaceholder,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import {
  HighlightStyle,
  defaultHighlightStyle,
  syntaxHighlighting,
  bracketMatching,
  indentUnit,
} from '@codemirror/language';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';

export const editorCompartments = {
  theme: new Compartment(),
  lineNumbers: new Compartment(),
  wordWrap: new Compartment(),
  tabSize: new Compartment(),
  readOnly: new Compartment(),
  external: new Compartment(),
};

/**
 * Annotation marking programmatic / remote CRDT patches so the local change listener
 * does not re-emit them as local edits.
 */
export const REMOTE_EDIT_ANNOTATION = Annotation.define();

/**
 * Extracts normalized `{ from, to, insert }` change sets from a CodeMirror 6 ViewUpdate.
 * This provides the clean interface between CodeMirror 6 and E3's `applyLocalChangeSet`.
 */
export function extractChangeSets(update) {
  if (!update?.docChanged) return [];
  const changes = [];
  update.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    changes.push({
      from: fromA,
      to: toA,
      insert: inserted.toString(),
    });
  });
  // `fromA`/`toA` are expressed in the ORIGINAL document's coordinates. Returning the
  // changes in descending position order lets callers apply them one after another
  // without earlier changes shifting the offsets of later ones.
  return changes.reverse();
}

export function createThemeExtension({ dark = false, fontSize = 15 } = {}) {
  return EditorView.theme(
    {
      '&': {
        fontSize: `${fontSize}px`,
        backgroundColor: 'transparent',
        color: dark ? '#e2e8f0' : '#2f1f14',
      },
      '.cm-content': {
        padding: '20px 24px',
        caretColor: dark ? '#60a5fa' : '#8b5a2b',
        fontFamily:
          'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      },
      '.cm-gutters': {
        backgroundColor: dark ? '#0f172a' : '#e9e3d9',
        color: dark ? '#64748b' : '#7b6859',
        borderRight: dark ? '1px solid #1e293b' : '1px solid #d5cdc0',
      },
      '.cm-activeLine': {
        backgroundColor: dark ? 'rgba(30, 41, 59, 0.45)' : 'rgba(216, 208, 197, 0.4)',
      },
      '.cm-activeLineGutter': {
        backgroundColor: dark ? 'rgba(30, 41, 59, 0.65)' : 'rgba(207, 199, 187, 0.6)',
      },
      '.cm-selectionBackground, ::selection': {
        backgroundColor: dark ? 'rgba(59, 130, 246, 0.32) !important' : 'rgba(137, 106, 85, 0.24) !important',
      },
      '.cm-cursor': {
        borderLeftColor: dark ? '#60a5fa' : '#896a55',
        borderLeftWidth: '2px',
      },
    },
    { dark },
  );
}

/**
 * Builds the baseline CodeMirror 6 extension stack.
 *
 * Future engines (E3 CRDT delta observer, E4 remote presence/cursors) can be
 * appended via `extraExtensions` or reconfigured through `editorCompartments.external`
 * without altering the editor component or page layout.
 */
export function buildEditorExtensions({
  dark = false,
  fontSize = 15,
  showLineNumbers = true,
  wordWrap = true,
  tabSize = 2,
  readOnly = false,
  placeholderText = 'Start writing your document…',
  onDocChange,
  onLocalChangeSets,
  extraExtensions = [],
} = {}) {
  const updateListener = EditorView.updateListener.of((update) => {
    if (!update.docChanged) return;
    const isRemote = update.transactions.some((tr) => Boolean(tr.annotation(REMOTE_EDIT_ANNOTATION)));
    const nextDoc = update.state.doc.toString();
    if (onDocChange) {
      onDocChange(nextDoc, update);
    }
    if (!isRemote && onLocalChangeSets) {
      const changeSets = extractChangeSets(update);
      if (changeSets.length > 0) {
        onLocalChangeSets(changeSets, nextDoc, update);
      }
    }
  });

  return [
    history(),
    drawSelection(),
    bracketMatching(),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    highlightSelectionMatches(),
    markdown(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    syntaxHighlighting(HighlightStyle.define([])),
    cmPlaceholder(placeholderText),
    keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap]),
    editorCompartments.theme.of(createThemeExtension({ dark, fontSize })),
    editorCompartments.lineNumbers.of(showLineNumbers ? lineNumbers() : []),
    editorCompartments.wordWrap.of(wordWrap ? EditorView.lineWrapping : []),
    editorCompartments.tabSize.of([EditorState.tabSize.of(tabSize), indentUnit.of(' '.repeat(tabSize))]),
    editorCompartments.readOnly.of(EditorState.readOnly.of(readOnly)),
    editorCompartments.external.of(extraExtensions),
    updateListener,
  ];
}
