import { DEFAULT_AI_CONFIG, type AiConfig } from '../../ai/config';
import { InMemoryChatStore, type ChatTurn } from '../../ai/chatThread';
import { InMemoryBookRepository, type BookRecord } from '../../import/repository';
import { DOSSIER_PROMPT_VERSION, dossierId, type Dossier } from '../../roleplay/dossier';
import { createMemoryRoleplayStore } from '../../roleplay/store';
import type { RoleplaySession, RoleplayTurn } from '../../roleplay/types';
import { DEFAULT_SETTINGS } from '../../settings/settings';
import type { WriterConfig } from '../../writer/config';
import { SNAPSHOT_SCHEMA, bookStats, buildSnapshot, scrubSecrets, type SnapshotAppInfo, type SnapshotSources } from '../snapshot';

const API_KEY = 'sk-live-1234567890abcdef';
const APP: SnapshotAppInfo = { version: '1.0.0 · OTA 2026-12-30 03:12', platform: 'ios', osVersion: '18.1', updateId: 'u-1', updateCreatedAt: 1, runtimeVersion: 'rv' };
const AI: AiConfig = { ...DEFAULT_AI_CONFIG, apiKey: API_KEY, model: 'deepseek-reasoner', enabled: true, consentAt: 5, autoSummarize: true };
const WRITER: WriterConfig = {
  servers: [
    { id: 'a', label: '家里（局域网）', url: 'http://192.168.50.139:3000' },
    { id: 't', label: '外面（隧道·自动）', url: 'https://x.opentunnel.xyz' },
  ],
  lastGoodId: 't',
};

function book(id: string, title: string): BookRecord {
  return {
    id, title, originalName: `${title}.txt`, encoding: 'gb18030', sizeBytes: 18_000_000, importedAt: 100,
    coverColor: '#E8D5B7', strategy: 'regex', normalizedPath: `/docs/books/${id}.txt`,
  };
}

function rpTurn(id: string, role: 'user' | 'assistant', text: string, over: Partial<RoleplayTurn> = {}): RoleplayTurn {
  return { id, role, kind: role === 'user' ? 'say' : 'reply', text, status: 'done', createdAt: 1, pos: { chapterIdx: 2, blockIdx: 3 }, ...over };
}

function rpSession(id: string, bookId: string, over: Partial<RoleplaySession> = {}): RoleplaySession {
  return {
    id, bookId, mode: 'chat', target: '阿岚', targetAliases: [], persona: { kind: 'book', name: '石九' }, quality: 'fast',
    createdAt: 10, updatedAt: 10, turns: [rpTurn('u1', 'user', '在吗'), rpTurn('a1', 'assistant', '在。你来做什么？')], at: { chapterIdx: 2, blockIdx: 3 }, ...over,
  };
}

function dossier(name: string): Dossier {
  const d = {
    name, focus: '', at: { chapterIdx: 2, blockIdx: 0 }, sections: { 性情: '要强' }, quotes: ['我不去。'], runs: [], partial: false,
    model: 'm', promptVersion: DOSSIER_PROMPT_VERSION, createdAt: 1,
  };
  return { ...d, id: dossierId(d) };
}

function chatTurn(id: string, role: ChatTurn['role'], text: string, over: Partial<ChatTurn> = {}): ChatTurn {
  return { id, role, kind: 'ask', text, chapterIdx: 3, createdAt: 7, status: 'done', ...over };
}

