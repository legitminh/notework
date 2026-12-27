<script lang="ts">
  import Action from './Action.svelte';
  import Control from './Control.svelte';
  import NativeFolderBrowser from './NativeFolderBrowser.svelte';
  import { isNativeApp, NativeFile } from '../native-fs';
  import { installExtension, installedExtensions, linkNativeExtension, removeExtension, revealExtensions, type InstalledExtension } from '../extensions';
  import { configureGateway } from '../agent-settings';
  import { diary } from '../diary-config.svelte';
  import { diarySetup } from '../diary/setup.svelte';
  import type { StateNode, Workspace } from '../workspace';
  let { workspace, pickFolder }: {
    workspace: Workspace;
    pickFolder: (prompt: string, allowHome: boolean) => Promise<StateNode | null | undefined>;
  } = $props();
  // Official extensions ship with Notework; their code (DiarySetup, the diary pane and store) loads
  // only when it is used. Only the small setup draft is part of settings.
  async function openDiarySetup() {
    await diarySetup.load(workspace, diary.config);
    diarySetup.open = true; message = '';
  }
  async function removeDiary() {
    diary.save({ ...diary.config, installed: false });
    void configureGateway().catch(() => {});
    message = 'removed the diary. its logs and folders are kept; add it again to use them.';
  }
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

{#if diarySetup.open}
  {#await import('../diary/DiarySetup.svelte') then { default: DiarySetup }}
    <DiarySetup {workspace} {pickFolder} onDone={(text) => { message = text; }} />
  {/await}
{:else if linking}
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
  <h2>official extensions</h2>
  <div class="config-row"><span>diary · official{diary.config.installed ? ' · added' : ''}</span>
    {#if diary.config.installed}
      <Control class="small-button" onclick={() => { void openDiarySetup(); }} disabled={busy}>configure diary</Control>
      <Control class="small-button" onclick={() => { void removeDiary(); }} disabled={busy}>remove diary</Control>
    {:else}<Control class="small-button" onclick={() => { void openDiarySetup(); }} disabled={busy}>add diary</Control>{/if}</div>
  <p class="muted">a timeline of time-stamped logs: write quick logs, tag documents with \extension diary[time], and let agents log and query it over MCP.</p>
  {#if extensions.length}
    <h2>downloaded extensions</h2>
    {#each extensions as extension (extension.manifest.id)}
      <div class="config-row"><span>{extension.manifest.name} {extension.manifest.version} · {extension.source}</span>
        <Control class="small-button" onclick={() => { void removeExtension(extension.manifest.id).then(refresh); }}>remove</Control></div>
      <p class="muted">{extension.manifest.description} · {extension.manifest.fileExtensions.map((value) => `.${value}`).join(', ')}</p>
    {/each}
  {:else}<p class="muted">no verified extensions are installed.</p>{/if}
{/if}
