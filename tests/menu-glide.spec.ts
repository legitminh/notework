import { test, expect, type Page, type Locator } from '@playwright/test';
import { rasterPoint } from './raster-helpers';
import { layerOutline, layerTool } from './menu-helpers';
// Nav entries for direct children are labeled "child: <name>".
const entryName = (name: string) => new RegExp(`^(child: )?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);

// Keyflow menu glide in the drawing toolbar: press a tool, keep holding, glide over settings
// (each one applies) and release on one to keep it and close the menu.
const button = (page: Page, name: string) => page.getByRole('button', { name: entryName(name) });
type Editor = { state: { color: string; brush: string; tool: string }; brushSize(kind: string): number; activeLayer: { id: string }; layers: unknown[]; transform?: unknown };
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
const editor = <T>(canvas: Locator, read: (editor: Editor) => T) =>
  canvas.evaluate((node, source) => (new Function('editor', `return (${source})(editor)`))((node as unknown as { visualEditor: Editor }).visualEditor), read.toString()) as Promise<T>;
const center = async (locator: Locator) => { const box = (await locator.boundingBox())!; return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
async function press(page: Page, locator: Locator) { const at = await center(locator); await page.mouse.move(at.x, at.y); await page.mouse.down(); }
async function glideTo(page: Page, locator: Locator) { const at = await center(locator); await page.mouse.move(at.x, at.y, { steps: 10 }); }
const brushMenuOpen = (page: Page) => page.getByRole('slider', { name: 'pen size', exact: true });

test('brush: glide over palette swatches previews them, releasing on one keeps it and closes the menu', async ({ page }) => {
  const canvas = await createVisual(page, 'glide-color');
  await press(page, button(page, 'brush 1'));
  await expect(brushMenuOpen(page)).toBeVisible();
  const swatches = page.getByRole('button', { name: /^palette slot \d+: #/ });
  const first = (await swatches.nth(0).getAttribute('aria-label'))!.split(': ')[1];
  const second = (await swatches.nth(1).getAttribute('aria-label'))!.split(': ')[1];
  await glideTo(page, swatches.nth(0));
  await expect.poll(() => editor(canvas, (e) => e.state.color)).toBe(first);
  await glideTo(page, swatches.nth(1));
  await expect.poll(() => editor(canvas, (e) => e.state.color)).toBe(second);
  await page.mouse.up();
  await expect(brushMenuOpen(page)).toHaveCount(0);
  expect(await editor(canvas, (e) => e.state.color)).toBe(second);
  // A plain click on the tool still opens the menu and keeps it open, and clicks inside keep it open too.
  await button(page, 'brush 1').click();
  await expect(brushMenuOpen(page)).toBeVisible();
  await swatches.nth(0).click();
  await expect(brushMenuOpen(page)).toBeVisible();
  expect(await editor(canvas, (e) => e.state.color)).toBe(first);
});

test('brush: releasing on a brush type picks it; pen size binds to its thumb', async ({ page }) => {
  const canvas = await createVisual(page, 'glide-brush');
  await press(page, button(page, 'brush 1'));
  await glideTo(page, button(page, 'Basic-1'));
  await page.mouse.up();
  await expect(brushMenuOpen(page)).toHaveCount(0);
  expect(await editor(canvas, (e) => e.state.brush)).toContain('basic-1');

  const before = await editor(canvas, (e) => e.brushSize('brush'));
  await press(page, button(page, 'brush 1'));
  const slider = page.getByRole('slider', { name: 'pen size', exact: true });
  const box = (await slider.boundingBox())!;
  const thumb = (await slider.locator('.thumb').boundingBox())!;
  const y = box.y + box.height / 2, x = thumb.x + thumb.width / 2;
  // Arrive at the thumb from below (not through other controls), then drag it right.
  await page.mouse.move(x, y + 30, { steps: 4 });
  await page.mouse.move(x, y, { steps: 4 });
  await page.mouse.move(box.x + box.width * 0.6, y + 8, { steps: 8 });
  await page.mouse.up();
  await expect(brushMenuOpen(page)).toHaveCount(0);
  expect(await editor(canvas, (e) => e.brushSize('brush'))).not.toBe(before);
});

test('brush: gliding into the color wheel picks a color, and releasing there closes the menu', async ({ page }) => {
  const canvas = await createVisual(page, 'glide-wheel');
  const before = await editor(canvas, (e) => e.state.color);
  await press(page, button(page, 'brush 1'));
  const wheel = page.getByRole('slider', { name: /^color wheel/ });
  const box = (await wheel.boundingBox())!;
  // Come in from the left: the schema drop-down to the right of the wheel would open when a glide crosses it.
  await page.mouse.move(box.x - 4, box.y + box.height / 2, { steps: 6 });
  // Enter through the ring (hue), then into the triangle (saturation/value).
  await page.mouse.move(box.x + box.width / 2 + 4, box.y + box.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(brushMenuOpen(page)).toHaveCount(0);
  expect(await editor(canvas, (e) => e.state.color)).not.toBe(before);
});

test('layer: glide opens the layer pane, and a layer row in its outline chooses the layer', async ({ page }) => {
  const canvas = await createVisual(page, 'glide-layer');
  await button(page, 'layer').click();
  await layerTool(page, '+ layer').click();
  await page.keyboard.press('Escape');
  const top = await editor(canvas, (e) => e.activeLayer.id);
  await press(page, button(page, 'layer'));
  await expect(page.getByRole('slider', { name: 'layer opacity', exact: true })).toBeVisible();
  await page.mouse.up();
  const rows = layerOutline(page).getByRole('button');
  await expect(rows).toHaveCount(3);
  await rows.nth(2).click();
  await expect.poll(() => editor(canvas, (e) => e.activeLayer.id)).not.toBe(top);
  // Choosing a layer keeps the pane open for its settings.
  await expect(page.getByRole('slider', { name: 'layer opacity', exact: true })).toBeVisible();
});

test('transform: press Transform and glide onto the rotate thumb to rotate', async ({ page }) => {
  const canvas = await createVisual(page, 'glide-transform');
  const from = await rasterPoint(canvas, 150, 100), to = await rasterPoint(canvas, 250, 100);
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 6 }); await page.mouse.up();
  await press(page, button(page, 'transform'));
  const slider = page.getByRole('slider', { name: 'rotate', exact: true });
  await expect(slider).toBeVisible();
  const box = (await slider.boundingBox())!;
  const thumb = (await slider.locator('.thumb').boundingBox())!;
  const y = box.y + box.height / 2, x = thumb.x + thumb.width / 2;
  await page.mouse.move(x, y + 30, { steps: 4 });
  await page.mouse.move(x, y, { steps: 4 });
  await page.mouse.move(x + box.width * 0.25, y, { steps: 8 });
  await page.mouse.up();
  await expect(slider).toHaveAttribute('aria-valuenow', /^[1-9]/);
  await expect(button(page, 'finish the transform')).toBeVisible();
});

test('pressing and dragging across toolbar and menu controls never selects their text', async ({ page }) => {
  await createVisual(page, 'glide-select');
  const selected = () => page.evaluate(() => String(window.getSelection()));
  // A slow drag across the toolbar, then across the open brush menu, with and without a glide.
  const lasso = await center(button(page, 'lasso')), undo = await center(button(page, 'undo'));
  await page.mouse.move(lasso.x, lasso.y); await page.mouse.down(); await page.mouse.move(undo.x, undo.y, { steps: 10 }); await page.mouse.up();
  expect(await selected()).toBe('');
  await button(page, 'brush 1').click();
  const label = page.locator('.drawing-menu .stream-label').first();
  const from = await center(label), to = await center(button(page, 'Basic-1'));
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 10 }); await page.mouse.up();
  await button(page, 'Basic-1').dblclick();
  expect(await selected()).toBe('');
});

test('recent colors list only colors that were drawn with, leaving out the current one', async ({ page }) => {
  const canvas = await createVisual(page, 'glide-recent');
  await press(page, button(page, 'brush 1'));
  const swatches = page.getByRole('button', { name: /^palette slot \d+: #/ });
  await glideTo(page, swatches.nth(3));
  await glideTo(page, swatches.nth(5));
  await page.mouse.up();
  expect(await editor(canvas, (e) => (e.state as unknown as { recentColors: string[] }).recentColors)).toEqual([]);
  const color = await editor(canvas, (e) => e.state.color);
  const a = await rasterPoint(canvas, 100, 100), b = await rasterPoint(canvas, 200, 100);
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 6 }); await page.mouse.up();
  await expect.poll(() => editor(canvas, (e) => (e.state as unknown as { recentColors: string[] }).recentColors)).toEqual([color]);
  const recent = page.getByRole('button', { name: new RegExp(`^(\\S+ )?${color}$`) });
  await button(page, 'brush 1').click();
  // The color in use is left out of the list; choosing another slot brings it back.
  await button(page, 'recent colors').click();
  await expect(recent).toHaveCount(0);
  await page.keyboard.press('Escape');
  await swatches.nth(0).click();
  await button(page, 'recent colors').click();
  await expect(recent).toHaveCount(1);
  // Releasing a glide on a recent color sets the selected slot to it and closes the list.
  await page.keyboard.press('Escape');
  await press(page, button(page, 'recent colors'));
  await expect(recent).toBeVisible();
  // The list may open with the color under the cursor, which is not gliding onto it: move off it first.
  const at = await center(recent); await page.mouse.move(at.x, at.y + 60, { steps: 5 });
  await glideTo(page, recent);
  await page.mouse.up();
  await expect(recent).toHaveCount(0);
  await expect(swatches.nth(0)).toHaveAttribute('aria-label', `palette slot 1: ${color}`);
  expect(await editor(canvas, (e) => e.state.color)).toBe(color);
});

test('svg drawings: glide from a tool into its settings, and releasing on a choice keeps it and closes the menu', async ({ page }) => {
  await page.goto('/'); await button(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('glide.svg');
  await button(page, 'create svg file').click();
  await button(page, 'open: glide.svg').click();
  await expect(page.getByRole('img', { name: 'drawing canvas for glide.svg', exact: true })).toBeVisible();
  const swatches = page.getByRole('button', { name: /^palette slot \d+: / });
  await press(page, button(page, 'brush 1'));
  await expect(brushMenuOpen(page)).toBeVisible();
  const second = (await swatches.nth(1).getAttribute('aria-label'))!;
  await glideTo(page, swatches.nth(0));
  await glideTo(page, swatches.nth(1));
  await page.mouse.up();
  await expect(brushMenuOpen(page)).toHaveCount(0);
  await button(page, 'brush 1').click();
  await expect(page.getByRole('button', { name: second, exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(brushMenuOpen(page)).toHaveCount(0);
  // Shapes: the second press opens the settings; releasing on a shape picks it.
  await button(page, 'shape (rectangle)').click();
  await press(page, button(page, 'shape (rectangle)'));
  await expect(page.getByRole('slider', { name: 'shape size', exact: true })).toBeVisible();
  const oval = page.getByRole('button', { name: 'oval', exact: true });
  // The menu opens over the toolbar, so leave the press point before gliding onto the shape.
  const at = await center(oval);
  await page.mouse.move(at.x + 200, at.y, { steps: 4 });
  await glideTo(page, oval);
  await page.mouse.up();
  await expect(page.getByRole('slider', { name: 'shape size', exact: true })).toHaveCount(0);
  await expect(button(page, 'shape (oval)')).toHaveAttribute('aria-pressed', 'true');
});
