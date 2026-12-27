import { isMissing, type LocalDirectory, type LocalHandle, type LocalFile } from './filesystem';
import { imageFormat } from './images';
import { isDrawingFile } from './drawing';
import { isVisualDocumentName } from 'visual.editor';
import { decodedChunks, HiddenResource, inspectText, type TextFormat } from './text-resource';
import { metadataMatches, parseMetadataSearch, readDocumentMetadata } from './document-metadata';
import { GitHubFile, GitHubDirectory, type GitHubRepository } from './github/repository';
import type { GitHubConnection } from './github/api';
import { CloudDirectory, CloudFile, type CloudDrive } from './cloud/drive';
import { cloudUri, type CloudConnection } from './cloud/providers';
import { mediaKind, type MediaKind } from './media';

export const ROOT = 'root';
/**
 * `native` is native storage in the native app: the app's own documents folder on disk.
 * `browser` is native storage in the PWA: app-owned OPFS. Both are app-owned and hold
 * what the person creates at home; `local` is a machine folder the person selected.
 */
export type Storage = 'local' | 'browser' | 'native' | 'github' | 'gdrive' | 'onedrive';
/** Storage kinds whose resources live in Notework's own app storage. */
export const appOwned = (storage: Storage | undefined) => storage === 'browser' || storage === 'native';
export const storageLabel = (storage: Storage) => storage === 'github' ? 'GitHub' : storage === 'gdrive' ? 'Google Drive'
  : storage === 'onedrive' ? 'OneDrive' : appOwned(storage) ? 'native storage' : 'computer storage';
export type AppLocation = { id: string; uri: string; storage: 'browser' | 'native' };
export interface Source {
  id: string;
  handle: LocalHandle;
  storage?: Storage;
  github?: GitHubConnection;
  cloud?: CloudConnection;
  uri?: string;
  /** Physical parent retained for a machine resource connected directly at home. */
  physicalParent?: LocalDirectory;
  /** Legacy metadata used only to preserve existing drawing references. */
  drawingScope?: string;
  legacyDrawingScope?: string;
  /** Legacy virtual parenting is migrated to an ordinary directed link. */
  parent?: string;
  /** Opened from the command line to edit without adding it to home: never saved, never pruned
   * while open, and outside the root graph, so search, links and agents do not reach it. */
  temporary?: boolean;
}
export interface WorkspaceData {
  sources: Source[];
  rootIds: string[];
  links: Record<string, string[]>;
  hidden: Record<string, string[]>;
  formats?: Record<string, TextFormat>;
  wiki?: Record<string, Record<string, string>>;
  missing?: Record<string, MissingResource>;
}
export interface MissingResource { name: string; kind: 'file' | 'directory'; storage: Storage; uri: string }
export interface StateNode {
  id: string;
  sourceId: string;
  path: string[];
  name: string;
  kind: 'file' | 'directory';
  drawing?: boolean;
  /** Binary media, shown in a read-only viewer. */
  media?: MediaKind;
  /** A Google Doc shown as text. It can be converted to an ordinary text file. */
  googleDoc?: boolean;
  modified?: number;
  storage: Storage;
  uri: string;
  /** Search-only visible metadata, populated when a tag-filtered search reads the file. */
  tags?: string[];
  missing?: boolean;
}
export const emptyWorkspace = (): WorkspaceData => ({ sources: [], rootIds: [], links: {}, hidden: {} });
export const nodeId = (sourceId: string, path: string[] = []) => JSON.stringify([sourceId, ...path]);
export const parentId = (node: StateNode) => node.path.length ? nodeId(node.sourceId, node.path.slice(0, -1)) : ROOT;
interface LocatedResource { source: Source; path: string[]; handle: LocalHandle }

