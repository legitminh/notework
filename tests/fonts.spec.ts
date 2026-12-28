import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from '@playwright/test';
import { choiceMenu, chooseMenu } from './menu-helpers';

const action = (page: Page, name: string) => page.locator(`[data-action=${JSON.stringify(name)}] button, [data-action=${JSON.stringify('child: ' + name)}] button, button[data-action=${JSON.stringify(name)}]`);
const fontFile = fileURLToPath(new URL('../node_modules/@legitminh/keyflow/dist/fonts/noto-sans-mono-latin-wght-normal.woff2', import.meta.url));
const variable = (page: Page, name: string) => page.evaluate((name) => document.documentElement.style.getPropertyValue(name), name);

async function openSection(page: Page, section: string) {
  await action(page, 'app settings').click();
  await action(page, section).click();
}

test.beforeEach(async ({ page }) => {
  // Stand in for Chromium's Local Font Access API, which needs a real permission prompt.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'queryLocalFonts', {
      configurable: true,
      value: async () => [{ family: 'Mock Serif' }, { family: 'Mock Mono' }, { family: 'Mock Serif' }],
    });
  });
  await page.goto('/');
  await expect(action(page, 'app settings')).toBeEnabled({ timeout: 30_000 });
});

test('fonts default to Noto Sans everywhere', async ({ page }) => {
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).fontFamily)).toMatch(/^"?Noto Sans Variable"?,/);
  expect(await variable(page, '--notework-editor-font')).toMatch(/^'Noto Sans Variable'/);
  await expect.poll(() => page.evaluate(async () => { await document.fonts.load('16px "Noto Sans Variable"'); return document.fonts.check('16px "Noto Sans Variable"'); })).toBe(true);
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFeatureSettings)).toBe('normal');
  expect(await variable(page, '--notework-editor-features')).toBe('normal');
  await openSection(page, 'appearance');
  await expect(choiceMenu(page, 'app font')).toHaveAttribute('data-value', 'default');
  await expect(choiceMenu(page, 'app font').locator('.subkeyframe-trigger')).toContainText('Noto Sans (default)');
});

test('Noto Sans Mono ships as a choice with the slashed zero', async ({ page }) => {
  await openSection(page, 'appearance');
  await chooseMenu(page, 'app font', 'mono');
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).fontFamily)).toMatch(/^"?Noto Sans Mono"?,/);
  expect(await page.evaluate(() => document.fonts.check('16px "Noto Sans Mono"'))).toBe(true);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).fontFeatureSettings)).toBe('"zero"');
  // The text editor keeps its own font until it is chosen there too.
  expect(await variable(page, '--notework-editor-font')).toMatch(/^'Noto Sans Variable'/);
  await page.reload();
  await expect(action(page, 'app settings')).toBeEnabled({ timeout: 30_000 });
  await openSection(page, 'text editor');
  await chooseMenu(page, 'text editor font', 'mono');
  await expect.poll(() => variable(page, '--notework-editor-font')).toMatch(/^'Noto Sans Mono'/);
  expect(await variable(page, '--notework-editor-features')).toBe('"zero"');
  await page.reload();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).fontFamily)).toMatch(/^"?Noto Sans Mono"?,/);
});

test('installed fonts can be listed and applied to the app at once', async ({ page }) => {
  await openSection(page, 'appearance');
  await action(page, 'list installed fonts').click();
  await expect(page.getByText('2 installed fonts listed.')).toBeVisible();
  await chooseMenu(page, 'app font', 'system:Mock Mono');
  await expect.poll(() => variable(page, '--keyflow-text-font')).toMatch(/^"Mock Mono", 'Noto Sans Mono'/);
  expect(await variable(page, '--keyflow-keypath-font')).toMatch(/^"Mock Mono"/);
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFeatureSettings)).toBe('normal');
  expect(await variable(page, '--notework-editor-features')).toBe('normal');
  // The text editor keeps its own font.
  expect(await variable(page, '--notework-editor-font')).toMatch(/^'Noto Sans Variable'/);
  await page.reload();
  await expect.poll(() => variable(page, '--keyflow-text-font')).toMatch(/^"Mock Mono"/);
});

test('uploaded fonts can be used for the text editor and deleted', async ({ page }) => {
  await openSection(page, 'text editor');
  await page.locator('input[type=file]').setInputFiles({ name: 'My Font.woff2', mimeType: 'font/woff2', buffer: readFileSync(fontFile) });
  await expect(page.getByText('added 1 font.')).toBeVisible();
  await expect(page.locator('[data-uploaded-font="My Font"]')).toBeVisible();
  const id = await choiceMenu(page, 'text editor font').evaluate(async (menu) => {
    menu.querySelector<HTMLButtonElement>('.subkeyframe-trigger')!.click();
    await new Promise((resolve) => setTimeout(resolve, 100));
    return [...document.querySelectorAll<HTMLElement>('[data-choice-option^="uploaded:"]')].map((item) => item.dataset.choiceOption)[0];
  });
  expect(id).toBeTruthy();
  await page.locator(`[data-choice-option=${JSON.stringify(id)}]`).click();
  await expect.poll(() => variable(page, '--notework-editor-font')).toMatch(/^"notework-uploaded-/);
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toMatch(/^"?Noto Sans Variable"?,/);
  expect(await page.evaluate(() => [...document.fonts].some((face) => face.family.includes('notework-uploaded-')))).toBe(true);

  // Uploads survive a reload.
  await page.reload();
  await expect.poll(() => variable(page, '--notework-editor-font')).toMatch(/^"notework-uploaded-/);
  await openSection(page, 'text editor');
  await page.getByRole('button', { name: 'delete My Font' }).click();
  await expect(page.getByText('deleted My Font.')).toBeVisible();
  await expect(page.locator('[data-uploaded-font]')).toHaveCount(0);
  await expect.poll(() => variable(page, '--notework-editor-font')).toMatch(/^'Noto Sans Variable'/);
  await expect(choiceMenu(page, 'text editor font')).toHaveAttribute('data-value', 'default');
});

test('files that are not fonts are refused', async ({ page }) => {
  await openSection(page, 'appearance');
  await page.locator('input[type=file]').setInputFiles({ name: 'notes.ttf', mimeType: 'font/ttf', buffer: Buffer.from('not a font') });
  await expect(page.getByText('could not read notes.ttf as a font.')).toBeVisible();
  await expect(page.locator('[data-uploaded-font]')).toHaveCount(0);
});
