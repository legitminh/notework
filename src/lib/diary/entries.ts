// Diary entries and the text forms they are read from, without the app's storage, so they
// can be tested and reused on their own.
import type { StateNode } from '../workspace';
import { parseDiaryTime, type DiaryTime } from './time';

export type DiarySource = 'autolog' | 'longform' | 'botlog' | 'legacy';
export interface DiaryEntry {
  key: string;
  source: DiarySource;
  /** How the time was written. */
  stamp: string;
  time: DiaryTime;
  text: string;
  /** The document's name, for longform entries. */
  title?: string;
  /** Who wrote a botlog entry, or what wrote an autolog entry for the person (the assistant). */
  by?: string;
  /** When it was written (ISO). */
  logged?: string;
  node?: StateNode;
  line?: number;
}
export interface DiaryRecord { time: string; text: string; logged: string; by?: string }

export const TAG = /^[ \t]*\\extension[ \t]+diary[ \t]*\[((?:\\.|[^\\\]\r\n])*)\][ \t]*(.*)$/gmi;

const unescape = (value: string) => value.replace(/\\(.)/g, '$1').trim();
export const lineAt = (text: string, index: number) => text.slice(0, index).split('\n').length;

/** The \extension diary[time] lines of a document. */
export function diaryTags(text: string) {
  const tags: { stamp: string; time: DiaryTime; note: string; line: number }[] = [];
  for (const match of text.matchAll(TAG)) {
    const stamp = unescape(match[1]), time = parseDiaryTime(stamp);
    if (time) tags.push({ stamp, time, note: match[2].trim(), line: lineAt(text, match.index) });
  }
  return tags;
}

/** The first line a person wrote, for showing a document in the timeline. */
export function firstLine(text: string) {
  for (const line of text.split('\n')) {
    const value = line.trim();
    if (value && !value.startsWith('\\')) return value.length > 240 ? value.slice(0, 239) + '…' : value;
  }
  return '';
}

/** JSONL diary records; malformed lines are skipped. */
export function parseRecords(text: string) {
  const records: DiaryRecord[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line) as Partial<DiaryRecord>;
      if (typeof value.time === 'string' && typeof value.text === 'string' && typeof value.logged === 'string')
        records.push({ time: value.time, text: value.text, logged: value.logged, ...(typeof value.by === 'string' ? { by: value.by } : {}) });
    } catch { /* A line being written or edited by hand: leave it. */ }
  }
  return records;
}

/** Entries overlapping from..to whose text, title, or author contains `text`. */
export function filterEntries(entries: DiaryEntry[], filter: { from?: string; to?: string; text?: string; sources?: DiarySource[] }) {
  const from = filter.from ? parseDiaryTime(filter.from) : undefined, to = filter.to ? parseDiaryTime(filter.to) : undefined;
  if (filter.from && !from) throw new Error(`“${filter.from}” is not a diary time.`);
  if (filter.to && !to) throw new Error(`“${filter.to}” is not a diary time.`);
  const needle = filter.text?.trim().toLocaleLowerCase();
  return entries.filter((entry) => (!from || entry.time.end > from.start) && (!to || entry.time.start < to.end) &&
    (!filter.sources?.length || filter.sources.includes(entry.source)) &&
    (!needle || [entry.text, entry.title, entry.by].some((value) => value?.toLocaleLowerCase().includes(needle))));
}
