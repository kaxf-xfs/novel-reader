import { InMemoryChatStore } from '../../ai/chatThread';
import { InMemoryBookRepository } from '../../import/repository';
import { createMemoryRoleplayStore } from '../../roleplay/store';
import { InMemorySettingsGateway } from '../../settings/store';
import {
  CHAT_WRITE_METHODS, GATEWAY_WRITE_METHODS, REPO_WRITE_METHODS, ROLEPLAY_WRITE_METHODS, notifyDataChanged, notifyOnWrite, onDataChanged,
} from '../dataChanged';

describe('notifyOnWrite', () => {
  it('书库：存进度、整理完图鉴、写小结、加书签都会喊一声；读不喊', async () => {
    const seen: string[] = [];
    const repo = notifyOnWrite(new InMemoryBookRepository(), REPO_WRITE_METHODS, 'repo', (r) => seen.push(r));

    await repo.listBooks();
    await repo.getProgress('b1');
    await repo.getCodex('b1');
    expect(seen).toEqual([]);

    await repo.saveProgress({ bookId: 'b1', chapterIndex: 1, charOffset: 2, updatedAt: 3 });
    await repo.putCodex({ bookId: 'b1', coveredUptoIdx: 0, model: 'm', promptVersion: 'p', json: '{}', updatedAt: 1 });
    await repo.putSummary({ bookId: 'b1', level: 0, idx: 0, model: 'm', promptVersion: 'p', summary: 's', createdAt: 1 });
    await repo.addBookmark({ id: 'bm', bookId: 'b1', chapterIndex: 0, blockIndex: 0, snippet: '', createdAt: 1 });
    expect(seen).toEqual(['repo:saveProgress', 'repo:putCodex', 'repo:putSummary', 'repo:addBookmark']);

    // 包了一层，数据照常写进去、读得出来
    expect(await repo.getProgress('b1')).toMatchObject({ chapterIndex: 1, charOffset: 2 });
    expect((await repo.getCodex('b1'))?.json).toBe('{}');
  });

  it('问书对话：收到回答存盘时喊；入戏：存档、小传、最远位置、偏好变了都喊', async () => {
    const seen: string[] = [];
    const push = (r: string) => seen.push(r);
    const chat = notifyOnWrite(new InMemoryChatStore(), CHAT_WRITE_METHODS, 'chat', push);
    const roleplay = notifyOnWrite(createMemoryRoleplayStore(), ROLEPLAY_WRITE_METHODS, 'roleplay', push);

    await chat.load('b1');
    await chat.save('b1', []);
    await roleplay.listSessions('b1');
    await roleplay.loadPrefs();
    await roleplay.savePrefs({ chatQuality: 'fast', storyQuality: 'fast' });
    await roleplay.noteFurthest('b1', { chapterIdx: 1, blockIdx: 2 });
    await roleplay.deleteSession('b1', 'x');
    expect(seen).toEqual(['chat:save', 'roleplay:savePrefs', 'roleplay:noteFurthest', 'roleplay:deleteSession']);
    expect(await roleplay.loadFurthest('b1')).toEqual({ chapterIdx: 1, blockIdx: 2 });
  });

  it('设置文件：写了才喊', async () => {
    const seen: string[] = [];
    const gw = notifyOnWrite(new InMemorySettingsGateway(), GATEWAY_WRITE_METHODS, 'settings', (r) => seen.push(r));
    expect(await gw.read()).toBeNull();
    await gw.write('{"a":1}');
    expect(seen).toEqual(['settings:write']);
    expect(await gw.read()).toBe('{"a":1}');
  });

  it('写失败不喊，错照常抛给调用方', async () => {
    const seen: string[] = [];
    const target = {
      async write(_: string): Promise<void> {
        throw new Error('disk full');
      },
    };
    const gw = notifyOnWrite(target, ['write'], 'settings', (r) => seen.push(r));
    await expect(gw.write('x')).rejects.toThrow('disk full');
    expect(seen).toEqual([]);
  });

  it('听的人出错不影响写', async () => {
    const gw = notifyOnWrite(new InMemorySettingsGateway(), GATEWAY_WRITE_METHODS, 'settings', () => {
      throw new Error('listener');
    });
    await expect(gw.write('ok')).resolves.toBeUndefined();
    expect(await gw.read()).toBe('ok');
  });
});

describe('onDataChanged', () => {
  it('默认的通知走全局总线；取消订阅后收不到', async () => {
    const seen: string[] = [];
    const off = onDataChanged((r) => seen.push(r));
    const gw = notifyOnWrite(new InMemorySettingsGateway(), GATEWAY_WRITE_METHODS, 'ai-config');
    await gw.write('1');
    notifyDataChanged('manual');
    off();
    await gw.write('2');
    expect(seen).toEqual(['ai-config:write', 'manual']);
  });

  it('一个听的人出错，别的照样收到', () => {
    const seen: string[] = [];
    const offA = onDataChanged(() => {
      throw new Error('a');
    });
    const offB = onDataChanged((r) => seen.push(r));
    expect(() => notifyDataChanged('x')).not.toThrow();
    expect(seen).toEqual(['x']);
    offA();
    offB();
  });
});
