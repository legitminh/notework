import { Decoration, EditorView, MatchDecorator, ViewPlugin, WidgetType, type ViewUpdate } from '@codemirror/view';
import { showsSource } from './block-display';
import { symbolPattern, symbolShorthands } from './symbol-shorthand';

class SymbolWidget extends WidgetType {
  constructor(readonly source: string, readonly symbol: string) { super(); }
  eq(other: SymbolWidget) { return this.source === other.source; }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-symbol';
    span.textContent = this.symbol;
    span.title = this.source;
    return span;
  }
  ignoreEvent() { return false; }
}

export function symbolDisplay() {
  const matcher = new MatchDecorator({
    regexp: new RegExp(symbolPattern),
    decoration(match, view, from) {
      const symbol = symbolShorthands.get(match[1]);
      if (!symbol) return null;
      const to = from + match[0].length;
      if (showsSource(view.state, from, to) || !view.state.readOnly && view.state.selection.ranges.some((range) => range.from <= to && range.to >= from)) return null;
      return Decoration.replace({ widget: new SymbolWidget(match[0], symbol) });
    }
  });
  // A doubled backslash keeps a command as plain text, shown with one backslash: \\alpha shows as \alpha.
  const escapes = new MatchDecorator({
    regexp: /(?<!\\)\\(?=\\[A-Za-z])/g,
    decoration(match, view, from) {
      if (showsSource(view.state, from, from + 2) || !view.state.readOnly && view.state.selection.ranges.some((range) => range.from <= from + 2 && range.to >= from)) return null;
      return Decoration.replace({});
    }
  });
  return ViewPlugin.fromClass(class {
    decorations;
    escaped;
    constructor(view: EditorView) { this.decorations = matcher.createDeco(view); this.escaped = escapes.createDeco(view); }
    update(update: ViewUpdate) {
      const full = update.selectionSet || update.docChanged;
      this.decorations = full ? matcher.createDeco(update.view) : matcher.updateDeco(update, this.decorations);
      this.escaped = full ? escapes.createDeco(update.view) : escapes.updateDeco(update, this.escaped);
    }
  }, { decorations: (plugin) => plugin.decorations, provide: (plugin) => EditorView.decorations.of((view) => view.plugin(plugin)?.escaped ?? Decoration.none) });
}
