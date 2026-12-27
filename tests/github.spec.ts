import { rasterPoint, pixel as rasterPixel, pageStrokes } from './raster-helpers';
import { expectLayerCount, layerOutline, layerTool } from './menu-helpers';
import { createHash } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { lineStroke, serializeDrawing } from '../src/lib/drawing';
import { zipSync, strToU8 } from 'fflate';

const api = 'https://api.github.com/repos/example/notebook';
const action = (page: Page, name: string) => page.locator(`[data-action=${JSON.stringify(name)}] button, [data-action=${JSON.stringify('child: ' + name)}] button, button[data-action=${JSON.stringify(name)}]`);
const editor = (page: Page, file: string) => page.getByRole('textbox', { name: `edit ${file}`, exact: true });
const exit = (page: Page, group = 'editor toolbar') => page.getByRole('group', { name: group }).getByRole('button', { name: 'exit', exact: true });
const syncProgress = (page: Page) => page.getByRole('progressbar', { name: 'syncing to GitHub' });
const sha = (buffer: Buffer) => createHash('sha1').update(`blob ${buffer.length}\0`).update(buffer).digest('hex');
const binaryImage = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
type FixtureFiles = Record<string, string | Buffer | null>;

async function github(page: Page, initial: FixtureFiles) {
  type Tree = Map<string, string>;
  const blobs = new Map<string, Buffer>();
  const trees = new Map<string, Tree>();
  const commits = new Map<string, { tree: string; parent?: string; message: string }>();
  const messages: string[] = [];
  const requests: string[] = [];
  const refChecks: { conditional?: string; status: number }[] = [];
  let sequence = 0;
  let head: string;
  let advanceOnPush: FixtureFiles | undefined;
  let refuseWrites = false;
  let loseResponse = false;
  let pause: { arrived: () => void; release: Promise<void> } | undefined;
  let pauseRead: { arrived: () => void; release: Promise<void> } | undefined;
  let token = 'test-token';
  let lagAfterPush = 0;
  let lagging: { head: string; reads: number } | undefined;

  function blob(content: Buffer) { const id = sha(content); blobs.set(id, content); return id; }
  function tree(files: Tree) { const id = `tree-${++sequence}`; trees.set(id, files); return id; }
  function commit(tree: string, message: string, parent?: string) {
    const id = `commit-${++sequence}`;
    commits.set(id, { tree, parent, message });
    return id;
  }
  const files = () => trees.get(commits.get(head)!.tree)!;
  function upstream(changes: FixtureFiles) {
    const next = new Map(head ? files() : undefined);
    for (const [path, content] of Object.entries(changes)) {
      if (content === null) next.delete(path);
      else next.set(path, blob(typeof content === 'string' ? Buffer.from(content) : content));
    }
    head = commit(tree(next), 'external edit', head);
  }
  upstream(initial);

  await page.route(/^https:\/\/api\.github\.com\/(?:repos\/example\/notebook(?:[/?]|$)|graphql$)/, async (route) => {
    const request = route.request();
    const path = request.url().startsWith(api) ? request.url().slice(api.length).split('?')[0] : '/graphql';
    const method = request.method();
    const respond = (json: unknown, status = 200, extra: Record<string, string> = {}) => route.fulfill({ status, ...(status === 304 ? { body: '' } : { json }), headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-GitHub-Api-Version, If-None-Match',
      'Access-Control-Expose-Headers': 'ETag, Retry-After, X-RateLimit-Remaining, X-RateLimit-Reset, X-Poll-Interval',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS', ...extra
    } });
    if (method === 'OPTIONS') return respond({});
    requests.push(`${method} ${path}`);
    expect(request.headers().authorization).toMatch(/^Bearer test-token/);
    if (request.headers().authorization !== `Bearer ${token}`) return respond({}, 401);
    if (method === 'GET' && !path) return respond({ default_branch: 'main', permissions: { push: true } });
    if (method === 'GET' && path === '/commits') {
      const query = new URL(request.url()).searchParams;
      const file = query.get('path')!, size = Number(query.get('per_page')), page = Number(query.get('page') ?? 1);
      const at = (id?: string) => id ? trees.get(commits.get(id)!.tree)!.get(file) : undefined;
      const changed: unknown[] = [];
      for (let id: string | undefined = query.get('sha')!; id; id = commits.get(id)!.parent) {
        const { parent, message } = commits.get(id)!;
        if (at(id) !== at(parent)) changed.push({ sha: id, author: { login: 'octocat' }, commit: { message, committer: { date: '2026-01-01T00:00:00Z' } } });
      }
      return respond(changed.slice((page - 1) * size, page * size));
    }
    if (method === 'GET' && path.startsWith('/contents/')) {
      const commit = commits.get(new URL(request.url()).searchParams.get('ref')!)!;
      const value = trees.get(commit.tree)!.get(decodeURIComponent(path.slice('/contents/'.length)));
      return value ? respond({ type: 'file', sha: value }) : respond({}, 404);
    }
    if (method === 'GET' && path === '/git/ref/heads/main') {
      let observedHead = head;
      if (lagging && lagging.reads-- > 0) observedHead = lagging.head;
      const etag = `"${observedHead}"`;
      if (pauseRead) {
        const waiting = pauseRead; pauseRead = undefined;
        waiting.arrived(); await waiting.release;
      }
      refChecks.push({ conditional: request.headers()['if-none-match'], status: request.headers()['if-none-match'] === etag ? 304 : 200 });
      return request.headers()['if-none-match'] === etag ? respond(undefined, 304, { ETag: etag }) : respond({ object: { sha: observedHead } }, 200, { ETag: etag });
    }
    if (method === 'GET' && path.startsWith('/git/commits/')) {
      const value = commits.get(path.split('/').at(-1)!);
      return value ? respond({ tree: { sha: value.tree } }) : respond({}, 404);
    }
    if (method === 'GET' && path.startsWith('/git/trees/')) {
      const value = trees.get(path.split('/').at(-1)!);
      return value ? respond({ truncated: false, tree: [...value].map(([path, sha]) => ({
        path, sha, type: 'blob', mode: '100644', size: blobs.get(sha)!.length
      })) }) : respond({}, 404);
    }
    if (method === 'GET' && path.startsWith('/git/blobs/')) {
      const value = blobs.get(path.split('/').at(-1)!);
      return value ? respond({ content: value.toString('base64'), encoding: 'base64' }) : respond({}, 404);
    }
    if (refuseWrites) return respond({}, 403);
    if (method === 'POST' && path === '/graphql') {
      if (pause) {
        const waiting = pause;
        pause = undefined;
        waiting.arrived();
        await waiting.release;
      }
      if (advanceOnPush) { upstream(advanceOnPush); advanceOnPush = undefined; }
      const { branch, expectedHeadOid, message, fileChanges } = request.postDataJSON().variables.input;
      expect(branch).toEqual({ repositoryNameWithOwner: 'example/notebook', branchName: 'main' });
      if (expectedHeadOid !== head) return respond({ data: { createCommitOnBranch: null }, errors: [{ type: 'STALE_DATA' }] });
      const next = new Map(files());
      for (const { path, contents } of fileChanges.additions) next.set(path, blob(Buffer.from(contents, 'base64')));
      const treeId = tree(next);
      if (lagAfterPush) { lagging = { head, reads: lagAfterPush }; lagAfterPush = 0; }
      head = commit(treeId, message.headline, head); messages.push(message.headline);
      if (loseResponse) { loseResponse = false; return route.abort('failed'); }
      return respond({ data: { createCommitOnBranch: { commit: { oid: head, tree: { oid: treeId } } } } });
    }
    if (method === 'POST' && path === '/git/blobs') {
      const body = request.postDataJSON();
      return respond({ sha: blob(Buffer.from(body.content, 'base64')) }, 201);
    }
    if (method === 'POST' && path === '/git/trees') {
      const body = request.postDataJSON();
      const base = trees.get(body.base_tree);
      expect(base).toBeDefined();
      const next = new Map(base);
      for (const { path, sha } of body.tree) if (sha === null) next.delete(path); else next.set(path, sha);
      return respond({ sha: tree(next) }, 201);
    }
    if (method === 'POST' && path === '/git/commits') {
      const { tree, message, parents } = request.postDataJSON();
      return respond({ sha: commit(tree, message, parents[0]) }, 201);
    }
    if (method === 'PATCH' && path === '/git/refs/heads/main') {
      if (advanceOnPush) { upstream(advanceOnPush); advanceOnPush = undefined; }
      const body = request.postDataJSON();
      const next = commits.get(body.sha)!;
      expect(body.force).toBe(false);
      if (next.parent !== head) return respond({}, 422);
      if (lagAfterPush) { lagging = { head, reads: lagAfterPush }; lagAfterPush = 0; }
      head = body.sha; messages.push(next.message);
      return respond({ object: { sha: head } });
    }
    throw new Error(`Unexpected GitHub request: ${method} ${path}`);
  });

  return {
    upstream, messages, requests, refChecks,
    holdPublish() {
      let arrived!: () => void, resume!: () => void;
      const started = new Promise<void>((resolve) => { arrived = resolve; });
      pause = { arrived, release: new Promise<void>((resolve) => { resume = resolve; }) };
      return { started, resume };
    },
    holdRead() {
      let arrived!: () => void, resume!: () => void;
      const started = new Promise<void>((resolve) => { arrived = resolve; });
      pauseRead = { arrived, release: new Promise<void>((resolve) => { resume = resolve; }) };
      return { started, resume };
    },
    loseResponse() { loseResponse = true; },
    lagReadsAfterPush(reads: number) { lagAfterPush = reads; },
    advance(changes: FixtureFiles) { advanceOnPush = changes; },
    refuse(value: boolean) { refuseWrites = value; },
    rotateToken(value: string) { token = value; },
    bytes(path: string) { const value = files().get(path); return value && blobs.get(value); },
    content(path: string) { const value = files().get(path); return value && blobs.get(value)?.toString(); }
  };
}

