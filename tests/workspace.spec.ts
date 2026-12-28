import { test, expect, type Locator, type Page } from '@playwright/test';
import { lineStroke, serializeDrawing } from '../src/lib/drawing';
import { drawOnPage, fileStrokes, pagePaints, pagePoint, pageStrokes } from './raster-helpers';
import { BORDER, dragOnto } from './menu-helpers';
import type { WorkspaceData } from '../src/lib/workspace';

declare global {
  interface FileSystemHandle {
    queryPermission(options: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
    requestPermission(options: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
  }
}

// Exact data attributes avoid including Keyflow's dynamically assigned shortcuts in locators.
const button = (page: Page, name: string) => page.locator(`[data-action=${JSON.stringify(name)}] button, [data-action=${JSON.stringify('child: ' + name)}] button, button[data-action=${JSON.stringify(name)}]`);
async function openAllFileSearch(page: Page) {
  await button(page, 'search').click();
  await page.getByRole('dialog', { name: 'search', exact: true })
    .getByRole('button', { name: 'search file in all files', exact: true }).click();
}
const errors = new WeakMap<Page, string[]>();
const toolbar = (page: Page, name: string) =>
  page.getByRole('group', { name: 'editor toolbar' }).getByRole('button', { name: name === 'brush' ? 'draw…' : name, exact: true });
const openEditor = (page: Page) => button(page, 'open').click();
const forceSave = (page: Page) => page.keyboard.press('ControlOrMeta+s');
async function pressShortcut(page: Page, control: Locator) {
  const route = control.locator('.pending_route');
  await expect(route).not.toHaveText('');
  for (const key of (await route.innerText()).trim()) await page.keyboard.press(key);
}

// Existing preview tests leave the new immediate drawing mode before inspecting source/preview.
async function insertDrawing(page: Page) {
  await toolbar(page, 'brush').click();
  await page.getByRole('dialog', { name: 'choose drawing format' }).getByRole('button', { name: 'SVG', exact: true }).click();
  await page.getByRole('group', { name: 'drawing toolbar' }).getByRole('button', { name: 'exit', exact: true }).click();
  // Exit returns to the note with the cursor at the end of the page directive so
  // it can be edited. Move off that line when a test needs the rendered preview.
  await expect(page.getByRole('textbox', { name: /^edit / })).toBeFocused();
  await page.keyboard.press('ArrowDown');
}

async function startCreate(page: Page) {
  await button(page, '+ file/folder').click();
}


test.beforeEach(async ({ page }) => {
  errors.set(page, []);
  page.on('pageerror', (error) => errors.get(page)!.push(error.message));
  await page.addInitScript(() => {
    if (typeof FileSystemHandle === 'undefined') return;
    const original = FileSystemHandle.prototype.queryPermission;
    FileSystemHandle.prototype.queryPermission = async function (options) {
      if (localStorage.getItem('test-permission') === 'prompt') return 'prompt';
      if (options.mode === 'readwrite' && localStorage.getItem('test-write-granted') !== 'yes') return 'prompt';
      return original.call(this, options);
    };
    FileSystemHandle.prototype.requestPermission = async function (options) {
      if (localStorage.getItem('test-deny') === 'yes' || (options.mode === 'readwrite' && localStorage.getItem('test-deny-write') === 'yes')) return 'denied';
      if (options.mode === 'readwrite') localStorage.setItem('test-write-granted', 'yes');
      localStorage.removeItem('test-permission');
      return 'granted';
    };
    let fixtures: Promise<FileSystemDirectoryHandle> | undefined;
    const setup = () => fixtures ??= (async () => {
      const root = await navigator.storage.getDirectory();
      const documents = await root.getDirectoryHandle('Documents', { create: true });
      const adobe = await documents.getDirectoryHandle('Adobe', { create: true });
      const notes = await adobe.getFileHandle('notes.txt', { create: true });
      const write = async (handle: FileSystemFileHandle, content: string) => {
        const stream = await handle.createWritable(); await stream.write(content); await stream.close();
      };
      await write(notes, 'A nested note about semantic roles.');
      await write(await documents.getFileHandle('semantic proto-role inferences.pdf', { create: true }), '%PDF-1.4\n%%EOF');
      await write(await documents.getFileHandle('readme.txt', { create: true }), 'Welcome to Notework.\nYour files stay local.');
      await write(await root.getFileHandle('text.bin', { create: true }), 'Text with a binary-looking extension.');
      const git = await root.getDirectoryHandle('.git', { create: true });
      await write(await git.getFileHandle('HEAD', { create: true }), 'ref: refs/heads/main');
      const binary = await root.getFileHandle('binary.txt', { create: true });
      const binaryStream = await binary.createWritable(); await binaryStream.write(new Uint8Array([0, 1, 2, 255])); await binaryStream.close();
      const utf16 = await root.getFileHandle('utf16.txt', { create: true });
      const utf16Stream = await utf16.createWritable();
      const utf16Data = new Uint8Array([255, 254, 72, 0, 105, 0, 13, 0, 10, 0]);
      await utf16Stream.write(utf16Data); await utf16Stream.close();
      await write(await root.getFileHandle('outside.txt', { create: true }), 'Outside the Documents folder.');
      await write(await root.getFileHandle('unsafe.html', { create: true }), '<script>window.previewExecuted = true</script>');
      await write(await root.getFileHandle('image.svg', { create: true }), '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" /></svg>');
      const image = await root.getFileHandle('image.png', { create: true });
      const imageStream = await image.createWritable();
      const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jEioAAAAASUVORK5CYII='), (character) => character.charCodeAt(0));
      await imageStream.write(png); await imageStream.close();
      return root;
    })();
    window.showDirectoryPicker = async () => {
      if (localStorage.getItem('test-cancel') === 'yes') throw new DOMException('Cancelled', 'AbortError');
      if (localStorage.getItem('test-picker-denied') === 'yes') throw new DOMException('Denied', 'NotAllowedError');
      const root = await setup();
      return root;
    };

  });
  await page.goto('/');
  await expect(button(page, 'app settings')).toBeEnabled();
});

test.afterEach(async ({ page }) => {
  expect(errors.get(page)).toEqual([]);
});

async function connectDocuments(page: Page) {
  await button(page, 'app settings').click();
  await chooseItems(page, ['Documents/']);
  await expect(button(page, 'Documents/')).toBeVisible();
  await expect(page.locator('#settings-heading')).toHaveCount(0);
}

async function chooseItems(page: Page, names: string[]) {
  await button(page, 'link resource').click(); await button(page, 'local filesystem').click();
  const picker = page.getByRole('dialog', { name: 'link from local filesystem' });
  await picker.getByRole('button', { name: 'browse location…', exact: true }).click();
  for (const name of names) {
    const folder = name.endsWith('/');
    const label = folder ? name.slice(0, -1) : name;
    await picker.getByRole('checkbox', { name: `select ${label} ${folder ? 'folder' : 'file'}`, exact: true }).check();
  }
  await picker.getByRole('button', { name: /^observe selection/ }).click();
  await expect(picker).not.toBeVisible();
}

async function chooseFile(page: Page) {
  const name = await page.evaluate(() => localStorage.getItem('test-file') || 'outside.txt');
  await chooseItems(page, [name]);
}

async function seedLegacyGraph(page: Page, options: { hideAdobe?: boolean; cycle?: boolean; linkOnly?: boolean; hideLinkedParent?: boolean; removedFolder?: boolean }) {
  // Unmount the app before changing its persisted graph; its focus/poll saves
  // otherwise race the fixture transaction and can overwrite the seeded data.
  await page.evaluate(async () => {
    for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
  });
  await page.goto('about:blank');
  await page.goto('/manifest.webmanifest');
  await page.evaluate(async (options) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('notework', 1);
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    const data = await new Promise<WorkspaceData>((resolve, reject) => {
      const request = db.transaction('workspace').objectStore('workspace').get('current');
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    const documents = data.sources.find((source) => source.handle.name === 'Documents')!;
    const folder = JSON.stringify([documents.id]);
    if (options.removedFolder) data.rootIds = data.rootIds.filter((id) => id !== folder);
    if (options.hideAdobe) data.hidden[folder] = [JSON.stringify([documents.id, 'Adobe'])];
    if (options.cycle) {
      const outside = data.sources.find((source) => source.handle.name === 'outside.txt')!;
      const file = JSON.stringify([outside.id]);
      data.links[folder] = [file]; data.links[file] = [folder];
    }
    if (options.linkOnly) {
      const outside = data.sources.find((source) => source.handle.name === 'outside.txt')!;
      const file = JSON.stringify([outside.id]);
      const readme = JSON.stringify([documents.id, 'readme.txt']);
      data.rootIds = data.rootIds.filter((id) => id !== file);
      data.links[readme] = [file];
      if (options.hideLinkedParent) data.hidden[folder] = [readme];
    }
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('workspace', 'readwrite');
      transaction.objectStore('workspace').put(data, 'current');
      transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error);
    });
    db.close();
  }, options);
  await page.goto('/');
  await expect(button(page, 'app settings')).toBeEnabled();
}

test('empty home, exact navigation order, native scrolling, and keyboard activation', async ({ page }) => {
  expect(await page.locator('nav [data-action]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-action')))).toEqual(['search', 'window management', 'open assistant', 'app settings', '+ file/folder']);
  await expect(page.getByRole('toolbar', { name: 'files tools' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'current state' }).getByRole('heading', { name: 'home' })).toBeVisible();
  await expect(button(page, '+ file/folder')).toBeEnabled();
  await expect(page.locator('.viewport')).toHaveCSS('overflow-y', 'auto');
  const shortcut = await button(page, 'app settings').locator('.pending_route').textContent();
  await page.keyboard.press(shortcut!.trim());
  await expect(page.getByRole('heading', { name: 'app settings' })).toBeVisible();
  await expect(button(page, '+ file/folder')).toHaveCount(0);
  await page.evaluate(() => localStorage.setItem('notework:keyflow:lockstep_scrolling', 'true'));
  await page.reload();
  await expect(button(page, 'app settings')).toBeEnabled();
  await expect(page.locator('.viewport')).toHaveCSS('overflow-y', 'auto');
  expect(await page.evaluate(() => localStorage.getItem('notework:keyflow:lockstep_scrolling'))).toBe('false');
});

test('key labels show on computers and can be hidden from app settings', async ({ page }) => {
  const settings = button(page, 'app settings');
  await expect(settings.locator('.pending_route')).not.toHaveText('');
  await settings.click(); await button(page, 'keyboard').click();
  await button(page, 'key labels: shown').click();
  await expect(button(page, 'key labels: hidden')).toBeVisible();
  await expect(page.locator('.pending_route')).toHaveCount(0);
  // Key colors remain as an indicator without the labels.
  await expect(button(page, 'key labels: hidden').locator('.colored')).toHaveCount(1);
  expect(await page.evaluate(() => localStorage.getItem('notework:keyflow:keypath_visible'))).toBe('false');
  await page.reload();
  await expect(button(page, 'app settings')).toBeEnabled();
  await expect(page.locator('.pending_route')).toHaveCount(0);
});

test('folder direct children, file display, parent navigation, and browser back', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'Documents/').click();
  await expect(button(page, 'Adobe/')).toBeVisible();
  expect(await page.locator('nav [data-action]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-action')))).toEqual(['search', 'window management', 'configure folder', '+ file/folder', 'home', '..', 'child: Adobe/', 'notes.txt in Adobe/', 'open', 'child: readme.txt', 'open', 'child: semantic proto-role inferences.pdf']);
  await expect(button(page, 'home').locator('svg')).toHaveCount(1);
  await expect(button(page, 'home')).toHaveAccessibleName(/home$/);
  await button(page, 'home').click();
  await expect(page.getByRole('heading', { name: 'home', exact: true })).toBeVisible();
  await button(page, 'Documents/').click();
  await button(page, 'Adobe/').click();
  await expect(button(page, 'notes.txt')).toBeVisible();
  await button(page, 'notes.txt').click();
  await expect(button(page, 'open')).toBeVisible();
  await expect(page.locator('.file-preview .cm-content')).toHaveAttribute('contenteditable', 'false');
  await openEditor(page);
  await expect(page.locator('.cm-content')).toHaveText('A nested note about semantic roles.');
  await toolbar(page, 'exit').click();
  await button(page, '..').click();
  await expect(page.getByRole('heading', { name: 'Adobe/' })).toBeVisible();
  await page.goBack();
  // The folder view also has open buttons, so wait for the file itself before going forward.
  await expect(page.getByRole('heading', { name: 'notes.txt' })).toBeVisible();
  await expect(button(page, 'open')).toBeVisible();
  await expect(page.locator('.file-preview .cm-content')).toHaveAttribute('contenteditable', 'false');
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Adobe/' })).toBeVisible();
});

test('quick browser back then forward ends on the page history points to', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'Documents/').click();
  await button(page, 'Adobe/').click();
  await button(page, 'notes.txt').click();
  await expect(page.getByRole('heading', { name: 'notes.txt' })).toBeVisible();
  await button(page, '..').click();
  await expect(page.getByRole('heading', { name: 'Adobe/' })).toBeVisible();
  // Forward arrives while the back navigation is still loading; the app must follow history.
  for (let i = 0; i < 3; i++) {
    await page.goBack();
    await page.goForward();
    await expect(page.getByRole('heading', { name: 'Adobe/' })).toBeVisible();
    await page.waitForTimeout(300);
    await expect(page.getByRole('heading', { name: 'Adobe/' })).toBeVisible();
  }
});

test('direct child files pair open and filename actions only in their parent folder', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'Documents/').click();
  const readmeRow = page.locator('.file-navigation-row').filter({ has: button(page, 'readme.txt') });
  await expect(readmeRow).toBeVisible();
  expect(await readmeRow.locator(':scope > [data-action]').evaluateAll((actions) =>
    actions.map((action) => action.getAttribute('data-action')))).toEqual(['open', 'child: readme.txt']);
  await readmeRow.locator('[data-action="open"] button').click();
  await expect(page.getByRole('textbox', { name: 'edit readme.txt', exact: true })).toBeVisible();
  await toolbar(page, 'exit').click();
  await expect(page.locator('.file-navigation-row')).toHaveCount(0);
  await expect(button(page, 'open')).toHaveCount(1);
});

test('nav entries label folder contents and app-created home items as children, and links as symbolic', async ({ page }) => {
  const entries = () => page.locator('nav [data-action]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-action')));
  await connectDocuments(page);
  await createNote(page, 'ideas.txt');
  await toolbar(page, 'exit').click();
  await button(page, 'home').click();
  // Home: only items Notework created in its own storage are children; connected sources are symbolic.
  await expect.poll(entries).toEqual(expect.arrayContaining(['Documents/', 'child: ideas.txt']));
  expect(await entries()).not.toContain('child: Documents/');
  await button(page, 'Documents/').click();
  await expect.poll(entries).toEqual(expect.arrayContaining(['child: Adobe/', 'child: readme.txt']));
});

test('file editing keeps only the toolbar above a dedicated content scroller', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await startCreate(page);
  await page.getByLabel('name', { exact: true }).fill('long-note.txt');
  await button(page, 'create text file').click();
  await openEditor(page);

  const editor = page.getByRole('textbox', { name: 'edit long-note.txt', exact: true });
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.insertText(Array.from({ length: 80 }, (_, index) => `line ${index}`).join('\n'));

  const before = await page.evaluate(() => {
    const shell = document.querySelector<HTMLElement>('.document-editor')!;
    const toolbar = document.querySelector<HTMLElement>('.editor-toolbar-slot')!;
    const content = document.querySelector<HTMLElement>('.editor-scroll')!;
    const toolbarBox = toolbar.getBoundingClientRect();
    const contentBox = content.getBoundingClientRect();
    return {
      shellHeight: shell.clientHeight, toolbarHeight: toolbar.offsetHeight, contentHeight: content.clientHeight,
      toolbarTop: toolbarBox.top, toolbarBottom: toolbarBox.bottom, contentTop: contentBox.top,
      scrollHeight: content.scrollHeight, viewportScroll: document.querySelector<HTMLElement>('.viewport')!.scrollTop
    };
  });
  expect(before.contentTop).toBeGreaterThanOrEqual(before.toolbarBottom - 1);
  expect(before.contentHeight + before.toolbarHeight).toBeLessThanOrEqual(before.shellHeight + 1);
  expect(before.scrollHeight).toBeGreaterThan(before.contentHeight);
  expect(before.viewportScroll).toBe(0);

  await page.locator('.editor-scroll').evaluate((content) => content.scrollTo({ top: content.scrollHeight }));
  const after = await page.evaluate(() => ({
    toolbarTop: document.querySelector<HTMLElement>('.editor-toolbar-slot')!.getBoundingClientRect().top,
    contentScroll: document.querySelector<HTMLElement>('.editor-scroll')!.scrollTop,
    titleBottom: document.querySelector<HTMLElement>('.editor-scroll h1')!.getBoundingClientRect().bottom,
    toolbarBottom: document.querySelector<HTMLElement>('.editor-toolbar-slot')!.getBoundingClientRect().bottom,
    viewportScroll: document.querySelector<HTMLElement>('.viewport')!.scrollTop
  }));
  expect(after.toolbarTop).toBeCloseTo(before.toolbarTop, 0);
  expect(after.contentScroll).toBeGreaterThan(0);
  expect(after.titleBottom).toBeLessThan(after.toolbarBottom);
  expect(after.viewportScroll).toBe(0);
});

test('root connections and legacy hidden children persist without Configure', async ({ page }) => {
  await connectDocuments(page);
  await seedLegacyGraph(page, { hideAdobe: true });
  await expect(button(page, 'Documents/')).toBeVisible();
  await button(page, 'Documents/').click();
  await expect(button(page, 'Adobe/')).toHaveCount(0);
  await expect(button(page, 'configure')).toHaveCount(0);
});

test('search spans connected sources from any file and respects hidden children', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'app settings').click();
  await chooseFile(page);
  await button(page, 'Documents/').click();
  await openAllFileSearch(page);
  await page.getByRole('searchbox').fill('notes');
  await expect(page.locator('.search-status')).toContainText('1 result found');
  await button(page, 'notes.txt').click();
  // Choosing a result closes the search dialog and shows the file. Check the file view's own
  // open action: while the views swap, another (disabled) open action can briefly coexist.
  await expect(page.getByRole('dialog', { name: 'search', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'open: notes.txt', exact: true })).toBeEnabled();
  await openAllFileSearch(page);
  await page.getByRole('searchbox').fill('readme');
  await expect(page.locator('.search-status')).toContainText('1 result found');
  await expect(page.locator('.search-result-row [data-action="readme.txt"]')).toBeVisible();
  await page.getByRole('dialog', { name: 'search all files', exact: true }).getByRole('button', { name: 'exit search', exact: true }).click();
  await button(page, '..').click(); await button(page, '..').click();
  await seedLegacyGraph(page, { hideAdobe: true });
  await button(page, 'Documents/').click();
  await openAllFileSearch(page);
  await page.getByRole('searchbox').fill('notes');
  await expect(page.locator('.search-status')).toContainText('0 results found');
  await page.getByRole('searchbox').fill('outside');
  await expect(page.locator('.search-status')).toContainText('1 result found');
});

test('tag search respects folder scope and all-resource scope', async ({ page }) => {
  await connectDocuments(page);
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const documents = await root.getDirectoryHandle('Documents');
    const adobe = await documents.getDirectoryHandle('Adobe');
    const write = async (handle: FileSystemFileHandle, text: string) => {
      const stream = await handle.createWritable(); await stream.write(text); await stream.close();
    };
    await write(await adobe.getFileHandle('notes.txt'), '\\tag[research, local]\nA nested note.');
    await write(await documents.getFileHandle('readme.txt'), '\\tag[research, outside]\nOutside the Adobe folder.');
  });
  await button(page, 'Documents/').click(); await button(page, 'Adobe/').click();

  await button(page, 'search').click();
  await page.getByRole('dialog', { name: 'search', exact: true })
    .getByRole('button', { name: 'search file in folder children', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: 'search files in folder children', exact: true });
  await dialog.getByRole('searchbox').fill('tag:research');
  await expect(dialog.locator('.search-status')).toContainText('1 result found');
  await expect(dialog.locator('.search-result-row')).toContainText('tags: research, local');
  await expect(dialog.locator('[data-action="notes.txt"] button')).toBeVisible();
  await dialog.getByRole('button', { name: 'exit search', exact: true }).click();

  await openAllFileSearch(page);
  dialog = page.getByRole('dialog', { name: 'search all files', exact: true });
  await dialog.getByRole('searchbox').fill('tag:research -tag:local');
  await expect(dialog.locator('.search-status')).toContainText('1 result found');
  await expect(dialog.locator('.search-result-row')).toContainText('tags: research, outside');
  await expect(dialog.locator('[data-action="readme.txt"] button')).toBeVisible();
  await expect(dialog.locator('[data-action="notes.txt"] button')).toHaveCount(0);
});

test('tag search lists matching tags live, narrows to a chosen tag, and opens files at their tags', async ({ page }) => {
  await connectDocuments(page);
  const write = (name: string, text: string) => page.evaluate(async ([name, text]) => {
    const documents = await (await navigator.storage.getDirectory()).getDirectoryHandle('Documents');
    const stream = await (await documents.getFileHandle(name, { create: true })).createWritable();
    await stream.write(text); await stream.close();
  }, [name, text]);
  await write('a.txt', 'first line\n\\tag[math, CS]\nbody');
  await write('b.txt', '\\tag[applied math]\nbody');
  await page.keyboard.press('Control+s');
  const dialog = page.getByRole('dialog', { name: 'search tags in all files', exact: true });
  await expect(dialog.getByRole('searchbox')).toBeFocused();
  const tags = dialog.getByRole('region', { name: 'tags' });
  await expect(tags.getByRole('button')).toHaveCount(3);
  await dialog.getByRole('searchbox').fill('mat');
  await expect(tags.getByRole('button')).toHaveCount(2);
  await expect(tags.getByRole('button').first()).toHaveAccessibleName('math 1');
  await expect(tags.getByRole('button').last()).toHaveAccessibleName('applied math 1');
  await expect(dialog.locator('.tag-search-status')).toContainText('2 matching files');
  await tags.getByRole('button', { name: 'math 1', exact: true }).click();
  await expect(dialog.getByRole('searchbox')).toHaveValue('"math"');
  await expect(dialog.locator('.tag-search-status')).toContainText('1 matching file');
  // Newly tagged files appear without reopening search.
  await write('c.txt', '\\tag[Math]\nnew');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(dialog.locator('.tag-search-status')).toContainText('2 matching files');
  await dialog.locator('[data-action="a.txt"] button').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.cm-content')).toBeVisible();
  expect(await page.evaluate(() => getSelection()?.anchorNode?.textContent)).toContain('\\tag[math, CS]');
});

for (const mode of ['navigation', 'Cmd/Ctrl+Shift+P'] as const) {
  test(`${mode} search ranks most recently edited files first`, async ({ page }) => {
    await connectDocuments(page);
    await page.evaluate(async () => {
      const documents = await (await navigator.storage.getDirectory()).getDirectoryHandle('Documents');
      const adobe = await documents.getDirectoryHandle('Adobe');
      const deep = await adobe.getDirectoryHandle('Deep', { create: true });
      for (const folder of [adobe, deep]) {
        const file = await folder.getFileHandle('readme.txt', { create: true });
        const stream = await file.createWritable(); await stream.write('Child note'); await stream.close();
      }
    });
    await button(page, 'Documents/').click(); await button(page, 'Adobe/').click();
    if (mode === 'navigation') await openAllFileSearch(page);
    else await page.keyboard.press('ControlOrMeta+Shift+p');
    const dialog = page.getByRole('dialog', { name: 'search all files', exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('searchbox')).toBeFocused();
    await expect(page.locator('section[aria-labelledby="search-heading"]')).toHaveCount(1);
    await page.getByRole('searchbox').fill('readme');
    await expect(page.locator('.search-status')).toContainText('3 results found');
    await expect(page.locator('.search-result-row .resource-hint')).toHaveText([
      'Documents/Adobe/Deep/readme.txt', 'Documents/Adobe/readme.txt', 'Documents/readme.txt'
    ]);
    await page.locator('.search-result-row').first().locator('[data-action="open"] button').click();
    await expect(page.getByRole('textbox', { name: 'edit readme.txt', exact: true })).toHaveText('Child note');
  });
}

test('system-wide search follows active links but excludes sources behind hidden branches', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'app settings').click(); await chooseFile(page);
  await seedLegacyGraph(page, { linkOnly: true });
  await expect(button(page, 'outside.txt')).toHaveCount(0);
  await openAllFileSearch(page);
  await page.getByRole('searchbox').fill('outside');
  await expect(page.locator('.search-status')).toContainText('1 result found');
  await expect(page.locator('.search-result-row [data-action="outside.txt"]')).toBeVisible();
  await seedLegacyGraph(page, { linkOnly: true, hideLinkedParent: true });
  await openAllFileSearch(page);
  await page.getByRole('searchbox').fill('outside');
  await expect(page.locator('.search-status')).toContainText('0 results found');
});

