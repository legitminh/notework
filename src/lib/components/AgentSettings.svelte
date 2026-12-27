<script lang="ts">
  // App settings → agents: turn the local MCP gateway on, and give each agent profile
  // its own token, action rules (allow / ask / never) and resource access
  // (off / read / read+write), set per resource like choosing files in multiselect.
  import { onMount, tick } from 'svelte';
  import { state_viewport } from '@legitminh/keyflow';
  import Action from './Action.svelte';
  import Control from './Control.svelte';
  import ChoiceMenu from './ChoiceMenu.svelte';
  import StorageNotice from './StorageNotice.svelte';
  import { submitOnEnter } from '../form-shortcuts';
  import { isNativeApp } from '../native-fs';
  import { ROOT, nodeId, parentId, type StateNode, type Workspace } from '../workspace';
  import { diary } from '../diary-config.svelte';
  import { AGENT_ACTIONS, ACTION_RULES, accessLabel, accessOf, createProfile, mixedBelow, newToken, readAgentLog,
    readAgentSettings, saveAgentSettings, configureGateway, DEFAULT_AGENT_PORT,
    type Access, type ActionRule, type AgentLogEntry, type AgentProfile, type AgentSettings, type GatewayStatus } from '../agent-settings';
  import { agentInstructions } from '../agent-gateway';

  let { workspace, graphRevision }: { workspace: Workspace; graphRevision: number } = $props();

  const native = isNativeApp();
  let settings = $state<AgentSettings>(readAgentSettings());
  let status = $state<GatewayStatus>();
  let error = $state.raw<unknown>('');
  let log = $state.raw<AgentLogEntry[]>(readAgentLog());
  /** The profile being configured; undefined shows the gateway and the profile list. */
  let openId = $state<string>();
  const profile = $derived(settings.profiles.find((item) => item.id === openId));
  /** A token is shown once, right after it is made. */
  let fresh = $state<{ profileId: string; token: string }>();
  let newName = $state('');
  let profileName = $state('');
  let copied = $state('');
  let host: HTMLDivElement;

  onMount(() => {
    if (native) void configureGateway(settings).then((value) => { status = value; }).catch((cause) => { error = cause; });
    const update = () => { log = readAgentLog(); };
    document.addEventListener('notework-agent-log', update);
    // An agent may create resources and share them with its profile.
    const changed = () => { settings = readAgentSettings(); if (openId) void load(); };
    document.addEventListener('notework-agent-changed', changed);
    const storage = (event: StorageEvent) => { if (event.key === 'notework:agents') settings = readAgentSettings(); };
    window.addEventListener('storage', storage);
    return () => { document.removeEventListener('notework-agent-log', update); document.removeEventListener('notework-agent-changed', changed); window.removeEventListener('storage', storage); };
  });

  /** What this profile's agent is told when it connects, as the gateway builds it. */
  let instructions = $state('');
  let instructionsRun = 0;
  async function refreshInstructions() {
    if (!profile) return;
    const run = ++instructionsRun;
    const text = await agentInstructions(workspace, $state.snapshot(profile) as AgentProfile).catch((cause) => String(cause));
    if (run === instructionsRun) instructions = text;
  }
  $effect(() => { void graphRevision; void JSON.stringify(profile); void refreshInstructions(); });
  const instructionsNode = $derived(profile?.instructions ? workspace.known.get(profile.instructions) : undefined);

  async function save() {
    error = '';
    try { status = await saveAgentSettings($state.snapshot(settings) as AgentSettings); }
    catch (cause) { error = cause; }
  }

  async function show(id: string | undefined, focus?: string) {
    openId = id; copied = '';
    if (id) { profileName = settings.profiles.find((item) => item.id === id)?.name ?? ''; folder = ROOT; await load(); }
    await tick();
    state_viewport.viewport?.scrollTo({ top: 0 });
    const target = focus ? host?.querySelector<HTMLButtonElement>(`[data-action=${JSON.stringify(focus)}] button`) : undefined;
    (target ?? host?.querySelector<HTMLButtonElement>('button'))?.focus({ preventScroll: true });
  }

  async function addProfile() {
    const name = newName.trim();
    if (!name) return;
    const { profile, token } = await createProfile(name);
    settings.profiles.push(profile);
    newName = '';
    fresh = { profileId: profile.id, token };
    await save();
    await show(profile.id);
  }

  async function regenerate() {
    if (!profile) return;
    const { token, hash } = await newToken();
    profile.tokenHash = hash;
    fresh = { profileId: profile.id, token };
    await save();
  }

  async function removeProfile() {
    if (!profile || !confirm(`delete the agent profile “${profile.name}”? agents using its token lose access at once.`)) return;
    const name = profile.name;
    settings.profiles = settings.profiles.filter((item) => item.id !== profile.id);
    if (fresh?.profileId === openId) fresh = undefined;
    await save();
    await show(undefined);
    error = `deleted ${name}.`;
  }

  function updatePort(input: HTMLInputElement) {
    const value = input.valueAsNumber;
    const valid = Number.isInteger(value) && value >= 1024 && value <= 65535;
    input.setCustomValidity(valid ? '' : 'enter a port from 1024 to 65535.');
    if (!valid) return;
    settings.port = value;
    void save();
  }

  const command = (token: string) =>
    `claude mcp add --transport http notework http://127.0.0.1:${settings.port}/mcp --header "Authorization: Bearer ${token}"`;
  const json = (token: string) => JSON.stringify({ mcpServers: { notework: {
    type: 'http', url: `http://127.0.0.1:${settings.port}/mcp`, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);

  async function copy(text: string, what: string) {
    try { await navigator.clipboard.writeText(text); copied = `copied the ${what}.`; }
    catch { copied = `could not copy. select the ${what} and copy it.`; }
  }

  // Resource access, browsed like home: a folder's children and directed links.
  let folder = $state(ROOT);
  let folderNode = $state.raw<StateNode | null>(null);
  let items = $state.raw<StateNode[]>([]);
  let loadError = $state('');
  let loadVersion = 0;

  async function load() {
    const version = ++loadVersion;
    loadError = '';
    try {
      const node = folder === ROOT ? null : await workspace.node(folder);
      const reachable = await workspace.reachable(folder);
      if (version !== loadVersion) return;
      folderNode = node; items = reachable.nodes;
      if (reachable.errors.length) loadError = `${reachable.errors.length} item(s) could not be read.`;
    } catch (cause) {
      if (version !== loadVersion) return;
      items = []; loadError = cause instanceof Error ? cause.message : String(cause);
    }
  }
  $effect(() => { void graphRevision; if (openId) void load(); });

  async function enter(id: string) {
    folder = id;
    await load();
    await tick();
    host?.querySelector<HTMLButtonElement>('.agent-resources button')?.focus({ preventScroll: true });
  }
  async function up() {
    const from = folder;
    folder = folderNode && folderNode.path.length ? parentId(folderNode) : ROOT;
    await load();
    await tick();
    const row = host?.querySelector<HTMLElement>(`[data-resource=${JSON.stringify(from)}] button`);
    (row ?? host?.querySelector<HTMLButtonElement>('.agent-resources button'))?.focus({ preventScroll: true });
  }

  type Choice = Access | 'inherit';
  /** The levels a resource cycles through: inheriting is offered only below something that is set. */
  function choices(target: AgentProfile, id: string): Choice[] {
    const [sourceId, ...path] = JSON.parse(id) as string[];
    const parentSet = path.length > 0 && accessOf(target, nodeId(sourceId, path.slice(0, -1))).from !== undefined;
    return parentSet ? ['inherit', 'off', 'read', 'write'] : ['off', 'read', 'write'];
  }
  async function cycle(id: string) {
    if (!profile) return;
    const options = choices(profile, id);
    const current: Choice = profile.access[id] ?? (options.includes('inherit') ? 'inherit' : 'off');
    const next = options[(options.indexOf(current) + 1) % options.length];
    const inherited = options.includes('inherit');
    if (next === 'inherit' || (next === 'off' && !inherited)) delete profile.access[id];
    else profile.access[id] = next;
    await save();
  }
  function describe(target: AgentProfile, id: string) {
    const { level, from } = accessOf(target, id);
    const where = from === undefined ? 'not shared' : from === id ? 'set here'
      : `inherited from ${workspace.known.get(from)?.name ?? 'its folder'}/`;
    return `${accessLabel(level)} · ${where}${mixedBelow(target, id) ? ' · mixed inside' : ''}`;
  }
  const rowName = (node: StateNode) => node.name + (node.kind === 'directory' ? '/' : '');
  const relation = (node: StateNode) => folder !== ROOT && !(node.sourceId === folderNode?.sourceId && parentId(node) === folder) ? 'link → ' : '';
  const entries = $derived(log.filter((entry) => entry.profile === openId).slice(0, 25));
  const time = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' });
</script>

<div class="agent-settings" bind:this={host}>
  {#if !profile}
    {#if !native}
      <p class="notice">the agent gateway runs in the Notework desktop app. profiles and permissions set here apply there when this is the same device.</p>
    {/if}
    <Action label={`agent gateway: ${settings.enabled ? 'on' : 'off'}`} onSelect={() => { settings.enabled = !settings.enabled; void save(); }} disabled={!native} />
    <label class="field"><span>port</span>
      <input type="number" min="1024" max="65535" step="1" value={settings.port} disabled={!native}
        onchange={(event) => updatePort(event.currentTarget)} />
    </label>
    {#if native && status}
      <p class="muted" role="status">
        {#if status.error}{status.error}{:else if status.running}listening at http://127.0.0.1:{status.port}/mcp · only this computer can connect.{:else}off. agents cannot connect.{/if}
      </p>
    {/if}
    <p class="muted">default port: {DEFAULT_AGENT_PORT}. each agent connects with its own profile's token. agents see and change only what its profile allows, and only while Notework is open.</p>

    <h2>profiles</h2>
    {#if !settings.profiles.length}<p class="muted">no profiles yet. create one for each agent, such as claude code.</p>{/if}
    {#each settings.profiles as item (item.id)}
      <Action label={`${item.name}${item.paused ? ' (paused)' : ''}`} onSelect={() => { void show(item.id); }} />
    {/each}
    <form use:submitOnEnter onsubmit={(event) => { event.preventDefault(); void addProfile(); }}>
      <label class="field">new profile name <input bind:value={newName} required maxlength="80" placeholder="claude code" /></label>
      <Control onclick={() => (host.querySelector('form') as HTMLFormElement).requestSubmit()}>create profile</Control>
    </form>
  {:else}
    <Action label="back to agent profiles" onSelect={() => { void show(undefined, profile.name + (profile.paused ? ' (paused)' : '')); }} />
    <h2 class="agent-profile-heading">{profile.name}</h2>
    <Action label={`profile: ${profile.paused ? 'paused' : 'active'}`} onSelect={() => { profile.paused = !profile.paused; void save(); }} />

    <form class="agent-rename" use:submitOnEnter onsubmit={(event) => { event.preventDefault(); profile.name = profileName.trim() || profile.name; void save(); }}>
      <label class="field">profile name <input bind:value={profileName} required maxlength="80" /></label>
      <Control onclick={() => (host.querySelector('.agent-rename') as HTMLFormElement).requestSubmit()}>rename profile</Control>
    </form>

    <h2>connection</h2>
    {#if fresh?.profileId === profile.id}
      <p class="muted">this token is shown only now. connect Claude Code with:</p>
      <pre class="agent-command" aria-label="connection command">{command(fresh.token)}</pre>
      <Action label="copy command" onSelect={() => { void copy(command(fresh!.token), 'command'); }} />
      <details class="muted"><summary>other MCP clients</summary><pre class="agent-command">{json(fresh.token)}</pre></details>
      <Action label="copy JSON config" onSelect={() => { void copy(json(fresh!.token), 'JSON config'); }} />
      {#if copied && !copied.includes('instructions')}<p class="muted" role="status">{copied}</p>{/if}
    {:else}
      <p class="muted">the token was shown when it was made. regenerate it to connect again; the old token stops working.</p>
    {/if}
    <Action label="regenerate token" onSelect={() => { void regenerate(); }} />

    <h2>actions</h2>
    <p class="muted">allow runs at once, ask waits for you to approve it here, never refuses.</p>
    {#each AGENT_ACTIONS.filter(({ id }) => diary.config.installed || !id.startsWith('diary-')) as action (action.id)}
      <ChoiceMenu label={action.label} value={profile.actions[action.id]} choices={ACTION_RULES.map((id) => ({ id, label: id }))}
        onchange={(value) => { profile.actions[action.id] = value as ActionRule; void save(); }} />
    {/each}

    <h2>resources</h2>
    <p class="muted">choose a resource to cycle its access: off, read, read+write, or inherit from its folder. open a folder to set what is inside differently.</p>
    <p class="path">{folderNode ? workspace.label(folderNode) : 'home'}</p>
    <nav class="agent-resources" aria-label="resource access">
      {#if folder === ROOT}
        <div class="file-navigation-row agent-resource" class:selected={profile.access[ROOT] === 'write'} data-resource={ROOT}>
          <Action label={`create and link at home: ${profile.access[ROOT] === 'write' ? 'allowed' : 'off'}`}
            onSelect={() => { if (profile.access[ROOT] === 'write') delete profile.access[ROOT]; else profile.access[ROOT] = 'write'; void save(); }} />
        </div>
      {:else}
        <Action label=".." onSelect={() => { void up(); }} />
      {/if}
      {#each items as node (node.id)}
        {@const level = accessOf(profile, node.id)}
        <div class="file-navigation-row agent-resource" class:selected={level.level !== 'off'} class:own={level.from === node.id}
          class:mixed={mixedBelow(profile, node.id)} data-resource={node.id} data-access={level.level}>
          <Action label={`${relation(node)}${rowName(node)}: ${accessLabel(level.level)}`} onSelect={() => { void cycle(node.id); }} />
          {#if node.kind === 'directory'}<Action label={`open ${rowName(node)}`} onSelect={() => { void enter(node.id); }} />
          {:else if node.id !== profile.instructions}<Action label={`use ${rowName(node)} as instructions`} onSelect={() => { profile.instructions = node.id; void save(); }} />{/if}
        </div>
        <p class="muted agent-resource-detail">{describe(profile, node.id)}</p>
      {/each}
      {#if !items.length && !loadError}<p class="muted">{folder === ROOT ? 'home has no items.' : 'this folder is empty.'}</p>{/if}
      {#if loadError}<p class="muted" role="status">{loadError}</p>{/if}
    </nav>

    <h2>agent instructions</h2>
    <p class="muted">agents receive these when they connect: how to work with Notework, what this profile may do, and the document syntax, kept up to date. add your own notes with a text document; its text is sent to this agent even when the document is not shared with it.</p>
    {#if profile.instructions}
      <p class="muted" data-instructions-document>instructions document: {instructionsNode ? workspace.label(instructionsNode) : 'unavailable'}</p>
      <Action label="stop using instructions document" onSelect={() => { delete profile.instructions; void save(); }} />
    {:else}
      <p class="muted">no instructions document. choose use … as instructions on a file above.</p>
    {/if}
    <details class="muted" ontoggle={(event) => { if (event.currentTarget.open) void refreshInstructions(); }}>
      <summary>show agent instructions</summary>
      <pre class="agent-command agent-instructions" aria-label="agent instructions">{instructions}</pre>
    </details>
    <Action label="copy agent instructions" onSelect={() => { void refreshInstructions().then(() => copy(instructions, 'instructions')); }} />
    {#if copied.includes('instructions')}<p class="muted" role="status">{copied}</p>{/if}

    <h2>recent activity</h2>
    {#if !entries.length}<p class="muted">no calls yet.</p>{/if}
    <ul class="agent-log">
      {#each entries as entry (entry.at + entry.tool + entry.target)}
        <li class="muted" data-outcome={entry.outcome}>{time(entry.at)} · {entry.tool} · {entry.target || '—'} · {entry.outcome}{entry.detail ? `: ${entry.detail}` : ''}</li>
      {/each}
    </ul>

    <Action label="delete profile" onSelect={() => { void removeProfile(); }} />
  {/if}
  {#if error}<StorageNotice error={error} role="status" />{/if}
</div>

<style>
  .agent-command { font-size: .5em; white-space: pre-wrap; overflow-wrap: anywhere; border: 1px solid var(--tertiary); padding: .6em; margin: .5em 0; user-select: text; }
  .agent-resource { border-left: 3px solid transparent; padding-left: .4em; }
  .agent-resource:global(.selected) { border-left-color: var(--tertiary); }
  .agent-resource:global(.own) { border-left-color: var(--primary); }
  .agent-resource[data-access='write'] { border-left-style: double; border-left-width: 5px; }
  .agent-resource:global(.mixed) { border-left-style: dashed; }
  .agent-resource-detail { margin: 0 0 .4em 1.2em; }
  .agent-log { list-style: none; padding: 0; margin: 0; }
  .agent-log li { overflow-wrap: anywhere; }
  .agent-log li[data-outcome='done'] { color: var(--primary); }
</style>
