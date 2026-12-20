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
import { requireWrite, prepareWikiSave, resolveFileReference, wikiCatalog, wikiTokens, wikiPattern } from './wiki';
import { prepareSvgPages } from './drawing-files';
import { svgPageNames, svgPagePattern } from './drawing';
import { pageReferencePattern } from './page-pattern';
import { lineVisuals, visualNames } from './visual-embeds';
import { COMMANDS_FILE, commandReferenceLines } from './command-reference';
import { onlineUrl } from './online-resources';
import { withGitHubRepositories } from './github/repository';
import { isNativeApp } from './native-fs';
import type { LocalFile } from './filesystem';
import { metadataMatches, parseMetadataSearch, readDocumentMetadata, writeDocumentMetadata, type DocumentMetadata, type MetadataChanges } from './document-metadata';
import { retrieveKnowledge } from './knowledge-retrieval';
import { imageFormat } from './images';
import { mediaKind, mediaType } from './media';
import { findMainFile } from './notework-files';
import { diary, forgetDiaryFolder } from './diary-config.svelte';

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
/** `content` carries MCP image blocks the agent can see, alongside the text. */
export interface AgentResponse { text: string; isError: boolean; content?: { type: 'image'; data: string; mimeType: string }[] }

/** A refusal the agent should read, as opposed to a failure while doing the work. */
class Refusal extends Error {
  constructor(message: string, readonly outcome: 'refused' | 'declined' = 'refused') { super(message); }
}

const READ_LIMIT = 100_000;
const MAX_READ_LIMIT = 200_000;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const SEARCH_FILE_BYTES = 2 * 1024 * 1024;
const SEARCH_TIME = 60_000;
/** Largest media file an agent may add, replace, or read as base64. */
const MAX_BINARY_BYTES = 25 * 1024 * 1024;
/** Largest image returned as an image the agent can see. */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const visibleImageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** A file shown by its bytes rather than its text: an editable image or other media. */
const isBinaryFile = (node: StateNode) => !!node.media || !!imageFormat(node.name);
function bytesFrom(base64: string) {
  const clean = base64.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) throw new Refusal('content_base64 must be standard base64.');
  if (clean.length * 3 / 4 > MAX_BINARY_BYTES + 3) throw new Refusal(`media files may be at most ${MAX_BINARY_BYTES / 1024 / 1024} MB.`);
  const binary = atob(clean);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