async function pressShortcut(page: Page, button: Locator) {
  const route = button.locator('.pending_route');
  await expect(route).not.toHaveText('');
  for (const key of (await route.innerText()).trim()) await page.keyboard.press(key);
}

async function connect(page: Page, keyboard = false) {
  await page.goto('/');
  await action(page, 'app settings').click(); await action(page, 'link resource').click();
  await action(page, 'GitHub').click();
  await page.getByRole('button', { name: 'use a personal access token instead', exact: true }).click();
  await page.getByLabel('repository', { exact: true }).fill('https://github.com/example/notebook');
  const token = page.getByLabel('personal access token', { exact: true });
  const connect = page.getByRole('button', { name: 'link repository', exact: true });
  await token.fill('test-token');
  if (keyboard) {
    await token.press('Tab');
    await expect(connect).toBeFocused();
    await pressShortcut(page, connect);
  } else await connect.click();
  await expect(action(page, 'notebook/')).toBeEnabled();
  await action(page, 'notebook/').click();
}

async function openNote(page: Page, name = 'note.txt') {
  await action(page, name).click();
  await action(page, 'open').click();
}

test('file history lists and shows the published versions of a file', async ({ page }) => {
  const repo = await github(page, { 'my notes/a #1.txt': 'first', 'other.txt': 'Other', 'dot.png': binaryImage });
  repo.upstream({ 'my notes/a #1.txt': null });
  repo.upstream({ 'my notes/a #1.txt': 'second' });
  repo.upstream({ 'other.txt': 'unrelated' });
  for (let i = 0; i < 30; i++) repo.upstream({ 'my notes/a #1.txt': `edit ${i}` });
  await connect(page);
  await expect(action(page, 'file history')).toHaveCount(0);
  await action(page, 'my notes/').click();
  await expect(action(page, 'file history')).toHaveCount(0);
  await action(page, 'a #1.txt').click();
  await action(page, 'file history').click();
  const history = page.getByRole('region', { name: 'file history', exact: true }).last();
  const versions = history.getByRole('list', { name: 'versions' }).getByRole('listitem');
  const shown = history.getByRole('region', { name: 'chosen version' });
  await expect(versions).toHaveCount(30);
  await expect(versions.first()).toContainText('external edit'); await expect(versions.first()).toContainText('octocat');
  await versions.nth(1).getByRole('button').click();
  await expect(versions.nth(1).locator('pre')).toHaveText('edit 28');
  await action(page, 'older versions').click();
  await expect(versions).toHaveCount(33);
  await expect(action(page, 'older versions')).toHaveCount(0);
  await versions.nth(30).getByRole('button').click(); await expect(shown.locator('pre')).toHaveText('second');
  await versions.nth(31).getByRole('button').click(); await expect(shown).toContainText('this version deleted the file.');
  await versions.nth(32).getByRole('button').click(); await expect(shown.locator('pre')).toHaveText('first');
  await versions.nth(32).getByRole('button').click(); await expect(shown).toHaveCount(0);
  // Escape leaves the history, and reading it published nothing.
  await page.keyboard.press('Escape');
  await expect(versions).toHaveCount(0);
  await expect(action(page, 'configure file')).toBeVisible();
  expect(repo.messages).toEqual([]);
});

test('setup instructions fit a narrow screen and GitHub form actions have keyboard shortcuts', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const repo = await github(page, { 'note.txt': 'Original' });
  await connect(page, true);
  await action(page, 'home').click();
  await action(page, 'app settings').click(); await action(page, 'link resource').click();
  await action(page, 'GitHub').click();
  await page.getByRole('button', { name: 'use a personal access token instead', exact: true }).click();
  const list = page.getByRole('region', { name: 'GitHub', exact: true }).getByRole('list');
  await expect(list).toContainText('Add permissions, select Contents');
  expect(await list.evaluate((list) => {
    const bounds = list.getBoundingClientRect();
    const start = list.firstElementChild!.getBoundingClientRect().left;
    return bounds.left >= 0 && bounds.right <= innerWidth && start - bounds.left >= 2 * parseFloat(getComputedStyle(list).fontSize) &&
      list.scrollWidth <= list.clientWidth;
  })).toBe(true);

  repo.rotateToken('test-token-settings');
  await page.getByRole('button', { name: 'update token', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'reconnect GitHub' });
  const token = dialog.getByLabel('new personal access token');
  const save = dialog.getByRole('button', { name: 'save token' });
  await token.fill('test-token-settings');
  await token.press('Tab');
  await expect(save).toBeFocused();
  await pressShortcut(page, save);
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await expect(action(page, 'notebook/')).toBeEnabled();
  await expect(page.getByText(/GitHub token is missing/)).toHaveCount(0);
});

test('an expired token can be replaced from the error without losing the open draft', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Original' });
  await connect(page);
  await openNote(page);
  await editor(page, 'note.txt').fill('Unpublished edit');
  repo.rotateToken('test-token-renewed');
  await exit(page).click();
  const notice = page.locator('.notice').filter({ hasText: 'the GitHub token is missing, expired, or was rejected.' });
  const reconnect = notice.getByRole('button', { name: 'reconnect GitHub' });
  await expect(reconnect).toBeVisible();
  await reconnect.focus();
  await pressShortcut(page, reconnect);
  const dialog = page.getByRole('dialog', { name: 'reconnect GitHub' });
  await expect(dialog).toContainText('example/notebook · main');
  const token = dialog.getByLabel('new personal access token');
  await token.fill('test-token-renewed');
  await token.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(action(page, 'open')).toBeVisible();
  await page.getByRole('button', { name: 'retry GitHub sync', exact: true }).click();
  await expect(action(page, 'open')).toBeVisible();
  await expect.poll(() => repo.messages).toEqual(['edit: note.txt']);
  await expect.poll(() => repo.content('note.txt')).toBe('Unpublished edit');

  repo.rotateToken('test-token-startup');
  await page.reload();
  await expect(page.locator('[data-action="notebook/"]')).toHaveClass(/unavailable-resource/);
  await expect(notice).toContainText('example/notebook is unavailable');
  await expect(notice).toContainText('reconnect this resource here');
  await expect(reconnect).toBeVisible();
  await reconnect.click();
  await expect(dialog.getByLabel('new personal access token')).toBeFocused();
});

test('repository syncs on startup and Exit commits only the edit onto the latest branch', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('notework:autosave-seconds', '1'));
  const repo = await github(page, { 'note.txt': 'Original', 'notes/old.txt': 'Old note', 'image.bin': binaryImage });
  await connect(page);
  await expect(action(page, 'notes/')).toBeVisible();
  await expect(action(page, 'image.bin')).toHaveCount(0);
  await openNote(page);
  await expect(editor(page, 'note.txt')).toHaveText('Original');
  await editor(page, 'note.txt').fill('First edit\n');
  await expect(page.getByText('draft saved in this browser', { exact: false })).toBeVisible();
  await expect.poll(() => repo.messages).toEqual([]);
  repo.advance({ 'notes/new.txt': 'New upstream file' });
  await exit(page).click();
  await expect(action(page, 'open')).toBeVisible();
  await expect.poll(() => repo.messages).toEqual(['edit: note.txt']);
  await expect.poll(() => repo.content('note.txt')).toBe('First edit\n');
  await expect.poll(() => repo.content('notes/new.txt')).toBe('New upstream file');

  repo.upstream({ 'note.txt': 'Updated outside Notework', 'fresh.txt': 'Discovered on startup' });
  await page.reload();
  await action(page, 'notebook/').click();
  await expect(action(page, 'fresh.txt')).toBeVisible();
  await openNote(page);
  await expect(editor(page, 'note.txt')).toHaveText('Updated outside Notework');
  await exit(page).click();
  await expect(action(page, 'open')).toBeVisible();
  await expect.poll(() => repo.messages).toEqual(['edit: note.txt']);
});

