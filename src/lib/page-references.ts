import { mount, unmount } from 'svelte';
import { StateField } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
import { pageReferencePattern } from './page-pattern';
import { prettyContextAt, type PrettyContext } from './pretty-display';
import type { PreviewLocation } from './preview-location';
import type { Workspace, StateNode } from './workspace';
import PageEmbed from './components/PageEmbed.svelte';
import { foldsChanged, insideFold } from './indent-folding';

export interface PageReferenceOptions {
  workspace: Workspace;
  source: StateNode;
  wrapLines: boolean;
  prettyFontSize: boolean;
  prettyMargin: boolean;
  readOnly?: boolean;
  ancestors: string[];
  context: Map<unknown, unknown>;
  onOpen: (id: string, location?: PreviewLocation) => void;
  catalog: () => Promise<StateNode[]>;
}

/**
 * Mounted embeds, kept for the editor's lifetime. CodeMirror draws only block widgets near the
 * viewport, so scrolling a long page of embedded pages destroys and recreates them; reusing the
 * mounted embed avoids rereading and redecoding each page, and its measured height keeps
 * CodeMirror's estimate (and so the scroll position) steady while it is off screen.
 */
interface MountedEmbed { host: HTMLElement; height: number; observer: ResizeObserver; view?: EditorView; destroy: () => void }
type EmbedCache = Map<string, MountedEmbed[]>;

class PageWidget extends WidgetType {
  constructor(readonly token: string, readonly indent: string, readonly pretty: PrettyContext, readonly options: PageReferenceOptions, readonly cache: EmbedCache) { super(); }
  eq(other: PageWidget) {
    return this.token === other.token && this.indent === other.indent && this.pretty.pretty === other.pretty.pretty && this.pretty.depth === other.pretty.depth;
  }
  get key() { return [this.token, this.indent, this.pretty.pretty, this.pretty.depth].join('\0'); }
  toDOM(view: EditorView) {
    const mounted = this.cache.get(this.key) ?? [];
    // The same page can be embedded twice; each place needs its own mounted embed.
    const reused = mounted.find((embed) => !embed.host.isConnected);
    if (reused) { reused.view = view; return reused.host; }
    const host = document.createElement('div');
    host.className = 'page-reference';
    const component = mount(PageEmbed, { target: host, context: this.options.context,
      props: { token: this.token, indent: this.indent, pretty: this.pretty, options: this.options } });
    const embed: MountedEmbed = { host, height: 0, view, observer: new ResizeObserver(() => {
      if (!host.isConnected) return;
      embed.height = host.offsetHeight;
      embed.view?.requestMeasure();
    }), destroy: () => { embed.observer.disconnect(); void unmount(component); } };
    embed.observer.observe(host);
    this.cache.set(this.key, [...mounted, embed]);
    return host;
  }
  // Kept mounted for reuse; the editor's plugin unmounts every embed when it closes.
  destroy() {}
  ignoreEvent() { return true; }
  get estimatedHeight() {
    const known = this.cache.get(this.key)?.find((embed) => embed.height);
    return known?.height ?? 160;
  }
}

export function pageReferences(options: PageReferenceOptions) {
  const cache: EmbedCache = new Map();
  function decorate(state: Parameters<typeof prettyContextAt>[0]) {
    const decorations = [];
    for (let number = 1; number <= state.doc.lines; number++) {
      const line = state.doc.line(number), match = pageReferencePattern.exec(line.text);
      if (!match || insideFold(state, line.from) || (!options.readOnly && state.selection.ranges.some((range) => range.from <= line.to && range.to >= line.from))) continue;
      const widget = new PageWidget(match[2].trim(), match[1], prettyContextAt(state, line.from), options, cache);
      // Vertical motions need a real line to land on. Keep the source line
      // behind the preview until the selection reaches it and reveals its text.
      if (!options.readOnly) decorations.push(
        Decoration.line({ class: 'page-reference-source' }).range(line.from),
        Decoration.widget({ block: true, side: 1, widget }).range(line.to)
      );
      else decorations.push(Decoration.replace({ block: true, widget }).range(line.from, line.to));
    }
    return Decoration.set(decorations);
  }
  const release = ViewPlugin.define(() => ({ destroy() {
    for (const embeds of cache.values()) for (const embed of embeds) embed.destroy();
    cache.clear();
  } }));
  return [StateField.define({
    create: decorate,
    update(value, transaction) { return transaction.docChanged || transaction.selection || foldsChanged(transaction) ? decorate(transaction.state) : value; },
    provide: (field) => EditorView.decorations.from(field)
  }), release];
}
