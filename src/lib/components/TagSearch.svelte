<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { InputFrame } from '@legitminh/keyflow';
  import Control from './Control.svelte';
  import Action from './Action.svelte';
  import { dialogShortcuts } from '../shortcut-scope.svelte';
  import type { ContentSearch, IndexProgress } from '../content-search';
  import type { TagResults } from '../content-index';
  import type { StateNode, Workspace } from '../workspace';

  let { workspace, index, from, label, everywhere, graphRevision, onOpen, onClose }: {
    workspace: Workspace; index: ContentSearch; from: string; label: string; everywhere: boolean; graphRevision: number;
    onOpen: (node: StateNode, position: number) => Promise<void>; onClose: () => void;
  } = $props();
  const title = $derived(everywhere ? 'search tags in all files' : 'search tags in folder children');
  let dialog: HTMLDialogElement;
  let input: HTMLInputElement;
  let heading: HTMLHeadingElement;
  let query = $state('');
  let progress = $state<IndexProgress>({ visited: 0, total: 0, errors: 0, done: false });
  let results = $state.raw<TagResults>();
  let failure = $state('');
  let busy = $state(false);
  let limit = $state(200);
  let tagLimit = $state(60);
  let rescan = $state(0);
  let generation = 0;
  let updateTimer: ReturnType<typeof setTimeout> | undefined;
  let ready = false;

  onMount(() => {
    const element = dialog;
    element.showModal();
    void tick().then(() => input.focus());
    // Keep results live: tags edited elsewhere appear on the next rescan.
    const refresh = () => { if (!document.hidden) rescan++; };
    const timer = setInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    return () => { element.close(); clearInterval(timer); window.removeEventListener('focus', refresh); clearTimeout(updateTimer); generation++; };
  });

  $effect(() => {
    void graphRevision;
    void rescan;
    const currentWorkspace = workspace, origin = from;
    const abort = new AbortController();
    ready = false; failure = '';
    progress = { visited: 0, total: 0, errors: 0, done: false };
    void index.prepare(currentWorkspace, origin, abort.signal, (status) => {
      if (abort.signal.aborted) return;
      progress = status;
      ready = true;
      if (!updateTimer) updateTimer = setTimeout(() => {
        updateTimer = undefined;
        if (!abort.signal.aborted) void search();
      }, 80);
    }).catch((error) => { if (!abort.signal.aborted) failure = String(error); });
    return () => { abort.abort(); clearTimeout(updateTimer); updateTimer = undefined; generation++; };
  });

  $effect(() => {
    void query; void limit;
    const timer = setTimeout(() => { void search(); }, 35);
    return () => clearTimeout(timer);
  });

  async function search() {
    const current = ++generation;
    if (!ready) return;
    try {
      const found = await index.tags(query, limit);
      if (current === generation) results = found;
    } catch (error) { if (current === generation) failure = String(error); }
  }

  function pick(tag: string) {
    query = `"${tag}"`;
    tagLimit = 60;
    input.focus();
  }

  async function open(node: StateNode, position: number) {
    if (busy) return;
    busy = true;
    try { await onOpen(node, position); }
    catch (error) { failure = String(error); }
    finally { busy = false; }
  }
</script>

<InputFrame active name="search tags">
  <dialog class="local-picker content-search tag-search" bind:this={dialog} use:dialogShortcuts aria-label={title}
    oncancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <Control onclick={onClose} disabled={busy}>exit search</Control>
    <h2 tabindex="-1" bind:this={heading}>{title}</h2>
    <p class="muted">find files by tag {everywhere ? 'reachable from home' : `in ${label} and its reachable children`}. case insensitive; matches tags containing your text. quote a tag, like "math", to match it exactly. results stay live as files change.</p>
    <label class="field">
      <span>tag</span>
      <input bind:this={input} bind:value={query} type="search" placeholder="start typing a tag…" autocomplete="off"
        onkeydown={(event) => {
          if (event.key === 'Escape' && !event.isComposing) {
            event.preventDefault(); event.stopPropagation(); heading.focus({ preventScroll: true });
          }
        }} />
    </label>
    <Control class="search-field-exit" onclick={() => heading.focus({ preventScroll: true })}>search results</Control>
    <Action label="edit search" onSelect={() => input.focus()} />
    <p class="tag-search-status muted" role="status" aria-live="polite">
      {#if !progress.done}indexing… {progress.visited}/{progress.total} files checked
      {:else}index ready · {progress.visited} files checked{/if}
      {#if results} · {results.tags.length} {results.tags.length === 1 ? 'tag' : 'tags'}{#if query.trim()} · {results.hits.length}{results.limited ? '+' : ''} matching {results.hits.length === 1 ? 'file' : 'files'}{/if}{/if}
      {#if progress.errors} · {progress.errors} unreadable {progress.errors === 1 ? 'resource' : 'resources'} skipped; reconnect sources in app settings.{/if}
    </p>
    {#if failure}<p class="notice" role="alert">{failure}</p>{/if}
    {#if results?.tags.length}
      <section class="tag-list" aria-label="tags">
        {#each results.tags.slice(0, tagLimit) as entry (entry.tag)}
          <Control class="tag-choice" onclick={() => pick(entry.tag)} disabled={busy}>{entry.tag} <span class="resource-hint">{entry.count}</span></Control>
        {/each}
      </section>
      {#if results.tags.length > tagLimit}<Action label="show more tags" onSelect={() => { tagLimit += 120; }} />{/if}
    {/if}
    {#if results && query.trim()}
      {#each results.hits as hit (hit.id)}
        {@const node = index.nodes.get(hit.id)}
        {#if node}
          <section class="content-search-result tag-search-result" aria-label={workspace.label(node)}>
            <Action label={node.name} onSelect={() => { void open(node, hit.position); }} disabled={busy}>
              <span class="resource-hint">{workspace.label(node)}</span>
            </Action>
            <p class="resource-hint">tags: {hit.tags.join(', ')}</p>
          </section>
        {/if}
      {/each}
      {#if results.limited}
        <p class="muted">showing {limit} matching files. narrow your tag or show more.</p>
        <Action label="show more results" onSelect={() => { limit += 200; }} />
      {/if}
    {/if}
  </dialog>
</InputFrame>
