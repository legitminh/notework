import { sizeCanvas, rasterPoint, alpha, seedImage, pagePoint, pageStrokes, pagePaints, fileStrokes, drawOnPage } from './raster-helpers';
import { choiceMenu, chooseMenu, chosenLayerIndex, expectLayerCount, layerTool } from './menu-helpers';
import { test, expect, type Page } from '@playwright/test';
// Image codecs share the browser's raster resources; run these cases sequentially.
test.describe.configure({ mode: 'default', timeout: 90_000 });
const action = (page: Page, name: string) => page.locator(`[data-action=${JSON.stringify(name)}] button, [data-action=${JSON.stringify('child: ' + name)}] button, button[data-action=${JSON.stringify(name)}]`);
const textTools = (page: Page) => page.getByRole('group', { name: 'editor toolbar' });
const drawTools = (page: Page) => page.getByRole('group', { name: 'drawing toolbar' });
async function create(page: Page, name: string, type = 'text file') {
  await action(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill(name);
  await action(page, `create ${type}`).click();
  if (type === 'visual document') await sizeCanvas(page);
}
async function home(page: Page) { await action(page, 'home').click(); }
async function bytes(page: Page, name: string) {
  return page.evaluate(async (name) => {
    const app = await (await navigator.storage.getDirectory()).getDirectoryHandle('notework');
    const documents = await app.getDirectoryHandle('documents');
    for await (const bucket of documents.values()) {
      if (bucket.kind !== 'directory') continue;
      try { return Array.from(new Uint8Array(await (await (await bucket.getFileHandle(name)).getFile()).arrayBuffer())); }
      catch { /* Search isolated app-owned buckets. */ }
    }
    return null;
  }, name);
}
async function stroke(page: Page) {
  const canvas = page.getByRole('img', { name: /^drawing canvas for / });
  await expect(canvas).toBeVisible({ timeout: 30_000 });
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + 40); await page.mouse.down();
  await page.mouse.move(box.x + 180, box.y + 100, { steps: 5 }); await page.mouse.up();
}

test.beforeEach(async ({ page }) => { await page.goto('/'); await expect(action(page, 'app settings')).toBeEnabled({ timeout: 30_000 }); });

test('keyboard defaults, persisted settings, virtual ASCII text and real flick input', async ({ page }) => {
  await expect(page.locator('.keyboard-dock')).toHaveCount(0);
  await action(page, 'app settings').click(); await action(page, 'keyboard').click();
  await expect(choiceMenu(page, 'shortcut input space')).toHaveAttribute('data-value', 'alphanumeric');
  await expect(choiceMenu(page, 'virtual keyboard layout')).toHaveAttribute('data-value', 'ascii');
  await action(page, 'virtual keyboard: off').click();
  await expect(page.getByRole('region', { name: 'ASCII keyboard', exact: true })).toBeVisible();
  await action(page, 'back to app settings').click(); await action(page, 'close app settings').click();
  await action(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('keys.txt');
  await action(page, 'create text file').click();
  await action(page, 'open').click();
  const text = page.getByRole('textbox', { name: 'edit keys.txt', exact: true });
  await expect(text).toBeFocused();
  await page.locator('.keyboard-dock button').filter({ hasText: /^\[a\]$/ }).click();
  await expect(text).toHaveText('a');
  await page.locator('.keyboard-dock button').filter({ hasText: /^\[Enter\]$/ }).click();
  await expect(text.locator('.cm-line')).toHaveCount(2);
  await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  await home(page); await action(page, 'app settings').click(); await action(page, 'keyboard').click();
  await chooseMenu(page, 'virtual keyboard layout', 'flick-alpha');
  await page.reload();
  await action(page, 'keys.txt').click(); await action(page, 'open').click();
  await expect(page.locator('.keyflow-keyboard')).toHaveAttribute('data-layout', 'flick-alpha');
  const key = page.locator('.keyflow-flick-key').first();
  await expect(key).toBeVisible();
  const box = (await key.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y - 8); await page.mouse.up();
  await expect(text).toContainText('1');
});

test('virtual keyboard toggles immediately and stays responsive after modal search', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await action(page, 'app settings').click(); await action(page, 'keyboard').click();
  const dock = page.locator('.keyboard-dock');
  for (let cycle = 0; cycle < 2; cycle++) {
    await action(page, 'virtual keyboard: off').click();
    await expect(dock).toHaveCount(1);
    await expect(dock).toBeVisible();
    await expect(page.locator('html')).toHaveClass(/virtual-keyboard-open/);
    await expect(action(page, 'virtual keyboard: on')).toBeVisible();

    await page.keyboard.press('Control+Shift+p');
    const dialog = page.getByRole('dialog', { name: 'search all files', exact: true });
    await expect(dialog.locator('.keyboard-dock')).toBeVisible();
    const field = dialog.getByRole('searchbox');
    await expect(field).toHaveAttribute('inputmode', 'none');
    await dialog.locator('.keyboard-dock').getByRole('button', { name: 'a', exact: true }).click();
    await expect(field).toHaveValue('a');
    await dialog.getByRole('button', { name: 'exit search', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(dock).toBeVisible();

    await action(page, 'app settings').click(); await action(page, 'keyboard').click();
    await action(page, 'virtual keyboard: on').click();
    await expect(dock).toHaveCount(0);
    await expect(page.locator('html')).not.toHaveClass(/virtual-keyboard-open/);
    await expect(action(page, 'virtual keyboard: off')).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('notework:virtual-keyboard'))).toBe('false');
  }
  expect(errors).toEqual([]);
});

test('mod-4 uses spare space without narrowing editors and alternates gray with transparency', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await action(page, 'app settings').click(); await action(page, 'text editor').click();
  await action(page, 'line numbers: on').click();
  await action(page, 'back to app settings').click(); await action(page, 'close app settings').click();
  await action(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('lines.txt'); await action(page, 'create text file').click();
  await action(page, 'open').click();
  const text = page.getByRole('textbox', { name: 'edit lines.txt' }); await text.fill('zero\none\ntwo\nthree\nfour');
  await expect(page.locator('.cm-lineNumbers')).toHaveCount(0);
  const geometry = () => page.locator('.editor-container').evaluate(container => {
    const line = container.querySelector('.cm-line')!, content = container.querySelector('.cm-content')!;
    const box = container.getBoundingClientRect(), row = line.getBoundingClientRect();
    return { left: box.left, width: box.width, lineLeft: row.left, lineWidth: row.width,
      borderLeft: getComputedStyle(container).borderLeftWidth, borderRight: getComputedStyle(container).borderRightWidth,
      contentBorder: getComputedStyle(content).borderLeftWidth, linePadding: getComputedStyle(line).paddingLeft };
  });
  const wide = await geometry();
  expect(wide.left).toBe(0);
  expect([wide.borderLeft, wide.borderRight, wide.contentBorder, wide.linePadding]).toEqual(['0px', '0px', '0px', '0px']);
  await page.setViewportSize({ width: 390, height: 844 });
  // The editor resizes after the viewport does; wait for the new layout before measuring.
  await expect.poll(async () => (await geometry()).width).toBe(390);
  const narrow = await geometry();
  await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  await home(page); await action(page, 'app settings').click(); await action(page, 'text editor').click();
  await action(page, 'line index mod 4: off').click();
  await action(page, 'close app settings').click();
  await action(page, 'lines.txt').click(); await action(page, 'open').click();
  await expect(page.locator('.line-mod-0')).toHaveCount(2);
  await expect.poll(geometry).toEqual(narrow);
  await expect.poll(() => page.locator('.line-index').first().evaluate(line =>
    [getComputedStyle(line, '::before').width, getComputedStyle(line, '::after').width])).toEqual(['0px', '0px']);
  await page.setViewportSize({ width: 1800, height: 900 });
  await expect.poll(geometry).toEqual(wide);
  await expect.poll(() => page.locator('.line-index').first().evaluate(line =>
    parseFloat(getComputedStyle(line, '::after').width))).toBeCloseTo(1800 - wide.width, 0);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    const colors = await page.locator('.line-index').evaluateAll((lines) => lines.slice(0, 4).map((line) => {
      const left = getComputedStyle(line, '::before'), right = getComputedStyle(line, '::after');
      return [left.backgroundColor, right.backgroundColor];
    }));
    const gray = 'rgb(136, 136, 136)', clear = 'rgba(0, 0, 0, 0)';
    expect(colors).toEqual([[gray, gray], [clear, gray], [gray, clear], [clear, clear]]);
    await page.screenshot({ path: testInfo.outputPath(`line-index-${colorScheme}.png`) });
  }
});

