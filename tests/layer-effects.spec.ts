import { test, expect, type Page, type Locator } from '@playwright/test';
import { BORDER, dragOnto, layerTool } from './menu-helpers';
import { rasterPoint, pixel, seedImage } from './raster-helpers';
import { readFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';

const entryName = (name: string) => new RegExp(`^(child: )?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
const button = (page: Page, name: string) => page.getByRole('button', { name: entryName(name) });
async function createVisual(page: Page, name: string) {
  await page.goto('/'); await button(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill(name);
  await button(page, 'create visual document').click();
  await page.getByLabel('width in pixels').fill('400'); await page.getByLabel('height in pixels').fill('200');
  await button(page, 'create canvas').click();
  await page.locator('.file-navigation-row').filter({ has: button(page, `${name}.visual`) }).locator('[data-action="open"] button').click();
  const canvas = page.getByRole('img', { name: `drawing canvas for ${name}.visual` });
  await expect(canvas.locator('canvas.visual-canvas')).toBeVisible();
  return canvas;
}
type Node = { id: string; entry: { name?: string; effects?: { kind: string }[] }; previewEffects?: unknown[]; children?: Node[] };
type Editor = { activeNode: Node; root: Node[]; serialize(): string; flatten(rect: object): { data: Uint8ClampedArray }; transform?: { targets: { layer: Node }[] } };
const editor = <T>(canvas: Locator, read: (editor: Editor) => T) =>
  canvas.evaluate((node, source) => (new Function('editor', `return (${source})(editor)`))((node as unknown as { visualEditor: Editor }).visualEditor), read.toString()) as Promise<T>;
const previewing = (canvas: Locator) => editor(canvas, (e) => !!e.activeNode.previewEffects);
/** Alpha of the drawn document (all layers, effects included) at a pixel. */
const drawnAlpha = (canvas: Locator, x: number, y: number) => canvas.evaluate((node, [x, y]) => (node as unknown as { visualEditor: Editor }).visualEditor.flatten({ x, y, width: 1, height: 1 }).data[3], [x, y]);
async function choose(page: Page, menu: string, label: string) {
  await page.locator(`[data-choice="${menu}"] .subkeyframe-trigger`).click();
  await page.locator(`[data-choice="${menu}"] [data-choice-option]`).filter({ hasText: new RegExp(`^\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).click();
}
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The layers outline (Keyflow's tree editor): rows are named by their keypath, the layer, ▸ when closed and ✓ when chosen. */
const layerRows = (page: Page) => page.getByRole('list', { name: 'layers', exact: true });
const layerRow = (page: Page, label: string) => layerRows(page).getByRole('button', { name: new RegExp(`^(\\S+ )?(move into )?${escaped(label)}( ▸)?( ✓)?$`) });
const chosenLayer = (page: Page, label: string) => expect(layerRows(page).locator('li[aria-current="true"] > *').first()).toHaveAccessibleName(new RegExp(`${escaped(label)}( ▸)? ✓$`));
const chooseEffect = (page: Page, label: string) => choose(page, label === 'none' ? 'effect' : '+ effect', label);
async function line(page: Page, canvas: Locator, y = 100) {
  const from = await rasterPoint(canvas, 100, y), to = await rasterPoint(canvas, 300, y);
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 8 }); await page.mouse.up();
}

