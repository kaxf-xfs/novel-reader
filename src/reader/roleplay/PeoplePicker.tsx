/**
 * 入戏：挑一个书里的人。先露最要紧的几个名字（本章出场的在前），其余收进「全部人物」，
 * 展开后能搜；最后跟着调用方给的额外选项（「输入名字」「自己设一个」）。
 *
 * 展开是原地展开，不另开浮层：选人是这一页的主线，少一层弹窗就少按一次。
 */
import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { IconName } from '../../writer/icons';
import { space } from '../../writer/theme';
import { Field, usePalette } from '../../writer/ui';
import { animateLayout } from '../../writer/story/parts';
import { PickChip } from './parts';
import { PEOPLE_PREVIEW, previewPeople, searchPeople, type PersonOption } from './people';

export interface PickerExtra {
  key: string;
  label: string;
  icon?: IconName;
  selected: boolean;
  onPress: () => void;
}

interface PeoplePickerProps {
  /** testID 前缀：`${id}-chip-<名字>`、`${id}-all`、`${id}-search`、`${id}-extra-<key>`。 */
  id: string;
  people: PersonOption[];
  /** 选中的人；没有选中书里的人（比如正在手动输入）传 null。 */
  selected: string | null;
  onSelect: (name: string) => void;
  extras?: PickerExtra[];
  /** 先露出来几个（默认 PEOPLE_PREVIEW）。 */
  preview?: number;
}

export function PeoplePicker({ id, people, selected, onSelect, extras = [], preview = PEOPLE_PREVIEW }: PeoplePickerProps) {
  const p = usePalette();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  // 只多出一两个时不折叠：「还有 1 人」不如直接露出来
  const foldable = people.length > preview + 2;
  const expanded = foldable && open;
  const shown = useMemo(() => {
    if (!foldable) return people;
    return expanded ? searchPeople(people, query) : previewPeople(people, selected, preview);
  }, [foldable, expanded, people, query, selected, preview]);

  const toggle = () => {
    animateLayout();
    setOpen((o) => !o);
    setQuery('');
  };
  // 在「全部人物」里选了人就收起：选中的那个会补在前面几个名字后面，一眼看得到
  const pick = (name: string) => {
    if (expanded) toggle();
    onSelect(name);
  };

  return (
    <View>
      {expanded && (
        <Field
          value={query}
          onChangeText={setQuery}
          placeholder={`在 ${people.length} 个人物里找（名字或别名）`}
          autoCorrect={false}
          clearButtonMode="while-editing"
          returnKeyType="search"
          style={styles.search}
          testID={`${id}-search`}
        />
      )}
      <View style={styles.wrap}>
        {shown.map((person) => (
          <PickChip
            key={person.name}
            label={person.name}
            selected={person.name === selected}
            onPress={() => pick(person.name)}
            testID={`${id}-chip-${person.name}`}
          />
        ))}
        {expanded && shown.length === 0 && (
          <Text style={[styles.none, { color: p.muted }]} testID={`${id}-none`}>
            没有叫这个名字的人。可以用下面的「输入名字」直接写。
          </Text>
        )}
        {foldable && (
          <PickChip
            label={expanded ? '收起' : `全部 ${people.length} 人`}
            icon={expanded ? 'chevronUp' : 'search'}
            quiet
            onPress={toggle}
            testID={`${id}-all`}
          />
        )}
        {extras.map((x) => (
          <PickChip key={x.key} label={x.label} icon={x.icon} quiet selected={x.selected} onPress={x.onPress} testID={`${id}-extra-${x.key}`} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  search: { marginBottom: space.md },
  none: { fontSize: 13.5, lineHeight: 20, paddingVertical: 8, width: '100%' },
});
