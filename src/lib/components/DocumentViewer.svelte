<script lang="ts">
  // A text document Notework can show but not save, such as a Google Doc: formatted, selectable, read-only.
  import { getAllContexts, onMount, tick } from 'svelte';
  import { EditorView } from '@codemirror/view';
  import { EditorState } from '@codemirror/state';
  import Control from './Control.svelte';
  import StorageNotice from './StorageNotice.svelte';
  import { displayExtensions } from '../display-extensions';
  import { svgPages } from '../svg-pages';
  import { decodedChunks, inspectTextFile } from '../text-resource';
  import { wikiCatalog } from '../wiki';
  import type { LocalFile } from '../filesystem';
  import type { PreviewLocation } from '../preview-location';
  import type { Workspace, StateNode } from '../workspace';

  let { workspace, node, wrapLines, prettyFontSize, prettyMargin, showLineNumbers, onExit, onOpenReference }: {
    workspace: Workspace; node: StateNode; wrapLines: boolean; prettyFontSize: boolean; prettyMargin: boolean; showLineNumbers: boolean;
    onExit: () => void | Promise<void>; onOpenReference: (id: string, location?: PreviewLocation) => void;
  } = $props();
  const context = getAllContexts();
  let toolbar = $state<HTMLDivElement>();
  let host: HTMLDivElement;
  let loading = $state(true);
  let error = $state.raw<unknown>();
  export async function saveForNavigation() { return true; }
  export async function focusToolbar() { await tick(); toolbar?.querySelector('button')?.focus({ preventScroll: true }); }

  onMount(() => {
    const abort = new AbortController();
    let view: EditorView | undefined, catalog: Promise<StateNode[]> | undefined;
    void (async () => {
      try {
        const file = await (await workspace.handle(node.id) as LocalFile).getFile();
        const format = await inspectTextFile(file);
        if (!format) throw new Error('this file cannot be shown as text.');
        let doc = '';
        for await (const chunk of decodedChunks(file, format)) doc += chunk;
        if (abort.signal.aborted) return;
        view = new EditorView({ parent: host, state: EditorState.create({ doc, extensions: displayExtensions({
          workspace, node, wrapLines, prettyFontSize, prettyMargin, showLineNumbers, ancestors: [node.id], context, onOpenReference, label: node.name,
          catalog: () => catalog ??= wikiCatalog(workspace, abort.signal), pages: svgPages(() => {}, () => false, true).field }) }) });
      } catch (cause) { if (!abort.signal.aborted) error = cause; }
      finally { loading = false; }
    })();
    return () => { abort.abort(); view?.destroy(); };
  });
</script>

<div class="document-editor document-viewer">
  <div class="editor-controls" role="group" aria-label="viewer toolbar" tabindex="-1" bind:this={toolbar}>
    <Control persistent onclick={onExit}>exit</Control>
    <span class="muted">{node.name} · read-only</span>
  </div>
  {#if loading}<p class="muted" role="status">opening document…</p>{/if}
  <div class="document-text" bind:this={host}></div>
  {#if error}<StorageNotice {error} />{/if}
</div>

<style>
  .editor-controls { display: flex; flex-wrap: wrap; align-items: center; gap: .5em; margin-bottom: .5em; }
  .document-text { user-select: text; -webkit-user-select: text; }
</style>
