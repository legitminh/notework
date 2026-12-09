import { decodedChunks, inspectTextFile } from './text-resource';
import { metadataMatches, readDocumentMetadata, type DocumentMetadata } from './document-metadata';
import type { StateNode, Workspace } from './workspace';

const MAX_FILE_BYTES = 2 * 1024 * 1024;

export interface KnowledgeResult {
  score: number;
  node: StateNode;
  metadata: DocumentMetadata;
  line: number;
  passage: string;
}

export async function retrieveKnowledge(workspace: Workspace, from: string, options: {
  query?: string;
  tags?: string[];
  excludeTags?: string[];
  limit?: number;
  signal: AbortSignal;
  accept?: (node: StateNode) => boolean;
}) {
  const query = options.query?.trim() ?? '', tags = options.tags ?? [], excludeTags = options.excludeTags ?? [];
  const { files } = await workspace.contentScope(from, options.signal);
  const foldedQuery = query.normalize('NFC').toLocaleLowerCase();
  const terms = [...new Set(foldedQuery.match(/[\p{L}\p{N}_-]{2,}/gu) ?? [])];
  const ranked: KnowledgeResult[] = [];
  for (const { node, handle } of files) {
    options.signal.throwIfAborted();
    if (options.accept && !options.accept(node)) continue;
    try {
      const file = await handle.getFile();
      if (file.size > MAX_FILE_BYTES) continue;
      const format = await inspectTextFile(file, workspace.format(node.id));
      if (!format) continue;
      let text = '';
      for await (const chunk of decodedChunks(file, format)) text += chunk;
      const metadata = readDocumentMetadata(text);
      if (metadata.index === 'exclude' || !metadataMatches(metadata, tags, excludeTags)) continue;
      const folded = text.normalize('NFC').toLocaleLowerCase();
      let score = tags.length * 20;
      if (foldedQuery && metadata.summary?.normalize('NFC').toLocaleLowerCase().includes(foldedQuery)) score += 30;
      if (foldedQuery && metadata.aliases.some((alias) => alias.normalize('NFC').toLocaleLowerCase().includes(foldedQuery))) score += 20;
      if (foldedQuery && folded.includes(foldedQuery)) score += 18;
      for (const term of terms) score += Math.min(8, folded.split(term).length - 1);
      if (foldedQuery && !score) continue;
      const lines = text.replace(/\r\n?/g, '\n').split('\n');
      let best = 0, bestScore = -1;
      for (let index = 0; index < lines.length; index++) {
        const candidate = lines[index].normalize('NFC').toLocaleLowerCase();
        const lineScore = (foldedQuery && candidate.includes(foldedQuery) ? 10 : 0) + terms.filter((term) => candidate.includes(term)).length;
        if (lineScore > bestScore) { best = index; bestScore = lineScore; }
      }
      const start = Math.max(0, best - 2), passage = lines.slice(start, Math.min(lines.length, best + 5)).join('\n').slice(0, 1400);
      ranked.push({ score, node, metadata, line: start + 1, passage });
    } catch { /* Unreadable resources are omitted. */ }
  }
  ranked.sort((a, b) => b.score - a.score || a.node.name.localeCompare(b.node.name));
  const limit = Math.max(1, Math.min(50, options.limit ?? 12));
  return { results: ranked.slice(0, limit), limited: ranked.length > limit };
}
