// A linked Google Drive or OneDrive folder, shown as an ordinary folder. The listing is
// kept in IndexedDB and brought up to date with the provider's change feed; file
// contents download on first read and stay cached. Writes go straight to the provider
// and are refused when the file changed there since this app last read it.
import type { LocalDirectory, LocalFile, LocalHandle } from '../filesystem';
import { CloudApiError, CloudChanged, driveApi, type DriveApi } from './api';
import { editGoogleDoc, type EditableDoc } from './google-docs-edit';
import { viewedMedia } from '../media';
import { providerLabel, type CloudConnection } from './providers';
import { readBlob, readSnapshot, storeBlob, storeSnapshot, type CloudItem, type CloudSnapshot } from './storage';

/** 2: Google Sheets, Slides and Drawings are listed as PDFs. 3: Google Docs are listed as .ntw text. */
const LISTING = 3;
const missing = () => new DOMException('the cloud item is no longer present.', 'NotFoundError');
const wrongKind = () => new DOMException('a different kind of cloud item has this name.', 'TypeMismatchError');
const validName = (name: string) => {
  if (!name || name === '.' || name === '..' || /[/\\\x00]/.test(name)) throw new TypeError('choose a valid item name.');
  return name;
};
/** Git metadata is never shown, like in every other source. */
const hidden = (item: CloudItem) => item.name.toLowerCase() === '.git';

/** A Google Doc as this app last read it. */
interface DocState { version: string; text: string; modified: number; doc?: EditableDoc; readOnly?: string; /** When it was read. */ read: number }
/** How long a document stays read-only before asking again, in case access was given meanwhile. */
const ASK_AGAIN = 60_000;

export class CloudDrive {
  readonly root: CloudDirectory;
  private api: DriveApi;
  private items = new Map<string, CloudItem>();
  private index?: Map<string, Map<string, CloudItem>>;
  private cursor = '';
  /** The saved listing was made by an older Notework, which left some files out. */
  private outdated = false;
  private rootName: string;
  private syncing?: Promise<boolean>;
  private reads = new Map<string, Promise<Blob>>();
  /** The version of each file this app last read or wrote. A save over any other version is refused. */
  private seen = new Map<string, string>();
  private docs = new Map<string, DocState>();
  private docReads = new Map<string, Promise<DocState>>();
  private closed = false;

  constructor(readonly id: string, readonly connection: CloudConnection, snapshot?: CloudSnapshot) {
    this.api = driveApi(connection);
    this.rootName = connection.name;
    this.root = new CloudDirectory(this, connection.rootId);
    if (snapshot) this.install(snapshot);
  }

  get label() { return providerLabel(this.connection.provider); }
  get ready() { return !!this.cursor; }

  static async restore(id: string, connection: CloudConnection) {
    return new CloudDrive(id, connection, await readSnapshot(id).catch(() => undefined));
  }

  /** Link a folder: list everything below it before it appears at home. */
  static async connect(id: string, connection: CloudConnection) {
    const drive = new CloudDrive(id, connection);
    await drive.sync();
    return drive;
  }

  disconnect() { this.closed = true; this.items.clear(); this.reads.clear(); this.seen.clear(); this.docs.clear(); this.index = undefined; this.cursor = ''; }

  private install(snapshot: CloudSnapshot) {
    this.items = new Map(snapshot.items.map((item) => [item.id, item]));
    this.cursor = snapshot.cursor;
    this.outdated = this.connection.provider === 'google' && snapshot.format !== LISTING;
    this.rootName = snapshot.rootName || this.rootName;
    this.index = undefined;
  }

  private snapshot(): CloudSnapshot { return { rootName: this.rootName, cursor: this.cursor, items: [...this.items.values()], format: this.outdated ? undefined : LISTING }; }
  private persist() { return storeSnapshot(this.id, this.snapshot()).catch(() => {}); }

  /** Bring the listing up to date. Returns whether anything changed. */
  sync() {
    if (this.closed) return Promise.resolve(false);
    if (!navigator.onLine) return Promise.reject(new Error(`${this.label} is offline. cached files stay readable until you reconnect.`));
    return this.syncing ??= (this.cursor && !this.outdated ? this.incremental() : this.full()).finally(() => { this.syncing = undefined; });
  }

  private async full() {
    // Take the cursor first so nothing that changes during the listing is missed.
    const cursor = await this.api.startCursor(this.connection.rootId);
    const root = await this.api.item(this.connection.rootId);
    const items = await this.tree(this.connection.rootId);
    if (this.closed) return false;
    this.install({ rootName: root.name || this.rootName, cursor, items: [...items.values()], format: LISTING });
    await this.persist();
    return true;
  }

