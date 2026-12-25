import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import type { Character, Relation } from '../../lib/ai/codex';
import { resolveTheme } from '../../lib/settings/styles';
import { clip, EgoGraph } from '../EgoGraph';

function char(over: Partial<Character>): Character {
  return { name: 'X', aliases: [], identity: [], groups: [], firstChapterIdx: 0, ...over };
}

const theme = resolveTheme('dark');

describe('EgoGraph', () => {
  const characters = [char({ name: '张三' }), char({ name: '李四' })];
  const relations: Relation[] = [{ from: '张三', to: '李四', kind: '师徒', idx: 1 }];
  const props = { focalName: '张三', characters, relations, width: 300, height: 240, theme };

  it('renders a node for the focal character and its direct relation', () => {
    const { getByTestId } = render(<EgoGraph {...props} onSelectCharacter={jest.fn()} />);
    expect(getByTestId('ego-node-张三')).toBeTruthy();
    expect(getByTestId('ego-node-李四')).toBeTruthy();
  });

  it('renders one edge per neighbor, labelled with the relation kind', () => {
    const { getByTestId } = render(<EgoGraph {...props} onSelectCharacter={jest.fn()} />);
    expect(getByTestId('ego-edge-李四')).toBeTruthy();
  });

  it('merges two relations with the same neighbor into one node and one joined label (no duplicate keys)', () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const rels: Relation[] = [...relations, { from: '李四', to: '张三', kind: '仇敌', idx: 2 }];
    const { getAllByTestId } = render(<EgoGraph {...props} relations={rels} onSelectCharacter={jest.fn()} />);
    expect(getAllByTestId('ego-node-李四')).toHaveLength(1);
    expect(getAllByTestId('ego-edge-李四')).toHaveLength(1);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('tapping a node calls onSelectCharacter with that name', () => {
    const onSelect = jest.fn();
    const { getByTestId } = render(<EgoGraph {...props} onSelectCharacter={onSelect} />);
    fireEvent.press(getByTestId('ego-node-李四'));
    expect(onSelect).toHaveBeenCalledWith('李四');
  });

  it('truncates long names and says how many neighbors are hidden past the cap', () => {
    const many = [char({ name: 'F' }), ...Array.from({ length: 10 }, (_, i) => char({ name: `很长很长的名字${i}` }))];
    const rels: Relation[] = many.slice(1).map((c, i) => ({ from: 'F', to: c.name, kind: '结盟', idx: i }));
    const { getByTestId } = render(
      <EgoGraph focalName="F" characters={many} relations={rels} width={300} height={260} theme={theme} onSelectCharacter={jest.fn()} />,
    );
    expect(getByTestId('ego-hidden-note')).toHaveTextContent('另有 2 人，见下方列表', { exact: false });
    expect(clip('很长很长的名字0', 5)).toBe('很长很长…');
    expect(clip('张三', 5)).toBe('张三');
  });
});
