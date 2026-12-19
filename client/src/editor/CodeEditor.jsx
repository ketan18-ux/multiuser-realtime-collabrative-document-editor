import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { indentUnit } from '@codemirror/language';
import {
  buildEditorExtensions,
  createThemeExtension,
  editorCompartments,
  REMOTE_EDIT_ANNOTATION,
} from './editorExtensions.js';
import { setRemoteCursorsEffect } from './remoteCursorsExtension.js';

export const CodeEditor = forwardRef(function CodeEditor(
  {
    value = '',
    onChange,
    onLocalEdit,
    onSelectionChange,
    remoteCursors = [],
    readOnly = false,
    dark = false,
    fontSize = 15,
    showLineNumbers = true,
    wordWrap = true,
    tabSize = 2,
    placeholder = 'Start writing your document…',
    extraExtensions = [],
    className = '',
  },
  ref,
) {
  const containerRef = useRef(null);
  const viewRef = useRef(null);
  const onChangeRef = useRef(onChange);
  const onLocalEditRef = useRef(onLocalEdit);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const isApplyingExternalValueRef = useRef(false);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    onLocalEditRef.current = onLocalEdit;
  }, [onLocalEdit]);

  useEffect(() => {
    onSelectionChangeRef.current = onSelectionChange;
  }, [onSelectionChange]);

  useEffect(() => {
    if (!containerRef.current) return undefined;

    const state = EditorState.create({
      doc: value,
      extensions: buildEditorExtensions({
        dark,
        fontSize,
        showLineNumbers,
        wordWrap,
        tabSize,
        readOnly,
        placeholderText: placeholder,
        extraExtensions,
        onDocChange: (nextDoc, update) => {
          if (isApplyingExternalValueRef.current) return;
          onChangeRef.current?.(nextDoc, update);
        },
        onLocalChangeSets: (changeSets, nextDoc, update) => {
          if (isApplyingExternalValueRef.current) return;
          onLocalEditRef.current?.({ changeSets, text: nextDoc, update });
        },
        onSelectionChange: (selection) => {
          if (isApplyingExternalValueRef.current) return;
          onSelectionChangeRef.current?.(selection);
        },
      }),
    });

    const view = new EditorView({
      state,
      parent: containerRef.current,
    });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        editorCompartments.theme.reconfigure(createThemeExtension({ dark, fontSize })),
        editorCompartments.lineNumbers.reconfigure(showLineNumbers ? lineNumbers() : []),
        editorCompartments.wordWrap.reconfigure(wordWrap ? EditorView.lineWrapping : []),
        editorCompartments.tabSize.reconfigure([
          EditorState.tabSize.of(tabSize),
          indentUnit.of(' '.repeat(tabSize)),
        ]),
        editorCompartments.readOnly.reconfigure(EditorState.readOnly.of(readOnly)),
      ],
    });
  }, [dark, fontSize, showLineNumbers, wordWrap, tabSize, readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: setRemoteCursorsEffect.of(remoteCursors),
    });
  }, [remoteCursors]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (value !== current) {
      let prefixLen = 0;
      const minLen = Math.min(current.length, value.length);
      while (prefixLen < minLen && current.charCodeAt(prefixLen) === value.charCodeAt(prefixLen)) {
        prefixLen += 1;
      }
      let suffixLen = 0;
      while (
        suffixLen < minLen - prefixLen &&
        current.charCodeAt(current.length - 1 - suffixLen) ===
          value.charCodeAt(value.length - 1 - suffixLen)
      ) {
        suffixLen += 1;
      }

      const from = prefixLen;
      const to = current.length - suffixLen;
      const insert = value.slice(prefixLen, value.length - suffixLen);

      isApplyingExternalValueRef.current = true;
      view.dispatch({
        changes: { from, to, insert },
        annotations: REMOTE_EDIT_ANNOTATION.of(true),
      });
      isApplyingExternalValueRef.current = false;
    }
  }, [value]);

  useImperativeHandle(ref, () => ({
    focus() {
      viewRef.current?.focus();
    },

    applyRemoteText(nextText) {
      const view = viewRef.current;
      if (!view || typeof nextText !== 'string') return false;
      const current = view.state.doc.toString();
      if (current === nextText) return false;
      let prefixLen = 0;
      const minLen = Math.min(current.length, nextText.length);
      while (
        prefixLen < minLen &&
        current.charCodeAt(prefixLen) === nextText.charCodeAt(prefixLen)
      ) {
        prefixLen += 1;
      }
      let suffixLen = 0;
      while (
        suffixLen < minLen - prefixLen &&
        current.charCodeAt(current.length - 1 - suffixLen) ===
          nextText.charCodeAt(nextText.length - 1 - suffixLen)
      ) {
        suffixLen += 1;
      }
      isApplyingExternalValueRef.current = true;
      try {
        view.dispatch({
          changes: {
            from: prefixLen,
            to: current.length - suffixLen,
            insert: nextText.slice(prefixLen, nextText.length - suffixLen),
          },
          annotations: REMOTE_EDIT_ANNOTATION.of(true),
        });
      } finally {
        isApplyingExternalValueRef.current = false;
      }
      return true;
    },
    applyRemotePatches(patches = []) {
      const view = viewRef.current;
      if (!view || !Array.isArray(patches) || patches.length === 0) return;
      view.dispatch({
        changes: patches.map((p) => ({ from: p.from, to: p.to ?? p.from, insert: p.insert ?? '' })),
        annotations: REMOTE_EDIT_ANNOTATION.of(true),
      });
    },
    wrapSelection(prefix, suffix = prefix, fallbackText = 'text') {
      const view = viewRef.current;
      if (!view || readOnly) return;
      const { from, to } = view.state.selection.main;
      const selected = view.state.sliceDoc(from, to);
      const inner = selected || fallbackText;
      const replacement = `${prefix}${inner}${suffix}`;
      view.dispatch({
        changes: { from, to, insert: replacement },
        selection: {
          anchor: from + prefix.length,
          head: from + prefix.length + inner.length,
        },
      });
      view.focus();
    },
    toggleLinePrefix(prefix) {
      const view = viewRef.current;
      if (!view || readOnly) return;
      const { from } = view.state.selection.main;
      const line = view.state.doc.lineAt(from);
      if (line.text.startsWith(prefix)) {
        view.dispatch({
          changes: { from: line.from, to: line.from + prefix.length, insert: '' },
        });
      } else {
        view.dispatch({
          changes: { from: line.from, to: line.from, insert: prefix },
        });
      }
      view.focus();
    },
  }));

  return (
    <div
      ref={containerRef}
      data-testid="codemirror-container"
      className={`min-h-[420px] w-full rounded-xl border border-[#CFC7BB] bg-[#F7F4EF] shadow-[0_6px_18px_-8px_rgba(58,39,26,0.18)] dark:border-slate-800 dark:bg-slate-900 dark:shadow-none ${className}`}
    />
  );
});
