import { test, expect, type Locator, type Page } from '@playwright/test';

// The native app's machine folders go through Tauri commands. This fixture stands in
// for them with an in-memory filesystem in isolated test storage (localStorage).
const button = (scope: Page | ReturnType<Page['getByRole']>, name: string) =>
  scope.locator(`[data-action=${JSON.stringify(name)}] button, [data-action=${JSON.stringify('child: ' + name)}] button`);

async function pressShortcut(page: Page, control: Locator) {
  const route = control.locator('.pending_route');
  await expect(route).not.toHaveText('');
  for (const key of (await route.innerText()).trim()) await page.keyboard.press(key);
}

test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  test.info().annotations.push({ type: 'errors', description: '' });
  (page as Page & { errors?: string[] }).errors = errors;
  await page.addInitScript(() => {
    // Tests can start as the PWA, then reload as the native app.
    if (localStorage.getItem('as-pwa')) return;
    type Item = { kind: 'file' | 'directory'; content?: string };
    const seed: Record<string, Item> = {
      '/home/test': { kind: 'directory' },
      '/home/test/notes': { kind: 'directory' },
      '/home/test/notes/idea.md': { kind: 'file', content: '# idea\nnative notes' },
      '/home/test/notes/deep': { kind: 'directory' },
      '/home/test/notes/deep/plan idea.txt': { kind: 'file', content: 'plan' },
      '/home/test/photo.bin': { kind: 'file', content: '\u0000binary' },
      '/home/test/.hidden': { kind: 'directory' },
      '/home/test/outside.txt': { kind: 'file', content: 'not granted' },
      // Files dragged in from the system file manager; never granted.
      '/dropped': { kind: 'directory' },
      '/dropped/idea.md': { kind: 'file', content: 'dropped idea' },
      '/dropped/song.bin': { kind: 'file', content: '\u0000binary' },
      '/dropped/trip': { kind: 'directory' },
      '/dropped/trip/day [1].txt': { kind: 'file', content: 'beach' },
      '/dropped/trip/.DS_Store': { kind: 'file', content: 'hidden' },
      // Distinct names that become the same valid Notework name.
      '/dropped/clash': { kind: 'directory' },
      '/dropped/clash/a(1).txt': { kind: 'file', content: 'round' },
      '/dropped/clash/a[1].txt': { kind: 'file', content: 'square' }
    };
    const load = (): Record<string, Item> => JSON.parse(localStorage.getItem('native-fs') ?? 'null') ?? seed;
    const save = (fs: Record<string, Item>) => localStorage.setItem('native-fs', JSON.stringify(fs));
    const grants = (): string[] => JSON.parse(localStorage.getItem('native-grants') ?? '[]');
    const name = (path: string) => path.split('/').at(-1)!;
    const parent = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';
    const documents = '/app data/documents';
    // Paths from `notework [path]`: waiting in the queue, offered this run, and granted for this session only.
    const cli = { queue: [] as { path: string; alias: string; kind: string; error: string | null }[], offered: [] as string[], session: [] as string[] };
    (window as unknown as { nativeCli: typeof cli }).nativeCli = cli;
    const covered = (path: string) => path === documents || path.startsWith(documents + '/') || [...grants(), ...cli.session].some((root) => path === root || path.startsWith(root + '/'));
    const fail = (kind: string, message: string) => { throw `${kind}: ${message}`; };
    const need = (path: string) => { if (!covered(path)) fail('NotAllowedError', 'not granted'); };
    const entry = (fs: Record<string, Item>, path: string) => ({
      name: name(path), path, kind: fs[path].kind, text: fs[path].kind === 'file' && !fs[path].content!.includes('\u0000')
    });
    const children = (fs: Record<string, Item>, path: string, hidden = false) => Object.keys(fs)
      .filter((item) => parent(item) === path && item !== path && (hidden || !name(item).startsWith('.')))
      .sort().map((item) => entry(fs, item));
    const calls: string[] = [];
    (window as unknown as { nativeCalls: string[] }).nativeCalls = calls;
    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
      async invoke(command: string, args: Record<string, unknown> | Uint8Array, options?: { headers?: Record<string, string> }) {
        calls.push(command);
        const fs = load();
        const path = args instanceof Uint8Array ? decodeURIComponent(options!.headers!['notework-path']) : args?.path as string;
        switch (command) {
          case 'fs_places': return [{ name: 'home', path: '/home/test' }];
          case 'fs_documents': fs[documents] = { kind: 'directory' }; save(fs); return documents;
          case 'fs_browse': return children(fs, path);
          case 'fs_parent': return path === '/' ? null : parent(path);
          case 'fs_search': {
            const query = (args as { query: string }).query.toLowerCase();
            return Object.keys(fs).filter((item) => item.startsWith(path + '/') && !item.includes('/.') && name(item).toLowerCase().includes(query)).sort().map((item) => entry(fs, item));
          }
          case 'fs_grant': if (cli.session.some((root) => path === root || path.startsWith(root + '/'))) return null; localStorage.setItem('native-grants', JSON.stringify([...grants(), path])); return null;
          case 'fs_granted': return covered(path);
          case 'fs_list': need(path); return children(fs, path, true);
          case 'fs_stat': need(path); if (!fs[path]) fail('NotFoundError', 'missing'); return { kind: fs[path].kind, size: 1, modified: 1 };
          case 'fs_read': need(path); if (!fs[path]) fail('NotFoundError', 'missing'); return new TextEncoder().encode(fs[path].content).buffer;
          case 'fs_write': need(path); fs[path] = { kind: 'file', content: new TextDecoder().decode(args as Uint8Array) }; save(fs); return null;
          case 'fs_create': need(path); fs[path] = { kind: 'file', content: '' }; save(fs); return null;
          case 'fs_mkdir': need(path); fs[path] = { kind: 'directory' }; save(fs); return null;
          case 'update_status': return { installed: localStorage.getItem('update-installed') };
          case 'update_restart': return null;
          case 'cli_take': return cli.queue.splice(0);
          case 'cli_allow': {
            if (!cli.offered.includes(path)) fail('NotAllowedError', 'not offered');
            if ((args as { keep: boolean }).keep) localStorage.setItem('native-grants', JSON.stringify([...grants(), path]));
            else cli.session.push(path);
            return null;
          }
          case 'cli_release': cli.session.splice(cli.session.indexOf(path), 1); return null;
          case 'drop_list': if (!path.startsWith('/dropped/')) fail('NotAllowedError', 'not dropped'); return children(fs, path);
          case 'drop_read': if (!path.startsWith('/dropped/')) fail('NotAllowedError', 'not dropped'); return new TextEncoder().encode(fs[path].content).buffer;
          case 'fs_remove': need(path); for (const item of Object.keys(fs)) if (item === path || item.startsWith(path + '/')) delete fs[item]; save(fs); return null;
        }
        fail('NotSupportedError', command);
      }
    };
  });
});

