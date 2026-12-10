import { test, expect } from '@playwright/test';
import { parseAssistantConfig, serializeAssistantConfig, type AssistantConfig } from '../src/lib/assistant-config';

test('assistant connections round trip through visible text', () => {
  const config: AssistantConfig = { default: 'local', name: 'notey', connections: [
    { id: 'local', name: 'local brain', provider: 'ollama', endpoint: 'http://127.0.0.1:11434', model: 'qwen3:8b' },
    { id: 'remote', name: 'research', provider: 'openai-compatible', endpoint: 'https://example.com/v1', model: 'large', credential: 'research-key' },
    { id: 'claude', name: 'Claude', provider: 'anthropic', endpoint: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5', credential: 'claude-key' }
  ] };
  expect(parseAssistantConfig(serializeAssistantConfig(config))).toEqual(config);
});

test('malformed connection blocks stay harmless', () => {
  expect(parseAssistantConfig('\\assistant_connection[\n  id="broken"\n]\nordinary text')).toEqual({ connections: [] });
});
