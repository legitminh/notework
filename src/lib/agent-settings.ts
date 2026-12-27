// Agent gateway settings: profiles, what each may do, and which resources it may use.
// Settings live in localStorage (shared by every window of the app); only SHA-256
// hashes of the profile tokens are kept, and only those reach the native app.
import { ROOT, nodeId } from './workspace';
import { isNativeApp } from './native-fs';
import { diary, diaryToolSchemas } from './diary-config.svelte';

export const AGENT_ACTIONS = [
  { id: 'read', label: 'read files and folders' },
  { id: 'search', label: 'search' },
  { id: 'create', label: 'create files and folders' },
  { id: 'edit', label: 'edit file contents' },
  { id: 'rename', label: 'rename' },
  { id: 'move', label: 'move' },
  { id: 'link', label: 'manage links' },
  { id: 'delete', label: 'delete' },
  { id: 'diary-log', label: 'log to the diary' },
  { id: 'diary-query', label: 'query the diary' }
] as const;
export type AgentAction = (typeof AGENT_ACTIONS)[number]['id'];
export type ActionRule = 'allow' | 'ask' | 'never';
export const ACTION_RULES: readonly ActionRule[] = ['allow', 'ask', 'never'];
/** `write` is read+write; what writing allows is further limited by the action rules. */
export type Access = 'off' | 'read' | 'write';
export const accessLabel = (access: Access) => access === 'write' ? 'read+write' : access;

export interface AgentProfile {
  id: string;
  name: string;
  tokenHash: string;
  paused: boolean;
  actions: Record<AgentAction, ActionRule>;
  /** Explicit access by resource id (`root` is home). Children inherit their nearest folder's access. */
  access: Record<string, Access>;
  /** A document whose text is added to what the agent is told when it connects. */
  instructions?: string;
}
export interface AgentSettings { enabled: boolean; port: number; profiles: AgentProfile[] }
export interface AgentLogEntry { at: number; profile: string; tool: string; target: string; outcome: 'done' | 'declined' | 'refused' | 'failed'; detail?: string }
export interface GatewayStatus { running: boolean; port: number; error: string | null }

export const DEFAULT_AGENT_PORT = 47821;
const SETTINGS_KEY = 'notework:agents';
const LOG_KEY = 'notework:agent-log';
const LOG_LIMIT = 200;

const defaults = (): AgentSettings => ({ enabled: false, port: DEFAULT_AGENT_PORT, profiles: [] });

export function readAgentSettings(): AgentSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as Partial<AgentSettings> | null;
    if (!saved || typeof saved !== 'object') return defaults();
    const port = Number.isInteger(saved.port) && saved.port! >= 1024 && saved.port! <= 65535 ? saved.port! : DEFAULT_AGENT_PORT;
    const profiles = Array.isArray(saved.profiles) ? saved.profiles.filter((profile) => profile && typeof profile.id === 'string').map((profile) => ({
      ...profile,
      actions: { ...neverActions(), ...profile.actions },
      access: { ...profile.access }
    })) : [];
    return { enabled: saved.enabled === true, port, profiles };
  } catch { return defaults(); }
}

/** Save settings and hand the token hashes to the native app's gateway. */
export async function saveAgentSettings(settings: AgentSettings): Promise<GatewayStatus | undefined> {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }
  catch { throw new Error('agent settings could not be saved in this browser.'); }
  return configureGateway(settings);
}

export async function configureGateway(settings = readAgentSettings()): Promise<GatewayStatus | undefined> {
  if (!isNativeApp()) return undefined;
  return window.__TAURI_INTERNALS__!.invoke<GatewayStatus>('agent_gateway_configure', { config: {
    enabled: settings.enabled, port: settings.port,
    profiles: settings.profiles.map(({ id, tokenHash, paused }) => ({ id, tokenHash, paused })),
    // Extension tools are listed only while their extension is added.
    extraTools: diary.config.installed ? diaryToolSchemas : []
  } });
}