export class Workspace {
  readonly known = new Map<string, StateNode>();
  private handles = new Map<string, LocalHandle>();
  private drawings = new Set<string>();
  private media = new Set<string>();
  /** Size and time of SVG files last recognized as drawings, where reading one costs its whole contents. */
  private drawingStats = new Map<string, string>();
  private formats = new Map<string, TextFormat>();
  readonly moving = new Set<string>();
  revision = 0;
  constructor(public data: WorkspaceData = emptyWorkspace()) {
    // Upgrade old handle-only records without inventing machine filesystem paths.
    for (const source of data.sources) {
      source.storage ??= 'local';
      source.uri ??= `notework-local://${source.id}/${encodeURIComponent(source.handle.name)}`;
      const owner = source.parent ?? source.drawingScope;
      if (owner) {
        const from = owner.startsWith('file:') ? owner.slice(5) : owner;
        try {
          const parts = from === ROOT ? [] : JSON.parse(from);
          if (Array.isArray(parts) && (from === ROOT || parts.length > 0) && parts.every((part) => typeof part === 'string')) this.link(from, nodeId(source.id));
        } catch { /* Ignore malformed legacy associations without changing their resources. */ }
      }
      if (source.drawingScope) source.legacyDrawingScope = source.drawingScope;
      delete source.drawingScope;
      delete source.parent;
    }
    const exclusions = [...(data.hidden[ROOT] ?? [])];
    for (const id of exclusions) this.forget(id);
    this.data.hidden[ROOT] = exclusions.filter((id) => {
      const [sourceId, ...path] = JSON.parse(id) as string[];
      return path.length && this.data.sources.some((source) => source.id === sourceId);
    });
    this.pruneDisconnectedSources();
  }

  private remember(sourceId: string, path: string[], handle: LocalHandle): StateNode {
    const source = this.data.sources.find((source) => source.id === sourceId);
    if (!source) throw new DOMException('resource is no longer in the graph.', 'NotFoundError');
    const node: StateNode = {
      id: nodeId(sourceId, path), sourceId, path, name: handle.name, kind: handle.kind,
      drawing: this.drawings.has(nodeId(sourceId, path)),
      ...(this.media.has(nodeId(sourceId, path)) ? { media: mediaKind(handle.name) } : {}),
      ...(handle.kind === 'file' && handle.googleDoc ? { googleDoc: true } : {}),
      storage: source.storage ?? 'local',
      uri: source.uri! + (path.length ? '/' + path.map(encodeURIComponent).join('/') : '')
    };
    this.known.set(node.id, node);
    this.handles.set(node.id, handle);
    return node;
  }

  /** `folders` holds folders already resolved in one pass over many ids. */
  private async locate(id: string, folders?: Map<string, LocalHandle>): Promise<LocatedResource> {
    const [sourceId, ...path] = JSON.parse(id) as string[];
    const source = this.data.sources.find((source) => source.id === sourceId);
    if (!source) throw new DOMException('resource is no longer in the graph.', 'NotFoundError');
    if ([source.handle.name, ...path].includes('.git')) throw new HiddenResource('git metadata is hidden.');
    let handle = source.handle;
    this.handles.set(nodeId(sourceId), handle);
    for (const [i, name] of path.entries()) {
      const at = nodeId(sourceId, path.slice(0, i + 1));
      const resolved = folders?.get(at);
      if (resolved) { handle = resolved; continue; }
      if (handle.kind !== 'directory') throw new DOMException('the resource parent no longer exists as a folder.', 'NotFoundError');
      if (i < path.length - 1) {
        try { handle = await handle.getDirectoryHandle(name); }
        catch (error) {
          if (error instanceof DOMException && error.name === 'TypeMismatchError') throw new DOMException('the resource parent was replaced.', 'NotFoundError');
          throw error;
        }
      } else {
        try { handle = await handle.getDirectoryHandle(name); }
        catch (error) {
          if (!(error instanceof DOMException) || error.name !== 'TypeMismatchError') throw error;
          handle = await handle.getFileHandle(name);
        }
      }
      this.handles.set(at, handle);
      if (handle.kind === 'directory') folders?.set(at, handle);
    }
    return { source, path, handle };
  }

  async node(id: string): Promise<StateNode> {
    const { source, path, handle } = await this.locate(id);
    await this.validate(id, handle);
    if (this.data.missing?.[id]) delete this.data.missing[id];
    return this.remember(source.id, path, handle);
  }

  /** What an id names, without reading the resource, so missing ones can be described too. */
  describe(id: string): Pick<StateNode, 'sourceId' | 'path' | 'name' | 'uri' | 'storage'> | undefined {
    const [sourceId, ...path] = JSON.parse(id) as string[];
    const source = this.data.sources.find((source) => source.id === sourceId);
    if (!source) return this.missingNode(id);
    return { sourceId, path, name: path.at(-1) ?? source.handle.name, storage: source.storage ?? 'local',
      uri: source.uri! + (path.length ? '/' + path.map(encodeURIComponent).join('/') : '') };
  }

  private missingNode(id: string): StateNode | undefined {
    const missing = this.data.missing?.[id];
    if (!missing) return undefined;
    const [sourceId, ...path] = JSON.parse(id) as string[];
    return { id, sourceId, path, ...missing, missing: true };
  }