test.afterEach(async ({ page }) => {
  expect((page as Page & { errors?: string[] }).errors).toEqual([]);
});

test('native app chooses machine folders in Notework’s own folder browser, with search', async ({ page }) => {
  await page.goto('/');
  await button(page, 'app settings').click();
  await button(page, 'link resource').click(); await button(page, 'local filesystem').click();
  const browser = page.getByRole('dialog', { name: 'link from local filesystem' });
  await expect(browser.getByRole('button', { name: 'browse location…' })).toHaveCount(0);

  // Keyboard navigation works in the browser like everywhere else in Notework.
  await pressShortcut(page, button(browser, 'home/'));
  const contents = browser.getByRole('navigation', { name: 'folder contents' });
  await expect(button(contents, 'notes/')).toBeVisible();
  await expect(button(contents, 'outside.txt')).toBeVisible();
  // Binary and hidden entries stay out of the browser, like the browser picker.
  await expect(button(contents, 'photo.bin')).toHaveCount(0);
  await expect(button(contents, '.hidden/')).toHaveCount(0);

  await browser.getByRole('searchbox').fill('idea');
  const results = browser.getByRole('navigation', { name: 'search results' });
  await expect(button(results, 'idea.md')).toBeVisible();
  await expect(button(results, 'plan idea.txt')).toContainText('notes/deep/plan idea.txt');
  await button(results, 'notes/').count().then((count) => expect(count).toBe(0));
  await browser.getByRole('searchbox').fill('');

  await button(contents, 'notes/').click();
  await expect(browser.getByRole('heading', { name: 'notes/' })).toBeVisible();
  await button(browser, '..').click();
  await expect(browser.getByRole('heading', { name: 'home/' })).toBeVisible();
  await contents.locator('.file-navigation-row', { has: page.locator('[data-action="notes/"]') }).locator('[data-action="select"] button').click();
  await expect(browser.getByText('selected to observe')).toBeVisible();
  // Nothing is readable until the person confirms the selection.
  expect(await page.evaluate(() => localStorage.getItem('native-grants'))).toBeNull();
  await browser.getByRole('button', { name: 'observe selection (1)' }).click();
  await expect(browser).not.toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('native-grants')!))).toEqual(['/home/test/notes']);

  await button(page, 'notes/').click();
  await expect(page.getByRole('heading', { name: 'notes/' })).toBeVisible();
  await expect(page.locator('.path').first()).toContainText('computer');
  await button(page, 'idea.md').click();
  await expect(page.getByText('native notes')).toBeVisible();

  // Handles survive a reload as paths and stay readable through the saved grant.
  await page.reload();
  await button(page, 'notes/').click();
  await expect(button(page, 'idea.md')).toBeVisible();
  await expect(button(page, 'deep/')).toBeVisible();
});

