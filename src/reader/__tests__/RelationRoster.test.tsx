import { fireEvent } from '@testing-library/react-native';
import React from 'react';

import type { Character, Relation } from '../../lib/ai/codex';
import { renderWithSettings } from '../../test-utils/render';
import { RelationRoster } from '../RelationRoster';

function char(over: Partial<Character>): Character {
  return { name: 'X', aliases: [], identity: [], groups: [], firstChapterIdx: 0, ...over };
}

describe('RelationRoster', () => {
  const characters = [
    char({ name: '张三', groups: [{ name: '青云门', idx: 1 }] }),
    char({ name: '李四', groups: [{ name: '青云门', idx: 1 }] }),
    char({ name: '赵六', groups: [{ name: '散修', idx: 1 }] }),
  ];
  const relations: Relation[] = [
    { from: '张三', to: '李四', kind: '师徒', idx: 2 },
    { from: '张三', to: '赵六', kind: '仇敌', idx: 3 },
  ];

  it('renders section headers for each group', () => {
    const { getByText } = renderWithSettings(
      <RelationRoster characters={characters} relations={relations} onSelectCharacter={jest.fn()} />,
    );
    expect(getByText('青云门')).toBeTruthy();
    expect(getByText('散修')).toBeTruthy();
  });

  it('renders each character name once', () => {
    const { getByText } = renderWithSettings(
      <RelationRoster characters={characters} relations={relations} onSelectCharacter={jest.fn()} />,
    );
    expect(getByText('张三')).toBeTruthy();
    expect(getByText('李四')).toBeTruthy();
    expect(getByText('赵六')).toBeTruthy();
  });

  it('renders a tappable chip for a non-tree/cross-group relation, and tapping it selects that character', () => {
    const onSelect = jest.fn();
    const { getByTestId } = renderWithSettings(
      <RelationRoster characters={characters} relations={relations} onSelectCharacter={onSelect} />,
    );
    fireEvent.press(getByTestId('roster-chip-张三-赵六-仇敌'));
    expect(onSelect).toHaveBeenCalledWith('赵六');
  });

  it('shows an empty-state sentence when there are no characters', () => {
    const { getByText } = renderWithSettings(<RelationRoster characters={[]} relations={[]} onSelectCharacter={jest.fn()} />);
    expect(getByText('还没有人物')).toBeTruthy();
  });

  it('puts larger groups first and shows chip text as "kind · name"', () => {
    const chars = [
      char({ name: 'a', groups: [{ name: '小门', idx: 1 }] }),
      char({ name: 'b', groups: [{ name: '大门', idx: 1 }] }),
      char({ name: 'c', groups: [{ name: '大门', idx: 1 }] }),
    ];
    const rels: Relation[] = [{ from: 'a', to: 'b', kind: '仇敌', idx: 1 }];
    const { getByTestId, getAllByText } = renderWithSettings(<RelationRoster characters={chars} relations={rels} onSelectCharacter={jest.fn()} />);
    expect(getByTestId('roster-chip-a-b-仇敌')).toHaveTextContent('仇敌 · b', { exact: false });
    expect(getAllByText(/^(大门|小门)$/).map((n) => n.props.children)).toEqual(['大门', '小门']);
  });

  it('shows at most 4 relation chips per person and says how many more there are (tapping it opens that person)', () => {
    const many = [
      char({ name: '主角' }),
      ...['甲', '乙', '丙', '丁', '戊', '己'].map((n) => char({ name: `路人${n}` })),
    ];
    const rels: Relation[] = ['甲', '乙', '丙', '丁', '戊', '己'].map((n, i) => ({ from: '主角', to: `路人${n}`, kind: '同伴', idx: i }));
    const onSelect = jest.fn();
    const { getAllByTestId, getByTestId, getByText } = renderWithSettings(
      <RelationRoster characters={many} relations={rels} onSelectCharacter={onSelect} />,
    );
    expect(getAllByTestId(/^roster-chip-主角-/)).toHaveLength(4);
    expect(getByTestId('roster-more-主角')).toHaveTextContent('还有 2 个');
    fireEvent.press(getByTestId('roster-more-主角'));
    expect(onSelect).toHaveBeenCalledWith('主角');
    // 没有势力的人归在一个说人话的分组名下，而不是一个孤零零的「散」字
    expect(getByText('未归属势力')).toBeTruthy();
  });
});
