import { test, expect, type Page, type FrameLocator } from '@playwright/test';
import { BORDER, dragOnto } from './menu-helpers';

const action = (scope: Page | FrameLocator, name: string) => scope.locator(`[data-action=${JSON.stringify(name)}] button, [data-action=${JSON.stringify('child: ' + name)}] button, button[data-action=${JSON.stringify(name)}]`);
const manager = (page: Page) => page.getByRole('region', { name: 'window management' });
const tools = (page: Page) => page.getByRole('toolbar', { name: 'tabs tools' });
/** A button by its text, after its keypath; a ✓ (chosen) may follow. */
const named = (text: string) => new RegExp(`^(\\S+ )?${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( ✓)?$`);

async function createFile(page: Page | FrameLocator, name: string) {
  await action(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill(name);
  await action(page, 'create text file').click();
}

test('window management splits the window into tabs, lays them out, and keeps layouts from being empty', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto('/');
  await action(page, 'window management').click();
  await expect(manager(page)).toBeVisible();
  const outline = page.getByRole('list', { name: 'tabs' });
  // It opens on the tab it was opened from.
  await expect(outline.getByRole('button', { name: named('this tab · home ✓') })).toBeVisible();
  // The window shrinks into the right half, keeping its aspect.
  const screen = await page.locator('.window-screen').boundingBox();
  expect(screen!.x).toBeGreaterThanOrEqual(600 - 1);
  expect(screen!.width / screen!.height).toBeCloseTo(1200 / 800, 1);
  await tools(page).getByRole('button', { name: named('tab') }).click();
  await expect(page.locator('iframe.window-tab')).toHaveCount(1);
  await expect(outline.getByRole('button')).toHaveCount(3);
  // A new layout wraps the chosen tab, so it is never empty.
  await tools(page).getByRole('button', { name: named('layout') }).click();
  await expect(outline.getByRole('button', { name: named('vertical layout ✓') })).toBeVisible();
  // Moving the tab out leaves the layout empty: leaving is refused until it is fixed.
  await outline.getByRole('button', { name: named('tab · home') }).click();
  await tools(page).getByRole('button', { name: named('move') }).click();
  await tools(page).getByRole('button', { name: named('move out') }).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('alert')).toContainText('has no tabs');
  // The empty layout is chosen, ready to be fixed.
  await expect(outline.getByRole('button', { name: named('vertical layout ✓') })).toBeVisible();
  await tools(page).getByRole('button', { name: named('close') }).click();
  // Layout settings: direction and a border moved without moving others.
  await outline.getByRole('button', { name: named('root · horizontal') }).click();
  await tools(page).getByRole('button', { name: named('layout settings') }).click();
  await page.getByRole('button', { name: named('border 1') }).click();
  await expect(page.getByRole('button', { name: 'border position' })).toContainText('50');
  await page.getByRole('button', { name: /move border right/ }).click();
  await expect(page.getByRole('button', { name: 'border position' })).toContainText('51');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(manager(page)).toHaveCount(0);
  // Two tabs side by side, the host on the left.
  const host = await page.locator('.window-host').boundingBox();
  const frame = await page.locator('iframe.window-tab').boundingBox();
  expect(host!.width).toBeGreaterThan(frame!.width);
  expect(Math.abs(host!.x + host!.width - frame!.x)).toBeLessThan(2);
});

test('Cmd/Ctrl+T opens a tab in this window, and editing the same file in two tabs stays in sync', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto('/');
  await createFile(page, 'shared.txt');
  await action(page, 'open').click();
  const editor = page.getByRole('textbox', { name: 'edit shared.txt', exact: true });
  await expect(editor).toBeFocused();
  await page.keyboard.insertText('first');
  await page.keyboard.press('ControlOrMeta+t');
  await expect(page.locator('iframe.window-tab')).toHaveCount(1);
  const tab = page.frameLocator('iframe.window-tab');
  const copy = tab.getByRole('textbox', { name: 'edit shared.txt', exact: true });
  await expect(copy).toHaveText('first');
  // Typing in the new tab shows in the first one at once, and back.
  await copy.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText(' second');
  await expect(editor).toHaveText('first second');
  // The first tab is inactive: one click makes it active, then it takes clicks again.
  await page.mouse.click(10, 400);
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText(' third');
  await expect(copy).toHaveText('first second third');
  // Saving one tab does not make the other report the file as changed elsewhere.
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText(/^saved/).first()).toBeVisible();
  await page.mouse.click(1390, 400);
  await copy.click();
  await page.keyboard.insertText('!');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(tab.getByText(/^saved/).first()).toBeVisible();
  await expect(tab.getByText('changed outside')).toHaveCount(0);
});

test('only the clicked tab takes input and shows keypaths, and window management goes to a tab by its key', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto('/');
  await action(page, 'window management').click();
  await tools(page).getByRole('button', { name: named('tab') }).click();
  await tools(page).getByRole('button', { name: named('tab') }).click();
  // Tabs are keyed 0 to f, left to right: the host first.
  const keys = page.locator('.tab-key');
  await expect(keys).toHaveCount(3);
  await expect(keys.nth(0)).toContainText('0');
  await expect(keys.nth(2)).toContainText('2');
  await expect(page.locator('.window-host .route').first()).toBeHidden();
  // Its key leaves window management and makes that tab active.
  await page.keyboard.press('2');
  await expect(manager(page)).toHaveCount(0);
  const frames = page.locator('iframe.window-tab');
  const second = page.frameLocator('iframe.window-tab >> nth=1');
  const first = page.frameLocator('iframe.window-tab >> nth=0');
  await expect(second.locator('.route').first()).toBeVisible();
  await expect(first.locator('.route')).toHaveCount(0);
  await expect(page.locator('.window-host .route')).toHaveCount(0);
  await expect(frames.nth(0)).toHaveAttribute('inert', '');
  // A click on another tab makes it the active one instead of acting inside it.
  const box = await frames.nth(0).boundingBox();
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await expect(first.locator('.route').first()).toBeVisible();
  await expect(second.locator('.route')).toHaveCount(0);
  await expect(frames.nth(1)).toHaveAttribute('inert', '');
  // Clicking a tab's key in window management goes to it too.
  await page.mouse.click(10, 400);
  await expect(page.locator('.window-host .route').first()).toBeVisible();
  await action(page, 'window management').click();
  await page.locator('.tab-key button').nth(1).click();
  await expect(manager(page)).toHaveCount(0);
  await expect(first.locator('.route').first()).toBeVisible();
  await expect(page.locator('.window-host .route')).toHaveCount(0);
});

test('the mouse drags a tab into a layout, and through its border back beside it', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto('/');
  await action(page, 'window management').click();
  const outline = page.getByRole('list', { name: 'tabs' });
  await tools(page).getByRole('button', { name: named('tab') }).click();
  await tools(page).getByRole('button', { name: named('layout') }).click();
  const layout = outline.locator('li').filter({ has: page.getByRole('button', { name: named('vertical layout') }) }).last();
  const host = outline.getByRole('button', { name: named('this tab · home') });
  const vertical = outline.getByRole('button', { name: named('vertical layout') });
  await expect(layout.locator('ul li')).toHaveCount(1);
  await dragOnto(page, host, vertical);
  await expect(layout.locator('ul li')).toHaveCount(2);
  await dragOnto(page, host, vertical, BORDER);
  await expect(layout.locator('ul li')).toHaveCount(1);
  await expect(host).toBeVisible();
  // Tabs that trade places trade their 0 to f keys too.
  expect(errors).toEqual([]);
});
