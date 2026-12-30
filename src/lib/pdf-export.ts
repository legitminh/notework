import {
  PDFDocument, PDFName, PDFNumber, rgb, pushGraphicsState, popGraphicsState, rectangle, clip, endPath,
  beginText, endText, setFontAndSize, setTextRenderingMode, TextRenderingMode, setTextMatrix, showText,
  type PDFImage, type PDFPage
} from 'pdf-lib';
import { defaultExportOptions, type ExportOptions } from './export-preferences';
import { expandEmbeds } from './expand-embeds';
import { INK, fillRule, outlinePath } from 'visual.editor';
import { DRAWING_WIDTH, DRAWING_PAGE_HEIGHT, drawingBottom, type Drawing } from './drawing';
import { captureDisplay, mountDisplay, type Capture, type DisplaySource, type RasterImage } from './display-export';

import type { ExportStyle } from './export-style';

export type RasterDrawing = RasterImage;
export type PdfSource = {
  name: string;
  style: ExportStyle;
} & ({ kind: 'text'; display: DisplaySource } |
  { kind: 'drawing'; strokes: Drawing } | { kind: 'image'; image: RasterDrawing; /** A layered OpenRaster file, when the source has layers. */ ora?: () => Promise<Blob>; /** A zip of the document's page folder (main file and layer files). */ zip?: () => Promise<Blob> });

export type ExportFormat = 'pdf' | 'png' | 'jpeg' | 'ora' | 'zip' | 'txt' | 'svelte';

const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A drawing's strokes as vector paths at `width`; Notework's ink follows the theme. */
function strokePaths(strokes: Drawing, width: number, style: ExportStyle, top = 0) {
  return strokes.filter((item) => item.points.length).map((item) => ({ d: outlinePath(item), x: 0, y: top, scale: width / DRAWING_WIDTH,
    color: item.color === INK ? style.foreground : item.color, opacity: item.opacity, rule: fillRule(item) }));
}

/**
 * The page's content. Text documents export their read-only display, exactly as the reader
 * sees it, rendered whole; drawings and images export as themselves.
 */
async function layout(source: PdfSource, signal: AbortSignal): Promise<Capture> {
  const { style } = source, width = style.width;
  if (source.kind === 'image') {
    const height = source.image.height / source.image.width * width;
    return { width, height, runs: [], paths: [], boxes: [], breaks: { embeds: [], headings: [] }, images: [{ x: 0, y: 0, width, height, image: source.image }] };
  }
  if (source.kind === 'drawing') {
    return { width, height: (drawingBottom(source.strokes) || DRAWING_PAGE_HEIGHT) * width / DRAWING_WIDTH,
      runs: [], images: [], boxes: [], breaks: { embeds: [], headings: [] }, paths: strokePaths(source.strokes, width, style) };
  }
  await document.fonts.ready;
  const { host, cleanup } = await mountDisplay(source.display, width, signal);
  try { return await captureDisplay(host, style.background, signal); }
  finally { cleanup(); }
}

const alphaOf = (color: string) => { const match = /rgba?\([^)]*,\s*([\d.]+)\)$/.exec(color); return match ? Number(match[1]) : 1; };

/** Printed page sizes in PDF points, portrait. */
const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792] } as const;

/** One printed page: the slice [start, end) of the content, in content pixels. */
interface Slice { start: number; end: number }

/**
 * Split content of `height` into slices of at most `room`. A page ends at a requested break, or
 * else in a gap between lines and images rather than through one; something taller than a whole
 * page is cut at the page edge.
 */
function paginate(content: Capture, room: number, forced: number[]): Slice[] {
  const blocks = [...content.runs.map((run) => [run.top, run.top + run.height]), ...content.images.map((image) => [image.y, image.y + image.height])]
    .sort((a, b) => a[0] - b[0]);
  const breaks = [...new Set(forced.map((y) => Math.round(y)))].filter((y) => y > 1 && y < content.height).sort((a, b) => a - b);
  const slices: Slice[] = [];
  let start = 0;
  while (start < content.height - 1) {
    let end = Math.min(content.height, start + room);
    const requested = breaks.find((y) => y > start + 1 && y <= end);
    if (requested !== undefined) end = requested;
    else if (end < content.height) {
      // Move the edge up out of anything it would cut, but not past half a page.
      for (let moved = true; moved;) {
        moved = false;
        for (const [top, bottom] of blocks) {
          if (top >= end) break;
          if (top < end && bottom > end && top > start + room / 2) { end = top; moved = true; }
        }
      }
    }
    slices.push({ start, end });
    start = end;
  }
  return slices.length ? slices : [{ start: 0, end: content.height }];
}

