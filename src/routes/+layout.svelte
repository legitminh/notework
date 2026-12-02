<script lang="ts">
  import type { Snippet } from 'svelte';
  import '@legitminh/keyflow/styles.css';
  import '../app.css';
  import { isNativeApp, openNativeWindow } from '../lib/native-fs';
  let { children }: { children: Snippet } = $props();

  function confirmText(event: KeyboardEvent) {
    const input = event.target;
    if (event.key !== 'Enter' || event.isComposing || event.defaultPrevented ||
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
        !(input instanceof HTMLInputElement) || !['text', 'search', 'number'].includes(input.type) ||
        input.form || input.closest('.cm-editor')) return;
    event.preventDefault();
    event.stopPropagation();
    if (input.reportValidity()) input.blur();
  }

  // Ctrl+Shift+T opens another app window on Windows and Linux. macOS takes
  // Cmd+Shift+T in its Window menu before the page sees it.
  function newWindow(event: KeyboardEvent) {
    if (event.code !== 'KeyT' || !event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey ||
        event.isComposing || !isNativeApp() || /Mac|iPhone|iPad/.test(navigator.userAgent)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) void openNativeWindow();
  }
</script>

<svelte:window onkeydown={confirmText} onkeydowncapture={newWindow} />

<svelte:head>
  <link rel="manifest" href="/manifest.webmanifest" />
  <meta name="theme-color" content="#ffffff" />
</svelte:head>

{@render children()}
