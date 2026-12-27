// Shows \bold[…] and the other text styles as styled text. A style the cursor is in shows its source.
import type { Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { showsSource } from './block-display';
import { allLineStyles, styleCss } from './text-styles';

const hide = Decoration.replace({});

function decorate(view: EditorView): DecorationSet {
  const { doc, readOnly, selection } = view.state;
  const ranges: Range<Decoration>[] = [];
  for (const visible of view.visibleRanges) {
    for (let position = visible.from; position <= visible.to;) {
      const line = doc.lineAt(position);
      position = line.to + 1;
      for (const item of allLineStyles(line.text, line.from)) {
        if (item.textTo > item.textFrom) {
          ranges.push(Decoration.mark({ class: `cm-style-${item.style}`, attributes: { style: styleCss(item) } }).range(item.textFrom, item.textTo));
        }
        if (showsSource(view.state, item.from, item.to) || !readOnly && selection.ranges.some((range) => range.from <= item.to && range.to >= item.from)) continue;
        ranges.push(hide.range(item.from, item.textFrom), hide.range(item.textTo, item.to));
      }
    }
  }
  return Decoration.set(ranges, true);
}

export const styleDisplay = () => ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = decorate(view); }
  update(update: ViewUpdate) {
    if (update.docChanged || update.selectionSet || update.viewportChanged) this.decorations = decorate(update.view);
  }
}, { decorations: (plugin) => plugin.decorations });
