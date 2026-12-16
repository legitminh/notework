<script lang="ts">
  import { onMount } from 'svelte';
  import CanvasSizeForm from './CanvasSizeForm.svelte';
  import Action from './Action.svelte';
  import StorageNotice from './StorageNotice.svelte';
  import { assetTypes, assetName, validAssetName, validAssetInput, type AssetType } from '../asset-types';
  import { stripFilenameEditingArtifacts } from '../filenames';
  import { newVisualDocumentText } from '../visual-documents';

  let { path, machineFolder, githubFolder = false, busy, supported, error, onCreate, onLink, onImport, onCancel }: {
    path: string;
    machineFolder: boolean;
    githubFolder?: boolean;
    busy: boolean;
    supported: boolean;
    error: unknown;
    onCreate: (name: string, type: AssetType) => void;
    /** Pick any resource in nav mode and link to it from this folder. */
    onLink?: () => void;
    /** Copy files or a folder picked in the system file dialog into this folder. */
    onImport?: (files: File[]) => void;
    onCancel: () => void;
  } = $props();
  let fileInput = $state<HTMLInputElement>();
  let folderInput = $state<HTMLInputElement>();
  // Folder picking is missing where the system dialog cannot return a folder (iPhone and iPad).
  const folders = typeof HTMLInputElement !== 'undefined' && 'webkitdirectory' in HTMLInputElement.prototype &&
    !/iPhone|iPad|iPod/.test(navigator.userAgent) && !(navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function picked(input: HTMLInputElement) {
    const files = [...input.files ?? []];
    input.value = '';
    if (files.length) onImport?.(files);
  }
  let name = $state('');
  let rasterType = $state<AssetType>();
  let input: HTMLInputElement;
  onMount(() => input.focus());
</script>

<section aria-labelledby="create-heading">
  <Action label="cancel creation" onSelect={onCancel} disabled={busy} />
  <h1 id="create-heading">add file/folder</h1>
  <label class="field"><span>name</span><input bind:this={input} bind:value={() => name, (value) => { name = stripFilenameEditingArtifacts(value); }} maxlength="255" autocomplete="off" disabled={busy} /></label>
  <p class="muted">{githubFolder ? 'new assets are saved in this folder on GitHub.' : machineFolder ? 'new assets are saved in this folder on your computer. creating an item may ask for write access.' : 'new assets are saved inside this folder in native storage.'}</p>
  {#if !supported}<p class="notice" role="alert">{machineFolder ? 'local creation needs browser filesystem support.' : 'native storage is unavailable. use HTTPS and allow site storage.'}</p>{/if}
  {#if error}<StorageNotice {error} />{/if}
  {#if rasterType}
    <CanvasSizeForm {busy} onCancel={() => rasterType = undefined} onCreate={(size) => {
      onCreate(name, { ...rasterType!, initialFileContent: () => newVisualDocumentText(size) });
    }} />
  {:else}
  {#each assetTypes as type (type.id)}
    <div class="creation-option">
      <Action label={`create ${type.label}`} disabled={busy || !supported || !validAssetInput(name, type)}
        onSelect={() => { if (type.canvas) rasterType = type; else onCreate(name, type); }} />
      <p class="path" aria-label={`path for ${type.label}`}>{path}/{assetName(name, type) || '…'}{type.kind === 'directory' ? '/' : ''}</p>
      {#if type.initialFileName}
        <p class="path" aria-label="path for page text file">{path}/{name.trim() || '…'}/{name.trim() ? type.initialFileName(name.trim()) : type.initialFileName('…')}</p>
      {/if}
    </div>
  {/each}
  {#if onImport}
    <div class="creation-option">
      <Action label="import files" disabled={busy || !supported} onSelect={() => fileInput?.click()} />
      <p class="path">copy files from your device into {path}/; the originals stay as they are</p>
    </div>
    {#if folders}
      <div class="creation-option">
        <Action label="import folder" disabled={busy || !supported} onSelect={() => folderInput?.click()} />
        <p class="path">copy a folder and everything in it into {path}/</p>
      </div>
    {/if}
    <input bind:this={fileInput} type="file" multiple hidden aria-label="files to import" onchange={(event) => picked(event.currentTarget)} />
    <input bind:this={folderInput} type="file" webkitdirectory hidden aria-label="folder to import" onchange={(event) => picked(event.currentTarget)} />
  {/if}
  {#if onLink}
    <div class="creation-option">
      <Action label="create link" disabled={busy} onSelect={onLink} />
      <p class="path">pick any resource; the link survives rename and relocation</p>
    </div>
  {/if}
  {/if}
  {#if name && !validAssetName(name.trim())}<p class="notice">choose a name without slashes or control characters. “.”, “..”, and “.git” are reserved.</p>{/if}
</section>
