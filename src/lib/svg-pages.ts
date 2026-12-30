import { imageLoadingIndicator } from './image-loading';
import { Prec, StateEffect, StateField, countColumn, type EditorState, type Text } from '@codemirror/state';
import { BlockType, Decoration, EditorView, GutterMarker, ViewPlugin, WidgetType, lineNumberWidgetMarker, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { foldsChanged, insideFold } from './indent-folding';

import { fillRule, outlinePath } from 'visual.editor';
import { DRAWING_WIDTH, DRAWING_PAGE_HEIGHT, drawingBottom, svgPagePattern, type Drawing } from './drawing';
import { onlineUrl } from './online-resources';
import { cssSize, lineVisuals, type VisualEmbed } from './visual-embeds';

export interface SvgPage { from: number; to: number; name: string }
interface ActivePage { from: number; host: HTMLElement }
const svgNamespace = 'http://www.w3.org/2000/svg';

type Preview = { src: string; height: number };
const previewHeight = (drawing: Drawing | undefined, image: Preview | undefined) => image?.height ?? (drawingBottom(drawing ?? []) || DRAWING_PAGE_HEIGHT);

/** A drawing's strokes, or an image, as an SVG at the drawing page width. */
function pageSvg(drawing: Drawing | undefined, image: Preview | undefined, indicator?: HTMLElement) {
  const svg = document.createElementNS(svgNamespace, 'svg');
  const height = previewHeight(drawing, image);
  svg.setAttribute('viewBox', `0 0 ${DRAWING_WIDTH} ${height}`);
  svg.setAttribute('preserveAspectRatio', 'xMinYMin meet');
  svg.setAttribute('width', String(DRAWING_WIDTH));
  svg.setAttribute('height', String(height));
  svg.setAttribute('aria-hidden', 'true');
  for (const stroke of drawing ?? []) {
    // Each stroke is its own filled outline, so a translucent stroke does not darken where it overlaps itself.
    const path = document.createElementNS(svgNamespace, 'path');
    path.setAttribute('d', outlinePath(stroke));
    path.setAttribute('fill', stroke.color);
    path.setAttribute('fill-rule', fillRule(stroke));
    if (stroke.opacity !== 1) path.setAttribute('fill-opacity', String(stroke.opacity));
    svg.append(path);
  }
  if (image) {
    const element = document.createElementNS(svgNamespace, 'image');
    element.addEventListener('load', () => indicator?.remove(), { once: true });
    element.addEventListener('error', () => { if (indicator) { indicator.textContent = 'image unavailable'; indicator.setAttribute('aria-label', 'image unavailable'); } }, { once: true });
    element.setAttribute('href', image.src); element.setAttribute('width', String(DRAWING_WIDTH)); element.setAttribute('height', String(height));
    svg.prepend(element);
  }
  return svg;
}

class SvgPageWidget extends WidgetType {
  constructor(readonly page: SvgPage, readonly drawing: Drawing | undefined, readonly open: (page: SvgPage) => void, readonly image?: { src: string; height: number }, readonly readOnly = false, readonly loading = false) { super(); }
  eq(other: SvgPageWidget) {
    return this.page.from === other.page.from && this.page.name === other.page.name && this.drawing === other.drawing && this.image === other.image && this.loading === other.loading;
  }
  toDOM() {
    const button = document.createElement(this.readOnly ? 'div' : 'button');
    if (button instanceof HTMLButtonElement) button.type = 'button';
    button.className = 'svg-page-preview';
    button.dataset.pageFrom = String(this.page.from);
    button.setAttribute('aria-label', `${this.readOnly ? 'preview of' : 'edit drawing'} ${this.page.name}`);
    const indicator = this.loading || this.image ? imageLoadingIndicator() : undefined;
    if (indicator) button.append(indicator);
    button.append(pageSvg(this.drawing, this.image, indicator));
    button.addEventListener('click', () => this.open(this.page));
    return button;
  }
  get estimatedHeight() { return previewHeight(this.drawing, this.image); }
}

class DrawingHost extends WidgetType {
  constructor(readonly host: HTMLElement) { super(); }
  eq(other: DrawingHost) { return this.host === other.host; }
  toDOM() { return this.host; }
}

/** A line number for an image display, drawn at the top of its gutter cell: the display is one tall line. */
class ImageLineNumber extends GutterMarker {
  constructor(readonly number: number) { super(); }
  eq(other: ImageLineNumber) { return this.number === other.number; }
  toDOM() { return document.createTextNode(String(this.number)); }
}

// Line numbers skip block widgets that replace a line; image displays keep their line's number.
const imageLineNumbers = lineNumberWidgetMarker.of((view, widget, block) =>
  block.type === BlockType.WidgetRange && (widget instanceof SvgPageWidget || widget instanceof DrawingHost || widget instanceof VisualWidget)
    ? new ImageLineNumber(view.state.doc.lineAt(block.from).number) : null);

function scan(doc: Text) {
  const pages: SvgPage[] = [], visuals: VisualEmbed[] = [];
  let from = 0;
  for (const line of doc.iterLines()) {
    const match = svgPagePattern.exec(line);
    if (match) pages.push({ from, to: from + line.length, name: match[1] });
    else visuals.push(...lineVisuals(line, from));
    from += line.length + 1;
  }
  return { pages, visuals };
}

/**
 * A \visual: on its own line, or, inline, a slot as wide as the visual and no taller than the
 * line, with the visual drawn from the line's top over the lines below.
 */
class VisualWidget extends WidgetType {
  constructor(readonly visual: VisualEmbed, readonly drawing: Drawing | undefined, readonly image: Preview | undefined, readonly loading: boolean, readonly indent = 0) { super(); }
  eq(other: VisualWidget) {
    const a = this.visual, b = other.visual;
    return a.name === b.name && a.inline === b.inline && JSON.stringify([a.width, a.height]) === JSON.stringify([b.width, b.height]) &&
      this.drawing === other.drawing && this.image === other.image && this.loading === other.loading && this.indent === other.indent;
  }
  /** The visual's width as CSS: what \width and \height ask for, keeping its proportions. */
  width() {
    const { width, height, inline } = this.visual;
    const ratio = DRAWING_WIDTH / previewHeight(this.drawing, this.image);
    const fromHeight = (value: string) => `calc(${value} * ${ratio})`;
    if (width && height) return `min(${cssSize(width)}, ${fromHeight(cssSize(height))})`;
    if (width) return cssSize(width);
    if (height) return fromHeight(cssSize(height));
    return inline ? fromHeight('1lh') : '100%';
  }
  toDOM() {
    const outer = document.createElement('span');
    outer.className = `cm-visual ${this.visual.inline ? 'cm-visual-inline' : 'cm-visual-block'}`;
    outer.setAttribute('role', 'img');
    outer.setAttribute('aria-label', this.visual.name);
    const box = document.createElement('span');
    box.className = 'cm-visual-box';
    const indicator = this.loading || this.image ? imageLoadingIndicator() : undefined;
    if (indicator) box.append(indicator);
    const svg = pageSvg(this.drawing, this.image, indicator);
    const width = this.width();
    Object.assign(svg.style, { display: 'block', width: '100%', height: 'auto', aspectRatio: `${DRAWING_WIDTH} / ${previewHeight(this.drawing, this.image)}` });
    // An image that fails to load leaves a short notice, not the browser's broken-image graphic.
    svg.querySelector('image')?.addEventListener('error', () => { svg.remove(); box.classList.add('cm-visual-unavailable'); }, { once: true });
    box.append(svg);
    box.style.width = width;
    if (this.visual.inline) outer.style.width = width;
    if (this.indent) outer.style.paddingLeft = `${this.indent}ch`;
    outer.append(box);
    return outer;
  }
  ignoreEvent() { return false; }
}

/** Room before a character that would land under an inline visual, so it skips past it. */
class SkipWidget extends WidgetType {
  constructor(readonly width: number) { super(); }
  eq(other: SkipWidget) { return this.width === other.width; }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-visual-skip';
    span.style.width = `${this.width}px`;
    return span;
  }
}

