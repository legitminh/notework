import { INK, VectorLayerData, isVectorFile, parseVector, serializeVector, simplifyStroke, strokeBounds, strokeId, type VectorStroke } from 'visual.editor';
import { onlineUrl } from './online-resources';

export type Point = readonly [number, number];
/** SVG drawings are vector layers: pressure-shaped strokes, `currentColor` being the theme's ink. */
export type Stroke = VectorStroke;
export type Drawing = readonly Stroke[];
export const isHexColor = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

export const DRAWING_WIDTH = 1024;
// The text page is 32 min-boxes wide; one drawing page is 16 min-boxes tall.
// Store both axes in page units so neither viewport width nor font size changes them.
export const DRAWING_PAGE_HEIGHT = DRAWING_WIDTH * 16 / 32;
export const STROKE_WIDTH = 3;
/**
 * How strongly every Notework editor simplifies and stores vector strokes (visual.editor's 0–1 strength): very high,
 * like a note app, so long handwritten documents stay small.
 */
export const DRAWING_COMPRESSION = 0.9;
/** Drawings saved before strokes were simplified can be tens of megabytes; they open (simplified) and save small. */
const MAX_DRAWING_BYTES = 512 * 1024 * 1024;
/** The color ink strokes show with outside a theme (light pages, PDF). */
export const INK_COLOR = '#202733';
const legacyHeader = '<svg xmlns="http://www.w3.org/2000/svg" data-notework-drawing="1"';
const vectorHeader = '<svg xmlns="http://www.w3.org/2000/svg" data-visual-vector="1"';
export const svgPagePattern = /^[ \t]*\\(?:svg|png|jpeg|heic|ora|visual)page\[([^\[\]\r\n]+)\][ \t]*$/i;

export function drawingBottom(strokes: Drawing) {
  let bottom = 0;
  for (const stroke of strokes) { const box = strokeBounds(stroke); bottom = Math.max(bottom, box.y + box.height); }
  return strokes.length ? Math.ceil(bottom) : 0;
}

/** The file text: a visual.editor vector layer one page wide, as tall as its strokes. */
export function serializeDrawing(strokes: Drawing) {
  const layer = new VectorLayerData();
  layer.strokes = [...strokes];
  return serializeVector(layer, DRAWING_WIDTH, Math.max(1, drawingBottom(strokes)), DRAWING_COMPRESSION);
}

export async function isDrawingFile(file: File) {
  if (!file.name.toLowerCase().endsWith('.svg')) return false;
  const start = await file.slice(0, Math.max(legacyHeader.length, vectorHeader.length)).text();
  return start.startsWith(legacyHeader) || start.startsWith(vectorHeader);
}

/** A fixed-width stroke through `points` (pressure 1), in ink unless a color is given. */
export function lineStroke(points: readonly Point[], size = STROKE_WIDTH, color: string = INK, opacity = 1): Stroke {
  return { id: strokeId(), points: points.flatMap(([x, y]) => [x, y, 1]), color, size, minSize: 1, sizePressure: false, opacity, pressureGamma: 1 };
}

const validColor = (color: string) => color === INK || isHexColor(color);
export async function readDrawing(file: File): Promise<Drawing> {
  if (!await isDrawingFile(file)) throw new Error('this SVG is not a Notework drawing.');
  if (file.size > MAX_DRAWING_BYTES) throw new Error('this drawing is too large to open.');
  const text = await file.text();
  if (isVectorFile(text)) {
    const strokes = parseVector(text).strokes.map((stroke) => simplifyStroke(stroke, DRAWING_COMPRESSION));
    for (const stroke of strokes) {
      if (!validColor(stroke.color)) throw new Error('this drawing contains an invalid stroke color.');
      if (![stroke.size, stroke.opacity, ...stroke.points].every(Number.isFinite) || (stroke.size <= 0 && !stroke.fill) || stroke.opacity < 0 || stroke.opacity > 1) throw new Error('this drawing contains an invalid stroke.');
    }
    return strokes;
  }
  return readLegacyDrawing(text).map((stroke) => simplifyStroke(stroke, DRAWING_COMPRESSION));
}

/** Drawings saved before SVG pages were vector layers: fixed-width polylines, uncolored ones in ink. */
function readLegacyDrawing(text: string): Drawing {
  const svg = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
  if (svg.localName !== 'svg' || svg.getAttribute('data-notework-drawing') !== '1' ||
      svg.children.length !== 1 || svg.firstElementChild?.localName !== 'g') {
    throw new Error('this drawing contains unsupported SVG data.');
  }
  return Array.from(svg.firstElementChild.children, (line): Stroke => {
    const coordinates = line.getAttribute('points');
    if (line.localName !== 'polyline' || !coordinates?.trim()) throw new Error('this drawing contains an invalid stroke.');
    const points = coordinates.trim().split(/\s+/).flatMap((pair) => {
      if (!/^\d+(?:\.\d+)?,\d+(?:\.\d+)?$/.test(pair)) throw new Error('this drawing contains an invalid point.');
      const [x, y] = pair.split(',').map(Number);
      if (!Number.isFinite(y) || x > DRAWING_WIDTH || y > 10_000_000) throw new Error('this drawing contains an out-of-range point.');
      return [x, y, 1];
    });
    const width = Number(line.getAttribute('stroke-width') ?? svg.firstElementChild!.getAttribute('stroke-width') ?? STROKE_WIDTH);
    if (!Number.isFinite(width) || width <= 0 || width > DRAWING_WIDTH) throw new Error('this drawing contains an invalid pen size.');
    const color = line.getAttribute('stroke'), opacity = line.getAttribute('stroke-opacity');
    if (color !== null && !isHexColor(color)) throw new Error('this drawing contains an invalid stroke color.');
    if (opacity !== null && !(Number(opacity) > 0 && Number(opacity) <= 1)) throw new Error('this drawing contains an invalid stroke opacity.');
    return { id: strokeId(), points, color: color?.toLowerCase() ?? INK, size: width, minSize: 1, sizePressure: false,
      opacity: opacity === null ? 1 : Number(opacity), pressureGamma: 1 };
  });
}

export function svgPageNames(lines: Iterable<string>) {
  const names = new Set<string>();
  for (const line of lines) {
    const match = svgPagePattern.exec(line);
    // Online resources are shown read-only; they are never files to resolve or create.
    if (match && !onlineUrl(match[1])) names.add(match[1]);
  }
  return names;
}