  private async tree(folder: string, into = new Map<string, CloudItem>()) {
    const queue = [folder];
    // A few folders at a time keeps large drives quick without tripping rate limits.
    while (queue.length) {
      const batch = queue.splice(0, 4);
      for (const children of await Promise.all(batch.map((id) => this.api.children(id)))) {
        for (const item of children) {
          into.set(item.id, item);
          if (item.folder) queue.push(item.id);
        }
      }
    }
    return into;
  }

  private async incremental() {
    const changes = await this.api.changes(this.cursor, this.connection.rootId);
    if (this.closed) return false;
    if (changes.reset) { this.cursor = ''; return this.full(); }
    let changed = false;
    for (const id of changes.removed) changed = this.forget(id) || changed;
    // Parents can arrive after their children. Place what we can until nothing moves.
    let pending = changes.items.filter((item) => item.id !== this.connection.rootId);
    const arrived: CloudItem[] = [];
    for (let progress = true; progress && pending.length;) {
      progress = false;
      pending = pending.filter((item) => {
        if (item.parent !== this.connection.rootId && !this.items.get(item.parent ?? '')?.folder) return true;
        if (!this.items.has(item.id)) arrived.push(item);
        const before = this.items.get(item.id);
        if (!before || JSON.stringify(before) !== JSON.stringify(item)) { this.items.set(item.id, item); changed = true; }
        progress = true;
        return false;
      });
    }
    // Whatever is left now lives outside the linked folder.
    for (const item of pending) changed = this.forget(item.id) || changed;
    // A folder moved in from elsewhere brings children the change feed does not list.
    for (const item of arrived) if (item.folder) { await this.tree(item.id, this.items); changed = true; }
    this.cursor = changes.cursor;
    if (changed) this.index = undefined;
    await this.persist();
    return changed;
  }

  private forget(id: string) {
    if (!this.items.has(id)) return false;
    const doomed = new Set([id]);
    for (let grew = true; grew;) {
      grew = false;
      for (const item of this.items.values()) if (item.parent && doomed.has(item.parent) && !doomed.has(item.id)) { doomed.add(item.id); grew = true; }
    }
    for (const item of doomed) { this.items.delete(item); this.seen.delete(item); }
    this.index = undefined;
    return true;
  }

  private async ensure() {
    if (!this.cursor) await this.sync();
  }

  private children(folder: string) {
    if (!this.index) {
      this.index = new Map();
      for (const item of this.items.values()) {
        if (!item.parent || hidden(item)) continue;
        let names = this.index.get(item.parent);
        if (!names) this.index.set(item.parent, names = new Map());
        // Google Drive allows several items with one name. Show the most recently changed one.
        const other = names.get(item.name);
        if (!other || (other.folder === item.folder ? other.modified < item.modified : item.folder)) names.set(item.name, item);
      }
    }
    return this.index.get(folder) ?? new Map<string, CloudItem>();
  }

  item(id: string) {
    if (id === this.connection.rootId) return { id, name: this.rootName, parent: null, folder: true, version: '', size: 0, modified: 0 } satisfies CloudItem;
    return this.items.get(id);
  }

  async list(folder: string) {
    await this.ensure();
    if (!this.item(folder)?.folder) throw missing();
    return [...this.children(folder).values()];
  }

  async child(folder: string, name: string) {
    await this.ensure();
    if (!this.item(folder)?.folder) throw missing();
    return this.children(folder).get(name);
  }

  /** Path from `ancestor` down to `id`, or null when `id` is not inside it. */
  path(ancestor: string, id: string) {
    const parts: string[] = [];
    for (let item = this.item(id); item; item = item.parent ? this.item(item.parent) : undefined) {
      if (item.id === ancestor) return parts.reverse();
      parts.push(item.name);
    }
    return null;
  }

  async file(id: string) {
    await this.ensure();
    const item = this.item(id);
    if (!item || item.folder) throw missing();
    if (item.exported === 'text') {
      const { text, modified } = await this.document(item);
      return new File([text], item.name, { lastModified: modified, type: 'text/plain' });
    }
    const blob = await this.contents(item);
    this.seen.set(id, item.version);
    // One version always has the same identity, so editors can tell an outside change.
    return new File([blob], item.name, { lastModified: item.modified });
  }

  /** Why a file cannot be saved here, as far as it is known. */
  readOnly(id: string) {
    const exported = this.item(id)?.exported;
    return exported === 'pdf' ? 'this is a Google file. edit it on Google Drive.' : exported ? this.docs.get(id)?.readOnly : undefined;
  }

