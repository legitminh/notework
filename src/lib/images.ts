import { canvasSize, type CanvasSize } from './canvas-size';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { BLEND_MODES, compositeOperation, decodeImage, encodePng, encodePngOffThread, type BlendMode, type ExportNode, type ImportNode, type Layer, type VisualEditor } from 'visual.editor';

export type ImageFormat = 'png' | 'jpeg' | 'heic' | 'ora';
/** A layer (`png`) or a group of layers (`children`, top first, as OpenRaster lists them). */
export interface ImageLayer { name: string; png?: Blob; visible: boolean; opacity: number; blend?: BlendMode; children?: ImageLayer[] }
/** OpenRaster `composite-op` names: SVG compositing names, with `svg:plus` for add. */
const oraBlend = (mode: BlendMode = 'normal') => mode === 'normal' ? 'svg:src-over' : mode === 'add' ? 'svg:plus' : `svg:${mode}`;
const blendFromOra = (op: string | null): BlendMode | undefined => op === null ? 'normal' : BLEND_MODES.find((mode) => oraBlend(mode) === op);
export interface ImageDocument { width: number; height: number; layers: ImageLayer[] }
export const imageFormats: ImageFormat[] = ['png', 'jpeg', 'heic', 'ora'];
export function imageFormat(name: string): ImageFormat | undefined {
  const extension = name.split('.').at(-1)?.toLowerCase();
  return extension === 'jpg' ? 'jpeg' : imageFormats.includes(extension as ImageFormat) ? extension as ImageFormat : undefined;
}
const MAX_PIXELS = 32 * 1024 * 1024;
export function imageCanvas(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 16384 || height > 16384 || width * height > MAX_PIXELS) throw new Error('this image exceeds the editor’s 32 megapixel / 16,384 pixel side limit.');
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  return canvas;
}
export const canvasBlob = (canvas: HTMLCanvasElement, type = 'image/png') => new Promise<Blob>((resolve, reject) =>
  canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('could not encode this image.')), type, .94));
