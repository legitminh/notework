<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { InputFrame } from '@legitminh/keyflow';
  import Action from './Action.svelte';
  import Control from './Control.svelte';
  import ChoiceMenu from './ChoiceMenu.svelte';
  import { dialogShortcuts } from '../shortcut-scope.svelte';
  import { loadAssistantConfig, saveAssistantChat, type AssistantConfig } from '../assistant-config';
  import { chatModel, type ChatMessage } from '../model-gateway';
  import { retrieveKnowledge, type KnowledgeResult } from '../knowledge-retrieval';
  import { createAsset } from '../create-asset';
  import { assetTypes } from '../asset-types';
  import { writeDocumentMetadata } from '../document-metadata';
  import { encodedChunks, inspectText } from '../text-resource';
  import { writeResourceContent } from '../resource-content';
  import { ROOT, type StateNode, type Workspace } from '../workspace';
  import type { LocalFile } from '../filesystem';

  let { workspace, onOpen, onSettings, onClose }: {
    workspace: Workspace; onOpen: (node: StateNode) => void; onSettings: () => void; onClose: () => void;
  } = $props();
  let dialog = $state<HTMLDialogElement>(), input = $state<HTMLTextAreaElement>();
  let config = $state<AssistantConfig>({ connections: [] }), connectionId = $state('');
  let messages = $state.raw<ChatMessage[]>([]), sources = $state.raw<KnowledgeResult[]>([]);
  let prompt = $state(''), busy = $state(false), error = $state(''), status = $state('');
  let chatFile = $state(''), created = new Date().toISOString(), knowledgeName = $state('');
  const connection = $derived(config.connections.find(({ id }) => id === connectionId));
  const choices = $derived(config.connections.map(({ id, name }) => ({ id, label: name })));
  const latestAnswer = $derived([...messages].reverse().find(({ role }) => role === 'assistant')?.content);

  onMount(() => {
    const element = dialog!;
    element.showModal();
    void (async () => {
      try {
        config = (await loadAssistantConfig(workspace)).config;
        connectionId = config.default ?? config.connections[0]?.id ?? '';
        await tick(); input?.focus();
      } catch (cause) { error = String(cause); }
    })();
    return () => element.close();
  });

  const transcript = () => {
    const header = `\\assistant_chat[connection=${connectionId}, created=${created}]\n`;
    const body = messages.map((message) => `\n\\message[${message.role}]\n${message.content.trim()}\n`).join('');
    const citations = sources.length ? `\n\\sources[\n${sources.map(({ node, line }) => `  ${node.uri}, line=${line}`).join('\n')}\n]\n` : '';
    return header + body + citations;
  };

  async function saveTranscript() {
    if (!chatFile) {
      const stamp = created.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-');
      chatFile = `chat-${stamp}`;
    }
    await saveAssistantChat(workspace, chatFile, transcript());
  }

  async function send() {
    const text = prompt.trim(), selected = connection;
    if (!text || !selected || busy) return;
    prompt = ''; error = ''; status = 'retrieving relevant knowledge…'; busy = true;
    messages = [...messages, { role: 'user', content: text }];
    try {
      const found = await retrieveKnowledge(workspace, ROOT, { query: text, limit: 8, signal: AbortSignal.timeout(60_000) });
      sources = found.results;
      const context = sources.length ? sources.map(({ node, line, passage, metadata }, index) =>
        `[${index + 1}] ${workspace.label(node)}\nURI: ${node.uri}\nline: ${line}\nmetadata: ${JSON.stringify(metadata)}\n${passage}`).join('\n\n') : '(no relevant Notework passages found)';
      const system = `you are the built-in Notework assistant. answer the person's request using the retrieved Notework passages when relevant. cite a passage as [1], [2], and so on. never claim to have changed a file. keep the answer concise and say when the sources do not support a claim.\n\nretrieved Notework knowledge:\n${context}`;
      status = selected.provider === 'ollama' ? 'asking the local model…' : `sending the question and ${sources.length} retrieved passage${sources.length === 1 ? '' : 's'} to ${selected.name}…`;
      const answer = await chatModel(selected, [{ role: 'system', content: system }, ...messages.slice(-20)]);
      messages = [...messages, { role: 'assistant', content: answer }];
      status = 'saving the visible transcript…';
      await saveTranscript();
      status = `saved in app.assistant/chats/${chatFile}`;
    } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); status = ''; }
    finally { busy = false; await tick(); input?.focus(); }
  }

  async function saveKnowledge() {
    if (!latestAnswer || !knowledgeName.trim() || busy) return;
    busy = true; error = ''; status = 'saving knowledge…';
    try {
      const node = await createAsset(workspace, null, knowledgeName.trim(), assetTypes.find(({ id }) => id === 'text')!);
      const handle = await workspace.handle(node.id) as LocalFile, format = await inspectText(handle);
      if (!format) throw new Error('the new knowledge file is not text.');
      const question = [...messages].reverse().find(({ role }) => role === 'user')?.content ?? '';
      const content = writeDocumentMetadata(latestAnswer, { summary: question }).text;
      await writeResourceContent(handle, node.storage, encodedChunks([content], format));
      knowledgeName = ''; status = `${node.name} added to home.`;
    } catch (cause) { error = String(cause); status = ''; }
    finally { busy = false; }
  }