test('reopening a GitHub folder lists newly added text files without an app reload', async ({ page }) => {
  const folder = 'output.creation/project/viet';
  const repo = await github(page, { [`${folder}/viet.keyboard`]: 'existing text' });
  await connect(page);
  await action(page, 'output.creation/').click();
  await action(page, 'project/').click();
  await action(page, 'viet/').click();
  await expect(action(page, 'viet.keyboard')).toBeVisible();
  await expect(action(page, 'viet.phonetic.basis')).toHaveCount(0);
  await action(page, '..').click();
  repo.upstream({ [`${folder}/viet.phonetic.basis`]: 'Cơ sở ngữ âm tiếng Việt\n', [`${folder}/image.bin`]: binaryImage });
  await action(page, 'viet/').click();
  await expect(action(page, 'viet.phonetic.basis')).toBeVisible();
  await expect(action(page, 'image.bin')).toHaveCount(0);
  await openNote(page, 'viet.phonetic.basis');
  await expect(editor(page, 'viet.phonetic.basis')).toContainText('Cơ sở ngữ âm tiếng Việt');
  await expect.poll(() => repo.messages).toEqual([]);
});

test('Vietnamese and Unicode controls survive autosave, Exit, and reopening the GitHub file', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('notework:autosave-seconds', '1'));
  const name = 'viet.phonetic.basis';
  const repo = await github(page, { [name]: 'Original' });
  const input = 'Cơ sở ngữ âm tiếng Việt\n' + 'tiếng Việt'.normalize('NFD') + '\u200b \u{1f5e3}\u001b\u000c\u007f\u0000';
  await connect(page);
  await openNote(page, name);
  await editor(page, name).press('ControlOrMeta+a');
  await page.keyboard.insertText(input);
  await expect(page.getByText(/draft saved in this browser/)).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await exit(page).click();
  await expect(action(page, 'open')).toBeVisible();
  await expect.poll(() => repo.content(name)).toBe(input);
  await expect.poll(() => repo.messages).toEqual([`edit: ${name}`]);

  await page.reload();
  await action(page, 'notebook/').click();
  await openNote(page, name);
  await expect(editor(page, name)).toContainText('Cơ sở ngữ âm tiếng Việt');
});

test('Vietnamese filenames ignore pasted Backspace artifacts and preserve GitHub notes and backlinks', async ({ page }) => {
  const content = 'Ghi chú tiếng Việt: siêu việt\n' + 'Tiếng Việt'.normalize('NFD');
  const repo = await github(page, { 'original.txt': content, 'index.txt': '[[original.txt]]' });
  await connect(page);
  await openNote(page, 'index.txt');
  await editor(page, 'index.txt').fill('[[original.txt]]\nLiên kết');
  await exit(page).click();
  await action(page, '..').click();
  await action(page, 'original.txt').click();
  await action(page, 'configure file').click(); await action(page, 'rename').click();
  const dialog = page.getByRole('dialog', { name: 'rename file', exact: true });
  const field = dialog.getByRole('textbox', { name: 'new name', exact: true });
  // Keep decomposed Vietnamese accents as entered; remove only the hidden editing artifact.
  const name = 'viet.outputmode.siêu.việt'.normalize('NFD');
  await field.fill('viet.outputmode.siêu\b.việt'.normalize('NFD'));
  await expect(field).toHaveValue(name);
  await dialog.getByRole('button', { name: 'rename and update links', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await expect.poll(() => repo.content(name)).toBe(content);
  expect(repo.content('original.txt')).toBeUndefined();
  expect(repo.content('index.txt')).toBe(`[[${name}]]\nLiên kết`);
  await page.reload(); await action(page, 'notebook/').click(); await openNote(page, name);
  await expect(editor(page, name).locator('.cm-line')).toHaveText(content.split('\n'));
});

test('name search across a GitHub tree reads only matching blobs and normalizes Unicode', async ({ page }) => {
  const name = 'Việt.phonetic.basis';
  const unrelated = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`archive/${i}.txt`, `archive note ${i}`]));
  const repo = await github(page, { ...unrelated, [`project/${name}`]: 'Cơ sở ngữ âm', 'project/Việt.png': binaryImage });
  await connect(page);
  await action(page, 'home').click();
  await expect(action(page, 'app settings')).toBeVisible();
  repo.requests.length = 0;
  await action(page, 'search').click();
  await page.getByRole('dialog', { name: 'search', exact: true }).getByRole('button', { name: 'search file in all files', exact: true }).click();
  await page.getByRole('searchbox').fill('VIỆT'.normalize('NFD'));
  await expect(page.locator('.search-status')).toHaveText('2 results found');
  await expect(page.locator('.search-result-row').getByRole('button', { name: new RegExp(name) })).toBeVisible();
  expect(repo.requests.filter((request) => request.startsWith('GET /git/blobs/'))).toEqual([
    `GET /git/blobs/${sha(Buffer.from('Cơ sở ngữ âm'))}`
  ]);
});

test('same-file branch race opens two editable versions and publishes the selected variant', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Original' });
  await connect(page);
  await openNote(page);
  await editor(page, 'note.txt').fill('My version');
  repo.advance({ 'note.txt': 'Upstream version' });
  await exit(page).click();
  await page.getByRole('button', { name: 'review GitHub conflict', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'GitHub conflict' });
  const local = dialog.getByRole('textbox', { name: 'your version' });
  const remote = dialog.getByRole('textbox', { name: 'GitHub version' });
  await expect(local).toHaveValue('My version');
  await expect(remote).toHaveValue('Upstream version');
  await local.fill('Edited local option');
  await remote.fill('Edited upstream option');
  await expect.poll(() => repo.content('note.txt')).toBe('Upstream version');
  await dialog.getByRole('button', { name: 'keep GitHub version', exact: true }).click();
  await expect(action(page, 'open')).toBeVisible();
  await expect.poll(() => repo.content('note.txt')).toBe('Edited upstream option');
  await expect.poll(() => repo.messages).toEqual(['edit: note.txt']);
});

async function drawVersion(page: Page, canvas: Locator) {
  await expect(canvas).toBeVisible();
  if (await canvas.locator('canvas.visual-canvas').count()) {
    const a=await rasterPoint(canvas,80,80),b=await rasterPoint(canvas,200,120);
    await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:4});await page.mouse.up();return;
  }
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 25, box.y + 30); await page.mouse.down();
  await page.mouse.move(box.x + 90, box.y + 75, { steps: 4 }); await page.mouse.up();
}

async function conflictImages(page: Page, format: string) {
  await page.goto('/');
  const images = await page.evaluate(async (format) => {
    const result = [];
    for (const color of ['#ff0000', '#0000ff']) {
      const canvas = document.createElement('canvas'); canvas.width = 800; canvas.height = 600;
      const context = canvas.getContext('2d')!; context.fillStyle = color; context.fillRect(0, 0, 800, 600);
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), format === 'jpeg' ? 'image/jpeg' : 'image/png'));
      result.push(Array.from(new Uint8Array(await blob.arrayBuffer())));
    }
    return result;
  }, format);
  return images.map((bytes) => format === 'ora' ? Buffer.from(zipSync({
    mimetype: strToU8('image/openraster'),
    'stack.xml': strToU8('<image w="800" h="600"><stack><layer name="Color" src="data/color.png"/></stack></image>'),
    'data/color.png': new Uint8Array(bytes)
  })) : Buffer.from(bytes));
}

