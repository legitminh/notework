import { assetTypes } from './asset-types';
import { findTextFile } from './notework-files';
import { createAsset } from './create-asset';
import { decodedChunks, encodedChunks, inspectText, inspectTextFile } from './text-resource';
import { writeResourceContent } from './resource-content';
import { ROOT, nodeId, type StateNode, type Workspace } from './workspace';
import type { LocalFile } from './filesystem';

export type ModelProvider = 'ollama' | 'openai-compatible' | 'anthropic';
export interface ModelConnection {
  id: string;
  name: string;
  provider: ModelProvider;
  endpoint: string;
  model: string;
  credential?: string;
}
export interface AssistantConfig {
  connections: ModelConnection[];
  name?: string;
  default?: string;
  scope?: string;
  biography?: string;
  diary?: boolean;
  diaryDayPrefix?: 'd';
  learn?: boolean;
}

export const ASSISTANT_FOLDER = 'app.assistant';
export const ASSISTANT_CONFIG = 'connections';
const connectionBlock = /^\\assistant_connection\[\s*\n([\s\S]*?)^\][ \t]*$/gmi;
const defaultLine = /^\\assistant_default\[((?:\\.|[^\\\]\r\n])*)\][ \t]*$/mi;
const preferenceLine = /^\\assistant_(name|scope|biography|diary|diary_day_prefix|learn)\[((?:\\.|[^\\\]\r\n])*)\][ \t]*$/gmi;

export function parseAssistantConfig(text: string): AssistantConfig {
  const connections: ModelConnection[] = [];
  for (const match of text.replace(/\r\n?/g, '\n').matchAll(connectionBlock)) {
    const values: Record<string, unknown> = {};
    for (const line of match[1].split('\n')) {
      const field = /^([a-z_]+)=(.*)$/.exec(line.trim());
      if (!field) continue;
      try { values[field[1]] = JSON.parse(field[2]); } catch { /* Keep malformed source visible and skip the field. */ }
    }
    if (typeof values.id !== 'string' || typeof values.name !== 'string' || typeof values.endpoint !== 'string' || typeof values.model !== 'string' ||
      (values.provider !== 'ollama' && values.provider !== 'openai-compatible' && values.provider !== 'anthropic')) continue;
    connections.push({ id: values.id, name: values.name, provider: values.provider, endpoint: values.endpoint, model: values.model,
      ...(typeof values.credential === 'string' && values.credential ? { credential: values.credential } : {}) });
  }
  const selected = defaultLine.exec(text)?.[1].replace(/\\(.)/g, '$1').trim();
  const config: AssistantConfig = { connections, ...(selected && connections.some(({ id }) => id === selected) ? { default: selected } : {}) };
  for (const match of text.matchAll(preferenceLine)) {
    const value = match[2].replace(/\\(.)/g, '$1').trim();
    if (match[1] === 'diary' || match[1] === 'learn') config[match[1]] = value === 'on';
    else if (match[1] === 'diary_day_prefix' && value === 'd') config.diaryDayPrefix = 'd';
    else if (value) config[match[1] as 'name' | 'scope' | 'biography'] = value;
  }
  return config;
}

export function serializeAssistantConfig(config: AssistantConfig) {
  const blocks = config.connections.map((connection) => [
    '\\assistant_connection[',
    `  id=${JSON.stringify(connection.id)}`,
    `  name=${JSON.stringify(connection.name)}`,
    `  provider=${JSON.stringify(connection.provider)}`,
    `  endpoint=${JSON.stringify(connection.endpoint)}`,
    `  model=${JSON.stringify(connection.model)}`,
    ...(connection.credential ? [`  credential=${JSON.stringify(connection.credential)}`] : []),
    ']'
  ].join('\n'));
  if (config.default) blocks.unshift(`\\assistant_default[${config.default.replace(/\\/g, '\\\\').replace(/\]/g, '\\]')}]`);
  const escaped = (value: string) => value.replace(/\\/g, '\\\\').replace(/\]/g, '\\]');
  if (config.name) blocks.unshift(`\\assistant_name[${escaped(config.name)}]`);
  if (config.scope) blocks.unshift(`\\assistant_scope[${escaped(config.scope)}]`);
  if (config.biography) blocks.unshift(`\\assistant_biography[${escaped(config.biography)}]`);
  if (config.diaryDayPrefix) blocks.unshift(`\\assistant_diary_day_prefix[${config.diaryDayPrefix}]`);
  if (config.learn !== undefined) blocks.unshift(`\\assistant_learn[${config.learn ? 'on' : 'off'}]`);
  if (config.diary !== undefined) blocks.unshift(`\\assistant_diary[${config.diary ? 'on' : 'off'}]`);
  blocks.unshift('\\index[exclude]');
  return blocks.join('\n\n') + '\n';
}

async function directRoot(workspace: Workspace, name: string) {
  for (const id of workspace.data.rootIds) {
    const node = await workspace.node(id).catch(() => undefined);
    if (node?.name === name) return node;
  }
}

