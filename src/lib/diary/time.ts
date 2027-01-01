// Diary times are written as precisely as the person knows them: a year (2026), a month
// (2026-12), a day (2026-12-19), an hour (2026-12-19 14), a minute (2026-12-19 14:05) or a
// second (2026-12-19 14:05:30), in local time. `start..end` is a span; the end may give only
// a time (2026-12-19 14:05..15:30) to stay on the start's day.

import { TIME_PRECISIONS, deviceWallTime, type TimePrecision, type WallTime } from '../datetime-format';

export const PRECISIONS = TIME_PRECISIONS;
export type Precision = TimePrecision;
export interface DiaryTime {
  /** Milliseconds since the epoch: the start of the first period. */
  start: number;
  /** Exclusive end of the last period. */
  end: number;
  /** When a span's last period starts: its written end, for showing. */
  until?: number;
  precision: Precision;
  span: boolean;
}

const full = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2})(?:[ T](\d{1,2})(?::(\d{2})(?::(\d{2}))?)?)?)?)?$/;
const clock = /^(\d{1,2})(?::(\d{2})(?::(\d{2}))?)?$/;

interface Point { parts: number[]; precision: Precision }

function point(text: string, base?: Point): Point | undefined {
  const value = text.trim();
  let parts: number[];
  const date = full.exec(value);
  if (date) parts = date.slice(1).filter((part) => part !== undefined).map(Number);
  else {
    const time = base && base.parts.length >= 3 ? clock.exec(value) : null;
    if (!time) return undefined;
    parts = [...base!.parts.slice(0, 3), ...time.slice(1).filter((part) => part !== undefined).map(Number)];
  }
  const [year, month = 1, day = 1, hour = 0, minute = 0, second = 0] = parts;
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return undefined;
  if (day < 1 || day > new Date(year, month, 0).getDate()) return undefined;
  return { parts, precision: PRECISIONS[parts.length - 1] };
}

const startOf = ({ parts }: Point) => new Date(parts[0], (parts[1] ?? 1) - 1, parts[2] ?? 1, parts[3] ?? 0, parts[4] ?? 0, parts[5] ?? 0).getTime();
function endOf({ parts }: Point) {
  const next = [...parts]; next[next.length - 1] += 1;
  return startOf({ parts: next, precision: 'year' });
}

/** A written diary time, or undefined when it is not one. */
export function parseDiaryTime(text: string): DiaryTime | undefined {
  const [first, second, ...rest] = text.split('..');
  if (rest.length) return undefined;
  const from = point(first);
  if (!from) return undefined;
  if (second === undefined) return { start: startOf(from), end: endOf(from), precision: from.precision, span: false };
  const to = point(second, from);
  if (!to) return undefined;
  const start = startOf(from), end = endOf(to);
  if (end <= start) return undefined;
  return { start, end, until: startOf(to), precision: PRECISIONS[Math.max(PRECISIONS.indexOf(from.precision), PRECISIONS.indexOf(to.precision))], span: true };
}

const two = (value: number) => String(value).padStart(2, '0');

/** Write a moment, as this device shows it, as a diary time with the given precision. */
export const formatDiaryTime = (at: Date, precision: Precision = 'minute') => wallDiaryTime(deviceWallTime(at), precision);

/** Write a clock reading as a diary time with the given precision. */
export function wallDiaryTime(at: WallTime, precision: Precision = 'minute') {
  const parts = [String(at.year), two(at.month), two(at.day), two(at.hour), two(at.minute), two(at.second)];
  const count = PRECISIONS.indexOf(precision) + 1;
  const date = parts.slice(0, Math.min(count, 3)).join('-');
  return count <= 3 ? date : `${date} ${parts.slice(3, count).join(':')}`;
}

/** A local day key (2026-12-19) for grouping. */
export const dayKey = (at: number) => formatDiaryTime(new Date(at), 'day');
