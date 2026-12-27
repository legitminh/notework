<script lang="ts">
  import Action from '../components/Action.svelte';
  import Control from '../components/Control.svelte';
  import { submitOnEnter } from '../form-shortcuts';
  import { configureGateway } from '../agent-settings';
  import { diary } from '../diary-config.svelte';
  import { installFolders } from './store';
  import { defaultLongform, defaultParent, diarySetup as setup, type FolderChoice } from './setup.svelte';
  import { ROOT, type StateNode, type Workspace } from '../workspace';

  let { workspace, pickFolder, onDone }: {
    workspace: Workspace;
    /** Choose a folder in nav mode; undefined when cancelled, null for home. */
    pickFolder: (prompt: string, allowHome: boolean) => Promise<StateNode | null | undefined>;
    onDone: (message: string) => void;
  } = $props();
  let busy = $state(false), error = $state('');
  let form = $state<HTMLFormElement>();
  const installed = $derived(diary.config.installed);
  const logKinds = [{ kind: 'autolog', what: 'your quick logs' }, { kind: 'botlog', what: 'logs from agents' }] as const;

  const chosen = (node: StateNode | null): FolderChoice => node ? { id: node.id, label: workspace.label(node) } : { id: ROOT, label: 'home' };
  async function addSearchFolder() {
    const node = await pickFolder('choose a folder for the diary to search for tagged documents', false);
    if (node && !setup.longform.some(({ id }) => id === node.id)) setup.longform = [...setup.longform, chosen(node)];
  }
  async function chooseParent(kind: 'autolog' | 'botlog') {
    const node = await pickFolder(`choose where the ${kind === 'autolog' ? setup.autologName || 'autolog' : setup.botlogName || 'botlog'} folder goes`, true);
    if (node !== undefined) setup[`${kind}Parent`] = chosen(node);
  }

  async function save() {
    if (busy) return;
    busy = true; error = '';
    try {
      const folders = await installFolders(workspace, diary.config, {
        longform: setup.longform.map(({ id }) => id), autologParent: setup.autologParent.id, autologName: setup.autologName,
        botlogParent: setup.botlogParent.id, botlogName: setup.botlogName
      });
      const added = !installed;
      diary.save({ installed: true, ...folders });
      void configureGateway().catch(() => {});
      setup.open = false;
      onDone(added ? 'added the diary. open it with diary at home.' : 'saved the diary setup.');
    } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
    finally { busy = false; }
  }
</script>

<form class="diary-setup" bind:this={form} use:submitOnEnter onsubmit={(event) => { event.preventDefault(); void save(); }} aria-labelledby="diary-setup-heading">
  <h2 id="diary-setup-heading">{installed ? 'diary setup' : 'add diary'}</h2>
  <p class="muted">the diary shows a timeline from three sources: documents you tag with \extension diary[2026-12-19 14:05], quick logs you write in the diary (autolog), and logs agents write (botlog).</p>

  <h3>search folders for tagged documents</h3>
  {#each setup.longform as folder, index (folder.id ?? 'default')}
    <div class="config-row"><span>{folder.label}{folder.id === null ? ' (created on save)' : ''}</span>
      <Control class="small-button" onclick={() => { setup.longform = setup.longform.filter((_, at) => at !== index); }} disabled={busy}>remove {folder.label}</Control></div>
  {:else}<p class="muted">no folders: only autolog and botlog appear.</p>{/each}
  <Action label="add search folder" onSelect={() => { void addSearchFolder(); }} disabled={busy} />
  {#if !setup.longform.some(({ id }) => id === null)}
    <Action label="add default search folder" onSelect={() => { setup.longform = [...setup.longform, defaultLongform()]; }} disabled={busy} />
  {/if}

  {#each logKinds as item (item.kind)}
    <h3>{item.kind}: {item.what}</h3>
    <label class="field"><span>{item.kind} folder name</span>
      <input bind:value={setup[`${item.kind}Name`]} required maxlength="120" autocomplete="off" disabled={busy} /></label>
    <div class="config-row"><span>inside {setup[`${item.kind}Parent`].label}{setup[`${item.kind}Parent`].id === null ? ' (created on save)' : ''}</span></div>
    <Action label={`choose ${item.kind} location`} onSelect={() => { void chooseParent(item.kind); }} disabled={busy} />
    {#if setup[`${item.kind}Parent`].id !== null}
      <Action label={`use default ${item.kind} location`} onSelect={() => { setup[`${item.kind}Parent`] = defaultParent(); }} disabled={busy} />
    {/if}
  {/each}

  {#if error}<p class="notice" role="alert">{error}</p>{/if}
  <div class="settings-controls">
    <Control onclick={() => form?.requestSubmit()} disabled={busy}>{installed ? 'save diary setup' : 'add diary'}</Control>
    <Control onclick={() => { setup.open = false; }} disabled={busy}>cancel diary setup</Control>
  </div>
</form>
