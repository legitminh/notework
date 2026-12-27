import { copyFile, readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { listItems, textBlocks, writeCell, type ListBlock, type TableBlock } from '../src/lib/text-blocks';
import { chooseMenu } from './menu-helpers';

const action = (page: Page, name: string) => page.locator(`[data-action=${JSON.stringify(name)}] button, [data-action=${JSON.stringify('child: ' + name)}] button, button[data-action=${JSON.stringify(name)}]`);
const source = String.raw`\list.oneindexed[
  first
  \list.bullet[
    inner
  ]
  [two
  lines]
]
\list.indexed[
  zero
  one
]
\table 2 [
\bold[name], note
Ada, [36, she
says]
]
end`;

test('lists and tables are read with nesting, numbering and groups', () => {
  const [list, indexed, table] = textBlocks(source) as [ListBlock, ListBlock, TableBlock];
  const said = (block: ListBlock) => listItems(block).map(({ item, list }) => `${list.level} ${item.marker} ${item.lines.map(({ from, to }) => source.slice(from, to)).join('/')}`);
  expect(said(list)).toEqual(['0 1. first', '1 • inner', '0 2. two/lines']);
  expect(said(indexed)).toEqual(['0 0. zero', '0 1. one']);
  const cells = (text: string, block = textBlocks(text)[0] as TableBlock) => block.rows.map((row) => row.cells.map(({ text: { from, to } }) => text.slice(from, to)));
  expect(cells(source, table)).toEqual([[String.raw`\bold[name]`, 'note'], ['Ada', '36, she\nsays']]);
  expect(cells('\\table 3 [a, b, [c, d]\n, [[link]], ]')).toEqual([['a', 'b', 'c, d'], ['', '[[link]]', '']]);
  for (const cell of ['a', 'a, b', ' a', 'x\ny', '[x]', '[[x]]', 'a [ b', ':]', String.raw`\color[a, red]`, '']) {
    expect(cells(`\\table 2 [${writeCell(cell)}, z]`)[0].map((text) => text.replace(/\\([[\]])/g, '$1'))).toEqual([cell, 'z']);
  }
  expect(textBlocks('\\list.bullet[\n  open\n\\\\table 2 [a]\ntext \\table 2 [a]')).toEqual([]);
});

test('lists and tables show as they read, and only the cell or comma at the cursor shows its source', async ({ page }) => {
  await page.goto('/');
  await action(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('blocks');
  await action(page, 'create text file').click();
  await action(page, 'open').click();
  const editor = page.getByRole('textbox', { name: 'edit blocks.ntw', exact: true });
  await editor.fill(source);
  await editor.press('ControlOrMeta+End');
  const lines = editor.locator('.cm-line');
  await expect(lines).toHaveText(['1.first', '•inner', '2.two', 'lines', '0.zero', '1.one', 'namenote', 'Ada36, shesays', 'end']);
  const cell = (at: string) => editor.locator(`.cm-table-cell[data-cell="${at}"]`);
  await expect(cell('1:1')).toHaveText('36, shesays');
  const box = async (at: string) => (await cell(at).boundingBox())!;
  const row = (await lines.nth(7).boundingBox())!, [ada, note] = [await box('1:0'), await box('1:1')];
  expect(Math.abs(ada.width - row.width / 2)).toBeLessThan(12);
  expect(note.x).toBeGreaterThan(row.x + row.width / 2 - 1);
  expect(note.height).toBeGreaterThan((await box('0:0')).height * 1.5);

  const place = (text: string, after = 0) => page.evaluate(({ text, after }) => {
    const view = (document.querySelector('.cm-content') as unknown as { cmTile?: { view: any }; cmView?: { view: any } });
    const editor = (view.cmTile ?? view.cmView)!.view; editor.focus();
    editor.dispatch({ selection: { anchor: editor.state.doc.toString().indexOf(text) + after } });
  }, { text, after });
  await place('name');
  await expect(cell('0:0')).toHaveText(String.raw`\bold[name]`);
  await expect(cell('1:1')).toHaveText('36, shesays');
  await place('36');
  await expect(cell('0:0')).toHaveText('name');
  await expect(cell('1:1')).toHaveText('[36, shesays]');
  await place('Ada', 4);
  await expect(cell('1:0')).toHaveText('Ada,');
  await expect(cell('1:1')).toHaveText('36, shesays');
  // Typing in a long cell folds it and makes only its row taller.
  await place('name', 4);
  const before = (await box('0:0')).height;
  await page.keyboard.type(' that is long'.repeat(20));
  await expect.poll(async () => (await box('0:0')).height).toBeGreaterThan(before * 1.9);
  expect((await box('0:0')).width).toBeLessThan(row.width / 2 + 1);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
});

test('completion writes a list, and Enter adds an item', async ({ page }) => {
  await page.goto('/');
  await action(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('typed');
  await action(page, 'create text file').click();
  await action(page, 'open').click();
  const editor = page.getByRole('textbox', { name: 'edit typed.ntw', exact: true });
  await editor.pressSequentially('\\list.one');
  await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('a numbered list from 1');
  await editor.press('Enter');
  await editor.pressSequentially('a'); await editor.press('Enter'); await editor.pressSequentially('b');
  await expect(editor.locator('.cm-line')).toHaveText(['1.a', '2.b']);
});

test('exports show lists and tables as they read', async ({ page }) => {
  await page.goto('/');
  await action(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('shared');
  await action(page, 'create text file').click();
  await action(page, 'open').click();
  const editor = page.getByRole('textbox', { name: 'edit shared.ntw', exact: true });
  await editor.fill(source);
  const download = async (format: string, label: string) => {
    await page.getByRole('group', { name: 'editor toolbar' }).getByRole('button', { name: 'export', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'export', exact: true });
    await chooseMenu(dialog, 'export format', format);
    const downloaded = page.waitForEvent('download');
    await dialog.getByRole('button', { name: `download ${label}`, exact: true }).click();
    return (await (await downloaded).path())!;
  };
  const files = unzipSync(await readFile(await download('svelte', 'Svelte')));
  const component = strFromU8(files[Object.keys(files).find((name) => name.endsWith('.svelte'))!]);
  expect(component).toContain('<span>1.</span><span>first</span>');
  expect(component).toContain('<span>2.</span><span>two<br />lines</span>');
  expect(component).toContain('style="--columns: 2"');
  expect(component).toContain('<div style="grid-column: 2">36, she<br />says</div>');
  expect(component).not.toMatch(/\\(?:list|table)/);
  const image = await download('png', 'PNG');
  if (process.env.SHOT) await copyFile(image, process.env.SHOT);
});