  /** A Google Doc's text. It keeps its date while the text stays the same, so an open editor is told only about real changes. */
  private document(item: CloudItem, again = false): Promise<DocState> {
    const known = this.docs.get(item.id);
    if (!again && known?.version === item.version && (known.doc || Date.now() - known.read < ASK_AGAIN)) return Promise.resolve(known);
    const reading = !again && this.docReads.get(item.id);
    if (reading) return reading;
    const read = (async () => {
      let next: DocState;
      try {
        const { text, doc, readOnly } = await this.api.document!(item);
        const last = this.docs.get(item.id);
        // A save finished while this was being read, so this may be the document from before it.
        if (!again && last && last !== known) return last;
        next = { version: item.version, text, doc, readOnly, read: Date.now(), modified: last?.text === text ? last.modified : Math.max(item.modified, (last?.modified ?? 0) + 1) };
        await storeBlob(this.id, item.id, item.version, new Blob([text], { type: 'text/plain' })).catch(() => {});
      } catch (error) {
        const cached = !again && await readBlob(this.id, item.id, item.version).catch(() => undefined);
        if (!cached || error instanceof CloudApiError) throw error;
        return { version: '', text: await cached.text(), modified: known?.modified ?? item.modified, read: Date.now() };
      }
      this.docs.set(item.id, next);
      return next;
    })().finally(() => { if (this.docReads.get(item.id) === read) this.docReads.delete(item.id); });
    this.docReads.set(item.id, read);
    return read;
  }

  /** Save text over a Google Doc by sending only what changed, if the document is still the one that was read. */
  private async writeDocument(item: CloudItem, text: string) {
    const changed = () => new CloudChanged(this.connection.provider, item.name);
    let state = this.docs.get(item.id) ?? await this.document(item);
    for (let attempt = 0; ; attempt++) {
      if (state.readOnly) throw new Error(state.readOnly);
      if (!state.doc) throw new Error(`${this.label} is offline. cached files stay readable until you reconnect.`);
      const requests = editGoogleDoc(state.doc, text);
      if (!requests.length) return;
      let revision: string | undefined;
      try { revision = await this.api.editDocument!(item.id, state.doc.revision, requests); }
      catch (error) {
        if (!(error instanceof CloudApiError && error.status === 400)) throw error;
        // Refused, with nothing applied: either the document is newer, or Google does not allow the edit.
        const before = state.doc.revision;
        const { text: read } = state;
        state = await this.document(item, true);
        if (state.doc?.revision === before || attempt > 1) throw new Error('Google Docs refused this edit, so nothing was changed. undo the last change, or make it in Google Docs.');
        if (state.text === read || (state.doc && !editGoogleDoc(state.doc, text).length)) continue;
        throw changed();
      }
      const saved = await this.document(item, true);
      // Someone else's change arrived right after this save. Saving again would undo it.
      if (saved.doc && revision && saved.doc.revision !== revision && editGoogleDoc(saved.doc, text).length) throw changed();
      return;
    }
  }

  /** Put a Notework text file with the same words where a Google Doc is, and move the document to the drive's trash. */
  async convertDocument(id: string) {
    await this.ensure();
    const item = this.item(id);
    if (!item?.parent || item.exported !== 'text') throw missing();
    if ([...this.items.values()].some((other) => other.id !== id && other.parent === item.parent && other.name === item.name)) throw new Error(`another file here is already named “${item.name}”. rename it first.`);
    const { text } = await this.document(item, true);
    const blob = new Blob([text], { type: 'text/plain' });
    const file = await this.api.createFile(item.parent, item.name, blob);
    try { await this.api.remove(id); }
    catch (error) { await this.api.remove(file.id).catch(() => {}); throw error; }
    this.forget(id); this.docs.delete(id);
    return this.record(file, blob);
  }

  /** Whether an item is, or a folder holds, a Google file. Copying one and removing the original would replace it with an exported copy. */
  holdsExported(id: string) {
    if (this.item(id)?.exported) return true;
    return [...this.items.values()].some((item) => item.exported && this.path(id, item.id) !== null);
  }

  /** Whether this service's file versions can be read here. */
  get keepsVersions() { return !!this.api.versions; }
  versions(id: string) { return this.api.versions!(id); }
  /** A file's bytes in one version. The newest is read like the file itself. */
  contentAt(id: string, version: string) {
    const item = this.item(id);
    return item?.version === version ? this.contents(item) : this.api.downloadVersion!(id, version);
  }

  private contents(item: CloudItem) {
    const key = `${item.id}:${item.version}`;
    let read = this.reads.get(key);
    if (!read) {
      read = (async () => {
        const cached = await readBlob(this.id, item.id, item.version).catch(() => undefined);
        if (cached) return cached;
        const blob = await this.api.download(item);
        await storeBlob(this.id, item.id, item.version, blob).catch(() => {});
        return blob;
      })().catch((error) => { this.reads.delete(key); throw error; });
      if (this.reads.size >= 32) this.reads.delete(this.reads.keys().next().value!);
      this.reads.set(key, read);
    }
    return read;
  }

