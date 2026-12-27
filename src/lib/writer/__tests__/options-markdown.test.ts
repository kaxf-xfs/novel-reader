import { InMemorySettingsGateway } from '../../settings/store';
import { formatCharCount, formatElapsed, formatUsd, formatWhen, saveOrdinal } from '../format';
import { chapterContent, countChars, parseBlocks, parseInline } from '../markdown';
import { WriterMemory } from '../memory';
import {
  applyOptionEdit,
  buildStartBody,
  continuityFromToggle,
  editTextFromOption,
  extractJson,
  extractOptionsFromRun,
  intentFromCustom,
  intentFromDirectContinue,
  intentFromEditedOption,
  intentFromOpening,
  intentFromOption,
  normalizeOptions,
} from '../options';
import type { ActionOption } from '../types';

const CARD: ActionOption = {
  id: 3,
  type: 'plot',
  tag: '',
  title: '夜探书房',
  description: '趁夜色摸进书房，找那封没烧完的信。',
  candidate_id: 'opus-3',
  scene_continuity: 'continue',
  pov_character: '林晚',
};

describe('从运行记录取回行动卡', () => {
  const output = JSON.stringify({ current_pov: '林晚', options: [CARD, { ...CARD, id: 4, title: '装作不知' }] });

  it('取最后一条成功的 director_actions', () => {
    const run = {
      steps: [
        { stepId: 'writer', status: 'done', fullOutput: '正文' },
        { stepId: 'director_actions', status: 'failed', fullOutput: '' },
        { stepId: 'director_actions', status: 'done', fullOutput: output },
      ],
    };
    const opts = extractOptionsFromRun(run);
    expect(opts.map((o) => o.title)).toEqual(['夜探书房', '装作不知']);
    expect(opts[0].candidate_id).toBe('opus-3'); // 未知字段原样保留，换一批时要带回去
  });

  it('没有成功的出卡步骤 / 记录为空：返回空数组', () => {
    expect(extractOptionsFromRun({ steps: [{ stepId: 'director_actions', status: 'failed', fullOutput: output }] })).toEqual([]);
    expect(extractOptionsFromRun(null)).toEqual([]);
    expect(extractOptionsFromRun({})).toEqual([]);
  });

  it('输出被存档截断（JSON 不完整）：返回空数组而不是抛错', () => {
    const run = { steps: [{ stepId: 'director_actions', status: 'done', fullOutput: output.slice(0, 80) }] };
    expect(extractOptionsFromRun(run)).toEqual([]);
  });

  it('extractJson 认围栏和前后废话', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('好的，结果如下：{"a":{"b":"}"}} 以上')).toEqual({ a: { b: '}' } });
    expect(extractJson('')).toBeNull();
    expect(extractJson('没有 JSON')).toBeNull();
  });

  it('normalizeOptions 丢掉空卡，补齐缺的字段', () => {
    const out = normalizeOptions([null, { title: '', description: '' }, { description: '只有描述的一张卡片，没有标题' }, 'x']);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: 1, type: 'plot', tag: '', title: '只有描述的一张卡片，没有' });
    expect(normalizeOptions(undefined)).toEqual([]);
  });
});