async function base64From(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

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
async function readText(workspace: Workspace, node: StateNode) {
  if (node.kind !== 'file') throw new Refusal(`${node.name} is a folder. use list to see what is inside.`);
  const handle = await workspace.handle(node.id) as LocalFile;
  const file = await handle.getFile();
  if (file.size > MAX_FILE_BYTES) throw new Refusal(`${node.name} is too large for agents to read.`);
  const format = await inspectTextFile(file, workspace.format(node.id));
  if (!format) throw new Refusal(`${node.name} is not a text file.`);
  let text = '';
  for await (const chunk of decodedChunks(file, format)) text += chunk;
  // Agents always see \n line endings; writes restore the file's own.
  return { handle, format, text: text.replace(/\r\n?/g, '\n') };
}
const actionLabel = (action: AgentAction) => AGENT_ACTIONS.find((item) => item.id === action)!.label;

class Call {
  private asked = false;
  /** Links and embeds in text this call wrote that match no resource. */
  unresolved = new Set<string>();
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
    const media = node.media ?? (node.kind === 'file' && imageFormat(node.name) ? 'image' : undefined);
    return {
      uri: node.uri, name: node.name, kind: node.kind === 'directory' ? 'folder' : 'file', ...(media ? { media } : {}),
      path: this.workspace.label(node), access: accessLabel(this.access(node.id)), ...(relation ? { relation } : {})
    };
  }

  text(node: StateNode) { return readText(this.workspace, node); }

  async write(node: StateNode, text: string | Uint8Array<ArrayBuffer>) {
    const handle = await this.workspace.handle(node.id) as LocalFile;
    let content: () => Iterable<Uint8Array<ArrayBuffer> | string>;
    if (typeof text === 'string') {
      const format = this.workspace.format(node.id) ?? await inspectText(handle);
      if (!format) throw new Refusal(`${node.name} is not a text file.`);
      content = () => encodedChunks([text.replace(/\r\n?/g, '\n')], format);
    } else content = () => [text];
    const links = typeof text === 'string';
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
    if (links) await this.saveLinks(node, handle, text as string);
  }

  /**
   * Record the text's links and embeds as an editor save does, so they show as the file's
   * outgoing links and follow renames and moves. Missing targets are reported, never created:
   * creating a file is its own action.
   */
  async saveLinks(node: StateNode, handle: LocalFile, text: string) {
    const lines = text.split('\n');
    const tokens = wikiTokens(lines), pages = svgPageNames(lines), visuals = visualNames(lines, (name) => !!onlineUrl(name));
    if (!tokens.size && !pages.size && !visuals.size && !Object.keys(this.workspace.data.wiki?.[node.id] ?? {}).length) return;
    const catalog = await this.catalog();
    const wiki = await prepareWikiSave(this.workspace, node, handle, tokens, catalog, () => false, false, true);
    const drawings = await prepareSvgPages(this.workspace, node, handle, pages, () => false, false, catalog, true);
    const shown = await prepareSvgPages(this.workspace, node, handle, visuals, () => false, false, catalog, true);
    const targets = { ...wiki.targets, ...shown.targets, ...drawings.targets };
    for (const token of [...tokens, ...pages, ...visuals]) if (!targets[token]) this.unresolved.add(token);
    this.workspace.replaceWikiLinks(node.id, targets);
    await saveWorkspace(this.workspace.data);
  }

  private catalogRequest?: Promise<StateNode[]>;
  catalog() { return this.catalogRequest ??= wikiCatalog(this.workspace, new AbortController().signal); }

  /** Unresolved links to report with a write's result. */
  linkReport() { return this.unresolved.size ? { unresolved_links: [...this.unresolved], note: 'these links and embeds match no resource. create the targets, or correct the names.' } : {}; }

  /** A document's outgoing links and embeds, resolved; targets this profile may not read stay unnamed. */
  async outgoingLinks(node: StateNode, text: string) {
    const catalog = await this.catalog();
    const found: { text: string; type: 'link' | 'page' | 'image page' | 'visual' }[] = [];
    for (const line of text.split('\n')) {
      for (const match of line.matchAll(new RegExp(wikiPattern))) found.push({ text: match[1].trim(), type: 'link' });
      const page = pageReferencePattern.exec(line);
      if (page) found.push({ text: page[2].trim(), type: 'page' });
      const image = svgPagePattern.exec(line);
      if (image) found.push({ text: image[1], type: 'image page' });
      else for (const visual of lineVisuals(line)) found.push({ text: visual.name, type: 'visual' });
    }
    const results = [];
    for (const link of found) {
      const url = onlineUrl(link.text);
      if (url) { results.push({ ...link, online: url.href }); continue; }
      let target: StateNode | undefined;
      try { target = await resolveFileReference(this.workspace, node, link.text, catalog); } catch { target = undefined; }
      if (!target && (link.type === 'image page' || link.type === 'visual')) {
        const id = this.workspace.data.wiki?.[node.id]?.[link.text];
        target = id ? await this.workspace.node(id).catch(() => undefined) : undefined;
      }
      if (!target) results.push({ ...link, missing: true });
      else if (this.access(target.id) === 'off') results.push({ ...link, shared: false });
      else results.push({ ...link, ...this.describe(target) });
    }
    return results;
  }

  /** A file, or the visible main text file that carries a document folder's metadata. */
  async metadataNode(id: string) {
    if (id === ROOT) throw new Refusal('home has no document metadata. choose a file or document folder.');
    const node = await this.node(id);
    if (node.kind === 'file') return node;
    const main = await findMainFile(this.workspace, node);
    if (main) return main;
    throw new Refusal(`${node.name} is an ordinary folder. add a .main.ntw document before assigning metadata to it.`);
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
    if (node.kind === 'file' && isBinaryFile(node)) {
      const file = await (await call.workspace.handle(node.id) as LocalFile).getFile();
      const type = mediaType(node.name);
      const details = { uri: node.uri, name: node.name, path: call.workspace.label(node), media: node.media ?? 'image', type, bytes: file.size };
      if (visibleImageTypes.has(type) && file.size <= MAX_IMAGE_BYTES) {
        return { ...details, note: 'the image follows.', mcpContent: [{ type: 'image', data: await base64From(file), mimeType: type }] };
      }
      if (call.args.include_base64 !== true) return { ...details, note: 'pass include_base64: true for its bytes.' };
      if (file.size > MAX_BINARY_BYTES) throw new Refusal(`${node.name} is larger than ${MAX_BINARY_BYTES / 1024 / 1024} MB, too large to return.`);
      return { ...details, content_base64: await base64From(file) };
    }
    const { text } = await call.text(node);
    const offset = integer(call.args, 'offset', 0);
    const limit = Math.max(1, integer(call.args, 'limit', READ_LIMIT, MAX_READ_LIMIT));
    const part = text.slice(offset, offset + limit);
    const end = offset + part.length;
    return { uri: node.uri, name: node.name, path: call.workspace.label(node), metadata: readDocumentMetadata(text), total_characters: text.length, offset,
      ...(end < text.length ? { truncated: true, next_offset: end } : {}), text: part,
      ...(call.args.include_links === true ? { links: await call.outgoingLinks(node, text) } : {}) };
  } },

  export_svelte: { mutates: false, target: (args) => String(args.uri), async run(call) {
    call.action('read');
    const id = call.resolve(string(call.args, 'uri'));
    if (id === ROOT) throw new Refusal('home is not a document. export a .ntw file or a page folder.');
    call.need(id, 'read');
    const node = await call.node(id);
    await call.approve('read', `export ${call.workspace.label(node)} as Svelte`);
    const { exportSvelte } = await import('./svelte-export');
    // Embedded pages and images this profile may not read are left out, with a note in their place.
    const result = await exportSvelte(call.workspace, node, await call.catalog(), { canRead: (target) => call.access(target.id) !== 'off' });
    let total = 0;
    const files = await Promise.all(result.files.map(async (file) => {
      if (typeof file.content === 'string') { total += file.content.length; return { path: file.path, text: file.content }; }
      total += file.content.length;
      return { path: file.path, content_base64: await base64From(new Blob([file.content as Uint8Array<ArrayBuffer>])) };
    }));
    if (total > MAX_BINARY_BYTES) throw new Refusal(`the export is ${Math.ceil(total / 1024 / 1024)} MB, more than ${MAX_BINARY_BYTES / 1024 / 1024} MB. export a smaller page or fewer images.`);
    return { folder: result.name, main: result.main, note: `write these files into a folder named ${result.name}. README.md shows how to use it with Keyflow.`, files };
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
    const encoded = string(call.args, 'content_base64', false);
    if ((content !== undefined || encoded !== undefined) && kind === 'folder') throw new Refusal('a folder has no content.');
    if (content !== undefined && encoded !== undefined) throw new Refusal('give content or content_base64, not both.');
    if (encoded !== undefined && !mediaKind(name)) throw new Refusal('content_base64 is for media files: images, video, audio, and PDF. name the file with its extension, such as photo.png, or give text as content.');
    if (encoded === undefined && kind === 'file' && mediaKind(name) && !/\.svg$/i.test(name)) {
      throw new Refusal(`${name} is a media file. give its bytes as content_base64.`);
    }
    const bytes = encoded === undefined ? undefined : bytesFrom(encoded);
    await call.approve('create', `create ${kind} “${name}” in ${parent ? call.workspace.label(parent) : 'home'}${bytes ? ` (${bytes.length} bytes)` : ''}`);
    // Media are created with their bytes, so Notework recognizes them from the start.
    const type = bytes ? { id: 'media', label: 'media file', kind: 'file' as const, initialContent: () => bytes }
      : assetTypes.find((item) => item.id === (kind === 'folder' ? 'folder' : 'text'))!;
    const node = await createAsset(call.workspace, parent, name, type);
    if (!parent) {
      // What a profile creates at home stays usable by it; home items otherwise start off.
      const settings = readAgentSettings();
      const profile = settings.profiles.find((item) => item.id === call.profile.id);
      if (profile) { profile.access[node.id] = 'write'; call.profile.access[node.id] = 'write'; await saveAgentSettings(settings); }
    }
    if (content) await call.write(node, content);
    return { created: call.describe(node), ...call.linkReport() };
  } },

  write: { mutates: true, target: (args) => String(args.uri), async run(call) {
    call.action('edit');
    const id = call.resolve(string(call.args, 'uri'));
    call.need(id, 'write');
    const encoded = string(call.args, 'content_base64', false);
    const node = await call.node(id);
    if (node.kind !== 'file') throw new Refusal(`${node.name} is a folder.`);
    call.notEditing(id);
    if (isBinaryFile(node)) {
      if (encoded === undefined) throw new Refusal(`${node.name} is a media file. give its new bytes as content_base64.`);
      const bytes = bytesFrom(encoded);
      await call.approve('edit', `replace all of ${call.workspace.label(node)} (${bytes.length} bytes)`, { id });
      await call.write(node, bytes);
      return { written: call.describe(node), bytes: bytes.length };
    }
    if (encoded !== undefined) throw new Refusal(`${node.name} is a text file. give its new text as content.`);
    const content = string(call.args, 'content')!;
    const { text } = await call.text(node);
    await call.approve('edit', `replace all of ${call.workspace.label(node)} (${content.length} characters)`, { id, node, text });
    await call.write(node, content);
    return { written: call.describe(node), characters: content.length, ...call.linkReport() };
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
    return { edited: call.describe(node), replacements: all ? count : 1, ...call.linkReport() };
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
    forgetDiaryFolder(node.id);
    return { deleted: { uri: node.uri, name: node.name, path: call.workspace.label(node) }, removed: node };
  } },

  // The diary extension's tools. The diary's own logs are reached through its action rules;
  // tagged documents only when this profile may read them.
  diary_log: { mutates: true, target: (args) => String(args.time ?? 'now'), async run(call) {
    call.action('diary-log');
    const { config } = diaryAvailable();
    if (!config.botlog) throw new Refusal('the diary has no botlog folder. the person can choose one in the diary\'s setup.');
    const { newRecord, writeRecord } = await import('./diary/store');
    let record;
    try { record = newRecord(string(call.args, 'text')!, string(call.args, 'time', false), call.profile.name); }
    catch (error) { throw new Refusal(error instanceof Error ? error.message : String(error)); }
    await call.approve('diary-log', `log “${record.text.slice(0, 120)}” at ${record.time}`);
    const node = await writeRecord(call.workspace, config.botlog, record);
    return { logged: record, file: { uri: node.uri, path: call.workspace.label(node) } };
  } },
  diary_query: { mutates: false, target: (args) => `${String(args.from ?? '')}..${String(args.to ?? '')} ${String(args.text ?? '')}`.trim(), async run(call) {
    call.action('diary-query');
    const { config } = diaryAvailable();
    await call.approve('diary-query', 'read the diary timeline');
    const { filterEntries, loadTimeline } = await import('./diary/store');
    const sources = strings(call.args, 'sources') as ('autolog' | 'longform' | 'botlog' | 'legacy')[];
    const { entries, errors } = await loadTimeline(call.workspace, config, { signal: AbortSignal.timeout(SEARCH_TIME),
      readable: (node) => { try { return call.resolve(node.uri) === node.id && call.access(node.id) !== 'off'; } catch { return false; } } });
    let found;
    try { found = filterEntries(entries, { from: string(call.args, 'from', false), to: string(call.args, 'to', false), text: string(call.args, 'text', false), sources }); }
    catch (error) { throw new Refusal(error instanceof Error ? error.message : String(error)); }
    const limit = integer(call.args, 'limit', 100, 500);
    return {
      entries: found.slice(-limit).map((entry) => ({ time: entry.stamp, text: entry.text, source: entry.source,
        ...(entry.title ? { document: entry.title } : {}), ...(entry.by ? { by: entry.by } : {}), ...(entry.logged ? { logged: entry.logged } : {}),
        ...(entry.source === 'longform' && entry.node ? { uri: entry.node.uri, line: entry.line } : {}) })),
      total: found.length, ...(found.length > limit ? { note: `showing the latest ${limit}. narrow from/to or raise limit.` } : {}),
      ...(errors.length ? { errors } : {})
    };
  } }
};

