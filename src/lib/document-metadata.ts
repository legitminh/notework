/** Visible, portable metadata stored directly in Notework text resources. */
export interface DocumentMetadata {
  tags: string[];
  aliases: string[];
  summary?: string;
  index?: 'include' | 'exclude';
}

export interface MetadataChanges {
  addTags?: string[];
  removeTags?: string[];
  addAliases?: string[];
  removeAliases?: string[];
  summary?: string | null;
  index?: 'include' | 'exclude' | null;
}

export interface MetadataSearch {
  text: string;
  tags: string[];
  excludeTags: string[];
}

const command = /^[ \t]*\\(tag|alias|summary|index)(?:\[((?:\\.|[^\\\]\r\n])*)\]|[ \t]+([^\r\n]+))[ \t]*$/i;

export const fold = (value: string) => value.normalize('NFC').toLocaleLowerCase();

/** Comma-separated arguments; a backslash quotes the next comma, bracket, or backslash. */
export function metadataArguments(value: string) {
  const result: string[] = [];
  let part = '', escaped = false;
  for (const character of value) {
    if (escaped) { part += character; escaped = false; }
    else if (character === '\\') escaped = true;
    else if (character === ',') { if (part.trim()) result.push(part.trim()); part = ''; }
    else part += character;
  }
  if (escaped) part += '\\';
  if (part.trim()) result.push(part.trim());
  return result;
}

const metadataValue = (value: string) => value.replace(/\\(.)/g, '$1');

const unique = (values: string[]) => {
  const seen = new Set<string>();
  return values.map((value) => value.trim()).filter((value) => {
    const key = fold(value);
    if (!value || seen.has(key)) return false;
    seen.add(key); return true;
  });
};

export function readDocumentMetadata(text: string): DocumentMetadata {
  const metadata: DocumentMetadata = { tags: [], aliases: [] };
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const match = command.exec(line);
    if (!match) continue;
    const name = match[1].toLowerCase(), body = match[2] ?? match[3] ?? '';
    if (name === 'tag') metadata.tags.push(...metadataArguments(body));
    else if (name === 'alias') metadata.aliases.push(...metadataArguments(body));
    else if (name === 'summary') metadata.summary = metadataValue(body).trim() || undefined;
    else if (name === 'index' && /^(include|exclude)$/i.test(body.trim())) metadata.index = fold(body.trim()) as 'include' | 'exclude';
  }
  metadata.tags = unique(metadata.tags);
  metadata.aliases = unique(metadata.aliases);
  return metadata;
}

const escaped = (value: string) => value.replace(/\\/g, '\\\\').replace(/,/g, '\\,').replace(/\]/g, '\\]');
const escapedValue = (value: string) => value.replace(/\\/g, '\\\\').replace(/\]/g, '\\]');
const line = (name: string, values: string[]) => values.length ? `\\${name}[${values.map(escaped).join(', ')}]` : undefined;

export function writeDocumentMetadata(text: string, changes: MetadataChanges) {
  const normalized = text.replace(/\r\n?/g, '\n');
  const metadata = readDocumentMetadata(normalized);
  const remove = (values: string[], removed: string[] = []) => {
    const keys = new Set(removed.map(fold));
    return values.filter((value) => !keys.has(fold(value)));
  };
  metadata.tags = unique([...remove(metadata.tags, changes.removeTags), ...(changes.addTags ?? [])]);
  metadata.aliases = unique([...remove(metadata.aliases, changes.removeAliases), ...(changes.addAliases ?? [])]);
  if (changes.summary !== undefined) metadata.summary = changes.summary?.trim() || undefined;
  if (changes.index !== undefined) metadata.index = changes.index ?? undefined;

  const body = normalized.split('\n').filter((item) => !command.test(item));
  while (body[0] === '') body.shift();
  const header = [line('tag', metadata.tags), line('alias', metadata.aliases),
    metadata.summary ? `\\summary[${escapedValue(metadata.summary)}]` : undefined,
    metadata.index ? `\\index[${metadata.index}]` : undefined].filter((item): item is string => !!item);
  const result = [...header, ...(header.length && body.length ? [''] : []), ...body].join('\n');
  return { text: result, metadata };
}

/** Extract tag: and -tag: filters while leaving the remaining literal query intact. */
export function parseMetadataSearch(query: string): MetadataSearch {
  const tags: string[] = [], excludeTags: string[] = [], text: string[] = [];
  const tokens = query.match(/(?:^|\s)(-?tag:(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s]+))/gi) ?? [];
  let cursor = 0;
  for (const token of tokens) {
    const start = query.indexOf(token, cursor), raw = token.trim();
    text.push(query.slice(cursor, start)); cursor = start + token.length;
    const negative = raw.startsWith('-');
    let value = raw.slice(negative ? 5 : 4);
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    value = value.replace(/\\([\\"'])/g, '$1').trim();
    if (value) (negative ? excludeTags : tags).push(value);
  }
  text.push(query.slice(cursor));
  return { text: text.join(' ').trim().replace(/[ \t]{2,}/g, ' '), tags: unique(tags), excludeTags: unique(excludeTags) };
}

export function metadataMatches(metadata: DocumentMetadata, tags: string[], excludeTags: string[]) {
  const present = new Set(metadata.tags.map(fold));
  return tags.every((tag) => present.has(fold(tag))) && excludeTags.every((tag) => !present.has(fold(tag)));
}