test('native app offers a restart once a newer build is installed', async ({ page }) => {
  await page.goto('/');
  await expect(button(page, 'app settings')).toBeVisible();
  await expect(page.getByText('a newer Notework build is installed')).toHaveCount(0);

  // The app installs the update in the background, then tells the page.
  await page.evaluate(() => {
    localStorage.setItem('update-installed', 'abc123');
    document.dispatchEvent(new CustomEvent('notework-native-update'));
  });
  await expect(page.getByText('a newer Notework build is installed. restart to use it.')).toBeVisible();
  await button(page, 'restart').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { nativeCalls: string[] }).nativeCalls.includes('update_restart'))).toBe(true);

  // A page loaded after the install shows the notice right away.
  await page.reload();
  await expect(page.getByText('a newer Notework build is installed. restart to use it.')).toBeVisible();
});

test('the held-modifier hints list the new-window shortcut in the native app', async ({ page }) => {
  await page.goto('/');
  const hints = page.getByLabel('Command and Control shortcuts');
  await expect(async () => {
    await page.keyboard.up('Meta');
    await page.keyboard.down('Meta');
    await expect(hints).toContainText('Shift+T · new window', { timeout: 500 });
  }).toPass();
  await page.keyboard.up('Meta');
});

test('native folders create and save machine files through the app', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('native-grants', JSON.stringify(['/home/test/notes'])));
  await button(page, 'app settings').click();
  await button(page, 'link resource').click(); await button(page, 'local filesystem').click();
  const browser = page.getByRole('dialog', { name: 'link from local filesystem' });
  await button(browser, 'home/').click();
  await button(browser, 'notes/').click();
  await browser.locator('.file-navigation-row', { hasText: 'this folder: notes/' }).locator('[data-action="select"] button').click();
  await browser.getByRole('button', { name: 'observe selection (1)' }).click();
  await button(page, 'notes/').click();
  await button(page, 'create new file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('fresh.txt');
  await button(page, 'create text file').click();
  const file = () => page.evaluate(() => JSON.parse(localStorage.getItem('native-fs') ?? '{}')['/home/test/notes/fresh.txt']);
  await expect.poll(file).toEqual({ kind: 'file', content: '' });
  await button(page, 'open').click();
  // The editor opens asynchronously; type once it is there.
  await page.getByRole('textbox', { name: 'edit fresh.txt', exact: true }).click();
  await page.keyboard.type('saved on this computer');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(async () => (await file())?.content).toContain('saved on this computer');
});