export async function paintBlob(context: CanvasRenderingContext2D, blob: Blob, x = 0, y = 0) {
  const bitmap = await createImageBitmap(blob);
  try { context.drawImage(bitmap, x, y); } finally { bitmap.close(); }
}
/** Draw the layers (top first) bottom to top; a group composites its children on its own canvas first. */
export async function composite(document: ImageDocument, layers = document.layers) {
  const canvas = imageCanvas(document.width, document.height), context = canvas.getContext('2d')!;
  for (const layer of [...layers].reverse()) {
    if (!layer.visible) continue;
    const group = layer.children ? await composite(document, layer.children) : undefined;
    context.globalAlpha = layer.opacity;
    context.globalCompositeOperation = compositeOperation(layer.blend);
    if (group) { context.drawImage(group, 0, 0); group.width = group.height = 0; }
    else if (layer.png) await paintBlob(context, layer.png);
  }
  context.globalAlpha = 1;
  context.globalCompositeOperation = 'source-over';
  return canvas;
}
/** Count the layers and groups in a tree. */
const countLayers = (layers: ImageLayer[]): number => layers.reduce((sum, layer) => sum + 1 + countLayers(layer.children ?? []), 0);
/** Image layers (top first) as an editor tree (bottom first). */
export async function importLayers(layers: ImageLayer[]): Promise<ImportNode[]> {
  return Promise.all([...layers].reverse().map(async (layer): Promise<ImportNode> => ({
    name: layer.name, visible: layer.visible, opacity: layer.opacity, blend: layer.blend,
    ...(layer.children ? { children: await importLayers(layer.children) } : { image: await decodeImage(layer.png!) })
  })));
}
/** Encoded layers by their pixels' version, so saving again re-encodes only the layers that changed. */
export type LayerPngCache = WeakMap<Layer, { version: number; png: Blob }>;
/** An editor's tree (bottom first) as image layers (top first), each layer the size of the canvas. Layers are encoded in parallel off the main thread. */
export async function exportLayers(editor: VisualEditor, nodes = editor.root, cache?: LayerPngCache): Promise<ImageLayer[]> {
  return Promise.all([...nodes].reverse().map(async (node): Promise<ImageLayer> => {
    const props = { name: node.entry.name ?? (node.entry.kind === 'folder' ? 'folder' : 'layer'), visible: node.entry.visible, opacity: node.entry.opacity, ...(node.entry.blend ? { blend: node.entry.blend } : {}) };
    if ('children' in node) return { ...props, children: await exportLayers(editor, node.children, cache) };
    const version = editor.layerVersion(node), hit = cache?.get(node);
    if (hit && hit.version === version) return { ...props, png: hit.png };
    const png = new Blob([await encodePngOffThread(() => editor.layerPixels(node)) as BlobPart], { type: 'image/png' });
    cache?.set(node, { version, png });
    return { ...props, png };
  }));
}
let heicSequence = 0;
async function heic(type: 'decode' | 'encode', data: Uint8Array, width?: number, height?: number): Promise<{ data: Uint8Array; image: { width: number; height: number; data: Uint8Array } }> {
  const worker = new Worker(new URL('./heic-worker.ts', import.meta.url), { type: 'module' });
  const id = ++heicSequence;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error('HEIC processing timed out. Your original file is unchanged.')), 120_000);
    function finish(error?: Error, result?: unknown) {
      clearTimeout(timeout); worker.terminate();
      if (error) reject(error); else resolve(result as Awaited<ReturnType<typeof heic>>);
    }
    worker.onerror = (event) => finish(new Error(event.message || 'the local HEIC codec could not start.'));
    worker.onmessage = (event) => { if (event.data.id === id) finish(event.data.error ? new Error(event.data.error) : undefined, event.data); };
    worker.postMessage({ id, type, data, width, height }, [data.buffer]);
  });
}
export async function readImage(file: File): Promise<ImageDocument> {
  if (file.size > 128 * 1024 * 1024) throw new Error('this image exceeds the 128 MB editor limit.');
  const format = imageFormat(file.name);
  if (format === 'ora') {
    let total = 0;
    const archive = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: ({ originalSize, name }) => {
      if (!['mimetype', 'stack.xml'].includes(name) && !name.toLowerCase().endsWith('.png')) return false;
      total += originalSize;
      if (total > 256 * 1024 * 1024) throw new Error('the expanded ORA exceeds 256 MB.');
      return true;
    } });
    if (!archive['mimetype'] || strFromU8(archive['mimetype']) !== 'image/openraster' || !archive['stack.xml']) throw new Error('this is not an OpenRaster file.');
    const xml = new DOMParser().parseFromString(strFromU8(archive['stack.xml']), 'application/xml');
    if (xml.querySelector('parsererror')) throw new Error('the ORA layer stack is invalid.');
    const root = xml.documentElement, stack = root.querySelector(':scope > stack');
    const width = Number(root.getAttribute('w')), height = Number(root.getAttribute('h'));
    imageCanvas(width, height);
    if (!stack) throw new Error('the ORA layer stack is invalid.');
    let count = 0;
    // Groups (nested stacks) become folders; OpenRaster lists the top of each stack first, like ImageDocument.
    async function read(element: Element, depth: number): Promise<ImageLayer[]> {
      if (depth > 32) throw new Error('ORA layer groups are nested too deeply.');
      const layers: ImageLayer[] = [];
      for (const item of element.children) {
        if (++count > 200) throw new Error('ORA files may have at most 200 layers and groups.');
        const blend = blendFromOra(item.getAttribute('composite-op'));
        if (!['layer', 'stack'].includes(item.localName) || !blend) throw new Error('this ORA uses an unsupported layer blend mode.');
        const props = { name: item.getAttribute('name')?.trim() || `${item.localName === 'stack' ? 'folder' : 'layer'} ${layers.length + 1}`,
          visible: item.getAttribute('visibility') !== 'hidden', opacity: Math.max(0, Math.min(1, Number(item.getAttribute('opacity') ?? 1))), ...(blend !== 'normal' ? { blend } : {}) };
        if (item.localName === 'stack') { layers.push({ ...props, children: await read(item, depth + 1) }); continue; }
        const data = archive[item.getAttribute('src') ?? ''];
        if (!data) throw new Error('an ORA layer image is missing.');
        const canvas = imageCanvas(width, height);
        await paintBlob(canvas.getContext('2d')!, new Blob([new Uint8Array(data)], { type: 'image/png' }), Number(item.getAttribute('x') ?? 0), Number(item.getAttribute('y') ?? 0));
        layers.push({ ...props, png: await canvasBlob(canvas) });
      }
      return layers;
    }
    const layers = await read(stack, 0);
    if (!countLayers(layers)) throw new Error('ORA files must have at least one layer.');
    return { width, height, layers };
  }
  let canvas: HTMLCanvasElement;
  if (format === 'heic') {
    const { image } = await heic('decode', new Uint8Array(await file.arrayBuffer()));
    canvas = imageCanvas(image.width, image.height);
    canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
  } else {
    const bitmap = await createImageBitmap(file);
    try { canvas = imageCanvas(bitmap.width, bitmap.height); canvas.getContext('2d')!.drawImage(bitmap, 0, 0); }
    finally { bitmap.close(); }
  }
  return { width: canvas.width, height: canvas.height, layers: [{ name: 'image', png: await canvasBlob(canvas), visible: true, opacity: 1 }] };
}
const escapeXml = (text: string) => text.replace(/[<>&"']/g, (character) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[character]!);
/** `flat` is the document's composite when the caller has it already (it is changed for JPEG). */
export async function encodeImage(document: ImageDocument, format: ImageFormat, flat?: HTMLCanvasElement): Promise<Blob> {
  const canvas = flat ?? await composite(document);
  if (format === 'ora') {
    const entries: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
      mimetype: [strToU8('image/openraster'), { level: 0 }],
      'mergedimage.png': new Uint8Array(await (await canvasBlob(canvas)).arrayBuffer())
    };
    let index = 0;
    // Folders are written as nested stacks, isolated like Notework draws them.
    async function stack(layers: ImageLayer[]): Promise<string> {
      const parts: string[] = [];
      for (const layer of layers) {
        const attributes = `name="${escapeXml(layer.name)}" opacity="${layer.opacity}" visibility="${layer.visible ? 'visible' : 'hidden'}" composite-op="${oraBlend(layer.blend)}"`;
        if (layer.children) { parts.push(`<stack ${attributes} isolation="isolate">${await stack(layer.children)}</stack>`); continue; }
        const src = `data/layer${index++}.png`;
        entries[src] = new Uint8Array(await layer.png!.arrayBuffer());
        parts.push(`<layer ${attributes} src="${src}" x="0" y="0"/>`);
      }
      return parts.join('');
    }
    entries['stack.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8"?><image version="0.0.3" w="${document.width}" h="${document.height}"><stack>${await stack(document.layers)}</stack></image>`);
    return new Blob([new Uint8Array(zipSync(entries))], { type: 'image/openraster' });
  }
  if (format === 'heic') {
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
    const encoded = await heic('encode', new Uint8Array(data.data), canvas.width, canvas.height);
    return new Blob([new Uint8Array(encoded.data)], { type: 'image/heic' });
  }
  if (format === 'jpeg') {
    const context = canvas.getContext('2d')!; context.globalCompositeOperation = 'destination-over'; context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
  }
  return canvasBlob(canvas, format === 'jpeg' ? 'image/jpeg' : 'image/png');
}
/** A data URL of a composite, at most `side` pixels on its longer side, for previews. */
export async function previewOf(canvas: HTMLCanvasElement, side = 2048) {
  const scale = Math.min(1, side / Math.max(canvas.width, canvas.height));
  let small = canvas;
  if (scale < 1) {
    small = document.createElement('canvas'); small.width = Math.max(1, Math.round(canvas.width * scale)); small.height = Math.max(1, Math.round(canvas.height * scale));
    const context = small.getContext('2d')!; context.imageSmoothingQuality = 'high'; context.drawImage(canvas, 0, 0, small.width, small.height);
  }
  const blob = await canvasBlob(small);
  if (small !== canvas) small.width = small.height = 0;
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader(); reader.onload = () => resolve(reader.result as string); reader.onerror = () => reject(reader.error); reader.readAsDataURL(blob);
  });
}
export async function blankImage(format: ImageFormat, size: CanvasSize = canvasSize()) {
  const canvas = imageCanvas(size.width, size.height);
  return encodeImage({ ...size, layers: [{ name: 'Layer 1', png: await canvasBlob(canvas), visible: true, opacity: 1 }] }, format);
}

