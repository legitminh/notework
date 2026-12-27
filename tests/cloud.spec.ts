import { expect, test, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { FakeDoc } from './google-docs-fake';

const action = (page: Page, name: string) => page.locator(`[data-action=${JSON.stringify(name)}] button, [data-action=${JSON.stringify('child: ' + name)}] button, button[data-action=${JSON.stringify(name)}]`);
const editor = (page: Page, file: string) => page.getByRole('textbox', { name: `edit ${file}`, exact: true });
const exit = (page: Page) => page.getByRole('group', { name: 'editor toolbar' }).getByRole('button', { name: 'exit', exact: true });
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-Match', 'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS' };

interface Entry { id: string; name: string; parent: string; folder?: boolean; content?: string; version: number; trashed?: boolean; native?: 'document' | 'spreadsheet'; docx?: string; /** Without one, the Docs API is off. */ doc?: FakeDoc }

/** A document as Google exports it, with a header that Notework leaves out. */
function docx(body: string) {
  const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const level = (index: number, format: string) => `<w:lvl w:ilvl="${index}"><w:numFmt w:val="${format}"/></w:lvl>`;
  return Buffer.from(zipSync(Object.fromEntries(Object.entries({
    'word/document.xml': `<?xml version="1.0"?><w:document ${w}><w:body>${body}<w:sectPr><w:headerReference r:id="h"/></w:sectPr></w:body></w:document>`,
    'word/header1.xml': `<w:hdr ${w}><w:p><w:r><w:t>page header</w:t></w:r></w:p></w:hdr>`,
    'word/numbering.xml': `<w:numbering ${w}><w:abstractNum w:abstractNumId="0">${level(0, 'bullet')}${level(1, 'bullet')}</w:abstractNum><w:abstractNum w:abstractNumId="1">${level(0, 'decimal')}</w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`,
    'word/_rels/document.xml.rels': '<Relationships><Relationship Id="site" Target="https://example.com/a"/></Relationships>'
  }).map(([name, text]) => [name, strToU8(text)]))));
}

/** An in-memory drive. `changes` are what the provider's change feed reports next. */
function fakeDrive(entries: Omit<Entry, 'version'>[]) {
  const items = new Map<string, Entry>(entries.map((entry) => [entry.id, { ...entry, version: 1 }]));
  const changed: string[] = [];
  /** Files whose contents were downloaded or exported. */
  const reads: string[] = [];
  const writes: { id: string; body: string; precondition?: string }[] = [];
  /** Kept versions of files. One without content is refused, like one not marked keep forever. */
  const revisions = new Map<string, { id: string; minute: number; content?: string }[]>();
  let next = 100;
  return {
    items, reads, writes, changed, revisions,
    edit(id: string, content: string) { const item = items.get(id)!; item.content = content; item.version++; changed.push(id); },
    add(entry: Omit<Entry, 'version'>) { items.set(entry.id, { ...entry, version: 1 }); changed.push(entry.id); },
    create(entry: Omit<Entry, 'version' | 'id'>) { const id = `new${++next}`; items.set(id, { ...entry, id, version: 1 }); return items.get(id)!; },
    remove(id: string) { items.get(id)!.trashed = true; changed.push(id); }
  };
}

async function account(page: Page, provider: 'google' | 'microsoft') {
  await page.goto('/');
  await page.evaluate((provider) => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('notework-cloud', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('data');
    request.onsuccess = () => {
      const tx = request.result.transaction('data', 'readwrite');
      tx.objectStore('data').put({ provider, id: 'person', name: 'person@example.com', token: 'cloud-token',
        expiresAt: Date.now() + 3_600_000, refreshToken: 'refresh', clientId: 'test-client' }, `account:${provider}`);
      tx.oncomplete = () => { request.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), provider);
}

async function google(page: Page, drive: ReturnType<typeof fakeDrive>) {
  const file = (entry: Entry) => ({ id: entry.id, name: entry.name, parents: [entry.parent], trashed: !!entry.trashed,
    mimeType: entry.folder ? 'application/vnd.google-apps.folder' : entry.native ? `application/vnd.google-apps.${entry.native}` : 'text/plain',
    modifiedTime: new Date(Date.UTC(2026, 0, 1, 0, entry.version)).toISOString(), size: String(entry.content?.length ?? 0),
    ...(entry.folder || entry.native ? {} : { headRevisionId: `rev${entry.version}` }) });
  await page.route(/^https:\/\/docs\.googleapis\.com\//, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const [, id, update] = /documents\/([^:?]+)(:batchUpdate)?/.exec(request.url())!, { doc } = drive.items.get(id)!;
    const respond = (json: unknown, status = 200) => route.fulfill({ status, json, headers: cors });
    if (!doc) return respond({ error: { status: 'PERMISSION_DENIED', details: [{ reason: 'SERVICE_DISABLED' }] } }, 403);
    if (!update) { drive.reads.push(id); return respond(doc.json()); }
    const { requests, writeControl } = request.postDataJSON();
    if (writeControl.requiredRevisionId !== `r${doc.revision}`) return respond({ error: { message: 'stale revision' } }, 400);
    try { doc.apply(requests); } catch (error) { return respond({ error: { message: String(error) } }, 400); }
    // Drive tells about the change a moment later.
    drive.items.get(id)!.version++; drive.changed.push(id);
    return respond({ writeControl: { requiredRevisionId: `r${doc.revision}` } });
  });
  await page.route(/^https:\/\/www\.googleapis\.com\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const respond = (json: unknown, status = 200) => route.fulfill({ status, json, headers: cors });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    expect(request.headers().authorization).toBe('Bearer cloud-token');
    const path = url.pathname;
    if (path === '/drive/v3/files/root') return respond({ id: 'ROOT', name: 'My Drive', mimeType: 'application/vnd.google-apps.folder' });
    if (path === '/drive/v3/changes/startPageToken') return respond({ startPageToken: 'cursor-0' });
    if (path === '/drive/v3/changes') {
      const changes = drive.changed.splice(0).map((id) => ({ fileId: id, file: file(drive.items.get(id)!) }));
      return respond({ newStartPageToken: `cursor-${Date.now()}`, changes });
    }
    if (path === '/drive/v3/files' && request.method() === 'GET') {
      const parent = /'([^']+)' in parents/.exec(url.searchParams.get('q')!)![1];
      const foldersOnly = url.searchParams.get('q')!.includes('mimeType');
      return respond({ files: [...drive.items.values()].filter((entry) => entry.parent === parent && !entry.trashed && (!foldersOnly || entry.folder)).map(file) });
    }
    if (path === '/upload/drive/v3/files' && request.method() === 'POST') {
      const body = request.postData() ?? '';
      const metadata = JSON.parse(/\{.*?\}(?=\r\n--)/s.exec(body)![0]) as { name: string; parents: string[] };
      return respond(file(drive.create({ name: metadata.name, parent: metadata.parents[0], content: body.split('\r\n\r\n').at(-1)!.replace(/\r\n--[^\n]*--$/, '') })));
    }
    const revision = /^\/drive\/v3\/files\/([^/]+)\/revisions(?:\/(.+))?$/.exec(path);
    if (revision) {
      const kept = drive.revisions.get(revision[1]) ?? [];
      if (!revision[2]) {
        // Two pages, oldest first.
        const second = url.searchParams.has('pageToken'), half = Math.ceil(kept.length / 2);
        return respond({ revisions: (second ? kept.slice(half) : kept.slice(0, half)).map(({ id, minute }) => ({ id,
          modifiedTime: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(), lastModifyingUser: { displayName: 'Ada' } })), ...(second ? {} : { nextPageToken: 'next' }) });
      }
      const found = kept.find(({ id }) => id === revision[2]);
      return found?.content === undefined ? respond({}, found ? 403 : 404) : route.fulfill({ status: 200, body: found.content, headers: cors });
    }
    if (path.endsWith('/export')) {
      const source = drive.items.get(path.split('/').at(-2)!)!;
      drive.reads.push(source.id);
      if (source.native === 'document') {
        expect(url.searchParams.get('mimeType')).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
        return route.fulfill({ status: 200, body: docx(source.docx ?? '<w:p><w:r><w:t>plain</w:t></w:r></w:p>'), headers: cors });
      }
      expect(url.searchParams.get('mimeType')).toBe('application/pdf');
      return route.fulfill({ status: 200, body: source.content ?? '%PDF-1.4', contentType: 'application/pdf', headers: cors });
    }
    const id = decodeURIComponent(path.split('/').at(-1)!);
    const entry = drive.items.get(id);
    if (!entry) return respond({}, 404);
    if (path.startsWith('/upload/drive/v3/files/') && request.method() === 'PATCH') {
      drive.writes.push({ id, body: request.postData() ?? '' });
      entry.content = request.postData() ?? ''; entry.version++;
      return respond(file(entry));
    }
    if (request.method() === 'PATCH') { entry.trashed = true; return respond({ id }); }
    if (url.searchParams.get('alt') === 'media') drive.reads.push(id);
    if (url.searchParams.get('alt') === 'media') return route.fulfill({ status: 200, body: entry.content ?? '', headers: cors });
    return respond(file(entry));
  });
}

