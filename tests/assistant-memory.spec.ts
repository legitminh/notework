import { test, expect } from '@playwright/test';
import { writeLearnedEntry } from '../src/lib/assistant-memory';
import { NavigationHistory } from '../src/lib/navigation-history';
import type { StateNode, Workspace } from '../src/lib/workspace';

test('learning keeps a file\u2019s own line endings', async () => {
  for (const eol of ['\n', '\r\n', '\r']) {
    let saved = new Blob([`first${eol}second${eol}`]);
    const handle = {
      name: 'learned', kind: 'file',
      getFile: async () => new File([saved], 'learned', { lastModified: 1 }),
      createWritable: async () => {
        const parts: BlobPart[] = [];
        return { write: async (chunk: BlobPart) => { parts.push(chunk); }, close: async () => { saved = new Blob(parts); }, abort: async () => {} };
      }
    };
    const workspace = { handle: async () => handle, format: () => undefined, github: () => undefined } as unknown as Workspace;
    const node = { id: '["source"]', sourceId: 'source', path: [], name: 'learned', kind: 'file', storage: 'native', uri: 'native:' } as unknown as StateNode;
    await writeLearnedEntry(workspace, node, 'a fact\nin two lines', new Date(0));
    expect(await saved.text()).toBe(['first', 'second', '', 'learned 1970-01-01T00:00:00.000Z', 'a fact', 'in two lines', ''].join(eol));
  }
});

test('forgetting an entry leaves no step that goes nowhere', () => {
  const history = new NavigationHistory('home');
  for (const id of ['file', 'home']) history.visit(id);
  history.forget((id) => id === 'file');
  expect(history.target(-1)).toBeUndefined();
  for (const id of ['a', 'gone', 'a', 'b']) history.visit(id);
  history.move(-1); history.move(-1);
  history.forget((id) => id === 'gone');
  expect([history.target(-1), history.target(0), history.target(1), history.target(2)]).toEqual(['home', 'a', 'b', undefined]);
});
