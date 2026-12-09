<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { InputFrame, TextBox, type TextBoxController } from '@legitminh/keyflow';
  import Action from './Action.svelte';
  import ChoiceMenu from './ChoiceMenu.svelte';
  import { loadAssistantChat, loadAssistantConfig, listAssistantChats, saveAssistantChat, saveAssistantConfig, type AssistantConfig } from '../assistant-config';
  import { chatModel, type ChatMessage } from '../model-gateway';
  import { retrieveKnowledge, type KnowledgeResult } from '../knowledge-retrieval';
  import { writeDiaryEntry, writeLearnedEntry } from '../assistant-memory';
  import { ROOT, type StateNode, type Workspace } from '../workspace';

  let { workspace, active = true, scope = $bindable(null), biography = $bindable(null), onPickScope, onPickBiography, onOpen, onSettings, onClose }: {
    workspace: Workspace; active?: boolean; scope?: StateNode | null; biography?: StateNode | null;
    onPickScope: () => void; onPickBiography: () => void; onOpen: (node: StateNode) => void; onSettings: () => void; onClose: () => void;
  } = $props();
  let input = $state<TextBoxController>(), config = $state<AssistantConfig>({ connections: [], learn: true }), connectionId = $state('');
  let messages = $state.raw<ChatMessage[]>([]), sources = $state.raw<KnowledgeResult[]>([]), chats = $state.raw<StateNode[]>([]);
  let prompt = $state(''), busy = $state(false), error = $state(''), status = $state(''), sendOnExit = false;
  let chatFile = $state(''), created = $state(new Date().toISOString());
  let ready = $state(false);
  const connection = $derived(config.connections.find(({ id }) => id === connectionId));
  const agents = $derived(config.connections.map(({ id, name, model }) => ({ id, label: `${name} · ${model}` })));
  const history = $derived([{ id: 'new', label: 'new conversation' }, ...chats.map((node) => ({ id: node.id, label: node.name }))]);

  onMount(() => { void initialize(); });
  async function initialize() {
    try {
      config = (await loadAssistantConfig(workspace)).config; config.learn ??= true;
      connectionId = config.default ?? config.connections[0]?.id ?? '';
      if (config.scope) scope = await workspace.node(config.scope).catch(() => null);
      if (config.biography) biography = await workspace.node(config.biography).catch(() => null);
      chats = await listAssistantChats(workspace); ready = true; await tick(); await input?.enter();
    } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
  }
  async function persistConfig(change: Partial<AssistantConfig>) { config = { ...config, ...change }; await saveAssistantConfig(workspace, config); }
  $effect(() => { if (ready && config.scope !== scope?.id) void persistConfig({ scope: scope?.id }).catch((cause) => error = String(cause)); });
  $effect(() => { if (ready && biography && config.biography !== biography.id) void persistConfig({ biography: biography.id, diary: true }).catch((cause) => error = String(cause)); });

  const transcript = () => `\\assistant_chat[connection=${connectionId}, created=${created}]\n` +
    messages.map((message) => `\n\\message[${message.role}]\n${message.content.trim()}\n`).join('') +
    (sources.length ? `\n\\sources[\n${sources.map(({ node, line }) => `  ${node.uri}, line=${line}`).join('\n')}\n]\n` : '');
  async function saveTranscript() {
    if (!chatFile) chatFile = `chat-${created.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-')}`;
    await saveAssistantChat(workspace, chatFile, transcript()); chats = await listAssistantChats(workspace);
  }
  function learningPlan(answer: string) {
    const match = /\n?<notework-learn>(\{[^\n]*\})<\/notework-learn>\s*$/i.exec(answer);
    if (!match) return { answer };
    try { return { answer: answer.slice(0, match.index).trim(), ...(JSON.parse(match[1]) as { learn?: boolean; source?: number }) }; }
    catch { return { answer }; }
  }
  async function send() {
    const text = prompt.trim(), selected = connection; if (!text || !selected || busy) return;
    prompt = ''; error = ''; status = 'retrieving relevant knowledge…'; busy = true;
    messages = [...messages, { role: 'user', content: text }]; const changed: string[] = [];
    try {
      const found = await retrieveKnowledge(workspace, scope?.id ?? ROOT, { query: text, limit: 8, signal: AbortSignal.timeout(60_000) });
      sources = found.results;
      const context = sources.length ? sources.map(({ node, line, passage, metadata }, index) =>
        `[${index + 1}] ${workspace.label(node)}\nURI: ${node.uri}\nline: ${line}\nmetadata: ${JSON.stringify(metadata)}\n${passage}`).join('\n\n') : '(no relevant Notework passages found)';
      const learning = config.learn === false ? '' : `\nwhen the person shares durable knowledge about their work, life, people, or a project—not when merely asking—end with <notework-learn>{"learn":true,"source":1}</notework-learn> using the best source. otherwise use {"learn":false}. never mention this marker.`;
      const system = `you are the built-in Notework assistant. answer using retrieved passages when relevant. cite them as [1], [2], and so on. keep the answer concise.${learning}\n\nretrieved Notework knowledge:\n${context}`;
      status = selected.provider === 'ollama' ? 'asking the local model…' : `sending the question and ${sources.length} retrieved passage${sources.length === 1 ? '' : 's'} to ${selected.name}…`;
      const plan = learningPlan(await chatModel(selected, [{ role: 'system', content: system }, ...messages.slice(-20)]));
      messages = [...messages, { role: 'assistant', content: plan.answer }];
      if (config.diary) {
        if (!biography) throw new Error('choose a biography folder before using diary.');
        status = 'writing the diary entry…'; const node = await writeDiaryEntry(workspace, biography, text); changed.push(`created ${workspace.label(node)}`);
      }
      if (config.learn !== false && plan.learn && plan.source && sources[plan.source - 1]) {
        const target = sources[plan.source - 1].node; status = `updating ${workspace.label(target)}…`;
        await writeLearnedEntry(workspace, target, text); changed.push(`updated ${workspace.label(target)}`);
      }
      if (changed.length) messages = [...messages, { role: 'assistant', content: `changes made:\n${changed.map((item) => `- ${item}`).join('\n')}` }];
      status = 'saving the visible transcript…'; await saveTranscript(); status = `saved in app.assistant/chats/${chatFile}`;
    } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); status = ''; }
    finally { busy = false; }
  }
  async function load(id: string) {
    if (id === 'new') { messages = []; sources = []; chatFile = ''; created = new Date().toISOString(); status = 'new conversation.'; return; }
    const node = chats.find((item) => item.id === id); if (!node) return; busy = true; error = '';
    try { const loaded = await loadAssistantChat(workspace, node); messages = loaded.messages; sources = []; chatFile = node.name; created = loaded.created ?? new Date().toISOString(); status = `loaded app.assistant/chats/${node.name}`; }
    catch (cause) { error = String(cause); } finally { busy = false; }
  }
  async function toggleDiary() {
    if (!config.diary && !biography) { onPickBiography(); return; }
    try { await persistConfig({ diary: !config.diary }); } catch (cause) { error = String(cause); }
  }
