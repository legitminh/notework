<script lang="ts">
  import { onMount } from 'svelte';
  import Action from './Action.svelte';
  import ChoiceMenu from './ChoiceMenu.svelte';
  import { submitOnEnter } from '../form-shortcuts';
  import { loadAssistantConfig, saveAssistantConfig, type AssistantConfig, type ModelConnection, type ModelProvider } from '../assistant-config';
  import { deleteModelCredential, modelCredentialExists, setModelCredential } from '../model-gateway';
  import { isNativeApp } from '../native-fs';
  import type { Workspace } from '../workspace';

  let { workspace, onChanged }: { workspace: Workspace; onChanged?: () => void } = $props();
  let config = $state<AssistantConfig>({ connections: [] });
  let loading = $state(true), working = $state(false), message = $state(''), error = $state('');
  let name = $state(''), provider = $state<ModelProvider>('ollama'), endpoint = $state('http://127.0.0.1:11434'), model = $state(''), secret = $state('');
  let credentials = $state<Record<string, boolean>>({});
  let form: HTMLFormElement;
  const providers = [{ id: 'ollama', label: 'Ollama' }, { id: 'openai-compatible', label: 'OpenAI-compatible' }, { id: 'anthropic', label: 'Anthropic' }];

  onMount(async () => {
    try {
      config = (await loadAssistantConfig(workspace)).config;
      for (const connection of config.connections) if (connection.credential)
        credentials[connection.id] = await modelCredentialExists(connection.credential).catch(() => false);
    } catch (cause) { error = String(cause); }
    finally { loading = false; }
  });

  function chooseProvider(value: string) {
    provider = value as ModelProvider;
    endpoint = provider === 'ollama' ? 'http://127.0.0.1:11434'
      : provider === 'anthropic' ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1';
  }

  async function persist(next: AssistantConfig) {
    await saveAssistantConfig(workspace, next); config = next; onChanged?.();
  }

  async function add(event: SubmitEvent) {
    event.preventDefault();
    if (working || !form.reportValidity()) return;
    error = ''; message = ''; working = true;
    try {
      const url = new URL(endpoint.trim());
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('endpoint must use http or https.');
      if (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('unencrypted endpoints are allowed only on this computer.');
      const id = crypto.randomUUID(), credential = secret.trim() ? `model:${id}` : undefined;
      if (credential) await setModelCredential(credential, secret.trim());
      const connection: ModelConnection = { id, name: name.trim(), provider, endpoint: endpoint.trim().replace(/\/$/, ''), model: model.trim(), ...(credential ? { credential } : {}) };
      const next = { connections: [...config.connections, connection], default: config.default ?? id };
      try { await persist(next); }
      catch (cause) { if (credential) await deleteModelCredential(credential).catch(() => {}); throw cause; }
      if (credential) credentials[id] = true;
      name = ''; model = ''; secret = ''; message = `${connection.name} added.`;
    } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
    finally { working = false; }
  }

  async function makeDefault(id: string) {
    if (working || config.default === id) return;
    working = true; error = ''; message = '';
    try { await persist({ ...config, default: id }); }
    catch (cause) { error = String(cause); }
    finally { working = false; }
  }

  async function remove(connection: ModelConnection) {
    if (working || !confirm(`remove model connection “${connection.name}”? its visible configuration and saved credential will be removed.`)) return;
    working = true; error = ''; message = '';
    try {
      const connections = config.connections.filter(({ id }) => id !== connection.id);
      await persist({ connections, default: config.default === connection.id ? connections[0]?.id : config.default });
      if (connection.credential) await deleteModelCredential(connection.credential);
      delete credentials[connection.id]; message = `${connection.name} removed.`;
    } catch (cause) { error = String(cause); }
    finally { working = false; }
  }
</script>

<h2>model connections</h2>
<p class="muted">connection settings are ordinary text in app.assistant/connections. model output and retrieved excerpts go only to the selected endpoint. credentials stay in {isNativeApp() ? 'the operating system credential store' : 'this browser profile'}, referenced by name from the visible configuration.</p>
{#if loading}<p class="muted" role="status">loading connections…</p>{/if}
{#each config.connections as connection (connection.id)}
  <section class="model-connection" aria-label={connection.name}>
    <h3>{connection.name}{config.default === connection.id ? ' · default' : ''}</h3>
    <p class="muted">{connection.provider} · {connection.model}<br />{connection.endpoint}{connection.credential ? ` · credential ${credentials[connection.id] ? 'saved' : 'missing'}` : ' · no credential'}</p>
    {#if config.default !== connection.id}<Action label={`use ${connection.name} by default`} onSelect={() => { void makeDefault(connection.id); }} disabled={working} />{/if}
    <Action label={`remove ${connection.name}`} onSelect={() => { void remove(connection); }} disabled={working} />
  </section>
{/each}
{#if !loading && !config.connections.length}<p class="muted">no model connections yet.</p>{/if}

<h2>add connection</h2>
<form bind:this={form} use:submitOnEnter onsubmit={add}>
  <label class="field"><span>connection name</span><input bind:value={name} required maxlength="100" autocomplete="off" /></label>
  <ChoiceMenu label="provider" value={provider} choices={providers} onchange={chooseProvider} disabled={working} />
  <label class="field"><span>endpoint</span><input bind:value={endpoint} required type="url" autocomplete="url" /></label>
  <label class="field"><span>model</span><input bind:value={model} required autocomplete="off" /></label>
  <label class="field"><span>API key (optional)</span><input bind:value={secret} type="password" autocomplete="new-password" /></label>
  <Action label="add model connection" onSelect={() => form.requestSubmit()} disabled={working} />
</form>
{#if message}<p class="muted" role="status">{message}</p>{/if}
{#if error}<p class="notice" role="alert">{error}</p>{/if}

<style>
  .model-connection { border-block-start: 1px solid var(--tertiary); padding-block: .5rem; }
  h3 { margin-block: 0 .25rem; }
</style>