test('sources removed from root by an earlier version stay outside system-wide search', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'app settings').click(); await chooseFile(page);
  await seedLegacyGraph(page, { removedFolder: true });
  const dialog = page.getByRole('dialog', { name: 'search all files', exact: true });
  await openAllFileSearch(page); await dialog.getByRole('searchbox').fill('notes');
  await expect(dialog.locator('.search-status')).toContainText('0 results found');
  await dialog.getByRole('searchbox').fill('outside');
  await expect(dialog.locator('.search-status')).toContainText('1 result found');
  await page.reload();
  await expect(button(page, 'app settings')).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+Shift+p'); await dialog.getByRole('searchbox').fill('Documents');
  await expect(dialog.locator('.search-status')).toContainText('0 results found');
  expect((await storedGraph(page)).sources.map((source) => source.name)).not.toContain('Documents');
});

test('removing a folder from root excludes cached files, old links, and link suggestions until reconnected', async ({ page }) => {
  await connectDocuments(page); await button(page, 'app settings').click(); await chooseFile(page);
  await seedLegacyGraph(page, { cycle: true });
  const dialog = page.getByRole('dialog', { name: 'search all files', exact: true });
  await openAllFileSearch(page); await dialog.getByRole('searchbox').fill('notes');
  await expect(dialog.locator('.search-status')).toContainText('1 result found');
  await dialog.getByRole('button', { name: 'exit search', exact: true }).click();
  await button(page, 'app settings').click(); await button(page, 'link resource').click();
  await page.getByRole('button', { name: 'remove Documents from root', exact: true }).click();
  await button(page, 'close app settings').click();
  for (const entry of ['button', 'shortcut'] as const) {
    if (entry === 'button') await openAllFileSearch(page);
    else await page.keyboard.press('ControlOrMeta+Shift+p');
    await dialog.getByRole('searchbox').fill('notes');
    await expect(dialog.locator('.search-status')).toContainText('0 results found');
    await dialog.getByRole('searchbox').fill('Documents');
    await expect(dialog.locator('.search-status')).toContainText('0 results found');
    await dialog.getByRole('button', { name: 'exit search', exact: true }).click();
  }
  const forgotten = await storedGraph(page);
  expect(forgotten.sources.map((source) => source.name)).toEqual(['outside.txt']);
  expect(JSON.stringify(forgotten)).not.toContain('Documents');
  // Old directed links into the removed source must also be gone.
  await button(page, 'outside.txt').click(); await openEditor(page);
  const editor = page.getByRole('textbox', { name: 'edit outside.txt', exact: true });
  await editor.press('ControlOrMeta+End'); await page.keyboard.type('[[notes');
  await expect(page.getByRole('option', { name: 'create: notes', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: 'notes.txt', exact: true })).toHaveCount(0);
  await editor.fill('Outside the Documents folder.'); await toolbar(page, 'exit').click();
  await page.reload();
  await openAllFileSearch(page); await dialog.getByRole('searchbox').fill('notes');
  await expect(dialog.locator('.search-status')).toContainText('0 results found');
  await dialog.getByRole('button', { name: 'exit search', exact: true }).click();
  await button(page, 'app settings').click(); await button(page, 'link resource').click();
  await expect(page.getByRole('button', { name: 'add Documents to root', exact: true })).toHaveCount(0);
  await button(page, 'back to app settings').click();
  await chooseItems(page, ['Documents/']);
  await openAllFileSearch(page); await dialog.getByRole('searchbox').fill('notes');
  await expect(dialog.locator('.search-status')).toContainText('1 result found');
  expect(await page.evaluate(async () => {
    const documents = await (await navigator.storage.getDirectory()).getDirectoryHandle('Documents');
    const adobe = await documents.getDirectoryHandle('Adobe');
    return (await (await adobe.getFileHandle('notes.txt')).getFile()).text();
  })).toBe('A nested note about semantic roles.');
});

test('search includes folders and gives every file result a quick-open action', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'Documents/').click();
  await openAllFileSearch(page);
  const panel = page.locator('section[aria-labelledby="search-heading"]');
  const field = panel.getByRole('searchbox');
  await field.fill('Adobe');
  await expect(panel.locator('.search-status')).toContainText('2 results found');
  await panel.locator('[data-action="Adobe/"] button').click();
  await expect(page.getByRole('heading', { name: 'Adobe/', exact: true })).toBeVisible();

  await openAllFileSearch(page);
  const nextPanel = page.locator('section[aria-labelledby="search-heading"]');
  await nextPanel.getByRole('searchbox').fill('notes');
  await expect(nextPanel.locator('.search-status')).toContainText('1 result found');
  const row = nextPanel.locator('.search-result-row').filter({ has: button(page, 'notes.txt') });
  expect(await row.locator(':scope > [data-action]').evaluateAll((actions) =>
    actions.map((action) => action.getAttribute('data-action')))).toEqual(['open', 'notes.txt']);
  await row.locator('[data-action="open"] button').click();
  await expect(page.getByRole('textbox', { name: 'edit notes.txt', exact: true })).toBeVisible();
});

test('Cmd/Ctrl+P includes root folders and navigates to folder results', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'Documents/').click();
  await button(page, 'Adobe/').click();
  await page.keyboard.press('ControlOrMeta+Shift+p');
  const dialog = page.getByRole('dialog', { name: 'search all files', exact: true });
  await dialog.getByRole('searchbox').fill('Documents');
  const row = dialog.locator('.search-result-row').filter({ has: button(page, 'Documents/') });
  await expect(row).toBeVisible();
  await expect(row.locator('[data-action="open"]')).toHaveCount(0);
  await row.locator('[data-action="Documents/"] button').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Documents/', exact: true })).toBeVisible();
  await expect(button(page, 'Adobe/')).toBeVisible();
});

test.describe('search field modes', () => {
  test.use({ hasTouch: true });
  // Touch devices hide key labels by default; these tests read them to drive keyboard navigation.
  test.beforeEach(async ({ page }) => {
    await page.evaluate(() => localStorage.setItem('notework:keyflow:keypath_visible', 'true'));
    await page.reload();
  });

  for (const exit of ['Escape', 'button'] as const) {
    test(`${exit} leaves the field, preserves results, and restores keyboard navigation`, async ({ page }) => {
      if (exit === 'button') await page.setViewportSize({ width: 390, height: 844 });
      await connectDocuments(page);
      await openAllFileSearch(page);
      const field = page.getByRole('searchbox');
      const heading = page.getByRole('heading', { name: 'search all files and folders' });
      await expect(field).toBeFocused();
      await field.fill('notes');
      await expect(page.locator('.search-status')).toContainText('1 result found');
      const leaveField = page.getByRole('button', { name: /esc.*search results/ });
      await expect(leaveField).toBeVisible();
      if (exit === 'Escape') await field.press('Escape');
      else await leaveField.tap();
      await expect(heading).toBeFocused();
      await expect(field).toHaveValue('notes');
      await expect(page.locator('.search-status')).toContainText('1 result found');

      const edit = button(page, 'edit search');
      await expect(edit.locator('.pending_route')).not.toHaveText('');
      await page.keyboard.press((await edit.locator('.pending_route').textContent())!.trim());
      await expect(field).toBeFocused();
      await expect(field).toHaveValue('notes');
      await field.press('Escape');

      const result = button(page, 'notes.txt');
      await expect(result.locator('.pending_route')).not.toHaveText('');
      await page.keyboard.press((await result.locator('.pending_route').textContent())!.trim());
      await expect(page.getByRole('dialog', { name: 'search all files', exact: true })).toHaveCount(0);
      await expect(button(page, 'open')).toBeVisible();
    });
  }
});

test('legacy directed links and cycles remain readable without Configure', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'app settings').click();
  await chooseFile(page);
  await seedLegacyGraph(page, { cycle: true });
  const rootFile = page.locator('.file-navigation-row').filter({ has: button(page, 'outside.txt') });
  await expect(rootFile.locator('[data-action="open"]')).toHaveCount(1);
  await button(page, 'Documents/').click();
  await expect(button(page, 'outside.txt')).toBeVisible();
  await expect(page.locator('.file-navigation-row').filter({ has: button(page, 'outside.txt') })).toHaveCount(0);
  await button(page, 'home').click();
  await button(page, 'outside.txt').click();
  await expect(button(page, 'configure')).toHaveCount(0);
  await expect(button(page, 'Documents/')).toBeVisible();
  await openAllFileSearch(page);
  await page.getByRole('searchbox').fill('.txt');
  await expect(page.locator('.search-status')).toContainText('3 results found');
});

test('restored grants request permission only on explicit reconnect and handle denial', async ({ page }) => {
  await connectDocuments(page);
  await page.evaluate(() => { localStorage.setItem('test-permission', 'prompt'); localStorage.setItem('test-deny', 'yes'); });
  await page.reload();
  await button(page, 'app settings').click(); await button(page, 'link resource').click();
  await expect(page.getByText('Documents · needs permission')).toBeVisible();
  await button(page, 'reconnect Documents').click();
  await expect(page.getByRole('alert')).toContainText('was not granted');
  expect((await storedGraph(page)).sources.map((source) => source.name)).toEqual(['Documents']);
  await page.evaluate(() => localStorage.removeItem('test-deny'));
  await button(page, 'reconnect Documents').click();
  await expect(page.getByText('Documents · read access granted')).toBeVisible();
});

test('picker cancellation and denial keep home empty', async ({ page }) => {
  await button(page, 'app settings').click();
  await button(page, 'link resource').click(); await button(page, 'local filesystem').click();
  const picker = page.getByRole('dialog');
  await page.evaluate(() => localStorage.setItem('test-cancel', 'yes'));
  await picker.getByRole('button', { name: 'browse location…', exact: true }).click();
  await expect(picker.getByRole('button', { name: 'browse location…', exact: true })).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.evaluate(() => { localStorage.removeItem('test-cancel'); localStorage.setItem('test-picker-denied', 'yes'); });
  await picker.getByRole('button', { name: 'browse location…', exact: true }).click();
  await expect(picker.getByRole('alert')).toContainText('access is not available');
  await picker.getByRole('button', { name: 'cancel', exact: true }).click();
  await button(page, 'app settings').click(); await button(page, 'link resource').click();
  await expect(page.getByText('home has no items. Connect a source here or create an item from home.')).toBeVisible();
});

test('one chooser observes mixed files/folders without storing or uploading contents', async ({ page }) => {
  const uploads: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' || new URL(request.url()).origin !== new URL(page.url()).origin) uploads.push(request.url());
  });
  await page.evaluate(() => {
    const original = FileSystemFileHandle.prototype.getFile;
    sessionStorage.setItem('test-content-reads', '0');
    FileSystemFileHandle.prototype.getFile = function () {
      sessionStorage.setItem('test-content-reads', String(Number(sessionStorage.getItem('test-content-reads')) + 1));
      return original.call(this);
    };
  });
  await button(page, 'app settings').click();
  await expect(button(page, 'add existing folder/file')).toHaveCount(0);
  await button(page, 'link resource').click();
  await expect(button(page, 'local filesystem')).toHaveCount(1);
  await button(page, 'back to app settings').click();
  await expect(button(page, 'add existing folder to root')).toHaveCount(0);
  await expect(button(page, 'add existing file to root')).toHaveCount(0);
  await chooseItems(page, ['Documents/', 'outside.txt']);
  expect(Number(await page.evaluate(() => sessionStorage.getItem('test-content-reads')))).toBeGreaterThan(0);
  expect(uploads).toEqual([]);
  const stored = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open('notework', 1); request.onsuccess = () => resolve(request.result);
    });
    const data = await new Promise<WorkspaceData>((resolve) => {
      const request = db.transaction('workspace').objectStore('workspace').get('current'); request.onsuccess = () => resolve(request.result);
    });
    const containsContents = (value: unknown): boolean => {
      if (value instanceof Blob) return true;
      if (value instanceof FileSystemHandle) return false;
      if (value && typeof value === 'object') return Object.values(value).some(containsContents);
      return false;
    };
    db.close();
    return { sources: data.sources.map((source) => ({ name: source.handle.name, kind: source.handle.kind, handle: source.handle instanceof FileSystemHandle })), roots: data.rootIds.length, contents: containsContents(data) };
  });
  expect(stored).toEqual({
    sources: [{ name: 'Documents', kind: 'directory', handle: true }, { name: 'outside.txt', kind: 'file', handle: true }],
    roots: 2, contents: false
  });
  await button(page, 'outside.txt').click();
  await openEditor(page);
  await expect(page.locator('.cm-content')).toHaveText('Outside the Documents folder.');
});

test('dropped handles identify mixed selections automatically and cancel remembers nothing', async ({ page }) => {
  await button(page, 'app settings').click();
  await button(page, 'link resource').click(); await button(page, 'local filesystem').click();
  const picker = page.getByRole('dialog');
  await picker.getByRole('button', { name: 'browse location…', exact: true }).click();
  await expect(picker.getByRole('checkbox', { name: 'select Documents folder', exact: true })).toBeVisible();
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const handles = [await root.getDirectoryHandle('Documents'), await root.getFileHandle('outside.txt')];
    const transfer = new DataTransfer();
    const prototype = DataTransferItem.prototype as DataTransferItem & { getAsFileSystemHandle: () => Promise<FileSystemHandle | null> };
    const original = prototype.getAsFileSystemHandle;
    let synchronous = true;
    queueMicrotask(() => { synchronous = false; });
    for (const handle of handles) {
      transfer.items.add(new File([], handle.name));
    }
    prototype.getAsFileSystemHandle = function () {
      if (!synchronous) throw new Error('Handle extraction must happen synchronously during drop.');
      return Promise.resolve(handles.find((handle) => handle.name === this.getAsFile()?.name) ?? null);
    };
    try {
      document.querySelector('[aria-label="drop files or folders"]')!.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    } finally { prototype.getAsFileSystemHandle = original; }
  });
  await expect(picker.getByRole('button', { name: 'observe selection (2)', exact: true })).toBeEnabled();
  // Background actions are unregistered while this modal owns Keyflow shortcuts.
  await expect(button(page, 'close app settings').locator('.pending_route')).toHaveCount(0);
  await expect(picker).toBeVisible();
  await expect(page.locator('#settings-heading')).not.toBeVisible();
  await expect(page.getByRole('searchbox')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(picker).not.toBeVisible();
  await expect(button(page, 'Documents/')).toHaveCount(0);
  await expect(button(page, 'outside.txt')).toHaveCount(0);
  await page.reload();
  await expect(button(page, 'app settings')).toBeEnabled();
  await expect(button(page, 'Documents/')).toHaveCount(0);
  await expect(button(page, 'outside.txt')).toHaveCount(0);
});

test('chooser navigates folders and remembers the selected file rather than its browsing location', async ({ page }) => {
  await button(page, 'app settings').click();
  await button(page, 'link resource').click(); await button(page, 'local filesystem').click();
  const picker = page.getByRole('dialog');
  await picker.getByRole('button', { name: 'browse location…', exact: true }).click();
  await picker.getByRole('button', { name: 'Documents/', exact: true }).click();
  await picker.getByRole('button', { name: 'Adobe/', exact: true }).click();
  await picker.getByRole('checkbox', { name: 'select notes.txt file', exact: true }).check();
  await picker.getByRole('button', { name: /^observe selection/ }).click();
  await expect(picker).not.toBeVisible();
  await expect(button(page, 'notes.txt')).toBeVisible();
  await expect(button(page, 'Documents/')).toHaveCount(0);
  await expect(button(page, 'Adobe/')).toHaveCount(0);
  await page.reload();
  await button(page, 'notes.txt').click();
  await openEditor(page);
  await expect(page.locator('.cm-content')).toContainText('A nested note');
  await expect(button(page, 'configure')).toHaveCount(0);
});

test('removing root transitions keeps local files intact', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'app settings').click(); await button(page, 'link resource').click();
  await page.getByRole('button', { name: 'remove Documents from root', exact: true }).click();
  await expect(button(page, 'Documents/')).toHaveCount(0);
  const exists = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const documents = await root.getDirectoryHandle('Documents');
    return (await (await documents.getFileHandle('readme.txt')).getFile()).text();
  });
  expect(exists).toContain('Welcome to Notework');
  await page.reload();
  await expect(button(page, 'Documents/')).toHaveCount(0);
});

test('HTML and SVG previews render as inert source', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('test-file', 'unsafe.html'));
  await button(page, 'app settings').click();
  await chooseFile(page);
  await button(page, 'unsafe.html').click();
  await openEditor(page);
  await expect(page.locator('.cm-content')).toContainText('<script>window.previewExecuted = true</script>');
  expect(await page.evaluate(() => 'previewExecuted' in window)).toBe(false);
  await expect(toolbar(page, 'export')).toBeEnabled();
  await toolbar(page, 'exit').click();
  await button(page, '..').click();
  await button(page, 'app settings').click();
  await page.evaluate(() => localStorage.setItem('test-file', 'image.svg'));
  await chooseFile(page);
  await button(page, 'image.svg').click();
  await openEditor(page);
  await expect(page.locator('.cm-content')).toContainText('<svg');
  await expect(page.locator('.image-preview')).toHaveCount(0);
});

test('unsupported browser explains filesystem requirements', async ({ page }) => {
  await page.addInitScript(() => { window.showDirectoryPicker = undefined; });
  await page.reload();
  await expect(page.getByText('local filesystem access needs Chrome or Edge', { exact: false })).toBeVisible();
  await button(page, 'app settings').click();
  await button(page, 'link resource').click();
  await expect(button(page, 'local filesystem')).toHaveCount(0);
  await expect(button(page, 'GitHub')).toBeEnabled();
});

test('file content decides text visibility, including PDF source and hidden binary images', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'Documents/').click();
  await button(page, 'semantic proto-role inferences.pdf').click();
  await openEditor(page);
  await expect(page.locator('.cm-content')).toContainText('%PDF-1.4');
  await expect(page.locator('iframe, video, audio, .image-preview')).toHaveCount(0);
  await toolbar(page, 'exit').click();
  await button(page, '..').click(); await button(page, '..').click();
  await button(page, 'app settings').click();
  await button(page, 'link resource').click(); await button(page, 'local filesystem').click();
  const picker = page.getByRole('dialog');
  await picker.getByRole('button', { name: 'browse location…', exact: true }).click();
  await expect(picker.getByRole('checkbox', { name: 'select outside.txt file', exact: true })).toBeVisible();
  await expect(picker.getByRole('checkbox', { name: 'select image.png file', exact: true })).toHaveCount(1);
  await picker.getByRole('button', { name: 'cancel', exact: true }).click();
});

test('missing files stay visible and can reconnect through their configure screen', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'Documents/').click();
  await expect(button(page, 'readme.txt')).toBeVisible();
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const documents = await root.getDirectoryHandle('Documents');
    await documents.removeEntry('readme.txt');
    await documents.getDirectoryHandle('New folder', { create: true });
  });
  await button(page, 'configure folder').click();
  await button(page, 'refresh folder').click();
  await expect(button(page, 'New folder/')).toBeVisible();
  await button(page, 'close configure folder').click();
  const missing = page.locator('[data-action="child: readme.txt"]');
  await expect(missing).toBeVisible();
  await expect(missing.getByRole('button')).toHaveCSS('text-decoration-line', 'line-through');
  await missing.getByRole('button').click();
  await expect(page.getByText('this file is missing. open configure file to reconnect it or delete its saved connection.')).toBeVisible();
  await button(page, 'configure file').click();
  await button(page, 'reconnect readme.txt').click();
  const picker = page.getByRole('dialog', { name: 'link from local filesystem' });
  await picker.getByRole('button', { name: 'browse location…', exact: true }).click();
  await picker.getByRole('checkbox', { name: 'select outside.txt file', exact: true }).check();
  await picker.getByRole('button', { name: /^observe selection/ }).click();
  await expect(page.getByRole('heading', { name: 'outside.txt', exact: true })).toBeVisible();
  await expect(page.getByText('reconnected outside.txt.')).toBeVisible();
});

test('mobile layout fits, scrolling remains native, and text entry does not trigger shortcuts', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await connectDocuments(page);
  await button(page, 'Documents/').click();
  await expect(page.locator('.viewport')).toHaveCSS('overflow-y', 'auto');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: '/private/tmp/notework-mobile.png' });
  await openAllFileSearch(page);
  await page.getByRole('searchbox').fill('1234qwerasdf');
  await expect(page.getByRole('searchbox')).toHaveValue('1234qwerasdf');
  await expect(page.getByRole('heading', { name: 'search all files and folders' })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('dialog', { name: 'search all files', exact: true }).getByRole('button', { name: 'exit search', exact: true }).click();
  await button(page, 'readme.txt').click();
  await openEditor(page);
  await page.screenshot({ path: '/private/tmp/notework-desktop.png' });
});

test('storage failure stays usable and reports that connections are not saved', async ({ page }) => {
  await page.addInitScript(() => {
    indexedDB.open = () => { throw new DOMException('Storage unavailable', 'SecurityError'); };
  });
  await page.reload();
  await expect(button(page, 'app settings')).toBeEnabled();
  await expect(page.getByText('browser storage is unavailable.', { exact: false })).toBeVisible();
  await button(page, 'app settings').click();
  await chooseFile(page);
  await expect(button(page, 'outside.txt')).toBeVisible();
  await expect(page.getByText('changes work in this tab but could not be saved.', { exact: false })).toBeVisible();
});

async function createNote(page: Page, name: string) {
  await startCreate(page);
  await page.getByLabel('name', { exact: true }).fill(name);
  await button(page, 'create text file').click();
  await openEditor(page);
  await expect(page.getByRole('textbox', { name: `edit ${name}`, exact: true })).toBeVisible();
}

async function storedGraph(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open('notework', 1); request.onsuccess = () => resolve(request.result);
    });
    const data = await new Promise<WorkspaceData>((resolve) => {
      const request = db.transaction('workspace').objectStore('workspace').get('current'); request.onsuccess = () => resolve(request.result);
    });
    db.close();
    return { roots: data.rootIds, sources: data.sources.map((source) => ({ id: source.id, uri: source.uri, name: source.handle?.name ?? decodeURIComponent(new URL(source.uri!).pathname.split('/').at(-1)!), storage: source.storage })), links: data.links, hidden: data.hidden, wiki: data.wiki };
  });
}

test('new notes have OPFS URIs, code-style tabs/brackets, save on exit, and reload persistence', async ({ page }) => {
  await createNote(page, 'ideas.txt');
  const field = page.getByRole('textbox', { name: 'edit ideas.txt', exact: true });
  await field.click();
  await page.keyboard.type('(');
  await expect(field).toHaveText('()');
  await page.keyboard.type('idea)');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.type('nested');
  await toolbar(page, 'exit').click();
  await expect(button(page, 'open')).toBeVisible();
  await button(page, '..').click();
  await expect(button(page, 'ideas.txt')).toBeVisible();
  const graph = await storedGraph(page);
  expect(graph.sources[0].storage).toBe('browser');
  expect(graph.sources[0].uri).toMatch(/^opfs:\/\/notework\/documents\/[a-f0-9-]+\/ideas\.txt$/);
  expect(graph.roots).toEqual([JSON.stringify([graph.sources[0].id])]);
  await page.reload();
  await button(page, 'ideas.txt').click();
  await openEditor(page);
  await expect(field).toContainText('nested');
  const contents = await page.evaluate(async (id) => {
    const root = await navigator.storage.getDirectory();
    const app = await root.getDirectoryHandle('notework');
    const documents = await app.getDirectoryHandle('documents');
    const folder = await documents.getDirectoryHandle(id);
    return (await (await folder.getFileHandle('ideas.txt')).getFile()).text();
  }, graph.sources[0].id);
  expect(contents).toBe('(idea)\n  nested');
});

test('long lines wrap by default without changing saved text, and settings can turn wrapping off', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await createNote(page, 'wrap.txt');
  const editor = page.getByRole('textbox', { name: 'edit wrap.txt', exact: true });
  const scroller = page.locator('.cm-scroller');
  const line = 'unbroken'.repeat(120);
  await page.keyboard.insertText(line);
  await expect(editor).toHaveClass(/cm-lineWrapping/);
  const overflows = () => scroller.evaluate((element) => element.scrollWidth > element.clientWidth + 1);
  await expect.poll(overflows).toBe(false);
  await forceSave(page);
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  await toolbar(page, 'exit').click();
  await button(page, '..').click();
  await button(page, 'app settings').click(); await button(page, 'text editor').click();
  await button(page, 'wrap long lines: on').click();
  await expect(button(page, 'wrap long lines: off')).toBeVisible();
  await page.reload();
  await button(page, 'wrap.txt').click();
  await openEditor(page);
  await expect(editor).not.toHaveClass(/cm-lineWrapping/);
  await expect.poll(overflows).toBe(true);
  await expect(editor).toHaveText(line);
});