test('live effects preview automatically, save in the main file on confirm, and can be edited or removed', async ({ page }) => {
  const canvas = await createVisual(page, 'effects');
  await line(page, canvas);
  expect(await drawnAlpha(canvas, 200, 106)).toBe(0);

  await button(page, 'layer').click();
  await chooseEffect(page, 'blur');
  await expect(page.getByRole('slider', { name: 'blur radius', exact: true })).toBeVisible();
  await expect.poll(() => previewing(canvas)).toBe(true);
  await expect.poll(() => drawnAlpha(canvas, 200, 106)).toBeGreaterThan(0);
  await button(page, 'cancel effect').click();
  await expect.poll(() => previewing(canvas)).toBe(false);
  expect(await drawnAlpha(canvas, 200, 106)).toBe(0);

  for (const [label, sliders] of [['stroke', ['stroke width', 'stroke opacity']], ['shadow', ['shadow x', 'shadow y', 'shadow blur', 'shadow opacity']], ['color correction', ['brightness', 'contrast', 'saturation', 'hue']]] as const) {
    await chooseEffect(page, label);
    for (const slider of sliders) await expect(page.getByRole('slider', { name: slider, exact: true })).toBeVisible();
  }
  await chooseEffect(page, 'blur');
  const slider = (await page.getByRole('slider', { name: 'blur radius', exact: true }).boundingBox())!;
  await page.mouse.click(slider.x + slider.width * 0.3, slider.y + slider.height / 2);
  await button(page, 'confirm effect').click();
  await expect.poll(() => editor(canvas, (e) => e.activeNode.entry.effects?.map((effect) => effect.kind))).toEqual(['blur']);
  expect(await previewing(canvas)).toBe(false);
  expect((await pixel(canvas, 200, 106))[3]).toBe(0);
  expect(await drawnAlpha(canvas, 200, 106)).toBeGreaterThan(0);
  expect(await editor(canvas, (e) => e.serialize())).toMatch(/\\image_editor_raster\[[^\n]*\\image_editor_effect\[blur, radius=\d+\]\]/);

  await button(page, 'edit blur').click();
  await expect(page.getByRole('slider', { name: 'blur radius', exact: true })).toBeVisible();
  await choose(page, 'effect', 'shadow');
  await button(page, 'confirm effect').click();
  await expect.poll(() => editor(canvas, (e) => e.activeNode.entry.effects?.map((effect) => effect.kind))).toEqual(['shadow']);
  await page.getByRole('button', { name: 'remove shadow' }).click();
  await expect.poll(() => editor(canvas, (e) => e.activeNode.entry.effects)).toBeUndefined();
  await page.keyboard.press('Escape');
  await button(page, 'undo').click();
  await expect.poll(() => editor(canvas, (e) => e.activeNode.entry.effects?.map((effect) => effect.kind))).toEqual(['shadow']);
});

test('closing the layer menu discards an effect preview', async ({ page }) => {
  const canvas = await createVisual(page, 'effects-close');
  await line(page, canvas);
  await button(page, 'layer').click();
  await chooseEffect(page, 'shadow');
  await expect.poll(() => previewing(canvas)).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(() => previewing(canvas)).toBe(false);
  expect(await drawnAlpha(canvas, 210, 110)).toBe(0);
});