export async function createPdf(source: PdfSource, signal: AbortSignal, options: ExportOptions = defaultExportOptions()): Promise<File> {
  const content = await layout(source, signal);
  signal.throwIfAborted();
  const pdf = await PDFDocument.create();
  pdf.setTitle(source.name); pdf.setCreator('Notework'); pdf.setProducer('Notework');
  const { margins, minBox } = source.style;
  const left = margins.left * minBox, top = margins.top * minBox, right = margins.right * minBox, bottom = margins.bottom * minBox;
  const width = content.width + left + right;
  const printed = options.pages !== 'single' ? PAGE_SIZES[options.pages] : undefined;
  let scale: number, userUnit = 1, slices: Slice[];
  if (printed) {
    // The display keeps its width and wrapping, scaled to fit the paper.
    scale = printed[0] / width;
    const forced = [...(options.breakEmbeds ? content.breaks.embeds : []), ...(options.breakHeadings ? content.breaks.headings : [])];
    slices = paginate(content, Math.max(1, printed[1] / scale - top - bottom), forced);
  } else {
    // PDF's UserUnit keeps very tall notes on one page without truncation or distortion.
    const height = content.height + top + bottom;
    userUnit = Math.max(1, Math.ceil(Math.max(width, height) * .75 / 14400));
    if (userUnit > 75000) throw new Error('this document exceeds the single-page PDF size limit.');
    scale = .75 / userUnit;
    slices = [{ start: 0, end: content.height }];
  }
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = colorCanvas.height = 1;
  const colors = colorCanvas.getContext('2d', { willReadFrequently: true })!;
  const cache = new Map<string, ReturnType<typeof rgb>>();
  function color(value: string) {
    let result = cache.get(value);
    if (!result) {
      colors.clearRect(0, 0, 1, 1); colors.fillStyle = value; colors.fillRect(0, 0, 1, 1);
      const [r, g, b] = colors.getImageData(0, 0, 1, 1).data;
      cache.set(value, result = rgb(r / 255, g / 255, b / 255));
    }
    return result;
  }
  const text = await textLayer(pdf);
  const embedded = new Map<Blob, PDFImage>();
  const image = async (blob: Blob) => {
    let result = embedded.get(blob);
    if (!result) embedded.set(blob, result = await pdf.embedPng(await blob.arrayBuffer()));
    return result;
  };
  const runs = [...content.runs].sort((a, b) => a.top - b.top);

  for (const slice of slices) {
    signal.throwIfAborted();
    const sliceHeight = slice.end - slice.start;
    const page = pdf.addPage(printed ? [printed[0], printed[1]] : [width * scale, (sliceHeight + top + bottom) * scale]);
    if (userUnit > 1) page.node.set(PDFName.of('UserUnit'), PDFNumber.of(userUnit));
    const pageTop = (y: number, height = 0) => page.getHeight() - (top + y - slice.start + height) * scale;
    const within = (y: number, height: number) => y + height > slice.start && y < slice.end;
    page.drawRectangle({ x: 0, y: 0, width: page.getWidth(), height: page.getHeight(), color: color(source.style.background) });
    // Keep what crosses the page edge to this page's content area; the next page shows the rest.
    page.pushOperators(pushGraphicsState(), rectangle(left * scale, pageTop(slice.start, sliceHeight), content.width * scale, sliceHeight * scale), clip(), endPath());
    for (const box of content.boxes) {
      if (!within(box.y, box.height)) continue;
      page.drawRectangle({ x: (left + box.x) * scale, y: pageTop(box.y, box.height), width: box.width * scale, height: box.height * scale,
        color: color(box.color), opacity: alphaOf(box.color) });
    }
    for (const placed of content.images) {
      if (!within(placed.y, placed.height)) continue;
      signal.throwIfAborted();
      page.drawImage(await image(placed.image.blob), { x: (left + placed.x) * scale, y: pageTop(placed.y, placed.height), width: placed.width * scale, height: placed.height * scale });
    }
    // Drawing strokes stay vector outlines; pdf-lib flips SVG's downward y.
    for (const path of content.paths) {
      if (!path.d || path.y > slice.end) continue;
      page.drawSvgPath(path.d, { x: (left + path.x) * scale, y: pageTop(path.y), scale: path.scale * scale,
        color: color(path.color), opacity: path.opacity, borderWidth: 0 });
    }
    // Small transparent tiles retain each run's font, system fonts and Unicode without iOS
    // canvas-size limits.
    const pageRuns = runs.filter((run) => within(run.top, run.height));
    for (let y = slice.start; y < slice.end; y += 512) {
      const h = Math.min(512, slice.end - y);
      const rows = pageRuns.filter((item) => item.top + item.height > y && item.top < y + h);
      if (!rows.length) continue;
      for (let x = 0; x < content.width; x += 1024) {
        const visible = rows.filter((item) => item.x + item.width > x && item.x < x + 1024);
        if (!visible.length) continue;
        const w = Math.min(1024, content.width - x);
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(w * 2); canvas.height = Math.ceil(h * 2);
        const context = canvas.getContext('2d');
        if (!context) throw new Error('the browser could not create the PDF drawing surface.');
        context.scale(2, 2); context.textBaseline = 'alphabetic';
        for (const item of visible) {
          context.font = item.font;
          context.fillStyle = item.color;
          context.fillText(item.text, item.x - x, item.baseline - y);
        }
        const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) =>
          blob ? resolve(blob) : reject(new Error('the PDF text could not be rendered.')), 'image/png'));
        const tile = await pdf.embedPng(await blob.arrayBuffer());
        page.drawImage(tile, { x: (left + x) * scale, y: pageTop(y, h), width: w * scale, height: h * scale });
        canvas.width = canvas.height = 0;
      }
      await yieldTask();
    }
    page.pushOperators(popGraphicsState());
    // Invisible text over the tiles makes the page searchable and its text selectable.
    for (const run of pageRuns) {
      if (run.baseline < slice.start || run.baseline > slice.end) continue;
      text.draw(page, run.text, (left + run.x) * scale, pageTop(run.baseline), run.width * scale, run.height * scale * .8);
    }
  }
  signal.throwIfAborted();
  const data = await pdf.save();
  const name = source.name.replace(/\.[^.]+$/, '') || source.name;
  return new File([new Uint8Array(data)], `${name}.pdf`, { type: 'application/pdf' });
}