test('editor toolbar stays in view: only the area below it scrolls and page zoom is blocked', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  const meta = () => page.locator('meta[name="viewport"]').getAttribute('content');
  const original = await meta();
  await createNote(page, 'pinned.txt');
  const editor = page.getByRole('textbox', { name: 'edit pinned.txt', exact: true });
  await editor.fill(Array.from({ length: 200 }, (_, line) => `line ${line}`).join('\n'));
  const bar = page.getByRole('group', { name: 'editor toolbar' });
  const top = async () => (await bar.boundingBox())!.y;
  const pinned = await top();
  expect(pinned).toBeGreaterThanOrEqual(0);
  // Wheel over the toolbar or the text never moves the toolbar.
  await bar.hover(); await page.mouse.wheel(0, 800);
  await editor.hover(); await page.mouse.wheel(0, 800);
  await expect.poll(() => page.locator('.editor-scroll').evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  expect(await top()).toBe(pinned);
  // Outer scroll containers can't carry the editor away either.
  await page.evaluate(() => { window.scrollTo(0, 400); document.querySelector('.viewport')!.scrollTop = 400; });
  await expect.poll(top).toBe(pinned);
  await expect(page.locator('main.editing-view')).toHaveCSS('touch-action', 'pan-x pan-y');
  expect(await meta()).toContain('maximum-scale=1');
  await toolbar(page, 'exit').click();
  await expect.poll(meta).toBe(original);
  await expect(page.locator('html')).not.toHaveClass(/editor-locked/);
});

test('optional Vim mode persists, handles normal commands, and saves with :w', async ({ page }) => {
  await button(page, 'app settings').click(); await button(page, 'text editor').click();
  await expect(button(page, 'navigate with physical key: on')).toBeVisible();
  await button(page, 'navigate with physical key: on').click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('notework:vim-navigate-physical'))).toBe('false');
  await button(page, 'navigate with physical key: off').click();
  const setting = button(page, 'Vim mode: off');
  await setting.scrollIntoViewIfNeeded();
  const shortcut = setting.locator('.pending_route');
  await expect(shortcut).not.toHaveText('');
  for (const key of (await shortcut.innerText()).trim()) await page.keyboard.press(key);
  await expect(button(page, 'Vim mode: on')).toBeVisible();
  await page.reload();
  await createNote(page, 'vim.txt');
  const editor = page.getByRole('textbox', { name: 'edit vim.txt', exact: true });
  await expect(editor).toBeFocused();
  await page.keyboard.press('i');
  await page.keyboard.insertText('remove me\nkeep me');
  await page.keyboard.press('Escape');
  await page.keyboard.type('ggdd');
  await expect(editor).toHaveText('keep me');
  await page.keyboard.press('Control+f');
  await expect(page.locator('.cm-search')).toHaveCount(0);
  await page.keyboard.press('Shift+;'); await page.keyboard.type('w');
  await page.keyboard.press('Enter');
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  await toolbar(page, 'find and replace').click();
  await expect(page.locator('.cm-search')).toBeVisible();
  await toolbar(page, 'exit').click();
  await expect(button(page, 'open')).toBeVisible();
  await page.reload();
  await button(page, 'vim.txt').click();
  await openEditor(page);
  await expect(editor).toHaveText('keep me');
  await page.keyboard.press('o');
  await page.keyboard.type('[[vim sibling.txt');
  await expect(page.getByRole('option', { name: 'create: vim sibling.txt' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(editor.locator('.cm-line').last()).toHaveText('[[vim sibling.txt]]');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+;'); await page.keyboard.type('w');
  await page.keyboard.press('Enter');
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  await toolbar(page, 'exit').click();
  await expect(button(page, 'vim sibling.txt')).toBeVisible();
});

test('editor toolbar omits Save, isolates navigation, and provides a keyboard-routed saving exit button', async ({ page }) => {
  await createNote(page, 'toolbar.txt');
  await expect(page.getByRole('navigation', { name: 'state navigation' })).toHaveCount(0);
  await expect(toolbar(page, 'Save')).toHaveCount(0);
  for (const [name, shortcut] of [['find and replace', 'Ctrl+F']]) {
    const control = toolbar(page, name);
    const hint = control.getByText(shortcut, { exact: true });
    await expect(hint).toBeHidden();
    await control.hover();
    await expect(hint).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(hint).toBeHidden();
  }
  await page.keyboard.insertText('alpha alpha');
  await page.keyboard.press('Control+f');
  const search = page.locator('.cm-search');
  await search.getByRole('textbox', { name: 'Find', exact: true }).fill('alpha');
  await search.getByRole('textbox', { name: 'Replace', exact: true }).fill('beta');
  await search.getByRole('button', { name: 'replace all', exact: true }).click();
  await expect(page.locator('.cm-content')).toHaveText('beta beta');
  await page.keyboard.press('Control+s');
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  await page.keyboard.press('Control+Escape');
  await expect(page.getByRole('textbox', { name: 'edit toolbar.txt' })).toBeVisible();
  await expect(toolbar(page, 'exit')).not.toHaveAttribute('aria-keyshortcuts');
  // Exit is a Keyflow button like the other tools: its key route exits.
  await pressShortcut(page, toolbar(page, 'exit'));
  await expect(button(page, 'open')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'toolbar.txt' })).toBeVisible();
});

test('Escape moves plain text focus to the toolbar so shortcuts do not edit the draft', async ({ page }) => {
  await createNote(page, 'draft.txt');
  const editor = page.getByRole('textbox', { name: 'edit draft.txt' });
  const tools = page.getByRole('group', { name: 'editor toolbar' });
  const title = page.getByRole('heading', { name: 'draft.txt', exact: true });
  const edit = page.getByRole('button', { name: 'edit draft.txt', exact: true });
  await expect(editor).toBeFocused();
  await page.keyboard.insertText('my draft');
  await page.keyboard.press('Escape');
  await expect(tools).toBeFocused();
  await expect(title).toHaveCount(0);
  await expect(edit).toHaveAttribute('aria-keyshortcuts', 'Escape');
  await pressShortcut(page, toolbar(page, 'export'));
  const dialog = page.getByRole('dialog', { name: 'export', exact: true });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(editor).toHaveText('my draft');

  await toolbar(page, 'find and replace').click();
  await expect(page.getByRole('textbox', { name: 'Find', exact: true })).toBeFocused();
  await expect(edit).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tools).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(editor).toBeFocused();
  await expect(title).toBeVisible();
  await expect(edit).toHaveCount(0);
  await page.keyboard.press('End');
  await page.keyboard.insertText(' continues');
  await expect(editor).toHaveText('my draft continues');
});

test('Vim Escape returns Insert and Visual to Normal, and leaves Normal for tool mode', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('notework:vim-mode', 'true'));
  await page.reload();
  await createNote(page, 'visual.txt');
  const editor = page.getByRole('textbox', { name: 'edit visual.txt' });
  await expect(editor).toBeFocused();
  await page.keyboard.press('i');
  await page.keyboard.insertText('first line\nsecond line');
  await page.keyboard.press('Escape');
  await expect(editor).toBeFocused();
  await page.keyboard.type('gg0vll');
  await page.keyboard.press('Escape');
  await expect(editor).toBeFocused();
  const edit = page.getByRole('button', { name: 'edit visual.txt', exact: true });
  await expect(edit).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('group', { name: 'editor toolbar' })).toBeFocused();
  await expect(edit).toBeVisible();
  await pressShortcut(page, toolbar(page, 'export'));
  const dialog = page.getByRole('dialog', { name: 'export', exact: true });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(editor.locator('.cm-line')).toHaveText(['first line', 'second line']);
  await edit.click();
  await expect(editor).toBeFocused();
  await page.keyboard.type('ggdd');
  await expect(editor).toHaveText('second line');
});

test('Vim physical navigation keeps commands stable and character targets symbolic', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('notework:vim-mode', 'true'));
  await page.reload();
  await createNote(page, 'international.txt');
  const editor = page.getByRole('textbox', { name: 'edit international.txt' });
  const physical = (key: string, code: string, shiftKey = false) => editor.dispatchEvent('keydown', { key, code, shiftKey, bubbles: true, cancelable: true });

  // A non-Latin symbol on the physical I position still enters Insert mode.
  await physical('ш', 'KeyI');
  await page.keyboard.insertText('aêb');
  await page.keyboard.press('Escape');
  await expect(editor).toHaveText('aêb');

  // 0 and f are physical commands, while ê is the committed symbolic target.
  await physical('à', 'Digit0');
  await physical('а', 'KeyF');
  await physical('ê', 'KeyE');
  await physical('ч', 'KeyX');
  await expect(editor).toHaveText('ab');

  // An input method may mark a command key as composing. Normal mode still
  // consumes the physical command and cancels its text-producing default.
  const commandWasCanceled = await editor.evaluate((element) => !element.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'j', code: 'KeyJ', isComposing: true, bubbles: true, cancelable: true
  })));
  expect(commandWasCanceled).toBe(true);
  await expect(editor).toHaveText('ab');

  // The macOS shell sees the hardware key before an input method such as siêu việt.
  // Its native event must execute the physical command without committing đ/j text.
  const native = (keyCode: number) => editor.evaluate((_element, code) => document.dispatchEvent(new CustomEvent('notework-native-keydown', {
    detail: { keyCode: code, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, capsLock: false, repeat: false }
  })), keyCode);
  await native(38); // physical J
  await native(2);  // physical D
  await native(2);  // physical D
  await expect(editor).toHaveText('');

  // A direct Insert command releases the following symbolic input, while the
  // same physical I remains a text-object prefix after an operator.
  await native(34); // physical I
  await page.keyboard.insertText('word');
  await page.keyboard.press('Escape');
  await native(2);  // physical D
  await native(34); // physical I
  await native(13); // physical W
  await expect(editor).toHaveText('');

  // Search text remains symbolic after the physical Slash command.
  await physical('.', 'Slash');
  const prompt = page.locator('.cm-vim-panel input');
  await expect(prompt).toBeFocused();
  await page.keyboard.insertText('ê');
  await expect(prompt).toHaveValue('ê');
  await page.keyboard.press('Escape');

  // Ex command words are atextual too, so physical :w works across layouts.
  await physical('Ж', 'Semicolon', true);
  await expect(prompt).toBeFocused();
  await prompt.dispatchEvent('keydown', { key: 'ц', code: 'KeyW', bubbles: true, cancelable: true });
  await expect(prompt).toHaveValue('w');
  await page.keyboard.press('Enter');
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.getByRole('group', { name: 'editor toolbar' })).toBeFocused();
  expect(errors.get(page)).toEqual([]);
});

for (const action of ['click', 'tap'] as const) {
  test.describe(`toolbar ${action}`, () => {
    test.use({ hasTouch: action === 'tap' });

    test('export preserves edit mode and returns focus to the draft', async ({ page }) => {
      await createNote(page, 'pointer.txt');
      const editor = page.getByRole('textbox', { name: 'edit pointer.txt' });
      await expect(editor).toBeFocused();
      await page.keyboard.insertText('before');
      await toolbar(page, 'export')[action]();
      const dialog = page.getByRole('dialog', { name: 'export', exact: true });
      await expect(dialog).toBeVisible();
      await expect(page.getByRole('heading', { name: 'pointer.txt', exact: true })).toHaveCount(1);
      await dialog.getByRole('button', { name: 'cancel', exact: true })[action]();
      await expect(editor).toBeFocused();
      await page.keyboard.insertText(' after');
      await expect(editor).toHaveText('before after');
    });
  });
}

for (const kind of ['inline', 'standalone']) {
  test(`Escape cancels a stroke and focuses the SVG drawing toolbar, opened ${kind === 'inline' ? 'from a note' : 'standalone'}`, async ({ page }) => {
    if (kind === 'inline') {
      await createNote(page, 'sketch.txt');
      await insertDrawing(page);
      await page.getByRole('button', { name: /^edit drawing drawing-/ }).click();
    } else {
      await startCreate(page);
      await page.getByLabel('name', { exact: true }).fill('sketch.svg');
      await button(page, 'create svg file').click();
      await openEditor(page);
    }
    const tools = page.getByRole('group', { name: 'drawing toolbar' });
    const canvas = page.getByRole('img', { name: /^drawing canvas for / });
    const count = async () => (await pageStrokes(canvas)).length;
    await expect(canvas).toBeVisible();
    const name = (await canvas.getAttribute('aria-label'))!.slice('drawing canvas for '.length);
    const dot = await pagePoint(canvas, 40, 40);
    await page.mouse.click(dot.x, dot.y);
    await expect.poll(count).toBe(1);
    const from = await pagePoint(canvas, 60, 60), to = await pagePoint(canvas, 100, 80);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 3 });
    await expect(canvas).toBeFocused();
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(tools).toBeFocused();
    await expect.poll(count).toBe(1);
    await pressShortcut(page, tools.getByRole('button', { name: 'export', exact: true }));
    const dialog = page.getByRole('dialog', { name: 'export', exact: true });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await page.mouse.click(to.x, to.y);
    await expect.poll(count).toBe(2);
  });
}

test('text and SVG files autosave at the configured maximum frequency', async ({ page }) => {
  await button(page, 'app settings').click(); await button(page, 'saving and sync').click();
  const interval = page.getByLabel('autosave at most every (seconds)', { exact: true });
  await expect(interval).toHaveValue('4');
  await interval.fill('1');
  await button(page, 'close app settings').click();

  await createNote(page, 'automatic.txt');
  await expect(toolbar(page, 'Save')).toHaveCount(0);
  await page.keyboard.insertText('saved by timer');
  await expect(page.getByText('unsaved changes', { exact: true })).toBeVisible();
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible({ timeout: 2500 });
  await toolbar(page, 'exit').click(); await button(page, '..').click();

  await startCreate(page);
  await page.getByLabel('name', { exact: true }).fill('automatic.svg');
  await button(page, 'create svg file').click(); await openEditor(page);
  const tools = page.getByRole('group', { name: 'drawing toolbar' });
  await expect(tools.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  const canvas = page.getByRole('img', { name: 'drawing canvas for automatic.svg' });
  await drawOnPage(page, canvas, [[30, 30], [130, 90]]);
  await expect(page.getByText('unsaved drawing changes', { exact: true })).toBeVisible();
  await expect(page.getByText('drawing saved', { exact: true })).toBeVisible({ timeout: 2500 });
  await tools.getByRole('button', { name: 'exit', exact: true }).click();
  await page.reload(); await button(page, 'automatic.svg').click(); await openEditor(page);
  await expect.poll(async () => (await pageStrokes(canvas)).length).toBe(1);
  await tools.getByRole('button', { name: 'exit', exact: true }).click();
  await button(page, '..').click(); await button(page, 'app settings').click(); await button(page, 'saving and sync').click();
  await expect(interval).toHaveValue('1');
});

test('machine text files can request write access from the save shortcut and preserve UTF-16', async ({ page }) => {
  await button(page, 'app settings').click();
  await chooseItems(page, ['utf16.txt']);
  await button(page, 'utf16.txt').click();
  await openEditor(page);
  const field = page.getByRole('textbox', { name: 'edit utf16.txt', exact: true });
  await expect(field).toContainText('Hi');
  await field.click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.insertText('world');
  await expect(page.getByText('unsaved changes', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('test-write-granted'))).toBeNull();
  await forceSave(page);
  await expect(page.getByText('saved on your computer', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('test-write-granted'))).toBe('yes');
  const bytes = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const file = await (await root.getFileHandle('utf16.txt')).getFile();
    return Array.from(new Uint8Array(await file.arrayBuffer()));
  });
  expect(bytes.slice(0, 2)).toEqual([255, 254]);
  expect(new TextDecoder('utf-16le').decode(new Uint8Array(bytes))).toBe('Hi\r\nworld');
});

test('machine-file autosave never prompts in the background and saving Exit acquires permission', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('notework:autosave-seconds', '1'));
  await page.reload();
  await connectDocuments(page); await button(page, 'Documents/').click(); await button(page, 'readme.txt').click();
  await openEditor(page);
  const field = page.getByRole('textbox', { name: 'edit readme.txt', exact: true });
  await field.press('ControlOrMeta+End'); await page.keyboard.insertText(' autosaved on exit');
  await expect(page.getByText('autosave is waiting for write permission; exit to save', { exact: true })).toBeVisible({ timeout: 2500 });
  expect(await page.evaluate(() => localStorage.getItem('test-write-granted'))).toBeNull();
  await toolbar(page, 'exit').click();
  await expect(button(page, 'open')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('test-write-granted'))).toBe('yes');
  await openEditor(page);
  await expect(field).toContainText('autosaved on exit');
});

test('write denial keeps edits open for export and a later saving exit', async ({ page }) => {
  await connectDocuments(page); await button(page, 'Documents/').click(); await button(page, 'readme.txt').click();
  await openEditor(page);
  const field = page.getByRole('textbox', { name: 'edit readme.txt', exact: true });
  await field.click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.insertText(' unsaved');
  await page.evaluate(() => localStorage.setItem('test-deny-write', 'yes'));
  await forceSave(page);
  await expect(page.getByRole('alert')).toContainText('write permission was not granted');
  await expect(field).toContainText('unsaved');
  await expect(toolbar(page, 'export')).toBeEnabled();
  await toolbar(page, 'exit').click();
  await expect(page.getByRole('dialog', { name: /Save changes/ })).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('write permission was not granted');
  await expect(field).toContainText('unsaved');
  await page.evaluate(() => localStorage.removeItem('test-deny-write'));
  await field.press('ControlOrMeta+z');
  await toolbar(page, 'exit').click();
  await expect(button(page, 'open')).toBeVisible();
  await openEditor(page);
  await expect(field).not.toContainText('unsaved');
  await toolbar(page, 'exit').click();
  await button(page, '..').click();
  await expect(button(page, 'readme.txt')).toBeVisible();
});

test('non-text bytes and .git are hidden while text with any extension remains editable', async ({ page }) => {
  await button(page, 'app settings').click(); await button(page, 'link resource').click(); await button(page, 'local filesystem').click();
  const picker = page.getByRole('dialog');
  await picker.getByRole('button', { name: 'browse location…', exact: true }).click();
  await expect(picker.getByRole('checkbox', { name: 'select text.bin file', exact: true })).toBeVisible();
  await expect(picker.getByRole('checkbox', { name: 'select binary.txt file', exact: true })).toHaveCount(0);
  await expect(picker.getByRole('checkbox', { name: 'select .git folder', exact: true })).toHaveCount(0);
  await picker.getByRole('checkbox', { name: 'select text.bin file', exact: true }).check();
  await picker.getByRole('button', { name: /^observe selection/ }).click();
  await button(page, 'text.bin').click();
  await openEditor(page);
  await expect(page.getByRole('textbox', { name: 'edit text.bin', exact: true })).toContainText('Text with a binary-looking extension.');
});

test('missing sources and graph edges remain until configure explicitly deletes them', async ({ page }) => {
  await connectDocuments(page); await button(page, 'app settings').click(); await chooseFile(page);
  await seedLegacyGraph(page, { cycle: true });
  await button(page, 'Documents/').click(); await expect(button(page, 'Adobe/')).toBeVisible();
  const before = await storedGraph(page);
  const removed = before.sources.find((source) => source.name === 'Documents')!;
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory(); await root.removeEntry('Documents', { recursive: true });
    window.dispatchEvent(new Event('focus'));
  });
  await button(page, 'home').click();
  const missing = page.locator('[data-action="Documents/"]');
  await expect(missing.getByRole('button')).toHaveCSS('text-decoration-line', 'line-through');
  expect(JSON.stringify(await storedGraph(page))).toContain(removed.id);
  await missing.getByRole('button').click();
  await button(page, 'configure folder').click(); await button(page, 'delete this folder').click();
  await page.getByRole('dialog', { name: 'delete Documents?' }).getByRole('button', { name: 'delete folder' }).click();
  await expect(button(page, 'Documents/')).toHaveCount(0);
  await expect.poll(async () => JSON.stringify(await storedGraph(page))).not.toContain(removed.id);
  await page.reload(); await expect(button(page, 'outside.txt')).toBeVisible();
  await expect(button(page, 'Documents/')).toHaveCount(0);
});

test('large notes load without truncation and render only a virtualized viewport', async ({ page }) => {
  await createNote(page, 'large.txt'); await toolbar(page, 'exit').click(); await button(page, '..').click();
  const graph = await storedGraph(page);
  await page.evaluate(async (id) => {
    const root = await navigator.storage.getDirectory();
    const app = await root.getDirectoryHandle('notework'); const documents = await app.getDirectoryHandle('documents');
    const folder = await documents.getDirectoryHandle(id); const stream = await (await folder.getFileHandle('large.txt')).createWritable();
    const chunk = 'A substantial plain-text note with some detail.\n'.repeat(2000);
    for (let i = 0; i < 30; i++) await stream.write(chunk);
    await stream.close();
  }, graph.sources[0].id);
  await button(page, 'large.txt').click();
  await openEditor(page);
  const field = page.getByRole('textbox', { name: 'edit large.txt', exact: true });
  await expect(field).toBeVisible();
  expect(await page.locator('.cm-line').count()).toBeLessThan(1000);
  await field.click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.insertText('THE END');
  await expect(page.getByRole('group', { name: 'editor toolbar' })).toBeInViewport();
  expect(await page.locator('.editor-scroll').evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await page.locator('.viewport').evaluate((element) => element.scrollTop)).toBe(0);
  await forceSave(page);
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  const file = await page.evaluate(async (id) => {
    const root = await navigator.storage.getDirectory(); const app = await root.getDirectoryHandle('notework');
    const documents = await app.getDirectoryHandle('documents'); const folder = await documents.getDirectoryHandle(id);
    const file = await (await folder.getFileHandle('large.txt')).getFile();
    return { size: file.size, tail: await file.slice(-7).text() };
  }, graph.sources[0].id);
  expect(file.size).toBeGreaterThan(2 * 1024 * 1024); expect(file.tail).toBe('THE END');
});

test('quota errors preserve edits and graph resources, then saving can be retried', async ({ page }) => {
  await createNote(page, 'quota.txt');
  await page.evaluate(() => {
    const original = FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = function (options) {
      if (localStorage.getItem('test-quota-full') === 'yes') return Promise.reject(new DOMException('Quota exceeded', 'QuotaExceededError'));
      return original.call(this, options);
    };
    localStorage.setItem('test-quota-full', 'yes');
  });
  const field = page.getByRole('textbox', { name: 'edit quota.txt', exact: true });
  await field.click(); await page.keyboard.insertText('Keep these edits.'); await forceSave(page);
  await expect(page.getByRole('alert')).toContainText('browser storage is full');
  await expect(field).toHaveText('Keep these edits.');
  expect((await storedGraph(page)).sources[0].name).toBe('quota.txt');
  await expect(toolbar(page, 'export')).toBeEnabled();
  await page.evaluate(() => localStorage.removeItem('test-quota-full'));
  await forceSave(page);
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  await page.reload(); await button(page, 'quota.txt').click(); await openEditor(page); await expect(field).toHaveText('Keep these edits.');
});

test('a deleted browser document stays missing until explicitly forgotten and is not recreated', async ({ page }) => {
  await createNote(page, 'temporary.txt');
  const graph = await storedGraph(page);
  await page.evaluate(async (id) => {
    const root = await navigator.storage.getDirectory(); const app = await root.getDirectoryHandle('notework');
    const documents = await app.getDirectoryHandle('documents'); await documents.removeEntry(id, { recursive: true });
    window.dispatchEvent(new Event('focus'));
  }, graph.sources[0].id);
  await expect(page.getByText('this file is missing. open configure file to reconnect it or delete its saved connection.')).toBeVisible();
  await expect.poll(async () => (await storedGraph(page)).sources.length).toBe(1);
  await button(page, 'configure file').click(); await button(page, 'delete this file').click();
  await page.getByRole('dialog', { name: 'delete temporary.txt?' }).getByRole('button', { name: 'delete file' }).click();
  await expect.poll(async () => (await storedGraph(page)).sources.length).toBe(0);
  await page.reload(); await expect(button(page, 'temporary.txt')).toHaveCount(0);
});

