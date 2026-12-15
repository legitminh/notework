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
    // Every command is documented in a file people can read; agents receive the same list.
    await action(page, '..').click();
    await action(page, 'notework.commands.ntw').click();
    const commands = page.getByRole('document', { name: 'preview of notework.commands.ntw' });
    await expect(commands).toContainText('\\page[file or URL]: embed a read-only file');
    // The preview draws lines as they scroll into view.
    const sizes = commands.locator('.cm-line', { hasText: '\\minbox[n], \\px[n], \\em[n], \\cm[n], \\inch[n]' });
    for (let tries = 0; tries < 20 && !await sizes.count(); tries++) await page.mouse.wheel(0, 400);
    await expect(sizes).toHaveCount(1);
    await expect(commands).toContainText('\\inline[\\visual[…]]');
    const functions = commands.locator('.cm-line', { hasText: '\\func[name param1 param2 …][body]' });
    for (let tries = 0; tries < 20 && !await functions.count(); tries++) await page.mouse.wheel(0, 400);
    await expect(functions).toHaveCount(1);
    const example = commands.locator('.cm-line', { hasText: 'shows as hi, minh read3 , read3' });
    for (let tries = 0; tries < 20 && !await example.count(); tries++) await page.mouse.wheel(0, 400);
    await expect(example).toHaveCount(1);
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

  test('a new app starts the guide, which follows the person or shows them each place', async ({ page }) => {
    await page.goto('/');
    const guide = page.getByRole('complementary', { name: 'guide' });
    await expect(guide).toContainText('1 of 22 · welcome');
    await expect(guide).toContainText('the ? beside each tool');
    await guide.getByRole('button', { name: 'next' }).click();

    // Following it: the next button to press is highlighted, and arriving explains the place.
    await expect(guide).toContainText('open notework.introduction/ at home.');
    await expect(page.locator('[data-action="child: notework.introduction/"]')).toHaveAttribute('data-guide-target', '');
    await action(page, 'notework.introduction/').click();
    await expect(guide).toContainText('every app starts with this folder.');
    await expect(guide.getByRole('button', { name: 'show me' })).toHaveCount(0);

    // Show me goes there instead, then the editing step waits for the editor to exit.
    await guide.getByRole('button', { name: 'next' }).click();
    await guide.getByRole('button', { name: 'next' }).click();
    await guide.getByRole('button', { name: 'show me' }).click();
    await expect(page.getByRole('heading', { name: 'notework.tutorial.navigation.ntw' })).toBeVisible();
    await expect(guide).toContainText('selecting a file shows a read-only preview.');
    await guide.getByRole('button', { name: 'next' }).click();
    await expect(page.locator('.state-display [data-action="open"]')).toHaveAttribute('data-guide-target', '');
    await guide.getByRole('button', { name: 'show me' }).click();
    await expect(guide).toHaveCount(0);
    await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();
    await expect(guide).toContainText('files save on their own while you type');

    // Settings steps open each settings screen.
    for (let index = 0; index < 7; index++) await guide.getByRole('button', { name: 'next' }).click();
    await expect(guide).toContainText('· link resource');
    await guide.getByRole('button', { name: 'show me' }).click();
    await expect(page.getByRole('heading', { name: 'link resource' })).toBeVisible();
    await expect(guide).toContainText('root transitions choose what home shows');

    // The guide resumes after a reload, and ending it leaves start guide at home.
    await page.reload();
    await expect(guide).toContainText('· link resource');
    await guide.getByRole('button', { name: 'end guide' }).click();
    await expect(guide).toHaveCount(0);
    await action(page, 'start guide').click();
    await expect(guide).toContainText('1 of 22 · welcome');
  });
});

test('the ? beside each navigation tool explains what it does', async ({ page }) => {
  await page.goto('/');
  // Existing apps do not start the guide on their own.
  await expect(action(page, 'app settings')).toBeEnabled();
  await expect(page.getByRole('complementary', { name: 'guide' })).toHaveCount(0);
  await page.getByRole('button', { name: 'what app settings does' }).click();
  await expect(page.getByRole('note', { name: 'what app settings does' })).toContainText('settings for the whole app');
  await page.getByRole('button', { name: 'what app settings does' }).click();
  await expect(page.getByRole('note', { name: 'what app settings does' })).toHaveCount(0);

  await action(page, 'create new file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('notes');
  await action(page, 'create folder').click();
  await expect(page.getByRole('heading', { name: 'notes/' })).toBeVisible();
  await page.getByRole('button', { name: 'what configure folder does' }).click();
  await expect(page.getByRole('note', { name: 'what configure folder does' })).toContainText('select several of its items');
  await action(page, 'configure folder').click();
  await page.getByRole('button', { name: 'what delete this folder does' }).click();
  await expect(page.getByRole('note', { name: 'what delete this folder does' })).toContainText('everything inside it');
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
