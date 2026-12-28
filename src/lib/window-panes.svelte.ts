import { tick } from 'svelte';
import { keypath_visibility, tree_find, tree_insert, tree_parent, tree_remove } from '@legitminh/keyflow';
import { defaultWindow, HOST_TAB, newShare, ROOT_LAYOUT, tabs, windowId, type LayoutNode, type Route, type TabNode, type WindowNode } from './window-layout';

/**
 * Tabs in one window. The window's own page is the host tab; every other tab is a frame of the
 * app on the same origin, so it shares saved roots, handles and documents. Frames talk to the
 * host with messages: they ask it to open window management or add a tab, report where they
 * are, and save when the host closes them. Only the active tab, the last one clicked or chosen in
 * window management, takes input; the others are inert and hide their keypaths, since their keys
 * would not reach them.
 */
type PaneMessage =
  | { notework: 'manage' }
  | { notework: 'add-tab'; route: Route }
  | { notework: 'route'; route: Route }
  | { notework: 'active'; active: boolean }
  | { notework: 'save'; request: number }
  | { notework: 'saved'; request: number; ok: boolean };

const STORAGE_KEY = 'notework:windows';
const params = typeof location === 'undefined' ? new URLSearchParams() : new URLSearchParams(location.search);
/** This page is a tab frame inside another Notework window. */
export const paneTab = typeof window !== 'undefined' && window.top !== window && params.has('pane') ? params.get('pane')! : undefined;

export const routeQuery = (tab: string, route: Route) => {
  const query = new URLSearchParams({ pane: tab });
  if (route.open) query.set('open', route.open);
  if (route.edit) query.set('edit', '1');
  return `/?${query}`;
};

/** The person's keypath choice while this page hides its keypaths, so it can come back unchanged. */
let preferredKeypaths: boolean | undefined;
/** Hide or restore this page's keypaths without saving it as the person's choice. */
export function showKeypaths(show: boolean) {
  if (!show) { preferredKeypaths ??= keypath_visibility.visible; keypath_visibility.visible = false; }
  else if (show && preferredKeypaths !== undefined) { keypath_visibility.visible = preferredKeypaths; preferredKeypaths = undefined; }
}

interface Host { route: () => Route; save: () => Promise<boolean>; /** A short name for a place, for the tab list. */ describe: (route: Route) => string }

class WindowPanes {
  root = $state.raw<LayoutNode>(defaultWindow());
  /** The tab or layout the window management tools act on. */
  selected = $state<string>(ROOT_LAYOUT);
  managing = $state(false);
  /** The tab that takes input. */
  active = $state<string>(HOST_TAB);
  readonly split = $derived(tabs(this.root).length > 1);
  /** The host page's place and save, set by the page. */
  host?: Host;
  /** Where each frame last reported it is. */
  private routes = new Map<string, Route>();
  private frames = new Map<string, HTMLIFrameElement>();
  /** Frames whose page has started (it reports where it is once it has loaded). */
  private ready = new Set<string>();
  private requests = new Map<number, (ok: boolean) => void>();
  private next = 0;

  constructor() {
    if (typeof window === 'undefined') return;
    if (paneTab) {
      window.addEventListener('message', (event) => {
        const message = event.data as PaneMessage;
        if (event.origin !== location.origin || event.source !== window.parent) return;
        if (message?.notework === 'active') { showKeypaths(message.active); return; }
        if (message?.notework !== 'save') return;
        void (this.host?.save() ?? Promise.resolve(true)).then((ok) => this.post({ notework: 'saved', request: message.request, ok }), () => this.post({ notework: 'saved', request: message.request, ok: false }));
      });
      return;
    }
    try {
      const saved = sessionStorage.getItem(STORAGE_KEY);
      if (saved) {
        const root = JSON.parse(saved) as LayoutNode;
        if (root?.kind === 'layout' && tabs(root).some((tab) => tab.host)) this.root = root;
      }
    } catch { /* A window without session storage starts with one tab. */ }
    window.addEventListener('message', (event) => this.receive(event));
  }

  private post(message: PaneMessage) { window.parent.postMessage(message, location.origin); }

  private receive(event: MessageEvent) {
    const message = event.data as PaneMessage;
    if (event.origin !== location.origin || !message?.notework) return;
    const tab = [...this.frames].find(([, frame]) => frame.contentWindow === event.source)?.[0];
    if (!tab) return;
    if (message.notework === 'manage') this.manage(tab);
    else if (message.notework === 'add-tab') this.addTab(message.route, tab);
    else if (message.notework === 'route') {
      // A frame reports once it has started, after Keyflow has set up its keypaths.
      if (!this.ready.has(tab)) this.announce();
      this.ready.add(tab); this.routes.set(tab, message.route); this.remember();
    }
    else if (message.notework === 'saved') { this.requests.get(message.request)?.(message.ok); this.requests.delete(message.request); }
  }

