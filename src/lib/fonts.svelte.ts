// Font settings: the app font and the text editor font. Either is Noto Sans (bundled,
// the default), Noto Sans Mono (shipped with Keyflow), a font installed on this computer,
// or a font file the person uploaded. Keyflow applies the app font; uploaded fonts are kept in
// this browser's IndexedDB and never leave the device.
import { default_font_family, default_font_stack, font_stack, list_system_font_families, type KeyflowFont } from '@legitminh/keyflow';
import { isNativeApp, nativeSystemFonts } from './native-fs';
import '@fontsource-variable/noto-sans';

export type FontTarget = 'app' | 'editor';
/** `default` (Noto Sans), `mono` (Noto Sans Mono), `system:<family>` or `uploaded:<id>`. */
export type FontChoice = string;

export const DEFAULT_FONT_NAME = 'Noto Sans';
export const DEFAULT_FONT_CHOICE: FontChoice = 'default';
export const MONO_FONT_NAME = default_font_family;
export const MONO_FONT_CHOICE: FontChoice = 'mono';
/** Keyflow takes a list with a comma verbatim, so Noto Sans falls back to sans-serif fonts. */
const DEFAULT_STACK = `'Noto Sans Variable', '${DEFAULT_FONT_NAME}', system-ui, sans-serif`;
export const FONT_KEYS: Record<FontTarget, string> = { app: 'notework:app-font', editor: 'notework:editor-font' };
export const FONT_FILE_TYPES = '.ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2';

export interface UploadedFont { id: string; name: string; data: Blob }

const uploadedFamily = (id: string) => `notework-uploaded-${id}`;

