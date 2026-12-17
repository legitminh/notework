<script lang="ts" module>
  /** Compact line icons for the drawing toolbars (shapes adapted from Lucide, ISC licence). */
  export type ToolIconName = 'brush' | 'highlighter' | 'line' | 'square' | 'rectangle' | 'circle' | 'oval' | 'eraser' | 'eyedropper' | 'lasso' | 'transform' | 'undo' | 'redo' | 'layer' | 'export' | 'settings';
  const ICONS: Record<ToolIconName, string> = {
    brush: '<path d="m9.06 11.9 8.07-8.06a2.85 2.85 0 1 1 4.03 4.03l-8.06 8.08"/><path d="M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04a3.01 3.01 0 0 0-3-3.02z"/>',
    highlighter: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
    line: '<path d="M5 19 19 5"/>',
    square: '<rect x="4" y="4" width="16" height="16" rx="1"/>',
    rectangle: '<rect x="2" y="6" width="20" height="12" rx="1"/>',
    circle: '<circle cx="12" cy="12" r="9"/>',
    oval: '<ellipse cx="12" cy="12" rx="10" ry="6.5"/>',
    eraser: '<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>',
    eyedropper: '<path d="m19 3 2 2-9 9-4-4Z"/><path class="tool-icon-fill" d="m8 10 4 4-5 5H3v-4Z"/>',
    lasso: '<path d="M7 22a5 5 0 0 1-2-4"/><path d="M3.3 14A6.8 6.8 0 0 1 2 10c0-4.4 4.5-8 10-8s10 3.6 10 8-4.5 8-10 8a12 12 0 0 1-5-1"/><circle cx="5" cy="16" r="2"/>',
    transform: '<rect x="5" y="5" width="14" height="14" stroke-dasharray="2.5 2.5"/><rect x="2.5" y="2.5" width="5" height="5" rx=".5"/><rect x="16.5" y="2.5" width="5" height="5" rx=".5"/><rect x="2.5" y="16.5" width="5" height="5" rx=".5"/><rect x="16.5" y="16.5" width="5" height="5" rx=".5"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
    layer: '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
    export: '<path d="M12 15V3"/><path d="m7 8 5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>',
    settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>'
  };
</script>

<script lang="ts">
  let { name, color = 'currentColor' }: { name: ToolIconName; color?: string } = $props();
</script>

<!-- Decorative: the button carries the accessible name and tooltip. -->
<svg class="tool-icon" data-icon={name} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style:--tool-icon-fill={color} aria-hidden="true">{@html ICONS[name]}</svg>

<style>
  .tool-icon { display: inline-block; width: 1.15em; height: 1.15em; vertical-align: -.2em; flex: none; }
  .tool-icon :global(.tool-icon-fill) { fill: var(--tool-icon-fill); }
</style>
