import { decodedChunks, encodedChunks, inspectTextFile } from './text-resource';
import { writeResourceContent } from './resource-content';
import type { StateNode, Workspace } from './workspace';
import type { LocalFile } from './filesystem';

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

export async function writeLearnedEntry(workspace: Workspace, target: StateNode, text: string, at = new Date()) {
  if (target.kind !== 'file') throw new Error('learning needs a text file.');
  await append(workspace, target, `learned ${at.toISOString()}\n${text.trim()}`);
  return target;
}