/** 一部读了一半、各种数据都有的书 + 一本刚导入什么都没有的书。 */
async function seeded(over: Partial<SnapshotSources> = {}) {
  const repo = new InMemoryBookRepository();
  const chatStore = new InMemoryChatStore();
  const roleplayStore = createMemoryRoleplayStore();

  await repo.addBook(book('b1', '长夜行'));
  await repo.addBook(book('b2', '新书'));
  await repo.addChapters('b1', [0, 1, 2, 3].map((index) => ({ bookId: 'b1', index, title: `第${index + 1}章`, level: 1 as const, byteStart: index * 10, byteEnd: index * 10 + 10 })));
  await repo.saveProgress({ bookId: 'b1', chapterIndex: 2, charOffset: 14, updatedAt: 900 });
  await repo.addBookmark({ id: 'bm1', bookId: 'b1', chapterIndex: 1, blockIndex: 4, snippet: '雨停了。', createdAt: 300 });
  await repo.addSession({ id: 's1', bookId: 'b1', startedAt: new Date(2026, 11, 29, 22, 0).getTime(), durationMs: 600_000 });
  await repo.addSession({ id: 's2', bookId: 'b1', startedAt: new Date(2026, 11, 30, 9, 0).getTime(), durationMs: 300_000 });
  await repo.addSession({ id: 's3', bookId: 'b1', startedAt: new Date(2026, 11, 30, 10, 0).getTime(), durationMs: 60_000 });
  await repo.putSummary({ bookId: 'b1', level: 0, idx: 1, model: 'm', promptVersion: 'p1', summary: '第二章小结', createdAt: 12 });
  await repo.putSummary({ bookId: 'b1', level: 0, idx: 0, model: 'm', promptVersion: 'p1', summary: '第一章小结', createdAt: 11 });
  await repo.putSummary({ bookId: 'b1', level: 1, idx: 0, model: 'm', promptVersion: 'p1', summary: '第一弧小结', createdAt: 13 });
  await repo.putCodex({ bookId: 'b1', coveredUptoIdx: 1, model: 'deepseek-chat', promptVersion: 'cx3', json: '{"characters":[{"name":"阿岚"}]}', updatedAt: 50 });

  await chatStore.save('b1', [chatTurn('q1', 'user', '阿岚是谁？'), chatTurn('a1', 'assistant', '她是石九的师姐。')]);
  await roleplayStore.saveSession(rpSession('rp1', 'b1'));
  await roleplayStore.saveSession(rpSession('rp2', 'b1', { mode: 'story', updatedAt: 20, turns: [rpTurn('p', 'user', '雨夜重逢', { kind: 'premise' }), rpTurn('s', 'assistant', '雨下了一夜。', { kind: 'prose', weigh: '先稳住他。' })] }));
  await roleplayStore.putDossier('b1', dossier('阿岚'));
  await roleplayStore.noteFurthest('b1', { chapterIdx: 3, blockIdx: 8 });
  await roleplayStore.savePrefs({ chatQuality: 'fast', storyQuality: 'fine' });

  const sources: SnapshotSources = {
    repo,
    chatStore,
    roleplayStore,
    readSettings: async () => ({ ...DEFAULT_SETTINGS }),
    readAiConfig: async () => ({ ...AI }),
    readWriterConfig: async () => WRITER,
    app: APP,
    ...over,
  };
  return { repo, chatStore, roleplayStore, sources };
}

