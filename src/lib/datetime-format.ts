// Date and time formats are text with [expressions]: `[year % 100]/[pad month 2]/[pad day 2]`.
// Inside the brackets are the variables below, numbers, + - * / %, parentheses, and functions
// written before their arguments: `pad month 2`, `decimal day 2`, `name month`, `short month`.
// Variables are whole numbers, rounded down; `decimal` reads them with their fraction instead.

export const TIME_PRECISIONS = ['year', 'month', 'day', 'hour', 'minute', 'second'] as const;
export type TimePrecision = (typeof TIME_PRECISIONS)[number];
/** A wall clock reading: what a calendar and clock show, without a time zone. */
export interface WallTime { year: number; month: number; day: number; hour: number; minute: number; second: number; millisecond?: number }
export interface DateTimeFormat { day: string; time: string }

/** What the builder offers, as it is written between the brackets. */
export const FORMAT_WORDS = [
  { label: 'year', insert: '[year]' }, { label: 'month', insert: '[month]' }, { label: 'day', insert: '[day]' },
  { label: 'hour', insert: '[hour]' }, { label: 'minute', insert: '[minute]' }, { label: 'second', insert: '[second]' },
  { label: 'am_pm', insert: '[am_pm]' }, { label: 'weekday', insert: '[weekday]' },
  { label: 'name month', insert: '[name month]' }, { label: 'short month', insert: '[short month]' },
  { label: 'pad', insert: '[pad month 2]' }, { label: 'decimal', insert: '[decimal day 2]' }
] as const;

const YMD = '[pad year 4]-[pad month 2]-[pad day 2]', HMS = '[pad hour 2]:[pad minute 2]:[pad second 2]', HM = '[pad hour 2]:[pad minute 2]';
// Plain `hour % 12` is 0 at noon and midnight, which 12-hour clocks write as 12.
const HM12 = '[(hour + 11) % 12 + 1]:[pad minute 2] [am_pm]';
export const DATE_TIME_PRESETS: readonly { id: string; label: string; format: DateTimeFormat }[] = [
  { id: 'ymd-short', label: 'YY/MM/DD HH:MM:SS', format: { day: '[pad (year % 100) 2]/[pad month 2]/[pad day 2]', time: HMS } },
  { id: 'iso', label: 'YYYY-MM-DD HH:MM:SS', format: { day: YMD, time: HMS } },
  { id: 'iso-minute', label: 'YYYY-MM-DD HH:MM', format: { day: YMD, time: HM } },
  { id: 'mdy', label: 'MM/DD/YYYY, 12-hour', format: { day: '[pad month 2]/[pad day 2]/[pad year 4]', time: HM12 } },
  { id: 'dmy', label: 'DD/MM/YYYY HH:MM', format: { day: '[pad day 2]/[pad month 2]/[pad year 4]', time: HM } },
  { id: 'dmy-dots', label: 'DD.MM.YYYY HH:MM', format: { day: '[pad day 2].[pad month 2].[pad year 4]', time: HM } },
  { id: 'long', label: 'month day, year, 12-hour', format: { day: '[name month] [day], [year]', time: HM12 } },
  { id: 'weekday', label: 'weekday, month day, year, 12-hour', format: { day: '[weekday], [name month] [day], [year]', time: HM12 } },
  { id: 'day-first', label: 'day month year HH:MM', format: { day: '[day] [short month] [year]', time: HM } }
];
export const DEFAULT_FORMAT: DateTimeFormat = DATE_TIME_PRESETS[0].format;
/** The moment samples show: August 30, 1984, a Thursday. */
export const SAMPLE_TIME: WallTime = { year: 1984, month: 8, day: 30, hour: 18, minute: 5, second: 9 };

type Value = number | string;
type Read = (at: WallTime, fraction: boolean) => Value;
interface Expression { read: Read; precision: number }
type Piece = { literal: string } | Expression;

