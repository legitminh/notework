<script lang="ts">
  import Control from './Control.svelte';
  import ChoiceMenu from './ChoiceMenu.svelte';
  import { onMount, untrack } from 'svelte';
  import { dialogShortcuts } from '../shortcut-scope.svelte';
  import type { ExportFormat, PdfSource } from '../pdf-export';
  import { shareAvailable, downloadExport } from '../export-delivery';
  import { readExportOptions, saveExportOptions, type ExportOptions } from '../export-preferences';

  let { source: initial, scope, onClose }: {
    source: PdfSource; onClose: () => void;
    /** Offer exporting only part of the source (the active folder); `load` gives the source to export. */
    scope?: { name: string; load: (only: boolean) => Promise<PdfSource> };
  } = $props();
  // The dialog owns its source once open: switching scope replaces it.
  let source = $state.raw(untrack(() => initial)), only = $state(false);
  const layered = $derived(source.kind === 'image' && !!source.ora);
  const zipped = $derived(source.kind === 'image' && !!source.zip);
  let dialog: HTMLDialogElement;
  let file = $state.raw<File>();
  let format = $state<ExportFormat>('pdf');
  let options = $state<ExportOptions>(readExportOptions());
  const isText = $derived(source.kind === 'text');
  let preparing = $state(true), sharing = $state(false), error = $state(''), status = $state('');
  let canShare = $state(false);
  let preparation: AbortController | undefined;
  const label = () => format === 'pdf' ? 'PDF' : format === 'png' ? 'PNG' : format === 'ora' ? 'ORA' : format === 'zip' ? 'ZIP' : format === 'txt' ? 'TXT' : format === 'svelte' ? 'Svelte' : 'JPEG';

  async function prepare(next: ExportFormat) {
    preparation?.abort();
    const controller = new AbortController();
    preparation = controller;
    file = undefined; canShare = false; preparing = true; error = ''; status = '';
    try {
      const { createExport } = await import('../pdf-export');
      const prepared = await createExport(source, next, controller.signal, $state.snapshot(options) as ExportOptions);
      if (controller.signal.aborted || preparation !== controller) return;
      file = prepared;
      canShare = shareAvailable(prepared);
    } catch (cause) {
      if (!controller.signal.aborted && preparation === controller) {
        error = cause instanceof Error ? cause.message : `${label()} export failed.`;
      }
    } finally {
      if (preparation === controller) preparing = false;
    }
  }

  onMount(() => {
    dialog.showModal();
    void prepare(format);
    return () => preparation?.abort();
  });

  function close() {
    dialog.close();
    onClose();
  }

  async function deliver() {
    if (!file || sharing) return;
    error = ''; status = '';
    if (!canShare) { downloadExport(file); close(); return; }
    sharing = true;
    try {
      // The PDF is already prepared: call share synchronously from this fresh tap.
      await navigator.share({ files: [file], title: file.name });
      close();
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') status = 'sharing cancelled.';
      else error = `the share sheet could not open. try again or download the ${label()}.`;
    } finally { sharing = false; }
  }

  async function selectScope(next: boolean) {
    if (!scope || next === only) return;
    only = next; preparing = true; error = '';
    try {
      source = await scope.load(next);
      // A format this source cannot make (a zip of only one folder) falls back to PDF.
      if ((format === 'zip' && !(source.kind === 'image' && source.zip)) || (format === 'ora' && !(source.kind === 'image' && source.ora))) format = 'pdf';
      void prepare(format);
    }
    catch (cause) { error = cause instanceof Error ? cause.message : 'export failed.'; preparing = false; }
  }

  function selectFormat(value: string) {
    format = value as ExportFormat;
    void prepare(format);
  }

  function setOption<K extends keyof ExportOptions>(key: K, value: ExportOptions[K]) {
    options[key] = value;
    saveExportOptions($state.snapshot(options) as ExportOptions);
    void prepare(format);
  }
  const pagesLabel = (pages: ExportOptions['pages']) => pages === 'single' ? 'one long page' : pages === 'a4' ? 'A4 pages' : 'Letter pages';
  const describe = () => format === 'zip' ? 'the document folder as it is saved: the .visual file and every layer file, which recreate the image exactly.'
    : format === 'ora' ? 'layers and folders keep their names, order, opacity, visibility and blend modes; live effects are applied to the pixels.'
    : format === 'svelte' ? 'Svelte 5 components built from Keyflow: one for the page and each embedded page, with its images in assets/.'
    : format === 'txt' ? (options.expandEmbeds ? 'the text, with each embedded page’s text in its place.' : 'the text as written.')
    : format === 'pdf' && isText ? `what you see, on ${pagesLabel(options.pages)}, with selectable text.` : 'one page.';
