<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { InputFrame, TextBox, type TextBoxController } from '@legitminh/keyflow';
  import Action from './Action.svelte';
  import ChoiceMenu from './ChoiceMenu.svelte';
  import { loadAssistantChat, loadAssistantConfig, listAssistantChats, saveAssistantChat, saveAssistantConfig, type AssistantConfig } from '../assistant-config';
  import { chatModel, type ChatMessage } from '../model-gateway';
  import { retrieveKnowledge, type KnowledgeResult } from '../knowledge-retrieval';
  import { writeDiaryEntry, writeLearnedEntry } from '../assistant-memory';
  import { wikiCatalog } from '../wiki';
  import { withoutNtw } from '../notework-files';
  import { ROOT, type StateNode, type Workspace } from '../workspace';

  let { workspace, active = true, scope = $bindable(null), biography = $bindable(null), onPickScope, onPickBiography, onOpen, onSettings, onClose }: {
    workspace: Workspace; active?: boolean; scope?: StateNode | null; biography?: StateNode | null;
    onPickScope: () => void; onPickBiography: () => void; onOpen: (node: StateNode) => void; onSettings: () => void; onClose: () => void;
  } = $props();
  let input = $state<TextBoxController>(), config = $state<AssistantConfig>({ connections: [], learn: true }), connectionId = $state('');
  let messages = $state.raw<ChatMessage[]>([]), sources = $state.raw<KnowledgeResult[]>([]), chats = $state.raw<StateNode[]>([]);
  let files = $state.raw<StateNode[]>([]);
  let prompt = $state(''), busy = $state(false), error = $state(''), status = $state(''), sendOnExit = false;
  let chatFile = $state(''), created = $state(new Date().toISOString());
  let diaryAbort: AbortController | undefined;
  let requestAbort: AbortController | undefined;
  let highDetail = $state.raw(new Set<number>());
  let ready = $state(false);
  const connection = $derived(config.connections.find(({ id }) => id === connectionId));
  const agents = $derived(config.connections.map(({ id, name, model }) => ({ id, label: `${name} · ${model}` })));
  const history = $derived([{ id: 'new', label: 'new conversation' }, ...chats.map((node) => ({ id: node.id, label: node.name }))]);
  const referenceIndex = $derived.by(() => {
    const candidates = new Map<string, StateNode | null>();
    for (const node of files) for (const token of new Set([node.uri, workspace.label(node), node.name, withoutNtw(workspace.label(node)), withoutNtw(node.name)])) {
      if (!token) continue;
      const existing = candidates.get(token); candidates.set(token, existing && existing.id !== node.id ? null : node);
    }
    return [...candidates].filter((entry): entry is [string, StateNode] => !!entry[1]).sort((a, b) => b[0].length - a[0].length);
  });

  onMount(() => { void initialize(); });
  async function initialize() {
    try {
      config = (await loadAssistantConfig(workspace)).config; config.learn ??= true;
      connectionId = config.default ?? config.connections[0]?.id ?? '';
      if (config.scope) scope = await workspace.node(config.scope).catch(() => null);
      if (config.biography) biography = await workspace.node(config.biography).catch(() => null);
      chats = await listAssistantChats(workspace); files = await wikiCatalog(workspace, AbortSignal.timeout(60_000)); ready = true; await tick(); await input?.enter();
    } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
  }
  async function persistConfig(change: Partial<AssistantConfig>) { config = { ...config, ...change }; await saveAssistantConfig(workspace, config); }
  $effect(() => { if (ready && config.scope !== scope?.id) void persistConfig({ scope: scope?.id }).catch((cause) => error = String(cause)); });
  $effect(() => { if (ready && biography && config.biography !== biography.id) void persistConfig({ biography: biography.id, diary: true }).catch((cause) => error = String(cause)); });

  const transcript = () => `\\assistant_chat[connection=${connectionId}, created=${created}]\n` +
    messages.map((message) => `\n\\message[${message.role}]\n${message.content.trim()}\n`).join('') +
    messages.map((message, index) => message.details ? `\n\\details[message=${index}]\n${JSON.stringify(message.details)}\n` : '').join('');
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
  function diaryPlan(answer: string) {
    const match = /\{[^{}]*"log"\s*:\s*(?:true|false)[^{}]*\}/i.exec(answer);
    if (!match) return { log: false };
    try {
      const value = JSON.parse(match[0]) as { log?: unknown; summary?: unknown };
      return { log: value.log === true, summary: typeof value.summary === 'string' ? value.summary.trim() : '' };
    } catch { return { log: false }; }
  }
  function retrievalPlan(answer: string) {
    const match = /<notework-retrieve>([\s\S]*?)<\/notework-retrieve>/i.exec(answer);
    return match ? { query: match[1].trim() } : { answer };
  }
  async function recordDiary(selected: NonNullable<typeof connection>, folder: StateNode, userText: string, answer: string, at: Date) {
    if (!config.diary) return;
    diaryAbort?.abort(); const controller = new AbortController(); diaryAbort = controller;
    try {
      const local = `${at.toString()} · ${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
      const system = `you are a secondary diary process. current local date and time: ${local}. decide whether the person reports something they are doing, did, experienced, or a concrete ongoing personal/work fact. questions and requests for information—including questions about what happened today—are not diary events. do not log the assistant's actions or answers. if there is a real user activity, return only {"log":true,"summary":"a brief lowercase activity summary"}; otherwise return only {"log":false}.`;
      const result = diaryPlan(await chatModel(selected, [{ role: 'system', content: system }, { role: 'user', content: `person's message:\n${userText}\n\nassistant's answer (context only):\n${answer}` }], controller.signal));
      if (controller.signal.aborted || !config.diary || !result.log || !result.summary) return;
      const saved = await writeDiaryEntry(workspace, folder, result.summary, at, config.diaryDayPrefix);
      if (saved.dayPrefix && config.diaryDayPrefix !== saved.dayPrefix) await persistConfig({ diaryDayPrefix: saved.dayPrefix });
      files = await wikiCatalog(workspace, AbortSignal.timeout(60_000));
    } catch (cause) {
      if (!controller.signal.aborted) error = `diary: ${cause instanceof Error ? cause.message : String(cause)}`;
    } finally { if (diaryAbort === controller) diaryAbort = undefined; }
  }
  async function send() {
    const text = prompt.trim(), selected = connection; if (!text || !selected || busy) return;
    const askedAt = new Date();
    prompt = ''; error = ''; status = 'deciding whether workspace knowledge is needed…'; busy = true;
    const controller = new AbortController(); requestAbort = controller;
    messages = [...messages, { role: 'user', content: text }]; const changed: string[] = [];
    try {
      sources = [];
      const learning = config.learn === false ? '' : `\nwhen the person shares durable knowledge about their work, life, people, or a project—not when merely asking—end with <notework-learn>{"learn":true,"source":1}</notework-learn> using the best source. otherwise use {"learn":false}. never mention this marker.`;
      const local = `${askedAt.toString()} · ${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
      const assistantName = config.name?.trim() || 'assistant', identity = `your name is ${JSON.stringify(assistantName)}. you are the person's assistant inside Notework. you are not the person and must never claim to be them, use their name as your own, or speak as though their biography is yours. the current local date and time is ${local}; use it to interpret today, yesterday, and other relative dates.`;
      const routing = `${identity} answer directly when the conversation and current date/time are sufficient. do not search Notework for general knowledge, greetings, writing help, calculations, or current date/time. only when the request depends on the person's files or the person shares durable knowledge that should update them, return exactly <notework-retrieve>a concise search query</notework-retrieve> and nothing else. never invent personal facts.`;
      status = selected.provider === 'ollama' ? 'asking the local model…' : `sending the question and ${sources.length} retrieved passage${sources.length === 1 ? '' : 's'} to ${selected.name}…`;
      const routed = retrievalPlan(await chatModel(selected, [{ role: 'system', content: routing }, ...messages.slice(-20)], controller.signal));
      controller.signal.throwIfAborted();
      let rawAnswer = routed.answer;
      const reasoning = routed.query ? [`searched the workspace for “${routed.query}”`] : ['answered from the conversation and current date/time without searching the workspace'];
      if (routed.query) {
        status = 'retrieving relevant knowledge…';
        const found = await retrieveKnowledge(workspace, scope?.id ?? ROOT, { query: routed.query, limit: 8, signal: controller.signal });
        sources = found.results;
        const context = sources.length ? sources.map(({ node, line, passage, metadata }, index) =>
          `[${index + 1}] ${workspace.label(node)}\nURI: ${node.uri}\nline: ${line}\nmetadata: ${JSON.stringify(metadata)}\n${passage}`).join('\n\n') : '(no relevant Notework passages found)';
        const system = `${identity} answer using retrieved passages when relevant. cite them as [1], [2], and so on. keep the answer concise.${learning}\n\nretrieved Notework knowledge:\n${context}`;
        status = selected.provider === 'ollama' ? 'asking the local model…' : `sending the question and ${sources.length} retrieved passage${sources.length === 1 ? '' : 's'} to ${selected.name}…`;
        rawAnswer = await chatModel(selected, [{ role: 'system', content: system }, ...messages.slice(-20)], controller.signal);
        controller.signal.throwIfAborted();
      }
      const plan = learningPlan(rawAnswer ?? '');
      if (config.learn !== false && plan.learn && plan.source && sources[plan.source - 1]) {
        const target = sources[plan.source - 1].node; status = `updating ${workspace.label(target)}…`;
        await writeLearnedEntry(workspace, target, text); changed.push(`updated ${workspace.label(target)}`);
      }
      if (changed.length) {
        files = await wikiCatalog(workspace, AbortSignal.timeout(60_000));
      }
      const details = { reasoning, sources: sources.map(({ node, line }) => ({ uri: node.uri, label: workspace.label(node), line })), artifacts: changed };
      const answerIndex = messages.length; messages = [...messages, { role: 'assistant', content: plan.answer, details }];
      highDetail = new Set(highDetail).add(answerIndex);
      status = 'saving the visible transcript…'; await saveTranscript(); status = `saved in app.assistant/chats/${chatFile}`;
      if (config.diary && biography) void recordDiary(selected, biography, text, plan.answer, askedAt);
    } catch (cause) { if (!(cause instanceof DOMException && cause.name === 'AbortError')) error = cause instanceof Error ? cause.message : String(cause); status = ''; }
    finally { if (requestAbort === controller) requestAbort = undefined; busy = false; }
  }
  async function load(id: string) {
    if (id === 'new') { messages = []; sources = []; highDetail = new Set(); chatFile = ''; created = new Date().toISOString(); status = 'new conversation.'; return; }
    const node = chats.find((item) => item.id === id); if (!node) return; busy = true; error = '';
    try { const loaded = await loadAssistantChat(workspace, node); messages = loaded.messages; sources = []; highDetail = new Set(messages.map((message, index) => message.role === 'assistant' ? index : -1).filter((index) => index >= 0)); chatFile = node.name; created = loaded.created ?? new Date().toISOString(); status = `loaded app.assistant/chats/${node.name}`; }
    catch (cause) { error = String(cause); } finally { busy = false; }
  }
  async function toggleDiary() {
    if (!config.diary && !biography) { onPickBiography(); return; }
    const enabled = !config.diary; if (!enabled) diaryAbort?.abort();
    try { await persistConfig({ diary: enabled }); } catch (cause) { error = String(cause); }
  }
  function referencedParts(content: string) {
    const parts: { text: string; node?: StateNode }[] = []; let offset = 0;
    while (offset < content.length) {
      let found: { index: number; token: string; node: StateNode } | undefined;
      for (const [token, node] of referenceIndex) {
        let index = content.indexOf(token, offset);
        while (index >= 0) {
          const before = content[index - 1], after = content[index + token.length];
          const startsWord = /[\p{L}\p{N}_]/u.test(token[0]), endsWord = /[\p{L}\p{N}_]/u.test(token.at(-1)!);
          if ((!startsWord || !before || !/[\p{L}\p{N}_]/u.test(before)) && (!endsWord || !after || !/[\p{L}\p{N}_]/u.test(after))) break;
          index = content.indexOf(token, index + token.length);
        }
        if (index >= 0 && (!found || index < found.index || (index === found.index && token.length > found.token.length))) found = { index, token, node };
      }
      if (!found) { parts.push({ text: content.slice(offset) }); break; }
      if (found.index > offset) parts.push({ text: content.slice(offset, found.index) });
      parts.push({ text: found.token, node: found.node }); offset = found.index + found.token.length;
    }
    return parts;
  }