for (const format of ['png', 'jpeg', 'ora']) {
  test(`${format} conflicts show both image editors and publish edits to the chosen image`, async ({ page }) => {
    const name = `picture.${format}`;
    const [original, upstream] = await conflictImages(page, format);
    const repo = await github(page, { [name]: original });
    await connect(page); await openNote(page, name);
    await drawVersion(page, page.getByRole('img', { name: `drawing canvas for ${name}` }));
    repo.advance({ [name]: upstream });
    await exit(page, 'drawing toolbar').click();
    await page.getByRole('button', { name: 'review GitHub conflict', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'GitHub conflict' });
    const local = dialog.getByRole('region', { name: 'your version', exact: true });
    const remote = dialog.getByRole('region', { name: 'GitHub version', exact: true });
    const localCanvas = local.getByRole('img', { name: `drawing canvas for ${name}` });
    const remoteCanvas = remote.getByRole('img', { name: `drawing canvas for ${name}` });
    await expect(localCanvas).toBeVisible(); await expect(remoteCanvas).toBeVisible();
    await expect(dialog.getByRole('textbox')).toHaveCount(0);
    for (const [side, color] of [[localCanvas, [255, 0, 0, 255]], [remoteCanvas, [0, 0, 255, 255]]] as const) {
      const pixel = await rasterPixel(side, 790, 590);
      // JPEG encoding may round the color channel by one.
      pixel.forEach((channel, index) => expect(Math.abs(channel - color[index])).toBeLessThanOrEqual(1));
    }
    if (format === 'ora') {
      await remote.getByRole('button', { name: 'layer', exact: true }).click();
      await layerTool(remote, '+ layer').click();
      // Each outline starts with the root folder.
      await expectLayerCount(remote, 3);
      await page.keyboard.press('Escape');
      await local.getByRole('button', { name: 'layer', exact: true }).click();
      await expectLayerCount(local, 2);
      await page.keyboard.press('Escape');
    }
    await remote.getByRole('button', { name: 'brush 1', exact: true }).click();
    const size = remote.getByRole('slider', { name: 'pen size', exact: true });
    await expect(size).toBeVisible();
    await expect(local.getByRole('slider')).toHaveCount(0);
    await remote.getByRole('button', { name: /Increase pen size$/ }).click();
    await expect(size).toHaveAttribute('aria-valuenow', '4');
    await page.keyboard.press('Escape');
    await expect(size).toHaveCount(0);
    await expect(dialog).toBeVisible();
    const pixel = () => rasterPixel(remoteCanvas, 140, 100);
    const before = await pixel();
    await drawVersion(page, remoteCanvas);
    await expect.poll(pixel).toEqual([32,39,51,255]);
    await remoteCanvas.press('ControlOrMeta+z');
    await expect.poll(pixel).toEqual(before);
    await remoteCanvas.press('ControlOrMeta+Shift+z');
    await expect.poll(pixel).toEqual([32,39,51,255]);
    // Both versions can be transformed at once: the fixed keys go to the one used last, and Escape leaves only its tool.
    await local.getByRole('button', { name: 'transform', exact: true }).click(); await remote.getByRole('button', { name: 'transform', exact: true }).click();
    const turned = (part: Locator) => expect(part.getByRole('slider', { name: 'rotate', exact: true }));
    await page.keyboard.press('l'); await turned(remote).toHaveAttribute('aria-valuenow', '45'); await turned(local).toHaveAttribute('aria-valuenow', '0');
    await page.keyboard.press('h'); await page.keyboard.press('Escape'); await turned(remote).toHaveCount(0); await expect(dialog).toBeVisible(); await turned(local).toHaveCount(1);
    await local.getByRole('button', { name: 'finish the transform', exact: true }).click(); await turned(local).toHaveCount(0);
    await expect.poll(pixel).toEqual([32,39,51,255]);
    // Keeping a version must flush the unsaved strokes without an extra Save action.
    await remote.getByRole('button', { name: 'keep GitHub version', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => repo.messages).toEqual([`edit: ${name}`]);
    expect(repo.bytes(name)).not.toEqual(upstream);
    await action(page, 'open').click();
    await expect(page.getByRole('img', { name: `drawing canvas for ${name}` })).toBeVisible();
    if (format === 'ora') { await page.getByRole('button', { name: 'layer', exact: true }).click(); await expectLayerCount(page, 3); }
  });
}

test('cancel discards conflict image edits and keeping an untouched image preserves its original bytes', async ({ page }) => {
  const name = 'picture.png';
  const [original, upstream] = await conflictImages(page, 'png');
  const repo = await github(page, { [name]: original });
  await connect(page); await openNote(page, name);
  await drawVersion(page, page.getByRole('img', { name: `drawing canvas for ${name}` }));
  repo.advance({ [name]: upstream });
  await exit(page, 'drawing toolbar').click();
  const review = page.getByRole('button', { name: 'review GitHub conflict', exact: true });
  await review.click();
  const dialog = page.getByRole('dialog', { name: 'GitHub conflict' });
  const remote = dialog.getByRole('region', { name: 'GitHub version', exact: true });
  await drawVersion(page, remote.getByRole('img'));
  await dialog.getByRole('button', { name: 'cancel', exact: true }).click();
  expect(repo.bytes(name)).toEqual(upstream);
  await review.click();
  await expect(remote.getByRole('img')).toBeVisible();
  await expect(remote.locator('polyline')).toHaveCount(0);
  await remote.getByRole('button', { name: 'keep GitHub version', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.sync-progress')).toHaveCount(0);
  expect(repo.bytes(name)).toEqual(upstream);
  expect(repo.messages).toEqual([]);
});

test('SVG drawing conflicts use drawing editors and keep the selected edited strokes', async ({ page }) => {
  const name = 'ink.svg';
  const repo = await github(page, { [name]: serializeDrawing([]) });
  await connect(page); await openNote(page, name);
  await drawVersion(page, page.getByRole('img', { name: `drawing canvas for ${name}` }));
  repo.advance({ [name]: serializeDrawing([lineStroke([[500, 300], [600, 350]])]) });
  await exit(page, 'drawing toolbar').click();
  await page.getByRole('button', { name: 'review GitHub conflict', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'GitHub conflict' });
  const local = dialog.getByRole('region', { name: 'your version', exact: true });
  const remote = dialog.getByRole('region', { name: 'GitHub version', exact: true });
  await expect(local.getByRole('img')).toBeVisible();
  await expect.poll(() => pageStrokes(remote.getByRole('img'))).toEqual(['500,300 600,350']);
  await expect(dialog.getByRole('textbox')).toHaveCount(0);
  await drawVersion(page, local.getByRole('img'));
  await local.getByRole('button', { name: 'keep your version', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => repo.messages).toEqual([`edit: ${name}`]);
  expect(repo.content(name)?.match(/<path /g)).toHaveLength(2);
});

test('repeated saves keep a recoverable draft; Exit shows progress and publishes it once', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('notework:autosave-seconds', '60'));
  const repo = await github(page, { 'note.txt': 'Original' });
  await connect(page);
  await openNote(page);
  const text = editor(page, 'note.txt');
  await text.fill('First snapshot');
  repo.requests.length = 0;
  await text.press('Control+s');
  const draft = page.getByText(/draft saved in this browser/);
  await expect(draft).toBeVisible();
  await text.fill('First snapshot plus later edits');
  await text.press('Meta+s');
  await expect(draft).toBeVisible();
  await expect(syncProgress(page)).toHaveCount(0);
  expect(repo.requests).toEqual([]);
  await expect.poll(() => repo.messages).toEqual([]);

  await page.reload();
  await action(page, 'notebook/').click();
  await openNote(page);
  await expect(text).toHaveText('First snapshot plus later edits');
  const held = repo.holdPublish();
  await exit(page).click();
  try {
    await held.started;
    await expect(syncProgress(page)).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'in the background' })).toBeVisible();
    const bar = (await syncProgress(page).boundingBox())!;
    expect(bar.y + bar.height).toBeGreaterThan(page.viewportSize()!.height - 20);
    expect(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    await expect(action(page, 'open')).toBeVisible();
    await action(page, 'home').click();
    await expect(action(page, 'notebook/')).toBeVisible();
    await action(page, 'notebook/').click();
    await action(page, 'note.txt').click();
    await expect.poll(() => repo.content('note.txt')).toBe('Original');
  } finally { held.resume(); }
  await expect(action(page, 'open')).toBeVisible();
  await expect(syncProgress(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
  await expect.poll(() => repo.content('note.txt')).toBe('First snapshot plus later edits');
  await expect.poll(() => repo.messages).toEqual(['edit: note.txt']);
});

test('Vim :w saves a browser draft without publishing', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('notework:vim-mode', 'true');
    localStorage.setItem('notework:autosave-seconds', '60');
  });
  const repo = await github(page, { 'note.txt': 'Original' });
  await connect(page);
  await openNote(page);
  await expect(editor(page, 'note.txt')).toBeFocused();
  await page.keyboard.press('A');
  await page.keyboard.insertText(' plus Vim edits');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+;'); await page.keyboard.type('w');
  await page.keyboard.press('Enter');
  await expect(page.getByText(/draft saved in this browser/)).toBeVisible();
  await expect.poll(() => repo.messages).toEqual([]);
  await exit(page).click();
  await expect(action(page, 'open')).toBeVisible();
  await expect.poll(() => repo.content('note.txt')).toBe('Original plus Vim edits');
  await expect.poll(() => repo.messages).toEqual(['edit: note.txt']);
});

test('retry after an unconfirmed GitHub response does not duplicate the commit', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Original' });
  await connect(page);
  await openNote(page);
  const text = editor(page, 'note.txt');
  await text.fill('Published once');
  repo.loseResponse();
  await exit(page).click();
  await expect(page.locator('.sync-progress')).toContainText('GitHub did not confirm');
  await expect(syncProgress(page)).toHaveCount(0);
  await expect(action(page, 'open')).toBeVisible();
  await page.getByRole('button', { name: 'retry GitHub sync', exact: true }).click();
  await expect(action(page, 'open')).toBeVisible();
  await expect.poll(() => repo.content('note.txt')).toBe('Published once');
  await expect.poll(() => repo.messages).toEqual(['edit: note.txt']);
});

