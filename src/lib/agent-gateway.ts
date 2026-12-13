// The page side of the agent gateway. The native app's local MCP server hands each
// tool call to this window (`notework-agent-request`), which runs it through the same
// workspace code as the app: only the active root graph, with removed root items,
// `.git` metadata and non-text files left out. Each call is checked against its
// profile's action rules (allow / ask / never) and resource access (off / read /
// read+write, inherited from the nearest folder that sets it).
import { ROOT, nodeId, parentId, type StateNode, type Workspace } from './workspace';
import { AGENT_ACTIONS, accessLabel, accessOf, configureGateway, forgetAgentAccess, logAgentCall, readAgentSettings,
  saveAgentSettings, type Access, type AgentAction, type AgentProfile } from './agent-settings';
import { decodedChunks, encodedChunks, inspectText, inspectTextFile } from './text-resource';
import { writeResourceContent } from './resource-content';
import { createAsset } from './create-asset';
import { assetTypes } from './asset-types';
import { renameResource } from './rename-resource';
import { relocateResource } from './relocate-resource';
import { canDeleteResource, deleteResource } from './delete-resource';
import { saveWorkspace } from './persistence';
import { requireWrite } from './wiki';
import { withGitHubRepositories } from './github/repository';
import { isNativeApp } from './native-fs';
import type { LocalFile } from './filesystem';
import { metadataMatches, parseMetadataSearch, readDocumentMetadata, writeDocumentMetadata, type DocumentMetadata, type MetadataChanges } from './document-metadata';
import { retrieveKnowledge } from './knowledge-retrieval';

export interface AgentApproval { profile: string; action: string; summary: string }
export interface AgentHost {
  /** Resolves once the saved workspace has loaded. */
  ready?: Promise<void>;
  workspace(): Workspace;
  /** Ask the person; resolves false when they decline or do not answer in time. */
  ask(request: AgentApproval): Promise<boolean>;
  /** The resource open in an editor, which agents must not change underneath it. */
  editing(): string | undefined;
  /** Save the graph and update the screen after a change; `remap` follows renamed or moved resources, `removed` was deleted. */
  changed(remap?: (id: string) => string, removed?: StateNode): Promise<void>;
}
export interface AgentRequest { id?: number; profile: string; tool: string; arguments?: Record<string, unknown> }
export interface AgentResponse { text: string; isError: boolean }

/** A refusal the agent should read, as opposed to a failure while doing the work. */
class Refusal extends Error {
  constructor(message: string, readonly outcome: 'refused' | 'declined' = 'refused') { super(message); }
}

const READ_LIMIT = 100_000;
const MAX_READ_LIMIT = 200_000;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const SEARCH_FILE_BYTES = 2 * 1024 * 1024;
const SEARCH_TIME = 60_000;

