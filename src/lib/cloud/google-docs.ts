// A Google Doc as Notework text. Google exports the document as .docx; its text, lists and the
// styles Notework has (bold, italic, underline, highlight, color) are kept. Headers, footers,
// images, comments and page setup have no Notework counterpart and are left out.
import { strFromU8, unzipSync } from 'fflate';

export const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

interface Format { bold: boolean; italic: boolean; underline: boolean; highlight?: string; color?: string }
interface Run extends Format { text: string }

const child = (element: Element | undefined, name: string) => element && [...element.children].find((item) => item.localName === name);
const value = (element: Element | undefined, name = 'val') => element && ([...element.attributes].find((item) => item.localName === name)?.value ?? '');
const on = (element: Element | undefined) => !!element && !['0', 'false', 'none'].includes(value(element)!);
/** Word's highlighter names; Google writes highlights as shading with a color. */
const highlights: Record<string, string> = { yellow: 'ffff00', green: '00ff00', cyan: '00ffff', magenta: 'ff00ff', blue: '0000ff', red: 'ff0000',
  darkBlue: '000080', darkCyan: '008080', darkGreen: '008000', darkMagenta: '800080', darkRed: '800000', darkYellow: '808000', darkGray: '808080', lightGray: 'c0c0c0' };
const color = (value: string | undefined, plain: string) => value && /^[0-9a-f]{6}$/i.test(value) && value.toLowerCase() !== plain ? '#' + value.toLowerCase() : undefined;

/** Written so that a backslash in the document is never read as a command. */
const literal = (text: string) => text.replace(/\\(?=[A-Za-z])/g, '\\\\');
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
  let text = literal(core);
  if (run.bold) text = `\\bold[${text}]`;
  if (run.italic) text = `\\italic[${text}]`;
  if (run.underline) text = `\\underline[${text}]`;
  if (run.highlight) text = `\\highlight[${text}${run.highlight === '#ffff00' && !/,\s*#[0-9a-f]+$/i.test(core) ? '' : `, ${run.highlight}`}]`;
  if (run.color) text = `\\color[${text}, ${run.color}]`;
  return before + text + after;
}

/** Neighboring runs with one style become one command; a style never spans a line break. */
function join(runs: Run[]) {
  const merged: Run[] = [];
  const key = ({ text: _text, ...format }: Run) => JSON.stringify(format);
  for (const run of runs) {
    const last = merged.at(-1);
    if (last && key(last) === key(run)) last.text += run.text; else merged.push({ ...run });
  }
  return merged.map((run) => run.text.split('\n').map((text) => styled({ ...run, text })).join('\n')).join('');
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
    new Map([...item.children].filter((level) => level.localName === 'lvl').map((level) => [Number(value(level, 'ilvl')), value(child(level, 'numFmt'))]))]));
  const lists = new Map(numbering.filter((item) => item.localName === 'num').map((item) => [value(item, 'numId'), levels.get(value(child(item, 'abstractNumId')))]));
  const counts = new Map<string, number[]>();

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

  function paragraph(item: Element) {
    const style = child(item, 'pPr'), list = child(style, 'numPr');
    const text = join(runs(item, /^(title|heading\d)$/i.test(value(child(style, 'pStyle')) ?? '')));
    const id = value(child(list, 'numId'));
    if (!id || id === '0') return text;
    const level = Number(value(child(list, 'ilvl')) ?? 0), format = lists.get(id)?.get(level);
    const count = counts.get(id) ?? [];
    count.length = level + 1;
    count[level] = (count[level] ?? 0) + 1;
    counts.set(id, count);
    const indent = '  '.repeat(level), marker = !format || ['bullet', 'none'].includes(format) ? '-' : `${count[level]}.`;
    return `${indent}${marker} ${text.replace(/\n/g, `\n${indent}  `)}`;
  }

  function blocks(parent: Element): string[] {
    return [...parent.children].flatMap((item) => {
      if (item.localName === 'p') return [paragraph(item)];
      if (item.localName === 'tbl') return [...item.children].filter((row) => row.localName === 'tr').map((row) =>
        [...row.children].filter((cell) => cell.localName === 'tc').map((cell) => blocks(cell).join(' ').replace(/\s*\n\s*/g, ' ').trim()).join(' | '));
      return ['sdt', 'sdtContent', 'ins'].includes(item.localName) ? blocks(item) : [];
    });
  }
  return blocks(body).join('\n').trimEnd() + '\n';
}
