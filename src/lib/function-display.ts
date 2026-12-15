// Shows \func definitions as nothing and each call as its expansion. Calls may take arguments
// from the next lines, so the decorations come from a state field.
import { StateField, type EditorState, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { layoutFunctions } from './functions';
import { renderSymbolShorthands } from './symbol-shorthand';

class ExpansionWidget extends WidgetType {
  constructor(readonly text: string, readonly source: string) { super(); }
  eq(other: ExpansionWidget) { return this.text === other.text; }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-function-call';
    span.textContent = this.text;
    span.title = this.source;
    return span;
  }
  ignoreEvent() { return false; }
}

function decorate(state: EditorState): DecorationSet {
  const text = state.doc.toString();
  if (!/\\func\[/i.test(text)) return Decoration.none;
  const { definitions, calls, escapes } = layoutFunctions(text);
  // While editing, whatever the cursor is in shows its source.
  const touched = (from: number, to: number) => !state.readOnly && state.selection.ranges.some((range) => range.from <= to && range.to >= from);
  const ranges: Range<Decoration>[] = [];
  const hiddenLines = new Set<number>();
  for (const definition of definitions) {
    if (touched(definition.from, definition.to)) continue;
    const line = state.doc.lineAt(definition.from);
    // A line of only definitions hides the whole line.
    if (definition.to <= line.to && line.to < state.doc.length && !touched(line.from, line.to)) {
      let rest = line.text;
      for (const other of definitions) if (other.from >= line.from && other.to <= line.to) rest = rest.slice(0, other.from - line.from) + ' '.repeat(other.to - other.from) + rest.slice(other.to - line.from);
      if (!rest.trim()) {
        if (!hiddenLines.has(line.from)) ranges.push(Decoration.replace({}).range(line.from, line.to + 1));
        hiddenLines.add(line.from);
        continue;
      }
    }
    ranges.push(Decoration.replace({}).range(definition.from, definition.to));
  }
  for (const call of calls) {
    if (touched(call.from, call.to)) continue;
    ranges.push(Decoration.replace({ widget: new ExpansionWidget(renderSymbolShorthands(call.text), state.sliceDoc(call.from, call.to)) }).range(call.from, call.to));
  }
  for (const at of escapes) if (!touched(at, at + 1)) ranges.push(Decoration.replace({}).range(at, at + 1));
  return Decoration.set(ranges, true);
}

export function functionDisplay() {
  return StateField.define<DecorationSet>({
    create: decorate,
    update(value, transaction) { return transaction.docChanged || transaction.selection ? decorate(transaction.state) : value; },
    provide: (field) => EditorView.decorations.from(field)
  });
}
