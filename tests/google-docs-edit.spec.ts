import { expect, test } from '@playwright/test';
import { DocEditRefused, editGoogleDoc, readGoogleDoc } from '../src/lib/cloud/google-docs-edit';
import { FakeDoc, color, type Block, type Piece } from './google-docs-fake';

const link = { link: { url: 'https://example.com/a' }, foregroundColor: color('#1155cc'), underline: true };
const sample = () => new FakeDoc([
  { text: ['My plan'], named: 'HEADING_1' },
  { text: ['some ', ['bold', { bold: true }], ' and ', ['big', { fontSize: { magnitude: 20 } }], ' ', { image: 'cat' }, 'text'] },
  { text: ['one'], list: 'L' }, { text: ['inner'], list: 'L', level: 1 },
  { text: ['first'], list: 'N' }, { text: ['second'], list: 'N' },
  { text: ['see ', ['the site', link], ' by ', { person: 'Ada' }] },
  { text: [{ image: 'dog' }] },
  { table: [[['a'], ['b', ['c', { italic: true }]]], [[], ['d']]] },
  { text: ['😀 end'] }
], ['N']);
const text = String.raw`\bold[My plan]
some \bold[bold] and big text
\list.bullet[
  one
  \list.bullet[
    inner
  ]
]
\list.oneindexed[
  first
  second
]
see the site (https://example.com/a) by Ada

\table 2 [
a, b\italic[c]
, d
]
😀 end
`;
const read = (doc: FakeDoc) => { const result = readGoogleDoc(doc.json()); expect(result.readOnly, result.text).toBeUndefined(); return result.doc!; };
const images = (doc: FakeDoc) => doc.units.flatMap((unit) => unit.k === 'image' ? [unit.id] : []).join();
function save(doc: FakeDoc, next: string) {
  const requests = editGoogleDoc(read(doc), next) as Record<string, any>[];
  if (requests.length) doc.apply(requests);
  return requests;
}
const kinds = (requests: Record<string, any>[]) => requests.map((request) => Object.keys(request)[0]);

test('a Google Doc reads as Notework text, and saving it unchanged sends nothing', () => {
  const doc = sample();
  expect(read(doc).text).toBe(text);
  expect(save(doc, text)).toEqual([]);
});

