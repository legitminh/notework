// Online resources: an http(s) URL in a page directive, such as \page[https://…] or
// \pngpage[https://…]. They are shown read-only. Notework never writes to them, never
// sends credentials with them, and never treats them as files of the person's graph.

/** Largest online text shown in a page embed. */
const TEXT_LIMIT = 2 * 1024 * 1024;

/** The URL a page directive names, when it names an online resource. */
export function onlineUrl(reference: string): URL | undefined {
  if (!/^https?:\/\//i.test(reference.trim())) return undefined;
  try { return new URL(reference.trim()); }
  catch { return undefined; }
}

export type OnlineMedia = 'image' | 'video' | 'audio';

const extension = (url: URL) => /\.([a-z0-9]+)$/i.exec(url.pathname)?.[1].toLowerCase() ?? '';
const videos = new Set(['mp4', 'm4v', 'webm', 'ogv', 'mov']);
const audios = new Set(['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac']);
// Formats browsers show in an image element.
const images = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'ico']);

/** What a URL most likely holds, from its name alone, so media need no fetch. */
export function onlineKindFromName(url: URL): OnlineMedia | undefined {
  const type = extension(url);
  if (images.has(type)) return 'image';
  if (videos.has(type)) return 'video';
  if (audios.has(type)) return 'audio';
  return undefined;
}

export type OnlineContent = { kind: OnlineMedia } | { kind: 'text'; text: string; truncated: boolean };

/**
 * Load an online resource for a read-only page embed. Media load in their own elements; anything
 * else is fetched without credentials and shown as text when the site allows it.
 */
export async function loadOnline(url: URL, signal: AbortSignal): Promise<OnlineContent> {
  const known = onlineKindFromName(url);
  if (known) return { kind: known };
  let response: Response;
  try { response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal }); }
  catch (error) {
    if (signal.aborted) throw error;
    throw new Error(`${url.host} does not allow Notework to load this page. open it in a browser instead.`);
  }
  if (!response.ok) throw new Error(`${url.host} answered ${response.status}${response.statusText ? ` ${response.statusText.toLowerCase()}` : ''}.`);
  const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  for (const kind of ['image', 'video', 'audio'] as const) {
    if (type.startsWith(kind + '/')) { void response.body?.cancel(); return { kind }; }
  }
  if (type && !type.startsWith('text/') && !/[/+](json|xml|javascript|yaml|toml|csv)$/.test(type)) {
    void response.body?.cancel();
    throw new Error(`this online resource (${type}) cannot be shown here. open it in a browser instead.`);
  }
  const reader = response.body?.getReader();
  if (!reader) return { kind: 'text', text: await response.text(), truncated: false };
  const decoder = new TextDecoder();
  let text = '', size = 0, truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > TEXT_LIMIT) { truncated = true; void reader.cancel(); break; }
    text += decoder.decode(value, { stream: true });
  }
  return { kind: 'text', text: text + decoder.decode(), truncated };
}

/** An online image's size, measured by loading it as an image (no fetch, so no CORS needed). */
export function onlineImageSize(url: URL): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.referrerPolicy = 'no-referrer';
    image.onload = () => image.naturalWidth && image.naturalHeight
      ? resolve({ width: image.naturalWidth, height: image.naturalHeight }) : reject(new Error('this online image has no size.'));
    image.onerror = () => reject(new Error(`online image ${url.href} is unavailable.`));
    image.src = url.href;
  });
}

/** An online image for export, when its site allows downloading it. */
export async function onlineImageBlob(url: URL) {
  try {
    const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!response.ok) throw new Error(String(response.status));
    const blob = await response.blob();
    const bitmap = await createImageBitmap(blob);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return { blob, ...size };
  } catch {
    throw new Error(`online image ${url.href} could not be downloaded for export. its site may not allow it.`);
  }
}
