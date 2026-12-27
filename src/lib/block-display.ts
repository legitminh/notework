// Shows \list and \table as lists and tables. Only the cell the cursor is in shows its source,
// or the comma it is at; the rest of the table stays as it reads.
import { StateField, type EditorState, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { innerLists, listItems, textBlocks, type Span, type TextBlock } from './text-blocks';

class TextWidget extends WidgetType {
  constructor(readonly className: string, readonly text: string, readonly style = '') { super(); }
  eq(other: TextWidget) { return this.className === other.className && this.text === other.text && this.style === other.style; }
  toDOM() {
    const span = document.createElement('span');
    span.className = this.className; span.textContent = this.text; span.style.cssText = this.style;
    return span;
  }
  ignoreEvent() { return false; }
}
class BreakWidget extends WidgetType {
  eq() { return true; }
  toDOM() { return document.createElement('br'); }
  ignoreEvent() { return false; }
}

const hide = Decoration.replace({});
const hideLine = Decoration.replace({ block: true });
const lineBreak = Decoration.replace({ widget: new BreakWidget() });

interface Display { blocks: TextBlock[]; /** List markers and cells, which wrap other decorations. */ outer: DecorationSet; inner: DecorationSet; markers: DecorationSet; /** Where the source shows. */ raw: Span[] }

function display(state: EditorState, blocks: TextBlock[]): Display {
  const outer: Range<Decoration>[] = [], inner: Range<Decoration>[] = [], markers: Range<Decoration>[] = [], raw: Span[] = [];
  const { doc } = state;
  const touched = (from: number, to: number) => !state.readOnly && state.selection.ranges.some((range) => range.from <= to && range.to >= from);
  const conceal = (from: number, to: number) => { if (to > from) inner.push(hide.range(from, to)); };
  /** The command's own part of a line: the whole line when nothing else is on it. */
  const frame = (span: Span) => {
    const first = doc.lineAt(span.from), last = doc.lineAt(span.to);
    if (touched(span.from, span.to)) { raw.push(span); return; }
    if (first.from === last.from && !doc.sliceString(first.from, span.from).trim() && !doc.sliceString(span.to, last.to).trim()) inner.push(hideLine.range(first.from, first.to));
    else conceal(span.from, span.to);
  };
  const escapes = (from: number, to: number) => {
    for (const match of doc.sliceString(from, to).matchAll(/\\(?=[[\]])/g)) conceal(from + match.index, from + match.index + 1);
  };

  for (const block of blocks) {
    if (block.type === 'list') {
      for (const list of [block, ...innerLists(block)]) { frame(list.open); if (list.close.from >= list.open.to) frame(list.close); }
      for (const { item, list } of listItems(block)) {
        const active = touched(item.from, item.to), indent = list.level * 3;
        const mark = (from: number, to: number, text: string, side: boolean) => {
          const widget = new TextWidget('cm-list-marker', text, `padding-left: ${indent + (text ? 0 : item.marker.length)}ch`);
          if (to > from) markers.push(Decoration.replace({ widget }).range(from, to));
          else if (side) inner.push(Decoration.widget({ widget, side: -1 }).range(from));
        };
        mark(item.line === list.open.to ? item.from : item.line, item.from, item.marker, true);
        if (!item.group) { if (!active) escapes(item.from, item.to); continue; }
        if (active) raw.push(item);
        else { conceal(item.from, item.lines[0].from); conceal(item.lines.at(-1)!.to, item.to); for (const line of item.lines) escapes(line.from, line.to); }
        for (const line of item.lines.slice(1)) mark(doc.lineAt(line.from).from, line.from, '', false);
      }
      continue;
    }
    const alone = { open: doc.lineAt(block.open.to).number !== (block.rows[0] && doc.lineAt(block.rows[0].from).number), close: doc.lineAt(block.close.from).number !== (block.rows.length && doc.lineAt(block.rows.at(-1)!.to).number) };
    if (alone.open) frame(block.open);
    if (alone.close && (block.rows.length || doc.lineAt(block.open.to).number !== doc.lineAt(block.close.from).number)) frame(block.close);
    block.rows.forEach((row, index) => {
      // The commands on the same line as a row belong to its first and last cell.
      const from = !index && !alone.open ? doc.lineAt(block.open.from).from : row.from;
      const to = index === block.rows.length - 1 && !alone.close ? doc.lineAt(block.close.to).to : row.to;
      outer.push(Decoration.line({ class: 'cm-table-row', attributes: { style: `--table-columns: ${block.columns}` } }).range(doc.lineAt(from).from));
      row.cells.forEach((cell, column) => {
        const last = column === row.cells.length - 1, start = column ? row.cells[column - 1].end : from, end = last ? to : cell.end;
        const style = `grid-area: ${Math.floor(column / block.columns) + 1} / ${column % block.columns + 1}`;
        if (end > start) outer.push(Decoration.mark({ class: 'cm-table-cell', attributes: { style, 'data-cell': `${index}:${column}` } }).range(start, end));
        else outer.push(Decoration.widget({ widget: new TextWidget('cm-table-cell', '', style), side: 1 }).range(start));
        const shown: Span[] = [];
        const show = (a: number, b: number) => { if (b > a && shown.at(-1)?.to !== a) shown.push({ from: a, to: b }); else if (b > a) shown.at(-1)!.to = b; };
        const active = touched(cell.from, cell.to);
        const inside = (a: number, b: number) => !state.readOnly && state.selection.ranges.some((range) => range.from < b && range.to > a);
        const head = !column && start < cell.from && touched(start, cell.from - 1), next = last ? undefined : row.cells[column + 1];
        const between = !!next && inside(cell.to, next.from), tail = last && end > cell.to && inside(cell.to, end + 1);
        if (head) show(start, cell.from);
        if (active) show(cell.from, cell.to); else show(cell.text.from, cell.text.to);
        if (between) show(cell.to, cell.end);
        if (tail) show(cell.to, end);
        let at = start;
        for (const span of shown) { conceal(at, span.from); at = span.to; }
        conceal(at, end);
        if (active) raw.push({ from: cell.from, to: cell.to });
        else escapes(cell.text.from, cell.text.to);
        for (const span of shown) for (const match of doc.sliceString(span.from, span.to).matchAll(/\n/g)) inner.push(lineBreak.range(span.from + match.index, span.from + match.index + 1));
      });
    });
  }
  return { blocks, outer: Decoration.set(outer, true), inner: Decoration.set(inner, true), markers: Decoration.set(markers, true), raw };
}

const blockField = StateField.define<Display>({
  create: (state) => display(state, textBlocks(state.doc.toString())),
  update(value, { docChanged, selection, state }) {
    if (docChanged) return display(state, textBlocks(state.doc.toString()));
    return selection && value.blocks.length ? display(state, value.blocks) : value;
  },
  provide: (field) => [
    EditorView.outerDecorations.from(field, (value) => value.outer),
    EditorView.decorations.from(field, (value) => value.inner),
    EditorView.decorations.from(field, (value) => value.markers),
    EditorView.atomicRanges.of((view) => view.state.field(field).markers)
  ]
});

/** Whether a table or list shows its source here, so nothing inside it should be hidden. */
export const showsSource = (state: EditorState, from: number, to: number) =>
  state.field(blockField, false)?.raw.some((span) => span.from <= from && span.to >= to) ?? false;

export const blockDisplay = () => [blockField, EditorView.baseTheme({
  '.cm-list-marker': { whiteSpace: 'pre', color: 'color-mix(in srgb, var(--primary) 70%, var(--background))', marginRight: '1ch' },
  '.cm-line.cm-table-row': { display: 'grid', gridTemplateColumns: 'repeat(var(--table-columns), minmax(0, 1fr))', columnGap: '1ch', alignItems: 'start' },
  '.cm-table-cell': { minWidth: '0', minHeight: '1lh', whiteSpace: 'break-spaces', overflowWrap: 'anywhere' },
  // CodeMirror's own cursor helpers are not cells.
  '.cm-table-row > .cm-widgetBuffer': { position: 'absolute' }
})];
