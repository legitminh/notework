import { test, expect, type Page } from '@playwright/test';

// Notework text files end in .ntw, and a page folder's main document is .main.ntw. Files
// written before that keep working, and app settings converts them with a preview.
const action = (page: Page, name: string) => page.locator(`[data-action=${JSON.stringify(name)}] button, [data-action=${JSON.stringify('child: ' + name)}] button`);

async function bucketFiles(page: Page, folder: string) {
  return page.evaluate(async (folder) => {
    const documents = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('notework')).getDirectoryHandle('documents');
    const files: Record<string, string> = {};
    async function walk(directory: FileSystemDirectoryHandle, prefix: string) {
      for await (const entry of directory.values()) {
        if (entry.kind === 'directory') await walk(entry as FileSystemDirectoryHandle, `${prefix}${entry.name}/`);
        else files[prefix + entry.name] = await (await (entry as FileSystemFileHandle).getFile()).text();
      }
    }
    for await (const bucket of documents.values()) {
      if (bucket.kind !== 'directory') continue;
      const found = await (bucket as FileSystemDirectoryHandle).getDirectoryHandle(folder).catch(() => undefined);
      if (found) await walk(found, '');
    }
    return files;
  }, folder);
}

test('new text files end in .ntw unless their name has a type, and page folders get .main.ntw', async ({ page }) => {
  await page.goto('/');
  await expect(action(page, 'app settings')).toBeEnabled({ timeout: 30_000 });
  for (const [name, expected] of [['ideas', 'ideas.ntw'], ['cs2112.01.intro', 'cs2112.01.intro.ntw'], ['notes.md', 'notes.md'], ['script.py', 'script.py']]) {
    await action(page, 'create new file/folder').click();
    await page.getByLabel('name', { exact: true }).fill(name);
    await action(page, 'create text file').click();
    await page.locator('[data-action="open"] button').first().click();
    await expect(page.getByRole('textbox', { name: `edit ${expected}`, exact: true })).toBeVisible();
    await page.getByRole('group', { name: 'editor toolbar' }).getByRole('button', { name: 'exit', exact: true }).click();
    await action(page, 'home').click();
  }
  await action(page, 'create new file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('course');
  await expect(page.locator('.creation-option').filter({ has: action(page, 'create page folder') })
    .getByLabel('path for page text file', { exact: true })).toHaveText('home/course/.main.ntw');
  await action(page, 'create page folder').click();
  await expect(action(page, '.main.ntw')).toBeVisible();
});

test('app settings converts older files to .ntw after showing every rename, and their links keep working', async ({ page }) => {
  await page.goto('/');
  await expect(action(page, 'app settings')).toBeEnabled({ timeout: 30_000 });
  await action(page, 'create new file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('vault');
  await action(page, 'create folder').click();
  await expect(page.getByRole('heading', { name: 'vault/' })).toBeVisible();
  // Files as Notework wrote them before .ntw: no extension, and a page folder's `folder.main`.
  await page.evaluate(async () => {
    const documents = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('notework')).getDirectoryHandle('documents');
    for await (const bucket of documents.values()) {
      if (bucket.kind !== 'directory') continue;
      const vault = await (bucket as FileSystemDirectoryHandle).getDirectoryHandle('vault').catch(() => undefined);
      if (!vault) continue;
      const write = async (folder: FileSystemDirectoryHandle, name: string, text: string) => {
        const writer = await (await folder.getFileHandle(name, { create: true })).createWritable(); await writer.write(text); await writer.close();
      };
      const course = await vault.getDirectoryHandle('course', { create: true });
      await write(course, 'course.main', '\\pretty\ncourse\n  see [[cs.01.intro]]\n\\page[cs.01.intro]\n');
      await write(course, 'cs.01.intro', 'the first lecture\n');
      await write(course, 'cs.main', 'not this folder’s main document\n');
      await write(vault, 'readme', 'start at [[course/course.main]]\n');
      await write(vault, 'notes.md', '# markdown keeps its name\n');
      await write(vault, 'run.py', 'print("python keeps its name")\n');
    }
  });
  await expect(action(page, 'readme')).toBeVisible({ timeout: 15_000 });
  await action(page, 'home').click();
  await action(page, 'app settings').click();
  await action(page, 'link resource').click();
  await action(page, 'find files to convert to .ntw').click();
  const list = page.getByRole('list', { name: 'files to convert' });
  await expect(list).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveText([
    'vault/course/course.main → .main.ntw',
    'vault/course/cs.01.intro → cs.01.intro.ntw',
    'vault/course/cs.main → cs.main.ntw',
    'vault/readme → readme.ntw'
  ]);
  // Nothing has changed before the person confirms.
  expect(Object.keys(await bucketFiles(page, 'vault')).sort()).toEqual(['course/course.main', 'course/cs.01.intro', 'course/cs.main', 'notes.md', 'readme', 'run.py']);
  await action(page, 'convert 4 files to .ntw').click();
  await expect(action(page, 'find files to convert to .ntw')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('renamed 4 of 4 files.')).toBeVisible();
  const files = await bucketFiles(page, 'vault');
  expect(Object.keys(files).sort()).toEqual(['course/.main.ntw', 'course/cs.01.intro.ntw', 'course/cs.main.ntw', 'notes.md', 'readme.ntw', 'run.py']);

  // The page folder opens on its .main.ntw, and its link and embed still reach the renamed lecture.
  await action(page, 'close app settings').click();
  await action(page, 'vault/').click();
  await action(page, 'course/').click();
  await action(page, '.main.ntw').click();
  await expect(page.getByRole('region', { name: 'referenced file cs.01.intro', exact: true })).toContainText('the first lecture');
  // A second search finds nothing left to convert.
  await action(page, 'home').click();
  await action(page, 'app settings').click();
  await action(page, 'link resource').click();
  await action(page, 'find files to convert to .ntw').click();
  await expect(page.getByText('every Notework text file already ends in .ntw.')).toBeVisible();
});
