<script lang="ts">
  import Action from './Action.svelte';
  import Control from './Control.svelte';
  import NativeFolderBrowser from './NativeFolderBrowser.svelte';
  import { isNativeApp, NativeFile } from '../native-fs';
  import { installExtension, installedExtensions, linkNativeExtension, removeExtension, revealExtensions, type InstalledExtension } from '../extensions';
  let input = $state<HTMLInputElement>();
  let extensions = $state.raw<InstalledExtension[]>([]);
  let message = $state('');
  let linking = $state(false);
  let busy = $state(false);
  async function refresh() { extensions = await installedExtensions(); }
  $effect(() => { void refresh(); });
  async function upload(file?: File) {
    if (!file || busy) return;
    busy = true; message = '';
    try { const manifest = await installExtension(file); message = `installed verified ${manifest.name} ${manifest.version}.`; await refresh(); }
    catch (error) { message = error instanceof Error ? error.message : String(error); }
    finally { busy = false; if (input) input.value = ''; }
  }
  async function link(selections: { handle: unknown }[]) {
    linking = false;
    const handle = selections[0]?.handle;
    if (!(handle instanceof NativeFile)) { message = 'choose a .notework-extension file.'; return; }
    busy = true;
    try { const manifest = await linkNativeExtension(handle.path); message = `connected verified ${manifest.name} ${manifest.version} by symlink.`; await refresh(); }
    catch (error) { message = error instanceof Error ? error.message : String(error); }
    finally { busy = false; }
  }
</script>

{#if linking}
  <NativeFolderBrowser onSelect={link} onCancel={() => linking = false} fileExtensions={['.notework-extension']} />
{:else}
  <input class="visually-hidden" bind:this={input} type="file" accept=".notework-extension" aria-label="extension package"
    onchange={(event) => { void upload(event.currentTarget.files?.[0]); }} />
  <Action label="install extension" onSelect={() => input?.click()} disabled={busy} />
  {#if isNativeApp()}
    <Action label="connect extension by symlink" onSelect={() => linking = true} disabled={busy} />
    <Action label="show extensions folder" onSelect={() => { void revealExtensions(); }} disabled={busy} />
    <p class="muted">choose install to copy a verified package into Notework’s managed folder, or connect a verified package by symlink for local development.</p>
  {:else}
    <p class="muted">verified extensions are stored locally in Notework’s private browser storage. browser apps do not support extension symlinks.</p>
  {/if}
  {#if message}<p role="status" class="muted">{message}</p>{/if}
  {#if extensions.length}
    <h2>downloaded extensions</h2>
    {#each extensions as extension (extension.manifest.id)}
      <div class="config-row"><span>{extension.manifest.name} {extension.manifest.version} · {extension.source}</span>
        <Control class="small-button" onclick={() => { void removeExtension(extension.manifest.id).then(refresh); }}>remove</Control></div>
      <p class="muted">{extension.manifest.description} · {extension.manifest.fileExtensions.map((value) => `.${value}`).join(', ')}</p>
    {/each}
  {:else}<p class="muted">no verified extensions are installed.</p>{/if}
{/if}
