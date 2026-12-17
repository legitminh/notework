<script lang="ts">
  import { HorizontalSlider, Indent, NumberBox, SubKeyframe } from '@legitminh/keyflow';
  import type { Brush } from 'visual.editor';
  import Control from './Control.svelte';

  /** The indented row under the brush types: "configure" (the brush's own settings) and, where offered, "save". */
  let { brush, name, onedit, onsave, saveDisabled = false }: {
    brush: Brush;
    name: string;
    onedit: (patch: Partial<Brush>) => void;
    /** Save the brush file; leave out where brushes can't be saved. */
    onsave?: () => void;
    saveDisabled?: boolean;
  } = $props();

  /** Per-brush settings, edited with Keyflow sliders (percentages / degrees for readability). */
  const settings: { key: string; label: string; unit: string; min: number; max: number; speed: number; get: (b: Brush) => number; set: (v: number) => Partial<Brush> }[] = [
    { key: 'hardness', label: 'hardness', unit: '%', min: 0, max: 100, speed: 50, get: (b) => b.hardness * 100, set: (v) => ({ hardness: v / 100 }) },
    { key: 'flow', label: 'flow', unit: '%', min: 1, max: 100, speed: 50, get: (b) => b.flow * 100, set: (v) => ({ flow: v / 100 }) },
    { key: 'spacing', label: 'spacing', unit: '%', min: 1, max: 100, speed: 50, get: (b) => b.spacing * 100, set: (v) => ({ spacing: v / 100 }) },
    { key: 'smoothing', label: 'smoothing', unit: '%', min: 0, max: 95, speed: 50, get: (b) => b.smoothing * 100, set: (v) => ({ smoothing: v / 100 }) },
    { key: 'minSize', label: 'min size', unit: '%', min: 0, max: 100, speed: 50, get: (b) => b.minSize * 100, set: (v) => ({ minSize: v / 100 }) },
    { key: 'ratio', label: 'roundness', unit: '%', min: 5, max: 100, speed: 50, get: (b) => b.ratio * 100, set: (v) => ({ ratio: v / 100 }) },
    { key: 'angle', label: 'angle', unit: '°', min: -180, max: 180, speed: 90, get: (b) => b.angle, set: (v) => ({ angle: v }) }
  ];
</script>

<span class="stream-break" aria-hidden="true"></span>
<div class="brush-configure-row">
  <Indent>
    <div class="tool-stream">
      <SubKeyframe presentation="inline" label={`configure ${name}`} class="brush-config-menu" closeOnOutside={false} glide>
        {#snippet triggerContent()}configure{/snippet}
        {#snippet children()}
          <div class="tool-stream">
            {#each settings as setting (setting.key)}
              <span class="pair"><span class="stream-label">{setting.label}</span><NumberBox resizePause autoSelectAllContent value={Math.round(setting.get(brush))} min={setting.min} max={setting.max} step={1} width="4ch" label={`${name} ${setting.label} value`}
                format={(value) => `${value}${setting.unit}`} onchange={(next: number) => onedit(setting.set(next))} /></span>
              <HorizontalSlider glide terminal value={Math.round(setting.get(brush))} min={setting.min} max={setting.max} step={1} speed={setting.speed} label={`${name} ${setting.label}`}
                onchange={(next: number) => onedit(setting.set(next))} />
            {/each}
            <Control onclick={() => onedit({ sizePressure: !brush.sizePressure })} aria-pressed={brush.sizePressure}>pressure → size</Control>
            <Control onclick={() => onedit({ opacityPressure: !brush.opacityPressure })} aria-pressed={brush.opacityPressure}>pressure → opacity</Control>
            <Control onclick={() => onedit({ flowPressure: !brush.flowPressure })} aria-pressed={brush.flowPressure}>pressure → flow</Control>
          </div>
        {/snippet}
      </SubKeyframe>
      {#if onsave}<Control onclick={onsave} disabled={saveDisabled}>save</Control>{/if}
    </div>
  </Indent>
</div>

<style>
  .brush-configure-row { flex: 1 1 100%; min-width: 0; }
</style>