/**
 * A layered OpenRaster file from a visual document's tree: folders become nested stacks and layers
 * keep their name, offset, opacity, visibility and blend mode. `merged` is the flattened image.
 */
export async function encodeOraStack(width: number, height: number, nodes: ExportNode[], merged: Blob): Promise<Blob> {
  const entries: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
    mimetype: [strToU8('image/openraster'), { level: 0 }],
    'mergedimage.png': new Uint8Array(await merged.arrayBuffer())
  };
  let count = 0;
  const attributes = (node: ExportNode) => `name="${escapeXml(node.name)}" opacity="${node.opacity}" visibility="${node.visible ? 'visible' : 'hidden'}" composite-op="${oraBlend(node.blend)}"`;
  // OpenRaster lists the top of each stack first; the editor's tree is bottom to top.
  async function stack(items: ExportNode[]): Promise<string> {
    const parts: string[] = [];
    for (const node of [...items].reverse()) {
      if (node.children) { parts.push(`<stack ${attributes(node)} isolation="isolate">${await stack(node.children)}</stack>`); continue; }
      const src = `data/layer${count++}.png`;
      entries[src] = await encodePng(node.image!);
      parts.push(`<layer ${attributes(node)} src="${src}" x="${node.x ?? 0}" y="${node.y ?? 0}"/>`);
    }
    return parts.join('');
  }
  const body = await stack(nodes);
  entries['stack.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8"?><image version="0.0.3" w="${width}" h="${height}"><stack>${body}</stack></image>`);
  return new Blob([new Uint8Array(zipSync(entries))], { type: 'image/openraster' });
}