export async function assistantFolder(workspace: Workspace, create = false) {
  const existing = await directRoot(workspace, ASSISTANT_FOLDER);
  if (existing) {
    if (existing.kind !== 'directory') throw new Error(`${ASSISTANT_FOLDER} exists but is not a folder.`);
    return existing;
  }
  if (!create) return undefined;
  return createAsset(workspace, null, ASSISTANT_FOLDER, assetTypes.find(({ id }) => id === 'folder')!);
}

async function child(workspace: Workspace, folder: StateNode, name: string) {
  try { return await workspace.node(nodeId(folder.sourceId, [...folder.path, name])); }
  catch { return undefined; }
}

export async function loadAssistantConfig(workspace: Workspace) {
  const folder = await assistantFolder(workspace);
  if (!folder) return { config: { connections: [] } as AssistantConfig };
  const node = await findTextFile(workspace, folder, ASSISTANT_CONFIG);
  if (!node || node.kind !== 'file') return { config: { connections: [] } as AssistantConfig, folder };
  const file = await (await workspace.handle(node.id) as LocalFile).getFile();
  const format = await inspectTextFile(file, workspace.format(node.id));
  if (!format) throw new Error(`${ASSISTANT_CONFIG} is not a text file.`);
  let text = '';
  for await (const chunk of decodedChunks(file, format)) text += chunk;
  return { config: parseAssistantConfig(text), folder, node };
}

export async function saveAssistantConfig(workspace: Workspace, config: AssistantConfig) {
  const folder = (await assistantFolder(workspace, true))!;
  let node = await findTextFile(workspace, folder, ASSISTANT_CONFIG);
  if (!node) node = await createAsset(workspace, folder, ASSISTANT_CONFIG, assetTypes.find(({ id }) => id === 'text')!);
  if (node.kind !== 'file') throw new Error(`${ASSISTANT_CONFIG} is not a text file.`);
  const handle = await workspace.handle(node.id) as LocalFile;
  const format = await inspectText(handle);
  if (!format) throw new Error(`${ASSISTANT_CONFIG} is not a text file.`);
  await writeResourceContent(handle, node.storage, encodedChunks([serializeAssistantConfig(config)], format));
  return node;
}

export async function saveAssistantChat(workspace: Workspace, name: string, text: string) {
  const folder = (await assistantFolder(workspace, true))!;
  let chats = await child(workspace, folder, 'chats');
  if (!chats) chats = await createAsset(workspace, folder, 'chats', assetTypes.find(({ id }) => id === 'folder')!);
  if (chats.kind !== 'directory') throw new Error('app.assistant/chats is not a folder.');
  let node = await findTextFile(workspace, chats, name);
  if (!node) node = await createAsset(workspace, chats, name, assetTypes.find(({ id }) => id === 'text')!);
  if (node.kind !== 'file') throw new Error('the chat transcript is not a text file.');
  const handle = await workspace.handle(node.id) as LocalFile, format = await inspectText(handle);
  if (!format) throw new Error('the chat transcript is not a text file.');
  await writeResourceContent(handle, node.storage, encodedChunks([text], format));
  return node;
}

export async function listAssistantChats(workspace: Workspace) {
  const folder = await assistantFolder(workspace);
  if (!folder) return [];
  const chats = await child(workspace, folder, 'chats');
  if (!chats || chats.kind !== 'directory') return [];
  return (await workspace.children(chats.id)).filter((node) => node.kind === 'file').sort((a, b) => b.name.localeCompare(a.name));
}

export async function loadAssistantChat(workspace: Workspace, node: StateNode) {
  const file = await (await workspace.handle(node.id) as LocalFile).getFile();
  const format = await inspectTextFile(file, workspace.format(node.id));
  if (!format) throw new Error('the conversation is not text.');
  let text = '';
  for await (const chunk of decodedChunks(file, format)) text += chunk;
  const messages = [...text.matchAll(/^\\message\[(user|assistant)\]\s*\n([\s\S]*?)(?=^\\message\[|^\\details\[|^\\sources\[|$)/gmi)]
    .map((match) => ({ role: match[1].toLowerCase() as 'user' | 'assistant', content: match[2].trim() }));
  for (const match of text.matchAll(/^\\details\[message=(\d+)\]\s*\n([^\n]*)$/gmi)) {
    const message = messages[Number(match[1])];
    if (!message || message.role !== 'assistant') continue;
    try {
      const value = JSON.parse(match[2]);
      if (value && Array.isArray(value.reasoning) && Array.isArray(value.sources) && Array.isArray(value.artifacts)) Object.assign(message, { details: value });
    } catch { /* Keep malformed detail metadata visible in the chat file but harmless. */ }
  }
  return { messages, created: /^\\assistant_chat\[[^\]]*created=([^,\]]+)/mi.exec(text)?.[1]?.trim() };
}
