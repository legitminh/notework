import { DRAWING_WIDTH, type Point } from './drawing';
import { roundCoordinate } from './drawing-selection';

/** Tools that lay down ink in an SVG drawing. Each keeps its own size, color and opacity. */
export type PaintTool = 'brush' | 'highlighter' | 'line' | 'shape';
export const PAINT_TOOLS: readonly PaintTool[] = ['brush', 'highlighter', 'line', 'shape'];
export type ShapeKind = 'square' | 'rectangle' | 'circle' | 'oval';
export const SHAPE_KINDS: readonly ShapeKind[] = ['square', 'rectangle', 'circle', 'oval'];
export const isShapeKind = (value: unknown): value is ShapeKind => SHAPE_KINDS.includes(value as ShapeKind);

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const round = ([x, y]: readonly [number, number]): Point => [roundCoordinate(x), roundCoordinate(y)];

/**
 * The end of a straight line from `start` toward `end`. With `snap`, the angle snaps to
 * 45° steps and the line is shortened, keeping that angle, to stay on the page.
 */
export function lineEnd(start: Point, end: Point, limit: number, snap = false): Point {
  if (!snap) return end;
  const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
  if (!length) return end;
  const angle = Math.round(Math.atan2(end[1] - start[1], end[0] - start[0]) / (Math.PI / 4)) * (Math.PI / 4);
  const dx = Math.cos(angle), dy = Math.sin(angle);
  let reach = length;
  if (dx > 1e-9) reach = Math.min(reach, (DRAWING_WIDTH - start[0]) / dx);
  if (dx < -1e-9) reach = Math.min(reach, -start[0] / dx);
  if (dy > 1e-9) reach = Math.min(reach, (limit - start[1]) / dy);
  if (dy < -1e-9) reach = Math.min(reach, -start[1] / dy);
  return round([clamp(start[0] + dx * reach, 0, DRAWING_WIDTH), clamp(start[1] + dy * reach, 0, limit)]);
}

/**
 * The outline of a shape dragged from one corner to the opposite one, as a closed polyline,
 * so shapes save, erase, select and move like any other stroke. Squares and circles use
 * the shorter side of the drag and stay inside it, and so on the page.
 */
export function shapePoints(kind: ShapeKind, from: Point, to: Point): Point[] {
  let width = to[0] - from[0], height = to[1] - from[1];
  if (kind === 'square' || kind === 'circle') {
    const side = Math.min(Math.abs(width), Math.abs(height));
    width = Math.sign(width || 1) * side; height = Math.sign(height || 1) * side;
  }
  const left = Math.min(from[0], from[0] + width), top = Math.min(from[1], from[1] + height);
  const right = left + Math.abs(width), bottom = top + Math.abs(height);
  if (kind === 'square' || kind === 'rectangle') {
    return [[left, top], [right, top], [right, bottom], [left, bottom], [left, top]].map((point) => round(point as [number, number]));
  }
  const cx = (left + right) / 2, cy = (top + bottom) / 2, rx = (right - left) / 2, ry = (bottom - top) / 2;
  // About one point every 6 page units of the outline (Ramanujan's perimeter estimate).
  const perimeter = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
  const count = clamp(Math.round(perimeter / 6), 24, 180);
  const points: Point[] = [];
  for (let i = 0; i < count; i++) {
    const angle = i / count * Math.PI * 2;
    points.push(round([clamp(cx + rx * Math.cos(angle), left, right), clamp(cy + ry * Math.sin(angle), top, bottom)]));
  }
  points.push(points[0]);
  return points;
}
