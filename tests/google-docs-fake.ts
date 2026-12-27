// A small Google Docs: one position per character, with the rules its API documents for edits.
import type { GoogleDocument } from '../src/lib/cloud/google-docs-edit';

type Style = Record<string, unknown>;
interface Para { named: string; list?: string; level?: number; extra?: string }
type Unit = { k: 'text'; ch: string; style: Style } | { k: 'nl'; para: Para } | { k: 'image'; id: string } | { k: 'person'; name: string }
  | { k: 'section' | 'table' | 'row' | 'cell' | 'close' };

export type Piece = string | [string, Style] | { image: string } | { person: string };
export interface Block { text?: Piece[]; named?: string; list?: string; level?: number; extra?: string; table?: Piece[][][] }
export const color = (hex: string) => ({ color: { rgbColor: Object.fromEntries(['red', 'green', 'blue'].map((name, at) => [name, parseInt(hex.slice(1 + at * 2, 3 + at * 2), 16) / 255])) } });

export class FakeDoc {
  units: Unit[] = [{ k: 'section' }];
  revision = 1;
  lists: Record<string, boolean> = {};
  batches: Record<string, any>[][] = [];
  /** Which paragraph's style stays when two are joined. Google does not say. */
  joined: 'first' | 'last' = 'last';
  constructor(blocks: Block[], ordered: string[] = []) {
    for (const block of blocks) {
      if (block.table) {
        this.units.push({ k: 'table' });
        for (const row of block.table) { this.units.push({ k: 'row' }); for (const cell of row) { this.units.push({ k: 'cell' }); this.write(cell, { named: 'NORMAL_TEXT' }); } }
        this.units.push({ k: 'close' });
      } else {
        this.write(block.text ?? [], { named: block.named ?? 'NORMAL_TEXT', list: block.list, level: block.level ?? 0, extra: block.extra });
        if (block.list) this.lists[block.list] = ordered.includes(block.list);
      }
    }
  }
  private write(pieces: Piece[], para: Para) {
    for (const piece of pieces) {
      if (typeof piece === 'string' || Array.isArray(piece)) {
        const [text, style] = typeof piece === 'string' ? [piece, {}] : piece;
        for (let at = 0; at < text.length; at++) this.units.push({ k: 'text', ch: text[at], style });
      } else this.units.push('image' in piece ? { k: 'image', id: piece.image } : { k: 'person', name: piece.person });
    }
    this.units.push({ k: 'nl', para });
  }

  json(): GoogleDocument {
    let at = 0;
    const units = this.units;
    const paragraph = () => {
      const start = at, elements: any[] = [];
      for (;; at++) {
        const unit = units[at];
        if (unit.k === 'image') elements.push({ startIndex: at, endIndex: at + 1, inlineObjectElement: { inlineObjectId: unit.id } });
        else if (unit.k === 'person') elements.push({ startIndex: at, endIndex: at + 1, person: { personProperties: { name: unit.name } } });
        else {
          const ch = unit.k === 'text' ? unit.ch : '\n', style = unit.k === 'text' ? unit.style : {}, last = elements.at(-1);
          if (last?.textRun && JSON.stringify(last.textRun.textStyle) === JSON.stringify(style)) { last.textRun.content += ch; last.endIndex++; }
          else elements.push({ startIndex: at, endIndex: at + 1, textRun: { content: ch, textStyle: style } });
          if (unit.k === 'nl') {
            at++;
            const { named, list, level } = unit.para;
            return { startIndex: start, endIndex: at, paragraph: { elements, paragraphStyle: { namedStyleType: named }, ...(list ? { bullet: { listId: list, ...(level ? { nestingLevel: level } : {}) } } : {}) } };
          }
        }
      }
    };
    const content: any[] = [];
    while (at < units.length) {
      const start = at, unit = units[at];
      if (unit.k === 'section') { at++; content.push({ endIndex: at, sectionBreak: {} }); }
      else if (unit.k === 'table') {
        at++;
        const tableRows: any[] = [];
        while (units[at].k === 'row') {
          at++;
          const tableCells: any[] = [];
          while (units[at].k === 'cell') { const startIndex = at++, inside = []; while (['text', 'nl', 'image', 'person'].includes(units[at].k)) inside.push(paragraph()); tableCells.push({ startIndex, endIndex: at, content: inside }); }
          tableRows.push({ tableCells });
        }
        at++; content.push({ startIndex: start, endIndex: at, table: { tableRows } });
      } else content.push(paragraph());
    }
    const levels = (ordered: boolean) => Array.from({ length: 9 }, () => ordered ? { glyphType: 'DECIMAL' } : { glyphSymbol: '●' });
    return JSON.parse(JSON.stringify({ revisionId: `r${this.revision}`, tabs: [{ tabProperties: { tabId: 't.0', title: 'Tab 1' }, documentTab: { body: { content },
      lists: Object.fromEntries(Object.entries(this.lists).map(([id, ordered]) => [id, { listProperties: { nestingLevels: levels(ordered) } }])) } }] }));
  }

