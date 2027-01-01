// How dates and times are shown, and the time zone “now” is read in. Kept on this device.
import { DEFAULT_FORMAT, deviceWallTime, formatProblem, formatWallTime, validZone, wallTimeIn, zoneOffset, type DateTimeFormat, type TimePrecision } from './datetime-format';

export interface DateTimeConfig extends DateTimeFormat {
  /** An IANA time zone; absent follows this device. */
  zone?: string;
}
export const DATE_TIME_KEY = 'notework:date-time';

function read(): DateTimeConfig {
  try {
    const saved = JSON.parse(localStorage.getItem(DATE_TIME_KEY) ?? 'null') as Partial<DateTimeConfig> | null;
    const usable = (value: unknown, part: keyof DateTimeFormat): value is string => typeof value === 'string' && !formatProblem(value, part);
    return {
      day: usable(saved?.day, 'day') ? saved.day : DEFAULT_FORMAT.day,
      time: usable(saved?.time, 'time') ? saved.time : DEFAULT_FORMAT.time,
      ...(typeof saved?.zone === 'string' && validZone(saved.zone) ? { zone: saved.zone } : {})
    };
  } catch { return { ...DEFAULT_FORMAT }; }
}

class DateTimeState {
  config = $state.raw<DateTimeConfig>(read());
  /** Save changes; false when they only last for this session. */
  save(change: Partial<DateTimeConfig>) {
    const { zone, ...format } = { ...this.config, ...change };
    this.config = { ...format, ...(zone ? { zone } : {}) };
    try { localStorage.setItem(DATE_TIME_KEY, JSON.stringify(this.config)); return true; }
    catch { return false; }
  }
  /** Re-read after another window changed it. */
  reload() { this.config = read(); }

  get zoneName() { return this.config.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone; }
  /** What the clock shows now, or at a moment, in the chosen zone. */
  wall(at = new Date()) { return wallTimeIn(at, this.config.zone); }
  /** Written times have no zone, so they are held as this device's Dates with the same fields; this is now, held the same way. */
  now(at = new Date()) {
    const wall = this.wall(at);
    return new Date(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second, wall.millisecond ?? 0);
  }
  offset(at = new Date()) { return zoneOffset(at, this.config.zone); }
  formatDay(at: Date, known: TimePrecision = 'day') { return formatWallTime(this.config.day, deviceWallTime(at), known); }
  formatTime(at: Date, known: TimePrecision = 'second') { return formatWallTime(this.config.time, deviceWallTime(at), known); }
  /** A moment described for a model. */
  describe(at = new Date()) {
    const { year, month, day, hour, minute, second } = this.wall(at), two = (value: number) => String(value).padStart(2, '0');
    return `${formatWallTime('[weekday]', this.wall(at))} ${year}-${two(month)}-${two(day)} ${two(hour)}:${two(minute)}:${two(second)} ${this.offset(at)} · ${this.zoneName}`;
  }
}
export const dateTime = new DateTimeState();