const nativeFs = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('native-fs') ?? '{}') as Record<string, { kind: string; content?: string }>);

test('new items at home go to native storage, the app’s own folder on disk', async ({ page }) => {
  await page.goto('/');
  await expect(button(page, 'app settings')).toBeEnabled();
  await button(page, 'app settings').click();
  // Native storage replaces the browser storage controls.
  await expect(button(page, 'keep browser storage')).toHaveCount(0);
  // Creation lives in the home navigation, not in app settings.
  await button(page, 'close app settings').click();
  await button(page, 'create new file/folder').click();
  await expect(page.getByText('new assets are saved inside this folder in native storage.')).toBeVisible();
  await page.getByLabel('name', { exact: true }).fill('home note.txt');
  await button(page, 'create text file').click();
  await expect.poll(async () => Object.keys(await nativeFs(page)).filter((path) => path.endsWith('/home note.txt')))
    .toEqual([expect.stringMatching(/^\/app data\/documents\/[0-9a-f-]{36}\/home note\.txt$/)]);
  await expect(page.locator('.path').first()).toContainText('native storage');
  await button(page, 'open').click();
  const editor = page.getByRole('textbox', { name: 'edit home note.txt', exact: true });
  await editor.click();
  await page.keyboard.insertText('kept on disk');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  const saved = async () => Object.entries(await nativeFs(page)).find(([path]) => path.endsWith('/home note.txt'))?.[1].content;
  await expect.poll(saved).toBe('kept on disk');
  // Nothing went to browser storage.
  expect(await page.evaluate(async () => {
    const names: string[] = [];
    try {
      const documents = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('notework')).getDirectoryHandle('documents');
      for await (const name of (documents as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
    } catch { /* No browser documents folder at all. */ }
    return names;
  })).toEqual([]);

  // The location is saved, not the path, and restores after a reload.
  await page.reload();
  await button(page, 'home note.txt').click();
  await button(page, 'open').click();
  await expect(editor).toHaveText('kept on disk');
});

test('the native app moves notes from browser storage into native storage', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('as-pwa', '1'));
  await page.reload();
  await expect(button(page, 'app settings')).toBeEnabled();
  await button(page, 'create new file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('old notes');
  await button(page, 'create folder').click();
  await expect(page.getByRole('heading', { name: 'old notes/' })).toBeVisible();
  await button(page, 'create new file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('kept.txt');
  await button(page, 'create text file').click();
  await button(page, 'open').click();
  const editor = page.getByRole('textbox', { name: 'edit kept.txt', exact: true });
  await editor.click();
  await page.keyboard.insertText('written in the browser');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();

  // The same origin now runs as the native app.
  await page.evaluate(() => localStorage.removeItem('as-pwa'));
  await page.goto('/');
  await button(page, 'old notes/').click();
  await button(page, 'kept.txt').click();
  await button(page, 'open').click();
  await expect(editor).toHaveText('written in the browser');
  const files = await nativeFs(page);
  expect(Object.entries(files).filter(([path]) => path.startsWith('/app data/documents/')).map(([path, item]) => [path.replace(/[0-9a-f-]{36}/, 'id'), item]))
    .toEqual(expect.arrayContaining([['/app data/documents/id/old notes/kept.txt', { kind: 'file', content: 'written in the browser' }]]));
  // The browser copy is removed once the native copy is saved.
  expect(await page.evaluate(async () => {
    const names: string[] = [];
    const documents = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('notework')).getDirectoryHandle('documents');
    for await (const name of (documents as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
    return names;
  })).toEqual([]);
});

/** Drag items from the system file manager over a point and drop them, as the Rust shell reports it. */
async function dropFiles(page: Page, at: Locator | null, names: string[]) {
  const box = at ? (await at.boundingBox())! : { x: 600, y: 700, width: 10, height: 10 };
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const send = (detail: unknown) => page.evaluate((detail) => document.dispatchEvent(new CustomEvent('notework-native-drop', { detail })), detail);
  await send({ type: 'over', ...point });
  await expect(page.locator('.drop-hint')).toBeVisible();
  const kinds: Record<string, [string, boolean]> = { 'idea.md': ['file', true], 'song.bin': ['file', false], trip: ['directory', false], clash: ['directory', false] };
  const items = names.map((name) => ({ name, path: `/dropped/${name}`, kind: kinds[name][0], text: kinds[name][1] }));
  await send({ type: 'drop', ...point, items });
  await expect(page.locator('.drop-hint')).toHaveCount(0);
}

test('files dropped from the computer onto a folder are copied into it, asking to edit first', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('native-grants', JSON.stringify(['/home/test/notes'])));
  await button(page, 'app settings').click();
  await button(page, 'link resource').click(); await button(page, 'local filesystem').click();
  const browser = page.getByRole('dialog', { name: 'link from local filesystem' });
  await button(browser, 'home/').click();
  await button(browser, 'notes/').click();
  await browser.locator('.file-navigation-row', { hasText: 'this folder: notes/' }).locator('[data-action="select"] button').click();
  await browser.getByRole('button', { name: 'observe selection (1)' }).click();
  await expect(browser).not.toBeVisible();
  await button(page, 'notes/').click();
  await expect(button(page, 'deep/')).toBeVisible();
  // The app lost write access to the folder since it was connected.
  await page.evaluate(() => localStorage.setItem('native-grants', '[]'));

  // Dropping onto the deep/ row targets that folder, not the one on screen.
  await dropFiles(page, page.locator('[data-action="child: deep/"]'), ['idea.md', 'song.bin', 'trip']);
  const ask = page.getByRole('dialog', { name: 'allow Notework to edit notes/?' });
  await expect(ask).toHaveCount(0);
  const askDeep = page.getByRole('dialog', { name: 'allow Notework to edit deep/?' });
  await expect(askDeep).toBeVisible();
  // Nothing is written before the person allows it.
  expect((await nativeFs(page))['/home/test/notes/deep/idea.md']).toBeUndefined();
  await askDeep.getByRole('button', { name: 'allow and copy' }).click();
  await expect(page.getByText('copied 2 items into deep/. skipped one file Notework cannot open.')).toBeVisible();
  const files = await nativeFs(page);
  expect(files['/home/test/notes/deep/idea.md']).toEqual({ kind: 'file', content: 'dropped idea' });
  expect(files['/home/test/notes/deep/trip/day (1).txt']).toEqual({ kind: 'file', content: 'beach' });
  expect(files['/home/test/notes/deep/trip/.DS_Store']).toBeUndefined();
  expect(files['/home/test/notes/deep/song.bin']).toBeUndefined();

  // Dropping on empty space copies into the folder on screen; taken names get a number.
  await dropFiles(page, null, ['idea.md']);
  // Only deep/ was allowed, so notes/ asks too.
  await ask.getByRole('button', { name: 'allow and copy' }).click();
  await expect(page.getByText('copied “idea 2.md” into notes/. one item was renamed because the name was already taken.')).toBeVisible();
  expect((await nativeFs(page))['/home/test/notes/idea.md']).toEqual({ kind: 'file', content: '# idea\nnative notes' });
  expect((await nativeFs(page))['/home/test/notes/idea 2.md']).toEqual({ kind: 'file', content: 'dropped idea' });
  await expect(button(page, 'idea 2.md')).toBeVisible();
});

