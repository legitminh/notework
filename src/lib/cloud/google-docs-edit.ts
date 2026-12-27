// Editing a Google Doc as Notework text without replacing it. The document is read as a list of
// characters that each know their place in it. A save compares the edited text with that list and
// turns the difference into small edits for the Docs API, so whatever the text does not show
// (images, headers, footnotes, comments, fonts, layout) is never part of an edit.
import { lineStyles } from '../text-styles';
import { blockStart, listItems, textBlocks, type ListKind } from '../text-blocks';
import { writeDocument, writeRuns, type Format, type Run, type Written } from './google-docs';

// ——— What the Docs API sends ———

type Rgb = { color?: { rgbColor?: { red?: number; green?: number; blue?: number } } };
interface TextStyle { bold?: boolean; italic?: boolean; underline?: boolean; foregroundColor?: Rgb; backgroundColor?: Rgb; link?: { url?: string } & Record<string, unknown> }
interface Element {
  startIndex?: number; endIndex: number;
  textRun?: { content: string; textStyle?: TextStyle; suggestedInsertionIds?: string[] };
  person?: { personProperties?: { name?: string; email?: string } };
  richLink?: { richLinkProperties?: { title?: string } };
  dateElement?: { dateElementProperties?: { displayText?: string } };
  dropdown?: { dropdownProperties?: { displayValue?: string } };
}
interface Paragraph { elements: Element[]; paragraphStyle?: { namedStyleType?: string }; bullet?: { listId: string; nestingLevel?: number } }
interface Block {
  startIndex?: number; endIndex: number; paragraph?: Paragraph;
  table?: { tableRows?: { tableCells?: { startIndex: number; content?: Block[] }[] }[] };
}
type Lists = Record<string, { listProperties?: { nestingLevels?: { glyphType?: string; startNumber?: number }[] } }>;
interface Tab { tabProperties?: { tabId?: string; title?: string }; childTabs?: Tab[]; documentTab?: { body?: { content?: Block[] }; lists?: Lists } }
export interface GoogleDocument { revisionId?: string; tabs?: Tab[] }

// ——— The document as characters ———

/** Every tab of a document counts its own positions from 0; this keeps them apart in one number. */
const TAB = 1e9;
const PLAIN: Format = { bold: false, italic: false, underline: false };
interface ListItem { kind: ListKind; level: number }
/** What Notework writes around text, as single private characters, so none can be mistaken for text. */
const BAR = '\ue010', PART = '\ue011', ROW = '\ue012', MARKERS = 0xe100;
const kindNames: ListKind[] = ['bullet', 'indexed', 'oneindexed'];
const markerOf = ({ kind, level }: ListItem) => String.fromCharCode(MARKERS + level * 3 + kindNames.indexOf(kind));
const listOf = (marker: string): ListItem => { const code = marker.charCodeAt(0) - MARKERS; return { kind: kindNames[code % 3], level: Math.floor(code / 3) }; };
const breaks = (ch: string) => ch === '\n' || ch === BAR || ch === PART || ch === ROW;
interface BaseParagraph { start: number; named: string; heading: boolean; list?: ListItem & { id: string } }
interface Token {
  ch: string;
  /** Where text goes when it is typed before or after this character. */
  start: number; end: number;
  /** `text` is in the document. The others are written by Notework: list markers, `(address)` after a link,
      the commas and rows of tables, tab titles, and the names of people, dates and files that are one unit in Google Docs. */
  kind: 'text' | 'end' | 'prefix' | 'link' | 'bar' | 'part' | 'title' | 'chip';
  paragraph?: BaseParagraph;
  actual: Format; shown: Format;
  link?: number;
  /** Set on the address after a link, and on links that show none: `blank` ones have no visible text, `bare` ones are their own address. */
  address?: object; plainLink?: 'blank' | 'bare';
  /** Characters that can only be removed together. */
  group?: number;
  /** The end of a paragraph that Google does not let anyone remove, or that would join a table. */
  fixed?: boolean;
  /** Text typed after this character lands inside a table or a tab title, where a line cannot be added. */
  closed?: boolean;
  /** A line break inside a paragraph. */
  soft?: boolean;
}
export interface EditableDoc { revision: string; text: string; tokens: Token[]; tabs: (string | undefined)[]; start: number }

const hexColor = (value?: Rgb) => {
  const rgb = value?.color?.rgbColor;
  return rgb && '#' + [rgb.red, rgb.green, rgb.blue].map((part) => Math.round((part ?? 0) * 255).toString(16).padStart(2, '0')).join('');
};
const unless = (value: string | undefined, plain: string) => value === plain ? undefined : value;
/** The color Google gives every link. */
const LINK_BLUE = '#1155cc';
const HEADING = /^(TITLE|HEADING_\d)$/;
const sameList = (a?: ListItem, b?: ListItem) => a?.kind === b?.kind && a?.level === b?.level;

