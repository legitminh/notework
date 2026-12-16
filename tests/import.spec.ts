import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const action = (page: Page, name: string) => page.locator(`[data-action=${JSON.stringify(name)}] button, [data-action=${JSON.stringify('child: ' + name)}] button, button[data-action=${JSON.stringify(name)}]`);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

test('add file/folder imports picked files and folders as copies, keeping both on a name clash', async ({ page }) => {
  const source = test.info().outputPath('notes');
  mkdirSync(join(source, 'chapter'), { recursive: true });
  mkdirSync(join(source, '.git'), { recursive: true });
  writeFileSync(join(source, 'intro.md'), 'from the folder');
  writeFileSync(join(source, 'chapter', 'one.ntw'), 'nested');
  writeFileSync(join(source, '.DS_Store'), Buffer.from([0, 1, 2, 255]));
  writeFileSync(join(source, '.git', 'HEAD'), 'ref: refs/heads/main');

  await page.goto('/');
  await action(page, 'add file/folder').click();
  await expect(page.getByRole('heading', { name: 'add file/folder' })).toBeVisible();
  await page.getByLabel('files to import').setInputFiles([
    { name: 'todo.md', mimeType: 'text/markdown', buffer: Buffer.from('first') },
    { name: 'dot.png', mimeType: 'image/png', buffer: png },
    { name: 'blob.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([0xff, 0xfe, 0x00, 0xd8, 0x00, 0xdc, 0xc3]) }
  ]);
  await expect(page.getByText('copied 2 items into home.')).toBeVisible();
  await expect(page.getByText('skipped one file Notework cannot open.')).toBeVisible();
  await expect(action(page, 'todo.md')).toBeVisible();
  await expect(action(page, 'dot.png')).toBeVisible();
  await expect(action(page, 'blob.bin')).toHaveCount(0);

  // Importing the same name again keeps both.
  await action(page, 'add file/folder').click();
  await page.getByLabel('files to import').setInputFiles([{ name: 'todo.md', mimeType: 'text/markdown', buffer: Buffer.from('second') }]);
  await expect(page.getByText('one item was renamed because the name was already taken.')).toBeVisible();
  await expect(action(page, 'todo 2.md')).toBeVisible();

  await action(page, 'add file/folder').click();
  await page.getByLabel('folder to import').setInputFiles(source);
  await expect(page.getByText('copied “notes” into home.')).toBeVisible();
  await action(page, 'notes/').click();
  await expect(action(page, 'intro.md')).toBeVisible();
  await expect(action(page, '.DS_Store')).toHaveCount(0);
  await expect(action(page, '.git/')).toHaveCount(0);

  // Imports into a folder land in that folder, and the copies survive a reload.
  await action(page, 'add file/folder').click();
  await page.getByLabel('files to import').setInputFiles([{ name: 'inside.ntw', mimeType: 'text/plain', buffer: Buffer.from('in notes') }]);
  await expect(page.getByText('copied “inside.ntw” into notes/.')).toBeVisible();
  await page.reload();
  await action(page, 'notes/').click();
  await expect(action(page, 'inside.ntw')).toBeVisible();
  await action(page, 'chapter/').click();
  await action(page, 'one.ntw').click();
  await action(page, 'open').click();
  await expect(page.getByRole('textbox', { name: 'edit one.ntw', exact: true })).toContainText('nested');
  expect(readFileSync(join(source, 'chapter', 'one.ntw'), 'utf8')).toBe('nested');
});
