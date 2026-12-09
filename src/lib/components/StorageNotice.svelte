<script lang="ts">
  import Control from './Control.svelte';
  import { storageError } from '../browser-documents';
  import { GitHubApiError } from '../github/api';
  import { getGitHubRecovery } from '../github/recovery';

  let { error, role = 'alert' }: { error: unknown; role?: 'alert' | 'status' } = $props();
  const recovery = getGitHubRecovery();
  let dismissed = $state.raw<unknown>();
  const repositoryId = $derived(error instanceof GitHubApiError && error.canReconnect && error.repositoryId &&
    recovery.available(error.repositoryId) ? error.repositoryId : undefined);
  const repository = $derived(repositoryId ? recovery.label(repositoryId) : undefined);

  async function reconnect(id: string) {
    const before = error;
    if (await recovery.reconnect(id)) dismissed = before;
  }
</script>

{#if error !== dismissed}
  <div class="notice">
    <p {role}>{repository ? `${repository} is unavailable because its GitHub connection needs attention. ` : ''}{typeof error === 'string' ? error : storageError(error)}{repositoryId ? ' reconnect this resource here, or open its configure screen to reconnect or delete it.' : ''}</p>
    {#if repositoryId}
      <Control onclick={() => reconnect(repositoryId!)}>reconnect GitHub</Control>
    {/if}
  </div>
{/if}
