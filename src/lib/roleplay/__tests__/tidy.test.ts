/** 入戏 · 「整理一下」：把读者语音输入的人物设定修错字、理顺，不动事实。 */
import { AiError } from '../../ai/client';
import { FINE_MODEL, resetStreamState } from '../engine';
import { tidyNoteMessages } from '../prompts';
import { tidyPersonaNote } from '../run';
import { RoleplayError } from '../types';
import { TEST_CONFIG, fakeFetch, kindOf, requestText, type FakeReply, type FakeRequest } from '../testing/fixtures';

beforeEach(() => resetStreamState());

function deps(reply: (req: FakeRequest) => FakeReply | Promise<FakeReply>) {
  const fake = fakeFetch(reply);
  return { deps: { config: TEST_CONFIG, fetchPlain: fake.fetch }, requests: fake.requests };
}

const RAW = '我是伙房的伙夫嗯嗯那个和阿兰不熟 就是 就是见过几面';

describe('tidyNoteMessages', () => {
  it('说清楚：语音输入、修错字补标点、事实不许动、拿不准的名字不改、只出正文', () => {
    const msgs = tidyNoteMessages({ note: RAW, bookTitle: '测试小说', names: ['阿岚', '石九'] });
    const sys = msgs[0].content;
    expect(msgs[0].role).toBe('system');
    for (const k of ['语音', '错字', '同音', '标点', '语气词', '事实', '名字', '身份', '关系', '拿不准', '只输出']) expect(sys).toContain(k);
    // 设定原文和核对用的名字都在用户那条里
    const user = msgs[msgs.length - 1].content;
    expect(user).toContain(RAW);
    expect(user).toContain('阿岚');
    expect(user).toContain('测试小说');
  });

  it('没有书名、没有名单也成立；名单太长只带前面一截', () => {
    const bare = tidyNoteMessages({ note: RAW });
    expect(bare[bare.length - 1].content).toContain(RAW);
    const many = Array.from({ length: 200 }, (_, i) => `人${i}`);
    const long = tidyNoteMessages({ note: RAW, names: many });
    expect(long[long.length - 1].content).not.toContain('人199');
  });

  it('测试夹具认得出这是整理请求', () => {
    expect(kindOf({ url: '', body: { model: '', stream: false, messages: tidyNoteMessages({ note: RAW }) } })).toBe('tidy');
  });
});

describe('tidyPersonaNote', () => {
  it('发一次请求：Pro、不思考、不流式；交回整理后的正文（去掉多余的标题）', async () => {
    const { deps: d, requests } = deps(() => '## 整理后\n我是伙房的伙夫，和阿岚不熟，只见过几面。');
    const out = await tidyPersonaNote(d, { note: RAW, names: ['阿岚'] });
    expect(out).toBe('我是伙房的伙夫，和阿岚不熟，只见过几面。');
    expect(requests).toHaveLength(1);
    expect(requests[0].body.model).toBe(FINE_MODEL);
    expect(requests[0].body.stream).toBe(false);
    expect(requests[0].body.thinking).toEqual({ type: 'disabled' });
    expect(requestText(requests[0])).toContain(RAW);
  });

  it('回来是空的：报「没写出东西」，不交回空串', async () => {
    const { deps: d } = deps(() => '   ');
    await expect(tidyPersonaNote(d, { note: RAW })).rejects.toBeInstanceOf(RoleplayError);
  });

  it('写到长度上限被截断：当失败处理（半截设定会丢事实）', async () => {
    const fake = fakeFetch(() => ({ sse: JSON.stringify({ choices: [{ message: { content: '我是伙房' }, finish_reason: 'length' }] }) }));
    await expect(tidyPersonaNote({ config: TEST_CONFIG, fetchPlain: fake.fetch }, { note: RAW })).rejects.toMatchObject({ kind: 'empty' });
  });

  it('空设定：不发请求', async () => {
    const { deps: d, requests } = deps(() => 'x');
    await expect(tidyPersonaNote(d, { note: '  \n ' })).rejects.toBeInstanceOf(RoleplayError);
    expect(requests).toHaveLength(0);
  });

  it('网络错误原样抛出；取消了报 cancelled', async () => {
    const { deps: d } = deps(() => new TypeError('Network request failed'));
    await expect(tidyPersonaNote(d, { note: RAW })).rejects.toBeInstanceOf(AiError);
    const ctrl = new AbortController();
    ctrl.abort();
    const { deps: d2 } = deps(() => 'x');
    await expect(tidyPersonaNote(d2, { note: RAW, signal: ctrl.signal })).rejects.toMatchObject({ kind: 'cancelled' });
  });
});
