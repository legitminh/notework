import { INK, PAINT_TOOLS, defaultPaint, isShapeKind, type EditorState, type PaintSettings, type PaintTool } from 'visual.editor';
import { isHexColor } from './drawing';

/**
 * Tool settings shared by every SVG drawing. Visual documents keep theirs in the document itself;
 * SVG files hold only strokes, so the palette, recent colors, brush and tool choices live in this browser.
 */
export const DEFAULT_DRAWING_PALETTE = [INK, '#c92a2a', '#e8590c', '#f08c00', '#2f9e44', '#1971c2', '#6741d9', '#ffffff'];
const TOOLS_KEY = 'notework:drawing-tools';
// Settings saved before SVG drawings used the visual document canvas.
const PALETTE_KEY = 'notework:drawing-palette';
const RECENT_KEY = 'notework:drawing-recent-colors';
const COLOR_KEY = 'notework:drawing-color';
const OPACITY_KEY = 'notework:drawing-opacity';
const toolKey = (tool: string) => `notework:drawing-tool:${tool}`;

export interface PageTools { state: Partial<EditorState>; palette: string[] }

const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const json = (key: string): unknown => { try { return JSON.parse(read(key) ?? 'null'); } catch { return null; } };
const colorList = (value: unknown) => Array.isArray(value) ? [...new Set(value.filter(isHexColor).map((color) => color.toLowerCase()))] : undefined;
const drawColor = (value: unknown) => value === INK ? INK : isHexColor(value) ? value.toLowerCase() : undefined;
/** Palette slots: ink or hex colors, in order (two slots may hold the same color). */
const paletteList = (value: unknown) => Array.isArray(value) ? value.map(drawColor).filter((color): color is string => !!color) : undefined;
const number = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : undefined;

function paintFrom(value: unknown, tool: PaintTool): PaintSettings | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { size, opacity, color } = value as Record<string, unknown>, fallback = defaultPaint(tool);
  return { size: number(size, 0.5, 5000) ?? fallback.size, opacity: number(opacity, 0, 1) ?? fallback.opacity, color: drawColor(color) ?? fallback.color };
}

/** Pen defaults for pages: a 3 px pen in ink and a 16 px eraser, as SVG drawings always had. */
export function readPageTools(): PageTools {
  const saved = json(TOOLS_KEY) as Record<string, unknown> | null;
  if (saved && typeof saved === 'object') {
    const state: Partial<EditorState> = {};
    state.color = drawColor(saved.color) ?? INK;
    if (typeof saved.brush === 'string') state.brush = saved.brush;
    if (typeof saved.eraser === 'string') state.eraser = saved.eraser;
    state.brushSize = number(saved.brushSize, 0.5, 5000) ?? 3;
    const opacity = number(saved.brushOpacity, 0, 1); if (opacity !== undefined) state.brushOpacity = opacity;
    state.eraserSize = number(saved.eraserSize, 0.5, 5000) ?? 16;
    if (isShapeKind(saved.shape)) state.shape = saved.shape;
    if (saved.shapeFill === true) state.shapeFill = true;
    const paints = saved.paints as Record<string, unknown> | undefined;
    for (const tool of PAINT_TOOLS) { const paint = paintFrom(paints?.[tool], tool); if (paint) (state.paints ??= {})[tool] = paint; }
    state.recentColors = colorList(saved.recentColors)?.slice(0, 12) ?? [];
    return { state, palette: paletteList(saved.palette) ?? DEFAULT_DRAWING_PALETTE };
  }
  // First run with the new editor: carry over the earlier per-tool settings (opacity was a percentage).
  const state: Partial<EditorState> = { color: drawColor(read(COLOR_KEY)) ?? INK, brushSize: 3, eraserSize: 16, recentColors: colorList(json(RECENT_KEY)) ?? [] };
  const percent = Number(read(OPACITY_KEY));
  if (Number.isInteger(percent) && percent >= 1 && percent < 100) state.brushOpacity = percent / 100;
  for (const tool of PAINT_TOOLS) {
    const old = json(toolKey(tool)) as Record<string, unknown> | null;
    if (old && typeof old === 'object') {
      const paint = paintFrom({ size: old.size, opacity: typeof old.opacity === 'number' ? old.opacity / 100 : undefined, color: old.color === null ? INK : old.color }, tool);
      if (paint) (state.paints ??= {})[tool] = paint;
    }
  }
  const shape = read(`${toolKey('shape')}:kind`);
  if (isShapeKind(shape)) state.shape = shape;
  return { state, palette: paletteList(json(PALETTE_KEY)) ?? DEFAULT_DRAWING_PALETTE };
}

export function savePageTools(state: EditorState, palette: readonly string[]) {
  const { color, brush, eraser, brushSize, brushOpacity, eraserSize, shape, shapeFill, paints, recentColors } = state;
  try { localStorage.setItem(TOOLS_KEY, JSON.stringify({ color, brush, eraser, brushSize, brushOpacity, eraserSize, shape, shapeFill, paints, recentColors, palette })); }
  catch { /* Session only. */ }
}
