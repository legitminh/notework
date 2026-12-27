import { expect, test, type Page } from '@playwright/test';
import { allLineStyles, lineStyles } from '../src/lib/text-styles';

const action = (page: Page, name: string) => page.locator(`[data-action=${JSON.stringify(name)}] button, [data-action=${JSON.stringify('child: ' + name)}] button, button[data-action=${JSON.stringify(name)}]`);

test('styles are read with nesting, colors and plain text kept apart', () => {
  const read = (line: string) => allLineStyles(line).map(({ style, textFrom, textTo, color }) => [style, line.slice(textFrom, textTo), color]);
  expect(read(String.raw`a \bold[b \italic[c]] d`)).toEqual([['bold', String.raw`b \italic[c]`, undefined], ['italic', 'c', undefined]]);
  expect(read(String.raw`\highlight[one, two] \highlight[x, #9be7ff] \color[a, b, #c00]`)).toEqual([
    ['highlight', 'one, two', undefined], ['highlight', 'x', '#9be7ff'], ['color', 'a, b', '#c00']]);
  expect(read(String.raw`\bold[see [[a note]] now]`)).toEqual([['bold', 'see [[a note]] now', undefined]]);
  // Unfinished, escaped, unknown and colorless commands stay text.
  expect(lineStyles(String.raw`\bold[open \\bold[x] \bolder[x] \color[x]`)).toEqual([]);
});

test('styles show in the editor, open for editing at the cursor, and keep their source', async ({ page }) => {
  await page.goto('/');
  await action(page, '+ file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('styles');
  await action(page, 'create text file').click();
  await action(page, 'open').click();
  const editor = page.getByRole('textbox', { name: 'edit styles.ntw', exact: true });
  const source = String.raw`\bold[strong \italic[both]] \underline[line] \highlight[mark] \color[warm, red]`;
  await editor.fill(`${source}\nend`);
  await editor.press('ControlOrMeta+End');
  await expect(editor.locator('.cm-line').first()).toHaveText('strong both line mark warm');
  const style = (name: string) => editor.locator(`.cm-style-${name}`).first();
  await expect(style('bold')).toHaveCSS('font-weight', '700');
  await expect(style('italic')).toHaveCSS('font-style', 'italic');
  await expect(style('underline')).toHaveCSS('text-decoration-line', 'underline');
  await expect(style('color')).toHaveCSS('color', 'rgb(255, 0, 0)');
  expect(await style('highlight').evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  // Only the style at the cursor shows its command.
  await editor.press('ControlOrMeta+Home');
  await expect(editor.locator('.cm-line').first()).toHaveText(String.raw`\bold[strong both] line mark warm`);
  await editor.press('ControlOrMeta+End');
  await editor.press('Enter'); await page.keyboard.type('\\und');
  await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('underlined text');
});
