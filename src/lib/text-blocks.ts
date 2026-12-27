// \list.bullet[…], \list.indexed[…], \list.oneindexed[…] and \table 2 […] span several lines.
//
//   \list.oneindexed[        \table 2 [
//     first                  name, age
//     \list.bullet[          Ada, [36, she says]
//       inside first         ]
//     ]
//     second
//   ]
//
// A list has one item on each line, two spaces in. A table has one row on each line and commas
// between cells. [ ] groups: a cell with commas or several lines, or an item of several lines.
// A bracket that should not count is written \[ or \].
const exactWikiPattern = /^\[\[[^\[\]\n]+\]\]$/;

export type ListKind = 'bullet' | 'indexed' | 'oneindexed';
export interface Span { from: number; to: number }
export interface ListItem extends Span {
  /** Where its first line starts, before the spaces. */
  line: number;
  /** Its text, line by line. More than one line is written as a group. */
  lines: Span[];
  group: boolean;
  marker: string;
}
export interface ListBlock extends Span { type: 'list'; kind: ListKind; level: number; open: Span; close: Span; entries: (ListItem | ListBlock)[] }
export interface TableCell extends Span {
  /** What the cell says, without the brackets of a group. */
  text: Span;
  group: boolean;
  /** Where the next cell's part of the row begins: after the comma. */
  end: number;
}
export interface TableBlock extends Span { type: 'table'; columns: number; open: Span; close: Span; rows: (Span & { cells: TableCell[] })[] }
export type TextBlock = ListBlock | TableBlock;

