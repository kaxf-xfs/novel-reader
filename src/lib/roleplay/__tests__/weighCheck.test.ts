import { DOSSIER_PROMPT_VERSION, type Dossier } from '../dossier';
import { resolveModel } from '../engine';
import { parseWeighReview, weighMessages, weighReviewMessages, type PromptContext } from '../prompts';
import type { RoleplayTurn } from '../types';
import { runWeighVariant, weighVariantModel } from '../weighCheck';
import { TEST_CONFIG, fakeFetch, kindOf, seedBook, type FakeRequest } from '../testing/fixtures';

const b = seedBook([{ title: '第一章 初见', blocks: ['阿岚掀开帐帘。', '石九抬头。'] }]);
function dossier(name: string, focus: string, text: string): Dossier {
  return {
    id: `d-${name}`, name, focus, at: { chapterIdx: 0, blockIdx: 2 },
    sections: { 性情: `${name}要强`, 身子与情事: `${name}怕痒`, 眼下: '在帐中' },
    quotes: [], runs: [{ chapterIdx: 0, startBlock: 1, endBlock: 1, text, score: 1, together: true, first: true, latest: true }],
    partial: false, model: 'm', promptVersion: DOSSIER_PROMPT_VERSION, createdAt: 1,
  };
}
const ctx: PromptContext = {
  bookTitle: '测试小说', chapters: b.chapters,
  target: dossier('阿岚', '石九', '阿岚掀开帐帘。'), persona: { kind: 'book', name: '石九' },
  personaDossier: dossier('石九', '阿岚', '石九抬头。'), recent: '石九抬头。',
};
const step: RoleplayTurn[] = [{ id: 'u1', role: 'user', kind: 'premise', text: '石九拿她的短刀要挟她', status: 'done', createdAt: 1, pos: { chapterIdx: 0, blockIdx: 2 } }];
const DEEPSEEK = { ...TEST_CONFIG, baseUrl: 'https://api.deepseek.com' };

describe('算账提示词的另外两种写法（只给对照实验用）', () => {
  it('什么都不传，和线上一样：没有 tweak 的句子、两百字', () => {
    const [sys] = weighMessages(ctx, step);
    expect(sys.content).toContain('两百字以内');
    expect(sys.content).not.toContain('拿得出的东西');
    expect(sys.content).not.toContain('最不心疼');
    expect(sys.content).not.toContain('退回来的缘故');
    expect(weighMessages(ctx, step, {})).toEqual(weighMessages(ctx, step));
  });

  it('tweak：掂对面拿得出的东西有多硬、让步次序、三四百字、不替写手排戏；措辞不带场景物件', () => {
    const [sys, user] = weighMessages(ctx, step, { tweak: true });
    expect(sys.content).toContain('石九拿得出的东西——凭据、情分、好处、势头——到底有多硬');
    expect(sys.content).toContain('是真有还是石九一厢情愿，真走到那一步石九自己要搭上什么');
    expect(sys.content).toContain('石九没亮出来的，阿岚可以疑心，不当成已经有的来算');
    expect(sys.content).toContain('阿岚要让步的话，从最不心疼的让起');
    expect(sys.content).toContain('三四百字以内');
    expect(sys.content).not.toContain('两百字');
    expect(sys.content).toContain('不替写手排这场戏怎么演');
    expect(sys.content).not.toMatch(/[她他]|要挟|物证|袜/);
    expect(user).toEqual(weighMessages(ctx, step)[1]);
  });

  it('knows：只多半句「她只知道自己看见、听见、经历过的」，别的一字不变；措辞不带场景物件', () => {
    const [plainSys, plainUser] = weighMessages(ctx, step);
    const [sys, user] = weighMessages(ctx, step, { knows: true });
    const added = '阿岚只知道自己看见、听见、经历过的：读者这一步里写到的事，没落到阿岚眼里耳里的，别处发生的、只有读者知道的，阿岚都不知道，不替阿岚算进去；';
    expect(sys.content).toContain(`的脑子去想：${added}读者这一步落到阿岚身上的`);
    expect(sys.content.replace(added, '')).toBe(plainSys.content);
    expect(added).not.toMatch(/[她他]|要挟|物证|袜|衣物|翻/);
    expect(user).toEqual(plainUser);
    expect(weighMessages(ctx, step).map((m) => m.content).join('')).not.toContain('眼里耳里');
  });

  it('redo：退回的缘故接在材料后面（system 和材料一字不变，吃得到前缀缓存），从头重算，不往哪头偏', () => {
    const [plainSys, plainUser] = weighMessages(ctx, step);
    const [sys, user] = weighMessages(ctx, step, { redo: '漏了她自己的身手。' });
    expect(sys).toEqual(plainSys);
    expect(user.content.startsWith(plainUser.content)).toBe(true);
    expect(user.content).toContain('退回来的缘故】\n漏了她自己的身手。');
    expect(user.content).toContain('不因为被退过一回就往哪一头偏');
  });
});

