// Export what the reader sees: a document's read-only display (pretty formatting,
// markdown, symbols, links, drawing and image pages, and embedded pages, recursively)
// is rendered whole off screen, then read back as positioned text, images, vector
// paths and background boxes for the PDF and image writers.
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { svgPages } from './svg-pages';
import { displayExtensions } from './display-extensions';
import { DRAWING_WIDTH, type Drawing } from './drawing';
import { onlineImageBlob } from './online-resources';
import type { StateNode, Workspace } from './workspace';

export interface RasterImage { blob: Blob; width: number; height: number }

export interface DisplaySource {
  workspace: Workspace;
  node: StateNode;
  text: string;
  wrapLines: boolean;
  prettyFontSize: boolean;
  prettyMargin: boolean;
  context: Map<unknown, unknown>;
  catalog: () => Promise<StateNode[]>;
  /** A drawing or image page of the document itself, including unsaved strokes. */
  drawing: (name: string) => Promise<Drawing | RasterImage>;
}

export interface TextRun { text: string; x: number; top: number; baseline: number; width: number; height: number; color: string; font: string }
export interface PlacedImage { x: number; y: number; width: number; height: number; image: RasterImage }
export interface PlacedPath { d: string; x: number; y: number; scale: number; color: string; opacity: number; rule?: CanvasFillRule }
export interface Box { x: number; y: number; width: number; height: number; color: string }
/** Where a new printed page may start: before an embedded page, or a top-level heading. */
export interface Breaks { embeds: number[]; headings: number[] }
export interface Capture { width: number; height: number; runs: TextRun[]; images: PlacedImage[]; paths: PlacedPath[]; boxes: Box[]; breaks: Breaks }

const SETTLE_TIMEOUT = 60_000;
const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * Render every line of every editor inside `host`. CodeMirror draws only lines near the
 * viewport; while printing it draws them all, so export uses the same switch.
 */
function renderAll(host: HTMLElement) {
  let count = 0;
  for (const element of host.querySelectorAll<HTMLElement>('.cm-editor')) {
    const view = EditorView.findFromDOM(element);
    if (!view) continue;
    count++;
    const state = (view as unknown as { viewState: { printing: boolean } }).viewState;
    if (!state.printing) { state.printing = true; view.requestMeasure(); }
  }
  return count;
}

// An image that failed keeps its "image unavailable" notice; it is done, not loading.
const pending = (host: HTMLElement) =>
  host.querySelector('.page-embed > [role="status"].muted, .image-loading-surface, .image-loading:not([aria-label="image unavailable"])') !== null ||
  [...host.querySelectorAll('img')].some((image) => !image.complete);

/** Wait until embedded pages and images inside them have loaded and nothing new appears. */
async function settle(host: HTMLElement, signal: AbortSignal) {
  const started = performance.now();
  let stable = 0, editors = -1, height = -1;
  while (stable < 3) {
    signal.throwIfAborted();
    if (performance.now() - started > SETTLE_TIMEOUT) throw new Error('the document took too long to lay out for export.');
    await frame(); await yieldTask();
    const count = renderAll(host);
    const now = host.scrollHeight;
    if (count === editors && now === height && !pending(host)) stable++;
    else { stable = 0; editors = count; height = now; }
  }
}

function previewOf(resource: Drawing | RasterImage) {
  return 'blob' in resource ? { strokes: [] as Drawing, image: { src: URL.createObjectURL(resource.blob), height: resource.height / resource.width * DRAWING_WIDTH } }
    : { strokes: resource };
}

/** Mount the document's display at the export width, off screen. */
export async function mountDisplay(source: DisplaySource, width: number, signal: AbortSignal) {
  const host = document.createElement('div');
  host.className = 'display-export';
  Object.assign(host.style, { position: 'fixed', left: '-100000px', top: '0', width: `${width}px`, pointerEvents: 'none', contain: 'layout style' });
  host.setAttribute('aria-hidden', 'true');
  document.body.append(host);
  const pages = svgPages(() => {}, () => false, true);
  const urls: string[] = [];
  const view = new EditorView({ parent: host, state: EditorState.create({ doc: source.text, extensions: displayExtensions({
    workspace: source.workspace, node: source.node, wrapLines: source.wrapLines, prettyFontSize: source.prettyFontSize, prettyMargin: source.prettyMargin,
    showLineNumbers: false, ancestors: [source.node.id], context: source.context, catalog: source.catalog, pages: pages.field, label: `export of ${source.node.name}`
  }) }) });
  const cleanup = () => { view.destroy(); host.remove(); for (const url of urls) URL.revokeObjectURL(url); };
  try {
    const { names, pages: imagePages } = view.state.field(pages.field);
    for (const name of names) {
      signal.throwIfAborted();
      let resource: Drawing | RasterImage;
      // An unavailable \visual keeps its source text, as it does on screen; a missing image page stops the export.
      try { resource = await source.drawing(name); }
      catch (error) { if (imagePages.some((page) => page.name === name)) throw error; continue; }
      const preview = previewOf(resource);
      if (preview.image) urls.push(preview.image.src);
      view.dispatch({ effects: pages.setPreview.of({ name, ...preview }) });
    }
    await settle(host, signal);
    return { host, cleanup };
  } catch (error) { cleanup(); throw error; }
}

