import { test, expect, type Page } from '@playwright/test';

const action = (page: Page, name: string) => page.locator(`[data-action=${JSON.stringify(name)}] button, [data-action=${JSON.stringify('child: ' + name)}] button, button[data-action=${JSON.stringify(name)}]`);
const tools = (page: Page) => page.getByRole('group', { name: 'editor toolbar' });

async function createFile(page: Page, name: string) {
  await action(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill(name);
  await action(page, 'create text file').click();
}

test.beforeEach(async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.addInitScript(() => localStorage.setItem('notework:vim-mode', 'true'));
  await page.goto('/');
});

test('Vim gf follows the link under the cursor, or the next one on its line', async ({ page }) => {
  await createFile(page, 'target.txt');
  await page.goto('/');
  await createFile(page, 'source.txt');
  await action(page, 'open').click();
  const editor = page.getByRole('textbox', { name: 'edit source.txt', exact: true });
  await expect(editor).toBeFocused();
  await page.keyboard.press('i');
  await page.keyboard.insertText('see [[target.txt]] here');
  await page.keyboard.press('Escape');
  await page.keyboard.type('0gf');
  await expect(page.getByRole('textbox', { name: 'edit target.txt', exact: true })).toBeFocused();
});

test('Vim yanks to the system clipboard and puts from it', async ({ page }) => {
  await createFile(page, 'clip.txt');
  await action(page, 'open').click();
  const editor = page.getByRole('textbox', { name: 'edit clip.txt', exact: true });
  await expect(editor).toBeFocused();
  await page.keyboard.press('i');
  await page.keyboard.insertText('first\nsecond');
  await page.keyboard.press('Escape');
  await page.keyboard.type('ggyy');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('first\n');
  // Vim's own linewise yank keeps its shape when put back.
  await page.keyboard.type('Gp');
  await expect(editor.locator('.cm-line')).toHaveText(['first', 'second', 'first']);
  await page.evaluate(() => navigator.clipboard.writeText('outside'));
  await page.keyboard.type('ggP');
  await expect(editor.locator('.cm-line')).toHaveText(['outsidefirst', 'second', 'first']);
  await page.keyboard.type('jdd');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('second\n');
});

test('the text editor toolbar stays in sight while typing', async ({ page }) => {
  await createFile(page, 'quiet.txt');
  await action(page, 'open').click();
  const editor = page.getByRole('textbox', { name: 'edit quiet.txt', exact: true });
  await expect(editor).toBeFocused();
  const controls = page.locator('.editor-toolbar-slot > .editor-controls');
  await page.mouse.move(400, 500);
  await page.keyboard.type('ihello');
  await expect(controls).toBeVisible();
  await expect(controls).toHaveCSS('opacity', '1');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(tools(page)).toBeFocused();
  await expect(controls).toHaveCSS('opacity', '1');
});
