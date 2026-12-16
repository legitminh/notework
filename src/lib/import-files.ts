// Copy files into a Notework folder: files dropped from the system file manager (native
// app only), or files and folders picked in the system's own file dialog (every platform).
// The originals stay as they are. The Rust shell reads only what the person dropped, and a
// picked file is read only through the File the dialog returned. The copies are written
// through the destination folder's own handle, so every storage source works alike.
import type { LocalFile, LocalHandle } from './filesystem';
import { listDropped, readDropped, type NativeEntry } from './native-fs';
import { appBucket } from './create-asset';
import { writeResourceContent } from './resource-content';
import { saveWorkspace } from './persistence';
import { requireWrite, validFilename } from './wiki';
import { withGitHubRepositories } from './github/repository';
import { ROOT, nodeId, type StateNode, type Storage, type Workspace } from './workspace';
import { shownByName } from './media';
import { inspectTextFile } from './text-resource';

/** A file or folder to copy, from a drop or from the system file dialog. */
export interface ImportItem {
  name: string;
  kind: 'file' | 'directory';
  /** Whether the file decodes as text; folders are always false. */
  text: boolean;
  children(): Promise<ImportItem[]>;
  bytes(): Promise<Uint8Array>;
}

/** An item dropped onto the native app's window. */
export const droppedItem = (entry: NativeEntry): ImportItem => ({
  name: entry.name, kind: entry.kind, text: entry.text,
  children: async () => (await listDropped(entry.path)).map(droppedItem),
  bytes: async () => new Uint8Array(await readDropped(entry.path))
});

/**
 * Items picked in the system file dialog. A folder pick lists every file below it with its
 * `webkitRelativePath`; the folders are rebuilt from those paths. Hidden names inside a picked
 * folder are left out, as with a dropped folder.
 */
export async function pickedItems(files: File[]): Promise<ImportItem[]> {
  type Folder = { name: string; folders: Map<string, Folder>; files: File[] };
  const top: Folder = { name: '', folders: new Map(), files: [] };
  for (const file of files) {
    const parts = (file.webkitRelativePath || file.name).split('/').filter(Boolean);
    if (parts.slice(1).some((part) => part.startsWith('.'))) continue;
    let folder = top;
    for (const part of parts.slice(0, -1)) {
      let next = folder.folders.get(part);
      if (!next) folder.folders.set(part, next = { name: part, folders: new Map(), files: [] });
      folder = next;
    }
    folder.files.push(file);
  }
  const fileItem = async (file: File): Promise<ImportItem> => ({
    name: file.name, kind: 'file',
    // Media is recognized by name; only other files need their bytes checked.
    text: !shownByName(file.name) && !!await inspectTextFile(file).catch(() => null),
    children: async () => [],
    bytes: async () => new Uint8Array(await file.arrayBuffer())
  });
  const folderItem = (folder: Folder): ImportItem => ({
    name: folder.name, kind: 'directory', text: false,
    children: async () => [...[...folder.folders.values()].map(folderItem), ...await Promise.all(folder.files.map(fileItem))],
    bytes: async () => { throw new TypeError('a folder has no contents to read.'); }
  });
  return [...[...top.folders.values()].map(folderItem), ...await Promise.all(top.files.map(fileItem))];
}

export interface ImportResult {
  /** Names of the copies in the destination, after renaming any that collided. */
  copied: string[];
  renamed: number;
  /** Files Notework cannot show (neither text nor supported media). */
  skipped: number;
}

const fold = (name: string) => name.toLowerCase();

/** Whether Notework can show a dropped item. `.git` metadata is never copied. */
export const importable = (item: ImportItem) =>
  item.name.toLowerCase() !== '.git' && (item.kind === 'directory' || item.text || shownByName(item.name));

/** A valid Notework name: square brackets would break wiki links, so they become parentheses. */
function cleanName(name: string) {
  const clean = name.replace(/[\x00-\x1f]/g, '').replace(/\[/g, '(').replace(/\]/g, ')').trim();
  return validFilename(clean) ? clean : 'imported item';
}

/** Keep both items on a collision, numbering the new one like a file manager: `notes 2.md`. */
export function freeName(name: string, kind: 'file' | 'directory', taken: Set<string>) {
  if (!taken.has(fold(name))) return name;
  const dot = kind === 'file' ? name.lastIndexOf('.') : -1;
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let number = 2; ; number++) {
    const suffix = ` ${number}${extension}`;
    const candidate = stem.slice(0, 255 - suffix.length) + suffix;
    if (!taken.has(fold(candidate))) return candidate;
  }
}

