import { test, expect, type Page } from '@playwright/test';
import { serializeDrawing } from '../src/lib/drawing';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

// The agent gateway's MCP server runs in the native app's Rust shell and hands each
// tool call to the page. This fixture stands in for the shell with an in-memory
// filesystem in isolated test storage, records gateway configuration, and collects
// the page's replies so tests can call tools like an agent would.
const button = (scope: Page | ReturnType<Page['locator']>, name: string) =>
  scope.locator(`[data-action=${JSON.stringify(name)}] button`);
const buttonStarting = (scope: Page | ReturnType<Page['locator']>, prefix: string) =>
  scope.locator(`[data-action^=${JSON.stringify(prefix)}] button`);

test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  (page as Page & { errors?: string[] }).errors = errors;
  await page.addInitScript(() => {
    // Bytes that are not UTF-8 are kept raw so binary media round-trip.
    type Item = { kind: 'file' | 'directory'; content?: string; raw?: number[] };
    const load = (): Record<string, Item> => JSON.parse(localStorage.getItem('native-fs') ?? 'null') ?? {};
    const save = (fs: Record<string, Item>) => localStorage.setItem('native-fs', JSON.stringify(fs));
    const name = (path: string) => path.split('/').at(-1)!;
    const parent = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';
    const documents = '/app data/documents';
    const fail = (kind: string, message: string) => { throw `${kind}: ${message}`; };
    const need = (path: string) => { if (path !== documents && !path.startsWith(documents + '/')) fail('NotAllowedError', 'not granted'); };
    const children = (fs: Record<string, Item>, path: string) => Object.keys(fs).filter((item) => parent(item) === path && item !== path)
      .sort().map((item) => ({ name: name(item), path: item, kind: fs[item].kind, text: true }));
    const state = window as unknown as { gatewayConfig?: unknown; agentReplies: Record<number, unknown>; agentReady: number; nativeReads: number };
    state.agentReplies = {}; state.agentReady = 0; state.nativeReads = 0;
    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
      async invoke(command: string, args: Record<string, unknown> | Uint8Array, options?: { headers?: Record<string, string> }) {
        const fs = load();
        const path = args instanceof Uint8Array ? decodeURIComponent(options!.headers!['notework-path']) : args?.path as string;
        switch (command) {
          case 'agent_gateway_configure': {
            const config = (args as { config: { enabled: boolean; port: number } }).config;
            state.gatewayConfig = config;
            return { running: config.enabled, port: config.port, error: null };
          }
          case 'agent_gateway_ready': state.agentReady++; return null;
          case 'agent_gateway_reply': { const { id, response } = args as { id: number; response: unknown }; state.agentReplies[id] = response; return null; }
          case 'app_focus': return null;
          case 'fs_documents': fs[documents] = { kind: 'directory' }; save(fs); return documents;
          case 'fs_granted': return path.startsWith(documents);
          case 'fs_grant': return null;
          case 'fs_list': need(path); return children(fs, path);
          case 'fs_stat': need(path); if (!fs[path]) fail('NotFoundError', 'missing'); return { kind: fs[path].kind, size: fs[path].raw?.length ?? (fs[path].content ?? '').length, modified: 1 };
          case 'fs_read': state.nativeReads++; need(path); if (!fs[path]) fail('NotFoundError', 'missing'); return (fs[path].raw ? new Uint8Array(fs[path].raw) : new TextEncoder().encode(fs[path].content)).buffer;
          case 'fs_write': {
            need(path);
            const bytes = args as Uint8Array;
            try { fs[path] = { kind: 'file', content: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }; }
            catch { fs[path] = { kind: 'file', raw: Array.from(bytes) }; }
            save(fs); return null;
          }
          case 'fs_create': need(path); fs[path] = { kind: 'file', content: '' }; save(fs); return null;
          case 'fs_mkdir': need(path); fs[path] = { kind: 'directory' }; save(fs); return null;
          case 'fs_remove': need(path); for (const item of Object.keys(fs)) if (item === path || item.startsWith(path + '/')) delete fs[item]; save(fs); return null;
          case 'update_status': return { installed: null };
          case 'extension_list': return [];
        }
        fail('NotSupportedError', command);
      }
    };
  });
});

test.afterEach(async ({ page }) => {
  expect((page as Page & { errors?: string[] }).errors).toEqual([]);
});