  private paragraphs(startIndex: number, endIndex: number) {
    const found: { start: number; end: number; para: Para }[] = [];
    let start = 0;
    this.units.forEach((unit, at) => {
      if (unit.k === 'nl') { if (start < endIndex && at + 1 > startIndex) found.push({ start, end: at + 1, para: unit.para }); start = at + 1; }
      else if (!['text', 'image', 'person'].includes(unit.k)) start = at + 1;
    });
    if (!found.length || startIndex >= endIndex || endIndex > this.units.length) throw new Error(`bad range ${startIndex}-${endIndex}`);
    return found;
  }
  apply(requests: Record<string, any>[]) {
    const units = structuredClone(this.units), lists = { ...this.lists };
    try { for (const request of requests) this.one(request); }
    catch (error) { this.units = units; this.lists = lists; throw error; }
    this.batches.push(requests); this.revision++;
  }
  private one(request: Record<string, any>) {
    const [[name, body]] = Object.entries(request), { startIndex: from, endIndex: to } = body.range ?? {};
    if (name === 'insertText') {
      const { index } = body.location, here = this.units[index];
      if (!here || !['text', 'nl', 'image', 'person'].includes(here.k)) throw new Error(`cannot insert at ${index}`);
      if (here.k === 'text' && /[\udc00-\udfff]/.test(here.ch)) throw new Error('inside a surrogate pair');
      const before = this.units[index - 1], style = before.k === 'text' ? before.style : here.k === 'text' ? here.style : {};
      const { para } = this.paragraphs(index, index + 1)[0];
      this.units.splice(index, 0, ...[...Array(body.text.length)].map((_, at): Unit => body.text[at] === '\n' ? { k: 'nl', para: { ...para } } : { k: 'text', ch: body.text[at], style: { ...style } }));
    } else if (name === 'deleteContentRange') {
      const gone = this.units.slice(from, to), next = this.units[to];
      if (!gone.length || from >= to) throw new Error('empty range');
      if (gone.some((unit) => !['text', 'nl', 'image', 'person'].includes(unit.k))) throw new Error('part of a table');
      gone.forEach((unit, at) => { const after = this.units[from + at + 1]; if (unit.k === 'nl' && (!after || !['text', 'nl', 'image', 'person'].includes(after.k))) throw new Error('the last line end of a segment'); });
      const [first] = this.paragraphs(from, from + 1), whole = first.start === from;
      this.units.splice(from, to - from);
      if (gone.some((unit) => unit.k === 'nl') && !whole && this.joined === 'first') { const last = this.paragraphs(from, from + 1)[0]; Object.assign(this.units[last.end - 1], { para: { ...first.para } }); }
      void next;
    } else if (name === 'updateTextStyle') {
      this.paragraphs(from, to);
      for (let at = from; at < to; at++) {
        const unit = this.units[at];
        if (unit.k !== 'text') continue;
        unit.style = { ...unit.style };
        for (const field of body.fields.split(',')) if (body.textStyle[field] === undefined || body.textStyle[field] === false) delete unit.style[field]; else unit.style[field] = body.textStyle[field];
      }
    } else if (name === 'updateParagraphStyle') {
      for (const { para } of this.paragraphs(from, to)) if (body.fields.includes('namedStyleType')) para.named = body.paragraphStyle.namedStyleType;
    } else if (name === 'deleteParagraphBullets') {
      for (const { para } of this.paragraphs(from, to)) { delete para.list; para.level = 0; }
    } else if (name === 'createParagraphBullets') {
      const ordered = body.bulletPreset.startsWith('NUMBERED'), touched = this.paragraphs(from, to), before = this.units[touched[0].start - 1];
      const joins = before?.k === 'nl' && before.para.list && this.lists[before.para.list] === ordered ? before.para.list : undefined, id = joins ?? `new${Object.keys(this.lists).length}`;
      this.lists[id] = ordered;
      for (const { start, para } of touched.reverse()) {
        let tabs = 0;
        for (let unit = this.units[start]; unit.k === 'text' && unit.ch === '\t'; unit = this.units[start + tabs]) tabs++;
        this.units.splice(start, tabs); para.list = id; para.level = tabs;
      }
    } else throw new Error(`unknown request ${name}`);
  }
}