describe('读者的意图 → 发给后端的请求', () => {
  it('点行动卡：拼法和网页端一致（空 tag 不带【】，不传 mini_plan）', () => {
    const intent = intentFromOption(CARD);
    expect(intent.body.user_action_choice).toBe('3 夜探书房\n趁夜色摸进书房，找那封没烧完的信。');
    expect(intent.body.selected_option).toEqual({
      type: 'plot',
      tag: '',
      title: '夜探书房',
      foreshadowing_hint: undefined,
      arc_character: undefined,
      scene_continuity: 'continue',
      mini_plan: null,
    });
    expect(intent.body.pov_character).toBe('林晚');
    expect(intent.body.scene_continuity).toBe('continue');
    expect(intent.label).toBe('夜探书房');
  });

  it('有 tag、伏笔、弧线角色时带上', () => {
    const intent = intentFromOption({ ...CARD, tag: '试探', foreshadowing_hint: '那封信', arc_character: '沈策' });
    expect(intent.body.user_action_choice).toBe(
      '3 【试探】 夜探书房\n趁夜色摸进书房，找那封没烧完的信。\n[伏笔提示：那封信] [弧线角色：沈策]',
    );
  });

  it('读者在卡上改了走向（允许收尾）时以读者的为准', () => {
    const intent = intentFromOption(CARD, 'complete');
    expect(intent.body.scene_continuity).toBe('complete');
    expect(intent.body.selected_option?.scene_continuity).toBe('complete');
  });

  it('卡的类型不是四种场景之一：不带 selected_option', () => {
    expect(intentFromOption({ ...CARD, type: 'weird' }).body.selected_option).toBeNull();
  });

  it('自己写', () => {
    const intent = intentFromCustom('  让她先开口  ', 'daily', 'continue');
    expect(intent.body).toEqual({
      user_action_choice: '0 【自定义】 自定义行动\n让她先开口',
      selected_option: null,
      initialSceneType: 'daily',
      scene_continuity: 'continue',
    });
  });

  it('开篇：没写内容时发「开篇」', () => {
    expect(intentFromOpening('   ', undefined, 'continue').body.user_action_choice).toBe('开篇');
    expect(intentFromOpening('雨夜，她敲开了门。', 'plot', 'complete').body).toMatchObject({
      user_action_choice: '雨夜，她敲开了门。',
      initialSceneType: 'plot',
      scene_continuity: 'complete',
    });
  });

  it('顺着写：三种走向各有固定的说法，读者的想法附在后面', () => {
    const plain = intentFromDirectContinue({ sceneType: 'intimate', pov: '林晚' }, undefined, '');
    expect(plain.body.user_action_choice).toBe('从上一章结尾自然续写，由人物、关系和当前现场状态推动最精彩的发展。');
    expect(plain.body.scene_continuity).toBeUndefined();
    expect(plain.body.pov_character).toBe('林晚');
    const guided = intentFromDirectContinue({}, 'complete', ' 让雨停 ');
    expect(guided.body.user_action_choice).toContain('允许当前主体事件走向完整收尾');
    expect(guided.body.user_action_choice).toMatch(/读者补充想法与剧情建议：\n让雨停$/);
  });

  it('buildStartBody 带上小说和存档', () => {
    const body = buildStartBody({ novelId: 'n1', sessionId: 's1' }, intentFromOption(CARD));
    expect(body.novelId).toBe('n1');
    expect(body.sessionId).toBe('s1');
  });

  it('允许收尾开关', () => {
    expect(continuityFromToggle(true, 'continue')).toBe('complete');
    expect(continuityFromToggle(false, 'complete')).toBe('continue');
    expect(continuityFromToggle(false, 'transition')).toBe('transition');
    expect(continuityFromToggle(false, undefined)).toBe('continue');
  });
});

describe('修改行动卡后提交（和网页端提交编辑时发给服务器的内容一致）', () => {
  const PLAN = { scene_continuity: 'continue', core_event: '原核心事件', 看点: '原看点', writing_suggestions: ['一条'], chapter_endpoint: '停在门外' };
  const FULL: ActionOption = {
    ...CARD,
    tag: '试探',
    foreshadowing_hint: '那封信',
    arc_character: '沈策',
    candidate_id: 'opus-3',
    mini_plan: PLAN,
  };

  it('打开编辑时预填「标题 + 空行 + 描述」（网页端 openEdit）', () => {
    expect(editTextFromOption(CARD)).toBe('夜探书房\n\n趁夜色摸进书房，找那封没烧完的信。');
    expect(editTextFromOption({ title: '', description: '只有描述' })).toBe('\n\n只有描述');
  });

  it('第一行当新标题、其余当新描述；首尾空白和标题后的空行去掉', () => {
    const edited = applyOptionEdit(CARD, '  新标题  \n\n新描述第一行\n新描述第二行  \n');
    expect(edited?.title).toBe('新标题');
    expect(edited?.description).toBe('新描述第一行\n新描述第二行');
  });

  it('只写了一行：整段当标题，描述也用整段（和网页端 newDesc || raw 一样）', () => {
    const edited = applyOptionEdit(CARD, '只改了这一行');
    expect(edited?.title).toBe('只改了这一行');
    expect(edited?.description).toBe('只改了这一行');
  });

  it('全是空白就不提交', () => {
    expect(applyOptionEdit(CARD, '')).toBeNull();
    expect(applyOptionEdit(CARD, '  \n\n  ')).toBeNull();
  });

  it('原卡其余字段原样保留（场景类型、视角、伏笔、弧线角色、mini_plan、未知字段）', () => {
    const edited = applyOptionEdit(FULL, '夜探书房·改\n\n摸进书房，先找抽屉背板。');
    expect(edited).toEqual({
      ...FULL,
      title: '夜探书房·改',
      description: '摸进书房，先找抽屉背板。',
    });
    // 不改原对象
    expect(FULL.title).toBe('夜探书房');
  });

  it('提交编辑：发的字段和点同一张卡一样，但卡上带的 mini_plan 原样带上、不丢（网页端 submitEdited 不走 soften）', () => {
    const edited = applyOptionEdit(FULL, '夜探书房·改\n\n摸进书房，先找抽屉背板。')!;
    const intent = intentFromEditedOption(edited);
    expect(intent.body.user_action_choice).toBe(
      '3 【试探】 夜探书房·改\n摸进书房，先找抽屉背板。\n[伏笔提示：那封信] [弧线角色：沈策]',
    );
    expect(intent.body.selected_option).toEqual({
      type: 'plot',
      tag: '试探',
      title: '夜探书房·改',
      foreshadowing_hint: '那封信',
      arc_character: '沈策',
      scene_continuity: 'continue',
      mini_plan: PLAN,
    });
    expect(intent.body.pov_character).toBe('林晚');
    expect(intent.body.scene_continuity).toBe('continue');
    expect(intent.body.initialSceneType).toBeUndefined();
    expect(intent.label).toBe('夜探书房·改');
    expect(intent.detail).toBe('摸进书房，先找抽屉背板。');
  });

  it('提交编辑时卡上没有 mini_plan：传 null，和普通点卡一致', () => {
    const edited = applyOptionEdit(CARD, '夜探书房·改\n\n新描述')!;
    const intent = intentFromEditedOption(edited);
    expect(intent.body.selected_option?.mini_plan).toBeNull();
    expect(intent.body.user_action_choice).toBe('3 夜探书房·改\n新描述');
  });

  it('提交编辑时读者在卡上拨过「可以收尾」：以读者的为准（两处都带 complete）', () => {
    const edited = applyOptionEdit(FULL, '夜探书房·改\n\n新描述')!;
    const intent = intentFromEditedOption(edited, 'complete');
    expect(intent.body.scene_continuity).toBe('complete');
    expect(intent.body.selected_option?.scene_continuity).toBe('complete');
  });
});