let nextId = 1;
/** Call a tool as the native gateway does, and wait for the page's answer. */
async function agent(page: Page, profile: string, tool: string, args: Record<string, unknown> = {}) {
  const id = nextId++;
  await page.evaluate((detail) => document.dispatchEvent(new CustomEvent('notework-agent-request', { detail })), { id, profile, tool, arguments: args });
  await expect.poll(() => page.evaluate((id) => !!(window as unknown as { agentReplies: Record<number, unknown> }).agentReplies[id], id), { timeout: 15_000 }).toBe(true);
  const reply = await page.evaluate((id) => (window as unknown as { agentReplies: Record<number, { text: string; isError: boolean; content?: unknown[] }> }).agentReplies[id], id);
  return { ...reply, json: reply.isError || tool === 'instructions' ? undefined : JSON.parse(reply.text) };
}

async function openAgents(page: Page) {
  await page.goto('/');
  await expect(button(page, 'app settings')).toBeEnabled();
  await button(page, 'app settings').click();
  await button(page, 'agent access').click();
}

async function createProfile(page: Page, name: string) {
  await page.getByLabel('new profile name').fill(name);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name })).toBeVisible();
  return page.evaluate(() => JSON.parse(localStorage.getItem('notework:agents')!).profiles.at(-1).id as string);
}

async function choose(page: Page, menu: string, value: string) {
  await page.locator(`[data-choice=${JSON.stringify(menu)}] .subkeyframe-trigger`).click();
  await page.locator(`[data-choice-option=${JSON.stringify(value)}]`).click();
  await expect(page.locator(`[data-choice=${JSON.stringify(menu)}]`)).toHaveAttribute('data-value', value);
}