test('drawing saves stay local until Exit publishes all strokes in one commit', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('notework:autosave-seconds', '60'));
  const repo = await github(page, { 'ink.svg': serializeDrawing([]) });
  await connect(page);
  await openNote(page, 'ink.svg');
  const canvas = page.getByRole('img', { name: 'drawing canvas for ink.svg' });
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  async function stroke(offset: number) {
    await page.mouse.move(box.x + 25, box.y + offset); await page.mouse.down();
    await page.mouse.move(box.x + 90, box.y + offset + 20, { steps: 4 }); await page.mouse.up();
  }
  await stroke(25);
  await page.keyboard.press('Control+s');
  const draft = page.getByText(/drawing draft saved in this browser/);
  await expect(draft).toBeVisible();
  await stroke(75);
  await page.keyboard.press('Control+s');
  await expect(draft).toBeVisible();
  await expect.poll(() => repo.messages).toEqual([]);
  const held = repo.holdPublish();
  await exit(page, 'drawing toolbar').click();
  try {
    await held.started;
    await expect(syncProgress(page)).toBeVisible();
    await expect(action(page, 'open')).toBeVisible();
    await expect(canvas).toHaveCount(0);
  } finally { held.resume(); }
  await expect(action(page, 'open')).toBeVisible();
  await expect(syncProgress(page)).toHaveCount(0);
  await expect.poll(() => repo.messages).toEqual(['edit: ink.svg']);
  await expect.poll(() => repo.content('ink.svg')?.match(/<path /g)).toHaveLength(2);
});

test('entering an inline drawing syncs the changed note and exiting publishes the asset in the background', async ({ page }) => {
  const original = '\\svgpage[ink.svg]\nText below';
  const repo = await github(page, { 'note.txt': original, 'ink.svg': serializeDrawing([]) });
  await connect(page);
  await openNote(page);
  const note = editor(page, 'note.txt');
  await note.press('ControlOrMeta+End');
  await page.keyboard.insertText(' with edits');
  await page.getByRole('button', { name: 'edit drawing ink.svg' }).click();
  const canvas = page.getByRole('img', { name: 'drawing canvas for ink.svg' });
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 25, box.y + 30); await page.mouse.down();
  await page.mouse.move(box.x + 90, box.y + 75, { steps: 4 }); await page.mouse.up();
  await page.keyboard.press('Control+s');
  await expect(page.getByText(/drawing draft saved in this browser/)).toBeVisible();
  // Entering the drawing queued the changed note; the drawing itself stays local.
  await expect.poll(() => repo.messages).toEqual(['edit: note.txt']);
  await expect.poll(() => repo.content('note.txt')).toBe(original + ' with edits');
  await exit(page, 'drawing toolbar').click();
  await expect(note).toBeEditable();
  await expect.poll(() => repo.messages).toEqual(['edit: note.txt', 'edit: ink.svg']);
  await expect.poll(() => repo.content('ink.svg')).toContain('<path ');
  await expect(syncProgress(page)).toHaveCount(0);
  // The note caches this drawing resource across separate edits. Its earlier
  // publication must become the base for another edit on this same device.
  // Leaving the drawing puts the cursor on its page command; move off it to show the preview.
  await note.press('ControlOrMeta+End');
  await page.getByRole('button', { name: 'edit drawing ink.svg' }).click();
  await expect(canvas).toBeVisible();
  const second = (await canvas.boundingBox())!;
  await page.mouse.move(second.x + 25, second.y + 100); await page.mouse.down();
  await page.mouse.move(second.x + 90, second.y + 130, { steps: 4 }); await page.mouse.up();
  await exit(page, 'drawing toolbar').click();
  await expect.poll(() => repo.content('ink.svg')?.match(/<path /g)).toHaveLength(2);
  await expect(syncProgress(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'review GitHub conflict', exact: true })).toHaveCount(0);
  await exit(page).click();
  await expect(action(page, 'open')).toBeVisible();
  await expect.poll(() => repo.content('note.txt')).toBe(original + ' with edits');
  await expect.poll(() => repo.messages).toEqual(['edit: note.txt', 'edit: ink.svg', 'edit: ink.svg']);
});

test('a new drawing in an unsynced note exits immediately while both sync silently in the background', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Start' });
  await connect(page);
  await openNote(page);
  const note = editor(page, 'note.txt');
  await note.press('ControlOrMeta+End');
  await page.keyboard.insertText('\n\\svgpage[fresh.svg]\n');
  const held = repo.holdPublish();
  await page.getByRole('button', { name: 'edit drawing fresh.svg' }).click();
  const canvas = page.getByRole('img', { name: 'drawing canvas for fresh.svg' });
  try {
    await held.started;
    await expect(canvas).toBeVisible();
    // Sync stays quiet while editing, even while the note's publish is in flight.
    await expect(syncProgress(page)).toHaveCount(0);
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + 25, box.y + 30); await page.mouse.down();
    await page.mouse.move(box.x + 90, box.y + 75, { steps: 4 }); await page.mouse.up();
    await exit(page, 'drawing toolbar').click();
    await expect(canvas).toHaveCount(0);
    await expect(note).toBeEditable();
    await expect(syncProgress(page)).toHaveCount(0);
  } finally { held.resume(); }
  await expect.poll(() => repo.content('fresh.svg')).toContain('<path ');
  await expect.poll(() => repo.content('note.txt')).toBe('Start\n\\svgpage[fresh.svg]\n');
  await expect(page.getByRole('button', { name: 'review GitHub conflict', exact: true })).toHaveCount(0);
  await exit(page).click();
  await expect(action(page, 'open')).toBeVisible();
  await expect(syncProgress(page)).toHaveCount(0);
});

test('failed writes retain the draft across reload and accept an upstream deletion without recreating it', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Original' });
  await connect(page);
  await openNote(page);
  await editor(page, 'note.txt').fill('Unpublished work');
  repo.refuse(true);
  await exit(page).click();
  await expect(page.locator('.sync-progress')).toContainText('GitHub refused access');
  await expect.poll(() => repo.content('note.txt')).toBe('Original');
  repo.upstream({ 'note.txt': null });
  repo.refuse(false);

  await page.reload();
  await expect(action(page, 'notebook/')).toBeVisible();
  await page.getByRole('button', { name: 'review GitHub conflict', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'GitHub conflict' });
  await expect(dialog.getByText('this file was deleted on GitHub.')).toBeVisible();
  await dialog.getByRole('button', { name: 'cancel' }).click();
  await expect(action(page, 'notebook/')).toBeVisible();
  await page.getByRole('button', { name: 'review GitHub conflict', exact: true }).click();
  await dialog.getByRole('button', { name: 'keep GitHub deletion' }).click();
  await expect(action(page, 'notebook/')).toBeVisible();
  await expect.poll(() => repo.content('note.txt')).toBeUndefined();
  await expect.poll(() => repo.messages).toEqual([]);
});

test('keeping an unreadable GitHub version hides the file without removing its graph links', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Original', 'linked.txt': 'Linked' });
  await connect(page);
  await openNote(page);
  await editor(page, 'note.txt').fill('[[linked.txt]]');
  await exit(page).click();
  await expect(action(page, 'linked.txt')).toBeVisible();

  await action(page, 'open').click();
  await editor(page, 'note.txt').fill('Local edit');
  repo.upstream({ 'note.txt': binaryImage });
  await exit(page).click();
  await page.getByRole('button', { name: 'review GitHub conflict', exact: true }).click();
  const conflict = page.getByRole('dialog', { name: 'GitHub conflict' });
  await expect(conflict.getByText('the GitHub version cannot be edited as text.')).toBeVisible();
  await conflict.getByRole('button', { name: 'keep GitHub version' }).click();
  await expect(page.locator('.sync-progress')).toHaveCount(0);
  await expect.poll(() => repo.messages).toEqual(['edit: note.txt']);
  await action(page, 'notebook/').click();
  await expect(action(page, 'linked.txt')).toBeVisible();
  await expect(action(page, 'note.txt')).toHaveCount(0);

  repo.upstream({ 'note.txt': 'Readable again' });
  await page.reload();
  await action(page, 'notebook/').click();
  await action(page, 'note.txt').click();
  await expect(page.getByRole('heading', { name: 'note.txt', exact: true })).toBeVisible();
  await expect(action(page, 'linked.txt')).toBeVisible();
});

test('converting a GitHub folder to .ntw renames each file in its own commit and leaves other files alone', async ({ page }) => {
  const repo = await github(page, { 'course/course.main': '[[course/cs.01.intro]]\n', 'course/cs.01.intro': 'lecture\n', 'notes.md': '# kept\n' });
  await connect(page);
  await action(page, 'home').click();
  await action(page, 'app settings').click();
  await action(page, 'link resource').click();
  await action(page, 'find files to convert to .ntw').click();
  await expect(page.getByRole('list', { name: 'files to convert' }).getByRole('listitem')).toHaveCount(2);
  await action(page, 'convert 2 files to .ntw').click();
  await expect(page.getByText('renamed 2 of 2 files.')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => repo.content('course/.main.ntw')).toBeDefined();
  expect(repo.content('course/cs.01.intro.ntw')).toBe('lecture\n');
  expect(repo.content('course/course.main')).toBeUndefined();
  expect(repo.content('notes.md')).toBe('# kept\n');
  expect(repo.messages.filter((message) => message.startsWith('rename: '))).toHaveLength(2);
});

test('page folder creation publishes its main text file to GitHub in one commit', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Existing note' });
  await connect(page);
  await action(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('math.2999');
  await action(page, 'create page folder').click();
  await expect(page.getByRole('heading', { name: 'math.2999/', exact: true })).toBeVisible();
  await expect(action(page, '.main.ntw')).toBeVisible();
  await expect.poll(() => repo.content('math.2999/.main.ntw')).toBe('');
  expect(repo.messages).toEqual(['create: math.2999']);
  await action(page, 'open').click();
  await expect(editor(page, '.main.ntw')).toBeFocused();
  await expect(editor(page, '.main.ntw')).toHaveText('');
});

