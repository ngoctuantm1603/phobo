import { describe, expect, it, vi } from 'vitest';
import { FakeAiAdapter, GrokAiAdapter, type CaptionInput } from './index.js';
const input: CaptionInput = {
  brandName: 'Demo',
  examples: ['private example'],
  brief: 'private brief',
  tone: 'than_thien',
  length: 'ngan',
  count: 3,
};
const valid = () =>
  Response.json({ choices: [{ message: { content: JSON.stringify({ drafts: ['Một', 'Hai', 'Ba'] }) } }] });
describe('AI adapter', () => {
  it('builds Grok request and logs metadata only', async () => {
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => valid());
    const logger = { info: vi.fn() };
    const adapter = new GrokAiAdapter({ apiKey: 'secret-test', fetch, logger });
    expect(await adapter.generateCaptions(input)).toEqual({
      model: 'grok-4.7',
      drafts: ['Một', 'Hai', 'Ba'],
    });
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toMatch(/\/chat\/completions$/);
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer secret-test');
    const request = JSON.parse(String(init?.body));
    expect(request.model).toBe('grok-4.7');
    expect(request.messages[1].content).toContain('private example');
    expect(JSON.stringify(logger.info.mock.calls)).not.toMatch(
      /secret-test|private brief|private example|Một/,
    );
  });
  it('omits examples when disabled', async () => {
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => valid());
    await new GrokAiAdapter({ apiKey: 'test', fetch }).generateCaptions({ ...input, examples: [] });
    const user = JSON.parse(JSON.parse(String(fetch.mock.calls[0]![1]?.body)).messages[1].content);
    expect(user).not.toHaveProperty('examples');
  });
  it.each([
    {},
    { choices: [{ message: { content: 'invalid' } }] },
    { choices: [{ message: { content: '{"drafts":["only one"]}' } }] },
  ])('rejects bad output', async (body) => {
    await expect(
      new GrokAiAdapter({ apiKey: 'test', fetch: async () => Response.json(body) }).generateCaptions(input),
    ).rejects.toMatchObject({ code: 'AI_BAD_OUTPUT' });
  });
  it('maps HTTP errors', async () => {
    await expect(
      new GrokAiAdapter({
        apiKey: 'test',
        fetch: async () => new Response('secret', { status: 401 }),
      }).generateCaptions(input),
    ).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
  });
  it('maps timeout', async () => {
    const fetch: typeof globalThis.fetch = async (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    await expect(
      new GrokAiAdapter({ apiKey: 'test', fetch, timeoutMs: 5 }).generateCaptions(input),
    ).rejects.toMatchObject({ code: 'AI_TIMEOUT' });
  });
  it('fake returns requested number', async () => {
    expect((await new FakeAiAdapter().generateCaptions(input)).drafts).toHaveLength(3);
  });
});
