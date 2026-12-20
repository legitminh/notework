import { test, expect } from '@playwright/test';

const button = (page: import('@playwright/test').Page, name: string) => page.locator(`[data-action=${JSON.stringify(name)}] button`);
async function fillLineBox(page: import('@playwright/test').Page, label: string, value: string) {
  const entry = page.getByRole('button', { name: label, exact: true });
  await entry.focus();
  await page.keyboard.press('Enter');
  const editor = page.getByRole('textbox', { name: label, exact: true });
  await expect(editor).toBeFocused();
  await editor.fill(value);
  await page.keyboard.press('Enter');
  await expect(entry).toBeFocused();
}

test('assistant pane uses scoped retrieval and saves loadable conversations', async ({ page }) => {
  const requests: { messages: { role: string; content: string }[] }[] = [];
  let respond!: () => void;
  const response = new Promise<void>((resolve) => { respond = resolve; });
  await page.route('http://127.0.0.1:11434/api/chat', async (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) {
      await response;
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ message: { role: 'assistant', content: '<notework-retrieve>how to return home</notework-retrieve>' } }) });
    } else await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ message: { role: 'assistant', content: 'the guide says to use home to return to the root [1].' } }) });
  });
  await page.goto('/');
  await expect(button(page, 'add file/folder')).toBeEnabled();
  await button(page, 'add file/folder').click();
  await page.getByLabel('name', { exact: true }).fill('guide');
  await button(page, 'create text file').click();
  await button(page, 'open').click();
  await page.getByRole('textbox', { name: 'edit guide.ntw', exact: true }).fill('\\tag[help]\nreturn home from anywhere with the home action.');
  await page.getByRole('group', { name: 'editor toolbar' }).getByRole('button', { name: 'exit', exact: true }).click();
  await button(page, 'home').click();
  await expect(button(page, 'app settings')).toBeEnabled();
  await button(page, 'app settings').click();
  await button(page, 'model connections').click();
  await fillLineBox(page, 'connection name', 'local brain');
  await fillLineBox(page, 'model', 'test-model');
  await button(page, 'add model connection').click();
  await expect(page.getByRole('heading', { name: /local brain/ })).toBeVisible();
  await expect(page.getByText('app.assistant/connections', { exact: false })).toBeVisible();
  await button(page, 'close app settings').click();

  await button(page, 'open assistant').click();
  await expect(page.getByRole('navigation', { name: 'assistant toolbar' })).toBeVisible();
  await expect(button(page, 'return to nav')).toBeVisible();
  await expect(button(page, 'scope: home')).toBeVisible();
  // The diary is an extension now; the assistant only says where it logs.
  await expect(page.getByText('diary: not added')).toBeVisible();
  await expect(button(page, 'learn: on')).toBeVisible();
  const message = page.getByRole('textbox', { name: 'message' });
  await expect(message).toBeFocused();
  await expect(button(page, 'send message')).toHaveCount(0);
  await expect(button(page, 'send')).toContainText('↑');
  const layout = await page.locator('.assistant-screen').evaluate((screen) => {
    const history = screen.querySelector('.assistant-messages') as HTMLElement;
    const composer = screen.querySelector('.assistant-composer') as HTMLElement;
    return {
      screenOverflow: getComputedStyle(screen).overflow,
      historyOverflow: getComputedStyle(history).overflowY,
      composerBottom: Math.round(composer.getBoundingClientRect().bottom),
      screenBottom: Math.round(screen.getBoundingClientRect().bottom)
    };
  });
  expect(layout).toEqual({ screenOverflow: 'hidden', historyOverflow: 'auto', composerBottom: layout.screenBottom - 10, screenBottom: layout.screenBottom });
  await message.fill('how do I return home?');
  await message.press('Shift+Enter');
  await expect(page.getByRole('status', { name: 'assistant is typing' })).toBeVisible();
  await expect(button(page, 'halt')).toContainText('■');
  await expect(button(page, 'return to nav')).toBeEnabled();
  await expect(page.getByRole('button', { name: 'message', exact: true })).toBeEnabled();
  await button(page, 'return to nav').click();
  await expect(button(page, 'open assistant')).toBeVisible();
  await button(page, 'open assistant').click();
  await expect(page.getByRole('status', { name: 'assistant is typing' })).toBeVisible();
  respond();
  await expect(page.getByRole('link', { name: 'guide', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'answer details' })).toContainText('searched the workspace');
  await expect(button(page, 'low detail')).toBeVisible();
  await button(page, 'low detail').click();
  await expect(page.getByRole('region', { name: 'answer details' })).toHaveCount(0);
  await button(page, 'high detail').click();
  await expect(page.getByRole('region', { name: 'answer details' })).toBeVisible();
  expect(requests[0].messages[0].content).toContain('do not search Notework');
  expect(requests[1].messages[0]).toMatchObject({ role: 'system', content: expect.stringContaining('retrieved Notework knowledge') });
  expect(requests[1].messages[0].content).toContain('your name is "assistant"');
  expect(requests[1].messages[0].content).toContain('you are not the person');
  expect(requests[1].messages[0].content).toContain('guide');
  await expect(page.getByText('saved in app.assistant/chats/', { exact: false })).toBeVisible();

  const files = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const docs = await (await root.getDirectoryHandle('notework')).getDirectoryHandle('documents');
    const found: Record<string, string> = {};
    for await (const bucket of docs.values()) {
      if (bucket.kind !== 'directory') continue;
      for await (const entry of bucket.values()) {
        if (entry.kind !== 'directory' || entry.name !== 'app.assistant') continue;
        found.config = await (await (await entry.getFileHandle('connections.ntw')).getFile()).text();
        const chats = await entry.getDirectoryHandle('chats');
        for await (const chat of chats.values()) if (chat.kind === 'file') found.chat = await (await chat.getFile()).text();
      }
    }
    return found;
  });
  expect(files.config).toContain('provider="ollama"');
  expect(files.chat).toContain('\\message[user]\nhow do I return home?');
  expect(files.chat).toContain('\\details[message=1]');
  expect(files.chat).toContain('"label":"guide.ntw"');
  await button(page, 'return to nav').click();
  await expect(button(page, 'open assistant')).toBeVisible();
});