test('agents work only within their profile’s actions and resources, asking when set to ask', async ({ page }) => {
  await openAgents(page);
  await expect(button(page, 'agent gateway: off')).toBeVisible();
  await button(page, 'agent gateway: off').click();
  await expect(page.getByRole('status').filter({ hasText: 'listening at http://127.0.0.1:47821/mcp' })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { gatewayConfig: unknown }).gatewayConfig)).toMatchObject({ enabled: true, port: 47821, profiles: [] });

  const profile = await createProfile(page, 'claude code');
  // The token is shown once, with the command to connect; only its hash is saved or sent.
  const command = page.getByLabel('connection command');
  await expect(command).toContainText('claude mcp add --transport http notework http://127.0.0.1:47821/mcp --header "Authorization: Bearer nw_');
  const token = (await command.innerText()).match(/Bearer (nw_[\w-]+)/)![1];
  const stored = await page.evaluate(() => localStorage.getItem('notework:agents')!);
  expect(stored).not.toContain(token);
  const config = await page.evaluate(() => (window as unknown as { gatewayConfig: { profiles: { id: string; tokenHash: string }[] } }).gatewayConfig);
  expect(config.profiles).toEqual([{ id: profile, tokenHash: expect.stringMatching(/^[0-9a-f]{64}$/), paused: false }]);

  // A new profile can do nothing.
  expect((await agent(page, profile, 'create', { name: 'plan.md', content: 'hello' })).text).toContain('may not create files and folders');
  expect((await agent(page, profile, 'list')).text).toContain('may not read files and folders');

  await choose(page, 'read files and folders', 'allow');
  await choose(page, 'create files and folders', 'allow');
  await choose(page, 'edit file contents', 'ask');
  expect((await agent(page, profile, 'list')).json).toMatchObject({ items: [] });
  expect((await agent(page, profile, 'create', { name: 'plan.md', content: 'hello' })).text).toContain('no write access to home');
  await button(page, 'create and link at home: off').click();
  await expect(button(page, 'create and link at home: allowed')).toBeVisible();

  const created = await agent(page, profile, 'create', { name: 'plan.md', content: 'hello\nworld' });
  expect(created.isError).toBe(false);
  const uri = created.json.created.uri as string;
  expect(uri).toMatch(/^native:\/\/notework\/documents\/[0-9a-f-]{36}\/plan\.md$/);
  // What it created at home stays usable by it, and shows as shared.
  await expect(buttonStarting(page, 'plan.md: read+write')).toBeVisible();
  expect((await agent(page, profile, 'list')).json.items).toEqual([expect.objectContaining({ name: 'plan.md', kind: 'file', access: 'read+write', uri })]);
  expect((await agent(page, profile, 'read', { uri })).json).toMatchObject({ text: 'hello\nworld', total_characters: 11 });

  // Editing asks first. Declining leaves the file as it was.
  let pending = agent(page, profile, 'edit', { uri, old_text: 'world', new_text: 'agents' });
  const approval = page.getByRole('dialog', { name: 'allow claude code to edit file contents?' });
  await expect(approval).toBeVisible();
  await expect(approval).toContainText('edit plan.md (1 replacement)');
  await approval.getByRole('button', { name: 'deny' }).click();
  expect((await pending).text).toContain('declined');
  expect((await agent(page, profile, 'read', { uri })).json.text).toBe('hello\nworld');
  pending = agent(page, profile, 'edit', { uri, old_text: 'world', new_text: 'agents' });
  await approval.getByRole('button', { name: 'allow' }).click();
  expect((await pending).isError).toBe(false);
  expect((await agent(page, profile, 'read', { uri })).json.text).toBe('hello\nagents');

  // Metadata changes are a compact operation; the agent never has to compose the visible syntax.
  pending = agent(page, profile, 'metadata', { uri, add_tags: ['CS', 'math'], add_aliases: ['agent plan'], summary: 'a test plan' });
  await approval.getByRole('button', { name: 'allow' }).click();
  expect((await pending).json).toMatchObject({ changed: true, metadata: { tags: ['CS', 'math'], aliases: ['agent plan'], summary: 'a test plan' } });
  expect((await agent(page, profile, 'read', { uri })).json).toMatchObject({
    metadata: { tags: ['CS', 'math'], aliases: ['agent plan'], summary: 'a test plan' },
    text: '\\tag[CS, math]\n\\alias[agent plan]\n\\summary[a test plan]\n\nhello\nagents'
  });

  // Edits must name text that occurs once; never-allowed actions are refused.
  expect((await agent(page, profile, 'edit', { uri, old_text: 'missing', new_text: 'x' })).text).toContain('was not found');
  expect((await agent(page, profile, 'delete', { uri })).text).toContain('may not delete');
  expect((await agent(page, profile, 'read', { uri: 'native://notework/documents/elsewhere/secret.md' })).text).toContain('no resource has the URI');

  // Searching finds only what the profile may read.
  await choose(page, 'search', 'allow');
  expect((await agent(page, profile, 'search', { query: 'tag:CS -tag:draft', in: 'contents' })).json.results)
    .toEqual([expect.objectContaining({ name: 'plan.md', metadata: expect.objectContaining({ tags: ['CS', 'math'] }) })]);
  expect((await agent(page, profile, 'retrieve', { query: 'test plan', tags: ['math'] })).json.results)
    .toEqual([expect.objectContaining({ name: 'plan.md', line: 1, metadata: expect.objectContaining({ summary: 'a test plan' }) })]);
  expect((await agent(page, profile, 'search', { query: 'agents', in: 'contents' })).json.results)
    .toEqual([expect.objectContaining({ name: 'plan.md', matches: [{ line: 6, text: 'agents' }] })]);
  expect((await agent(page, profile, 'search', { query: 'plan' })).json.results).toEqual([expect.objectContaining({ name: 'plan.md' })]);

  // A paused profile is refused, and its activity is listed.
  await button(page, 'profile: active').click();
  expect((await agent(page, profile, 'list')).text).toContain('paused');
  await expect(page.locator('.agent-log li').first()).toContainText('list · home · refused');
  await expect(page.locator('.agent-log')).toContainText('edit · ' + uri + ' · declined');
});

