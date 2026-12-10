import { fold, metadataMatches, parseMetadataSearch, readDocumentMetadata, type DocumentMetadata } from './document-metadata';

/** Literal substring and visible-metadata index. All contents and postings stay in worker memory. */
export interface ContentMatch {
  position: number;
  line: number;
  before: string;
  text: string;
  after: string;
}
export interface ContentHit { id: string; matches: ContentMatch[]; metadata: DocumentMetadata }
export interface ContentResults { hits: ContentHit[]; limited: boolean; candidates: number; milliseconds: number }
export interface TagCount { tag: string; count: number }
/** A file whose tags match; `matched` lists those tags, `position`/`line` point at its tag line. */
export interface TagHit { id: string; matched: string[]; tags: string[]; position: number; line: number }
export interface TagResults { tags: TagCount[]; hits: TagHit[]; limited: boolean; milliseconds: number }
interface Document {
  id: string;
  text: string;
  folded: string;
  grams: Set<string>;
  lines: number[];
  size: number;
  modified: number;
  metadata: DocumentMetadata;
}

function grams(text: string) {
  const result = new Set<string>();
  // Include short grams too: even one/two-character queries use postings.
  for (let width = 1; width <= 3; width++)
    for (let i = 0; i <= text.length - width; i++) result.add(text.slice(i, i + width));
  return result;
}

export class ContentIndex {
  private documents = new Map<string, Document>();
  private postings = new Map<string, Set<string>>();

  unchanged(id: string, file: File) {
    const doc = this.documents.get(id);
    return doc?.size === file.size && doc.modified === file.lastModified;
  }

  remove(id: string) {
    const doc = this.documents.get(id);
    if (!doc) return;
    for (const gram of doc.grams) {
      const posting = this.postings.get(gram)!;
      posting.delete(id);
      if (!posting.size) this.postings.delete(gram);
    }
    this.documents.delete(id);
  }

  retain(ids: Set<string>) {
    for (const id of this.documents.keys()) if (!ids.has(id)) this.remove(id);
  }

  add(id: string, content: string, size: number, modified: number) {
    this.remove(id);
    // Match CodeMirror's document offsets, including CRLF/CR input files.
    const text = content.replace(/\r\n?/g, '\n');
    const folded = text.toLowerCase();
    const tokens = grams(folded);
    const lines = [0];
    for (let i = 0; i < text.length; i++) if (text[i] === '\n') lines.push(i + 1);
    this.documents.set(id, { id, text, folded, grams: tokens, lines, size, modified, metadata: readDocumentMetadata(text) });
    for (const gram of tokens) {
      let posting = this.postings.get(gram);
      if (!posting) this.postings.set(gram, posting = new Set());
      posting.add(id);
    }
  }

  tags(query: string, allowed: Set<string>, limit = 200): TagResults {
    return searchTags(this.documents.values(), query, allowed, limit);
  }

