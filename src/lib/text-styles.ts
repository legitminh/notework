// \bold[…], \italic[…], \underline[…], \highlight[…] and \color[…, red] style text inside a
// line. They nest in any order. The color comes last, after a comma, like the size of a visual.

export type TextStyle = 'bold' | 'italic' | 'underline' | 'highlight' | 'color';
export interface StyledText {
  from: number;
  to: number;
  style: TextStyle;
  /** The text the style applies to, between the brackets and without the color. */
  textFrom: number;
  textTo: number;
  color?: string;
}

const start = /(?<!\\)\\(bold|italic|underline|highlight|color)\[/gi;
const hex = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const named = (value: string) => /^[a-z]+$/i.test(value) && typeof CSS !== 'undefined' && CSS.supports('color', value);

/** The styles that begin in a line and are not inside another style; `offset` is the line's position in the document. */
export function lineStyles(line: string, offset = 0): StyledText[] {
  const found: StyledText[] = [];
  const pattern = new RegExp(start);
  for (let match = pattern.exec(line); match; match = pattern.exec(line)) {
    const style = match[1].toLowerCase() as TextStyle, open = match.index + match[0].length;
    let depth = 1, comma = -1, close = open;
    for (; close < line.length; close++) {
      const char = line[close];
      if (char === '[') depth++;
      else if (char === ']') { if (!--depth) break; }
      else if (char === ',' && depth === 1) comma = close;
    }
    if (depth) continue;
    const last = comma < 0 ? '' : line.slice(comma + 1, close).trim();
    // A highlight takes only a # color, so highlighted text may end in ", red".
    const color = (style === 'color' || style === 'highlight') && (hex.test(last) || (style === 'color' && named(last))) ? last : undefined;
    // Without a color there is nothing to show; the source stays visible.
    if (style === 'color' && !color) continue;
    found.push({ from: offset + match.index, to: offset + close + 1, style, textFrom: offset + open, textTo: offset + (color ? comma : close), color });
    pattern.lastIndex = close + 1;
  }
  return found;
}

/** Every style in a line, nested ones included, outer before inner. */
export function allLineStyles(line: string, offset = 0): StyledText[] {
  return lineStyles(line).flatMap((style) => [
    { ...style, from: style.from + offset, to: style.to + offset, textFrom: style.textFrom + offset, textTo: style.textTo + offset },
    ...allLineStyles(line.slice(style.textFrom, style.textTo), offset + style.textFrom)
  ]);
}

export function styleCss({ style, color }: Pick<StyledText, 'style' | 'color'>) {
  switch (style) {
    case 'bold': return 'font-weight: bold';
    case 'italic': return 'font-style: italic';
    case 'underline': return 'text-decoration: underline';
    // Mixed with the page behind it, so text stays readable in light and dark themes.
    case 'highlight': return `background-color: color-mix(in srgb, ${color ?? '#ffd400'} 45%, transparent)`;
    case 'color': return `color: ${color}`;
  }
}

/** How styles are written, for the reference people and agents read. */
export const styleReference = [
  { usage: '\\bold[text]', detail: 'bold text' },
  { usage: '\\italic[text]', detail: 'italic text' },
  { usage: '\\underline[text]', detail: 'underlined text' },
  { usage: '\\highlight[text]', detail: 'highlighted text; \\highlight[text, #9be7ff] picks the color' },
  { usage: '\\color[text, red]', detail: 'colored text, with a color name or a # color such as #c0392b' }
] as const;