  markMissing(id: string) {
    const existing = this.missingNode(id);
    if (existing) return existing;
    const [sourceId, ...path] = JSON.parse(id) as string[];
    const source = this.data.sources.find((item) => item.id === sourceId);
    const known = this.known.get(id);
    const name = known?.name ?? path.at(-1) ?? source?.handle.name ?? 'missing resource';
    const node: StateNode = { id, sourceId, path, name, kind: known?.kind ?? (path.length ? 'file' : source?.handle.kind ?? 'file'),
      storage: known?.storage ?? source?.storage ?? 'local', uri: known?.uri ?? `${source?.uri ?? 'missing:'}/${path.map(encodeURIComponent).join('/')}`, missing: true };
    (this.data.missing ??= {})[id] = { name: node.name, kind: node.kind, storage: node.storage, uri: node.uri };
    this.known.set(id, node); this.handles.delete(id); this.revision++;
    return node;
  }

  private async isDrawing(id: string, handle: LocalFile) {
    const stat = await handle.stat?.();
    const version = stat && `${stat.size}:${stat.modified}`;
    if (version && this.drawingStats.get(id) === version) return true;
    const drawing = await isDrawingFile(await handle.getFile());
    if (drawing && version) this.drawingStats.set(id, version); else this.drawingStats.delete(id);
    return drawing;
  }

  private async validate(id: string, handle: LocalHandle) {
    if (handle.name === '.git') { this.known.delete(id); this.handles.delete(id); throw new HiddenResource('git metadata is hidden.'); }
    if (handle.kind === 'file') {
      if (imageFormat(handle.name) || isVisualDocumentName(handle.name) || (handle.name.toLowerCase().endsWith('.svg') && await this.isDrawing(id, handle))) {
        this.drawings.add(id);
        return;
      }
      this.drawings.delete(id);
      if (handle.known === 'media') { this.media.add(id); return; }
      if (handle.known === 'text') { this.media.delete(id); return; }
      const format = await inspectText(handle, this.formats.get(id) ?? this.data.formats?.[id]);
      // Text is decided by content: a PDF's text source stays text. Binary media are shown read-only.
      if (format) { this.media.delete(id); this.setFormat(id, format); return; }
      if (mediaKind(handle.name)) { this.media.add(id); return; }
      this.known.delete(id); this.handles.delete(id); throw new HiddenResource('not a decodable text resource.');
    } else {
      const iterator = handle.values();
      try { await iterator.next(); } finally { await iterator.return?.(); }
    }
  }

  format(id: string) { return this.formats.get(id); }
  setFormat(id: string, format: TextFormat) {
    this.formats.set(id, format);
    (this.data.formats ??= {})[id] = format;
  }

  /** Remove a missing resource, descendants, incoming/outgoing edges, and stale caches. */
  forget(id: string) {
    const [sourceId, ...path] = JSON.parse(id) as string[];
    const affected = (candidate: string) => {
      if (candidate === ROOT) return false;
      const [source, ...parts] = JSON.parse(candidate) as string[];
      return source === sourceId && path.every((part, index) => parts[index] === part);
    };
    if (!path.length) this.data.sources = this.data.sources.filter((source) => source.id !== sourceId);
    this.data.rootIds = this.data.rootIds.filter((target) => !affected(target));
    for (const table of [this.data.links, this.data.hidden]) {
      for (const from of Object.keys(table)) {
        if (affected(from)) delete table[from];
        else table[from] = table[from].filter((to) => !affected(to));
      }
    }
    for (const key of this.known.keys()) if (affected(key)) this.known.delete(key);
    for (const key of this.handles.keys()) if (affected(key)) this.handles.delete(key);
    for (const key of this.drawings) if (affected(key)) this.drawings.delete(key);
    for (const key of this.drawingStats.keys()) if (affected(key)) this.drawingStats.delete(key);
    for (const key of this.formats.keys()) if (affected(key)) this.formats.delete(key);
    for (const key of Object.keys(this.data.formats ?? {})) if (affected(key)) delete this.data.formats![key];
    for (const key of Object.keys(this.data.missing ?? {})) if (affected(key)) delete this.data.missing![key];
    for (const [from, targets] of Object.entries(this.data.wiki ?? {})) {
      if (affected(from)) delete this.data.wiki![from];
      else for (const [token, target] of Object.entries(targets)) if (affected(target)) delete targets[token];
    }
    this.revision++;
  }

