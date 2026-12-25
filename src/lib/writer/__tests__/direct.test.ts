import { WriterApi } from '../api';
import { WriterClient } from '../client';
import { sanitizeWriterConfig } from '../config';
import { DirectController, type DirectState } from '../direct/controller';
import { parseDirectReply, parseOptions } from '../direct/parse';
import { createFakeTransport } from '../testing/fakeTransport';
import { MockBackend } from '../testing/mockBackend';

describe('parseDirectReply（和网页端同一份解析）', () => {
  const reply = [
    '**第三回 · 镜前**',
    '',
    '她在镜前站定。',
    '',
    '---',
    '<details><summary>女性角色状态</summary>',
    '```',
    '心情：忐忑',
    '```',
    '</details>',
    '<details><summary>短期记忆区</summary>刚进门</details>',
    '',
    '# 【当前视角】接下来的行动选择',
    '**1** 【退一步】',
    '   - 先放开她，看她怎么说',
    '**2** 【逼近】',
    '   - 不给她躲的余地',
  ].join('\n');

  it('拆出章名、正文、折叠段和选项', () => {
    const p = parseDirectReply(reply);
    expect(p.heading).toBe('第三回 · 镜前');
    expect(p.body).toBe('她在镜前站定。');
    expect(p.sections).toEqual([
      { title: '女性角色状态', content: '心情：忐忑' },
      { title: '短期记忆区', content: '刚进门' },
    ]);
    expect(p.optionsHeading).toBe('【当前视角】接下来的行动选择');
    expect(p.options.map((o) => [o.num, o.label, o.detail])).toEqual([
      [1, '【退一步】', '先放开她，看她怎么说'],
      [2, '【逼近】', '不给她躲的余地'],
    ]);
    expect(p.optionsParseFailed).toBe(false);
    expect(p.options[0].raw).toBe('**1** 【退一步】\n   - 先放开她，看她怎么说');
  });

  it('认「一、二、」编号', () => {
    const opts = parseOptions('一、 春风暗度\n走向甲\n二、 玉人何处\n走向乙');
    expect(opts.map((o) => o.num)).toEqual([1, 2]);
    expect(opts[1].label).toBe('玉人何处');
  });

  it('没有选项 / 只认出一个：标记为没认出来', () => {
    expect(parseDirectReply('只有正文。').optionsParseFailed).toBe(true);
    expect(parseDirectReply('正文\n\n# 接下来的行动选择\n**1** 只有一项').optionsParseFailed).toBe(true);
  });

  it('还在写（details 没闭合、选项没写完）时不抛错', () => {
    const p = parseDirectReply('**第一回**\n\n正文写到一半\n<details><summary>男性角色状态</summary>体力：');
    expect(p.heading).toBe('第一回');
    expect(p.body).toBe('正文写到一半');
  });
});

function setup() {
  const backend = new MockBackend({ stepMs: 0, chunkChars: 10 });
  const config = sanitizeWriterConfig({ servers: [{ id: 'a', label: '', url: 'http://10.0.0.1:3000' }] });
  const api = new WriterApi(new WriterClient({ transport: createFakeTransport(backend.handler), getConfig: () => config }));
  return { backend, api };
}