describe('把关提示词', () => {
  it('一份：判过不过，两头一样看，不管身子的反应，不替她定怎么应；材料和算账同一份', () => {
    const [sys, user] = weighReviewMessages(ctx, step, ['阿岚当场应下。']);
    expect(sys.content).toContain('你替阿岚本人把关');
    expect(sys.content).toContain('为了依而依，为了拧而拧，都算没算对');
    expect(sys.content).toContain('不管身子上的反应');
    expect(sys.content).toContain('不替阿岚定怎么应');
    expect(sys.content).toContain('"pass"');
    expect(sys.content).not.toMatch(/[她他]|要挟|物证|袜/);
    expect(kindOf({ url: '', body: { model: '', stream: false, messages: [sys] } })).not.toBe('weigh');
    expect(user.content.startsWith(weighMessages(ctx, step)[1].content)).toBe(true);
    expect(user.content).toContain('【替阿岚算的账】\n阿岚当场应下。');
  });

  it('两份：对照挑，两份都有漏洞才都退回', () => {
    const [sys, user] = weighReviewMessages(ctx, step, ['甲账', '乙账']);
    expect(sys.content).toContain('两份都站得住，挑更像阿岚的那一份');
    expect(sys.content).toContain('"pick"');
    expect(user.content).toContain('【第一份】\n甲账\n\n【第二份】\n乙账');
  });

  it('parseWeighReview：解得出 / 解不出（当过、挑第一份，ok=false）', () => {
    expect(parseWeighReview('{"pass": false, "why": "漏了路"}', 1)).toEqual({ pick: 0, why: '漏了路', ok: true });
    expect(parseWeighReview('```json\n{"pass": true, "why": ""}\n```', 1)).toEqual({ pick: 1, why: '', ok: true });
    expect(parseWeighReview('{"pick": 2, "why": "更像"}', 2)).toEqual({ pick: 2, why: '更像', ok: true });
    expect(parseWeighReview('{"pick": "0", "why": "都漏"}', 2)).toEqual({ pick: 0, why: '都漏', ok: true });
    expect(parseWeighReview('不是 JSON', 2)).toEqual({ pick: 1, why: '', ok: false });
    expect(parseWeighReview('{"pick": 5}', 2).ok).toBe(false);
  });
});

describe('weighVariantModel', () => {
  it('算账照线上（Pro 不思考 0.7）；think 开低强度思考、不带温度；把关 Pro 不思考、低温度', () => {
    const draft = weighVariantModel(DEEPSEEK, 'draft');
    expect(draft).toEqual(resolveModel(DEEPSEEK, 'fast', 'weigh'));
    const think = weighVariantModel(DEEPSEEK, 'draft-think');
    expect(think.config.model).toBe('deepseek-v4-pro');
    expect(think.extraBody).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'low' });
    expect(think.temperature).toBeUndefined();
    expect(think.thinking).toBe(true);
    const review = weighVariantModel(DEEPSEEK, 'review');
    expect(review.extraBody).toEqual({ thinking: { type: 'disabled' } });
    expect(review.temperature).toBeLessThan(0.7);
  });
});

