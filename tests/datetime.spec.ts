import { test, expect, type Page } from '@playwright/test';
import { DATE_TIME_PRESETS, SAMPLE_TIME, formatProblem, formatWallTime, wallTimeIn, zoneOffset, type TimePrecision } from '../src/lib/datetime-format';

// Scrollbars take room, as they do with a mouse, so a second one would be seen.
test.use({ launchOptions: { ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), ignoreDefaultArgs: ['--hide-scrollbars'] } });

const button = (page: Page, name: string) => page.locator(`[data-action=${JSON.stringify(name)}] button`);
const sample = (format: string, known?: TimePrecision) => formatWallTime(format, SAMPLE_TIME, known);

test('formats are text with variables, math and functions', () => {
  expect(sample('[year]-[month]-[day] [hour]:[minute]:[second]')).toBe('1984-8-30 18:5:9');
  expect(sample('[year % 100]/[pad month 2]/[pad day 2]')).toBe('84/08/30');
  expect(sample('[hour % 12] [am_pm]')).toBe('6 PM');
  expect(sample('[weekday], [name month] [day], [short month], [short weekday]')).toBe('Thursday, August 30, Aug, Thu');
  // Variables are rounded down; decimal keeps their fraction.
  expect(sample('[day] [decimal day 2] [decimal hour 1] [decimal (hour % 12) 1]')).toBe('30 30.75 18.0 6.0');
  expect(sample('[minute / 2] [hour * 60 + minute] [(hour + 11) % 12 + 1] [-day]')).toBe('2 1085 6 -30');
  expect(formatWallTime('[decimal day 2]', { ...SAMPLE_TIME, day: 31, hour: 23, minute: 59, second: 59 })).toBe('31.99');
  expect(sample('\\[[day]\\]')).toBe('[30]');
  for (const hour of [0, 12]) expect(formatWallTime('[(hour + 11) % 12 + 1] [am_pm]', { ...SAMPLE_TIME, hour })).toBe(hour ? '12 PM' : '12 AM');
  expect(DATE_TIME_PRESETS.map(({ format }) => `${sample(format.day)} ${sample(format.time)}`)).toEqual([
    '84/08/30 18:05:09', '1984-08-30 18:05:09', '1984-08-30 18:05', '08/30/1984 6:05 PM', '30/08/1984 18:05', '30.08.1984 18:05',
    'August 30, 1984 6:05 PM', 'Thursday, August 30, 1984 6:05 PM', '30 Aug 1984 18:05'
  ]);
});

test('what is not known is left out of a format, with its separator', () => {
  expect(sample('[pad hour 2]:[pad minute 2]:[pad second 2]', 'minute')).toBe('18:05');
  expect(sample('[hour % 12]:[pad minute 2] [am_pm]', 'hour')).toBe('6 PM');
  expect(sample('[weekday], [name month] [day], [year]', 'month')).toBe('August, 1984');
  expect(sample('[day]/[month]/[year]', 'month')).toBe('8/1984');
  expect(sample('[hour]h[minute]m', 'hour')).toBe('18');
});

test('formats that cannot work say why', () => {
  for (const [format, why] of [['[month', 'never closed'], ['month]', 'no ['], ['[moth]', '“moth” is not a variable'], ['[]', 'write a variable'], ['[pad month]', 'not finished'],
    ['[year 2]', 'not expected'], ['[(year]', 'closing parenthesis'], ['[name year]', 'name month'], ['[am_pm + 1]', 'is a word'], ['[day / 0]', 'divide by zero'], ['  ', 'shows nothing']])
    expect(formatProblem(format), format).toContain(why);
  expect(formatProblem('[hour]', 'day')).toContain('time format');
  expect(formatProblem('[hour]', 'time')).toBeUndefined();
});

test('the clock is read in a chosen time zone', () => {
  const at = new Date('2026-12-31T20:30:05Z');
  expect(wallTimeIn(at, 'Asia/Ho_Chi_Minh')).toMatchObject({ year: 2027, month: 1, day: 1, hour: 3, minute: 30, second: 5 });
  expect(wallTimeIn(new Date('2026-12-31T00:00:00Z'), 'UTC').hour).toBe(0);
  expect([zoneOffset(at, 'Asia/Ho_Chi_Minh'), zoneOffset(at, 'America/St_Johns'), zoneOffset(at, 'UTC')]).toEqual(['+07:00', '-03:30', '+00:00']);
});

async function openDateTime(page: Page) {
  await expect(button(page, 'app settings')).toBeEnabled();
  await button(page, 'app settings').click();
  await expect(button(page, 'date/time').locator('svg[data-icon="clock"]')).toBeVisible();
  await button(page, 'date/time').click();
}
const saved = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('notework:date-time') ?? 'null'));