test('agents are told the live document syntax, their profile, and the person’s instructions document', async ({ page }) => {
  await openAgents(page);
  await button(page, 'agent gateway: off').click();
  const profile = await createProfile(page, 'codex');
  await choose(page, 'read files and folders', 'allow');
  await choose(page, 'create files and folders', 'allow');
  await choose(page, 'delete', 'ask');
  await button(page, 'create and link at home: off').click();
  const created = await agent(page, profile, 'create', { name: 'rules.md', content: 'always cite sources.\r\nkeep notes short.' });
  expect(created.isError).toBe(false);

  // The handshake asks the page for the instructions; agents cannot call it as a tool.
  let told = await agent(page, profile, 'instructions');
  expect(told.isError).toBe(false);
  expect(told.text).toContain('connected as the agent profile “codex”');
  expect(told.text).toContain('- allowed: read files and folders, create files and folders.');
  expect(told.text).toContain('- asks the person first: delete.');
  expect(told.text).toContain('- creating and linking at home: allowed.');
  expect(told.text).toMatch(/- rules\.md \(native:\/\/\S+\/rules\.md\): read\+write/);
  for (const directive of ['\\tag[CS, math]: add searchable topic tags', '\\index[exclude]', '\\svgpage[file or URL]: insert an SVG page', '\\Gamma Γ', '\\page[file or URL]: embed a read-only file', '\\pretty: format the following lines (applies to the lines after it)', '\\alpha α', '\\visual[file or URL]', '\\minbox[n], \\px[n], \\em[n], \\cm[n], \\inch[n]', '\\inline[\\visual[…]]', 'notework.commands.ntw', '\\func[name param1 param2 …][body]', '-name: a dash right before a function'])
    expect(told.text).toContain(directive);
  expect(told.text).not.toContain('the person\'s instructions');

  // The same text is visible in the profile's settings.
  await page.getByText('show agent instructions').click();
  await expect(page.getByLabel('agent instructions', { exact: true })).toContainText('\\summary[a short description]: summarize this document for retrieval');
  await expect(page.getByLabel('agent instructions', { exact: true })).toContainText('- asks the person first: delete.');

  await button(page, 'use rules.md as instructions').click();
  await expect(page.locator('[data-instructions-document]')).toContainText('rules.md');
  await expect(page.getByLabel('agent instructions', { exact: true })).toContainText('always cite sources.\nkeep notes short.');
  told = await agent(page, profile, 'instructions');
  expect(told.text).toMatch(/the person's instructions \(from rules\.md, native:\/\/\S+\)\nalways cite sources\.\nkeep notes short\.$/);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('notework:agents')!).profiles[0].instructions)).toBeTruthy();

  await button(page, 'stop using instructions document').click();
  await expect(page.getByLabel('agent instructions', { exact: true })).not.toContainText('always cite sources.');
  expect((await agent(page, profile, 'instructions')).text).not.toContain('the person\'s instructions');
});

// A 1×1 PNG and a few bytes that are not text, standing in for a video.
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const video = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0xff, 0xfe, 0x80, 0x81]).toString('base64');

test('agents add, read, and replace media files, which the person views read-only', async ({ page }) => {
  await openAgents(page);
  await button(page, 'agent gateway: off').click();
  const profile = await createProfile(page, 'media agent');
  for (const action of ['read files and folders', 'create files and folders', 'edit file contents']) await choose(page, action, 'allow');
  await button(page, 'create and link at home: off').click();

  // Media need their bytes; text stays text.
  expect((await agent(page, profile, 'create', { name: 'photo.png', content: 'not an image' })).text).toContain('give its bytes as content_base64');
  expect((await agent(page, profile, 'create', { name: 'notes.txt', content_base64: png })).text).toContain('content_base64 is for media files');
  expect((await agent(page, profile, 'create', { name: 'bad.png', content_base64: '***' })).text).toContain('must be standard base64');

  const image = await agent(page, profile, 'create', { name: 'photo.png', content_base64: png });
  expect(image.isError).toBe(false);
  expect(image.json.created).toMatchObject({ name: 'photo.png', media: 'image' });
  const clip = await agent(page, profile, 'create', { name: 'clip.mp4', content_base64: video });
  expect(clip.json.created).toMatchObject({ name: 'clip.mp4', kind: 'file', media: 'video' });
  expect((await agent(page, profile, 'list')).json.items.map((item: { name: string }) => item.name).sort()).toEqual(['clip.mp4', 'photo.png']);

  // Images come back as images the agent can see; other media as details, with bytes on request.
  const seen = await agent(page, profile, 'read', { uri: image.json.created.uri });
  expect(seen.content).toEqual([{ type: 'image', data: png, mimeType: 'image/png' }]);
  expect(seen.json).toMatchObject({ media: 'image', type: 'image/png', bytes: 70 });
  const details = await agent(page, profile, 'read', { uri: clip.json.created.uri });
  expect(details.json).toMatchObject({ media: 'video', type: 'video/mp4', bytes: 12, note: 'pass include_base64: true for its bytes.' });
  expect(details.content).toBeUndefined();
  expect((await agent(page, profile, 'read', { uri: clip.json.created.uri, include_base64: true })).json.content_base64).toBe(video);

  // Media are replaced whole, never edited as text.
  expect((await agent(page, profile, 'edit', { uri: clip.json.created.uri, old_text: 'a', new_text: 'b' })).text).toContain('not a text file');
  expect((await agent(page, profile, 'write', { uri: clip.json.created.uri, content: 'text' })).text).toContain('give its new bytes as content_base64');
  const shorter = Buffer.from([0x00, 0x00, 0x00, 0x18, 0xff]).toString('base64');
  expect((await agent(page, profile, 'write', { uri: clip.json.created.uri, content_base64: shorter })).json).toMatchObject({ bytes: 5 });
  expect((await agent(page, profile, 'read', { uri: clip.json.created.uri, include_base64: true })).json.content_base64).toBe(shorter);

  // The person sees the video as a file and opens it read-only.
  await button(page, 'back to agent profiles').click();
  await button(page, 'close app settings').click();
  await button(page, 'child: clip.mp4').click();
  await expect(page.locator('.file-preview video')).toHaveCount(1);
  await button(page, 'open').first().click();
  const viewer = page.getByRole('group', { name: 'viewer toolbar' });
  await expect(viewer).toContainText('clip.mp4 · read-only');
  await expect(page.getByLabel('video clip.mp4')).toHaveAttribute('controls', '');
  await viewer.getByRole('button', { name: 'exit' }).click();
  await expect(viewer).toHaveCount(0);
});