describe('正文排版', () => {
  it('空行分段，首行粗体当章名', () => {
    const c = chapterContent('**第一回 · 清谈未尽**\n\n十日前那双袜子。\n\n她垂着眼。', '席下论有情');
    expect(c.heading).toBe('第一回 · 清谈未尽');
    expect(c.blocks).toEqual([
      { type: 'paragraph', spans: [{ text: '十日前那双袜子。' }] },
      { type: 'paragraph', spans: [{ text: '她垂着眼。' }] },
    ]);
  });

  it('正文没有章名行时用列表里的标题', () => {
    expect(chapterContent('直接开始。', '第 3 章').heading).toBe('第 3 章');
  });

  it('# 标题、分割线、围栏、段首全角空格', () => {
    expect(parseBlocks('```markdown\n# 第二回 **雨**\n\n　　她来了。\n\n---\n\n走了。\n```')).toEqual([
      { type: 'heading', text: '第二回 雨' },
      { type: 'paragraph', spans: [{ text: '她来了。' }] },
      { type: 'rule' },
      { type: 'paragraph', spans: [{ text: '走了。' }] },
    ]);
  });

  it('行内粗体、斜体；不成对的星号原样保留', () => {
    expect(parseInline('他说**不行**，*真的*。')).toEqual([
      { text: '他说' },
      { text: '不行', bold: true },
      { text: '，' },
      { text: '真的', italic: true },
      { text: '。' },
    ]);
    expect(parseInline('3 * 4 = 12')).toEqual([{ text: '3 * 4 = 12' }]);
  });

  it('正在写、最后一段还没写完时也能排', () => {
    const blocks = parseBlocks('第一段。\n\n第二段写到一');
    expect(blocks).toHaveLength(2);
  });

  it('空文本', () => {
    expect(parseBlocks('')).toEqual([]);
    expect(chapterContent('', '标题')).toEqual({ heading: '标题', blocks: [] });
  });

  it('数字数不算空白和符号', () => {
    expect(countChars('**你好**\n\n世 界')).toBe(4);
  });

  it('字数按中文习惯只数汉字和字母数字：不算标点、空白、Markdown 符号和表情', () => {
    expect(countChars('“你好，”他说。——123 abc ＡＢＣ１２')).toBe(15); // 你好他说 + 123 + abc + ＡＢＣ + １２
    expect(countChars('**第一回 · 灯下旧信**\n\n雨是后半夜落下来的，起初只有檐角几声……')).toBe(24);
    expect(countChars('《》「」、，。？！……——“”‘’（）—')).toBe(0);
    expect(countChars('第2章 2026年12月26日 9:41')).toBe(17);
    expect(countChars('Chapter 12：开端')).toBe(11);
    expect(countChars('★☆😀 \t\n\r　')).toBe(0);
    expect(countChars('')).toBe(0);
    expect(countChars(undefined as unknown as string)).toBe(0);
  });
});

