<script lang="ts">
  import Control from './Control.svelte';
  import type { GuideStep } from '../guide';
  let { step, index, total, arrived, unavailable = false, disabled = false, onShow, onRestore, onBack, onNext, onEnd }: {
    step: GuideStep; index: number; total: number;
    /** Whether the app is at the step's place. */
    arrived: boolean;
    /** The step's introduction file is not at home. */
    unavailable?: boolean;
    disabled?: boolean;
    onShow: () => void; onRestore: () => void; onBack: () => void; onNext: () => void; onEnd: () => void;
  } = $props();
  const last = $derived(index === total - 1);
</script>

<aside class="relocate-banner guide-banner" aria-label="guide" aria-live="polite">
  <p>guide · {index + 1} of {total} · {step.title}</p>
  {#if unavailable}
    <p class="muted">notework.introduction is not at home. restore it to follow this step, or skip it with next.</p>
  {:else if arrived}
    <p class="muted guide-about">{step.about}</p>
  {:else}
    <p class="muted guide-todo">{step.todo}</p>
  {/if}
  <div class="guide-controls">
    {#if index > 0}<Control class="cancel-relocate" onclick={onBack} {disabled}>back</Control>{/if}
    {#if unavailable}
      <Control class="cancel-relocate" onclick={onRestore} {disabled}>restore introduction</Control>
    {:else if !arrived}
      <Control class="cancel-relocate" onclick={onShow} {disabled}>show me</Control>
    {/if}
    <Control class="cancel-relocate" onclick={last ? onEnd : onNext} {disabled}>{last ? 'finish guide' : 'next'}</Control>
    {#if !last}<Control class="cancel-relocate" onclick={onEnd} {disabled}>end guide</Control>{/if}
  </div>
</aside>
