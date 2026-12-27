// Cloud drive logins, listings and cached file contents, kept in this browser's IndexedDB.
// Tokens go only to their provider and the login relay.
import type { CloudProvider } from './providers';

export interface CloudItem {
  id: string;
  name: string;
  /** The containing folder's id; null for the linked root. */
  parent: string | null;
  folder: boolean;
  /** Changes whenever the contents change, and only then. */
  version: string;
  size: number;
  modified: number;
  /** A Google file: Docs are read as Notework text; Sheets, Slides and Drawings as a PDF that Google makes. It cannot be written or copied back. */
  exported?: 'text' | 'pdf';
}
/** `format` is the listing's version; an older one is listed again in full. */
export interface CloudSnapshot { rootName: string; cursor: string; items: CloudItem[]; format?: number }
export interface CloudAccount {
  provider: CloudProvider;
  id: string;
  /** Email address or user name, shown in settings. */
  name: string;
  token: string;
  expiresAt: number;
  refreshToken?: string;
  /** The OAuth client the login belongs to; a renewal must use the same one. */
  clientId: string;
}

let database: Promise<IDBDatabase> | undefined;
function db() {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('notework-cloud', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('data');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { database = undefined; reject(request.error); };
  });
}

async function get<T>(key: string): Promise<T | undefined> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const request = database.transaction('data').objectStore('data').get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function put(key: string, value?: unknown) {
  const database = await db();
  return new Promise<void>((resolve, reject) => {
    const tx = database.transaction('data', 'readwrite');
    if (value === undefined) tx.objectStore('data').delete(key);
    else tx.objectStore('data').put(value, key);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('could not save cloud drive data in this browser.'));
  });
}

async function removePrefix(prefixes: string[], keys: string[] = []) {
  const database = await db();
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction('data', 'readwrite');
    const store = tx.objectStore('data');
    for (const key of keys) store.delete(key);
    for (const prefix of prefixes) {
      const cursor = store.openKeyCursor(IDBKeyRange.bound(prefix, prefix + '￿'));
      cursor.onsuccess = () => { if (cursor.result) { store.delete(cursor.result.primaryKey); cursor.result.continue(); } };
    }
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}

export const readAccount = (provider: CloudProvider) => get<CloudAccount>(`account:${provider}`);
export const storeAccount = (provider: CloudProvider, account?: CloudAccount) => put(`account:${provider}`, account);
export const readSnapshot = (id: string) => get<CloudSnapshot>(`snapshot:${id}`);
export const storeSnapshot = (id: string, snapshot: CloudSnapshot) => put(`snapshot:${id}`, snapshot);
/** The cached copy, read into memory: a stored blob whose data was lost fails here, and callers fetch the file again. */
export const readBlob = async (id: string, item: string, version: string) => {
  const blob = await get<Blob>(`blob:${id}:${item}:${version}`);
  return blob && new Blob([await blob.arrayBuffer()], { type: blob.type });
};
/** Keep only the newest cached version of each file. */
export async function storeBlob(id: string, item: string, version: string, blob: Blob) {
  await removePrefix([`blob:${id}:${item}:`]);
  await put(`blob:${id}:${item}:${version}`, blob);
}
export const clearDrive = (id: string) => removePrefix([`blob:${id}:`], [`snapshot:${id}`]);
