/**
 * 入戏 · 番外段末的行动卡，和「自己写一句 / 修改这张卡」的输入浮层。
 * 样式照创作区的行动卡（src/writer/story/parts.tsx 的 ActionCards）：点一下展开全文并
 * 出现「写这一段」，再点收起；卡右上角有「修改」。
 */
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { cardToStep } from '../../lib/roleplay/prompts';
import type { ActionCard } from '../../lib/roleplay/types';
import { Icon } from '../../writer/icons';
import { animateLayout } from '../../writer/story/parts';
import { radius, space, type } from '../../writer/theme';
import { Button, Field, Sheet, Tap, usePalette } from '../../writer/ui';
import { InOverlay } from './layers';

interface StoryCardsProps {
  cards: ActionCard[];
  /** 照卡上写的往下写。 */
  onPick: (card: ActionCard) => void;
  /** 点了卡上的「修改」。 */
  onEdit: (card: ActionCard) => void;
  fontFamily?: string;
}

export function StoryCards({ cards, onPick, onEdit, fontFamily }: StoryCardsProps) {
  const p = usePalette();
  const [selected, setSelected] = useState<number | null>(null);
  // 换了一批卡：选中状态清掉
  const batch = cards.map((c) => `${c.title}\u0001${c.desc}`).join('\u0002');
  useEffect(() => setSelected(null), [batch]);

  return (
    <View style={styles.cards} testID="rp-cards">
      {cards.map((card, i) => {
        const on = selected === i;
        return (
          <Tap
            key={`${i}-${card.title}`}
            testID={`rp-card-${i}`}
            scale={on ? 1 : 0.985}
            onPress={() => {
              animateLayout();
              setSelected(on ? null : i);
            }}
            accessibilityState={{ selected: on }}
            accessibilityLabel={`${card.title}。${card.desc}`}
            style={[styles.card, { backgroundColor: on ? p.surfaceRaised : p.surface, borderColor: on ? p.accent : p.outline }]}
          >
            <View style={styles.cardHead}>
              <Text style={[styles.cardIndex, { color: p.faint }]}>{String(i + 1).padStart(2, '0')}</Text>
              <View style={styles.flex} />
              <Tap
                testID={`rp-card-edit-${i}`}
                onPress={() => onEdit(card)}
                scale={0.94}
                hitSlop={8}
                accessibilityLabel={`修改这一步：${card.title}`}
                style={[styles.cardEdit, { borderColor: p.outline }]}
              >
                <Icon name="pen" size={12} color={p.muted} strokeWidth={1.8} />
                <Text style={[styles.cardEditText, { color: p.muted }]}>修改</Text>
              </Tap>
            </View>
            <Text style={[styles.cardTitle, { color: p.heading, fontFamily }]}>{card.title}</Text>
            {!!card.desc && (
              <Text style={[styles.cardDesc, { color: p.text, fontFamily }]} numberOfLines={on ? undefined : 3}>
                {card.desc}
              </Text>
            )}
            {on && <Button label="写这一段" icon="pen" onPress={() => onPick(card)} style={styles.cardGo} testID={`rp-card-${i}-go`} />}
          </Tap>
        );
      })}
    </View>
  );
}

// ── 写一句 / 改一张卡 ──────────────────────────────────────────────────────

export type StepDraft =
  /** 自己写下一步。 */
  | { kind: 'own'; text?: string }
  /** 改一张卡再用。 */
  | { kind: 'edit'; card: ActionCard }
  /** 还没开始的一档：写由头。 */
  | { kind: 'premise' };

const COPY: Record<StepDraft['kind'], { title: string; lead: string; placeholder: string; submit: string }> = {
  own: {
    title: '自己写一句',
    lead: '接下来发生什么，照你说的写。',
    placeholder: '比如：她没有回头，只把那柄伞留在了门边。',
    submit: '写这一段',
  },
  edit: {
    title: '修改这一步',
    lead: '改成你想要的走法，改好就照它写下一段。',
    placeholder: '接下来发生什么',
    submit: '照改后的写这一段',
  },
  premise: {
    title: '写由头',
    lead: '什么时候、在哪、怎么起的头。',
    placeholder: '比如：雨夜，她来还伞。',
    submit: '写这一段',
  },
};