  private record(item: CloudItem, blob?: Blob) {
    this.items.set(item.id, item);
    this.index = undefined;
    if (!item.folder) this.seen.set(item.id, item.version);
    if (blob) {
      this.reads.set(`${item.id}:${item.version}`, Promise.resolve(blob));
      void storeBlob(this.id, item.id, item.version, blob).catch(() => {});
    }
    void this.persist();
    return item;
  }

  async write(id: string, blob: Blob) {
    const item = this.item(id);
    if (!item || item.folder) throw missing();
    if (item.exported === 'text') return this.writeDocument(item, await blob.text());
    if (item.exported) throw new Error(this.readOnly(id));
    // Compare against what this app read, not a newer listing that arrived since.
    const saved = await this.api.upload({ ...item, version: this.seen.get(id) ?? item.version }, blob);
    this.record(saved, blob);
  }

  async create(folder: string, name: string, kind: 'file' | 'directory') {
    validName(name);
    const existing = await this.child(folder, name);
    if (existing) return existing;
    const item = kind === 'directory' ? await this.api.createFolder(folder, name) : await this.api.createFile(folder, name, new Blob());
    return this.record(item);
  }

  async remove(folder: string, name: string, recursive: boolean) {
    const item = await this.child(folder, name);
    if (!item) throw missing();
    if (item.folder && !recursive && this.children(item.id).size) throw new DOMException('the folder is not empty.', 'InvalidModificationError');
    await this.api.remove(item.id).catch((error) => { if (!(error instanceof CloudApiError && error.status === 404)) throw error; });
    this.forget(item.id);
    void this.persist();
  }
}

abstract class CloudHandle {
  abstract readonly kind: 'file' | 'directory';
  constructor(readonly drive: CloudDrive, readonly id: string) {}
  get name() { return this.drive.item(this.id)?.name ?? ''; }
  async isSameEntry(other: LocalHandle) {
    return other instanceof CloudHandle && other.drive.id === this.drive.id && other.id === this.id && other.kind === this.kind;
  }
  async queryPermission(): Promise<PermissionState> { return 'granted'; }
  async requestPermission(): Promise<PermissionState> { return 'granted'; }
}

export class CloudFile extends CloudHandle implements LocalFile {
  readonly kind = 'file';
  /** Known without reading, so listing a folder does not download every PDF, video and Google Doc in it. */
  get known() { return this.googleDoc ? 'text' : viewedMedia(this.name) ? 'media' : undefined; }
  /** A Google Doc: shown as text, and saved by sending only the edits. */
  get googleDoc() { return this.drive.item(this.id)?.exported === 'text'; }
  get readOnly() { return this.drive.readOnly(this.id); }
  getFile() { return this.drive.file(this.id); }
  async stat() {
    const item = this.drive.item(this.id);
    if (!item) throw missing();
    return { size: item.size, modified: item.modified };
  }
  async createWritable() {
    const parts: BlobPart[] = [];
    const stream = new WritableStream<BlobPart>({
      write: (chunk) => { parts.push(chunk); },
      close: () => this.drive.write(this.id, new Blob(parts))
    });
    let writer: WritableStreamDefaultWriter<BlobPart> | undefined;
    const direct = () => writer ??= stream.getWriter();
    return Object.assign(stream, {
      write: (chunk: BlobPart) => direct().write(chunk),
      close: () => direct().close(),
      abort: (error?: unknown) => direct().abort(error)
    });
  }
}

export class CloudDirectory extends CloudHandle implements LocalDirectory {
  readonly kind = 'directory';
  get name() { return this.drive.item(this.id)?.name ?? this.drive.connection.name; }
  async *values(): AsyncIterableIterator<LocalHandle> {
    for (const item of await this.drive.list(this.id)) yield item.folder ? new CloudDirectory(this.drive, item.id) : new CloudFile(this.drive, item.id);
  }
  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    const item = await this.drive.child(this.id, name);
    if (item && !item.folder) throw wrongKind();
    if (!item && !options?.create) throw missing();
    return new CloudDirectory(this.drive, (item ?? await this.drive.create(this.id, name, 'directory')).id);
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    const item = await this.drive.child(this.id, name);
    if (item?.folder) throw wrongKind();
    if (!item && !options?.create) throw missing();
    return new CloudFile(this.drive, (item ?? await this.drive.create(this.id, name, 'file')).id);
  }
  async removeEntry(name: string, options?: { recursive?: boolean }) {
    await this.drive.remove(this.id, name, options?.recursive ?? false);
  }
  async resolve(handle: LocalHandle) {
    if (!(handle instanceof CloudHandle) || handle.drive.id !== this.drive.id) return null;
    return this.drive.path(this.id, handle.id);
  }
}