for (const storage of ['browser', 'local'] as const) {
  test(`Vietnamese filenames ignore pasted Backspace artifacts during rename in ${storage} storage`, async ({ page }) => {
    if (storage === 'local') {
      await connectDocuments(page); await button(page, 'Documents/').click();
      await button(page, 'readme.txt').click(); await openEditor(page);
    } else await createNote(page, 'original.txt');
    const content = 'Ghi chú tiếng Việt: siêu việt\n' + 'Tiếng Việt'.normalize('NFD');
    await page.getByRole('textbox', { name: /^edit / }).fill(content);
    await toolbar(page, 'exit').click();
    const name = 'viet.outputmode.siêu.việt';
    await button(page, 'configure file').click(); await button(page, 'rename').click();
    const dialog = page.getByRole('dialog', { name: 'rename file', exact: true });
    const field = dialog.getByRole('textbox', { name: 'new name', exact: true });
    await field.fill('viet.outputmode.siêu\b.việt');
    await expect(field).toHaveValue(name);
    await dialog.getByRole('button', { name: 'rename and update links', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    await page.reload();
    if (storage === 'local') await button(page, 'Documents/').click();
    await button(page, name).click(); await openEditor(page);
    await expect(page.getByRole('textbox', { name: `edit ${name}`, exact: true }).locator('.cm-line')).toHaveText(content.split('\n'));
  });
}

test('rename identifies other hidden control characters and clears errors when the name changes', async ({ page }) => {
  await createNote(page, 'original.txt'); await toolbar(page, 'exit').click();
  await button(page, 'configure file').click(); await button(page, 'rename').click();
  const dialog = page.getByRole('dialog', { name: 'rename file', exact: true });
  const field = dialog.getByRole('textbox', { name: 'new name', exact: true });
  await field.fill('ghi\u001bchú');
  await dialog.getByRole('button', { name: 'rename and update links', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('invisible control character (U+001B)');
  await field.fill('ghi/chú');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'rename and update links', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('without a folder path');
  await field.fill('ghi chú');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'rename and update links', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('heading', { name: 'ghi chú', exact: true })).toBeVisible();
});

test('wiki suggestions create a sibling on save and rename updates saved backlinks', async ({ page }) => {
  await createNote(page, 'origin.txt');
  const editor = page.getByRole('textbox', { name: 'edit origin.txt' });
  await page.keyboard.type('[[');
  await expect(editor).toHaveText('[[]]');
  await page.keyboard.type('linked.txt');
  await expect(page.getByRole('option', { name: 'create: linked.txt' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(editor).toHaveText('[[linked.txt]]');
  expect((await storedGraph(page)).sources.map((source) => source.name)).toEqual(['origin.txt']);
  await forceSave(page);
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  const graph = await storedGraph(page);
  const origin = graph.sources.find((source) => source.name === 'origin.txt')!;
  const target = graph.sources.find((source) => source.name === 'linked.txt')!;
  expect(origin.uri?.split('/').slice(0, -1)).toEqual(target.uri?.split('/').slice(0, -1));
  expect(graph.links[JSON.stringify([origin.id])]).toEqual([JSON.stringify([target.id])]);

  await toolbar(page, 'exit').click();
  await button(page, 'linked.txt').click();
  await expect(button(page, 'origin.txt')).toHaveCount(0);
  await openEditor(page);
  await toolbar(page, 'exit').click();
  await button(page, 'configure file').click();
  await button(page, 'rename').click();
  const dialog = page.getByRole('dialog', { name: 'rename file' });
  await dialog.getByRole('textbox').fill('origin.txt');
  await dialog.getByRole('button', { name: 'rename and update links' }).click();
  await expect(dialog.getByRole('alert')).toContainText('already exists');
  await dialog.getByRole('textbox').fill('renamed.txt');
  await dialog.getByRole('button', { name: 'rename and update links' }).click();
  await expect(page.getByRole('heading', { name: 'renamed.txt', exact: true })).toBeVisible();
  await page.reload();
  await button(page, 'origin.txt').click();
  await expect(button(page, 'renamed.txt')).toBeVisible();
  await expect(button(page, 'linked.txt')).toHaveCount(0);
  await openEditor(page);
  await expect(editor).toHaveText('[[renamed.txt]]');
  await editor.fill('');
  await forceSave(page);
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  await toolbar(page, 'exit').click();
  await expect(button(page, 'renamed.txt')).toHaveCount(0);
});

test('wiki links become clickable outside the caret and save edits before opening', async ({ page }) => {
  await createNote(page, 'click origin.txt');
  const editor = page.getByRole('textbox', { name: 'edit click origin.txt' });
  const link = editor.locator('.cm-wiki-link');
  await page.keyboard.insertText('[[click target.txt]]\nend');
  await forceSave(page);
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  await expect(link).toHaveText('[[click target.txt]]');
  await expect(link).toHaveCSS('cursor', 'pointer');
  await editor.press('ControlOrMeta+Home');
  await editor.press('ArrowRight');
  await expect(link).toHaveCount(0);
  await editor.press('ControlOrMeta+End');
  await expect(link).toBeVisible();
  await page.keyboard.insertText(' edited');
  await link.click();
  await expect(page.getByRole('textbox', { name: 'edit click target.txt' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'state navigation' })).toHaveCount(0);
});

test('wiki completion uses arrow selection and creates machine-file siblings in the containing folder', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'Documents/').click();
  await button(page, 'Adobe/').click();
  await button(page, 'notes.txt').click();
  await openEditor(page);
  const editor = page.getByRole('textbox', { name: 'edit notes.txt' });
  await expect(editor).toBeFocused();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[[readm');
  const list = page.getByRole('listbox');
  await expect(list.getByRole('option', { name: /readme\.txt/ })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(list.getByRole('option', { name: 'create: readm' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(editor).toContainText('[[Documents/readme.txt]]');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('[[sibling.txt]]');
  await forceSave(page);
  await expect(page.getByText('saved on your computer', { exact: true })).toBeVisible();
  await toolbar(page, 'exit').click();
  await expect(button(page, 'sibling.txt')).toBeVisible();
  await expect(button(page, 'readme.txt')).toBeVisible();
  await button(page, 'sibling.txt').click();
  await expect(button(page, 'notes.txt')).toHaveCount(0);
  await button(page, '..').click();
  await expect(page.getByRole('heading', { name: 'Adobe/' })).toBeVisible();
  await expect(button(page, 'notes.txt')).toBeVisible();
  await expect(button(page, 'sibling.txt')).toBeVisible();
  await button(page, 'sibling.txt').click();
  await openEditor(page);
  await toolbar(page, 'exit').click();
  await button(page, 'configure file').click();
  await button(page, 'rename').click();
  const dialog = page.getByRole('dialog', { name: 'rename file' });
  await dialog.getByRole('textbox').fill('renamed sibling.txt');
  await page.evaluate(() => {
    const remove = FileSystemDirectoryHandle.prototype.removeEntry;
    FileSystemDirectoryHandle.prototype.removeEntry = function (name, options) {
      if (name === 'sibling.txt' && sessionStorage.getItem('test-block-removal')) {
        return Promise.reject(new DOMException('Original could not be removed.', 'NotAllowedError'));
      }
      return remove.call(this, name, options);
    };
    sessionStorage.setItem('test-block-removal', 'true');
  });
  await dialog.getByRole('button', { name: 'rename and update links' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Original could not be removed.');
  const state = await storedGraph(page);
  expect(JSON.stringify(state.links)).toContain('sibling.txt');
  expect(JSON.stringify(state.links)).not.toContain('renamed sibling.txt');
  await page.evaluate(() => sessionStorage.removeItem('test-block-removal'));
  await dialog.getByRole('button', { name: 'rename and update links' }).click();
  await expect(page.getByRole('heading', { name: 'renamed sibling.txt', exact: true })).toBeVisible();
  await button(page, '..').click();
  await expect(button(page, 'sibling.txt')).toHaveCount(0);
  await expect(button(page, 'renamed sibling.txt')).toBeVisible();
  await button(page, 'notes.txt').click();
  await expect(button(page, 'renamed sibling.txt')).toBeVisible();
  await openEditor(page);
  await expect(editor).toContainText('[[renamed sibling.txt]]');
});

test('command completion uses Tab and ranks drawing targets by match and graph proximity', async ({ page }) => {
  await connectDocuments(page);
  await page.evaluate(async (drawing) => {
    const documents = await (await navigator.storage.getDirectory()).getDirectoryHandle('Documents');
    const adobe = await documents.getDirectoryHandle('Adobe');
    const near = await adobe.getDirectoryHandle('Near', { create: true });
    const deep = await near.getDirectoryHandle('Deep', { create: true });
    for (const [folder, name, content] of [
      [adobe, 'delta.svg', drawing], [adobe, 'zebra.svg', drawing], [near, 'beta.svg', drawing],
      [documents, 'alpha.svg', drawing], [deep, 'first.svg', drawing], [adobe, 'fake.svg', '<svg/>']
    ] as const) {
      const stream = await (await folder.getFileHandle(name, { create: true })).createWritable();
      await stream.write(content); await stream.close();
    }
  }, serializeDrawing([]));
  await button(page, 'Documents/').click();
  await button(page, 'Adobe/').click();
  await button(page, 'notes.txt').click();
  await openEditor(page);
  const editor = page.getByRole('textbox', { name: 'edit notes.txt' });
  const list = page.getByRole('listbox');
  const command = list.getByRole('option', { name: /^\\svgpage/ });
  const labels = list.locator('.cm-completionLabel');
  await editor.press('ControlOrMeta+End');
  await editor.press('Enter');
  await page.keyboard.type('\\');
  await expect(command).toBeVisible();
  await page.keyboard.type('svgp');
  await expect(command).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Tab');
  await expect(editor.locator('.cm-line').last()).toHaveText('\\svgpage[]');
  await expect(labels).toHaveText(['delta.svg', 'zebra.svg', 'beta.svg', 'alpha.svg', 'first.svg']);
  await page.keyboard.press('ArrowDown');
  await expect(list.getByRole('option', { name: /^zebra\.svg/ })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowUp');
  await expect(list.getByRole('option', { name: /^delta\.svg/ })).toHaveAttribute('aria-selected', 'true');

  await page.keyboard.type('first');
  await expect(labels).toHaveText(['first.svg']);
  await page.keyboard.press('Tab');
  const target = 'Documents/Adobe/Near/Deep/first.svg';
  await expect(editor.locator('.cm-line').last()).toHaveText(`\\svgpage[${target}]`);
  await forceSave(page);
  await expect(page.getByText('saved on your computer', { exact: true })).toBeVisible();
  const graph = await storedGraph(page);
  const { id } = graph.sources.find((source) => source.name === 'Documents')!;
  expect(graph.wiki?.[JSON.stringify([id, 'Adobe', 'notes.txt'])]?.[target]).toBe(JSON.stringify([id, 'Adobe', 'Near', 'Deep', 'first.svg']));

  await editor.press('Enter');
  await page.keyboard.type('\\svgpage[b');
  await expect(labels.first()).toHaveText('beta.svg');
  await page.keyboard.press('Backspace');
  // The saved outgoing link is now a shortcut to the drawing two folders down.
  await expect(labels).toHaveText(['delta.svg', 'zebra.svg', 'beta.svg', 'first.svg', 'alpha.svg']);
});

test('pretty completion lands at column one and hides the directive and its line number', async ({ page }) => {
  await createNote(page, 'outline.txt');
  const editor = page.getByRole('textbox', { name: 'edit outline.txt' });
  const lines = editor.locator('.cm-line');
  const numbers = page.locator('.cm-lineNumbers .cm-gutterElement:visible');
  await page.keyboard.insertText('Before\n  \\pre');
  const option = page.getByRole('option').filter({ has: page.getByText('\\pretty', { exact: true }) });
  await expect(option).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Tab');
  await expect(lines).toHaveText(['Before', /^$/]);
  await expect(numbers).toHaveText(['1', '3']);
  const first = (await lines.first().boundingBox())!, next = (await lines.last().boundingBox())!;
  expect(next.y).toBeCloseTo(first.y + first.height);
  await page.keyboard.press('ArrowLeft');
  await expect(lines).toHaveText(['Before', /^  \\pretty$/, '']);
  await expect(numbers).toHaveText(['1', '2', '3']);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.insertText('Heading\n  Body');
  await expect(lines).toHaveText(['Before', /^Heading$/, /^  Body$/]);
  await expect(lines.nth(1)).toHaveClass(/cm-pretty-heading/);

  await toolbar(page, 'exit').click();
  await openEditor(page);
  await expect(lines).toHaveText(['Before', 'Heading', '  Body']);
  await expect(numbers).toHaveText(['1', '3', '4']);
});

test('pretty headings use HTML styles by parent depth, including indented roots', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1200 });
  await createNote(page, 'pretty.txt');
  const editor = page.getByRole('textbox', { name: 'edit pretty.txt' });
  const lines = editor.locator('.cm-line');
  const line = (name: string) => lines.filter({ hasText: new RegExp(`^\\s*${name}$`) });
  const title = (name: string) => line(name).locator('.cm-pretty-text');
  const textInset = (row: Locator) => row.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      const start = node.textContent!.search(/\S/);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + 1);
      return range.getBoundingClientRect().left - element.getBoundingClientRect().left;
    }
    throw new Error('The line has no visible text.');
  });
  await page.keyboard.type('\\pretty1');
  await expect(page.getByRole('option', { name: /^\\pretty1/ })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('  Scoped title\n    Scoped body');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.insertText([
    '', 'Regular', '  Regular child', '\\pretty', 'Title', '\tSubheading', '    Body', '  Peer',
    'Not a heading', '', '  After blank', '\\unpretty1[', 'Plain block', '  Plain [block] child', ']',
    'After block', '  Detail', '', `${' '.repeat(26)}Deep heading`, `${' '.repeat(28)}Deep child`,
    '\\unpretty', 'After switch', '  Last child'
  ].join('\n'));

  await expect(editor).not.toContainText(/\\(?:un)?pretty/);
  await expect(lines.filter({ hasText: /^  Plain \[block\] child$/ })).toBeVisible();
  const base = await line('Regular').evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
  for (const [name, size, spacing] of [
    ['Scoped title', 2, 1.34], ['Title', 2, 1.34], ['Subheading', 1.5, 1.245], ['After block', 2, 1.34], ['Deep heading', 1.17, 1.17]
  ] as const) {
    await expect(title(name)).toHaveCSS('font-size', `${base * size}px`);
    await expect(title(name)).toHaveCSS('font-weight', '700');
    for (const edge of ['paddingTop', 'paddingBottom'] as const) {
      expect(await line(name).evaluate((element, edge) => parseFloat(getComputedStyle(element)[edge]), edge)).toBeCloseTo(base * spacing, 2);
    }
  }
  for (const name of ['Scoped body', 'Regular', 'Body', 'Peer', 'Not a heading', 'Plain block', 'Deep child', 'After switch']) {
    await expect(line(name)).toHaveCSS('font-size', `${base}px`);
    await expect(line(name)).toHaveCSS('font-weight', '400');
    await expect(line(name)).toHaveCSS('padding-top', '0px');
  }

  // One tab and two spaces keep the same width in headings and regular lines.
  const peerInset = await textInset(line('Peer'));
  expect(await textInset(line('Scoped title'))).toBeCloseTo(peerInset, 1);
  expect(await textInset(line('Subheading'))).toBeCloseTo(peerInset, 1);
  expect(await textInset(line('Body'))).toBeGreaterThan(peerInset);

  // The title keeps its size when it loses a level of descendants.
  await line('Body').click();
  await page.keyboard.press('Shift+Tab');
  await expect(line('Body')).toHaveText(/^  Body$/);
  await expect(title('Title')).toHaveCSS('font-size', `${base * 2}px`);
  await expect(title('Subheading')).toHaveCount(0);
  await expect(line('Subheading')).toHaveCSS('font-size', `${base}px`);
});

test('pretty follows all six HTML heading levels and clamps deeper parents to h6', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1600 });
  await createNote(page, 'heading-levels.txt');
  const editor = page.getByRole('textbox', { name: 'edit heading-levels.txt' });
  // Skipping indentation columns still adds only one actual parent level.
  const indents = [0, 8, 10, 18, 20, 22, 30, 32];
  await editor.fill(['\\pretty', ...indents.map((indent, index) => `${' '.repeat(indent)}Level ${index}`)].join('\n'));
  const base = await editor.evaluate(element => parseFloat(getComputedStyle(element).fontSize));
  const expected = [[2, .67], [1.5, .83], [1.17, 1], [1, 1.33], [.83, 1.67], [.67, 2.33], [.67, 2.33]];
  await expect(editor.locator('.cm-pretty-heading')).toHaveCount(7);
  for (const [index, [size, margin]] of expected.entries()) {
    const line = editor.locator('.cm-line').filter({ hasText: new RegExp(`^\\s*Level ${index}$`) });
    const text = line.locator('.cm-pretty-text');
    expect(await text.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeCloseTo(base * size, 2);
    await expect(text).toHaveCSS('font-weight', '700');
    for (const edge of ['paddingTop', 'paddingBottom'] as const) {
      expect(await line.evaluate((element, edge) => parseFloat(getComputedStyle(element)[edge]), edge)).toBeCloseTo(base * size * margin, 2);
    }
  }

  await toolbar(page, 'exit').click();
  await button(page, '..').click();
  await button(page, 'heading-levels.txt').click();
  const preview = page.locator('.file-preview');
  await expect(preview.locator('.cm-pretty-heading')).toHaveCount(7);
  const previewBase = await preview.locator('.cm-editor').evaluate(element => parseFloat(getComputedStyle(element).fontSize));
  for (const [index, [size, margin]] of expected.entries()) {
    const line = preview.locator('.cm-line').filter({ hasText: new RegExp(`^\\s*Level ${index}$`) });
    expect(await line.locator('.cm-pretty-text').evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeCloseTo(previewBase * size, 2);
    for (const edge of ['paddingTop', 'paddingBottom'] as const) {
      expect(await line.evaluate((element, edge) => parseFloat(getComputedStyle(element)[edge]), edge)).toBeCloseTo(previewBase * size * margin, 2);
    }
  }
});

test('pretty font sizing can be turned off without losing bold headings or spacing', async ({ page }) => {
  await createNote(page, 'fixed-size.txt');
  const editor = page.getByRole('textbox', { name: 'edit fixed-size.txt' });
  const heading = editor.locator('.cm-pretty-heading');
  const title = heading.locator('.cm-pretty-text');
  await page.keyboard.insertText('\\pretty\n  Heading\n    Child');
  const base = await editor.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
  await expect(title).toHaveCSS('font-size', `${base * 2}px`);

  await toolbar(page, 'exit').click();
  await button(page, '..').click();
  await button(page, 'app settings').click(); await button(page, 'text editor').click();
  await button(page, 'pretty font sizing: on').press('Enter');
  await expect(button(page, 'pretty font sizing: off')).toBeVisible();
  await page.reload();
  await button(page, 'fixed-size.txt').click();
  await openEditor(page);
  await expect(title).toHaveCSS('font-size', `${base}px`);
  await expect(title).toHaveCSS('font-weight', '700');
  await expect(heading).toHaveCSS('padding-top', `${base * 1.34}px`);
  await expect(heading).toHaveCSS('padding-bottom', `${base * 1.34}px`);
});

test('pretty margin can be disabled, persists, and stays independent of font sizing', async ({ page }) => {
  await createNote(page, 'compact-pretty.txt');
  const editor = page.getByRole('textbox', { name: 'edit compact-pretty.txt' });
  const headings = editor.locator('.cm-pretty-heading');
  const titles = headings.locator('.cm-pretty-text');
  await page.keyboard.insertText('\\pretty1[\n  Scoped heading\n    Scoped child\n]\n\\pretty\n  Heading\n    Child');
  const base = await editor.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
  await expect(headings).toHaveCount(2);
  for (const heading of await headings.all()) {
    await expect(heading).toHaveCSS('padding-top', `${base * 1.34}px`);
  }

  const settings = async () => {
    await toolbar(page, 'exit').click();
    await button(page, '..').click();
    await button(page, 'app settings').click(); await button(page, 'text editor').click();
  };
  const reopen = async () => {
    await button(page, 'close app settings').click();
    await button(page, 'compact-pretty.txt').click();
    await openEditor(page);
    await expect(headings).toHaveCount(2);
  };
  await settings();
  await button(page, 'pretty margin: on').press('Enter');
  await expect(button(page, 'pretty margin: off')).toBeVisible();
  await page.reload();
  await button(page, 'app settings').click(); await button(page, 'text editor').click();
  await expect(button(page, 'pretty margin: off')).toBeVisible();
  await reopen();
  for (const heading of await headings.all()) {
    await expect(heading).toHaveCSS('padding-top', '0px');
    await expect(heading).toHaveCSS('padding-bottom', '0px');
  }
  for (const title of await titles.all()) {
    await expect(title).toHaveCSS('font-size', `${base * 2}px`);
    await expect(title).toHaveCSS('font-weight', '700');
  }

  await settings();
  await button(page, 'pretty font sizing: on').click();
  await reopen();
  for (const heading of await headings.all()) {
    await expect(heading).toHaveCSS('padding-top', '0px');
    await expect(heading).toHaveCSS('padding-bottom', '0px');
  }
  for (const title of await titles.all()) await expect(title).toHaveCSS('font-size', `${base}px`);

  await settings();
  await button(page, 'pretty margin: off').click();
  await reopen();
  for (const heading of await headings.all()) {
    await expect(heading).toHaveCSS('padding-top', `${base * 1.34}px`);
    await expect(heading).toHaveCSS('padding-bottom', `${base * 1.34}px`);
  }
  for (const title of await titles.all()) {
    await expect(title).toHaveCSS('font-size', `${base}px`);
    await expect(title).toHaveCSS('font-weight', '700');
  }
});

test('brush inserts a movable SVG page, swaps the inline toolbar, and saves an exact drawing extent', async ({ page }) => {
  await page.setViewportSize({ width: 1050, height: 1500 });
  await createNote(page, 'sketch.txt');
  const editor = page.getByRole('textbox', { name: 'edit sketch.txt' });
  await page.keyboard.insertText('before');
  await toolbar(page, 'brush').hover();
  await expect(toolbar(page, 'brush').getByText('Command+B · SVG', { exact: true })).toBeVisible();
  await page.keyboard.press('Meta+b');
  await page.getByRole('group', { name: 'drawing toolbar' }).getByRole('button', { name: 'exit', exact: true }).click();
  // Exiting puts the cursor at the end of the page command, which shows its source while selected.
  await expect(editor.locator('.cm-line', { hasText: /^\\svgpage\[drawing-[^\]]+\]$/ })).toBeVisible();
  await page.keyboard.insertText('|');
  await expect(editor.locator('.cm-line', { hasText: /^\\svgpage\[drawing-[^\]]+\]\|$/ })).toBeVisible();
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('after');
  const preview = page.getByRole('button', { name: /^edit drawing drawing-/ });
  await expect(preview).toBeVisible();
  const name = (await preview.getAttribute('aria-label'))!.slice('edit drawing '.length);
  // The page directive renders as a widget, not a .cm-line. Inserting it also added a newline
  // after the directive; Enter at the directive's end opens a line before that one.
  await expect(editor.locator('.cm-line')).toHaveText(['before', 'after', '']);
  // The drawing is its own file from the start, so the regular editor can open it.
  expect((await storedGraph(page)).sources.map((source) => source.name).sort()).toEqual([name, 'sketch.txt'].sort());

  await preview.click();
  const tools = page.getByRole('group', { name: 'drawing toolbar' });
  const canvas = page.getByRole('img', { name: `drawing canvas for ${name}` });
  const count = async () => (await pageStrokes(canvas)).length;
  const pageSize = () => canvas.evaluate((node) => (node as unknown as { visualEditor: { height: number } }).visualEditor.height);
  await expect(tools).toBeVisible();
  await expect(page.getByRole('group', { name: 'editor toolbar' })).toHaveCount(0);
  // The page takes the note's place while it is drawn on.
  await expect(editor).toBeHidden();
  const box = (await canvas.boundingBox())!;
  const pageHeight = await pageSize();
  const track = () => page.locator('.page-track').evaluate((node) => parseFloat((node as HTMLElement).style.height));
  expect(await track()).toBeCloseTo(box.width * pageHeight / 1024, 0);
  // Drawing near the bottom grows the page.
  await drawOnPage(page, canvas, [[40, 50], [100, pageHeight - 10]]);
  await expect.poll(count).toBe(1);
  await expect.poll(pageSize).toBeGreaterThan(pageHeight);
  await expect.poll(track).toBeGreaterThan(box.width * pageHeight / 1024);

  await page.keyboard.press('Meta+z');
  await expect.poll(count).toBe(0);
  await page.keyboard.press('Meta+Shift+z');
  await expect.poll(count).toBe(1);
  await tools.getByRole('button', { name: 'eraser' }).click();
  await drawOnPage(page, canvas, [[38, 50], [42, 52]]);
  await expect.poll(count).toBe(0);
  await tools.getByRole('button', { name: 'undo' }).click();
  await expect.poll(count).toBe(1);
  const bottom = await canvas.evaluate((node) => {
    const box = (node as unknown as { visualEditor: { layers: { vector?: { bounds(): { y: number; height: number } } }[] } }).visualEditor.layers[0].vector!.bounds();
    return Math.ceil(box.y + box.height);
  });
  await forceSave(page);
  await expect.poll(async () => (await storedGraph(page)).sources.some((source) => source.name === name)).toBe(true);
  await tools.getByRole('button', { name: 'exit', exact: true }).click();
  await expect(toolbar(page, 'brush')).toBeVisible();
  await expect(editor).toBeEditable();
  await expect(tools).toHaveCount(0);
  // Exit leaves the cursor on the page command, which shows its source; leave that line.
  await expect(editor).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(preview.locator('svg > path')).toHaveCount(1);
  await preview.click();
  await expect(tools).toHaveCount(1);
  await tools.getByRole('button', { name: 'exit', exact: true }).click();
  await expect(tools).toHaveCount(0);
  await expect(editor).toBeEditable();
  await expect(editor).toBeFocused();
  await page.keyboard.press('ArrowDown');
  // The preview is as tall as the drawing, not the page left below it for drawing.
  const previewBox = (await preview.locator('svg').boundingBox())!;
  expect(previewBox.height).toBeCloseTo(previewBox.width * bottom / 1024, 0);

  // Move the directive as source text, and keep text after it.
  await editor.fill(`after\n\\svgpage[${name}]\nbefore`);
  await forceSave(page);
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  const graph = await storedGraph(page);
  const note = graph.sources.find((source) => source.name === 'sketch.txt')!;
  const drawing = graph.sources.find((source) => source.name === name)!;
  expect(drawing.uri?.slice(0, drawing.uri.lastIndexOf('/'))).toBe(note.uri?.slice(0, note.uri.lastIndexOf('/')));
  expect(graph.links[JSON.stringify([note.id])]).toEqual([JSON.stringify([drawing.id])]);
  const svg = await page.evaluate(async ({ uri, name }) => {
    let folder = await navigator.storage.getDirectory();
    for (const part of new URL(uri!).pathname.split('/').filter(Boolean).slice(0, -1).map(decodeURIComponent)) {
      // The opfs URI's host is the first path component.
      if (part === 'documents') folder = await folder.getDirectoryHandle('notework');
      folder = await folder.getDirectoryHandle(part);
    }
    return (await (await folder.getFileHandle(name)).getFile()).text();
  }, drawing);
  expect(svg).toContain('data-visual-vector="1"');
  expect(svg).toContain(`height="${bottom}"`);
  expect(fileStrokes(svg)).toHaveLength(1);

  await page.reload();
  await button(page, 'sketch.txt').click();
  await expect(button(page, name)).toBeVisible();
  await openEditor(page);
  await expect(preview.locator('svg > path')).toHaveCount(1);
  await expect(editor.locator('.cm-line').first()).toHaveText('after');
  await expect(editor.locator('.cm-line').last()).toHaveText('before');
  await toolbar(page, 'exit').click();
  await button(page, name).click();
  await openEditor(page);
  await expect.poll(count).toBe(1);
  await expect(editor).toHaveCount(0);
  await tools.getByRole('button', { name: 'exit', exact: true }).click();
  await expect(button(page, 'open')).toBeVisible();
  await expect(page.getByRole('heading', { name })).toBeVisible();
});

test('saving a drawing for a machine note creates and edits a real local SVG sibling', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'Documents/').click();
  await button(page, 'readme.txt').click();
  await openEditor(page);
  await page.keyboard.press('ControlOrMeta+End');
  await insertDrawing(page);
  const preview = page.getByRole('button', { name: /^edit drawing drawing-/ });
  const name = (await preview.getAttribute('aria-label'))!.slice('edit drawing '.length);
  await forceSave(page);
  await expect(page.getByText('saved on your computer', { exact: true })).toBeVisible();
  const svg = await page.evaluate(async (name) => {
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle('Documents');
    return (await (await folder.getFileHandle(name)).getFile()).text();
  }, name);
  expect(svg).toContain('height="1"');
  expect(fileStrokes(svg)).toHaveLength(0);
  await toolbar(page, 'exit').click();
  await expect(button(page, name)).toBeVisible();
  await button(page, name).click(); await openEditor(page);
  const canvas = page.getByRole('img', { name: 'drawing canvas for ' + name });
  await expect(canvas).toBeVisible();
  await drawOnPage(page, canvas, [[40, 40], [150, 100]]);
  const tools = page.getByRole('group', { name: 'drawing toolbar' });
  await forceSave(page);
  await tools.getByRole('button', { name: 'exit', exact: true }).click();
  await button(page, '..').click();
  await expect(button(page, 'readme.txt')).toBeVisible();
  await expect(button(page, name)).toBeVisible();
  await page.reload(); await button(page, 'Documents/').click();
  await button(page, name).click(); await openEditor(page);
  await expect.poll(async () => (await pageStrokes(canvas)).length).toBe(1);
  const graph = await storedGraph(page);
  expect(graph.sources.map((source) => [source.name, source.storage])).toEqual([['Documents', 'local']]);
});

test('Vim j and k land on SVG directives and let you edit them', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('notework:vim-mode', 'true'));
  await page.reload();
  await createNote(page, 'vim-sketch.txt');
  await page.keyboard.press('i');
  await page.keyboard.insertText('before\n\\svgpage[sketch.svg]\nafter');
  await page.keyboard.press('Escape');
  const editor = page.getByRole('textbox', { name: 'edit vim-sketch.txt' });
  const preview = page.getByRole('button', { name: 'edit drawing sketch.svg' });
  await expect(preview).toBeVisible();
  await page.keyboard.press('k');
  await expect(preview).toHaveCount(0);
  await expect(editor.locator('.cm-line').nth(1)).toHaveText('\\svgpage[sketch.svg]');
  await page.keyboard.press('k');
  await expect(preview).toBeVisible();
  await page.keyboard.press('j');
  await expect(preview).toHaveCount(0);
  await page.keyboard.type('0ix');
  await page.keyboard.press('Escape');
  await expect(editor.locator('.cm-line').nth(1)).toHaveText('x\\svgpage[sketch.svg]');
});

