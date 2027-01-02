import { test, expect, type Page } from '@playwright/test';
import { formatDiaryTime, parseDiaryTime } from '../src/lib/diary/time';
import { diaryTags, filterEntries, parseRecords, type DiaryEntry } from '../src/lib/diary/entries';

const button = (page: Page, name: string) => page.locator(`[data-action=${JSON.stringify(name)}] button`);
const child = (page: Page, name: string) => page.getByRole('button', { name: `child: ${name}`, exact: true });

test('diary times keep the precision they are written with, and spans may give only an end time', () => {
  const at = (...parts: number[]) => new Date(parts[0], (parts[1] ?? 1) - 1, parts[2] ?? 1, parts[3] ?? 0, parts[4] ?? 0, parts[5] ?? 0).getTime();
  expect(parseDiaryTime('2026')).toEqual({ start: at(2026), end: at(2027), precision: 'year', span: false });
  expect(parseDiaryTime('2026-12')).toEqual({ start: at(2026, 12), end: at(2027, 1), precision: 'month', span: false });
  expect(parseDiaryTime('2026-12-19')).toMatchObject({ start: at(2026, 12, 19), end: at(2026, 12, 20), precision: 'day' });
  expect(parseDiaryTime('2026-12-19 14')).toMatchObject({ start: at(2026, 12, 19, 14), end: at(2026, 12, 19, 15), precision: 'hour' });
  expect(parseDiaryTime('2026-12-19T14:05')).toMatchObject({ start: at(2026, 12, 19, 14, 5), precision: 'minute' });
  expect(parseDiaryTime('2026-12-19 14:05:30')).toMatchObject({ end: at(2026, 12, 19, 14, 5, 31), precision: 'second' });
  expect(parseDiaryTime('2026-12-19 14:05..15:30')).toEqual({ start: at(2026, 12, 19, 14, 5), end: at(2026, 12, 19, 15, 31), until: at(2026, 12, 19, 15, 30), precision: 'minute', span: true });
  expect(parseDiaryTime('2026-12-19..2026-12-21')).toMatchObject({ end: at(2026, 12, 22), precision: 'day', span: true });
  for (const invalid of ['', 'yesterday', '2026-13', '2026-02-30', '2026-12-19 24:00', '2026-12-19 15:00..14:00', '14:05', '2026..14:05'])
    expect(parseDiaryTime(invalid), invalid).toBeUndefined();
  expect(formatDiaryTime(new Date(2026, 0, 2, 3, 4, 5), 'minute')).toBe('2026-01-02 03:04');
  expect(formatDiaryTime(new Date(2026, 0, 2, 3, 4, 5), 'month')).toBe('2026-01');
});

test('documents join the timeline by \\extension diary lines, and logs are JSONL records', () => {
  const tags = diaryTags('trip notes\n\\extension diary[2026-07]\n  \\extension diary [2026-07-04 18:00..21:00] fireworks\n\\extension other[2026]\n\\extension diary[soon]');
  expect(tags.map(({ stamp, note, line, time }) => ({ stamp, note, line, precision: time.precision }))).toEqual([
    { stamp: '2026-07', note: '', line: 2, precision: 'month' },
    { stamp: '2026-07-04 18:00..21:00', note: 'fireworks', line: 3, precision: 'minute' }
  ]);
  expect(parseRecords('{"time":"2026-12-19 14:05","text":"tea","logged":"2026-12-19T14:05:00-05:00"}\nnot json\n{"time":"x"}\n{"time":"2026","text":"plan","logged":"2026-01-01T00:00:00Z","by":"claude code"}\n'))
    .toEqual([{ time: '2026-12-19 14:05', text: 'tea', logged: '2026-12-19T14:05:00-05:00' }, { time: '2026', text: 'plan', logged: '2026-01-01T00:00:00Z', by: 'claude code' }]);
  const entry = (stamp: string, text: string, source: DiaryEntry['source'] = 'autolog') => ({ key: stamp, source, stamp, text, time: parseDiaryTime(stamp)! });
  const entries = [entry('2026-12', 'december plans', 'longform'), entry('2026-12-19 09:00', 'coffee'), entry('2026-12-20 10:00', 'walk', 'botlog')];
  expect(filterEntries(entries, { from: '2026-12-19', to: '2026-12-19' }).map(({ text }) => text)).toEqual(['december plans', 'coffee']);
  expect(filterEntries(entries, { text: 'WALK' }).map(({ text }) => text)).toEqual(['walk']);
  expect(filterEntries(entries, { sources: ['longform'] }).map(({ text }) => text)).toEqual(['december plans']);
  expect(() => filterEntries(entries, { from: 'last week' })).toThrow('not a diary time');
});

