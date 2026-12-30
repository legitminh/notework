<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { get_input_frame, active_input_frame, min_box, HorizontalSlider, BoundedText, TextBox, NumberBox, HoldLayer, StaticButton, TreeEditor, type TreeMove, type TreeNode } from '@legitminh/keyflow';
  import { CanvasRenderer, InputController, BLEND_MODES, blendLabel, isFolder, ROOT_ID, type LayerEffect, type LayerEffectKind, type LayerNode, ViewTransform, fromPointerEvents, sanitizeBrush, BRUSH_IMPORT_EXTENSIONS,
    INK, PAINT_TOOLS, SHAPE_KINDS, fillable, isPaintTool, type PaintTool, type ShapeKind, type Ruler,
    growQuad, nudgeQuad, quadAngle, rectQuad, translateQuad, turnQuad, moveCorner, moveEdge, edgeMidpoint,
    type VisualEditor, type BlendMode, type Brush, type Rect, type Quad } from 'visual.editor';
  import { EyedropperIcon, ReferenceIcon, ReferenceTool as SharedReferenceTool, RulerBar, RulerTool, SnapKey, ToolIcon, ToolPane, TransformTools, type RulerToolExports, type ToolPaneController } from 'visual.editor/keyflow';
  import Control from './Control.svelte';
  import ColorPalette, { fitPalette } from './ColorPalette.svelte';
  import BrushTypes from './BrushTypes.svelte';
  import BrushConfigure from './BrushConfigure.svelte';
  import SlotIcon from './SlotIcon.svelte';
  import { brushSlotSettings, brushSlots, saveBrushSlots, paintPalette, setPaintPalette, SLOT_COLORS, type BrushSlot } from '../brush-slots.svelte';
  import ChoiceMenu from './ChoiceMenu.svelte';
  import StorageNotice from './StorageNotice.svelte';
  import { preserveContentFocus } from '../editor-focus';
  import { shortcutScope } from '../shortcut-scope.svelte';
  import { hasCanvasKeys, removeCanvas, settleCanvasKeys, useCanvas, type CanvasKeys } from '../canvas-keys.svelte';
  import { WritePermissionRequired } from '../wiki';
  import { GitHubEditCancelled } from '../github/repository';
  import { draftQueue } from '../github/storage';
  import type { Point } from '../drawing';

  export interface BrushLibraryHost {
    import(file: File): Promise<{ reference: string; brush: Brush }>;
    save(reference: string, brush: Brush): Promise<void>;
  }
  type CanvasTool = 'brush' | 'eraser' | 'fill' | 'eyedropper' | 'lasso' | 'pan' | 'transform' | PaintTool;

  let { editor, name, documentMode = false, layered = true, folders = documentMode, page = false, library, missingBrushes = [], initialDraft = false, stylusOnly, autosaveMs,
    onSave, onFinish, onCommit, onExit, onDelete, onExport, onRawText, surfaceTarget, usingTools = $bindable(false), initialPoint }: {
    editor: VisualEditor; name: string;
    /** Visual documents: vector layers, raw text, brush files. Plain images: raster layers only. */
    documentMode?: boolean; layered?: boolean;
    /** Folder actions (visual documents and ORA images, whose groups are folders). */
    folders?: boolean;
    /** A page (SVG drawings): pinned to the left edge, scrolled up and down natively, zoomed out down to a quarter
     * and snapping back to full width; it grows as it is drawn on, and ink follows the theme. */
    page?: boolean;
    library?: BrushLibraryHost; missingBrushes?: string[];
    initialDraft?: boolean; stylusOnly: boolean; autosaveMs: number;
    onSave: (requestWrite: boolean) => Promise<void>;
    /** After the save that ends editing (exit, or leaving for another page), saved or not: e.g. to refresh a preview. */
    onFinish?: () => Promise<void>;
    onCommit?: () => Promise<void>; onExit?: () => void | Promise<void>; onDelete?: () => void | Promise<void>;
    onExport?: () => void; onRawText?: () => void; surfaceTarget?: HTMLElement; usingTools?: boolean; initialPoint?: Point;
  } = $props();

  const frame = get_input_frame(), withDraft = draftQueue();
  const view = new ViewTransform(editor.width, editor.height);
  const layerView = new ViewTransform(editor.width, editor.height);
  let renderer: CanvasRenderer | undefined, layerRenderer: CanvasRenderer | undefined;
  let canvas = $state<HTMLCanvasElement>(), viewport = $state<HTMLDivElement>(), toolbar = $state<HTMLDivElement>();
  let layerCanvas = $state<HTMLCanvasElement>(), layerViewport = $state<HTMLDivElement>();
  let referenceTool = $state<{ toggle(): void }>(), referencesShown = $state<boolean>();
  /** The ruler (an editor aid, never saved) and whether the toolbar is its config bar. */
  let rulerTool = $state<RulerToolExports>(), ruler = $state<Ruler>(), rulerEditing = $state(false);
  /** Flip: the drawing shown mirrored, to look at it afresh. Only the view changes, so it costs no save. */
  let flipped = $state(false);
  let brushMenu = $state<ToolPaneController>(), eraserMenu = $state<ToolPaneController>();
  let editorMenu = $state<ToolPaneController>(), layerMenu = $state<ToolPaneController>();
  let brushImport = $state<HTMLInputElement>();

  /** Read engine values while subscribing to the given version counters. */
  const read = <T,>(...args: [...unknown[], T]): T => args[args.length - 1] as T;
  // Reactive mirrors of engine state, refreshed from change events.
  let revision = $state(0), layersVersion = $state(0), stateVersion = $state(0), selectionVersion = $state(0), viewVersion = $state(0);
  let saving = $state(false), publishing = $state(false), githubPending = $state(false), waitingForPermission = $state(false), error = $state.raw<unknown>();
  let dirty = $state(false), notice = $state('');
  let trace = $state.raw<[number, number][]>([]);
  let gestureCount = $state(0);
  let active = false, timer: ReturnType<typeof setTimeout> | undefined, lastSave = 0, space = false, shift = false;
  /** The pan tool is a view mode, not a document choice, so it is not persisted. */
  let panTool = $state(false);
  let transformTool = $state(false), allCanvas = $state(false);
  /** The eyedropper is a momentary ability of the brush or a paint tool: armed, it samples while the
   * pointer is down (previewing the color on its icon) and on release gives the color to that tool. */
  let picking = $state<{ target: ColorTool; down: boolean; color?: string; at?: [number, number]; back?: 'fill' }>();
  /** Sampling reads cached tiles of the composite, and runs at most once a frame; the ring follows every move. */
  let sampleTile: ((x: number, y: number) => string | undefined) | undefined;
  let pickFrame: number | undefined, pickLatest: { p: [number, number]; at: [number, number] } | undefined;
  let ring = $state<HTMLDivElement>();
  let layerViewOpen = $state(false);
  let outsidePrompt = $state<{ resolve: (keep: boolean | undefined) => void }>();

  /** The drawing tools beside the brush slots: the shape tool, lines among its shapes. The highlighter is left out (the brush slots cover it). */
  const TOOLBAR_PAINTS = PAINT_TOOLS.filter((kind) => kind !== 'highlighter');
  // A drawing last left on the highlighter opens on the brush.
  untrack(() => { if (editor.state.tool === 'highlighter') editor.setState({ tool: 'brush' }); });
  const tool = $derived(read(stateVersion, picking ? 'eyedropper' : panTool ? 'pan' : transformTool ? 'transform' : editor.state.tool) as CanvasTool);
  const layers = $derived(read(layersVersion, revision, [...editor.layers]));
  const activeLayer = $derived(read(layersVersion, revision, editor.activeLayer));
  /** The active layer or folder. */
  const activeNode = $derived(read(layersVersion, revision, editor.activeNode));
  const activeId = $derived(activeNode?.id ?? '');
  // Node objects persist across edits, but each edit replaces the entry: derive from it so properties re-render.
  const activeEntry = $derived(read(layersVersion, revision, editor.activeNode?.entry));
  const outline = $derived(read(layersVersion, revision, editor.outline()));
  const nodeCount = $derived(outline.length);
  const selection = $derived(read(selectionVersion, editor.selection));
  const session = $derived(read(selectionVersion, revision, editor.transform));
  const brushes = $derived(read(stateVersion, [...editor.brushes].map(([reference, brush]) => ({ reference, brush }))));
  const missingLayers = $derived(read(layersVersion, revision, editor.missingLayers));
  /** The document's palette: always 8 slots (ink follows the theme on pages; plain images get a fixed dark ink). */
  const paletteFallback = $derived(page ? SLOT_COLORS : SLOT_COLORS.map((item) => item === INK ? '#202733' : item));
  const paletteColors = $derived(read(stateVersion, fitPalette(editor.doc.config.palette, paletteFallback)));
  const recentColors = $derived(read(stateVersion, [...editor.state.recentColors]));
  const currentColor = $derived(read(stateVersion, editor.state.color));
  const canUndo = $derived(read(revision, selectionVersion, editor.canUndo)), canRedo = $derived(read(revision, selectionVersion, editor.canRedo));
  const zoomText = $derived(read(viewVersion, `${Math.round(view.zoom * 10000) / 100}%`));
  const statusText = $derived(saving ? 'saving drawing…' : waitingForPermission ? 'autosave is waiting for write permission; exit to save' : dirty ? 'unsaved drawing changes'
    : githubPending ? 'drawing draft saved in this browser · exit to sync to GitHub' : 'drawing saved');
  const nodeName = (node: LayerNode) => node.entry.name ?? (isFolder(node) ? 'folder' : node.entry.file);
  const folderActive = $derived(activeEntry?.kind === 'folder');
  const activeFolded = $derived(activeEntry?.kind === 'folder' && !!activeEntry.folded);
  const rootActive = $derived(activeId === ROOT_ID);
  // Selecting a folder leaves the brush and eraser, which folders do not have, for the lasso.
  $effect(() => { if (folderActive) untrack(() => { picking = undefined; const current = editor.state.tool; if (current === 'brush' || current === 'eraser' || current === 'fill' || isPaintTool(current)) editor.setState({ tool: 'lasso' }); }); });
  const layerTitle = $derived(activeNode ? nodeName(activeNode) : '');
  const title = $derived(documentMode && layerTitle ? `${layerTitle} · ${name}` : name);

  function refreshDirty() { dirty = editor.dirty; }
  /**
   * Pen input changes the content on every sample (up to 240 a second). While a gesture is drawing, and while a
   * reference photo is dragged, the interface follows at most once a frame: the canvas draws itself.
   */
  let contentFrame: number | undefined, referenceFrame: number | undefined;
  function contentChanged() {
    revision++;
    if (page) fitPage();
  }
  const off = editor.on((change) => {
    if (change === 'content' && gesture) { contentFrame ??= requestAnimationFrame(() => { contentFrame = undefined; contentChanged(); }); return; }
    if (change === 'references') {
      referenceFrame ??= requestAnimationFrame(() => { referenceFrame = undefined; stateVersion++; refreshDirty(); schedule(); });
      return;
    }
    if (change === 'history' || change === 'content') {
      if (contentFrame !== undefined) { cancelAnimationFrame(contentFrame); contentFrame = undefined; }
      contentChanged();
    }
    if (change === 'history' && effectKind) previewEffect();
    if (change === 'layers') layersVersion++;
    if (change === 'state' || change === 'brushes') stateVersion++;
    if (change === 'selection') selectionVersion++;
    if (change !== 'content' || !gesture) { refreshDirty(); schedule(); }
  });

  /** The fixed keys go to the canvas that was used last. */
  const canvasKeys: CanvasKeys = { bar: () => toolbar }, keyed = $derived(hasCanvasKeys(canvasKeys));
  onMount(() => {
    const used = (event: Event) => { const at = event.target as Node; if (toolbar?.closest('.visual-bar')?.contains(at) || viewport?.contains(at)) useCanvas(canvasKeys); };
    useCanvas(canvasKeys);
    window.addEventListener('pointerdown', used, true); window.addEventListener('focusin', used, true);
    return () => { window.removeEventListener('pointerdown', used, true); window.removeEventListener('focusin', used, true); removeCanvas(canvasKeys); };
  });
  $effect(() => { void shortcutScope.dialog; untrack(settleCanvasKeys); });

  function redraw() { viewVersion++; renderer?.request(); }
  function portal(element: HTMLElement, target?: HTMLElement) {
    if (!target) return;
    const marker = document.createComment('visual workspace'); element.before(marker); target.append(element);
    target.classList.add('raster-inline-host');
    return { destroy() { marker.before(element); marker.remove(); target.classList.remove('raster-inline-host'); } };
  }

  // ------------------------------------------------------------------ input
  type Gesture = { kind: 'paint' | 'pick' | 'fill' | 'lasso' | 'move' | 'resize' | 'quad'; origin: [number, number]; box?: Rect; corner?: string; quad?: Quad; handle?: string };
  let gesture: Gesture | undefined;
  let pendingHandle: string | undefined;
  let pinchStart: { zoom: number; anchor: [number, number] } | undefined;
  const inside = ([x, y]: [number, number]) => x >= 0 && y >= 0 && x <= editor.width && y <= editor.height;
  /** Pointers are in the viewport, which may show the canvas mirrored. */
  const docPoint = (x: number, y: number) => view.fromViewport(x, y);
  function insideQuad(q: Quad, [x, y]: [number, number]) {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const [ax, ay] = q[i], [bx, by] = q[(i + 1) % 4], cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
      if (Math.abs(cross) < 1e-9) continue;
      if (!sign) sign = Math.sign(cross); else if (Math.sign(cross) !== sign) return false;
    }
    return true;
  }

  const input = new InputController({
    strokeBegin(point) {
      // Drawing continues while a save is in flight; only publishing locks the canvas.
      if (publishing || outsidePrompt) return;
      resumeEditing();
      const p = docPoint(point.x, point.y), current = point.kind === 'pen' && tool === 'pan' ? editor.state.tool : tool;
      if (current === 'transform') {
        const quad = editor.transform?.quad;
        if (!quad) return;
        // On thin content the edge handles overlap the inside; there, dragging inside moves instead.
        const xs = quad.map((c) => c[0]), ys = quad.map((c) => c[1]);
        const thin = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * view.zoom < 32;
        const grabbed = pendingHandle?.startsWith('edge:') && thin && insideQuad(quad, p) ? undefined : pendingHandle;
        if (grabbed || insideQuad(quad, p)) gesture = { kind: 'quad', origin: p, quad: quad.map((c) => [...c]) as Quad, handle: grabbed ?? 'move' };
        return;
      }
      if (current === 'lasso') {
        const sel = editor.selection, box = editor.floating?.box ?? sel?.rect;
        const within = box && p[0] >= box.x && p[0] <= box.x + box.width && p[1] >= box.y && p[1] <= box.y + box.height;
        if (sel && box && (pendingHandle?.startsWith('corner:') || within)) {
          if (!editor.transform && !editor.beginTransform()) return;
          const corner = pendingHandle?.startsWith('corner:') ? pendingHandle.slice(7) : undefined;
          gesture = { kind: corner ? 'resize' : 'move', origin: p, box: { ...editor.floating!.box }, corner };
        } else { editor.deselect(); gesture = { kind: 'lasso', origin: p }; trace = [p]; }
        return;
      }
      if (current === 'eyedropper' && picking) {
        if (!inside(p)) return;
        sampleTile = tileSampler();
        picking = { ...picking, down: true, color: sampleAt(p), at: [point.x, point.y] }; gesture = { kind: 'pick', origin: p };
        return;
      }
      if (current === 'fill') { if (inside(p)) gesture = { kind: 'fill', origin: p }; return; }
      if (current !== 'brush' && current !== 'eraser' && !isPaintTool(current)) return;
      if (!inside(p)) return;
      if (current === 'brush') ensureSlot();
      if (editor.beginStroke(p[0], p[1], point.pressure, current)) gesture = { kind: 'paint', origin: p };
      else if (editor.activeLayer && !editor.canPaint(current)) notice = `the ${current} draws on vector layers. choose or add a vector layer.`;
      else if (!editor.activeLayer) notice = 'a folder is selected. choose a layer to draw on.';
      else if (editor.activeLayer.missing) notice = 'this layer’s file is missing, so it cannot be edited.';
      else if (!editor.isShown(editor.activeLayer.id)) notice = 'show the layer and its folders before drawing on it.';
      else if (editor.isLocked(editor.activeLayer.id)) notice = 'this layer or its folder is locked.';
    },
    strokeMove(point) {
      const p = docPoint(point.x, point.y);
      if (!gesture || gesture.kind === 'fill') return;
      if (gesture.kind === 'paint') editor.strokeTo(p[0], p[1], point.pressure, shift);
      else if (gesture.kind === 'pick') movePick(p, [point.x, point.y]);
      else if (gesture.kind === 'lasso') { const last = trace.at(-1)!; if (Math.hypot(p[0] - last[0], p[1] - last[1]) * view.zoom >= 1) trace = [...trace, p]; }
      else if (gesture.kind === 'quad') dragQuad(gesture, p);
      else resizeBox(gesture, p);
    },
    strokeEnd(point) {
      const current = gesture; gesture = undefined;
      if (!current) return;
      const p = docPoint(point.x, point.y);
      if (current.kind === 'paint') { editor.strokeTo(p[0], p[1], point.pressure, shift); editor.endStroke(); gestureCount++; }
      else if (current.kind === 'pick') { const color = sampleAt(p); stopPick(); finishPick(color); }
      else if (current.kind === 'fill') { bucket(current.origin); }
      else if (current.kind === 'lasso') { editor.lasso(trace); trace = []; if (!editor.selection) notice = 'nothing selected: the lasso selects pixels, or strokes lying fully inside it.'; }
      else if (current.kind === 'quad') { dragQuad(current, p); gestureCount++; }
      else { resizeBox(current, p); editor.commitTransform(); gestureCount++; }
      refreshDirty(); schedule();
    },
    strokeCancel() {
      const current = gesture; gesture = undefined; trace = [];
      if (current?.kind === 'paint') editor.cancelStroke();
      else if (current?.kind === 'pick') { stopPick(); if (picking) picking = { target: picking.target, down: false }; }
      else if (current?.kind === 'move' || current?.kind === 'resize') editor.cancelTransform();
      else if (current?.kind === 'quad' && current.quad) editor.setTransformQuad(current.quad);
    },
    pan(dx, dy) {
      if (page) { if (scroller) scroller.scrollTop -= dy; syncPage(); redraw(); return; }
      view.panBy(flipped ? -dx : dx, dy); redraw();
    },
    pinch(phase, scale, x, y) {
      if (phase === 'begin') pinchStart = { zoom: page ? pageRatio : view.zoom, anchor: view.fromViewport(x, y) };
      // The row first under the fingers follows them, so two fingers also scroll the page.
      else if (phase === 'move' && pinchStart && page) pageZoom(pinchStart.zoom * scale, y, pinchStart.anchor[1]);
      else if (phase === 'move' && pinchStart) { view.anchor(pinchStart.anchor[0], pinchStart.anchor[1], view.mirrorX(x), y, pinchStart.zoom * scale); redraw(); }
      else pinchStart = undefined;
    },
    undo, redo
  }, { taps: false });
  let lastPenAt = 0;

  /** Lasso: rectangle move/resize of the selection. */
  function resizeBox(g: Gesture, p: [number, number]) {
    const box = g.box!, dx = Math.round(p[0] - g.origin[0]), dy = Math.round(p[1] - g.origin[1]);
    if (g.kind === 'move') { editor.setTransform({ ...box, x: box.x + dx, y: box.y + dy }); return; }
    const west = g.corner!.endsWith('w'), north = g.corner!.startsWith('n');
    const x = west ? Math.min(box.x + dx, box.x + box.width - 1) : box.x, y = north ? Math.min(box.y + dy, box.y + box.height - 1) : box.y;
    editor.setTransform({ x, y, width: west ? box.x + box.width - x : Math.max(1, box.width + dx), height: north ? box.y + box.height - y : Math.max(1, box.height + dy) });
  }
  /** Transform tool: corners stretch/shear, edge midpoints scale one axis, the inside moves. */
  function dragQuad(g: Gesture, p: [number, number]) {
    const q = g.quad!, dx = p[0] - g.origin[0], dy = p[1] - g.origin[1], handle = g.handle!;
    if (handle === 'move') editor.setTransformQuad(translateQuad(q, dx, dy));
    else if (handle.startsWith('corner:')) { const corner = Number(handle.slice(7)); editor.setTransformQuad(moveCorner(q, corner, [q[corner][0] + dx, q[corner][1] + dy])); }
    else if (handle.startsWith('edge:')) editor.setTransformQuad(moveEdge(q, Number(handle.slice(5)), dx, dy));
    redraw();
  }

  function syncInputOptions() {
    input.options.stylusOnly = stylusOnly;
    input.options.panMode = space || panTool;
    input.options.smoothing = tool === 'brush' ? editor.currentBrush.smoothing : 0;
  }
  let viewportRect: DOMRect | undefined;
  function pointer(event: PointerEvent, phase: 'down' | 'move' | 'up' | 'cancel') {
    if (!viewport) return;
    if (event.pointerType === 'pen') lastPenAt = Date.now();
    shift = event.shiftKey;
    if (phase === 'down') {
      if (event.button > 2 || publishing) return;
      // A finger may use the page's native scroll only in physical-stylus-only mode.
      // Pen and drawing-touch moves stay cancelable so they can never pan the page.
      if (event.pointerType !== 'touch' || !stylusOnly) event.preventDefault();
      viewport.setPointerCapture(event.pointerId);
      const target = event.target as Element;
      const corner = target.getAttribute?.('data-raster-corner'), quadHandle = target.getAttribute?.('data-transform-handle');
      pendingHandle = quadHandle ?? (corner ? `corner:${corner}` : undefined);
      syncInputOptions();
    }
    if (phase === 'move' && (event.pointerType === 'pen' || (event.pointerType === 'touch' && !stylusOnly))) event.preventDefault();
    // Reading the layout on every sample forces it to be recomputed: keep the rectangle from the pointer's down.
    if (phase === 'down' || !viewportRect) viewportRect = viewport.getBoundingClientRect();
    for (const sample of fromPointerEvents(event, viewportRect, phase)) input.handle(sample);
    if (phase !== 'move') { pendingHandle = undefined; if (!gesture) viewportRect = undefined; }
  }

  // ------------------------------------------------------------------ tools
  function undo() { if (saving || publishing || gesture) return; editor.undo(); redraw(); }
  function redo() { if (saving || publishing || gesture) return; editor.redo(); redraw(); }
  /** Leave the transform tool, asking first when content ended up outside the canvas. Returns false when cancelled. */
  async function finishTransform(): Promise<boolean> {
    if (!transformTool) return true;
    if (editor.transform && editor.transformOutsideCanvas() && !page) {
      const keep = await new Promise<boolean | undefined>((resolve) => { outsidePrompt = { resolve }; });
      outsidePrompt = undefined;
      if (keep === undefined) return false;
      editor.commitTransformSession(keep);
    } else editor.commitTransformSession(true);
    transformTool = false; redraw();
    return true;
  }
  let lastPaintTool: 'brush' | 'eraser' = editor.state.tool === 'eraser' ? 'eraser' : 'brush';
  $effect(() => { const current = tool; if (current === 'brush' || current === 'eraser') lastPaintTool = current; });
  /** Samples the document through 128px tiles, each flattened once while the eyedropper is held. */
  function tileSampler() {
    const size = 128, tiles = new Map<number, { rect: Rect; data: Uint8ClampedArray }>();
    const node = editor.state.eyedropper === 'layer' ? editor.activeNode : undefined, columns = Math.ceil(editor.width / size);
    return (x: number, y: number) => {
      const px = Math.floor(x), py = Math.floor(y);
      if (px < 0 || py < 0 || px >= editor.width || py >= editor.height) return undefined;
      const tx = Math.floor(px / size), ty = Math.floor(py / size), key = ty * columns + tx;
      let tile = tiles.get(key);
      if (!tile) {
        const rect = { x: tx * size, y: ty * size, width: Math.min(size, editor.width - tx * size), height: Math.min(size, editor.height - ty * size) };
        tile = { rect, data: (node ? editor.flattenNode(node, rect) : editor.flatten(rect)).data };
        tiles.set(key, tile);
      }
      const i = ((py - tile.rect.y) * tile.rect.width + px - tile.rect.x) * 4, data = tile.data;
      if (!data[i + 3]) return undefined;
      return `#${[data[i], data[i + 1], data[i + 2]].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
    };
  }
  const sampleAt = (p: [number, number]) => inside(p) ? (sampleTile ?? ((x: number, y: number) => editor.sampleColor(x, y)))(p[0], p[1]) : undefined;
  function movePick(p: [number, number], at: [number, number]) {
    pickLatest = { p, at };
    // Move the ring now; the color under it catches up on the next frame.
    if (ring) { ring.style.left = `${at[0]}px`; ring.style.top = `${at[1]}px`; }
    pickFrame ??= requestAnimationFrame(() => {
      pickFrame = undefined;
      const latest = pickLatest;
      if (picking?.down && latest) picking = { ...picking, color: sampleAt(latest.p), at: latest.at };
    });
  }
  function stopPick() {
    if (pickFrame !== undefined) cancelAnimationFrame(pickFrame);
    pickFrame = undefined; pickLatest = undefined; sampleTile = undefined;
  }
  /** Lifting the eyedropper: the sampled color goes to the tool it was armed from, which is active again. */
  function finishPick(color: string | undefined) {
    const target = picking?.target ?? 'brush', back = picking?.back ?? target;
    picking = undefined;
    if (color) { setPaletteColor(target, color); notice = `picked ${color}.`; }
    else notice = 'nothing to pick there.';
    if (target === 'brush') ensureSlot();
    // Armed from the bucket, the color goes to the brush, which the bucket fills with; the bucket stays in hand.
    if (editor.state.tool !== back) editor.setState({ tool: back });
    syncInputOptions();
  }
  async function chooseTool(next: CanvasTool) {
    input.interrupt();
    const wasPicking = !!picking;
    picking = undefined;
    if (next === 'eyedropper') {
      // Pressing the eyedropper again puts it away.
      if (wasPicking) { syncInputOptions(); return; }
      if (!editor.activeLayer) { notice = 'folders have no drawing tools. choose a layer to draw on.'; return; }
      if (!await finishTransform()) return;
      panTool = false;
      const current = editor.state.tool;
      picking = { target: isPaintTool(current) ? current : 'brush', down: false, back: current === 'fill' ? 'fill' : undefined };
      syncInputOptions(); return;
    }
    // Folders have no brush or eraser: they are drawn from their layers.
    if ((next === 'brush' || next === 'eraser' || next === 'fill' || isPaintTool(next)) && !editor.activeLayer) { notice = 'folders have no drawing tools. choose a layer to draw on.'; return; }
    if (next === 'brush') ensureSlot();
    if (isPaintTool(next) && paintPalette[next] !== undefined) applyColor(next, paletteColors[paintPalette[next]!]);
    // Re-selecting the active brush/eraser opens its panel; coming back from pan/transform only switches.
    const reselect = !wasPicking && !panTool && !transformTool && next === editor.state.tool;
    if (next === 'transform') {
      if (transformTool) return;
      panTool = false; rulerEditing = false;
      if (!editor.beginTransformSession(allCanvas)) { notice = allCanvas ? 'the canvas is empty.' : 'nothing to transform on this layer.'; return; }
      transformTool = true; notice = ''; redraw(); return;
    }
    if (!await finishTransform()) return;
    if (next === 'pan') { panTool = !panTool; syncInputOptions(); return; }
    panTool = false;
    if (reselect && (next === 'lasso' || next === 'fill')) {
      // Pressing Lasso or the bucket again puts it away: back to the last brush or eraser (any selection stays).
      editor.setState({ tool: lastPaintTool });
    } else if (reselect && (next === 'brush' || next === 'eraser')) {
      usingTools = true; void (next === 'brush' ? brushMenu : eraserMenu)?.enter();
    } else if (reselect && isPaintTool(next)) {
      usingTools = true; void paintMenus[next]?.enter();
    } else {
      editor.setState({ tool: next });
    }
    syncInputOptions();
  }
  async function toggleAllCanvas() {
    if (!transformTool) { allCanvas = !allCanvas; return; }
    if (!await finishTransform()) return;
    allCanvas = !allCanvas;
    await chooseTool('transform');
  }
  /** The transform tool snaps; ⌘ or Ctrl tapped alone switches that, and held gives the opposite. */
  let snapping = $state<boolean>(true), inverted = $state<boolean>(false);
  const snaps = $derived(snapping !== inverted), snapKey = new SnapKey({ hold: (held) => { inverted = held; }, toggle: () => { if (transformTool) snapping = !snapping; } });
  onMount(() => snapKey.watch());
  /** Everything the transform toolbar does is worked out from the quad, so the angle also follows its handles. */
  const angle = $derived(read(selectionVersion, viewVersion, revision, editor.transform ? quadAngle(editor.transform.quad) : 0));
  function reshape(change: (quad: Quad, from: Rect) => Quad) {
    if (!editor.transform || gesture) return;
    editor.setTransformQuad(change(editor.transform.quad, editor.transform.from)); redraw();
  }
  /** Escape keeps the result. While it asks about content outside the canvas, Escape goes on transforming. */
  async function leaveTransform() {
    if (outsidePrompt) { outsidePrompt.resolve(undefined); return; }
    if (await finishTransform()) { syncInputOptions(); await tick(); focusToolbar(); }
  }

  /** The bucket fills in the brush's color and opacity, as the brush would paint. */
  function bucket(at: [number, number]) {
    ensureSlot();
    const result = editor.fillAt(at[0], at[1]);
    if (result === 'filled') gestureCount++;
    else if (result === 'open') notice = 'the area runs off the canvas. close it with lines to fill it on a vector layer.';
    else if (result === 'locked') notice = !editor.activeLayer ? 'a folder is selected. choose a layer to fill on.' : 'this layer is hidden, locked or missing.';
    else notice = 'nothing to fill there.';
  }
  function toggleFlip() {
    input.interrupt();
    flipped = !flipped; view.mirrored = flipped;
    notice = flipped ? 'showing the drawing flipped. the file is unchanged.' : 'showing the drawing as it is.';
    redraw();
  }
  function toggleRuler() { input.interrupt(); rulerTool?.toggle(); }

  function zoomBy(factor: number) { if (page) { pageZoom(pageRatio * factor); return; } view.zoomAt(view.zoom * factor); redraw(); }
  function fit() { if (page) { pageZoom(1); return; } view.fit(); redraw(); }

  // ------------------------------------------------------------------ page mode
  // The page fills the width at zoom 1 (its natural size); `pageRatio` zooms out from there. Scrolling is
  // the scroller's own: the canvas stays put (sticky) while the view follows the scroll position.
  let scroller = $state<HTMLDivElement>(), pageRatio = $state(1), trackHeight = $state(0), visibleHeight = $state(0);
  const PAGE_MIN = 0.25, PAGE_SNAP = 0.92;
  /** One more page below the lowest stroke, as SVG pages always had. */
  const pageStep = () => editor.width / 2;
  function fitPage() {
    if (!page) return;
    let bottom = 0;
    for (const layer of editor.layers) { const box = layer.vector?.bounds(); if (box) bottom = Math.max(bottom, box.y + box.height); }
    const height = Math.ceil(bottom + pageStep());
    // Grow while drawing; shrink only between gestures, so the page does not jump under the pen.
    if (height > editor.height || (!gesture && height !== editor.height)) { editor.resizeCanvas(editor.width, height); view.contentHeight = height; syncPage(); }
  }
  function syncPage() {
    if (!page || !viewport || !scroller) return;
    view.zoom = viewport.clientWidth / editor.width * pageRatio;
    view.panX = 0; view.panY = -scroller.scrollTop;
    trackHeight = Math.ceil(editor.height * view.zoom);
    visibleHeight = scroller.clientHeight;
  }
  /** Zoom the page, keeping the document row under `anchor` (viewport y) in place; near full width it snaps back to it. */
  /** Zoom the page, keeping page row `row` (by default the one under `anchor`) at screen height `anchor`. */
  function pageZoom(ratio: number, anchor = (viewport?.clientHeight ?? 0) / 2, row = (anchor - view.panY) / view.zoom) {
    if (!scroller || !Number.isFinite(ratio)) return;
    pageRatio = ratio >= PAGE_SNAP ? 1 : Math.max(PAGE_MIN, ratio);
    syncPage();
    const top = Math.max(0, row * view.zoom - anchor);
    void tick().then(() => { if (scroller) scroller.scrollTop = top; syncPage(); redraw(); });
    redraw();
  }
  function followTheme() {
    if (!page || !viewport) return;
    const style = getComputedStyle(viewport);
    editor.ink = style.color;
    renderer?.setOptions?.({ pageColor: getComputedStyle(scroller ?? viewport).backgroundColor });
    redraw();
  }
  function clearSelection() { if (editor.clearSelection()) gestureCount++; }
  export function focusToolbar() { usingTools = true; toolbar?.focus({ preventScroll: true }); }
  export function resumeEditing() { usingTools = false; viewport?.focus({ preventScroll: true }); }

  // ------------------------------------------------------------------ brush slots
  // Each slot is its own brush (color, type, size, opacity), kept on this device. The active slot follows
  // every change to the brush, and choosing a slot puts its brush back. Brush choices are saved in visual
  // documents, so the slot is applied when the brush is first used, not on open (opening stays clean).
  const slotCount = $derived(brushSlotSettings.count);
  const store = brushSlots();
  const slots = $derived(store.slots), activeSlot = $derived(store.active);
  let slotApplied = false;
  /** A slot's unset fields (a slot never configured) keep the drawing's current brush, size and opacity. */
  function applySlot(index: number) {
    const slot = slots[index], brush = slot.brush ? editor.brushes.get(slot.brush) : undefined;
    const reference = brush && !brush.eraser ? slot.brush : undefined;
    slotApplied = true;
    const patch: Partial<typeof editor.state> = {};
    const color = paletteColors[slot.palette ?? index] ?? slot.color;
    if (editor.state.color !== color) patch.color = color;
    if (slot.brush !== undefined && editor.state.brush !== reference) patch.brush = reference;
    if (slot.size !== undefined && editor.state.brushSize !== slot.size) patch.brushSize = slot.size;
    if (slot.opacity !== undefined && editor.state.brushOpacity !== slot.opacity) patch.brushOpacity = slot.opacity;
    if (!Object.keys(patch).length) return;
    if (reference && brush && !editor.doc.brushes.includes(reference)) editor.addBrush(reference, brush, true);
    editor.setState(patch);
  }
  function ensureSlot() {
    if (activeSlot >= slotCount) store.active = 0;
    if (!slotApplied) applySlot(store.active);
  }
  function chooseSlot(index: number) {
    if (index !== activeSlot && editor.activeLayer) {
      input.interrupt(); store.active = index; applySlot(index); saveBrushSlots();
      if (tool === 'brush') { syncInputOptions(); return; }
    }
    // The chosen slot again opens its settings; from another tool it switches to the brush.
    void chooseTool('brush');
  }
  // Another open drawing switched slots: this one follows when its brush is next used.
  $effect(() => { void store.active; slotApplied = false; });
  $effect(() => { void stateVersion; untrack(() => {
    if (!slotApplied) return;
    const state = editor.state, slot = slots[activeSlot];
    const next: BrushSlot = { color: state.color, palette: slot.palette, brush: state.brush, size: state.brushSize, opacity: state.brushOpacity };
    if (slot.color === next.color && slot.brush === next.brush && slot.size === next.size && slot.opacity === next.opacity) return;
    store.slots[activeSlot] = next; saveBrushSlots();
  }); });

  // ------------------------------------------------------------------ palette
  // One palette slot is always selected per tool (each brush slot, line, shape): the tool draws in
  // that slot's color, and the color setter changes the slot (so every tool on it follows).
  type ColorTool = 'brush' | PaintTool;
  /** The tool's palette slot; a line or shape not yet put on one uses the slot holding its color, or none (-1). */
  const paletteOf = (target: ColorTool) => target === 'brush' ? slots[activeSlot]?.palette ?? activeSlot
    : paintPalette[target] ?? paletteColors.indexOf(editor.paint(target).color);
  function applyColor(target: ColorTool, color: string) {
    if (target === 'brush') { if (editor.state.color !== color) editor.setState({ color }); }
    else if (editor.paint(target).color !== color) editor.setPaint(target, { color });
  }
  function selectPalette(target: ColorTool, index: number) {
    if (target === 'brush') { ensureSlot(); store.slots[activeSlot] = { ...store.slots[activeSlot], palette: index }; saveBrushSlots(); }
    else setPaintPalette(target, index);
    applyColor(target, paletteColors[index]);
  }
  function setPaletteColor(target: ColorTool, color: string) {
    if (target === 'brush') ensureSlot();
    const index = paletteOf(target), next = [...paletteColors];
    // Not on a slot yet (its own default color): the setter changes only the tool's color.
    if (index < 0) { applyColor(target, color); return; }
    if (target !== 'brush' && paintPalette[target] === undefined) setPaintPalette(target, index);
    next[index] = color;
    editor.setConfig({ palette: next });
    applyColor(target, color);
  }
  /** A layer effect's color: palette slots and the setter change the effect, not the palette. */
  const effectColor = (value: string) => value === INK ? inkPreview : value;

  // ------------------------------------------------------------------ brush & eraser panels
  const brushRef = $derived(read(stateVersion, editor.state.brush)), eraserRef = $derived(read(stateVersion, editor.state.eraser));
  const currentBrush = $derived(read(stateVersion, editor.currentBrush)), currentEraser = $derived(read(stateVersion, editor.currentEraser));
  // Keyflow sliders bind plain numbers; mirror them into the document state both ways.
  let penSize = $state(editor.brushSize('brush')), eraserSize = $state(editor.brushSize('eraser'));
  let penOpacity = $state(Math.round((editor.state.brushOpacity ?? editor.currentBrush.opacity) * 100));
  $effect(() => { void stateVersion; untrack(() => {
    penSize = editor.brushSize('brush'); eraserSize = editor.brushSize('eraser');
    penOpacity = Math.round((editor.state.brushOpacity ?? editor.currentBrush.opacity) * 100);
  }); });
  $effect(() => { const size = penSize; untrack(() => { if (size !== editor.brushSize('brush')) editor.setState({ brushSize: size }); }); });
  $effect(() => { const size = eraserSize; untrack(() => { if (size !== editor.brushSize('eraser')) editor.setState({ eraserSize: size }); }); });
  $effect(() => { const value = penOpacity / 100; untrack(() => { if (Math.abs(value - (editor.state.brushOpacity ?? editor.currentBrush.opacity)) > 1e-6) editor.setState({ brushOpacity: value }); }); });
  // ------------------------------------------------------------------ line and shape panels
  let paintMenus = $state<Partial<Record<PaintTool, ToolPaneController>>>({});
  const paints = $derived(read(stateVersion, Object.fromEntries(PAINT_TOOLS.map((kind) => [kind, editor.paint(kind)])) as Record<PaintTool, ReturnType<VisualEditor['paint']>>));
  const eyedropperSource = $derived(read(stateVersion, editor.state.eyedropper ?? 'all'));
  const inkPreview = $derived(read(stateVersion, viewVersion, editor.ink));
  /** The eyedropper shows the color under the pointer only while sampling; otherwise its glass is hollow. */
  const eyedropperColor = $derived(picking?.down && picking.color ? (picking.color === INK ? inkPreview : picking.color) : undefined);
  const shapeKind = $derived(read(stateVersion, editor.state.shape ?? 'rectangle') as ShapeKind);
  const shapeFill = $derived(read(stateVersion, !!editor.state.shapeFill));
  function chooseBrush(kind: 'brush' | 'eraser', reference: string) {
    const brush = editor.brushes.get(reference);
    if (!brush) return;
    if (!editor.doc.brushes.includes(reference)) editor.addBrush(reference, brush, true);
    editor.setState(kind === 'eraser' ? { eraser: reference, eraserSize: brush.size } : { brush: reference, brushSize: brush.size, brushOpacity: brush.opacity });
  }
  let brushEdited = $state(false), brushBusy = $state(false);
  function editBrush(kind: 'brush' | 'eraser', patch: Partial<Brush>) {
    const current = kind === 'eraser' ? currentEraser : currentBrush;
    let reference = kind === 'eraser' ? eraserRef : brushRef;
    if (!reference) {
      // A built-in default with no brush file (e.g. plain images): edit an in-memory copy.
      reference = `builtin:${current.name}`;
      editor.setState(kind === 'eraser' ? { eraser: reference } : { brush: reference });
    }
    editor.addBrush(reference, sanitizeBrush({ ...current, ...patch }), editor.doc.brushes.includes(reference));
    brushEdited = !reference.startsWith('builtin:');
  }
  async function saveBrushFile(kind: 'brush' | 'eraser') {
    const reference = kind === 'eraser' ? eraserRef : brushRef;
    if (!library || !reference) return;
    brushBusy = true;
    try { await library.save(reference, kind === 'eraser' ? currentEraser : currentBrush); brushEdited = false; notice = 'saved brush file.'; }
    catch (cause) { error = cause; } finally { brushBusy = false; }
  }
  let importKind: 'brush' | 'eraser' = 'brush';
  async function importBrush(file: File) {
    if (!library) return;
    brushBusy = true;
    try {
      const imported = await library.import(file);
      editor.addBrush(imported.reference, imported.brush, true);
      chooseBrush(imported.brush.eraser ? 'eraser' : importKind, imported.reference);
      notice = `imported ${imported.brush.name}.`;
    } catch (cause) { error = cause; } finally { brushBusy = false; }
  }
  const shortName = (brush: Brush) => brush.name.replace(/^[a-z]\)\s*/, '');

  // ------------------------------------------------------------------ layers
  const kindLabel = (kind: string) => kind === 'vector' ? 'vector' : kind === 'folder' ? 'folder' : 'raster';
  function layerAction(action: () => unknown) { input.interrupt(); action(); redraw(); }
  /**
   * The layer view shows the drawing in the bottom right quarter: the same view at half size about its middle, so
   * nothing that was in sight is lost. Closing it undoes that, keeping any zoom or pan made meanwhile.
   */
  function scaleView(factor: number) {
    const { zoom, panX, panY, viewportWidth, viewportHeight } = view;
    void tick().then(() => {
      if (!viewport || !renderer) return;
      const width = viewport.clientWidth, height = viewport.clientHeight;
      if (width < 2 || height < 2) return;
      renderer.resize(width, height, devicePixelRatio || 1);
      view.anchor((viewportWidth / 2 - panX) / zoom, (viewportHeight / 2 - panY) / zoom, width / 2, height / 2, zoom * factor);
      redraw();
    });
  }
  function openLayerView() {
    layerViewOpen = true;
    scaleView(1 / 2);
  }
  function closeLayerView() {
    layerViewOpen = false;
    cancelEffect();
    resumeEditing();
    scaleView(2);
  }
  // The single layer beside the drawing is shown in the same view, so the two line up.
  $effect(() => {
    void viewVersion;
    if (!layerViewOpen) return;
    layerView.zoom = view.zoom; layerView.panX = view.panX; layerView.panY = view.panY;
    layerRenderer?.request();
  });
  $effect(() => {
    if (!layerViewOpen || !layerCanvas || !layerViewport) return;
    const previewCanvas = layerCanvas, previewViewport = layerViewport;
    const preview = layerRenderer = new CanvasRenderer(previewCanvas, editor, layerView, {
      nodes: () => editor.activeNode ? [editor.activeNode] : []
    });
    const resize = new ResizeObserver(() => {
      const width = previewViewport.clientWidth, height = previewViewport.clientHeight;
      preview.resize(width, height, devicePixelRatio || 1);
      layerView.zoom = view.zoom; layerView.panX = view.panX; layerView.panY = view.panY; preview.request();
    });
    resize.observe(previewViewport);
    Object.assign(previewViewport, { visualEditor: editor, visualView: layerView });
    return () => { resize.disconnect(); preview.destroy(); if (layerRenderer === preview) layerRenderer = undefined; };
  });
  let layerOpacity = $state(100);
  $effect(() => { void layersVersion; void revision; untrack(() => { layerOpacity = Math.round((editor.activeNode?.entry.opacity ?? 1) * 100); }); });
  $effect(() => { const value = layerOpacity / 100; untrack(() => {
    const node = editor.activeNode;
    if (node && Math.abs(node.entry.opacity - value) > 1e-6 && !editor.busy) { editor.updateLayer(node.id, { opacity: value }); redraw(); }
  }); });
  /** The layer tree for Keyflow's tree editor: the top of the stack first, as the layers are drawn. */
  interface LayerTreeNode extends TreeNode { node: LayerNode; children?: LayerTreeNode[] }
  const buildLayerTree = (node: LayerNode): LayerTreeNode => isFolder(node)
    ? { id: node.id, node, folded: !!node.entry.folded, children: [...node.children].reverse().map(buildLayerTree) }
    : { id: node.id, node };
  const layerTree = $derived(read(layersVersion, revision, buildLayerTree(editor.top)));
  const layerName = ({ node }: LayerTreeNode) => node.id === ROOT_ID ? 'root'
    : `${nodeName(node)}${documentMode ? ` · ${kindLabel(node.entry.kind)}` : isFolder(node) ? ' · folder' : ''}${!isFolder(node) && node.missing ? ' (missing)' : ''}${node.entry.visible ? '' : ' (hidden)'}`;
  let nameKey = $state(0);
  /** The tree editor's move tool is in hand; it owns Escape until it is put down. */
  let layerMoving = $state(false);
  /** Up is toward the top of the stack; out lands just above the folder; relocate puts the layer at the top of its new folder. */
  const moveLayerNode = (id: string, move: TreeMove) => layerAction(() => move === 'up' ? editor.moveLayer(id, 1) : move === 'down' ? editor.moveLayer(id, -1)
    : move === 'out' ? editor.defolder(id) : editor.relocate(id, move.into === ROOT_ID ? undefined : move.into));

  // ------------------------------------------------------------------ layer effects
  // Visual documents keep live effects in the main file: each is edited with its own sliders and an
  // automatic preview, and saved on confirm. Flat images (ORA) cannot store effects, so there the
  // previewed effect is written into the layer's pixels on apply.
  const effectChoices: { id: LayerEffectKind; label: string }[] = [{ id: 'blur', label: 'blur' }, { id: 'stroke', label: 'stroke' }, { id: 'shadow', label: 'shadow' }, { id: 'color', label: 'color correction' }];
  const effectName = (kind: LayerEffectKind) => effectChoices.find((choice) => choice.id === kind)!.label;
  /** The effect being edited: its kind, and its index in the node's list (undefined while adding). */
  let effectKind = $state<LayerEffectKind>(), effectIndex = $state<number>(), effectNode: string | undefined, effectTimer: ReturnType<typeof setTimeout> | undefined;
  const fx = $state({
    blur: { radius: 8 },
    stroke: { width: 4, opacity: 100, color: '#000000' },
    shadow: { x: 8, y: 8, blur: 8, opacity: 50, color: '#000000' },
    color: { brightness: 0, contrast: 0, saturation: 0, hue: 0 }
  });
  const currentEffect = $derived.by((): LayerEffect | undefined => {
    switch (effectKind) {
      case 'blur': return { kind: 'blur', radius: fx.blur.radius };
      case 'stroke': return { kind: 'stroke', width: fx.stroke.width, color: fx.stroke.color, opacity: fx.stroke.opacity / 100 };
      case 'shadow': return { kind: 'shadow', x: fx.shadow.x, y: fx.shadow.y, blur: fx.shadow.blur, color: fx.shadow.color, opacity: fx.shadow.opacity / 100 };
      case 'color': return { kind: 'color', ...fx.color };
      default: return undefined;
    }
  });
  const nodeEffects = $derived(activeEntry?.effects ?? []);
  const effectsAvailable = $derived(documentMode ? !!activeNode && !rootActive : !!activeLayer?.raster && !activeLayer.missing);
  /** Load an effect's values into the sliders. */
  function loadEffect(effect: LayerEffect) {
    if (effect.kind === 'blur') fx.blur.radius = effect.radius;
    else if (effect.kind === 'stroke') Object.assign(fx.stroke, { width: effect.width, color: effect.color, opacity: Math.round(effect.opacity * 100) });
    else if (effect.kind === 'shadow') Object.assign(fx.shadow, { x: effect.x, y: effect.y, blur: effect.blur, color: effect.color, opacity: Math.round(effect.opacity * 100) });
    else Object.assign(fx.color, { brightness: effect.brightness, contrast: effect.contrast, saturation: effect.saturation, hue: effect.hue });
  }
  function editEffect(index: number) { const effect = nodeEffects[index]; if (!effect) return; loadEffect(effect); effectIndex = index; effectKind = effect.kind; }
  /** The node's effect list with the edited effect in place (or appended). */
  function editedEffects(node: LayerNode, effect: LayerEffect) {
    if (!documentMode) return [effect];
    const list = [...(node.entry.effects ?? [])];
    if (effectIndex !== undefined && effectIndex < list.length) list[effectIndex] = effect; else list.push(effect);
    return list;
  }
  /** Recompute the preview shortly after the last change, so dragging a slider stays responsive. */
  function previewEffect() {
    clearTimeout(effectTimer);
    effectTimer = setTimeout(() => {
      const node = editor.activeNode, effect = currentEffect;
      if (effectNode && effectNode !== node?.id) editor.previewEffects(effectNode);
      effectNode = node?.id;
      if (node && effect) editor.previewEffects(node.id, editedEffects(node, effect));
    }, 60);
  }
  $effect(() => { void currentEffect; void activeId; untrack(() => { if (effectKind) previewEffect(); }); });
  // Switching layers ends an edit: its index belongs to the previous layer.
  let effectFor = '';
  $effect(() => { const id = activeId; untrack(() => { if (id !== effectFor) { effectFor = id; if (effectKind) cancelEffect(); } }); });
  function cancelEffect() {
    clearTimeout(effectTimer);
    if (effectNode) editor.previewEffects(effectNode);
    effectKind = undefined; effectIndex = undefined; effectNode = undefined;
  }
  function confirmEffect() {
    const node = editor.activeNode, effect = currentEffect;
    clearTimeout(effectTimer);
    if (effectNode) editor.previewEffects(effectNode);
    if (node && effect) {
      const effects = editedEffects(node, effect);
      layerAction(() => documentMode ? editor.updateLayer(node.id, { effects }) : editor.applyEffect(node.id, effect));
    }
    effectKind = undefined; effectIndex = undefined; effectNode = undefined;
  }
  function removeEffect(index: number) {
    const node = editor.activeNode;
    if (!node) return;
    cancelEffect();
    layerAction(() => editor.updateLayer(node.id, { effects: (node.entry.effects ?? []).filter((_, i) => i !== index) }));
  }

  // ------------------------------------------------------------------ saving
  function schedule() {
    clearTimeout(timer);
    // Never autosave mid-transform: saving would commit the session.
    if (!active || !dirty || gesture || saving || publishing || waitingForPermission || editor.transform) return;
    timer = setTimeout(() => { void save(false, false); }, Math.max(0, lastSave + autosaveMs - Date.now()));
  }
  async function snapshot(requestWrite: boolean) {
    if (!editor.dirty) return;
    await onSave(requestWrite);
    if (onCommit) githubPending = true;
    waitingForPermission = false; lastSave = Date.now();
  }
  let saved: Promise<boolean> | undefined;
  /** `final`: this save ends editing (exit or leaving), so `onFinish` follows it. */
  async function save(exit = false, requestWrite = true, publish = true, final = exit): Promise<boolean> {
    // Exiting or leaving during an autosave waits for it, then saves what changed since.
    if (saving && final && saved) { await saved; return save(exit, requestWrite, publish, final); }
    if (saving || publishing || gesture) return false;
    const run = saveNow(exit, requestWrite, publish, final);
    saved = run;
    try { return await run; } finally { if (saved === run) saved = undefined; }
  }
  async function saveNow(exit: boolean, requestWrite: boolean, publish: boolean, final: boolean) {
    if (exit || requestWrite) { if (!await finishTransform()) return false; }
    else if (editor.transform) return false;
    saving = true; error = undefined; clearTimeout(timer);
    try {
      if (onCommit) await withDraft(() => snapshot(requestWrite)); else await snapshot(requestWrite);
      if (final) await onFinish?.().catch((cause) => console.warn('notework: could not refresh the drawing preview.', cause));
      if (exit && onCommit && publish && githubPending) { publishing = true; await onCommit(); githubPending = false; }
      if (exit) await onExit?.();
      refreshDirty();
      return !dirty;
    } catch (cause) {
      lastSave = Date.now();
      if (cause instanceof WritePermissionRequired) waitingForPermission = true;
      else if (!(cause instanceof GitHubEditCancelled)) error = cause;
      return false;
    } finally { saving = false; publishing = false; refreshDirty(); schedule(); }
  }
  export async function saveForNavigation(publish = true) {
    if (editor.transform) editor.commitTransformSession(true);
    transformTool = false;
    if (!await save(false, false, false, true)) return false;
    if (publish && onCommit) { try { await onCommit(); githubPending = false; } catch (cause) { error = cause; return false; } }
    return true;
  }

  // ------------------------------------------------------------------ lifecycle
  onMount(() => {
    active = true; githubPending = initialDraft; lastSave = Date.now();
    view.minimumVisible = min_box.value;
    renderer = new CanvasRenderer(canvas!, editor, view, { page });
    let initialized = false;
    const resize = new ResizeObserver(() => {
      if (!viewport) return;
      const width = viewport.clientWidth, height = viewport.clientHeight;
      if (width !== view.viewportWidth || height !== view.viewportHeight) input.interrupt();
      renderer!.resize(width, height, devicePixelRatio || 1);
      if (page) {
        syncPage();
        if (!initialized && width > 1 && height > 1) {
          initialized = true; fitPage(); followTheme();
          // Open at the requested point (a search hit), a third of the way down the screen.
          // Wait for the track to take its height, or the scroll is clamped to the empty page.
          const point = initialPoint;
          if (point && scroller) void tick().then(() => { if (!scroller) return; scroller.scrollTop = Math.max(0, point[1] * view.zoom - scroller.clientHeight / 3); syncPage(); redraw(); });
        }
      } else if (!initialized && width > 1 && height > 1) { initialized = true; view.fit(); }
      redraw();
    });
    resize.observe(viewport!);
    if (scroller) resize.observe(scroller);
    const theme = new MutationObserver(followTheme), scheme = matchMedia('(prefers-color-scheme: dark)');
    if (page) { theme.observe(document.documentElement, { attributes: true }); scheme.addEventListener('change', followTheme); }
    const keys = (event: KeyboardEvent) => {
      if ($active_input_frame !== frame) return;
      const modal = shortcutScope.dialog, target = event.target;
      if (modal && (!modal.contains(toolbar!) || !(target instanceof Node) || !toolbar?.closest('.image-editor')?.contains(target))) return;
      if (event.isComposing || event.altKey || (target instanceof HTMLElement && (target.isContentEditable || target.matches('input,textarea,select')))) return;
      const key = event.key.toLowerCase(), primary = event.ctrlKey || event.metaKey;
      if (primary && ['s', 'b'].includes(key)) {
        event.preventDefault(); event.stopImmediatePropagation(); if (event.repeat) return;
        if (key === 's') void save(); else void chooseTool('brush');
      } else if (key === 'escape' && !usingTools && !transformTool) { event.preventDefault(); input.reset(); editor.deselect(); trace = []; focusToolbar(); }
      else if ((key === 'delete' || key === 'backspace') && editor.selection) { event.preventDefault(); clearSelection(); }
      else if (key === ' ' && document.activeElement === viewport) { event.preventDefault(); space = true; syncInputOptions(); }
    };
    const release = (event: KeyboardEvent) => { if (event.key === ' ') { space = false; syncInputOptions(); } };
    const blur = () => { space = false; input.interrupt(); };
    const unload = (event: BeforeUnloadEvent) => { if (editor.dirty || gesture || publishing || editor.transform) { event.preventDefault(); event.returnValue = ''; } };
    const move = (event: PointerEvent) => pointer(event, 'move'), up = (event: PointerEvent) => pointer(event, 'up'), cancel = (event: PointerEvent) => pointer(event, 'cancel');
    const wheel = (event: WheelEvent) => {
      const rect = viewport!.getBoundingClientRect();
      if (page) {
        // A page scrolls natively; Ctrl/Cmd + wheel (and trackpad pinch) zooms it.
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault(); input.interrupt();
        pageZoom(pageRatio * Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * .01), event.clientY - rect.top);
        return;
      }
      event.preventDefault(); input.interrupt();
      if (event.ctrlKey || event.metaKey || !event.shiftKey) view.zoomAt(view.zoom * Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * .01), view.mirrorX(event.clientX - rect.left), event.clientY - rect.top);
      else view.panBy(flipped ? event.deltaX : -event.deltaX, -event.deltaY);
      redraw();
    };
    // Right button pans: keep the context menu away from the canvas.
    const contextMenu = (event: MouseEvent) => event.preventDefault();
    // Two/three-finger taps undo/redo. Read from touch events (as on iPad), ignoring palms near pen input.
    let touchTap: { count: number; start: number; points: Map<number, [number, number]>; moved: boolean } | undefined;
    const hasStylusTouch = (event: TouchEvent) => [...event.touches, ...event.changedTouches]
      .some((touch) => (touch as Touch & { touchType?: string }).touchType === 'stylus');
    const touchStart = (event: TouchEvent) => {
      if (Date.now() - lastPenAt < 500) { touchTap = undefined; return; }
      const fingers = [...event.touches].filter((touch) => (touch as Touch & { touchType?: string }).touchType !== 'stylus');
      if (fingers.length >= 2) touchTap = { count: Math.max(touchTap?.count ?? 0, fingers.length), start: touchTap?.start ?? performance.now(),
        points: new Map(fingers.map((touch) => [touch.identifier, [touch.clientX, touch.clientY]])), moved: touchTap?.moved ?? false };
    };
    const touchMove = (event: TouchEvent) => {
      // iPad Safari can expose Apple Pencil as a TouchEvent even when Pointer Events
      // are also available. Cancel only that legacy path so a finger still scrolls
      // natively when physical-stylus-only mode gives this page touch-action: pan-y.
      if (hasStylusTouch(event)) { event.preventDefault(); touchTap = undefined; return; }
      if (!touchTap) return;
      for (const touch of event.touches) { const origin = touchTap.points.get(touch.identifier); if (origin && Math.hypot(touch.clientX - origin[0], touch.clientY - origin[1]) > 8) touchTap.moved = true; }
    };
    const touchEnd = (event: TouchEvent) => {
      if (event.touches.length) return;
      const tap = touchTap; touchTap = undefined;
      if (!tap || tap.moved || performance.now() - tap.start >= 300 || Date.now() - lastPenAt < 500) return;
      input.interrupt(false);
      if (tap.count === 2) undo(); else if (tap.count === 3) redo();
    };
    const touchCancel = () => { touchTap = undefined; };
    viewport?.addEventListener('touchstart', touchStart, { passive: true }); viewport?.addEventListener('touchmove', touchMove, { passive: false });
    viewport?.addEventListener('touchend', touchEnd, { passive: true }); viewport?.addEventListener('touchcancel', touchCancel, { passive: true });
    viewport?.addEventListener('contextmenu', contextMenu);
    window.addEventListener('keydown', keys, true); window.addEventListener('keyup', release, true);
    window.addEventListener('pointermove', move, { capture: true, passive: false }); window.addEventListener('pointerup', up, true); window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('blur', blur); window.addEventListener('beforeunload', unload);
    viewport?.addEventListener('wheel', wheel, { passive: false });
    refreshDirty();
    // Test and automation hook: the engine behind this canvas.
    Object.assign(viewport!, { visualEditor: editor, visualView: view });
    return () => {
      active = false; clearTimeout(timer); resize.disconnect();
      if (contentFrame !== undefined) cancelAnimationFrame(contentFrame);
      if (referenceFrame !== undefined) cancelAnimationFrame(referenceFrame); theme.disconnect(); scheme.removeEventListener('change', followTheme); off(); renderer?.destroy();
      window.removeEventListener('keydown', keys, true); window.removeEventListener('keyup', release, true);
      window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('blur', blur); window.removeEventListener('beforeunload', unload);
      viewport?.removeEventListener('wheel', wheel); viewport?.removeEventListener('contextmenu', contextMenu);
      viewport?.removeEventListener('touchstart', touchStart); viewport?.removeEventListener('touchmove', touchMove);
      viewport?.removeEventListener('touchend', touchEnd); viewport?.removeEventListener('touchcancel', touchCancel);
    };
  });
  $effect(() => { void autosaveMs; void revision; if (active) schedule(); });
  $effect(() => { void stylusOnly; syncInputOptions(); });

  const selectionBox = $derived(read(selectionVersion, viewVersion, editor.floating?.box ?? selection?.rect));
  const quad = $derived(read(selectionVersion, viewVersion, revision, transformTool ? editor.transform?.quad : undefined));
  // Overlays follow the canvas, mirrored with it.
  const transformStyle = $derived(read(viewVersion, flipped ? `translate(${view.viewportWidth - view.panX}px,${view.panY}px) scale(${-view.zoom},${view.zoom})` : `translate(${view.panX}px,${view.panY}px) scale(${view.zoom})`));
  const handle = $derived(read(viewVersion, 7 / view.zoom));
</script>

{#snippet effectSlider(label: string, get: () => number, set: (value: number) => void, min: number, max: number, unit = '', speed = 50)}
  <span class="pair"><span class="stream-label">{label}</span><NumberBox resizePause bind:value={get, set} {min} {max} step={1} width="5ch" label={`${label} value`} format={(value) => `${value}${unit}`} /></span>
  <HorizontalSlider bind:value={get, set} {min} {max} step={1} {speed} {label} />
{/snippet}
{#snippet effectSettings(kind: LayerEffectKind)}
  {#if kind === 'blur'}
    {@render effectSlider('blur radius', () => fx.blur.radius, (v) => fx.blur.radius = v, 1, 200, ' px', 60)}
  {:else if kind === 'stroke'}
    {@render effectSlider('stroke width', () => fx.stroke.width, (v) => fx.stroke.width = v, 1, 100, ' px')}
    {@render effectSlider('stroke opacity', () => fx.stroke.opacity, (v) => fx.stroke.opacity = v, 1, 100, '%')}
    <span class="stream-break" aria-hidden="true"></span>
    <ColorPalette value={fx.stroke.color} selected={paletteColors.indexOf(fx.stroke.color)} palette={paletteColors} recent={recentColors} {inkPreview} ink={page ? INK : undefined}
      onselect={(index) => fx.stroke.color = effectColor(paletteColors[index])} onset={(value) => fx.stroke.color = effectColor(value)} />
  {:else if kind === 'shadow'}
    {@render effectSlider('shadow x', () => fx.shadow.x, (v) => fx.shadow.x = v, -200, 200, ' px', 80)}
    {@render effectSlider('shadow y', () => fx.shadow.y, (v) => fx.shadow.y = v, -200, 200, ' px', 80)}
    {@render effectSlider('shadow blur', () => fx.shadow.blur, (v) => fx.shadow.blur = v, 0, 200, ' px', 60)}
    {@render effectSlider('shadow opacity', () => fx.shadow.opacity, (v) => fx.shadow.opacity = v, 1, 100, '%')}
    <span class="stream-break" aria-hidden="true"></span>
    <ColorPalette value={fx.shadow.color} selected={paletteColors.indexOf(fx.shadow.color)} palette={paletteColors} recent={recentColors} {inkPreview} ink={page ? INK : undefined}
      onselect={(index) => fx.shadow.color = effectColor(paletteColors[index])} onset={(value) => fx.shadow.color = effectColor(value)} />
  {:else}
    {@render effectSlider('brightness', () => fx.color.brightness, (v) => fx.color.brightness = v, -100, 100, '%')}
    {@render effectSlider('contrast', () => fx.color.contrast, (v) => fx.color.contrast = v, -100, 100, '%')}
    {@render effectSlider('saturation', () => fx.color.saturation, (v) => fx.color.saturation = v, -100, 100, '%')}
    {@render effectSlider('hue', () => fx.color.hue, (v) => fx.color.hue = v, -180, 180, '°', 90)}
  {/if}
{/snippet}
{#snippet brushPanel(kind: 'brush' | 'eraser')}
  {@const brush = kind === 'eraser' ? currentEraser : currentBrush}
  {@const reference = kind === 'eraser' ? eraserRef : brushRef}
  {@const types = brushes.filter(({ brush: item }) => kind === 'eraser' ? item.eraser : !item.eraser).sort((a, b) => a.brush.name.localeCompare(b.brush.name, undefined, { numeric: true }))
    .map((item) => ({ reference: item.reference, name: shortName(item.brush) }))}
  <!-- size and opacity · palette and recent · color setter · brush types · (indented) configure and save -->
  <div class="tool-stream">
    {#if kind === 'brush'}
      <span class="pair"><span class="stream-label">pen size</span><NumberBox resizePause autoSelectAllContent bind:value={penSize} min={1} max={300} step={1} width="4ch" label="pen size value" /></span>
      <HorizontalSlider glide terminal bind:value={penSize} min={1} max={300} step={1} speed={40} label="pen size" />
      <span class="pair"><span class="stream-label">opacity</span><NumberBox resizePause autoSelectAllContent bind:value={penOpacity} min={1} max={100} step={1} width="4ch" label="brush opacity value" format={(value) => `${value}%`} /></span>
      <HorizontalSlider glide terminal bind:value={penOpacity} min={1} max={100} step={1} speed={50} label="brush opacity" />
      <span class="stream-break" aria-hidden="true"></span>
      <ColorPalette glide palette={paletteColors} selected={paletteOf('brush')} recent={recentColors} ink={page ? INK : undefined} {inkPreview}
        onselect={(index) => selectPalette('brush', index)} onset={(value) => setPaletteColor('brush', value)} />
      {@render eyedropperSettings()}
    {:else}
      <span class="pair"><span class="stream-label">eraser size</span><NumberBox resizePause autoSelectAllContent bind:value={eraserSize} min={1} max={500} step={1} width="4ch" label="eraser size value" /></span>
      <HorizontalSlider glide terminal bind:value={eraserSize} min={1} max={500} step={1} speed={60} label="eraser size" />
    {/if}
    <span class="stream-break" aria-hidden="true"></span>
    <BrushTypes {kind} {types} current={reference ?? types.find((type) => type.name === shortName(brush))?.reference} onchoose={(next) => chooseBrush(kind, next)}
      onimport={library ? () => { importKind = kind; brushImport?.click(); } : undefined} importDisabled={brushBusy} />
    <BrushConfigure {brush} name={shortName(brush)} onedit={(patch) => editBrush(kind, patch)}
      onsave={library ? () => { void saveBrushFile(kind); } : undefined} saveDisabled={brushBusy || !brushEdited || !reference || reference.startsWith('builtin:')} />
  </div>
{/snippet}

{#snippet paintPanel(kind: PaintTool)}
  {@const paint = paints[kind]}
  <div class="tool-stream">
    {#if kind === 'shape'}
      <span class="stream-label">shape</span>
      {#each SHAPE_KINDS as shape (shape)}
        <Control glide terminal onclick={() => editor.setState({ shape })} aria-pressed={shapeKind === shape} aria-label={shape}><ToolIcon name={shape} /></Control>
      {/each}
      <!-- Filled shapes are their inside alone; lines have none. -->
      <Control glide onclick={() => editor.setState({ shapeFill: shapeFill ? undefined : true })} aria-pressed={shapeFill && fillable(shapeKind)} disabled={!fillable(shapeKind)}
        aria-label="fill shape" title={fillable(shapeKind) ? `fill · ${shapeFill ? 'on' : 'off'}` : 'lines have no inside to fill'}><ToolIcon name="shape-fill" /></Control>
      <span class="stream-break" aria-hidden="true"></span>
    {/if}
    <span class="pair"><span class="stream-label">{kind} size</span><NumberBox resizePause bind:value={() => paint.size, (size) => editor.setPaint(kind, { size })} min={1} max={300} step={1} width="4ch" label={`${kind} size value`} /></span>
    <HorizontalSlider glide terminal bind:value={() => paint.size, (size) => editor.setPaint(kind, { size })} min={1} max={300} step={1} speed={40} label={`${kind} size`} />
    <span class="pair"><span class="stream-label">opacity</span><NumberBox resizePause bind:value={() => Math.round(paint.opacity * 100), (value) => editor.setPaint(kind, { opacity: value / 100 })} min={1} max={100} step={1} width="4ch" label={`${kind} opacity value`} format={(value: number) => `${value}%`} /></span>
    <HorizontalSlider glide terminal bind:value={() => Math.round(paint.opacity * 100), (value) => editor.setPaint(kind, { opacity: value / 100 })} min={1} max={100} step={1} speed={50} label={`${kind} opacity`} />
    <span class="stream-break" aria-hidden="true"></span>
    <ColorPalette glide palette={paletteColors} selected={paletteOf(kind)} value={paletteOf(kind) < 0 ? paint.color : undefined} recent={recentColors} ink={page ? INK : undefined} {inkPreview}
      onselect={(index) => selectPalette(kind, index)} onset={(value) => setPaletteColor(kind, value)} />
    {@render eyedropperSettings()}
  </div>
{/snippet}
{#snippet eyedropperSettings()}
  <!-- Every drawing tool with a color shares the eyedropper and where it samples. -->
  <span class="stream-break" aria-hidden="true"></span>
  <span class="stream-label">eyedropper samples</span>
  <Control glide onclick={() => editor.setState({ eyedropper: undefined })} aria-pressed={eyedropperSource === 'all'}>all layers</Control>
  <Control glide onclick={() => editor.setState({ eyedropper: 'layer' })} aria-pressed={eyedropperSource === 'layer'}>active layer</Control>
{/snippet}

<!-- Keyflow takes the keys, so the browser does not act on them too. The sheet shows only while the modifier is held. -->
{#if keyed}
  <HoldLayer keys="mod" on_pressed_down={() => snapKey.down()} on_pressed_up={(event) => snapKey.up(event.cancelled)}>
    {#snippet children(held)}
      <section class="shortcut-sheet" class:held aria-label="shortcuts" aria-hidden={!held}>
        <StaticButton keys="z" on_close={undo}>undo</StaticButton>
        <HoldLayer keys="shift"><StaticButton keys="z" on_close={redo}>redo</StaticButton></HoldLayer>
      </section>
    {/snippet}
  </HoldLayer>
{/if}
<div class="visual-bar drawing-bar" class:layer-view-open={layerViewOpen}>
  <div class="editor-controls drawing-controls drawing-tools visual-tools" role="group" aria-label={transformTool ? 'transform tools' : 'drawing toolbar'} tabindex="-1" bind:this={toolbar}
    use:preserveContentFocus={() => !usingTools && document.activeElement === viewport}>
    {#if rulerEditing}
      <RulerBar bind:ruler registered={keyed} onexit={() => { rulerEditing = false; focusToolbar(); }} onhide={() => { rulerTool?.hide(); focusToolbar(); }} />
    {:else if transformTool}
      <TransformTools registered={keyed} {angle} onturn={(to) => reshape((quad) => turnQuad(quad, to))} onsize={(axis, steps) => reshape((quad, from) => growQuad(from, quad, axis, steps, snaps))}
        onmove={(right, down) => reshape((quad) => nudgeQuad(quad, right, down, snaps))} snap={snaps} onsnap={() => { snapping = !snapping; }}
        onreset={() => reshape((_quad, from) => rectQuad(from))}
        onexit={() => { void leaveTransform(); }}>
        <Control onclick={() => { void toggleAllCanvas(); }} aria-pressed={allCanvas}>all canvas</Control>
        {#if outsidePrompt}
          <span class="outside-prompt" role="alertdialog" aria-label="content outside the canvas">keep content moved outside the canvas?</span>
          <Control onclick={() => outsidePrompt?.resolve(true)}>keep outside</Control>
          <Control onclick={() => outsidePrompt?.resolve(false)}>crop to canvas</Control>
          <Control onclick={() => outsidePrompt?.resolve(undefined)}>keep transforming</Control>
        {/if}
      </TransformTools>
    {:else}
    <span class="visual-title" class:page-title={page} class:unsaved={dirty} title={statusText}><BoundedText text={title} limit={16} label={`editing ${title}`} /></span>
    <Control onclick={() => { usingTools = true; void editorMenu?.enter(); }} aria-label="editor" title="editor settings"><ToolIcon name="settings" /></Control>
    {#if onExit}<Control persistent onclick={() => { void save(true); }} disabled={publishing}>exit</Control>{/if}
    {#each slots.slice(0, slotCount) as slot, index (index)}
      {@const label = slotCount > 1 ? `brush ${index + 1}` : 'brush'}
      <Control glide onclick={() => chooseSlot(index)} disabled={folderActive} aria-pressed={tool === 'brush' && activeSlot === index} aria-label={label}
        title={`${label} · ${slot.brush ? shortName(editor.brush(slot.brush)) : shortName(editor.brush())} · choose again for settings`}><SlotIcon color={paletteColors[slot.palette ?? index] ?? slot.color} /></Control>
    {/each}
    {#each TOOLBAR_PAINTS as kind (kind)}
      <Control glide onclick={() => { void chooseTool(kind); }} disabled={folderActive} aria-pressed={tool === kind} aria-label={kind === 'shape' ? `shape (${shapeKind})` : kind}
        title={`${kind === 'shape' ? `shape (${shapeKind}${shapeFill && fillable(shapeKind) ? ', filled' : ''})` : kind} · choose again for settings`}><ToolIcon name={kind === 'shape' ? shapeKind : kind} /></Control>
    {/each}
    <Control glide onclick={() => { void chooseTool('fill'); }} disabled={folderActive} aria-pressed={tool === 'fill'} aria-label="bucket" title="bucket · fill an area with the brush color"><ToolIcon name="fill" /></Control>
    <!-- While sampling, the eyedropper is a color preview, not a control. -->
    <Control glide onclick={() => { void chooseTool('eyedropper'); }} disabled={folderActive || !!picking?.down} aria-pressed={!!picking} aria-label="eyedropper"
      class={picking?.down ? 'eyedropper-control sampling' : 'eyedropper-control'} title="eyedropper · touch the canvas, then lift to give that color to the brush"><EyedropperIcon color={eyedropperColor} /></Control>
    <!-- Reference panes float over the drawing; this shows or hides them all. -->
    <Control glide onclick={() => referenceTool?.toggle()} aria-pressed={!!referencesShown} aria-label="reference"
      title="reference images · show or hide"><ReferenceIcon /></Control>
    <!-- The ruler lies on the drawing; tap it to turn or size it. -->
    <Control glide onclick={toggleRuler} aria-pressed={!!ruler} aria-label="ruler" title="ruler · show or hide; tap the ruler to set it"><ToolIcon name="ruler" /></Control>
    <Control glide onclick={() => { void chooseTool('eraser'); }} disabled={folderActive} aria-pressed={tool === 'eraser'} aria-label="eraser" title={`eraser · ${shortName(currentEraser)}`}><ToolIcon name="eraser" /></Control>
    <Control onclick={() => { void chooseTool('lasso'); }} aria-pressed={tool === 'lasso'} aria-label="lasso"><ToolIcon name="lasso" /></Control>
    <Control glide onclick={() => { void chooseTool('transform'); }} aria-pressed={tool === 'transform'} aria-label="transform"><ToolIcon name="transform" /></Control>
    <Control glide onclick={toggleFlip} aria-pressed={flipped} aria-label="flip" title="flip · show the drawing mirrored, without changing it"><ToolIcon name="flip" /></Control>
    {#if selection}
      <Control onclick={clearSelection} disabled={saving || publishing} aria-label={activeLayer?.vector ? 'clear selected strokes' : 'clear selected pixels'}>clear</Control><Control onclick={() => editor.deselect()}>deselect</Control>
    {/if}
    <Control bare onclick={undo} disabled={!canUndo || saving || publishing} aria-label="undo"><ToolIcon name="undo" /></Control>
    <Control bare onclick={redo} disabled={!canRedo || saving || publishing} aria-label="redo"><ToolIcon name="redo" /></Control>
    {#if layered}<Control glide onclick={() => { usingTools = true; void layerMenu?.enter(); }} aria-label="layer" title={layerTitle ? `layers · ${layerTitle}` : 'layers'}><ToolIcon name="layer" /></Control>{/if}
    {#if onExport}<Control onclick={() => onExport?.()} disabled={saving || publishing} aria-label="export"><ToolIcon name="export" /></Control>{/if}
    {/if}
    <span class="visually-hidden" role="status">{statusText}{notice ? ` · ${notice}` : ''}</span>
  </div>

  <!-- Input-frame menus overlay the whole toolbar and flow left to right, wrapping as needed. -->
  <ToolPane label="editor" bind:this={editorMenu} onclose={resumeEditing} disabled={publishing}>
    {#snippet children()}
      <div class="tool-stream">
          <Control onclick={() => zoomBy(1 / 1.25)}>zoom out</Control>
          <Control onclick={() => zoomBy(1.25)}>zoom in</Control>
          <Control onclick={() => { void chooseTool('pan'); editorMenu?.exit(); }} aria-pressed={panTool}>pan</Control>
          <Control onclick={() => { fit(); }}>fit canvas</Control>
          {#if onRawText}<Control onclick={() => { void save(false, true).then((ok) => { if (ok !== false || !editor.dirty) onRawText?.(); }); }} disabled={saving || publishing}>raw text</Control>{/if}
          {#if onDelete}<Control onclick={() => { input.interrupt(); void onDelete?.(); }} disabled={saving || publishing}>delete drawing</Control>{/if}
          <span class="stream-label">{name}</span>
          <span class="stream-label raster-info">{editor.width} × {editor.height} px · {zoomText}</span>
          <span class="stream-label">{statusText}{notice ? ` · ${notice}` : ''}</span>
      </div>
    {/snippet}
  </ToolPane>
  <ToolPane persistent label="brush settings" bind:this={brushMenu} onclose={resumeEditing} disabled={publishing}>
    {#snippet children()}{@render brushPanel('brush')}{/snippet}
  </ToolPane>
  <ToolPane persistent label="eraser settings" bind:this={eraserMenu} onclose={resumeEditing} disabled={publishing}>
    {#snippet children()}{@render brushPanel('eraser')}{/snippet}
  </ToolPane>
  {#each TOOLBAR_PAINTS as kind (kind)}
    <ToolPane persistent label={`${kind} settings`} bind:this={paintMenus[kind]} onclose={resumeEditing} disabled={publishing}>
      {#snippet children()}{@render paintPanel(kind)}{/snippet}
    </ToolPane>
  {/each}
  {#if layered}
    <ToolPane label="layers" bind:this={layerMenu} onopen={openLayerView} onclose={closeLayerView} disabled={publishing} exitTrigger={layerMoving ? null : 'escape'}>
      {#snippet children()}
        <div class="tool-stream">
            <TreeEditor root={layerTree} selected={activeId} label="layers" name={layerName} bind:moving={layerMoving} disabled={publishing}
              onselect={(id) => layerAction(() => editor.setActiveLayer(id))} onmove={moveLayerNode}
              add={[
                { label: 'layer', run: () => layerAction(() => editor.addLayer('raster', `layer ${editor.layers.length + 1}`)), disabled: nodeCount >= 100 },
                ...(documentMode ? [{ label: 'vector layer', run: () => layerAction(() => editor.addLayer('vector')), disabled: nodeCount >= 100 }] : []),
                // A folder starts around the chosen layer, so it is never empty.
                ...(folders && activeNode && !rootActive ? [{ label: 'folder', run: () => layerAction(() => editor.enfolder(activeNode.id)), disabled: nodeCount >= 100 }] : [])
              ]}
              remove={{ label: activeNode && isFolder(activeNode) ? 'folder' : 'layer', run: () => layerAction(() => editor.removeLayer()),
                disabled: !activeNode || editor.layers.every((layer) => editor.contains(activeNode, layer.id)) }}>
              {#snippet tools()}
                {#if folderActive && activeNode}<Control onclick={() => layerAction(() => editor.setFolded(activeNode.id, !activeFolded))}>{activeFolded ? 'unfold' : 'fold'}</Control>{/if}
                {#if !rootActive}<Control onclick={() => layerAction(() => activeNode && editor.updateLayer(activeNode.id, { visible: !activeNode.entry.visible }))}>{activeEntry?.visible ? 'hide layer' : 'show layer'}</Control>{/if}
                {#if activeEntry?.kind === 'vector' && activeLayer && !activeLayer.missing}
                  <Control onclick={() => layerAction(() => { if (editor.rasterizeLayer(activeLayer.id)) notice = 'converted the layer to raster.'; })} title="paint this vector layer's strokes into a raster layer">to raster</Control>
                {/if}
                <!-- Everything about the chosen layer is here, above the outline, folding onto new lines. -->
                {#if activeNode && !rootActive}
                  <span class="pair"><span class="stream-label">layer opacity</span><NumberBox resizePause bind:value={layerOpacity} min={0} max={100} step={1} width="4ch" label="layer opacity value" format={(value) => `${value}%`} /></span>
                  <HorizontalSlider glide terminal bind:value={layerOpacity} min={0} max={100} step={1} speed={50} label="layer opacity" />
                  <ChoiceMenu glide label="blend mode" value={activeEntry?.blend ?? 'normal'} disabled={publishing}
                    choices={BLEND_MODES.map((mode) => ({ id: mode, label: blendLabel(mode) }))}
                    onchange={(mode) => { const node = editor.activeNode; if (node && mode !== (node.entry.blend ?? 'normal')) layerAction(() => editor.updateLayer(node.id, { blend: mode as BlendMode })); }} />
                  {#if folders}
                    <span class="stream-label">name</span>
                    <!-- Names never keep leading or trailing spaces: the box re-renders with the trimmed name on every exit. -->
                    {#key `${activeId}:${nameKey}`}
                      <TextBox singleLine value={activeEntry?.name ?? ''} label={folderActive ? 'folder name' : 'layer name'} placeholder="unnamed"
                        onexit={(text) => { const node = editor.activeNode, name = text.trim() || undefined; if (node && name !== node.entry.name) layerAction(() => editor.updateLayer(node.id, { name })); nameKey++; }} />
                    {/key}
                    {#if documentMode}<span class="stream-label">{activeEntry?.kind === 'folder' ? 'folder' : activeEntry ? `${activeEntry.file} · ${kindLabel(activeEntry.kind)}` : ''}</span>{/if}
                  {/if}
                  {#if effectsAvailable}
                    {#if documentMode}
                      {#each nodeEffects as effect, index (index)}
                        <span class="pair" data-effect={effect.kind}>
                          <Control onclick={() => editEffect(index)} aria-pressed={effectIndex === index}>edit {effectName(effect.kind)}</Control>
                          <Control onclick={() => removeEffect(index)} aria-label={`remove ${effectName(effect.kind)}`}>-</Control>
                        </span>
                      {/each}
                    {/if}
                    <ChoiceMenu label={effectIndex === undefined ? '+ effect' : 'effect'} value={effectKind ?? 'none'} disabled={publishing}
                      choices={[{ id: 'none', label: 'none' }, ...effectChoices]}
                      onchange={(kind) => { if (kind === 'none') cancelEffect(); else effectKind = kind as LayerEffectKind; }} />
                    {#if effectKind}
                      {@render effectSettings(effectKind)}
                      <span class="stream-break" aria-hidden="true"></span>
                      <Control onclick={confirmEffect} disabled={publishing}>{documentMode ? 'confirm effect' : 'apply effect'}</Control>
                      <Control onclick={cancelEffect}>cancel effect</Control>
                    {/if}
                  {:else}
                    <span class="stream-label">effects apply to raster layers</span>
                  {/if}
                {/if}
              {/snippet}
            </TreeEditor>
        </div>
      {/snippet}
    </ToolPane>
  {/if}
</div>
{#if library}
  <input class="visually-hidden" type="file" bind:this={brushImport} accept={BRUSH_IMPORT_EXTENSIONS.join(',')} aria-label="brush file to import" tabindex="-1"
    onchange={(e) => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (file) void importBrush(file); }} />
{/if}
{#if missingLayers.length || missingBrushes.length}
  <div class="visual-missing" role="alert">
    {#if missingLayers.length}<p><strong>missing layer {missingLayers.length === 1 ? 'file' : 'files'}:</strong> {missingLayers.map((layer) => layer.entry.file).join(', ')}. the document keeps {missingLayers.length === 1 ? 'its reference' : 'their references'}; restore or reconnect the {missingLayers.length === 1 ? 'file' : 'files'}, or delete the layer.</p>{/if}
    {#if missingBrushes.length}<p><strong>missing brush {missingBrushes.length === 1 ? 'file' : 'files'}:</strong> {missingBrushes.join(', ')}. built-in brushes are used instead.</p>{/if}
  </div>
{/if}
{#if error}<StorageNotice {error} />{/if}
{#snippet canvasViewport()}
  <div class="raster-viewport" class:page-viewport={page} bind:this={viewport} style:height={page ? `${visibleHeight}px` : undefined}
    style:touch-action={page && stylusOnly ? 'pan-y' : undefined} role="img" aria-label={`drawing canvas for ${name}`} tabindex="-1"
    onpointerdown={(event) => pointer(event, 'down')} onlostpointercapture={(event) => { if (!(event.buttons & 3) && !event.pressure) input.interrupt(); }}
    data-raster-revision={revision} data-raster-operations={gestureCount} data-raster-zoom={read(viewVersion, view.zoom)} data-visual-tool={tool}>
    <canvas class="visual-canvas" class:flipped bind:this={canvas}></canvas>
    <svg class="raster-selection" width="100%" height="100%" aria-hidden="true">
      <g style:transform={transformStyle} style:transform-origin="0 0">
        {#if trace.length}
          <polygon class="ants-under" points={trace.map((p) => p.join(',')).join(' ')} vector-effect="non-scaling-stroke" />
          <polygon class="ants" points={trace.map((p) => p.join(',')).join(' ')} vector-effect="non-scaling-stroke" />
        {/if}
        {#if quad}
          {@const points = quad.map((p) => p.join(',')).join(' ')}
          <polygon class="ants-under" {points} vector-effect="non-scaling-stroke" />
          <polygon class="ants transform-outline" {points} vector-effect="non-scaling-stroke" />
          {#each quad as corner, index}<rect class="handle" data-transform-handle={`corner:${index}`} x={corner[0] - handle} y={corner[1] - handle} width={handle * 2} height={handle * 2} vector-effect="non-scaling-stroke" />{/each}
          {#each [0, 1, 2, 3] as edge}{@const mid = edgeMidpoint(quad, edge)}<circle class="handle" data-transform-handle={`edge:${edge}`} cx={mid[0]} cy={mid[1]} r={handle} vector-effect="non-scaling-stroke" />{/each}
        {:else if selection && selectionBox}
          {@const path = selection.path.map((p, i) => `${i ? 'L' : 'M'}${p[0]},${p[1]}`).join(' ') + 'Z'}
          {#if !session}
            <path class="ants-under" d={path} vector-effect="non-scaling-stroke" />
            <path class="ants" d={path} vector-effect="non-scaling-stroke" />
          {/if}
          <rect class="selection-box" x={selectionBox.x} y={selectionBox.y} width={selectionBox.width} height={selectionBox.height} vector-effect="non-scaling-stroke" />
          {#each ['nw', 'ne', 'sw', 'se'] as corner}<circle class="handle" data-raster-corner={corner} cx={corner.endsWith('w') ? selectionBox.x : selectionBox.x + selectionBox.width} cy={corner.startsWith('n') ? selectionBox.y : selectionBox.y + selectionBox.height} r={handle + 1} vector-effect="non-scaling-stroke" />{/each}
        {/if}
      </g>
    </svg>
    {#if picking?.down && picking.at}
      <!-- The sampled color in a ring around the pointer: alternate segments over the canvas and over white. -->
      <div class="eyedropper-ring" bind:this={ring} aria-hidden="true" style:left={`${picking.at[0]}px`} style:top={`${picking.at[1]}px`}
        style:--sampled={picking.color ? (picking.color === INK ? inkPreview : picking.color) : 'transparent'}>
        <div class="eyedropper-ring-fill"></div>
        <svg class="eyedropper-ring-dashes" viewBox="-30 -30 60 60">
          {#each [30, 20] as radius}<circle class="ants-under" r={radius} vector-effect="non-scaling-stroke" /><circle class="ring-dash" r={radius} vector-effect="non-scaling-stroke" />{/each}
        </svg>
      </div>
    {/if}
    <RulerTool bind:this={rulerTool} bind:ruler bind:editing={rulerEditing} {editor} {view} {viewVersion} disabled={saving || publishing} />
    <SharedReferenceTool bind:this={referenceTool} bind:visible={referencesShown} {editor} disabled={saving || publishing} onnotice={(message) => notice = message} />
  </div>
{/snippet}
<div class="drawing-surface raster-surface visual-surface" class:page-surface={page} class:layer-view-open={layerViewOpen} use:portal={surfaceTarget}>
  {#if layerViewOpen}
    <div class="layer-isolation-viewport" bind:this={layerViewport} role="img" aria-label={`active layer preview for ${name}`}>
      <canvas class="layer-isolation-canvas" class:flipped bind:this={layerCanvas}></canvas>
    </div>
  {/if}
  {#if page}
    <!-- Native vertical scrolling: the canvas sticks to the top while the track scrolls past it. -->
    <div class="drawing-page-viewport page-scroller native-scroll" bind:this={scroller} onscroll={() => { syncPage(); redraw(); }}>
      <!-- A zero-height sticky pin holds the canvas: Keyflow treats sticky boxes as edge overlays, and an
           empty one hides no toolbar shortcuts. -->
      <div class="page-track" style:height={`${trackHeight}px`}><div class="page-pin">{@render canvasViewport()}</div></div>
    </div>
  {:else}{@render canvasViewport()}{/if}
</div>

<style>
  /* Sampling: the eyedropper keeps showing the picked color at full strength, and ignores the pointer. */
  .drawing-tools :global(.eyedropper-control.sampling) { pointer-events: none; }
  .drawing-tools :global(.eyedropper-control.sampling button) { opacity: 1; }
  .drawing-tools :global(.eyedropper-control.sampling svg) { transform: scale(1.2); }
  .outside-prompt { padding-inline: 6px; color: #c92a2a; }
  /* The nested configure menu opens in place inside the brush panel. */
  .brush-config :global(.brush-config-menu .subkeyframe-panel) { max-height: none !important; }
  /* Dense menus: keep panels short so most of the canvas stays reachable underneath. */
  .visual-missing { flex: none; border: 1px solid #c92a2a; border-radius: 4px; padding: 0 .5ch; font-size: calc(var(--min-box) * .8); line-height: var(--min-box); }
  .visual-missing p { margin: 0; }
  .raster-surface { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; overflow: hidden !important; }
  .raster-surface > :global(*) { flex-shrink: 0; }
  .drawing-bar.layer-view-open { flex: 1 1 0; min-height: 0; }
  .drawing-bar.layer-view-open :global(.drawing-menu) { bottom: 0; }
  .drawing-bar.layer-view-open :global(.drawing-menu > .subkeyframe-panel) { height: 100%; max-height: 100% !important; }
  .raster-surface.layer-view-open { flex: 1 1 0; display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); }
  .raster-surface.layer-view-open > :global(*) { min-width: 0; min-height: 0; }
  .layer-isolation-viewport { position: relative; overflow: hidden; background: color-mix(in srgb, var(--primary) 8%, var(--background)); border-right: 1px solid color-mix(in srgb, var(--tertiary) 60%, transparent); }
  .layer-isolation-canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .page-scroller { flex: 1 1 auto !important; flex-shrink: 1 !important; min-height: 0; overflow-x: hidden; overflow-y: auto; background: var(--background); }
  .page-track { position: relative; min-height: 100%; }
  .page-pin { position: sticky; top: 0; height: 0; }
  .raster-viewport.page-viewport { position: absolute; top: 0; left: 0; right: 0; color: var(--primary); background: color-mix(in srgb, var(--primary) 6%, var(--background)); }
  /* Long presses and drags on iPad must draw, not select the page or open the callout. */
  .raster-viewport, .raster-viewport :global(*) { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
  .raster-viewport { position: relative; flex: 1 1 auto !important; min-height: 64px; overflow: hidden; touch-action: none; overscroll-behavior: contain; background: color-mix(in srgb, var(--primary) 8%, var(--background)); isolation: isolate; }
  .visual-canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  /* Flip mirrors only what is shown; the renderer draws as ever. */
  .visual-canvas.flipped, .layer-isolation-canvas.flipped { transform: scaleX(-1); }
  .raster-selection { position: absolute; inset: 0; pointer-events: none; overflow: visible; }
  /* Inner radius 2 min-box, ring 1 min-box wide: 8 segments alternate the color as is and the color over white. */
  .eyedropper-ring { position: absolute; width: calc(var(--min-box) * 6); height: calc(var(--min-box) * 6); translate: -50% -50%; pointer-events: none; z-index: 2; }
  .eyedropper-ring-fill { position: absolute; inset: 0; border-radius: 50%;
    background: linear-gradient(var(--sampled), var(--sampled)), repeating-conic-gradient(#fff 0 45deg, transparent 45deg 90deg);
    -webkit-mask: radial-gradient(circle closest-side, transparent calc(100% * 2 / 3), #000 calc(100% * 2 / 3));
    mask: radial-gradient(circle closest-side, transparent calc(100% * 2 / 3), #000 calc(100% * 2 / 3)); }
  /* High-contrast "marching ants": a light halo under a dark dashed line, legible on any artwork. */
  .ants-under { fill: none; stroke: #fff; stroke-width: 4px; stroke-opacity: .9; }
  .ants { fill: rgb(28 126 214 / .08); stroke: #111; stroke-width: 2px; stroke-dasharray: 6 4; animation: ants .6s linear infinite; }
  .transform-outline { stroke: #1c7ed6; fill: rgb(28 126 214 / .05); }
  .selection-box { fill: none; stroke: #1c7ed6; stroke-width: 1.5px; }
  .handle { fill: #fff; stroke: #1c7ed6; stroke-width: 2px; pointer-events: all; cursor: grab; }
  @keyframes ants { to { stroke-dashoffset: -10; } }
  /* Dashed edges on both perimeters of the eyedropper ring, turning slowly. */
  .eyedropper-ring-dashes { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; animation: ring-turn 12s linear infinite; }
  .eyedropper-ring-dashes .ants-under { stroke-width: 3px; }
  .ring-dash { fill: none; stroke: #111; stroke-width: 1.5px; stroke-dasharray: 5 4; }
  @keyframes ring-turn { to { rotate: 360deg; } }
  @media (prefers-reduced-motion: reduce) { .ants, .eyedropper-ring-dashes { animation: none; } }
  /* A page's tools fill an iPad row; the file name gives way on narrow screens so they stay one row. */
  @media (max-width: 900px) { .visual-title.page-title { display: none; } }
</style>