export const blockStart = /^[ \t]*\\(?:list\.(bullet|indexed|oneindexed)|table[ \t]+(\d{1,2}))[ \t]*\[/i;
const isItem = (entry: ListItem | ListBlock): entry is ListItem => !('type' in entry);

/** The bracket that closes the one at `open`, or -1. */
function closing(text: string, open: number, limit = text.length) {
  for (let at = open, depth = 0; at < limit; at++) {
    if (text[at] === '\\' && (text[at + 1] === '[' || text[at + 1] === ']')) at++;
    else if (text[at] === '[') depth++;
    else if (text[at] === ']' && !--depth) return at;
  }
  return -1;
}
const lineEnd = (text: string, from: number) => { const at = text.indexOf('\n', from); return at < 0 ? text.length : at; };

function parseBlock(text: string, start: number, level: number, limit: number): TextBlock | undefined {
  const match = blockStart.exec(text.slice(start, lineEnd(text, start)));
  if (!match) return undefined;
  const bracket = start + match[0].length - 1, close = closing(text, bracket, limit);
  if (close < 0) return undefined;
  const to = lineEnd(text, close);
  if (text.slice(close + 1, to).trim()) return undefined;
  const block = { from: start, to, open: { from: start, to: bracket + 1 }, close: { from: close, to } };
  return match[1] ? { type: 'list', kind: match[1].toLowerCase() as ListKind, level, ...block, entries: listEntries(text, bracket + 1, close, /^[ \t]*/.exec(match[0])![0].length + 2, level, match[1].toLowerCase() as ListKind) }
    : { type: 'table', columns: Math.max(1, Number(match[2])), ...block, rows: tableRows(text, bracket + 1, close) };
}

function listEntries(text: string, start: number, close: number, indent: number, level: number, kind: ListKind) {
  const entries: (ListItem | ListBlock)[] = [];
  const inset = (from: number, to: number) => { let at = from; while (at < to && at - from < indent && text[at] === ' ') at++; return at; };
  let count = kind === 'indexed' ? 0 : 1;
  for (let line = start; line <= close;) {
    const to = Math.min(lineEnd(text, line), close);
    // Nothing after the opening bracket or before the closing one is not an item.
    if ((line === start || to === close) && !text.slice(line, to).trim()) { line = to + 1; continue; }
    const nested = line === start ? undefined : parseBlock(text, line, level + 1, close);
    if (nested?.type === 'list') { entries.push(nested); line = nested.to + 1; continue; }
    const from = line === start ? line : inset(line, to), marker = kind === 'bullet' ? '•' : `${count++}.`;
    const end = text[from] === '[' ? closing(text, from, close) : -1;
    const last = end > to ? Math.min(lineEnd(text, end), close) : to;
    if (end > to && !text.slice(end + 1, last).trim()) {
      const lines: Span[] = [];
      for (let at = from + 1; at <= end;) { const stop = Math.min(lineEnd(text, at), end); lines.push({ from: at === from + 1 ? at : inset(at, stop), to: stop }); at = stop + 1; }
      entries.push({ line, from, to: end + 1, lines, group: true, marker });
      line = last + 1;
    } else { entries.push({ line, from, to, lines: [{ from, to }], group: false, marker }); line = to + 1; }
  }
  return entries;
}

function tableRows(text: string, start: number, close: number) {
  const rows: TableBlock['rows'] = [];
  let from = start, cells: TableCell[] = [], cell = start;
  const finish = (end: number, next: number) => {
    let a = cell, b = end;
    while (a < b && /\s/.test(text[a])) a++;
    while (b > a && /\s/.test(text[b - 1])) b--;
    // [[a link]] is a link, not a group.
    const group = b - a > 1 && text[a] === '[' && closing(text, a, b) === b - 1 && !exactWikiPattern.test(text.slice(a, b));
    cells.push({ from: a, to: b, text: group ? { from: a + 1, to: b - 1 } : { from: a, to: b }, group, end: next });
    cell = next;
  };
  for (let at = start, depth = 0; at <= close; at++) {
    if (text[at] === '\\' && (text[at + 1] === '[' || text[at + 1] === ']')) { at++; continue; }
    if (at === close || (!depth && text[at] === '\n')) {
      if (text.slice(from, at).trim()) { finish(at, at); rows.push({ from, to: at, cells }); }
      from = cell = at + 1; cells = [];
    } else if (text[at] === '[') depth++;
    else if (text[at] === ']') depth--;
    else if (!depth && text[at] === ',') finish(at, at + 1);
  }
  return rows;
}

/** The lists and tables of a document, outermost first; a list holds the lists inside it. */
export function textBlocks(text: string): TextBlock[] {
  const blocks: TextBlock[] = [];
  if (!/\\(?:list\.|table\b)/i.test(text)) return blocks;
  for (let line = 0; line <= text.length;) {
    const block = parseBlock(text, line, 0, text.length);
    if (block) blocks.push(block);
    line = (block ? block.to : lineEnd(text, line)) + 1;
  }
  return blocks;
}

/** Every item of a list and of the lists inside it, in order. */
export function listItems(list: ListBlock): { item: ListItem; list: ListBlock }[] {
  return list.entries.flatMap((entry) => isItem(entry) ? [{ item: entry, list }] : listItems(entry));
}
export const innerLists = (list: ListBlock): ListBlock[] => list.entries.flatMap((entry) => isItem(entry) ? [] : [entry, ...innerLists(entry)]);

/** Mark the brackets that have no partner, so they do not open or close a group. */
export function escapeBrackets(text: string) {
  const open: number[] = [], alone: number[] = [];
  for (let at = 0; at < text.length; at++) if (text[at] === '[') open.push(at); else if (text[at] === ']' && open.pop() === undefined) alone.push(at);
  const marks = new Set([...open, ...alone]);
  return marks.size ? [...text].length === text.length ? [...text].map((ch, at) => marks.has(at) ? '\\' + ch : ch).join('') : text.replace(/[[\]]/g, (ch, at: number) => marks.has(at) ? '\\' + ch : ch) : text;
}
/** A cell as it is written in a table: grouped where its commas, lines or spaces would be read as the table's. */
export function writeCell(text: string) {
  let cell = escapeBrackets(text), depth = 0, comma = false;
  for (const ch of cell) if (ch === '[') depth++; else if (ch === ']') depth--; else if (ch === ',' && !depth) comma = true;
  if (cell[0] === '[' && closing(cell, 0) === cell.length - 1 && !exactWikiPattern.test(cell)) cell = `\\[${cell.slice(1, -1)}\\]`;
  return comma || /\n/.test(cell) || cell !== cell.trim() ? `[${cell}]` : cell;
}

export const blockReference = [
  { usage: '\\list.bullet[…]', detail: 'a list with bullets: one item on each line, indented by 2 spaces, and ] on its own line. put a list inside a list to nest it. [ ] groups an item of several lines' },
  { usage: '\\list.indexed[…]', detail: 'a numbered list that starts at 0' },
  { usage: '\\list.oneindexed[…]', detail: 'a numbered list that starts at 1' },
  { usage: '\\table 2 […]', detail: 'a table of 2 equally wide columns: one row on each line, with commas between cells. [ ] groups a cell that has commas or several lines: name, [a, b]' }
] as const;
