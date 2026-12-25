import { SseParser } from '../sse';
import { TransportFailure, createXhrTransport } from '../transport';

describe('SseParser', () => {
  it('解析带 event 行的事件', () => {
    const p = new SseParser();
    expect(p.feed('event: progress\ndata: {"step":"writer"}\n\n')).toEqual([{ event: 'progress', data: { step: 'writer' } }]);
  });

  it('没有 event 行时事件名是 message', () => {
    const p = new SseParser();
    expect(p.feed('data: {"type":"content","delta":"你好"}\n\n')).toEqual([
      { event: 'message', data: { type: 'content', delta: '你好' } },
    ]);
  });

  it('事件被切成任意碎片也能拼回来', () => {
    const p = new SseParser();
    const full = 'event: progress\ndata: {"delta":"春风又绿江南岸"}\n\nevent: done\ndata: {"ok":true}\n\n';
    const out = [];
    for (const ch of full) out.push(...p.feed(ch));
    expect(out).toEqual([
      { event: 'progress', data: { delta: '春风又绿江南岸' } },
      { event: 'done', data: { ok: true } },
    ]);
  });

  it('认 CRLF 换行，跳过注释心跳', () => {
    const p = new SseParser();
    expect(p.feed(': ping\r\n\r\nevent: done\r\ndata: {"a":1}\r\n\r\n')).toEqual([{ event: 'done', data: { a: 1 } }]);
  });

  it('坏 JSON 的事件丢掉，不影响后面的', () => {
    const p = new SseParser();
    expect(p.feed('data: {oops\n\ndata: {"ok":1}\n\n')).toEqual([{ event: 'message', data: { ok: 1 } }]);
  });

  it('没结尾空行的半条事件留在缓冲里，不吐出来', () => {
    const p = new SseParser();
    expect(p.feed('event: done\ndata: {"a":1}\n')).toEqual([]);
    expect(p.feed('\n')).toEqual([{ event: 'done', data: { a: 1 } }]);
  });
});

/** 假 XHR：手动推进 readyState / responseText。 */
class FakeXhr {
  readyState = 0;
  status = 0;
  responseText = '';
  responseType = '';
  headers: Record<string, string> = {};
  sent: string | null | undefined;
  aborted = false;
  onreadystatechange: (() => void) | null = null;
  onprogress: (() => void) | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  method = '';
  url = '';
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v;
  }
  send(body?: string | null) {
    this.sent = body;
  }
  abort() {
    this.aborted = true;
  }
  getResponseHeader(name: string) {
    return name.toLowerCase() === 'content-type' ? 'text/event-stream' : null;
  }
  // 测试驱动
  headersArrive(status: number) {
    this.status = status;
    this.readyState = 2;
    this.onreadystatechange?.();
  }
  push(text: string) {
    this.readyState = 3;
    this.responseText += text;
    this.onprogress?.();
  }
  end() {
    this.readyState = 4;
    this.onload?.();
  }
}

describe('createXhrTransport', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const base = { method: 'POST' as const, url: 'http://x/api', connectTimeoutMs: 1000 };

  it('把增量文本一段一段交出去，不重复不遗漏', async () => {
    const xhr = new FakeXhr();
    const chunks: string[] = [];
    const heads: number[] = [];
    const done = createXhrTransport(() => xhr)({
      ...base,
      body: '{"a":1}',
      headers: { 'Content-Type': 'application/json' },
      onChunk: (t) => chunks.push(t),
      onHeaders: (s) => heads.push(s),
    });
    expect(xhr.sent).toBe('{"a":1}');
    expect(xhr.headers['Content-Type']).toBe('application/json');
    xhr.headersArrive(200);
    xhr.push('甲');
    xhr.push('乙丙');
    xhr.push('');
    xhr.end();
    const res = await done;
    expect(chunks).toEqual(['甲', '乙丙']);
    expect(heads).toEqual([200]);
    expect(res).toEqual({ status: 200, contentType: 'text/event-stream', text: '甲乙丙' });
  });

  it('连不上时报 network', async () => {
    const xhr = new FakeXhr();
    const p = createXhrTransport(() => xhr)(base);
    xhr.onerror?.();
    await expect(p).rejects.toMatchObject({ kind: 'network' });
  });

  it('迟迟等不到响应头：报 timeout 并中止请求', async () => {
    const xhr = new FakeXhr();
    const p = createXhrTransport(() => xhr)(base);
    jest.advanceTimersByTime(1001);
    await expect(p).rejects.toMatchObject({ kind: 'timeout' });
    expect(xhr.aborted).toBe(true);
  });

  it('流式请求：来了响应头之后不再受连接超时限制，但太久没数据算断流', async () => {
    const xhr = new FakeXhr();
    const p = createXhrTransport(() => xhr)({ ...base, idleTimeoutMs: 5000, onChunk: () => {} });
    xhr.headersArrive(200);
    jest.advanceTimersByTime(4000);
    xhr.push('a'); // 有数据，重新计时
    jest.advanceTimersByTime(4000);
    xhr.push('b');
    jest.advanceTimersByTime(5001);
    await expect(p).rejects.toMatchObject({ kind: 'stalled' });
  });

  it('总时长超时', async () => {
    const xhr = new FakeXhr();
    const p = createXhrTransport(() => xhr)({ ...base, totalTimeoutMs: 3000 });
    xhr.headersArrive(200);
    jest.advanceTimersByTime(3001);
    await expect(p).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('外部取消：报 aborted，之后到的数据不再交出去', async () => {
    const xhr = new FakeXhr();
    const ac = new AbortController();
    const chunks: string[] = [];
    const p = createXhrTransport(() => xhr)({ ...base, signal: ac.signal, onChunk: (t) => chunks.push(t) });
    xhr.headersArrive(200);
    xhr.push('a');
    ac.abort();
    xhr.push('b');
    await expect(p).rejects.toBeInstanceOf(TransportFailure);
    await expect(p).rejects.toMatchObject({ kind: 'aborted' });
    expect(chunks).toEqual(['a']);
    expect(xhr.aborted).toBe(true);
  });

  it('发起前就已取消：不发请求', async () => {
    const ac = new AbortController();
    ac.abort();
    let made = 0;
    const p = createXhrTransport(() => {
      made += 1;
      return new FakeXhr();
    })({ ...base, signal: ac.signal });
    await expect(p).rejects.toMatchObject({ kind: 'aborted' });
    expect(made).toBe(0);
  });
});