describe('buildSnapshot', () => {
  it('设置：带阅读设置、AI 设置（没有 apiKey，只说填没填）、模型名、自动整理开关、版本、写作电脑地址', async () => {
    const { sources } = await seeded();
    const snap = await buildSnapshot(sources, 1234);
    expect(snap.schema).toBe(SNAPSHOT_SCHEMA);
    expect(snap.builtAt).toBe(1234);
    expect(snap.config.reader).toEqual(DEFAULT_SETTINGS);
    expect(snap.config.ai).toEqual({
      baseUrl: AI.baseUrl, model: 'deepseek-reasoner', enabled: true, consentAt: 5,
      recapEnabled: AI.recapEnabled, recapGapDays: AI.recapGapDays, autoSummarize: true, hasApiKey: true,
    });
    expect(snap.config.aiModel).toBe('deepseek-reasoner');
    expect(snap.config.autoSummarize).toBe(true);
    expect(snap.config.appVersion).toBe(APP.version);
    expect(snap.config.app).toEqual(APP);
    expect(snap.config.writer).toEqual({
      servers: [
        { label: '家里（局域网）', url: 'http://192.168.50.139:3000' },
        { label: '外面（隧道·自动）', url: 'https://x.opentunnel.xyz' },
      ],
      lastGoodUrl: 'https://x.opentunnel.xyz',
    });
    expect(snap.config.roleplayPrefs).toEqual({ chatQuality: 'fast', storyQuality: 'fine' });
    expect(snap.errors).toEqual([]);
  });

  it('整份快照里找不到 API key：字段没有，原文也没有', async () => {
    const { sources, chatStore } = await seeded();
    // key 混进了问书的报错详情（真出过这种事：上游把请求头回显在错误页里）
    await chatStore.save('b1', [
      chatTurn('q1', 'user', '阿岚是谁？'),
      chatTurn('a1', 'assistant', '', { status: 'error', errorText: '请求失败', errorDetail: `401 Authorization: Bearer ${API_KEY} rejected` }),
    ]);
    const snap = await buildSnapshot(sources);
    const text = JSON.stringify(snap);
    expect(text).not.toContain(API_KEY);
    expect(text).not.toMatch(/"apiKey"/i);
    expect(snap.books[0].chats[1].errorDetail).toBe('401 Authorization: Bearer *** rejected');
    expect(snap.config.ai?.hasApiKey).toBe(true);
  });

  it('没填 key：hasApiKey 为 false，正文里的普通文字不受影响', async () => {
    const { sources } = await seeded({ readAiConfig: async () => ({ ...AI, apiKey: '' }) });
    const snap = await buildSnapshot(sources);
    expect(snap.config.ai?.hasApiKey).toBe(false);
    expect(snap.books[0].chats[1].text).toBe('她是石九的师姐。');
  });

  it('一本书：基本信息、进度、最远读到哪、书签、读书时长', async () => {
    const { sources } = await seeded();
    const snap = await buildSnapshot(sources);
    const b = snap.books.find((x) => x.id === 'b1')!;
    expect(b.title).toBe('长夜行');
    expect(b.author).toBeNull();
    expect(b.chapterCount).toBe(4);
    expect(b.meta).toEqual({
      originalName: '长夜行.txt', encoding: 'gb18030', sizeBytes: 18_000_000, importedAt: 100,
      coverColor: '#E8D5B7', strategy: 'regex', normalizedPath: '/docs/books/b1.txt',
    });
    expect(b.progress).toEqual({ chapterIndex: 2, blockIndex: 14, updatedAt: 900 });
    expect(b.furthest).toEqual({ chapterIdx: 3, blockIdx: 8 });
    expect(b.bookmarks).toEqual([{ id: 'bm1', chapterIndex: 1, blockIndex: 4, snippet: '雨停了。', createdAt: 300 }]);
    expect(b.stats.totalMs).toBe(960_000);
    expect(b.stats.sessionCount).toBe(3);
    expect(b.stats.byDay).toEqual([
      { day: '2026-12-29', ms: 600_000 },
      { day: '2026-12-30', ms: 360_000 },
    ]);
  });

  it('一本书：图鉴、章小结 + 弧小结、问书对话', async () => {
    const { sources } = await seeded();
    const b = (await buildSnapshot(sources)).books.find((x) => x.id === 'b1')!;
    expect(b.codex).toEqual({ coveredUptoIdx: 1, model: 'deepseek-chat', promptVersion: 'cx3', updatedAt: 50, json: '{"characters":[{"name":"阿岚"}]}' });
    expect(b.summaries).toEqual([
      { level: 0, idx: 0, model: 'm', promptVersion: 'p1', summary: '第一章小结', createdAt: 11 },
      { level: 0, idx: 1, model: 'm', promptVersion: 'p1', summary: '第二章小结', createdAt: 12 },
      { level: 1, idx: 0, model: 'm', promptVersion: 'p1', summary: '第一弧小结', createdAt: 13 },
    ]);
    expect(b.chats.map((t) => [t.role, t.text])).toEqual([
      ['user', '阿岚是谁？'],
      ['assistant', '她是石九的师姐。'],
    ]);
  });

  it('一本书：入戏存档是完整内容（每一轮、算的账都在），还有人物小传和偏好', async () => {
    const { sources } = await seeded();
    const b = (await buildSnapshot(sources)).books.find((x) => x.id === 'b1')!;
    expect(b.roleplay.sessions.map((s) => s.id).sort()).toEqual(['rp1', 'rp2']);
    const story = b.roleplay.sessions.find((s) => s.id === 'rp2')!;
    expect(story.mode).toBe('story');
    expect(story.turns.map((t) => t.text)).toEqual(['雨夜重逢', '雨下了一夜。']);
    expect(story.turns[1].weigh).toBe('先稳住他。');
    expect(b.roleplay.dossiers.map((d) => [d.name, d.sections.性情, d.quotes])).toEqual([['阿岚', '要强', ['我不去。']]]);
    expect(b.roleplay.prefs).toEqual({ chatQuality: 'fast', storyQuality: 'fine' });
  });

  it('封面两个字段：有没有内置插画（按书名查）、手机本地已下载的封面版本号', async () => {
    const { repo, sources } = await seeded({ localCoverVersions: async () => new Map([['b1', 3]]) });
    await repo.addBook(book('b3', '凡人修仙传（精校版）'));
    const snap = await buildSnapshot(sources);
    const pick = (id: string) => {
      const b = snap.books.find((x) => x.id === id)!;
      return { hasBuiltinCover: b.hasBuiltinCover, coverVersion: b.coverVersion };
    };
    expect(pick('b1')).toEqual({ hasBuiltinCover: false, coverVersion: 3 });
    expect(pick('b2')).toEqual({ hasBuiltinCover: false, coverVersion: null });
    // 书名对得上内置插画：明确报 true，电脑不给它排队
    expect(pick('b3')).toEqual({ hasBuiltinCover: true, coverVersion: null });
    expect(snap.errors).toEqual([]);
  });

  it('封面字段：没接本地封面时版本号都是 null；读版本号出错只记一句，别的照常', async () => {
    const plain = await buildSnapshot((await seeded()).sources);
    expect(plain.books.map((b) => b.coverVersion)).toEqual([null, null]);
    expect(plain.books.every((b) => b.hasBuiltinCover === false)).toBe(true);

    const broken = await buildSnapshot((await seeded({ localCoverVersions: async () => { throw new Error('目录坏了'); } })).sources);
    expect(broken.books.map((b) => b.coverVersion)).toEqual([null, null]);
    expect(broken.errors.some((e) => e.startsWith('covers'))).toBe(true);
    expect(broken.books).toHaveLength(2);
  });

  it('什么都还没有的书：各块是空的，不是缺字段', async () => {
    const { sources } = await seeded();
    const b = (await buildSnapshot(sources)).books.find((x) => x.id === 'b2')!;
    expect(b).toMatchObject({
      chapterCount: 0, progress: null, furthest: null, bookmarks: [], codex: null, summaries: [], chats: [],
      stats: { totalMs: 0, sessionCount: 0, firstAt: null, lastAt: null, byDay: [] },
    });
    expect(b.roleplay.sessions).toEqual([]);
    expect(b.roleplay.dossiers).toEqual([]);
  });

  it('合计数对得上', async () => {
    const { sources } = await seeded();
    const snap = await buildSnapshot(sources);
    expect(snap.totals).toEqual({ books: 2, readingMs: 960_000, summaries: 3, chatTurns: 2, roleplaySessions: 2 });
  });

  it('不带书的正文：快照里没有章节目录，也不去读文件', async () => {
    const { sources } = await seeded();
    const snap = await buildSnapshot(sources);
    const text = JSON.stringify(snap);
    expect(text).not.toContain('byteStart');
    expect(text.length).toBeLessThan(20_000);
  });

  it('某一块读不出来：那一块给空、记进 errors，别的照常', async () => {
    const { sources, repo } = await seeded();
    const broken: SnapshotSources = {
      ...sources,
      repo: Object.assign(Object.create(repo) as InMemoryBookRepository, {
        getCodex: async () => {
          throw new Error('db locked');
        },
      }),
      readAiConfig: async () => {
        throw new Error('disk');
      },
    };
    const snap = await buildSnapshot(broken);
    const b = snap.books.find((x) => x.id === 'b1')!;
    expect(b.codex).toBeNull();
    expect(b.summaries).toHaveLength(3);
    expect(snap.config.ai).toBeNull();
    expect(snap.config.reader).toEqual(DEFAULT_SETTINGS);
    expect(snap.errors).toEqual(expect.arrayContaining(['config.ai: disk', 'books[b1].codex: db locked']));
  });

  it('书库读不出来：整份不推（抛错），不会推一份空书库把电脑上的盖掉', async () => {
    const { sources, repo } = await seeded();
    const broken: SnapshotSources = {
      ...sources,
      repo: Object.assign(Object.create(repo) as InMemoryBookRepository, {
        listBooks: async () => {
          throw new Error('db locked');
        },
      }),
    };
    await expect(buildSnapshot(broken)).rejects.toThrow(/书库没读出来/);
  });

  it('章数记在缓存里，下一次不再把章节目录读一遍', async () => {
    const { sources, repo } = await seeded();
    const spy = jest.spyOn(repo, 'getChapters');
    const cache = new Map<string, number>();
    await buildSnapshot({ ...sources, chapterCountCache: cache });
    expect(cache.get('b1')).toBe(4);
    spy.mockClear();
    const again = await buildSnapshot({ ...sources, chapterCountCache: cache });
    expect(spy.mock.calls.map((c) => c[0])).toEqual(['b2']); // 0 章的不记（可能还在导入）
    expect(again.books.find((x) => x.id === 'b1')!.chapterCount).toBe(4);
  });
});