test('assistant answers current-time questions without retrieving workspace sources', async ({ page }) => {
  const requests: { messages: { role: string; content: string }[] }[] = [];
  await page.route('http://127.0.0.1:11434/api/chat', async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ message: { role: 'assistant', content: 'it is 10:30 AM.' } }) });
  });
  await page.goto('/');
  await button(page, 'app settings').click();
  await button(page, 'model connections').click();
  await fillLineBox(page, 'connection name', 'local brain');
  await fillLineBox(page, 'model', 'test-model');
  await button(page, 'add model connection').click();
  await button(page, 'close app settings').click();
  await button(page, 'open assistant').click();
  const message = page.getByRole('textbox', { name: 'message' });
  await message.fill('what time is it rn');
  await message.press('Shift+Enter');
  await expect(page.locator('article.assistant-answer').last()).toContainText('10:30 AM');
  expect(requests).toHaveLength(1);
  expect(requests[0].messages[0].content).not.toContain('retrieved Notework knowledge:');
  await expect(page.locator('.assistant-sources')).toHaveCount(0);
});

test('assistant work can be halted from the composer', async ({ page }) => {
  await page.route('http://127.0.0.1:11434/api/chat', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ message: { role: 'assistant', content: 'too late' } }) }).catch(() => {});
  });
  await page.goto('/');
  await button(page, 'app settings').click(); await button(page, 'model connections').click();
  await fillLineBox(page, 'connection name', 'local brain'); await fillLineBox(page, 'model', 'test-model');
  await button(page, 'add model connection').click(); await button(page, 'close app settings').click(); await button(page, 'open assistant').click();
  const message = page.getByRole('textbox', { name: 'message' }); await message.fill('wait'); await message.press('Shift+Enter');
  await expect(button(page, 'halt')).toBeVisible(); await button(page, 'halt').click();
  await expect(button(page, 'send')).toBeVisible();
  await expect(page.locator('article.assistant-answer')).toHaveCount(0);
});

test('assistant directs an unconfigured user to model connections', async ({ page }) => {
  await page.goto('/');
  await expect(button(page, 'open assistant')).toBeEnabled();
  await button(page, 'open assistant').click();
  await expect(page.getByText('connect an Ollama, Anthropic, or OpenAI-compatible model')).toBeVisible();
  await button(page, 'open model connections').click();
  await expect(page.locator('#settings-heading')).toHaveText('model connections');
});