test('a new file stays available when its cached copy can no longer be read', async ({ page }) => {
  await page.addInitScript(() => {
    // A file whose data is gone, as a browser that lost a stored blob returns it.
    void (async () => {
      const root = await navigator.storage.getDirectory(), handle = await root.getFileHandle('lost', { create: true });
      const writer = await handle.createWritable(); await writer.write('lost'); await writer.close();
      const lost = await handle.getFile();
      await root.removeEntry('lost');
      const result = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'result')!;
      Object.defineProperty(IDBRequest.prototype, 'result', { ...result, get() {
        const value = result.get!.call(this);
        return value instanceof Blob ? lost : value;
      } });
      (window as unknown as { lostReady: boolean }).lostReady = await lost.arrayBuffer().then(() => false, (error) => error.name === 'NotFoundError');
    })();
  });
  const repo = await github(page, { 'note.txt': 'Existing note' });
  await connect(page);
  await expect.poll(() => page.evaluate(() => (window as unknown as { lostReady: boolean }).lostReady)).toBe(true);
  await action(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('2026.annual_summary');
  await action(page, 'create text file').click();
  await expect(page.getByRole('heading', { name: '2026.annual_summary.ntw', exact: true })).toBeVisible();
  await expect.poll(() => repo.content('2026.annual_summary.ntw')).toBe('');
  await action(page, 'open').click();
  await expect(editor(page, '2026.annual_summary.ntw')).toBeFocused();
  await expect(page.getByText('is missing')).toHaveCount(0);
});

test('a lagging branch read after creating a folder does not remove it from the graph', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('notework:github-poll-seconds', '3600'));
  const repo = await github(page, { 'note.txt': 'Existing note' });
  await connect(page);
  repo.lagReadsAfterPush(3);
  await action(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('lagging');
  await action(page, 'create page folder').click();
  await expect(page.getByRole('heading', { name: 'lagging/', exact: true })).toBeVisible();
  await expect(page.getByText('missing resource removed from the graph.')).toHaveCount(0);
  await expect(action(page, '.main.ntw')).toBeVisible();
  await action(page, '..').click();
  await expect(action(page, 'lagging/')).toBeVisible();
  await expect(action(page, 'note.txt')).toBeVisible();
  expect(repo.messages).toEqual(['create: lagging']);
});

test('normal folder actions and drawing editing publish to GitHub', async ({ page }) => {
  const repo = await github(page, { 'ink.svg': serializeDrawing([]) });
  await connect(page);
  await action(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('Sketches');
  await action(page, 'create folder').click();
  await expect(page.getByRole('heading', { name: 'Sketches/', exact: true })).toBeVisible();
  await action(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('idea.txt');
  await action(page, 'create text file').click();
  await action(page, 'configure file').click();
  await action(page, 'rename').click();
  const rename = page.getByRole('dialog', { name: 'rename file' });
  await rename.getByRole('textbox').fill('renamed.txt');
  await rename.getByRole('button', { name: 'rename and update links' }).click();
  await expect(page.getByRole('heading', { name: 'renamed.txt', exact: true })).toBeVisible();
  await expect.poll(() => repo.content('Sketches/idea.txt')).toBeUndefined();
  await expect.poll(() => repo.content('Sketches/renamed.txt')).toBe('');
  await action(page, 'configure file').click();
  await action(page, 'delete this file').click();
  await page.getByRole('dialog', { name: 'delete renamed.txt?' }).getByRole('button', { name: 'delete file' }).click();
  await expect(page.getByRole('heading', { name: 'Sketches/', exact: true })).toBeVisible();
  await expect.poll(() => repo.content('Sketches/renamed.txt')).toBeUndefined();
  await action(page, '..').click();
  await openNote(page, 'ink.svg');
  const canvas = page.getByRole('img', { name: 'drawing canvas for ink.svg' });
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 25, box.y + 30); await page.mouse.down();
  await page.mouse.move(box.x + 90, box.y + 75, { steps: 6 }); await page.mouse.up();
  await exit(page, 'drawing toolbar').click();
  await expect(action(page, 'open')).toBeVisible();
  await expect.poll(() => repo.content('ink.svg')).toContain('<path ');
  await expect.poll(() => repo.messages.at(-1)).toBe('edit: ink.svg');
});

test('deleting a layer of a GitHub drawing deletes its published file after the drawing', async ({ page }) => {
  const layer = await (async () => {
    await page.goto('/');
    return Buffer.from(await page.evaluate(async () => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 20;
      canvas.getContext('2d')!.fillRect(0, 0, 20, 20);
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!), 'image/png'));
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    }));
  })();
  const repo = await github(page, {
    'art/art.visual': '\\image_editor_config[width=400, height=200]\n\\image_editor_raster[photo.png, 0, 0, name=photo]\n\\image_editor_raster[art.one.png, 0, 0, name=one]\n\\image_editor_raster[art.two.png, 0, 0, name=two]\n',
    'art/art.one.png': layer, 'art/art.two.png': layer, 'art/photo.png': layer
  });
  await connect(page);
  await action(page, 'art/').click(); await openNote(page, 'art.visual');
  await expect(page.getByRole('img', { name: 'drawing canvas for art.visual' }).locator('canvas.visual-canvas')).toBeVisible();
  const remove = async (name: string) => {
    await page.getByRole('button', { name: 'layer', exact: true }).click();
    await layerOutline(page).getByRole('button', { name }).click();
    await layerTool(page, '- layer').click();
    await page.keyboard.press('Escape');
  };
  await remove('two'); await remove('photo');
  await exit(page, 'drawing toolbar').click();
  await expect.poll(() => repo.messages).toEqual(['edit: art.visual', 'delete: art.two.png']);
  expect(repo.content('art/art.visual')).not.toContain('art.two.png');
  expect(repo.bytes('art/art.two.png')).toBeUndefined();
  expect(repo.bytes('art/art.one.png')).toEqual(layer);
  // An image added by hand, not named after the drawing, is kept.
  expect(repo.bytes('art/photo.png')).toEqual(layer);
});

test('a note and the new files it references publish in one commit', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Start' });
  await connect(page);
  await openNote(page);
  const draft = '[[sibling.txt]]\n\\svgpage[ink.svg]';
  await editor(page, 'note.txt').fill(draft);
  await exit(page).click();
  await expect(action(page, 'open')).toBeVisible();
  await expect.poll(() => repo.messages).toEqual(['edit: note.txt']);
  await expect.poll(() => repo.content('note.txt')).toBe(draft);
  await expect.poll(() => repo.content('sibling.txt')).toBe('');
  await expect.poll(() => repo.content('ink.svg')).toBe(serializeDrawing([]));
  await expect(action(page, 'sibling.txt')).toBeVisible();
  await expect(action(page, 'ink.svg')).toBeVisible();
});

test('relocating a GitHub note to Home preserves the file before deleting the remote original', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Keep this content' });
  await connect(page);
  await action(page, 'note.txt').click();
  const fileTool = (label: string) => page.getByRole('toolbar', { name: 'files tools' }).getByRole('button', { name: new RegExp(`^(\\S+ )?${label}$`) });
  await fileTool('move').click();
  await fileTool('relocate…').click();
  await action(page, 'home').click();
  await fileTool('move here').click();
  const confirm = page.getByRole('dialog', { name: 'relocate file to native storage?' });
  await confirm.getByRole('button', { name: 'yes', exact: true }).click();
  await expect(action(page, 'open')).toBeVisible();
  await expect.poll(() => repo.content('note.txt')).toBeUndefined();
  await expect.poll(() => repo.messages).toEqual(['move: note.txt']);
  await action(page, 'open').click();
  await expect(editor(page, 'note.txt')).toHaveText('Keep this content');
});


test('queued Exit sync resumes after reload without reopening the draft', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Original' });
  await connect(page); await openNote(page);
  await editor(page, 'note.txt').fill('Resume this snapshot');
  repo.refuse(true);
  await exit(page).click();
  await expect(action(page, 'open')).toBeVisible();
  await expect(page.getByRole('button', { name: 'retry GitHub sync', exact: true })).toBeVisible();
  repo.refuse(false);
  await page.reload();
  await expect.poll(() => repo.content('note.txt')).toBe('Resume this snapshot');
  await expect(page.locator('.sync-progress')).toHaveCount(0);
  expect(repo.messages).toEqual(['edit: note.txt']);
});

