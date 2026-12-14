// Media files: images, video, audio and PDF that are not text. Notework shows them as
// ordinary files with a read-only viewer; editable images (PNG, JPEG, HEIC, ORA) and
// SVG drawings keep their editors. Other binary files stay hidden.
import { imageFormat } from './images';

export type MediaKind = 'image' | 'video' | 'audio' | 'pdf';

const types: Record<string, [MediaKind, string]> = {
  png: ['image', 'image/png'], jpg: ['image', 'image/jpeg'], jpeg: ['image', 'image/jpeg'], gif: ['image', 'image/gif'],
  webp: ['image', 'image/webp'], avif: ['image', 'image/avif'], bmp: ['image', 'image/bmp'], ico: ['image', 'image/x-icon'],
  heic: ['image', 'image/heic'], ora: ['image', 'image/openraster'], svg: ['image', 'image/svg+xml'],
  mp4: ['video', 'video/mp4'], m4v: ['video', 'video/mp4'], webm: ['video', 'video/webm'], ogv: ['video', 'video/ogg'], mov: ['video', 'video/quicktime'],
  mp3: ['audio', 'audio/mpeg'], m4a: ['audio', 'audio/mp4'], aac: ['audio', 'audio/aac'], wav: ['audio', 'audio/wav'],
  ogg: ['audio', 'audio/ogg'], oga: ['audio', 'audio/ogg'], opus: ['audio', 'audio/opus'], flac: ['audio', 'audio/flac'],
  pdf: ['pdf', 'application/pdf']
};

const extension = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? '';

/** What a file name holds when it is media, from its extension. */
export function mediaKind(name: string): MediaKind | undefined {
  return types[extension(name)]?.[0];
}

export function mediaType(name: string) {
  return types[extension(name)]?.[1] ?? 'application/octet-stream';
}

/** Media shown in Notework's read-only viewer rather than an editor (editable images have their own). */
export const viewedMedia = (name: string) => !!mediaKind(name) && !imageFormat(name) && extension(name) !== 'svg';

/** Whether a file is shown without reading it: editable images and media. Text is decided by its content. */
export const shownByName = (name: string) => !!imageFormat(name) || !!mediaKind(name);