/** The document as Notework text. `readOnly` says why it cannot be edited here. */
export function readGoogleDoc(source: GoogleDocument): { text: string; doc?: EditableDoc; readOnly?: string } {
  const tokens: Token[] = [], parts: Written[] = [], tabs: (string | undefined)[] = [];
  let groups = 0, linkCount = 0, tables = 0;

  /** Tokens of one paragraph without its end, and the position of that end. */
  function content(paragraph: Paragraph, base: BaseParagraph, offset: number) {
    const found: Token[] = [];
    let end = base.start, open: { url?: string; address: object; id: number; text: string; end: number } | undefined;
    const closeLink = () => {
      if (open?.url && open.text.trim() && open.text.trim() !== open.url) {
        const group = ++groups;
        for (const ch of ` (${open.url})`) found.push({ ch, start: open.end, end: open.end, kind: 'link', paragraph: base, actual: PLAIN, shown: PLAIN, link: open.id, group, address: open.address });
      } else if (open) {
        const { id, text, url } = open, plainLink = !text.trim() ? 'blank' as const : text.trim() === url ? 'bare' as const : undefined;
        if (plainLink) for (const token of found) if (token.link === id) token.plainLink = plainLink;
      }
      open = undefined;
    };
    for (const element of paragraph.elements) {
      const start = (element.startIndex ?? 0) + offset;
      end = element.endIndex + offset;
      const chip = element.person?.personProperties?.name ?? element.person?.personProperties?.email ?? element.richLink?.richLinkProperties?.title
        ?? element.dateElement?.dateElementProperties?.displayText ?? element.dropdown?.dropdownProperties?.displayValue;
      if (chip) {
        closeLink();
        const group = ++groups;
        for (const ch of chip.replace(/\s+/g, ' ')) found.push({ ch, start, end, kind: 'chip', paragraph: base, actual: PLAIN, shown: PLAIN, group });
      }
      const run = element.textRun;
      if (!run || run.suggestedInsertionIds?.length) continue;
      const style = run.textStyle ?? {}, address = style.link && JSON.stringify(style.link);
      const url = /^https?:/i.test(style.link?.url ?? '') ? style.link!.url : undefined;
      if (open && (!address || open.url !== url)) closeLink();
      if (address && !open) open = { url, address: style.link!, id: ++linkCount, text: '', end };
      const actual: Format = { bold: base.heading || !!style.bold, italic: !!style.italic, underline: !!style.underline,
        color: unless(hexColor(style.foregroundColor), '#000000'), highlight: unless(hexColor(style.backgroundColor), '#ffffff') };
      let at = start;
      for (const ch of run.content) {
        const token: Token = { ch, start: at, end: at += ch.length, kind: 'text', paragraph: base, actual, shown: PLAIN, link: open?.id, address: open?.address };
        // Google marks things it cannot write as text with private characters. They stay where they are.
        if (/[\ue000-\uf8ff]/.test(ch) || ch === '\n') continue;
        if (ch === '\v') { closeLink(); found.push({ ...token, ch: '\n', kind: 'end', actual: PLAIN, link: undefined, soft: true }); continue; }
        if (open) { open.text += ch; open.end = at; }
        found.push(token);
      }
    }
    closeLink();
    return { found, end: end - 1 };
  }
  const note = (text: string, kind: Token['kind'], start: number, end = start, extra: Partial<Token> = {}) =>
    [...text].map((ch): Token => ({ ch, start, end, kind, actual: PLAIN, shown: PLAIN, ...extra }));

  /** Characters as text, noting how each reads once it is written that way. */
  let exact = true;
  function say(part: Token[]) {
    const text = writeRuns(part.map(({ ch, actual, link }): Run => ({ text: ch, ...actual,
      // A link's own blue and underline are not styles someone chose.
      ...(link === undefined ? {} : { underline: false, color: unless(actual.color, LINK_BLUE) }) })));
    const read = readLine(text);
    if (read.length !== part.length || read.some((item, index) => item.ch !== part[index].ch)) exact = false;
    else part.forEach((item, index) => { item.shown = read[index]; });
    return text;
  }
  const split = (line: Token[], at: (token: Token) => boolean) => line.reduce<Token[][]>((found, token) => { if (at(token)) found.push([]); else found.at(-1)!.push(token); return found; }, [[]]);
  function add(line: Token[], end: Token, kinds?: ListKind[]) {
    const [marker] = line, item = marker?.kind === 'prefix';
    const said = split(item ? line.slice(1) : line, (token) => token.kind === 'end').map(say);
    if (item) parts.push({ list: marker.paragraph!.list!.id, kinds: kinds!, lines: said }); else parts.push(...said.map((text) => ({ text })));
    tokens.push(...line, end);
  }

  const all: Tab[] = [];
  const collect = (list: Tab[] = []) => { for (const tab of list) { all.push(tab); collect(tab.childTabs); } };
  collect(source.tabs);
  let first = 0;
  all.forEach((tab, number) => {
    const offset = number * TAB, blocks = tab.documentTab?.body?.content ?? [], lists = tab.documentTab?.lists ?? {};
    tabs.push(tab.tabProperties?.tabId);
    const starts = (block?: Block) => {
      const cell = block?.table?.tableRows?.[0]?.tableCells?.[0]?.content?.[0];
      return ((cell ?? block)?.startIndex ?? 0) + offset;
    };
    const top = starts(blocks.find((block) => block.paragraph || block.table));
    if (!number) first = top;
    // The title of each tab, where there are several.
    if (all.length > 1) add(note(`— ${tab.tabProperties?.title?.replace(/[\[\]\\\n]/g, ' ') ?? 'tab'} —`, 'title', top, top, { closed: true, fixed: true }),
      { ch: '\n', start: top, end: top, kind: 'end', fixed: true, actual: PLAIN, shown: PLAIN });
    const kindOf = (id: string, level: number): ListKind => {
      const { glyphType, startNumber } = lists[id]?.listProperties?.nestingLevels?.[level] ?? {};
      return !glyphType || ['GLYPH_TYPE_UNSPECIFIED', 'NONE'].includes(glyphType) ? 'bullet' : startNumber === 0 ? 'indexed' : 'oneindexed';
    };
    const base = (block: Block): BaseParagraph => {
      const { paragraphStyle, bullet } = block.paragraph!, named = paragraphStyle?.namedStyleType ?? 'NORMAL_TEXT', level = bullet?.nestingLevel ?? 0;
      return { start: (block.startIndex ?? 0) + offset, named, heading: HEADING.test(named),
        ...(bullet ? { list: { id: bullet.listId, level, kind: kindOf(bullet.listId, level) } } : {}) };
    };
    const inside = (content: Block[] = []): Block[] => content.flatMap((block) => block.paragraph ? [block]
      : block.table?.tableRows?.flatMap((row) => row.tableCells?.flatMap((cell) => inside(cell.content)) ?? []) ?? []);

    blocks.forEach((block, at) => {
      const next = blocks[at + 1];
      if (block.paragraph) {
        const paragraph = base(block), { found, end } = content(block.paragraph, paragraph, offset);
        const { list } = paragraph;
        add([...(list ? note(markerOf(list), 'prefix', paragraph.start, paragraph.start, { paragraph }) : []), ...found],
          { ch: '\n', start: end, end: next?.paragraph ? end + 1 : starts(next) || end + 1, kind: 'end', paragraph, actual: PLAIN, shown: PLAIN, fixed: !next?.paragraph, closed: !next?.paragraph },
          list && Array.from({ length: list.level + 1 }, (_, level) => kindOf(list.id, level)));
      }
      const table = ++tables, columns = Math.max(1, ...block.table?.tableRows?.map((row) => row.tableCells?.length ?? 0) ?? []);
      block.table?.tableRows?.forEach((row, index, rows) => {
        const line: Token[] = [];
        let end = 0;
        row.tableCells?.forEach((cell, column) => inside(cell.content).forEach((item, part) => {
          const paragraph = base(item), start = paragraph.start;
          // Paragraphs of one cell are its lines. One beside a table inside the cell cannot be joined with it.
          if (part) line.push(...note(PART, 'part', end, start, { closed: true, fixed: start !== end + 1 }));
          else if (column) line.push(...note(BAR, 'bar', end, start, { closed: true }));
          const read = content(item.paragraph!, paragraph, offset);
          line.push(...read.found.map((token) => ({ ...token, closed: true, ...(token.soft ? { ch: PART, kind: 'part' as const, soft: undefined } : {}) })));
          end = read.end;
        }));
        const following = rows[index + 1]?.tableCells?.[0]?.content?.[0];
        parts.push({ table, columns, cells: split(line, (token) => token.kind === 'bar').map((cell) => split(cell, (token) => token.kind === 'part').map(say).join('\n')) });
        tokens.push(...line, { ch: ROW, start: end, end: following ? (following.startIndex ?? 0) + offset : starts(next), kind: 'end', fixed: true,
          closed: !!following || !next?.paragraph, actual: PLAIN, shown: PLAIN });
      });
    });
  });
  const text = writeDocument(parts);
  // Reading the text back must give the same characters, or an edit could land in the wrong place.
  try { const read = readText(text); if (read.length !== tokens.length || read.some((item, at) => item.ch !== tokens[at].ch)) exact = false; }
  catch { exact = false; }
  const suggested = JSON.stringify(source).includes('"suggested');
  const readOnly = !source.revisionId ? 'you can only view this Google Doc.'
    : suggested ? 'this Google Doc has suggestions waiting. accept or reject them in Google Docs to edit it here.'
    : !exact || !tokens.length ? 'this Google Doc holds text that Notework cannot edit safely. edit it in Google Docs.' : undefined;
  return readOnly ? { text, readOnly } : { text, doc: { revision: source.revisionId!, text, tokens, tabs, start: first } };
}