const string = (args: Record<string, unknown>, key: string, required = true) => {
  const value = args[key];
  if (value === undefined || value === null) {
    if (required) throw new Refusal(`${key} is required.`);
    return undefined;
  }
  if (typeof value !== 'string') throw new Refusal(`${key} must be a string.`);
  return value;
};
const integer = (args: Record<string, unknown>, key: string, fallback: number, max = Number.MAX_SAFE_INTEGER) => {
  const value = args[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw new Refusal(`${key} must be a whole number.`);
  return Math.min(value, max);
};
const strings = (args: Record<string, unknown>, key: string) => {
  const value = args[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) throw new Refusal(`${key} must be a list of strings.`);
  return value.map((item) => item.trim()).filter(Boolean);
};
const isWithin = (id: string, ancestor: string) => {
  if (id === ROOT || ancestor === ROOT) return id === ancestor;
  const parts = JSON.parse(id) as string[], prefix = JSON.parse(ancestor) as string[];
  return prefix.every((part, index) => parts[index] === part);
};
const actionLabel = (action: AgentAction) => AGENT_ACTIONS.find((item) => item.id === action)!.label;

class Call {
  private asked = false;
  constructor(private host: AgentHost, readonly profile: AgentProfile, readonly tool: string, readonly args: Record<string, unknown>) {}
  get workspace() { return this.host.workspace(); }

  /** Refuse an action the profile may never take; asking waits until the call is validated. */
  action(action: AgentAction) {
    if (this.profile.actions[action] === 'never') throw new Refusal(`this profile may not ${actionLabel(action)}. the person can allow it in Notework's agent settings.`);
  }
  /**
   * Ask the person when the profile says so. They can take minutes, so `changing`, the resource about
   * to change and the text the change is based on, is checked again before anything is written.
   */
  async approve(action: AgentAction, summary: string, changing?: { id: string; node?: StateNode; text?: string }) {
    if (this.profile.actions[action] !== 'ask' || this.asked) return;
    this.asked = true;
    if (!await this.host.ask({ profile: this.profile.name, action: actionLabel(action), summary })) {
      throw new Refusal('the person declined this action in Notework.', 'declined');
    }
    if (!changing) return;
    this.notEditing(changing.id);
    if (changing.node && changing.text !== undefined && (await this.text(changing.node)).text !== changing.text) {
      throw new Refusal(`${changing.node.name} changed while the person was deciding. read it again and retry.`);
    }
  }

  /** A resource id from an agent-facing URI; omitted or `home` is the virtual root. */
  resolve(uri: string | undefined): string {
    if (uri === undefined || uri === '' || uri === 'home') return ROOT;
    const sources = [...this.workspace.data.sources].sort((a, b) => (b.uri?.length ?? 0) - (a.uri?.length ?? 0));
    for (const source of sources) {
      if (!source.uri) continue;
      if (uri === source.uri) return this.visible(nodeId(source.id));
      if (uri.startsWith(source.uri + '/')) {
        let path: string[];
        try { path = uri.slice(source.uri.length + 1).split('/').map(decodeURIComponent); }
        catch { break; }
        if (path.some((part) => !part || part === '.' || part === '..')) break;
        return this.visible(nodeId(source.id, path));
      }
    }
    throw new Refusal(`no resource has the URI “${uri}”. use list or search to find one.`);
  }

  /** Removed root items and their descendants stay out of reach even while a broader source holds them. */
  private visible(id: string) {
    const parts = JSON.parse(id) as string[];
    const excluded = (this.workspace.data.hidden[ROOT] ?? []).some((removed) => {
      const prefix = JSON.parse(removed) as string[];
      return prefix.every((part, index) => parts[index] === part);
    });
    if (excluded || parts.includes('.git') || this.workspace.isTemporary(id)) throw new Refusal('this resource is not available to agents.');
    return id;
  }

  access(id: string): Access { return accessOf(this.profile, id).level; }
  need(id: string, level: 'read' | 'write', what = 'this resource') {
    const access = this.access(id);
    if (access === 'off' || (level === 'write' && access !== 'write')) {
      throw new Refusal(`this profile has no ${level === 'write' ? 'write' : 'read'} access to ${what}. the person can grant it in Notework's agent settings.`);
    }
  }
  notEditing(id: string) {
    const open = this.host.editing();
    if (open && isWithin(open, id)) throw new Refusal('the person has this open in Notework right now. try again after they close it.');
  }

  async node(id: string) {
    try { return await this.workspace.node(id); }
    catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') throw new Refusal('this resource no longer exists.');
      throw error;
    }
  }
  async folder(id: string) {
    if (id === ROOT) return null;
    const node = await this.node(id);
    if (node.kind !== 'directory') throw new Refusal(`${node.name} is a file, not a folder.`);
    return node;
  }

  describe(node: StateNode, relation?: 'child' | 'link') {
    return {
      uri: node.uri, name: node.name, kind: node.kind === 'directory' ? 'folder' : 'file',
      path: this.workspace.label(node), access: accessLabel(this.access(node.id)), ...(relation ? { relation } : {})
    };
  }

  async text(node: StateNode) {
    if (node.kind !== 'file') throw new Refusal(`${node.name} is a folder. use list to see what is inside.`);
    const handle = await this.workspace.handle(node.id) as LocalFile;
    const file = await handle.getFile();
    if (file.size > MAX_FILE_BYTES) throw new Refusal(`${node.name} is too large for agents to read.`);
    const format = await inspectTextFile(file, this.workspace.format(node.id));
    if (!format) throw new Refusal(`${node.name} is not a text file.`);
    let text = '';
    for await (const chunk of decodedChunks(file, format)) text += chunk;
    // Agents always see \n line endings; writes restore the file's own.
    return { handle, format, text: text.replace(/\r\n?/g, '\n') };
  }

  async write(node: StateNode, text: string) {
    const handle = await this.workspace.handle(node.id) as LocalFile;
    const format = this.workspace.format(node.id) ?? await inspectText(handle);
    if (!format) throw new Refusal(`${node.name} is not a text file.`);
    const content = () => encodedChunks([text.replace(/\r\n?/g, '\n')], format);
    const repository = this.workspace.github(node.sourceId);
    if (repository) {
      const path = node.path.join('/');
      await withGitHubRepositories([repository], async () => {
        if (repository.draft(path)) throw new Refusal(`${node.name} has unpublished edits in Notework. the person needs to finish them first.`);
        repository.assertNoQueuedSync(path);
        const checkpoint = repository.checkpoint();
        try {
          repository.stage(path, new Blob([...content()]));
          await repository.commit(checkpoint, `edit: ${node.name}`);
        } catch (error) { repository.restore(checkpoint); throw error; }
      });
      return;
    }
    if (node.storage === 'local') await requireWrite(handle);
    await writeResourceContent(handle, node.storage, content());
  }

  /** A file, or the visible main text file that carries a document folder's metadata. */
  async metadataNode(id: string) {
    if (id === ROOT) throw new Refusal('home has no document metadata. choose a file or document folder.');
    const node = await this.node(id);
    if (node.kind === 'file') return node;
    for (const extension of ['.visual', '.main']) {
      try {
        const main = await this.node(nodeId(node.sourceId, [...node.path, node.name + extension]));
        if (main.kind === 'file') return main;
      } catch { /* An ordinary folder has no metadata file. */ }
    }
    throw new Refusal(`${node.name} is an ordinary folder. add a .main document before assigning metadata to it.`);
  }
}

