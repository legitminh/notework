import { assetTypes } from './asset-types';
import { createAsset } from './create-asset';
import { decodedChunks, encodedChunks, inspectText, inspectTextFile } from './text-resource';
import { writeResourceContent } from './resource-content';
import { nodeId, type StateNode, type Workspace } from './workspace';
import type { LocalFile } from './filesystem';

const folderType = assetTypes.find(({ id }) => id === 'folder')!;
const textType = assetTypes.find(({ id }) => id === 'text')!;

async function child(workspace: Workspace, folder: StateNode, name: string) {
  try { return await workspace.node(nodeId(folder.sourceId, [...folder.path, name])); }
  catch { return undefined; }
}

async function folder(workspace: Workspace, parent: StateNode, name: string) {
  const existing = await child(workspace, parent, name);
  if (existing) {
    if (existing.kind !== 'directory') throw new Error(`${workspace.label(existing)} must be a folder.`);
    return existing;
  }
  return createAsset(workspace, parent, name, folderType);
}

async function readText(workspace: Workspace, node: StateNode) {
  const handle = await workspace.handle(node.id) as LocalFile;
  const file = await handle.getFile();
  const format = await inspectTextFile(file, workspace.format(node.id));
  if (!format) throw new Error(`${node.name} is not text.`);
  let text = '';
  for await (const chunk of decodedChunks(file, format)) text += chunk;
  return { handle, format, text };
}

async function append(workspace: Workspace, node: StateNode, entry: string) {
  const { handle, format, text } = await readText(workspace, node);
  const repository = workspace.github(node.sourceId), checkpoint = repository?.checkpoint();
  await writeResourceContent(handle, node.storage, encodedChunks([text.replace(/\s*$/, ''), text.trim() ? '\n\n' : '', entry, '\n'], format));
  if (repository && checkpoint) await repository.commit(checkpoint, `assistant: update ${node.name}`);
}

const safeTitle = (text: string) => (text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
  .slice(0, 7).join(' ').slice(0, 72) || 'diary entry';

export async function writeDiaryEntry(workspace: Workspace, biography: StateNode, text: string, at = new Date()) {
  let parent = biography;
  for (const name of [String(at.getFullYear()), String(at.getMonth() + 1).padStart(2, '0'), String(at.getDate()).padStart(2, '0')])
    parent = await folder(workspace, parent, name);
  const time = `${String(at.getHours()).padStart(2, '0')}.${String(at.getMinutes()).padStart(2, '0')}`;
  let name = `h${time}; ${safeTitle(text)}`, suffix = 2;
  while (await child(workspace, parent, name)) name = `h${time}; ${safeTitle(text)} ${suffix++}`;
  const node = await createAsset(workspace, parent, name, textType);
  const { handle, format } = await readText(workspace, node);
  const body = `\\timestamp[${at.toISOString()}]\n\\tag[diary]\n\n${text.trim()}\n`;
  await writeResourceContent(handle, node.storage, encodedChunks([body], format));
  return node;
}

export async function writeLearnedEntry(workspace: Workspace, target: StateNode, text: string, at = new Date()) {
  if (target.kind !== 'file') throw new Error('learning needs a text file.');
  await append(workspace, target, `learned ${at.toISOString()}\n${text.trim()}`);
  return target;
}
