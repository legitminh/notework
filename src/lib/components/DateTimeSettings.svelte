<script lang="ts">
  import { LineTextBox, type TextBoxController } from '@legitminh/keyflow';
  import Action from './Action.svelte';
  import ChoiceMenu from './ChoiceMenu.svelte';
  import Control from './Control.svelte';
  import { DATE_TIME_PRESETS, FORMAT_WORDS, SAMPLE_TIME, formatProblem, formatWallTime, zoneOffset, type DateTimeFormat } from '../datetime-format';
  import { dateTime } from '../datetime.svelte';

  type Section = 'date-time' | 'time-zone' | 'time-format';
  let { section, onSection }: { section: Section; onSection: (section: Section) => void } = $props();

  let unsaved = $state(false);
  const save = (change: Parameters<typeof dateTime.save>[0]) => { unsaved = !dateTime.save(change); };

  const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const readable = (zone: string) => zone.replaceAll('_', ' ');
  const autoLabel = `auto-detect (${readable(device)})`;
  const write = (format: DateTimeFormat) => `${formatWallTime(format.day, SAMPLE_TIME)} ${formatWallTime(format.time, SAMPLE_TIME)}`;

  // Time zones: one search, over names, offsets and what people call the zone.
  const SHOWN_ZONES = 40;
  interface Zone { id: string; label: string; detail: string; search: string }
  let zones = $state.raw<Zone[]>([]);
  $effect(() => {
    if (section !== 'time-zone' || zones.length) return;
    const now = new Date(), ids = new Set([device, 'UTC', ...Intl.supportedValuesOf('timeZone')]);
    zones = [...ids].map((id) => {
      const called = new Intl.DateTimeFormat('en-US', { timeZone: id, timeZoneName: 'longGeneric' }).formatToParts(now).find(({ type }) => type === 'timeZoneName')?.value ?? '';
      const label = readable(id), detail = `UTC${zoneOffset(now, id)} · ${called}`;
      return { id, label, detail, search: `${id} ${label} ${detail}`.toLowerCase() };
    });
  });
  let query = $state('');
  let chooseFirst = false;
  const found = $derived.by(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    return zones.filter(({ search }) => terms.every((term) => search.includes(term)));
  });
  function searched() {
    // Enter picks the first match; leaving any other way keeps the search.
    if (chooseFirst && query.trim() && found[0]) save({ zone: found[0].id });
    chooseFirst = false;
  }

  // The builder keeps what is typed; only formats that work are saved.
  let draft = $state<DateTimeFormat>({ day: dateTime.config.day, time: dateTime.config.time });
  const problems = $derived({ day: formatProblem(draft.day, 'day'), time: formatProblem(draft.time, 'time') });
  const preset = $derived(DATE_TIME_PRESETS.find(({ format }) => format.day === draft.day && format.time === draft.time));
  function changed(part: keyof DateTimeFormat, value: string) {
    draft[part] = value;
    if (!formatProblem(value, part)) save({ [part]: value });
  }
  function applyPreset(id: string) {
    const chosen = DATE_TIME_PRESETS.find((item) => item.id === id);
    if (!chosen) return;
    draft = { ...chosen.format }; carets.day = carets.time = undefined; save(chosen.format);
  }
  const boxes = [{ part: 'day', label: 'day format' }, { part: 'time', label: 'time format' }] as const;
  const controllers = $state<Record<keyof DateTimeFormat, TextBoxController | undefined>>({ day: undefined, time: undefined });
  let target = $state<keyof DateTimeFormat>('day'), typing = $state(false);
  /** Where each closed text box was last edited; undefined is its end. */
  const carets: Record<keyof DateTimeFormat, number | undefined> = { day: undefined, time: undefined };
  function insert(text: string) {
    if (typing) { controllers[target]?.edit((composition) => composition.insert(text)); return; }
    const value = draft[target], at = Math.min(carets[target] ?? value.length, value.length);
    carets[target] = at + text.length;
    changed(target, value.slice(0, at) + text + value.slice(at));
  }
  function stopTyping(part: keyof DateTimeFormat) {
    controllers[part]?.edit((composition) => { carets[part] = composition.selectionEnd; });
    typing = false;
  }
</script>