  attach(tab: string, frame: HTMLIFrameElement) {
    this.frames.set(tab, frame);
    return () => { if (this.frames.get(tab) === frame) { this.frames.delete(tab); this.ready.delete(tab); } };
  }
  frame(tab: string) { return this.frames.get(tab); }

  /** The tab that takes input; window management belongs to the host page. */
  focusedTab() { return !this.managing && this.frames.has(this.active) ? this.active : HOST_TAB; }

  /** Make `tab` the one that takes input, and give it focus. */
  async activate(tab: string) {
    this.active = tree_find<WindowNode>(this.root, tab)?.kind === 'tab' ? tab : HOST_TAB;
    await tick();
    if (this.managing || this.active !== tab) return;
    if (tab === HOST_TAB) { (document.activeElement as HTMLElement | null)?.blur?.(); window.focus(); }
    else this.frames.get(tab)?.focus();
  }

  /** Tell every frame whether it takes input, so the others hide their keypaths. */
  announce() {
    for (const [tab, frame] of this.frames)
      frame.contentWindow?.postMessage({ notework: 'active', active: !this.managing && tab === this.active } satisfies PaneMessage, location.origin);
  }

  routeOf(tab: string): Route {
    if (tab === HOST_TAB) return this.host?.route() ?? {};
    return this.routes.get(tab) ?? (tree_find<WindowNode>(this.root, tab) as TabNode | undefined)?.route ?? {};
  }

  /** A frame reports where it is, so a copy or a restored window opens there. */
  report(route: Route) { if (paneTab) this.post({ notework: 'route', route }); }

  /** Open window management, choosing `tab`. */
  manage(tab = HOST_TAB) {
    if (paneTab) { this.post({ notework: 'manage' }); return; }
    this.selected = tab;
    this.managing = true;
    // Keys must reach the manager, not a tab frame that had focus.
    (document.activeElement as HTMLElement | null)?.blur?.();
    window.focus();
  }

  /** Add a tab showing `route`: after tab `near` in its layout, or into the chosen layout. */
  addTab(route: Route, near?: string) {
    if (paneTab) { this.post({ notework: 'add-tab', route }); return; }
    const anchor = near ?? this.selected;
    const node = tree_find<WindowNode>(this.root, anchor);
    const layout = (node?.kind === 'layout' ? node : tree_parent<WindowNode>(this.root, anchor) ?? this.root) as LayoutNode;
    const index = node?.kind === 'tab' ? layout.children.findIndex((child) => child.id === anchor) + 1 : undefined;
    const tab: TabNode = { id: windowId('tab'), kind: 'tab', size: newShare(layout), route };
    this.set(tree_insert<WindowNode>(this.root, layout.id, tab, index) as LayoutNode);
    this.selected = tab.id;
    // A tab opened from a tab (Cmd/Ctrl+T) is where the person goes next.
    if (!this.managing) void this.activate(tab.id);
    return tab;
  }

  /** Close a tab or layout after its frames have saved. The host tab stays. */
  async close(id: string) {
    const node = tree_find<WindowNode>(this.root, id);
    if (!node || id === ROOT_LAYOUT || tabs(node as LayoutNode).some((tab) => tab.host)) return false;
    for (const tab of node.kind === 'tab' ? [node] : tabs(node)) if (!await this.save(tab.id)) return false;
    const parent = tree_parent<WindowNode>(this.root, id);
    this.set(tree_remove<WindowNode>(this.root, id) as LayoutNode);
    this.selected = parent?.id ?? ROOT_LAYOUT;
    return true;
  }

  /** Ask a tab to save its open file; true when it has nothing unsaved. */
  save(tab: string) {
    const frame = this.frames.get(tab);
    if (tab === HOST_TAB) return this.host?.save() ?? Promise.resolve(true);
    // A frame still loading has nothing of its own to lose.
    if (!frame?.contentWindow || !this.ready.has(tab)) return Promise.resolve(true);
    const request = this.next++;
    return new Promise<boolean>((resolve) => {
      this.requests.set(request, resolve);
      frame.contentWindow!.postMessage({ notework: 'save', request } satisfies PaneMessage, location.origin);
    });
  }

  set(root: LayoutNode) {
    this.root = root;
    if (!tabs(root).some((tab) => tab.id === this.active)) this.active = HOST_TAB;
    this.remember();
  }

  private remember() {
    try {
      const routes = (node: WindowNode): WindowNode => node.kind === 'tab'
        ? { ...node, route: node.host ? {} : this.routes.get(node.id) ?? node.route }
        : { ...node, children: node.children.map(routes) };
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(routes(this.root)));
    } catch { /* The split lasts until the window reloads. */ }
  }
}

export const windowPanes = new WindowPanes();
