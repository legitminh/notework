import { test, expect, type Page, type Locator } from '@playwright/test';
import { rasterPoint, pixel } from './raster-helpers';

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
type Hooked = { visualEditor: { activeLayer: { preview?: unknown } } };
const previewing = (canvas: Locator) => canvas.evaluate((node) => !!(node as unknown as Hooked).visualEditor.activeLayer.preview);
async function chooseEffect(page: Page, label: string) {
  await page.locator('[data-choice="effect"] .subkeyframe-trigger').click();
  await page.locator('[data-choice="effect"] [data-choice-option]').filter({ hasText: new RegExp(`^${label}$`) }).click();
}

test('layer effects preview automatically and change pixels only when applied', async ({ page }) => {
  const canvas = await createVisual(page, 'effects');
  const from = await rasterPoint(canvas, 100, 100), to = await rasterPoint(canvas, 300, 100);
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 8 }); await page.mouse.up();
  const outside = async () => (await pixel(canvas, 200, 112))[3];
  expect(await outside()).toBe(0);

  await button(page, 'layer').click();
  await chooseEffect(page, 'blur');
  await expect(page.getByRole('slider', { name: 'blur radius', exact: true })).toBeVisible();
  await expect.poll(() => previewing(canvas)).toBe(true);
  expect(await outside()).toBe(0);
  const width = () => canvas.evaluate((node) => ((node as unknown as Hooked).visualEditor.activeLayer.preview as { image: { width: number } } | undefined)?.image.width ?? 0);
  const before = await width(), slider = (await page.getByRole('slider', { name: 'blur radius', exact: true }).boundingBox())!;
  await page.mouse.click(slider.x + slider.width * 0.8, slider.y + slider.height / 2);
  await expect.poll(width).toBeGreaterThan(before);
  await button(page, 'cancel effect').click();
  await expect.poll(() => previewing(canvas)).toBe(false);
  await expect(page.getByRole('slider', { name: 'blur radius', exact: true })).toHaveCount(0);

  await chooseEffect(page, 'stroke');
  for (const label of ['stroke width', 'stroke opacity']) await expect(page.getByRole('slider', { name: label, exact: true })).toBeVisible();
  await expect(page.getByRole('slider', { name: /^color wheel/ })).toBeVisible();
  await chooseEffect(page, 'shadow');
  for (const label of ['shadow x', 'shadow y', 'shadow blur', 'shadow opacity']) await expect(page.getByRole('slider', { name: label, exact: true })).toBeVisible();
  await chooseEffect(page, 'color correction');
  for (const label of ['brightness', 'contrast', 'saturation', 'hue']) await expect(page.getByRole('slider', { name: label, exact: true })).toBeVisible();

  await chooseEffect(page, 'blur');
  await expect.poll(() => previewing(canvas)).toBe(true);
  await button(page, 'apply effect').click();
  await expect.poll(outside).toBeGreaterThan(0);
  expect(await previewing(canvas)).toBe(false);
  await page.keyboard.press('Escape');
  await button(page, 'undo').click();
  await expect.poll(outside).toBe(0);
});

test('closing the layer menu discards an effect preview', async ({ page }) => {
  const canvas = await createVisual(page, 'effects-close');
  const from = await rasterPoint(canvas, 100, 100), to = await rasterPoint(canvas, 300, 100);
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 8 }); await page.mouse.up();
  await button(page, 'layer').click();
  await chooseEffect(page, 'shadow');
  await expect.poll(() => previewing(canvas)).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(() => previewing(canvas)).toBe(false);
  expect((await pixel(canvas, 210, 110))[3]).toBe(0);
});
