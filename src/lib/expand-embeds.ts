// A document's text with each \page[…] line replaced by the embedded page's own text,
// indented like the line, recursively: what a book reads as, in plain text.
import { pageReferencePattern } from './page-pattern';
import { decodedChunks, inspectTextFile } from './text-resource';
import { resolveFileReference } from './wiki';
import { onlineUrl } from './online-resources';
import type { LocalFile } from './filesystem';
import type { StateNode, Workspace } from './workspace';

const MAX_DEPTH = 8;

async function readText(workspace: Workspace, node: StateNode) {
  const file = await (await workspace.handle(node.id) as LocalFile).getFile();
  const format = await inspectTextFile(file, workspace.format(node.id));
  if (!format) return undefined;
  let text = '';
  for await (const chunk of decodedChunks(file, format)) text += chunk;
  return text.replace(/\r\n?/g, '\n');
}

export async function expandEmbeds(workspace: Workspace, source: StateNode, text: string, catalog: StateNode[], signal: AbortSignal, ancestors: string[] = [source.id]): Promise<string> {
  const lines: string[] = [];
  for (const line of text.split('\n')) {
    signal.throwIfAborted();
    const match = pageReferencePattern.exec(line);
    // Online pages, missing pages, cycles and very deep nesting keep their directive line.
    if (!match || onlineUrl(match[2]) || ancestors.length > MAX_DEPTH) { lines.push(line); continue; }
    const [, indent, token] = match;
    let target: StateNode | undefined;
    try { target = await resolveFileReference(workspace, source, token.trim(), catalog); } catch { target = undefined; }
    const embedded = target && !ancestors.includes(target.id) ? await readText(workspace, target).catch(() => undefined) : undefined;
    if (!target || embedded === undefined) { lines.push(line); continue; }
    const expanded = await expandEmbeds(workspace, target, embedded, catalog, signal, [...ancestors, target.id]);
    lines.push(...expanded.split('\n').map((part) => part ? indent + part : part));
  }
  return lines.join('\n');
}
