import { test, expect, type Page, type Locator } from '@playwright/test';

const entryName = (name: string) => new RegExp(`^(child: )?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
const button = (page: Page, name: string) => page.getByRole('button', { name: entryName(name) });
async function openDrawing(page: Page, name: string) {
  await page.goto('/'); await button(page, 'add file/folder').click();
  await page.getByLabel('name', { exact: true }).fill(name); await button(page, 'create visual document').click();
  await page.getByLabel('width in pixels').fill('400'); await page.getByLabel('height in pixels').fill('200'); await button(page, 'create canvas').click();
  await page.locator('.file-navigation-row').filter({ has: button(page, `${name}.visual`) }).locator('[data-action="open"] button').click();
  await expect(page.getByRole('img', { name: `drawing canvas for ${name}.visual` }).locator('canvas.visual-canvas')).toBeVisible();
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

test('reference panes: the tools pane adds images whole, panes drag and resize keeping their aspect, tap opens config, search opens a panes browser', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openDrawing(page, 'study');
  const toggle = button(page, 'reference');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  // With no images, the default pane holds the tools and takes only the room they need.
  const tools = page.getByRole('group', { name: 'reference tools' });
  await expect(tools.getByRole('button', { name: named('add image') })).toBeVisible();
  await expect(tools.getByRole('button', { name: named('search images') })).toBeVisible();
  expect((await box(tools)).height).toBeLessThan(4 * await cell(page));

  // An added image keeps its aspect (no crop) with its longer side at 12 cells.
  await page.getByLabel('reference image file').setInputFiles({ name: 'wide.png', mimeType: 'image/png', buffer: Buffer.from(await png(page, 300, 150, '#e03131')) });
  const pane = page.getByRole('group', { name: 'reference wide' });
  await expect(pane).toBeVisible();
  await expect(tools).toHaveCount(0);
  const size = await cell(page), start = await box(pane);
  expect(Math.abs(start.width - 12 * size)).toBeLessThan(2);
  expect(Math.abs(start.width / start.height - 2)).toBeLessThan(0.02);

  // Drag it anywhere with the mouse.
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2); await page.mouse.down();
  await page.mouse.move(start.x + start.width / 2 - 300, start.y + start.height / 2 + 200, { steps: 8 }); await page.mouse.up();
  const moved = await box(pane);
  expect(Math.abs(moved.x - (start.x - 300))).toBeLessThan(3); expect(Math.abs(moved.y - (start.y + 200))).toBeLessThan(3);
  await expect(page.getByRole('group', { name: 'reference config' })).toHaveCount(0);

  // Resize from its corner: larger, same aspect.
  const handle = pane.locator('.resize-handle'), corner = await box(handle);
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2); await page.mouse.down();
  await page.mouse.move(corner.x + 120, corner.y + 60, { steps: 8 }); await page.mouse.up();
  const resized = await box(pane);
  expect(resized.width).toBeGreaterThan(moved.width + 80);
  expect(Math.abs(resized.width / resized.height - 2)).toBeLessThan(0.02);

  // A tap opens the image's config: size, crop, replace, delete, and the reference tools.
  await page.mouse.click(resized.x + resized.width / 3, resized.y + resized.height / 2);
  const config = page.getByRole('group', { name: 'reference config' });
  for (const name of ['smaller', 'larger', 'default size', 'crop', 'replace with image', 'replace from search', 'delete reference', 'add image', 'search images']) await expect(config.getByRole('button', { name: named(name) })).toBeVisible();
  await config.getByRole('button', { name: named('default size') }).click();
  expect(Math.abs((await box(pane)).width - 12 * size)).toBeLessThan(2);

  // Search opens its own pane: a panes browser of image results, each only a picture and its keypath.
  const thumbnail = Buffer.from(await png(page, 160, 120, '#1c7ed6'));
  await page.route('https://api.openverse.org/**', (route) => route.fulfill({ json: { results: [1, 2, 3].map((n) => ({
    id: `r${n}`, title: `harbor ${n}`, creator: 'someone', license: 'by', license_version: '4.0', url: `https://images.test/full-${n}.png`,
    thumbnail: `https://images.test/thumb-${n}.png`, foreign_landing_url: `https://images.test/page-${n}`, width: 1600, height: 1200 })) } }));
  await page.route('https://images.test/**', (route) => route.fulfill({ body: thumbnail, contentType: 'image/png' }));
  await config.getByRole('button', { name: named('search images') }).click();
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
  const addedBox = await box(added);
  expect(Math.abs(addedBox.width / addedBox.height - 160 / 120)).toBeLessThan(0.02);

  // The toolbar shows and hides every pane.
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.reference-pane')).toHaveCount(0);
  await toggle.click();
  await expect(page.locator('.reference-pane')).toHaveCount(2);

  // Deleting the last image brings back the tools pane.
  for (const name of ['reference harbor 2', 'reference wide']) {
    await page.getByRole('group', { name }).getByRole('button', { name: named('configure reference') }).click();
    await page.getByRole('group', { name: 'reference config' }).getByRole('button', { name: named('delete reference') }).click();
  }
  await expect(page.getByRole('group', { name: 'reference tools' })).toBeVisible();
});

test('reference config crops the image in place', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openDrawing(page, 'crop');
  await button(page, 'reference').click();
  await page.getByLabel('reference image file').setInputFiles({ name: 'square.png', mimeType: 'image/png', buffer: Buffer.from(await png(page, 200, 200, '#2f9e44')) });
  const pane = page.getByRole('group', { name: 'reference square' });
  await pane.getByRole('button', { name: named('configure reference') }).click();
  const config = page.getByRole('group', { name: 'reference config' });
  await config.getByRole('button', { name: named('crop') }).click();
  for (let i = 0; i < 6; i++) await config.getByRole('button', { name: named('trim right') }).click();
  await config.getByRole('button', { name: named('apply crop') }).click();
  await expect.poll(async () => { const b = await box(pane); return Math.round(b.width / b.height * 100) / 100; }).toBe(0.76);
});
