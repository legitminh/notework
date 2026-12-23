<script lang="ts">
  import { onMount } from 'svelte';
  import { VisualEditor } from 'visual.editor';
  import VisualCanvas from './VisualCanvas.svelte';
  import { DRAWING_COMPRESSION, DRAWING_PAGE_HEIGHT, DRAWING_WIDTH, drawingBottom, type Drawing, type Point } from '../drawing';
  import { readPageTools, savePageTools } from '../drawing-colors';

  /**
   * SVG drawings: a page edited with the visual document canvas and one vector layer, so its tools are the
   * vector layer's. The page is one page width wide, grows as it is drawn on and scrolls only up and down.
   */
  let { name, initial, initialDraft = false, onSave, onCommit, onDelete, onExit, surfaceTarget, stylusOnly, onExport, autosaveMs, usingTools = $bindable(false), initialPoint }: {
    name: string;
    initialPoint?: Point;
    stylusOnly: boolean;
    autosaveMs: number;
    initial: Drawing;
    initialDraft?: boolean;
    onSave: (strokes: Drawing, requestWrite: boolean) => Promise<void>;
    onCommit?: () => Promise<void>;
    onDelete?: () => void | Promise<void>;
    onExport?: (strokes: Drawing) => void;
    onExit?: () => void | Promise<void>;
    surfaceTarget?: HTMLElement;
    usingTools?: boolean;
  } = $props();

  function createEditor() {
    const strokes = [...initial];
    const page = VisualEditor.vectorPage(name.replace(/\.svg$/i, ''), DRAWING_WIDTH, drawingBottom(strokes) + DRAWING_PAGE_HEIGHT, strokes);
    page.compression = DRAWING_COMPRESSION;
    const tools = readPageTools();
    page.setState({ ...tools.state, tool: 'brush' });
    page.setConfig({ palette: tools.palette });
    return page;
  }
  const editor = createEditor();
  let canvas = $state<VisualCanvas>();
  const strokes = (): Drawing => [...editor.layers[0]?.vector?.strokes ?? []];

  export async function saveForNavigation(publish = true) { return await canvas?.saveForNavigation(publish) ?? true; }
  export function focusToolbar() { canvas?.focusToolbar(); }
  export function resumeEditing() { canvas?.resumeEditing(); }

  // Tool choices are this browser's, shared by every SVG drawing.
  onMount(() => editor.on((change) => { if (change === 'state' || change === 'brushes') savePageTools(editor.state, editor.doc.config.palette); }));
</script>

<div class="image-editor standalone-drawing" class:standalone-drawing-editor={!surfaceTarget}>
  <VisualCanvas bind:this={canvas} bind:usingTools {editor} {name} page layered={false} folders={false} {initialDraft} {stylusOnly} {autosaveMs} {surfaceTarget} {initialPoint}
    onSave={async (requestWrite) => {
      const layer = editor.layers[0], versions = new Map(layer ? [[layer.id, editor.layerVersion(layer)]] : []);
      await onSave(strokes(), requestWrite);
      editor.markSaved({ main: '', versions });
    }}
    {onCommit} {onExit} {onDelete} onExport={onExport ? () => onExport(strokes()) : undefined} />
</div>
<style>.image-editor { min-height: 0; height: 100%; display: flex; flex-direction: column; }</style>