function openFonts(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('notework-fonts', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('fonts', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openFonts();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction('fonts', mode);
      const request = run(transaction.objectStore('fonts'));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}

/** A font file's name without its extension, as the font's label. */
export const fontName = (fileName: string) => fileName.replace(/\.(ttf|otf|woff2?)$/i, '').trim() || 'font';

declare global {
  interface Window { queryLocalFonts?: () => Promise<{ family: string }[]> }
}

export class FontLibrary {
  choices = $state<Record<FontTarget, FontChoice>>({ app: DEFAULT_FONT_CHOICE, editor: DEFAULT_FONT_CHOICE });
  uploaded = $state.raw<{ id: string; name: string }[]>([]);
  /** Installed families, or undefined until listed. */
  system = $state.raw<string[] | undefined>();
  systemStatus = $state('');
  #faces = new Map<string, FontFace>();

  /** Whether this app can list installed fonts: always natively, in Chromium with permission. */
  get canListSystem() { return isNativeApp() || (typeof window !== 'undefined' && typeof window.queryLocalFonts === 'function'); }

  async load() {
    for (const target of ['app', 'editor'] as const) {
      try { this.choices[target] = localStorage.getItem(FONT_KEYS[target]) || DEFAULT_FONT_CHOICE; } catch { /* Defaults apply. */ }
    }
    try {
      const fonts = await transact<UploadedFont[]>('readonly', (store) => store.getAll() as IDBRequest<UploadedFont[]>);
      for (const font of fonts) {
        try { await this.#register(font); } catch { /* An unreadable file stays listed so it can be deleted. */ }
      }
      this.uploaded = fonts.map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    } catch { /* Without IndexedDB, uploads last only for this tab. */ }
    // Listing needs no prompt in the app or once the browser already allowed it.
    if (isNativeApp()) void this.listSystem();
    else if (this.canListSystem) {
      try {
        const status = await navigator.permissions.query({ name: 'local-fonts' as PermissionName });
        if (status.state === 'granted') void this.listSystem();
      } catch { /* Ask when the person chooses to list them. */ }
    }
  }

  async #register(font: UploadedFont) {
    const face = new FontFace(uploadedFamily(font.id), await font.data.arrayBuffer());
    await face.load();
    document.fonts.add(face);
    this.#faces.set(font.id, face);
  }

  /** Reads font files, keeps the valid ones, and returns the names of those it could not read. */
  async upload(files: Iterable<File>): Promise<{ added: string[]; failed: string[] }> {
    const added: string[] = [], failed: string[] = [];
    for (const file of files) {
      const font: UploadedFont = { id: crypto.randomUUID(), name: fontName(file.name), data: file };
      try { await this.#register(font); } catch { failed.push(file.name); continue; }
      try { await transact('readwrite', (store) => store.put(font)); } catch { /* Kept for this tab. */ }
      this.uploaded = [...this.uploaded, { id: font.id, name: font.name }].sort((a, b) => a.name.localeCompare(b.name));
      added.push(font.id);
    }
    return { added, failed };
  }

  /** Removes an uploaded font; settings that used it go back to the default. */
  async remove(id: string) {
    await transact('readwrite', (store) => store.delete(id));
    const face = this.#faces.get(id);
    if (face) document.fonts.delete(face);
    this.#faces.delete(id);
    this.uploaded = this.uploaded.filter((font) => font.id !== id);
    for (const target of ['app', 'editor'] as const)
      if (this.choices[target] === `uploaded:${id}`) this.choose(target, DEFAULT_FONT_CHOICE);
  }

  async listSystem() {
    this.systemStatus = 'listing installed fonts…';
    try {
      const families = isNativeApp() ? await nativeSystemFonts() : await list_system_font_families();
      if (!families) throw new DOMException('', 'NotAllowedError');
      this.system = families;
      this.systemStatus = families.length ? '' : 'no installed fonts were found.';
    } catch (error) {
      this.systemStatus = error instanceof DOMException && error.name === 'NotAllowedError'
        ? 'permission to list installed fonts was denied. allow fonts in the browser’s site settings, or upload a font file.'
        : `installed fonts could not be listed. ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  choose(target: FontTarget, choice: FontChoice) {
    this.choices[target] = choice;
    try { localStorage.setItem(FONT_KEYS[target], choice); } catch { /* Applies in this tab. */ }
  }

  /** The Keyflow font for a choice: a family name, the default's stack (also for unknown or deleted fonts), or null for Keyflow's Noto Sans Mono. */
  family(choice: FontChoice): KeyflowFont {
    if (choice === MONO_FONT_CHOICE) return null;
    if (choice.startsWith('system:')) return choice.slice(7);
    if (choice.startsWith('uploaded:')) {
      const id = choice.slice(9);
      if (this.uploaded.some((font) => font.id === id)) return uploadedFamily(id);
    }
    return DEFAULT_STACK;
  }

  /** The CSS font-family for a choice, falling back to the default. */
  stack(choice: FontChoice): string {
    const family = this.family(choice);
    if (family === null) return default_font_stack;
    return family === DEFAULT_STACK ? DEFAULT_STACK : font_stack(family as string);
  }

  /** OpenType features for a choice: Noto Sans Mono uses the slashed zero, as in code. */
  features(choice: FontChoice): string {
    return this.stack(choice) === default_font_stack ? '"zero"' : 'normal';
  }

  /** Menu choices: the bundled fonts, uploaded fonts, then installed fonts. The current choice stays listed. */
  menu(target: FontTarget): { id: FontChoice; label: string; style: string }[] {
    const items = [
      { id: DEFAULT_FONT_CHOICE, label: `${DEFAULT_FONT_NAME} (default)` },
      { id: MONO_FONT_CHOICE, label: MONO_FONT_NAME },
      ...this.uploaded.map((font) => ({ id: `uploaded:${font.id}`, label: `${font.name} (uploaded)` })),
      ...(this.system ?? []).map((family) => ({ id: `system:${family}`, label: family })),
    ];
    const current = this.choices[target];
    if (current.startsWith('system:') && !items.some((item) => item.id === current))
      items.splice(2 + this.uploaded.length, 0, { id: current, label: current.slice(7) });
    return items.map((item) => ({ ...item, style: `font-family: ${this.stack(item.id)}` }));
  }

  /** The label of a target's current font. */
  label(target: FontTarget) {
    return this.menu(target).find((item) => item.id === this.choices[target])?.label ?? `${DEFAULT_FONT_NAME} (default)`;
  }
}
