import { DOSSIER_PROMPT_VERSION, dossierId, type Dossier } from '../dossier';
import {
  DEFAULT_PREFS, MAX_SESSIONS, createGatewayRoleplayStore, createMemoryRoleplayStore, dossierFileName, dossierIndexFileName, dossierItemFileName, indexFileName,
  metaOf, sanitizeIndex, sanitizePersona, sanitizePrefs, sanitizeSession, sanitizeTurns, sessionFileName,
} from '../store';
import type { RoleplaySession, RoleplayTurn } from '../types';

function turn(id: string, role: 'user' | 'assistant', text: string, over: Partial<RoleplayTurn> = {}): RoleplayTurn {
  return { id, role, kind: role === 'user' ? 'say' : 'reply', text, status: 'done', createdAt: 1, pos: { chapterIdx: 2, blockIdx: 3 }, ...over };
}

function session(id: string, over: Partial<RoleplaySession> = {}): RoleplaySession {
  return {
    id, bookId: 'b1', mode: 'chat', target: '阿岚', targetAliases: [], persona: { kind: 'book', name: '石九' }, quality: 'fast',
    createdAt: 10, updatedAt: 10, turns: [turn('u1', 'user', '在吗'), turn('a1', 'assistant', '在。  \n 你来做什么？')], at: { chapterIdx: 2, blockIdx: 3 }, ...over,
  };
}

function dossier(name: string, chapterIdx: number, over: Partial<Dossier> = {}): Dossier {
  const d = {
    name, focus: '', at: { chapterIdx, blockIdx: 0 }, sections: { 性情: '要强' }, quotes: [], runs: [], partial: false,
    model: 'm', promptVersion: DOSSIER_PROMPT_VERSION, createdAt: 1, ...over,
  };
  return { ...d, id: over.id ?? dossierId(d) };
}