const transparent = (color: string) => !color || color === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(color);
// Interface chrome that previews draw over the content but never show as part of it.
const chrome = '.preview-open, .preview-open-hint, .visually-hidden, .cm-gutters, .image-loading, .image-loading-surface, .cm-cursorLayer, .cm-selectionLayer';

/** A displayed image as a PNG at print resolution, or undefined when it cannot be read. */
async function rasterOf(element: HTMLImageElement | SVGImageElement, href: string, width: number, height: number): Promise<RasterImage | undefined> {
  let image: CanvasImageSource & { naturalWidth?: number; width: number; height: number };
  let natural: { width: number; height: number };
  if (/^https?:/i.test(href) && !href.startsWith(location.origin)) {
    // Online images taint a canvas; download them instead, when their site allows it.
    try { const bitmap = await createImageBitmap((await onlineImageBlob(new URL(href))).blob); image = bitmap; natural = bitmap; }
    catch { return undefined; }
  } else {
    const loaded = element instanceof HTMLImageElement ? element : new Image();
    if (!(element instanceof HTMLImageElement)) { loaded.src = href; await loaded.decode().catch(() => {}); }
    if (!loaded.naturalWidth) return undefined;
    image = loaded; natural = { width: loaded.naturalWidth, height: loaded.naturalHeight };
  }
  // Keep at least the displayed resolution, at twice its size for print.
  const scale = Math.min(1, 4096 / Math.max(natural.width, natural.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(Math.min(4096, Math.max(width * 2, natural.width * scale))));
  canvas.height = Math.max(1, Math.round(canvas.width * height / width));
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  if (image instanceof ImageBitmap) image.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  canvas.width = canvas.height = 0;
  return blob ? { blob, width, height } : undefined;
}

/** Read the rendered display back as positioned runs, images, paths and boxes. */
export async function captureDisplay(host: HTMLElement, background: string, signal: AbortSignal): Promise<Capture> {
  const origin = host.getBoundingClientRect();
  const width = host.scrollWidth, height = host.scrollHeight;
  const runs: TextRun[] = [], images: PlacedImage[] = [], paths: PlacedPath[] = [], boxes: Box[] = [];
  const at = (rect: DOMRect) => ({ x: rect.left - origin.left, y: rect.top - origin.top });
  const pageBackground = (() => { const probe = document.createElement('span'); probe.style.color = background; host.append(probe); const value = getComputedStyle(probe).color; probe.remove(); return value; })();
  const ascents = new Map<string, number>();
  const measure = document.createElement('canvas').getContext('2d')!;
  const ascent = (font: string, size: number) => {
    let value = ascents.get(font);
    if (value === undefined) { measure.font = font; value = measure.measureText('Hg').fontBoundingBoxAscent ?? size * .8; ascents.set(font, value); }
    return value;
  };

  let count = 0;
  for (const element of host.querySelectorAll<HTMLElement | SVGElement>('*')) {
    if (++count % 256 === 0) { signal.throwIfAborted(); await yieldTask(); }
    if (element.closest(chrome)) continue;
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    if (element instanceof HTMLElement && !transparent(style.backgroundColor) && style.backgroundColor !== pageBackground) {
      // Text that wraps has one box on each row.
      for (const rect of style.display === 'inline' ? element.getClientRects() : [element.getBoundingClientRect()]) {
        if (rect.width && rect.height) boxes.push({ ...at(rect), width: rect.width, height: rect.height, color: style.backgroundColor });
      }
    }
    if (element.classList.contains('cm-style-underline')) {
      const thickness = Math.max(1, parseFloat(style.fontSize) / 16);
      for (const rect of element.getClientRects()) if (rect.width) boxes.push({ x: at(rect).x, y: at(rect).y + rect.height - thickness * 2, width: rect.width, height: thickness, color: style.color });
    }
    if (element instanceof HTMLImageElement && element.complete) {
      const rect = element.getBoundingClientRect();
      const raster = rect.width && rect.height ? await rasterOf(element, element.currentSrc || element.src, rect.width, rect.height) : undefined;
      if (raster) images.push({ ...at(rect), width: rect.width, height: rect.height, image: raster });
    } else if (element instanceof SVGSVGElement && !element.closest('svg svg')) {
      const rect = element.getBoundingClientRect();
      const box = element.viewBox.baseVal;
      if (!rect.width || !box?.width) continue;
      const scale = rect.width / box.width;
      for (const child of element.querySelectorAll('image, path')) {
        if (child instanceof SVGImageElement) {
          const href = child.href.baseVal;
          const w = child.width.baseVal.value * scale, h = child.height.baseVal.value * scale;
          const raster = href ? await rasterOf(child, href, w, h) : undefined;
          if (raster) images.push({ x: at(rect).x + child.x.baseVal.value * scale, y: at(rect).y + child.y.baseVal.value * scale, width: w, height: h, image: raster });
        } else if (child instanceof SVGPathElement) {
          const fill = getComputedStyle(child);
          paths.push({ d: child.getAttribute('d') ?? '', ...at(rect), scale, color: fill.fill, opacity: Number(fill.fillOpacity || 1) });
        }
      }
    }
  }

  const range = document.createRange();
  // WebKit adds an empty rect at the previous line's end for a range that starts at a soft wrap;
  // only rects with width hold text.
  const rectsOf = () => { const all = Array.from(range.getClientRects()), inked = all.filter((rect) => rect.width > 0); return inked.length ? inked : all; };
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT, { acceptNode: (node) => {
    const parent = node.parentElement;
    if (!node.textContent?.trim() || !parent || parent.closest(chrome) || parent.closest('svg')) return NodeFilter.FILTER_REJECT;
    const style = getComputedStyle(parent);
    return style.visibility === 'hidden' || style.display === 'none' ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
  } });
  try {
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (++count % 256 === 0) { signal.throwIfAborted(); await yieldTask(); }
      const style = getComputedStyle(node.parentElement!);
      const size = parseFloat(style.fontSize);
      const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const color = style.color;
      const boundaries = Array.from(segmenter.segment(node.data), (part) => part.index);
      boundaries.push(node.length);
      let start = 0;
      while (start < boundaries.length - 1) {
        range.setStart(node, boundaries[start]);
        range.setEnd(node, boundaries[start + 1]);
        const top = rectsOf()[0]?.top ?? range.getBoundingClientRect().top;
        let low = start + 1, high = boundaries.length - 1;
        // Find each soft-wrapped row without measuring every character.
        while (low < high) {
          const middle = Math.ceil((low + high) / 2);
          range.setEnd(node, boundaries[middle]);
          const fits = rectsOf().every((rect) => Math.abs(rect.top - top) < 1);
          if (fits) low = middle; else high = middle - 1;
        }
        range.setEnd(node, boundaries[low]);
        const rects = rectsOf();
        const text = node.data.slice(boundaries[start], boundaries[low]);
        if (text.trim() && rects.length) {
          const left = Math.min(...rects.map((rect) => rect.left)), right = Math.max(...rects.map((rect) => rect.right));
          const bottom = Math.max(...rects.map((rect) => rect.bottom)), y = Math.min(...rects.map((rect) => rect.top)) - origin.top;
          if (right > left) runs.push({ text, x: left - origin.left, top: y, baseline: y + ascent(font, size), width: right - left, height: bottom - y - origin.top, color, font });
        }
        start = low;
      }
    }
  } finally { range.detach(); }
  // Embedded pages of the document itself (chapters of a book), and headings of the first order anywhere.
  const top = (element: Element) => element.getBoundingClientRect().top - origin.top;
  const embeds = [...host.querySelectorAll('.page-embed')].filter((element) => !element.parentElement?.closest('.page-embed')).map(top);
  const headings = [...host.querySelectorAll<HTMLElement>('.cm-pretty-heading')]
    .filter((element) => element.style.getPropertyValue('--pretty-order').trim() === '0').map(top);
  return { width, height: Math.max(1, height), runs, images, paths, boxes, breaks: { embeds, headings } };
}