interface StepSheetProps {
  draft: StepDraft | null;
  onClose: () => void;
  onSubmit: (draft: StepDraft, text: string) => void;
}

export function StepSheet({ draft, onClose, onSubmit }: StepSheetProps) {
  const p = usePalette();
  // 收起动画期间还要显示内容：记住关掉前的那一份
  const last = useRef<StepDraft>({ kind: 'own' });
  // 每打开一次（或换了一份草稿）输入框重来一个：初值只在这时候给，上次敲的字不留
  const opened = useRef(0);
  const prev = useRef<StepDraft | null>(null);
  if (draft && draft !== prev.current) opened.current += 1;
  prev.current = draft;
  if (draft) last.current = draft;
  const shown = last.current;

  return (
    // 画在入戏弹层最外面（盖住导航栏），不另开原生 Modal：见 layers.tsx
    <InOverlay>
    <Sheet visible={draft !== null} onClose={onClose} title={COPY[shown.kind].title} inline testID="rp-step-sheet">
      <Text style={[styles.lead, { color: p.muted }]}>{COPY[shown.kind].lead}</Text>
      <StepForm key={opened.current} draft={shown} onSubmit={onSubmit} />
    </Sheet>
    </InOverlay>
  );
}

const initialText = (draft: StepDraft): string => (draft.kind === 'edit' ? cardToStep(draft.card) : draft.kind === 'own' ? draft.text ?? '' : '');

/**
 * 输入框 + 提交。打字期间 JS 不碰输入框里的字：
 * 输入框不受控（只给一次初值，当前文字记在 ref 里），敲键不引起 StepSheet 重渲染，
 * 只有「空 ↔ 有字」变了才重画一次按钮。
 *
 * 为什么：受控写法（value={text}）隔着 InOverlay 会晚一拍——输入框先拿着旧 value 重渲染，
 * RN 就把旧文字写回原生，iOS 中文拼音组字被打断（只能打出英文字母）、光标乱跳。
 * 见 docs/reports/2026-12-31-roleplay-input-ime.md。别改回受控。
 */
function StepForm({ draft, onSubmit }: { draft: StepDraft; onSubmit: (draft: StepDraft, text: string) => void }) {
  const initial = useRef(initialText(draft)).current;
  const text = useRef(initial);
  const [empty, setEmpty] = useState(initial.trim().length === 0);
  const copy = COPY[draft.kind];
  return (
    <>
      <Field
        defaultValue={initial}
        onChangeText={(t) => {
          text.current = t;
          setEmpty(t.trim().length === 0);
        }}
        multiline
        minLines={4}
        autoFocus
        placeholder={copy.placeholder}
        maxLength={2000}
        style={styles.field}
        testID="rp-step-input"
      />
      <Button
        label={copy.submit}
        icon="pen"
        onPress={() => {
          const t = text.current.trim();
          if (t) onSubmit(draft, t);
        }}
        disabled={empty}
        style={styles.submit}
        testID="rp-step-submit"
      />
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  cards: { gap: 12 },
  card: { borderRadius: radius.lg, borderWidth: 1, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 16 },
  cardHead: { flexDirection: 'row', alignItems: 'center', minHeight: 30 },
  cardIndex: { fontSize: 12, fontVariant: ['tabular-nums'], letterSpacing: 1 },
  cardEdit: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 30, paddingHorizontal: 10, borderRadius: radius.pill, borderWidth: 1 },
  cardEditText: { fontSize: 12.5, lineHeight: 16, fontWeight: '600' },
  cardTitle: { fontSize: 18, lineHeight: 26, fontWeight: '600', marginTop: 6 },
  cardDesc: { fontSize: 15, lineHeight: 25, marginTop: 6, opacity: 0.86 },
  cardGo: { marginTop: 14 },

  lead: { ...type.callout, lineHeight: 21, marginBottom: space.lg },
  // 写得很长时在框里自己滚，浮层不被键盘顶出屏幕
  field: { maxHeight: 220 },
  submit: { marginTop: space.lg, marginBottom: space.sm },
});
