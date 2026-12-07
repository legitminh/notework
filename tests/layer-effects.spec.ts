import { test, expect, type Page, type Locator } from '@playwright/test';
import { rasterPoint, pixel, seedImage } from './raster-helpers';

const entryName = (name: string) => new RegExp(`^(child: )?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
const button = (page: Page, name: string) => page.getByRole('button', { name: entryName(name) });
async function createVisual(page: Page, name: string) {
  await page.goto('/'); await button(page, 'create new file/folder').click();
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
type Editor = { activeNode: Node; root: Node[]; serialize(): string; flatten(rect: object): { data: Uint8ClampedArray } };
const editor = <T>(canvas: Locator, read: (editor: Editor) => T) =>
  canvas.evaluate((node, source) => (new Function('editor', `return (${source})(editor)`))((node as unknown as { visualEditor: Editor }).visualEditor), read.toString()) as Promise<T>;
const previewing = (canvas: Locator) => editor(canvas, (e) => !!e.activeNode.previewEffects);
/** Alpha of the drawn document (all layers, effects included) at a pixel. */
const drawnAlpha = (canvas: Locator, x: number, y: number) => canvas.evaluate((node, [x, y]) => (node as unknown as { visualEditor: Editor }).visualEditor.flatten({ x, y, width: 1, height: 1 }).data[3], [x, y]);
async function choose(page: Page, menu: string, label: string) {
  await page.locator(`[data-choice="${menu}"] .subkeyframe-trigger`).click();
  await page.locator(`[data-choice="${menu}"] [data-choice-option]`).filter({ hasText: new RegExp(`^\\s*${label}$`) }).click();
}
const chooseEffect = (page: Page, label: string) => choose(page, label === 'none' ? 'effect' : 'add effect', label);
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

test('layers form a tree: folders, en-folder, de-folder and relocate are saved in the main file', async ({ page }) => {
  const canvas = await createVisual(page, 'tree');
  const shape = () => editor(canvas, (e) => JSON.stringify(e.root.map(function shape(node: Node): unknown { return node.children ? { [node.entry.name!]: node.children.map(shape) } : node.entry.name; })));
  await button(page, 'layer').click();
  await button(page, 'add layer').click();
  await button(page, 'add layer').click();
  await expect.poll(shape).toBe('["Layer 1","layer 2","layer 3"]');
  await button(page, 'en-folder').click();
  await expect.poll(shape).toBe('["Layer 1","layer 2",{"folder 1":["layer 3"]}]');
  await expect(page.locator('[data-choice="active layer"] .subkeyframe-trigger')).toHaveText(/layer 3 · raster/);

  // Relocating onto a layer asks which goes first, then pairs them in a new folder.
  await choose(page, 'active layer', 'Layer 1 · raster');
  await choose(page, 'relocate', 'layer 2 · raster');
  await expect(page.getByRole('status').filter({ hasText: 'which goes first' })).toBeVisible();
  await button(page, 'cancel relocate').click();
  await expect.poll(shape).toBe('["Layer 1","layer 2",{"folder 1":["layer 3"]}]');
  await choose(page, 'relocate', 'layer 2 · raster');
  await button(page, 'this first').click();
  await expect.poll(shape).toBe('[{"folder 2":["layer 2","Layer 1"]},{"folder 1":["layer 3"]}]');

  // A folder target takes the layer at its top; de-folder moves it out, just above its folder.
  await choose(page, 'relocate', 'folder 1 · folder');
  await expect.poll(shape).toBe('[{"folder 2":["layer 2"]},{"folder 1":["layer 3","Layer 1"]}]');
  await button(page, 'de-folder').click();
  await expect.poll(shape).toBe('[{"folder 2":["layer 2"]},{"folder 1":["layer 3"]},"Layer 1"]');
  await expect(button(page, 'de-folder')).toBeDisabled();

  // Folders have their own blend mode, and nested lines are indented children in the main file.
  await choose(page, 'active layer', 'folder 1 · folder');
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
  await expect.poll(shape).toBe('[{"folder 2":["layer 2"]},{"folder 1":["layer 3"]},"Layer 1"]');
});

test('ORA layers stay flat, and effects are written into the pixels on apply', async ({ page }) => {
  await page.goto('/'); await seedImage(page, 'flat.ora', 400, 200); await page.locator('[data-action="open"] button').click();
  const canvas = page.getByRole('img', { name: 'drawing canvas for flat.ora' }); await expect(canvas.locator('canvas')).toBeVisible();
  await line(page, canvas);
  await button(page, 'layer').click();
  await expect(button(page, 'en-folder')).toHaveCount(0);
  await expect(button(page, 'add folder')).toHaveCount(0);
  await chooseEffect(page, 'blur');
  await expect.poll(() => previewing(canvas)).toBe(true);
  expect((await pixel(canvas, 200, 106))[3]).toBe(0);
  await button(page, 'apply effect').click();
  await expect.poll(async () => (await pixel(canvas, 200, 106))[3]).toBeGreaterThan(0);
  expect(await previewing(canvas)).toBe(false);
  expect(await editor(canvas, (e) => e.activeNode.entry.effects)).toBeUndefined();
});
