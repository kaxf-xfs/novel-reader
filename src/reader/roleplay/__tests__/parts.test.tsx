/** 入戏 · 纯函数和小零件：人物名单、阶段提示语、消息的切分、人物卡上的入口。 */
import { fireEvent, render } from '@testing-library/react-native';

import type { Character, Codex } from '../../../lib/ai/codex';
import { resolveTheme } from '../../../lib/settings/styles';
import { CodexCharacterCard } from '../../CodexCharacterCard';
import { replyParagraphs, splitActions } from '../ChatView';
import { bookPersona, orderedPeople, previewPeople, resolveTypedName, searchPeople, topPerson } from '../people';
import { DOSSIER_WAIT_DETAIL, WHOLE_WAIT_TEXT, stageLine } from '../stageText';
import { toSegments } from '../StoryView';
import type { RoleplayTurn } from '../../../lib/roleplay/types';

function person(name: string, events: number, aliases: string[] = []): Character {
  return {
    name,
    aliases: aliases.map((text) => ({ text, idx: 0 })),
    identity: [],
    groups: [],
    firstChapterIdx: 0,
    events: Array.from({ length: events }, (_, i) => ({ text: `事${i}`, idx: 0 })),
  };
}

const codex: Codex = {
  characters: [person('甲', 1), person('乙', 5, ['阿乙', '乙']), person('丙', 3), person('丁', 0)],
  terms: [],
  relations: [],
};

describe('人物名单', () => {
  it('本章出场的排前面，其余按重要度；最要紧的人不受出场影响', () => {
    const people = orderedPeople(codex, ['丁', '丙']);
    expect(people.map((p) => p.name)).toEqual(['丙', '丁', '乙', '甲']);
    expect(topPerson(people)?.name).toBe('乙');
    expect(topPerson(people, '乙')?.name).toBe('丙');
    expect(topPerson([])).toBeNull();
  });

  it('先露几个；选中的人不在里面就补上', () => {
    const people = orderedPeople(codex, []);
    expect(previewPeople(people, null, 2).map((p) => p.name)).toEqual(['乙', '丙']);
    expect(previewPeople(people, '丁', 2).map((p) => p.name)).toEqual(['乙', '丙', '丁']);
    expect(previewPeople(people, '不存在', 2)).toHaveLength(2);
  });

  it('搜名字或别名；手打的别名认成本人，带上别名去原文里找', () => {
    const people = orderedPeople(codex, []);
    expect(searchPeople(people, '阿乙').map((p) => p.name)).toEqual(['乙']);
    expect(searchPeople(people, '  ')).toHaveLength(4);
    expect(resolveTypedName(people, ' 阿乙 ')).toBe('乙');
    expect(resolveTypedName(people, '路人')).toBe('路人');
    expect(bookPersona(codex, '乙')).toEqual({ kind: 'book', name: '乙', aliases: ['阿乙'] });
    expect(bookPersona(codex, '路人')).toEqual({ kind: 'book', name: '路人' });
  });
});

describe('阶段提示语', () => {
  it('每个阶段一句；立传那句带上为什么要等', () => {
    expect(stageLine({ stage: { kind: 'dossier', who: '阿岚', step: 'scan' }, kind: 'chat', target: '阿岚' }).text).toBe('正在翻读过的章节，找写到阿岚的地方');
    expect(stageLine({ stage: { kind: 'dossier', who: '阿岚', step: 'write' }, kind: 'story', target: '阿岚' })).toEqual({ text: '正在给阿岚立小传', detail: DOSSIER_WAIT_DETAIL });
    expect(stageLine({ stage: { kind: 'thinking' }, kind: 'chat', target: '阿岚' }).text).toBe('阿岚在想怎么回你');
    expect(stageLine({ stage: { kind: 'thinking' }, kind: 'story', target: '阿岚' }).text).toBe('正在构思这一段');
    expect(stageLine({ stage: { kind: 'writing' }, kind: 'story', target: '阿岚', chars: 1234 }).text).toBe('正在写 · 1,234 字');
    expect(stageLine({ stage: { kind: 'cards' }, kind: 'story', target: '阿岚' }).text).toBe('正在想接下来能怎么走');
    expect(stageLine({ stage: { kind: 'thinking' }, kind: 'story', target: '阿岚', waitingWhole: true }).detail).toBe(WHOLE_WAIT_TEXT);
    expect(stageLine({ stage: null, kind: 'chat', target: '阿岚' }).text).toBe('正在准备');
  });
});

describe('消息的切分', () => {
  it('读者的话：括号里的是动作，全角半角都认；首尾相接等于原文', () => {
    const parts = splitActions('（把伞靠在门边）这么晚了(笑)，还没睡？');
    expect(parts).toEqual([
      { text: '（把伞靠在门边）', action: true },
      { text: '这么晚了', action: false },
      { text: '(笑)', action: true },
      { text: '，还没睡？', action: false },
    ]);
    expect(splitActions('没有括号')).toEqual([{ text: '没有括号', action: false }]);
    expect(splitActions('（没合上')).toEqual([{ text: '（没合上', action: false }]);
  });

  it('对方的回应：按换行分段，去掉缩进和 Markdown 星号', () => {
    expect(replyParagraphs('　　她抬起眼。\n\n“坐。”*她想*\n')).toEqual(['她抬起眼。', '“坐。”她想']);
    expect(replyParagraphs('  ')).toEqual([]);
  });

  it('番外按「读者的一步 + 正文」分段；只有读者那一步时正文为空', () => {
    const t = (id: string, role: RoleplayTurn['role']): RoleplayTurn => ({
      id, role, kind: role === 'user' ? 'custom' : 'prose', text: id, status: 'done', createdAt: 0, pos: { chapterIdx: 0, blockIdx: 0 },
    });
    const segs = toSegments([t('u1', 'user'), t('a1', 'assistant'), t('u2', 'user')]);
    expect(segs.map((s) => [s.user.id, s.prose?.id ?? null])).toEqual([['u1', 'a1'], ['u2', null]]);
  });
});

describe('人物卡上的「和 TA 入戏」', () => {
  const theme = resolveTheme('dark');
  const base = { characters: codex.characters, relations: [], theme, onBack: () => {}, onSelectCharacter: () => {} };

  it('不传回调就不显示；传了就在「问 AI」旁边，点了带出这个人的名字', () => {
    const none = render(<CodexCharacterCard {...base} character={codex.characters[1]} onAskAbout={() => {}} />);
    expect(none.queryByTestId('codex-roleplay')).toBeNull();
    expect(none.getByTestId('codex-ask-about')).toBeTruthy();
    none.unmount();

    const onRoleplay = jest.fn();
    const onAskAbout = jest.fn();
    const u = render(<CodexCharacterCard {...base} character={codex.characters[1]} onAskAbout={onAskAbout} onRoleplay={onRoleplay} />);
    expect(u.getByTestId('codex-ask-about')).toHaveTextContent('问 AI：乙');
    expect(u.getByTestId('codex-roleplay')).toHaveTextContent('和 TA 入戏');
    fireEvent.press(u.getByTestId('codex-roleplay'));
    expect(onRoleplay).toHaveBeenCalledWith('乙');
    expect(onAskAbout).not.toHaveBeenCalled();
  });
});