test('Draw SVG enters drawing immediately; Delete drawing removes its reference and saved file', async ({ page }) => {
  await create(page, 'note.txt'); await action(page, 'open').click();
  await textTools(page).getByRole('button', { name: 'draw…', exact: true }).click();
  await page.getByRole('dialog', { name: 'choose drawing format' }).getByRole('button', { name: 'SVG', exact: true }).click();
  const canvas = page.getByRole('img', { name: /^drawing canvas for / });
  await expect(canvas).toBeVisible();
  const name = (await canvas.getAttribute('aria-label'))!.slice('drawing canvas for '.length);
  await stroke(page); await page.keyboard.press('Control+s');
  await expect.poll(() => bytes(page, name)).not.toBeNull();
  page.once('dialog', (dialog) => dialog.accept());
  await drawTools(page).getByRole('button', { name: 'editor', exact: true }).click();
  await page.getByRole('button', { name: 'delete drawing', exact: true }).click();
  await expect(textTools(page)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'edit note.txt' })).not.toContainText('svgpage');
  expect(await bytes(page, name)).toBeNull();
});

for (const format of ['png', 'jpeg', 'ora']) {
  test(`existing ${format} files open, draw, save as real encoded content, and reopen`, async ({ page }) => {
    test.setTimeout(90_000);
    await seedImage(page, `picture.${format}`);
    await action(page, 'open').click(); await stroke(page);
    if (format === 'ora') {
      await drawTools(page).getByRole('button', { name: 'layer', exact: true }).click();
      await layerTool(page, '+ layer').click();
      await expect.poll(() => chosenLayerIndex(page)).toBe(1);
      await expectLayerCount(page, 3);
      await page.keyboard.press('Escape');
      await stroke(page);
    }
    await drawTools(page).getByRole('button', { name: 'exit', exact: true }).click();
    await expect(action(page, 'open')).toBeVisible({ timeout: 30_000 });
    const data = (await bytes(page, `picture.${format}`))!;
    if (format === 'png') expect(data.slice(0, 8)).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    if (format === 'jpeg') expect(data.slice(0, 3)).toEqual([255, 216, 255]);
    if (format === 'ora') expect(data.slice(0, 2)).toEqual([80, 75]);
    await page.reload(); await action(page, `picture.${format}`).click(); await action(page, 'open').click();
    await expect(page.getByRole('img', { name: `drawing canvas for picture.${format}` })).toBeVisible();
    if (format === 'ora') { await drawTools(page).getByRole('button', { name: 'layer', exact: true }).click(); await expectLayerCount(page, 3); }
    await expect(page.locator('canvas.visual-canvas')).toBeVisible();
  });
}

test('clicking a drawing in a note opens the regular drawing editor, and exit returns to the note', async ({ page }) => {
  await create(page, 'note.txt'); await action(page, 'open').click();
  await textTools(page).getByRole('button', { name: 'draw…', exact: true }).click();
  await page.getByRole('dialog', { name: 'choose drawing format' }).getByRole('button', { name: 'SVG', exact: true }).click();
  const canvas = page.getByRole('img', { name: /^drawing canvas for / });
  await expect(canvas).toBeVisible();
  const name = (await canvas.getAttribute('aria-label'))!.slice('drawing canvas for '.length);
  // The drawing is its own file in the regular editor, not inside the note.
  await expect(page.getByRole('textbox', { name: 'edit note.txt' })).toHaveCount(0);
  await stroke(page);
  await drawTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  const note = page.getByRole('textbox', { name: 'edit note.txt' });
  await expect(note).toContainText(`svgpage[${name}]`);
  await expect.poll(() => bytes(page, name)).not.toBeNull();
  await note.press('ArrowDown');
  await page.getByRole('button', { name: `edit drawing ${name}`, exact: true }).click();
  await expect(page.getByRole('img', { name: `drawing canvas for ${name}`, exact: true })).toBeVisible();
  expect(await pageStrokes(page.getByRole('img', { name: `drawing canvas for ${name}`, exact: true }))).toHaveLength(1);
  await drawTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  await expect(note).toBeVisible();
  await expect(textTools(page)).toBeVisible();
});

test('the drawing format choice offers only SVG and visual documents, and inserts the visual page directive', async ({ page }) => {
  await create(page, 'images.txt'); await action(page, 'open').click();
  await textTools(page).getByRole('button', { name: 'draw…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'choose drawing format' });
  await expect(dialog.locator('.editor-controls button')).toHaveText([/SVG$/, /visual document$/]);
  await dialog.getByRole('button', { name: 'visual document', exact: true }).click();
  await sizeCanvas(page);
  await stroke(page); await drawTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  // Exiting leaves the cursor at the end of the page command; move below it to show the preview.
  await expect(page.getByRole('textbox', { name: /^edit / })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  const text = page.getByRole('textbox', { name: 'edit images.txt' });
  await expect(page.getByRole('button', { name: /^edit drawing visual-[0-9a-f]{8}\/visual-[0-9a-f]{8}\.visual$/ })).toBeVisible();
  await text.press('Control+s'); await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  expect(Buffer.from((await bytes(page, 'images.txt'))!).toString()).toMatch(/\\visualpage\[visual-.*\.visual\]/);
});

test('Cmd/Ctrl+Shift+P searches from root with separate open and navigation actions', async ({ page }) => {
  await create(page, 'other.txt'); await home(page); await create(page, 'source.txt'); await action(page, 'open').click();
  const source = page.getByRole('textbox', { name: 'edit source.txt' }); await source.fill('Keep this draft');
  await page.keyboard.down('Meta'); await expect(page.getByLabel('Command and Control shortcuts')).toBeVisible();
  await page.keyboard.press('Shift+p'); await page.keyboard.up('Meta');
  const dialog = page.getByRole('dialog', { name: 'search all files', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('searchbox').fill('other');
  await expect(dialog.locator('.search-status')).toContainText('1 result found');
  const row = dialog.locator('.search-result-row').filter({ has: action(page, 'other.txt') });
  expect(await row.locator(':scope > [data-action]').evaluateAll((actions) =>
    actions.map((action) => action.getAttribute('data-action')))).toEqual(['open', 'other.txt']);
  await row.locator('[data-action="open"] button').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'edit other.txt' })).toBeVisible();
  expect(Buffer.from((await bytes(page, 'source.txt'))!).toString()).toBe('Keep this draft');
  await page.getByRole('textbox', { name: 'edit other.txt' }).fill('Save before navigating');
  await page.keyboard.press('Control+Shift+p'); await dialog.getByRole('searchbox').fill('source');
  await dialog.locator('[data-action="source.txt"] button').click();
  await expect(dialog).toHaveCount(0);
  await expect(action(page, 'open')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'edit source.txt' })).toHaveCount(0);
  expect(Buffer.from((await bytes(page, 'other.txt'))!).toString()).toBe('Save before navigating');

  // Quick-open also enters the editor when its result is already selected.
  await page.keyboard.press('Control+Shift+p'); await dialog.getByRole('searchbox').fill('source');
  await dialog.locator('[data-action="open"] button').click();
  await expect(dialog).toHaveCount(0);
  await expect(source).toBeVisible();
  await source.fill('Save this file too');
  await page.keyboard.press('Control+Shift+p'); await dialog.getByRole('searchbox').fill('source');
  await dialog.locator('[data-action="source.txt"] button').click();
  await expect(dialog).toHaveCount(0);
  await expect(source).toHaveCount(0);
  await expect(action(page, 'open')).toBeVisible();
  expect(Buffer.from((await bytes(page, 'source.txt'))!).toString()).toBe('Save this file too');
});

