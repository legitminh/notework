import {
  PDFDocument, PDFName, PDFNumber, rgb
} from 'pdf-lib';
import { INK, outlinePath } from 'visual.editor';
import { DRAWING_WIDTH, DRAWING_PAGE_HEIGHT, drawingBottom, type Drawing } from './drawing';
import { captureDisplay, mountDisplay, type Capture, type DisplaySource, type RasterImage } from './display-export';

import type { ExportStyle } from './export-style';

export type RasterDrawing = RasterImage;
export type PdfSource = {
  name: string;
  style: ExportStyle;
} & ({ kind: 'text'; display: DisplaySource } |
  { kind: 'drawing'; strokes: Drawing } | { kind: 'image'; image: RasterDrawing; /** A layered OpenRaster file, when the source has layers. */ ora?: () => Promise<Blob>; /** A zip of the document's page folder (main file and layer files). */ zip?: () => Promise<Blob> });

export type ExportFormat = 'pdf' | 'png' | 'jpeg' | 'ora' | 'zip';

const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A drawing's strokes as vector paths at `width`; Notework's ink follows the theme. */
function strokePaths(strokes: Drawing, width: number, style: ExportStyle, top = 0) {
  return strokes.filter((item) => item.points.length).map((item) => ({ d: outlinePath(item), x: 0, y: top, scale: width / DRAWING_WIDTH,
    color: item.color === INK ? style.foreground : item.color, opacity: item.opacity }));
}

/**
 * The page's content. Text documents export their read-only display, exactly as the reader
 * sees it, rendered whole; drawings and images export as themselves.
 */
async function layout(source: PdfSource, signal: AbortSignal): Promise<Capture> {
  const { style } = source, width = style.width;
  if (source.kind === 'image') {
    const height = source.image.height / source.image.width * width;
    return { width, height, runs: [], paths: [], boxes: [], images: [{ x: 0, y: 0, width, height, image: source.image }] };
  }
  if (source.kind === 'drawing') {
    return { width, height: (drawingBottom(source.strokes) || DRAWING_PAGE_HEIGHT) * width / DRAWING_WIDTH,
      runs: [], images: [], boxes: [], paths: strokePaths(source.strokes, width, style) };
  }
  await document.fonts.ready;
  const { host, cleanup } = await mountDisplay(source.display, width, signal);
  try { return await captureDisplay(host, style.background, signal); }
  finally { cleanup(); }
}

const alphaOf = (color: string) => { const match = /rgba?\([^)]*,\s*([\d.]+)\)$/.exec(color); return match ? Number(match[1]) : 1; };

export async function createPdf(source: PdfSource, signal: AbortSignal): Promise<File> {
  const content = await layout(source, signal);
  signal.throwIfAborted();
  const pdf = await PDFDocument.create();
  pdf.setTitle(source.name); pdf.setCreator('Notework'); pdf.setProducer('Notework');
  const { margins, minBox } = source.style;
  const left = margins.left * minBox, top = margins.top * minBox;
  const width = content.width + left + margins.right * minBox;
  const height = content.height + top + margins.bottom * minBox;
  // PDF's UserUnit keeps very tall notes on one page without truncation or distortion.
  const userUnit = Math.max(1, Math.ceil(Math.max(width, height) * .75 / 14400));
  if (userUnit > 75000) throw new Error('this document exceeds the single-page PDF size limit.');
  const scale = .75 / userUnit;
  const page = pdf.addPage([width * scale, height * scale]);
  if (userUnit > 1) page.node.set(PDFName.of('UserUnit'), PDFNumber.of(userUnit));
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = colorCanvas.height = 1;
  const colors = colorCanvas.getContext('2d')!;
  function color(value: string) {
    colors.clearRect(0, 0, 1, 1); colors.fillStyle = value; colors.fillRect(0, 0, 1, 1);
    const [r, g, b] = colors.getImageData(0, 0, 1, 1).data;
    return rgb(r / 255, g / 255, b / 255);
  }
  page.drawRectangle({ x: 0, y: 0, width: page.getWidth(), height: page.getHeight(), color: color(source.style.background) });
  const pageTop = (y: number, height = 0) => page.getHeight() - (top + y + height) * scale;
  for (const box of content.boxes) {
    page.drawRectangle({ x: (left + box.x) * scale, y: pageTop(box.y, box.height), width: box.width * scale, height: box.height * scale,
      color: color(box.color), opacity: alphaOf(box.color) });
  }
  for (const placed of content.images) {
    signal.throwIfAborted();
    const image = await pdf.embedPng(await placed.image.blob.arrayBuffer());
    page.drawImage(image, { x: (left + placed.x) * scale, y: pageTop(placed.y, placed.height), width: placed.width * scale, height: placed.height * scale });
  }
  // Drawing strokes stay vector outlines; pdf-lib flips SVG's downward y.
  for (const path of content.paths) {
    if (!path.d) continue;
    page.drawSvgPath(path.d, { x: (left + path.x) * scale, y: pageTop(path.y), scale: path.scale * scale,
      color: color(path.color), opacity: path.opacity, borderWidth: 0 });
  }
  // Small transparent tiles retain each run's font, system fonts and Unicode without iOS
  // canvas-size limits. Drawings are drawn separately as native PDF paths above.
  const runs = [...content.runs].sort((a, b) => a.top - b.top);
  let first = 0;
  for (let y = 0; y < content.height; y += 512) {
    signal.throwIfAborted();
    while (first < runs.length && runs[first].top + runs[first].height <= y) first++;
    const rows: typeof runs = [];
    for (let i = first; i < runs.length && runs[i].top < y + 512; i++) rows.push(runs[i]);
    if (!rows.length) continue;
    for (let x = 0; x < content.width; x += 1024) {
      const visible = rows.filter((item) => item.x + item.width > x && item.x < x + 1024);
      if (!visible.length) continue;
      const w = Math.min(1024, content.width - x), h = Math.min(512, content.height - y);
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
      const image = await pdf.embedPng(await blob.arrayBuffer());
      await image.embed();
      page.drawImage(image, { x: (left + x) * scale, y: pageTop(y, h), width: w * scale, height: h * scale });
      canvas.width = canvas.height = 0;
    }
    await yieldTask();
  }
  signal.throwIfAborted();
  const data = await pdf.save();
  const name = source.name.replace(/\.[^.]+$/, '') || source.name;
  return new File([new Uint8Array(data)], `${name}.pdf`, { type: 'application/pdf' });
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
    context.fill(new Path2D(path.d), 'nonzero');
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

export function createExport(source: PdfSource, format: ExportFormat, signal: AbortSignal) {
  return format === 'pdf' ? createPdf(source, signal) : format === 'ora' ? createOra(source, signal) : format === 'zip' ? createZip(source, signal) : createRaster(source, format, signal);
}