async function readDocument(page: Page, path: string[]) {
  return page.evaluate(async (path) => {
    const root = await navigator.storage.getDirectory();
    const documents = await (await root.getDirectoryHandle('notework')).getDirectoryHandle('documents');
    for await (const bucket of documents.values()) {
      if (bucket.kind !== 'directory') continue;
      let folder = bucket as FileSystemDirectoryHandle;
      try {
        for (const name of path.slice(0, -1)) folder = await folder.getDirectoryHandle(name);
        return await (await (await folder.getFileHandle(path.at(-1)!)).getFile()).text();
      } catch { /* Another bucket. */ }
    }
    return '';
  }, path);
}

async function addDiary(page: Page) {
  await expect(button(page, 'app settings')).toBeEnabled();
  await button(page, 'app settings').click();
  await button(page, 'extensions').click();
  await expect(page.getByText('diary · official', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'add diary', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'add diary' })).toBeVisible();
  await expect(page.getByText('extension/diary/longformlog (created on save)')).toBeVisible();
  await expect(page.getByLabel('autolog folder name')).toHaveValue('autolog');
  await expect(page.getByLabel('botlog folder name')).toHaveValue('botlog');
}

test('the diary is added from extensions, logs from its chat box, and shows tagged documents on one timeline', async ({ page }) => {
  await page.goto('/');
  await expect(button(page, 'app settings')).toBeEnabled();
  // Until the diary is added there is no diary tool, and its code is not loaded.
  await expect(button(page, 'diary')).toHaveCount(0);
  // Tools above the line are one horizontal stream.
  const tools = page.getByRole('toolbar', { name: 'files tools' });
  const tops = await tools.locator(':scope > .action').evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().top)));
  expect(tops.length).toBeGreaterThanOrEqual(3);
  expect(new Set(tops.slice(0, 2)).size).toBe(1);

  await addDiary(page);
  // The autolog's name can be changed; Enter in the form adds the diary.
  await page.getByLabel('autolog folder name').fill('quicklog');
  await page.getByLabel('autolog folder name').press('Enter');
  await expect(page.getByText('added the diary. open it with diary at home.')).toBeVisible();
  await expect(page.getByText('diary · official · added', { exact: true })).toBeVisible();
  await button(page, 'close app settings').click();
  await expect(child(page, 'extension/')).toBeVisible();
  const toolsTop = await tools.locator('[data-action="diary"]').evaluate((item) => item.getBoundingClientRect().top);
  expect(Math.abs(toolsTop - (await tools.locator('[data-action="search"]').evaluate((item) => item.getBoundingClientRect().top)))).toBeLessThan(60);

  // A document tagged in the search folder.
  await child(page, 'extension/').click();
  await child(page, 'diary/').click();
  await child(page, 'longformlog/').click();
  await button(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('trip');
  await button(page, 'create text file').click();
  await button(page, 'open').click();
  await page.getByRole('textbox', { name: 'edit trip.ntw', exact: true }).fill('a weekend by the sea\n\\extension diary[2026-07-04 18:00..21:00] fireworks on the pier');
  await page.getByRole('group', { name: 'editor toolbar' }).getByRole('button', { name: 'exit', exact: true }).click();
  await button(page, 'home').click();

  await button(page, 'diary').click();
  const pane = page.getByRole('region', { name: 'diary' });
  await expect(pane.getByRole('navigation', { name: 'diary toolbar' })).toBeVisible();
  const timeline = pane.getByRole('region', { name: 'timeline' });
  await expect(timeline.locator('[data-source="longform"]')).toContainText('fireworks on the pier');
  // Times show in the format from app settings; a span ends at the time it was written with, and no seconds are made up.
  await expect(timeline.locator('[data-source="longform"] .diary-time')).toHaveText('18:00–21:00');

  const input = pane.getByPlaceholder('what are you doing?');
  await expect(input).toBeFocused();
  await input.fill('writing the diary extension');
  await input.press('Enter');
  await expect(timeline.locator('[data-source="autolog"]')).toContainText('writing the diary extension');
  await expect(timeline.locator('[data-source="autolog"]')).toContainText('you');
  await expect(input).toHaveValue('');

  // A log written as it happened shows the second it was written.
  await expect(timeline.locator('[data-source="autolog"] .diary-time')).toHaveText(/^\d{2}:\d{2}:\d{2}$/);

  // A log for an earlier time, written as precisely as known.
  // Tools work by mouse while a box is edited, and set time opens its own box.
  await button(page, 'set time').click();
  const when = pane.getByRole('textbox', { name: 'when (empty is now)' });
  await expect(when).toBeFocused();
  await when.fill('2026-07');
  await when.press('Enter');
  await expect(input).toBeFocused();
  await input.fill('summer of travel');
  await input.press('Enter');
  await expect(timeline.getByRole('region', { name: '26/07', exact: true })).toContainText('summer of travel');

  const month = formatDiaryTime(new Date(), 'month');
  const saved = await readDocument(page, ['extension', 'diary', 'quicklog', `${month}.jsonl`]);
  expect(parseRecords(saved).map(({ time, text }) => ({ time, text }))).toEqual([
    { time: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/), text: 'writing the diary extension' },
    { time: '2026-07', text: 'summer of travel' }
  ]);

  // What is typed can be logged with its button too, in one tap.
  await expect(input).toBeFocused();
  await input.fill('by button');
  await button(page, 'log').click();
  await expect(timeline.locator('.diary-entry')).toHaveCount(4);
  await expect(input).toBeFocused();

  // Asking without a model searches the timeline.
  await button(page, 'ask the diary').click();
  const search = pane.getByRole('textbox', { name: 'search your diary' });
  await expect(search).toBeFocused();
  await search.fill('pier');
  await search.press('Enter');
  await expect(timeline.locator('.diary-entry')).toHaveCount(1);
  await pane.getByRole('button', { name: 'show everything' }).click();
  await expect(timeline.locator('.diary-entry')).toHaveCount(4);

  // Tagged documents open from the timeline.
  await button(page, 'open trip').click();
  await expect(page.getByRole('heading', { name: /trip\.ntw/ })).toBeVisible();
  await expect(pane).toBeHidden();
});