async function onedrive(page: Page, drive: ReturnType<typeof fakeDrive>) {
  const item = (entry: Entry) => ({ id: entry.id, name: entry.name, size: entry.content?.length ?? 0,
    parentReference: { id: entry.parent, driveId: 'D1' }, lastModifiedDateTime: new Date(Date.UTC(2026, 0, 1, 0, entry.version)).toISOString(),
    cTag: `c${entry.version}`, ...(entry.folder ? { folder: {} } : { file: {} }), ...(entry.trashed ? { deleted: {} } : {}),
    '@microsoft.graph.downloadUrl': `https://download.example/${entry.id}` });
  await page.route(/^https:\/\/download\.example\//, (route) => route.fulfill({ status: 200, body: drive.items.get(route.request().url().split('/').at(-1)!)?.content ?? '', headers: cors }));
  await page.route(/^https:\/\/graph\.microsoft\.com\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const respond = (json: unknown, status = 200) => route.fulfill({ status, json, headers: cors });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    expect(request.headers().authorization).toBe('Bearer cloud-token');
    const path = url.pathname.replace('/v1.0', '');
    if (path === '/me/drive/root') return respond({ id: 'ROOT', name: 'root', root: {}, folder: {}, parentReference: { driveId: 'D1' } });
    if (path === '/drives/D1/root/delta') {
      if (url.searchParams.get('token') === 'latest') return respond({ value: [], '@odata.deltaLink': `${GRAPH}/drives/D1/root/delta?token=t0` });
      const value = drive.changed.splice(0).map((id) => item(drive.items.get(id)!));
      return respond({ value, '@odata.deltaLink': `${GRAPH}/drives/D1/root/delta?token=t${Date.now()}` });
    }
    const children = /^\/drives\/D1\/items\/([^/]+)\/children$/.exec(path);
    if (children && request.method() === 'GET') return respond({ value: [...drive.items.values()].filter((entry) => entry.parent === decodeURIComponent(children[1]) && !entry.trashed).map(item) });
    const create = /^\/drives\/D1\/items\/([^/:]+):\/(.+):\/content$/.exec(path);
    if (create) return respond(item(drive.create({ name: decodeURIComponent(create[2]), parent: decodeURIComponent(create[1]), content: request.postData() ?? '' })));
    const content = /^\/drives\/D1\/items\/([^/]+)\/content$/.exec(path);
    if (content && request.method() === 'PUT') {
      const entry = drive.items.get(decodeURIComponent(content[1]))!;
      const precondition = request.headers()['if-match'];
      drive.writes.push({ id: entry.id, body: request.postData() ?? '', precondition });
      if (precondition && precondition !== `c${entry.version}`) return respond({ error: { code: 'resourceModified' } }, 412);
      entry.content = request.postData() ?? ''; entry.version++;
      return respond(item(entry));
    }
    const single = /^\/drives\/D1\/items\/([^/]+)$/.exec(path);
    const entry = single && drive.items.get(decodeURIComponent(single[1]));
    if (!entry) return respond({}, 404);
    if (request.method() === 'DELETE') { entry.trashed = true; return route.fulfill({ status: 204, headers: cors }); }
    return respond(item(entry));
  });
}
const GRAPH = 'https://graph.microsoft.com/v1.0';