test('layers form a tree: folders, moves and relocate are saved in the main file', async ({ page }) => {
  const canvas = await createVisual(page, 'tree');
  const shape = () => editor(canvas, (e) => JSON.stringify(e.root.map(function shape(node: Node): unknown { return node.children ? { [node.entry.name!]: node.children.map(shape) } : node.entry.name; })));
  await button(page, 'layer').click();
  await layerTool(page, '+ layer').click();
  await layerTool(page, '+ layer').click();
  await expect.poll(shape).toBe('["Layer 1","layer 2","layer 3"]');
  // A new folder starts around the chosen layer, so it is never empty.
  await layerTool(page, '+ folder').click();
  await expect.poll(shape).toBe('["Layer 1","layer 2",{"folder 1":["layer 3"]}]');
  await chosenLayer(page, 'layer 3 · raster');

  // Relocate asks where the layer goes and puts it at the top of that folder.
  await layerRow(page, 'Layer 1 · raster').click();
  await layerTool(page, 'move').click();
  await layerTool(page, 'relocate…').click();
  await expect(page.getByRole('status').filter({ hasText: 'choose where to move Layer 1 · raster' })).toBeVisible();
  await expect(layerRow(page, 'layer 2 · raster')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect.poll(shape).toBe('["Layer 1","layer 2",{"folder 1":["layer 3"]}]');
  await layerTool(page, 'relocate…').click();
  await layerRow(page, 'folder 1 · folder').click();
  await expect.poll(shape).toBe('["layer 2",{"folder 1":["layer 3","Layer 1"]}]');

  // Move out lands just above the folder; move up and down follow the stack, top first.
  await layerTool(page, 'move out').click();
  await expect.poll(shape).toBe('["layer 2",{"folder 1":["layer 3"]},"Layer 1"]');
  await expect(layerTool(page, 'move out')).toBeDisabled();
  await expect(layerTool(page, 'move up')).toBeDisabled();
  await layerTool(page, 'move down').click();
  await expect.poll(shape).toBe('["layer 2","Layer 1",{"folder 1":["layer 3"]}]');
  await layerTool(page, 'move up').click();
  await expect.poll(shape).toBe('["layer 2",{"folder 1":["layer 3"]},"Layer 1"]');
  // Escape puts the move tool down before it leaves the pane.
  await page.keyboard.press('Escape');
  await expect(layerTool(page, 'move')).toBeVisible();

  // Folders have their own blend mode, and nested lines are indented children in the main file.
  await layerRow(page, 'folder 1 · folder').click();
  await choose(page, 'blend mode', 'screen');
  const main = await editor(canvas, (e) => e.serialize());
  expect(main).toMatch(/\\image_editor_folder\[name=folder 1, blend=screen, \[\n {2}\\image_editor_raster\[tree\.layer-3\.png/);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => canvas.evaluate((node) => (node as unknown as { visualEditor: { dirty: boolean } }).visualEditor.dirty)).toBe(false);
  await page.reload();
  await button(page, 'tree/').click();
  const reopened = page.locator('.file-navigation-row').filter({ has: button(page, 'tree.visual') }).locator('[data-action="open"] button');
  await reopened.click();
  await expect(canvas.locator('canvas.visual-canvas')).toBeVisible();
  await expect.poll(shape).toBe('["layer 2",{"folder 1":["layer 3"]},"Layer 1"]');
});

test('ORA effects are written into the pixels on apply', async ({ page }) => {
  await page.goto('/'); await seedImage(page, 'flat.ora', 400, 200); await page.locator('[data-action="open"] button').click();
  const canvas = page.getByRole('img', { name: 'drawing canvas for flat.ora' }); await expect(canvas.locator('canvas')).toBeVisible();
  await line(page, canvas);
  await button(page, 'layer').click();
  await chooseEffect(page, 'blur');
  await expect.poll(() => previewing(canvas)).toBe(true);
  expect((await pixel(canvas, 200, 106))[3]).toBe(0);
  await button(page, 'apply effect').click();
  await expect.poll(async () => (await pixel(canvas, 200, 106))[3]).toBeGreaterThan(0);
  expect(await previewing(canvas)).toBe(false);
  expect(await editor(canvas, (e) => e.activeNode.entry.effects)).toBeUndefined();
});

/** Two drawn layers, the upper one in "folder 1"; the layer menu is left open. */
async function folderSetup(page: Page, name: string) {
  const canvas = await createVisual(page, name);
  await line(page, canvas, 60);
  await button(page, 'layer').click();
  await layerTool(page, '+ layer').click();
  await page.keyboard.press('Escape');
  await line(page, canvas, 140);
  await button(page, 'layer').click();
  await layerTool(page, '+ folder').click();
  return canvas;
}

test('folders and the root: active folder label, no brush, fold, indentation, trimmed names, transform', async ({ page }) => {
  const canvas = await folderSetup(page, 'folders');
  await layerRow(page, 'folder 1 · folder').click();
  await chosenLayer(page, 'folder 1 · folder');
  await expect(button(page, 'brush 1')).toBeDisabled();
  await expect(button(page, 'eraser')).toBeDisabled();

  // The outline nests children one level below their folder, top of the stack first.
  const depths = () => layerRows(page).locator('li').evaluateAll((items) => items.map((item) => [item.getAttribute('data-tree-node') === 'root' ? 'root'
    : item.querySelector(':scope > *')!.textContent!.replace(/ ✓\s*$/, '').trim().split(/\s+/).slice(1).join(' '), Number(item.getAttribute('data-depth'))]));
  await expect.poll(depths).toEqual([['root', 0], ['folder 1 · folder', 1], ['layer 2 · raster', 2], ['Layer 1 · raster', 1]]);

  await button(page, 'fold').click();
  await expect.poll(depths).toEqual([['root', 0], ['folder 1 · folder ▸', 1], ['Layer 1 · raster', 1]]);
  expect(await editor(canvas, (e) => e.serialize())).toMatch(/\\image_editor_folder\[name=folder 1, folded, \[/);
  await button(page, 'unfold').click();

  // Names never keep leading or trailing spaces.
  await button(page, 'folder name').click();
  await page.getByRole('textbox', { name: 'folder name', exact: true }).press('ControlOrMeta+a');
  await page.keyboard.type('  sky  '); await page.keyboard.press('Enter');
  await expect.poll(() => editor(canvas, (e) => e.activeNode.entry.name)).toBe('sky');
  await chosenLayer(page, 'sky · folder');
  await expect(button(page, 'folder name')).toHaveText(/sky$/);
  await expect(button(page, 'folder name')).not.toHaveText(/\s{3,}sky/);

  await layerRow(page, 'root').click();
  await chosenLayer(page, 'root');
  await expect(layerTool(page, '- folder')).toBeDisabled();
  await expect(layerTool(page, 'move')).toBeDisabled();
  await expect(page.getByRole('slider', { name: 'layer opacity', exact: true })).toHaveCount(0);

  // Transforming a folder transforms the layers inside it.
  await layerRow(page, 'sky · folder').click();
  await page.keyboard.press('Escape');
  await button(page, 'transform').click();
  await expect.poll(() => editor(canvas, (e) => e.transform?.targets.map((target) => target.layer.entry.name))).toEqual(['layer 2']);
});

async function oraStack(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'export', exact: true });
  await choose(page, 'export format', 'ORA (keeps layers)');
  const download = dialog.getByRole('button', { name: 'download ORA', exact: true });
  await expect(download).toBeEnabled();
  const downloaded = page.waitForEvent('download');
  await download.click();
  const file = await downloaded;
  return { name: file.suggestedFilename(), xml: strFromU8(unzipSync(new Uint8Array(await readFile((await file.path())!)))['stack.xml']) };
}

test('export defaults to the whole project, can export only the active folder, and ORA keeps the tree', async ({ page }) => {
  await folderSetup(page, 'exported');
  await layerRow(page, 'folder 1 · folder').click();
  await choose(page, 'blend mode', 'multiply');
  await page.keyboard.press('Escape');
  await button(page, 'export').click();
  const dialog = page.getByRole('dialog', { name: 'export', exact: true });
  const only = dialog.getByRole('button', { name: 'export only folder: folder 1', exact: true });
  await expect(only).toHaveAttribute('aria-pressed', 'false');
  const whole = await oraStack(page);
  expect(whole.name).toBe('exported.ora');
  expect(whole.xml).toMatch(/<stack><stack name="folder 1" [^>]*composite-op="svg:multiply"[^>]*><layer name="layer 2" [^>]*\/><\/stack><layer name="Layer 1" /);

  await button(page, 'export').click();
  await only.click();
  await expect(only).toHaveAttribute('aria-pressed', 'true');
  const folder = await oraStack(page);
  expect(folder.name).toBe('exported.folder 1.ora');
  expect(folder.xml).toContain('name="layer 2"');
  expect(folder.xml).not.toContain('name="Layer 1"');
});

const NESTED = '<stack name="group" composite-op="svg:multiply" opacity="0.5"><layer name="inner" src="data/layer0.png"/></stack><layer name="outer" src="data/layer1.png"/>';
async function oraFileXml(page: Page, name: string) {
  const bytes = await page.evaluate(async (name) => {
    const documents = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('notework')).getDirectoryHandle('documents');
    async function find(folder: FileSystemDirectoryHandle): Promise<File | undefined> {
      for await (const entry of (folder as unknown as { values(): AsyncIterable<FileSystemHandle> }).values()) {
        if (entry.kind === 'directory') { const found = await find(entry as FileSystemDirectoryHandle); if (found) return found; }
        else if (entry.name === name) return (entry as FileSystemFileHandle).getFile();
      }
    }
    const file = await find(documents); return file ? Array.from(new Uint8Array(await file.arrayBuffer())) : [];
  }, name);
  return bytes.length ? strFromU8(unzipSync(new Uint8Array(bytes))['stack.xml']) : '';
}

test('the mouse drags a layer into a folder, and through its border back out, as one undo step each', async ({ page }) => {
  const canvas = await createVisual(page, 'dragged');
  const shape = () => editor(canvas, (e) => JSON.stringify(e.root.map(function shape(node: Node): unknown { return node.children ? { [node.entry.name!]: node.children.map(shape) } : node.entry.name; })));
  await button(page, 'layer').click();
  await layerTool(page, '+ layer').click();
  await layerTool(page, '+ folder').click();
  await expect.poll(shape).toBe('["Layer 1",{"folder 1":["layer 2"]}]');
  await dragOnto(page, layerRow(page, 'Layer 1 · raster'), layerRow(page, 'folder 1 · folder'));
  await expect.poll(shape).toBe('[{"folder 1":["layer 2","Layer 1"]}]');
  await dragOnto(page, layerRow(page, 'layer 2 · raster'), layerRow(page, 'folder 1 · folder'), BORDER);
  await expect.poll(shape).toBe('[{"folder 1":["Layer 1"]},"layer 2"]');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(shape).toBe('[{"folder 1":["layer 2","Layer 1"]}]');
});

test('ORA groups open as folders, keep folder actions, and save back as groups', async ({ page }) => {
  await page.goto('/'); await seedImage(page, 'nested.ora', 200, 100, 2, NESTED); await page.locator('[data-action="open"] button').click();
  const canvas = page.getByRole('img', { name: 'drawing canvas for nested.ora' }); await expect(canvas.locator('canvas')).toBeVisible();
  const shape = () => editor(canvas, (e) => JSON.stringify(e.root.map(function shape(node: Node): unknown { return node.children ? { [node.entry.name!]: node.children.map(shape) } : node.entry.name; })));
  expect(await shape()).toBe('["outer",{"group":["inner"]}]');
  await button(page, 'layer').click();
  for (const action of ['+ folder', 'move']) await expect(layerTool(page, action)).toHaveCount(1);
  await layerRow(page, 'group · folder').click();
  await chosenLayer(page, 'group · folder');
  await layerRow(page, 'outer').click();
  await layerTool(page, '+ folder').click();
  await expect.poll(shape).toBe('[{"folder 1":["outer"]},{"group":["inner"]}]');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => oraFileXml(page, 'nested.ora')).toMatch(/<stack><stack name="group"[^>]*><layer name="inner" [^>]*\/><\/stack><stack name="folder 1"[^>]*><layer name="outer" /);
  const xml = await oraFileXml(page, 'nested.ora');
  expect(xml).toMatch(/<stack name="group"[^>]*opacity="0\.5"/); expect(xml).toMatch(/<stack name="group"[^>]*composite-op="svg:multiply"/);
});

test('an ORA opens as a new visual document beside it, keeping its groups; the ORA is unchanged', async ({ page }) => {
  await page.goto('/'); await seedImage(page, 'art.ora', 200, 100, 2, NESTED);
  const before = await oraFileXml(page, 'art.ora');
  await page.locator('[data-action="open as visual document"] button').click();
  const canvas = page.getByRole('img', { name: 'drawing canvas for art.visual' }); await expect(canvas.locator('canvas.visual-canvas')).toBeVisible();
  const shape = () => editor(canvas, (e) => JSON.stringify(e.root.map(function shape(node: Node): unknown { return node.children ? { [node.entry.name!]: node.children.map(shape) } : node.entry.name; })));
  expect(await shape()).toBe('["outer",{"group":["inner"]}]');
  expect(await editor(canvas, (e) => e.serialize())).toMatch(/\\image_editor_folder\[name=group, opacity=0\.5, blend=multiply, \[\n {2}\\image_editor_raster\[art\.inner\.png/);
  expect(await oraFileXml(page, 'art.ora')).toBe(before);
});

test('a visual document exports as a zip of its page folder', async ({ page }) => {
  await folderSetup(page, 'zipped');
  await page.keyboard.press('Escape');
  await button(page, 'export').click();
  const dialog = page.getByRole('dialog', { name: 'export', exact: true });
  await choose(page, 'export format', 'ZIP (document folder)');
  const download = dialog.getByRole('button', { name: 'download ZIP', exact: true });
  await expect(download).toBeEnabled();
  const downloaded = page.waitForEvent('download');
  await download.click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe('zipped.zip');
  const entries = unzipSync(new Uint8Array(await readFile((await file.path())!)));
  expect(Object.keys(entries).sort()).toEqual(['zipped/zipped.layer-1.png', 'zipped/zipped.layer-2.png', 'zipped/zipped.visual']);
  expect(strFromU8(entries['zipped/zipped.visual'])).toMatch(/\\image_editor_raster\[zipped\.layer-1\.png, \d+, \d+, name=Layer 1\]\n\\image_editor_folder\[name=folder 1, \[\n {2}\\image_editor_raster\[zipped\.layer-2\.png/);
});
