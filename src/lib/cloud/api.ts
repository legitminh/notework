// Google Drive API v3 and Microsoft Graph, behind one small interface. Every request
// goes straight from this app to the provider with the login's token; file contents
// never pass through the relay or any Notework server.
import { accountToken, CloudLoginExpired } from './auth';
import { providerLabel, type CloudConnection, type CloudProvider } from './providers';
import { DOCX, googleDocText } from './google-docs';
import { readGoogleDoc, type DocRequest, type EditableDoc } from './google-docs-edit';
import type { CloudItem } from './storage';

export class CloudApiError extends Error {
  constructor(readonly status: number, readonly provider: CloudProvider, action: string, readonly driveId?: string) {
    const label = providerLabel(provider);
    super(status === 401 ? `the ${label} login is missing, expired, or was revoked. log in again in settings.`
      : status === 403 ? `${label} refused access. check that Notework still has access, or try again later.`
      : status === 404 ? `${label} could not find this item. it may have been moved, deleted, or unshared.`
      : status === 412 ? `this file changed on ${label} since you opened it. reopen it to see the latest version.`
      : status === 429 ? `${label} asked Notework to slow down. try again in a minute.`
      : `${label} could not ${action} (HTTP ${status}). try again.`);
  }
  /** What the service said about the refusal. */
  detail = '';
  get canReconnect() { return [401, 403].includes(this.status); }
}

export class CloudChanged extends Error {
  constructor(provider: CloudProvider, name: string) {
    super(`“${name}” changed on ${providerLabel(provider)} since you opened it. reopen it to see the latest version; your edits are still open.`);
  }
}

/** One page of changes since `cursor`. `reset` means the cursor expired and a full listing is needed. */
export interface CloudChanges { items: CloudItem[]; removed: string[]; cursor: string; reset?: boolean }
export interface CloudVersion { id: string; author: string; date: number }
export interface FolderChoice { id: string; name: string }

export interface DriveApi {
  /** The folder's own record. `root` names the drive's top folder. */
  item(id: string): Promise<CloudItem & { driveId?: string }>;
  /** A cursor that reports changes made after this call. */
  startCursor(rootId: string): Promise<string>;
  children(folderId: string): Promise<CloudItem[]>;
  changes(cursor: string, rootId: string): Promise<CloudChanges>;
  download(item: CloudItem): Promise<Blob>;
  /** Replace a file's contents if they are still at `item.version`. */
  upload(item: CloudItem, blob: Blob): Promise<CloudItem>;
  createFile(parent: string, name: string, blob: Blob): Promise<CloudItem>;
  createFolder(parent: string, name: string): Promise<CloudItem>;
  /** Move to the provider's trash or recycle bin. */
  remove(id: string): Promise<void>;
  folders(parent: string): Promise<FolderChoice[]>;
  /** Kept versions of a file, newest first, where Notework can read them. */
  versions?(id: string): Promise<CloudVersion[]>;
  /** A document that is edited piece by piece, as text. `doc` is missing when it can only be read, for the reason in `readOnly`. */
  document?(item: CloudItem): Promise<{ text: string; doc?: EditableDoc; readOnly?: string }>;
  /** Change a document if it is still at `revision`. Returns the new revision. */
  editDocument?(id: string, revision: string, requests: DocRequest[]): Promise<string | undefined>;
  downloadVersion?(id: string, version: string): Promise<Blob>;
}

type Body = BodyInit | undefined;

class Requests {
  constructor(private provider: CloudProvider, private driveId?: string) {}
  async send(url: string, action: string, init: { method?: string; body?: Body; headers?: Record<string, string>; json?: unknown } = {}, auth = true): Promise<Response> {
    const request = async (token?: string) => {
      try {
        return await fetch(url, {
          method: init.method ?? 'GET', credentials: 'omit', cache: 'no-store',
          headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
          body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
          signal: AbortSignal.timeout(60_000)
        });
      } catch { throw new Error(`could not reach ${providerLabel(this.provider)}. check your connection and try again.`); }
    };
    if (!auth) return request();
    const credential = () => accountToken(this.provider).catch((error) => {
      throw error instanceof CloudLoginExpired ? new CloudApiError(401, this.provider, action, this.driveId) : error;
    });
    const token = await credential();
    let response = await request(token);
    // The provider refused a token before its stated expiry: renew once and resend. Nothing was applied.
    if (response.status === 401) {
      const fresh = await accountToken(this.provider, token).catch((error) => {
        throw error instanceof CloudLoginExpired ? new CloudApiError(401, this.provider, action, this.driveId) : error;
      });
      response = await request(fresh);
    }
    if (!response.ok) {
      const error = new CloudApiError(response.status, this.provider, action, this.driveId);
      error.detail = await response.text().catch(() => '');
      throw error;
    }
    return response;
  }
  json<T>(url: string, action: string, init?: Parameters<Requests['send']>[2]) {
    return this.send(url, action, init).then((response) => response.status === 204 ? undefined as T : response.json() as Promise<T>);
  }
}

