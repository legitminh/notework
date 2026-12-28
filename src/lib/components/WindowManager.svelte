<!--
  Window management: the left half of the window. Its toolbar acts on the chosen tab or layout,
  and the tabs are leaves of the layout tree below it (Keyflow's tree editor, as for folders and
  layers). The shrunken window on the right shows the result; choosing a tab there chooses it,
  and each tab's key, 0 to f in reading order, goes to that tab and leaves. Its borders can be dragged at any time or chosen and moved in layout settings.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import { Button, ExitButton, Icon, InputFrame, NumberBox, StaticButton, TreeEditor, keypath_visibility, tree_empty_branches, tree_find, tree_move, tree_parent, tree_update, tree_wrap } from '@legitminh/keyflow';
  import ChoiceMenu from './ChoiceMenu.svelte';
  import { borderPosition, borders, evenLayout, layoutOf, moveBorder, tabRects, windowId, HOST_TAB, ROOT_LAYOUT, type Border, type Direction, type LayoutNode, type WindowNode } from '../window-layout';
  import { windowPanes } from '../window-panes.svelte';
  import { isNativeApp, openNativeWindow } from '../native-fs';

  let { width, height, scale, offset, dragBorder }: {
    width: number; height: number; scale: number; offset: { x: number; y: number };
    dragBorder: (event: PointerEvent, border: Border, screen: (x: number, y: number) => { x: number; y: number }) => void;
  } = $props();

  let settings = $state(false), moving = $state(false), alert = $state('');
  let border = $state<{ layout: string; index: number }>();
  let overlay = $state<HTMLDivElement>();
  const root = $derived(windowPanes.root);
  const chosen = $derived(tree_find<WindowNode>(root, windowPanes.selected) ?? root);
  const layout = $derived(layoutOf(root, chosen.id) ?? root);
  const rects = $derived(tabRects(root));
  /** Tab keys, 0 to f, reading left to right and then top to bottom. */
  const TAB_KEYS = '0123456789abcdef';
  const tabKeys = $derived(new Map([...rects].sort(([, a], [, b]) => (a.y - b.y) || (a.x - b.x))
    .slice(0, TAB_KEYS.length).map(([id], index) => [id, TAB_KEYS[index]])));
  const lines = $derived(borders(root));
  const chosenBorder = $derived(border ? lines.find((line) => line.layout === border!.layout && line.index === border!.index) : undefined);
  const holdsHost = (node: WindowNode): boolean => node.kind === 'tab' ? !!node.host : node.children.some(holdsHost);

  const describe = (node: WindowNode) => windowPanes.host?.describe(windowPanes.routeOf(node.id)) ?? 'home';
  function name(node: WindowNode) {
    if (node.kind === 'layout') return node.id === ROOT_LAYOUT ? `root · ${node.direction}` : `${node.direction} layout`;
    return node.host ? `this tab · ${describe(node)}` : `tab · ${describe(node)}`;
  }

  function choose(id: string) { windowPanes.selected = id; alert = ''; }

  async function leave() {
    const empty = tree_empty_branches<WindowNode>(root);
    if (empty.length) {
      alert = `a ${name(empty[0])} has no tabs. add a tab to it, move one into it, or close it before leaving window management.`;
      windowPanes.selected = empty[0].id;
      return;
    }
    const tab = chosen.kind === 'tab' ? chosen.id : windowPanes.active;
    windowPanes.managing = false;
    await tick();
    // Return to the chosen tab, so the next keys go to it.
    await windowPanes.activate(tab);
  }

  /** Go to a tab: choose it, leave window management, and make it the active tab. */
  function enter(id: string) { choose(id); void leave(); }

  function addTab() { windowPanes.addTab({}, chosen.id); alert = ''; }
  function addLayout() {
    if (chosen.id === ROOT_LAYOUT) return;
    // A new layout splits the other way from the one around it.
    const outer = tree_parent<WindowNode>(root, chosen.id) as LayoutNode | undefined;
    const direction: Direction = outer?.direction === 'horizontal' ? 'vertical' : 'horizontal';
    const id = windowId('layout');
    windowPanes.set(tree_wrap<WindowNode>(root, chosen.id, { id, kind: 'layout', direction, size: chosen.size, children: [] }) as LayoutNode);
    windowPanes.selected = id;
  }
  function newWindow() {
    if (isNativeApp()) void openNativeWindow().catch((cause) => { alert = String(cause); });
    else window.open('/', '_blank');
  }
  async function close() {
    if (holdsHost(chosen)) { alert = 'this tab is the window itself, so it stays. close the other tabs instead.'; return; }
    if (!await windowPanes.close(chosen.id)) alert = 'a tab could not save its file, so it stays open.';
  }
  function setDirection(direction: string) {
    windowPanes.set(tree_update<WindowNode>(root, layout.id, (node) => node.kind === 'layout' ? { ...node, direction: direction as Direction } : node) as LayoutNode);
    border = undefined;
  }
  const position = $derived(chosenBorder ? Math.round(borderPosition(root, chosenBorder.layout, chosenBorder.index) * 1000) / 10 : 0);
  function nudge(step: number) {
    if (!chosenBorder) return;
    windowPanes.set(moveBorder(root, chosenBorder.layout, chosenBorder.index, borderPosition(root, chosenBorder.layout, chosenBorder.index) + step));
  }
  function setPosition(percent: number) {
    if (chosenBorder) windowPanes.set(moveBorder(root, chosenBorder.layout, chosenBorder.index, percent / 100));
  }

  /** Pointer position to fractions of the full window, inside the shrunken preview. */
  function screen(x: number, y: number) {
    const box = overlay!.getBoundingClientRect();
    return { x: (x - box.left - offset.x) / (width * scale), y: (y - box.top - offset.y) / (height * scale) };
  }
  const shown = (rect: { x: number; y: number; width: number; height: number }) =>
    `left:${offset.x + rect.x * width * scale}px;top:${offset.y + rect.y * height * scale}px;width:${rect.width * width * scale}px;height:${rect.height * height * scale}px`;
