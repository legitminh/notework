<script lang="ts">
  import { onMount } from 'svelte';
  import Control from './Control.svelte';
  import StorageNotice from './StorageNotice.svelte';
  import type { Source } from '../workspace';
  import { cloudLoginUnavailable, CloudLoginExpired, forgetCloudAccount, savedCloudAccount, startCloudLogin } from '../cloud/auth';
  import { CloudApiError, driveApi, type FolderChoice } from '../cloud/api';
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
  /** The folders opened so far, from the drive's top folder down. */
  let trail = $state<FolderChoice[]>([]);
  let folders = $state<FolderChoice[]>();
  let driveId = $state<string>();

  const here = $derived(trail.at(-1));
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
      if (cause instanceof CloudLoginExpired || (cause instanceof CloudApiError && cause.status === 401)) { account = undefined; trail = []; folders = undefined; }
    }
    finally { working = false; }
  }

  function openTop() {
    return guard(async () => {
      const top = await driveApi({ provider }).item('root');
      driveId = top.driveId;
      trail = [{ id: top.id, name: top.name }];
      folders = await driveApi({ provider, driveId }).folders(top.id);
    });
  }

  function open(index: number, folder?: FolderChoice) {
    return guard(async () => {
      const next = folder ? [...trail.slice(0, index + 1), folder] : trail.slice(0, index + 1);
      folders = await driveApi({ provider, driveId }).folders(next.at(-1)!.id);
      trail = next;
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
    account = undefined; trail = []; folders = undefined;
  }

  async function link() {
    if (!account || !here || busy) return;
    const whole = trail.length === 1;
    await onLink({ provider, account: account.id, rootId: here.id, driveId, name: here.name, ...(whole ? { whole } : {}) });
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
    {#if trail.length}
      <nav class="trail" aria-label="folder path">
        {#each trail as folder, index (folder.id)}
          {#if index}<span aria-hidden="true">/</span>{/if}
          <Control class="small-button" onclick={() => { void open(index); }} disabled={working || index === trail.length - 1}>{folder.name}</Control>
        {/each}
      </nav>
      <Control onclick={() => { void link(); }} disabled={busy || working || !here || linked.has(here.id)}>
        {here && linked.has(here.id) ? `${here.name} is linked` : trail.length === 1 ? `link whole ${label}` : `link ${here?.name}`}
      </Control>
      {#if folders?.length}
        <div class="folder-list" role="group" aria-label={`folders in ${here?.name}`}>
          {#each folders as folder (folder.id)}
            <Control class="folder" onclick={() => { void open(trail.length - 1, folder); }} disabled={working}>{folder.name}/</Control>
          {/each}
        </div>
      {:else if folders}
        <p class="muted">{here?.name} has no folders.</p>
      {/if}
    {/if}
    <Control onclick={() => { void (here ? open(trail.length - 1) : openTop()); }} disabled={working || busy}>refresh list</Control>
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
  .trail { display: flex; flex-wrap: wrap; align-items: center; gap: .25em; margin-block: .5em; }
  .folder-list { display: grid; gap: .25em; margin-block: .5em; }
</style>