  search(query: string, allowed: Set<string>, limit = 200): ContentResults {
    const started = performance.now();
    const structured = parseMetadataSearch(query.replace(/\r\n?/g, '\n'));
    const needle = structured.text.toLowerCase();
    const hits: ContentHit[] = [];
    let candidates = 0, limited = false;
    if (needle || structured.tags.length || structured.excludeTags.length) {
      const tokens = new Set<string>();
      if (needle) {
        const width = Math.min(3, needle.length);
        for (let i = 0; i <= needle.length - width; i++) tokens.add(needle.slice(i, i + width));
      }
      const lists: Set<string>[] = [];
      for (const token of tokens) {
        const list = this.postings.get(token);
        if (!list) return { hits, limited, candidates, milliseconds: performance.now() - started };
        lists.push(list);
      }
      lists.sort((a, b) => a.size - b.size);
      const ids = lists[0] ?? this.documents.keys();
      for (const id of ids) {
        if (!allowed.has(id) || !lists.every((list) => list.has(id))) continue;
        candidates++;
        const doc = this.documents.get(id)!;
        if (!metadataMatches(doc.metadata, structured.tags, structured.excludeTags)) continue;
        let offset = needle ? doc.folded.indexOf(needle) : -1;
        if (needle && offset < 0) continue; // Postings select candidates; always verify the literal string.
        if (hits.length >= limit) { limited = true; break; }
        const matches: ContentMatch[] = [];
        while (offset >= 0 && matches.length < 3) {
          const position = originalOffset(doc.text, doc.folded, offset);
          const end = originalOffset(doc.text, doc.folded, offset + needle.length);
          let low = 0, high = doc.lines.length;
          while (low + 1 < high) {
            const mid = (low + high) >>> 1;
            if (doc.lines[mid] <= position) low = mid; else high = mid;
          }
          matches.push({ position, line: low + 1,
            before: doc.text.slice(Math.max(doc.lines[low], position - 80), position),
            text: doc.text.slice(position, Math.min(end, position + 160)),
            after: doc.text.slice(end, Math.min(doc.text.indexOf('\n', end) < 0 ? doc.text.length : doc.text.indexOf('\n', end), end + 120)) });
          offset = doc.folded.indexOf(needle, offset + Math.max(1, needle.length));
        }
        if (!needle) {
          const metadataOffset = Math.max(0, doc.text.search(/^[ \t]*\\(?:tag|alias|summary|index)(?:\[|[ \t])/im));
          const end = doc.text.indexOf('\n', metadataOffset);
          const text = doc.text.slice(metadataOffset, end < 0 ? doc.text.length : end);
          let line = 0;
          while (line + 1 < doc.lines.length && doc.lines[line + 1] <= metadataOffset) line++;
          matches.push({ position: metadataOffset, line: line + 1, before: '', text, after: '' });
        }
        hits.push({ id, matches, metadata: doc.metadata });
      }
    }
    return { hits, limited, candidates, milliseconds: performance.now() - started };
  }
}

/** Live tag lookup: a plain query matches tags containing it; a "quoted" query matches one tag exactly. */
export function tagQuery(query: string) {
  const trimmed = query.trim();
  const quoted = /^(["'])(.*)\1$/s.exec(trimmed);
  return { needle: fold((quoted ? quoted[2] : trimmed).trim()), exact: Boolean(quoted) };
}

// Exact tags first, then prefixes, then other substrings.
const tagRank = (tag: string, needle: string) => tag === needle ? 0 : tag.startsWith(needle) ? 1 : 2;

export function searchTags(documents: Iterable<{ id: string; text: string; lines: number[]; metadata: DocumentMetadata }>,
  query: string, allowed: Set<string>, limit = 200): TagResults {
  const started = performance.now();
  const { needle, exact } = tagQuery(query);
  const counts = new Map<string, TagCount & { rank: number }>();
  const ranked: (TagHit & { rank: number })[] = [];
  for (const doc of documents) {
    if (!allowed.has(doc.id) || !doc.metadata.tags.length) continue;
    const matched = doc.metadata.tags.filter((tag) => exact ? fold(tag) === needle : fold(tag).includes(needle));
    for (const tag of matched) {
      const key = fold(tag), entry = counts.get(key);
      if (entry) entry.count++; else counts.set(key, { tag, count: 1, rank: tagRank(key, needle) });
    }
    if (!needle || !matched.length) continue;
    const position = Math.max(0, doc.text.search(/^[ \t]*\\tag(?:\[|[ \t])/im));
    let line = 0;
    while (line + 1 < doc.lines.length && doc.lines[line + 1] <= position) line++;
    ranked.push({ id: doc.id, matched, tags: doc.metadata.tags, position, line: line + 1,
      rank: Math.min(...matched.map((tag) => tagRank(fold(tag), needle))) });
  }
  ranked.sort((a, b) => a.rank - b.rank);
  const tags = [...counts.values()].sort((a, b) => a.rank - b.rank || b.count - a.count || a.tag.localeCompare(b.tag))
    .map(({ tag, count }) => ({ tag, count }));
  return { tags, hits: ranked.slice(0, limit).map(({ rank: _, ...hit }) => hit), limited: ranked.length > limit,
    milliseconds: performance.now() - started };
}

// Lowercasing can expand Unicode characters (e.g. İ). Preserve editor offsets.
function originalOffset(text: string, folded: string, offset: number) {
  if (text.length === folded.length) return offset;
  let original = 0, lower = 0;
  for (const character of text) {
    if (lower >= offset) break;
    lower += character.toLowerCase().length;
    original += character.length;
  }
  return original;
}
