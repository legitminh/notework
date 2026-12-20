// The diary is an official extension: its code ships with Notework but is loaded only once the
// person adds it from app settings → extensions. Only this small record of whether it is added,
// and which folders it uses, is part of the core app. Like agent settings it is kept on this
// device, and resource ids follow renames and moves.
import { ROOT } from './workspace';

export interface DiaryConfig {
  installed: boolean;
  /** Folders searched for documents tagged with \extension diary[…]. */
  longform: string[];
  /** The folder the diary's own quick logs are written to. */
  autolog?: string;
  /** The folder logs not written by the person (agents) go to. */
  botlog?: string;
}

const KEY = 'notework:extension:diary';
export const DIARY_FOLDER = ['extension', 'diary'] as const;
export const DEFAULT_LONGFORM = 'longformlog';
export const DEFAULT_AUTOLOG = 'autolog';
export const DEFAULT_BOTLOG = 'botlog';

function read(): DiaryConfig {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<DiaryConfig> | null;
    if (!saved || typeof saved !== 'object') return { installed: false, longform: [] };
    return {
      installed: saved.installed === true,
      longform: Array.isArray(saved.longform) ? saved.longform.filter((id) => typeof id === 'string') : [],
      ...(typeof saved.autolog === 'string' ? { autolog: saved.autolog } : {}),
      ...(typeof saved.botlog === 'string' ? { botlog: saved.botlog } : {})
    };
  } catch { return { installed: false, longform: [] }; }
}

class DiaryState {
  config = $state<DiaryConfig>(read());
  save(config: DiaryConfig) {
    this.config = config;
    try { localStorage.setItem(KEY, JSON.stringify(config)); }
    catch { throw new Error('diary settings could not be saved in this browser.'); }
    document.dispatchEvent(new CustomEvent('notework-diary-changed'));
  }
  /** Re-read after another window changed it. */
  reload() { this.config = read(); }
}
export const diary = new DiaryState();

const within = (id: string, prefix: string[]) => {
  if (id === ROOT) return false;
  const parts = JSON.parse(id) as string[];
  return prefix.every((part, index) => parts[index] === part);
};

/** Follow renamed and moved folders. */
export function remapDiaryConfig(remap: (id: string) => string) {
  const { config } = diary;
  const next = { ...config, longform: config.longform.map(remap),
    ...(config.autolog ? { autolog: remap(config.autolog) } : {}), ...(config.botlog ? { botlog: remap(config.botlog) } : {}) };
  if (JSON.stringify(next) !== JSON.stringify(config)) { try { diary.save(next); } catch { /* Kept for this session. */ } }
}

/** Forget a deleted or removed folder and everything inside it. */
export function forgetDiaryFolder(id: string) {
  if (id === ROOT) return;
  const prefix = JSON.parse(id) as string[], { config } = diary;
  const keep = (value?: string) => value && !within(value, prefix) ? value : undefined;
  const next: DiaryConfig = { installed: config.installed, longform: config.longform.filter((item) => !within(item, prefix)) };
  if (keep(config.autolog)) next.autolog = config.autolog;
  if (keep(config.botlog)) next.botlog = config.botlog;
  if (JSON.stringify(next) !== JSON.stringify(config)) { try { diary.save(next); } catch { /* Kept for this session. */ } }
}

/** The MCP tools the diary adds while it is installed. The native gateway lists these beside its own. */
export const diaryToolSchemas = [
  {
    name: 'diary_log',
    title: 'log to the diary',
    description: 'Write a time-stamped log to the person\'s diary, in its botlog. time is when the event happened, as precisely as known: 2026, 2026-12, 2026-12-19, 2026-12-19 14, 2026-12-19 14:05, 2026-12-19 14:05:30, or a span such as 2026-12-19 14:05..15:30. Omit time for now.',
    inputSchema: { type: 'object', properties: {
      text: { type: 'string', minLength: 1 },
      time: { type: 'string' }
    }, required: ['text'], additionalProperties: false }
  },
  {
    name: 'diary_query',
    title: 'query the diary',
    description: 'Read the person\'s diary timeline: their own logs (autolog), documents tagged with \\extension diary[time] (longform), and logs from agents (botlog), oldest first. Filter by from/to (diary times), text, and sources.',
    inputSchema: { type: 'object', properties: {
      from: { type: 'string' }, to: { type: 'string' }, text: { type: 'string' },
      sources: { type: 'array', items: { type: 'string', enum: ['autolog', 'longform', 'botlog', 'legacy'] } },
      limit: { type: 'integer', minimum: 1, maximum: 500 }
    }, additionalProperties: false },
    annotations: { readOnlyHint: true }
  }
] as const;