// ——— Google Drive ———

const DRIVE = 'https://www.googleapis.com/drive/v3';
const DOCS = 'https://docs.googleapis.com/v1/documents';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';
const GOOGLE_FIELDS = 'id,name,mimeType,parents,size,modifiedTime,headRevisionId,md5Checksum,trashed';
type GoogleFile = { id: string; name: string; mimeType: string; parents?: string[]; size?: string; modifiedTime?: string;
  headRevisionId?: string; md5Checksum?: string; trashed?: boolean };

/** Google's own formats have no file contents, but Google exports these: Docs as text, the others as PDFs. */
const EXPORTED: Record<string, string> = { document: 'Google Docs', spreadsheet: 'Google Sheets', presentation: 'Google Slides', drawing: 'Google Drawings' };
const googleApp = (file: GoogleFile) => EXPORTED[/^application\/vnd\.google-apps\.(.+)$/.exec(file.mimeType)?.[1] ?? ''];
/** Shortcuts, forms and other Google-only types have nothing to show. */
const googleSupported = (file: GoogleFile) => file.mimeType === FOLDER || !file.mimeType.startsWith('application/vnd.google-apps.') || !!googleApp(file);
const isDoc = (file: GoogleFile) => googleApp(file) === EXPORTED.document;
const googleName = (file: GoogleFile) => {
  if (!googleApp(file)) return file.name;
  const name = file.name.replace(/[/\\]/g, '-');
  return isDoc(file) ? `${name}.ntw` : `${name} (${googleApp(file)}).pdf`;
};
const googleItem = (file: GoogleFile, parent: string | null = file.parents?.[0] ?? null): CloudItem => ({
  id: file.id, name: googleName(file), parent, folder: file.mimeType === FOLDER,
  version: file.headRevisionId ?? file.md5Checksum ?? file.modifiedTime ?? '', size: Number(file.size ?? 0),
  modified: Date.parse(file.modifiedTime ?? '') || 0, ...(googleApp(file) ? { exported: isDoc(file) ? 'text' as const : 'pdf' as const } : {})
});
const quote = (value: string) => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

export class GoogleDrive implements DriveApi {
  private http = new Requests('google');
  private page = async <T>(url: string, action: string, key: string) => {
    const results: T[] = [];
    let token = '';
    do {
      const page = await this.http.json<Record<string, unknown> & { nextPageToken?: string }>(url + (token ? `&pageToken=${encodeURIComponent(token)}` : ''), action);
      results.push(...(page[key] as T[]));
      token = page.nextPageToken ?? '';
    } while (token);
    return results;
  };