<div class="date-time">
  {#if section === 'date-time'}
    <Action label="time zone" onSelect={() => onSection('time-zone')}>: {dateTime.config.zone ? readable(dateTime.config.zone) : autoLabel}</Action>
    <Action label="time display format" onSelect={() => onSection('time-format')}>: {write(dateTime.config)}</Action>
  {:else if section === 'time-zone'}
    <Action label={autoLabel} onSelect={() => save({ zone: undefined })}>{#if !dateTime.config.zone}<span> ✓</span>{/if}</Action>
    <LineTextBox class="date-time-box" bind:value={query} label="search time zones" placeholder="search time zones" enterTrigger="/"
      autocomplete="off" spellcheck={false} onkeydown={(event) => { chooseFirst = event.key === 'Enter'; }} onexit={searched} />
    <p class="quiet" role="status">{found.length > SHOWN_ZONES ? `showing ${SHOWN_ZONES} of ${found.length} time zones. search to see others.` : `${found.length} of ${zones.length} time zones`}</p>
    {#if zones.length && !found.length}<p>nothing matches. try a city, a country’s zone name, or an offset such as +07:00.</p>{/if}
    <ul aria-label="time zones">
      {#each found.slice(0, SHOWN_ZONES) as zone (zone.id)}
        <li><Action label={zone.label} onSelect={() => save({ zone: zone.id })}><span class="quiet"> {zone.detail}</span>{#if dateTime.config.zone === zone.id}<span> ✓</span>{/if}</Action></li>
      {/each}
    </ul>
  {:else}
    <ChoiceMenu label="presets" value={preset?.id ?? 'custom'} trigger={`presets: ${preset?.label ?? 'custom'}`}
      choices={DATE_TIME_PRESETS.map(({ id, label, format }) => ({ id, label: `${write(format)} · ${label}` }))} onchange={applyPreset} />
    <p role="status" data-format-sample>{problems.day || problems.time ? '' : write(draft)}</p>
    <h2>builder</h2>
    <p class="quiet">[ ] holds a variable, and anything else shows as written. choose one to add it to the {target} format.</p>
    <div class="format-words" role="toolbar" aria-label="variables" data-keyflow-textbox-keep-open>
      {#each FORMAT_WORDS as word (word.label)}
        <!-- Keyflow's controls rest while its text box takes the keys, so a click then goes to a plain button. -->
        {#if typing}<button type="button" tabindex="-1" onpointerdown={(event) => event.preventDefault()} onclick={() => insert(word.insert)}>{word.label}</button>
        {:else}<Control onclick={() => insert(word.insert)}>{word.label}</Control>{/if}
      {/each}
    </div>
    {#each boxes as { part, label } (part)}
      <div class="format-box">
        <span>{label}</span>
        <LineTextBox class="date-time-box" bind:this={controllers[part]} bind:value={() => draft[part], (value) => changed(part, value)} {label} placeholder="empty"
          autocomplete="off" autocapitalize="none" spellcheck={false} onenter={() => { target = part; typing = true; }} onexit={() => stopTyping(part)} />
        {#if problems[part]}<p role="alert">{problems[part]}</p>{/if}
      </div>
    {/each}
    <p class="quiet">variables are whole numbers, rounded down. [year % 100] is 84. [hour % 12] is the 12-hour hour, and [am_pm] is AM or PM. [pad month 2] is 08. [decimal day 2] keeps 2 decimals, 30.75. use + - * / % and ( ) for math, and \[ for a bracket.</p>
  {/if}
  {#if unsaved}<p role="alert">this browser could not save the change. it lasts only for this tab.</p>{/if}
</div>

<style>
  .date-time { line-height: 1.5; }
  .date-time p { margin-block: .25em; }
  .quiet { color: var(--tertiary); }
  ul { list-style: none; margin: 0; padding: 0; }
  .format-words { display: flex; flex-wrap: wrap; column-gap: calc(var(--min-box) / 2); }
  .format-box { margin-block: .25em; }
  .format-box > span { display: block; }
  :global(.date-time-box) { --textbox-width: min(36em, calc(100vw - 2rem)); max-width: 100%; }
  :global(.date-time-box .text-entry) { max-width: 100%; }
  :global(.date-time-box .preview) { white-space: pre-wrap; }
</style>