// ——— Notework text as characters ———

interface Typed extends Format { ch: string; /** A line break inside a list item. */ soft?: boolean }
let palette: CanvasRenderingContext2D | null | undefined;
function asHex(color: string) {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  if (short) return ('#' + short.slice(1).map((part) => part + part).join('')).toLowerCase();
  if (color.startsWith('#')) return color.toLowerCase();
  palette ??= typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (!palette) return undefined;
  palette.fillStyle = '#000000'; palette.fillStyle = color;
  return /^#[0-9a-f]{6}$/.test(palette.fillStyle as string) ? palette.fillStyle as string : undefined;
}

/** `block` is set inside lists and tables, where a bracket that does not count has a backslash. */
function readLine(line: string, format: Format = PLAIN, block = false): Typed[] {
  const read: Typed[] = [];
  const plain = (text: string) => {
    // Google drops control and private characters, so they never count as typed.
    for (const ch of (block ? text.replace(/\\([[\]])/g, '$1') : text).replace(/\\(\\+(?:bold|italic|underline|highlight|color|list\.|table\b))/gi, '$1').replace(/[\u0000-\u0008\u000b-\u001f\ue000-\uf8ff]/g, '')) read.push({ ch, ...format });
  };
  let position = 0;
  for (const item of lineStyles(line)) {
    plain(line.slice(position, item.from));
    const value = item.style === 'highlight' ? unless(item.color ? asHex(item.color) : '#ffff00', '#ffffff')
      : item.style === 'color' ? unless(asHex(item.color!), '#000000') : true;
    read.push(...readLine(line.slice(item.textFrom, item.textTo), { ...format, [item.style]: value }, block));
    position = item.to;
  }
  plain(line.slice(position));
  return read;
}