test('links and embeds an agent writes are recorded, reported when missing, resolved on read, and follow renames', async ({ page }) => {
  await openAgents(page);
  await button(page, 'agent gateway: off').click();
  const profile = await createProfile(page, 'linker');
  for (const action of ['read files and folders', 'create files and folders', 'edit file contents', 'rename']) await choose(page, action, 'allow');
  await button(page, 'create and link at home: off').click();
  const folder = (await agent(page, profile, 'create', { name: 'notes', kind: 'folder' })).json.created.uri as string;
  const chapter = (await agent(page, profile, 'create', { parent: folder, name: 'chapter.md', content: 'chapter text' })).json.created.uri as string;
  const written = await agent(page, profile, 'create', { parent: folder, name: 'book.md', content: 'see [[chapter.md]] and [[nowhere]]\n\\page[chapter.md]\n\\page[https://example.test/x]' });
  expect(written.json).toMatchObject({ unresolved_links: ['nowhere'] });
  const book = written.json.created.uri as string;

  const read = await agent(page, profile, 'read', { uri: book, include_links: true });
  expect(read.json.links).toEqual([
    expect.objectContaining({ text: 'chapter.md', type: 'link', uri: chapter, name: 'chapter.md' }),
    { text: 'nowhere', type: 'link', missing: true },
    expect.objectContaining({ text: 'chapter.md', type: 'page', uri: chapter }),
    { text: 'https://example.test/x', type: 'page', online: 'https://example.test/x' }
  ]);
  expect((await agent(page, profile, 'read', { uri: book })).json.links).toBeUndefined();

  // The recorded links follow a rename into the book's text.
  const renamed = await agent(page, profile, 'rename', { uri: chapter, name: 'intro.md' });
  expect(renamed.isError).toBe(false);
  const text = (await agent(page, profile, 'read', { uri: book })).json.text as string;
  expect(text).toContain('[[intro.md]]');
  expect(text).toContain('\\page[intro.md]');
  expect(text).toContain('[[nowhere]]');
});