/** Room below the last line for an inline visual that reaches past the end of the text. */
class OverhangWidget extends WidgetType {
  constructor(readonly height: number) { super(); }
  eq(other: OverhangWidget) { return this.height === other.height; }
  toDOM() {
    const div = document.createElement('div');
    div.className = 'cm-visual-overhang';
    div.style.height = `${this.height}px`;
    return div;
  }
  get estimatedHeight() { return this.height; }
}

interface Skip { pos: number; width: number }
const sameSkips = (a: Skip[], b: Skip[]) => a.length === b.length && a.every((skip, index) => skip.pos === b[index].pos && Math.abs(skip.width - b[index].width) < 1);

/**
 * Text that would collide with an inline visual skips past its right edge. Layout is measured
 * with the skips collapsed, so each pass sees where text falls on its own, and settles.
 */
const visualSkips = ViewPlugin.fromClass(class {
  skips: Skip[] = [];
  overhang = 0;
  decorations: DecorationSet = Decoration.none;
  passes = 0;
  destroyed = false;
  constructor(readonly view: EditorView) { this.schedule(); }
  update(update: ViewUpdate) {
    if (update.docChanged) { this.passes = 0; if (this.skips.length) { this.skips = this.skips.map((skip) => ({ ...skip, pos: update.changes.mapPos(skip.pos) })); this.decorations = this.build(); } }
    if (update.docChanged || update.viewportChanged || update.geometryChanged) this.schedule();
  }
  destroy() { this.destroyed = true; }
  build() {
    const doc = this.view.state.doc;
    return Decoration.set([
      ...this.skips.filter((skip) => skip.pos <= doc.length).map((skip) => Decoration.widget({ widget: new SkipWidget(skip.width), side: -1 }).range(skip.pos)),
      ...(this.overhang > 0 ? [Decoration.widget({ widget: new OverhangWidget(this.overhang), block: true, side: 1 }).range(doc.length)] : [])
    ], true);
  }
  schedule() {
    this.view.requestMeasure({ key: this, read: (view) => this.measure(view), write: (result) => {
      if (!result || (sameSkips(result.skips, this.skips) && Math.abs(result.overhang - this.overhang) < 1)) { this.passes = 0; return; }
      if (this.passes > 6) return;
      this.passes++;
      this.skips = result.skips; this.overhang = result.overhang;
      queueMicrotask(() => { if (!this.destroyed) { this.decorations = this.build(); this.view.dispatch({}); } });
    } });
  }
  measure(view: EditorView) {
    const boxes = [...view.contentDOM.querySelectorAll<HTMLElement>('.cm-visual-inline > .cm-visual-box')].map((box) => box.getBoundingClientRect()).filter((rect) => rect.width && rect.height);
    if (!boxes.length && !this.skips.length && !this.overhang) return;
    const spacers = [...view.contentDOM.querySelectorAll<HTMLElement>('.cm-visual-skip')];
    const widths = spacers.map((spacer) => spacer.style.width);
    for (const spacer of spacers) spacer.style.width = '0px';
    try {
      const wanted = new Map<number, number>();
      for (const box of boxes) {
        for (const block of view.viewportLineBlocks) {
          const top = view.documentTop + block.top, bottom = view.documentTop + block.bottom;
          if (bottom <= box.top + .5 || top >= box.bottom - .5) continue;
          const rows = new Set<number>();
          for (let pos = block.from; pos < Math.min(block.to, block.from + 4000); pos++) {
            const start = view.coordsAtPos(pos, 1), end = view.coordsAtPos(pos + 1, -1);
            if (!start || !end) continue;
            const row = Math.round(start.top);
            if (rows.has(row)) continue;
            const right = Math.abs(end.top - start.top) < 1 ? end.right : start.left;
            if (start.bottom <= box.top + .5 || start.top >= box.bottom - .5 || right <= box.left + .5 || start.left >= box.right - .5) continue;
            rows.add(row);
            wanted.set(pos, Math.max(wanted.get(pos) ?? 0, box.right - start.left));
          }
        }
      }
      const end = view.coordsAtPos(view.state.doc.length);
      const lowest = Math.max(0, ...boxes.map((box) => box.bottom));
      return { skips: [...wanted].sort((a, b) => a[0] - b[0]).map(([pos, width]) => ({ pos, width: Math.ceil(width) })),
        overhang: end ? Math.max(0, Math.ceil(lowest - end.bottom)) : this.overhang };
    } finally { spacers.forEach((spacer, index) => { spacer.style.width = widths[index]; }); }
  }
}, { decorations: (plugin) => plugin.decorations });