  /** Drop grants that no root transition or reachable directed link can use, without reading files. */
  pruneDisconnectedSources() {
    const reachable = new Set(this.data.rootIds);
    const within = (id: string, parent: string) => {
      const parts = JSON.parse(id) as string[], prefix = JSON.parse(parent) as string[];
      const source = this.data.sources.find((source) => source.id === prefix[0]);
      return prefix.every((part, index) => parts[index] === part) &&
        (parts.length === prefix.length || prefix.length > 1 || source?.handle.kind === 'directory');
    };
    let changed = true;
    while (changed) {
      changed = false;
      for (const [from, targets] of Object.entries(this.data.links)) {
        if (from !== ROOT && ![...reachable].some((id) => within(from, id))) continue;
        for (const to of targets) if (!reachable.has(to)) { reachable.add(to); changed = true; }
      }
    }
    for (const source of [...this.data.sources]) {
      if (source.temporary) continue;
      if (![...reachable].some((id) => (JSON.parse(id) as string[])[0] === source.id)) this.forget(nodeId(source.id));
    }
  }

  async pruneMissing() {
    const folders = new Map<string, LocalHandle>();
    const ids = new Set([...this.data.sources.map((source) => nodeId(source.id)), ...this.data.rootIds, ...Object.keys(this.data.links), ...Object.values(this.data.links).flat(), ...Object.keys(this.data.formats ?? {}), ...this.known.keys()]);
    for (const id of ids) {
      try {
        const { path, handle } = await this.locate(id, folders);
        // Resolving a descendant confirms it exists. A directly connected
        // handle needs a read, but checking existence never decodes its contents.
        if (!path.length) {
          if (handle.kind === 'file') await (handle.stat ? handle.stat() : handle.getFile());
          else {
            const iterator = handle.values();
            try { await iterator.next(); } finally { await iterator.return?.(); }
          }
        }
      } catch (error) {
        if (isMissing(error) && !this.moving.has(id)) this.markMissing(id);
      }
    }
  }

  async handle(id: string): Promise<LocalHandle> {
    const node = await this.node(id);
    if (node.missing) throw new DOMException('the resource is missing.', 'NotFoundError');
    return this.handles.get(id)!;
  }

  clearCaches() {
    this.known.clear(); this.handles.clear(); this.drawings.clear(); this.drawingStats.clear(); this.formats.clear();
  }

  cachedHandle(id: string) { return this.handles.get(id); }

  github(sourceId: string): GitHubRepository | undefined {
    const handle = this.data.sources.find((source) => source.id === sourceId)?.handle;
    return handle instanceof GitHubDirectory ? handle.repository : undefined;
  }

  connectGitHub(repository: GitHubRepository) {
    const { owner, repo, branch } = repository.connection;
    const id = nodeId(repository.id);
    this.data.sources.push({ id: repository.id, storage: 'github', github: repository.connection,
      uri: `github://${owner.toLowerCase()}/${repo.toLowerCase()}/${encodeURIComponent(branch)}`, handle: repository.root });
    this.link(ROOT, id);
    this.revision++;
    return id;
  }

  cloud(sourceId: string): CloudDrive | undefined {
    const handle = this.data.sources.find((source) => source.id === sourceId)?.handle;
    return handle instanceof CloudDirectory ? handle.drive : undefined;
  }

  connectCloud(drive: CloudDrive) {
    const id = nodeId(drive.id);
    this.data.sources.push({ id: drive.id, storage: drive.connection.provider === 'google' ? 'gdrive' : 'onedrive',
      cloud: drive.connection, uri: cloudUri(drive.connection), handle: drive.root });
    this.link(ROOT, id);
    this.revision++;
    return id;
  }

  deletionParent(node: StateNode) {
    if (node.path.length) {
      const handle = this.handles.get(parentId(node));
      return handle?.kind === 'directory' ? handle : undefined;
    }
    return this.data.sources.find((source) => source.id === node.sourceId)?.physicalParent;
  }

  async fileAliases(file: LocalHandle) {
    const aliases: StateNode[] = [];
    for (const [id, node] of this.known) {
      const handle = this.handles.get(id);
      if (handle?.kind === 'file' && node.name === file.name && await handle.isSameEntry(file).catch(() => false)) aliases.push(node);
    }
    return aliases;
  }

  replaceWikiLinks(from: string, targets: Record<string, string>) {
    const old = new Set(Object.values(this.data.wiki?.[from] ?? {}));
    const legacy = (this.data.links[from] ?? []).filter((id) => !old.has(id));
    this.data.links[from] = [...new Set([...legacy, ...Object.values(targets)])];
    (this.data.wiki ??= {})[from] = targets;
    this.revision++;
  }