test('export_svelte returns a page folder as Keyflow components with its embedded pages and images', async ({ page }) => {
  await openAgents(page);
  await button(page, 'agent gateway: off').click();
  const profile = await createProfile(page, 'publisher');
  for (const action of ['read files and folders', 'create files and folders']) await choose(page, action, 'allow');
  await button(page, 'create and link at home: off').click();
  const course = (await agent(page, profile, 'create', { name: 'cs2112', kind: 'folder' })).json.created.uri as string;
  await agent(page, profile, 'create', { parent: course, name: 'figure.png', content_base64: png });
  await agent(page, profile, 'create', { parent: course, name: 'cs2112.01.intro.ntw', content: '\\pretty\nintroduction\n  objects have {state} & <identity>\n\\pngpage[figure.png]\n'
      + '\\func[fig w][\\width[\\visual[figure.png], \\px[w]]]\nfig 80\nsee \\inline[\\height[\\visual[figure.png], \\em[2]]] here, \\\\func kept\n' });
  await agent(page, profile, 'create', { parent: course, name: '.main.ntw',
    content: '\\pretty\n\\tag[java, oop]\ncs 2112\n  start with [[cs2112.01.intro]] \\alpha\n  \\page[cs2112.01.intro]\n' });

  const exported = await agent(page, profile, 'export_svelte', { uri: course });
  expect(exported.isError).toBe(false);
  const { folder, main, files } = exported.json as { folder: string; main: string; files: { path: string; text?: string; content_base64?: string }[] };
  expect(folder).toBe('Cs2112');
  expect(main).toBe('Cs2112.svelte');
  expect(files.map((file) => file.path).sort()).toEqual(['Cs2112.svelte', 'Cs211201Intro.svelte', 'README.md', 'assets/figure.png']);
  const text = (path: string) => files.find((file) => file.path === path)!.text!;
  const book = text('Cs2112.svelte');
  expect(book).toContain("import { Heading, Indent, LineText, Link } from '@legitminh/keyflow';");
  expect(book).toContain('import Cs211201Intro from "./Cs211201Intro.svelte";');
  expect(book).toContain('export const metadata = {"tags":["java","oop"]');
  expect(book).toContain('<LineText><Heading level={depth + 1}>cs 2112</Heading></LineText>');
  expect(book).toContain('<Indent>');
  expect(book).toContain('<Link href={links["cs2112/cs2112.01.intro"]}>cs2112.01.intro</Link>');
  expect(book).toContain(' α</LineText>');
  expect(book).toContain('<Cs211201Intro depth={depth + 1} {links} />');
  expect(book).not.toContain('\\tag');
  const chapter = text('Cs211201Intro.svelte');
  expect(chapter).toContain('import asset0 from "./assets/figure.png";');
  expect(chapter).toContain('<Image href={asset0} alt={"figure.png"}');
  expect(chapter).toContain('objects have &#123;state&#125; &amp; &lt;identity&gt;');
  // Like a compiled Typst file: functions are applied, and visuals become sized images of the bundled asset.
  expect(chapter).toContain('<LineText><Image class="notework-visual" href={asset0} alt={"figure.png"} width="80px" maxWidth="100%" maxHeight="none" /></LineText>');
  expect(chapter).toContain('see <Image class="notework-visual-inline" href={asset0} alt={"figure.png"} height="2em" maxWidth="100%" maxHeight="none" /> here, \\func kept');
  expect(chapter).not.toContain('\\func[');
  expect(chapter).not.toContain('\\visual');
  expect(chapter.match(/import asset\d/g)).toHaveLength(1);
  expect(files.find((file) => file.path === 'assets/figure.png')!.content_base64).toBe(png);
  // Keep the folder with the test output, to open in a Keyflow site.
  for (const file of files) {
    const path = test.info().outputPath(folder, file.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, file.text ?? Buffer.from(file.content_base64!, 'base64'));
  }
  // Every component is valid Svelte 5.
  const { compile } = await import('svelte/compiler');
  for (const file of files.filter((item) => item.path.endsWith('.svelte'))) {
    expect(() => compile(file.text!, { filename: file.path, generate: 'client' }), file.path).not.toThrow();
  }
  // A plain folder has no main document to export.
  const plain = (await agent(page, profile, 'create', { name: 'plain', kind: 'folder' })).json.created.uri as string;
  expect((await agent(page, profile, 'export_svelte', { uri: plain })).text).toContain('add a .main.ntw document to export it');
});