test.describe('settings', () => {
  test.use({ timezoneId: 'America/New_York' });

  test('a time zone is found by search, and auto-detect is the default', async ({ page }) => {
    await page.goto('/');
    await openDateTime(page);
    await expect(button(page, 'time zone')).toContainText('auto-detect (America/New York)');
    await button(page, 'time zone').click();
    await page.keyboard.press('/');
    const search = page.getByRole('textbox', { name: 'search time zones' });
    await expect(search).toBeFocused();
    await search.fill('nowhere at all');
    await expect(page.getByText('nothing matches')).toBeVisible();
    await search.fill('ho chi');
    const zones = page.getByRole('list', { name: 'time zones' }).getByRole('listitem');
    // Browsers name this zone by its current or its older name.
    if (!await zones.count()) await search.fill('saigon');
    await expect(zones).toHaveCount(1);
    await expect(zones).toContainText('UTC+07:00');
    await search.press('Enter');
    await expect.poll(async () => (await saved(page))?.zone).toMatch(/^Asia\/(Ho_Chi_Minh|Saigon)$/);
    await expect(zones).toContainText('✓');
    // Escape goes back one level at a time.
    await page.keyboard.press('Escape');
    await expect(button(page, 'time zone')).toContainText('Asia/');
    await button(page, 'time zone').click();
    await button(page, 'auto-detect (America/New York)').click();
    await expect.poll(async () => 'zone' in await saved(page)).toBe(false);
    await button(page, 'back to date/time').click();
    await button(page, 'back to app settings').click();
    await expect(button(page, 'date/time')).toBeFocused();
  });

  test('presets fill the builder, and the builder takes variables and explains mistakes', async ({ page }, info) => {
    await page.goto('/');
    await openDateTime(page);
    await expect(button(page, 'time display format')).toContainText('84/08/30 18:05:09');
    await button(page, 'time display format').click();
    const shown = page.locator('[data-format-sample]');
    await expect(shown).toHaveText('84/08/30 18:05:09');
    await page.getByRole('button', { name: /^presets: YY\/MM\/DD HH:MM:SS/ }).click();
    await page.getByRole('button', { name: /^August 30, 1984 6:05 PM/ }).click();
    await expect(shown).toHaveText('August 30, 1984 6:05 PM');
    await expect(page.getByRole('button', { name: 'day format', exact: true })).toContainText('[name month] [day], [year]');

    await page.getByRole('button', { name: 'time format', exact: true }).click();
    const time = page.getByRole('textbox', { name: 'time format' });
    await time.fill('[hour]');
    await time.pressSequentially('h');
    // Choosing a variable adds it where the caret is, while editing and after.
    const words = page.getByRole('toolbar', { name: 'variables' });
    await words.getByRole('button', { name: 'minute', exact: true }).click();
    await expect(shown).toHaveText('August 30, 1984 18h5');
    // The caret is where it was left, also after the box closes.
    await time.press('End'); await time.press('ArrowLeft');
    await page.keyboard.press('Escape');
    await words.getByRole('button', { name: 'day', exact: true }).click();
    await expect(page.getByRole('button', { name: 'time format', exact: true })).toContainText('[hour]h[minute[day]]');
    await page.getByRole('button', { name: 'time format', exact: true }).click();
    await time.fill('[hour]h[minute]');
    await page.keyboard.press('Escape');
    await words.getByRole('button', { name: 'am_pm', exact: true }).click();
    await expect(shown).toHaveText('August 30, 1984 18h5PM');
    await expect(page.getByRole('button', { name: /^presets: custom/ })).toBeVisible();
    await expect.poll(async () => (await saved(page)).time).toBe('[hour]h[minute][am_pm]');
    await page.screenshot({ path: info.outputPath('format.png') });

    // A mistake is explained and the last working format stays saved.
    await page.getByRole('button', { name: 'day format', exact: true }).click();
    await page.getByRole('textbox', { name: 'day format' }).fill('[yeer]');
    await expect(page.getByRole('alert')).toContainText('“yeer” is not a variable');
    expect((await saved(page)).day).toBe('[name month] [day], [year]');
  });
});

