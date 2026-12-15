import { assetTypes } from './asset-types';
import { createAsset } from './create-asset';
import { findTextFile } from './notework-files';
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
  // `encodedChunks` restores the file's own line endings, so work with \n until then.
  return { handle, format, text: text.replace(/\r\n?/g, '\n') };
}

async function append(workspace: Workspace, node: StateNode, entry: string, separator = '\n\n') {
  const { handle, format, text } = await readText(workspace, node);
  const repository = workspace.github(node.sourceId), checkpoint = repository?.checkpoint();
  await writeResourceContent(handle, node.storage, encodedChunks([text.replace(/\s*$/, ''), text.trim() ? separator : '', entry, '\n'], format));
  if (repository && checkpoint) await repository.commit(checkpoint, `assistant: update ${node.name}`);
}

async function learnedDayPrefix(workspace: Workspace, biography: StateNode) {
  const years = (await workspace.children(biography.id)).filter((node) => node.kind === 'directory').sort((a, b) => b.name.localeCompare(a.name));
  for (const year of years) {
    const months = (await workspace.children(year.id)).filter((node) => node.kind === 'file' && /^(?:0[1-9]|1[0-2])(?:\.ntw)?$/.test(node.name))
      .sort((a, b) => b.name.localeCompare(a.name));
    for (const month of months) {
      const match = /^(d?)\d{1,2}\[h\d{1,2}\.\d{2};/m.exec((await readText(workspace, month)).text);
      if (match) return match[1] === 'd' ? 'd' : '';
    }
  }
}

export async function writeDiaryEntry(workspace: Workspace, biography: StateNode, summary: string, at = new Date(), preferredPrefix?: 'd') {
  const year = await folder(workspace, biography, String(at.getFullYear()));
  const monthName = String(at.getMonth() + 1).padStart(2, '0');
  let month = await findTextFile(workspace, year, monthName);
  if (!month) month = await createAsset(workspace, year, monthName, textType);
  if (month.kind !== 'file') throw new Error(`${workspace.label(month)} must be a text file.`);
  const learned = preferredPrefix ?? await learnedDayPrefix(workspace, biography);
  const prefix = learned === 'd' ? 'd' : '';
  const day = String(at.getDate()), time = `${String(at.getHours()).padStart(2, '0')}.${String(at.getMinutes()).padStart(2, '0')}`;
  const brief = summary.trim().replace(/\s+/g, ' ').replace(/\]/g, '').slice(0, 240);
  if (!brief) throw new Error('the diary summary is empty.');
  await append(workspace, month, `${prefix}${day}[h${time}; ${brief}]`, '\n');
  return { node: month, dayPrefix: prefix === 'd' ? 'd' as const : undefined };
}

export async function writeLearnedEntry(workspace: Workspace, target: StateNode, text: string, at = new Date()) {
  if (target.kind !== 'file') throw new Error('learning needs a text file.');
  await append(workspace, target, `learned ${at.toISOString()}\n${text.trim()}`);
  return target;
}
