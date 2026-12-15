import { test, expect, type Page } from '@playwright/test';

const action = (page: Page, name: string) => page.locator(`[data-action=${JSON.stringify(name)}] button, [data-action=${JSON.stringify('child: ' + name)}] button, button[data-action=${JSON.stringify(name)}]`);
const textTools = (page: Page) => page.getByRole('group', { name: 'editor toolbar' });
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('notework:autosave-seconds', '3600'));
});

async function note(page: Page, name: string, text: string) {
  await page.goto('/');
  await action(page, 'create new file/folder').click();
  await page.getByLabel('name', { exact: true }).fill(name);
  await action(page, 'create text file').click();
  await action(page, 'open').click();
  const editor = page.getByRole('textbox', { name: `edit ${name}.ntw` });
  await editor.fill(text);
  return editor;
}
const lines = (page: Page) => page.locator('.cm-content .cm-line').allInnerTexts();

test('functions show as their body with each parameter replaced by the next tokens', async ({ page }) => {
  const editor = await note(page, 'functions', [
    'start',
    '\\func[minh is cool][hi, -minh is cool is]',
    'minh read3,',
    '\\func[sq x][x*x]',
    'sq 4 and -sq and (sq',
    '5)',
    '\\func[twice x][x x]\\func[q y][twice y!]',
    'q 你好',
    '[inside \\func[g][G] g] g',
    '\\\\func[k][stays] \\\\alpha \\alpha',
    'end'
  ].join('\n'));
  await editor.press('ControlOrMeta+End');
  // Definitions alone on their line hide the line; the example from the documentation reads as written there.
  expect(await lines(page)).toEqual([
    'start',
    'hi, minh read3 , read3',
    '4 * 4 and sq and ( 5 * 5 )',
    '你好 你好 !',
    '[inside  G ] g',
    '\\func[k][stays] \\alpha α',
    'end'
  ].map((line) => line || '​').map((line) => line === '​' ? expect.any(String) : line));

  // The cursor on a call shows its source.
  await page.locator('.cm-function-call').first().click();
  await expect(page.locator('.cm-content')).toContainText('minh read3,');

  // The read-only preview shows the same.
  await editor.press('ControlOrMeta+s');
  await textTools(page).getByRole('button', { name: 'exit', exact: true }).click();
  const preview = page.getByRole('document', { name: 'preview of functions.ntw' });
  await expect(preview).toContainText('hi, minh read3 , read3');
  await expect(preview).toContainText('4 * 4 and sq and ( 5 * 5 )');
  await expect(preview).not.toContainText('\\func[sq');
});

test('a function that calls itself forever still displays', async ({ page }) => {
  const editor = await note(page, 'forever', '\\func[f x][f x]\nf a\nafter');
  await editor.press('ControlOrMeta+End');
  await expect(page.locator('.cm-content')).toContainText('after');
  await expect(page.locator('.cm-function-call')).toHaveCount(1);
});
