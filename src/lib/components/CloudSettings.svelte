<script lang="ts">
  import { onMount } from 'svelte';
  import { TreeEditor, tree_find, tree_parent, tree_update, type TreeNode } from '@legitminh/keyflow';
  import Control from './Control.svelte';
  import StorageNotice from './StorageNotice.svelte';
  import type { Source } from '../workspace';
  import { cloudLoginUnavailable, CloudLoginExpired, forgetCloudAccount, savedCloudAccount, startCloudLogin } from '../cloud/auth';
  import { CloudApiError, driveApi } from '../cloud/api';
  import { providerLabel, type CloudConnection, type CloudProvider } from '../cloud/providers';
  import type { CloudAccount } from '../cloud/storage';

  let { provider, sources, busy, error, onLink, onDisconnect }: {
    provider: CloudProvider; sources: Source[]; busy: boolean; error: unknown;
    onLink: (connection: CloudConnection) => Promise<boolean>;
    onDisconnect: (id: string) => void;
  } = $props();

  const label = $derived(providerLabel(provider));
  const unavailable = $derived(cloudLoginUnavailable(provider));
  let account = $state<CloudAccount>();
  let working = $state(false);
  let loginError = $state<unknown>();
  /** The drive's folders. One without `children` has not been opened yet. */
  interface FolderNode extends TreeNode { name: string; children?: FolderNode[] }
  let tree = $state.raw<FolderNode>();
  /** The folder opened last. It and the folders around it show what they hold. */
  let opened = $state('');
  let driveId = $state<string>();
  let linking = $state('');

  const linked = $derived(new Set(sources.map(({ cloud }) => cloud?.rootId)));

  onMount(async () => {
    account = await savedCloudAccount(provider);
    if (account) await openTop();
  });

  async function guard(task: () => Promise<void>) {
    working = true; loginError = undefined;
    try { await task(); }
    catch (cause) {
      loginError = cause;
      // The saved login is gone; offer to log in again instead of a list that can't load.
      if (cause instanceof CloudLoginExpired || (cause instanceof CloudApiError && cause.status === 401)) { account = undefined; tree = undefined; }
    }
    finally { working = false; }
  }

  async function load(id: string): Promise<FolderNode[]> {
    return (await driveApi({ provider, driveId }).folders(id)).map((folder) => ({ ...folder, branch: true }));
  }

  function openTop() {
    return guard(async () => {
      const top = await driveApi({ provider }).item('root');
      driveId = top.driveId;
      tree = { id: top.id, name: top.name, children: await load(top.id) };
      opened = top.id;
    });
  }

  /** Open a folder in place, or close the one opened last. */
  function open(id: string) {
    if (working || !tree) return;
    if (id === opened) { opened = tree_parent(tree, id)?.id ?? id; return; }
    if (tree_find(tree, id)?.children) { opened = id; return; }
    return guard(async () => {
      const children = await load(id);
      if (!tree) return;
      tree = tree_update(tree, id, (folder) => ({ ...folder, children }));
      opened = id;
    });
  }

  async function logIn() {
    if (working) return;
    await guard(async () => {
      // The web app leaves for the provider here and comes back to Notework with the login.
      const result = await startCloudLogin(provider);
      if (result) account = result;
    });
    if (account) await openTop();
  }

  async function logOut() {
    if (!confirm(`log out of ${label} in Notework? linked folders stop syncing until you log in again.`)) return;
    await forgetCloudAccount(provider);
    account = undefined; tree = undefined;
  }

  async function choose({ id, name }: FolderNode) {
    if (!account || busy || working) return;
    linking = name;
    try { await onLink({ provider, account: account.id, rootId: id, driveId, name, ...(id === tree?.id ? { whole: true } : {}) }); }
    finally { linking = ''; }
  }
</script>

<section class="panel" aria-labelledby="cloud-heading">
  <h2 id="cloud-heading">{label}</h2>
  <p class="muted">link your whole {label} or one folder in it as a folder under home. Notework lists it, keeps it in sync, and saves your edits straight to {label}.</p>

  {#if !account}
    {#if unavailable}
      <p class="muted" role="status">{unavailable}</p>
    {:else}
      <p class="muted">log in once. Notework asks for access to your files so it can read and save the folder you choose, and it only touches what you link here.</p>
      <Control onclick={() => { void logIn(); }} disabled={working || busy}>log in with {provider === 'google' ? 'Google' : 'Microsoft'}</Control>
    {/if}
  {:else}
    <div class="config-row">
      <span>logged in as {account.name}</span>
      <Control class="small-button" onclick={() => { void logOut(); }} disabled={working || busy}>log out</Control>
    </div>
    <h3>choose what to link</h3>
    <p class="muted">open a folder to see the folders in it. choose links that folder and everything inside it.</p>
    {#if tree}
      <div class="folder-tree">
        <TreeEditor root={tree} selected={opened} onselect={open} onmove={() => {}} move_tool={false} depth={1} name={(folder) => folder.name} disabled={working || busy} label={`${label} folders`}>
          {#snippet tools()}
            <Control onclick={() => { void openTop(); }} disabled={working || busy}>refresh list</Control>
          {/snippet}
          {#snippet row(folder, info)}
            <div class="file-navigation-row">
              <div class="action">
                <Control aria-label={linked.has(folder.id) ? `${folder.name} is linked` : `choose ${folder.name}`} onclick={() => { void choose(folder); }}
                  disabled={working || busy || linked.has(folder.id)}>{linked.has(folder.id) ? 'linked' : 'choose'}</Control>
              </div>
              <div class="action">
                <Control aria-label={`${folder.name}/`} onclick={info.choose} disabled={info.disabled}>{folder.name}/{#if info.collapsed}<span aria-hidden="true"> ▸</span>{/if}</Control>
              </div>
            </div>
            {#if info.selected && !folder.children?.length}<p class="muted">no folders inside.</p>{/if}
          {/snippet}
        </TreeEditor>
      </div>
    {:else}
      <Control onclick={() => { void openTop(); }} disabled={working || busy}>refresh list</Control>
    {/if}
    {#if linking}<p class="muted" role="status">linking {linking}. a large folder can take a while to list…</p>
    {:else if working}<p class="muted" role="status">loading folders…</p>{/if}
  {/if}
  {#if loginError}<StorageNotice error={loginError} />{/if}
  <p class="muted">your {label} login is saved in this app so it can sync next time. Notework sends it only to {provider === 'google' ? 'Google' : 'Microsoft'} and its login relay, and file contents go only between this app and {label}.</p>
  {#if error}<StorageNotice {error} />{/if}

  {#if sources.length}
    <h3>linked from {label}</h3>
    {#each sources as { id, cloud } (id)}
      <div class="config-row">
        <span>{cloud?.whole ? `whole ${label}` : cloud?.name}</span>
        <Control class="small-button" onclick={() => onDisconnect(id)} disabled={busy}>unlink</Control>
      </div>
    {/each}
  {/if}
</section>

<style>
  .folder-tree { margin-block: .5em; overflow-wrap: anywhere; }
  .folder-tree .muted { margin: 0; }
</style>
