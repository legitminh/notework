<script lang="ts">
  import type { Snippet } from 'svelte';
  import Control from './Control.svelte';
  // A navigation tool with a ? to its left that shows what the tool does.
  let { label, text, children }: { label: string; text: string; children: Snippet } = $props();
  let open = $state(false);
  const id = $props.id();
</script>

<div class="tool-help-row" data-tool-help={label}>
  <Control class="tool-help-toggle" onclick={() => { open = !open; }} aria-label={`what ${label} does`} aria-pressed={open} title={`what ${label} does`}>?</Control>
  <div class="tool-help-tool">{@render children()}</div>
</div>
{#if open}<p class="muted tool-help" id={`tool-help-${id}`} role="note" aria-label={`what ${label} does`}>{text}</p>{/if}
