<script lang="ts">
  // Opening a media file shows it read-only with playback controls; there is nothing to save.
  import { tick } from 'svelte';
  import Control from './Control.svelte';
  import StorageNotice from './StorageNotice.svelte';
  import MediaView from './MediaView.svelte';
  import type { Workspace, StateNode } from '../workspace';

  let { workspace, node, onExit }: { workspace: Workspace; node: StateNode; onExit: () => void | Promise<void> } = $props();
  let toolbar = $state<HTMLDivElement>();
  let error = $state.raw<unknown>();
  export async function saveForNavigation() { return true; }
  export async function focusToolbar() { await tick(); toolbar?.querySelector('button')?.focus({ preventScroll: true }); }
</script>

<div class="document-editor media-viewer">
  <div class="editor-controls" role="group" aria-label="viewer toolbar" tabindex="-1" bind:this={toolbar}>
    <Control persistent onclick={onExit}>exit</Control>
    <span class="muted">{node.name} · read-only</span>
  </div>
  <MediaView {workspace} {node} controls onError={(cause) => { error = cause; }} />
  {#if error}<StorageNotice {error} />{/if}
</div>

<style>
  .media-viewer .editor-controls { display: flex; flex-wrap: wrap; align-items: center; gap: .5em; margin-bottom: .5em; }
</style>
