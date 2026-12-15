// Log in to Google Drive or OneDrive with OAuth 2.0 authorization codes and PKCE.
// The web app leaves for the provider's consent page and returns with a one-time code.
// The native app opens the consent page in the system browser and Rust receives the
// code on a loopback address (native/src-tauri/src/cloud.rs). Codes and renewals that
// need a client secret go through the login relay, which holds the secrets; native
// OneDrive logins are public clients and need none. Tokens stay in IndexedDB.
import { cloudLogin, cloudToken, focusApp, isNativeApp } from '../native-fs';
import { CLOUD_APPS, providerLabel, type CloudProvider } from './providers';
import { readAccount, storeAccount, type CloudAccount } from './storage';

export class CloudLoginExpired extends Error {
  constructor(readonly provider: CloudProvider) { super(`the ${providerLabel(provider)} login expired or was revoked. log in again.`); }
}

const SCOPES: Record<CloudProvider, string> = {
  google: 'https://www.googleapis.com/auth/drive',
  microsoft: 'offline_access User.Read Files.ReadWrite'
};
const AUTHORIZE: Record<CloudProvider, string> = {
  google: 'https://accounts.google.com/o/oauth2/v2/auth',
  microsoft: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'
};
// Asking again each time is the only way Google reliably returns a refresh token.
const EXTRA: Record<CloudProvider, Record<string, string>> = {
  google: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
  microsoft: { prompt: 'select_account' }
};

const clientId = (provider: CloudProvider) => provider === 'microsoft' ? CLOUD_APPS.microsoft.clientId
  : isNativeApp() ? CLOUD_APPS.google.desktopClientId : CLOUD_APPS.google.webClientId;

/** Why logging in to this provider is unavailable here, or '' when it can be used. */
export function cloudLoginUnavailable(provider: CloudProvider) {
  if (!clientId(provider)) return `${providerLabel(provider)} login is not set up in this version yet.`;
  if (!CLOUD_APPS.relay && !(provider === 'microsoft' && isNativeApp())) return `${providerLabel(provider)} login needs the login relay, which is not set up yet.`;
  return '';
}

type TokenReply = { access_token?: string; expires_in?: number; refresh_token?: string; error?: string; error_description?: string };

async function tokenRequest(provider: CloudProvider, params: Record<string, string>): Promise<TokenReply> {
  if (isNativeApp()) return JSON.parse(await cloudToken(provider, params)) as TokenReply;
  let response: Response;
  try {
    response = await fetch(`${CLOUD_APPS.relay}/${provider}/token`, {
      method: 'POST', credentials: 'omit', cache: 'no-store',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params), signal: AbortSignal.timeout(15000)
    });
  } catch { throw new Error(`could not reach ${providerLabel(provider)}. check your connection and try again.`); }
  // Providers report refused codes and refresh tokens as JSON with HTTP 400.
  const reply = await response.json().catch(() => ({})) as TokenReply;
  if (!response.ok && !reply.error) throw new Error(`${providerLabel(provider)} login failed (HTTP ${response.status}). try again.`);
  return reply;
}

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (size: number) => base64url(crypto.getRandomValues(new Uint8Array(size)));
const challengeOf = async (verifier: string) =>
  base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));

function authorizeParams(provider: CloudProvider, state: string, challenge: string) {
  return { client_id: clientId(provider), response_type: 'code', scope: SCOPES[provider], state,
    code_challenge: challenge, code_challenge_method: 'S256', ...EXTRA[provider] };
}

const LOGIN_KEY = 'notework:cloud-login';
type PendingLogin = { provider: CloudProvider; state: string; verifier: string; redirect: string };
// Notework is one page, so its address without a query is where every login returns.
const webRedirect = () => location.origin + location.pathname;

/** Log in. The web app leaves for the provider and finishes in `claimCloudRedirect`; the native app finishes here. */
export async function startCloudLogin(provider: CloudProvider): Promise<CloudAccount | undefined> {
  const unavailable = cloudLoginUnavailable(provider);
  if (unavailable) throw new Error(unavailable);
  const state = random(16), verifier = random(32);
  const params = authorizeParams(provider, state, await challengeOf(verifier));
  if (isNativeApp()) {
    // Rust picks the loopback port, adds redirect_uri, and returns what the provider sent back.
    const reply = JSON.parse(await cloudLogin(provider, params)) as { code?: string; state?: string; error?: string; redirect_uri: string };
    void focusApp().catch(() => {});
    return exchange({ provider, state, verifier, redirect: reply.redirect_uri }, reply.code ?? null, reply.state ?? null, reply.error ?? null);
  }
  try { sessionStorage.setItem(LOGIN_KEY, JSON.stringify({ provider, state, verifier, redirect: webRedirect() } satisfies PendingLogin)); }
  catch { throw new Error('this browser blocked session storage, which logging in needs.'); }
  const url = new URL(AUTHORIZE[provider]);
  url.search = new URLSearchParams({ ...params, redirect_uri: webRedirect() }).toString();
  location.assign(url);
  return undefined;
}

