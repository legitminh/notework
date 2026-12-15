import { seedImage } from './raster-helpers';
import { test, expect, type Page } from '@playwright/test';

const action = (page: Page, name: string) => page.locator(`[data-action=${JSON.stringify(name)}] button, [data-action=${JSON.stringify('child: ' + name)}] button, button[data-action=${JSON.stringify(name)}]`);
const textTools = (page: Page) => page.getByRole('group', { name: 'editor toolbar' });
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('notework:autosave-seconds', '3600'));
});

async function note(page: Page, name: string, text: string) {
  await action(page, 'home').click();
  await action(page, 'create new file/folder').click();
  await page.getByLabel('name', { exact: true }).fill(name);
  await action(page, 'create text file').click();
  await action(page, 'open').click();
  const editor = page.getByRole('textbox', { name: `edit ${name}.ntw` });
  await expect(editor).toBeVisible();
  await editor.fill(text);
  return editor;
}
const box = (page: Page, index: number, kind: 'block' | 'inline') =>
  page.locator(`.cm-visual-${kind} > .cm-visual-box`).nth(index).evaluate((element) => {
    const { left, right, top, bottom, width, height } = element.getBoundingClientRect(); return { left, right, top, bottom, width, height };
  });

test('visuals show on their own line, sized in each unit, or inline with text skipping past them', async ({ page }) => {
  await page.goto('/');
  await seedImage(page, 'square.png', 200, 200);
  await note(page, 'visuals', [
    '\\visual[square.png]',
    '\\width[\\visual[square.png], \\px[100]]',
    '\\height[\\width[\\visual[square.png], \\px[300]], \\px[50]]',
    '\\width[\\visual[square.png], \\minbox[2]]',
    'before \\inline[\\height[\\visual[square.png], \\px[60]]] after',
    'x'.repeat(40),
    'end'
  ].join('\n'));
  const content = await page.locator('.cm-content').evaluate((element) => element.getBoundingClientRect().width);
  await expect(page.locator('.cm-visual-block')).toHaveCount(4);
  // Without a size a visual is as wide as the text; with one it keeps its proportions.
  expect((await box(page, 0, 'block')).width).toBeGreaterThan(content * .9);
  expect(await box(page, 1, 'block')).toMatchObject({ width: 100, height: 100 });
  // With both, it fits inside the box.
  expect(await box(page, 2, 'block')).toMatchObject({ width: 50, height: 50 });
  const minBox = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--min-box')));
  expect((await box(page, 3, 'block')).width).toBeCloseTo(2 * minBox, 0);

  // Inline, it takes its width in the line without making the line taller.
  const inline = await box(page, 0, 'inline');
  expect(inline).toMatchObject({ width: 60, height: 60 });
  const line = page.locator('.cm-line').filter({ hasText: 'before' });
  const lineHeight = await line.evaluate((element) => element.getBoundingClientRect().height);
  expect(lineHeight).toBeLessThan(40);
  const after = await line.evaluate((element) => {
    const text = [...element.childNodes].at(-1)!; const range = document.createRange();
    range.setStart(text, 0); range.setEnd(text, 1);
    return range.getBoundingClientRect().left;
  });
  expect(Math.abs(after - inline.right)).toBeLessThan(1.5);

  // The line below skips past it; the short line further down does not reach it.
  const rows = page.locator('.cm-line').filter({ hasText: 'xxxx' });
  await expect(rows.locator('.cm-visual-skip')).toHaveCount(1);
  const skipped = await rows.evaluate((element) => {
    const skip = element.querySelector('.cm-visual-skip')!;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let next = walker.nextNode();
    while (next && !(skip.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING)) next = walker.nextNode();
    const range = document.createRange(); range.setStart(next!, 0); range.setEnd(next!, 1);
    return { start: range.getBoundingClientRect().left };
  });
  expect(skipped.start).toBeGreaterThanOrEqual(inline.right - 1);
  await expect(page.locator('.cm-line').filter({ hasText: /^end$/ }).locator('.cm-visual-skip')).toHaveCount(0);

  // Its source shows while the cursor is in it.
  await line.click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Home');
  for (let index = 0; index < 'before '.length; index++) await page.keyboard.press('ArrowRight');
  await expect(line).toContainText('\\inline[\\height[\\visual[square.png], \\px[60]]] after');
  await expect(page.locator('.cm-visual-inline')).toHaveCount(0);

  // The read-only preview shows them too, and an unavailable visual keeps its text.
  const editor = page.getByRole('textbox', { name: 'edit visuals.ntw' });
  await editor.press('ControlOrMeta+End');
  await page.keyboard.insertText('\n\\visual[missing.png]');
  await editor.press('ControlOrMeta+s');
  await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  const preview = page.getByRole('document', { name: 'preview of visuals.ntw' });
  await expect(preview.locator('.cm-visual-block')).toHaveCount(4);
  await expect(preview.locator('.cm-visual-inline')).toHaveCount(1);
  await expect(preview).toContainText('\\visual[missing.png]');

  // Exported PDFs include them.
  await action(page, 'open').click();
  await textTools(page).getByRole('button', { name: 'export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'export', exact: true });
  const downloaded = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'download PDF', exact: true }).click();
  expect((await downloaded).suggestedFilename()).toBe('visuals.pdf');
});