test('a newer autosave survives publication of the earlier Exit snapshot', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Original' });
  await connect(page); await openNote(page);
  await editor(page, 'note.txt').fill('First snapshot');
  const held = repo.holdPublish();
  await exit(page).click();
  try {
    await held.started;
    await expect(action(page, 'open')).toBeVisible();
    await action(page, 'open').click();
    await editor(page, 'note.txt').fill('Newer autosave');
    await editor(page, 'note.txt').press('Control+s');
    await expect(page.getByText('draft saved in this browser · exit to sync to GitHub', { exact: true })).toBeVisible();
  } finally { held.resume(); }
  await expect.poll(() => repo.content('note.txt')).toBe('First snapshot');
  await expect(syncProgress(page)).toHaveCount(0);
  await expect(editor(page, 'note.txt')).toHaveText('Newer autosave');
  await exit(page).click();
  await expect.poll(() => repo.content('note.txt')).toBe('Newer autosave');
  expect(repo.messages).toEqual(['edit: note.txt', 'edit: note.txt']);
  await expect(page.getByRole('button', { name: 'review GitHub conflict', exact: true })).toHaveCount(0);
});

test('an editor reopened during publication can save after acknowledgement without a false conflict', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Original' });
  await connect(page); await openNote(page);
  await editor(page, 'note.txt').fill('First snapshot');
  const held = repo.holdPublish();
  await exit(page).click();
  try {
    await held.started;
    await action(page, 'open').click();
    await expect(editor(page, 'note.txt')).toHaveText('First snapshot');
  } finally { held.resume(); }
  await expect(syncProgress(page)).toHaveCount(0);
  await editor(page, 'note.txt').fill('First snapshot plus further edits');
  await exit(page).click();
  await expect.poll(() => repo.content('note.txt')).toBe('First snapshot plus further edits');
  await expect(page.getByRole('button', { name: 'review GitHub conflict', exact: true })).toHaveCount(0);
  expect(repo.messages).toEqual(['edit: note.txt', 'edit: note.txt']);
});

test('a delayed branch read cannot roll back a successfully published snapshot', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('notework:github-poll-seconds', '3600'));
  const repo = await github(page, { 'note.txt': 'Original' });
  await connect(page); await openNote(page);
  await editor(page, 'note.txt').fill('Published snapshot');
  const publish = repo.holdPublish();
  await exit(page).click();
  await publish.started;
  await action(page, 'home').click();
  const read = repo.holdRead();
  try {
    await action(page, 'notebook/').click();
    await read.started;
    publish.resume();
    await expect.poll(() => repo.content('note.txt')).toBe('Published snapshot');
    await expect(syncProgress(page)).toHaveCount(0);
  } finally { publish.resume(); read.resume(); }
  await action(page, 'note.txt').click();
  await expect(page.getByRole('document', { name: 'preview of note.txt', exact: true })).toHaveText('Published snapshot');
  await page.reload();
  await action(page, 'notebook/').click(); await action(page, 'note.txt').click();
  await expect(page.getByRole('document', { name: 'preview of note.txt', exact: true })).toHaveText('Published snapshot');
});


test('choosing upstream during conflict review preserves a newer draft’s original base', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Original' });
  await connect(page); await openNote(page);
  await editor(page, 'note.txt').fill('First local snapshot');
  repo.upstream({ 'note.txt': 'Chosen upstream' });
  await exit(page).click();
  const review = page.getByRole('button', { name: 'review GitHub conflict', exact: true });
  await expect(review).toBeVisible();
  await action(page, 'open').click();
  await editor(page, 'note.txt').fill('Newer local draft');
  await editor(page, 'note.txt').press('Control+s');
  await expect(page.getByText('draft saved in this browser · exit to sync to GitHub', { exact: true })).toBeVisible();
  // Sync stays silent while editing; its review is offered from nav mode.
  await expect(review).toHaveCount(0);
  await page.reload();
  await action(page, 'notebook/').click();
  await review.click();
  const dialog = page.getByRole('dialog', { name: 'GitHub conflict' });
  await dialog.getByRole('button', { name: 'keep GitHub version', exact: true }).click();
  await expect(page.locator('.sync-progress')).toHaveCount(0);
  await openNote(page);
  await expect(editor(page, 'note.txt')).toHaveText('Newer local draft');
  await exit(page).click();
  await expect(review).toBeVisible();
  expect(repo.content('note.txt')).toBe('Chosen upstream');
  await review.click();
  await expect(dialog.getByRole('textbox', { name: 'your version' })).toHaveValue('Newer local draft');
  await dialog.getByRole('button', { name: 'keep your version', exact: true }).click();
  await expect.poll(() => repo.content('note.txt')).toBe('Newer local draft');
});


test('a conflict on one file does not hold back syncing other files', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Original', 'ink.svg': serializeDrawing([]) });
  await connect(page); await openNote(page);
  await editor(page, 'note.txt').fill('Local edit');
  repo.upstream({ 'note.txt': 'Upstream edit' });
  await exit(page).click();
  await expect(page.getByRole('button', { name: 'review GitHub conflict', exact: true })).toBeVisible();
  await action(page, 'home').click();
  await action(page, 'notebook/').click();
  await openNote(page, 'ink.svg');
  const canvas = page.getByRole('img', { name: 'drawing canvas for ink.svg' });
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 25, box.y + 30); await page.mouse.down();
  await page.mouse.move(box.x + 90, box.y + 75, { steps: 4 }); await page.mouse.up();
  await exit(page, 'drawing toolbar').click();
  await expect(action(page, 'open')).toBeVisible();
  await expect.poll(() => repo.content('ink.svg')).toContain('<path ');
  expect(repo.content('note.txt')).toBe('Upstream edit');
  await expect(page.getByRole('button', { name: 'review GitHub conflict', exact: true })).toBeVisible();
});

test('search orders GitHub files by actual edit dates instead of blob identities', async ({ page }) => {
  await github(page, { 'a-old.txt': 'Old', 'z-new.txt': 'New' });
  await page.route(/\/commits\?/, async route => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get('per_page')).toBe('1');
    expect(query.get('sha')).toMatch(/^commit-/);
    await route.fulfill({ json: [{ commit: { committer: { date: query.get('path') === 'z-new.txt' ? '2026-11-14T12:00:00Z' : '2026-01-01T00:00:00Z' } } }] });
  });
  await connect(page);
  await action(page, 'search').click();
  await page.getByRole('dialog', { name: 'search', exact: true }).getByRole('button', { name: 'search file in all files', exact: true }).click();
  await page.getByRole('searchbox').fill('.txt');
  await expect(page.locator('.search-status')).toHaveText('2 results found');
  await expect(page.locator('.search-result-row .resource-hint')).toHaveText(['notebook/z-new.txt', 'notebook/a-old.txt']);
});

test('GitHub polling defaults to four seconds, persists the interval, and pulls without replacing an open draft', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Original' });
  await connect(page); await action(page, 'home').click(); await action(page, 'app settings').click(); await action(page, 'saving and sync').click();
  const interval = page.getByLabel('GitHub check interval (seconds)', { exact: true });
  await expect(interval).toHaveValue('4'); await interval.fill('1');
  await page.reload(); await action(page, 'app settings').click(); await action(page, 'saving and sync').click(); await expect(interval).toHaveValue('1');
  await action(page, 'close app settings').click(); await action(page, 'notebook/').click();
  repo.upstream({ 'new.txt': 'Pulled automatically' });
  await expect(action(page, 'new.txt')).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => repo.refChecks.some(check => check.status === 304 && !!check.conditional)).toBe(true);
  await openNote(page); await editor(page, 'note.txt').fill('Local draft');
  const before = repo.refChecks.length;
  repo.upstream({ 'note.txt': 'Remote edit' });
  await expect.poll(() => repo.refChecks.length).toBeGreaterThan(before);
  await expect(editor(page, 'note.txt')).toHaveText('Local draft');
  const beforeDelete = repo.refChecks.length;
  repo.upstream({ 'note.txt': null });
  await expect.poll(() => repo.refChecks.length).toBeGreaterThan(beforeDelete + 1);
  await expect(editor(page, 'note.txt')).toHaveText('Local draft');
  await editor(page, 'note.txt').press('ControlOrMeta+s');
  await expect(page.getByText('draft saved in this browser · exit to sync to GitHub', { exact: true })).toBeVisible();
  expect(repo.messages).toEqual([]);
});

test('GitHub rate limits pause automatic polling for the required retry period', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Original' });
  await page.clock.install();
  await connect(page);
  let requests = 0;
  await page.route(/\/git\/ref\/heads\/main$/, async route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, X-GitHub-Api-Version, If-None-Match', 'Access-Control-Expose-Headers': 'Retry-After', 'Retry-After': '120' };
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 200, headers }); return; }
    requests++;
    await route.fulfill({ status: 429, headers, json: { message: 'rate limit' } });
  });
  await page.clock.runFor(4100);
  await expect.poll(() => requests).toBe(1);
  await page.clock.runFor(20_000);
  expect(requests).toBe(1);
  expect(repo.messages).toEqual([]);
});