describe('scrubSecrets', () => {
  it('名字像密钥的字段整个删掉，嵌在多深都删；「有没有」的布尔值留着', () => {
    const out = scrubSecrets({
      a: 1,
      apiKey: 'sk-x',
      nested: [{ api_key: 'k', Authorization: 'Bearer z', keep: 'v', accessToken: 't', password: 'p', clientSecret: 's' }],
      hasApiKey: true,
    });
    expect(out).toEqual({ a: 1, nested: [{ keep: 'v' }], hasApiKey: true });
  });

  it('字符串里出现的密钥原文换成 ***；太短的串不当密钥', () => {
    expect(scrubSecrets({ t: ['前 sk-abcdef-123 后', 'sk-abcdef-123sk-abcdef-123'] }, ['sk-abcdef-123'])).toEqual({ t: ['前 *** 后', '******'] });
    expect(scrubSecrets({ t: '他说了一句话' }, ['一句', '  '])).toEqual({ t: '他说了一句话' });
  });

  it('不改传进来的对象', () => {
    const input = { apiKey: 'x', list: [{ token: 'y' }] };
    scrubSecrets(input);
    expect(input).toEqual({ apiKey: 'x', list: [{ token: 'y' }] });
  });
});

describe('bookStats', () => {
  it('没有记录时全是空的', () => {
    expect(bookStats([])).toEqual({ totalMs: 0, sessionCount: 0, firstAt: null, lastAt: null, byDay: [] });
  });
});