test('Vim j/k and arrows reveal page directives as editable text, including deletion', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('notework:vim-mode', 'true'));
  await page.reload();
  await createNote(page, 'vim-page.txt');
  const editor = page.getByRole('textbox', { name: 'edit vim-page.txt' });
  await expect(editor).toBeFocused();
  await page.keyboard.press('i');
  await page.keyboard.insertText('before\n\\page[embedded.txt]\nafter');
  await page.keyboard.press('Escape');
  const preview = page.locator('.editor-container > .cm-editor > .cm-scroller > .cm-content > .page-reference');
  await expect(preview).toHaveCount(1);
  await page.keyboard.press('k');
  await expect(preview).toHaveCount(0);
  await expect(editor.locator('.cm-line').nth(1)).toHaveText('\\page[embedded.txt]');
  await page.keyboard.press('k');
  await expect(preview).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  await expect(preview).toHaveCount(0);
  await page.keyboard.type('0ix');
  await page.keyboard.press('Escape');
  await expect(editor.locator('.cm-line').nth(1)).toHaveText('x\\page[embedded.txt]');
  await page.keyboard.type('dd');
  await expect(editor.locator('.cm-line')).toHaveText(['before', 'after']);
});

test('configure deletes local files and folders through their physical parent handles', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'Documents/').click();
  await button(page, 'readme.txt').click(); await button(page, 'configure file').click();
  await expect(button(page, 'delete this file')).toBeEnabled();
  await button(page, 'delete this file').click();
  let dialog = page.getByRole('dialog', { name: 'delete readme.txt?' });
  await dialog.getByRole('button', { name: 'cancel' }).click();
  await expect(button(page, 'open')).toBeVisible();
  await button(page, 'configure file').click();
  await button(page, 'delete this file').click();
  await dialog.getByRole('button', { name: 'delete file' }).click();
  await expect(page.getByRole('heading', { name: 'Documents/', exact: true })).toBeVisible();
  await expect(button(page, 'readme.txt')).toHaveCount(0);
  expect(await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const documents = await root.getDirectoryHandle('Documents');
    return documents.getFileHandle('readme.txt').then(() => false, (error: DOMException) => error.name === 'NotFoundError');
  })).toBe(true);

  await button(page, 'Adobe/').click(); await button(page, 'configure folder').click();
  await expect(button(page, 'delete this folder')).toBeEnabled();
  await button(page, 'delete this folder').click();
  dialog = page.getByRole('dialog', { name: 'delete Adobe?' });
  await dialog.getByRole('button', { name: 'delete folder' }).click();
  await expect(page.getByRole('heading', { name: 'Documents/', exact: true })).toBeVisible();
  await expect(button(page, 'Adobe/')).toHaveCount(0);
  expect(await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const documents = await root.getDirectoryHandle('Documents');
    return documents.getDirectoryHandle('Adobe').then(() => false, (error: DOMException) => error.name === 'NotFoundError');
  })).toBe(true);
  expect((await storedGraph(page)).sources.map((source) => source.name)).toEqual(['Documents']);
});

test('a directly connected local file retains its parent across reload and can be deleted', async ({ page }) => {
  await button(page, 'app settings').click(); await chooseFile(page);
  await page.reload(); await button(page, 'outside.txt').click(); await button(page, 'configure file').click();
  await expect(button(page, 'delete this file')).toBeEnabled();
  await page.evaluate(() => localStorage.setItem('test-deny-write', 'yes'));
  await button(page, 'delete this file').click();
  let dialog = page.getByRole('dialog', { name: 'delete outside.txt?' });
  await dialog.getByRole('button', { name: 'delete file' }).click();
  await expect(page.getByRole('alert')).toContainText('write permission was not granted');
  await expect(button(page, 'open')).toBeVisible();
  expect((await storedGraph(page)).sources.map((source) => source.name)).toEqual(['outside.txt']);
  await page.evaluate(() => localStorage.removeItem('test-deny-write'));
  await button(page, 'configure file').click();
  await button(page, 'delete this file').click();
  dialog = page.getByRole('dialog', { name: 'delete outside.txt?' });
  await dialog.getByRole('button', { name: 'delete file' }).click();
  await expect(button(page, 'app settings')).toBeVisible();
  expect(await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    return root.getFileHandle('outside.txt').then(() => false, (error: DOMException) => error.name === 'NotFoundError');
  })).toBe(true);
  await expect.poll(async () => (await storedGraph(page)).sources).toEqual([]);
});

test('a directly connected local folder can be recursively deleted after reload', async ({ page }) => {
  await connectDocuments(page);
  await page.reload(); await button(page, 'Documents/').click(); await button(page, 'configure folder').click();
  await expect(button(page, 'delete this folder')).toBeEnabled();
  await button(page, 'delete this folder').click();
  await page.getByRole('dialog', { name: 'delete Documents?' }).getByRole('button', { name: 'delete folder' }).click();
  await expect(page.getByRole('heading', { name: 'home', exact: true })).toBeVisible();
  await expect(button(page, 'Documents/')).toHaveCount(0);
  expect(await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle('Documents').then(() => false, (error: DOMException) => error.name === 'NotFoundError');
  })).toBe(true);
  const graph = await storedGraph(page);
  expect(graph.sources).toEqual([]); expect(graph.roots).toEqual([]);
  expect(Object.values(graph.links).flat()).toEqual([]);
});

test('configure deletes browser files after confirmation', async ({ page }) => {
  await createNote(page, 'delete-me.txt');
  await toolbar(page, 'exit').click();
  await button(page, 'configure file').click();
  await button(page, 'delete this file').click();
  const dialog = page.getByRole('dialog', { name: 'delete delete-me.txt?' });
  await dialog.getByRole('button', { name: 'cancel' }).click();
  await expect(button(page, 'open')).toBeVisible();
  await button(page, 'configure file').click();
  await button(page, 'delete this file').click();
  await dialog.getByRole('button', { name: 'delete file' }).click();
  await expect(button(page, 'app settings')).toBeVisible();
  await expect(button(page, 'delete-me.txt')).toHaveCount(0);
  await expect.poll(async () => (await storedGraph(page)).sources).toEqual([]);
});

test('configure recursively deletes a browser folder and prunes descendant links', async ({ page }) => {
  await createNote(page, 'keep.txt');
  await toolbar(page, 'exit').click();
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const app = await root.getDirectoryHandle('notework');
    const documents = await app.getDirectoryHandle('documents');
    const folder = await documents.getDirectoryHandle('delete-folder', { create: true });
    const nested = await folder.getDirectoryHandle('nested', { create: true });
    await nested.getFileHandle('child.txt', { create: true });
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('notework', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('workspace', 'readwrite');
      const store = tx.objectStore('workspace');
      const request = store.get('current');
      request.onsuccess = () => {
        const data: WorkspaceData = request.result;
        data.links[data.rootIds[0]] = [JSON.stringify(['folder', 'nested', 'child.txt'])];
        data.sources.push({ id: 'folder', storage: 'browser', uri: 'opfs://notework/documents/delete-folder', handle: folder as unknown as WorkspaceData['sources'][number]['handle'] });
        data.rootIds.push(JSON.stringify(['folder']));
        store.put(data, 'current');
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.reload();
  await button(page, 'delete-folder/').click();
  await expect(button(page, 'nested/')).toBeVisible();
  await button(page, 'configure folder').click();
  await button(page, 'delete this folder').click();
  await page.getByRole('dialog', { name: 'delete delete-folder?' }).getByRole('button', { name: 'delete folder' }).click();
  await expect(button(page, 'app settings')).toBeVisible();
  await expect(button(page, 'delete-folder/')).toHaveCount(0);
  await expect.poll(async () => Object.values((await storedGraph(page)).links).flat()).toEqual([]);
  expect(await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const app = await root.getDirectoryHandle('notework');
    const documents = await app.getDirectoryHandle('documents');
    return documents.getDirectoryHandle('delete-folder').then(() => false, (error: DOMException) => error.name === 'NotFoundError');
  })).toBe(true);
});

for (const storage of ['browser', 'local'] as const) {
  test(`page folder creation in ${storage} storage creates its main text file and opens the folder`, async ({ page }) => {
    if (storage === 'local') { await connectDocuments(page); await button(page, 'Documents/').click(); }
    await startCreate(page);
    await expect(page.locator('.creation-option').first().locator('[data-action]')).toHaveAttribute('data-action', 'create page folder');
    const name = page.getByLabel('name', { exact: true });
    await expect(button(page, 'create page folder')).toBeDisabled();
    // The main file is always .main.ntw, so only the folder name's own limit applies.
    await name.fill('x'.repeat(255));
    await expect(button(page, 'create page folder')).toBeEnabled();
    await name.fill(' math.2999\b ');
    await expect(name).toHaveValue(' math.2999 ');
    const parent = storage === 'local' ? 'Documents' : 'home';
    await expect(page.locator('.creation-option').filter({ has: button(page, 'create page folder') })
      .getByLabel('path for page text file', { exact: true })).toHaveText(`${parent}/math.2999/.main.ntw`);
    await button(page, 'create page folder').click();
    await expect(page.getByRole('heading', { name: 'math.2999/', exact: true })).toBeVisible();
    const main = page.locator('.file-navigation-row').filter({ has: button(page, '.main.ntw') });
    await expect(main).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'edit .main.ntw' })).toHaveCount(0);
    await main.locator('[data-action="open"] button').click();
    const editor = page.getByRole('textbox', { name: 'edit .main.ntw', exact: true });
    await expect(editor).toBeFocused();
    await expect(editor).toHaveText('');
    await editor.fill('Page folder content'); await forceSave(page);
    await toolbar(page, 'exit').click();
    await button(page, '..').click();
    // Nested page folders inherit the same storage source.
    await startCreate(page); await name.fill('child'); await button(page, 'create page folder').click();
    await expect(page.getByRole('heading', { name: 'child/', exact: true })).toBeVisible();
    await expect(button(page, '.main.ntw')).toBeVisible();
    const graph = await storedGraph(page);
    expect(graph.sources.every((source) => source.storage === storage)).toBe(true);
    await page.reload();
    await button(page, storage === 'local' ? 'Documents/' : 'math.2999/').click();
    if (storage === 'local') await button(page, 'math.2999/').click();
    await button(page, '.main.ntw').click(); await openEditor(page);
    await expect(editor).toHaveText('Page folder content');
  });
}

test('page folder creation does not overwrite duplicates and removes incomplete folders on failure', async ({ page }) => {
  await connectDocuments(page); await button(page, 'Documents/').click();
  await startCreate(page);
  const name = page.getByLabel('name', { exact: true });
  await name.fill('Adobe'); await button(page, 'create page folder').click();
  await expect(page.getByRole('alert')).toContainText('already exists');
  expect(await page.evaluate(async () => {
    const folder = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('Documents')).getDirectoryHandle('Adobe');
    return folder.getFileHandle('.main.ntw').then(() => true, () => false);
  })).toBe(false);
  await page.evaluate(() => {
    const createWritable = FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = function(options) {
      // Every page folder's main file has the same name; fail only while creating `broken`.
      if (this.name === '.main.ntw' && (window as unknown as { failMain?: boolean }).failMain) return Promise.reject(new Error('Main file write failed'));
      return createWritable.call(this, options);
    };
    (window as unknown as { failMain?: boolean }).failMain = true;
  });
  await name.fill('broken'); await button(page, 'create page folder').click();
  await expect(page.getByRole('alert')).toContainText('Main file write failed');
  expect(await page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('Documents');
    return folder.getDirectoryHandle('broken').then(() => true, () => false);
  })).toBe(false);
  await page.evaluate(() => { (window as unknown as { failMain?: boolean }).failMain = false; });
  await name.fill('working'); await button(page, 'create page folder').click();
  await expect(page.getByRole('heading', { name: 'working/', exact: true })).toBeVisible();
  await expect(button(page, '.main.ntw')).toBeVisible();
});

test('folder creation previews paths and opens new folders, text files, and SVG states', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'Documents/').click();
  // Read the shortcut only after the folder has opened and assigned its own keys.
  await expect(page.getByRole('heading', { name: 'Documents/', exact: true })).toBeVisible();
  await pressShortcut(page, button(page, '+ file/folder'));
  await expect(page.getByRole('navigation', { name: 'state navigation' })).toHaveCount(0);
  await expect(button(page, 'create folder')).toBeDisabled();
  const name = page.getByLabel('name', { exact: true });
  await name.fill('Research');
  await expect(page.getByLabel('path for folder', { exact: true })).toHaveText('Documents/Research/');
  await expect(page.getByLabel('path for svg file', { exact: true })).toHaveText('Documents/Research.svg');
  await button(page, 'create folder').click();
  await expect(page.getByRole('heading', { name: 'Research/', exact: true })).toBeVisible();
  await button(page, '..').click();
  await expect(button(page, 'Research/')).toBeVisible();
  await button(page, 'Research/').click();

  await startCreate(page);
  await name.fill('notes.txt');
  await expect(page.getByLabel('path for text file', { exact: true })).toHaveText('Documents/Research/notes.txt');
  await button(page, 'create text file').click();
  await expect(page.getByRole('heading', { name: 'notes.txt', exact: true })).toBeVisible();
  await openEditor(page);
  await expect(page.getByRole('textbox', { name: 'edit notes.txt' })).toBeFocused();
  await page.keyboard.insertText('A new note');
  await forceSave(page);
  await expect(page.getByText('saved on your computer', { exact: true })).toBeVisible();
  await toolbar(page, 'exit').click();
  await button(page, '..').click();

  await startCreate(page);
  await name.fill('diagram');
  await button(page, 'create svg file').click();
  await expect(page.getByRole('heading', { name: 'diagram.svg', exact: true })).toBeVisible();
  await openEditor(page);
  await expect(page.getByRole('group', { name: 'drawing toolbar' })).toBeVisible();
  await expect(page.getByRole('img', { name: 'drawing canvas for diagram.svg' })).toBeVisible();
  await page.getByRole('group', { name: 'drawing toolbar' }).getByRole('button', { name: 'exit', exact: true }).click();
  await button(page, '..').click();
  await expect(button(page, 'notes.txt')).toBeVisible();
  await expect(button(page, 'diagram.svg')).toBeVisible();
  const diagramRow = page.locator('.file-navigation-row').filter({ has: button(page, 'diagram.svg') });
  expect(await diagramRow.locator(':scope > [data-action]').evaluateAll((actions) =>
    actions.map((action) => action.getAttribute('data-action')))).toEqual(['open', 'child: diagram.svg']);
  await diagramRow.locator('[data-action="open"] button').click();
  await expect(page.getByRole('group', { name: 'drawing toolbar' })).toBeVisible();
  await page.getByRole('group', { name: 'drawing toolbar' }).getByRole('button', { name: 'exit', exact: true }).click();
  await button(page, '..').click();
  expect(await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const documents = await root.getDirectoryHandle('Documents');
    const research = await documents.getDirectoryHandle('Research');
    return (await (await research.getFileHandle('notes.txt')).getFile()).text();
  })).toBe('A new note');
  await page.reload();
  await button(page, 'Documents/').click();
  await button(page, 'Research/').click();
  await button(page, 'notes.txt').click();
  await openEditor(page);
  await expect(page.getByRole('textbox', { name: 'edit notes.txt' })).toHaveText('A new note');
});

test('creation rejects invalid and duplicate names without overwriting existing resources', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'Documents/').click();
  await startCreate(page);
  const name = page.getByLabel('name', { exact: true });
  for (const invalid of ['..', 'one/two', '.git']) {
    await name.fill(invalid);
    await expect(button(page, 'create folder')).toBeDisabled();
  }
  await name.fill('readme.txt');
  await button(page, 'create text file').click();
  await expect(page.getByRole('alert')).toContainText('already exists');
  await name.fill('Cancelled');
  await button(page, 'cancel creation').click();
  await expect(button(page, 'Cancelled/')).toHaveCount(0);
  await expect(button(page, 'readme.txt')).toBeVisible();
});

test('Safari-style non-cloneable OPFS handles support creation, rename, save, and reload', async ({ page }) => {
  await page.addInitScript(() => {
    const hasHandle = (value: unknown, seen = new Set<unknown>()): boolean => {
      if (!value || typeof value !== 'object' || seen.has(value)) return false;
      if (value instanceof FileSystemHandle) return true;
      seen.add(value);
      return Object.values(value).some((item) => hasHandle(item, seen));
    };
    const clone = window.structuredClone.bind(window);
    window.structuredClone = (value, options) => {
      if (hasHandle(value)) throw new DOMException('The object can not be cloned', 'DataCloneError');
      return clone(value, options);
    };
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, key) {
      if (hasHandle(value)) throw new DOMException('The object can not be cloned', 'DataCloneError');
      return put.call(this, value, key);
    };
    window.showDirectoryPicker = undefined;
  });
  await page.reload();
  await createNote(page, 'ipad-first.txt');
  await page.keyboard.insertText('iPad notes');
  await forceSave(page);
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  await toolbar(page, 'exit').click();
  await button(page, '..').click();
  await createNote(page, 'ipad-second.txt'); // Also exercises metadata snapshots with live handles.
  await toolbar(page, 'exit').click();
  await page.reload();
  await button(page, 'ipad-first.txt').click();
  await openEditor(page);
  await expect(page.getByRole('textbox', { name: 'edit ipad-first.txt' })).toHaveText('iPad notes');
  await toolbar(page, 'exit').click();
  await button(page, 'configure file').click();
  await button(page, 'rename').click();
  await page.getByRole('dialog').getByRole('textbox').fill('ipad-renamed.txt');
  await page.getByRole('dialog').getByRole('button', { name: 'rename and update links', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'ipad-renamed.txt' })).toBeVisible();
  await page.reload();
  await expect(button(page, 'ipad-renamed.txt')).toBeVisible();
  await expect(button(page, 'ipad-second.txt')).toBeVisible();
});