const neverActions = () => Object.fromEntries(AGENT_ACTIONS.map(({ id }) => [id, 'never'])) as Record<AgentAction, ActionRule>;

/** A new token, shown once; only its hash is kept. */
export async function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = 'nw_' + btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return { token, hash: await sha256(token) };
}

async function sha256(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** A new profile can do nothing until the person allows actions and resources. */
export async function createProfile(name: string) {
  const { token, hash } = await newToken();
  const profile: AgentProfile = { id: crypto.randomUUID(), name, tokenHash: hash, paused: false, actions: neverActions(), access: {} };
  return { profile, token };
}

/** The ids whose access a resource falls back to: itself, then each containing folder in its source. */
function lineage(id: string) {
  if (id === ROOT) return [ROOT];
  const [sourceId, ...path] = JSON.parse(id) as string[];
  return Array.from({ length: path.length + 1 }, (_, index) => nodeId(sourceId, path.slice(0, path.length - index)));
}

/** Effective access and where it was set (undefined: nothing set, so off). */
export function accessOf(profile: AgentProfile, id: string): { level: Access; from?: string } {
  for (const candidate of lineage(id)) {
    const level = profile.access[candidate];
    if (level) return { level, from: candidate };
  }
  return { level: 'off' };
}

/** Whether something inside a folder is set differently from the folder itself. */
export function mixedBelow(profile: AgentProfile, id: string) {
  if (id === ROOT) return false;
  const prefix = JSON.parse(id) as string[];
  const level = accessOf(profile, id).level;
  return Object.entries(profile.access).some(([key, value]) => {
    if (key === ROOT || key === id) return false;
    const parts = JSON.parse(key) as string[];
    return parts.length > prefix.length && prefix.every((part, index) => parts[index] === part) && value !== level;
  });
}

const within = (id: string, prefix: string[]) => {
  if (id === ROOT) return false;
  const parts = JSON.parse(id) as string[];
  return prefix.every((part, index) => parts[index] === part);
};

/** Follow renamed and moved resources so their access goes with them. */
export function remapAgentAccess(remap: (id: string) => string) {
  const settings = readAgentSettings();
  let changed = false;
  for (const profile of settings.profiles) {
    const access: Record<string, Access> = {};
    for (const [id, level] of Object.entries(profile.access)) {
      const next = remap(id);
      if (next !== id) changed = true;
      access[next] = level;
    }
    profile.access = access;
    if (profile.instructions && remap(profile.instructions) !== profile.instructions) { profile.instructions = remap(profile.instructions); changed = true; }
  }
  if (changed) void saveAgentSettings(settings).catch(() => {});
}

/** Drop access set on a deleted or removed resource and everything inside it. */
export function forgetAgentAccess(id: string) {
  if (id === ROOT) return;
  const prefix = JSON.parse(id) as string[];
  const settings = readAgentSettings();
  let changed = false;
  for (const profile of settings.profiles) {
    for (const key of Object.keys(profile.access)) {
      if (within(key, prefix)) { delete profile.access[key]; changed = true; }
    }
    if (profile.instructions && within(profile.instructions, prefix)) { delete profile.instructions; changed = true; }
  }
  if (changed) void saveAgentSettings(settings).catch(() => {});
}

export function readAgentLog(): AgentLogEntry[] {
  try {
    const entries = JSON.parse(localStorage.getItem(LOG_KEY) ?? '[]');
    return Array.isArray(entries) ? entries : [];
  } catch { return []; }
}

export function logAgentCall(entry: AgentLogEntry) {
  try { localStorage.setItem(LOG_KEY, JSON.stringify([entry, ...readAgentLog()].slice(0, LOG_LIMIT))); }
  catch { /* The log is a convenience; calls still work without it. */ }
  document.dispatchEvent(new CustomEvent('notework-agent-log'));
}