async function link(page: Page, provider: string, folder: string) {
  await page.reload();
  await action(page, 'app settings').click(); await action(page, 'link resource').click();
  await action(page, provider).click();
  await expect(page.getByText('logged in as person@example.com')).toBeVisible();
  await page.getByRole('button', { name: `choose ${folder}`, exact: true }).click();
  await expect(action(page, `${folder}/`)).toBeEnabled();
  await action(page, `${folder}/`).click();
}

test('a Google Drive folder links at home, saves edits, and follows remote changes', async ({ page }) => {
  const drive = fakeDrive([
    { id: 'NOTES', name: 'Notes', parent: 'ROOT', folder: true },
    { id: 'OTHER', name: 'Other', parent: 'ROOT', folder: true },
    { id: 'F1', name: 'hello.ntw', parent: 'NOTES', content: 'from drive' },
    { id: 'DOC', name: 'Plan', parent: 'NOTES', native: 'document' },
    { id: 'SUB', name: 'deep', parent: 'NOTES', folder: true },
    { id: 'F2', name: 'inner.ntw', parent: 'SUB', content: 'inner' },
    { id: 'F3', name: 'outside.ntw', parent: 'OTHER', content: 'not linked' }
  ]);
  await account(page, 'google');
  await google(page, drive);
  await link(page, 'Google Drive', 'Notes');
  await expect(action(page, 'hello.ntw')).toBeVisible();
  await expect(action(page, 'deep/')).toBeVisible();

  await action(page, 'hello.ntw').click();
  await action(page, 'open').click();
  await expect(editor(page, 'hello.ntw')).toContainText('from drive');
  await editor(page, 'hello.ntw').fill('edited in Notework');
  await exit(page).click();
  await expect.poll(() => drive.writes.map(({ id, body }) => [id, body])).toEqual([['F1', 'edited in Notework']]);

  // A file added elsewhere appears after the next change check, without relinking.
  drive.add({ id: 'F4', name: 'added.ntw', parent: 'NOTES', content: 'remote' });
  drive.add({ id: 'F5', name: 'elsewhere.ntw', parent: 'OTHER', content: 'remote' });
  await page.reload();
  await action(page, 'Notes/').click();
  await expect(action(page, 'added.ntw')).toBeVisible();
  await expect(action(page, 'elsewhere.ntw')).toHaveCount(0);
  await expect(action(page, 'outside.ntw')).toHaveCount(0);
});

