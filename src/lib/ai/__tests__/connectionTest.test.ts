import { DEFAULT_AI_CONFIG, type AiConfig } from '../config';
import { testAiConnection } from '../connectionTest';

const KEY = 'sk-conn-test-999';
const cfg: AiConfig = { ...DEFAULT_AI_CONFIG, apiKey: KEY };
const sse = (d: string) => `data: ${JSON.stringify({ choices: [{ delta: { content: d } }] })}\n\n`;

function stream(body: string, contentType = 'text/event-stream'): Response {
  const chunks = body ? [new Uint8Array(Buffer.from(body, 'utf8'))] : [];
  let i = 0;
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? contentType : null) },
    body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }), cancel: async () => undefined }) },
  } as unknown as Response;
}
const json = (body: unknown) =>
  ({ ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => JSON.stringify(body) }) as unknown as Response;
const f = (impl: () => Promise<Response>) => jest.fn(impl) as unknown as typeof fetch;

describe('testAiConnection', () => {
  it('reports a working streaming connection with the reply', async () => {
    const r = await testAiConnection(cfg, { streamFetch: f(async () => stream(sse('好') + 'data: [DONE]\n\n')) });
    expect(r.ok).toBe(true);
    expect(r.title).toMatch(/逐字显示/);
    expect(r.reply).toBe('好');
  });

  it('says so when streaming failed but the plain retry worked', async () => {
    const r = await testAiConnection(cfg, {
      streamFetch: f(async () => stream('')),
      fallbackFetch: f(async () => json({ choices: [{ message: { content: '好' }, finish_reason: 'stop' }] })),
    });
    expect(r.ok).toBe(true);
    expect(r.title).toMatch(/整段/);
    expect(r.detail).toMatch(/普通请求/);
  });

  it('explains a web page address and gives a redacted detail', async () => {
    const r = await testAiConnection(cfg, { streamFetch: f(async () => stream('<html>官网</html>', 'text/html')) });
    expect(r.ok).toBe(false);
    expect(r.title).toMatch(/网页/);
    expect(r.title).not.toMatch(/到「设置」/); // 人已经在设置里了
    expect(r.detail).toContain('text/html');
    expect(r.detail).not.toContain(KEY);
  });

  it('asks for a key when none is filled', async () => {
    const r = await testAiConnection(DEFAULT_AI_CONFIG, { streamFetch: null });
    expect(r.ok).toBe(false);
    expect(r.title).toMatch(/API Key/);
  });
});
