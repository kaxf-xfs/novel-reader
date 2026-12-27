/** 问书对话线：信任边界、持久化、带历史时的防剧透过滤。 */
import type { SettingsGateway } from '../../settings/store';
import {
  InMemoryChatStore, MAX_TURNS, chatFileName, createGatewayChatStore, historyForRequest, newTurnId, sanitizeTurns,
  type ChatTurn,
} from '../chatThread';

const turn = (over: Partial<ChatTurn>): ChatTurn => ({
  id: newTurnId(), role: 'user', kind: 'ask', text: 'q', chapterIdx: 5, createdAt: 1, status: 'done', ...over,
});

class MemGateway implements SettingsGateway {
  data: string | null = null;
  async read() { return this.data; }
  async write(json: string) { this.data = json; }
}

describe('sanitizeTurns', () => {
  it('never throws and drops garbage', () => {
    expect(sanitizeTurns(null)).toEqual([]);
    expect(sanitizeTurns('x')).toEqual([]);
    expect(sanitizeTurns([null, 1, {}, { id: 'a', role: 'nope', text: '' }, { id: 'b', role: 'user', text: 5 }])).toEqual([]);
  });

  it('normalizes fields, de-dupes ids and turns a stale streaming answer into stopped', () => {
    const out = sanitizeTurns([
      { id: 'a', role: 'user', text: '问', kind: 'ask', chapterIdx: 3.7, createdAt: 9, status: 'done' },
      { id: 'a', role: 'user', text: '重复', status: 'done' },
      { id: 'b', role: 'assistant', text: '半句', kind: 'weird', chapterIdx: -2, status: 'streaming', coverage: 'partial', missingChapters: 40.9 },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ id: 'a', chapterIdx: 3, status: 'done' });
    expect(out[1]).toMatchObject({ id: 'b', kind: 'ask', chapterIdx: 0, status: 'stopped', coverage: 'partial', missingChapters: 40 });
  });

  it('keeps a string errorDetail (capped) and drops a non-string one', () => {
    const out = sanitizeTurns([
      { id: 'e1', role: 'assistant', text: '', status: 'error', errorText: '出错', errorDetail: 'HTTP 200 · ' + 'x'.repeat(2000) },
      { id: 'e2', role: 'assistant', text: '', status: 'error', errorText: '出错', errorDetail: 42 },
    ]);
    expect(out[0].errorDetail?.startsWith('HTTP 200')).toBe(true);
    expect(out[0].errorDetail?.length).toBe(1000);
    expect(out[1].errorDetail).toBeUndefined();
  });

  it('keeps only the most recent MAX_TURNS', () => {
    const many = Array.from({ length: MAX_TURNS + 7 }, (_, i) => turn({ id: `t${i}` }));
    const out = sanitizeTurns(many);
    expect(out).toHaveLength(MAX_TURNS);
    expect(out[0].id).toBe('t7');
  });
});

describe('chat stores', () => {
  it('chatFileName is filesystem-safe and per-book', () => {
    expect(chatFileName('book_1-A')).toBe('ai-chat-book_1-A.json');
    expect(chatFileName('../../etc/passwd')).toBe('ai-chat-______etc_passwd.json');
    expect(chatFileName('')).toBe('ai-chat-book.json');
  });

  it('round-trips through a gateway, one file per book', async () => {
    const files = new Map<string, MemGateway>();
    const store = createGatewayChatStore((name) => {
      if (!files.has(name)) files.set(name, new MemGateway());
      return files.get(name)!;
    });
    const a = [turn({ id: 'q1', text: '韩立是谁' }), turn({ id: 'a1', role: 'assistant', text: '主角' })];
    await store.save('book-a', a);
    await store.save('book-b', [turn({ id: 'q2', text: '别的书' })]);
    expect((await store.load('book-a')).map((t) => t.text)).toEqual(['韩立是谁', '主角']);
    expect((await store.load('book-b')).map((t) => t.text)).toEqual(['别的书']);
    expect(await store.load('book-c')).toEqual([]);
  });

  it('does not persist an empty in-flight answer placeholder', async () => {
    const gw = new MemGateway();
    const store = createGatewayChatStore(() => gw);
    await store.save('b', [turn({ id: 'q' }), turn({ id: 'a', role: 'assistant', text: '', status: 'streaming' })]);
    expect((await store.load('b')).map((t) => t.id)).toEqual(['q']);
  });

  it('swallows read/write failures and corrupt files', async () => {
    const broken: SettingsGateway = {
      read: async () => { throw new Error('disk'); },
      write: async () => { throw new Error('disk'); },
    };
    const store = createGatewayChatStore(() => broken);
    await expect(store.load('b')).resolves.toEqual([]);
    await expect(store.save('b', [turn({})])).resolves.toBeUndefined();
    const corrupt = new MemGateway();
    corrupt.data = '{not json';
    await expect(createGatewayChatStore(() => corrupt).load('b')).resolves.toEqual([]);
  });

  it('InMemoryChatStore isolates books', async () => {
    const s = new InMemoryChatStore();
    await s.save('a', [turn({ id: 'x' })]);
    expect(await s.load('a')).toHaveLength(1);
    expect(await s.load('b')).toEqual([]);
  });
});

describe('historyForRequest', () => {
  const pair = (n: number, chapterIdx: number, over: Partial<ChatTurn> = {}): ChatTurn[] => [
    turn({ id: `q${n}`, text: `问${n}`, chapterIdx }),
    turn({ id: `a${n}`, role: 'assistant', text: `答${n}`, chapterIdx, ...over }),
  ];

  it('returns the latest finished ask pairs, oldest → newest, capped', () => {
    const turns = [...pair(1, 5), ...pair(2, 5), ...pair(3, 6), ...pair(4, 6)];
    expect(historyForRequest(turns, 10)).toEqual([
      { question: '问2', answer: '答2' },
      { question: '问3', answer: '答3' },
      { question: '问4', answer: '答4' },
    ]);
  });

  it('skips failed / stopped / empty answers, recaps and notices', () => {
    const turns = [
      ...pair(1, 5, { status: 'error' }),
      ...pair(2, 5, { status: 'stopped' }),
      ...pair(3, 5, { text: '  ' }),
      turn({ id: 'r', kind: 'recap', text: '前情提要' }),
      turn({ id: 'ra', role: 'assistant', kind: 'recap', text: '提要内容' }),
      turn({ id: 'n', role: 'notice', kind: 'backfill', text: '已整理' }),
      ...pair(4, 5),
    ];
    expect(historyForRequest(turns, 10)).toEqual([{ question: '问4', answer: '答4' }]);
  });

  it('SPOILER GUARD: never carries a Q&A from a later reading position back to an earlier one', () => {
    const turns = [...pair(1, 3), ...pair(2, 120), ...pair(3, 8)];
    // 读者往回翻到第 10 章重读：在第 120 章聊过的内容不能再喂给模型
    expect(historyForRequest(turns, 10)).toEqual([
      { question: '问1', answer: '答1' },
      { question: '问3', answer: '答3' },
    ]);
  });

  it('excludes the pair being (re)generated via beforeTurnId', () => {
    const turns = [...pair(1, 5), ...pair(2, 5)];
    expect(historyForRequest(turns, 10, 'q2')).toEqual([{ question: '问1', answer: '答1' }]);
  });
});