  label(node: Pick<StateNode, 'sourceId' | 'path' | 'name'>) {
    const source = this.data.sources.find((source) => source.id === node.sourceId);
    return [source?.handle.name ?? (node.path.length ? undefined : node.name), ...node.path].filter(Boolean).join('/');
  }

  async children(id: string): Promise<StateNode[]> {
    const node = await this.node(id);
    const handle = this.handles.get(id) ?? await this.handle(id);
    if (handle.kind !== 'directory') return [];
    const children: StateNode[] = [];
    const live = new Set<string>();
    for await (const child of handle.values()) {
      const path = [...node.path, child.name];
      const childId = nodeId(node.sourceId, path);
      live.add(childId);
      try {
        await this.validate(childId, child);
        if (this.data.missing?.[childId]) delete this.data.missing[childId];
        children.push(this.remember(node.sourceId, path, child));
      }
      catch (error) {
        if (isMissing(error)) children.push(this.markMissing(childId));
        else if (!(error instanceof HiddenResource)) throw error;
      }
    }
    for (const known of [...this.known.values()]) {
      if (parentId(known) === id && !live.has(known.id) && !known.missing) this.markMissing(known.id);
    }
    for (const missingId of Object.keys(this.data.missing ?? {})) {
      const missing = this.missingNode(missingId);
      if (missing && parentId(missing) === id && !children.some((item) => item.id === missing.id)) children.push(missing);
    }
    // A page folder's .main and .visual documents come first, then folders, then other files.
    const rank = (node: StateNode) => node.kind === 'file' && /\.(main|visual)(\.ntw)?$/i.test(node.name) ? 0 : node.kind === 'directory' ? 1 : 2;
    return children.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  }

  /** `direct` lists the folder's own children, hidden ones included; `directError` is why it could not. */
  async reachable(id: string): Promise<{ nodes: StateNode[]; errors: string[]; direct: StateNode[]; directError?: unknown }> {
    const errors: string[] = [];
    let direct: StateNode[] = [];
    let directError: unknown;
    const nodes = new Map<string, StateNode>();
    if (id !== ROOT) {
      try {
        direct = await this.children(id);
        for (const child of direct) {
          if (!this.data.hidden[id]?.includes(child.id)) nodes.set(child.id, child);
        }
      } catch (error) { directError = error; if (!(error instanceof HiddenResource) && !isMissing(error)) errors.push(error instanceof Error ? error.message : 'cannot read folder.'); }
    }
    for (const target of id === ROOT ? this.data.rootIds : this.data.links[id] ?? []) {
      try { nodes.set(target, await this.node(target)); }
      catch (error) {
        if (isMissing(error) && !this.moving.has(target)) nodes.set(target, this.markMissing(target));
        else if (!(error instanceof HiddenResource)) errors.push(error instanceof Error ? error.message : 'cannot read linked state.');
      }
    }
    return { nodes: [...nodes.values()], errors, direct, directError };
  }