test('imported image pixels survive drawing, and image links export and rename correctly', async ({ page }) => {
  await create(page, 'photo-note.txt'); await action(page, 'open').click();
  const png = await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 200;
    const context = canvas.getContext('2d')!; context.fillStyle = '#e00000'; context.fillRect(0, 0, 400, 200);
    const blob = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!)));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  await page.getByLabel('image file to insert').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from(png) });
  const canvas = page.getByRole('img', { name: /^drawing canvas for photo-.*\.png/ });
  await expect(canvas).toBeVisible();
  const name = (await canvas.getAttribute('aria-label'))!.slice('drawing canvas for '.length);
  await stroke(page); await drawTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  // Exiting leaves the cursor at the end of the page command; move below it to show the preview.
  await expect(page.getByRole('textbox', { name: /^edit / })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  const preview = page.getByRole('button', { name: `edit drawing ${name}` });
  await expect(preview.locator('image')).toHaveAttribute('href', /^data:image\/png/);
  await textTools(page).getByRole('button', { name: 'export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'export', exact: true });
  await expect(dialog.getByRole('button', { name: 'download PDF', exact: true })).toBeEnabled();
  const downloaded = page.waitForEvent('download'); await dialog.getByRole('button', { name: 'download PDF', exact: true }).click();
  expect((await downloaded).suggestedFilename()).toBe('photo-note.pdf');
  await expect(dialog).toHaveCount(0);
  await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  const saved = await bytes(page, name);
  const pixel = await page.evaluate(async data => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(data!)], { type: 'image/png' }));
    const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
    const context = canvas.getContext('2d')!; context.drawImage(bitmap, 0, 0); bitmap.close();
    return Array.from(context.getImageData(390, 190, 1, 1).data);
  }, saved);
  expect(pixel).toEqual([224, 0, 0, 255]);
  await action(page, name).click(); await action(page, 'configure file').click(); await action(page, 'rename').click();
  const rename = page.getByRole('dialog', { name: 'rename file' }); await rename.getByRole('textbox').fill('renamed.png');
  await rename.getByRole('button', { name: 'rename and update links', exact: true }).click();
  await expect(rename).not.toBeVisible();
  await expect(page.getByRole('heading', { name: 'renamed.png', exact: true })).toBeVisible();
  expect(Buffer.from((await bytes(page, 'photo-note.txt'))!).toString()).toContain('\\pngpage[renamed.png]');
});

test('virtual keyboard remains usable inside modal global search', async ({ page }) => {
  await create(page, 'apple.txt'); await home(page); await action(page, 'app settings').click(); await action(page, 'keyboard').click();
  await action(page, 'virtual keyboard: off').click(); await action(page, 'close app settings').click();
  await page.keyboard.press('Control+Shift+p');
  const dialog = page.getByRole('dialog', { name: 'search all files', exact: true });
  await expect(dialog.getByRole('searchbox')).toBeFocused();
  for (const key of ['a', 'p', 'p']) await dialog.locator('.keyboard-dock').getByRole('button', { name: key, exact: true }).click();
  await expect(dialog.getByRole('searchbox')).toHaveValue('app');
  await expect(dialog.locator('[data-action="apple.txt"] button')).toBeVisible();
  await dialog.getByRole('button', { name: 'exit search', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.keyboard-dock')).toBeVisible();
});

test('updated flick keyboard enters uppercase and editing gestures in the editor and search', async ({ page }) => {
  await create(page, 'gestures.txt'); await home(page); await action(page, 'app settings').click(); await action(page, 'keyboard').click();
  await chooseMenu(page, 'virtual keyboard layout', 'flick-alpha');
  await action(page, 'virtual keyboard: off').click(); await action(page, 'close app settings').click();
  await action(page, 'gestures.txt').click(); await action(page, 'open').click();
  const editor = page.getByRole('textbox', { name: 'edit gestures.txt', exact: true });
  await editor.fill('ab');
  const keyboard = page.locator('.keyflow-keyboard[data-layout="flick-alpha"]');
  await expect(keyboard.locator('.keyboard-row')).toHaveCount(3);
  for (const row of await keyboard.locator('.keyboard-row').all()) await expect(row.getByRole('button')).toHaveCount(10);
  async function flick(key: string, direction: 'left' | 'down' | 'up') {
    const box = (await keyboard.getByRole('button', { name: key, exact: true }).boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y); await page.mouse.down();
    await page.mouse.move(direction === 'left' ? box.x - 8 : x,
      direction === 'up' ? box.y - 8 : direction === 'down' ? box.y + box.height + 8 : y);
    await page.mouse.up();
  }
  await flick('q', 'down'); await expect(editor).toHaveText('abQ');
  await flick('escape', 'left'); await expect(editor).toHaveText('ab');
  await keyboard.getByRole('button', { name: 'escape', exact: true }).press('Alt+ArrowRight');
  await expect(editor).toHaveText('ab  ');
  await flick('space', 'left'); await keyboard.getByRole('button', { name: 'z', exact: true }).click();
  await expect(editor).toHaveText('ab z ');
  await flick('q', 'up'); await expect(editor).toHaveText('ab z1 ');
  await keyboard.getByRole('button', { name: 'escape', exact: true }).click();
  await expect(editor).not.toBeFocused();
  await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();

  await page.keyboard.press('Control+Shift+p');
  const dialog = page.getByRole('dialog', { name: 'search all files', exact: true });
  await dialog.getByRole('searchbox').fill('gestures');
  await expect(dialog.locator('.search-status')).toContainText('1 result found');
  await dialog.locator('.keyboard-dock').getByRole('button', { name: 'escape', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'search all files and folders' })).toBeFocused();
  await expect(dialog.getByRole('searchbox')).toHaveValue('gestures');
  await dialog.locator('[data-action="open"] button').click();
  await expect(editor).toHaveText('ab z1 ');
});

test('navigation previews are read only, render prettify, and open the matching editor', async ({ page }) => {
  await create(page, 'preview.txt'); await action(page, 'open').click();
  const editor = page.getByRole('textbox', { name: 'edit preview.txt', exact: true });
  await editor.fill('\\prettify\nParent\n\tChild\n\t\tLeaf\nOther');
  await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  const preview = page.locator('.file-preview');
  await expect(preview.locator('.cm-pretty-heading')).toHaveCount(2);
  await expect(preview.locator('.cm-content')).toHaveAttribute('contenteditable', 'false');
  await expect(preview.locator('.cm-pretty-heading').first()).toHaveCSS('color', 'rgb(128, 0, 0)');
  await expect(preview.locator('.cm-pretty-heading').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(preview.locator('.cm-pretty-line').filter({ hasText: 'Leaf' })).toHaveCSS('color', colorScheme === 'dark' ? 'rgb(204, 204, 204)' : 'rgb(51, 51, 51)');
  }
  const hues = await preview.locator('.cm-pretty-heading').evaluateAll(lines => lines.map(line => (line as HTMLElement).style.getPropertyValue('--pretty-hue')));
  expect(hues).toEqual(['0', '45']);
  const shades = await preview.locator('.cm-pretty-heading').first().evaluate(line => {
    const root = document.documentElement;
    const saved = root.style.getPropertyValue('--pretty-lightness');
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d')!;
    const result = ['25%', '75%'].map(lightness => {
      root.style.setProperty('--pretty-lightness', lightness);
      context.fillStyle = getComputedStyle(line).color; context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data);
    });
    if (saved) root.style.setProperty('--pretty-lightness', saved); else root.style.removeProperty('--pretty-lightness');
    return result;
  });
  expect(shades).toEqual([[128, 0, 0, 255], [255, 128, 128, 255]]);
  await expect(preview.getByRole('button', { name: 'open preview.txt from preview', exact: true })).toBeVisible();
  await preview.getByRole('button', { name: 'open preview.txt from preview', exact: true }).click();
  await expect(editor).toBeEditable();
  await expect(editor).toContainText('Parent');
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(editor.locator('.cm-pretty-line').filter({ hasText: 'Leaf' })).toHaveCSS('color', colorScheme === 'dark' ? 'rgb(204, 204, 204)' : 'rgb(51, 51, 51)');
  }
});

