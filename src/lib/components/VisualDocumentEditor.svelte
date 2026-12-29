<script lang="ts">
  import { onMount } from 'svelte';
  import { encodePng, isFolder, ROOT_ID, type LayerNode, type VisualEditor } from 'visual.editor';
  import VisualCanvas from './VisualCanvas.svelte';
  import Control from './Control.svelte';
  import ExportDialog from './ExportDialog.svelte';
  import ImageLoading from './ImageLoading.svelte';
  import StorageNotice from './StorageNotice.svelte';
  import { exportStyle } from '../export-style';
  import type { PdfMargins } from '../export-preferences';
  import type { PdfSource } from '../pdf-export';
  import type { DrawingResource } from '../drawing-files';
  import type { Point } from '../drawing';
  import { encodeOraStack } from '../images';
  import { zipSync, strToU8 } from 'fflate';
  import { getBackgroundSync } from '../github/background.svelte';
  import { GitHubDirectory } from '../github/repository';
  import { flattenToImage, importBrushFile, openVisualDocument, publishVisualDocument, saveBrush, saveVisualDocument } from '../visual-documents';

  /** Editor for a `.visual` page-folder document (layers are sibling assets of the main file). */
  let { resource, stylusOnly, autosaveMs, pdfMargins, preview = true, onExit, onSaved, onDelete, onRawText, surfaceTarget, usingTools = $bindable(false), initialPoint }: {
    resource: DrawingResource; stylusOnly: boolean; autosaveMs: number; pdfMargins: PdfMargins;
    /** Give `onSaved` a fresh flattened picture when editing ends (a note shows it in place of the editor). */
    preview?: boolean;
    onExit: () => void | Promise<void>; onSaved?: (resource: DrawingResource) => void; onDelete?: () => void | Promise<void>;
    onRawText?: () => void; surfaceTarget?: HTMLElement; usingTools?: boolean; initialPoint?: Point;
  } = $props();
  const sync = getBackgroundSync();
  const context = resource.visual!;
  let editor = $state.raw<VisualEditor>(), missingBrushes = $state<string[]>([]), error = $state.raw<unknown>();
  let canvas = $state<VisualCanvas>(), host = $state<HTMLDivElement>();
  let exportSource = $state.raw<PdfSource>(), exportScope = $state.raw<{ name: string; load: (only: boolean) => Promise<PdfSource> }>();
  const github = context.folder instanceof GitHubDirectory;

  export async function saveForNavigation() { return await canvas?.saveForNavigation() ?? !editor; }
  export async function focusToolbar() {
    // The canvas mounts after decoding; wait briefly so editor-history navigation can focus its toolbar.
    for (let waited = 0; !canvas && !error && waited < 10_000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
    canvas?.focusToolbar();
  }
  export function resumeEditing() { canvas?.resumeEditing(); }

  /** The preview is drawn when editing ends, not on every autosave: it is only seen once the editor closes. */
  let previewStale = false;
  async function persist(requestWrite: boolean) {
    await saveVisualDocument(context, editor!, requestWrite);
    previewStale = true;
  }
  async function finish() {
    if (!previewStale || !editor || !preview) return;
    previewStale = false;
    const flat = await flattenToImage(editor);
    onSaved?.({ ...resource, ...flat, file: await resource.handle.getFile() });
  }
  /** The whole project, or one folder alone: a flat image for PDF/PNG/JPEG and a layered ORA. */
  async function exportFor(source: VisualEditor, folder?: LayerNode): Promise<PdfSource> {
    const background = source.doc.config.background;
    const flat = folder ? source.flattenNode(folder, undefined, background) : source.flatten(undefined, background);
    const blob = new Blob([await encodePng(flat) as BlobPart], { type: 'image/png' });
    const surface = surfaceTarget ?? host!.querySelector<HTMLElement>('.drawing-surface')!;
    const ora = async () => {
      const layers = source.exportStack(folder ? [folder] : undefined);
      // A document background is part of the image: keep it as the bottom layer.
      if (background) {
        const fill = source.flatten({ x: 0, y: 0, width: 1, height: 1 }, background).data.slice(0, 4);
        const data = new Uint8ClampedArray(source.width * source.height * 4).map((_, i) => fill[i % 4]);
        layers.unshift({ name: 'background', visible: true, opacity: 1, blend: 'normal', x: 0, y: 0, image: { width: source.width, height: source.height, data } });
      }
      return encodeOraStack(source.width, source.height, layers, blob);
    };
    const base = resource.handle.name.replace(/\.[^.]+$/, '');
    /** The page folder: `base/base.visual` and its layer files, as saved now (the draft included). */
    const zip = async () => {
      const { main, files } = await source.exportFiles();
      const entries: Record<string, Uint8Array> = { [`${base}/${resource.handle.name}`]: strToU8(main) };
      for (const file of files) entries[`${base}/${file.name}`] = typeof file.data === 'string' ? strToU8(file.data) : file.data;
      return new Blob([new Uint8Array(zipSync(entries))], { type: 'application/zip' });
    };
    return { kind: 'image', name: folder ? `${base}.${folder.entry.name ?? 'folder'}.visual` : resource.handle.name, image: { blob, width: flat.width, height: flat.height }, ora,
      ...(folder ? {} : { zip }),
      style: exportStyle(surface, surface.clientWidth, true, pdfMargins) };
  }
  async function exportImage() {
    const source = editor!, active = source.activeNode;
    // Default to the whole project; a selected folder (not the root) can be exported on its own.
    const folder = active && isFolder(active) && active.id !== ROOT_ID ? active : undefined;
    exportScope = folder ? { name: folder.entry.name ?? 'folder', load: (only) => exportFor(source, only ? folder : undefined) } : undefined;
    exportSource = await exportFor(source);
  }

  onMount(() => {
    let active = true;
    void openVisualDocument(context).then((opened) => {
      if (!active) return;
      editor = opened.editor; missingBrushes = opened.missingBrushes;
    }).catch((cause) => { if (active) error = cause; });
    return () => { active = false; };
  });
</script>

<div class="image-editor visual-document-editor" class:standalone-drawing-editor={!surfaceTarget} bind:this={host}>
  {#if editor}
    <VisualCanvas bind:this={canvas} bind:usingTools {editor} name={resource.handle.name} documentMode layered {missingBrushes}
      library={{ import: (file) => importBrushFile(context.workspace, file), save: (reference, brush) => saveBrush(context, reference, brush) }}
      initialDraft={github && context.pendingGitHub.size + context.removedGitHub.size > 0} {stylusOnly} {autosaveMs} {surfaceTarget} {initialPoint}
      onSave={persist} onFinish={finish} onCommit={github ? async () => { void sync.defer(() => publishVisualDocument(context, (node, file) => sync.enqueue(node, file), (node, file) => sync.enqueueRemoval(node, file))); } : undefined}
      {onExit} {onDelete} {onRawText} onExport={() => { void exportImage().catch((cause) => error = cause); }} />
  {:else if error}<Control onclick={onExit}>exit</Control><StorageNotice {error} />
  {:else}<ImageLoading />{/if}
</div>

{#if exportSource}<ExportDialog source={exportSource} scope={exportScope} onClose={() => { exportSource = undefined; exportScope = undefined; }} />{/if}

<style>.visual-document-editor { min-height: 0; height: 100%; display: flex; flex-direction: column; }</style>
