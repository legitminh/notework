<script lang="ts">
  import { onMount } from 'svelte';
  import CanvasSizeForm from './CanvasSizeForm.svelte';
  import Action from './Action.svelte';
  import StorageNotice from './StorageNotice.svelte';
  import { assetTypes, assetName, validAssetName, validAssetInput, type AssetType } from '../asset-types';
  import { stripFilenameEditingArtifacts } from '../filenames';
  import { newVisualDocumentText } from '../visual-documents';

  let { path, machineFolder, githubFolder = false, busy, supported, error, onCreate, onLink, onCancel }: {
    path: string;
    machineFolder: boolean;
    githubFolder?: boolean;
    busy: boolean;
    supported: boolean;
    error: unknown;
    onCreate: (name: string, type: AssetType) => void;
    /** Pick any resource in nav mode and link to it from this folder. */
    onLink?: () => void;
    onCancel: () => void;
  } = $props();
  let name = $state('');
  let rasterType = $state<AssetType>();
  let input: HTMLInputElement;
  onMount(() => input.focus());
</script>

<section aria-labelledby="create-heading">
  <Action label="cancel creation" onSelect={onCancel} disabled={busy} />
  <h1 id="create-heading">create new file/folder</h1>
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
  {#if onLink}
    <div class="creation-option">
      <Action label="create link" disabled={busy} onSelect={onLink} />
      <p class="path">pick any resource; the link survives rename and relocation</p>
    </div>
  {/if}
  {/if}
  {#if name && !validAssetName(name.trim())}<p class="notice">choose a name without slashes or control characters. “.”, “..”, and “.git” are reserved.</p>{/if}
</section>
