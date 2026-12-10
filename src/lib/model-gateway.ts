import { isNativeApp } from './native-fs';
import type { ModelConnection } from './assistant-config';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'; content: string;
  details?: { reasoning: string[]; sources: { uri: string; label: string; line: number }[]; artifacts: string[] };
}
const browserCredential = (id: string) => `notework:assistant-credential:${id}`;

export async function setModelCredential(id: string, secret: string) {
  if (!secret) throw new Error('credential must not be empty.');
  if (isNativeApp()) return window.__TAURI_INTERNALS__!.invoke('assistant_credential_set', { id, secret });
  try { localStorage.setItem(browserCredential(id), secret); }
  catch { throw new Error('credential could not be saved in this browser.'); }
}

export async function modelCredentialExists(id: string) {
  if (isNativeApp()) return window.__TAURI_INTERNALS__!.invoke<boolean>('assistant_credential_exists', { id });
  try { return !!localStorage.getItem(browserCredential(id)); } catch { return false; }
}

export async function deleteModelCredential(id: string) {
  if (isNativeApp()) return window.__TAURI_INTERNALS__!.invoke('assistant_credential_delete', { id });
  try { localStorage.removeItem(browserCredential(id)); } catch { /* The connection can still be removed. */ }
}

function route(connection: ModelConnection) {
  const endpoint = new URL(connection.endpoint);
  if (!['http:', 'https:'].includes(endpoint.protocol)) throw new Error('model endpoint must use http or https.');
  if (endpoint.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)) {
    throw new Error('unencrypted model endpoints are allowed only on this computer.');
  }
  return connection.endpoint.replace(/\/$/, '') + (connection.provider === 'ollama' ? '/api/chat' : connection.provider === 'anthropic' ? '/messages' : '/chat/completions');
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal) {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new DOMException('the request was halted.', 'AbortError'));
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export async function chatModel(connection: ModelConnection, messages: ChatMessage[], signal?: AbortSignal) {
  const plain = messages.map(({ role, content }) => ({ role, content }));
  if (isNativeApp()) return abortable(window.__TAURI_INTERNALS__!.invoke<string>('assistant_chat', { request: {
    provider: connection.provider, endpoint: connection.endpoint, model: connection.model,
    credential: connection.credential, messages: plain
  } }), signal);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (connection.credential) {
    const secret = localStorage.getItem(browserCredential(connection.credential));
    if (!secret) throw new Error("this connection's credential is missing. add it in model connections.");
    if (connection.provider === 'anthropic') { headers['x-api-key'] = secret; headers['anthropic-version'] = '2023-06-01'; }
    else headers.Authorization = `Bearer ${secret}`;
  }
  const system = plain.filter(({ role }) => role === 'system').map(({ content }) => content).join('\n\n');
  const body = connection.provider === 'anthropic'
    ? { model: connection.model, system, messages: plain.filter(({ role }) => role !== 'system'), max_tokens: 4096, stream: false }
    : { model: connection.model, messages: plain, stream: false };
  const response = await fetch(route(connection), { method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'error' });
  if (!response.ok) throw new Error(`model endpoint returned HTTP ${response.status}: ${(await response.text()).slice(0, 500)}`);
  const value = await response.json();
  const content = connection.provider === 'ollama' ? value?.message?.content
    : connection.provider === 'anthropic' ? value?.content?.find((block: { type?: string }) => block.type === 'text')?.text
    : value?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content) throw new Error('model endpoint returned no assistant message.');
  return content;
}
