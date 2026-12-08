import { StateField, type EditorState, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';

/** Markdown files show headings, emphasis, code, quotes and links formatted, like a preview. */
export const isMarkdownName = (name: string) => /\.(md|markdown)$/i.test(name);

// HTML's default h1–h6 sizes, as in pretty display.
const headingSizes = [2, 1.5, 1.17, 1, .83, .67];
const hide = Decoration.replace({});
const fenceLine = Decoration.line({ class: 'cm-md-code-block' });
const fenceMark = Decoration.line({ class: 'cm-md-code-block cm-md-fence' });
const quoteLine = Decoration.line({ class: 'cm-md-quote' });
const ruleLine = Decoration.line({ class: 'cm-md-rule' });
const marks = {
  strong: Decoration.mark({ class: 'cm-md-strong' }),
  emphasis: Decoration.mark({ class: 'cm-md-emphasis' }),
  strike: Decoration.mark({ class: 'cm-md-strike' }),
  code: Decoration.mark({ class: 'cm-md-code' }),
  syntax: Decoration.mark({ class: 'cm-md-syntax' }),
  bullet: Decoration.mark({ class: 'cm-md-bullet' })
};
const headingLines = headingSizes.map((size, index) => Decoration.line({
  class: `cm-md-heading cm-md-h${index + 1}`, attributes: { style: `--md-size: ${size}em` }
}));

/** Lines inside fenced code blocks (``` or ~~~), opening and closing lines included. */
function fences(doc: Text) {
  const lines = new Map<number, 'fence' | 'code'>();
  let open: string | undefined, number = 0;
  for (const line of doc.iterLines()) {
    number++;
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (open) {
      if (marker && marker[0] === open[0] && marker.length >= open.length && !line.trim().slice(marker.length)) {
        lines.set(number, 'fence'); open = undefined;
      } else lines.set(number, 'code');
    } else if (marker) { lines.set(number, 'fence'); open = marker; }
  }
  return lines;
}
const fenceField = StateField.define({
  create: (state) => fences(state.doc),
  update: (value, transaction) => transaction.docChanged ? fences(transaction.state.doc) : value
});

// Inline syntax, in order of precedence: code spans first, so nothing inside them is formatted.
const inline: { pattern: RegExp; mark: Decoration; open: number; close: number }[] = [
  { pattern: /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, mark: marks.code, open: -1, close: -1 },
  { pattern: /(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, mark: marks.strong, open: 2, close: 2 },
  { pattern: /~~(?=\S)(.+?)(?<=\S)~~/g, mark: marks.strike, open: 2, close: 2 },
  { pattern: /(?<![*\w\\])\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?![*\w])|(?<![_\w\\])_(?=[^\s_])(.+?)(?<=[^\s_])_(?![_\w])/g, mark: marks.emphasis, open: 1, close: 1 }
];
const link = /(!?)\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"\n]*")?\)/g;

