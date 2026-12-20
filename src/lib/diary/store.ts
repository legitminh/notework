// The diary's data, read from three kinds of source into one timeline:
// - longform: the person's own documents, joined by a \extension diary[time] line;
// - autolog: quick logs the person writes in the diary pane, as JSONL, one file per month;
// - botlog: logs written by agents over MCP, in the same JSONL form, with who wrote them.
// Months the assistant's old diary wrote (d19[h14.05; …] in biography/2026/12) are read too.
import { assetTypes, type AssetType } from '../asset-types';
import { createAsset } from '../create-asset';
import { renameResource } from '../rename-resource';
import { cleanFilename } from '../filenames';
import { decodedChunks, encodedChunks, inspectText, inspectTextFile } from '../text-resource';
import { writeResourceContent } from '../resource-content';
import { loadAssistantConfig } from '../assistant-config';
import { hasKnownExtension, isMainName, withoutNtw } from '../notework-files';
import { ROOT, nodeId, parentId, type StateNode, type Workspace } from '../workspace';
import type { LocalFile } from '../filesystem';
import { DEFAULT_AUTOLOG, DEFAULT_BOTLOG, DEFAULT_LONGFORM, DIARY_FOLDER, type DiaryConfig } from '../diary-config.svelte';
import { formatDiaryTime, parseDiaryTime } from './time';
import { diaryTags, firstLine, lineAt, parseRecords, type DiaryEntry, type DiaryRecord } from './entries';

export { filterEntries, diaryTags, parseRecords, type DiaryEntry, type DiaryRecord, type DiarySource } from './entries';

const folderType = assetTypes.find(({ id }) => id === 'folder')!;
const jsonlType: AssetType = { id: 'jsonl', label: 'log file', kind: 'file', extension: '.jsonl', initialContent: () => '' };
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const LEGACY = /^(?:d)?(\d{1,2})\[h(\d{1,2})\.(\d{2});[ \t]*(.*)\][ \t]*$/gm;
const textName = /\.(?:ntw|md|markdown|txt|text)$/i;

async function child(workspace: Workspace, folder: StateNode | null, name: string) {
  if (!folder) {
    for (const id of workspace.data.rootIds) {
      const node = await workspace.node(id).catch(() => undefined);
      if (node?.name === name) return node;
    }
    return undefined;
  }
  try { return await workspace.node(nodeId(folder.sourceId, [...folder.path, name])); }
  catch { return undefined; }
}

/** A folder by name inside another (or at home), created when missing. */
export async function ensureFolder(workspace: Workspace, parent: StateNode | null, name: string) {
  const existing = await child(workspace, parent, name);
  if (existing) {
    if (existing.kind !== 'directory') throw new Error(`${workspace.label(existing)} must be a folder.`);
    return existing;
  }
  return createAsset(workspace, parent, name, folderType);
}

/** extension/diary at home, created when missing. */
export async function diaryFolder(workspace: Workspace) {
  let folder: StateNode | null = null;
  for (const name of DIARY_FOLDER) folder = await ensureFolder(workspace, folder, name);
  return folder!;
}
export const defaultFolders = { longform: DEFAULT_LONGFORM, autolog: DEFAULT_AUTOLOG, botlog: DEFAULT_BOTLOG };

async function readText(workspace: Workspace, node: StateNode) {
  const handle = await workspace.handle(node.id) as LocalFile;
  const file = await handle.getFile();
  if (file.size > MAX_TEXT_BYTES) return undefined;
  const format = await inspectTextFile(file, workspace.format(node.id));
  if (!format) return undefined;
  let text = '';
  for await (const chunk of decodedChunks(file, format)) text += chunk;
  return { handle, format, text: text.replace(/\r\n?/g, '\n') };
}

async function walk(workspace: Workspace, folder: StateNode, visit: (node: StateNode) => Promise<void>, signal?: AbortSignal, seen = new Set<string>()) {
  if (seen.has(folder.id)) return;
  seen.add(folder.id);
  for (const node of await workspace.children(folder.id).catch(() => [])) {
    signal?.throwIfAborted();
    if (node.missing || node.name === '.git') continue;
    if (node.kind === 'directory') await walk(workspace, node, visit, signal, seen);
    else await visit(node);
  }
}

