<script lang="ts">
  import { onMount } from 'svelte';
  import { LineTextBox, type TextBoxController } from '@legitminh/keyflow';
  import Action from './Action.svelte';
  import ChoiceMenu from './ChoiceMenu.svelte';
  import { loadAssistantConfig, saveAssistantConfig, type AssistantConfig, type ModelConnection, type ModelProvider } from '../assistant-config';
  import { deleteModelCredential, modelCredentialExists, setModelCredential } from '../model-gateway';
  import { isNativeApp } from '../native-fs';
  import type { Workspace } from '../workspace';

  let { workspace, onChanged }: { workspace: Workspace; onChanged?: () => void } = $props();
  let config = $state<AssistantConfig>({ connections: [] });
  let loading = $state(true), working = $state(false), message = $state(''), error = $state('');
  let assistantName = $state('assistant'), name = $state(''), provider = $state<ModelProvider>('ollama'), endpoint = $state('http://127.0.0.1:11434'), model = $state(''), secret = $state('');
  let credentials = $state<Record<string, boolean>>({});
  let form: HTMLFormElement, secretBox = $state<TextBoxController>();
  const providers = [{ id: 'ollama', label: 'Ollama' }, { id: 'openai-compatible', label: 'OpenAI-compatible' }, { id: 'anthropic', label: 'Anthropic' }];

  onMount(async () => {
    try {
      config = (await loadAssistantConfig(workspace)).config;
      assistantName = config.name || 'assistant';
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
      if (!name.trim()) throw new Error('connection name is required.');
      if (!endpoint.trim()) throw new Error('endpoint is required.');
      if (!model.trim()) throw new Error('model is required.');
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

  async function saveAssistantName() {
    if (working) return;
    working = true; error = ''; message = '';
    try {
      const value = assistantName.trim() || 'assistant';
      assistantName = value;
      await persist({ ...config, name: value === 'assistant' ? undefined : value });
      message = `assistant name saved as ${value}.`;
    } catch (cause) { error = String(cause); }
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
<h2>assistant identity</h2>
<p class="muted">the assistant is your assistant, not you. its default name is assistant.</p>
<LineTextBox class="model-textbox" bind:value={assistantName} label="assistant name" placeholder="assistant"
  maxlength={100} autocomplete="off" disabled={working || loading} />
<Action label="save assistant name" onSelect={() => { void saveAssistantName(); }} disabled={working || loading} />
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
<form bind:this={form} onsubmit={add}>
  <LineTextBox class="model-textbox" bind:value={name} label="connection name" placeholder="connection name"
    required maxlength={100} autocomplete="off" disabled={working} />
  <ChoiceMenu label="provider" value={provider} choices={providers} onchange={chooseProvider} disabled={working} />
  <LineTextBox class="model-textbox" bind:value={endpoint} label="endpoint" placeholder="model endpoint"
    required inputmode="url" autocomplete="url" spellcheck={false} disabled={working} />
  <LineTextBox class="model-textbox" bind:value={model} label="model" placeholder="model name"
    required autocomplete="off" spellcheck={false} disabled={working} />
  <div class="secret-field">
    <span>API key (optional)</span>
    <Action label={secret ? 'edit API key' : 'enter API key'} onSelect={() => { void secretBox?.enter(); }} disabled={working} />
    <LineTextBox class="model-textbox secret-input" bind:this={secretBox} bind:value={secret} label="API key"
      placeholder="API key" showEntry={false} autocomplete="new-password" autocapitalize="none" spellcheck={false} disabled={working} />
  </div>
  <Action label="add model connection" onSelect={() => form.requestSubmit()} disabled={working} />
</form>
{#if message}<p class="muted" role="status">{message}</p>{/if}
{#if error}<p class="notice" role="alert">{error}</p>{/if}

<style>
  .model-connection { border-block-start: 1px solid var(--tertiary); padding-block: .5rem; }
  h3 { margin-block: 0 .25rem; }
  .secret-field { display: flex; flex-wrap: wrap; align-items: center; gap: .4rem; margin-block: .75rem; font-size: .5em; }
  :global(.model-textbox) { --textbox-width: min(36em, calc(100vw - 4rem)); }
  :global(.secret-input textarea) { -webkit-text-security: disc; }
</style>
