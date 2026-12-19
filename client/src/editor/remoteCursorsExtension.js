import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';

const CURSOR_PALETTE = [
  '#2563eb', // blue
  '#d97706', // amber
  '#059669', // emerald
  '#db2777', // pink
  '#7c3aed', // violet
  '#0891b2', // cyan
];

export function pickCursorColor(userId) {
  const str = String(userId || '');
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) | 0;
  }
  return CURSOR_PALETTE[Math.abs(hash) % CURSOR_PALETTE.length];
}

export const setRemoteCursorsEffect = StateEffect.define();

class RemoteCursorWidget extends WidgetType {
  constructor(name, color) {
    super();
    this.name = name;
    this.color = color;
  }

  eq(other) {
    return other.name === this.name && other.color === this.color;
  }

  toDOM() {
    const wrapper = document.createElement('span');
    wrapper.className = 'cm-remote-cursor';
    wrapper.style.position = 'relative';
    wrapper.style.display = 'inline-block';
    wrapper.style.width = '0px';
    wrapper.style.height = '1.2em';
    wrapper.style.verticalAlign = 'text-bottom';
    wrapper.style.borderLeft = `2px solid ${this.color}`;
    wrapper.style.pointerEvents = 'none';

    const label = document.createElement('span');
    label.textContent = this.name;
    label.style.position = 'absolute';
    label.style.top = '-1.35em';
    label.style.left = '-1px';
    label.style.padding = '1px 5px';
    label.style.borderRadius = '4px';
    label.style.backgroundColor = this.color;
    label.style.color = '#ffffff';
    label.style.fontSize = '10px';
    label.style.fontWeight = '600';
    label.style.lineHeight = '1.2';
    label.style.whiteSpace = 'nowrap';
    label.style.zIndex = '20';
    label.style.boxShadow = '0 1px 3px rgba(0,0,0,0.2)';

    wrapper.appendChild(label);
    return wrapper;
  }

  ignoreEvent() {
    return true;
  }
}

function buildDecorations(docLength, cursors) {
  if (!Array.isArray(cursors) || cursors.length === 0) {
    return Decoration.none;
  }
  const ranges = [];
  for (const cursor of cursors) {
    if (!cursor) continue;
    const color = pickCursorColor(cursor.userId);
    const head = Math.max(0, Math.min(docLength, Number(cursor.head) || 0));
    const anchor = Math.max(0, Math.min(docLength, Number(cursor.anchor) || 0));

    if (anchor !== head) {
      const from = Math.min(anchor, head);
      const to = Math.max(anchor, head);
      ranges.push(
        Decoration.mark({
          attributes: {
            style: `background-color: ${color}29;`,
          },
        }).range(from, to),
      );
    }

    ranges.push(
      Decoration.widget({
        widget: new RemoteCursorWidget(cursor.name || 'Collaborator', color),
        side: 1,
      }).range(head),
    );
  }
  return Decoration.set(ranges, true);
}

export const remoteCursorsField = StateField.define({
  create() {
    return Decoration.none;
  },
  update(decorations, tr) {
    let next = decorations.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setRemoteCursorsEffect)) {
        next = buildDecorations(tr.state.doc.length, effect.value);
      }
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function remoteCursorsExtension() {
  return [remoteCursorsField];
}
