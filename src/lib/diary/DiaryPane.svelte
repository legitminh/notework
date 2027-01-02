<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { Icon, InputFrame, LineTextBox, type TextBoxController } from '@legitminh/keyflow';
  import Action from '../components/Action.svelte';
  import Control from '../components/Control.svelte';
  import { loadAssistantConfig, type ModelConnection } from '../assistant-config';
  import { chatModel } from '../model-gateway';
  import { dateTime } from '../datetime.svelte';
  import { diary } from '../diary-config.svelte';
  import { filterEntries, loadTimeline, newRecord, writeRecord, type DiaryEntry } from './store';
  import { PRECISIONS, dayKey, formatDiaryTime, wallDiaryTime } from './time';
  import type { StateNode, Workspace } from '../workspace';

  let { workspace, active = true, onOpen, onSetup, onClose }: {
    workspace: Workspace; active?: boolean; onOpen: (node: StateNode) => void; onSetup: () => void; onClose: () => void;
  } = $props();
  let entries = $state.raw<DiaryEntry[]>([]), errors = $state.raw<string[]>([]);
  let loading = $state(true), busy = $state(false), message = $state(''), error = $state('');
  let text = $state(''), time = $state(''), showTime = $state(false);
  let asking = $state(false), question = $state(''), answer = $state(''), filter = $state('');
  let connection = $state<ModelConnection>();
  let list = $state<HTMLElement>(), input = $state<TextBoxController>(), timeBox = $state<TextBoxController>(), askBox = $state<TextBoxController>();
  let loadAbort: AbortController | undefined, askAbort: AbortController | undefined;

  const shown = $derived(filter ? filterEntries(entries, { text: filter }) : entries);
  interface Group { key: string; label: string; entries: DiaryEntry[] }
  const groups = $derived.by(() => {
    const result: Group[] = [];
    for (const entry of shown) {
      const { precision, start } = entry.time, date = new Date(start);
      const key = precision === 'year' ? String(date.getFullYear()) : precision === 'month' ? formatDiaryTime(date, 'month') : dayKey(start);
      if (result.at(-1)?.key !== key) result.push({ key, label: groupLabel(key, date, precision), entries: [] });
      result.at(-1)!.entries.push(entry);
    }
    return result;
  });
  /** The last entry that has begun: the timeline opens there, with anything planned after it below. */
  const nowKey = $derived(shown.findLast((entry) => entry.time.start <= dateTime.now().getTime())?.key);

  function groupLabel(key: string, date: Date, precision: DiaryEntry['time']['precision']) {
    if (precision === 'year') return key;
    if (precision === 'month') return dateTime.formatDay(date, 'month') || key;
    const now = dateTime.now(), today = dayKey(now.getTime()), yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime());
    const day = dateTime.formatDay(date);
    return key === today ? `today · ${day}` : key === yesterday ? `yesterday · ${day}` : day;
  }
  const clock = (at: number, known: DiaryEntry['time']['precision']) => dateTime.formatTime(new Date(at), known) || formatDiaryTime(new Date(at), known).slice(11);
  function timeLabel({ time, stamp, logged }: DiaryEntry) {
    const { precision, start } = time, timed = PRECISIONS.indexOf(precision) > 2;
    if (time.span) {
      const until = time.until ?? time.end;
      const write = (at: number) => [dateTime.formatDay(new Date(at), precision), ...(timed ? [clock(at, precision)] : [])].join(' ');
      if (precision === 'year') return stamp;
      return timed && dayKey(start) === dayKey(until) ? `${clock(start, precision)}–${clock(until, precision)}` : `${write(start)}–${write(until)}`;
    }
    // A log written as it happened is stamped to the minute, and its record knows the second.
    if (precision === 'minute' && logged && logged.slice(0, 16).replace('T', ' ') === stamp) return clock(start + Number(logged.slice(17, 19)) * 1000, 'second');
    if (precision === 'hour') return `~${clock(start, precision)}`;
    return timed ? clock(start, precision) : precision === 'day' ? 'all day' : '';
  }
  function sourceLabel(entry: DiaryEntry) {
    if (entry.source === 'autolog') return entry.by ? `you · via ${entry.by}` : 'you';
    if (entry.source === 'botlog') return entry.by ?? 'agent';
    if (entry.source === 'legacy') return 'assistant diary';
    return entry.title ?? 'document';
  }

  async function refresh(scroll = false) {
    loadAbort?.abort(); const controller = new AbortController(); loadAbort = controller;
    try {
      const result = await loadTimeline(workspace, diary.config, { signal: controller.signal });
      if (controller.signal.aborted) return;
      entries = result.entries; errors = result.errors;
      if (scroll) { await tick(); revealNow(); }
    } catch (cause) { if (!controller.signal.aborted) error = cause instanceof Error ? cause.message : String(cause); }
    finally { if (loadAbort === controller) { loadAbort = undefined; loading = false; } }
  }
  function revealNow() {
    const target = nowKey && list?.querySelector(`[data-entry="${CSS.escape(nowKey)}"]`);
    if (target) target.scrollIntoView({ block: 'center' });
    else list?.scrollTo({ top: list.scrollHeight });
  }
  // The diary opens ready to type, each time it opens.
  $effect(() => { if (active) void tick().then(() => input?.enter()); });

  // Enter sends what a box holds; leaving it any other way only leaves it.
  let sent = false;
  function typed(event: KeyboardEvent) { sent = event.key === 'Enter' && !event.isComposing; }
  function leave(send: () => void) { if (sent) { sent = false; send(); } }
  async function toggleTime() {
    showTime = !showTime;
    if (!showTime) time = '';
    await tick(); await (showTime ? timeBox : input)?.enter();
  }

  onMount(() => {
    void refresh(true);
    void loadAssistantConfig(workspace).then(({ config }) => { connection = config.connections.find(({ id }) => id === config.default) ?? config.connections[0]; }).catch(() => {});
    const changed = () => { void refresh(); };
    document.addEventListener('notework-agent-changed', changed);
    document.addEventListener('notework-diary-changed', changed);
    return () => { document.removeEventListener('notework-agent-changed', changed); document.removeEventListener('notework-diary-changed', changed); loadAbort?.abort(); askAbort?.abort(); };
  });

  async function log() {
    if (busy || !text.trim()) return;
    if (!diary.config.autolog) { error = 'the diary has no autolog folder. choose one in setup.'; return; }
    busy = true; error = ''; message = '';
    try {
      const record = newRecord(text, time || undefined);
      const node = await writeRecord(workspace, diary.config.autolog, record);
      text = ''; time = ''; showTime = false; message = `logged in ${workspace.label(node)}.`;
      await refresh(true);
    } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
    finally { busy = false; await tick(); await input?.enter(); }
  }

  /** An answer heads the timeline, so it scrolls with it. */
  async function revealAnswer() { await tick(); list?.scrollTo({ top: 0 }); }
  async function toggleAsk() {
    asking = !asking;
    if (asking) { await tick(); await askBox?.enter(); return; }
    filter = ''; answer = '';
    await tick(); revealNow();
  }
  async function ask() {
    const value = question.trim();
    if (!value || busy) return;
    if (!connection) { filter = value; answer = `no model is connected, so the timeline shows entries that contain “${value}”.`; await revealAnswer(); return; }
    askAbort?.abort(); const controller = new AbortController(); askAbort = controller;
    busy = true; error = ''; answer = '';
    try {
      const context = entries.slice(-400).map((entry) => `[${entry.stamp}] (${sourceLabel(entry)}) ${entry.text}`).join('\n') || '(the diary is empty)';
      const local = dateTime.describe();
      const system = `you answer questions about the person's diary inside Notework. the current local date and time is ${local}. answer only from these time-stamped entries, oldest first; mention the times you rely on, and say so when the diary does not tell. keep it short and lowercase.\n\ndiary entries:\n${context}`;
      answer = (await chatModel(connection, [{ role: 'system', content: system }, { role: 'user', content: value }], controller.signal)).trim();
      await revealAnswer();
    } catch (cause) { if (!controller.signal.aborted) error = cause instanceof Error ? cause.message : String(cause); }
    finally { if (askAbort === controller) askAbort = undefined; busy = false; }
  }