function diaryAvailable() {
  if (!diary.config.installed) throw new Refusal('the diary extension is not added in Notework. the person can add it in app settings → extensions.');
  return diary;
}

const INSTRUCTIONS_DOCUMENT_LIMIT = 20_000;
const SHARED_LIMIT = 40;

/** The symbol shorthands, listing a capitalized name only when it is not simply the capital letter. */

/**
 * What an agent is told when it connects, built from this profile's settings and the editor's
 * own directive list so it stays current. The person sees the same text in agent settings.
 */
export async function agentInstructions(workspace: Workspace, profile: AgentProfile) {
  const call = new Call({ workspace: () => workspace, ask: async () => false, editing: () => undefined, changed: async () => {} }, profile, 'instructions', {});
  const rules = (rule: string) => AGENT_ACTIONS.filter(({ id }) => profile.actions[id] === rule).map(({ label }) => label).join(', ') || 'nothing';
  const shared: string[] = [];
  for (const [id, level] of Object.entries(profile.access)) {
    if (id === ROOT || level === 'off' || shared.length >= SHARED_LIMIT) continue;
    try {
      const node = await call.node(id);
      if (node.uri && call.resolve(node.uri) === id) shared.push(`- ${workspace.label(node)} (${node.uri}): ${accessLabel(level)}${node.kind === 'directory' ? ', with what is inside unless set differently' : ''}`);
    } catch { /* Missing or removed resources are not shared. */ }
  }
  const lines = [
    'Notework is a network of text documents and folders. you are connected as the agent profile “' + profile.name + '”.',
    '',
    'working with Notework',
    '- resources are named by URI, as list, search, and retrieve return them. home is the virtual root. do not build URIs or file paths yourself.',
    '- start with list (no uri) to see what this profile may use. a folder lists its children and its directed links, which may lead elsewhere.',
    '- use retrieve for compact ranked knowledge, search to find resources, and read for a whole document.',
    '- prefer edit for small changes: write replaces a whole document. text always uses \\n line endings.',
    '- use the metadata tool for tags, aliases, summaries, and retrieval inclusion instead of editing those lines.',
    '- export_svelte turns a .ntw file or page folder into Keyflow Svelte components (LineText, Indent, Heading, Image, Link), one per embedded page, with its images, ready for a website. it applies \\func first, like compiling, and turns \\visual into sized images of bundled files.',
    '- text documents and media files (images, video, audio, PDF) are visible. read returns PNG, JPEG, GIF, and WebP images as images, and other media as details, with base64 bytes on request.',
    '- to add or replace a media file, give its bytes as content_base64 (up to 25 MB) and name it with its extension. other binary files and .git folders are hidden.',
    '- a document open in Notework\'s editor cannot be changed until the person closes it. some actions wait for the person to approve them.',
    '- when a call is refused, report its message. the person controls access in Notework\'s agent settings; do not look for a way around it.',
    '',
    'this profile',
    `- allowed: ${rules('allow')}.`,
    `- asks the person first: ${rules('ask')}.`,
    `- not allowed: ${rules('never')}.`,
    `- creating and linking at home: ${profile.access[ROOT] === 'write' ? 'allowed' : 'not allowed'}.`,
    ...(diary.config.installed ? ['- the diary extension is added: diary_log writes a time-stamped log for the person to read in their diary, and diary_query reads their timeline. log events when they happen or with the time they happened, as precisely as known.'] : []),
    ...(shared.length ? ['- shared resources:', ...shared] : ['- no resources are shared yet.']),
    '',
    'document syntax',
    `these are all the commands a document can use. people read the same list in Notework as ${COMMANDS_FILE} in notework.introduction.`,
    ...commandReferenceLines(),
    '- links and embeds you write are recorded like an editor save, so they follow renames and moves. targets that match nothing are listed as unresolved_links and are not created: create them yourself. read with include_links: true to get a document\'s links resolved.'
  ];
  if (profile.instructions) {
    let section: string[];
    try {
      const node = await call.node(profile.instructions);
      if (!node.uri || call.resolve(node.uri) !== node.id) throw new Refusal('this resource is not available to agents.');
      const { text } = await call.text(node);
      const part = text.slice(0, INSTRUCTIONS_DOCUMENT_LIMIT).trim();
      section = [`the person's instructions (from ${workspace.label(node)}, ${node.uri})`, part || '(empty)',
        ...(text.length > INSTRUCTIONS_DOCUMENT_LIMIT ? [`(cut at ${INSTRUCTIONS_DOCUMENT_LIMIT} characters.)`] : [])];
    } catch (error) {
      section = ['the person\'s instructions', `(their instructions document could not be read: ${error instanceof Error ? error.message : String(error)})`];
    }
    lines.push('', ...section);
  }
  return lines.join('\n');
}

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
    const content = result.mcpContent as AgentResponse['content'];
    delete result.mcpContent;
    return { text: JSON.stringify(result, null, 2), isError: false, ...(content ? { content } : {}) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(error instanceof Refusal ? error.outcome : 'failed', message);
    return { text: message, isError: true };
  }
}