test.describe('diary', () => {
  test.use({ viewport: { width: 1000, height: 630 }, timezoneId: 'America/New_York' });

  test('has one scroll area, one text size and icon tools, and follows the chosen zone and format', async ({ page }, info) => {
    await page.goto('/');
    await page.evaluate(() => localStorage.setItem('notework:date-time', JSON.stringify({ day: '[year].[month].[day]', time: '[pad hour 2]h[pad minute 2]', zone: 'Asia/Tokyo' })));
    await page.reload();
    await button(page, 'app settings').click(); await button(page, 'extensions').click();
    await page.getByRole('button', { name: 'add diary', exact: true }).click();
    await page.getByRole('button', { name: 'add diary', exact: true }).click();
    await button(page, 'close app settings').click(); await button(page, 'diary').click();
    const input = page.getByPlaceholder('what are you doing?'), entries = page.locator('.diary-entry');
    const tokyo = () => { const wall = wallTimeIn(new Date(), 'Asia/Tokyo'); return { day: `${wall.year}.${wall.month}.${wall.day}`, time: formatWallTime('[pad hour 2]h[pad minute 2]', wall) }; };
    const before = tokyo();
    for (let count = 1; count <= 9; count++) { await input.fill(`log ${count}`); await input.press('Enter'); await expect(entries).toHaveCount(count); }
    expect([before.time, tokyo().time]).toContain(await entries.first().locator('.diary-time').textContent());
    await expect(page.locator('.diary-day h2').last()).toContainText(tokyo().day);

    const look = () => page.evaluate(() => {
      const scrolls = [...document.querySelectorAll('*')].filter((element) => {
        const { overflowX, overflowY } = getComputedStyle(element);
        return (/auto|scroll/.test(overflowY) && element.scrollHeight > element.clientHeight) || (/auto|scroll/.test(overflowX) && element.scrollWidth > element.clientWidth);
      }).map((element) => element.className.split(' ')[0]);
      const sizes = new Set([...document.querySelectorAll('.diary-pane *')].filter((element) => !element.closest('.editor-status') && (element.matches('input, textarea') || [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim())))
        .map((element) => getComputedStyle(element).fontSize));
      return { scrolls, sizes: sizes.size };
    });
    expect(await look()).toEqual({ scrolls: ['diary-timeline'], sizes: 1 });
    await page.screenshot({ path: info.outputPath('diary.png') });
    const log = (await button(page, 'log').boundingBox())!;
    expect(log.x + log.width).toBeLessThanOrEqual(1000);
    await page.setViewportSize({ width: 375, height: 667 });
    expect(await look()).toEqual({ scrolls: ['diary-timeline'], sizes: 1 });
    await page.screenshot({ path: info.outputPath('diary-phone.png') });

    await expect(button(page, 'refresh').locator('svg[data-icon="refresh"]')).toBeVisible();
    await expect(button(page, 'diary setup').locator('svg[data-icon="settings"]')).toBeVisible();
    // The exit is a symbol, drawn whether or not key labels show.
    const exit = button(page, 'return to nav');
    await expect(exit).not.toContainText('return to nav');
    await expect(exit).toHaveAttribute('aria-label', 'return to nav');
    const typing = page.locator('.diary-pane textarea:focus');
    await expect(typing).toBeVisible();
    // Typing hides the text of the other buttons' keypaths, and changes nothing else about them.
    const buttons = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.diary-pane button:not(.text-entry)')].map((element) => {
      const { x, width, height } = element.getBoundingClientRect(), part = (selector: string) => { const node = element.querySelector(selector); return node && getComputedStyle(node).backgroundColor; };
      return { name: element.getAttribute('aria-label'), box: [x, width, height].map(Math.round), opacity: getComputedStyle(element).opacity, color: getComputedStyle(element).color, content: part('.content'), keypath: part('.pending_route, .reserved_route') };
    }));
    const refresh = button(page, 'refresh');
    await page.mouse.move(0, 0);
    await expect(refresh.locator('.pending_route')).toHaveCount(0);
    const whileTyping = await buttons();
    await page.screenshot({ path: info.outputPath('diary-typing.png') });
    await page.keyboard.press('Escape');
    await expect(typing).toHaveCount(0);
    await expect(refresh.locator('.pending_route')).not.toBeEmpty();
    await expect.poll(buttons).toEqual(whileTyping);
    await page.screenshot({ path: info.outputPath('diary-resting.png') });
    await page.locator('.diary-pane').getByRole('button', { name: 'log entry', exact: true }).click();
    await expect(typing).toBeVisible();
    // One click leaves, also while typing.
    await exit.click();
    await button(page, 'app settings').click(); await button(page, 'keyboard').click();
    await button(page, 'key labels: shown').click();
    await button(page, 'close app settings').click(); await button(page, 'diary').click();
    await expect(exit.locator('.keyflow-exit-symbol')).toBeVisible();
    await expect(typing).toBeVisible();
    await exit.click();
    await expect(button(page, 'diary')).toBeVisible();
  });
});
