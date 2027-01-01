<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { Shortcut } from '@legitminh/keyflow';
  import Control from './Control.svelte';
  let { label, onSelect, children, disabled = false, iconOnly = false, exit = false, missing = false, unavailable = false, keys, dropFolder, dropActive = false }: {
    label: string; onSelect: () => void; children?: Snippet; disabled?: boolean; iconOnly?: boolean; exit?: boolean; keys?: Shortcut;
    missing?: boolean; unavailable?: boolean;
    /** The folder that files dropped from the system file manager onto this action are copied into. */
    dropFolder?: string; dropActive?: boolean;
  } = $props();
</script>

<div class="action" class:drop-active={dropActive} class:missing-resource={missing} class:unavailable-resource={unavailable} data-action={label} data-drop-folder={dropFolder}>
  {#if exit}<Control exit aria-label={label} onclick={onSelect} {disabled} {keys} />
  {:else}
    <Control onclick={onSelect} {disabled} {keys} title={iconOnly ? label : undefined}>
      <span class:visually-hidden={iconOnly}>{label}</span>{@render children?.()}
    </Control>
  {/if}
</div>