async function instructionsFor(host: AgentHost, id: string): Promise<AgentResponse> {
  await host.ready;
  const profile = readAgentSettings().profiles.find((item) => item.id === id);
  if (!profile || profile.paused) return { text: 'this agent profile is paused or no longer exists.', isError: true };
  try { return { text: await agentInstructions(host.workspace(), profile), isError: false }; }
  catch (error) { return { text: error instanceof Error ? error.message : String(error), isError: true }; }
}

/** Answer the native gateway's requests in this window. Returns a cleanup function. */
export function startAgentGateway(host: AgentHost) {
  if (!isNativeApp()) return () => {};
  const internals = window.__TAURI_INTERNALS__!;
  const listener = (event: Event) => {
    const request = (event as CustomEvent<AgentRequest>).detail;
    // Not an agent tool: the gateway asks for this at the MCP handshake.
    const answer = request.tool === 'instructions' ? instructionsFor(host, request.profile) : runAgentTool(host, request);
    void answer.then((response) =>
      internals.invoke('agent_gateway_reply', { id: request.id, response })).catch(() => {});
  };
  document.addEventListener('notework-agent-request', listener);
  void internals.invoke('agent_gateway_ready').catch(() => {});
  void configureGateway().catch(() => {});
  return () => document.removeEventListener('notework-agent-request', listener);
}
