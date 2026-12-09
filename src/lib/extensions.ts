import { unzipSync, strFromU8 } from 'fflate';
import { isNativeApp } from './native-fs';

const PUBLIC_KEY = 'MCowBQYDK2VwAyEAWr6SbxMPVZ+nmfvPnMDDRcO38ZcZgMqGCOJBOliKExs=';
const EXTENSION = '.notework-extension';

export interface ExtensionManifest {
  schema: 1; id: string; name: string; version: string; description: string;
  fileExtensions: string[]; entry: string; capabilities: string[]; renderModes?: string[];
  engines?: string[]; fonts?: string[]; files: Record<string, string>;
}
export interface InstalledExtension { manifest: ExtensionManifest; source: 'managed' | 'symlink' | 'browser'; path?: string }

interface TauriInternals { invoke<T>(command: string, args?: unknown, options?: { headers?: Record<string, string> }): Promise<T> }
const invoke = <T>(command: string, args?: unknown, options?: { headers?: Record<string, string> }) =>
  (window as unknown as { __TAURI_INTERNALS__: TauriInternals }).__TAURI_INTERNALS__.invoke<T>(command, args, options);
const bytes = (base64: string) => Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
const hex = (value: ArrayBuffer) => [...new Uint8Array(value)].map((part) => part.toString(16).padStart(2, '0')).join('');

export async function inspectExtension(data: Uint8Array) {
  const files = unzipSync(data);
  const manifestBytes = files['extension.json'];
  const signature = files['signature.ed25519'];
  if (!manifestBytes || !signature) throw new Error('the extension is missing its signed manifest.');
  const manifest = JSON.parse(strFromU8(manifestBytes)) as ExtensionManifest;
  if (manifest.schema !== 1 || !/^[a-z][a-z0-9-]*$/.test(manifest.id) || !manifest.fileExtensions?.length)
    throw new Error('the extension manifest is not supported.');
  const key = await crypto.subtle.importKey('spki', bytes(PUBLIC_KEY), { name: 'Ed25519' }, false, ['verify']);
  if (!await crypto.subtle.verify('Ed25519', key, bytes(strFromU8(signature).trim()), manifestBytes))
    throw new Error('the extension signature is not verified.');
  for (const [name, expected] of Object.entries(manifest.files)) {
    if (!files[name] || hex(await crypto.subtle.digest('SHA-256', files[name])) !== expected)
      throw new Error(`the verified extension file “${name}” was changed.`);
  }
  return { manifest, files };
}

async function browserFolder(create = false) {
  const root = await navigator.storage.getDirectory();
  const app = await root.getDirectoryHandle('notework', { create });
  return app.getDirectoryHandle('extensions', { create });
}

export async function installExtension(file: File) {
  const data = new Uint8Array(await file.arrayBuffer());
  const { manifest } = await inspectExtension(data);
  if (isNativeApp()) await invoke('extension_install', data);
  else {
    const folder = await browserFolder(true);
    const target = await folder.getFileHandle(`${manifest.id}${EXTENSION}`, { create: true });
    const writer = await target.createWritable();
    await writer.write(data); await writer.close();
  }
  return manifest;
}

export async function linkNativeExtension(path: string) {
  return invoke<ExtensionManifest>('extension_link', { path });
}

export async function installedExtensions(): Promise<InstalledExtension[]> {
  if (isNativeApp()) return invoke('extension_list');
  const result: InstalledExtension[] = [];
  let folder: FileSystemDirectoryHandle;
  try { folder = await browserFolder(); } catch { return result; }
  for await (const [name, handle] of folder.entries()) {
    if (handle.kind !== 'file' || !name.endsWith(EXTENSION)) continue;
    try {
      const { manifest } = await inspectExtension(new Uint8Array(await (await handle.getFile()).arrayBuffer()));
      result.push({ manifest, source: 'browser' });
    } catch { /* Invalid files are inert and never loaded. */ }
  }
  return result;
}

export async function removeExtension(id: string) {
  if (isNativeApp()) await invoke('extension_remove', { id });
  else await (await browserFolder()).removeEntry(`${id}${EXTENSION}`);
}

export const revealExtensions = () => isNativeApp() ? invoke<void>('extension_reveal') : Promise.resolve();

export async function loadExtensionFor(name: string) {
  const extension = (await installedExtensions()).find(({ manifest }) => manifest.fileExtensions.some((suffix) => name.toLowerCase().endsWith(`.${suffix.toLowerCase()}`)));
  if (!extension) return undefined;
  let data: Uint8Array;
  if (isNativeApp()) data = new Uint8Array(await invoke<ArrayBuffer>('extension_read', { id: extension.manifest.id }));
  else {
    const file = await (await (await browserFolder()).getFileHandle(`${extension.manifest.id}${EXTENSION}`)).getFile();
    data = new Uint8Array(await file.arrayBuffer());
  }
  return inspectExtension(data);
}

export interface TypstRuntime {
  activate(assets: Record<string, Uint8Array>): Promise<void>;
  render(source: string): Promise<{ svg: string; diagnostics: { severity: 'error' | 'warning'; message: string; from?: number; to?: number; start?: number; end?: number }[] }>;
  highlightRules(): Record<string, string>;
}

export async function activateExtensionFor(name: string) {
  const installed = await loadExtensionFor(name);
  if (!installed) return undefined;
  const entry = installed.files[installed.manifest.entry];
  if (!entry) throw new Error('the verified extension entry is missing.');
  const url = URL.createObjectURL(new Blob([entry], { type: 'text/javascript' }));
  try {
    const runtime = await import(/* @vite-ignore */ url) as TypstRuntime;
    const assets = Object.fromEntries(Object.entries(installed.files).filter(([name]) => name !== installed.manifest.entry && name !== 'extension.json' && name !== 'signature.ed25519'));
    await runtime.activate(assets);
    return { manifest: installed.manifest, runtime, release: () => URL.revokeObjectURL(url) };
  } catch (error) { URL.revokeObjectURL(url); throw error; }
}