test('resource access is inherited, can be set differently inside a folder, and follows renames', async ({ page }) => {
  await openAgents(page);
  const profile = await createProfile(page, 'research');
  for (const action of ['read files and folders', 'create files and folders', 'rename']) await choose(page, action, 'allow');
  await button(page, 'create and link at home: off').click();

  const folder = (await agent(page, profile, 'create', { name: 'notes', kind: 'folder' })).json.created.uri as string;
  const a = (await agent(page, profile, 'create', { parent: folder, name: 'a.md', content: 'alpha' })).json.created.uri as string;
  await agent(page, profile, 'create', { parent: folder, name: 'b.md', content: 'beta' });

  const resources = page.getByRole('navigation', { name: 'resource access' });
  await expect(buttonStarting(resources, 'notes/: read+write')).toBeVisible();
  await expect(resources.locator('[data-access="write"]').first()).toHaveClass(/selected/);
  await button(resources, 'open notes/').click();
  await expect(page.locator('.path').filter({ hasText: /notes$/ })).toBeVisible();
  await expect(resources.getByText('read+write · inherited from notes/').first()).toBeVisible();

  // Inside the folder, a.md cycles from inheriting to off.
  await buttonStarting(resources, 'a.md: read+write').click();
  await expect(buttonStarting(resources, 'a.md: off')).toBeVisible();
  await expect(resources.locator('[data-access="off"]')).not.toHaveClass(/selected/);
  expect((await agent(page, profile, 'read', { uri: a })).text).toContain('no read access');
  const listed = (await agent(page, profile, 'list', { uri: folder })).json;
  expect(listed.items.map((item: { name: string }) => item.name)).toEqual(['b.md']);
  expect(listed.note).toBe('1 more item is not shared with this profile.');

  // The folder shows that something inside is set differently.
  await button(resources, '..').click();
  await expect(resources.getByText('read+write · set here · mixed inside')).toBeVisible();
  await expect(resources.locator('.agent-resource.mixed')).toHaveCount(1);

  // Renaming the folder keeps its access and what is set inside it.
  const renamed = await agent(page, profile, 'rename', { uri: folder, name: 'research notes' });
  expect(renamed.isError).toBe(false);
  await expect(buttonStarting(resources, 'research notes/: read+write')).toBeVisible();
  const files = (await agent(page, profile, 'list', { uri: renamed.json.renamed.uri })).json.items;
  expect(files.map((item: { name: string }) => item.name)).toEqual(['b.md']);
});

test('an approved change is refused when the file changed while the person decided', async ({ page }) => {
  await openAgents(page);
  const profile = await createProfile(page, 'writer');
  for (const action of ['read files and folders', 'create files and folders']) await choose(page, action, 'allow');
  await choose(page, 'edit file contents', 'ask');
  await button(page, 'create and link at home: off').click();
  const uri = (await agent(page, profile, 'create', { name: 'plan.md', content: 'one two' })).json.created.uri as string;
  const approval = page.getByRole('dialog', { name: 'allow writer to edit file contents?' });
  let text = 'one two';
  for (const [tool, args] of [['edit', { old_text: 'two', new_text: '2' }], ['metadata', { add_tags: ['x'] }], ['write', { content: 'replaced' }]] as const) {
    const pending = agent(page, profile, tool, { uri, ...args });
    await expect(approval).toBeVisible();
    // Another program saves the file while the approval waits.
    text += ' and more';
    await page.evaluate((text) => {
      const fs = JSON.parse(localStorage.getItem('native-fs')!);
      fs[Object.keys(fs).find((path) => path.endsWith('/plan.md'))!].content = text;
      localStorage.setItem('native-fs', JSON.stringify(fs));
    }, text);
    await approval.getByRole('button', { name: 'allow' }).click();
    const reply = await pending;
    expect.soft(reply.isError, tool).toBe(true);
    expect.soft(reply.text, tool).toContain('changed');
    expect.soft((await agent(page, profile, 'read', { uri })).json.text, tool).toBe(text);
  }
});

test('deleting what is on screen returns to its folder without leaving a missing item', async ({ page }) => {
  await openAgents(page);
  const profile = await createProfile(page, 'cleaner');
  for (const action of ['create files and folders', 'delete']) await choose(page, action, 'allow');
  await button(page, 'create and link at home: off').click();
  const uri = (await agent(page, profile, 'create', { name: 'old.md', content: 'old' })).json.created.uri as string;
  await page.reload();
  await button(page, 'child: old.md').click();
  await expect(page.getByRole('heading', { name: 'old.md', exact: true })).toBeVisible();
  expect((await agent(page, profile, 'delete', { uri })).json).toEqual({ deleted: { uri, name: 'old.md', path: 'old.md' } });
  await expect(page.getByRole('heading', { name: 'old.md', exact: true })).toHaveCount(0);
  await expect(button(page, 'app settings')).toBeVisible();
  await page.goBack();
  await page.waitForTimeout(500);
  await expect(button(page, 'app settings')).toBeVisible();
  await expect(button(page, 'child: old.md')).toHaveCount(0);
});

