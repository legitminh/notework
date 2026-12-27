# Setting up Google Drive and OneDrive login

Notework needs three OAuth clients: a Google "Web application" client for the web app, a Google "Desktop app" client for the native app, and one Microsoft Entra app registration for both. Client IDs are public and go in `src/lib/cloud/providers.ts`. Client secrets go only in the login relay (`relay/github-login-worker.js`, the same Cloudflare Worker as GitHub login).

Until the IDs are filled in, the Google Drive and OneDrive screens say login is not set up yet.

## Google Drive

1. Open the [Google Cloud console](https://console.cloud.google.com/) and create a project, for example `Notework`.
2. **APIs & Services → Library**: enable the **Google Drive API** and the **Google Docs API**. Without the second, Google Docs open read-only.
3. **Google Auth Platform → Branding**: set the app name, support email, and developer contact. Add `legitminh.github.io` under authorized domains.
4. **Google Auth Platform → Audience**: choose **External**. Leave the publishing status at **Testing** and add each Google account that will use Notework as a **test user** (up to 100).
5. **Google Auth Platform → Data Access → Add or remove scopes**: add `https://www.googleapis.com/auth/drive`.
6. **Google Auth Platform → Clients → Create client → Web application**:
   - authorized redirect URIs: `https://legitminh.github.io/notework/`, plus `http://127.0.0.1:5173/` and `http://localhost:5173/` for development.
   - save, then copy the client ID and client secret.
7. **Clients → Create client → Desktop app**. Loopback redirects are allowed automatically. Copy its client ID and client secret.

The `drive` scope is restricted. In Testing status it works for the listed test users, but Google expires their refresh tokens after 7 days, so they log in again weekly. Publishing to everyone requires Google's OAuth verification and an annual third-party security assessment (CASA). The narrower `drive.file` scope cannot read the contents of a folder picked in Google's picker, so it cannot support linking an existing folder or the whole drive.

## OneDrive

1. Open the [Microsoft Entra admin center](https://entra.microsoft.com/) → **App registrations → New registration**.
   - name: `Notework`.
   - supported account types: **Accounts in any organizational directory and personal Microsoft accounts**.
   - redirect URI: platform **Web**, `https://legitminh.github.io/notework/`.
2. **Authentication**:
   - under **Web**, also add `http://localhost:5173/` for development.
   - **Add a platform → Mobile and desktop applications**, custom redirect URI `http://localhost`. Microsoft accepts any port on it, which the native app's loopback login needs.
3. **Certificates & secrets → New client secret**. Copy the secret **value** (not its ID). Secrets expire after at most 24 months; set a reminder to rotate it.
4. **API permissions → Add a permission → Microsoft Graph → Delegated**: `Files.ReadWrite`, `User.Read`, `offline_access`. Personal accounts need no admin consent. Work or school tenants may require their admin to approve Notework.
5. **Overview**: copy the **Application (client) ID**.

Apps registered after November 2020 for personal and work accounts show as "unverified" on the consent screen until you complete [publisher verification](https://learn.microsoft.com/entra/identity-platform/publisher-verification-overview). Login still works.

## Login relay

Paste the updated `relay/github-login-worker.js` into the Worker and deploy it. Under **Settings → Variables and Secrets**, add:

| name | type | value |
| --- | --- | --- |
| `GOOGLE_WEB_CLIENT_ID` | variable | Google web client ID |
| `GOOGLE_WEB_CLIENT_SECRET` | secret | Google web client secret |
| `GOOGLE_DESKTOP_CLIENT_ID` | variable | Google desktop client ID |
| `GOOGLE_DESKTOP_CLIENT_SECRET` | secret | Google desktop client secret |
| `MICROSOFT_CLIENT_ID` | variable | Entra application (client) ID |
| `MICROSOFT_CLIENT_SECRET` | secret | Entra client secret value |

`ALLOWED_ORIGINS` already lists `https://legitminh.github.io`. Add `http://127.0.0.1:5173,http://localhost:5173` there if you want to log in from a development server.

## Notework

Fill in `CLOUD_APPS` in `src/lib/cloud/providers.ts`:

```ts
google: { webClientId: '….apps.googleusercontent.com', desktopClientId: '….apps.googleusercontent.com' },
microsoft: { clientId: '00000000-0000-0000-0000-000000000000' },
```

Then build and deploy as usual.