test('files dropped at home are copied into native storage', async ({ page }) => {
  await page.goto('/');
  await expect(button(page, 'app settings')).toBeEnabled();
  await dropFiles(page, null, ['idea.md']);
  await expect(page.getByText('copied “idea.md” into home.')).toBeVisible();
  await expect(button(page, 'idea.md')).toBeVisible();
  expect(Object.entries(await nativeFs(page)).filter(([path]) => path.endsWith('/idea.md') && path.startsWith('/app data/')).map(([, item]) => item))
    .toEqual([{ kind: 'file', content: 'dropped idea' }]);
  await dropFiles(page, null, ['idea.md']);
  await expect(page.getByText('copied “idea 2.md” into home.')).toBeVisible();
  // Copies at home stay after a reload.
  await page.reload();
  await expect(button(page, 'idea 2.md')).toBeVisible();
});

test('files inside a dropped folder never overwrite each other when their names are cleaned', async ({ page }) => {
  await page.goto('/');
  await expect(button(page, 'app settings')).toBeEnabled();
  await dropFiles(page, null, ['clash']);
  await expect(page.getByText('copied “clash” into home.')).toBeVisible();
  const copies = Object.entries(await nativeFs(page)).filter(([path, item]) => path.startsWith('/app data/') && path.includes('/clash/') && item.kind === 'file');
  expect(copies.map(([path, item]) => [path.split('/').at(-1), item.content])).toEqual([['a(1).txt', 'round'], ['a(1) 2.txt', 'square']]);
});