/** 一个看得见文件的内存网关：能数写了哪些文件、让某些文件读失败。 */
function fileStore(opts: { failRead?: (fileName: string) => boolean } = {}) {
  const files = new Map<string, string>();
  const store = createGatewayRoleplayStore((fileName) => ({
    async read() {
      if (opts.failRead?.(fileName)) throw new Error('disk');
      return files.get(fileName) ?? null;
    },
    async write(json: string) {
      files.set(fileName, json);
    },
  }));
  /** 有内容的文件（删除 = 写成 null，不算）。 */
  const live = (prefix: string) => [...files.entries()].filter(([k, v]) => k.startsWith(prefix) && v !== 'null').map(([k]) => k);
  return { files, store, live };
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

  // 12-30 修法 B 上线：番外每段正文前替对方算的账跟着那一轮存，下一段算账、断了接着写都靠它。
  it('替对方算的账（weigh）跟着那一轮留下；空的、不是字符串的不留；旧存档没有它照旧', () => {
    const out = sanitizeTurns([
      turn('a', 'assistant', '正文一', { kind: 'prose', weigh: ' 先稳住他，再作计较。 ' }),
      turn('b', 'assistant', '正文二', { kind: 'prose', weigh: '   ' }),
      { ...turn('c', 'assistant', '正文三', { kind: 'prose' }), weigh: 5 },
      turn('d', 'assistant', '正文四', { kind: 'prose', summary: '梗概' }),
    ]);
    expect(out.map((t) => t.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(out[0].weigh).toBe('先稳住他，再作计较。');
    expect('weigh' in out[1]).toBe(false);
    expect('weigh' in out[2]).toBe(false);
    expect(out[3]).toEqual(turn('d', 'assistant', '正文四', { kind: 'prose', summary: '梗概' }));
  });

  it('带账的存档存下去再读回来，账还在', async () => {
    const { store } = fileStore();
    const s = session('s-weigh', {
      mode: 'story',
      turns: [turn('u1', 'user', '夜里，帐中', { kind: 'premise' }), turn('a1', 'assistant', '正文', { kind: 'prose', weigh: '先拖着，不当场应。' })],
    });
    await store.saveSession(s);
    const back = await store.loadSession('b1', 's-weigh');
    expect(back?.turns[1].weigh).toBe('先拖着，不当场应。');
    expect('weigh' in (back?.turns[0] ?? {})).toBe(false);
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
        if (failIndexRead && fileName.startsWith('rp-dx-')) throw new Error('disk');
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

describe('存档的时间点和它用的小传', () => {
  it('老版本的存档没有时间点：取最后一轮的位置；一轮都没有就是书的开头', () => {
    const { at: _at, ...legacy } = session('s1', {
      turns: [turn('u1', 'user', '在吗', { pos: { chapterIdx: 99, blockIdx: 4 } }), turn('a1', 'assistant', '在。', { pos: { chapterIdx: 1, blockIdx: 7 } })],
    });
    expect(sanitizeSession(legacy)?.at).toEqual({ chapterIdx: 1, blockIdx: 7 });
    expect(sanitizeSession({ ...legacy, turns: [] })?.at).toEqual({ chapterIdx: 0, blockIdx: 0 });
    // 时间点是坏的：也按老存档处理，不抛
    expect(sanitizeSession({ ...legacy, at: { chapterIdx: 'x' } })?.at).toEqual({ chapterIdx: 1, blockIdx: 7 });
    // 存了时间点的照用，不被最后一轮的位置带走；负数、小数收成合法值
    expect(sanitizeSession({ ...legacy, at: { chapterIdx: 30, blockIdx: 2 } })?.at).toEqual({ chapterIdx: 30, blockIdx: 2 });
    expect(sanitizeSession({ ...legacy, at: { chapterIdx: -3, blockIdx: 2.9 } })?.at).toEqual({ chapterIdx: 0, blockIdx: 2 });
  });

  it('小传的编号只认合法的；列表行带着时间点和在用的小传编号', () => {
    const s = sanitizeSession({ ...session('s1'), dossiers: { target: 'd1-abc', persona: '../etc', other: 'x' } });
    expect(s?.dossiers).toEqual({ target: 'd1-abc' });
    expect(sanitizeSession({ ...session('s1'), dossiers: 'nope' })?.dossiers).toBeUndefined();
    expect(sanitizeSession({ ...session('s1'), dossiers: { target: 3 } })?.dossiers).toBeUndefined();
    const meta = metaOf(session('s1', { at: { chapterIdx: 30, blockIdx: 2 }, dossiers: { target: 'd1-a', persona: 'd1-b' } }));
    expect(meta.at).toEqual({ chapterIdx: 30, blockIdx: 2 });
    expect(meta.dossierIds).toEqual(['d1-a', 'd1-b']);
    expect(metaOf(session('s2')).dossierIds).toEqual([]);
  });

  it('老版本的列表行没有小传编号：读回来是空的，时间点照旧（那时记的就是最后一轮的位置）', () => {
    const { dossierIds: _ids, ...legacyRow } = metaOf(session('s1'));
    const [row] = sanitizeIndex([legacyRow]);
    expect(row.dossierIds).toEqual([]);
    expect(row.at).toEqual({ chapterIdx: 2, blockIdx: 3 });
    expect(sanitizeIndex([{ ...legacyRow, dossierIds: ['ok-1', 5, 'bad id', 'ok-1'] }])[0].dossierIds).toEqual(['ok-1']);
  });

  it('存、读一个来回：时间点和小传编号都在', async () => {
    const store = createMemoryRoleplayStore();
    await store.saveSession(session('s1', { at: { chapterIdx: 30, blockIdx: 2 }, dossiers: { target: 'd1-a' } }));
    const back = await store.loadSession('b1', 's1');
    expect(back?.at).toEqual({ chapterIdx: 30, blockIdx: 2 });
    expect(back?.dossiers).toEqual({ target: 'd1-a' });
    expect((await store.listSessions('b1'))[0]).toMatchObject({ at: { chapterIdx: 30, blockIdx: 2 }, dossierIds: ['d1-a'] });
  });

  it('连着存两次（并发）：后一次的时间点和小传编号留下，列表里只有一行', async () => {
    const store = createMemoryRoleplayStore();
    await Promise.all([
      store.saveSession(session('s1', { updatedAt: 1, dossiers: { target: 'd1-a' } })),
      store.saveSession(session('s1', { updatedAt: 2, at: { chapterIdx: 9, blockIdx: 0 }, dossiers: { target: 'd1-b' } })),
    ]);
    const list = await store.listSessions('b1');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ at: { chapterIdx: 9, blockIdx: 0 }, dossierIds: ['d1-b'] });
  });
});

describe('小传：一份一个文件', () => {
  it('老版本整本书一个文件：第一次用到时拆开，一份不丢；老文件原样不动；只拆一次', async () => {
    const { files, store, live } = fileStore();
    const legacy = [dossier('阿岚', 1), dossier('阿岚', 4), dossier('石九', 1)].map(({ id: _id, ...rest }) => rest);
    files.set(dossierFileName('b1'), JSON.stringify(legacy));
    const metas = await store.listDossiers('b1');
    expect(metas.map((m) => `${m.name}@${m.at.chapterIdx}`).sort()).toEqual(['石九@1', '阿岚@1', '阿岚@4']);
    expect(live('rp-d-b1-')).toHaveLength(3);
    expect(files.get(dossierFileName('b1'))).toBe(JSON.stringify(legacy));
    expect((await store.loadDossier('b1', metas[0].id))?.sections).toEqual({ 性情: '要强' });
    // 老文件后来变了（退回老版本的 App 又写过）：不再重拆，不会把新索引盖掉
    files.set(dossierFileName('b1'), JSON.stringify([legacy[0]]));
    await store.putDossier('b1', dossier('老马', 2));
    expect((await store.listDossiers('b1')).map((m) => m.name).sort()).toEqual(['石九', '老马', '阿岚', '阿岚']);
  });

  it('老文件这次没读成：不建空索引（不然以后再也不拆了），下次读成了照样拆', async () => {
    let fail = true;
    const { files, store } = fileStore({ failRead: (n) => fail && n.startsWith('rp-dossier-') });
    files.set(dossierFileName('b1'), JSON.stringify([dossier('阿岚', 1)]));
    expect(await store.listDossiers('b1')).toEqual([]);
    await store.putDossier('b1', dossier('石九', 1)); // 没读成就不写
    expect(files.has(dossierIndexFileName('b1'))).toBe(false);
    fail = false;
    expect((await store.listDossiers('b1')).map((m) => m.name)).toEqual(['阿岚']);
  });

  it('拆老文件时有一份没写成：先不建索引，下次再拆，一份不丢', async () => {
    const files = new Map<string, string>();
    let failWrite = true;
    const store = createGatewayRoleplayStore((fileName) => ({
      async read() {
        return files.get(fileName) ?? null;
      },
      async write(json: string) {
        if (failWrite && fileName.startsWith('rp-d-b1-')) throw new Error('disk full');
        files.set(fileName, json);
      },
    }));
    files.set(dossierFileName('b1'), JSON.stringify([dossier('阿岚', 1), dossier('石九', 1)]));
    expect(await store.listDossiers('b1')).toEqual([]);
    expect(files.has(dossierIndexFileName('b1'))).toBe(false);
    failWrite = false;
    expect((await store.listDossiers('b1')).map((m) => m.name).sort()).toEqual(['石九', '阿岚']);
    expect(await store.loadDossiers('b1')).toHaveLength(2);
  });

  it('在很多位置立过都留着；存档用着的旧版小传不丢，没人用的旧版废档清掉（文件也清）', async () => {
    const { files, store, live } = fileStore();
    const oldPinned = dossier('阿岚', 2, { promptVersion: 'rp-d1' });
    const oldLoose = dossier('阿岚', 3, { promptVersion: 'rp-d1' });
    files.set(dossierFileName('b1'), JSON.stringify([oldPinned, oldLoose]));
    await store.saveSession(session('s1', { dossiers: { target: oldPinned.id } }));
    for (const c of [10, 20, 30, 40, 50]) await store.putDossier('b1', dossier('阿岚', c, { createdAt: c }));
    const metas = await store.listDossiers('b1');
    expect(metas.map((m) => m.at.chapterIdx).sort((a, b) => a - b)).toEqual([2, 10, 20, 30, 40, 50]);
    expect(await store.loadDossier('b1', oldPinned.id)).not.toBeNull();
    expect(await store.loadDossier('b1', oldLoose.id)).toBeNull();
    expect(files.get(dossierItemFileName('b1', oldLoose.id))).toBe('null');
    expect(live('rp-d-b1-')).toHaveLength(6);
    // 那一档删掉之后，它钉着的旧版小传下次清理时才走
    await store.deleteSession('b1', 's1');
    await store.putDossier('b1', dossier('阿岚', 60, { createdAt: 60 }));
    expect(await store.loadDossier('b1', oldPinned.id)).toBeNull();
  });

  it('存档列表这次没读成：不知道谁在用，一份都不清', async () => {
    let fail = false;
    const { files, store } = fileStore({ failRead: (n) => fail && n.startsWith('rp-index-') });
    const old = dossier('阿岚', 2, { promptVersion: 'rp-d1' });
    files.set(dossierFileName('b1'), JSON.stringify([old]));
    fail = true;
    await store.putDossier('b1', dossier('阿岚', 9));
    fail = false;
    expect((await store.listDossiers('b1')).map((m) => m.at.chapterIdx).sort()).toEqual([2, 9]);
  });

  it('索引里挂着、文件却没了 / 坏了：取不到，顺手从索引里摘掉；编号不合法的直接取不到', async () => {
    const { files, store } = fileStore();
    const a = dossier('阿岚', 1);
    const b = dossier('阿岚', 5, { createdAt: 5 });
    await store.putDossier('b1', a);
    await store.putDossier('b1', b);
    files.set(dossierItemFileName('b1', b.id), '{"坏的');
    expect(await store.loadDossier('b1', b.id)).toBeNull();
    expect((await store.listDossiers('b1')).map((m) => m.id)).toEqual([a.id]);
    expect(await store.loadDossier('b1', '../../x')).toBeNull();
    expect(await store.loadDossier('b1', 'no-such')).toBeNull();
    expect((await store.listDossiers('b1')).map((m) => m.id)).toEqual([a.id]);
  });

  it('很多份并着放进去，一份不少', async () => {
    const store = createMemoryRoleplayStore();
    await Promise.all(Array.from({ length: 12 }, (_, i) => store.putDossier('b1', dossier(i % 2 ? '阿岚' : '石九', i, { createdAt: i }))));
    expect(await store.listDossiers('b1')).toHaveLength(12);
    expect(await store.loadDossiers('b1')).toHaveLength(12);
  });

  it('两本书的小传互不相干', async () => {
    const store = createMemoryRoleplayStore();
    await store.putDossier('b1', dossier('阿岚', 1));
    expect(await store.listDossiers('b2')).toEqual([]);
  });
});

describe('读到过的最远的地方', () => {
  it('没记过是 null；只进不退；坏值不记', async () => {
    const store = createMemoryRoleplayStore();
    expect(await store.loadFurthest('b1')).toBeNull();
    await store.noteFurthest('b1', { chapterIdx: 30, blockIdx: 4 });
    await store.noteFurthest('b1', { chapterIdx: 2, blockIdx: 9 });
    expect(await store.loadFurthest('b1')).toEqual({ chapterIdx: 30, blockIdx: 4 });
    await store.noteFurthest('b1', { chapterIdx: 30, blockIdx: 5 });
    await store.noteFurthest('b1', { chapterIdx: Number.NaN, blockIdx: 0 });
    expect(await store.loadFurthest('b1')).toEqual({ chapterIdx: 30, blockIdx: 5 });
    expect(await store.loadFurthest('b2')).toBeNull();
  });

  it('并着记几次：留下最远的那个', async () => {
    const store = createMemoryRoleplayStore();
    await Promise.all([5, 80, 12, 79].map((c) => store.noteFurthest('b1', { chapterIdx: c, blockIdx: 0 })));
    expect(await store.loadFurthest('b1')).toEqual({ chapterIdx: 80, blockIdx: 0 });
  });

  it('原来记到哪这次没读成：不写（写了可能把它改小）', async () => {
    let fail = false;
    const { store } = fileStore({ failRead: (n) => fail && n.startsWith('rp-far-') });
    await store.noteFurthest('b1', { chapterIdx: 80, blockIdx: 0 });
    fail = true;
    await store.noteFurthest('b1', { chapterIdx: 3, blockIdx: 0 });
    fail = false;
    expect(await store.loadFurthest('b1')).toEqual({ chapterIdx: 80, blockIdx: 0 });
  });
});

describe('存档列表文件坏了的时候（复审 S1）', () => {
  it('被存档钉着的小传不能被清掉：列表解析不了 / 不是数组，都当「不知道谁在用」，只加不丢', async () => {
    for (const broken of ['[{"id":', '{"oops":1}', 'null']) {
      const { files, store } = fileStore();
      const pinned = dossier('阿岚', 2, { createdAt: 1 });
      const oldPinned = dossier('阿岚', 5, { promptVersion: 'rp-d1' });
      await store.putDossier('b1', pinned);
      await store.putDossier('b1', oldPinned);
      await store.saveSession(session('s1', { dossiers: { target: pinned.id, persona: oldPinned.id } }));
      // 列表写到一半被杀
      files.set(indexFileName('b1'), broken);
      // 同位置又立了一份（平时会把没人用的那份换掉）、再立一份别处的（平时会清旧版废档）
      await store.putDossier('b1', dossier('阿岚', 2, { createdAt: 9, sections: { 性情: '后来重立的' } }));
      await store.putDossier('b1', dossier('阿岚', 8, { createdAt: 10 }));
      expect(await store.loadDossier('b1', pinned.id)).not.toBeNull();
      expect(await store.loadDossier('b1', oldPinned.id)).not.toBeNull();
      // 存档本身还读得到，钉子还在
      expect((await store.loadSession('b1', 's1'))?.dossiers).toEqual({ target: pinned.id, persona: oldPinned.id });
    }
  });

  it('列表文件根本不在（这本书还没有存档）：照常清理没人用的', async () => {
    const { store } = fileStore();
    const loose = dossier('阿岚', 3, { promptVersion: 'rp-d1' });
    await store.putDossier('b1', loose);
    await store.putDossier('b1', dossier('阿岚', 9));
    expect(await store.loadDossier('b1', loose.id)).toBeNull();
  });
});
