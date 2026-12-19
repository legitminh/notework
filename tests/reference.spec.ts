import { test, expect, type Page, type Locator } from '@playwright/test';

const entryName = (name: string) => new RegExp(`^(child: )?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
const button = (page: Page, name: string) => page.getByRole('button', { name: entryName(name) });
async function openDrawing(page: Page, name: string) {
  await page.goto('/'); await button(page, 'add file/folder').click();
  await page.getByLabel('name', { exact: true }).fill(name); await button(page, 'create visual document').click();
  await page.getByLabel('width in pixels').fill('400'); await page.getByLabel('height in pixels').fill('200'); await button(page, 'create canvas').click();
  await page.locator('.file-navigation-row').filter({ has: button(page, `${name}.visual`) }).locator('[data-action="open"] button').click();
  const canvas = page.getByRole('img', { name: `drawing canvas for ${name}.visual` });
  await expect(canvas.locator('canvas.visual-canvas')).toBeVisible();
  return canvas;
}
/** A PNG of the given size, drawn in the page. */
const png = (page: Page, width: number, height: number, color: string) => page.evaluate(async ([width, height, color]) => {
  const canvas = document.createElement('canvas'); canvas.width = width as number; canvas.height = height as number;
  const context = canvas.getContext('2d')!; context.fillStyle = color as string; context.fillRect(0, 0, canvas.width, canvas.height);
  return [...new Uint8Array(await (await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), 'image/png'))).arrayBuffer())];
}, [width, height, color] as const);
/** Keyflow buttons start their accessible name with their keypath. */
const named = (name: string) => new RegExp(`(^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
const box = async (locator: Locator) => (await locator.boundingBox())!;
const cell = (page: Page) => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--min-box')) || 48);
type Entry = { width: number; height: number; scale: number; view?: { x: number; y: number; width: number; height: number } };
const entry = (canvas: Locator) => canvas.evaluate((node) => ({ ...(node as unknown as { visualEditor: { references: { entry: Entry }[] } }).visualEditor.references[0].entry }));

test('reference panes: imported whole, the image is its button with its keypath to the left, panes drag and resize, search opens a panes browser', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openDrawing(page, 'study');
  const toggle = button(page, 'reference');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  // With no images, the default pane holds the tools and takes only the room they need.
  const tools = page.getByRole('group', { name: 'reference tools' });
  await expect(tools.getByRole('button', { name: named('import new image') })).toBeVisible();
  await expect(tools.getByRole('button', { name: named('search new image') })).toBeVisible();
  expect((await box(tools)).height).toBeLessThan(4 * await cell(page));

  // An imported image keeps its aspect (no crop) with its longer side at 12 cells, with no frame or settings icon.
  await page.getByLabel('reference image file').setInputFiles({ name: 'wide.png', mimeType: 'image/png', buffer: Buffer.from(await png(page, 300, 150, '#e03131')) });
  const pane = page.getByRole('group', { name: 'reference wide' });
  const image = pane.locator('.reference-image'), route = pane.locator('.route');
  await expect(pane).toBeVisible();
  await expect(tools).toHaveCount(0);
  const size = await cell(page), start = await box(image);
  expect(Math.abs(start.width - 12 * size)).toBeLessThan(2);
  expect(Math.abs(start.width / start.height - 2)).toBeLessThan(0.02);
  expect(await pane.evaluate((node) => { const style = getComputedStyle(node); return [style.borderTopWidth, style.boxShadow]; })).toEqual(['0px', 'none']);
  await expect(pane.locator('svg[data-icon="settings"]')).toHaveCount(0);
  // The keypath is left of the image and only as tall as a key.
  const keypath = await box(route);
  expect(keypath.x + keypath.width).toBeLessThanOrEqual(start.x + 1);
  expect(keypath.height).toBeLessThan(start.height / 2);

  // Drag it anywhere with the mouse; a drag does not open the config.
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2); await page.mouse.down();
  await page.mouse.move(start.x + start.width / 2 - 300, start.y + start.height / 2 + 200, { steps: 8 }); await page.mouse.up();
  const moved = await box(image);
  expect(Math.abs(moved.x - (start.x - 300))).toBeLessThan(3); expect(Math.abs(moved.y - (start.y + 200))).toBeLessThan(3);
  const config = page.getByRole('group', { name: 'reference config' });
  await expect(config).toHaveCount(0);

  // Resize from its corner: larger, same aspect.
  await pane.hover();
  const corner = await box(pane.locator('.resize-handle'));
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2); await page.mouse.down();
  await page.mouse.move(corner.x + 120, corner.y + 60, { steps: 8 }); await page.mouse.up();
  const resized = await box(image);
  expect(resized.width).toBeGreaterThan(moved.width + 80);
  expect(Math.abs(resized.width / resized.height - 2)).toBeLessThan(0.02);
  await expect(config).toHaveCount(0);

  // A click on the image, or on its keypath, opens and closes its config.
  await page.mouse.click(resized.x + resized.width / 3, resized.y + resized.height / 2);
  for (const name of ['smaller', 'larger', 'default size', 'crop', 'replace with image', 'replace from search', 'delete reference', 'import new image', 'search new image']) await expect(config.getByRole('button', { name: named(name) })).toBeVisible();
  await route.click();
  await expect(config).toHaveCount(0);
  await route.click();
  await expect(config).toBeVisible();

  // Holding "larger" keeps growing it; "default size" returns.
  const larger = await box(config.getByRole('button', { name: named('larger') }));
  const before = (await box(image)).width;
  await page.mouse.move(larger.x + larger.width / 2, larger.y + larger.height / 2); await page.mouse.down(); await page.waitForTimeout(900); await page.mouse.up();
  expect((await box(image)).width).toBeGreaterThan(before * 1.25);
  await config.getByRole('button', { name: named('default size') }).click();
  expect(Math.abs((await box(image)).width - 12 * size)).toBeLessThan(2);

  // Search opens its own pane: a panes browser of image results, each only a picture and its keypath.
  const thumbnail = Buffer.from(await png(page, 160, 120, '#1c7ed6'));
  await page.route('https://api.openverse.org/**', (route) => route.fulfill({ json: { results: [1, 2, 3].map((n) => ({
    id: `r${n}`, title: `harbor ${n}`, creator: 'someone', license: 'by', license_version: '4.0', url: `https://images.test/full-${n}.png`,
    thumbnail: `https://images.test/thumb-${n}.png`, foreign_landing_url: `https://images.test/page-${n}`, width: 1600, height: 1200 })) } }));
  await page.route('https://images.test/**', (route) => route.fulfill({ body: thumbnail, contentType: 'image/png' }));
  await config.getByRole('button', { name: named('search new image') }).click();
  const browser = page.getByRole('group', { name: 'image search' });
  await browser.getByRole('button', { name: 'search Openverse' }).click();
  await browser.getByRole('textbox', { name: 'search Openverse' }).fill('harbor');
  await browser.getByRole('textbox', { name: 'search Openverse' }).press('Enter');
  const results = browser.getByRole('group', { name: 'image results' });
  await expect(results.getByRole('button')).toHaveCount(3);
  await expect(results.getByText('harbor 1')).toHaveClass(/visually-hidden/);
  await results.getByRole('button', { name: named('harbor 2') }).click();
  const added = page.getByRole('group', { name: 'reference harbor 2' });
  await expect(added).toBeVisible();
  await expect(browser).toHaveCount(0);
  const addedBox = await box(added.locator('.reference-image'));
  expect(Math.abs(addedBox.width / addedBox.height - 160 / 120)).toBeLessThan(0.02);

  // The toolbar shows and hides every pane.
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.reference-pane')).toHaveCount(0);
  await toggle.click();
  await expect(page.locator('.reference-pane')).toHaveCount(2);

  // Deleting the last image brings back the tools pane.
  for (const name of ['harbor 2', 'wide']) {
    await page.getByRole('group', { name: `reference ${name}` }).getByRole('button', { name: named(`configure reference ${name}`) }).click();
    await config.getByRole('button', { name: named('delete reference') }).click();
  }
  await expect(page.getByRole('group', { name: 'reference tools' })).toBeVisible();
});