test('folder configuration rename moves descendants and rewrites links through root and nested renames', async ({ page }) => {
  await startCreate(page);
  await page.getByLabel('name', { exact: true }).fill('Project');
  await button(page, 'create folder').click();
  await startCreate(page);
  await page.getByLabel('name', { exact: true }).fill('Nested');
  await button(page, 'create folder').click();
  await startCreate(page);
  await page.getByLabel('name', { exact: true }).fill('note.txt');
  await button(page, 'create text file').click();
  await openEditor(page);
  const note = page.getByRole('textbox', { name: 'edit note.txt' });
  await expect(note).toBeVisible();
  await note.fill('Keep this content');
  await forceSave(page);
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  await toolbar(page, 'exit').click();
  await button(page, '..').click(); // Nested
  await button(page, '..').click(); // Project
  await button(page, '..').click(); // Home
  await createNote(page, 'index.txt');
  const index = page.getByRole('textbox', { name: 'edit index.txt' });
  await index.fill('[[Project/Nested/note.txt]]');
  await forceSave(page);
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  await expect(toolbar(page, 'rename')).toHaveCount(0);
  await toolbar(page, 'exit').click();
  await button(page, '..').click();
  await button(page, 'Project/').click();
  await button(page, 'configure folder').click();
  await button(page, 'rename').click();
  const dialog = page.getByRole('dialog', { name: 'rename folder' });
  await dialog.getByRole('textbox').fill('Renamed');
  await dialog.getByRole('button', { name: 'rename and update links' }).click();
  await expect(page.getByRole('heading', { name: 'Renamed/', exact: true })).toBeVisible();
  await button(page, 'Nested/').click();
  await button(page, 'configure folder').click();
  await button(page, 'rename').click();
  await dialog.getByRole('textbox').fill('Child');
  await dialog.getByRole('button', { name: 'rename and update links' }).click();
  await expect(page.getByRole('heading', { name: 'Child/', exact: true })).toBeVisible();
  await button(page, 'note.txt').click();
  await openEditor(page);
  await expect(note).toHaveText('Keep this content');
  await page.reload();
  await button(page, 'index.txt').click();
  await expect(button(page, 'note.txt')).toBeVisible();
  await openEditor(page);
  await expect(index).toHaveText('[[Renamed/Child/note.txt]]');
  await toolbar(page, 'exit').click();
  await button(page, 'note.txt').click();
  await expect(page.getByRole('heading', { name: 'note.txt', exact: true })).toBeVisible();
  await button(page, '..').click();
  await expect(page.getByRole('heading', { name: 'Child/', exact: true })).toBeVisible();
});

test('machine folder rename requests permission and updates all descendant navigation', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'Documents/').click();
  await button(page, 'Adobe/').click();
  await button(page, 'configure folder').click();
  await button(page, 'rename').click();
  const dialog = page.getByRole('dialog', { name: 'rename folder' });
  await dialog.getByRole('textbox').fill('Sketches');
  await page.evaluate(() => localStorage.setItem('test-deny-write', 'yes'));
  await dialog.getByRole('button', { name: 'rename and update links' }).click();
  await expect(dialog.getByRole('alert')).toContainText('write permission was not granted');
  await page.evaluate(() => localStorage.removeItem('test-deny-write'));
  await dialog.getByRole('button', { name: 'rename and update links' }).click();
  await expect(page.getByRole('heading', { name: 'Sketches/', exact: true })).toBeVisible();
  await button(page, 'notes.txt').click();
  await openEditor(page);
  await expect(page.getByRole('textbox', { name: 'edit notes.txt' })).toHaveText('A nested note about semantic roles.');
  await page.reload();
  await button(page, 'Documents/').click();
  await expect(button(page, 'Adobe/')).toHaveCount(0);
  await button(page, 'Sketches/').click();
  await expect(button(page, 'notes.txt')).toBeVisible();
});

test('SVG rename in configuration updates the inline directive and its graph target', async ({ page }) => {
  await createNote(page, 'drawing-note.txt');
  const editor = page.getByRole('textbox', { name: 'edit drawing-note.txt' });
  await editor.fill('\\svgpage[ink.svg]\nText below');
  await forceSave(page);
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  await toolbar(page, 'exit').click();
  await button(page, 'ink.svg').click();
  await button(page, 'configure file').click();
  await button(page, 'rename').click();
  const dialog = page.getByRole('dialog', { name: 'rename file' });
  await dialog.getByRole('textbox').fill('renamed.svg');
  await dialog.getByRole('button', { name: 'rename and update links' }).click();
  await expect(page.getByRole('heading', { name: 'renamed.svg', exact: true })).toBeVisible();
  await page.reload();
  await button(page, 'drawing-note.txt').click();
  await expect(button(page, 'ink.svg')).toHaveCount(0);
  await button(page, 'open').click();
  await expect(editor.locator('.cm-line').last()).toHaveText('Text below');
  await editor.press('ControlOrMeta+End');
  await expect(page.getByRole('button', { name: 'edit drawing renamed.svg' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'edit drawing ink.svg' })).toHaveCount(0);
  await expect(editor.locator('.cm-line').last()).toHaveText('Text below');
});

test('SVG page references resolve and rename drawings across folders and storage sources', async ({ page }) => {
  await startCreate(page);
  await page.getByLabel('name', { exact: true }).fill('Art');
  await button(page, 'create folder').click();
  await startCreate(page);
  await page.getByLabel('name', { exact: true }).fill('shared');
  await button(page, 'create svg file').click();
  await openEditor(page);
  const canvas = page.getByRole('img', { name: 'drawing canvas for shared.svg' });
  await drawOnPage(page, canvas, [[40, 40], [180, 100]]);
  await forceSave(page);
  await page.getByRole('group', { name: 'drawing toolbar' }).getByRole('button', { name: 'exit', exact: true }).click();
  await button(page, 'home').click();

  await connectDocuments(page);
  await button(page, 'Documents/').click(); await button(page, 'readme.txt').click(); await openEditor(page);
  const editor = page.getByRole('textbox', { name: 'edit readme.txt' });
  await editor.fill('before\n');
  await page.keyboard.type('\\svgpage[shared');
  await expect(page.getByRole('option', { name: /^shared\.svg/ })).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.insertText('\nafter');
  const preview = page.getByRole('button', { name: 'edit drawing Art/shared.svg', exact: true });
  await expect(preview.locator('svg > path')).toHaveCount(1);
  await forceSave(page);
  await expect(page.getByText('saved on your computer', { exact: true })).toBeVisible();
  const graph = await storedGraph(page);
  const documents = graph.sources.find((source) => source.name === 'Documents')!;
  const art = graph.sources.find((source) => source.name === 'Art')!;
  const noteId = JSON.stringify([documents.id, 'readme.txt']);
  const drawingId = JSON.stringify([art.id, 'shared.svg']);
  expect(graph.wiki?.[noteId]?.['Art/shared.svg']).toBe(drawingId);
  expect(graph.links[noteId]).toContain(drawingId);
  expect(await page.evaluate(async () => {
    const documents = await (await navigator.storage.getDirectory()).getDirectoryHandle('Documents');
    return documents.getFileHandle('shared.svg').then(() => true, () => false);
  })).toBe(false);

  await toolbar(page, 'exit').click();
  await button(page, 'shared.svg').click();
  await button(page, 'configure file').click(); await button(page, 'rename').click();
  const dialog = page.getByRole('dialog', { name: 'rename file' });
  await dialog.getByRole('textbox').fill('renamed.svg');
  await dialog.getByRole('button', { name: 'rename and update links' }).click();
  await expect(page.getByRole('heading', { name: 'renamed.svg', exact: true })).toBeVisible();

  await page.reload(); await button(page, 'Documents/').click(); await button(page, 'readme.txt').click(); await openEditor(page);
  const renamed = page.getByRole('button', { name: 'edit drawing Art/renamed.svg', exact: true });
  await expect(renamed.locator('svg > path')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'edit drawing Art/shared.svg', exact: true })).toHaveCount(0);
  expect(await page.evaluate(async () => {
    const documents = await (await navigator.storage.getDirectory()).getDirectoryHandle('Documents');
    return (await (await documents.getFileHandle('readme.txt')).getFile()).text();
  })).toContain('\\svgpage[Art/renamed.svg]');
});

test('home is a virtual folder with mixed sources and the shared creation screen', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'app settings').click();
  const settings = page.getByRole('region', { name: 'app settings' });
  await expect(settings.getByText('create document', { exact: true })).toHaveCount(0);
  await expect(settings.locator('[data-action="+ file/folder"]')).toHaveCount(0);
  await expect(page.getByLabel('document name', { exact: true })).toHaveCount(0);
  await button(page, 'close app settings').click();

  await startCreate(page);
  await page.getByLabel('name', { exact: true }).fill('Notebook');
  await expect(page.getByLabel('path for folder', { exact: true })).toHaveText('home/Notebook/');
  await button(page, 'create folder').click();
  await expect(page.getByRole('heading', { name: 'Notebook/', exact: true })).toBeVisible();
  await startCreate(page);
  await page.getByLabel('name', { exact: true }).fill('entry.txt');
  await button(page, 'create text file').click();
  await expect(page.getByRole('heading', { name: 'entry.txt', exact: true })).toBeVisible();
  await button(page, '..').click();
  await expect(page.getByRole('heading', { name: 'Notebook/', exact: true })).toBeVisible();
  await button(page, '..').click();
  await expect(page.getByRole('heading', { name: 'home', exact: true })).toBeVisible();
  await expect(button(page, 'Documents/')).toBeVisible();
  await expect(button(page, 'Notebook/')).toBeVisible();
  const graph = await storedGraph(page);
  expect(graph.sources.map((source) => [source.name, source.storage])).toEqual([
    ['Documents', 'local'], ['Notebook', 'browser']
  ]);
  expect(graph.roots).toHaveLength(2);
  await page.reload();
  await button(page, 'Notebook/').click();
  await expect(button(page, 'entry.txt')).toBeVisible();
  await button(page, '..').click();
  await button(page, 'Documents/').click();
  await expect(button(page, 'Adobe/')).toBeVisible();
});

test('drawing pages preserve geometry through rotation, inline preview, and standalone editing', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  await createNote(page, 'rotation.txt');
  await insertDrawing(page);
  await page.keyboard.insertText('Below the drawing');
  const preview = page.getByRole('button', { name: /^edit drawing drawing-/ });
  const name = (await preview.getAttribute('aria-label'))!.slice('edit drawing '.length);
  await preview.click();
  const canvas = page.getByRole('img', { name: `drawing canvas for ${name}` });
  const tools = page.getByRole('group', { name: 'drawing toolbar' });
  await drawOnPage(page, canvas, [[200, 100], [400, 100], [400, 300], [200, 300], [200, 100]]);
  await expect.poll(async () => (await pageStrokes(canvas)).length).toBe(1);
  const points = await pageStrokes(canvas);
  // The page fills the width and scales evenly, so the square stays square on screen.
  async function squareFits() {
    await expect.poll(async () => {
      const [a, b, c] = await Promise.all([pagePoint(canvas, 200, 100), pagePoint(canvas, 400, 100), pagePoint(canvas, 200, 300)]);
      return Math.abs((b.x - a.x) - (c.y - a.y));
    }).toBeLessThan(.01);
    await expect.poll(async () => (await canvas.boundingBox())!.width - (await page.locator('main.app').boundingBox())!.width).toBeLessThanOrEqual(0);
    const [left, right] = await Promise.all([pagePoint(canvas, 0, 0), pagePoint(canvas, 1024, 0)]);
    expect(right.x - left.x).toBeCloseTo((await canvas.boundingBox())!.width, 0);
  }
  async function previewFits(svg: Locator) {
    const square = (await svg.locator('path').boundingBox())!;
    expect(square.width / square.height).toBeCloseTo(1, 2);
    const box = (await svg.boundingBox())!;
    const model = await svg.evaluate((el) => ({ width: (el as SVGSVGElement).viewBox.baseVal.width, height: (el as SVGSVGElement).viewBox.baseVal.height }));
    expect(box.width / box.height).toBeCloseTo(model.width / model.height, 2);
  }
  for (const viewport of [{ width: 1180, height: 820 }, { width: 2048, height: 1200 }, { width: 820, height: 1180 }]) {
    await page.setViewportSize(viewport);
    await squareFits();
    expect(await pageStrokes(canvas)).toEqual(points);
  }
  await forceSave(page);
  await tools.getByRole('button', { name: 'exit', exact: true }).click();
  // Exit leaves the cursor on the page command, which shows its source; leave that line
  // once the text editor is back.
  await expect(page.getByRole('textbox', { name: 'edit rotation.txt' })).toBeEditable();
  await page.keyboard.press('ArrowDown');
  await forceSave(page);
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  for (const viewport of [{ width: 1180, height: 820 }, { width: 820, height: 1180 }]) {
    await page.setViewportSize(viewport);
    await previewFits(preview.locator('svg'));
  }
  await toolbar(page, 'exit').click();
  await button(page, name).click(); await openEditor(page);
  await expect.poll(() => pageStrokes(canvas)).toEqual(points);
  await page.setViewportSize({ width: 1180, height: 820 });
  await squareFits();
});

test('SVG page lasso traces touch input and moves, resizes, and clears only enclosed strokes', async ({ page, context }) => {
  // One brush slot: with the default four, the toolbar wraps at this width once clear/deselect show, which
  // moves the page under the handle drags below.
  await page.evaluate(() => localStorage.setItem('notework:brush-slot-count', '1')); await page.reload();
  await createNote(page, 'lasso.txt');
  await insertDrawing(page);
  const preview = page.getByRole('button', { name: /^edit drawing drawing-/ });
  await preview.click();
  const tools = page.getByRole('group', { name: 'drawing toolbar' });
  const tool = (name: string) => tools.getByRole('button', { name, exact: true });
  const canvas = page.getByRole('img', { name: /^drawing canvas for / });
  const clear = page.getByRole('button', { name: 'clear selected strokes', exact: true });
  const ants = canvas.locator('.ants');
  await drawOnPage(page, canvas, [[80, 135], [110, 135]]);
  await drawOnPage(page, canvas, [[85, 175], [105, 190]]);
  // Both ends are inside, but the middle crosses the lasso's concave notch.
  await drawOnPage(page, canvas, [[110, 155], [215, 155]]);
  await drawOnPage(page, canvas, [[310, 125], [318, 128]]);
  await expect.poll(async () => (await pageStrokes(canvas)).length).toBe(4);
  const initial = await pageStrokes(canvas);

  await tool('lasso').click();
  await expect(tool('lasso')).toHaveAttribute('aria-pressed', 'true');
  const protocol = await context.newCDPSession(page);
  const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) => {
    const at = await pagePoint(canvas, x, y);
    await protocol.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ id: 1, x: at.x, y: at.y }] });
  };
  await touch('touchStart', 50, 65);
  for (const [x, y] of [[280, 65], [280, 225], [190, 225], [190, 110], [135, 110], [135, 225], [50, 225]]) await touch('touchMove', x, y);
  // The trace shows marching ants while it is drawn.
  await expect(ants.first()).toBeVisible();
  await expect(clear).toHaveCount(0);
  await touch('touchEnd');
  await expect(clear).toBeVisible();
  expect(await pageStrokes(canvas)).toEqual(initial);

  // Dragging inside the selection moves only the selected strokes.
  await drawOnPage(page, canvas, [[90, 150], [120, 172]]);
  await expect.poll(() => pageStrokes(canvas)).not.toEqual(initial);
  const moved = await pageStrokes(canvas);
  const point = (line: string, i: number) => line.split(' ').at(i)!.split(',').map(Number);
  // Moved strokes land on top, after the strokes that stayed.
  expect(moved.slice(0, 2)).toEqual(initial.slice(2));
  for (const [index, line] of moved.slice(2).entries()) {
    const delta = point(line, 0).map((value, i) => value - point(initial[index], 0)[i]);
    expect(delta[0]).toBeCloseTo(30, -1); expect(delta[1]).toBeCloseTo(22, -1);
  }

  // Moving commits and ends the selection, as in visual documents; select the moved strokes again
  // and resize them by a corner handle.
  await drawOnPage(page, canvas, [[100, 148], [152, 148], [152, 225], [100, 225], [100, 148]]);
  await expect(clear).toBeVisible();
  const handle = (await canvas.locator('[data-raster-corner="se"]').boundingBox())!;
  const hx = handle.x + handle.width / 2, hy = handle.y + handle.height / 2;
  await page.mouse.move(hx, hy); await page.mouse.down(); await page.mouse.move(hx + 45, hy + 35, { steps: 4 }); await page.mouse.up();
  await expect.poll(() => pageStrokes(canvas)).not.toEqual(moved);
  const resized = await pageStrokes(canvas);
  const width = (line: string) => point(line, -1)[0] - point(line, 0)[0];
  expect(width(resized[2])).toBeGreaterThan(width(moved[2]));
  expect(resized.slice(0, 2)).toEqual(initial.slice(2));

  // A touch tap on a button ends in a click on real devices, but headless Chromium on Linux
  // does not synthesize that click from CDP touch events, so press the button directly.
  await drawOnPage(page, canvas, [[100, 148], [195, 148], [195, 255], [100, 255], [100, 148]]);
  await clear.click();
  await expect.poll(() => pageStrokes(canvas)).toEqual(initial.slice(2));
  await tool('undo').click();
  await expect.poll(() => pageStrokes(canvas)).toEqual(resized);
  await tool('undo').click();
  await expect.poll(() => pageStrokes(canvas)).toEqual(moved);
  await tool('redo').click();
  await expect.poll(() => pageStrokes(canvas)).toEqual(resized);
  await tool('redo').click();
  await expect.poll(() => pageStrokes(canvas)).toEqual(initial.slice(2));

  // Pen input can create a new selection.
  const pen = async (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', x: number, y: number) => {
    const at = await pagePoint(canvas, x, y);
    await protocol.send('Input.dispatchMouseEvent', { type, pointerType: 'pen', button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, x: at.x, y: at.y });
  };
  await pen('mousePressed', 290, 100);
  for (const [x, y] of [[335, 100], [335, 150], [290, 150]]) await pen('mouseMoved', x, y);
  await pen('mouseReleased', 290, 150);
  await expect(clear).toBeVisible();
  await page.keyboard.press('ControlOrMeta+b');
  await expect(tool('brush')).toHaveAttribute('aria-pressed', 'true');
  await tool('exit').click();
  // Exit leaves the cursor on the page command, which shows its source; leave that line
  // once the text editor is back.
  await expect(page.getByRole('textbox', { name: 'edit lasso.txt' })).toBeEditable();
  await page.keyboard.press('ArrowDown');
  await expect(preview.locator('svg > path')).toHaveCount(2);
});

test('drawing touch gestures undo, redo, pan and zoom; stylus-only mode scrolls fingers but pens always draw', async ({ page, context }) => {
  await page.setViewportSize({ width: 820, height: 620 });
  await startCreate(page);
  await page.getByLabel('name', { exact: true }).fill('gestures.svg');
  await button(page, 'create svg file').click(); await openEditor(page);
  const canvas = page.getByRole('img', { name: 'drawing canvas for gestures.svg' });
  const tools = page.getByRole('group', { name: 'drawing toolbar' });
  const count = async () => (await pageStrokes(canvas)).length;
  await expect(canvas).toBeVisible();
  await drawOnPage(page, canvas, [[40, 50], [100, 400]]);
  await expect.poll(count).toBe(1);
  const protocol = await context.newCDPSession(page);
  const contacts = (count: number, y: number, distance = 40) => Array.from({ length: count }, (_, id) => ({
    id, x: 300 + (id - (count - 1) / 2) * distance, y, radiusX: 5, radiusY: 5, force: 1
  }));
  const tap = async (count: number) => {
    const b = (await canvas.boundingBox())!;
    await protocol.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: contacts(count, b.y + 60) });
    await protocol.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await tap(2); await expect.poll(count).toBe(0);
  await tap(3); await expect.poll(count).toBe(1);
  // Two fingers scroll the page natively.
  const scroller = page.locator('.page-scroller');
  const scrollTop = () => scroller.evaluate((el) => el.scrollTop);
  const beforeScroll = await scrollTop();
  let box = (await canvas.boundingBox())!;
  const y = box.y + 180;
  await protocol.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: contacts(2, y) });
  for (let step = 1; step <= 4; step++) await protocol.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: contacts(2, y - 20 * step) });
  await protocol.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(scrollTop).toBeGreaterThan(beforeScroll);
  await expect.poll(count).toBe(1);
  // Pinching zooms the page out from full width, and spreading snaps it back.
  const zoom = async () => Number(await canvas.getAttribute('data-raster-zoom'));
  const full = await zoom();
  const pinch = async (from: number, to: number) => {
    const top = (await canvas.boundingBox())!.y + 140;
    await protocol.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: contacts(2, top, from) });
    await protocol.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: contacts(2, top, to) });
    await protocol.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await pinch(160, 80);
  await expect.poll(zoom).toBeLessThan(full * .75);
  await pinch(80, 170);
  await expect.poll(zoom).toBeCloseTo(full, 5);
  await expect.poll(count).toBe(1);
  await forceSave(page);
  await tools.getByRole('button', { name: 'exit', exact: true }).click();
  await button(page, '..').click(); await button(page, 'app settings').click(); await button(page, 'image editor').click();
  await button(page, 'draw with only physical stylus: disabled').click();
  await expect(button(page, 'draw with only physical stylus: enabled')).toBeVisible();
  await page.reload();
  await button(page, 'gestures.svg').click(); await openEditor(page);
  await expect(canvas).toHaveCSS('touch-action', 'pan-y');
  await drawOnPage(page, canvas, [[200, 50], [250, 100]]);
  await expect.poll(count).toBe(2);
  // A finger scrolls instead of drawing.
  const scroll = await scrollTop();
  box = (await canvas.boundingBox())!;
  const finger = [{ id: 0, x: box.x + 200, y: box.y + 180 }];
  await protocol.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: finger });
  await protocol.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...finger[0], y: finger[0].y - 100 }] });
  await protocol.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(scrollTop).toBeGreaterThan(scroll);
  await expect.poll(count).toBe(2);
  const pen = async (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', x: number, y: number) => {
    const at = await pagePoint(canvas, x, y);
    await protocol.send('Input.dispatchMouseEvent', { type, pointerType: 'pen', button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, force: 1, x: at.x, y: at.y });
  };
  const penTop = await scroller.evaluate((el, zoom) => el.scrollTop / zoom, await zoom());
  await pen('mousePressed', 300, penTop + 70); await pen('mouseMoved', 350, penTop + 100); await pen('mouseReleased', 350, penTop + 100);
  await expect.poll(count).toBe(3);
  await tools.getByRole('button', { name: 'eraser' }).click();
  await pen('mousePressed', 350, penTop + 100); await pen('mouseReleased', 350, penTop + 100);
  await expect.poll(count).toBe(2);
  // Regression: ISSUE-001 — a physical stylus must draw even while the pan tool is selected.
  // Found by /qa on 2026-12-11
  // Report: .gstack/qa-reports/run-20261212T042013Z/qa-report-svg-gestures-2026-12-11.md
  await tools.getByRole('button', { name: 'brush 1' }).click();
  await tools.getByRole('button', { name: 'editor', exact: true }).click();
  await page.getByRole('button', { name: 'pan', exact: true }).click();
  const penScroll = await scrollTop();
  await pen('mousePressed', 420, penTop + 160); await pen('mouseMoved', 470, penTop + 190); await pen('mouseReleased', 470, penTop + 190);
  await expect.poll(count).toBe(3);
  await expect.poll(scrollTop).toBe(penScroll);
});

test('local creation denial and failed metadata saves leave no child or browser fallback', async ({ page }) => {
  await connectDocuments(page); await button(page, 'Documents/').click();
  await startCreate(page);
  await page.getByLabel('name', { exact: true }).fill('denied.txt');
  await page.evaluate(() => localStorage.setItem('test-deny-write', 'yes'));
  await button(page, 'create text file').click();
  await expect(page.getByRole('alert')).toContainText('write permission was not granted');
  async function exists(name: string) {
    return page.evaluate(async (name) => {
      const root = await navigator.storage.getDirectory();
      const folder = await root.getDirectoryHandle('Documents');
      return folder.getFileHandle(name).then(() => true, () => false);
    }, name);
  }
  expect(await exists('denied.txt')).toBe(false);
  expect((await storedGraph(page)).sources.map((source) => source.name)).toEqual(['Documents']);
  await page.evaluate(() => {
    localStorage.removeItem('test-deny-write');
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, key) {
      if (sessionStorage.getItem('test-fail-create-save')) throw new Error('Metadata save failed');
      return put.call(this, value, key);
    };
    sessionStorage.setItem('test-fail-create-save', 'yes');
  });
  await page.getByLabel('name', { exact: true }).fill('rolled-back.txt');
  await button(page, 'create text file').click();
  await expect(page.getByRole('alert')).toContainText('Metadata save failed');
  expect(await exists('rolled-back.txt')).toBe(false);
  await page.evaluate(() => sessionStorage.removeItem('test-fail-create-save'));
  await button(page, 'cancel creation').click();
  await expect(button(page, 'rolled-back.txt')).toHaveCount(0);
  expect((await storedGraph(page)).sources.map((source) => source.name)).toEqual(['Documents']);
  await expect(button(page, 'readme.txt')).toBeVisible();
});

