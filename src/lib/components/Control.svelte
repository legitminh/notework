<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import { Button, ButtonPositional, ExitButton, Interactable, StaticButton, type Shortcut } from '@legitminh/keyflow';
  import { shortcutScope } from '../shortcut-scope.svelte';

  let { children, onclick, disabled = false, keys, registered = true, persistent = false, glide = false, terminal = false, bare = false, exit = false, class: className = '', 'aria-label': ariaLabel, 'aria-keyshortcuts': ariaKeys, 'aria-pressed': ariaPressed, title }: {
    children?: Snippet;
    onclick: () => void;
    disabled?: boolean;
    keys?: Shortcut;
    registered?: boolean;
    /** Always-present controls (exit, toolbar tools): Keyflow's default persistent Button, registered even when offscreen. */
    persistent?: boolean;
    /** Keyflow menu glide: trigger when a held press glides onto it; the menu stays open. */
    glide?: boolean;
    /** Keyflow menu terminal: releasing a glide on it triggers it and closes the menu. */
    terminal?: boolean;
    /** Only for the pointer: no key of its own and none shown, for what has a well-known shortcut elsewhere. */
    bare?: boolean;
    /** Leaves a pane: Keyflow's ⎋, drawn with or without key labels. Name it with aria-label. Without `keys` it is only for the pointer, in a dialog that handles Escape itself. */
    exit?: boolean;
    class?: string;
    'aria-label'?: string;
    'aria-keyshortcuts'?: string;
    'aria-pressed'?: boolean;
    /** Hover tooltip; icon-only controls default it to their aria-label. */
    title?: string;
  } = $props();
  let host = $state<HTMLSpanElement>();
  const available = $derived.by(() => {
    const modal = shortcutScope.dialog;
    if (!host) return false;
    const dialog = host.closest('dialog');
    return (!dialog || dialog === modal) && (!modal || modal.contains(host));
  });
  // Keep Notework's names, existing editor shortcuts and toggle semantics on
  // the actual button while Keyflow handles disabled state and registration.
  $effect(() => {
    const element = host;
    const attributes = { 'aria-label': ariaLabel, 'aria-keyshortcuts': ariaKeys, 'aria-pressed': ariaPressed, title };
    void available; void disabled; void keys; void registered; void title;
    let active = true;
    let observer: MutationObserver | undefined;
    void tick().then(() => {
      if (!active || !element) return;
      const update = () => {
        const button = element.querySelector('button');
        if (!button) return;
        // Route labels are visual instructions, not part of the action's name.
        const content = (button.querySelector('.content') ?? button).cloneNode(true) as HTMLElement;
        content.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove());
        const name = ariaLabel ?? content.textContent?.trim();
        if (name) button.setAttribute('aria-label', name);
        const tooltip = title ?? (ariaLabel && !content.textContent?.trim() ? ariaLabel : undefined);
        if (tooltip) button.setAttribute('title', tooltip); else button.removeAttribute('title');
        for (const [name, value] of Object.entries(attributes)) {
          if (name === 'aria-label' || name === 'title') continue;
          if (value === undefined) button.removeAttribute(name);
          else button.setAttribute(name, String(value));
        }
      };
      update();
      observer = new MutationObserver(update);
      observer.observe(element, { childList: true, characterData: true, subtree: true });
    });
    return () => { active = false; observer?.disconnect(); };
  });
</script>

<span class={`control ${className}`} bind:this={host}>
  {#if exit}
    <ExitButton keys={keys ?? null} label={ariaLabel} disabled={disabled || !available} on_close={onclick} />
  {:else if bare}
    <Interactable registered={false} disabled={disabled || !available} on_close={onclick}>{@render children?.()}</Interactable>
  {:else if keys}
    <StaticButton {keys} {registered} {glide} {terminal} disabled={disabled || !available} on_close={onclick}>{@render children?.()}</StaticButton>
  {:else if host?.closest('dialog')}
    <Button {registered} {glide} {terminal} disabled={disabled || !available} on_close={onclick}>{@render children?.()}</Button>
  {:else if !registered || persistent}
    <Button {registered} {glide} {terminal} disabled={disabled || !available} on_close={onclick}>{@render children?.()}</Button>
  {:else}
    <ButtonPositional {glide} {terminal} disabled={disabled || !available} on_close={onclick}>{@render children?.()}</ButtonPositional>
  {/if}
</span>
