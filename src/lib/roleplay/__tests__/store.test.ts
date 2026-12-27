import { DOSSIER_PROMPT_VERSION, type Dossier } from '../dossier';
import {
  DEFAULT_PREFS, MAX_SESSIONS, createGatewayRoleplayStore, createMemoryRoleplayStore, indexFileName, metaOf, sanitizePersona, sanitizePrefs,
  sanitizeSession, sanitizeTurns, sessionFileName,
} from '../store';
import type { RoleplaySession, RoleplayTurn } from '../types';

function turn(id: string, role: 'user' | 'assistant', text: string, over: Partial<RoleplayTurn> = {}): RoleplayTurn {
  return { id, role, kind: role === 'user' ? 'say' : 'reply', text, status: 'done', createdAt: 1, pos: { chapterIdx: 2, blockIdx: 3 }, ...over };
}

function session(id: string, over: Partial<RoleplaySession> = {}): RoleplaySession {
  return {
    id, bookId: 'b1', mode: 'chat', target: '阿岚', targetAliases: [], persona: { kind: 'book', name: '石九' }, quality: 'fast',
    createdAt: 10, updatedAt: 10, turns: [turn('u1', 'user', '在吗'), turn('a1', 'assistant', '在。  \n 你来做什么？')], ...over,
  };
}

function dossier(name: string, chapterIdx: number): Dossier {
  return {
    name, focus: '', at: { chapterIdx, blockIdx: 0 }, sections: { 性情: '要强' }, quotes: [], runs: [], partial: false,
    model: 'm', promptVersion: DOSSIER_PROMPT_VERSION, createdAt: 1,
  };
}

describe('sanitize', () => {
  it('上次没写完的那一轮按「停下了」算；坏条目和重复 id 丢掉', () => {
    const out = sanitizeTurns([
      turn('a', 'assistant', '半截', { status: 'streaming' }),
      { id: 'b', role: 'system', text: 'x' },
      turn('a', 'user', '重复'),
      { id: 'c', role: 'user', text: 5 },
      turn('d', 'assistant', '好', { cards: [{ title: '甲', desc: '乙' }, { title: '' } as never], summary: ' 梗概 ', cutOff: true }),
    ]);
    expect(out.map((t) => t.id)).toEqual(['a', 'd']);
    expect(out[0].status).toBe('stopped');
    expect(out[1].cards).toEqual([{ title: '甲', desc: '乙' }]);
    expect(out[1].summary).toBe('梗概');
    expect(out[1].cutOff).toBe(true);
    expect(sanitizeTurns('nope')).toEqual([]);
  });

  it('存档缺要紧字段就不认；缺省字段补默认', () => {
    expect(sanitizeSession({ id: 's', target: '阿岚' })).toBeNull();
    expect(sanitizeSession({ id: 's', persona: { name: '石九' } })).toBeNull();
    const s = sanitizeSession({ id: 's', target: ' 阿岚 ', persona: { name: '石九' }, mode: 'story', turns: 'x' });
    expect(s).toMatchObject({ id: 's', target: '阿岚', mode: 'story', quality: DEFAULT_PREFS.storyQuality, turns: [] });
    expect(sanitizePersona({ kind: 'custom', name: ' 老马 ', note: ' 伙夫 ', aliases: ['马叔', ''] })).toEqual({ kind: 'custom', name: '老马', note: '伙夫', aliases: ['马叔'] });
    expect(sanitizePersona({ name: '' })).toBeNull();
  });

  it('偏好：认不出的值回到默认', () => {
    expect(sanitizePrefs({ chatQuality: 'fine', storyQuality: 'turbo', lastPersona: { name: '石九' } })).toEqual({
      chatQuality: 'fine', storyQuality: DEFAULT_PREFS.storyQuality, lastPersona: { kind: 'book', name: '石九' },
    });
    expect(sanitizePrefs(null)).toEqual(DEFAULT_PREFS);
  });

  it('metaOf：轮数只数模型写成的；预览取最后一轮的开头', () => {
    const m = metaOf(session('s1'));
    expect(m).toMatchObject({ id: 's1', rounds: 1, preview: '在。 你来做什么？', at: { chapterIdx: 2, blockIdx: 3 } });
  });
});