/** An invisible, Unicode text layer in DejaVu Sans, sized and stretched to each run's place. */
async function textLayer(pdf: PDFDocument) {
  const [{ default: fontkit }, { default: url }] = await Promise.all([import('@pdf-lib/fontkit'), import('dejavu-fonts-ttf/ttf/DejaVuSans.ttf?url')]);
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(await (await fetch(url)).arrayBuffer(), { subset: true });
  const supported = new Set(font.getCharacterSet());
  return {
    draw(page: PDFPage, value: string, x: number, baseline: number, width: number, size: number) {
      const text = [...value].map((char) => supported.has(char.codePointAt(0)!) ? char : ' ').join('');
      if (!text.trim() || size <= 0) return;
      const natural = font.widthOfTextAtSize(text, size);
      if (!natural) return;
      const key = page.node.newFontDictionary(font.name, font.ref);
      page.pushOperators(beginText(), setFontAndSize(key, size), setTextRenderingMode(TextRenderingMode.Invisible),
        setTextMatrix(width / natural, 0, 0, 1, x, baseline), showText(font.encodeText(text)), endText());
    }
  };
}

const RASTER_MAX_SIDE = 8192;
const RASTER_MAX_PIXELS = 16_000_000;

/** Render the same custom-sized page as the PDF into one uniformly scaled bitmap. */
export async function createRaster(source: PdfSource, format: 'png' | 'jpeg', signal: AbortSignal): Promise<File> {
  const content = await layout(source, signal);
  signal.throwIfAborted();
  const { margins, minBox } = source.style;
  const left = margins.left * minBox, top = margins.top * minBox;
  const pageWidth = content.width + left + margins.right * minBox;
  const pageHeight = content.height + top + margins.bottom * minBox;
  const scale = Math.min(1, RASTER_MAX_SIDE / pageWidth, RASTER_MAX_SIDE / pageHeight,
    Math.sqrt(RASTER_MAX_PIXELS / (pageWidth * pageHeight)));
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('this document exceeds the single-image export size limit.');
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(pageWidth * scale));
  canvas.height = Math.max(1, Math.floor(pageHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('the browser could not create the image drawing surface.');
  context.fillStyle = source.style.background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.scale(scale, scale);
  context.translate(left, top);
  for (const box of content.boxes) { context.fillStyle = box.color; context.fillRect(box.x, box.y, box.width, box.height); }
  for (const placed of content.images) {
    signal.throwIfAborted();
    const bitmap = await createImageBitmap(placed.image.blob);
    try { context.drawImage(bitmap, placed.x, placed.y, placed.width, placed.height); }
    finally { bitmap.close(); }
  }
  for (const path of content.paths) {
    if (!path.d) continue;
    context.save();
    context.fillStyle = path.color; context.globalAlpha = path.opacity;
    context.translate(path.x, path.y); context.scale(path.scale, path.scale);
    context.fill(new Path2D(path.d), path.rule ?? 'nonzero');
    context.restore();
  }
  context.textBaseline = 'alphabetic';
  for (const item of content.runs) {
    signal.throwIfAborted();
    context.font = item.font;
    context.fillStyle = item.color;
    context.fillText(item.text, item.x, item.baseline);
  }
  context.globalAlpha = 1;
  signal.throwIfAborted();
  const type = format === 'png' ? 'image/png' : 'image/jpeg';
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((result) =>
    result && result.type === type ? resolve(result) : reject(new Error(`the browser could not encode a ${format.toUpperCase()} image.`)),
  type, format === 'jpeg' ? .95 : undefined));
  canvas.width = canvas.height = 0;
  signal.throwIfAborted();
  const name = source.name.replace(/\.[^.]+$/, '') || source.name;
  return new File([blob], `${name}.${format}`, { type });
}

