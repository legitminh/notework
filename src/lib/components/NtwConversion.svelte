<script lang="ts">
  // App settings → link resource → file names: rename every Notework text file in the active
  // graph to end in .ntw, and each page folder's `folder.main` to `.main.ntw`. Nothing changes
  // until the person has seen the list and confirmed it. Each file goes through Notework's own
  // rename, so links, embeds, agent access and history follow it.
  import Action from './Action.svelte';
  import StorageNotice from './StorageNotice.svelte';
  import { convertedName } from '../notework-files';
  import { renameResource } from '../rename-resource';
  import { ROOT, nodeId, type StateNode, type Workspace } from '../workspace';

  let { workspace, editing, onRenamed, disabled = false }: {
    workspace: Workspace;
    /** The resource open in an editor, which is left alone. */
    editing?: string;
    onRenamed: (remap: (id: string) => string) => void | Promise<void>;
    disabled?: boolean;
  } = $props();

  interface Rename { node: StateNode; name: string; skip?: string }
  let plan = $state.raw<Rename[]>();
  let finding = $state(false), running = $state(false), done = $state(0);
  let failures = $state.raw<{ path: string; reason: string }[]>([]);
  let error = $state.raw<unknown>();
  let stop = false;
  const ready = $derived(plan?.filter((item) => !item.skip) ?? []);

  /** The name of the folder that holds a file, which decides whether `folder.main` is its main file. */
  function folderName(node: StateNode) {
    if (node.path.length >= 2) return node.path.at(-2);
    if (node.path.length === 1) return workspace.data.sources.find((source) => source.id === node.sourceId)?.handle.name;
    return undefined;
  }

  async function find() {
    finding = true; error = ''; plan = undefined; failures = []; done = 0;
    try {
      let found: StateNode[] = [];
      await workspace.searchReachable(ROOT, '', new AbortController().signal, (results) => { found = results; }, 20000);
      const taken = new Set(found.map((node) => node.id));
      const renames: Rename[] = [];
      for (const node of found) {
        if (workspace.isTemporary(node.id)) continue;
        const name = convertedName(node, folderName(node));
        if (!name) continue;
        const target = nodeId(node.sourceId, [...node.path.slice(0, -1), name]);
        const skip = node.id === editing ? 'open in the editor' : taken.has(target) ? `${name} already exists` : undefined;
        renames.push({ node, name, ...(skip ? { skip } : {}) });
      }
      plan = renames.sort((a, b) => workspace.label(a.node).localeCompare(workspace.label(b.node)));
    } catch (cause) { error = cause; }
    finally { finding = false; }
  }

  async function convert() {
    if (!plan || running) return;
    running = true; stop = false; done = 0; failures = []; error = '';
    const remaps: ((id: string) => string)[] = [];
    const follow = (id: string) => remaps.reduce((current, remap) => remap(current), id);
    try {
      for (const item of ready) {
        if (stop) break;
        try {
          const node = await workspace.node(follow(item.node.id));
          const result = await renameResource(workspace, node, item.name);
          remaps.push(result.remap);
          await onRenamed(result.remap);
          if (result.warning) failures = [...failures, { path: workspace.label(result.node), reason: String(result.warning) }];
        } catch (cause) {
          failures = [...failures, { path: workspace.label(item.node), reason: cause instanceof Error ? cause.message : String(cause) }];
        }
        done++;
      }
      plan = undefined;
    } finally { running = false; }
  }
</script>

<h2>file names</h2>
<p class="muted">Notework text files end in .ntw, and a page folder’s main document is .main.ntw. older files without an extension, and folder.main documents, still open as they are.</p>
{#if !plan}
  <Action label="find files to convert to .ntw" onSelect={() => { void find(); }} disabled={disabled || finding || running} />
  {#if finding}<p class="muted" role="status">looking through everything at home…</p>{/if}
  {#if done}<p class="muted" role="status">renamed {done - failures.length} of {done} files.</p>{/if}
{:else if !plan.length}
  <p class="muted" role="status">every Notework text file already ends in .ntw.</p>
  <Action label="done" onSelect={() => { plan = undefined; }} />
{:else}
  <p class="muted" role="status">{ready.length} file{ready.length === 1 ? '' : 's'} will be renamed{plan.length > ready.length ? `, ${plan.length - ready.length} skipped` : ''}. links, embeds, agent access and history follow each file. GitHub folders get one commit per file.</p>
  <ul class="ntw-plan" aria-label="files to convert">
    {#each plan as item (item.node.id)}
      <li class:skipped={!!item.skip}>{workspace.label(item.node)} → {item.name}{item.skip ? ` · skipped: ${item.skip}` : ''}</li>
    {/each}
  </ul>
  {#if running}
    <p class="muted" role="status">renaming {done + 1} of {ready.length}…</p>
    <Action label="stop converting" onSelect={() => { stop = true; }} />
  {:else}
    <Action label={`convert ${ready.length} file${ready.length === 1 ? '' : 's'} to .ntw`} onSelect={() => { void convert(); }} disabled={disabled || !ready.length} />
    <Action label="cancel conversion" onSelect={() => { plan = undefined; }} />
  {/if}
{/if}
{#if failures.length}
  <p class="notice" role="alert">{failures.length} file{failures.length === 1 ? '' : 's'} could not be renamed:</p>
  <ul class="ntw-plan">{#each failures as failure (failure.path)}<li>{failure.path}: {failure.reason}</li>{/each}</ul>
{/if}
{#if error}<StorageNotice {error} />{/if}

<style>
  .ntw-plan { max-height: 50vh; overflow: auto; font-size: .6em; padding-left: 1.2em; user-select: text; }
  .ntw-plan .skipped { color: var(--tertiary); }
</style>
