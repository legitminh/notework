import { test, expect } from '@playwright/test';
import { metadataArguments, metadataMatches, parseMetadataSearch, readDocumentMetadata, writeDocumentMetadata } from '../src/lib/document-metadata';

test('visible metadata parses canonical and concise forms', () => {
  const text = '\\tag[CS, math, CS]\n\\tag local-first\n\\alias[AI, artificial intelligence]\n\\summary[a useful \\] note, with a comma]\n\\index[exclude]\nbody';
  expect(readDocumentMetadata(text)).toEqual({
    tags: ['CS', 'math', 'local-first'], aliases: ['AI', 'artificial intelligence'], summary: 'a useful ] note, with a comma', index: 'exclude'
  });
  expect(metadataArguments(String.raw`one, two\, parts, three\]parts`)).toEqual(['one', 'two, parts', 'three]parts']);
});

test('metadata mutations are canonical, idempotent, and preserve ordinary text', () => {
  const changed = writeDocumentMetadata('\\tag old\r\n\\summary[earlier]\r\nBody\r\n', {
    addTags: ['Math', 'CS'], removeTags: ['old'], addAliases: ['calculus'], summary: 'new summary', index: 'include'
  });
  expect(changed.text).toBe('\\tag[Math, CS]\n\\alias[calculus]\n\\summary[new summary]\n\\index[include]\n\nBody\n');
  expect(writeDocumentMetadata(changed.text, { addTags: ['math'] }).text).toBe(changed.text);
});

test('structured tag search supports inclusion, exclusion, and quoted tags', () => {
  expect(parseMetadataSearch('compiler tag:CS tag:"applied math" -tag:draft')).toEqual({
    text: 'compiler', tags: ['CS', 'applied math'], excludeTags: ['draft']
  });
  expect(metadataMatches({ tags: ['cs', 'Applied Math'], aliases: [] }, ['CS'], ['draft'])).toBe(true);
  expect(metadataMatches({ tags: ['CS', 'draft'], aliases: [] }, ['CS'], ['draft'])).toBe(false);
});