describe('数字和时间的写法', () => {
  const now = Date.parse('2026-12-24T12:00:00Z');
  it('字数', () => {
    expect(formatCharCount(0)).toBe('0 字');
    expect(formatCharCount(8714)).toBe('8,714 字');
    expect(formatCharCount(41257)).toBe('4.1 万字');
    expect(formatCharCount(100000)).toBe('10 万字');
  });
  it('用时', () => {
    expect(formatElapsed(42_000)).toBe('42 秒');
    expect(formatElapsed(65_000)).toBe('1 分 05 秒');
  });
  it('相对时间', () => {
    expect(formatWhen(now - 20_000, now)).toBe('刚刚');
    expect(formatWhen(now - 12 * 60_000, now)).toBe('12 分钟前');
    expect(formatWhen(now - 3 * 3_600_000, now)).toBe('3 小时前');
    expect(formatWhen(now - 30 * 3_600_000, now)).toBe('昨天');
    expect(formatWhen(now - 5 * 86_400_000, now)).toBe('5 天前');
    expect(formatWhen('2026-04-27T04:33:27.963Z', now)).toMatch(/^4月2[678]日$/);
    expect(formatWhen('2025-04-27T04:33:27.963Z', now)).toMatch(/^2025年4月2[678]日$/);
    expect(formatWhen(undefined, now)).toBe('');
    expect(formatWhen('garbage', now)).toBe('');
  });
  it('花费', () => {
    expect(formatUsd(0.2149)).toBe('$0.21');
    expect(formatUsd(0.0034)).toBe('$0.0034');
    expect(formatUsd(undefined)).toBe('$0');
  });
  it('存档序号', () => {
    expect(saveOrdinal('存档 #167')).toBe(167);
    expect(saveOrdinal('测试·手机端')).toBeNull();
  });
});

describe('本地记忆', () => {
  const ctx = { novelId: 'n1', sessionId: 's1' };

  it('记下、落盘、换一个实例还读得到', async () => {
    const g = new InMemorySettingsGateway();
    const m = new WriterMemory(g);
    await m.ready();
    m.patchSave(ctx, { openedAt: 5, novelName: '江山', sessionName: '存档 #1', chapterCount: 3 });
    await m.flush();
    const m2 = new WriterMemory(g);
    await m2.ready();
    expect(m2.getSave(ctx)).toMatchObject({ novelName: '江山', chapterCount: 3, intent: null, memo: null });
  });

  it('最近打开的在前；没打开过的不算', async () => {
    const m = new WriterMemory(new InMemorySettingsGateway());
    await m.ready();
    m.patchSave({ novelId: 'n', sessionId: 'a' }, { openedAt: 10 });
    m.patchSave({ novelId: 'n', sessionId: 'b' }, { openedAt: 30 });
    m.patchSave({ novelId: 'n', sessionId: 'c' }, { chapterCount: 2 });
    expect(m.recentSaves().map((s) => s.sessionId)).toEqual(['b', 'a']);
  });

  it('超过上限时丢掉最久没打开的', async () => {
    const m = new WriterMemory(new InMemorySettingsGateway());
    await m.ready();
    for (let i = 0; i < 90; i += 1) m.patchSave({ novelId: 'n', sessionId: `s${i}` }, { openedAt: i + 1 });
    const recent = m.recentSaves();
    expect(recent).toHaveLength(80);
    expect(recent[0].sessionId).toBe('s89');
    expect(m.getSave({ novelId: 'n', sessionId: 's0' })).toBeNull();
  });

  it('读到坏数据、读盘报错、写盘报错都不抛', async () => {
    const g = new InMemorySettingsGateway();
    await g.write('{"saves": {"x": 42, "y": {"novelId": "n"}}, "direct": "oops"}');
    const m = new WriterMemory(g);
    await m.ready();
    expect(m.recentSaves()).toEqual([]);
    const broken = new WriterMemory({ read: async () => { throw new Error('disk'); }, write: async () => { throw new Error('full'); } });
    await broken.ready();
    broken.patchSave(ctx, { openedAt: 1 });
    await expect(broken.flush()).resolves.toBeUndefined();
  });

  it('内容没变就不通知、不重复落盘（轮询时每几秒会来记一次同样的东西）', async () => {
    let writes = 0;
    const g = { read: async () => null, write: async () => { writes += 1; } };
    const m = new WriterMemory(g);
    await m.ready();
    let n = 0;
    m.subscribe(() => { n += 1; });
    m.patchSave(ctx, { chapterCount: 2, status: 'choose' });
    await m.flush();
    m.patchSave(ctx, { chapterCount: 2, status: 'choose' });
    m.patchSave(ctx, { chapterCount: 2 });
    await m.flush();
    expect(n).toBe(1);
    expect(writes).toBe(2); // 第二次 flush 是显式调用的；重复的 patch 本身没有再安排落盘
  });

  it('变化时通知订阅者', async () => {
    const m = new WriterMemory(new InMemorySettingsGateway());
    await m.ready();
    let n = 0;
    const off = m.subscribe(() => { n += 1; });
    m.patchSave(ctx, { openedAt: 1 });
    off();
    m.patchSave(ctx, { openedAt: 2 });
    expect(n).toBe(1);
    await m.flush();
  });
});