export interface TimelineOptions {
  signal?: AbortSignal;
  /** Whether a longform document may be read (agents see only what their profile may read). */
  readable?: (node: StateNode) => boolean;
}

/** Every diary entry, oldest first. Folders that cannot be read are reported, not fatal. */
export async function loadTimeline(workspace: Workspace, config: DiaryConfig, options: TimelineOptions = {}) {
  const entries: DiaryEntry[] = [], errors: string[] = [];
  const folder = async (id: string | undefined, what: string) => {
    if (!id) return undefined;
    try {
      const node = await workspace.node(id);
      if (node.kind === 'directory') return node;
    } catch { /* Reported below. */ }
    errors.push(`the ${what} folder is missing. choose it again in the diary's setup.`);
    return undefined;
  };
  for (const id of config.longform) {
    const root = await folder(id, 'longform');
    if (!root) continue;
    await walk(workspace, root, async (node) => {
      if (node.media || node.drawing || (!textName.test(node.name) && hasKnownExtension(node.name)) || (options.readable && !options.readable(node))) return;
      const read = await readText(workspace, node).catch(() => undefined);
      if (!read || !/\\extension[ \t]+diary/i.test(read.text)) return;
      const title = isMainName(node.name, node.path.at(-2)) ? node.path.at(-2) ?? node.name : withoutNtw(node.name);
      const summary = firstLine(read.text);
      for (const tag of diaryTags(read.text)) {
        entries.push({ key: `${node.id}:${tag.line}`, source: 'longform', stamp: tag.stamp, time: tag.time,
          text: tag.note || summary || title, title, node, line: tag.line });
      }
    }, options.signal);
  }
  for (const source of ['autolog', 'botlog'] as const) {
    const root = await folder(config[source], source);
    if (!root) continue;
    for (const node of await workspace.children(root.id).catch(() => [])) {
      if (node.kind !== 'file' || !node.name.toLowerCase().endsWith('.jsonl')) continue;
      const read = await readText(workspace, node).catch(() => undefined);
      if (!read) continue;
      parseRecords(read.text).forEach((record, index) => {
        const time = parseDiaryTime(record.time);
        if (time) entries.push({ key: `${node.id}:${index}`, source, stamp: record.time, time, text: record.text, logged: record.logged, by: record.by, node });
      });
    }
  }
  await legacyEntries(workspace, entries).catch(() => {});
  entries.sort((a, b) => a.time.start - b.time.start || a.time.end - b.time.end || (a.logged ?? '').localeCompare(b.logged ?? ''));
  return { entries, errors };
}

/** Months the assistant's diary wrote before the diary was an extension. */
async function legacyEntries(workspace: Workspace, entries: DiaryEntry[]) {
  const { config } = await loadAssistantConfig(workspace);
  if (!config.biography) return;
  const biography = await workspace.node(config.biography).catch(() => undefined);
  if (biography?.kind !== 'directory') return;
  for (const year of await workspace.children(biography.id)) {
    if (year.kind !== 'directory' || !/^\d{4}$/.test(year.name)) continue;
    for (const month of await workspace.children(year.id)) {
      const number = /^(0[1-9]|1[0-2])(?:\.ntw)?$/.exec(month.name)?.[1];
      if (month.kind !== 'file' || !number) continue;
      const read = await readText(workspace, month).catch(() => undefined);
      if (!read) continue;
      for (const match of read.text.matchAll(LEGACY)) {
        const stamp = `${year.name}-${number}-${match[1].padStart(2, '0')} ${match[2].padStart(2, '0')}:${match[3]}`;
        const time = parseDiaryTime(stamp);
        if (time) entries.push({ key: `${month.id}:${match.index}`, source: 'legacy', stamp, time, text: match[4].trim(), node: month, line: lineAt(read.text, match.index) });
      }
    }
  }
}

let writing = Promise.resolve();