</script>

<InputFrame active name="assistant">
  <dialog class="local-picker assistant-dialog" bind:this={dialog} use:dialogShortcuts aria-label="Notework assistant"
    oncancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <Control onclick={onClose} disabled={busy}>close assistant</Control>
    <h2>assistant</h2>
    {#if config.connections.length}
      <ChoiceMenu label="model" value={connectionId} choices={choices} onchange={(id) => { connectionId = id; }} disabled={busy} />
      <p class="muted">retrieval is rebuilt from visible document text. chats are saved as ordinary files under app.assistant/chats.</p>
      <section class="assistant-messages" aria-live="polite">
        {#each messages as message, index (index)}
          <article class:assistant-answer={message.role === 'assistant'}><h3>{message.role}</h3><p>{message.content}</p></article>
        {/each}
      </section>
      <label class="field"><span>message</span><textarea bind:this={input} bind:value={prompt} rows="5" disabled={busy}
        onkeydown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); void send(); } }}></textarea></label>
      <Action label="send message" onSelect={() => { void send(); }} disabled={busy || !prompt.trim()} />
      {#if sources.length}
        <h3>sources used</h3>
        {#each sources as source, index (source.node.id)}
          <Action label={`source ${index + 1}: ${workspace.label(source.node)}, line ${source.line}`} onSelect={() => onOpen(source.node)} disabled={busy} />
        {/each}
      {/if}
      {#if latestAnswer}
        <h3>add the last answer as knowledge</h3>
        <label class="field"><span>new file name</span><input bind:value={knowledgeName} autocomplete="off" disabled={busy} /></label>
        <Action label="save last answer as knowledge" onSelect={() => { void saveKnowledge(); }} disabled={busy || !knowledgeName.trim()} />
      {/if}
    {:else}
      <p class="muted">connect an Ollama, Anthropic, or OpenAI-compatible model before opening a conversation.</p>
      <Action label="open model connections" onSelect={onSettings} />
    {/if}
    {#if status}<p class="muted" role="status">{status}</p>{/if}
    {#if error}<p class="notice" role="alert">{error}</p>{/if}
  </dialog>
</InputFrame>

<style>
  .assistant-dialog { width: min(52rem, calc(100vw - 1rem)); }
  .assistant-messages { display: grid; gap: .5rem; margin-block: .5rem; }
  article { border-inline-start: 2px solid var(--tertiary); padding-inline: .6rem; white-space: pre-wrap; }
  article.assistant-answer { border-color: var(--primary); }
  article p { font-size: .65em; line-height: 1.5; }
  textarea { width: 100%; resize: vertical; font: inherit; color: var(--primary); background: var(--background); border: 1px solid var(--tertiary); padding: .6em; }
</style>