/** The whole text, with lists and tables as the private characters that stand for them. */
function readText(text: string): Typed[] {
  const read: Typed[] = [], sign = (ch: string, extra: Partial<Typed> = {}) => read.push({ ch, ...PLAIN, ...extra });
  const blocks = new Map(textBlocks(text).map((block) => [block.from, block]));
  const slice = ({ from, to }: { from: number; to: number }) => text.slice(from, to);
  for (let line = 0; line <= text.length;) {
    const block = blocks.get(line), stop = text.indexOf('\n', line), end = block?.to ?? (stop < 0 ? text.length : stop);
    if (line === text.length && line && !block) break;
    if (block?.type === 'list') for (const { item, list } of listItems(block)) {
      sign(markerOf({ kind: list.kind, level: Math.min(8, list.level) }));
      item.lines.forEach((part, at) => { if (at) sign('\n', { soft: true }); read.push(...readLine(slice(part), PLAIN, true)); });
      sign('\n');
    } else if (block) for (const row of block.rows) {
      row.cells.forEach((cell, at) => { if (at) sign(BAR); slice(cell.text).split('\n').forEach((part, index) => { if (index) sign(PART); read.push(...readLine(part, PLAIN, true)); }); });
      sign(ROW);
    } else {
      if (blockStart.test(text.slice(line, end))) refuse('a list or table has no closing bracket.');
      read.push(...readLine(text.slice(line, end))); sign('\n');
    }
    line = end + 1;
  }
  return read;
}

// ——— The difference ———

/** Pairs of equal items, in order: the longest such list, or none past a size where finding it is slow. */
function common<T>(a: T[], b: T[], from: [number, number] = [0, 0]): [number, number][] {
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const pairs: [number, number][] = [];
  const pair = (x: number, y: number) => pairs.push([x + from[0], y + from[1]]);
  for (let at = 0; at < start; at++) pair(at, at);
  const rows = endA - start, width = endB - start + 1;
  if (rows && width > 1 && rows * width <= 16e6) {
    const best = new Uint16Array((rows + 1) * width);
    for (let x = rows - 1; x >= 0; x--) for (let y = width - 2; y >= 0; y--) {
      best[x * width + y] = a[start + x] === b[start + y] ? best[(x + 1) * width + y + 1] + 1 : Math.max(best[(x + 1) * width + y], best[x * width + y + 1]);
    }
    for (let x = 0, y = 0; x < rows && y < width - 1;) {
      if (a[start + x] === b[start + y]) pair(start + x++, start + y++);
      else if (best[(x + 1) * width + y] >= best[x * width + y + 1]) x++; else y++;
    }
  }
  for (let at = 0; endA + at < a.length; at++) pair(endA + at, endB + at);
  return pairs;
}

/** For each typed character, the document character it still is, or -1. Lines are matched first, then words, then letters. */
function match(base: string[], typed: string[]) {
  const map = new Array<number>(typed.length).fill(-1);
  const pieces = (chars: string[], from: number, to: number, test: (ch: string, next: string | undefined) => boolean) => {
    const found: { text: string; from: number; to: number }[] = [];
    for (let at = from, start = from; at < to; at++) if (test(chars[at], chars[at + 1]) || at === to - 1) { found.push({ text: chars.slice(start, at + 1).join(''), from: start, to: at + 1 }); start = at + 1; }
    return found;
  };
  type Level = (chars: string[], from: number, to: number) => { text: string; from: number; to: number }[];
  const word = (ch: string | undefined) => !!ch && /[\p{L}\p{N}]/u.test(ch);
  const levels: Level[] = [
    (chars, from, to) => pieces(chars, from, to, (ch) => ch === '\n' || ch === ROW),
    (chars, from, to) => pieces(chars, from, to, (ch, next) => !(word(ch) && word(next)))
  ];
  function compare(level: number, a0: number, a1: number, b0: number, b1: number) {
    if (a0 === a1 || b0 === b1) return;
    if (level === levels.length) {
      // Inside one changed word or gap, only its unchanged start and end are kept.
      while (a0 < a1 && b0 < b1 && base[a0] === typed[b0]) map[b0++] = a0++;
      while (a1 > a0 && b1 > b0 && base[a1 - 1] === typed[b1 - 1]) map[--b1] = --a1;
      return;
    }
    const a = levels[level](base, a0, a1), b = levels[level](typed, b0, b1);
    let x = 0, y = 0;
    const gap = (toX: number, toY: number) => {
      if (x < toX && y < toY) compare(level + 1, a[x].from, a[toX - 1].to, b[y].from, b[toY - 1].to);
      x = toX; y = toY;
    };
    for (const [ax, by] of common(a.map((piece) => piece.text), b.map((piece) => piece.text))) {
      gap(ax, by);
      for (let at = 0; at < a[ax].to - a[ax].from; at++) map[b[by].from + at] = a[ax].from + at;
      x = ax + 1; y = by + 1;
    }
    gap(a.length, b.length);
  }
  compare(0, 0, base.length, 0, typed.length);
  return map;
}