/**
 * Web app: claim a return from a cloud login this tab started. Returns undefined when the
 * address holds no such return, so GitHub's login can look at it instead.
 */
export function claimCloudRedirect(): Promise<CloudAccount> | undefined {
  const params = new URLSearchParams(location.search);
  const state = params.get('state');
  if (!state) return undefined;
  let saved: PendingLogin | undefined;
  try { saved = JSON.parse(sessionStorage.getItem(LOGIN_KEY) ?? 'null') ?? undefined; } catch { return undefined; }
  if (!saved || saved.state !== state) return undefined;
  try { sessionStorage.removeItem(LOGIN_KEY); } catch { /* Single use either way: the state is checked. */ }
  return exchange(saved, params.get('code'), state, params.get('error'));
}

async function exchange(login: PendingLogin, code: string | null, state: string | null, denied: string | null) {
  const label = providerLabel(login.provider);
  if (state !== login.state) throw new Error(`this ${label} login did not start here or has expired. log in again.`);
  if (denied || !code) throw new Error(`the ${label} login was cancelled.`);
  const reply = await tokenRequest(login.provider, { client_id: clientId(login.provider), grant_type: 'authorization_code',
    code, code_verifier: login.verifier, redirect_uri: login.redirect });
  if (!reply.access_token) throw new Error(`${label} did not finish the login${reply.error ? ` (${reply.error})` : ''}. log in again.`);
  const account: CloudAccount = { provider: login.provider, id: '', name: '', token: reply.access_token,
    expiresAt: Date.now() + (reply.expires_in ?? 3600) * 1000, refreshToken: reply.refresh_token, clientId: clientId(login.provider) };
  Object.assign(account, await identify(login.provider, account.token));
  await storeAccount(login.provider, account);
  return account;
}

async function identify(provider: CloudProvider, token: string): Promise<{ id: string; name: string }> {
  const url = provider === 'google' ? 'https://www.googleapis.com/drive/v3/about?fields=user(permissionId,emailAddress,displayName)'
    : 'https://graph.microsoft.com/v1.0/me?$select=id,userPrincipalName,mail,displayName';
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, credentials: 'omit', cache: 'no-store' })
    .catch(() => { throw new Error(`could not reach ${providerLabel(provider)}. check your connection and try again.`); });
  if (!response.ok) throw new Error(`${providerLabel(provider)} did not share the account (HTTP ${response.status}). log in again.`);
  if (provider === 'google') {
    const { user } = await response.json() as { user: { permissionId: string; emailAddress?: string; displayName?: string } };
    return { id: user.permissionId, name: user.emailAddress || user.displayName || 'Google account' };
  }
  const me = await response.json() as { id: string; userPrincipalName?: string; mail?: string; displayName?: string };
  return { id: me.id, name: me.mail || me.userPrincipalName || me.displayName || 'Microsoft account' };
}

// Microsoft rotates refresh tokens on renewal, so only one tab may renew at a time.
const exclusive = <T>(provider: CloudProvider, task: () => Promise<T>) =>
  navigator.locks ? navigator.locks.request(`notework:cloud-account:${provider}`, task) as Promise<T> : task();

/** The login's access token, renewed first when it has expired or `stale` (a token just refused) is still current. */
export function accountToken(provider: CloudProvider, stale?: string) {
  return exclusive(provider, async () => {
    const account = await readAccount(provider);
    if (!account) throw new CloudLoginExpired(provider);
    if (Date.now() < account.expiresAt - 60_000 && account.token !== stale) return account.token;
    if (!account.refreshToken) { await storeAccount(provider, undefined); throw new CloudLoginExpired(provider); }
    const reply = await tokenRequest(provider, { client_id: account.clientId, grant_type: 'refresh_token', refresh_token: account.refreshToken });
    if (!reply.access_token) {
      // A refused refresh token ends the login; a relay or network problem does not.
      if (reply.error === 'invalid_grant' || reply.error === 'unauthorized_client') { await storeAccount(provider, undefined); throw new CloudLoginExpired(provider); }
      throw new Error(`${providerLabel(provider)} could not renew the login. try again.`);
    }
    await storeAccount(provider, { ...account, token: reply.access_token, expiresAt: Date.now() + (reply.expires_in ?? 3600) * 1000,
      refreshToken: reply.refresh_token ?? account.refreshToken });
    return reply.access_token;
  });
}

export const savedCloudAccount = (provider: CloudProvider) => readAccount(provider).catch(() => undefined);
export const forgetCloudAccount = (provider: CloudProvider) => storeAccount(provider, undefined);
