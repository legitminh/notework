import { test, expect, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';

/** A PDF page's content operators, as text. */
function operators(pdf: PDFDocument, index: number) {
  const content = pdf.getPage(index).node.Contents();
  const streams = content instanceof PDFArray ? content.asArray().map((ref) => pdf.context.lookup(ref)) : [content];
  return streams.filter((stream): stream is PDFRawStream => stream instanceof PDFRawStream)
    .map((stream) => Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1')).join('\n');
}

// A "book": one main page that embeds many chapter pages, each with image pages, like
// a course package. Long pages of embedded pages must scroll without remounting
// chapters, and export must print what the reader sees.
test.describe.configure({ timeout: 120_000 });
const action = (page: Page, name: string) => page.locator(`[data-action=${JSON.stringify(name)}] button, [data-action=${JSON.stringify('child: ' + name)}] button`);

const CHAPTERS = 30;
const IMAGES = 5;

async function chooseFormat(dialog: ReturnType<Page['locator']>, format: string) {
  await dialog.locator('[data-choice="export format"] .subkeyframe-trigger').click();
  await dialog.page().locator(`[data-choice-option="${format}"]`).click();
}

async function makeBook(page: Page, chapters = CHAPTERS, images = IMAGES) {
  await page.goto('/');
  await expect(action(page, 'app settings')).toBeEnabled({ timeout: 30_000 });
  await action(page, 'create new file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('book');
  await action(page, 'create folder').click();
  await expect(page.getByRole('heading', { name: 'book/' })).toBeVisible();
  await page.evaluate(async ({ chapters, images }) => {
    const documents = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('notework')).getDirectoryHandle('documents');
    let book: FileSystemDirectoryHandle | undefined;
    for await (const bucket of documents.values()) {
      if (bucket.kind !== 'directory') continue;
      try { book = await (bucket as FileSystemDirectoryHandle).getDirectoryHandle('book'); break; } catch { /* Isolated test buckets only. */ }
    }
    const write = async (name: string, content: string | Blob) => {
      const writer = await (await book!.getFileHandle(name, { create: true })).createWritable();
      await writer.write(content); await writer.close();
    };
    const canvas = new OffscreenCanvas(640, 400), context = canvas.getContext('2d')!;
    let main = '\\pretty\nthe book\n  every chapter is shown below.\n\n';
    for (let chapter = 1; chapter <= chapters; chapter++) {
      const name = `chapter.${String(chapter).padStart(2, '0')}`;
      let text = `\\pretty\nchapter ${chapter}\n`;
      for (let section = 0; section < 30; section++) {
        text += `  section ${section}\n    a paragraph of chapter ${chapter} with enough words to wrap across the page like ordinary notes do.\n`;
        if (section % 6 === 0 && section / 6 < images) {
          const image = `${name}.figure${section / 6}.png`;
          context.fillStyle = `hsl(${chapter * 12} 60% 50%)`; context.fillRect(0, 0, 640, 400);
          for (let dot = 0; dot < 400; dot++) { context.fillStyle = `hsl(${dot} 70% 50%)`; context.fillRect((dot * 37) % 640, (dot * 53) % 400, 9, 9); }
          await write(image, await canvas.convertToBlob({ type: 'image/png' }));
          text += `\\pngpage[${image}]\n`;
        }
      }
      await write(name, text);
      main += `\\page[${name}]\n`;
    }
    await write('book.main', main + 'the end\n');
  }, { chapters, images });
  await expect(action(page, 'book.main')).toBeVisible({ timeout: 30_000 });
}

/** Mounted chapter embeds, counted as they are created. */
async function countMounts(page: Page) {
  await page.evaluate(() => {
    // Distinct embed elements: a kept embed reattached on scroll is the same element.
    const state = window as unknown as { embedMounts: number };
    const seen = new WeakSet<Element>();
    const add = (element: Element) => { if (!seen.has(element)) { seen.add(element); state.embedMounts++; } };
    state.embedMounts = 0;
    document.querySelectorAll('.page-embed').forEach(add);
    new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node instanceof HTMLElement) { if (node.matches('.page-embed')) add(node); node.querySelectorAll('.page-embed').forEach(add); }
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
}

test('a long page of embedded chapters scrolls without remounting them', async ({ page }) => {
  await makeBook(page);
  await action(page, 'book.main').click();
  await page.locator('[data-action="open"] button').first().click();
  const editor = page.getByRole('textbox', { name: 'edit book.main', exact: true });
  await expect(editor).toBeVisible();
  await expect(page.locator('.page-embed').first()).toBeVisible();
  await countMounts(page);
  const metrics = await page.evaluate(async () => {
    // The element that actually scrolls the open editor.
    const viewport = [...document.querySelectorAll<HTMLElement>('*')].filter((element) => element.scrollHeight > element.clientHeight + 100 &&
      /auto|scroll/.test(getComputedStyle(element).overflowY)).sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
    const scroller = viewport.className;
    const longTasks: number[] = [];
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) longTasks.push(entry.duration); }).observe({ type: 'longtask' });
    const frames: number[] = [];
    let last = performance.now();
    const start = last;
    // Scroll down and back up in wheel-sized steps, one per frame.
    for (const direction of [1, -1]) {
      for (let step = 0; step < 3000; step++) {
        // Big steps keep the run short; each still lands in a new region of the book.
        const before = viewport.scrollTop;
        viewport.scrollBy({ top: direction * 400, behavior: 'instant' });
        await new Promise(requestAnimationFrame);
        const now = performance.now(); frames.push(now - last); last = now;
        if (viewport.scrollTop === before) break;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    frames.sort((a, b) => a - b);
    return { total: performance.now() - start, p95: frames[Math.floor(frames.length * .95)], worst: frames.at(-1)!,
      longTasks: longTasks.length, longTaskTime: longTasks.reduce((sum, value) => sum + value, 0), height: viewport.scrollHeight, scroller };
  });
  const mounts = await page.evaluate(() => (window as unknown as { embedMounts: number }).embedMounts);
  // Every chapter is mounted once, however often it scrolls in and out of view.
  expect(mounts).toBe(CHAPTERS);
  expect(metrics.p95).toBeLessThan(50);
});

test('exporting the book prints the display, on printed pages split at chapters, and as plain text', async ({ page }) => {
  await makeBook(page, 3, 2);
  await action(page, 'book.main').click();
  await page.locator('[data-action="open"] button').first().click();
  await expect(page.getByRole('textbox', { name: 'edit book.main', exact: true })).toBeVisible();
  const tools = page.getByRole('group', { name: 'editor toolbar' });
  await tools.getByRole('button', { name: 'export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'export', exact: true });
  const download = async (label: string) => {
    const button = dialog.getByRole('button', { name: `download ${label}`, exact: true });
    await expect(button).toBeEnabled({ timeout: 60_000 });
    const downloaded = page.waitForEvent('download');
    await button.click();
    return readFile((await (await downloaded).path())!);
  };

  // One long page, with an invisible, selectable text layer over the drawn text.
  let pdf = await PDFDocument.load(await download('PDF'));
  expect(pdf.getPageCount()).toBe(1);
  expect(operators(pdf, 0)).toMatch(/\b3 Tr\b/);

  // A4 pages; with chapters on new pages, each chapter starts a page.
  await tools.getByRole('button', { name: 'export', exact: true }).click();
  await chooseFormat(dialog, 'pdf');
  await dialog.locator('[data-choice="pages"] .subkeyframe-trigger').click();
  await page.locator('[data-choice-option="a4"]').click();
  await expect(dialog.getByRole('button', { name: 'new page for each embedded page: off' })).toBeVisible();
  const flowing = await PDFDocument.load(await download('PDF'));
  await tools.getByRole('button', { name: 'export', exact: true }).click();
  await dialog.getByRole('button', { name: 'new page for each embedded page: off' }).click();
  const split = await download('PDF');
  await writeFile(test.info().outputPath('book-a4.pdf'), split);
  pdf = await PDFDocument.load(split);
  for (const each of pdf.getPages()) { expect(each.getWidth()).toBeCloseTo(595.28, 1); expect(each.getHeight()).toBeCloseTo(841.89, 1); }
  expect(pdf.getPageCount()).toBeGreaterThan(3);
  expect(pdf.getPageCount()).toBeGreaterThanOrEqual(flowing.getPageCount());
  // The options are remembered for the next export.
  await tools.getByRole('button', { name: 'export', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'new page for each embedded page: on' })).toBeVisible();

  // Plain text, with each chapter's text in place of its \page line, or as written.
  await chooseFormat(dialog, 'txt');
  let text = (await download('TXT')).toString();
  expect(text).toContain('chapter 3\n');
  expect(text).toContain('    a paragraph of chapter 2');
  expect(text).not.toContain('\\page[');
  await tools.getByRole('button', { name: 'export', exact: true }).click();
  await chooseFormat(dialog, 'txt');
  await dialog.getByRole('button', { name: 'include embedded pages: on' }).click();
  text = (await download('TXT')).toString();
  expect(text).toContain('\\page[chapter.02]');
  expect(text).not.toContain('chapter 2\n');
});