test('cropping narrows the view with inward edge arrows that wrap around, keeping the image, and can be reset', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  const canvas = await openDrawing(page, 'crop');
  await button(page, 'reference').click();
  await page.getByLabel('reference image file').setInputFiles({ name: 'square.png', mimeType: 'image/png', buffer: Buffer.from(await png(page, 200, 200, '#2f9e44')) });
  const pane = page.getByRole('group', { name: 'reference square' }), image = pane.locator('.reference-image');
  const full = await box(image);
  await pane.getByRole('button', { name: named('configure reference square') }).click();
  const config = page.getByRole('group', { name: 'reference config' });
  await config.getByRole('button', { name: named('crop') }).click();
  const crop = pane.getByRole('group', { name: 'crop' });
  // Each edge has an arrow at its midpoint, pointing inward.
  for (const [side, icon] of [['left', 'arrow-right'], ['right', 'arrow-left'], ['top', 'arrow-down'], ['bottom', 'arrow-up']]) {
    await expect(crop.getByRole('button', { name: named(`move ${side} edge in`) }).locator(`svg[data-icon="${icon}"]`)).toBeVisible();
  }
  const edge = (side: string) => crop.getByRole('button', { name: named(`move ${side} edge in`) });
  for (let i = 0; i < 5; i++) await edge('right').click();
  await expect.poll(async () => Math.round(((await entry(canvas)).view?.width ?? 1) * 100) / 100).toBe(0.9);
  expect(Math.abs((await box(image)).width - full.width * 0.9)).toBeLessThan(2);
  // The left edge moves right and the image stays put.
  await edge('left').click();
  await expect.poll(async () => (await box(image)).x).toBeGreaterThan(full.x + full.width * 0.015);
  expect(Math.abs((await box(image)).x - (full.x + full.width * 0.02))).toBeLessThan(2);
  // Running into the right edge, the left edge starts over at the image's edge.
  for (let i = 0; i < 42; i++) await edge('left').click();
  await expect.poll(async () => (await entry(canvas)).view?.x ?? 0).toBeLessThan(0.05);
  // Holding an arrow keeps moving its edge.
  const bottom = await box(edge('bottom'));
  await page.mouse.move(bottom.x + bottom.width / 2, bottom.y + bottom.height / 2); await page.mouse.down(); await page.waitForTimeout(1000); await page.mouse.up();
  expect((await entry(canvas)).view!.height).toBeLessThan(0.85);
  await config.getByRole('button', { name: named('done') }).click();
  await expect(crop).toHaveCount(0);
  // The image itself is untouched: only its view changed.
  const kept = await entry(canvas);
  expect([kept.width, kept.height]).toEqual([200, 200]);
  expect(kept.view).toBeDefined();
  expect((await box(image)).height).toBeLessThan(full.height * 0.85);
  // The config stays open after cropping.
  await config.getByRole('button', { name: named('crop') }).click();
  await config.getByRole('button', { name: named('reset crop') }).click();
  await expect.poll(async () => (await entry(canvas)).view).toBeUndefined();
  expect(Math.abs((await box(image)).width - full.width)).toBeLessThan(2);
});