  async item(id: string) {
    const file = await this.http.json<GoogleFile>(`${DRIVE}/files/${encodeURIComponent(id)}?fields=${GOOGLE_FIELDS}&supportsAllDrives=true`, 'open the folder');
    return { ...googleItem(file, null), name: id === 'root' ? 'my drive' : file.name };
  }
  async startCursor() {
    return (await this.http.json<{ startPageToken: string }>(`${DRIVE}/changes/startPageToken?supportsAllDrives=true`, 'start syncing')).startPageToken;
  }
  async children(folderId: string) {
    const q = encodeURIComponent(`${quote(folderId)} in parents and trashed = false`);
    const files = await this.page<GoogleFile>(`${DRIVE}/files?q=${q}&pageSize=1000&fields=nextPageToken,files(${GOOGLE_FIELDS})&supportsAllDrives=true&includeItemsFromAllDrives=true`, 'list the folder', 'files');
    return files.filter(googleSupported).map((file) => googleItem(file, folderId));
  }
  async changes(cursor: string): Promise<CloudChanges> {
    const items: CloudItem[] = [], removed: string[] = [];
    let token = cursor;
    for (;;) {
      type Page = { nextPageToken?: string; newStartPageToken?: string; changes: { fileId: string; removed?: boolean; file?: GoogleFile }[] };
      let page: Page;
      try {
        page = await this.http.json<Page>(`${DRIVE}/changes?pageToken=${encodeURIComponent(token)}&pageSize=1000&includeRemoved=true` +
          `&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=nextPageToken,newStartPageToken,changes(fileId,removed,file(${GOOGLE_FIELDS}))`, 'check for changes');
      } catch (error) {
        if (error instanceof CloudApiError && [400, 404, 410].includes(error.status)) return { items: [], removed: [], cursor: '', reset: true };
        throw error;
      }
      for (const change of page.changes) {
        if (change.removed || !change.file || change.file.trashed || !googleSupported(change.file)) removed.push(change.fileId);
        else items.push(googleItem(change.file));
      }
      if (page.newStartPageToken) return { items, removed, cursor: page.newStartPageToken };
      token = page.nextPageToken!;
    }
  }
  async download(item: CloudItem) {
    if (item.exported) {
      try {
        const file = await (await this.http.send(`${DRIVE}/files/${encodeURIComponent(item.id)}/export?mimeType=${encodeURIComponent(item.exported === 'text' ? DOCX : 'application/pdf')}`, 'read the file')).blob();
        return item.exported === 'text' ? new Blob([await googleDocText(file)], { type: 'text/plain' }) : file;
      }
      catch (error) {
        if (error instanceof CloudApiError && error.status === 403) throw new Error('Google Drive did not export this file. it may be over Google’s 10 MB limit, or its owner may not allow downloads. open it on Google Drive instead.');
        throw error;
      }
    }
    return (await this.http.send(`${DRIVE}/files/${encodeURIComponent(item.id)}?alt=media&supportsAllDrives=true`, 'read the file')).blob();
  }
  async document(item: CloudItem) {
    try { return readGoogleDoc(await this.http.json(`${DOCS}/${encodeURIComponent(item.id)}?includeTabsContent=true`, 'read the document')); }
    catch (error) {
      if (!(error instanceof CloudApiError && error.status === 403)) throw error;
      // The Docs API is a separate switch in the Google Cloud project. Until it is on, documents can still be read.
      const off = /SERVICE_DISABLED|accessNotConfigured/.test(error.detail);
      return { text: await (await this.download(item)).text(), readOnly: off
        ? 'read-only until the Google Docs API is turned on in Notework’s Google Cloud project.' : 'Google Docs did not let Notework edit this document.' };
    }
  }
  async editDocument(id: string, revision: string, requests: DocRequest[]) {
    const { writeControl } = await this.http.json<{ writeControl?: { requiredRevisionId?: string } }>(`${DOCS}/${encodeURIComponent(id)}:batchUpdate`, 'save the document',
      { method: 'POST', json: { requests, writeControl: { requiredRevisionId: revision } } });
    return writeControl?.requiredRevisionId;
  }
  async upload(item: CloudItem, blob: Blob) {
    // Drive has no conditional upload. Check the head revision just before writing.
    const current = await this.http.json<GoogleFile>(`${DRIVE}/files/${encodeURIComponent(item.id)}?fields=${GOOGLE_FIELDS}&supportsAllDrives=true`, 'check the file');
    if (current.trashed) throw new CloudApiError(404, 'google', 'save the file');
    if (googleItem(current).version !== item.version) throw new CloudChanged('google', item.name);
    const file = await this.http.json<GoogleFile>(`${UPLOAD}/files/${encodeURIComponent(item.id)}?uploadType=media&fields=${GOOGLE_FIELDS}&supportsAllDrives=true`,
      'save the file', { method: 'PATCH', body: blob, headers: { 'Content-Type': blob.type || 'application/octet-stream' } });
    return googleItem(file, item.parent);
  }
  async createFile(parent: string, name: string, blob: Blob) {
    const boundary = 'notework' + crypto.randomUUID().replace(/-/g, '');
    const body = new Blob([`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`, JSON.stringify({ name, parents: [parent] }),
      `\r\n--${boundary}\r\nContent-Type: ${blob.type || 'application/octet-stream'}\r\n\r\n`, blob, `\r\n--${boundary}--`]);
    const file = await this.http.json<GoogleFile>(`${UPLOAD}/files?uploadType=multipart&fields=${GOOGLE_FIELDS}&supportsAllDrives=true`, 'create the file',
      { method: 'POST', body, headers: { 'Content-Type': `multipart/related; boundary=${boundary}` } });
    return googleItem(file, parent);
  }
  async createFolder(parent: string, name: string) {
    const file = await this.http.json<GoogleFile>(`${DRIVE}/files?fields=${GOOGLE_FIELDS}&supportsAllDrives=true`, 'create the folder',
      { method: 'POST', json: { name, mimeType: FOLDER, parents: [parent] } });
    return googleItem(file, parent);
  }
  async remove(id: string) {
    await this.http.json(`${DRIVE}/files/${encodeURIComponent(id)}?fields=id&supportsAllDrives=true`, 'move the item to the trash', { method: 'PATCH', json: { trashed: true } });
  }
  async folders(parent: string) {
    const q = encodeURIComponent(`${quote(parent)} in parents and mimeType = '${FOLDER}' and trashed = false`);
    const files = await this.page<GoogleFile>(`${DRIVE}/files?q=${q}&orderBy=name&pageSize=1000&fields=nextPageToken,files(id,name)`, 'list folders', 'files');
    return files.map(({ id, name }) => ({ id, name }));
  }
  async versions(id: string) {
    type Revision = { id: string; modifiedTime?: string; lastModifyingUser?: { displayName?: string } };
    const revisions = await this.page<Revision>(`${DRIVE}/files/${encodeURIComponent(id)}/revisions?pageSize=1000` +
      '&fields=nextPageToken,revisions(id,modifiedTime,lastModifyingUser(displayName))', 'read the file history', 'revisions');
    return revisions.map(({ id, modifiedTime, lastModifyingUser }) => ({ id, author: lastModifyingUser?.displayName ?? '', date: Date.parse(modifiedTime ?? '') || 0 }))
      .sort((a, b) => b.date - a.date);
  }
  async downloadVersion(id: string, version: string) {
    try {
      return await (await this.http.send(`${DRIVE}/files/${encodeURIComponent(id)}/revisions/${encodeURIComponent(version)}?alt=media`, 'read this version')).blob();
    } catch (error) {
      // Google documents downloads only for versions marked keep forever. Marking one changes the person's drive, so that stays theirs to do.
      if (error instanceof CloudApiError && error.status === 403) throw new Error('Google Drive did not let Notework read this version. it may need to be marked keep forever: open the file’s version history on Google Drive to see or mark it.');
      if (error instanceof CloudApiError && error.status === 404) throw new Error('Google Drive no longer keeps this version.');
      throw error;
    }
  }
}