const visualTheme = EditorView.baseTheme({
  '.cm-visual': { position: 'relative' },
  '.cm-visual-block': { display: 'block' },
  '.cm-visual-block > .cm-visual-box': { display: 'block', maxWidth: '100%', position: 'relative' },
  '.cm-visual-inline': { display: 'inline-block', height: '0', verticalAlign: 'top' },
  '.cm-visual-inline > .cm-visual-box': { display: 'block', position: 'absolute', top: '0', left: '0', zIndex: '1' },
  '.cm-visual-skip': { display: 'inline-block', height: '1px' },
  '.cm-visual-unavailable': { minHeight: '1lh', color: 'var(--secondary)' },
  '.cm-visual-unavailable > .image-loading': { position: 'static', justifyContent: 'flex-start' }
});

export function svgPages(open: (page: SvgPage) => void, vimMode: () => boolean, readOnly = false) {
  const setPreview = StateEffect.define<{ name: string; strokes: Drawing; image?: Preview }>();
  const setLoading = StateEffect.define<{ name: string; loading: boolean }>();
  const setActive = StateEffect.define<ActivePage | undefined>();
  type Previews = Map<string, { strokes: Drawing; image?: Preview }>;
  const touched = (state: EditorState, from: number, to: number) => !readOnly && state.selection.ranges.some((range) => range.from <= to && range.to >= from);
  function decorate(state: EditorState, pages: SvgPage[], visuals: VisualEmbed[], drawings: Previews, active?: ActivePage, loading = new Set<string>()) {
    return Decoration.set([...pages.flatMap((page) => {
      if (insideFold(state, page.from)) return [];
      if (readOnly && !drawings.has(page.name) && !loading.has(page.name)) return [];
      if (active?.from === page.from) return [Decoration.replace({ block: true, widget: new DrawingHost(active.host) }).range(page.from, page.to)];
      if (touched(state, page.from, page.to)) return [];
      // An online image cannot be edited, so it never opens the drawing editor.
      const widget = new SvgPageWidget(page, drawings.get(page.name)?.strokes, open, drawings.get(page.name)?.image, readOnly || !!onlineUrl(page.name), loading.has(page.name));
      // Vim measures display lines for vertical motions. Keep a real line to land on.
      if (vimMode()) return [
        Decoration.line({ class: 'svg-page-source' }).range(page.from),
        Decoration.widget({ block: true, side: 1, widget }).range(page.to)
      ];
      return [Decoration.replace({ block: true, widget }).range(page.from, page.to)];
    }), ...visuals.flatMap((visual) => {
      // Like an image page, a visual shows its source while the cursor is in it, or while it is unavailable.
      if (insideFold(state, visual.from) || touched(state, visual.from, visual.to)) return [];
      if (!drawings.has(visual.name) && !loading.has(visual.name)) return [];
      const preview = drawings.get(visual.name);
      // A block visual after only indentation takes the indentation itself, instead of leaving it on a row of its own.
      const line = state.doc.lineAt(visual.from), lead = state.sliceDoc(line.from, visual.from);
      const indented = !visual.inline && !lead.trim();
      const widget = new VisualWidget(visual, preview?.strokes, preview?.image, loading.has(visual.name), indented ? countColumn(lead, state.tabSize) : 0);
      // Alone on its line, it replaces the line as a block, like an image page.
      if (indented && !state.sliceDoc(visual.to, line.to).trim()) return [Decoration.replace({ widget, block: true }).range(line.from, line.to)];
      return [Decoration.replace({ widget }).range(indented ? line.from : visual.from, visual.to)];
    })], true);
  }
  const field = StateField.define({
    create(state) {
      const { pages, visuals } = scan(state.doc), drawings: Previews = new Map();
      return { pages, visuals, names: namesOf(pages, visuals), drawings, loading: new Set<string>(), active: undefined as ActivePage | undefined, decorations: decorate(state, pages, visuals, drawings) };
    },
    update(value, transaction) {
      let { pages, visuals, names, drawings, active, loading } = value;
      let changed = transaction.docChanged || !!transaction.selection || foldsChanged(transaction);
      if (transaction.docChanged) {
        ({ pages, visuals } = scan(transaction.newDoc));
        names = namesOf(pages, visuals);
        if (active) active = { ...active, from: transaction.changes.mapPos(active.from) };
      }
      for (const effect of transaction.effects) {
        if (effect.is(setPreview)) {
          drawings = new Map(drawings).set(effect.value.name, effect.value);
          changed = true;
        } else if (effect.is(setLoading)) {
          loading = new Set(loading);
          if (effect.value.loading) loading.add(effect.value.name); else loading.delete(effect.value.name);
          changed = true;
        } else if (effect.is(setActive)) {
          active = effect.value;
          changed = true;
        }
      }
      return changed ? { pages, visuals, names, drawings, active, loading, decorations: decorate(transaction.state, pages, visuals, drawings, active, loading) } : value;
    },
    provide: (field) => [Prec.high(EditorView.decorations.from(field, (value) => value.decorations)), imageLineNumbers, visualSkips, visualTheme]
  });
  return { field, setPreview, setActive, setLoading };
}

/** Every file or URL the document shows, image pages and visuals, to load previews for. */
function namesOf(pages: SvgPage[], visuals: VisualEmbed[]) {
  return [...new Set([...pages.map((page) => page.name), ...visuals.map((visual) => visual.name)])];
}
