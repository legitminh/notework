// Google Drive and Microsoft OneDrive app registrations. No secret ships in the web or
// native app: client secrets live in the login relay (relay/github-login-worker.js),
// which adds them when exchanging or renewing a login. docs/cloud-drives.md explains
// how to create each registration and fill these values in.
import { GITHUB_APP } from '../github/app';

export type CloudProvider = 'google' | 'microsoft';
export type CloudStorage = 'gdrive' | 'onedrive';

export const CLOUD_APPS = {
  google: {
    /** OAuth client of type "Web application", for the web app and PWA. */
    webClientId: '889072683172-ivkgj0dkoadn74gij0i3te3bk1ncc79u.apps.googleusercontent.com',
    /** OAuth client of type "Desktop app", for the native app's loopback login. */
    desktopClientId: '889072683172-6878i8bcaq9a24lsc5nhl620k9apgsdu.apps.googleusercontent.com'
  },
  microsoft: {
    /** Application (client) ID of the Microsoft Entra app registration. */
    clientId: ''
  },
  /** The login relay shared with GitHub login, without a trailing slash. */
  relay: GITHUB_APP.relay
};

export const providerLabel = (provider: CloudProvider) => provider === 'google' ? 'Google Drive' : 'OneDrive';
export const providerStorage = (provider: CloudProvider): CloudStorage => provider === 'google' ? 'gdrive' : 'onedrive';
export const storageProvider = (storage: CloudStorage): CloudProvider => storage === 'gdrive' ? 'google' : 'microsoft';
export const isCloudStorage = (storage: string | undefined): storage is CloudStorage => storage === 'gdrive' || storage === 'onedrive';

/** Where a linked drive or folder lives. `rootId` is the linked folder; `driveId` is OneDrive's drive. */
export interface CloudConnection {
  provider: CloudProvider;
  /** The account that linked it, as the provider identifies the person. */
  account: string;
  rootId: string;
  driveId?: string;
  /** The folder's name when linked; the drive's own name for a whole drive. */
  name: string;
  whole?: boolean;
}

export const cloudUri = ({ provider, driveId, rootId, account }: CloudConnection) => provider === 'google'
  ? `gdrive://${encodeURIComponent(account)}/${encodeURIComponent(rootId)}`
  : `onedrive://${encodeURIComponent(driveId ?? account)}/${encodeURIComponent(rootId)}`;
