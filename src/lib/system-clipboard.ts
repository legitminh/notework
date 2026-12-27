import { isNativeApp, readNativeClipboard, writeNativeClipboard } from './native-fs';

/** The system clipboard: the app's own commands in the native app, the browser's elsewhere. */
export async function readClipboard(): Promise<string | undefined> {
  if (isNativeApp()) try { return await readNativeClipboard(); } catch { /* No native clipboard (iOS): try the browser's. */ }
  try { return await navigator.clipboard.readText(); }
  catch { return undefined; }
}

export async function writeClipboard(text: string) {
  if (isNativeApp()) try { return await writeNativeClipboard(text); } catch { /* As above. */ }
  try { await navigator.clipboard.writeText(text); }
  catch { /* Vim's own registers still hold the text. */ }
}