  async searchReachable(from: string, query: string, signal: AbortSignal,
    onProgress: (results: StateNode[], progress: SearchProgress) => void, resultLimit = 1000, includeFolders = false) {
    return this.searchNodes([from], query, signal,
      (results, progress) => onProgress([...results].sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0) || a.name.localeCompare(b.name)), progress),
      resultLimit, includeFolders, false);
  }

  async searchAll(from: string, query: string, signal: AbortSignal,
    onProgress: (results: StateNode[], progress: SearchProgress) => void, resultLimit = 1000) {
    const compare = (a: StateNode, b: StateNode) =>
      (b.modified ?? 0) - (a.modified ?? 0) ||
      a.name.localeCompare(b.name, undefined, { numeric: true }) || this.label(a).localeCompare(this.label(b));
    // Retained source handles are not search grants. Follow only the active root graph.
    return this.searchNodes([ROOT], query, signal,
      (results, progress) => onProgress([...results].sort(compare), progress), resultLimit, true);
  }

  /** Discover topology without decoding every file. Retained grants are never traversal roots. */
  async contentScope(from: string, signal: AbortSignal) {
    const resources = new Map<string, LocatedResource>();
    const edges = new Map<string, string[]>();
    const queue: { id: string; resource?: LocatedResource }[] = [{ id: ROOT }];
    const seen = new Set([ROOT]);
    const excluded = (this.data.hidden[ROOT] ?? []).map((id) => JSON.parse(id) as string[]);
    let errors = 0;
    const enqueue = (id: string, resource?: LocatedResource) => {
      if (id === ROOT) return true;
      const parts = JSON.parse(id) as string[];
      if (excluded.some((prefix) => prefix.every((part, index) => parts[index] === part))) return false;
      if (!seen.has(id)) { seen.add(id); queue.push({ id, resource }); }
      return true;
    };
    for (let i = 0; i < queue.length; i++) {
      signal.throwIfAborted();
      const { id, resource } = queue[i];
      const targets: string[] = [];
      try {
        if (id === ROOT) {
          for (const target of this.data.rootIds) if (enqueue(target)) targets.push(target);
        } else {
          const located = resource ?? await this.locate(id);
          const { source, path, handle } = located;
          if (handle.name === '.git') continue;
          if (handle.kind === 'directory') {
            const hidden = new Set(this.data.hidden[id] ?? []);
            for await (const child of handle.values()) {
              signal.throwIfAborted();
              if (child.name === '.git') continue;
              const childPath = [...path, child.name], childId = nodeId(source.id, childPath);
              if (!hidden.has(childId) && enqueue(childId, { source, path: childPath, handle: child })) targets.push(childId);
            }
          } else if (this.data.links[id]?.length) await this.validate(id, handle);
          resources.set(id, located);
          for (const target of this.data.links[id] ?? []) if (enqueue(target)) targets.push(target);
        }
        edges.set(id, targets);
      } catch (error) {
        signal.throwIfAborted();
        if (isMissing(error)) { if (!this.moving.has(id)) this.markMissing(id); }
        else if (!(error instanceof HiddenResource)) errors++;
      }
      if (i % 100 === 99) await new Promise((resolve) => setTimeout(resolve, 0));
    }
    // Only a reachable origin may start a scope; never walk parent navigation.
    const selected = new Set<string>();
    const pending = seen.has(from) && (from === ROOT || resources.has(from)) ? [from] : [];
    const files: { node: StateNode; handle: LocalFile }[] = [];
    while (pending.length) {
      signal.throwIfAborted();
      const id = pending.pop()!;
      if (selected.has(id)) continue;
      selected.add(id);
      const resource = resources.get(id);
      // Images, video and audio have no text to search; a PDF may be text source.
      const kind = resource && mediaKind(resource.handle.name);
      if (resource?.handle.kind === 'file' && resource.handle.known !== 'media' && !imageFormat(resource.handle.name) && (!kind || kind === 'pdf')) {
        const { source, path, handle } = resource;
        // Unvalidated metadata stays out of the shared, validated node cache.
        files.push({ node: { id, sourceId: source.id, path, name: handle.name, kind: 'file',
          storage: source.storage ?? 'local', uri: source.uri! + (path.length ? '/' + path.map(encodeURIComponent).join('/') : '') }, handle });
      }
      for (const target of edges.get(id) ?? []) pending.push(target);
    }
    // Keep warm entries elsewhere in the active graph when switching search scopes.
    const retainedIds = [...resources].filter(([, resource]) => resource.handle.kind === 'file').map(([id]) => id);
    return { files, errors, retainedIds };
  }

  private async searchNodes(starts: string[], query: string, signal: AbortSignal,
    onProgress: (results: StateNode[], progress: SearchProgress) => void, resultLimit: number, includeFolders: boolean, readEditDates = true) {
    const queue: { id: string; resource?: LocatedResource }[] = [];
    const seen = new Set<string>();
    const results: StateNode[] = [];
    const progress: SearchProgress = { visited: 0, errors: 0, limited: false };
    const fold = (value: string) => value.normalize('NFC').toLocaleLowerCase();
    const structured = parseMetadataSearch(query);
    const needle = fold(structured.text);
    const filtersTags = structured.tags.length > 0 || structured.excludeTags.length > 0;
    const stateLimit = 20000;
    const excluded = (this.data.hidden[ROOT] ?? []).map((id) => JSON.parse(id) as string[]);
    function enqueue(id: string, resource?: LocatedResource) {
      if (id !== ROOT) {
        const parts = JSON.parse(id) as string[];
        if (excluded.some((prefix) => prefix.every((part, index) => parts[index] === part))) return true;
      }
      if (seen.has(id)) return true;
      if (queue.length >= stateLimit) { progress.limited = true; return false; }
      seen.add(id);
      queue.push({ id, resource });
      return true;
    }
    for (const id of starts) if (!enqueue(id)) break;

    const visit = async (id: string, resource?: LocatedResource) => {
      if (id === ROOT) {
        for (const target of this.data.rootIds) if (!enqueue(target)) break;
        return;
      }
      const { source, path, handle } = resource ?? await this.locate(id);
      const links = this.data.links[id] ?? [];
      const pathMatches = fold([source.handle.name, ...path].join('/')).includes(needle);
      let matches = (includeFolders || handle.kind === 'file') && pathMatches && (!filtersTags || handle.kind === 'file');
      if (handle.kind === 'file') {
        // Read only potential results and files whose outgoing links matter.
        // In particular, an unrelated GitHub blob must never delay a name search.
        if (!matches && !links.length && !filtersTags) return;
        await this.validate(id, handle);
        if (filtersTags && pathMatches) {
          const file = await handle.getFile();
          const format = this.format(id);
          if (!format) throw new HiddenResource('not a decodable text resource.');
          let text = '';
          for await (const chunk of decodedChunks(file, format)) text += chunk;
          const metadata = readDocumentMetadata(text);
          matches = metadataMatches(metadata, structured.tags, structured.excludeTags);
          if (matches) {
            const node = this.remember(source.id, path, handle);
            node.tags = metadata.tags;
          }
        }
      } else {
        const hidden = new Set(this.data.hidden[id] ?? []);
        for await (const child of handle.values()) {
          signal.throwIfAborted();
          if (child.name === '.git') continue;
          const childPath = [...path, child.name];
          const childId = nodeId(source.id, childPath);
          if (!hidden.has(childId) && !enqueue(childId, { source, path: childPath, handle: child })) break;
        }
      }
      signal.throwIfAborted();
      if (matches) {
        const node = filtersTags ? this.known.get(id) ?? this.remember(source.id, path, handle) : this.remember(source.id, path, handle);
        if (readEditDates && handle.kind === 'file') node.modified = handle instanceof GitHubFile
          ? await handle.repository.editedAt(handle.path) : handle instanceof CloudFile ? (await handle.stat()).modified : (await handle.getFile()).lastModified;
        results.push(node);
      }
      for (const target of links) if (!enqueue(target)) break;
    };

    for (let i = 0; i < queue.length; i++) {
      signal.throwIfAborted();
      if (results.length >= resultLimit) { progress.limited = true; break; }
      const { id, resource } = queue[i];
      try { await visit(id, resource); }
      catch (error) {
        if (isMissing(error)) { if (!this.moving.has(id)) this.markMissing(id); }
        else if (!(error instanceof HiddenResource)) progress.errors++;
      }
      signal.throwIfAborted();
      progress.visited++;
      if (progress.visited % 25 === 0 || (results.length === 1 && results[0].id === id)) {
        onProgress([...results], { ...progress });
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    signal.throwIfAborted();
    onProgress(results, progress);
  }

  /** The resource for a handle inside a connected source, without connecting anything. */
  async find(handle: LocalHandle, physicalParent?: LocalDirectory): Promise<StateNode | undefined> {
    // Canonicalize picker selections inside existing grants to prevent duplicate states/cycles.
    // Saved sources come first, so a session-only source never stands in for one in home.
    const sources = [...this.data.sources].sort((a, b) => Number(!!a.temporary) - Number(!!b.temporary));
    for (const source of sources) {
      try {
        if (await source.handle.isSameEntry(handle)) {
          if (physicalParent && !appOwned(source.storage)) source.physicalParent = physicalParent;
          return this.remember(source.id, [], handle);
        }
        if (source.handle.kind === 'directory') {
          const path = await source.handle.resolve(handle);
          if (path !== null) return this.remember(source.id, path, handle);
        }
      } catch { /* A revoked old grant must not prevent connecting a new source. */ }
    }
  }

  /** Whether a resource came only from a session-only source. */
  isTemporary(id: string) {
    if (id === ROOT) return false;
    const [sourceId] = JSON.parse(id) as string[];
    return !!this.data.sources.find((source) => source.id === sourceId)?.temporary;
  }

  /** Open a resource for this session only, outside home; `forget` its source to end access. */
  async openTemporary(handle: LocalHandle): Promise<StateNode> {
    const found = await this.find(handle);
    if (found) return found;
    const id = crypto.randomUUID();
    this.data.sources.push({ id, handle, storage: 'local', temporary: true,
      uri: `notework-local://${id}/${encodeURIComponent(handle.name)}` });
    return this.remember(id, [], handle);
  }

  async connect(handle: LocalHandle, from: string | null = ROOT,
    location?: AppLocation, physicalParent?: LocalDirectory): Promise<StateNode> {
    let node = await this.find(handle, physicalParent);
    // Adding a session-only resource to home keeps it.
    if (node && from === ROOT) {
      const source = this.data.sources.find((source) => source.id === node!.sourceId);
      if (source?.temporary) delete source.temporary;
    }
    if (!node) {
      const id = location?.id ?? crypto.randomUUID();
      this.data.sources.push({ id, handle, storage: location?.storage ?? 'local',
        uri: location?.uri ?? `notework-local://${id}/${encodeURIComponent(handle.name)}`,
        ...(physicalParent && !location ? { physicalParent } : {}) });
      node = this.remember(id, [], handle);
    }
    if (from !== null) this.link(from, node.id);
    return node;
  }

  /** Replace a missing graph resource with an explicitly selected machine resource. */
  reconnectMissing(id: string, handle: LocalHandle, physicalParent?: LocalDirectory) {
    const missing = this.missingNode(id);
    if (!missing) throw new Error('this resource is no longer marked missing.');
    if (missing.kind !== handle.kind) throw new Error(`choose a ${missing.kind} to reconnect ${missing.name}.`);
    const [oldSourceId, ...oldPath] = JSON.parse(id) as string[];
    let sourceId = oldSourceId;
    if (!oldPath.length) {
      const source = this.data.sources.find((item) => item.id === oldSourceId);
      if (!source) throw new Error('the original source record is unavailable.');
      source.handle = handle; source.storage = 'local'; source.github = undefined; source.cloud = undefined;
      source.uri = `notework-local://${source.id}/${encodeURIComponent(handle.name)}`;
      source.physicalParent = physicalParent;
    } else {
      sourceId = crypto.randomUUID();
      this.data.sources.push({ id: sourceId, handle, storage: 'local', physicalParent,
        uri: `notework-local://${sourceId}/${encodeURIComponent(handle.name)}` });
      const prefix = JSON.parse(id) as string[];
      const remap = (candidate: string) => {
        if (candidate === ROOT) return candidate;
        const parts = JSON.parse(candidate) as string[];
        return prefix.every((part, index) => parts[index] === part)
          ? nodeId(sourceId, parts.slice(prefix.length)) : candidate;
      };
      this.data.rootIds = this.data.rootIds.map(remap);
      for (const key of ['links', 'hidden'] as const) this.data[key] = Object.fromEntries(
        Object.entries(this.data[key]).map(([from, targets]) => [remap(from), targets.map(remap)]));
      this.data.formats = Object.fromEntries(Object.entries(this.data.formats ?? {}).map(([key, value]) => [remap(key), value]));
      this.data.wiki = Object.fromEntries(Object.entries(this.data.wiki ?? {}).map(([from, targets]) =>
        [remap(from), Object.fromEntries(Object.entries(targets).map(([token, target]) => [token, remap(target)]))]));
      this.link(nodeId(oldSourceId, oldPath.slice(0, -1)), nodeId(sourceId));
    }
    delete this.data.missing?.[id];
    this.known.delete(id); this.handles.delete(id); this.revision++;
    return this.remember(sourceId, [], handle);
  }

  link(from: string, to: string) {
    if (from === to) return;
    const list = from === ROOT ? this.data.rootIds : (this.data.links[from] ??= []);
    if (!list.includes(to)) list.push(to);
    this.data.hidden[from] = (this.data.hidden[from] ?? []).filter((id) => {
      if (id === to) return false;
      if (from !== ROOT) return true;
      // Explicitly reconnecting a child also enables its previously removed source.
      const prefix = JSON.parse(id) as string[];
      const parts = JSON.parse(to) as string[];
      return !prefix.every((part, index) => parts[index] === part);
    });
  }

  unlink(from: string, to: string) {
    if (from === ROOT) {
      this.forget(to);
      this.pruneDisconnectedSources();
      // A broader grant may still expose this physical subtree. Keep only its exclusion, never its caches or edges.
      const [sourceId, ...path] = JSON.parse(to) as string[];
      if (path.length && this.data.sources.some((source) => source.id === sourceId)) this.data.hidden[ROOT] = [...new Set([...(this.data.hidden[ROOT] ?? []), to])];
    }
    else this.data.links[from] = (this.data.links[from] ?? []).filter((id) => id !== to);
  }

  setChildVisible(from: string, to: string, visible: boolean) {
    const hidden = new Set(this.data.hidden[from] ?? []);
    if (visible) hidden.delete(to); else { hidden.add(to); this.unlink(from, to); }
    this.data.hidden[from] = [...hidden];
  }
}

export interface SearchProgress { visited: number; errors: number; limited: boolean }
