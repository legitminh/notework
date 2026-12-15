import { test, expect, type Page } from '@playwright/test';

const action = (page: Page, name: string) => page.locator(`[data-action=${JSON.stringify(name)}] button, [data-action=${JSON.stringify('child: ' + name)}] button, button[data-action=${JSON.stringify(name)}]`);
const textTools = (page: Page) => page.getByRole('group', { name: 'editor toolbar' });
/** The home items saved in IndexedDB, once a change has been stored. */
const savedHome = (page: Page) => page.evaluate(async () => {
  const db = await new Promise<IDBDatabase>((resolve) => { const request = indexedDB.open('notework', 1); request.onsuccess = () => resolve(request.result); });
  const data = await new Promise<{ rootIds: string[] }>((resolve) => {
    const request = db.transaction('workspace').objectStore('workspace').get('current');
    request.onsuccess = () => resolve(request.result);
  });
  db.close();
  return data.rootIds;
});

test.describe('a fresh app', () => {
  // Start like a new install: the introduction has not been added yet.
  test.use({ storageState: { cookies: [], origins: [] } });

  test('starts with notework.introduction at home, and it can be restored after deleting it', async ({ page }) => {
    await page.goto('/');
    await action(page, 'notework.introduction/').click();
    await expect(action(page, 'notework.work.with.agent.ntw')).toBeVisible();
    await action(page, 'notework.work.with.agent.ntw').click();
    await expect(page.getByRole('document', { name: 'preview of notework.work.with.agent.ntw' })).toContainText('claude mcp add --transport http notework');
    await action(page, '..').click();
    await action(page, 'notework.tutorial/').click();
    await action(page, 'notework.tutorial.navigation.ntw').click();
    await action(page, 'open').first().click();
    const editor = page.getByRole('textbox', { name: 'edit notework.tutorial.navigation.ntw', exact: true });
    await expect(editor).toContainText('every button shows a key path');
    await editor.click();
    await page.keyboard.press('ControlOrMeta+End');
    // The next link opens the file types page.
    await page.locator('.cm-wiki-link', { hasText: 'notework.tutorial.filetypes.ntw' }).click();
    await expect(page.getByRole('textbox', { name: 'edit notework.tutorial.filetypes.ntw', exact: true })).toContainText('markdown files (.md)');
    await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();

    // Added once: a reload does not add it again, and deleting it keeps it gone.
    await page.reload();
    await expect(action(page, 'notework.introduction/')).toHaveCount(1);
    await action(page, 'notework.introduction/').click();
    await action(page, 'configure folder').click();
    await action(page, 'delete this folder').click();
    await page.getByRole('dialog', { name: 'delete notework.introduction?' }).getByRole('button', { name: 'delete folder' }).click();
    await expect(action(page, 'notework.introduction/')).toHaveCount(0);
    await expect.poll(() => savedHome(page)).toEqual([]);
    await page.reload();
    await expect(action(page, 'app settings')).toBeEnabled();
    await expect(action(page, 'notework.introduction/')).toHaveCount(0);

    await action(page, 'app settings').click();
    await action(page, 'link resource').click();
    await action(page, 'restore introduction').click();
    await expect(page.getByText('notework.introduction was added to home.')).toBeVisible();
    await action(page, 'restore introduction').click();
    await expect(page.getByText('notework.introduction is already at home.')).toBeVisible();
    await action(page, 'close app settings').click();
    await action(page, 'notework.introduction/').click();
    await expect(action(page, 'notework.tutorial/')).toBeVisible();
  });
});

test('markdown files show headings, emphasis, code and links formatted', async ({ page }) => {
  await page.goto('/');
  await action(page, 'create new file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('notes');
  await action(page, 'create markdown file').click();
  await expect(page.getByRole('heading', { name: 'notes.md' })).toBeVisible();
  await action(page, 'open').click();
  const editor = page.getByRole('textbox', { name: 'edit notes.md', exact: true });
  await editor.click();
  await page.keyboard.type('# title\nsome **bold** and *soft* with `code` and [a link](https://example.com)\n> quoted\n\nend');
  await expect(editor.locator('.cm-md-h1')).toHaveText('title');
  await expect(editor.locator('.cm-md-strong')).toHaveText('bold');
  await expect(editor.locator('.cm-md-emphasis')).toHaveText('soft');
  await expect(editor.locator('.cm-md-code')).toHaveText('code');
  await expect(editor.locator('.cm-md-link')).toHaveText('a link');
  await expect(editor.locator('.cm-md-quote')).toHaveText('quoted');
  // Lines away from the cursor hide their syntax; the saved text keeps it.
  await expect(editor.locator('.cm-line').nth(1)).toHaveText('some bold and soft with code and a link');
  await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  const preview = page.getByRole('document', { name: 'preview of notes.md' });
  await expect(preview.locator('.cm-md-h1')).toHaveText('title');
  await expect(preview.locator('.cm-line').first()).toHaveText('title');
});