</script>

<InputFrame active name="window management">
  <section class="window-manager" aria-label="window management">
    <TreeEditor {root} selected={chosen.id} label="tabs" {name} bind:moving move_tool={!settings}
      onselect={choose} onmove={(id, move) => { windowPanes.set(tree_move<WindowNode>(root, id, move) as LayoutNode); alert = ''; }}>
      {#snippet tools()}
        {#if settings}
          <ExitButton label="finish layout settings" on_close={() => { settings = false; border = undefined; }} />
          <ChoiceMenu label={layout.id === ROOT_LAYOUT ? 'root direction' : 'layout direction'} value={layout.direction}
            choices={[{ id: 'horizontal', label: 'horizontal' }, { id: 'vertical', label: 'vertical' }]} onchange={setDirection} />
          {#if chosenBorder}
            {@const across = chosenBorder.direction === 'horizontal'}
            <Button repeat={{ accelerate: true }} on_close={() => nudge(-0.01)}><Icon name={across ? 'arrow-left' : 'arrow-up'} label={across ? 'move border left' : 'move border up'} /></Button>
            <NumberBox value={position} min={5} max={95} step={0.1} digits={1} unit="%" width="6ch" label="border position" onchange={setPosition} />
            <Button repeat={{ accelerate: true }} on_close={() => nudge(0.01)}><Icon name={across ? 'arrow-right' : 'arrow-down'} label={across ? 'move border right' : 'move border down'} /></Button>
            <Button on_close={() => windowPanes.set(evenLayout(root, chosenBorder.layout))}><Icon name="reset" /> even split</Button>
          {/if}
        {:else}
          <ExitButton label="leave window management" on_close={leave} />
          <Button on_close={addTab}><Icon name="plus" /> tab</Button>
          <Button disabled={chosen.id === ROOT_LAYOUT} on_close={addLayout}><Icon name="plus" /> layout</Button>
          <Button on_close={newWindow}><Icon name="plus" /> window</Button>
          <Button disabled={chosen.id === ROOT_LAYOUT} on_close={() => { void close(); }}><Icon name="trash" /> close</Button>
          <Button on_close={() => { settings = true; moving = false; }}><Icon name="settings" /> layout settings</Button>
        {/if}
      {/snippet}
    </TreeEditor>
    {#if settings}<p class="muted" role="status">{chosenBorder ? 'move the border with the arrows or type where it goes. other borders stay where they are.' : 'choose a border in the window to move it.'}</p>{/if}
    {#if alert}<p class="notice" role="alert">{alert}</p>{/if}
  </section>
  <div class="window-preview" bind:this={overlay}>
    {#each [...rects] as [id, rect] (id)}
      <!-- The tab list chooses tabs by key; the preview is a pointer shortcut to the same choice. -->
      {@const key = tabKeys.get(id)}
      <div class="preview-tab" class:chosen={id === chosen.id} role="presentation" style={shown(rect)} onclick={() => choose(id)}>
        <!-- A new key is a new button: tabs trading keys give up their old ones before either takes its new one. -->
        {#key key}{#if key}<span class="tab-key"><StaticButton keys={key} label={`go to tab ${key}`} on_close={() => enter(id)}>{keypath_visibility.visible ? '' : key}</StaticButton></span>{/if}{/key}
      </div>
    {/each}
    {#each lines as line (`${line.layout}:${line.index}`)}
      {@const at = line.rect}
      <div class="preview-border" class:vertical={line.direction === 'vertical'} class:chosen={chosenBorder === line} role="presentation"
        style={shown(at)} onpointerdown={(event) => { border = { layout: line.layout, index: line.index }; dragBorder(event, line, screen); }}>
        {#if settings}
          <span class="border-choice"><Button on_close={() => { border = { layout: line.layout, index: line.index }; }}>border {line.index + 1}{chosenBorder === line ? ' ✓' : ''}</Button></span>
        {/if}
      </div>
    {/each}
  </div>
</InputFrame>


<style>
  .window-manager { position: absolute; inset: 0 50% 0 0; z-index: 20; overflow: auto; box-sizing: border-box; padding: calc(var(--min-box) / 4);
    background: var(--background); border-right: 1px solid var(--tertiary); display: flex; flex-direction: column; gap: calc(var(--min-box) / 4); }
  .window-preview { position: absolute; inset: 0; z-index: 10; pointer-events: none; }
  .preview-tab, .preview-border { position: absolute; pointer-events: auto; }
  .preview-tab { box-sizing: border-box; cursor: pointer; display: flex; align-items: center; justify-content: center; }
  /* Only the key, in a soft circle of its theme color that fades out into the tab behind it. */
  .tab-key :global(button) { background: transparent; border: 0; box-shadow: none; padding: 0; }
  .tab-key :global(.button) { display: grid; place-items: center; width: calc(var(--min-box) * 2.5); height: calc(var(--min-box) * 2.5);
    border-radius: 50%; font-size: calc(var(--min-box) * 0.8);
    background: radial-gradient(circle closest-side, var(--shortcut-pending, var(--background)) 50%, color-mix(in srgb, var(--shortcut-pending, var(--background)) 50%, transparent) 75%, transparent); }
  .tab-key :global(.route) { color: var(--primary); }
  .tab-key :global(.button > *) { grid-area: 1 / 1; }
  .tab-key :global(.button > *), .tab-key :global(.route > *) { background: transparent !important; }
  .preview-tab.chosen { outline: 3px solid var(--primary); outline-offset: -3px; background: color-mix(in srgb, var(--primary) 8%, transparent); }
  .preview-border { z-index: 1; touch-action: none; cursor: col-resize; margin-left: -6px; padding-inline: 6px; display: flex; align-items: center; justify-content: center; }
  .preview-border.vertical { cursor: row-resize; margin-left: 0; margin-top: -6px; padding-inline: 0; padding-block: 6px; }
  .preview-border:hover, .preview-border.chosen { background: color-mix(in srgb, var(--primary) 25%, transparent); }
  .border-choice { white-space: nowrap; }
</style>