test('an idle window does not keep rereading unchanged native files', async ({ page }) => {
  await openAgents(page);
  const profile = await createProfile(page, 'writer');
  await choose(page, 'create files and folders', 'allow');
  await button(page, 'create and link at home: off').click();
  for (const name of ['a.md', 'b.md']) await agent(page, profile, 'create', { name, content: 'unchanged' });
  // Drawings are recognized by their contents, so they are remembered separately.
  await agent(page, profile, 'create', { name: 'c.svg', content: serializeDrawing([]) });
  await page.reload();
  await expect(button(page, 'child: c.svg')).toBeVisible();
  const reads = () => page.evaluate(() => (window as unknown as { nativeReads: number }).nativeReads);
  await page.waitForTimeout(1000);
  const before = await reads();
  await page.waitForTimeout(6000);
  expect(await reads()).toBe(before);
});

test('the PWA explains that the gateway runs in the desktop app', async ({ page }) => {
  await page.addInitScript(() => { delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__; });
  await openAgents(page);
  await expect(page.getByText('the agent gateway runs in the Notework desktop app.', { exact: false })).toBeVisible();
  await expect(button(page, 'agent gateway: off')).toBeDisabled();
});

test('agents log to and query the diary only while it is added and their profile allows it', async ({ page }) => {
  await openAgents(page);
  await button(page, 'agent gateway: off').click();
  const profile = await createProfile(page, 'claude code');
  // Without the diary there are no diary tools or rules.
  expect(await page.evaluate(() => (window as unknown as { gatewayConfig: { extraTools: unknown[] } }).gatewayConfig.extraTools)).toEqual([]);
  await expect(page.locator('[data-choice="log to the diary"]')).toHaveCount(0);
  expect((await agent(page, profile, 'diary_log', { text: 'x' })).text).toContain('may not log to the diary');

  await button(page, 'back to app settings').click();
  await button(page, 'extensions').click();
  await page.getByRole('button', { name: 'add diary', exact: true }).click();
  await page.getByRole('button', { name: 'add diary', exact: true }).click();
  await expect(page.getByText('diary · official · added', { exact: true })).toBeVisible();
  const tools = await page.evaluate(() => (window as unknown as { gatewayConfig: { extraTools: { name: string }[] } }).gatewayConfig.extraTools.map(({ name }) => name));
  expect(tools).toEqual(['diary_log', 'diary_query']);

  await button(page, 'back to app settings').click();
  await button(page, 'agent access').click();
  await button(page, 'claude code').click();
  await choose(page, 'log to the diary', 'allow');
  await choose(page, 'query the diary', 'allow');
  expect((await agent(page, profile, 'diary_log', { text: 'deployed the build', time: 'tomorrow' })).text).toContain('is not a diary time');
  const logged = await agent(page, profile, 'diary_log', { text: 'deployed the build', time: '2026-12-19 14:05..14:30' });
  expect(logged.json.logged).toMatchObject({ time: '2026-12-19 14:05..14:30', text: 'deployed the build', by: 'claude code' });
  expect(logged.json.file.path).toMatch(/^extension\/diary\/botlog\/\d{4}-\d{2}\.jsonl$/);

  // A tagged document the profile may not read stays out of its results.
  const fs = await page.evaluate(() => JSON.parse(localStorage.getItem('native-fs')!) as Record<string, unknown>);
  const longform = Object.keys(fs).find((path) => path.endsWith('/extension/diary/longformlog'))!;
  await page.evaluate(({ path }) => {
    const fs = JSON.parse(localStorage.getItem('native-fs')!);
    fs[`${path}/private.ntw`] = { kind: 'file', content: '\\extension diary[2026-12-19] a private day' };
    localStorage.setItem('native-fs', JSON.stringify(fs));
  }, { path: longform });
  const query = await agent(page, profile, 'diary_query', { from: '2026-12-19', to: '2026-12-19' });
  expect(query.json.entries).toEqual([expect.objectContaining({ time: '2026-12-19 14:05..14:30', text: 'deployed the build', source: 'botlog', by: 'claude code' })]);
  expect((await agent(page, profile, 'instructions')).text).toContain('the diary extension is added');

  // Removing the diary takes its tools away; its logs are kept.
  await button(page, 'back to app settings').click();
  await button(page, 'extensions').click();
  await page.getByRole('button', { name: 'remove diary', exact: true }).click();
  expect((await agent(page, profile, 'diary_query', {})).text).toContain('the diary extension is not added');
  expect(await page.evaluate(() => (window as unknown as { gatewayConfig: { extraTools: unknown[] } }).gatewayConfig.extraTools)).toEqual([]);
});
