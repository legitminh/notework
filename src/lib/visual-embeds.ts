// \visual[file or URL] shows an image, drawing, or visual document. \width[…, size] and
// \height[…, size] size it, where a size is \minbox[n], \px[n], \em[n], \cm[n], or \inch[n];
// those units mean something only there. \inline[…] places it in the line like a large
// character: it takes its width in the line, draws over the lines below, and their text
// skips past it.

export type VisualUnit = 'minbox' | 'px' | 'em' | 'cm' | 'inch';
export interface VisualSize { value: number; unit: VisualUnit }
export interface VisualEmbed {
  from: number;
  to: number;
  /** The file or URL, as written. */
  name: string;
  /** Where the name is written, for renames. */
  nameFrom: number;
  width?: VisualSize;
  height?: VisualSize;
  inline: boolean;
}

const units: Record<string, VisualUnit> = { minbox: 'minbox', px: 'px', em: 'em', cm: 'cm', inch: 'inch' };
const cssUnits: Record<VisualUnit, (value: number) => string> = {
  minbox: (value) => `calc(${value} * var(--min-box, 1cm))`, px: (value) => `${value}px`,
  em: (value) => `${value}em`, cm: (value) => `${value}cm`, inch: (value) => `${value}in`
};
export const cssSize = ({ value, unit }: VisualSize) => cssUnits[unit](value);

type Parsed = Omit<VisualEmbed, 'from'>;

/** Parse one visual expression starting at `at`, or undefined when the text there is not one. */
function parse(text: string, at: number): Parsed | undefined {
  const head = /^\\(visual|width|height|inline)\[/i.exec(text.slice(at));
  if (!head) return;
  const command = head[1].toLowerCase(), open = at + head[0].length;
  if (command === 'visual') {
    const end = text.indexOf(']', open);
    const name = text.slice(open, end);
    if (end < 0 || !name.trim() || /[\[\r\n]/.test(name)) return;
    const lead = name.length - name.trimStart().length;
    return { to: end + 1, name: name.trim(), nameFrom: open + lead, inline: false };
  }
  let inner = parse(text, skipSpace(text, open));
  if (!inner) return;
  let at2 = skipSpace(text, inner.to);
  if (command === 'inline') {
    if (text[at2] !== ']') return;
    return { ...inner, to: at2 + 1, inline: true };
  }
  if (text[at2] !== ',') return;
  const size = /^\\([a-z]+)\[[ \t]*(\d+(?:\.\d+)?|\.\d+)[ \t]*\]/i.exec(text.slice(skipSpace(text, at2 + 1)));
  const unit = size && units[size[1].toLowerCase()];
  if (!size || !unit) return;
  at2 = skipSpace(text, skipSpace(text, at2 + 1) + size[0].length);
  if (text[at2] !== ']') return;
  return { ...inner, to: at2 + 1, [command]: { value: Number(size[2]), unit } };
}
const skipSpace = (text: string, at: number) => { while (text[at] === ' ' || text[at] === '\t') at++; return at; };

/** Every visual expression in a line, outermost only; `offset` is the line's position in the document. */
export function lineVisuals(line: string, offset = 0): VisualEmbed[] {
  const found: VisualEmbed[] = [];
  const start = /(?<!\\)\\(?:visual|width|height|inline)\[/gi;
  for (let match = start.exec(line); match; match = start.exec(line)) {
    const parsed = parse(line, match.index);
    if (!parsed) continue;
    found.push({ ...parsed, from: offset + match.index, to: offset + parsed.to, nameFrom: offset + parsed.nameFrom });
    start.lastIndex = parsed.to;
  }
  return found;
}

/** A line that holds only block visuals: it shows as the visuals, not as text. */
export const onlyVisuals = (line: string) => {
  const visuals = lineVisuals(line);
  if (!visuals.length || visuals.some((visual) => visual.inline)) return false;
  let rest = line;
  for (const visual of [...visuals].reverse()) rest = rest.slice(0, visual.from) + rest.slice(visual.to);
  return !rest.trim();
};

/** The files a document's visuals name (online URLs excluded). */
export function visualNames(lines: Iterable<string>, isOnline: (name: string) => boolean) {
  const names = new Set<string>();
  for (const line of lines) for (const visual of lineVisuals(line)) if (!isOnline(visual.name)) names.add(visual.name);
  return names;
}

/** Rewrite the names of visuals in `text` through `rename`. */
export function renameVisuals(text: string, rename: (name: string) => string | undefined) {
  return text.split('\n').map((line) => {
    let result = line;
    for (const visual of lineVisuals(line).reverse()) {
      const updated = rename(visual.name);
      if (updated) result = result.slice(0, visual.nameFrom) + updated + result.slice(visual.nameFrom + visual.name.length);
    }
    return result;
  }).join('\n');
}

/** How visuals are written, for the reference people and agents read. */
export const visualReference = [
  { usage: '\\visual[file or URL]', detail: 'show an image, drawing, or visual document on its own line, as wide as the text' },
  { usage: '\\width[\\visual[…], \\minbox[3]]', detail: 'set its width; the height follows its proportions' },
  { usage: '\\height[\\visual[…], \\px[120]]', detail: 'set its height; with both \\width and \\height it fits inside that box, keeping its proportions' },
  { usage: '\\minbox[n], \\px[n], \\em[n], \\cm[n], \\inch[n]', detail: 'sizes, written only as the second part of \\width or \\height: min-boxes (the app’s layout unit), pixels, the text size, centimeters, inches' },
  { usage: '\\inline[\\visual[…]]', detail: 'place it in the line like a large character, one line tall unless sized: it takes its width in the line, draws over the lines below, and their text skips past it. sizing and \\inline nest in any order, e.g. \\inline[\\width[\\visual[a.png], \\em[4]]]' }
] as const;
