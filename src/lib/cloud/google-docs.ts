// A Google Doc as Notework text. Google exports the document as .docx; its text, lists and the
// styles Notework has (bold, italic, underline, highlight, color) are kept. Headers, footers,
// images, comments and page setup have no Notework counterpart and are left out.
import { strFromU8, unzipSync } from 'fflate';
import { escapeBrackets, writeCell, type ListKind } from '../text-blocks';

export const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export interface Format { bold: boolean; italic: boolean; underline: boolean; highlight?: string; color?: string }
export interface Run extends Format { text: string }

const child = (element: Element | undefined, name: string) => element && [...element.children].find((item) => item.localName === name);
const value = (element: Element | undefined, name = 'val') => element && ([...element.attributes].find((item) => item.localName === name)?.value ?? '');
const on = (element: Element | undefined) => !!element && !['0', 'false', 'none'].includes(value(element)!);
/** Word's highlighter names; Google writes highlights as shading with a color. */
const highlights: Record<string, string> = { yellow: 'ffff00', green: '00ff00', cyan: '00ffff', magenta: 'ff00ff', blue: '0000ff', red: 'ff0000',
  darkBlue: '000080', darkCyan: '008080', darkGreen: '008000', darkMagenta: '800080', darkRed: '800000', darkYellow: '808000', darkGray: '808080', lightGray: 'c0c0c0' };
const color = (value: string | undefined, plain: string) => value && /^[0-9a-f]{6}$/i.test(value) && value.toLowerCase() !== plain ? '#' + value.toLowerCase() : undefined;

/** A style command written out in the document gets one more backslash, so it is never read as a style. */
const literal = (text: string) => text.replace(/\\(?=\\*(?:bold|italic|underline|highlight|color|list\.|table\b))/gi, (slash, at: number) => text[at - 1] === '\\' ? slash : slash + slash);
const balanced = (text: string) => {
  let depth = 0;
  for (const char of text) if (char === '[') depth++; else if (char === ']' && --depth < 0) return false;
  return !depth;
};