describe('存档的存取', () => {
  it('存 → 列表里有 → 取回来一样；再存一次列表不重复，按最近更新排', async () => {
    const store = createMemoryRoleplayStore();
    await store.saveSession(session('s1'));
    await store.saveSession(session('s2', { updatedAt: 20, mode: 'story' }));
    await store.saveSession(session('s1', { updatedAt: 30 }));
    const list = await store.listSessions('b1');
    expect(list.map((m) => m.id)).toEqual(['s1', 's2']);
    expect((await store.loadSession('b1', 's1'))?.turns).toHaveLength(2);
    expect(await store.listSessions('other-book')).toEqual([]);
  });

  it('写到一半的那一轮不落成「正在写」，空的占位不存', async () => {
    const store = createMemoryRoleplayStore();
    await store.saveSession(session('s1', { turns: [turn('u1', 'user', '在吗'), turn('a1', 'assistant', '', { status: 'streaming' })] }));
    expect((await store.loadSession('b1', 's1'))?.turns.map((t) => t.id)).toEqual(['u1']);
    await store.saveSession(session('s1', { turns: [turn('u1', 'user', '在吗'), turn('a1', 'assistant', '半截', { status: 'streaming' })] }));
    expect((await store.loadSession('b1', 's1'))?.turns[1]).toMatchObject({ text: '半截', status: 'stopped' });
  });

  it('删除：列表里没有了，也取不回来', async () => {
    const store = createMemoryRoleplayStore();
    await store.saveSession(session('s1'));
    await store.deleteSession('b1', 's1');
    expect(await store.listSessions('b1')).toEqual([]);
    expect(await store.loadSession('b1', 's1')).toBeNull();
  });

  it('连着存好几次不会互相盖掉（列表的读改写排队做）', async () => {
    const store = createMemoryRoleplayStore();
    await Promise.all(['a', 'b', 'c', 'd'].map((id, i) => store.saveSession(session(id, { updatedAt: i }))));
    expect((await store.listSessions('b1')).map((m) => m.id).sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('每本书的存档有上限：超出丢最久没动的', async () => {
    const store = createMemoryRoleplayStore();
    for (let i = 0; i < MAX_SESSIONS + 2; i++) await store.saveSession(session(`s${i}`, { updatedAt: i }));
    const list = await store.listSessions('b1');
    expect(list).toHaveLength(MAX_SESSIONS);
    expect(list.some((m) => m.id === 's0')).toBe(false);
    expect(await store.loadSession('b1', 's0')).toBeNull();
  });

  it('列表这次没读成（磁盘出错）：不拿空列表去覆盖，别的存档还列得出来', async () => {
    const files = new Map<string, string>();
    let failIndexRead = false;
    const store = createGatewayRoleplayStore((fileName) => ({
      async read() {
        if (failIndexRead && fileName.startsWith('rp-index-')) throw new Error('disk');
        if (failIndexRead && fileName.startsWith('rp-dossier-')) throw new Error('disk');
        return files.get(fileName) ?? null;
      },
      async write(json: string) {
        files.set(fileName, json);
      },
    }));
    await store.saveSession(session('s1', { updatedAt: 1 }));
    await store.saveSession(session('s2', { updatedAt: 2 }));
    await store.putDossier('b1', dossier('阿岚', 1));
    failIndexRead = true;
    await store.saveSession(session('s3', { updatedAt: 3 }));
    await store.putDossier('b1', dossier('石九', 1));
    failIndexRead = false;
    expect((await store.listSessions('b1')).map((m) => m.id).sort()).toEqual(['s1', 's2']);
    expect((await store.loadSession('b1', 's3'))?.id).toBe('s3'); // 这一档本身存下了
    expect((await store.loadDossiers('b1')).map((d) => d.name)).toEqual(['阿岚']);
    await store.saveSession(session('s3', { updatedAt: 4 }));
    expect((await store.listSessions('b1')).map((m) => m.id)).toEqual(['s3', 's2', 's1']);
  });

  it('文件名只留安全字符；读写出错不抛', async () => {
    expect(indexFileName('a/b:c')).toBe('rp-index-a_b_c.json');
    expect(sessionFileName('b 1', 's#1')).toBe('rp-s-b_1-s_1.json');
    const broken = createGatewayRoleplayStore(() => ({
      async read() { throw new Error('disk'); },
      async write() { throw new Error('disk'); },
    }));
    await expect(broken.saveSession(session('s1'))).resolves.toBeUndefined();
    expect(await broken.listSessions('b1')).toEqual([]);
    expect(await broken.loadPrefs()).toEqual(DEFAULT_PREFS);
  });
});

describe('小传和偏好', () => {
  it('两份小传并着放进去，谁也不盖掉谁', async () => {
    const store = createMemoryRoleplayStore();
    await Promise.all([store.putDossier('b1', dossier('阿岚', 1)), store.putDossier('b1', dossier('石九', 1))]);
    expect((await store.loadDossiers('b1')).map((d) => d.name).sort()).toEqual(['石九', '阿岚']);
    await store.putDossier('b1', dossier('阿岚', 4));
    expect((await store.loadDossiers('b1')).filter((d) => d.name === '阿岚').map((d) => d.at.chapterIdx)).toEqual([1, 4]);
  });

  it('偏好存取', async () => {
    const store = createMemoryRoleplayStore();
    expect(await store.loadPrefs()).toEqual(DEFAULT_PREFS);
    await store.savePrefs({ chatQuality: 'fine', storyQuality: 'fast', lastPersona: { kind: 'custom', name: '老马', note: '伙夫' } });
    expect(await store.loadPrefs()).toEqual({ chatQuality: 'fine', storyQuality: 'fast', lastPersona: { kind: 'custom', name: '老马', note: '伙夫' } });
  });
});
