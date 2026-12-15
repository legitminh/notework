import { serializeDrawing } from './drawing';
import { cleanFilename } from './filenames';
import { canvasSize } from './canvas-size';
import { newVisualDocumentText } from './visual-documents';
import { MAIN_FILE, noteworkName } from './notework-files';

export interface AssetType {
  id: string;
  label: string;
  kind: 'file' | 'directory';
  extension?: string;
  initialFileName?: (folderName: string) => string;
  /** A Notework text file: `.ntw` is added unless the name already says its type. */
  notework?: boolean;
  initialContent?: () => string | Uint8Array | Promise<string | Uint8Array>;
  /** Content of a directory type's initial file (default: empty). */
  initialFileContent?: () => string;
  /** Ask for canvas dimensions before creating. */
  canvas?: boolean;
}

// Creation UI and resource initialization both use this registry.
export const assetTypes: readonly AssetType[] = [
  { id: 'page-folder', label: 'page folder', kind: 'directory', initialFileName: () => MAIN_FILE },
  { id: 'visual', label: 'visual document', kind: 'directory', canvas: true, initialFileName: (name) => `${name}.visual`,
    initialFileContent: () => newVisualDocumentText(canvasSize()) },
  { id: 'folder', label: 'folder', kind: 'directory' },
  { id: 'text', label: 'text file', kind: 'file', notework: true, initialContent: () => '' },
  { id: 'markdown', label: 'markdown file', kind: 'file', extension: '.md', initialContent: () => '' },
  { id: 'svg', label: 'svg file', kind: 'file', extension: '.svg', initialContent: () => serializeDrawing([]) }
  // Raster images are created as visual documents; existing PNG/JPEG/HEIC/ORA files still open and edit.
];

export function assetName(input: string, type: AssetType) {
  const name = cleanFilename(input);
  if (type.notework) return noteworkName(name);
  return name && type.extension && !name.toLowerCase().endsWith(type.extension) ? name + type.extension : name;
}

export function validAssetName(name: string) {
  return !!name && name.length <= 255 && !/[/\\\x00-\x1f]/.test(name) &&
    name !== '.' && name !== '..' && name.toLowerCase() !== '.git';
}

export function validAssetInput(input: string, type: AssetType) {
  const name = assetName(input, type);
  const initialFile = type.initialFileName?.(name);
  return validAssetName(cleanFilename(input)) && validAssetName(name) &&
    (initialFile === undefined || validAssetName(initialFile));
}
