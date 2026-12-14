<script lang="ts">
  import { onMount } from 'svelte';
  import FilePreview from './FilePreview.svelte';
  import type { StateNode } from '../workspace';
  import type { PrettyContext } from '../pretty-display';
  import type { PageReferenceOptions } from '../page-references';
  import { resolveFileReference } from '../wiki';
  import { loadOnline, onlineUrl, type OnlineContent } from '../online-resources';

  let { token, indent, pretty, options }: { token: string; indent: string; pretty: PrettyContext; options: PageReferenceOptions } = $props();
  let node = $state.raw<StateNode>();
  let error = $state('');
  /** An online resource: shown read-only from its site, never opened in an editor. */
  const url = $derived(onlineUrl(token));
  let online = $state.raw<OnlineContent>();
  onMount(() => {
    const abort = new AbortController();
    void (async () => {
      try {
        if (url) { online = await loadOnline(url, abort.signal); return; }
        const files = await options.catalog();
        const target = await resolveFileReference(options.workspace, options.source, token, files);
        abort.signal.throwIfAborted();
        if (!target || !files.some((file) => file.id === target.id)) throw new Error(`referenced file “${token}” is unavailable.`);
        if (options.ancestors.includes(target.id)) throw new Error(`circular page reference: ${token}`);
        if (options.ancestors.length >= 8) throw new Error('page reference nesting limit reached.');
        node = target;
      } catch (cause) { if (!abort.signal.aborted) error = cause instanceof Error ? cause.message : String(cause); }
    })();
    return () => abort.abort();
  });
</script>

<section class="page-embed" aria-label={`referenced ${url ? 'online resource' : 'file'} ${token}`} data-reference-target={node?.id} data-online={url ? online?.kind ?? 'loading' : undefined}>
  {#if url && online}
    {#if online.kind === 'image'}<img class="online-media" src={url.href} alt={`online image ${url.href}`} referrerpolicy="no-referrer" onerror={() => { error = `online image ${url.href} is unavailable.`; online = undefined; }} />
    {:else if online.kind === 'video'}<!-- svelte-ignore a11y_media_has_caption --><video class="online-media" src={url.href} controls preload="metadata"></video>
    {:else if online.kind === 'audio'}<audio src={url.href} controls preload="metadata"></audio>
    {:else if online.kind === 'text'}<pre class="online-text" style:padding-left={indent}>{online.text}</pre>{#if online.truncated}<p class="muted">only the first 2 MB is shown.</p>{/if}{/if}
    <p class="muted online-source">online, read-only · <a href={url.href} target="_blank" rel="noreferrer">{url.host}</a></p>
  {:else if node}
    <FilePreview workspace={options.workspace} {node} wrapLines={options.wrapLines} prettyFontSize={options.prettyFontSize}
      prettyMargin={options.prettyMargin} showLineNumbers={false} disabled={false} {indent} inheritedPretty={pretty}
      catalog={options.catalog} ancestors={[...options.ancestors, node.id]} onOpen={(location) => options.onOpen(node!.id, location)} onOpenReference={options.onOpen} />
  {:else if error}<p class="notice" role="status">{error}</p>
  {:else}<p class="muted" role="status">loading {token}…</p>{/if}
</section>

<style>
  .online-media { display: block; max-width: 100%; height: auto; }
  .online-text { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; user-select: text; }
  .online-source { font-size: .7em; margin: .2em 0; }
</style>