/** A link to another resource is followed like a wiki link; web addresses open outside. */
const external = (href: string) => /^[a-z][a-z\d+.-]*:/i.test(href);
function linkTarget(href: string) {
  try { return decodeURIComponent(href.replace(/[#?].*$/, '')); } catch { return href; }
}

function decorate(state: EditorState, from: number, to: number, readOnly: boolean) {
  const { doc } = state;
  const code = state.field(fenceField);
  const active = new Set(readOnly ? [] : state.selection.ranges.flatMap((range) => {
    const first = doc.lineAt(range.from).number, last = doc.lineAt(range.to).number;
    return Array.from({ length: last - first + 1 }, (_, index) => first + index);
  }));
  const ranges: Range<Decoration>[] = [];
  for (let position = from; position <= to;) {
    const line = doc.lineAt(position);
    position = line.to + 1;
    const block = code.get(line.number);
    if (block) { ranges.push((block === 'fence' ? fenceMark : fenceLine).range(line.from)); continue; }
    const editing = active.has(line.number);
    const syntax = (start: number, end: number) => { if (end > start) ranges.push((editing ? marks.syntax : hide).range(start, end)); };
    const text = line.text;
    let body = 0;

    const heading = /^ {0,3}(#{1,6})(?:[ \t]+|$)/.exec(text);
    if (heading) {
      ranges.push(headingLines[heading[1].length - 1].range(line.from));
      syntax(line.from, line.from + heading[0].length);
      body = heading[0].length;
    } else if (/^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(text)) {
      ranges.push(ruleLine.range(line.from));
      if (!editing) ranges.push(Decoration.replace({}).range(line.from, line.to));
      continue;
    } else {
      const quote = /^ {0,3}(?:>[ \t]?)+/.exec(text);
      if (quote) { ranges.push(quoteLine.range(line.from)); syntax(line.from, line.from + quote[0].length); body = quote[0].length; }
      const bullet = /^([ \t]*)([-*+]|\d+[.)])[ \t]/.exec(text.slice(body));
      if (bullet) ranges.push(marks.bullet.range(line.from + body + bullet[1].length, line.from + body + bullet[1].length + bullet[2].length));
    }

    // Inline marks, without overlapping an earlier match.
    const taken: [number, number][] = [];
    const free = (start: number, end: number) => !taken.some(([a, b]) => start < b && end > a);
    for (const match of text.slice(body).matchAll(link)) {
      const start = line.from + body + match.index!, end = start + match[0].length;
      const [, image, label, href] = match;
      const labelFrom = start + image.length + 1, labelTo = labelFrom + label.length;
      taken.push([start, end]);
      syntax(start, labelFrom);
      ranges.push(Decoration.mark({
        class: 'cm-md-link',
        attributes: external(href) ? { 'data-md-href': href, title: href } : { 'data-wiki-target': linkTarget(href), title: href }
      }).range(labelFrom, labelTo));
      syntax(labelTo, end);
    }
    for (const { pattern, mark, open, close } of inline) {
      for (const match of text.slice(body).matchAll(pattern)) {
        const start = line.from + body + match.index!, end = start + match[0].length;
        if (!free(start, end)) continue;
        taken.push([start, end]);
        const opening = open < 0 ? match[1].length : open, closing = close < 0 ? match[1].length : close;
        syntax(start, start + opening);
        ranges.push(mark.range(start + opening, end - closing));
        syntax(end - closing, end);
      }
    }
  }
  return Decoration.set(ranges, true);
}

const theme = EditorView.baseTheme({
  '.cm-md-heading': { fontWeight: 'bold', fontSize: 'var(--md-size)', lineHeight: '1.3', paddingTop: '.35em' },
  '.cm-md-strong': { fontWeight: 'bold' },
  '.cm-md-emphasis': { fontStyle: 'italic' },
  '.cm-md-strike': { textDecoration: 'line-through' },
  '.cm-md-code': { backgroundColor: 'color-mix(in srgb, var(--primary) 10%, transparent)', borderRadius: '3px' },
  '.cm-md-code-block': { backgroundColor: 'color-mix(in srgb, var(--primary) 7%, transparent)' },
  '.cm-md-fence': { opacity: '.6' },
  '.cm-md-quote': { borderLeft: '3px solid color-mix(in srgb, var(--primary) 35%, transparent)', paddingLeft: '10px', fontStyle: 'italic' },
  '.cm-md-rule': { borderBottom: '1px solid color-mix(in srgb, var(--primary) 40%, transparent)' },
  '.cm-md-syntax, .cm-md-bullet': { opacity: '.55' },
  '.cm-md-link': { color: 'color-mix(in srgb, #4c8ce4 85%, var(--primary))', cursor: 'pointer' },
  '.cm-md-link:hover': { textDecoration: 'underline' }
});

/** Formats markdown as it is written. Syntax shows again on lines with the cursor, so it stays editable. */
export function markdownDisplay(readOnly = false) {
  const plugin = ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = this.build(view); }
    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet || update.viewportChanged) this.decorations = this.build(update.view);
    }
    build(view: EditorView) {
      const sets = view.visibleRanges.map(({ from, to }) => decorate(view.state, from, to, readOnly));
      return sets.length === 1 ? sets[0] : Decoration.set(sets.flatMap((set) => {
        const ranges: Range<Decoration>[] = [];
        for (let cursor = set.iter(); cursor.value; cursor.next()) ranges.push(cursor.value.range(cursor.from, cursor.to));
        return ranges;
      }), true);
    }
  }, { decorations: (plugin) => plugin.decorations });
  const openExternal = EditorView.domEventHandlers({
    click(event) {
      if (readOnly || event.button !== 0 || !(event.target instanceof Element)) return false;
      const href = event.target.closest<HTMLElement>('[data-md-href]')?.dataset.mdHref;
      if (!href || !/^(https?|mailto):/i.test(href)) return false;
      event.preventDefault();
      window.open(href, '_blank', 'noopener');
      return true;
    }
  });
  return [fenceField, plugin, theme, openExternal];
}