test('Google Sheets appear as read-only PDFs, are read only when opened, and cannot be replaced by a copy', async ({ page }) => {
  const drive = fakeDrive([
    { id: 'NOTES', name: 'Notes', parent: 'ROOT', folder: true },
    { id: 'DOC', name: 'Plan 1/2', parent: 'NOTES', native: 'spreadsheet' },
    { id: 'FILM', name: 'film.mp4', parent: 'NOTES', content: 'x' },
    { id: 'SUB', name: 'deep', parent: 'NOTES', folder: true },
    { id: 'DOC2', name: 'Inner', parent: 'SUB', native: 'document' }
  ]);
  await account(page, 'google');
  await google(page, drive);
  await link(page, 'Google Drive', 'Notes');
  const plan = 'Plan 1-2 (Google Sheets).pdf';
  await expect(action(page, plan)).toBeVisible();
  await expect(action(page, 'film.mp4')).toBeVisible();
  expect(drive.reads).toEqual([]);
  // Renaming copies and removes the original, so it is refused before anything changes, for the folder around one too.
  for (const [name, folder] of [[plan, false], ['deep/', true]] as const) {
    await action(page, name).click();
    await action(page, `configure ${folder ? 'folder' : 'file'}`).click(); await action(page, 'rename').click();
    const dialog = page.getByRole('dialog', { name: `rename ${folder ? 'folder' : 'file'}`, exact: true });
    await dialog.getByRole('textbox').fill(folder ? 'other' : 'other.pdf');
    await dialog.getByRole('button', { name: 'rename and update links', exact: true }).click();
    await expect(dialog).toContainText('rename or move it on Google Drive');
    await page.reload(); await action(page, 'Notes/').click();
  }
  expect(drive.items.size).toBe(5); expect([...drive.items.values()].some((item) => item.trashed)).toBe(false);
  await action(page, plan).click(); await action(page, 'open').click();
  await expect(page.getByText(`${plan} · read-only`)).toBeVisible();
  await expect.poll(() => drive.reads).toContain('DOC');
  expect(drive.reads).not.toContain('FILM'); expect(drive.writes).toEqual([]);
});