const cases: [string, (text: string) => string, ((doc: FakeDoc, requests: Record<string, any>[]) => void)?][] = [
  ['a typed word is one insertion', (t) => t.replace('and big', 'and very big'), (_doc, requests) => expect(kinds(requests)).toEqual(['insertText'])],
  ['a removed word next to an image leaves the image', (t) => t.replace(' big text', ''), (doc) => expect(images(doc)).toBe('cat,dog')],
  ['a new style', (t) => t.replace('big text', String.raw`\underline[big] \color[text, #cc0000]`), (doc, requests) => {
    expect(kinds(requests)).toEqual(['updateTextStyle', 'updateTextStyle']);
    expect(doc.units.find((unit) => unit.k === 'text' && unit.ch === 'g' && unit.style.underline)).toMatchObject({ style: { fontSize: { magnitude: 20 } } });
  }],
  ['a removed style', (t) => t.replace(String.raw`\bold[bold]`, 'bold')],
  ['a new line after a heading is ordinary text', (t) => t.replace('My plan]\n', 'My plan]\nintro\n'), (doc) => {
    const json = JSON.stringify(doc.json());
    expect(json.match(/HEADING_1/g)).toHaveLength(1);
  }],
  ['a heading that loses its bold is ordinary text', (t) => t.replace(String.raw`\bold[My plan]`, 'My plan'), (doc) => expect(JSON.stringify(doc.json())).not.toContain('HEADING')],
  ['a renamed heading stays a heading', (t) => t.replace('My plan', 'Our idea'), (doc) => expect(JSON.stringify(doc.json())).toContain('HEADING_1')],
  ['a new list item joins its list', (t) => t.replace('  second', '  second\n  third'), (doc, requests) => {
    expect(kinds(requests)).not.toContain('createParagraphBullets');
    expect(doc.units.filter((unit) => unit.k === 'nl' && unit.para.list === 'N')).toHaveLength(3);
  }],
  ['a deeper list item', (t) => t.replace('  one\n  \\list.bullet[\n    inner', '  \\list.bullet[\n    one\n    inner')],
  ['a list becomes ordinary text', (t) => t.replace('\\list.bullet[\n  one\n  \\list.bullet[\n    inner\n  ]\n]', 'one\ninner')],
  ['ordinary text becomes a list', (t) => t.replace('😀 end', '\\list.oneindexed[\n  x\n  \\list.oneindexed[\n    y\n  ]\n  😀 end\n]'), (_doc, requests) => expect(kinds(requests).filter((kind) => kind === 'createParagraphBullets')).toHaveLength(1)],
  ['a split line', (t) => t.replace('and big', 'and\nbig')],
  ['joined lines', (t) => t.replace('one\n  \\list.bullet[\n    inner\n  ]', 'oneinner')],
  ['a new line above a table', (t) => t.replace('\n\n\\table', '\n\nabove\n\\table')],
  ['a new line below a table', (t) => t.replace('😀 end', 'below\n😀 end')],
  ['edited cells, one of them empty', (t) => t.replace('a, b', 'ax, by').replace('\n, d', '\nnew, d')],
  ['a cell with commas and lines', (t) => t.replace('a, b', '[a, x\ny], b')],
  ['a list item of two lines', (t) => t.replace('  first', '  [first\n  again]')],
  ['the blank line above a table is removed and its image stays', (t) => t.replace('Ada\n\n', 'Ada\n'), (doc) => expect(images(doc)).toBe('cat,dog')],
  ['the last line is removed', (t) => t.replace('😀 end\n', '\n')],
  ['a line is added at the end', (t) => t + 'more\n'],
  ['an emoji is replaced', (t) => t.replace('😀', '😁')],
  ['a removed address unlinks the text', (t) => t.replace(' (https://example.com/a)', ''), (doc) => expect(JSON.stringify(doc.json())).not.toContain('example.com')],
  ['a link whose text is retyped stays a link', (t) => t.replace('the site', 'our page'), (doc) => expect(doc.units.map((unit) => unit.k === 'text' && unit.style.link ? unit.ch : '').join('')).toBe('our page')],
  ['text after a link is not linked', (t) => t.replace('a) by', 'a) now by')],
  ['a removed person', (t) => t.replace(' by Ada', ''), (doc) => expect(JSON.stringify(doc.json())).not.toContain('Ada')],
  ['a style command written out stays text', (t) => t.replace('big', String.raw`\\bold[x]`)]
];
for (const joined of ['first', 'last'] as const) for (const [name, change, check] of cases) test(`${name} (${joined})`, () => {
  const doc = sample(); doc.joined = joined;
  const next = change(text);
  expect(next).not.toBe(text);
  const requests = save(doc, next);
  // Google starts another list for an item that moves deeper, which reads as the same items.
  if (name !== 'a deeper list item') expect(read(doc).text).toBe(next);
  expect(save(doc, next)).toEqual([]);
  check?.(doc, requests);
});

test('what Google Docs cannot do from text is refused with nothing sent', () => {
  for (const change of [(t: string) => t.replace('a, b', 'a b'), (t: string) => t.replace('\n, d', ''), (t: string) => t.replace('a, b', 'a\nx, b'), (t: string) => t.replace('a, b', 'a, x, b'),
    (t: string) => t.replace('😀 end', '\\table 1 [x]'), (t: string) => t.replace('😀 end', '\\list.indexed[\n  x\n]'), (t: string) => t.replace('  second\n]', '  second'),
    (t: string) => t.replace('example.com/a', 'example.com/b'), (t: string) => t.replace('Ada', 'Ad')]) {
    expect(() => editGoogleDoc(read(sample()), change(text)), change(text)).toThrow(DocEditRefused);
  }
});