test('bracket shortcuts traverse separate navigation and editor histories and branch after going back', async ({ page }) => {
  await seedImage(page, 'third.png', 400, 200); await home(page);
  await create(page, 'first.txt'); await action(page, 'open').click();
  await page.getByRole('textbox', { name: 'edit first.txt', exact: true }).fill('first');
  await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  await home(page); await create(page, 'second.txt'); await action(page, 'open').click();
  const second = page.getByRole('textbox', { name: 'edit second.txt', exact: true });
  await second.fill('second');
  await page.keyboard.press('ControlOrMeta+[');
  await expect(second).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+[');
  await expect(page.getByRole('textbox', { name: 'edit first.txt', exact: true })).toHaveText('first');
  await expect(textTools(page)).toBeFocused();
  await page.keyboard.press('ControlOrMeta+]');
  await expect(second).toHaveText('second');
  await expect(textTools(page)).toBeFocused();
  await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  await expect(page.locator('.file-preview')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+[');
  await expect(page.getByRole('heading', { name: 'home', exact: true })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+]');
  await expect(page.getByRole('button', { name: 'open: second.txt', exact: true })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+[');
  await expect(page.getByRole('heading', { name: 'home', exact: true })).toBeVisible();
  await action(page, 'first.txt').click();
  await expect(page.getByRole('button', { name: 'open: first.txt', exact: true })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+]');
  await expect(page.getByRole('button', { name: 'open: first.txt', exact: true })).toBeVisible();
  await home(page); await action(page, 'third.png').click(); await action(page, 'open').click();
  await expect(page.getByRole('img', { name: 'drawing canvas for third.png', exact: true })).toBeVisible();
  await page.keyboard.press('Escape'); await page.keyboard.press('ControlOrMeta+[');
  await expect(second).toHaveText('second'); await expect(textTools(page)).toBeFocused();
  await page.keyboard.press('ControlOrMeta+]');
  await expect(drawTools(page)).toBeFocused();
});

test('pen size uses a nested Keyflow slider, remains scoped, and survives SVG save/reopen', async ({ page }) => {
  await create(page, 'sized.svg', 'svg file'); await action(page, 'open').click();
  await drawTools(page).getByRole('button', { name: 'brush 1', exact: true }).click();
  const slider = page.getByRole('slider', { name: 'pen size', exact: true });
  await expect(slider).toBeVisible();
  const old = Number(await slider.getAttribute('aria-valuenow'));
  // The same persistent positional slider controls as visual documents.
  await page.getByRole('button', { name: /Increase pen size$/ }).click();
  await expect.poll(async () => Number(await slider.getAttribute('aria-valuenow'))).toBeGreaterThan(old);
  const size = Number(await slider.getAttribute('aria-valuenow'));
  await page.keyboard.press('Escape');
  await expect(slider).toHaveCount(0);
  const canvas = page.getByRole('img', { name: /^drawing canvas for / });
  await drawOnPage(page, canvas, [[40, 40], [180, 100]]);
  await expect.poll(async () => (await pagePaints(canvas)).map((paint) => paint.size)).toEqual([size]);
  await drawTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  await action(page, 'open').click();
  await expect.poll(async () => (await pagePaints(canvas)).map((paint) => paint.size)).toEqual([size]);
});

test('editor toolbars are one button row tall on an iPad, with no space below', async ({ page }) => {
  // One brush slot: the default four (each its own button) wrap an iPad's drawing toolbar to a second row.
  await page.evaluate(() => localStorage.setItem('notework:brush-slot-count', '1'));
  await page.reload(); await expect(action(page, 'app settings')).toBeEnabled({ timeout: 30_000 });
  await page.setViewportSize({ width: 820, height: 1180 });
  const minBox = () => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--min-box')));
  const measure = (toolbar: string, below: string) => page.evaluate(([toolbar, below]) => {
    const bar = document.querySelector<HTMLElement>(toolbar)!.getBoundingClientRect();
    const next = document.querySelector<HTMLElement>(below)!.getBoundingClientRect();
    return { height: bar.height, gap: next.top - bar.bottom };
  }, [toolbar, below]);
  await create(page, 'row.svg', 'svg file'); await action(page, 'open').click();
  await expect(drawTools(page)).toBeVisible();
  const svg = await measure('.standalone-drawing-editor > .drawing-bar', '.standalone-drawing-editor > .drawing-surface');
  expect(svg.height).toBeLessThanOrEqual(await minBox() + 6);
  expect(svg.gap).toBeLessThanOrEqual(2);
  await drawTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  await home(page); await create(page, 'row.txt'); await action(page, 'open').click();
  await expect(textTools(page)).toBeVisible();
  const text = await measure('.editor-toolbar-slot', '.editor-scroll');
  expect(text.height).toBeLessThanOrEqual(await minBox() + 6);
  expect(text.gap).toBeLessThanOrEqual(2);
});

test('page and inline drawing tools take their font size from the min-box setting', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const measure = (selector: string) => page.locator(selector).first().evaluate((button) => {
    const style = getComputedStyle(button), minBox = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--min-box'));
    return { font: parseFloat(style.fontSize) / minBox, height: button.getBoundingClientRect().height / minBox };
  });
  await action(page, 'app settings').click(); await action(page, 'appearance').click();
  await action(page, 'larger type').click(); await action(page, 'larger type').click();
  await action(page, 'back to app settings').click(); await action(page, 'close app settings').click();
  await action(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('sizes.txt'); await action(page, 'create text file').click();
  await action(page, 'open').click();
  await expect(textTools(page)).toBeVisible();
  const pageTools = await measure('.editor-toolbar-slot .editor-controls button');
  await textTools(page).getByRole('button', { name: 'draw…', exact: true }).click();
  await page.getByRole('dialog', { name: 'choose drawing format' }).getByRole('button', { name: 'SVG', exact: true }).click();
  await expect(drawTools(page)).toBeVisible();
  const inlineTools = await measure('.drawing-bar .editor-controls button');
  expect(inlineTools).toEqual(pageTools);
  expect(pageTools.font).toBeCloseTo(.44, 2);
  expect(pageTools.height).toBeCloseTo(1, 2);
});

test('line numbers label an image display as one tall line at its top left', async ({ page }) => {
  await create(page, 'numbered.txt'); await action(page, 'open').click();
  const text = page.getByRole('textbox', { name: 'edit numbered.txt' });
  await text.fill('first\nsecond\n'); await text.press('ControlOrMeta+End');
  await textTools(page).getByRole('button', { name: 'draw…', exact: true }).click();
  await page.getByRole('dialog', { name: 'choose drawing format' }).getByRole('button', { name: 'SVG', exact: true }).click();
  await drawTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  await text.press('ControlOrMeta+Home');
  const preview = page.getByRole('button', { name: /^edit drawing / });
  await expect(preview).toBeVisible();
  const number = page.locator('.cm-lineNumbers .cm-gutterElement').filter({ hasText: /^3$/ });
  await expect(number).toBeVisible();
  // CodeMirror re-measures the gutter in a later frame once the image has its size.
  await expect.poll(async () => (await number.boundingBox())!.height - (await preview.boundingBox())!.height).toBeGreaterThan(-2);
  const [gutter, image] = [(await number.boundingBox())!, (await preview.boundingBox())!];
  expect(Math.abs(gutter.y - image.y)).toBeLessThanOrEqual(1);
  expect(gutter.x + gutter.width).toBeLessThanOrEqual(image.x + 1);
});

test('SVG drawings share the visual document color wheel, palette and recent colors, and keep stroke colors', async ({ page }) => {
  await create(page, 'colors.svg', 'svg file'); await action(page, 'open').click();
  const tools = drawTools(page);
  const canvas = page.getByRole('img', { name: /^drawing canvas for / });
  const colors = async () => (await pagePaints(canvas)).map((paint) => paint.color);
  // Ink is the default and follows the theme.
  await drawOnPage(page, canvas, [[40, 40], [180, 100]]);
  await expect.poll(colors).toEqual(['currentColor']);
  await tools.getByRole('button', { name: 'brush 1', exact: true }).click();
  await expect(page.getByRole('slider', { name: /^color wheel/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'use ink color (follows theme)', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'palette slot 2: #c92a2a', exact: true }).click();
  await expect(page.getByRole('button', { name: 'palette slot 2: #c92a2a', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // The hex schema: no "#", and entering the field selects it all, so typing replaces the color of the selected slot.
  await page.getByRole('button', { name: 'color schema', exact: true }).click();
  await page.getByRole('button', { name: /^(\S+ )?hex$/ }).click();
  await page.getByRole('button', { name: 'hex color', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'hex color', exact: true })).toHaveValue('c92a2a');
  await page.keyboard.type('0ca678'); await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'palette slot 2: #0ca678', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await drawOnPage(page, canvas, [[40, 160], [200, 180]]);
  await expect.poll(colors).toEqual(['currentColor', '#0ca678']);
  await tools.getByRole('button', { name: 'brush 1', exact: true }).click();
  // Recent colors leave out the color in use: on the ink slot, the green stroke's color is listed.
  await page.getByRole('button', { name: 'palette slot 1: ink', exact: true }).click();
  await page.getByRole('button', { name: 'recent colors', exact: true }).click();
  await expect(page.getByRole('button', { name: /^(\S+ )?#0ca678$/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'palette slot 2: #0ca678', exact: true }).click();
  await page.keyboard.press('Escape');
  await tools.getByRole('button', { name: 'exit', exact: true }).click();
  // Saved as standard SVG paint, so the preview and reopened editor keep it.
  // Exiting saves in the background; wait for the file to hold both strokes.
  await expect.poll(async () => new TextDecoder().decode(new Uint8Array((await bytes(page, 'colors.svg')) ?? []))).toMatch(/(?:fill|stroke)="#0ca678"/);
  const saved = new TextDecoder().decode(new Uint8Array((await bytes(page, 'colors.svg'))!));
  expect(saved).toMatch(/<path (?:fill|stroke)="currentColor"[^>]* d="M[^"]+"\/>/);
  await action(page, 'open').click();
  await expect.poll(colors).toEqual(['currentColor', '#0ca678']);
  // The palette and pen color persist for every SVG drawing in this browser.
  await page.reload(); await action(page, 'colors.svg').click(); await action(page, 'open').click();
  await drawTools(page).getByRole('button', { name: 'brush 1', exact: true }).click();
  await expect(page.getByRole('button', { name: 'palette slot 2: #0ca678', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('SVG shape tool sits beside the brush, with lines among its shapes, fills, and its own settings', async ({ page }) => {
  await create(page, 'shapes.svg', 'svg file'); await action(page, 'open').click();
  const tools = drawTools(page);
  const canvas = page.getByRole('img', { name: /^drawing canvas for / });
  await expect(canvas).toBeVisible({ timeout: 30_000 });
  const count = async () => (await pageStrokes(canvas)).length;
  const points = async (index: number) => (await pageStrokes(canvas))[index].split(' ').map((pair) => pair.split(',').map(Number));

  // Only the brush slots draw freehand: there is no highlighter.
  await expect(tools.getByRole('button', { name: 'highlighter', exact: true })).toHaveCount(0);

  // A straight line is one of the shapes, and keeps only its two ends however the pointer wanders.
  await expect(tools.getByRole('button', { name: 'line', exact: true })).toHaveCount(0);
  await tools.getByRole('button', { name: 'shape (rectangle)', exact: true }).click();
  await tools.getByRole('button', { name: 'shape (rectangle)', exact: true }).click();
  await expect(page.getByRole('slider', { name: 'shape size', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'line', exact: true }).click();
  await expect(page.getByRole('button', { name: 'fill shape', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(tools.getByRole('button', { name: 'shape (line)', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await drawOnPage(page, canvas, [[40, 140], [120, 260], [240, 160]]);
  await expect.poll(count).toBe(1);
  expect(await points(0)).toEqual([[40, 140], [240, 160]]);

  // Shapes: choose square, rectangle, circle or oval in the shape settings.
  await tools.getByRole('button', { name: 'shape (line)', exact: true }).click();
  await page.getByRole('button', { name: 'rectangle', exact: true }).click();
  await page.keyboard.press('Escape');
  await drawOnPage(page, canvas, [[40, 300], [240, 360]]);
  await expect.poll(count).toBe(2);
  expect(await points(1)).toEqual([[40, 300], [240, 300], [240, 360], [40, 360], [40, 300]]);
  await tools.getByRole('button', { name: 'shape (rectangle)', exact: true }).click();
  await expect(page.getByRole('slider', { name: 'shape size', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'oval', exact: true }).click();
  await expect(page.getByRole('button', { name: 'oval', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(tools.getByRole('button', { name: 'shape (oval)', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await drawOnPage(page, canvas, [[300, 300], [500, 380]]);
  await expect.poll(count).toBe(3);
  const oval = await points(2);
  expect(oval.length).toBeGreaterThan(20);
  expect(oval[0]).toEqual(oval.at(-1));
  const xs = oval.map(([x]) => x), ys = oval.map(([, y]) => y);
  expect((Math.max(...xs) - Math.min(...xs)) / (Math.max(...ys) - Math.min(...ys))).toBeCloseTo(200 / 80, 0);
  await tools.getByRole('button', { name: 'shape (oval)', exact: true }).click();
  await page.getByRole('button', { name: 'square', exact: true }).click();
  await page.keyboard.press('Escape');
  await drawOnPage(page, canvas, [[40, 420], [240, 460]]);
  await expect.poll(count).toBe(4);
  expect(await points(3)).toEqual([[40, 420], [80, 420], [80, 460], [40, 460], [40, 420]]);
  // A click without a drag adds no shape.
  const at = await pagePoint(canvas, 600, 100);
  await page.mouse.click(at.x, at.y);
  await expect.poll(count).toBe(4);

  // A filled shape is its inside; the bucket fills a closed area as a vector outline too.
  await tools.getByRole('button', { name: 'shape (square)', exact: true }).click();
  await page.getByRole('button', { name: 'fill shape', exact: true }).click();
  await page.keyboard.press('Escape');
  await drawOnPage(page, canvas, [[600, 300], [700, 400]]);
  await expect.poll(count).toBe(5);
  await tools.getByRole('button', { name: 'bucket', exact: true }).click();
  const inside = await pagePoint(canvas, 60, 330);
  await page.mouse.click(inside.x, inside.y);
  await expect.poll(async () => canvas.evaluate((node) => (node as unknown as { visualEditor: { layers: { vector: { strokes: { fill?: boolean }[] } }[] } }).visualEditor.layers[0].vector.strokes.filter((stroke) => stroke.fill).length)).toBe(2);
  await expect.poll(count).toBe(6);

  // Everything saves as ordinary SVG paths and reopens.
  await tools.getByRole('button', { name: 'exit', exact: true }).click();
  await expect.poll(async () => new TextDecoder().decode(new Uint8Array((await bytes(page, 'shapes.svg')) ?? [])).match(/data-fill="1"/g)?.length).toBe(2);
  await action(page, 'open').click();
  await expect.poll(count).toBe(6);
  // Tool settings persist in this browser.
  await page.reload(); await action(page, 'shapes.svg').click(); await action(page, 'open').click();
  await expect(drawTools(page).getByRole('button', { name: 'shape (square)', exact: true })).toBeVisible();
});

test('SVG lasso works like visual documents: Clear, Deselect, Delete key, and Lasso again turns it off', async ({ page }) => {
  await create(page, 'select.svg', 'svg file'); await action(page, 'open').click();
  const tools = drawTools(page);
  const canvas = page.getByRole('img', { name: /^drawing canvas for / });
  await expect(canvas).toBeVisible({ timeout: 30_000 });
  const count = async () => (await pageStrokes(canvas)).length;
  for (const x of [60, 260]) await drawOnPage(page, canvas, [[x, 60], [x + 40, 80]]);
  await expect.poll(count).toBe(2);
  const lasso = (left: number) => drawOnPage(page, canvas, [[left, 30], [left + 100, 30], [left + 100, 120], [left, 120], [left, 30]]);
  await tools.getByRole('button', { name: 'lasso', exact: true }).click();
  await lasso(40);
  await expect(tools.getByRole('button', { name: 'clear selected strokes', exact: true })).toBeVisible();
  await tools.getByRole('button', { name: 'deselect', exact: true }).click();
  await expect(tools.getByRole('button', { name: 'deselect', exact: true })).toHaveCount(0);
  await lasso(240);
  // The selection outline is drawn with marching ants while strokes are selected.
  await expect(canvas.locator('.ants').first()).toBeVisible();
  await canvas.focus();
  await page.keyboard.press('Delete');
  await expect.poll(count).toBe(1);
  await expect(canvas.locator('.ants')).toHaveCount(0);
  await tools.getByRole('button', { name: 'lasso', exact: true }).click();
  await expect(tools.getByRole('button', { name: 'lasso', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect(tools.getByRole('button', { name: 'brush 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('raster eraser removes saved pixels locally, supports undo, and keeps surrounding pixels', async ({ page }) => {
  await create(page, 'erase-note.txt'); await action(page, 'open').click();
  const png = await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 200;
    const context = canvas.getContext('2d')!; context.fillStyle = 'red'; context.fillRect(0, 0, 400, 200);
    const blob = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!)));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  await page.getByLabel('image file to insert').setInputFiles({ name: 'erase.png', mimeType: 'image/png', buffer: Buffer.from(png) });
  const canvas = page.getByRole('img', { name: /^drawing canvas for erase-.*\.png/ });
  await expect(canvas).toBeVisible();
  const name = (await canvas.getAttribute('aria-label'))!.slice('drawing canvas for '.length);
  const eraser = drawTools(page).getByRole('button', { name: 'eraser', exact: true });
  await eraser.click(); await eraser.click();
  const slider = page.getByRole('slider', { name: 'eraser size', exact: true });
  await expect(slider).toBeVisible();
  // Persistent positional slider controls: tap the increase control.
  await page.getByRole('button', { name: /Increase eraser size$/ }).click();
  await page.keyboard.press('Escape');
  const box = (await canvas.boundingBox())!;
  const center = await rasterPoint(canvas,200,100);
  await page.mouse.move(center.x - 12, center.y); await page.mouse.down();
  await page.mouse.move(center.x + 12, center.y, { steps: 8 }); await page.mouse.up();
  await expect.poll(() => alpha(canvas,200,100)).toBe(0);
  await drawTools(page).getByRole('button', { name: 'undo', exact: true }).click();
  await expect.poll(() => alpha(canvas,200,100)).toBe(255);
  await drawTools(page).getByRole('button', { name: 'redo', exact: true }).click();
  await drawTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  await expect(textTools(page)).toBeVisible();
  const data = await bytes(page, name);
  const pixels = await page.evaluate(async data => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(data!)], { type: 'image/png' }));
    const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
    const context = canvas.getContext('2d')!; context.drawImage(bitmap, 0, 0); bitmap.close();
    return [Array.from(context.getImageData(200, 100, 1, 1).data), Array.from(context.getImageData(50, 50, 1, 1).data)];
  }, data);
  expect(pixels).toEqual([[0, 0, 0, 0], [255, 0, 0, 255]]);
});

test('filename opens separately, and a long preview click opens the clicked text position', async ({ page }) => {
  await create(page, 'long-preview.txt'); await action(page, 'open').click();
  const editor = page.getByRole('textbox', { name: 'edit long-preview.txt', exact: true });
  await editor.fill(Array.from({ length: 800 }, (_, i) => `Line ${i + 1}: preview content`).join('\n'));
  await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  const preview = page.locator('.file-preview');
  const title = page.getByRole('button', { name: 'open: long-preview.txt', exact: true });
  await expect(title).toBeVisible();
  await expect(title.locator('..').locator('..')).not.toHaveClass(/file-preview/);
  await page.mouse.move(0, 0);
  await expect(preview.locator('.preview-open-hint')).toHaveCSS('opacity', '0');
  await expect(preview.locator('.cm-line').first()).toBeVisible();
  await page.locator('.viewport').evaluate(viewport => {
    const content = document.querySelector('.file-preview .cm-content')!;
    const rect = content.getBoundingClientRect();
    const height = parseFloat(getComputedStyle(content).lineHeight);
    viewport.scrollBy({ top: rect.top + 499 * height - 200, behavior: 'instant' });
  });
  const line = preview.locator('.cm-line').filter({ hasText: /^Line 500:/ });
  await expect(line).toBeInViewport();
  const box = (await line.boundingBox())!;
  await page.mouse.move(box.x + 5, box.y + box.height / 2);
  await expect(preview.locator('.preview-open-hint')).toHaveCSS('opacity', '1');
  await page.mouse.click(box.x + 5, box.y + box.height / 2);
  await expect(editor).toBeFocused();
  await expect(editor.locator('.cm-line').filter({ hasText: /^Line 500:/ })).toBeInViewport();
  expect(await page.locator('.editor-scroll').evaluate(element => element.scrollTop)).toBeGreaterThan(1000);
  await page.keyboard.insertText('@');
  await expect(editor.locator('.cm-line').filter({ hasText: /@/ })).toHaveText(/^@?L?@?ine 500:/);
});

test('system is the default theme and Keyflow dropdown persists explicit choices', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await action(page, 'app settings').click(); await action(page, 'appearance').click();
  const menu = () => page.getByRole('button', { name: /^color theme:/ });
  await expect(menu()).toHaveAttribute('aria-label', 'color theme: system');
  await expect(page.locator('html')).toHaveCSS('--background', 'hsl(0, 0%, 0%)');
  await menu().click();
  const choices = page.getByRole('region', { name: 'color theme: system' });
  await expect(choices).toBeInViewport();
  await expect(choices.getByRole('list').getByRole('button')).toHaveCount(3);
  await choices.getByRole('button', { name: /light$/ }).click();
  await expect(page.locator('html')).toHaveCSS('--background', 'hsl(0, 0%, 100%)');
  await page.emulateMedia({ colorScheme: 'light' }); await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveCSS('--background', 'hsl(0, 0%, 100%)');
  await page.reload(); await action(page, 'app settings').click(); await action(page, 'appearance').click();
  await expect(menu()).toHaveAttribute('aria-label', 'color theme: light');
  await menu().click(); await page.getByRole('region', { name: 'color theme: light' }).getByRole('button', { name: /system$/ }).click();
  await expect(page.locator('html')).toHaveCSS('--background', 'hsl(0, 0%, 0%)');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveCSS('--background', 'hsl(0, 0%, 100%)');
});

test('page embeds are indented, inherit pretty, save graph links, and open with editor history', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await create(page, 'child.txt'); await action(page, 'open').click();
  await page.getByRole('textbox', { name: 'edit child.txt', exact: true }).fill('Child\n  Leaf\nTail');
  await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  await home(page); await create(page, 'parent.txt'); await action(page, 'open').click();
  const parent = page.getByRole('textbox', { name: 'edit parent.txt', exact: true });
  await parent.fill('\\pretty\nRoot\n  \\page[child.txt]\nEnd');
  const embedded = page.getByRole('region', { name: 'referenced file child.txt', exact: true });
  await expect(embedded.locator('.cm-content')).toHaveAttribute('contenteditable', 'false');
  await expect(embedded.locator('.cm-line').first()).toHaveText('  Child');
  await expect(embedded.locator('.cm-line').nth(1)).toHaveText('    Leaf');
  await expect(embedded.locator('.cm-pretty-heading')).toHaveCSS('color', 'rgb(128, 96, 0)');
  const embeddedBase = await embedded.locator('.cm-editor').evaluate(element => parseFloat(getComputedStyle(element).fontSize));
  await expect(embedded.locator('.cm-pretty-text')).toHaveCSS('font-size', `${embeddedBase * 1.5}px`);
  for (const edge of ['paddingTop', 'paddingBottom'] as const) {
    expect(await embedded.locator('.cm-pretty-heading').evaluate((element, edge) => parseFloat(getComputedStyle(element)[edge]), edge)).toBeCloseTo(embeddedBase * 1.5 * .83, 2);
  }
  await embedded.getByRole('button', { name: 'open child.txt from preview', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'edit child.txt', exact: true })).toHaveText('Child  LeafTail');
  await page.keyboard.press('Escape'); await page.keyboard.press('ControlOrMeta+[');
  await expect(parent).toBeVisible(); await expect(textTools(page)).toBeFocused();
  await expect(embedded).toBeVisible();
  expect(Buffer.from((await bytes(page, 'parent.txt'))!).toString()).toContain('\\page[child.txt]');
  expect(Buffer.from((await bytes(page, 'child.txt'))!).toString()).toBe('Child\n  Leaf\nTail');
  expect(errors).toEqual([]);
});

test('nested page references stop cycles and missing references do not create files', async ({ page }) => {
  await create(page, 'cycle.txt'); await action(page, 'open').click();
  const editor = page.getByRole('textbox', { name: 'edit cycle.txt', exact: true });
  await editor.fill('\\page[cycle.txt]\n\\page[missing.txt]\nEnd');
  await expect(page.getByText('circular page reference: cycle.txt', { exact: true })).toBeVisible();
  await expect(page.getByText('referenced file “missing.txt” is unavailable.', { exact: true })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  expect(await bytes(page, 'missing.txt')).toBeNull();
});

test('online page and image references show read-only and are never resolved, created, or edited', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const requests: { url: string; cookie?: string }[] = [];
  await page.route('https://example.test/**', async (route) => {
    const url = route.request().url();
    requests.push({ url, cookie: route.request().headers().cookie });
    if (url.endsWith('.svg')) return route.fulfill({ status: 200, contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#3070c0"/></svg>' });
    return route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', headers: { 'access-control-allow-origin': '*' }, body: 'hello from the web\nsecond line' });
  });
  await page.route('https://blocked.test/**', (route) => route.abort('failed'));
  await create(page, 'online.txt'); await action(page, 'open').click();
  const editor = page.getByRole('textbox', { name: 'edit online.txt', exact: true });
  await editor.fill('\\page[https://example.test/notes]\n\\page[https://example.test/photo.svg]\n\\svgpage[https://example.test/photo.svg]\n\\pngpage[https://example.test/photo.svg]\n\\page[https://blocked.test/page]\nEnd');

  const text = page.getByRole('region', { name: 'referenced online resource https://example.test/notes', exact: true });
  await expect(text.locator('.online-text')).toHaveText('hello from the web\nsecond line');
  await expect(text).toContainText('online, read-only · example.test');
  await expect(page.getByRole('region', { name: 'referenced online resource https://example.test/photo.svg', exact: true })
    .getByRole('img', { name: 'online image https://example.test/photo.svg' })).toBeVisible();
  await expect(page.getByText('blocked.test does not allow Notework to load this page. open it in a browser instead.', { exact: true })).toBeVisible();

  // Image pages show the online image read-only: a preview, not an edit button.
  const previews = page.locator('[aria-label="preview of https://example.test/photo.svg"]');
  await expect(previews).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'edit drawing https://example.test/photo.svg' })).toHaveCount(0);
  await expect(previews.first().locator('image')).toHaveAttribute('href', 'https://example.test/photo.svg');
  await expect(previews.first().locator('svg')).toHaveAttribute('viewBox', '0 0 1024 512');
  await previews.first().click();
  await expect(page.getByRole('img', { name: /^drawing canvas for / })).toHaveCount(0);

  // Saving neither creates files for the URLs nor records them as graph links.
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('saved in native storage', { exact: true })).toBeVisible();
  expect(Buffer.from((await bytes(page, 'online.txt'))!).toString()).toContain('\\svgpage[https://example.test/photo.svg]');
  expect(await bytes(page, 'photo.svg')).toBeNull();
  expect(requests.every((request) => !request.cookie)).toBe(true);
  expect(errors).toEqual([]);
});

test('a click low in a drawing preview opens that drawing point without adding ink', async ({ page }) => {
  await create(page, 'tall.svg', 'svg file');
  await expect(page.getByRole('button', { name: 'open: tall.svg', exact: true })).toBeVisible();
  await page.evaluate(async () => {
    const documents = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('notework')).getDirectoryHandle('documents');
    for await (const bucket of documents.values()) {
      if (bucket.kind !== 'directory') continue;
      try {
        const file = await bucket.getFileHandle('tall.svg'); const writer = await file.createWritable();
        await writer.write('<svg xmlns="http://www.w3.org/2000/svg" data-notework-drawing="1" width="1024" height="3002" viewBox="0 0 1024 3002"><g fill="none" stroke="#202733" stroke-width="3"><polyline points="500,100 500,3000"/></g></svg>');
        await writer.close(); return;
      } catch { /* Isolated test buckets only. */ }
    }
    throw new Error('Missing test drawing');
  });
  await home(page); await action(page, 'tall.svg').click();
  const image = page.locator('.file-preview img'); await expect(image).toBeVisible();
  await image.evaluate(img => {
    const rect = img.getBoundingClientRect();
    document.querySelector('.viewport')!.scrollBy({ top: rect.top + 2400 / 1024 * rect.width - 200, behavior: 'instant' });
  });
  const box = (await image.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + 2400 / 1024 * box.width);
  const canvas = page.getByRole('img', { name: 'drawing canvas for tall.svg', exact: true });
  await expect(canvas).toBeVisible();
  await expect.poll(async () => {
    const point = await pagePoint(canvas, 512, 2400), box = (await canvas.boundingBox())!;
    return point.y > box.y && point.y < box.y + box.height;
  }).toBe(true);
  expect(await pageStrokes(canvas)).toHaveLength(1);
  expect(await page.locator('.page-scroller').evaluate(scroller => scroller.scrollTop)).toBeGreaterThan(500);
});

test('a drawing saved before strokes were simplified opens however large, and saves small', async ({ page }) => {
  await create(page, 'heavy.svg', 'svg file');
  await expect(page.getByRole('button', { name: 'open: heavy.svg', exact: true })).toBeVisible();
  // The old format: every quarter-pixel sample twice over, as data and as a circle and quad of the outline.
  const findFile = async (write: boolean) => page.evaluate(async (write) => {
    const documents = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('notework')).getDirectoryHandle('documents');
    for await (const bucket of documents.values()) {
      if (bucket.kind !== 'directory') continue;
      let file: FileSystemFileHandle;
      try { file = await bucket.getFileHandle('heavy.svg'); } catch { continue; /* Isolated test buckets only. */ }
      if (!write) return (await file.getFile()).size;
      const writer = await file.createWritable();
      await writer.write('<svg xmlns="http://www.w3.org/2000/svg" data-visual-vector="1" width="1024" height="1000" viewBox="0 0 1024 1000">\n<g fill-rule="nonzero">\n');
      for (let s = 0; s < 120; s++) {
        const points: string[] = [], outline: string[] = [];
        for (let i = 0; i < 2400; i++) {
          const x = (100 + i * 0.25).toFixed(2), y = (20 + s * 8).toFixed(2);
          points.push(`${x},${y},1`);
          outline.push(`M${x} ${y}a1.5 1.5 0 1 1 3 0a1.5 1.5 0 1 1 -3 0ZM${x} ${y}L${x} ${y}L${x} ${y}L${x} ${y}Z`);
        }
        await writer.write(`  <path id="s${s}" fill="currentColor" data-brush="size:3;min:1;pressure:0;gamma:1" data-points="${points.join(' ')}" d="${outline.join('')}"/>\n`);
      }
      await writer.write('</g>\n</svg>\n'); await writer.close();
      return (await file.getFile()).size;
    }
    throw new Error('Missing test drawing');
  }, write);
  expect(await findFile(true)).toBeGreaterThan(16 * 1024 * 1024);
  await action(page, 'open').click();
  const canvas = page.getByRole('img', { name: 'drawing canvas for heavy.svg', exact: true });
  await expect(canvas).toBeVisible({ timeout: 30_000 });
  // Each straight line keeps only its two ends.
  await expect.poll(() => pageStrokes(canvas)).toHaveLength(120);
  expect((await pageStrokes(canvas))[0]).toBe('100,20 700,20');
  await drawOnPage(page, canvas, [[750, 40], [900, 120]]);
  await expect.poll(() => pageStrokes(canvas)).toHaveLength(121);
  await drawTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  await expect.poll(() => findFile(false), { timeout: 30_000 }).toBeLessThan(20 * 1024);
});

test('page completion offers text targets and renaming updates the saved page directive', async ({ page }) => {
  await create(page, 'source-page.txt'); await action(page, 'open').click();
  await page.getByRole('textbox', { name: 'edit source-page.txt', exact: true }).fill('Referenced content');
  await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  await home(page); await create(page, 'linked-page.txt'); await action(page, 'open').click();
  const parent = page.getByRole('textbox', { name: 'edit linked-page.txt', exact: true });
  await parent.fill('\\page[sour');
  const option = page.getByRole('option').filter({ hasText: 'source-page.txt' });
  await expect(option).toBeVisible(); await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'referenced file source-page.txt', exact: true }).locator('.cm-content')).toHaveText('Referenced content');
  await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  await home(page); await action(page, 'source-page.txt').click(); await action(page, 'configure file').click(); await action(page, 'rename').click();
  const dialog = page.getByRole('dialog', { name: 'rename file', exact: true });
  await dialog.getByRole('textbox').fill('renamed-page.txt'); await dialog.getByRole('button', { name: 'rename and update links', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(Buffer.from((await bytes(page, 'linked-page.txt'))!).toString()).toContain('\\page[renamed-page.txt]');
  await home(page); await action(page, 'linked-page.txt').click(); await action(page, 'open').click();
  await expect(parent).toBeFocused();
  await page.keyboard.press('ControlOrMeta+End');
  await expect(page.getByRole('region', { name: 'referenced file renamed-page.txt', exact: true }).locator('.cm-content')).toHaveText('Referenced content');
});

for (const format of ['svg', 'png']) {
  test(`${format} keeps strokes drawn during saves and ignores palm touches around pen input`, async ({ page, context }) => {
    if (format === 'svg') await create(page, 'continuous.svg', 'svg file'); else await seedImage(page, 'continuous.png');
    await action(page, 'open').click();
    const canvas = page.getByRole('img', { name: `drawing canvas for continuous.${format}` });
    await expect(canvas).toBeVisible();
    const protocol = await context.newCDPSession(page);
    const position = async (y: number) => format === 'png' ? { ...await rasterPoint(canvas,80,y),end:(await rasterPoint(canvas,200,y)).x } : { ...await pagePoint(canvas, 80, y), end: (await pagePoint(canvas, 200, y)).x };
    const draw = async (y: number) => {
      const p = await position(y);
      await page.mouse.move(p.x, p.y); await page.mouse.down();
      await page.mouse.move(p.end, p.y, { steps: 5 }); await page.mouse.up();
    };
    await draw(60);
    await page.evaluate(() => {
      const original = FileSystemFileHandle.prototype.createWritable;
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      Object.assign(window, { releaseDrawingSave: release, drawingSaveStarted: false });
      FileSystemFileHandle.prototype.createWritable = async function (...args) {
        FileSystemFileHandle.prototype.createWritable = original;
        Object.assign(window, { drawingSaveStarted: true });
        await gate;
        return original.apply(this, args);
      };
    });
    await page.keyboard.press('Control+s');
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'drawingSaveStarted'))).toBe(true);
    await expect(page.getByText('saving drawing…', { exact: true })).toBeVisible();
    await draw(120);
    if (format === 'svg') await expect.poll(async () => (await pageStrokes(canvas)).length).toBe(2); else expect(await alpha(canvas,140,120)).toBe(255);
    await page.evaluate(() => Reflect.get(window, 'releaseDrawingSave')());
    await expect(page.getByText('saving drawing…', { exact: true })).toHaveCount(0);
    const p = await position(180);
    await protocol.send('Input.dispatchMouseEvent', { type: 'mousePressed', pointerType: 'pen', button: 'left', buttons: 1, force: 1, x: p.x, y: p.y });
    await canvas.evaluate(svg => {
      const contacts = [1, 2].map(identifier => new Touch({ identifier, target: svg, clientX: 30 + identifier * 30, clientY: 50 }));
      const dispatch = (type: string, touches: Touch[]) => svg.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches, changedTouches: contacts }));
      dispatch('touchstart', contacts); dispatch('touchend', []); dispatch('touchcancel', []);
    });
    await protocol.send('Input.dispatchMouseEvent', { type: 'mouseMoved', pointerType: 'pen', buttons: 1, force: 1, x: p.end, y: p.y });
    await protocol.send('Input.dispatchMouseEvent', { type: 'mouseReleased', pointerType: 'pen', button: 'left', buttons: 0, x: p.end, y: p.y });
    // A palm lifting immediately after the pen must not undo the completed stroke.
    await canvas.evaluate(svg => {
      const contacts = [1, 2].map(identifier => new Touch({ identifier, target: svg, clientX: 30 + identifier * 30, clientY: 50 }));
      svg.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: contacts, changedTouches: contacts }));
      svg.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], changedTouches: contacts }));
    });
    if (format === 'svg') await expect.poll(async () => (await pageStrokes(canvas)).length).toBe(3); else expect(await alpha(canvas,140,180)).toBe(255);
    await drawTools(page).getByRole('button', { name: 'exit', exact: true }).click();
    await expect(action(page, 'open')).toBeVisible();
    const data = (await bytes(page, `continuous.${format}`))!;
    if (format === 'svg') expect(fileStrokes(Buffer.from(data).toString())).toHaveLength(3);
    else expect(await page.evaluate(async data => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(data)], { type: 'image/png' }));
      const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d')!; ctx.drawImage(bitmap, 0, 0); bitmap.close();
      return [60, 120, 180].map(y => ctx.getImageData(140, y, 1, 1).data[3]);
    }, data)).toEqual([255, 255, 255]);
  });
}

test('image previews and editors animate a loading icon inside the image while decoding', async ({ page }) => {
  await seedImage(page, 'loading.png');
  await page.reload();
  await page.evaluate(() => {
    const original = window.createImageBitmap;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    Object.assign(window, { releaseImageDecode: release });
    window.createImageBitmap = (async (...args: Parameters<typeof createImageBitmap>) => {
      await gate;
      return original(...args);
    }) as typeof createImageBitmap;
  });
  await action(page, 'loading.png').click();
  const preview = page.locator('.file-preview');
  const indicator = preview.getByRole('status', { name: 'loading image', exact: true });
  await expect(indicator).toBeVisible();
  await expect(indicator.locator('svg')).toHaveCSS('animation-name', 'image-loading-spin');
  const inside = await indicator.evaluate(el => {
    const icon = el.getBoundingClientRect(), image = el.closest('.file-preview')!.getBoundingClientRect();
    return icon.top >= image.top && icon.bottom <= image.bottom && icon.left >= image.left && icon.right <= image.right;
  });
  expect(inside).toBe(true);
  await page.evaluate(() => Reflect.get(window, 'releaseImageDecode')());
  await expect(preview.locator('img')).toBeVisible();
  await expect(indicator).toHaveCount(0);
  await page.evaluate(() => {
    const original = window.createImageBitmap;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    Object.assign(window, { releaseImageDecode: release });
    window.createImageBitmap = (async (...args: Parameters<typeof createImageBitmap>) => {
      await gate;
      return original(...args);
    }) as typeof createImageBitmap;
  });
  await action(page, 'open').click();
  await expect(page.getByRole('status', { name: 'loading image', exact: true })).toBeVisible();
  await page.evaluate(() => Reflect.get(window, 'releaseImageDecode')());
  await expect(page.getByRole('img', { name: 'drawing canvas for loading.png' })).toBeVisible();
  await expect(page.getByRole('status', { name: 'loading image', exact: true })).toHaveCount(0);
});