</script>

<InputFrame {active} name="assistant"><section class="assistant-pane" aria-label="assistant">
  <nav class="assistant-toolbar" aria-label="assistant toolbar">
    <Action label="return to nav" keys="esc" onSelect={onClose} disabled={busy} />
    {#if config.connections.length}<ChoiceMenu label="agent" trigger={connection?.name ?? 'agent'} value={connectionId} choices={agents} onchange={(id) => { connectionId = id; void persistConfig({ default: id }); }} disabled={busy} />{/if}
    <Action label={`scope: ${scope ? workspace.label(scope) : 'home'}`} onSelect={onPickScope} disabled={busy} />
    <ChoiceMenu label="load" trigger="load" value="" choices={history} onchange={(id) => { void load(id); }} disabled={busy} />
    <Action label={config.diary ? 'diary: on' : 'diary: off'} onSelect={() => { void toggleDiary(); }} disabled={busy} />
    <Action label={config.learn === false ? 'learn: off' : 'learn: on'} onSelect={() => { void persistConfig({ learn: config.learn === false }); }} disabled={busy} />
  </nav>
  {#if config.connections.length}
    <p class="muted assistant-context">scope: {scope ? workspace.label(scope) : 'home'} · diary: {config.diary ? biography ? workspace.label(biography) : 'choose a biography folder' : 'off'} · learn: {config.learn === false ? 'off' : 'on'}</p>
    <section class="assistant-messages" aria-live="polite">
      {#if !messages.length}<p class="muted">start a conversation with {connection?.name}. chats are ordinary files in app.assistant/chats.</p>{/if}
      {#each messages as message, index (index)}<article class:assistant-answer={message.role === 'assistant'}><h2>{message.role}</h2><p>{message.content}</p></article>{/each}
      {#if sources.length}<section class="assistant-sources" aria-label="sources used"><h2>sources used</h2>{#each sources as source, index (source.node.id)}<Action label={`source ${index + 1}: ${workspace.label(source.node)}, line ${source.line}`} onSelect={() => onOpen(source.node)} disabled={busy} />{/each}</section>{/if}
    </section>
    <div class="assistant-composer">
      <TextBox bind:this={input} bind:value={prompt} label="message" placeholder="message the assistant" rows={5} disabled={busy}
        onkeydown={(event) => { if (event.key === 'Enter' && event.shiftKey) sendOnExit = true; }} onexit={() => { if (sendOnExit) { sendOnExit = false; void send(); } }} />
      <Action label="send message" onSelect={() => { void input?.exit().then(send); }} disabled={busy || !prompt.trim()} />
    </div>
  {:else}<p class="muted">connect an Ollama, Anthropic, or OpenAI-compatible model before opening a conversation.</p><Action label="open model connections" onSelect={onSettings} />{/if}
  {#if status}<p class="muted" role="status">{status}</p>{/if}{#if error}<p class="notice" role="alert">{error}</p>{/if}
</section></InputFrame>

<style>
  .assistant-pane { min-height: 100%; display: flex; flex-direction: column; gap: .6rem; }
  .assistant-toolbar { position: sticky; top: 0; z-index: 2; display: flex; flex-wrap: wrap; gap: .35rem; padding-block: .35rem; background: var(--background); border-bottom: 1px solid var(--tertiary); }
  .assistant-context { margin: 0; }.assistant-messages { display: grid; gap: .75rem; flex: 1; padding-bottom: 1rem; }
  article { border-inline-start: 2px solid var(--tertiary); padding-inline: .7rem; white-space: pre-wrap; } article.assistant-answer { border-color: var(--primary); }
  article h2, .assistant-sources h2 { font-size: .65em; margin: 0 0 .25rem; } article p { font-size: .72em; line-height: 1.55; margin: 0; }
  .assistant-composer { position: sticky; bottom: 0; z-index: 2; display: grid; gap: .35rem; padding-block: .5rem; background: var(--background); border-top: 1px solid var(--tertiary); }
</style>