test('removing the diary keeps its logs, and the assistant logs activities to autolog while it is added', async ({ page }) => {
  await page.route('http://127.0.0.1:11434/api/chat', async (route) => {
    const request = route.request().postDataJSON() as { messages: { role: string; content: string }[] };
    const system = request.messages.find(({ role }) => role === 'system')?.content ?? '';
    const activity = request.messages.at(-1)?.content.includes('blockchain project');
    const content = system.includes('secondary diary process') ? activity ? '{"log":true,"summary":"work on blockchain project with jeff"}' : '{"log":false}' : 'understood.';
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ message: { role: 'assistant', content } }) });
  });
  await page.goto('/');
  await addDiary(page);
  await page.getByRole('button', { name: 'add diary', exact: true }).click();
  await expect(page.getByText('diary · official · added', { exact: true })).toBeVisible();
  await button(page, 'back to app settings').click();
  await button(page, 'model connections').click();
  for (const [label, value] of [['connection name', 'local brain'], ['model', 'test-model']]) {
    const entry = page.getByRole('button', { name: label, exact: true });
    await entry.focus(); await page.keyboard.press('Enter');
    await page.getByRole('textbox', { name: label, exact: true }).fill(value); await page.keyboard.press('Enter');
  }
  await button(page, 'add model connection').click();
  await button(page, 'close app settings').click();
  await button(page, 'open assistant').click();
  await expect(page.getByText('diary: logs to autolog')).toBeVisible();
  await page.getByRole('textbox', { name: 'message' }).fill('i am currently working on a blockchain project with a partner named jeff');
  await page.getByRole('textbox', { name: 'message' }).press('Shift+Enter');
  const month = formatDiaryTime(new Date(), 'month');
  await expect.poll(async () => parseRecords(await readDocument(page, ['extension', 'diary', 'autolog', `${month}.jsonl`])))
    .toEqual([expect.objectContaining({ text: 'work on blockchain project with jeff', by: 'assistant' })]);
  await button(page, 'return to nav').click();
  await button(page, 'diary').click();
  await expect(page.locator('[data-source="autolog"]')).toContainText('you · via assistant');
  // Escape leaves the box, then the diary; it opens ready to type again.
  const entry = page.getByPlaceholder('what are you doing?');
  await expect(entry).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(entry).toBeHidden();
  await page.keyboard.press('Escape');
  await button(page, 'diary').click();
  await expect(entry).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(entry).toBeHidden();
  await page.keyboard.press('Escape');

  await button(page, 'app settings').click();
  await button(page, 'extensions').click();
  await page.getByRole('button', { name: 'remove diary', exact: true }).click();
  await expect(page.getByText('its logs and folders are kept')).toBeVisible();
  await button(page, 'close app settings').click();
  await expect(button(page, 'diary')).toHaveCount(0);
  expect(parseRecords(await readDocument(page, ['extension', 'diary', 'autolog', `${month}.jsonl`]))).toHaveLength(1);
});
