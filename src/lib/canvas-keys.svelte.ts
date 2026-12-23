import { tick } from 'svelte';
import { shortcutScope } from './shortcut-scope.svelte';

/**
 * Which drawing canvas has the fixed drawing keys (⌘Z, the transform tool's). Several can be on screen, such as both
 * versions of a GitHub conflict, and Keyflow binds a key once: it belongs to the canvas used last, of those that the
 * open dialog leaves available.
 */
export interface CanvasKeys { bar: () => HTMLElement | undefined }
/** By last use. */
let canvases: CanvasKeys[] = [];
let owner = $state.raw<CanvasKeys>();
const next = () => canvases.findLast((canvas) => { const { dialog } = shortcutScope, bar = canvas.bar(); return !!bar && (!dialog || dialog.contains(bar)); });
/** Call when a dialog opens or closes. */
export function settleCanvasKeys() {
  if (next() === owner) return;
  // One canvas lets go of the keys before another takes them.
  owner = undefined;
  void tick().then(() => { owner = next(); });
}
export const hasCanvasKeys = (canvas: CanvasKeys) => owner === canvas;
export function useCanvas(canvas: CanvasKeys) {
  if (canvases.at(-1) !== canvas) canvases = [...canvases.filter((item) => item !== canvas), canvas];
  settleCanvasKeys();
}
export function removeCanvas(canvas: CanvasKeys) { canvases = canvases.filter((item) => item !== canvas); settleCanvasKeys(); }