// ——— Edits ———

export type DocRequest = Record<string, unknown>;
export class DocEditRefused extends Error {}
function refuse(what: string): never { throw new DocEditRefused(`${what} undo that change to save the rest, or make it in Google Docs.`); }
const FIELDS = { bold: 'bold', italic: 'italic', underline: 'underline', color: 'foregroundColor', highlight: 'backgroundColor' } as const;
type Field = keyof typeof FIELDS;
const every = Object.keys(FIELDS) as Field[];

/** The Docs API requests that make the document read as `text`; none when it already does. */
export function editGoogleDoc(doc: EditableDoc, text: string): DocRequest[] {
  const base = doc.tokens;
  const typed = readText(text.replace(/\r\n?/g, '\n'));
  const map = match(base.map((token) => token.ch), typed.map((item) => item.ch));

  // Several places can mean the same edit, such as which of two line ends was removed. Choose one Google allows.
  const settle = () => {
    const at = new Array<number>(base.length).fill(-1);
    map.forEach((b, n) => { if (b >= 0) at[b] = n; });
    for (let to = base.length; to > 0; to--) {
      if (at[to - 1] >= 0) continue;
      let from = to;
      while (from > 0 && at[from - 1] < 0) from--;
      const alone = from > 0 && (at[from - 1] === typed.length - 1 || map[at[from - 1] + 1] >= 0);
      for (let end = to; alone && from > 0 && at[from - 1] >= 0 && base.slice(from, end).some((token) => token.fixed) && base[from - 1].ch === base[end - 1].ch; from--, end--) {
        at[end - 1] = at[from - 1]; map[at[end - 1]] = end - 1; at[from - 1] = -1;
      }
      to = from;
    }
    // The space before a removed address can be matched instead of the same space after it.
    base.forEach((token, b) => {
      if (token.kind !== 'link' || base[b - 1]?.group === token.group || at[b] < 0) return;
      let end = b + 1;
      while (base[end]?.group === token.group && at[end] < 0) end++;
      if (end > b + 1 && base[end]?.group !== token.group && at[end] < 0 && base[end]?.ch === token.ch) { map[at[b]] = end; at[end] = at[b]; at[b] = -1; }
    });
  };
  settle();

  // A break inside a list item and the end of one read alike, but are not the same in the document.
  typed.forEach((item, n) => {
    if (item.ch !== '\n' || map[n] < 0) return;
    const { soft } = base[map[n]], next = typed[n + 1]?.ch.charCodeAt(0) >= MARKERS;
    if (item.soft ? !soft : soft && next) map[n] = -1;
  });
  interface Line { from: number; end: number; paragraph: boolean; table: boolean; list?: ListItem; marker: number }
  const lines: Line[] = [];
  for (let from = 0; from < typed.length;) {
    let end = from;
    while (typed[end].ch !== '\n' && typed[end].ch !== ROW) end++;
    const last = lines.at(-1), marker = typed[from].ch >= '\ue100' && typed[from].ch <= '\ue1ff' ? 1 : 0;
    lines.push({ from, end, paragraph: !last || !(map[last.end] >= 0 ? base[map[last.end]].soft : typed[last.end].soft), table: typed[end].ch === ROW, marker, list: marker ? listOf(typed[from].ch) : undefined });
    from = end + 1;
  }
  const markers = new Set(lines.flatMap((line) => line.marker ? [line.from] : []));

  // Typed lines can belong to the paragraph above or below. Take the one that is already like them, and never a table.
  const lineOf = (n: number) => lines.find((line) => line.end >= n)!;
  for (let to = typed.length; to > 0; to--) {
    if (map[to - 1] >= 0 || markers.has(to - 1)) continue;
    let from = to;
    while (from > 0 && map[from - 1] < 0) from--;
    const above = from > 0 ? base[map[from - 1]] : undefined;
    if (above?.kind === 'end' && typed[to - 1].ch === '\n' && !typed[to - 1].soft && !above.soft) {
      const below = base[map[from - 1] + 1]?.paragraph, first = lineOf(from);
      const fits = (paragraph?: BaseParagraph) => paragraph ? (sameList(paragraph.list, first.list) ? 2 : 0) + (paragraph.heading ? 0 : 1) : -1;
      if (above.paragraph && (above.closed || fits(above.paragraph) >= fits(below))) { map[to - 1] = map[from - 1]; map[from - 1] = -1; }
    }
    to = from;
  }
  // Text typed in place of a link's first words, or of all of them, is still that link.
  const relink = new Map<number, object>();
  map.forEach((b, n) => {
    const before = base[b - 1];
    if (b < 1 || !n || map[n - 1] >= 0 || before.kind !== 'text' || !before.address || before.plainLink || base[b].link !== before.link || map.includes(b - 1)) return;
    let from = n;
    while (from > 0 && map[from - 1] < 0 && !breaks(typed[from - 1].ch) && !markers.has(from - 1)) from--;
    if (typed.slice(from, n).some((item) => item.ch.trim())) for (let at = from; at < n; at++) relink.set(at, before.address);
  });
  // An address links what leads up to it on its line. With no link text left there, that is the typed text; with none of either it is only text itself.
  map.forEach((b, n) => {
    if (b < 0 || base[b].kind !== 'link' || base[b - 1]?.group === base[b].group) return;
    const { link, group, address } = base[b], fresh: number[] = [];
    for (let at = n - 1; at >= 0 && !breaks(typed[at].ch) && !markers.has(at); at--) {
      if (map[at] < 0) { fresh.push(at); continue; }
      const token = base[map[at]];
      if (token.kind !== 'text' || token.link !== link) break;
      if (token.ch.trim()) return;
    }
    if (fresh.some((at) => typed[at].ch.trim())) for (const at of fresh) relink.set(at, address!);
    else for (let at = n; map[at] >= 0 && base[map[at]].group === group; at++) map[at] = -1;
  });
  // A marker typed on a kept line still belongs to that line, wherever its characters were matched.
  const kept = new Array<number>(base.length).fill(-1);
  map.forEach((b, n) => { if (b >= 0) kept[b] = n; });

  // Things that are not text here can stay or go, but not change.
  const unlink = new Set<number>();
  base.forEach((token, b) => {
    if (token.plainLink === 'bare' && (kept[b] < 0 || (base[b - 1]?.link === token.link && kept[b] !== kept[b - 1] + 1))) unlink.add(token.link!);
    if (kept[b] < 0 && token.kind === 'bar') refuse('the columns of a table cannot be changed here. put [ ] around a cell that has a comma.');
    if (kept[b] < 0 && token.kind === 'part' && token.fixed) refuse('a table inside a cell cannot be joined with other text here.');
    if (kept[b] < 0 && token.kind === 'title') refuse('the title of a document tab cannot be changed here.');
    if (kept[b] < 0 && token.kind === 'end' && token.fixed) refuse(token.paragraph ? 'text cannot be joined with the table, section or tab after it here.' : 'the rows of a table cannot be removed here.');
    if (!token.group || base[b - 1]?.group === token.group) return;
    let end = b;
    while (base[end]?.group === token.group) end++;
    const held = kept.slice(b, end), whole = held.every((n, at) => n >= 0 && n === held[0] + at);
    if (!whole && held.some((n) => n >= 0)) refuse(token.kind === 'link' ? 'the address of a link cannot be edited here. remove all of it to unlink the text.' : 'a person, date or file from Google Docs can only be removed whole here.');
  });
  // Text is linked as long as it leads up to its address, without a line end between them.
  const addressed = new Set(base.flatMap((token) => token.kind === 'link' ? [token.link!] : []));
  const joined = new Set<Token>();
  map.forEach((b, n) => {
    if (b < 0 || base[b].kind !== 'link' || base[b - 1]?.group === base[b].group) return;
    for (let at = n - 1; at >= 0 && !breaks(typed[at].ch) && (map[at] < 0 || (base[map[at]].kind === 'text' && base[map[at]].link === base[b].link)); at--) if (map[at] >= 0) joined.add(base[map[at]]);
  });
  const unlinked = (token: Token) => token.link !== undefined && (unlink.has(token.link) || (addressed.has(token.link) && !joined.has(token)));

  // Removed and typed text, at its place in the document.
  const removed: { from: number; to: number }[] = [];
  base.forEach((token, b) => {
    if (kept[b] >= 0 || !['text', 'end', 'chip', 'part'].includes(token.kind)) return;
    const last = removed.at(-1);
    if (last?.to === token.end && last.from <= token.start) return;
    if (last?.to === token.start && !(token.kind === 'end' && token.end !== token.start + 1)) last.to = token.end; else removed.push({ from: token.start, to: token.kind === 'end' ? token.start + 1 : token.end });
  });
  const inserted: { at: number; text: string; from: number; after?: Token }[] = [];
  let previous: Token | undefined, run: (typeof inserted)[number] | undefined;
  const place = new Map<number, { insert: number; offset: number }>();
  typed.forEach((item, n) => {
    if (map[n] >= 0) { previous = base[map[n]]; run = undefined; return; }
    if (markers.has(n)) return;
    if (item.ch === BAR) refuse('the columns of a table cannot be changed here. put [ ] around a cell that has a comma.');
    if (item.ch === ROW) refuse('tables and rows cannot be added here.');
    if (!run) inserted.push(run = { at: previous?.end ?? doc.start, text: '', from: n, after: previous });
    if (previous?.kind === 'title' || (item.ch === '\n' && (previous?.closed || (!previous && !base[0].paragraph)))) refuse('lines cannot be added inside a table or beside a tab title here.');
    place.set(n, { insert: inserted.length - 1, offset: run.text.length });
    run.text += item.ch === PART ? '\n' : item.soft ? '\v' : item.ch;
  });

  const tabOf = (at: number) => Math.floor(at / TAB);
  /** Where a position ends up after every removal and insertion. `own` counts text typed exactly there. */
  const moved = (at: number, own: boolean) => {
    let result = at;
    for (const { from, to } of removed) if (to <= at && tabOf(from) === tabOf(at)) result -= to - from;
    for (const item of inserted) if ((item.at < at || (own && item.at === at)) && tabOf(item.at) === tabOf(at)) result += item.text.length;
    return result;
  };
  const insertStart = inserted.map((item, index) => {
    let at = moved(item.at, false);
    for (const other of inserted.slice(0, index)) if (other.at === item.at) at += other.text.length;
    return at;
  });
  const finals = new Map<number, number>();
  const final = (n: number) => {
    let at = finals.get(n);
    if (at === undefined) {
      const placed = place.get(n);
      finals.set(n, at = placed ? insertStart[placed.insert] + placed.offset : moved(base[map[n]].start, true));
    }
    return at;
  };
  const where = (at: number) => ({ index: at % TAB, ...(doc.tabs[tabOf(at)] ? { tabId: doc.tabs[tabOf(at)] } : {}) });
  const range = (from: number, to: number) => ({ startIndex: from % TAB, endIndex: from % TAB + to - from, ...(doc.tabs[tabOf(from)] ? { tabId: doc.tabs[tabOf(from)] } : {}) });

  const edits: { at: number; order: number; request: DocRequest }[] = [
    ...removed.map(({ from, to }) => ({ at: from, order: Infinity, request: { deleteContentRange: { range: range(from, to) } } })),
    ...inserted.map((item, order) => ({ at: item.at, order, request: { insertText: { location: where(item.at), text: item.text } } }))
  ];
  // From the end back, so earlier positions stay true while later ones change.
  const requests = edits.sort((a, b) => b.at - a.at || b.order - a.order).map((edit) => edit.request);

  // Paragraphs: the style and list each one should have, and the one Google gives it.
  interface Result { start: number; end: number; from: number; to: number; owner?: BaseParagraph; likely: Set<BaseParagraph>; list?: ListItem }
  const results: Result[] = [];
  lines.forEach((line, index) => {
    if (line.table) return;
    const last = results.at(-1);
    if (line.paragraph || !last) {
      const above = lines[index - 1], b = above && map[above.end];
      const start = above && (b! < 0 || base[b!].end === base[b!].start + 1) ? final(above.end) + 1 : moved(above ? base[b!].end : doc.start, false);
      results.push({ start, end: 0, from: line.from, to: line.end, likely: new Set(), list: line.list });
    }
    const result = results.at(-1)!;
    result.to = line.end; result.end = final(line.end) + 1;
  });
  const owned = new Set<BaseParagraph>();
  const hosts = (result: Result) => {
    for (let n = result.from; n <= result.to; n++) {
      const token = map[n] >= 0 ? base[map[n]] : undefined;
      if (token?.kind === 'text' && !owned.has(token.paragraph!)) result.owner ??= token.paragraph;
      else if (token?.kind === 'text' && !result.owner) result.owner = token.paragraph;
      if (token && (token.kind === 'text' || token.kind === 'chip' || n === result.to)) result.likely.add(token.paragraph!);
    }
    const placed = place.get(result.to);
    if (placed) {
      const { after, at } = inserted[placed.insert];
      const host = after?.kind === 'end' && !after.soft ? base.find((token) => token.start >= at && token.paragraph)?.paragraph : after?.paragraph ?? base[0].paragraph;
      if (host) result.likely.add(host);
    }
    if (result.owner) owned.add(result.owner);
  };
  results.forEach(hosts);
  // Removing the end of a paragraph that keeps something, such as an image, joins it with the next one.
  base.forEach((token, b) => {
    if (kept[b] >= 0 || token.kind !== 'end' || token.soft || removed.some(({ from, to }) => from <= token.paragraph!.start && to > token.start)) return;
    const n = kept.slice(b).find((at) => at >= 0)!;
    results.find((result) => result.to >= n)?.likely.add(token.paragraph!);
    // Lines typed beside it copy whichever style the joined paragraph then has.
    const next = base[b + 1]?.paragraph;
    if (next) for (const result of results) if (result.likely.has(token.paragraph!)) result.likely.add(next);
  });
  for (const result of results) {
    const end = map[result.to] >= 0 ? base[map[result.to]].paragraph : undefined;
    if (!result.owner && end && !owned.has(end)) { result.owner = end; owned.add(end); }
  }

  const bullets: { start: number; end: number; list: ListItem }[] = [];
  const paragraphs: DocRequest[] = [], cleared: { start: number; request: DocRequest[] }[] = [];
  const headings = new Set<Result>();
  for (const result of results) {
    const candidates = [...result.likely], same = candidates.length && candidates.every((item) => item.named === candidates[0].named) ? candidates[0].named : undefined;
    const list = candidates.length && candidates.every((item) => sameList(item.list, candidates[0].list) && item.list?.id === candidates[0].list?.id) ? { known: true, list: candidates[0].list } : { known: false, list: undefined };
    const visible = typed.slice(result.from, result.to).filter((item, at) => !markers.has(result.from + at) && item.ch.trim());
    let named = result.owner?.named ?? 'NORMAL_TEXT';
    // A heading reads as bold. Taking all of its bold away makes it ordinary text.
    if (HEADING.test(named) && visible.length && !visible.some((item) => item.bold)) named = 'NORMAL_TEXT';
    if (HEADING.test(named)) headings.add(result);
    if (named !== same) paragraphs.push({ updateParagraphStyle: { range: range(result.start, result.end), paragraphStyle: { namedStyleType: named }, fields: 'namedStyleType' } });
    if (list.known && sameList(list.list, result.list)) continue;
    if (!list.known || list.list) cleared.push({ start: result.start, request: [
      { deleteParagraphBullets: { range: range(result.start, result.end) } },
      { updateParagraphStyle: { range: range(result.start, result.end), paragraphStyle: {}, fields: 'indentStart,indentFirstLine' } }] });
    if (result.list?.kind === 'indexed') refuse('Google Docs numbers new lists from 1. use \\list.oneindexed.');
    if (result.list) bullets.push({ start: result.start, end: result.end, list: result.list });
  }
  requests.push(...cleared.flatMap((item) => item.request));
  // Neighboring items become one list. Google reads their depth from tabs, which it then removes.
  for (let to = bullets.length; to > 0;) {
    let from = to - 1;
    while (from > 0 && bullets[from - 1].end === bullets[from].start && bullets[from - 1].list.kind === bullets[from].list.kind) from--;
    const group = bullets.slice(from, to), tabs = group.reduce((sum, item) => sum + item.list.level, 0);
    for (const item of [...group].reverse()) if (item.list.level) requests.push({ insertText: { location: where(item.start), text: '\t'.repeat(item.list.level) } });
    requests.push({ createParagraphBullets: { range: range(group[0].start, group.at(-1)!.end + tabs), bulletPreset: group[0].list.kind !== 'bullet' ? 'NUMBERED_DECIMAL_ALPHA_ROMAN' : 'BULLET_DISC_CIRCLE_SQUARE' } });
    to = from;
  }
  requests.push(...paragraphs);

  // Styles, only where they differ from what the document has.
  const styles: { start: number; end: number; key: string; style: Record<string, unknown>; fields: string[] }[] = [];
  let at = 0;
  typed.forEach((item, n) => {
    while (at < results.length && results[at].to < n) at++;
    const result = results[at]?.from <= n ? results[at] : undefined;
    const token = map[n] >= 0 ? base[map[n]] : undefined;
    if (breaks(item.ch) || markers.has(n) || (token && token.kind !== 'text')) return;
    const heading = !!result && headings.has(result), demoted = !heading && !!token?.paragraph?.heading && !token.closed;
    let changed: Field[], clearLink = false;
    const address = relink.get(n);
    if (address) changed = every.filter((field) => !['underline', 'color'].includes(field) || item[field]);
    else if (token) {
      changed = every.filter((field) => item[field] !== token.shown[field] && item[field] !== token.actual[field] &&
        // Bold, italic and color do not show on a space.
        (!!item.ch.trim() || field === 'underline' || field === 'highlight'));
      // The bold of a heading was its style, not its letters'.
      if (demoted && !changed.includes('bold')) changed.push('bold');
      clearLink = unlinked(token);
      if (clearLink) for (const field of ['underline', 'color'] as const) if (!changed.includes(field)) changed.push(field);
    } else {
      const { after } = inserted[place.get(n)!.insert];
      const beside = after?.kind === 'text' && !typed.slice(inserted[place.get(n)!.insert].from, n).some((other) => breaks(other.ch)) ? after : undefined;
      const linked = beside?.link !== undefined && !beside.plainLink && !unlinked(beside);
      if (beside && every.every((field) => item[field] === beside.actual[field] || (linked && !item[field] && ['underline', 'color'].includes(field))) && (linked || beside.link === undefined)) changed = [];
      else { changed = linked ? every.filter((field) => !['underline', 'color'].includes(field) || item[field]) : [...every]; clearLink = !linked; }
    }
    if (heading) changed = changed.filter((field) => field !== 'bold');
    if (!changed.length && !clearLink && !address) return;
    const style: Record<string, unknown> = address ? { link: address } : {}, fields = changed.map((field) => FIELDS[field]) as string[];
    for (const field of changed) {
      const value = item[field];
      if (typeof value === 'boolean') style[FIELDS[field]] = value;
      else if (value) style[FIELDS[field]] = { color: { rgbColor: { red: parseInt(value.slice(1, 3), 16) / 255, green: parseInt(value.slice(3, 5), 16) / 255, blue: parseInt(value.slice(5, 7), 16) / 255 } } };
    }
    if (clearLink || address) fields.push('link');
    const start = final(n), end = start + item.ch.length, key = JSON.stringify([style, fields]), last = styles.at(-1);
    if (last?.key === key && last.end === start) last.end = end; else styles.push({ start, end, key, style, fields });
  });
  for (const { start, end, style, fields } of styles) requests.push({ updateTextStyle: { range: range(start, end), textStyle: style, fields: fields.join(',') } });
  return requests;
}