/** What the app does for `notework [path]`: queue the path and tell the page. */
const openFromCommandLine = (page: Page, path: string, kind: 'file' | 'directory' = 'file') => page.evaluate(({ path, kind }) => {
  const cli = (window as unknown as { nativeCli: { queue: unknown[]; offered: string[] } }).nativeCli;
  cli.queue.push({ path, alias: path, kind, error: null });
  cli.offered.push(path);
  document.dispatchEvent(new CustomEvent('notework-native-open'));
}, { path, kind });
const nativeCli = (page: Page) => page.evaluate(() => (window as unknown as { nativeCli: { session: string[] } }).nativeCli.session.slice());
const textTools = (page: Page) => page.getByRole('group', { name: 'editor toolbar' });

test('notework [path] edits a file without adding it, and access ends on exit', async ({ page }) => {
  await page.goto('/');
  await expect(button(page, 'app settings')).toBeVisible();
  await openFromCommandLine(page, '/home/test/outside.txt');
  const prompt = page.getByRole('dialog', { name: 'add “outside.txt” to home?' });
  await expect(prompt).toBeVisible();
  // Nothing is readable before the person answers.
  expect(await nativeCli(page)).toEqual([]);
  await prompt.getByRole('button', { name: 'edit only' }).click();
  const editor = page.getByRole('textbox', { name: 'edit outside.txt', exact: true });
  await expect(editor).toContainText('not granted');
  expect(await nativeCli(page)).toEqual(['/home/test/outside.txt']);
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(' but edited');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(async () => (await nativeFs(page))['/home/test/outside.txt']?.content).toBe('not granted but edited');

  // Leaving the editor ends access: the file is not in home, and the grant is gone.
  await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  await expect.poll(() => nativeCli(page)).toEqual([]);
  await expect(button(page, 'outside.txt')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('native-grants'))).toBeNull();
  await page.reload();
  await expect(button(page, 'app settings')).toBeVisible();
  await expect(button(page, 'outside.txt')).toHaveCount(0);
});

test('notework [path] can add the file to home, and opens added files without asking', async ({ page }) => {
  await page.goto('/');
  await expect(button(page, 'app settings')).toBeVisible();
  await openFromCommandLine(page, '/home/test/notes/idea.md');
  const prompt = page.getByRole('dialog', { name: 'add “idea.md” to home?' });
  await prompt.getByRole('button', { name: 'add to home' }).click();
  await expect(page.getByRole('textbox', { name: 'edit idea.md', exact: true })).toContainText('native notes');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('native-grants')!))).toEqual(['/home/test/notes/idea.md']);
  await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();

  // Still in home after a reload; opening it again skips the question.
  await page.reload();
  await expect(button(page, 'idea.md')).toBeVisible();
  await openFromCommandLine(page, '/home/test/notes/idea.md');
  await expect(page.getByRole('textbox', { name: 'edit idea.md', exact: true })).toContainText('native notes');
  await expect(page.getByRole('dialog', { name: 'add “idea.md” to home?' })).toHaveCount(0);
});