// ——— Microsoft OneDrive (Graph) ———

const GRAPH = 'https://graph.microsoft.com/v1.0';
const GRAPH_FIELDS = 'id,name,size,file,folder,package,parentReference,deleted,cTag,eTag,lastModifiedDateTime,root';
type GraphItem = { id: string; name?: string; size?: number; file?: object; folder?: object; package?: object; root?: object; deleted?: object;
  cTag?: string; eTag?: string; lastModifiedDateTime?: string; parentReference?: { id?: string; driveId?: string };
  '@microsoft.graph.downloadUrl'?: string };
const graphItem = (item: GraphItem, parent: string | null = item.parentReference?.id ?? null): CloudItem => ({
  id: item.id, name: item.name ?? '', parent, folder: !!item.folder,
  version: item.cTag ?? item.eTag ?? item.lastModifiedDateTime ?? '', size: item.size ?? 0,
  modified: Date.parse(item.lastModifiedDateTime ?? '') || 0
});
/** OneNote notebooks and other packages have no single file to edit. */
const graphSupported = (item: GraphItem) => !item.package && (!!item.file || !!item.folder);

export class OneDrive implements DriveApi {
  private http: Requests;
  constructor(private driveId?: string) { this.http = new Requests('microsoft', driveId); }
  private drive() { return this.driveId ? `${GRAPH}/drives/${encodeURIComponent(this.driveId)}` : `${GRAPH}/me/drive`; }
  private at(id: string) { return id === 'root' ? `${this.drive()}/root` : `${this.drive()}/items/${encodeURIComponent(id)}`; }
  private async pages(url: string, action: string) {
    const items: GraphItem[] = [];
    let next: string | undefined = url, delta: string | undefined;
    while (next) {
      const page: { value: GraphItem[]; '@odata.nextLink'?: string; '@odata.deltaLink'?: string } = await this.http.json(next, action);
      items.push(...page.value);
      next = page['@odata.nextLink'];
      delta = page['@odata.deltaLink'] ?? delta;
    }
    return { items, delta };
  }