/** Append a record to its month's JSONL file in a log folder. Writes run one at a time. */
export function writeRecord(workspace: Workspace, folderId: string, record: DiaryRecord) {
  const run = async () => {
    const folder = await workspace.node(folderId).catch(() => undefined);
    if (folder?.kind !== 'directory') throw new Error('the diary log folder is missing. choose it again in the diary\'s setup.');
    const name = `${record.logged.slice(0, 7)}.jsonl`;
    let node = await child(workspace, folder, name);
    if (!node) node = await createAsset(workspace, folder, name, jsonlType);
    if (node.kind !== 'file') throw new Error(`${workspace.label(node)} must be a file.`);
    const handle = await workspace.handle(node.id) as LocalFile;
    const format = await inspectText(handle);
    if (!format) throw new Error(`${node.name} is not text.`);
    const read = await readText(workspace, node);
    const before = read?.text.replace(/\n*$/, '') ?? '';
    const repository = workspace.github(node.sourceId), checkpoint = repository?.checkpoint();
    await writeResourceContent(handle, node.storage, encodedChunks([before, before ? '\n' : '', JSON.stringify(record), '\n'], format));
    if (repository && checkpoint) await repository.commit(checkpoint, `diary: log in ${node.name}`);
    return node;
  };
  const next = writing.then(run, run);
  writing = next.then(() => {}, () => {});
  return next;
}

/** A record for something logged now; time defaults to now, to the minute. */
export function newRecord(text: string, time?: string, by?: string): DiaryRecord {
  const value = text.trim();
  if (!value) throw new Error('the log is empty.');
  const now = new Date();
  const stamp = time?.trim() || formatDiaryTime(now, 'minute');
  if (!parseDiaryTime(stamp)) throw new Error(`“${stamp}” is not a diary time. write it like 2026-12-19 14:05, as precisely as you know it.`);
  // `logged` keeps the local offset, so its month matches the person's calendar.
  const offset = -now.getTimezoneOffset(), sign = offset < 0 ? '-' : '+', abs = Math.abs(offset);
  const local = new Date(now.getTime() + offset * 60_000).toISOString().slice(0, 19);
  const logged = `${local}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  return { time: stamp, text: value, logged, ...(by ? { by } : {}) };
}

/**
 * Resolve the setup's folder choices: chosen folders by id (`root` is home), and defaults created
 * inside extension/diary. A log folder given a new name in the same place is renamed, so its logs stay.
 */
export async function installFolders(workspace: Workspace, previous: DiaryConfig, choice: { longform: (string | null)[]; autologParent: string | null; autologName: string; botlogParent: string | null; botlogName: string }) {
  let base: StateNode | undefined;
  const diaryBase = async () => base ??= await diaryFolder(workspace);
  const parent = async (id: string | null): Promise<StateNode | null> => {
    if (id === null) return diaryBase();
    if (id === ROOT) return null;
    const node = await workspace.node(id);
    if (node.kind !== 'directory') throw new Error(`${workspace.label(node)} is not a folder.`);
    return node;
  };
  const longform: string[] = [];
  for (const id of choice.longform) {
    const node = id ? (await parent(id))! : await ensureFolder(workspace, await diaryBase(), DEFAULT_LONGFORM);
    if (!longform.includes(node.id)) longform.push(node.id);
  }
  const logFolder = async (kind: 'autolog' | 'botlog', parentChoice: string | null, input: string) => {
    const name = cleanFilename(input) || (kind === 'autolog' ? DEFAULT_AUTOLOG : DEFAULT_BOTLOG);
    const place = await parent(parentChoice), placeId = place?.id ?? ROOT;
    const old = previous[kind] ? await workspace.node(previous[kind]).catch(() => undefined) : undefined;
    if (old?.kind === 'directory' && parentId(old) === placeId && old.name !== name && !await child(workspace, place, name))
      return (await renameResource(workspace, old, name)).node;
    return ensureFolder(workspace, place, name);
  };
  const autolog = await logFolder('autolog', choice.autologParent, choice.autologName);
  const botlog = await logFolder('botlog', choice.botlogParent, choice.botlogName);
  if (autolog.id === botlog.id) throw new Error('autolog and botlog need different folders.');
  return { longform: longform.map((id) => id === autolog.id || id === botlog.id ? undefined : id).filter((id): id is string => !!id), autolog: autolog.id, botlog: botlog.id };
}