test('cross-storage wiki links do not change physical children or parent navigation', async ({ page }) => {
  await createNote(page, 'browser-target.txt');
  await page.keyboard.insertText('Browser resource');
  await forceSave(page);
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  await toolbar(page, 'exit').click(); await button(page, '..').click();
  await connectDocuments(page); await button(page, 'Documents/').click();
  await button(page, 'readme.txt').click(); await openEditor(page);
  const editor = page.getByRole('textbox', { name: 'edit readme.txt' });
  await editor.fill('[[browser-target.txt]]'); await forceSave(page);
  await expect(page.getByText('saved on your computer', { exact: true })).toBeVisible();
  await toolbar(page, 'exit').click();
  await expect(button(page, 'browser-target.txt')).toBeVisible();
  await button(page, '..').click();
  await expect(button(page, 'browser-target.txt')).toHaveCount(0);
  await expect(page.getByText('3 direct children', { exact: false })).toBeVisible();
  await openAllFileSearch(page);
  await page.getByRole('searchbox').fill('browser-target');
  await expect(page.locator('.search-status')).toContainText('1 result found');
  await button(page, 'browser-target.txt').click();
  await expect(page.getByRole('heading', { name: 'browser-target.txt', exact: true })).toBeVisible();
  await button(page, '..').click();
  await expect(page.getByRole('heading', { name: 'home', exact: true })).toBeVisible();
  expect((await storedGraph(page)).sources.map((source) => [source.name, source.storage])).toEqual([
    ['browser-target.txt', 'browser'], ['Documents', 'local']
  ]);
});

test('legacy browser-backed children become links and retain their original resources', async ({ page }) => {
  await connectDocuments(page);
  await createNote(page, 'legacy.txt');
  await page.keyboard.insertText('Preserve browser bytes'); await forceSave(page);
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  await toolbar(page, 'exit').click(); await expect(button(page, 'open')).toBeVisible();
  await page.evaluate(async () => {
    for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
  });
  await page.goto('about:blank'); await page.goto('/manifest.webmanifest');
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open('notework', 1); request.onsuccess = () => resolve(request.result);
    });
    const data = await new Promise<WorkspaceData>((resolve) => {
      const request = db.transaction('workspace').objectStore('workspace').get('current'); request.onsuccess = () => resolve(request.result);
    });
    const local = data.sources.find((source) => source.storage === 'local')!;
    const browser = data.sources.find((source) => source.storage === 'browser')!;
    browser.parent = JSON.stringify([local.id]);
    data.rootIds = data.rootIds.filter((id) => id !== JSON.stringify([browser.id]));
    const root = await navigator.storage.getDirectory();
    const app = await root.getDirectoryHandle('notework');
    const documents = await app.getDirectoryHandle('documents');
    const bucket = await documents.getDirectoryHandle('legacy-drawing', { create: true });
    const drawing = await bucket.getFileHandle('legacy.svg', { create: true });
    const writer = await drawing.createWritable();
    await writer.write('<svg xmlns="http://www.w3.org/2000/svg" data-notework-drawing="1" width="1024" height="1" viewBox="0 0 1024 1"><g/></svg>');
    await writer.close();
    data.sources.push({ id: 'legacy-svg', storage: 'browser', uri: 'opfs://notework/documents/legacy-drawing/legacy.svg',
      drawingScope: JSON.stringify([local.id]) } as WorkspaceData['sources'][number]);
    const folder = local.handle as unknown as FileSystemDirectoryHandle;
    const readme = await folder.getFileHandle('readme.txt');
    const readmeWriter = await readme.createWritable();
    await readmeWriter.write('\\svgpage[legacy.svg]\nLegacy drawing below'); await readmeWriter.close();
    const note = JSON.stringify([local.id, 'readme.txt']);
    (data.wiki ??= {})[note] = { 'legacy.svg': JSON.stringify(['legacy-svg']) };
    data.links[note] = [JSON.stringify(['legacy-svg'])];
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('workspace', 'readwrite'); tx.objectStore('workspace').put(data, 'current');
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.goto('/'); await button(page, 'Documents/').click();
  await expect(button(page, 'legacy.txt')).toBeVisible();
  await expect(page.getByText('3 direct children · 5 reachable states', { exact: true })).toBeVisible();
  await button(page, 'legacy.txt').click(); await openEditor(page);
  await expect(page.getByRole('textbox', { name: 'edit legacy.txt' })).toHaveText('Preserve browser bytes');
  await toolbar(page, 'exit').click(); await button(page, '..').click();
  await expect(page.getByRole('heading', { name: 'home', exact: true })).toBeVisible();
  await expect(button(page, 'legacy.txt')).toHaveCount(0);
  const graph = await storedGraph(page);
  const local = graph.sources.find((source) => source.storage === 'local')!;
  const browser = graph.sources.find((source) => source.name === 'legacy.txt')!;
  expect(browser.storage).toBe('browser'); expect(browser.uri).toMatch(/^opfs:\/\//);
  expect(graph.links[JSON.stringify([local.id])]).toContain(JSON.stringify([browser.id]));
  await page.reload(); await button(page, 'Documents/').click();
  await expect(page.getByText('3 direct children · 5 reachable states', { exact: true })).toBeVisible();
  await button(page, 'readme.txt').click(); await openEditor(page);
  await page.getByRole('textbox', { name: 'edit readme.txt' }).press('ControlOrMeta+End');
  await page.getByRole('button', { name: 'edit drawing legacy.svg', exact: true }).click();
  const canvas = page.getByRole('img', { name: 'drawing canvas for legacy.svg' });
  await drawOnPage(page, canvas, [[40, 40], [150, 100]]);
  const tools = page.getByRole('group', { name: 'drawing toolbar' });
  await forceSave(page);
  await tools.getByRole('button', { name: 'exit', exact: true }).click();
  const resource = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const local = await root.getDirectoryHandle('Documents');
    const inLocal = await local.getFileHandle('legacy.svg').then(() => true, () => false);
    const app = await root.getDirectoryHandle('notework');
    const documents = await app.getDirectoryHandle('documents');
    const bucket = await documents.getDirectoryHandle('legacy-drawing');
    return { inLocal, content: await (await (await bucket.getFileHandle('legacy.svg')).getFile()).text() };
  });
  expect(resource.inLocal).toBe(false); expect(fileStrokes(resource.content)).toHaveLength(1);
});

async function createFolder(page: Page, name: string) {
  await startCreate(page);
  await page.getByLabel('name', { exact: true }).fill(name);
  await button(page, 'create folder').click();
  await expect(page.getByRole('heading', { name: name + '/', exact: true })).toBeVisible();
}