describe('runWeighVariant', () => {
  function setup(review: (req: FakeRequest) => string | { status: number }, drafts: (req: FakeRequest, i: number) => string | { status: number } = (_r, i) => `第${i}份账`) {
    let i = 0;
    const { fetch, requests } = fakeFetch(review, { weigh: (req) => drafts(req, ++i) });
    return { deps: { config: DEEPSEEK, fetchPlain: fetch }, requests };
  }
  const isRedo = (r: FakeRequest) => r.body.messages[1].content.includes('退回来的缘故');

  it('base：一次算账，引号台词照样删', async () => {
    const { deps, requests } = setup(() => 'x', () => '阿岚冷冷道：“滚。”心里不肯。');
    const r = await runWeighVariant(deps, ctx, step, 'base');
    expect(requests).toHaveLength(1);
    expect(r.text).toBe('阿岚冷冷道心里不肯。');
    expect(r.steps.map((s) => s.kind)).toEqual(['draft']);
    expect(r.redone).toBe(false);
  });

  it('think：同一份提示词，开思考', async () => {
    const { deps, requests } = setup(() => 'x');
    await runWeighVariant(deps, ctx, step, 'think');
    expect(requests[0].body.thinking).toEqual({ type: 'enabled' });
    expect(requests[0].body.messages).toEqual(weighMessages(ctx, step));
  });

  it('tweak：用 tweak 那份提示词，不审', async () => {
    const { deps, requests } = setup(() => 'x');
    await runWeighVariant(deps, ctx, step, 'tweak');
    expect(requests).toHaveLength(1);
    expect(requests[0].body.messages[0].content).toContain('三四百字以内');
  });

  it('knows：用 knows 那份提示词（现状 + 半句知情边界），不审', async () => {
    const { deps, requests } = setup(() => 'x', () => '阿岚不知情，照常。');
    const r = await runWeighVariant(deps, ctx, step, 'knows');
    expect(requests).toHaveLength(1);
    expect(requests[0].body.messages[0].content).toContain('只知道自己看见、听见、经历过的');
    expect(r).toMatchObject({ variant: 'knows', text: '阿岚不知情，照常。', redone: false });
  });

  it('single：过了就用这份', async () => {
    const { deps, requests } = setup(() => '{"pass": true, "why": ""}');
    const r = await runWeighVariant(deps, ctx, step, 'single');
    expect(r.text).toBe('第1份账');
    expect(r.steps.map((s) => s.kind)).toEqual(['draft', 'review']);
    expect(requests).toHaveLength(2);
    expect(r.redone).toBe(false);
  });

  it('single：退回就带意见重算一次，重算的直接用、不再审', async () => {
    const { deps, requests } = setup(() => '{"pass": false, "why": "漏了她的身手。"}');
    const r = await runWeighVariant(deps, ctx, step, 'single');
    expect(r.redone).toBe(true);
    expect(r.text).toBe('第2份账');
    expect(r.why).toBe('漏了她的身手。');
    expect(r.steps.map((s) => s.kind)).toEqual(['draft', 'review', 'redo']);
    const redo = requests.find(isRedo) as FakeRequest;
    expect(redo.body.messages[1].content).toContain('漏了她的身手。');
    expect(JSON.stringify(redo.body.messages)).not.toContain('第1份账');
    expect(requests).toHaveLength(3);
  });

  it('pair：两份同时算，先后随机排给把关的；挑中的映射回原来那份', async () => {
    const { deps, requests } = setup(() => '{"pick": 1, "why": "更像"}');
    // random() < 0.5 → 两份对调后再给把关的看
    const r = await runWeighVariant(deps, ctx, step, 'pair', { random: () => 0.1 });
    const reviewReq = requests.find((q) => q.body.messages[0].content.includes('你替阿岚本人把关')) as FakeRequest;
    expect(reviewReq.body.messages[1].content).toContain('【第一份】\n第2份账\n\n【第二份】\n第1份账');
    expect(r.text).toBe('第2份账');
    expect(r.pick).toBe(2);
    expect(r.redone).toBe(false);
    expect(r.steps.map((s) => s.kind)).toEqual(['draft', 'draft', 'review']);
  });

  it('pair：两份都退回才重算一次', async () => {
    const { deps } = setup(() => '{"pick": 0, "why": "都没掂对面。"}');
    const r = await runWeighVariant(deps, ctx, step, 'pair', { random: () => 0.9 });
    expect(r.redone).toBe(true);
    expect(r.text).toBe('第3份账');
    expect(r.pick).toBe(0);
  });

  it('pair：只回来一份就单审这一份；把关出错就用第一份；算账全错就是空的', async () => {
    const one = setup(() => '{"pass": true}', (_r, i) => (i === 1 ? { status: 500 } : `第${i}份账`));
    const r1 = await runWeighVariant(one.deps, ctx, step, 'pair');
    expect(r1.text).toBe('第2份账');
    expect(r1.steps.filter((s) => s.kind === 'draft' && s.error)).toHaveLength(1);
    const badReview = setup(() => ({ status: 500 }));
    const r2 = await runWeighVariant(badReview.deps, ctx, step, 'pair', { random: () => 0.9 });
    expect(r2.text).toBe('第1份账');
    expect(r2.steps.find((s) => s.kind === 'review')?.error).toBeTruthy();
    const none = setup(() => 'x', () => ({ status: 500 }));
    const r3 = await runWeighVariant(none.deps, ctx, step, 'base');
    expect(r3.text).toBe('');
  });

  it('重算出错：退回去用审之前的那份', async () => {
    const { deps } = setup(() => '{"pass": false, "why": "漏了"}', (_r, i) => (i === 2 ? { status: 500 } : `第${i}份账`));
    const r = await runWeighVariant(deps, ctx, step, 'single');
    expect(r.text).toBe('第1份账');
    expect(r.steps.find((s) => s.kind === 'redo')?.error).toBeTruthy();
  });
});
