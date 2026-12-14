<script lang="ts">
  // A media file (image, video, audio, PDF) shown read-only, from its own bytes.
  // Notework has no editor for these, so the file is never written here.
  import { onMount } from 'svelte';
  import type { Workspace, StateNode } from '../workspace';
  import { mediaType } from '../media';

  let { workspace, node, controls = false, onError }: {
    workspace: Workspace; node: StateNode;
    /** Interactive playback controls; previews show a still view. */
    controls?: boolean;
    onError?: (error: unknown) => void;
  } = $props();
  let url = $state('');

  onMount(() => {
    let active = true, objectURL = '';
    void (async () => {
      try {
        const handle = await workspace.handle(node.id);
        if (handle.kind !== 'file') throw new Error(`${node.name} is no longer a file.`);
        const file = await handle.getFile();
        if (!active) return;
        url = objectURL = URL.createObjectURL(new Blob([file], { type: mediaType(node.name) }));
      } catch (cause) { if (active) onError?.(cause); }
    })();
    return () => { active = false; if (objectURL) URL.revokeObjectURL(objectURL); };
  });
  const failed = () => onError?.(new Error(`${node.name} could not be shown here.`));
</script>

{#if url}
  {#if node.media === 'image'}<img class="media" src={url} alt={`preview of ${node.name}`} onerror={failed} />
  {:else if node.media === 'video'}<!-- svelte-ignore a11y_media_has_caption --><video class="media" src={url} {controls} preload="metadata" aria-label={`video ${node.name}`} onerror={failed}></video>
  {:else if node.media === 'audio'}<audio class="media" src={url} controls aria-label={`audio ${node.name}`} onerror={failed}></audio>
  {:else if node.media === 'pdf'}<iframe class="media pdf" src={url} title={`PDF ${node.name}`}></iframe>{/if}
{/if}

<style>
  .media { display: block; width: 100%; max-width: 100%; height: auto; }
  audio.media { margin: 1em 0; }
  .pdf { height: 80vh; border: 0; }
</style>
