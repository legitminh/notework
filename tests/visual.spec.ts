import { test, expect, type Page, type Locator } from '@playwright/test';
import { rasterPoint, alpha } from './raster-helpers';
import { chosenLayerIndex, layerOutline, layerTool } from './menu-helpers';
// Nav entries for direct children are labeled "child: <name>".
const entryName = (name: string) => new RegExp(`^(child: )?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);

const button = (page: Page, name: string) => page.getByRole('button', { name: entryName(name) });
type Hooked = HTMLElement & { visualEditor: { layers: { entry: { file: string; kind: string }; missing: boolean }[]; state: { color: string } } };

async function drag(page: Page, canvas: Locator, points: number[][]) {
  for (const [i, p] of points.entries()) { const at = await rasterPoint(canvas, p[0], p[1]); await page.mouse.move(at.x, at.y, { steps: i ? 6 : 1 }); if (!i) await page.mouse.down(); }
  await page.mouse.up();
}
async function createVisual(page: Page, name = 'sketch') {
  await page.goto('/'); await button(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill(name);
  await expect(page.locator('.creation-option').filter({ has: button(page, 'create visual document') }).getByLabel('path for page text file', { exact: true })).toHaveText(`home/${name}/${name}.visual`);
  await button(page, 'create visual document').click();
  await page.getByLabel('width in pixels').fill('400'); await page.getByLabel('height in pixels').fill('200');
  await button(page, 'create canvas').click();
  await expect(page.getByRole('heading', { name: `${name}/`, exact: true })).toBeVisible();
}
async function openMain(page: Page, name = 'sketch') {
  await page.locator('.file-navigation-row').filter({ has: button(page, `${name}.visual`) }).locator('[data-action="open"] button').click();
  const canvas = page.getByRole('img', { name: `drawing canvas for ${name}.visual` });
  await expect(canvas.locator('canvas.visual-canvas')).toBeVisible();
  return canvas;
}

test('visual documents are page folders whose layers are separate assets, and reopen with their state', async ({ page }) => {
  await createVisual(page);
  let canvas = await openMain(page);
  await drag(page, canvas, [[50, 50], [150, 50]]);
  await expect.poll(() => alpha(canvas, 100, 50)).toBe(255);
  await button(page, 'layer').click();
  await layerTool(page, '+ vector layer').click();
  await page.keyboard.press('Escape');
  await drag(page, canvas, [[50, 120], [150, 120]]);
  expect(await canvas.evaluate((node) => (node as Hooked).visualEditor.layers.map((layer) => layer.entry.kind))).toEqual(['raster', 'vector']);
  // Brush settings: select Brush again to open size, color wheel and brush types.
  await button(page, 'brush 1').click();
  await expect(page.getByRole('slider', { name: /^color wheel/ })).toBeVisible();
  // Keyflow single-line textbox: open it, type, Enter commits.
  await button(page, 'color schema').click(); await page.getByRole('button', { name: /^(\S+ )?hex$/ }).click();
  await button(page, 'hex color').click();
  await page.getByRole('textbox', { name: 'hex color', exact: true }).press('ControlOrMeta+a');
  await page.keyboard.type('e03131'); await page.keyboard.press('Enter');
  await button(page, 'Basic-1').click();
  await expect(button(page, 'Basic-1')).toHaveAttribute('aria-pressed', 'true');
  // The chosen brush type keeps its colors with a stronger highlight, so the current one is clear while picking.
  const tint = (node: Element) => getComputedStyle(node.querySelector('.content')!).backgroundColor;
  const other = await page.locator('.drawing-menu button[aria-pressed="false"]').first().evaluate(tint);
  expect(await button(page, 'Basic-1').evaluate(tint)).not.toBe(other);
  // No color inversion: the chosen one's text keeps the text color.
  expect(await button(page, 'Basic-1').evaluate((node) => getComputedStyle(node).color)).toBe(await page.locator('.drawing-menu button[aria-pressed="false"]').first().evaluate((node) => getComputedStyle(node).color));
  await page.keyboard.press('Escape');
  // Toolbar tools are compact icons with names and tooltips; the editor menu is a cogwheel.
  const toolbar = page.getByRole('group', { name: 'drawing toolbar' });
  for (const [name, icon] of [['editor', 'settings'], ['brush 1', 'slot'], ['brush 2', 'slot'], ['brush 3', 'slot'], ['brush 4', 'slot'], ['eyedropper', 'eyedropper'], ['reference', 'reference'], ['eraser', 'eraser'], ['lasso', 'lasso'], ['transform', 'transform'], ['undo', 'undo'], ['redo', 'redo'], ['layer', 'layer'], ['export', 'export']]) {
    const tool = toolbar.getByRole('button', { name, exact: true });
    await expect(tool.locator(`svg[data-icon="${icon}"]`)).toBeVisible();
    await expect(tool).toHaveAttribute('title', /./);
  }
  await button(page, 'exit').click();
  await button(page, '..').click();
  // Every layer is its own file in the folder, next to the plaintext main file.
  for (const file of ['sketch.visual', 'sketch.layer-1.png', 'sketch.ink-2.svg']) await expect(button(page, file)).toBeVisible();
  await page.goto('/');
  await button(page, 'sketch/').click();
  canvas = await openMain(page);
  // The vector layer was active when the document closed, and is active again; read the raster layer directly.
  expect(await canvas.evaluate((node) => (node as Hooked).visualEditor.layers.map((layer) => layer.entry.kind))).toEqual(['raster', 'vector']);
  await expect.poll(() => canvas.evaluate((node) => (node as unknown as { visualEditor: { layers: { raster?: { read(r: object): { data: Uint8ClampedArray } } }[] } }).visualEditor.layers[0].raster!.read({ x: 100, y: 50, width: 1, height: 1 }).data[3])).toBe(255);
  await button(page, 'layer').click();
  await expect.poll(() => chosenLayerIndex(page)).toBe(1);
  await page.keyboard.press('Escape');
  expect(await canvas.evaluate((node) => (node as Hooked).visualEditor.state.color)).toBe('#e03131');
  // The organizer file is plain text the user can read and edit, with a way back to the canvas.
  await button(page, 'editor').click();
  await button(page, 'raw text').click();
  const text = page.getByRole('textbox', { name: 'edit sketch.visual', exact: true });
  await expect(text).toContainText('\\image_editor_raster[sketch.layer-1.png');
  await expect(text).toContainText('\\image_editor_vector[sketch.ink-2.svg');
  await expect(text).toContainText('color=#e03131');
  await button(page, 'visual editor').click();
  await expect(page.getByRole('img', { name: 'drawing canvas for sketch.visual' }).locator('canvas.visual-canvas')).toBeVisible();
});

test('deleting a layer deletes its file, and undo brings both back', async ({ page }) => {
  await createVisual(page);
  const canvas = await openMain(page);
  const files = () => page.evaluate(async () => {
    const found: string[] = [];
    const visit = async (folder: FileSystemDirectoryHandle) => {
      for await (const entry of folder.values()) {
        if (entry.kind === 'directory') await visit(entry as FileSystemDirectoryHandle);
        else if (/^sketch\./.test(entry.name)) found.push(entry.name);
      }
    };
    await visit(await navigator.storage.getDirectory());
    return found.sort();
  });
  const save = () => page.keyboard.press('ControlOrMeta+s');
  await drag(page, canvas, [[50, 50], [150, 50]]);
  await button(page, 'layer').click();
  await layerTool(page, '+ layer').click();
  await page.keyboard.press('Escape');
  await drag(page, canvas, [[50, 120], [150, 120]]);
  await save();
  await expect.poll(files).toEqual(['sketch.layer-1.png', 'sketch.layer-2.png', 'sketch.visual']);
  await button(page, 'layer').click();
  await layerTool(page, '- layer').click();
  await page.keyboard.press('Escape');
  await save();
  await expect.poll(files).toEqual(['sketch.layer-1.png', 'sketch.visual']);
  await page.keyboard.press('ControlOrMeta+z');
  await save();
  await expect.poll(files).toEqual(['sketch.layer-1.png', 'sketch.layer-2.png', 'sketch.visual']);
  await button(page, 'exit').click();
  await button(page, '..').click();
  const reopened = await openMain(page);
  expect(await reopened.evaluate((node) => (node as Hooked).visualEditor.layers.map((layer) => layer.missing))).toEqual([false, false]);
  await expect.poll(() => alpha(reopened, 100, 120)).toBe(255);
  // Deleting it again, now that it was loaded from disk, leaves no file or missing entry behind.
  await button(page, 'layer').click();
  await layerTool(page, '- layer').click();
  await page.keyboard.press('Escape');
  await button(page, 'exit').click();
  await button(page, '..').click();
  await expect(button(page, 'sketch.layer-1.png')).toBeVisible();
  await expect(page.getByText('sketch.layer-2.png')).toHaveCount(0);
  expect(await files()).toEqual(['sketch.layer-1.png', 'sketch.visual']);
});

test('a missing layer file is reported and its reference kept', async ({ page }) => {
  await createVisual(page, 'gaps');
  let canvas = await openMain(page, 'gaps');
  await drag(page, canvas, [[50, 50], [150, 50]]);
  await button(page, 'editor').click();
  await button(page, 'raw text').click();
  const text = page.getByRole('textbox', { name: 'edit gaps.visual', exact: true });
  await expect(text).toContainText('gaps.layer-1.png');
  await text.press('ControlOrMeta+End'); await page.keyboard.type('\\image_editor_raster[lost-layer.png, 0, 0]');
  await page.keyboard.press('ControlOrMeta+s');
  await button(page, 'exit').click();
  await button(page, '..').click();
  canvas = await openMain(page, 'gaps');
  await expect(page.getByRole('alert')).toContainText('lost-layer.png');
  expect(await canvas.evaluate((node) => (node as Hooked).visualEditor.layers.map((layer) => [layer.entry.file, layer.missing]))).toEqual([['gaps.layer-1.png', false], ['lost-layer.png', true]]);
});

test('the brush library is created under app.asset with the Krita basic pack', async ({ page }) => {
  await createVisual(page, 'brushes');
  await openMain(page, 'brushes');
  await button(page, 'exit').click();
  await page.goto('/');
  await button(page, 'app.asset/').click(); await button(page, 'editor.visual/').click(); await button(page, 'brushes/').click();
  await expect(button(page, 'basic-1.vbrush')).toBeVisible();
  await expect(button(page, 'eraser-soft.vbrush')).toBeVisible();
});

test('toolbar streams title, editor, exit, tools, undo/redo, layer, export and folds like text; menus overlay it', async ({ page }) => {
  // Menus extend down as far as there is room; a tall window leaves canvas visible below the brush panel.
  await page.setViewportSize({ width: 1600, height: 1600 });
  await createVisual(page, 'a-long-document-name');
  await openMain(page, 'a-long-document-name');
  const bar = page.getByRole('group', { name: 'drawing toolbar' });
  const labels = await bar.locator(':scope > *').evaluateAll((nodes) => nodes.map((node) => (node.getAttribute('aria-label') ?? node.textContent ?? '').trim()).filter(Boolean));
  expect(labels.slice(0, 3)[0]).toContain('a-long-document-name');
  for (const name of ['editor', 'exit', 'brush 1', 'eraser', 'lasso', 'transform', 'undo', 'redo', 'layer']) await expect(button(page, name)).toBeVisible();
  // The title is bounded to 16 characters and scrolls.
  const title = bar.locator('.keyflow-bounded-text');
  expect(await title.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
  // Horizontal component stream: nothing overflows sideways; items fold onto new lines instead.
  expect(await bar.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await page.setViewportSize({ width: 500, height: 1600 });
  const lines = await bar.locator(':scope > *').evaluateAll((nodes) => new Set(nodes.filter((node) => (node as HTMLElement).offsetParent).map((node) => Math.round(node.getBoundingClientRect().top))).size);
  expect(lines).toBeGreaterThan(1);
  expect(await bar.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await page.setViewportSize({ width: 1600, height: 1600 });
  // Brush settings stay open while painting on the canvas.
  await button(page, 'brush 1').click();
  await expect(page.getByRole('slider', { name: 'pen size', exact: true })).toBeVisible();
  const brushSettings = page.getByRole('region', { name: 'brush settings', exact: true });
  const backs = brushSettings.getByRole('button', { name: /back$/ });
  await expect(backs).toHaveCount(1);
  expect((await backs.first().boundingBox())!.width).toBeLessThan((await brushSettings.boundingBox())!.width / 2);
  await page.setViewportSize({ width: 500, height: 300 });
  await expect(backs).toHaveCount(2);
  expect((await backs.first().boundingBox())!.y).toBeLessThan((await backs.last().boundingBox())!.y);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1600, height: 2000 });
  await expect.poll(async () => (await bar.boundingBox())?.width ?? 0).toBeGreaterThan(1500);
  await button(page, 'brush 1').click();
  await expect(backs).toHaveCount(1);
  const canvas = page.getByRole('img', { name: 'drawing canvas for a-long-document-name.visual' });
  await expect.poll(() => canvas.evaluate((node) => {
    const view = (node as unknown as { visualView: { viewportHeight: number } }).visualView;
    return Math.abs(view.viewportHeight - node.clientHeight);
  })).toBeLessThan(1);
  await canvas.evaluate((node) => (node as unknown as { visualView: { fit(): void } }).visualView.fit());
  const menuBox = (await brushSettings.boundingBox())!;
  const point = await canvas.evaluate((node, menuBottom) => {
    const rect = node.getBoundingClientRect();
    const view = (node as unknown as { visualView: { toScreen(x: number, y: number): [number, number] } }).visualView;
    for (let y = 10; y < 200; y += 10) {
      const [, screenY] = view.toScreen(200, y), absoluteY = rect.top + screenY;
      if (absoluteY > menuBottom + 10 && absoluteY < rect.bottom - 10) return [200, y];
    }
    return [-1, -1];
  }, menuBox.y + menuBox.height);
  expect(point).not.toEqual([-1, -1]);
  await drag(page, canvas, [[point[0] - 30, point[1]], [point[0] + 30, point[1]]]);
  await expect(page.getByRole('slider', { name: 'pen size', exact: true })).toBeVisible();
  await expect.poll(() => alpha(canvas, point[0], point[1])).toBe(255);
  await page.getByRole('button', { name: /Increase pen size$/ }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('slider', { name: 'pen size', exact: true })).toHaveCount(0);
});

test('layer tool splits the workspace between its controls, isolated layer, and full canvas', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await createVisual(page, 'layer-view');
  const canvas = await openMain(page, 'layer-view');
  const host = page.locator('.visual-document-editor'), tools = host.locator('.drawing-bar');
  const closedToolsHeight = (await tools.boundingBox())!.height;
  await drag(page, canvas, [[50, 100], [150, 100]]);
  await button(page, 'layer').click();
  await layerTool(page, '+ layer').click();
  const surface = host.locator('.drawing-surface'), isolated = page.getByRole('img', { name: 'active layer preview for layer-view.visual' });
  await expect(isolated).toBeVisible();
  await expect.poll(async () => {
    const [outer, top, bottom, left, right] = await Promise.all([host.boundingBox(), tools.boundingBox(), surface.boundingBox(), isolated.boundingBox(), canvas.boundingBox()]);
    if (!outer || !top || !bottom || !left || !right) return false;
    return Math.abs(top.height - bottom.height) <= 3 && Math.abs(left.width - right.width) <= 3 &&
      Math.abs(left.y - right.y) <= 1 && Math.abs(left.x + left.width - right.x) <= 2 && Math.abs(top.y + top.height - bottom.y) <= 2;
  }).toBe(true);
  const rendered = (view: Locator, x: number, y: number) => view.evaluate((node, [x, y]) => {
    const canvas = node.querySelector('canvas')!, transform = (node as unknown as { visualView: { toScreen(x: number, y: number): [number, number] } }).visualView;
    const [sx, sy] = transform.toScreen(x, y), scaleX = canvas.width / node.clientWidth, scaleY = canvas.height / node.clientHeight;
    return Array.from(canvas.getContext('2d')!.getImageData(Math.round(sx * scaleX), Math.round(sy * scaleY), 1, 1).data);
  }, [x, y]);
  await expect.poll(async () => (await rendered(isolated, 100, 100)).slice(0, 3).reduce((sum, value) => sum + value, 0)).toBeGreaterThan(500);
  await expect.poll(async () => (await rendered(canvas, 100, 100)).slice(0, 3).reduce((sum, value) => sum + value, 0)).toBeLessThan(250);
  await page.keyboard.press('Escape');
  await expect(isolated).toHaveCount(0);
  await expect.poll(async () => Math.abs((await tools.boundingBox())!.height - closedToolsHeight)).toBeLessThanOrEqual(2);
});

test('the layer view shows the same view at half size in both viewports, and closing it goes back', async ({ page }) => {
  await createVisual(page, 'half');
  const canvas = await openMain(page, 'half');
  type View = { zoom: number; viewportWidth: number; viewportHeight: number; toDocument(x: number, y: number): [number, number] };
  const seen = (view: Locator) => view.evaluate((node) => {
    const at = (node as unknown as { visualView: View }).visualView, middle = at.toDocument(at.viewportWidth / 2, at.viewportHeight / 2);
    return [at.zoom, ...middle].map((value) => Math.round(value * 10) / 10);
  });
  // Off the default view: zoomed in about a point away from the middle.
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 30);
  await page.mouse.wheel(0, -70);
  await expect.poll(async () => (await seen(canvas))[0]).toBeGreaterThan(1.5);
  const [zoom, x, y] = await seen(canvas);
  await button(page, 'layer').click();
  const isolated = page.getByRole('img', { name: 'active layer preview for half.visual' });
  for (const view of [canvas, isolated]) await expect.poll(async () => {
    const [halfZoom, halfX, halfY] = await seen(view);
    return Math.abs(halfZoom - zoom / 2) <= 0.1 && Math.abs(halfX - x) <= 1 && Math.abs(halfY - y) <= 1;
  }).toBe(true);
  // Every layer tool is above the outline.
  const outline = (await layerOutline(page).boundingBox())!;
  const lowest = await page.locator('.drawing-menu .tool-stream button').evaluateAll((items) => Math.max(...items.filter((item) => !item.closest('.keyflow-tree')).map((item) => item.getBoundingClientRect().bottom)));
  expect(lowest).toBeLessThanOrEqual(outline.y + 1);
  await page.keyboard.press('Escape');
  await expect(isolated).toHaveCount(0);
  await expect.poll(() => seen(canvas)).toEqual([zoom, x, y]);
});

test('the layer pane folds its tools onto new lines and scrolls only down', async ({ page }) => {
  await createVisual(page, 'fold');
  await openMain(page, 'fold');
  await button(page, 'layer').click();
  for (let i = 0; i < 4; i++) await layerTool(page, '+ layer').click();
  for (const width of [1000, 500, 380]) {
    await page.setViewportSize({ width, height: 700 });
    const pane = page.locator('.drawing-menu > .subkeyframe-panel > .subkeyframe-viewport');
    await expect.poll(() => pane.evaluate((node) => {
      const style = getComputedStyle(node), box = node.getBoundingClientRect();
      const wide = [...node.querySelectorAll('button')].filter((item) => item.getBoundingClientRect().right > box.right + 1);
      return { x: style.overflowX, y: style.overflowY, wide: wide.length, sideways: node.scrollWidth > node.clientWidth + 1, down: node.scrollHeight > node.clientHeight };
    })).toEqual({ x: 'hidden', y: 'auto', wide: 0, sideways: false, down: true });
  }
});

test('transform tool moves, rotates and asks before keeping content outside the canvas', async ({ page }) => {
  await createVisual(page, 'moves');
  const canvas = await openMain(page, 'moves');
  await drag(page, canvas, [[40, 100], [120, 100]]);
  await button(page, 'transform').click();
  await expect(page.getByRole('slider', { name: 'rotate', exact: true })).toBeVisible();
  // The tool's actions replace the toolbar, and its keys are fixed.
  await expect(button(page, 'brush 1')).toHaveCount(0); await expect(button(page, 'finish the transform')).toHaveText('⎋');
  const shape = () => canvas.evaluate((node) => { const { transform: { quad: q, from } } = (node as unknown as { visualEditor: { transform: { quad: [number, number][]; from: { width: number; height: number } } } }).visualEditor;
    const long = (a: number, b: number) => Math.hypot(q[a][0] - q[b][0], q[a][1] - q[b][1]); return { angle: Math.round(Math.atan2(q[1][1] - q[0][1], q[1][0] - q[0][0]) * 180 / Math.PI) + 0, wide: Math.round(long(0, 1) / from.width * 100), tall: Math.round(long(0, 3) / from.height * 100) }; });
  const slider = page.getByRole('slider', { name: 'rotate', exact: true });
  await page.keyboard.press('l'); expect(await shape()).toEqual({ angle: 45, wide: 100, tall: 100 }); await expect(slider).toHaveAttribute('aria-valuenow', '45');
  // It goes round and round, also with the slider's own buttons.
  await page.keyboard.press('h'); await page.keyboard.press('h'); await expect(slider).toHaveAttribute('aria-valuenow', '315');
  await page.getByRole('button', { name: /increase rotate/i }).click(); await expect(slider).toHaveAttribute('aria-valuenow', '0'); await page.getByRole('button', { name: /decrease rotate/i }).click(); await expect(slider).toHaveAttribute('aria-valuenow', '315');
  await page.keyboard.press('l'); await page.keyboard.press('l');
  // Sizes go along the content's own directions, by a tenth of how it was, and keep the box around it on whole pixels.
  const box = () => canvas.evaluate((node) => { const q = (node as unknown as { visualEditor: { transform: { quad: [number, number][] } } }).visualEditor.transform.quad, side = (i: number) => q.map((p) => p[i]); return [Math.min(...side(0)), Math.min(...side(1)), Math.max(...side(0)) - Math.min(...side(0)), Math.max(...side(1)) - Math.min(...side(1))]; });
  const whole = (value: number) => expect(Math.abs(value - Math.round(value))).toBeLessThan(1e-6);
  const near = async (angle: number, wide: number, tall: number) => { const now = await shape(); expect(now.angle).toBe(angle); expect(Math.abs(now.wide - wide)).toBeLessThanOrEqual(8); expect(Math.abs(now.tall - tall)).toBeLessThanOrEqual(8); };
  for (const key of ['i', 'i']) await page.keyboard.press(key); await near(45, 120, 100); whole((await box())[2]);
  await page.keyboard.press('o'); await page.keyboard.press('o'); const taller = await shape(); expect(taller.tall).toBeGreaterThan(100); whole((await box())[3]);
  await page.keyboard.press('u'); await page.keyboard.press('y'); expect((await shape()).wide).toBeLessThan(taller.wide); expect((await shape()).tall).toBeLessThan(taller.tall);
  // Moves go by whole pixels, and two at once diagonally.
  const [left, top] = await box(); await page.keyboard.press('d'); await page.keyboard.press('d'); await page.keyboard.press('s'); const moved = await box(); whole(moved[0]); whole(moved[1]); expect(moved[0] - left).toBeGreaterThan(1); expect(moved[1]).toBeGreaterThan(top);
  await page.keyboard.press('w'); await page.keyboard.press('a'); expect((await box())[0]).toBeCloseTo(moved[0] - 1, 6); expect((await box())[1]).toBeCloseTo(moved[1] - 1, 6);
  // ⌘ or Ctrl tapped alone switches snapping; undo is not a tap. Without it, holding is smooth and ever faster.
  const magnet = (on: boolean) => expect(page.getByRole('button', { name: `snapping: ${on ? 'on' : 'off'}` })).toBeVisible();
  await magnet(true); await page.keyboard.down('ControlOrMeta'); await magnet(false); await page.waitForTimeout(350); await page.keyboard.up('ControlOrMeta'); await magnet(true);
  await page.keyboard.press('ControlOrMeta'); await magnet(false); await page.keyboard.press('l'); expect((await shape()).angle).toBe(46);
  await page.keyboard.down('l'); await page.waitForTimeout(700); await page.keyboard.up('l'); expect((await shape()).angle).toBeGreaterThan(50);
  await page.getByRole('button', { name: /reset$/ }).click(); expect(await shape()).toEqual({ angle: 0, wide: 100, tall: 100 });
  await page.keyboard.press('k'); expect(await shape()).toEqual({ angle: 0, wide: 110, tall: 110 }); await page.keyboard.press('j'); expect(await shape()).toEqual({ angle: 0, wide: 100, tall: 100 });
  await page.keyboard.down('k'); await page.waitForTimeout(700); await page.keyboard.up('k'); const { wide } = await shape(); expect(wide).toBeGreaterThan(112); expect((await box())[2] % 1).not.toBe(0);
  await page.getByRole('button', { name: /reset$/ }).click(); await page.keyboard.press('ControlOrMeta'); await magnet(true);
  await drag(page, canvas, [[80, 100], [380, 100]]);
  await page.keyboard.press('Escape');
  await expect(button(page, 'crop to canvas')).toBeVisible();
  // Escape again goes on transforming.
  await page.keyboard.press('Escape'); await expect(button(page, 'crop to canvas')).toHaveCount(0); await expect(slider).toBeVisible();
  await page.keyboard.press('Escape');
  await button(page, 'crop to canvas').click();
  await expect.poll(() => alpha(canvas, 390, 100)).toBe(255);
  expect(await canvas.evaluate((node) => { const b = (node as unknown as { visualEditor: { activeLayer: { raster: { bounds(): { x: number; width: number } } } } }).visualEditor.activeLayer.raster.bounds(); return b.x + b.width; })).toBe(400);
  await button(page, 'undo').click();
  await expect.poll(() => alpha(canvas, 80, 100)).toBe(255);
});

test('vector lasso selects strokes fully inside, then Transform moves only them', async ({ page }) => {
  await createVisual(page, 'ink');
  const canvas = await openMain(page, 'ink');
  await button(page, 'layer').click(); await layerTool(page, '+ vector layer').click(); await page.keyboard.press('Escape');
  await drag(page, canvas, [[30, 30], [70, 30]]);
  await drag(page, canvas, [[30, 150], [370, 150]]);
  await button(page, 'lasso').click();
  await drag(page, canvas, [[10, 10], [100, 10], [100, 60], [10, 60], [10, 10]]);
  expect(await canvas.evaluate((node) => (node as unknown as { visualEditor: { selection?: { strokeIds?: Set<string> } } }).visualEditor.selection?.strokeIds?.size)).toBe(1);
  await button(page, 'transform').click();
  await drag(page, canvas, [[50, 30], [50, 90]]);
  await button(page, 'finish the transform').click();
  const ys = await canvas.evaluate((node) => (node as unknown as { visualEditor: { activeLayer: { vector: { strokes: { points: number[] }[] } } } }).visualEditor.activeLayer.vector.strokes.map((stroke) => Math.round(stroke.points[1])).sort((a, b) => a - b));
  expect(Math.abs(ys[0] - 90)).toBeLessThanOrEqual(2); expect(Math.abs(ys[1] - 150)).toBeLessThanOrEqual(2);
});

test('visual editor settings are Keyflow controls: number boxes, sliders, toggles and single-line text', async ({ page }) => {
  await createVisual(page, 'keys');
  const canvas = await openMain(page, 'keys');
  const state = () => canvas.evaluate((node) => (node as unknown as { visualEditor: { state: { color: string }; currentBrush: { sizePressure: boolean }; activeLayer: { entry: { name?: string } } } }).visualEditor);
  await button(page, 'brush 1').click();
  await button(page, 'color schema').click(); await page.getByRole('button', { name: /^(\S+ )?rgb$/ }).click();
  await button(page, 'red value').click();
  await page.getByRole('textbox', { name: 'red value', exact: true }).press('ControlOrMeta+a');
  await page.keyboard.type('300'); await page.keyboard.press('Enter');
  expect((await canvas.evaluate((node) => (node as unknown as { visualEditor: { state: { color: string } } }).visualEditor.state.color)).slice(0, 3)).toBe('#ff');
  // Configure is a nested Keyflow input frame with its own trigger and Back.
  await page.getByRole('button', { name: /^configure / }).click();
  const pressure = () => canvas.evaluate((node) => (node as unknown as { visualEditor: { currentBrush: { sizePressure: boolean } } }).visualEditor.currentBrush.sizePressure);
  const before = await pressure();
  await button(page, 'pressure → size').click();
  expect(await pressure()).toBe(!before);
  await expect(button(page, 'pressure → size')).toHaveAttribute('aria-pressed', String(!before));
  await page.keyboard.press('Escape');
  await expect(button(page, 'pressure → size')).toHaveCount(0);
  await expect(page.getByRole('slider', { name: 'pen size', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await button(page, 'layer').click();
  await button(page, 'layer name').click();
  await page.getByRole('textbox', { name: 'layer name', exact: true }).press('ControlOrMeta+a');
  await page.keyboard.type('Ink lines'); await page.keyboard.press('Enter');
  expect(await canvas.evaluate((node) => (node as unknown as { visualEditor: { activeLayer: { entry: { name?: string } } } }).visualEditor.activeLayer.entry.name)).toBe('Ink lines');
  void state;
  // One min-box per line: toolbar buttons are exactly one min-box tall.
  const [minBox, height] = await page.evaluate(() => [parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--min-box')),
    document.querySelector<HTMLElement>('.visual-tools button')!.getBoundingClientRect().height]);
  expect(Math.abs(height - minBox)).toBeLessThanOrEqual(2);
});

test('pressing Lasso again turns it off, and Escape finishes Transform', async ({ page }) => {
  await createVisual(page, 'toggles');
  const canvas = await openMain(page, 'toggles');
  const tool = () => canvas.evaluate((node) => (node as unknown as { visualEditor: { state: { tool: string } } }).visualEditor.state.tool);
  await drag(page, canvas, [[150, 100], [250, 100]]);
  await button(page, 'eraser').click();
  await button(page, 'lasso').click();
  await expect(button(page, 'lasso')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'lasso').click();
  await expect(button(page, 'lasso')).toHaveAttribute('aria-pressed', 'false');
  expect(await tool()).toBe('eraser');
  await button(page, 'brush 1').click();
  await button(page, 'transform').click();
  await expect(page.getByRole('slider', { name: 'rotate', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('slider', { name: 'rotate', exact: true })).toHaveCount(0);
  await expect(button(page, 'transform')).toHaveAttribute('aria-pressed', 'false');
  expect(await tool()).toBe('brush');
  // Moving content off the canvas still asks before Transform turns off.
  await button(page, 'transform').click();
  await drag(page, canvas, [[200, 100], [390, 100]]);
  await button(page, 'finish the transform').click();
  await expect(button(page, 'crop to canvas')).toBeVisible();
  await button(page, 'crop to canvas').click();
  await expect(button(page, 'transform')).toHaveAttribute('aria-pressed', 'false');
});

test('brush configuration stays open while autosave runs, and the colour channels wrap beside the wheel', async ({ page }) => {
  await createVisual(page, 'config');
  const canvas = await openMain(page, 'config');
  const dirty = () => canvas.evaluate((node) => (node as unknown as { visualEditor: { dirty: boolean } }).visualEditor.dirty);
  await button(page, 'brush 1').click();
  // Colour panel: wheel on the left, every channel control inside the menu's width (no horizontal overflow).
  const fits = await page.evaluate(() => {
    const panel = document.querySelector('.color-wheel-panel')!, menu = panel.closest('.subkeyframe-viewport')!;
    const right = Math.max(...[...panel.querySelectorAll('.channels > *')].map((node) => node.getBoundingClientRect().right));
    return { overflow: menu.scrollWidth > menu.clientWidth, inside: right <= menu.getBoundingClientRect().right + 1 };
  });
  expect(fits).toEqual({ overflow: false, inside: true });
  await page.getByRole('button', { name: /^configure / }).click();
  const slider = page.locator('.brush-config-menu .keyflow-slider').first();
  const box = (await slider.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
  await page.mouse.move(box.x + box.width * .3, box.y + box.height / 2, { steps: 5 }); await page.mouse.up();
  expect(await dirty()).toBe(true);
  await expect.poll(dirty, { timeout: 20_000 }).toBe(false);
  await expect(button(page, 'pressure → size')).toBeVisible();
});

test('exit is a keyboard-routed toolbar button like the other tools', async ({ page }) => {
  await createVisual(page, 'routes');
  await openMain(page, 'routes');
  const exit = page.getByRole('group', { name: 'drawing toolbar' }).getByRole('button', { name: 'exit', exact: true });
  const route = (await exit.locator('.pending_route').textContent())!.trim();
  expect(route).not.toBe('');
  await page.keyboard.type(route);
  await expect(page.getByRole('img', { name: 'drawing canvas for routes.visual' })).toHaveCount(0);
});

test('a page folder lists its .main.ntw document first, before folders and other files', async ({ page }) => {
  await page.goto('/'); await button(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('zeta');
  await button(page, 'create page folder').click();
  await expect(page.getByRole('heading', { name: 'zeta/', exact: true })).toBeVisible();
  // Names that sort near .main.ntw: a folder, a file named before it, and a dotfile.
  await page.evaluate(async () => {
    const documents = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('notework')).getDirectoryHandle('documents');
    for await (const bucket of documents.values()) {
      if (bucket.kind !== 'directory') continue;
      try {
        const folder = await (bucket as FileSystemDirectoryHandle).getDirectoryHandle('zeta');
        await folder.getDirectoryHandle('appendix', { create: true });
        for (const name of ['alpha.txt', 'beta.md', '.a.ntw']) await (await folder.getFileHandle(name, { create: true })).createWritable().then((writer) => writer.close());
        return;
      } catch { /* Isolated test buckets only. */ }
    }
  });
  await expect(button(page, 'beta.md')).toBeVisible({ timeout: 15_000 });
  const children = await page.locator('nav [data-action^="child: "]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-action')));
  expect(children).toEqual(['child: .main.ntw', 'child: appendix/', 'child: .a.ntw', 'child: alpha.txt', 'child: beta.md']);
});

test('document folders have an open action in the nav that opens their main file', async ({ page }) => {
  await createVisual(page, 'poster');
  for (const [label, name] of [['create page folder', 'notes'], ['create folder', 'plain']]) {
    await page.goto('/'); await button(page, '+ file/folder').click();
    await page.getByLabel('name', { exact: true }).fill(name);
    await button(page, label).click();
    await expect(page.getByRole('heading', { name: `${name}/`, exact: true })).toBeVisible();
  }
  await page.goto('/');
  const row = (name: string) => page.locator('.file-navigation-row').filter({ has: button(page, `${name}/`) });
  await expect(row('plain')).toHaveCount(0);
  await expect(button(page, 'plain/')).toBeVisible();
  await row('notes').locator('[data-action="open"] button').click();
  await expect(page.getByRole('textbox', { name: 'edit .main.ntw', exact: true })).toBeVisible();
  await page.goto('/');
  await row('poster').locator('[data-action="open"] button').click();
  await expect(page.getByRole('img', { name: 'drawing canvas for poster.visual' }).locator('canvas.visual-canvas')).toBeVisible();
});

/** How often a pane's exits or paging keys change over 20 frames in which nothing happens, and how many exits it has. */
const watch = (pane: Locator) => pane.evaluate(async (node) => {
  const frame = () => new Promise(requestAnimationFrame), look = () => `${node.querySelectorAll('.subkeyframe-back').length}/${node.querySelectorAll('[data-keyflow-scroll-controls]').length}/${node.clientHeight}`;
  for (let i = 0; i < 6; i++) await frame();
  let last = look(), changes = 0; const exits = node.querySelectorAll('.subkeyframe-back').length;
  for (let i = 0; i < 20; i++) { await frame(); if (look() !== last) { changes++; last = look(); } }
  return { changes, exits };
});

test('tool panes have an exit on top, another after the content only while they scroll, and never flicker', async ({ page }) => {
  await createVisual(page); await openMain(page);
  await button(page, 'brush 1').click();
  const pane = page.locator('.drawing-menu > .subkeyframe-panel').first(), seen = new Set<number>();
  await expect(pane).toBeVisible();
  for (const box of [40, 56]) for (const height of [360, 460, 540, 620, 700, 800, 1000, 1300]) {
    await page.evaluate((box) => document.documentElement.style.setProperty('--min-box', `${box}px`), box); await page.setViewportSize({ width: 1280, height });
    const { changes, exits } = await watch(pane); expect({ box, height, changes }).toEqual({ box, height, changes: 0 }); seen.add(exits);
  }
  expect([...seen].sort()).toEqual([1, 2]);
  for (const list of ['color schema', 'all brush types', 'recent colors', 'configure Basic-6 Details']) {
    const trigger = button(page, list); if (!await trigger.count()) continue;
    await trigger.first().click(); expect({ list, changes: (await watch(pane)).changes }).toEqual({ list, changes: 0 }); await page.keyboard.press('Escape');
  }
});

test('undo and redo are icons for the pointer beside ⌘Z and ⌘⇧Z, and shortcuts show only while the modifier is held', async ({ page }) => {
  await createVisual(page, 'history');
  const canvas = await openMain(page, 'history'), sheet = page.locator('.shortcut-sheet');
  await drag(page, canvas, [[40, 100], [120, 100]]); expect(await alpha(canvas, 80, 100)).toBe(255);
  for (const name of ['undo', 'redo']) expect((await button(page, name).textContent())!.trim()).toBe('');
  await expect(sheet).toBeHidden(); await page.keyboard.down('ControlOrMeta'); await expect(sheet).toBeVisible();
  await page.keyboard.press('z'); await expect.poll(() => alpha(canvas, 80, 100)).toBe(0);
  await page.keyboard.press('y'); expect(await alpha(canvas, 80, 100)).toBe(0);
  await page.keyboard.press('Shift+z'); await expect.poll(() => alpha(canvas, 80, 100)).toBe(255);
  await page.keyboard.up('ControlOrMeta'); await expect(sheet).toBeHidden();
  await button(page, 'undo').click(); await expect.poll(() => alpha(canvas, 80, 100)).toBe(0);
  await button(page, 'redo').click(); await expect.poll(() => alpha(canvas, 80, 100)).toBe(255);
});

/** The color shown on the drawing canvas at a document point. */
const shown = (canvas: Locator, x: number, y: number) => canvas.evaluate((node, [x, y]) => {
  const hooked = node as unknown as { visualView: { toScreen(x: number, y: number): [number, number] } }, screen = node.querySelector('canvas')!;
  const [sx, sy] = hooked.visualView.toScreen(x + 0.5, y + 0.5), scale = screen.width / screen.clientWidth;
  return Array.from(screen.getContext('2d')!.getImageData(Math.floor(sx * scale), Math.floor(sy * scale), 1, 1).data);
}, [x, y]);
const isInk = (rgba: number[]) => rgba[0] < 90 && rgba[1] < 90 && rgba[3] === 255;

test('the canvas shows each stroke and undo where it happened, zoomed out and zoomed in', async ({ page }) => {
  await createVisual(page, 'screen');
  const canvas = await openMain(page, 'screen');
  await drag(page, canvas, [[40, 60], [160, 60]]);
  await expect.poll(async () => isInk(await shown(canvas, 100, 60))).toBe(true);
  expect(isInk(await shown(canvas, 100, 120))).toBe(false);
  await drag(page, canvas, [[40, 120], [160, 120]]);
  await expect.poll(async () => isInk(await shown(canvas, 100, 120))).toBe(true);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => isInk(await shown(canvas, 100, 120))).toBe(false);
  expect(isInk(await shown(canvas, 100, 60))).toBe(true);
  // Zoomed in past the document's own resolution, layers are drawn directly.
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.wheel(0, -100);
  await expect.poll(() => canvas.evaluate((node) => (node as unknown as { visualView: { zoom: number } }).visualView.zoom)).toBeGreaterThan(1.5);
  const point = await canvas.evaluate((node) => {
    const view = (node as unknown as { visualView: { toDocument(x: number, y: number): [number, number] } }).visualView;
    return view.toDocument(node.clientWidth / 2, node.clientHeight / 2).map(Math.round);
  });
  await drag(page, canvas, [[point[0] - 10, point[1] + 5], [point[0] + 10, point[1] + 5]]);
  await expect.poll(async () => isInk(await shown(canvas, point[0], point[1] + 5))).toBe(true);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => isInk(await shown(canvas, point[0], point[1] + 5))).toBe(false);
  // Fitting again shows the first stroke, which was drawn before zooming in.
  await button(page, 'editor').click(); await button(page, 'fit canvas').click(); await page.keyboard.press('Escape');
  await expect.poll(async () => isInk(await shown(canvas, 100, 60))).toBe(true);
});

test('to raster turns the chosen vector layer into a raster layer of the same strokes, as one undo step', async ({ page }) => {
  await createVisual(page, 'convert');
  const canvas = await openMain(page, 'convert');
  await button(page, 'layer').click();
  await layerTool(page, '+ vector layer').click();
  // Raster layers have nothing to convert.
  await expect(layerTool(page, 'to raster')).toBeVisible();
  await page.keyboard.press('Escape');
  await drag(page, canvas, [[50, 80], [150, 80]]);
  const kinds = () => canvas.evaluate((node) => (node as Hooked).visualEditor.layers.map((layer) => layer.entry.kind));
  expect(await kinds()).toEqual(['raster', 'vector']);
  await button(page, 'layer').click();
  await layerTool(page, 'to raster').click();
  await expect.poll(kinds).toEqual(['raster', 'raster']);
  await expect(layerTool(page, 'to raster')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect.poll(() => alpha(canvas, 100, 80)).toBe(255);
  await expect.poll(async () => isInk(await shown(canvas, 100, 80))).toBe(true);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(kinds).toEqual(['raster', 'vector']);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(kinds).toEqual(['raster', 'raster']);
  // Saved as a PNG layer file, next to the first layer's.
  await button(page, 'exit').click();
  await button(page, '..').click();
  await expect(button(page, 'convert.ink-2-2.png').or(button(page, 'convert.ink-2.png'))).toBeVisible();
});