</script>

<dialog use:dialogShortcuts class="local-picker editor-exit" bind:this={dialog} aria-labelledby="export-heading"
  oncancel={(event) => { event.preventDefault(); if (!sharing) close(); }}>
  <h2 id="export-heading">export</h2>
  <ChoiceMenu label="export format" value={format} choices={[{ id: 'pdf', label: 'PDF' }, { id: 'png', label: 'PNG' }, { id: 'jpeg', label: 'JPEG' }, ...(isText ? [{ id: 'txt', label: 'plain text' }, { id: 'svelte', label: 'Keyflow Svelte (zip)' }] : []), ...(layered ? [{ id: 'ora', label: 'ORA (keeps layers)' }] : []), ...(zipped ? [{ id: 'zip', label: 'ZIP (document folder)' }] : [])]}
    onchange={selectFormat} disabled={sharing} />
  {#if isText && format === 'pdf'}
    <ChoiceMenu label="pages" value={options.pages} choices={(['single', 'a4', 'letter'] as const).map((id) => ({ id, label: pagesLabel(id) }))}
      onchange={(value) => setOption('pages', value as ExportOptions['pages'])} disabled={sharing} />
    {#if options.pages !== 'single'}
      <Control onclick={() => setOption('breakEmbeds', !options.breakEmbeds)} aria-pressed={options.breakEmbeds} disabled={sharing}>new page for each embedded page: {options.breakEmbeds ? 'on' : 'off'}</Control>
      <Control onclick={() => setOption('breakHeadings', !options.breakHeadings)} aria-pressed={options.breakHeadings} disabled={sharing}>new page for each top heading: {options.breakHeadings ? 'on' : 'off'}</Control>
    {/if}
  {/if}
  {#if isText && format === 'txt'}
    <Control onclick={() => setOption('expandEmbeds', !options.expandEmbeds)} aria-pressed={options.expandEmbeds} disabled={sharing}>include embedded pages: {options.expandEmbeds ? 'on' : 'off'}</Control>
  {/if}
  {#if scope}
    <Control onclick={() => { void selectScope(!only); }} aria-pressed={only} disabled={sharing}>export only folder: {scope.name}</Control>
  {/if}
  <p class="muted">{describe()} exports the current draft{scope ? (only ? ` of folder “${scope.name}”` : ', whole project') : ''}.</p>
  {#if format !== 'txt' && format !== 'svelte'}
  <p class="muted">margins (min-box): left {source.style.margins.left}, right {source.style.margins.right}, top {source.style.margins.top}, bottom {source.style.margins.bottom}.</p>
  {/if}
  {#if preparing}<p class="muted" role="status">preparing {label()}…</p>{/if}
  {#if status}<p class="muted" role="status">{status}</p>{/if}
  {#if error}<p class="notice" role="alert">{error}</p>{/if}
  <div class="editor-controls">
    <Control disabled={!file || sharing} onclick={deliver}>{canShare ? `share ${label()}` : `download ${label()}`}</Control>
    {#if canShare}<Control disabled={!file || sharing} onclick={() => { downloadExport(file!); close(); }}>download {label()}</Control>{/if}
    <Control exit aria-label="cancel" onclick={close} disabled={sharing} />
  </div>
</dialog>