test('visual commands complete in place, with sizes only inside width and height', async ({ page }) => {
  await page.goto('/');
  await seedImage(page, 'square.png', 200, 200);
  const editor = await note(page, 'complete', '');
  const options = page.locator('.cm-tooltip-autocomplete li');
  await page.keyboard.insertText('see \\wid');
  await expect(options.filter({ hasText: '\\width' })).toHaveCount(1);
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('\\visual[squ');
  await expect(options.filter({ hasText: 'square.png' })).toHaveCount(1);
  await page.keyboard.press('Enter');
  await page.keyboard.insertText(', \\');
  await expect(options.filter({ hasText: '\\px' })).toHaveCount(1);
  await expect(options.filter({ hasText: '\\minbox' })).toHaveCount(1);
  await expect(options.filter({ hasText: '\\alpha' })).toHaveCount(0);
  await page.keyboard.insertText('p');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('80');
  await expect(editor).toContainText('see \\width[\\visual[square.png], \\px[80]]');
  // Outside a size field, units are not offered.
  await editor.press('ControlOrMeta+End');
  await page.keyboard.insertText('\n\\p');
  await expect(options.filter({ hasText: '\\page' })).toHaveCount(1);
  await expect(options.filter({ hasText: '\\px' })).toHaveCount(0);
});

test('visuals follow a renamed file', async ({ page }) => {
  await page.goto('/');
  await seedImage(page, 'square.png', 200, 200);
  const editor = await note(page, 'linked', 'a \\inline[\\width[\\visual[square.png], \\em[3]]] b\n\\visual[square.png]');
  await editor.press('ControlOrMeta+s');
  await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  await action(page, 'home').click();
  await action(page, 'square.png').click(); await action(page, 'configure file').click(); await action(page, 'rename').click();
  const rename = page.getByRole('dialog', { name: 'rename file' }); await rename.getByRole('textbox').fill('box.png');
  await rename.getByRole('button', { name: 'rename and update links', exact: true }).click();
  await expect(rename).not.toBeVisible();
  await action(page, 'home').click();
  await action(page, 'linked.ntw').click();
  const preview = page.getByRole('document', { name: 'preview of linked.ntw' });
  await expect(preview.locator('.cm-visual-inline')).toHaveCount(1);
  await expect(preview.locator('.cm-visual-block')).toHaveCount(1);
  await action(page, 'open').click();
  await page.getByRole('textbox', { name: 'edit linked.ntw' }).press('ControlOrMeta+a');
  await expect(page.locator('.cm-content')).toContainText('a \\inline[\\width[\\visual[box.png], \\em[3]]] b');
  await expect(page.locator('.cm-content')).toContainText('\\visual[box.png]');
});