test('removing a GitHub root forgets credentials, caches and failed sync jobs across retries and reloads', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Original' });
  await connect(page); await openNote(page);
  await editor(page, 'note.txt').fill('Unpublished draft');
  repo.refuse(true);
  await exit(page).click();
  await expect(page.locator('.sync-progress')).toContainText('GitHub refused');
  await action(page, 'home').click(); await action(page, 'app settings').click(); await action(page, 'link resource').click();
  await page.getByRole('button', { name: 'remove notebook from root', exact: true }).click();
  await expect(page.getByRole('button', { name: 'remove notebook from root', exact: true })).toHaveCount(0);
  await expect(page.locator('.sync-progress')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'add notebook to root', exact: true })).toHaveCount(0);
  const stored = async () => page.evaluate(async () => {
    const open = (name: string) => new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    const workspace = await open('notework'), github = await open('notework-github');
    const data = await new Promise<unknown>(resolve => {
      const request = workspace.transaction('workspace').objectStore('workspace').get('current'); request.onsuccess = () => resolve(request.result);
    });
    const keys = await new Promise<IDBValidKey[]>(resolve => {
      const request = github.transaction('data').objectStore('data').getAllKeys(); request.onsuccess = () => resolve(request.result);
    });
    workspace.close(); github.close(); return { data, keys };
  });
  await expect.poll(stored).toEqual({ data: { sources: [], rootIds: [], links: {}, hidden: { root: [] }, formats: {} }, keys: [] });
  const requests = repo.requests.length;
  repo.refuse(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.reload();
  await expect(action(page, 'app settings')).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  expect(repo.requests).toHaveLength(requests);
  expect(repo.content('note.txt')).toBe('Original');
  expect((await stored()).keys).toEqual([]);
});

test('root removal aborts an in-flight sync read and does not recreate its queue', async ({ page }) => {
  const repo = await github(page, { 'note.txt': 'Original' });
  await connect(page); await openNote(page);
  await editor(page, 'note.txt').fill('Draft to forget');
  repo.refuse(true); await exit(page).click();
  await expect(page.locator('.sync-progress')).toContainText('GitHub refused');
  let arrived!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { arrived = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/git/ref/heads/main', async route => { arrived(); await gate; await route.fallback(); });
  repo.refuse(false);
  await page.getByRole('button', { name: 'retry GitHub sync', exact: true }).click();
  await started;
  try {
    await action(page, 'home').click(); await action(page, 'app settings').click(); await action(page, 'link resource').click();
    await page.getByRole('button', { name: 'remove notebook from root', exact: true }).click();
    await expect(page.getByRole('button', { name: 'remove notebook from root', exact: true })).toHaveCount(0);
    await expect(page.locator('.sync-progress')).toHaveCount(0);
  } finally { release(); }
  await page.reload();
  await expect(action(page, 'app settings')).toBeEnabled();
  expect(repo.content('note.txt')).toBe('Original');
  expect(repo.messages).toEqual([]);
  expect(await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>(resolve => {
      const request = indexedDB.open('notework-github', 1); request.onsuccess = () => resolve(request.result);
    });
    return new Promise<IDBValidKey[]>(resolve => {
      const request = db.transaction('data').objectStore('data').getAllKeys(); request.onsuccess = () => { db.close(); resolve(request.result); };
    });
  })).toEqual([]);
});

test('GitHub login redirects back through the relay, links chosen repositories with Keyflow buttons, and is remembered', async ({ page }) => {
  await github(page, { 'note.txt': 'Original' });
  const relay = 'https://notework-github-login.totallylegitperson-example.workers.dev';
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });
  let challenge = '';
  await page.route(/^https:\/\/github\.com\/login\/oauth\/authorize\?/, (route) => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get('client_id')).toBe('Iv23liQC2jMk0ctskelI');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    challenge = url.searchParams.get('code_challenge')!;
    // GitHub sends the person back to the app's callback URL with a one-time code.
    return route.fulfill({ status: 302, headers: { Location: `http://127.0.0.1:5173/?code=one-time&state=${url.searchParams.get('state')}` } });
  });
  let exchange = new URLSearchParams();
  const refreshes: URLSearchParams[] = [];
  await page.route(`${relay}/login/oauth/access_token`, (route) => {
    const form = new URLSearchParams(route.request().postData() ?? '');
    // The first token is about to expire, so Notework renews it before listing repositories.
    if (form.get('grant_type') === 'refresh_token') {
      refreshes.push(form);
      return route.fulfill(json({ access_token: 'test-token', expires_in: 28800, refresh_token: 'refresh-2', token_type: 'bearer' }));
    }
    exchange = form;
    return route.fulfill(json({ access_token: 'first-token', expires_in: 30, refresh_token: 'refresh-1', token_type: 'bearer' }));
  });
  await page.route('https://api.github.com/user', (route) => route.fulfill(json({ login: 'octo' })));
  await page.route(/^https:\/\/api\.github\.com\/user\/installations\?/, (route) => route.fulfill(json({ installations: [{ id: 7 }] })));
  await page.route(/^https:\/\/api\.github\.com\/user\/installations\/7\/repositories/, (route) => route.fulfill(json({ total_count: 2, repositories: [
    { name: 'notebook', owner: { login: 'example' }, default_branch: 'main', private: true, archived: false, permissions: { push: true } },
    { name: 'archive', owner: { login: 'example' }, default_branch: 'main', private: false, archived: true, permissions: { push: true } }
  ] })));

  await page.goto('/');
  await action(page, 'app settings').click(); await action(page, 'link resource').click();
  await action(page, 'GitHub').click();
  await expect(page.getByLabel('personal access token', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'log in with GitHub', exact: true }).click();

  // Back in Notework, on the GitHub screen, with the code gone from the address bar.
  await expect(page.getByText('logged in as octo')).toBeVisible();
  expect(page.url()).toBe('http://127.0.0.1:5173/');
  expect(exchange.get('code')).toBe('one-time');
  expect(createHash('sha256').update(exchange.get('code_verifier')!).digest('base64url')).toBe(challenge);
  await expect(page.getByRole('button', { name: 'example/notebook · private', exact: true })).toBeVisible();
  expect(refreshes.map((form) => form.get('refresh_token'))).toEqual(['refresh-1']);

  await expect(page.getByRole('button', { name: 'example/archive · read-only', exact: true })).toBeDisabled();
  const notebook = page.getByRole('button', { name: 'example/notebook · private', exact: true });
  await notebook.click();
  await expect(notebook).toHaveAttribute('aria-pressed', 'true');
  await expect(notebook.locator('.pending_route')).toHaveCount(1);
  await page.getByRole('button', { name: 'link repository', exact: true }).click();
  await expect(action(page, 'notebook/')).toBeEnabled();

  await page.reload();
  await action(page, 'app settings').click(); await action(page, 'link resource').click();
  await action(page, 'GitHub').click();
  await expect(page.getByText('logged in as octo')).toBeVisible();
  await expect(page.getByRole('button', { name: 'example/notebook · private · linked', exact: true })).toBeDisabled();
});

test('a GitHub login return that this tab did not start is refused', async ({ page }) => {
  await page.goto('/?code=stolen&state=forged');
  await expect(page.getByText('this GitHub login did not start here or has expired. log in again.')).toBeVisible();
  expect(page.url()).toBe('http://127.0.0.1:5173/');
});

test('returning from the GitHub app install page opens the GitHub screen', async ({ page }) => {
  await page.goto('/?installation_id=7&setup_action=update');
  await expect(page.getByRole('heading', { name: 'GitHub', exact: true })).toBeVisible();
  expect(page.url()).toBe('http://127.0.0.1:5173/');
});

test('a GitHub login GitHub no longer accepts offers to log in again instead of an empty list', async ({ page }) => {
  const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });
  await page.route(/^https:\/\/api\.github\.com\/user\/installations/, (route) => route.fulfill(json({ message: 'Bad credentials' }, 401)));
  await page.goto('/');
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('notework-github', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('data');
    request.onsuccess = () => {
      const tx = request.result.transaction('data', 'readwrite');
      tx.objectStore('data').put({ token: 'revoked', login: 'octo' }, 'account');
      tx.oncomplete = () => { request.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await action(page, 'app settings').click(); await action(page, 'link resource').click();
  await action(page, 'GitHub').click();
  await expect(page.getByText('the GitHub login expired or was revoked. log in with GitHub again.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'log in with GitHub', exact: true })).toBeVisible();
  await expect(page.getByText('logged in as octo')).toHaveCount(0);
});

test('text and svg files created one after another in a subfolder survive lagging branch reads', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('notework:github-poll-seconds', '3600'));
  const repo = await github(page, { 'art/a.txt': 'x' });
  await connect(page);
  await action(page, 'art/').click();
  for (const [name, label] of [['one.txt', 'create text file'], ['two.svg', 'create svg file'], ['three.txt', 'create text file']]) {
    repo.lagReadsAfterPush(3);
    await action(page, '+ file/folder').click();
    await page.getByLabel('name', { exact: true }).fill(name);
    await action(page, label).click();
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    await expect(page.getByText('missing resource removed from the graph.')).toHaveCount(0);
    await action(page, '..').click();
    await expect(action(page, name)).toBeVisible();
  }
  expect(repo.messages.slice(-3)).toEqual(['create: one.txt', 'create: two.svg', 'create: three.txt']);
});