test('a folder linked before Google Docs were shown lists them after an update', async ({ page }) => {
  const drive = fakeDrive([
    { id: 'NOTES', name: 'Notes', parent: 'ROOT', folder: true },
    { id: 'DOC', name: 'Plan', parent: 'NOTES', native: 'document' }
  ]);
  await account(page, 'google');
  await google(page, drive);
  await link(page, 'Google Drive', 'Notes');
  await expect(action(page, 'Plan.ntw')).toBeVisible();
  // Put back what the earlier version saved: no Google files and no listing version.
  await page.goto('about:blank');
  await page.route('**/blank-for-test', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
  await page.goto('/blank-for-test');
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('notework-cloud', 1);
    request.onsuccess = () => {
      const tx = request.result.transaction('data', 'readwrite'), store = tx.objectStore('data');
      const cursor = store.openCursor(IDBKeyRange.bound('snapshot:', 'snapshot:~'));
      cursor.onsuccess = () => { const { rootName, cursor: at } = cursor.result!.value; cursor.result!.update({ rootName, cursor: at, items: [] }); };
      tx.oncomplete = () => { request.result.close(); resolve(); }; tx.onabort = () => reject(tx.error);
    };
  }));
  await page.goto('/');
  await action(page, 'Notes/').click();
  await expect(action(page, 'Plan.ntw')).toBeVisible();
});