async function copyItem(directory: FileSystemDirectoryHandle, item: ImportItem, name: string, storage: Storage): Promise<number> {
  if (item.kind === 'directory') {
    const folder = await directory.getDirectoryHandle(name, { create: true });
    let skipped = 0;
    // Distinct names can become the same one once cleaned; keep every file.
    const taken = new Set<string>();
    for (const child of await item.children()) {
      if (!importable(child)) { skipped += child.kind === 'file' ? 1 : 0; continue; }
      const childName = freeName(cleanName(child.name), child.kind, taken);
      taken.add(fold(childName));
      skipped += await copyItem(folder, child, childName, storage);
    }
    return skipped;
  }
  const file = await directory.getFileHandle(name, { create: true });
  await writeResourceContent(file as unknown as LocalFile, storage, [await item.bytes()]);
  return 0;
}

/**
 * Copy items into `target`, or to home when it is null. Call only from the drop or pick
 * itself or from the person allowing write access to a computer folder.
 */
export function importItems(workspace: Workspace, target: StateNode | null, items: ImportItem[]) {
  const repository = target ? workspace.github(target.sourceId) : undefined;
  return withGitHubRepositories([repository], () => importInternal(workspace, target, items));
}

async function importInternal(workspace: Workspace, target: StateNode | null, items: ImportItem[]): Promise<ImportResult> {
  const result: ImportResult = { copied: [], renamed: 0, skipped: items.filter((item) => !importable(item)).length };
  const wanted = items.filter(importable);
  if (!wanted.length) return result;
  if (!target) {
    const taken = new Set((await workspace.reachable(ROOT)).nodes.map((node) => fold(node.name)));
    for (const item of wanted) {
      const clean = cleanName(item.name);
      const name = freeName(clean, item.kind, taken);
      taken.add(fold(name));
      // Each item at home gets its own folder in native storage, like a new resource.
      const bucket = await appBucket();
      try {
        result.skipped += await copyItem(bucket.directory, item, name, bucket.location(name).storage);
        const handle = item.kind === 'directory'
          ? await bucket.directory.getDirectoryHandle(name)
          : await bucket.directory.getFileHandle(name);
        await workspace.connect(handle as unknown as LocalHandle, ROOT, bucket.location(name));
      } catch (error) {
        await bucket.discard().catch(() => {});
        throw error;
      }
      if (name !== clean) result.renamed++;
      result.copied.push(name);
    }
    await saveWorkspace(workspace.data);
    return result;
  }

  const selected = workspace.cachedHandle(target.id);
  if (target.storage === 'local') {
    if (!selected || selected.kind !== 'directory') throw new Error('reopen this folder before copying files into it.');
    await requireWrite(selected as unknown as FileSystemDirectoryHandle);
  }
  if ((await workspace.node(target.id)).kind !== 'directory') throw new Error('copy files into a folder.');
  const directory = await workspace.handle(target.id) as unknown as FileSystemDirectoryHandle;
  if (target.storage === 'browser') {
    const path = await (await navigator.storage.getDirectory()).resolve(directory);
    if (!path || path[0] !== 'notework' || path[1] !== 'documents') throw new Error('only app-owned browser folders can be changed.');
  }
  const taken = new Set<string>();
  // Hidden entries count too, so an existing file is never overwritten.
  for await (const entry of directory.values()) taken.add(fold(entry.name));
  const checkpoint = repository(workspace, target)?.checkpoint();
  const created: string[] = [];
  try {
    for (const item of wanted) {
      const clean = cleanName(item.name);
      const name = freeName(clean, item.kind, taken);
      taken.add(fold(name));
      created.push(name);
      result.skipped += await copyItem(directory, item, name, target.storage);
      if (name !== clean) result.renamed++;
      result.copied.push(name);
    }
    const repo = repository(workspace, target);
    if (repo && checkpoint) await repo.commit(checkpoint, `import: ${result.copied.join(', ')}`);
    // Make the copies known so the folder shows them right away.
    for (const name of result.copied) await workspace.node(nodeId(target.sourceId, [...target.path, name])).catch(() => {});
    await saveWorkspace(workspace.data);
    return result;
  } catch (error) {
    const repo = repository(workspace, target);
    if (repo && checkpoint) repo.restore(checkpoint);
    else for (const name of created) await directory.removeEntry(name, { recursive: true }).catch(() => {});
    throw error;
  }
}

const repository = (workspace: Workspace, target: StateNode) => workspace.github(target.sourceId);
