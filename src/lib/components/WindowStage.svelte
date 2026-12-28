<!--
  The window's tabs. With one tab the page is shown as it always was. With several, the host page
  takes its tab's area and every other tab is a frame of the app, placed by the layout; borders
  between tabs can be dragged. Only the active tab takes input: the others are inert, hide their
  keypaths, and a click on one makes it active. While window management is open, all of it shrinks into the right
  half, keeping its aspect and centered, and the manager takes the left half.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import { borders, moveBorder, tabRects, tabs, HOST_TAB, type Border, type Rect } from '../window-layout';
  import { paneTab, routeQuery, showKeypaths, windowPanes } from '../window-panes.svelte';
  import WindowManager from './WindowManager.svelte';

  let { children }: { children: Snippet } = $props();
  let width = $state(0), height = $state(0);
  const managing = $derived(windowPanes.managing && !paneTab);
  const boxed = $derived(!paneTab && (windowPanes.split || managing));
  const rects = $derived(tabRects(windowPanes.root));
  const lines = $derived(borders(windowPanes.root));
  /** Frames keep the order they were made in: moving an iframe in the page would reload it. */
  let order = $state<string[]>([]);
  $effect(() => {
    const current = tabs(windowPanes.root).filter((tab) => !tab.host);
    const ids = new Set(current.map((tab) => tab.id));
    const kept = order.filter((id) => ids.has(id));
    const added = current.map((tab) => tab.id).filter((id) => !kept.includes(id));
    if (added.length || kept.length !== order.length) order = [...kept, ...added];
  });
  const active = $derived(windowPanes.split ? windowPanes.active : HOST_TAB);
  // The host page hides its keypaths while another tab is active. In window management its
  // keypaths are the manager's, so they stay, and the shrunken host hides its own by style.
  $effect(() => { if (!paneTab) showKeypaths(managing || active === HOST_TAB); });
  $effect(() => { void active; void managing; void order; windowPanes.announce(); });
  const frameTab = (id: string) => tabs(windowPanes.root).find((tab) => tab.id === id);

  // The shrunken window in the right half: as large as fits with a margin, keeping its aspect.
  const MARGIN = 16;
  const scale = $derived(managing && width && height ? Math.min((width / 2 - 2 * MARGIN) / width, (height - 2 * MARGIN) / height) : 1);
  const offset = $derived(managing ? { x: width / 2 + (width / 2 - width * scale) / 2, y: (height - height * scale) / 2 } : { x: 0, y: 0 });

  const place = (rect: Rect | undefined) => rect ? `left:${rect.x * 100}%;top:${rect.y * 100}%;width:${rect.width * 100}%;height:${rect.height * 100}%` : 'display:none';

  function attach(frame: HTMLIFrameElement, tab: string) {
    const release = windowPanes.attach(tab, frame);
    return { destroy: release };
  }

  /** Drag a border; `screen` maps a pointer position to window fractions (the preview is shrunken). */
  let dragging = $state(false);
  export function dragBorder(event: PointerEvent, border: Border, screen: (x: number, y: number) => { x: number; y: number }) {
    if (event.button !== 0) return;
    event.preventDefault();
    const target = event.currentTarget as HTMLElement;
    target.setPointerCapture(event.pointerId);
    dragging = true;
    const move = (pointer: PointerEvent) => {
      const at = screen(pointer.clientX, pointer.clientY);
      const position = border.direction === 'horizontal' ? (at.x - border.area.x) / border.area.width : (at.y - border.area.y) / border.area.height;
      windowPanes.set(moveBorder(windowPanes.root, border.layout, border.index, position));
    };
    const end = () => {
      dragging = false;
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  }
  const fullScreen = (x: number, y: number) => ({ x: x / width, y: y / height });
</script>

<div class="window-stage" class:boxed class:managing class:dragging bind:clientWidth={width} bind:clientHeight={height}>
  <div class="window-screen" style:transform={managing ? `translate(${offset.x}px, ${offset.y}px) scale(${scale})` : undefined}>
    <div class="window-tab window-host" style={boxed ? place(rects.get(HOST_TAB)) : undefined} inert={managing || active !== HOST_TAB}>{@render children()}</div>
    {#if !paneTab}
      {#each order as id (id)}
        {@const tab = frameTab(id)}
        {#if tab}
          <iframe class="window-tab" title={`tab: ${windowPanes.host?.describe(tab.route) ?? 'home'}`} src={routeQuery(tab.id, tab.route)}
            style={place(rects.get(id))} use:attach={id} inert={managing || active !== id}></iframe>
        {/if}
      {/each}
      {#if windowPanes.split && !managing}
        {#each [...rects] as [id, rect] (id)}
          <!-- A pointer shortcut: window management chooses the active tab by key. -->
          {#if id !== active}<div class="tab-cover" role="presentation" style={place(rect)}
            onpointerdown={(event) => { if (event.button === 0) { event.preventDefault(); void windowPanes.activate(id); } }}></div>{/if}
        {/each}
        {#each lines as border (`${border.layout}:${border.index}`)}
          <div class="window-border" class:vertical={border.direction === 'vertical'} role="separator" aria-orientation={border.direction === 'horizontal' ? 'vertical' : 'horizontal'}
            style={`left:${border.rect.x * 100}%;top:${border.rect.y * 100}%;width:${border.rect.width * 100}%;height:${border.rect.height * 100}%`}
            onpointerdown={(event) => dragBorder(event, border, fullScreen)}></div>
        {/each}
      {/if}
    {/if}
  </div>
  {#if managing}<WindowManager {width} {height} {scale} {offset} {dragBorder} />{/if}
</div>

<style>
  .window-stage { position: relative; flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
  .window-screen { display: contents; }
  .window-host { display: contents; }
  .boxed .window-screen { display: block; position: absolute; inset: 0; transform-origin: 0 0; overflow: hidden; }
  /* A tab is its own small window: fixed overlays and the editor's pinned viewport stay inside it. */
  .boxed .window-tab { position: absolute; box-sizing: border-box; overflow: hidden; border: 0; margin: 0; }
  .boxed .window-host { display: flex; flex-direction: column; transform: translateZ(0); background: var(--background);
    --visible-top: 0px; --visible-left: 0px; --visible-width: 100%; --visible-height: 100%; }
  .boxed iframe.window-tab { background: var(--background); }
  .managing .window-screen { outline: 1px solid var(--tertiary); box-shadow: 0 2px 16px #0003; }
  .dragging iframe { pointer-events: none; }
  .tab-cover { position: absolute; z-index: 4; }
  /* Keys go to the manager, so the shrunken host shows no keypaths of its own. */
  .managing .window-host :global(.route) { visibility: hidden; }
  .window-border { position: absolute; z-index: 5; touch-action: none; cursor: col-resize; margin-left: -4px; padding-inline: 4px;
    background: linear-gradient(var(--tertiary), var(--tertiary)) center / 1px 100% no-repeat; }
  .window-border.vertical { cursor: row-resize; margin-left: 0; margin-top: -4px; padding-inline: 0; padding-block: 4px; background-size: 100% 1px; }
  .window-border:hover, .dragging .window-border { background-color: color-mix(in srgb, var(--primary) 12%, transparent); }
</style>