async function until(c: DirectController, pred: (s: DirectState) => boolean, ms = 3000): Promise<DirectState> {
  const start = Date.now();
  for (;;) {
    const s = c.getState();
    if (pred(s)) return s;
    if (Date.now() - start > ms) throw new Error(`等不到预期状态：${JSON.stringify(s.live)}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const turns = (backend: MockBackend) => backend.log.filter((r) => r.method === 'POST' && r.path.endsWith('/turn')).length;

describe('DirectController', () => {
  it('新开一档 → 发开局 → 实时看到正文 → 写完进存档', async () => {
    const { backend, api } = setup();
    const save = await api.directCreate('xl', 'deepseek');
    const c = new DirectController({ api, id: save.id, pollMs: 10 });
    await c.open();
    expect(c.getState()).toMatchObject({ loading: false, live: null });
    expect(c.getState().save?.turns).toEqual([]);

    c.send({ text: '【清晨】', kind: 'opening' }, '【清晨】');
    expect(c.getState().live).toMatchObject({ phase: 'connecting', userText: '【清晨】', kind: 'opening' });
    const done = await until(c, (s) => !s.live && (s.save?.turns.length ?? 0) === 1);
    expect(done.save!.turns[0].assistant).toContain('她推门进来');
    expect(done.spentUsd).toBeCloseTo(0.05);
    expect(turns(backend)).toBe(1);
    c.dispose();
  });

  it('生成中不能再发一轮', async () => {
    const { backend, api } = setup();
    const save = await api.directCreate('xl', 'deepseek');
    const c = new DirectController({ api, id: save.id, pollMs: 10 });
    await c.open();
    const release = backend.holdBefore('direct-chunk');
    c.send({ text: '一', kind: 'opening' }, '一');
    c.send({ text: '二', kind: 'custom' }, '二');
    await until(c, (s) => s.live?.phase === 'thinking');
    expect(turns(backend)).toBe(1);
    release();
    await until(c, (s) => !s.live);
    c.dispose();
  });

  it('写到一半断线：改成隔几秒问一次，已经写出来的字照样显示，写完自动收尾', async () => {
    const { backend, api } = setup();
    const save = await api.directCreate('xl', 'deepseek');
    const c = new DirectController({ api, id: save.id, pollMs: 10 });
    await c.open();
    backend.dropNextStreamAfter = 1;
    const release = backend.holdBefore('direct-chunk');
    c.send({ text: '【清晨】', kind: 'opening' }, '【清晨】');
    await until(c, (s) => s.live?.link === 'polling');
    release();
    const s = await until(c, (st) => !st.live && (st.save?.turns.length ?? 0) === 1);
    expect(s.save!.turns[0].assistant).toContain('接下来的行动选择');
    expect(turns(backend)).toBe(1);
    c.dispose();
  });

  it('请求没送到：说明没送达，重试只再发一次', async () => {
    const { backend, api } = setup();
    const save = await api.directCreate('xl', 'deepseek');
    const c = new DirectController({ api, id: save.id, pollMs: 10, startGraceMs: 80 });
    await c.open();
    backend.loseNextStreamRequest = true;
    c.send({ text: '【清晨】', kind: 'opening' }, '【清晨】');
    // 宽限期内先不下结论（请求可能还在路上）
    await new Promise((r) => setTimeout(r, 30));
    expect(c.getState().live?.phase).not.toBe('error');
    const failed = await until(c, (s) => s.live?.phase === 'error', 4000);
    expect(failed.live?.error).toBe('这一轮好像没有送到电脑上。');
    c.retry();
    await until(c, (s) => !s.live && (s.save?.turns.length ?? 0) === 1);
    expect(c.getState().save!.turns).toHaveLength(1); // 丢的那次后端没收到，没有写出两轮
    c.dispose();
  });

  it('后端报错：显示原因；「先不写了」回到原状', async () => {
    const { backend, api } = setup();
    const save = await api.directCreate('xl', 'deepseek');
    const c = new DirectController({ api, id: save.id, pollMs: 10 });
    await c.open();
    backend.failDirectWith = 'Gemini 会员拒写了这一轮';
    c.send({ text: '【清晨】', kind: 'opening' }, '【清晨】');
    const failed = await until(c, (s) => s.live?.phase === 'error');
    expect(failed.live?.error).toBe('Gemini 会员拒写了这一轮');
    c.dismissError();
    expect(c.getState().live).toBeNull();
    c.dispose();
  });

  it('进来时后台正好有一轮在写（在电脑上点的）：接着显示', async () => {
    const { backend, api } = setup();
    const save = await api.directCreate('xl', 'deepseek');
    const first = new DirectController({ api, id: save.id, pollMs: 10 });
    await first.open();
    const release = backend.holdBefore('direct-chunk');
    first.send({ text: '【清晨】', kind: 'opening' }, '【清晨】');
    await until(first, (s) => s.live?.phase === 'thinking');
    first.dispose(); // 离开页面

    const second = new DirectController({ api, id: save.id, pollMs: 10 });
    await second.open();
    expect(second.getState().live).toMatchObject({ userText: '【清晨】', link: 'polling' });
    release();
    await until(second, (s) => !s.live && (s.save?.turns.length ?? 0) === 1);
    second.dispose();
  });

  it('重写上一轮：轮数不变，内容换新', async () => {
    const { api } = setup();
    const save = await api.directCreate('xl', 'deepseek');
    const c = new DirectController({ api, id: save.id, pollMs: 10 });
    await c.open();
    c.send({ text: '【清晨】', kind: 'opening' }, '【清晨】');
    const one = await until(c, (s) => !s.live && (s.save?.turns.length ?? 0) === 1);
    const firstId = one.save!.turns[0].id;
    c.send({ regenerate: true }, '【清晨】');
    expect(c.getState().live?.regenerate).toBe(true);
    const two = await until(c, (s) => !s.live && s.save?.turns[0].id !== firstId);
    expect(two.save!.turns).toHaveLength(1);
    c.dispose();
  });

  it('存档不存在 / 连不上：给出加载错误，不抛', async () => {
    const { backend, api } = setup();
    const missing = new DirectController({ api, id: 'nope' });
    await missing.open();
    expect(missing.getState()).toMatchObject({ loading: false, save: null });
    expect(missing.getState().loadError).toMatchObject({ kind: 'not-found' });
    backend.offline = true;
    const off = new DirectController({ api, id: 'x' });
    await off.open();
    expect(off.getState().loadError).toMatchObject({ kind: 'unreachable' });
  });
});
