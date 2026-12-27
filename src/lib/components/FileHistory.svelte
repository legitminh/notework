<script lang="ts">
  // The versions of a synced file, newest first, and a read-only view of the chosen one below it.
  import { onMount } from 'svelte';
  import Action from './Action.svelte';
  import StorageNotice from './StorageNotice.svelte';
  import type { FileHistory, FileVersion } from '../file-history';
  import { canvasBlob, composite, imageFormat, readImage } from '../images';
  import { mediaKind, mediaType, type MediaKind } from '../media';
  import { decodedChunks, inspectTextFile } from '../text-resource';

  let { history, name, wrapLines }: { history: FileHistory; name: string; wrapLines: boolean } = $props();
  type View = { kind: 'text'; text: string } | { kind: MediaKind; url: string } | { kind: 'deleted' | 'unreadable' };
  let versions = $state.raw<FileVersion[]>([]);
  let more = $state(false);
  let loading = $state(false);
  let error = $state.raw<unknown>();
  let chosen = $state.raw<FileVersion>();
  let view = $state.raw<View>();
  let viewError = $state.raw<unknown>();
  let page = 0;
  let active = true;
  let request = 0;

  const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const title = (version: FileVersion) => `${version.date ? dates.format(version.date) : 'unknown date'} · ${version.message}`;
  const release = () => { if (view && 'url' in view) URL.revokeObjectURL(view.url); view = undefined; };

  async function load() {
    if (loading) return;
    loading = true; error = undefined;
    try {
      const next = await history.versions(page + 1);
      if (!active) return;
      page++; more = next.more; versions = [...versions, ...next.versions];
    } catch (cause) { if (active) error = cause; }
    finally { loading = false; }
  }

  async function read(blob: Blob | null): Promise<View> {
    if (!blob) return { kind: 'deleted' };
    const file = new File([blob], name);
    // HEIC and ORA need Notework's decoder; browsers show the other images themselves.
    if (['heic', 'ora'].includes(imageFormat(name) ?? '')) {
      return { kind: 'image', url: URL.createObjectURL(await canvasBlob(await composite(await readImage(file)))) };
    }
    const media = mediaKind(name);
    if (media) return { kind: media, url: URL.createObjectURL(new Blob([blob], { type: mediaType(name) })) };
    const format = await inspectTextFile(file);
    if (!format) return { kind: 'unreadable' };
    let text = '';
    for await (const chunk of decodedChunks(file, format)) text += chunk;
    return { kind: 'text', text };
  }

  async function choose(version: FileVersion) {
    const current = ++request, close = chosen?.id === version.id;
    release(); viewError = undefined;
    // Choosing the open version again closes it.
    chosen = close ? undefined : version;
    if (close) return;
    try {
      const next = await read(await history.content(version.id));
      if (active && current === request) view = next;
      else if ('url' in next) URL.revokeObjectURL(next.url);
    } catch (cause) { if (active && current === request) viewError = cause; }
  }

  onMount(() => {
    void load();
    return () => { active = false; release(); };
  });
</script>

<section class="panel" aria-labelledby="history-heading">
  <h2 id="history-heading">file history</h2>
  <p class="muted">versions of {name} on {history.service}, newest first. versions from before a rename or move are listed under the old name only.</p>
  {#if history.unpublished()}<p class="notice">this file has changes that are not on {history.service} yet, so they are not listed.</p>{/if}
  <ol aria-label="versions">
    {#each versions as version (version.id)}
      <li class:chosen={chosen?.id === version.id} aria-current={chosen?.id === version.id ? 'true' : undefined}>
        <Action label={title(version)} onSelect={() => { void choose(version); }} />
        {#if version.author}<span class="muted">{version.author}</span>{/if}
        {#if chosen?.id === version.id}
          <section class="version" aria-label="chosen version">
            {#if viewError}<StorageNotice error={viewError} />
            {:else if !view}<p class="muted" role="status">opening version…</p>
            {:else if view.kind === 'deleted'}<p class="muted">this version deleted the file.</p>
            {:else if view.kind === 'unreadable'}<p class="muted">this version cannot be shown here.</p>
            {:else if view.kind === 'text'}<pre class:wrap={wrapLines}>{view.text}</pre>
            {:else if view.kind === 'image'}<img src={view.url} alt={`${name}, ${title(version)}`} />
            {:else if view.kind === 'video'}<!-- svelte-ignore a11y_media_has_caption --><video src={view.url} controls preload="metadata" aria-label={`video ${name}`}></video>
            {:else if view.kind === 'audio'}<audio src={view.url} controls aria-label={`audio ${name}`}></audio>
            {:else if view.kind === 'pdf'}<iframe src={view.url} title={`PDF ${name}`}></iframe>{/if}
          </section>
        {/if}
      </li>
    {/each}
  </ol>
  {#if error}<StorageNotice {error} /><Action label="try again" onSelect={load} disabled={loading} />
  {:else if loading}<p class="muted" role="status">loading versions…</p>
  {:else if more}<Action label="older versions" onSelect={load} />
  {:else if !versions.length}<p class="muted">{history.service} has no versions of this file yet.</p>{/if}
</section>

<style>
  ol { list-style: none; margin: 0; padding: 0; overflow-wrap: anywhere; }
  li.chosen > :global(.action) { font-weight: 700; }
  .version { margin-block: calc(var(--min-box) / 4) calc(var(--min-box) / 2); border-block: 1px solid var(--tertiary); }
  pre { margin: 0; font: inherit; font-size: .5em; line-height: 1.7; overflow-x: auto; user-select: text; -webkit-user-select: text; }
  pre.wrap { white-space: pre-wrap; overflow-wrap: anywhere; }
  img, video, audio, iframe { display: block; width: 100%; max-width: 100%; border: 0; }
  img { background: repeating-conic-gradient(#e8e8e8 0 25%, #fff 0 50%) 0 0 / 16px 16px; }
  iframe { height: 80vh; }
</style>