test('a Google Doc opens as read-only Notework text with its styles', async ({ page }) => {
  const run = (text: string, style = '') => `<w:r><w:rPr>${style}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const p = (content: string, style = '') => `<w:p><w:pPr>${style}</w:pPr>${content}</w:p>`;
  const item = (id: number, level: number) => `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`;
  const drive = fakeDrive([
    { id: 'NOTES', name: 'Notes', parent: 'ROOT', folder: true },
    { id: 'DOC', name: 'Plan', parent: 'NOTES', native: 'document', docx: [
      p(run('My plan'), '<w:pStyle w:val="Heading1"/>'),
      p(run('some ') + run('bo', '<w:b w:val="1"/>') + run('ld', '<w:b w:val="1"/>') + run(' and ') + run('both', '<w:b w:val="1"/><w:i w:val="1"/>') + run(' ') + run('not', '<w:b w:val="0"/>')),
      p(run('under', '<w:u w:val="single"/>') + run(' ') + run('marked', '<w:shd w:val="clear" w:fill="ffff00"/>') + run(' ') + run('sky', '<w:shd w:val="clear" w:fill="9be7ff"/>') + run(' ') + run('red', '<w:color w:val="cc0000"/>') + run(' ') + run('black', '<w:color w:val="000000"/>')),
      p(run('one'), item(1, 0)), p(run('inner'), item(1, 1)), p(run('first'), item(2, 0)), p(run('second'), item(2, 0)),
      p(run('see ') + `<w:hyperlink r:id="site">${run('the site', '<w:color w:val="1155cc"/><w:u w:val="single"/>')}</w:hyperlink>`),
      p(run('a \\alpha path') + run(' [x', '<w:b/>')),
      `<w:tbl><w:tr><w:tc>${p(run('a'))}</w:tc><w:tc>${p(run('b'))}</w:tc></w:tr></w:tbl>`
    ].join('') }
  ]);
  await account(page, 'google');
  await google(page, drive);
  await link(page, 'Google Drive', 'Notes');
  await expect(action(page, 'Plan.ntw')).toBeVisible();
  expect(drive.reads).toEqual([]);
  await action(page, 'Plan.ntw').click();
  await expect(page.locator('.file-preview')).toContainText('some bold and both not');
  await action(page, 'open').click();
  await expect(page.getByText('read-only until the Google Docs API is turned on')).toBeVisible();
  const text = editor(page, 'Plan.ntw');
  await expect(text.locator('.cm-line')).toHaveText(['My plan', 'some bold and both not', 'under marked sky red black', '•one', '•inner', '1.first', '2.second',
    'see the site (https://example.com/a)', 'a α path [x', 'ab', '']);
  await expect(text.locator('.cm-style-bold')).toHaveText(['My plan', 'bold', 'both', 'x']);
  await expect(text.locator('.cm-style-italic')).toHaveText(['both']);
  await expect(text.locator('.cm-style-underline')).toHaveText(['under']);
  await expect(text.locator('.cm-style-highlight')).toHaveText(['marked', 'sky']);
  await expect(text.locator('.cm-style-color')).toHaveText(['red']);
  await expect(text.locator('.cm-style-color')).toHaveCSS('color', 'rgb(204, 0, 0)');
  await expect(text).not.toContainText('page header');
  await text.click(); await page.keyboard.type('x');
  await expect(text.locator('.cm-line').first()).toHaveText('My plan');
  await exit(page).click();
  await expect(page.getByRole('heading', { name: 'Plan.ntw', exact: true })).toBeVisible();
  expect(drive.writes).toEqual([]);
});

const planDrive = () => fakeDrive([
  { id: 'NOTES', name: 'Notes', parent: 'ROOT', folder: true },
  { id: 'DOC', name: 'Plan', parent: 'NOTES', native: 'document', doc: new FakeDoc([
    { text: ['My plan'], named: 'HEADING_1' }, { text: ['some ', { image: 'cat' }, ['bold', { bold: true }], ' text'] },
    { text: ['one'], list: 'L' }, { text: ['two'], list: 'L' }, { table: [[['a'], ['b']]] }, { text: ['end'] }]) }
]);

test('editing a Google Doc sends only the edits, and keeps what Notework does not show', async ({ page }) => {
  const drive = planDrive(), doc = drive.items.get('DOC')!.doc!;
  await account(page, 'google');
  await google(page, drive);
  await link(page, 'Google Drive', 'Notes');
  await action(page, 'Plan.ntw').click(); await action(page, 'open').click();
  const text = editor(page, 'Plan.ntw');
  await expect(text.locator('.cm-line')).toHaveText(['\\bold[My plan]', 'some bold text', '•one', '•two', 'ab', 'end', '']);
  await text.press('ControlOrMeta+End'); await page.keyboard.press('ArrowUp'); await page.keyboard.press('End'); await page.keyboard.type(' of it');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('saved on Google Drive')).toBeVisible();
  expect(doc.batches).toEqual([[{ insertText: { location: { index: expect.any(Number), tabId: 't.0' }, text: ' of it' } }]]);
  // Drive then reports this app's own save. It is not mistaken for someone else's.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.keyboard.press('Enter'); await page.keyboard.type('\\bold[new] line');
  await exit(page).click();
  await expect(page.getByRole('heading', { name: 'Plan.ntw', exact: true })).toBeVisible();
  await expect(page.locator('.file-preview')).toContainText('new line');
  expect(doc.units.filter((unit) => unit.k === 'image')).toHaveLength(1);
  expect(JSON.stringify(doc.json())).toContain('HEADING_1');
  expect(drive.writes).toEqual([]);

  // A change made in Google Docs meanwhile is never overwritten.
  await action(page, 'open').click();
  await expect(text).toContainText('new line');
  doc.apply([{ insertText: { location: { index: 1 }, text: 'Their ' } }]);
  await text.press('ControlOrMeta+End'); await page.keyboard.type('!');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('changed on Google Drive since you opened it')).toBeVisible();
  expect(JSON.stringify(doc.json())).toContain('Their My plan');
  expect(JSON.stringify(doc.json())).not.toContain('line!');
});

test('a Google Doc converts to a .ntw file in its place', async ({ page }) => {
  const drive = planDrive();
  await account(page, 'google');
  await google(page, drive);
  await link(page, 'Google Drive', 'Notes');
  await action(page, 'Plan.ntw').click();
  await action(page, 'configure file').click();
  await action(page, 'convert to .ntw').click();
  const dialog = page.getByRole('dialog', { name: 'convert Plan.ntw?' });
  expect(drive.items.get('DOC')!.trashed).toBeFalsy();
  await dialog.getByRole('button', { name: 'convert to .ntw' }).click();
  await expect(page.getByText('converted Plan.ntw.')).toBeVisible();
  expect(drive.items.get('DOC')!.trashed).toBe(true);
  const file = [...drive.items.values()].find((entry) => entry.name === 'Plan.ntw')!;
  expect(file).toMatchObject({ parent: 'NOTES', content: '\\bold[My plan]\nsome \\bold[bold] text\n\\list.bullet[\n  one\n  two\n]\n\\table 2 [\na, b\n]\nend\n' });
  await action(page, 'open').click();
  await editor(page, 'Plan.ntw').press('ControlOrMeta+End'); await page.keyboard.type('more');
  await exit(page).click();
  await expect.poll(() => drive.writes.map(({ id }) => id)).toEqual([file.id]);
  await action(page, 'configure file').click();
  await expect(action(page, 'convert to .ntw')).toHaveCount(0);
});

test('the folder picker is a hierarchy with choose beside every folder', async ({ page }) => {
  const drive = fakeDrive([
    { id: 'NOTES', name: 'Notes', parent: 'ROOT', folder: true },
    { id: 'OTHER', name: 'Other', parent: 'ROOT', folder: true },
    { id: 'SUB', name: 'deep', parent: 'NOTES', folder: true },
    { id: 'F2', name: 'inner.ntw', parent: 'SUB', content: 'inner' }
  ]);
  await account(page, 'google');
  await google(page, drive);
  await page.reload();
  await action(page, 'app settings').click(); await action(page, 'link resource').click(); await action(page, 'Google Drive').click();
  const tree = page.getByRole('list', { name: 'Google Drive folders' });
  const button = (name: string) => tree.getByRole('button', { name, exact: true });
  for (const name of ['my drive', 'Notes', 'Other']) {
    const choose = (await button(`choose ${name}`).boundingBox())!, folder = (await button(`${name}/`).boundingBox())!;
    expect(choose.x + choose.width).toBeLessThanOrEqual(folder.x); expect(Math.abs(choose.y - folder.y)).toBeLessThan(4);
  }
  // Folders open in place, under their parent, and close again.
  await button('Notes/').click();
  await expect(tree.locator('[data-tree-node="NOTES"] [data-tree-node="SUB"]')).toBeVisible();
  await expect(button('Other/')).toBeVisible();
  await button('Notes/').click(); await expect(button('deep/')).toHaveCount(0);
  await button('Notes/').click(); await button('deep/').click();
  await expect(tree).toContainText('no folders inside.');
  await button('choose deep').click();
  await action(page, 'deep/').click();
  await expect(action(page, 'inner.ntw')).toBeVisible();
  // A linked folder says so instead of offering itself again.
  await action(page, 'home').click();
  await action(page, 'app settings').click(); await action(page, 'link resource').click(); await action(page, 'Google Drive').click();
  await button('Notes/').click();
  await expect(button('deep is linked')).toBeDisabled();
});

test('file history lists and shows the versions Google Drive keeps', async ({ page }) => {
  const drive = fakeDrive([
    { id: 'NOTES', name: 'Notes', parent: 'ROOT', folder: true },
    { id: 'F1', name: 'hello.ntw', parent: 'NOTES', content: 'newest' }
  ]);
  // The file itself is at rev1; its older versions have other ids.
  drive.revisions.set('F1', [{ id: 'old0', minute: 0 }, ...Array.from({ length: 30 }, (_, i) => ({ id: `old${i + 1}`, minute: i + 1, content: `version ${i + 1}` })), { id: 'rev1', minute: 40 }]);
  await account(page, 'google');
  await google(page, drive);
  await link(page, 'Google Drive', 'Notes');
  await expect(action(page, 'file history')).toHaveCount(0);
  await action(page, 'hello.ntw').click();
  await action(page, 'file history').click();
  const versions = page.getByRole('list', { name: 'versions' }).getByRole('listitem');
  await expect(versions).toHaveCount(30);
  await expect(versions.first()).toContainText('Ada');
  await versions.first().getByRole('button').click();
  await expect(versions.first().locator('pre')).toHaveText('newest');
  await versions.nth(1).getByRole('button').click();
  await expect(versions.nth(1).locator('pre')).toHaveText('version 30');
  await action(page, 'older versions').click();
  await expect(versions).toHaveCount(32);
  await expect(action(page, 'older versions')).toHaveCount(0);
  await versions.last().getByRole('button').click();
  await expect(versions.last()).toContainText('marked keep forever');
  expect(drive.writes).toEqual([]);
});

test('a OneDrive edit made elsewhere is not overwritten by a stale editor', async ({ page }) => {
  const drive = fakeDrive([
    { id: 'NOTES', name: 'Notes', parent: 'ROOT', folder: true },
    { id: 'F1', name: 'hello.ntw', parent: 'NOTES', content: 'from onedrive' }
  ]);
  await account(page, 'microsoft');
  await onedrive(page, drive);
  await link(page, 'OneDrive', 'Notes');
  await action(page, 'hello.ntw').click();
  await expect(action(page, 'configure file')).toBeVisible();
  await expect(action(page, 'file history')).toHaveCount(0);
  await action(page, 'open').click();
  await expect(editor(page, 'hello.ntw')).toContainText('from onedrive');
  // Someone else saves first; this app has not seen that version.
  drive.items.get('F1')!.content = 'theirs'; drive.items.get('F1')!.version++;
  await editor(page, 'hello.ntw').fill('mine');
  await exit(page).click();
  await expect.poll(() => drive.writes.at(-1)?.precondition).toBe('c1');
  expect(drive.items.get('F1')!.content).toBe('theirs');
  await expect(page.getByText(/changed on OneDrive since you opened it/)).toBeVisible();
});

test('returning from a Google login finishes it through the relay and opens Google Drive settings', async ({ page }) => {
  const exchanged: Record<string, string>[] = [];
  await page.route(/\/google\/token$/, async (route) => {
    exchanged.push(Object.fromEntries(new URLSearchParams(route.request().postData() ?? '')));
    await route.fulfill({ status: 200, json: { access_token: 'cloud-token', expires_in: 3600, refresh_token: 'refresh' }, headers: cors });
  });
  await page.route(/^https:\/\/www\.googleapis\.com\//, async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const path = new URL(route.request().url()).pathname;
    if (path === '/drive/v3/about') return route.fulfill({ json: { user: { permissionId: 'person', emailAddress: 'person@example.com' } }, headers: cors });
    if (path === '/drive/v3/files/root') return route.fulfill({ json: { id: 'ROOT', name: 'My Drive', mimeType: 'application/vnd.google-apps.folder' }, headers: cors });
    return route.fulfill({ json: { files: [] }, headers: cors });
  });
  await page.goto('/');
  await page.evaluate(() => sessionStorage.setItem('notework:cloud-login', JSON.stringify({ provider: 'google', state: 'S1', verifier: 'V1', redirect: location.origin + '/' })));
  await page.goto('/?code=C1&state=S1&scope=drive');
  await expect(page.getByText('logged in as person@example.com')).toBeVisible();
  await expect(page.getByRole('button', { name: 'choose my drive', exact: true })).toBeEnabled();
  expect(exchanged).toEqual([expect.objectContaining({ grant_type: 'authorization_code', code: 'C1', code_verifier: 'V1', redirect_uri: 'http://127.0.0.1:5173/' })]);
  // The address loses the one-time code, and GitHub never saw the return.
  await expect.poll(() => new URL(page.url()).search).toBe('');
  await expect(page.getByText(/GitHub login did not start here/)).toHaveCount(0);
});