  async item(id: string) {
    const item = await this.http.json<GraphItem>(`${this.at(id)}?$select=${GRAPH_FIELDS}`, 'open the folder');
    return { ...graphItem(item, null), name: item.root ? 'OneDrive' : item.name ?? '', driveId: item.parentReference?.driveId };
  }
  // Delta on the drive's root works for every account type; folder-scoped delta does not.
  // Changes outside the linked folder are filtered out by the sync engine.
  async startCursor() {
    const { delta } = await this.pages(`${this.drive()}/root/delta?token=latest`, 'start syncing');
    if (!delta) throw new CloudApiError(500, 'microsoft', 'start syncing');
    return delta;
  }
  async children(folderId: string) {
    const { items } = await this.pages(`${this.at(folderId)}/children?$select=${GRAPH_FIELDS}&$top=999`, 'list the folder');
    return items.filter(graphSupported).map((item) => graphItem(item, folderId));
  }
  async changes(cursor: string): Promise<CloudChanges> {
    try {
      const { items, delta } = await this.pages(cursor, 'check for changes');
      const kept: CloudItem[] = [], removed: string[] = [];
      for (const item of items) {
        if (item.root) continue;
        if (item.deleted || !graphSupported(item)) removed.push(item.id); else kept.push(graphItem(item));
      }
      return { items: kept, removed, cursor: delta ?? cursor };
    } catch (error) {
      if (error instanceof CloudApiError && [400, 404, 410].includes(error.status)) return { items: [], removed: [], cursor: '', reset: true };
      throw error;
    }
  }
  async download(item: CloudItem) {
    // `/content` redirects to another host, which browsers refuse with credentials. Fetch its pre-signed URL instead.
    const { '@microsoft.graph.downloadUrl': url } = await this.http.json<GraphItem>(this.at(item.id), 'read the file');
    if (!url) throw new CloudApiError(404, 'microsoft', 'read the file');
    return (await this.http.send(url, 'read the file', {}, false)).blob();
  }
  async upload(item: CloudItem, blob: Blob) {
    try {
      const saved = await this.http.json<GraphItem>(`${this.at(item.id)}/content?$select=${GRAPH_FIELDS}`, 'save the file',
        { method: 'PUT', body: blob, headers: { 'Content-Type': blob.type || 'application/octet-stream', ...(item.version ? { 'If-Match': item.version } : {}) } });
      return graphItem(saved, item.parent);
    } catch (error) {
      if (error instanceof CloudApiError && error.status === 412) throw new CloudChanged('microsoft', item.name);
      throw error;
    }
  }
  async createFile(parent: string, name: string, blob: Blob) {
    const saved = await this.http.json<GraphItem>(`${this.at(parent)}:/${encodeURIComponent(name)}:/content?@microsoft.graph.conflictBehavior=fail&$select=${GRAPH_FIELDS}`,
      'create the file', { method: 'PUT', body: blob, headers: { 'Content-Type': blob.type || 'application/octet-stream' } });
    return graphItem(saved, parent);
  }
  async createFolder(parent: string, name: string) {
    const saved = await this.http.json<GraphItem>(`${this.at(parent)}/children`, 'create the folder',
      { method: 'POST', json: { name, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' } });
    return graphItem(saved, parent);
  }
  async remove(id: string) {
    await this.http.send(this.at(id), 'move the item to the recycle bin', { method: 'DELETE' });
  }
  async folders(parent: string) {
    const { items } = await this.pages(`${this.at(parent)}/children?$select=id,name,folder&$top=999`, 'list folders');
    return items.filter((item) => item.folder).map(({ id, name }) => ({ id, name: name ?? '' }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }
}

export const driveApi = (connection: Pick<CloudConnection, 'provider' | 'driveId'>): DriveApi =>
  connection.provider === 'google' ? new GoogleDrive() : new OneDrive(connection.driveId);