const two = (value: number) => String(value).padStart(2, '0');
/** A calendar day in UTC, only for its weekday, names and month lengths. */
function utcDay(year: number, month: number, day: number) {
  const date = new Date(0); date.setUTCFullYear(year, month - 1, day);
  return date;
}
const named = (at: WallTime, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(utcDay(at.year, at.month, at.day));

function variable(name: TimePrecision, at: WallTime): number {
  const second = at.second + (at.millisecond ?? 0) / 1000, minute = at.minute + second / 60, hour = at.hour + minute / 60, day = at.day + hour / 24;
  if (name === 'second') return second;
  if (name === 'minute') return minute;
  if (name === 'hour') return hour;
  if (name === 'day') return day;
  if (name === 'month') return at.month + (day - 1) / utcDay(at.year, at.month + 1, 0).getUTCDate();
  const start = utcDay(at.year, 1, 1).getTime(), length = utcDay(at.year + 1, 1, 1).getTime() - start;
  return at.year + (utcDay(at.year, at.month, at.day).getTime() - start + (day - at.day) * 86_400_000) / length;
}

const number = (value: Value) => {
  if (typeof value === 'string') throw new Error(`“${value}” is a word, so it cannot be used in math.`);
  return value;
};
const digits = (value: Value, most: number) => {
  const count = Math.floor(number(value));
  if (count < 0 || count > most) throw new Error(`the number of digits goes from 0 to ${most}.`);
  return count;
};
/** Whole numbers print as they are; anything else is rounded down, past floating point noise. */
const whole = (value: Value) => typeof value === 'string' ? value : Math.floor(value + 1e-9);
const print = (value: Value) => {
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('a format cannot divide by zero.');
  return String(whole(value));
};

function parseExpression(source: string): Expression {
  const tokens = source.match(/[A-Za-z_]+|\d+(?:\.\d+)?|[-+*/%()]|\S/g) ?? [];
  let at = 0;
  const take = () => tokens[at++];
  const constant = (read: Read): Expression => ({ read, precision: 0 });
  function factor(): Expression {
    const token = take();
    if (token === undefined) throw new Error(source.trim() ? `“${source.trim()}” is not finished.` : 'write a variable between [ and ].');
    if (/^\d/.test(token)) return constant(() => Number(token));
    if (token === '(') {
      const inner = sum();
      if (take() !== ')') throw new Error(`“${source.trim()}” needs a closing parenthesis.`);
      return inner;
    }
    if (token === '-') { const inner = factor(); return { ...inner, read: (time, fraction) => -number(inner.read(time, fraction)) }; }
    const index = (TIME_PRECISIONS as readonly string[]).indexOf(token);
    if (index >= 0) return { precision: index, read: (time, fraction) => { const value = variable(token as TimePrecision, time); return fraction ? value : Math.floor(value + 1e-9); } };
    if (token === 'weekday') return { precision: 2, read: (time) => named(time, { weekday: 'long' }) };
    if (token === 'am_pm') return { precision: 3, read: (time) => time.hour < 12 ? 'AM' : 'PM' };
    if (token === 'name' || token === 'short') {
      const what = take();
      if (what !== 'month' && what !== 'weekday') throw new Error(`write “${token} month” or “${token} weekday”.`);
      const style = token === 'name' ? 'long' : 'short';
      return what === 'month' ? { precision: 1, read: (time) => named(time, { month: style }) } : { precision: 2, read: (time) => named(time, { weekday: style }) };
    }
    if (token === 'pad' || token === 'decimal') {
      const value = factor(), count = factor(), precision = Math.max(value.precision, count.precision);
      if (token === 'pad') return { precision, read: (time, fraction) => print(value.read(time, fraction)).padStart(digits(count.read(time, false), 20), '0') };
      return { precision, read: (time) => {
        // Rounded down like everything else, so the last moment of a day is never the next day.
        const places = digits(count.read(time, false), 10), scale = 10 ** places;
        return (Math.floor(number(value.read(time, true)) * scale + 1e-6) / scale).toFixed(places);
      } };
    }
    throw new Error(`“${token}” is not a variable.`);
  }
  function chain(next: () => Expression, operators: Record<string, (a: number, b: number) => number>) {
    let left = next();
    while (Object.hasOwn(operators, tokens[at] ?? '')) {
      const apply = operators[take()!], a = left, b = next();
      left = { precision: Math.max(a.precision, b.precision), read: (time, fraction) => apply(number(a.read(time, fraction)), number(b.read(time, fraction))) };
    }
    return left;
  }
  const product = () => chain(factor, { '*': (a, b) => a * b, '/': (a, b) => a / b, '%': (a, b) => a % b });
  const sum = (): Expression => chain(product, { '+': (a, b) => a + b, '-': (a, b) => a - b });
  const result = sum();
  if (at < tokens.length) throw new Error(`“${tokens[at]}” is not expected in “${source.trim()}”.`);
  return result;
}

const parsed = new Map<string, Piece[]>();
function parseFormat(format: string): Piece[] {
  const known = parsed.get(format);
  if (known) return known;
  const pieces: Piece[] = [];
  let literal = '';
  for (let index = 0; index < format.length; index++) {
    const char = format[index];
    if (char === '\\' && index + 1 < format.length) { literal += format[++index]; continue; }
    if (char === ']') throw new Error('a ] has no [ before it. write \\] to show the bracket itself.');
    if (char !== '[') { literal += char; continue; }
    const end = format.indexOf(']', index);
    if (end < 0) throw new Error('a [ is never closed with ]. write \\[ to show the bracket itself.');
    if (literal) pieces.push({ literal });
    literal = '';
    pieces.push(parseExpression(format.slice(index + 1, end)));
    index = end;
  }
  if (literal) pieces.push({ literal });
  if (parsed.size > 100) parsed.clear();
  parsed.set(format, pieces);
  return pieces;
}

/**
 * Write a wall time in a format. With `known`, variables finer than that precision are left out
 * with the separator that led to them, so a log known to the minute never claims a second.
 */
export function formatWallTime(format: string, at: WallTime, known: TimePrecision = 'second') {
  const limit = TIME_PRECISIONS.indexOf(known);
  let result = '', separator = '', shown = false, skipped = false;
  for (const piece of parseFormat(format)) {
    if ('literal' in piece) { separator = skipped && !shown ? '' : separator + piece.literal; continue; }
    if (piece.precision > limit) { separator = ''; skipped = true; continue; }
    result += separator + print(piece.read(at, false));
    separator = ''; shown = true; skipped = false;
  }
  return skipped ? result : result + separator;
}

/** Why a format cannot be used, or undefined when it can. A day's format cannot hold anything finer than days. */
export function formatProblem(format: string, part: keyof DateTimeFormat = 'time') {
  try {
    if (part === 'day' && parseFormat(format).some((piece) => 'precision' in piece && piece.precision > 2)) return 'the day format shows only years, months and days. put hours, minutes and seconds in the time format.';
    return formatWallTime(format, SAMPLE_TIME).trim() ? undefined : 'the format shows nothing.';
  }
  catch (error) { return error instanceof Error ? error.message : String(error); }
}

const clocks = new Map<string, Intl.DateTimeFormat>();
/** What the clock shows at a moment, in a time zone or (without one) this device's. */
export function wallTimeIn(at: Date, zone?: string): WallTime {
  if (!zone) return deviceWallTime(at);
  let clock = clocks.get(zone);
  if (!clock) {
    clock = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    clocks.set(zone, clock);
  }
  const parts = Object.fromEntries(clock.formatToParts(at).map(({ type, value }) => [type, Number(value)]));
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute, second: parts.second, millisecond: at.getMilliseconds() };
}
/** The fields of a Date as this device shows them. */
export const deviceWallTime = (at: Date): WallTime => ({ year: at.getFullYear(), month: at.getMonth() + 1, day: at.getDate(), hour: at.getHours(), minute: at.getMinutes(), second: at.getSeconds(), millisecond: at.getMilliseconds() });

/** A zone's offset at a moment, such as -05:00. */
export function zoneOffset(at: Date, zone?: string) {
  const wall = wallTimeIn(at, zone);
  const utc = utcDay(wall.year, wall.month, wall.day).getTime() + ((wall.hour * 60 + wall.minute) * 60 + wall.second) * 1000;
  const minutes = Math.round((utc - Math.floor(at.getTime() / 1000) * 1000) / 60_000), size = Math.abs(minutes);
  return `${minutes < 0 ? '-' : '+'}${two(Math.floor(size / 60))}:${two(size % 60)}`;
}
export function validZone(zone: string) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true; } catch { return false; }
}