test('documents that cannot be edited safely say why', () => {
  const doc = sample().json();
  expect(readGoogleDoc({ ...doc, revisionId: undefined }).readOnly).toContain('only view');
  const suggested = JSON.parse(JSON.stringify(doc).replace('"content":"some "', '"content":"some ","suggestedInsertionIds":["s"]'));
  expect(readGoogleDoc(suggested).readOnly).toContain('suggestions');
});

for (const first of [7, 1234, 99999, 5150]) test(`random edits always read back as typed and keep every image (${first})`, () => {
  let seed = first, saves = 0, refused = 0, unsafe = 0;
  const random = (limit: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * limit); };
  const pick = <T>(items: T[]) => items[random(items.length)];
  const words = ['a', 'bee', 'sea ', ' ', '😀', 'x, y', 'z.', '(q)'];
  const looks: Record<string, unknown>[] = [{}, {}, { bold: true }, { italic: true, underline: true }, { foregroundColor: color('#cc0000') }, { backgroundColor: color('#ffff00'), bold: true }, link];
  const pieces = (): Piece[] => Array.from({ length: random(5) }, () => random(8) ? [pick(words), pick(looks)] : { image: `i${random(1e6)}` });
  const block = (): Block => random(7) === 0 ? { table: Array.from({ length: 1 + random(2) }, () => [pieces(), pieces()]) }
    : { text: pieces(), named: pick(['NORMAL_TEXT', 'NORMAL_TEXT', 'NORMAL_TEXT', 'HEADING_2']), ...(random(3) ? {} : { list: pick(['L', 'N']), level: random(3) }) };
  const started = Date.now();
  for (let round = 0; round < 1000 && Date.now() - started < 20_000; round++) {
    const blocks: Block[] = [{ text: ['top'] }];
    for (let count = random(6); count; count--) { const next = block(); if (next.table && blocks.at(-1)!.table) blocks.push({ text: [] }); blocks.push(next); }
    blocks.push({ text: ['end'] });
    const doc = new FakeDoc(blocks, ['N']); doc.joined = pick(['first', 'last'] as const);
    for (let edit = 0; edit < 4; edit++) {
      if (readGoogleDoc(doc.json()).readOnly) { unsafe++; break; }
      const before = read(doc).text, kept = images(doc);
      // An editor's cursor never stands inside an emoji.
      const whole = (at: number) => /[\udc00-\udfff]/.test(before[at] ?? '') ? at - 1 : at;
      const from = whole(random(before.length)), to = Math.max(from, whole(Math.min(before.length, from + (random(2) ? 0 : random(12)))));
      const typed = pick(['', 'new', ' ', '\n', 'x\ny', '\n\\list.bullet[\n  item\n]\n', '\n\\list.oneindexed[\n  \\list.bullet[\n    deep\n  ]\n  up\n]\n', '\n  ', ', ', '[', String.raw`\bold[b]`, String.raw`\color[c, #00aa00]`, String.raw`\highlight[h]`]);
      let next = before.slice(0, from) + typed + before.slice(to);
      if (!next.endsWith('\n')) next += '\n';
      const context = `\nround ${round}.${edit}\nbefore ${JSON.stringify(before)}\nnext   ${JSON.stringify(next)}\n`;
      try { save(doc, next); } catch (error) { if (error instanceof DocEditRefused) { refused++; continue; } throw new Error(`${error} ${context}`); }
      saves++;
      expect(images(doc), context).toBe(kept);
      // Reading again may write a style another way, but it is the same document: saving the typed text changes nothing.
      if (readGoogleDoc(doc.json()).readOnly) continue;
      // Only the underline or highlight of spaces, which text can write in two ways, may still settle.
      const again = (editGoogleDoc(read(doc), next) as Record<string, any>[]).filter(({ updateTextStyle: style }) => !style ||
        doc.units.slice(style.range.startIndex, style.range.endIndex).some((unit) => unit.k === 'text' && unit.ch.trim()));
      expect(again, `${context}now    ${JSON.stringify(read(doc).text)}`).toEqual([]);
    }
  }
  console.log(`${saves} random saves, ${refused} refused, ${unsafe} read-only, ${Date.now() - started} ms`);
  expect(saves).toBeGreaterThan(500);
  expect(unsafe / saves).toBeLessThan(.01);
});