type Tool = (call: Call) => Promise<unknown>;

const tools: Record<string, { mutates: boolean; target: (args: Record<string, unknown>) => string; run: Tool }> = {
  list: { mutates: false, target: (args) => String(args.uri ?? 'home'), async run(call) {
    call.action('read');
    const id = call.resolve(string(call.args, 'uri', false));
    if (id !== ROOT) call.need(id, 'read');
    const node = id === ROOT ? null : await call.node(id);
    await call.approve('read', `list ${node ? call.workspace.label(node) : 'home'}`);
    if (node?.kind === 'file') return { resource: call.describe(node), items: [] };
    const reachable = await call.workspace.reachable(id);
    const items = reachable.nodes.filter((item) => call.access(item.id) !== 'off').map((item) => call.describe(item,
      id === ROOT ? undefined : item.sourceId === node!.sourceId && parentId(item) === id ? 'child' : 'link'));
    const hidden = reachable.nodes.length - items.length;
    return {
      resource: node ? call.describe(node) : { uri: 'home', name: 'home', kind: 'folder', path: 'home', access: accessLabel(call.access(ROOT)) },
      items,
      ...(hidden ? { note: `${hidden} more item${hidden === 1 ? ' is' : 's are'} not shared with this profile.` } : {})
    };
  } },

  read: { mutates: false, target: (args) => String(args.uri), async run(call) {
    call.action('read');
    const id = call.resolve(string(call.args, 'uri'));
    call.need(id, 'read');
    if (id === ROOT) throw new Refusal('home is a folder. use list to see what is inside.');
    const node = await call.node(id);
    await call.approve('read', `read ${call.workspace.label(node)}`);
    const { text } = await call.text(node);
    const offset = integer(call.args, 'offset', 0);
    const limit = Math.max(1, integer(call.args, 'limit', READ_LIMIT, MAX_READ_LIMIT));
    const part = text.slice(offset, offset + limit);
    const end = offset + part.length;
    return { uri: node.uri, name: node.name, path: call.workspace.label(node), metadata: readDocumentMetadata(text), total_characters: text.length, offset,
      ...(end < text.length ? { truncated: true, next_offset: end } : {}), text: part };
  } },

  search: { mutates: false, target: (args) => `${String(args.query)} in ${String(args.uri ?? 'home')}`, async run(call) {
    call.action('search');
    const query = string(call.args, 'query')!.trim();
    if (!query) throw new Refusal('query must not be empty.');
    const mode = string(call.args, 'in', false) ?? 'names';
    if (mode !== 'names' && mode !== 'contents') throw new Refusal('in must be names or contents.');
    const from = call.resolve(string(call.args, 'uri', false));
    if (from !== ROOT) call.need(from, 'read');
    const limit = Math.max(1, integer(call.args, 'limit', 50, 200));
    await call.approve('search', `search ${mode} for “${query}”`);
    const signal = AbortSignal.timeout(SEARCH_TIME);
    const workspace = call.workspace;
    if (mode === 'names') {
      let found: StateNode[] = [];
      const collect = (results: StateNode[]) => { found = results; };
      if (from === ROOT) await workspace.searchAll(ROOT, query, signal, collect, 5000);
      else await workspace.searchReachable(from, query, signal, collect, 5000, true);
      const readable = found.filter((node) => node.id !== from && call.access(node.id) !== 'off');
      return { query, in: 'names', results: readable.slice(0, limit).map((node) => call.describe(node)), ...(readable.length > limit ? { limited: true } : {}) };
    }
    const fold = (text: string) => text.normalize('NFC').toLocaleLowerCase();
    const structured = parseMetadataSearch(query);
    const needle = fold(structured.text);
    const { files } = await workspace.contentScope(from, signal);
    const results: { uri: string; name: string; path: string; metadata: DocumentMetadata; matches: { line: number; text: string }[] }[] = [];
    let limited = false;
    for (const { node, handle } of files) {
      signal.throwIfAborted();
      if (call.access(node.id) === 'off') continue;
      if (results.length >= limit) { limited = true; break; }
      try {
        const file = await handle.getFile();
        if (file.size > SEARCH_FILE_BYTES) continue;
        const format = await inspectTextFile(file, workspace.format(node.id));
        if (!format) continue;
        let text = '';
        for await (const chunk of decodedChunks(file, format)) text += chunk;
        const metadata = readDocumentMetadata(text);
        if (!metadataMatches(metadata, structured.tags, structured.excludeTags) || (needle && !fold(text).includes(needle))) continue;
        const matches = text.replace(/\r\n?/g, '\n').split('\n').flatMap((line, index) =>
          (!needle && /^\s*\\(?:tag|alias|summary|index)(?:\[|\s)/i.test(line)) || (needle && fold(line).includes(needle))
            ? [{ line: index + 1, text: line.length > 240 ? line.slice(0, 240) + '…' : line }] : []).slice(0, 5);
        results.push({ uri: node.uri, name: node.name, path: workspace.label(node), metadata, matches });
      } catch { /* An unreadable file is left out of the results. */ }
    }
    return { query, in: 'contents', results, ...(limited ? { limited: true } : {}) };
  } },

  retrieve: { mutates: false, target: (args) => `${String(args.query ?? '')} in ${String(args.uri ?? 'home')}`, async run(call) {
    call.action('search');
    const query = string(call.args, 'query', false)?.trim() ?? '';
    const tags = strings(call.args, 'tags'), excludeTags = strings(call.args, 'exclude_tags');
    if (!query && !tags.length && !excludeTags.length) throw new Refusal('query or at least one tag is required.');
    const from = call.resolve(string(call.args, 'uri', false));
    if (from !== ROOT) call.need(from, 'read');
    const limit = Math.max(1, integer(call.args, 'limit', 12, 50));
    await call.approve('search', `retrieve knowledge for “${query || tags.join(', ')}”`);
    const workspace = call.workspace;
    const ranked = await retrieveKnowledge(workspace, from, { query, tags, excludeTags, limit, signal: AbortSignal.timeout(SEARCH_TIME),
      accept: (node) => call.access(node.id) !== 'off' });
    return { query, tags, results: ranked.results.map(({ score, node, metadata, line, passage }) => ({
      uri: node.uri, name: node.name, path: workspace.label(node), score, metadata, line, passage
    })), ...(ranked.limited ? { limited: true } : {}) };
  } },

  metadata: { mutates: true, target: (args) => String(args.uri), async run(call) {
    call.action('edit');
    const requested = call.resolve(string(call.args, 'uri'));
    call.need(requested, 'write');
    const node = await call.metadataNode(requested);
    call.need(node.id, 'write');
    call.notEditing(requested);
    const changes: MetadataChanges = {
      addTags: strings(call.args, 'add_tags'), removeTags: strings(call.args, 'remove_tags'),
      addAliases: strings(call.args, 'add_aliases'), removeAliases: strings(call.args, 'remove_aliases')
    };
    if (Object.hasOwn(call.args, 'summary')) {
      if (call.args.summary !== null && typeof call.args.summary !== 'string') throw new Refusal('summary must be a string or null.');
      changes.summary = call.args.summary as string | null;
    }
    if (Object.hasOwn(call.args, 'index')) {
      if (call.args.index !== null && call.args.index !== 'include' && call.args.index !== 'exclude') throw new Refusal('index must be include, exclude, or null.');
      changes.index = call.args.index as 'include' | 'exclude' | null;
    }
    const { text, format } = await call.text(node);
    const result = writeDocumentMetadata(text, changes);
    if (result.text !== text) {
      await call.approve('edit', `update metadata in ${call.workspace.label(node)}`, { id: requested, node, text });
      await call.write(node, result.text);
    }
    return { resource: call.describe(node), metadata: result.metadata, changed: result.text !== text, format: { encoding: format.encoding, line_endings: format.eol } };
  } },

  create: { mutates: true, target: (args) => `${String(args.parent ?? 'home')}/${String(args.name)}`, async run(call) {
    call.action('create');
    const parentId = call.resolve(string(call.args, 'parent', false));
    call.need(parentId, 'write', parentId === ROOT ? 'home' : 'this folder');
    const parent = await call.folder(parentId);
    const name = string(call.args, 'name')!;
    const kind = string(call.args, 'kind', false) ?? 'file';
    if (kind !== 'file' && kind !== 'folder') throw new Refusal('kind must be file or folder.');
    const content = string(call.args, 'content', false);
    if (content !== undefined && kind === 'folder') throw new Refusal('a folder has no content.');
    await call.approve('create', `create ${kind} “${name}” in ${parent ? call.workspace.label(parent) : 'home'}`);
    const type = assetTypes.find((item) => item.id === (kind === 'folder' ? 'folder' : 'text'))!;
    const node = await createAsset(call.workspace, parent, name, type);
    if (!parent) {
      // What a profile creates at home stays usable by it; home items otherwise start off.
      const settings = readAgentSettings();
      const profile = settings.profiles.find((item) => item.id === call.profile.id);
      if (profile) { profile.access[node.id] = 'write'; call.profile.access[node.id] = 'write'; await saveAgentSettings(settings); }
    }
    if (content) await call.write(node, content);
    return { created: call.describe(node) };
  } },

  write: { mutates: true, target: (args) => String(args.uri), async run(call) {
    call.action('edit');
    const id = call.resolve(string(call.args, 'uri'));
    call.need(id, 'write');
    const content = string(call.args, 'content')!;
    const node = await call.node(id);
    if (node.kind !== 'file') throw new Refusal(`${node.name} is a folder.`);
    call.notEditing(id);
    const { text } = await call.text(node);
    await call.approve('edit', `replace all of ${call.workspace.label(node)} (${content.length} characters)`, { id, node, text });
    await call.write(node, content);
    return { written: call.describe(node), characters: content.length };
  } },

  edit: { mutates: true, target: (args) => String(args.uri), async run(call) {
    call.action('edit');
    const id = call.resolve(string(call.args, 'uri'));
    call.need(id, 'write');
    const oldText = string(call.args, 'old_text')!.replace(/\r\n?/g, '\n');
    const newText = string(call.args, 'new_text')!;
    if (!oldText) throw new Refusal('old_text must not be empty.');
    const all = call.args.replace_all === true;
    const node = await call.node(id);
    call.notEditing(id);
    const { text } = await call.text(node);
    const count = text.split(oldText).length - 1;
    if (!count) throw new Refusal('old_text was not found. read the file again and copy the exact text.');
    if (count > 1 && !all) throw new Refusal(`old_text occurs ${count} times. include more surrounding text, or set replace_all.`);
    await call.approve('edit', `edit ${call.workspace.label(node)} (${count} replacement${count === 1 ? '' : 's'})`, { id, node, text });
    await call.write(node, all ? text.split(oldText).join(newText) : text.replace(oldText, () => newText));
    return { edited: call.describe(node), replacements: all ? count : 1 };
  } },

  rename: { mutates: true, target: (args) => String(args.uri), async run(call) {
    call.action('rename');
    const id = call.resolve(string(call.args, 'uri'));
    if (id === ROOT) throw new Refusal('home cannot be renamed.');
    call.need(id, 'write');
    const name = string(call.args, 'name')!;
    const node = await call.node(id);
    call.notEditing(id);
    await call.approve('rename', `rename ${call.workspace.label(node)} to “${name}”`, { id });
    const result = await renameResource(call.workspace, node, name);
    return { renamed: call.describe(result.node), ...(result.warning ? { warning: result.warning } : {}), remap: result.remap };
  } },

  move: { mutates: true, target: (args) => `${String(args.uri)} → ${String(args.destination ?? 'home')}`, async run(call) {
    call.action('move');
    const id = call.resolve(string(call.args, 'uri'));
    if (id === ROOT) throw new Refusal('home cannot be moved.');
    call.need(id, 'write');
    const destinationId = call.resolve(string(call.args, 'destination', false));
    call.need(destinationId, 'write', destinationId === ROOT ? 'home' : 'the destination folder');
    const node = await call.node(id);
    const destination = await call.folder(destinationId);
    call.notEditing(id);
    await call.approve('move', `move ${call.workspace.label(node)} into ${destination ? call.workspace.label(destination) : 'home'}`, { id });
    const result = await relocateResource(call.workspace, node, destination);
    return { moved: call.describe(result.node), ...(result.warning ? { warning: result.warning } : {}), remap: result.remap };
  } },

  link: { mutates: true, target: (args) => `${String(args.from ?? 'home')} → ${String(args.to)}`, async run(call) {
    call.action('link');
    const from = call.resolve(string(call.args, 'from', false));
    call.need(from, 'write', from === ROOT ? 'home' : 'the folder the link starts from');
    const to = call.resolve(string(call.args, 'to'));
    if (to === ROOT) throw new Refusal('home cannot be linked to.');
    if (to === from) throw new Refusal('a resource cannot link to itself.');
    call.need(to, 'read', 'the link target');
    const origin = await call.folder(from);
    const target = await call.node(to);
    await call.approve('link', `link ${origin ? call.workspace.label(origin) : 'home'} → ${call.workspace.label(target)}`);
    call.workspace.link(from, to);
    await saveWorkspace(call.workspace.data);
    return { linked: { from: origin ? call.describe(origin) : 'home', to: call.describe(target) } };
  } },

  unlink: { mutates: true, target: (args) => `${String(args.from)} → ${String(args.to)}`, async run(call) {
    call.action('link');
    const from = call.resolve(string(call.args, 'from'));
    if (from === ROOT) throw new Refusal('agents cannot remove items from home. the person can do that in Notework.');
    call.need(from, 'write', 'the folder the link starts from');
    const to = call.resolve(string(call.args, 'to'));
    if (!(call.workspace.data.links[from] ?? []).includes(to)) throw new Refusal('there is no directed link between these resources.');
    const origin = await call.node(from);
    await call.approve('link', `remove the link ${call.workspace.label(origin)} → ${string(call.args, 'to')}`);
    call.workspace.unlink(from, to);
    await saveWorkspace(call.workspace.data);
    return { unlinked: { from: call.describe(origin), to: string(call.args, 'to') } };
  } },

  delete: { mutates: true, target: (args) => String(args.uri), async run(call) {
    call.action('delete');
    const id = call.resolve(string(call.args, 'uri'));
    if (id === ROOT) throw new Refusal('home cannot be deleted.');
    call.need(id, 'write');
    const node = await call.node(id);
    if (!canDeleteResource(call.workspace, node)) throw new Refusal(`${node.name} cannot be deleted from Notework. the person can reconnect it through its containing folder first.`);
    call.notEditing(id);
    await call.approve('delete', `permanently delete ${call.workspace.label(node)}${node.kind === 'directory' ? ' and everything inside it' : ''}`, { id });
    await deleteResource(call.workspace, node);
    call.workspace.forget(node.id);
    forgetAgentAccess(node.id);
    return { deleted: { uri: node.uri, name: node.name, path: call.workspace.label(node) }, removed: node };
  } }
};

let queue = Promise.resolve();

/** Run one tool call for a profile. Changes run one at a time; reads run alongside them. */
export async function runAgentTool(host: AgentHost, request: AgentRequest): Promise<AgentResponse> {
  await host.ready;
  const profile = readAgentSettings().profiles.find((item) => item.id === request.profile);
  const tool = Object.hasOwn(tools, request.tool) ? tools[request.tool] : undefined;
  const args = request.arguments && typeof request.arguments === 'object' ? request.arguments : {};
  let target = '';
  try { target = tool?.target(args) ?? ''; } catch { /* Logged without a target. */ }
  const log = (outcome: 'done' | 'declined' | 'refused' | 'failed', detail?: string) =>
    logAgentCall({ at: Date.now(), profile: request.profile, tool: request.tool, target, outcome, detail });
  if (!profile || profile.paused) { log('refused', 'paused or deleted profile'); return { text: 'this agent profile is paused or no longer exists.', isError: true }; }
  if (!tool) { log('refused'); return { text: `unknown tool: ${request.tool}`, isError: true }; }
  const run = async () => {
    const call = new Call(host, profile, request.tool, args);
    const result = await tool.run(call) as Record<string, unknown>;
    const remap = result.remap as ((id: string) => string) | undefined;
    const removed = result.removed as StateNode | undefined;
    delete result.remap; delete result.removed;
    if (tool.mutates) {
      await host.changed(remap, removed);
      document.dispatchEvent(new CustomEvent('notework-agent-changed'));
    }
    return result;
  };
  try {
    let result: Record<string, unknown>;
    if (tool.mutates) {
      const next = queue.then(run, run);
      queue = next.then(() => {}, () => {});
      result = await next;
    } else result = await run();
    log('done');
    return { text: JSON.stringify(result, null, 2), isError: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(error instanceof Refusal ? error.outcome : 'failed', message);
    return { text: message, isError: true };
  }
}

/** Answer the native gateway's requests in this window. Returns a cleanup function. */
export function startAgentGateway(host: AgentHost) {
  if (!isNativeApp()) return () => {};
  const internals = window.__TAURI_INTERNALS__!;
  const listener = (event: Event) => {
    const request = (event as CustomEvent<AgentRequest>).detail;
    void runAgentTool(host, request).then((response) =>
      internals.invoke('agent_gateway_reply', { id: request.id, response })).catch(() => {});
  };
  document.addEventListener('notework-agent-request', listener);
  void internals.invoke('agent_gateway_ready').catch(() => {});
  void configureGateway().catch(() => {});
  return () => document.removeEventListener('notework-agent-request', listener);
}
