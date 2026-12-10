/**
 * Brush slots: the colored circles on the drawing toolbar. Each slot is its own brush (palette slot, type,
 * size, opacity), kept on this device so it is the same in every drawing. How many show is an app
 * setting (app settings → image editor). The palette itself (8 colors) belongs to each document.
 */
import { INK, PAINT_TOOLS, type PaintTool } from 'visual.editor';

/** `palette` is the selected palette slot; `color` is that slot's color when the slot was last used. */
export interface BrushSlot { color: string; palette?: number; brush?: string; size?: number; opacity?: number }

export const MAX_BRUSH_SLOTS = 8;
export const DEFAULT_BRUSH_SLOTS = 4;
/** Ink (follows the theme on pages), red, blue, green, then the rest of the default palette. */
export const SLOT_COLORS = [INK, '#e03131', '#1c7ed6', '#2f9e44', '#f08c00', '#fcc419', '#7048e8', '#c2255c'];
const SLOTS_KEY = 'notework:brush-slots', COUNT_KEY = 'notework:brush-slot-count';
const colorPattern = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const paletteIndex = (value: unknown) => { const n = number(value); return n === undefined ? undefined : Math.min(SLOT_COLORS.length - 1, Math.max(0, Math.round(n))); };

export function brushSlotCount(value: unknown) {
  const parsed = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? Math.min(MAX_BRUSH_SLOTS, Math.max(1, Math.round(parsed))) : DEFAULT_BRUSH_SLOTS;
}

function readCount() {
  try { return brushSlotCount(localStorage.getItem(COUNT_KEY)); } catch { return DEFAULT_BRUSH_SLOTS; }
}
/** The app setting, shared by every open drawing. */
export const brushSlotSettings = $state({ count: typeof localStorage === 'undefined' ? DEFAULT_BRUSH_SLOTS : readCount() });
export function setBrushSlotCount(value: unknown) {
  brushSlotSettings.count = brushSlotCount(value);
  try { localStorage.setItem(COUNT_KEY, String(brushSlotSettings.count)); } catch { /* lasts this visit */ }
}

/** Every slot (always MAX_BRUSH_SLOTS, so raising the count finds the earlier ones as they were) and the chosen one. */
export function loadBrushSlots(): { slots: BrushSlot[]; active: number } {
  let saved: { slots?: unknown[]; active?: unknown } = {};
  try { saved = JSON.parse(localStorage.getItem(SLOTS_KEY) ?? '{}') ?? {}; } catch { /* defaults */ }
  const slots = SLOT_COLORS.map((color, index): BrushSlot => {
    const item = (Array.isArray(saved.slots) ? saved.slots[index] : undefined) as Partial<BrushSlot> | undefined;
    if (!item || typeof item !== 'object') return { color, palette: index };
    const valid = typeof item.color === 'string' && (item.color === INK || colorPattern.test(item.color));
    return { color: valid ? (item.color === INK ? INK : item.color!.toLowerCase()) : color, palette: paletteIndex(item.palette) ?? index,
      brush: typeof item.brush === 'string' ? item.brush : undefined, size: number(item.size), opacity: number(item.opacity) };
  });
  return { slots, active: Math.min(MAX_BRUSH_SLOTS - 1, Math.max(0, Math.round(number(saved.active) ?? 0))) };
}

/** The slots, shared by every open drawing (a GitHub conflict shows two), loaded on first use. */
const shared = $state<{ slots: BrushSlot[]; active: number }>({ slots: [], active: 0 });
let loaded = false;
export function brushSlots() {
  if (!loaded) { loaded = true; Object.assign(shared, loadBrushSlots()); }
  return shared;
}

export function saveBrushSlots() {
  try { localStorage.setItem(SLOTS_KEY, JSON.stringify($state.snapshot(shared))); } catch { /* lasts this visit */ }
}

/** The selected palette slot of the highlighter, line and shape tools, kept on this device. */
const PAINT_PALETTE_KEY = 'notework:paint-palette';
/** Until a slot is chosen for one, a tool keeps its own default color (the yellow highlighter). */
function loadPaintPalette(): Partial<Record<PaintTool, number>> {
  let saved: Record<string, unknown> = {};
  try { saved = JSON.parse(localStorage.getItem(PAINT_PALETTE_KEY) ?? '{}') ?? {}; } catch { /* defaults */ }
  return Object.fromEntries(PAINT_TOOLS.flatMap((tool) => { const index = paletteIndex(saved[tool]); return index === undefined ? [] : [[tool, index]]; }));
}
export const paintPalette = $state<Partial<Record<PaintTool, number>>>(typeof localStorage === 'undefined' ? {} : loadPaintPalette());
export function setPaintPalette(tool: PaintTool, index: number) {
  paintPalette[tool] = index;
  try { localStorage.setItem(PAINT_PALETTE_KEY, JSON.stringify($state.snapshot(paintPalette))); } catch { /* lasts this visit */ }
}