/** The files outline's tools (Keyflow's tree editor): buttons named by their keypath and text. */
const fileTool = (page: Page, label: string) => page.getByRole('toolbar', { name: 'files tools' }).getByRole('button', { name: new RegExp(`^(\\S+ )?${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) });
/** Relocating with the move tool: open the destination, then move here. */
const relocating = (page: Page) => page.getByRole('status').filter({ hasText: /then choose move here$/ });
async function startRelocate(page: Page, kind: 'file' | 'folder' = 'file') {
  void kind;
  // The move tool stays in hand after a move, like every tool.
  if (!await fileTool(page, 'relocate…').isVisible()) await fileTool(page, 'move').click();
  await fileTool(page, 'relocate…').click();
  await expect(relocating(page)).toBeVisible();
}

const chooseHere = (page: Page) => fileTool(page, 'move here');

test('relocate mode chooses folders only, cancels with Escape, and creates a destination before choosing it', async ({ page }) => {
  await createNote(page, 'travel.txt');
  await page.getByRole('textbox', { name: 'edit travel.txt' }).fill('Keep these bytes');
  await toolbar(page, 'exit').click();
  await startRelocate(page);
  await expect(page.getByText('choose where to move travel.txt: open it, then choose move here', { exact: true })).toBeVisible();
  await expect(button(page, 'open')).toHaveCount(0);
  await expect(button(page, 'choose')).toHaveCount(0);
  await button(page, '..').click();
  await openAllFileSearch(page);
  await page.getByRole('searchbox').fill('travel');
  await expect(page.locator('.search-status')).toContainText('1 result found');
  await expect(button(page, 'open')).toHaveCount(0);
  const search = page.getByRole('dialog', { name: 'search all files', exact: true });
  await page.keyboard.press('Escape');
  await expect(search.getByRole('heading', { name: 'search all files and folders' })).toBeFocused();
  await expect(search.getByRole('searchbox')).toHaveValue('travel');
  await page.keyboard.press('Escape');
  await expect(search).toHaveCount(0);
  await expect(relocating(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(relocating(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'travel.txt', exact: true })).toBeVisible();
  await startRelocate(page);
  await button(page, '..').click();
  await createFolder(page, 'Archive');
  await expect(page.getByText('choose where to move travel.txt: open it, then choose move here', { exact: true })).toBeVisible();
  await chooseHere(page).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(relocating(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'travel.txt', exact: true })).toBeVisible();
  await expect(page.locator('.path')).toContainText('Archive/travel.txt');
  await button(page, '..').click();
  await expect(page.getByRole('heading', { name: 'Archive/', exact: true })).toBeVisible();
  await button(page, 'home').click();
  await expect(button(page, 'travel.txt')).toHaveCount(0);
  await page.reload();
  await button(page, 'Archive/').click(); await button(page, 'travel.txt').click(); await openEditor(page);
  await expect(page.getByRole('textbox', { name: 'edit travel.txt' })).toHaveText('Keep these bytes');
  await toolbar(page, 'exit').click();
  await startRelocate(page); await button(page, 'home').click(); await chooseHere(page).click();
  await expect(page.getByRole('heading', { name: 'travel.txt', exact: true })).toBeVisible();
  await button(page, '..').click();
  await expect(page.getByRole('heading', { name: 'home', exact: true })).toBeVisible();
  await page.reload();
  await expect(button(page, 'travel.txt')).toBeVisible();
  await button(page, 'Archive/').click(); await expect(button(page, 'travel.txt')).toHaveCount(0);
});

test('multiselect replaces open with select, then relocates and deletes the selected items together', async ({ page }) => {
  await connectDocuments(page); await button(page, 'Documents/').click();
  await button(page, 'configure folder').click();
  await button(page, 'start multiselect').click();
  await expect(page.getByRole('complementary', { name: 'multiselect' })).toContainText('0 items selected');
  const actions = () => page.locator('nav [data-action]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-action')));
  expect(await actions()).toEqual(['search', 'window management', 'config 0 items', 'home', '..', 'select', 'Adobe/', 'notes.txt in Adobe/', 'select', 'readme.txt', 'select', 'semantic proto-role inferences.pdf']);
  const row = (name: string) => page.locator('.file-navigation-row').filter({ has: button(page, name) });
  await row('readme.txt').locator('[data-action="select"] button').click();
  await row('semantic proto-role inferences.pdf').locator('[data-action="select"] button').click();
  await expect(row('readme.txt')).toHaveClass(/selected/);
  const title = await button(page, 'readme.txt').locator('span').first().evaluate((node) => getComputedStyle(node));
  expect(title.fontWeight).toBe('700'); expect(title.textDecorationLine).toBe('underline');
  await expect(row('Adobe/')).not.toHaveClass(/selected/);
  expect(await actions()).toEqual(['search', 'window management', 'config 2 items', 'home', '..', 'select', 'Adobe/', 'notes.txt in Adobe/', 'unselect', 'readme.txt', 'unselect', 'semantic proto-role inferences.pdf']);

  await button(page, 'config 2 items').click();
  await expect(page.getByRole('heading', { name: 'config 2 items', exact: true })).toBeVisible();
  await button(page, 'relocate 2 items').click();
  await expect(page.getByText('choose where to move 2 items: open it, then choose move here', { exact: true })).toBeVisible();
  await button(page, 'Adobe/').click(); await chooseHere(page).click();
  await expect(page.getByRole('heading', { name: 'Adobe/', exact: true })).toBeVisible();
  await expect(page.getByText('moved 2 items into Adobe/.')).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'multiselect' })).toHaveCount(0);
  await expect(button(page, 'configure folder')).toBeVisible();
  for (const name of ['notes.txt', 'readme.txt', 'semantic proto-role inferences.pdf']) await expect(button(page, name)).toBeVisible();

  await button(page, 'configure folder').click(); await button(page, 'start multiselect').click();
  await row('notes.txt').locator('[data-action="select"] button').click();
  await row('readme.txt').locator('[data-action="select"] button').click();
  await row('readme.txt').locator('[data-action="unselect"] button').click();
  await row('readme.txt').locator('[data-action="select"] button').click();
  await button(page, 'config 2 items').click(); await button(page, 'delete 2 items').click();
  const dialog = page.getByRole('dialog', { name: 'delete 2 items?' });
  await dialog.getByRole('button', { name: 'delete 2 items', exact: true }).click();
  await expect(page.getByText('deleted 2 items.')).toBeVisible();
  await expect(button(page, 'notes.txt')).toHaveCount(0); await expect(button(page, 'readme.txt')).toHaveCount(0);
  await expect(button(page, 'semantic proto-role inferences.pdf')).toBeVisible();

  await button(page, 'configure folder').click(); await button(page, 'start multiselect').click();
  await page.getByRole('complementary', { name: 'multiselect' }).locator('button').click();
  await expect(page.getByRole('complementary', { name: 'multiselect' })).toHaveCount(0);
  await expect(button(page, '+ file/folder')).toBeVisible();
});

test('relocate within computer storage moves the file without confirmation', async ({ page }) => {
  await connectDocuments(page); await button(page, 'Documents/').click(); await button(page, 'readme.txt').click();
  await startRelocate(page); await button(page, '..').click(); await button(page, 'Adobe/').click();
  await chooseHere(page).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page.getByRole('heading', { name: 'readme.txt', exact: true })).toBeVisible();
  await expect(page.locator('.path')).toContainText('Documents/Adobe/readme.txt');
  await button(page, '..').click();
  await expect(page.getByRole('heading', { name: 'Adobe/', exact: true })).toBeVisible();
  await page.reload(); await button(page, 'Documents/').click();
  await expect(button(page, 'readme.txt')).toHaveCount(0);
  await button(page, 'Adobe/').click(); await button(page, 'readme.txt').click(); await openEditor(page);
  await expect(page.getByRole('textbox', { name: 'edit readme.txt' })).toContainText('Welcome to Notework.');
});

test('the mouse drags files and folders into a folder, through its border into its parent, and up to ..', async ({ page }) => {
  await connectDocuments(page); await button(page, 'Documents/').click();
  const heading = page.getByRole('heading', { name: 'Documents/', exact: true });
  const deeper = (name: string) => page.locator(`[data-action="${name} in Adobe/"] button`);
  await expect(deeper('notes.txt')).toBeVisible();
  // Inside a folder's button: into that folder. The page stays where it is.
  await dragOnto(page, button(page, 'readme.txt'), button(page, 'Adobe/'));
  await expect(deeper('readme.txt')).toBeVisible();
  await expect(button(page, 'readme.txt')).toHaveCount(0);
  await expect(heading).toBeVisible();
  await expect(relocating(page)).toHaveCount(0);
  // On the border of that button: beside it, in the folder that holds it.
  await dragOnto(page, deeper('readme.txt'), button(page, 'Adobe/'), BORDER);
  await expect(button(page, 'readme.txt')).toBeVisible();
  await expect(deeper('readme.txt')).toHaveCount(0);
  await expect(heading).toBeVisible();
  // Dropping it where it already is changes nothing, and does not open it.
  await dragOnto(page, button(page, 'readme.txt'), button(page, 'Adobe/'), BORDER);
  await expect(heading).toBeVisible();
  await expect(button(page, 'readme.txt')).toBeVisible();
  // .. takes what is dropped on it.
  await button(page, 'Adobe/').click();
  await expect(page.getByRole('heading', { name: 'Adobe/', exact: true })).toBeVisible();
  await dragOnto(page, button(page, 'notes.txt'), button(page, '..'));
  await expect(button(page, 'notes.txt')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Adobe/', exact: true })).toBeVisible();
  await page.reload(); await button(page, 'Documents/').click();
  await expect(button(page, 'notes.txt')).toBeVisible();
  await button(page, 'notes.txt').click(); await openEditor(page);
  await expect(page.getByRole('textbox', { name: 'edit notes.txt' })).toContainText('A nested note about semantic roles.');
});

test('dragging across storage asks first, declining leaves everything in place, and links are not dragged', async ({ page }) => {
  await connectDocuments(page);
  await createNote(page, 'crossing.txt');
  await toolbar(page, 'exit').click();
  await button(page, 'home').click();
  const home = page.getByRole('heading', { name: 'home', exact: true });
  await expect(home).toBeVisible();
  const dialog = page.getByRole('dialog', { name: 'relocate file to computer storage?' });
  await dragOnto(page, button(page, 'crossing.txt'), button(page, 'Documents/'));
  await dialog.getByRole('button', { name: 'no', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(relocating(page)).toHaveCount(0);
  await expect(button(page, 'crossing.txt')).toBeVisible();
  // A connected folder is not a child of home, so it stays.
  await dragOnto(page, button(page, 'Documents/'), button(page, 'crossing.txt'));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goto('/');
  await dragOnto(page, button(page, 'crossing.txt'), button(page, 'Documents/'));
  await dialog.getByRole('button', { name: 'yes', exact: true }).click();
  await expect(button(page, 'crossing.txt')).toHaveCount(0);
  await expect(home).toBeVisible();
  await button(page, 'Documents/').click();
  await expect(button(page, 'crossing.txt')).toBeVisible();
});

test('relocate across storage sources requires Yes and supports moving back to home', async ({ page }) => {
  await connectDocuments(page);
  await createNote(page, 'crossing.txt');
  await page.getByRole('textbox', { name: 'edit crossing.txt' }).fill('move across storage');
  await toolbar(page, 'exit').click();
  await startRelocate(page); await button(page, 'home').click(); await button(page, 'Documents/').click();
  await chooseHere(page).click();
  let dialog = page.getByRole('dialog', { name: 'relocate file to computer storage?' });
  await expect(dialog).toContainText('creates “crossing.txt” in computer storage at Documents, then deletes the original from native storage');
  await dialog.getByRole('button', { name: 'no', exact: true }).click();
  await expect(relocating(page)).toBeVisible();
  expect(await page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('Documents');
    return folder.getFileHandle('crossing.txt').then(() => true, () => false);
  })).toBe(false);
  await chooseHere(page).click(); await dialog.getByRole('button', { name: 'yes', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'crossing.txt', exact: true })).toBeVisible();
  await expect(page.locator('.path')).toContainText('computer');
  expect((await storedGraph(page)).sources.map((source) => source.name)).toEqual(['Documents']);
  await startRelocate(page); await button(page, 'home').click(); await chooseHere(page).click();
  dialog = page.getByRole('dialog', { name: 'relocate file to native storage?' });
  await expect(dialog).toContainText('then deletes the original from computer storage');
  await dialog.getByRole('button', { name: 'yes', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'crossing.txt', exact: true })).toBeVisible();
  await expect(page.locator('.path')).toContainText('native storage');
  await page.reload(); await button(page, 'Documents/').click();
  await expect(button(page, 'crossing.txt')).toHaveCount(0);
  await button(page, 'home').click(); await button(page, 'crossing.txt').click(); await openEditor(page);
  await expect(page.getByRole('textbox', { name: 'edit crossing.txt' })).toHaveText('move across storage');
});

test('relocate folders through search preserves descendants and rewrites saved backlinks', async ({ page }) => {
  await createFolder(page, 'Archive'); await button(page, 'home').click();
  await createFolder(page, 'Project'); await createFolder(page, 'Nested');
  await startCreate(page); await page.getByLabel('name', { exact: true }).fill('note.txt'); await button(page, 'create text file').click();
  await openEditor(page); await page.getByRole('textbox', { name: 'edit note.txt' }).fill('Folder content');
  await toolbar(page, 'exit').click(); await button(page, 'home').click();
  await createNote(page, 'index.txt');
  await page.getByRole('textbox', { name: 'edit index.txt' }).fill('[[Project/Nested/note.txt]]');
  await toolbar(page, 'exit').click(); await button(page, 'home').click(); await button(page, 'Project/').click();
  await startRelocate(page, 'folder'); await button(page, 'home').click(); await openAllFileSearch(page);
  await page.getByRole('searchbox').fill('Archive');
  await expect(page.locator('.search-status')).toContainText('1 result found');
  await page.locator('.search-result-row [data-action="choose"] button').click();
  await expect(page.getByRole('heading', { name: 'Project/', exact: true })).toBeVisible();
  await expect(page.locator('.path')).toContainText('Archive/Project');
  await button(page, '..').click(); await expect(page.getByRole('heading', { name: 'Archive/', exact: true })).toBeVisible();
  await page.reload(); await expect(button(page, 'Project/')).toHaveCount(0);
  await button(page, 'index.txt').click(); await openEditor(page);
  await expect(page.getByRole('textbox', { name: 'edit index.txt' })).toHaveText('[[Archive/Project/Nested/note.txt]]');
  await toolbar(page, 'exit').click(); await button(page, 'note.txt').click(); await openEditor(page);
  await expect(page.getByRole('textbox', { name: 'edit note.txt' })).toHaveText('Folder content');
  await toolbar(page, 'exit').click(); await button(page, '..').click();
  await expect(page.getByRole('heading', { name: 'Nested/', exact: true })).toBeVisible();
});

test('relocate rejects self and descendant folders and existing destination names', async ({ page }) => {
  await createFolder(page, 'Project'); await createFolder(page, 'Nested');
  // A folder cannot go into itself or a folder inside it: move here is off there.
  await button(page, '..').click(); await startRelocate(page, 'folder');
  await expect(chooseHere(page)).toBeDisabled();
  await button(page, 'Nested/').click();
  await expect(chooseHere(page)).toBeDisabled();
  await page.getByRole('button', { name: /cancel relocate/ }).click();
  await expect(page.getByRole('heading', { name: 'Project/', exact: true })).toBeVisible();
  await button(page, 'home').click(); await connectDocuments(page);
  await createNote(page, 'readme.txt'); await toolbar(page, 'exit').click(); await startRelocate(page);
  await button(page, 'home').click(); await button(page, 'Documents/').click(); await chooseHere(page).click();
  await page.getByRole('dialog').getByRole('button', { name: 'yes', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('already exists');
  await page.getByRole('button', { name: /cancel relocate/ }).click(); await openEditor(page);
  await expect(page.getByRole('textbox', { name: 'edit readme.txt' })).toHaveText('');
});

test('relocate permission denial and metadata failure preserve the original and remove the partial copy', async ({ page }) => {
  await connectDocuments(page); await button(page, 'Documents/').click(); await button(page, 'readme.txt').click();
  await startRelocate(page); await button(page, '..').click(); await button(page, 'Adobe/').click();
  await page.evaluate(() => localStorage.setItem('test-deny-write', 'yes'));
  await chooseHere(page).click();
  await expect(page.getByRole('alert')).toContainText('write permission was not granted');
  await page.evaluate(() => {
    localStorage.removeItem('test-deny-write');
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, key) {
      if (sessionStorage.getItem('test-fail-relocate-save')) throw new Error('relocate metadata save failed');
      return put.call(this, value, key);
    };
    sessionStorage.setItem('test-fail-relocate-save', 'yes');
  });
  await chooseHere(page).click();
  await expect(page.getByRole('alert')).toContainText('relocate metadata save failed');
  expect(await page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('Documents');
    const adobe = await folder.getDirectoryHandle('Adobe');
    return { original: await (await folder.getFileHandle('readme.txt')).getFile().then((file) => file.text()),
      copy: await adobe.getFileHandle('readme.txt').then(() => true, () => false) };
  })).toEqual({ original: 'Welcome to Notework.\nYour files stay local.', copy: false });
  await page.evaluate(() => sessionStorage.removeItem('test-fail-relocate-save'));
  await chooseHere(page).click();
  await expect(page.getByRole('heading', { name: 'readme.txt', exact: true })).toBeVisible();
  await expect(relocating(page)).toHaveCount(0);
});

test('relocate rolls back backlink rewrites when the original file cannot be removed', async ({ page }) => {
  await connectDocuments(page);
  await createNote(page, 'index.txt');
  await page.getByRole('textbox', { name: 'edit index.txt' }).fill('[[Documents/readme.txt]]');
  await toolbar(page, 'exit').click(); await button(page, 'readme.txt').click();
  await startRelocate(page); await button(page, '..').click(); await button(page, 'Adobe/').click();
  await page.evaluate(() => {
    const remove = FileSystemDirectoryHandle.prototype.removeEntry;
    FileSystemDirectoryHandle.prototype.removeEntry = function(name, options) {
      if (this.name === 'Documents' && name === 'readme.txt') return Promise.reject(new Error('Original removal failed'));
      return remove.call(this, name, options);
    };
  });
  await chooseHere(page).click();
  await expect(page.getByRole('alert')).toContainText('Original removal failed');
  await page.getByRole('button', { name: /cancel relocate/ }).click();
  await expect(page.locator('.path')).toContainText('Documents/readme.txt');
  await button(page, 'home').click(); await button(page, 'index.txt').click(); await openEditor(page);
  await expect(page.getByRole('textbox', { name: 'edit index.txt' })).toHaveText('[[Documents/readme.txt]]');
  await page.reload(); await button(page, 'Documents/').click();
  await expect(button(page, 'readme.txt')).toBeVisible();
  await button(page, 'Adobe/').click(); await expect(button(page, 'readme.txt')).toHaveCount(0);
});

test('relocate a separately connected folder updates ancestor-grant references across storage', async ({ page }) => {
  await connectDocuments(page);
  await createFolder(page, 'Archive'); await button(page, 'home').click();
  await createNote(page, 'index.txt');
  await page.getByRole('textbox', { name: 'edit index.txt' }).fill('[[Documents/Adobe/notes.txt]]');
  await toolbar(page, 'exit').click();
  await expect(button(page, 'open')).toBeVisible();
  await page.evaluate(async () => {
    for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
  });
  await page.goto('about:blank'); await page.goto('/manifest.webmanifest');
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open('notework', 1); request.onsuccess = () => resolve(request.result);
    });
    const data = await new Promise<WorkspaceData>((resolve) => {
      const request = db.transaction('workspace').objectStore('workspace').get('current'); request.onsuccess = () => resolve(request.result);
    });
    const parent = data.sources.find((source) => source.storage === 'local')!.handle;
    if (parent.kind !== 'directory') throw new Error('Expected fixture folder');
    data.sources.push({ id: 'adobe-alias', handle: await parent.getDirectoryHandle('Adobe'), storage: 'local',
      uri: 'notework-local://adobe-alias/Adobe', physicalParent: parent });
    data.rootIds.push(JSON.stringify(['adobe-alias']));
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('workspace', 'readwrite'); tx.objectStore('workspace').put(data, 'current');
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.goto('/'); await button(page, 'Adobe/').click();
  await startRelocate(page, 'folder'); await button(page, 'home').click(); await button(page, 'Archive/').click();
  await chooseHere(page).click();
  const dialog = page.getByRole('dialog', { name: 'relocate folder to native storage?' });
  await expect(dialog).toContainText('and all its contents');
  await dialog.getByRole('button', { name: 'yes', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Adobe/', exact: true })).toBeVisible();
  await button(page, '..').click(); await expect(page.getByRole('heading', { name: 'Archive/', exact: true })).toBeVisible();
  await page.reload(); await button(page, 'Documents/').click(); await expect(button(page, 'Adobe/')).toHaveCount(0);
  await button(page, 'home').click(); await button(page, 'index.txt').click(); await openEditor(page);
  await expect(page.getByRole('textbox', { name: 'edit index.txt' })).toHaveText('[[Archive/Adobe/notes.txt]]');
  await toolbar(page, 'exit').click(); await button(page, 'notes.txt').click(); await openEditor(page);
  await expect(page.getByRole('textbox', { name: 'edit notes.txt' })).toHaveText('A nested note about semantic roles.');
  expect((await storedGraph(page)).sources.some((source) => source.id === 'adobe-alias')).toBe(false);
});


test('Keyflow picker shortcuts are scoped, disabled actions stay unregistered, and background routes return', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await button(page, 'app settings').click();
  await button(page, 'link resource').click(); await button(page, 'local filesystem').click();
  const picker = page.getByRole('dialog', { name: 'link from local filesystem' });
  const observe = picker.getByRole('button', { name: 'observe selection', exact: true });
  await expect(observe).toBeDisabled();
  await expect(observe.locator('.pending_route')).toHaveCount(0);
  await expect(button(page, 'close app settings').locator('.pending_route')).toHaveCount(0);
  const browse = picker.getByRole('button', { name: 'browse location…', exact: true });
  await expect(browse.locator('.pending_route')).not.toHaveText('');
  for (const key of (await browse.locator('.pending_route').innerText()).trim()) await page.keyboard.press(key);
  await expect(picker.getByRole('checkbox', { name: 'select Documents folder', exact: true })).toBeVisible();
  const cancel = picker.getByRole('button', { name: 'cancel', exact: true });
  // The exit is ⎋ and has no other key.
  await expect(cancel).toHaveText('⎋');
  await page.keyboard.press('Escape');
  await expect(picker).not.toBeVisible();
  await expect(button(page, 'app settings').locator('.pending_route')).not.toHaveText('');
  expect(errors).toEqual([]);
});

test('Keyflow drawing buttons retain accessible toggle states and keyboard actions', async ({ page }) => {
  await button(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('keyflow-drawing');
  await button(page, 'create svg file').click();
  await button(page, 'open').click();
  const toolbar = page.getByRole('group', { name: 'drawing toolbar' });
  const brush = toolbar.getByRole('button', { name: 'brush 1', exact: true });
  const eraser = toolbar.getByRole('button', { name: 'eraser', exact: true });
  await expect(brush).toHaveAttribute('aria-pressed', 'true');
  await expect(eraser).toHaveAttribute('aria-pressed', 'false');
  await expect(eraser.locator('.pending_route')).not.toHaveText('');
  for (const key of (await eraser.locator('.pending_route').innerText()).trim()) await page.keyboard.press(key);
  await expect(brush).toHaveAttribute('aria-pressed', 'false');
  await expect(eraser).toHaveAttribute('aria-pressed', 'true');
  await expect(toolbar.getByRole('button', { name: 'undo', exact: true })).toBeDisabled();
});

test('Cmd/Ctrl+F finds literal contents recursively and opens at the matching line', async ({ page }) => {
  await connectDocuments(page);
  await page.evaluate(async () => {
    const documents = await (await navigator.storage.getDirectory()).getDirectoryHandle('Documents');
    const adobe = await documents.getDirectoryHandle('Adobe');
    const writer = await (await adobe.getFileHandle('notes.txt')).createWritable();
    await writer.write('First line\r\nconst value = foo.bar("Needle");\r\nLast line'); await writer.close();
  });
  await button(page, 'Documents/').click();
  await page.keyboard.press('Control+f');
  const dialog = page.getByRole('dialog', { name: 'find in contents', exact: true });
  await expect(dialog.getByRole('searchbox')).toBeFocused();
  await dialog.getByRole('searchbox').fill('FOO.bar("needle")');
  await expect(dialog.locator('.content-search-status')).toContainText('1 matching file');
  await expect(dialog.locator('.content-match-line')).toHaveText('2:');
  await expect(dialog.locator('mark')).toHaveText('foo.bar("Needle")');
  await page.screenshot({ path: '/private/tmp/notework-content-search.png' });
  await page.keyboard.press('Escape');
  await expect(dialog.getByRole('heading')).toBeFocused();
  await page.keyboard.press('Meta+f');
  await expect(dialog.getByRole('searchbox')).toBeFocused();
  await expect(dialog.getByRole('searchbox')).toHaveValue('FOO.bar("needle")');
  await dialog.locator('.content-match button').click();
  await expect(dialog).toHaveCount(0);
  const editor = page.getByRole('textbox', { name: 'edit notes.txt' });
  await expect(editor).toContainText('const value');
  expect(await editor.evaluate((element) => {
    const selection = window.getSelection()!;
    const range = document.createRange(); range.selectNodeContents(element);
    range.setEnd(selection.anchorNode!, selection.anchorOffset);
    return range.toString();
  })).toBe('First lineconst value = ');
  // The editor keeps its existing in-document find gesture.
  await page.keyboard.press('ControlOrMeta+f');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.cm-search')).toBeVisible();
});

test('content search stays scoped, reuses the index, and refreshes changed and deleted files', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'Documents/').click(); await button(page, 'Adobe/').click();
  await page.evaluate(async () => {
    const adobe = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('Documents')).getDirectoryHandle('Adobe');
    const invalid = await (await adobe.getFileHandle('opaque.bin', { create: true })).createWritable();
    await invalid.write(new Uint8Array([255, 1, 2])); await invalid.close();
  });
  await page.keyboard.press('ControlOrMeta+f');
  const dialog = page.getByRole('dialog', { name: 'find in contents', exact: true });
  const input = dialog.getByRole('searchbox');
  await expect(dialog.locator('.content-search-status')).toContainText('index ready');
  const worker = page.workers().find((worker) => worker.url().includes('content-search-worker'))!;
  expect(worker).toBeTruthy();
  await worker.evaluate(() => {
    const state = self as typeof self & { searchReads: number };
    state.searchReads = 0;
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function() { state.searchReads++; return read.call(this); };
  });
  for (const text of ['semantic', 'roles.', 's', 'se']) {
    await input.fill(text);
    await expect(dialog.locator('.content-search-status')).toContainText('1 matching file');
  }
  await input.fill('Welcome');
  await expect(dialog.locator('.content-search-status')).toContainText('0 matching files');
  await dialog.getByRole('button', { name: 'exit search', exact: true }).click();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(dialog.locator('.content-search-status')).toContainText('index ready');
  expect(await worker.evaluate(() => (self as typeof self & { searchReads: number }).searchReads)).toBe(0);
  await page.evaluate(async () => {
    const adobe = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('Documents')).getDirectoryHandle('Adobe');
    const writer = await (await adobe.getFileHandle('notes.txt')).createWritable();
    await writer.write('Replacement needle'); await writer.close();
    const newFile = await (await adobe.getFileHandle('new.txt', { create: true })).createWritable();
    await newFile.write('Replacement needle too'); await newFile.close();
  });
  await button(page, 'refresh index').click();
  await expect(dialog.locator('.content-search-status')).toContainText('index ready');
  await input.fill('Replacement');
  await expect(dialog.locator('.content-search-status')).toContainText('2 matching files');
  await input.fill('semantic');
  await expect(dialog.locator('.content-search-status')).toContainText('0 matching files');
  await page.evaluate(async () => {
    const adobe = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('Documents')).getDirectoryHandle('Adobe');
    await adobe.removeEntry('notes.txt');
  });
  await button(page, 'refresh index').click();
  await expect(dialog.locator('.content-search-status')).toContainText('index ready');
  await input.fill('Replacement');
  await expect(dialog.locator('.content-search-status')).toContainText('1 matching file');
});

test('content search follows directed links and cycles without walking parents or removed roots', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'app settings').click(); await chooseItems(page, ['outside.txt']);
  await seedLegacyGraph(page, { linkOnly: true, cycle: true });
  await button(page, 'Documents/').click(); await button(page, 'readme.txt').click();
  await page.keyboard.press('ControlOrMeta+f');
  let dialog = page.getByRole('dialog', { name: 'find in contents', exact: true });
  await dialog.getByRole('searchbox').fill('Outside the');
  await expect(dialog.locator('.content-search-status')).toContainText('1 matching file');
  await dialog.getByRole('button', { name: 'exit search', exact: true }).click();
  // A nested folder's scope does not climb into readme.txt or its links.
  await button(page, '..').click(); await button(page, 'Adobe/').click();
  await page.keyboard.press('ControlOrMeta+f');
  await dialog.getByRole('searchbox').fill('Outside the');
  await expect(dialog.locator('.content-search-status')).toContainText('0 matching files');
  await dialog.getByRole('button', { name: 'exit search', exact: true }).click();
  await seedLegacyGraph(page, { removedFolder: true });
  await page.keyboard.press('ControlOrMeta+f');
  dialog = page.getByRole('dialog', { name: 'find in contents', exact: true });
  await dialog.getByRole('searchbox').fill('semantic');
  await expect(dialog.locator('.content-search-status')).toContainText('index ready');
  await expect(dialog.locator('.content-search-status')).toContainText('0 matching files');
});

test('content search excludes hidden branches and .git and handles UTF-16, drawings, and invalid bytes', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'app settings').click(); await chooseItems(page, ['utf16.txt']);
  await page.evaluate(async (drawing) => {
    const documents = await (await navigator.storage.getDirectory()).getDirectoryHandle('Documents');
    const git = await documents.getDirectoryHandle('.git', { create: true });
    const head = await (await git.getFileHandle('HEAD', { create: true })).createWritable();
    await head.write('ref: refs/heads/main'); await head.close();
    const sketch = await (await documents.getFileHandle('sketch.svg', { create: true })).createWritable();
    await sketch.write(drawing); await sketch.close();
    const invalid = await (await documents.getFileHandle('invalid.txt', { create: true })).createWritable();
    await invalid.write(new Uint8Array([255, 1, 2])); await invalid.close();
  }, serializeDrawing([]));
  await seedLegacyGraph(page, { hideAdobe: true });
  await page.keyboard.press('ControlOrMeta+f');
  const dialog = page.getByRole('dialog', { name: 'find in contents', exact: true });
  const input = dialog.getByRole('searchbox');
  await input.fill('Hi');
  await expect(dialog.locator('.content-search-status')).toContainText('1 matching file');
  await expect(dialog.locator('.content-search-result')).toContainText('utf16.txt');
  for (const text of ['semantic roles', 'refs/heads/main', 'data-notework-drawing', '\uFFFD']) {
    await input.fill(text);
    await expect(dialog.locator('.content-search-status')).toContainText('0 matching files');
  }
});

test('search menu and all six shortcuts select folder or whole-graph scope case insensitively', async ({ page }) => {
  await connectDocuments(page);
  await page.evaluate(async () => {
    const documents = await (await navigator.storage.getDirectory()).getDirectoryHandle('Documents');
    const adobe = await documents.getDirectoryHandle('Adobe');
    const write = async (handle: FileSystemFileHandle, text: string) => {
      const stream = await handle.createWritable(); await stream.write(text); await stream.close();
    };
    await write(await adobe.getFileHandle('tagged.txt', { create: true }), '\\tag[research]\nnested');
    await write(await documents.getFileHandle('outside.txt', { create: true }), '\\tag[Research notes]\noutside');
  });
  await button(page, 'Documents/').click(); await button(page, 'Adobe/').click();
  await page.keyboard.down('Meta');
  const hints = page.getByLabel('Command and Control shortcuts');
  await expect(hints).toContainText('F · search text in folder children');
  await expect(hints).toContainText('P · search file in folder children');
  await expect(hints).toContainText('Shift+F · search text in all files');
  await expect(hints).toContainText('Shift+P · search file in all files');
  await expect(hints).toContainText('S · search tags in all files');
  await expect(hints).toContainText('Shift+S · search tags in folder children');
  await expect(hints).not.toContainText('new window');
  await page.keyboard.up('Meta');
  for (const entry of ['menu', 'keyboard'] as const) {
    for (const mode of [
      { name: 'search text in folder children', key: 'Control+f', query: 'WELCOME', count: '0 matching files', content: true },
      { name: 'search file in folder children', key: 'Meta+p', query: 'NOTES', count: '1 result found', content: false },
      { name: 'search text in all files', key: 'Meta+Shift+f', query: 'WELCOME', count: '1 matching file', content: true },
      { name: 'search file in all files', key: 'Control+Shift+p', query: 'README', count: '1 result found', content: false },
      { name: 'search tags in folder children', key: 'Meta+Shift+s', query: 'research', count: '1 matching file', tags: true },
      { name: 'search tags in all files', key: 'Control+s', query: 'RESEARCH', count: '2 matching files', tags: true }
    ] as { name: string; key: string; query: string; count: string; content?: boolean; tags?: boolean }[]) {
      if (entry === 'menu') {
        await button(page, 'search').click();
        const menu = page.getByRole('dialog', { name: 'search', exact: true });
        await expect(menu.getByRole('button')).toHaveCount(7);
        await expect(button(page, 'configure folder').locator('.pending_route')).toHaveCount(0);
        await menu.getByRole('button', { name: mode.name, exact: true }).click();
        await expect(menu).toHaveCount(0);
      } else await page.keyboard.press(mode.key);
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('searchbox')).toBeFocused();
      await dialog.getByRole('searchbox').fill(mode.query);
      await expect(dialog.locator(mode.tags ? '.tag-search-status' : mode.content ? '.content-search-status' : '.search-status')).toContainText(mode.count);
      await dialog.getByRole('button', { name: 'exit search', exact: true }).click();
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await button(page, 'search').click();
  const menu = page.getByRole('dialog', { name: 'search', exact: true });
  expect(await menu.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: '/private/tmp/notework-search-menu.png' });
  await page.keyboard.press('Escape'); await expect(menu).toHaveCount(0);
});

test('stopping indexing keeps partial results and refresh resumes discovery', async ({ page }) => {
  await connectDocuments(page);
  await button(page, 'Documents/').click(); await button(page, 'Adobe/').click();
  await expect(page.getByRole('heading', { name: 'Adobe/', exact: true })).toBeVisible();
  await page.evaluate(async () => {
    const adobe = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('Documents')).getDirectoryHandle('Adobe');
    for (let i = 0; i < 24; i++) {
      const writer = await (await adobe.getFileHandle(`slow-${i}.txt`, { create: true })).createWritable();
      await writer.write('slowneedle'); await writer.close();
    }
    const getFile = FileSystemFileHandle.prototype.getFile;
    FileSystemFileHandle.prototype.getFile = async function() {
      if (this.name.startsWith('slow-')) await new Promise((resolve) => setTimeout(resolve, 120));
      return getFile.call(this);
    };
  });
  await page.keyboard.press('ControlOrMeta+f');
  const dialog = page.getByRole('dialog', { name: 'find in contents', exact: true });
  await dialog.getByRole('searchbox').fill('slowneedle');
  await expect(dialog.locator('.content-search-result').first()).toBeVisible();
  await button(page, 'stop indexing').click();
  await expect(dialog.locator('.content-search-status')).toContainText('index paused');
  await expect(dialog.getByRole('alert')).toContainText('only files checked so far');
  await button(page, 'refresh index').click();
  await expect(dialog.locator('.content-search-status')).toContainText('index ready');
  await expect(dialog.locator('.content-search-status')).toContainText('24 matching files');
});

test('a warm content index excludes removed roots until they are explicitly reconnected', async ({ page }) => {
  await connectDocuments(page);
  const dialog = page.getByRole('dialog', { name: 'find in contents', exact: true });
  async function find(expected: string) {
    await page.keyboard.press('ControlOrMeta+Shift+f');
    await dialog.getByRole('searchbox').fill('semantic roles');
    await expect(dialog.locator('.content-search-status')).toContainText(expected);
    await dialog.getByRole('button', { name: 'exit search', exact: true }).click();
  }
  await find('1 matching file');
  await button(page, 'app settings').click(); await button(page, 'link resource').click();
  await page.getByRole('button', { name: 'remove Documents from root', exact: true }).click();
  await button(page, 'close app settings').click();
  await find('0 matching files');
  await connectDocuments(page);
  await find('1 matching file');
});

test('create link picks any resource in nav mode and follows it through rename and relocation', async ({ page }) => {
  await createFolder(page, 'Hub');
  await button(page, 'home').click();
  await startCreate(page);
  await page.getByLabel('name', { exact: true }).fill('target.txt');
  await button(page, 'create text file').click();
  await expect(page.getByRole('heading', { name: 'target.txt', exact: true })).toBeVisible();
  await button(page, 'home').click();
  await button(page, 'Hub/').click();
  await startCreate(page);
  // Each creation button shares its line with the annotation of what it creates.
  const folderButton = (await button(page, 'create folder').boundingBox())!;
  const folderPath = (await page.getByLabel('path for folder').boundingBox())!;
  expect(folderPath.y).toBeLessThan(folderButton.y + folderButton.height);
  expect(folderPath.x).toBeGreaterThan(folderButton.x + folderButton.width);
  await button(page, 'create link').click();
  const banner = page.getByRole('complementary', { name: 'create link' });
  await expect(banner).toContainText('choose a resource to link from Hub/');
  await page.keyboard.press('Escape');
  await expect(banner).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Hub/', exact: true })).toBeVisible();

  await startCreate(page);
  await button(page, 'create link').click();
  await button(page, 'home').click();
  await expect(button(page, 'open')).toHaveCount(0);
  await page.locator('.file-navigation-row').filter({ has: page.locator('[data-action="child: target.txt"]') }).locator('[data-action="choose"] button').click();
  await expect(banner).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Hub/', exact: true })).toBeVisible();
  await expect(page.getByText('linked target.txt.')).toBeVisible();
  await expect(button(page, 'target.txt')).toBeVisible();

  await page.reload();
  await button(page, 'Hub/').click();
  await button(page, 'target.txt').click();
  await button(page, 'configure file').click(); await button(page, 'rename').click();
  const rename = page.getByRole('dialog', { name: 'rename file' });
  await rename.getByRole('textbox').fill('renamed.txt');
  await rename.getByRole('button', { name: 'rename and update links', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'renamed.txt', exact: true })).toBeVisible();
  await button(page, 'home').click(); await button(page, 'Hub/').click();
  await expect(button(page, 'renamed.txt')).toBeVisible();
  await expect(button(page, 'target.txt')).toHaveCount(0);

  await button(page, 'home').click();
  await createFolder(page, 'Archive');
  await button(page, 'home').click(); await button(page, 'renamed.txt').click();
  await startRelocate(page); await button(page, 'home').click(); await button(page, 'Archive/').click();
  await chooseHere(page).click();
  await expect(page.locator('.path')).toContainText('Archive/renamed.txt');
  await page.reload();
  await button(page, 'Hub/').click(); await button(page, 'renamed.txt').click();
  await expect(page.locator('.path')).toContainText('Archive/renamed.txt');
});

/** Delete a home resource behind Notework's back, as another program would. */
async function deleteOutside(page: Page, name: string) {
  await page.evaluate(async (name) => {
    const app = await (await navigator.storage.getDirectory()).getDirectoryHandle('notework');
    for await (const bucket of (await app.getDirectoryHandle('documents')).values()) {
      if (bucket.kind === 'directory') await bucket.removeEntry(name, { recursive: true }).catch(() => {});
    }
  }, name);
}

test('a link to a missing file does not stop other files from being renamed', async ({ page }) => {
  await createNote(page, 'index.txt');
  await page.getByRole('textbox', { name: 'edit index.txt' }).fill('[[gone.txt]] [[kept.txt]]');
  await toolbar(page, 'exit').click();
  await expect(button(page, 'gone.txt')).toBeVisible();
  await deleteOutside(page, 'gone.txt');
  await button(page, 'kept.txt').click();
  await button(page, 'configure file').click(); await button(page, 'rename').click();
  const dialog = page.getByRole('dialog', { name: 'rename file' });
  await dialog.getByRole('textbox').fill('moved.txt');
  await dialog.getByRole('button', { name: 'rename and update links' }).click();
  await expect(page.getByRole('heading', { name: 'moved.txt', exact: true })).toBeVisible();
  await button(page, 'home').click(); await button(page, 'index.txt').click(); await openEditor(page);
  // The broken link is kept as written; the live one follows the rename.
  await expect(page.getByRole('textbox', { name: 'edit index.txt' })).toHaveText('[[gone.txt]] [[moved.txt]]');
});

test('back and forward follow renamed resources and skip deleted ones', async ({ page }) => {
  const missing = () => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => { const request = indexedDB.open('notework', 1); request.onsuccess = () => resolve(request.result); });
    const data = await new Promise<WorkspaceData>((resolve) => { const request = db.transaction('workspace').objectStore('workspace').get('current'); request.onsuccess = () => resolve(request.result); });
    db.close();
    return Object.values(data.missing ?? {}).map((item) => item.name);
  });
  await connectDocuments(page); await button(page, 'Documents/').click(); await button(page, 'Adobe/').click(); await button(page, 'notes.txt').click();
  await expect(page.getByRole('heading', { name: 'notes.txt', exact: true })).toBeVisible();
  await button(page, '..').click(); await expect(page.getByRole('heading', { name: 'Adobe/', exact: true })).toBeVisible();
  await button(page, 'configure folder').click(); await button(page, 'rename').click();
  const dialog = page.getByRole('dialog', { name: 'rename folder' });
  await dialog.getByRole('textbox').fill('Renamed');
  await dialog.getByRole('button', { name: 'rename and update links' }).click();
  await expect(page.getByRole('heading', { name: 'Renamed/', exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'notes.txt', exact: true })).toBeVisible();
  await expect(page.locator('.path')).toContainText('Documents/Renamed/notes.txt');
  await button(page, 'configure file').click(); await button(page, 'delete this file').click();
  await page.getByRole('dialog', { name: 'delete notes.txt?' }).getByRole('button', { name: 'delete file' }).click();
  await expect(page.getByRole('heading', { name: 'Renamed/', exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Renamed/', exact: true })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByRole('heading', { name: 'Renamed/', exact: true })).toBeVisible();
  await expect(button(page, 'notes.txt')).toHaveCount(0);
  expect(await missing()).toEqual([]);
});

test('an idle window does not undo what another window saved', async ({ page, context }) => {
  await createNote(page, 'first.txt');
  await toolbar(page, 'exit').click(); await button(page, 'home').click();
  const other = await context.newPage();
  await other.goto('/');
  await expect(button(other, 'first.txt')).toBeVisible();
  await createNote(other, 'second.txt');
  await expect.poll(async () => (await storedGraph(other)).sources.map((source) => source.name)).toEqual(['first.txt', 'second.txt']);
  await other.close();
  // Longer than the first window's refresh interval.
  await page.waitForTimeout(6500);
  expect((await storedGraph(page)).sources.map((source) => source.name)).toEqual(['first.txt', 'second.txt']);
});