</script>

<InputFrame {active} name="diary"><section class="diary-pane" aria-label="diary">
  <nav class="diary-toolbar" aria-label="diary toolbar">
    <Action label="return to nav" exit keys="esc" onSelect={onClose} />
    <Action label={asking ? 'close ask' : 'ask the diary'} onSelect={() => { void toggleAsk(); }} />
    <Action label="refresh" iconOnly onSelect={() => { void refresh(true); }} disabled={busy}><Icon name="refresh" /></Action>
    <Action label="diary setup" iconOnly onSelect={onSetup}><Icon name="settings" /></Action>
  </nav>
  {#if asking}
    {@const label = connection ? `ask ${connection.name} about your diary` : 'search your diary'}
    <div class="diary-ask">
      <span>{label}</span>
      <LineTextBox class="diary-box" bind:this={askBox} bind:value={question} {label} placeholder="what did I do last week?" autocomplete="off" disabled={busy}
        onkeydown={typed} onexit={() => leave(() => { void ask(); })} />
      <Control onclick={() => { void ask(); }} disabled={busy || !question.trim()}>ask</Control>
      {#if filter}<Control onclick={() => { filter = ''; answer = ''; }}>show everything</Control>{/if}
    </div>
  {/if}
  <section class="diary-timeline" bind:this={list} aria-label="timeline" aria-busy={loading}>
    {#if answer}<p class="diary-answer" role="status">{answer}</p>{/if}
    {#if loading}<p class="muted" role="status">reading the diary…</p>
    {:else if !shown.length}<p class="muted">{filter ? 'no entries match.' : 'nothing logged yet. write what you are doing below and press Enter.'}</p>{/if}
    {#each groups as group (group.key)}
      <section class="diary-day" aria-label={group.label}>
        <h2>{group.label}</h2>
        {#each group.entries as entry (entry.key)}
          <article class="diary-entry" class:diary-planned={entry.time.start > dateTime.now().getTime()} data-entry={entry.key} data-source={entry.source}>
            <span class="diary-time">{timeLabel(entry)}</span>
            <div class="diary-body">
              <p>{entry.text}</p>
              {#if entry.source === 'longform' && entry.node}
                <Action label={`open ${sourceLabel(entry)}`} onSelect={() => onOpen(entry.node!)} />
              {:else}<span class="diary-source">{sourceLabel(entry)}</span>{/if}
            </div>
          </article>
        {/each}
      </section>
    {/each}
    {#each errors as item}<p class="notice">{item}</p>{/each}
  </section>
  <div class="diary-composer">
    {#if showTime}
      <div class="diary-when"><span>when (empty is now)</span>
        <LineTextBox class="diary-box" bind:this={timeBox} bind:value={time} label="when (empty is now)" placeholder={wallDiaryTime(dateTime.wall(), 'minute')} autocomplete="off" disabled={busy}
          onkeydown={typed} onexit={() => leave(() => { if (text.trim()) void log(); else void input?.enter(); })} /></div>
    {/if}
    <div class="diary-compose-row">
      <div class="diary-message">
        <LineTextBox class="diary-box" bind:this={input} bind:value={text} label="log entry" placeholder="what are you doing?" autocomplete="off" maxlength={4000} disabled={busy}
          onkeydown={typed} onexit={() => leave(() => { void log(); })} /></div>
      <Action label={showTime ? 'log now' : 'set time'} onSelect={() => { void toggleTime(); }} disabled={busy} />
      <Action label="log" onSelect={() => { void log(); }} disabled={busy || !text.trim()} />
    </div>
    {#if error}<p class="notice" role="alert">{error}</p>{:else if message}<p class="muted" role="status">{message}</p>{/if}
  </div>
</section></InputFrame>

<style>
  /* One text size for the whole pane, the app's own; the timeline is its only scroll area. */
  .diary-pane { height: 100%; min-height: 0; display: flex; flex-direction: column; overflow: hidden; line-height: 1.5; }
  .diary-pane :global(:is(.muted, .notice, .field)) { font-size: inherit; line-height: inherit; }
  .diary-toolbar { flex: none; display: flex; flex-wrap: wrap; column-gap: calc(var(--min-box) / 2); background: var(--background); border-bottom: 1px solid var(--tertiary); }
  .diary-ask { flex: none; border-bottom: 1px solid var(--tertiary); }
  .diary-answer { white-space: pre-wrap; border-inline-start: 2px solid var(--primary); padding-inline: .5em; margin-block: .25em; }
  .diary-timeline { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior-y: contain; -webkit-overflow-scrolling: touch;
    display: grid; grid-template-columns: fit-content(40%) minmax(0, 1fr); column-gap: .6em; align-content: start; }
  .diary-timeline > :global(*) { grid-column: 1 / -1; }
  .diary-day, .diary-entry { display: grid; grid-template-columns: subgrid; }
  .diary-day > * { grid-column: 1 / -1; }
  .diary-day { margin-block-end: .5em; }
  .diary-day h2 { position: sticky; top: 0; z-index: 1; background: var(--background); color: var(--tertiary); margin: 0; border-bottom: 1px solid var(--tertiary); }
  .diary-entry { padding-block: .15em; }
  .diary-entry + .diary-entry { border-top: 1px dashed color-mix(in srgb, var(--tertiary) 50%, transparent); }
  .diary-planned { opacity: .7; }
  .diary-time { color: var(--tertiary); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .diary-body { min-width: 0; overflow-wrap: anywhere; }
  .diary-body p { margin: 0; white-space: pre-wrap; }
  .diary-source { color: var(--tertiary); }
  .diary-entry[data-source='botlog'] .diary-body { border-inline-start: 2px solid var(--tertiary); padding-inline-start: .5em; }
  .diary-composer { flex: none; padding-top: .25em; background: var(--background); border-top: 1px solid var(--tertiary); }
  .diary-compose-row { display: flex; flex-wrap: wrap; align-items: center; column-gap: calc(var(--min-box) / 2); }
  .diary-message { flex: 1 1 8em; min-width: 0; }
  .diary-pane :global(.diary-box) { --textbox-width: 100%; display: block; }
  .diary-pane :global(.diary-box .text-entry) { width: 100%; }
  .diary-pane :global(.diary-box .preview) { white-space: pre-wrap; }
  .diary-when { margin-block: 0 .25em; }
</style>
