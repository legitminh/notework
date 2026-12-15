// Login relay for Notework (a Cloudflare Worker).
//
// GitHub's login endpoints do not send CORS headers, so a web page cannot call them.
// This Worker forwards only GitHub's login requests. The web app logs in with GitHub's
// redirect flow, and exchanging its one-time code needs the GitHub App's client secret,
// which lives here as a Worker secret and never reaches the browser. The exchange also
// requires the PKCE verifier only the page that started the login holds. The Worker
// stores nothing and never sees file contents. The native app does not use it.
//
// It does the same for Google Drive and OneDrive logins (/google/token, /microsoft/token):
// it adds the OAuth client secret to a code exchange or a renewal and forwards it to the
// provider. File contents never pass through here; the app talks to the drives directly.
// The native app sends Google requests here too (its Desktop client also has a secret);
// native OneDrive logins are public clients and go straight to Microsoft.
//
// Deploy: create a Worker, paste this file, and set:
//   ALLOWED_ORIGINS  variable: comma-separated web app origins, e.g. https://legitminh.github.io
//   CLIENT_ID        variable: the Notework GitHub App's client ID
//   CLIENT_SECRET    secret (encrypted): a client secret generated on the GitHub App's page
// For Google Drive and OneDrive (docs/cloud-drives.md), also set:
//   GOOGLE_WEB_CLIENT_ID, GOOGLE_DESKTOP_CLIENT_ID, MICROSOFT_CLIENT_ID   variables
//   GOOGLE_WEB_CLIENT_SECRET, GOOGLE_DESKTOP_CLIENT_SECRET, MICROSOFT_CLIENT_SECRET   secrets
// Then put the Worker's URL in GITHUB_APP.relay (src/lib/github/app.ts).

const cloud = {
  '/google/token': { url: 'https://oauth2.googleapis.com/token', clients: (env) => [
    { id: env.GOOGLE_WEB_CLIENT_ID, secret: env.GOOGLE_WEB_CLIENT_SECRET, browser: true },
    { id: env.GOOGLE_DESKTOP_CLIENT_ID, secret: env.GOOGLE_DESKTOP_CLIENT_SECRET, browser: false }
  ] },
  '/microsoft/token': { url: 'https://login.microsoftonline.com/common/oauth2/v2.0/token', clients: (env) => [
    { id: env.MICROSOFT_CLIENT_ID, secret: env.MICROSOFT_CLIENT_SECRET, browser: true }
  ] }
};
const cloudFields = ['client_id', 'grant_type', 'code', 'code_verifier', 'redirect_uri', 'refresh_token'];

async function cloudToken(route, input, origin, env, cors) {
  const headers = cors ?? {};
  const client = route.clients(env).find((client) => client.id && client.id === input.get('client_id'));
  // Browsers always send an Origin; the native app never does. Each client is used from one of them.
  if (!client || client.browser !== !!origin || !client.secret) return new Response('unknown client', { status: 403, headers });
  const grant = input.get('grant_type');
  if (grant === 'authorization_code' ? !input.get('code') || !input.get('code_verifier') || !input.get('redirect_uri')
    : grant !== 'refresh_token' || !input.get('refresh_token')) return new Response('invalid request', { status: 400, headers });
  const body = new URLSearchParams();
  for (const field of cloudFields) if (input.has(field)) body.set(field, input.get(field));
  body.set('client_secret', client.secret);
  const reply = await fetch(route.url, {
    method: 'POST', redirect: 'manual',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Notework login relay' },
    // No Origin: Microsoft refuses cross-origin redemption for confidential (Web) clients.
    body
  });
  return new Response(await reply.text(), {
    status: reply.status,
    headers: { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

const routes = {
  '/login/device/code': ['client_id'],
  '/login/oauth/access_token': ['client_id', 'device_code', 'grant_type', 'code', 'code_verifier', 'refresh_token']
};

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') ?? '';
    const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((item) => item.trim()).filter(Boolean);
    const cors = allowed.includes(origin) ? {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': 'Accept, Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin'
    } : null;
    // The native app sends no Origin; it only renews tokens here. Browsers always send one.
    if (!cors && origin) return new Response('origin not allowed', { status: 403 });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors ?? {} });

    const path = new URL(request.url).pathname;
    if (request.method === 'POST' && cloud[path]) return cloudToken(cloud[path], new URLSearchParams(await request.text()), origin, env, cors);
    const fields = routes[path];
    if (request.method !== 'POST' || !fields) return new Response('not found', { status: 404, headers: cors ?? {} });

    const input = new URLSearchParams(await request.text());
    if (input.get('client_id') !== env.CLIENT_ID) return new Response('unknown client', { status: 403, headers: cors ?? {} });
    const body = new URLSearchParams();
    for (const field of fields) if (input.has(field)) body.set(field, input.get(field));
    if (body.has('code')) {
      if (!body.get('code_verifier')) return new Response('missing code_verifier', { status: 400, headers: cors ?? {} });
      if (env.CLIENT_SECRET) body.set('client_secret', env.CLIENT_SECRET);
    } else if (body.get('grant_type') === 'refresh_token') {
      // Expiring tokens (8 hours) are renewed with a refresh token, which also needs the secret.
      if (!body.get('refresh_token')) return new Response('missing refresh_token', { status: 400, headers: cors ?? {} });
      if (env.CLIENT_SECRET) body.set('client_secret', env.CLIENT_SECRET);
    } else if (!origin) return new Response('not found', { status: 404 });

    const reply = await fetch('https://github.com' + path, {
      method: 'POST', redirect: 'manual',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Notework login relay' },
      body
    });
    return new Response(await reply.text(), {
      status: reply.status,
      headers: { ...(cors ?? {}), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
    });
  }
};