</script>

<InputFrame {active} name="assistant"><section class="assistant-pane" aria-label="assistant">
  <nav class="assistant-toolbar" aria-label="assistant toolbar">
    <Action label="return to nav" keys="esc" onSelect={onClose} />
    {#if config.connections.length}<ChoiceMenu label="agent" trigger={connection?.name ?? 'agent'} value={connectionId} choices={agents} onchange={(id) => { connectionId = id; void persistConfig({ default: id }); }} disabled={busy} />{/if}
    <Action label={`scope: ${scope ? workspace.label(scope) : 'home'}`} onSelect={onPickScope} disabled={busy} />
    <ChoiceMenu label="load" trigger="load" value="" choices={history} onchange={(id) => { void load(id); }} disabled={busy} />
    <Action label={config.diary ? 'diary: on' : 'diary: off'} onSelect={() => { void toggleDiary(); }} />
    <Action label={config.learn === false ? 'learn: off' : 'learn: on'} onSelect={() => { void persistConfig({ learn: config.learn === false }); }} disabled={busy} />
  </nav>
  {#if config.connections.length}
    <p class="muted assistant-context">scope: {scope ? workspace.label(scope) : 'home'} · diary: {config.diary ? biography ? workspace.label(biography) : 'choose a biography folder' : 'off'} · learn: {config.learn === false ? 'off' : 'on'}</p>
    <section class="assistant-messages" aria-live="polite">
      {#if !messages.length}<p class="muted">start a conversation with {connection?.name}. chats are ordinary files in app.assistant/chats.</p>{/if}
      {#each messages as message, index (index)}<article class:assistant-answer={message.role === 'assistant'}><h2>{message.role}</h2><p>{#if message.role === 'assistant'}{#each referencedParts(message.content) as part}{#if part.node}<a class="assistant-file-reference" href={part.node.uri} onclick={(event) => { event.preventDefault(); onOpen(part.node!); }}>{part.text}</a>{:else}{part.text}{/if}{/each}{:else}{message.content}{/if}</p>{#if message.role === 'assistant' && message.details}<Action label={highDetail.has(index) ? 'low detail' : 'high detail'} onSelect={() => { const next = new Set(highDetail); if (next.has(index)) next.delete(index); else next.add(index); highDetail = next; }} />{#if highDetail.has(index)}<section class="answer-details" aria-label="answer details"><h3>reasoning</h3>{#each message.details.reasoning as item}<p>{item}</p>{/each}{#if message.details.sources.length}<h3>sources</h3>{#each message.details.sources as source}<Action label={`${source.label}, line ${source.line}`} onSelect={() => { const target = files.find(({ uri }) => uri === source.uri); if (target) onOpen(target); }} />{/each}{/if}{#if message.details.artifacts.length}<h3>artifacts</h3>{#each message.details.artifacts as item}<p>{item}</p>{/each}{/if}</section>{/if}{/if}</article>{/each}
      {#if busy}<div class="assistant-typing" role="status" aria-label="assistant is typing"><span></span><span></span><span></span></div>{/if}
      {#if status && !busy}<p class="muted" role="status">{status}</p>{/if}{#if error}<p class="notice" role="alert">{error}</p>{/if}
    </section>
    <div class="assistant-composer">
      <TextBox bind:this={input} bind:value={prompt} label="message" placeholder="message the assistant" rows={5}
        onkeydown={(event) => { if (event.key === 'Enter' && event.shiftKey && !busy) sendOnExit = true; }} onexit={() => { if (sendOnExit) { sendOnExit = false; void send(); } }} />
      {#if busy}<Action label="halt" iconOnly onSelect={() => requestAbort?.abort()}>■</Action>{:else}<Action label="send" iconOnly onSelect={() => { void input?.exit().then(send); }} disabled={!prompt.trim()}>↑</Action>{/if}
    </div>
  {:else}<p class="muted">connect an Ollama, Anthropic, or OpenAI-compatible model before opening a conversation.</p><Action label="open model connections" onSelect={onSettings} />{/if}
</section></InputFrame>

<style>
  .assistant-pane { height: 100%; min-height: 0; display: flex; flex-direction: column; gap: .6rem; overflow: hidden; }
  .assistant-toolbar { flex: none; z-index: 2; display: flex; flex-wrap: wrap; gap: .35rem; padding-block: .35rem; background: var(--background); border-bottom: 1px solid var(--tertiary); }
  .assistant-context { flex: none; margin: 0; }
  .assistant-messages { display: grid; align-content: start; gap: .75rem; flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior-y: contain; padding-bottom: 1rem; -webkit-overflow-scrolling: touch; }
  article { border-inline-start: 2px solid var(--tertiary); padding-inline: .7rem; white-space: pre-wrap; } article.assistant-answer { border-color: var(--primary); }
  article h2 { font-size: .65em; margin: 0 0 .25rem; } article p { font-size: .72em; line-height: 1.55; margin: 0; }
  .answer-details { margin-block-start: .5rem; padding-block-start: .4rem; border-block-start: 1px solid var(--tertiary); }
  .answer-details h3 { font-size: .55em; margin: .35rem 0 .15rem; }
  .assistant-file-reference { color: inherit; text-decoration: underline; text-underline-offset: .15em; }
  .assistant-typing { display: flex; gap: .22rem; align-items: center; min-height: 1rem; padding-inline: .7rem; }
  .assistant-typing span { width: .28rem; height: .28rem; border-radius: 50%; background: var(--tertiary); animation: assistant-dot 1.2s ease-in-out infinite; }
  .assistant-typing span:nth-child(2) { animation-delay: .15s; }.assistant-typing span:nth-child(3) { animation-delay: .3s; }
  @keyframes assistant-dot { 0%, 60%, 100% { transform: translateY(0); opacity: .45; } 30% { transform: translateY(-.25rem); opacity: 1; } }
  .assistant-composer { flex: none; z-index: 2; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: .35rem; padding-block: .5rem; background: var(--background); border-top: 1px solid var(--tertiary); }
  .assistant-composer :global(.action button) { width: var(--min-box); min-width: var(--min-box); height: var(--min-box); padding: 0; font-size: .8em; }
</style>