async function createOra(source: PdfSource, signal: AbortSignal): Promise<File> {
  if (source.kind !== 'image' || !source.ora) throw new Error('this export has no layers to save as ORA.');
  const blob = await source.ora();
  signal.throwIfAborted();
  const name = source.name.replace(/\.[^.]+$/, '') || source.name;
  return new File([blob], `${name}.ora`, { type: 'image/openraster' });
}

async function createZip(source: PdfSource, signal: AbortSignal): Promise<File> {
  if (source.kind !== 'image' || !source.zip) throw new Error('only visual documents export as a zipped folder.');
  const blob = await source.zip();
  signal.throwIfAborted();
  const name = source.name.replace(/\.[^.]+$/, '') || source.name;
  return new File([blob], `${name}.zip`, { type: 'application/zip' });
}

/** The document's text, with embedded pages' text in place of their \page lines when asked. */
async function createText(source: PdfSource, signal: AbortSignal, options: ExportOptions): Promise<File> {
  if (source.kind !== 'text') throw new Error('only text documents export as plain text.');
  const { workspace, node, text, catalog } = source.display;
  const result = options.expandEmbeds ? await expandEmbeds(workspace, node, text, await catalog(), signal) : text;
  const name = source.name.replace(/\.[^.]+$/, '') || source.name;
  return new File([result], `${name}.txt`, { type: 'text/plain;charset=utf-8' });
}

/** A zip of the document as Keyflow Svelte components, with embedded pages and images. */
async function createSvelte(source: PdfSource, signal: AbortSignal): Promise<File> {
  if (source.kind !== 'text') throw new Error('only text documents export as Svelte.');
  const [{ exportSvelte }, { zipSync, strToU8 }] = await Promise.all([import('./svelte-export'), import('fflate')]);
  const { workspace, node, text, catalog } = source.display;
  const result = await exportSvelte(workspace, node, await catalog(), { text, signal });
  const entries = Object.fromEntries(result.files.map((file) => [`${result.name}/${file.path}`, typeof file.content === 'string' ? strToU8(file.content) : file.content]));
  return new File([zipSync(entries)], `${result.name}.zip`, { type: 'application/zip' });
}

export function createExport(source: PdfSource, format: ExportFormat, signal: AbortSignal, options: ExportOptions = defaultExportOptions()) {
  return format === 'pdf' ? createPdf(source, signal, options) : format === 'txt' ? createText(source, signal, options)
    : format === 'svelte' ? createSvelte(source, signal)
    : format === 'ora' ? createOra(source, signal) : format === 'zip' ? createZip(source, signal) : createRaster(source, format, signal);
}