function styled(run: Run): string {
  const [, before, core, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(run.text)!;
  if (!core) return run.text;
  // A lone bracket would end the command early, so it stays outside.
  if (!balanced(core)) return before + core.split(/([[\]])/).map((text) => /^[[\]]$/.test(text) ? text : styled({ ...run, text })).join('') + after;
  let text = core;
  if (run.bold) text = `\\bold[${text}]`;
  if (run.italic) text = `\\italic[${text}]`;
  if (run.underline) text = `\\underline[${text}]`;
  if (run.highlight) text = `\\highlight[${text}${run.highlight === '#ffff00' && !/,\s*#[0-9a-f]+$/i.test(core) ? '' : `, ${run.highlight}`}]`;
  if (run.color) text = `\\color[${text}, ${run.color}]`;
  return before + text + after;
}

/** Neighboring runs with one style become one command; a style never spans a line break. */
export function writeRuns(runs: Run[]) {
  const merged: Run[] = [];
  const key = ({ text: _text, ...format }: Run) => JSON.stringify(format);
  for (const run of runs) {
    const last = merged.at(-1);
    if (last && key(last) === key(run)) last.text += run.text; else merged.push({ ...run });
  }
  return merged.map((run) => run.text.split('\n').map((text) => styled({ ...run, text: literal(text) })).join('\n')).join('');
}

/** A paragraph, list item or table row, with each of its lines already written as text. */
export type Written = { text: string } | { list: string; /** The kind of the list at each depth down to this item. */ kinds: ListKind[]; lines: string[] }
  | { table: number; columns: number; cells: string[] };

/** Paragraphs, lists and tables as Notework text. */
export function writeDocument(parts: Written[]): string {
  const lines: string[] = [], open: { list: string; kind: ListKind }[] = [];
  let table: number | undefined;
  const close = (depth: number) => { while (open.length > depth) { open.pop(); lines.push('  '.repeat(open.length) + ']'); } };
  for (const part of parts) {
    if (table !== undefined && !('table' in part && part.table === table)) { lines.push(']'); table = undefined; }
    if (!('list' in part)) close(0);
    if ('text' in part) lines.push(part.text);
    else if ('table' in part) {
      if (table === undefined) { lines.push(`\\table ${part.columns} [`); table = part.table; }
      lines.push(part.cells.map(writeCell).join(', ').trimEnd() || '[]');
    } else {
      const depth = part.kinds.length, kind = part.kinds[depth - 1];
      close(depth);
      if (open.length === depth && (open[depth - 1].list !== part.list || open[depth - 1].kind !== kind)) close(open[0].list === part.list ? depth - 1 : 0);
      while (open.length < depth) { lines.push(`${'  '.repeat(open.length)}\\list.${part.kinds[open.length]}[`); open.push({ list: part.list, kind: part.kinds[open.length] }); }
      const indent = '  '.repeat(depth), text = escapeBrackets(part.lines.join('\n')).replace(/\n/g, `\n${indent}`);
      lines.push(indent + (part.lines.length > 1 ? `[${text}]` : text));
    }
  }
  if (table !== undefined) lines.push(']');
  close(0);
  return lines.join('\n') + '\n';
}

export async function googleDocText(file: Blob): Promise<string> {
  let total = 0;
  const parts = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: ({ name, originalSize }) => {
    if (!['word/document.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels'].includes(name)) return false;
    total += originalSize;
    if (total > 128 * 1024 * 1024) throw new Error('this Google Doc is too large to show.');
    return true;
  } });
  const xml = (name: string) => {
    if (!parts[name]) return undefined;
    const document = new DOMParser().parseFromString(strFromU8(parts[name]), 'application/xml');
    if (document.querySelector('parsererror')) throw new Error('Google Drive sent a document Notework cannot read.');
    return document.documentElement;
  };
  const body = child(xml('word/document.xml'), 'body');
  if (!body) throw new Error('Google Drive sent a document Notework cannot read.');

  const links = new Map([...xml('word/_rels/document.xml.rels')?.children ?? []].map((item) => [item.getAttribute('Id'), item.getAttribute('Target') ?? '']));
  const numbering = [...xml('word/numbering.xml')?.children ?? []];
  const levels = new Map(numbering.filter((item) => item.localName === 'abstractNum').map((item) => [value(item, 'abstractNumId'),
    new Map([...item.children].filter((level) => level.localName === 'lvl').map((level): [number, ListKind] => [Number(value(level, 'ilvl')),
      ['bullet', 'none', undefined].includes(value(child(level, 'numFmt'))) ? 'bullet' : value(child(level, 'start')) === '0' ? 'indexed' : 'oneindexed']))]));
  const lists = new Map(numbering.filter((item) => item.localName === 'num').map((item) => [value(item, 'numId'), levels.get(value(child(item, 'abstractNumId')))]));

  function runs(parent: Element, heading: boolean, linked = false): Run[] {
    return [...parent.children].flatMap((item): Run[] => {
      if (item.localName === 'hyperlink') {
        const inside = runs(item, heading, true), url = links.get(value(item, 'id') ?? '');
        const text = inside.map((run) => run.text).join('');
        return url && /^https?:/i.test(url) && text.trim() && text.trim() !== url
          ? [...inside, { text: ` (${url})`, bold: false, italic: false, underline: false }] : inside;
      }
      if (['ins', 'smartTag', 'sdt', 'sdtContent'].includes(item.localName)) return runs(item, heading, linked);
      if (item.localName !== 'r') return [];
      const style = child(item, 'rPr'), marker = value(child(style, 'highlight'));
      const text = [...item.children].map((part) => part.localName === 't' ? part.textContent ?? '' : part.localName === 'tab' ? '\t'
        : part.localName === 'noBreakHyphen' ? '-' : ['br', 'cr'].includes(part.localName) && value(part, 'type') !== 'page' ? '\n' : '').join('').replace(/\v/g, '\n');
      return text ? [{ text, bold: heading || on(child(style, 'b')), italic: on(child(style, 'i')),
        // A link's own blue and underline are not styles someone chose.
        underline: !linked && on(child(style, 'u')), color: linked ? undefined : color(value(child(style, 'color')), '000000'),
        highlight: color(marker ? highlights[marker] : value(child(style, 'shd'), 'fill'), 'ffffff') }] : [];
    });
  }

  function paragraph(item: Element): Written {
    const style = child(item, 'pPr'), list = child(style, 'numPr');
    const text = writeRuns(runs(item, /^(title|heading\d)$/i.test(value(child(style, 'pStyle')) ?? '')));
    const id = value(child(list, 'numId'));
    if (!id || id === '0') return { text };
    const kinds = Array.from({ length: Number(value(child(list, 'ilvl')) ?? 0) + 1 }, (_, level): ListKind => lists.get(id)?.get(level) ?? 'bullet');
    return { list: id, kinds, lines: text.split('\n') };
  }

  let tables = 0;
  const words = (parts: Written[]): string[] => parts.map((part) => 'text' in part ? part.text : 'list' in part ? part.lines.join('\n') : part.cells.join('\n'));
  function blocks(parent: Element): Written[] {
    return [...parent.children].flatMap((item): Written[] => {
      if (item.localName === 'p') return [paragraph(item)];
      if (item.localName === 'tbl') {
        const table = ++tables, rows = [...item.children].filter((row) => row.localName === 'tr')
          .map((row) => [...row.children].filter((cell) => cell.localName === 'tc').map((cell) => words(blocks(cell)).join('\n')));
        return rows.map((cells) => ({ table, columns: Math.max(...rows.map((row) => row.length)), cells }));
      }
      return ['sdt', 'sdtContent', 'ins'].includes(item.localName) ? blocks(item) : [];
    });
  }
  return writeDocument(blocks(body));
}
