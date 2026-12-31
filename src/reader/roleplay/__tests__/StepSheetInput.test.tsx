/**
 * 「修改 / 自己写一句 / 写由头」的输入框：打字时 JS 不许往原生输入框回写文字。
 *
 * iOS 中文拼音正在组字时，原生输入框的文字一被 JS 改写，组字就断了（拼音变成一串英文字母），
 * 光标也跟着被重摆。见 docs/reports/2026-12-31-roleplay-input-ime.md。
 *
 * 这里用真的 TextInput（jest 预设默认换成了一个空壳，看不到它往原生发的命令），
 * 盯住它发给原生的 setTextAndSelection。
 */
import { act, fireEvent, render } from '@testing-library/react-native';
import { useState } from 'react';

import type { ActionCard } from '../../../lib/roleplay/types';
import { Field } from '../../../writer/ui';
import { InOverlay, OverlayHost } from '../layers';
import { StepSheet, type StepDraft } from '../StoryCards';

jest.mock('react-native/Libraries/Components/TextInput/TextInput', () =>
  jest.requireActual('react-native/Libraries/Components/TextInput/TextInput'),
);

// eslint-disable-next-line @typescript-eslint/no-require-imports
const Multiline = require('react-native/Libraries/Components/TextInput/RCTMultilineTextInputNativeComponent');
const toNative = jest.spyOn(Multiline.Commands, 'setTextAndSelection').mockImplementation(() => {});

const CARD = { title: '石九拨旺火堆', desc: '火快灭了' } as ActionCard;
const PREFILL = '石九拨旺火堆。火快灭了';

/** 原生输入框报上来一次「文字变了」（和真机上敲一个键一样：带上原生那边的事件序号）。 */
function nativeType(input: ReturnType<ReturnType<typeof render>['getByTestId']>, text: string, eventCount: number) {
  fireEvent(input, 'change', { nativeEvent: { text, eventCount, target: 1 } });
}

function Host({ initial, onSubmit = () => {} }: { initial: StepDraft | null; onSubmit?: (d: StepDraft, text: string) => void }) {
  const [draft, setDraft] = useState<StepDraft | null>(initial);
  hostApi.open = setDraft;
  return (
    <OverlayHost>
      <StepSheet draft={draft} onClose={() => setDraft(null)} onSubmit={onSubmit} />
    </OverlayHost>
  );
}
const hostApi: { open: (d: StepDraft | null) => void } = { open: () => {} };

beforeEach(() => toNative.mockClear());

describe('基线：这套尺子量得出毛病', () => {
  it('受控输入框隔着 InOverlay：敲一个键，JS 先把上一拍的旧文字写回原生', () => {
    function Controlled() {
      const [text, setText] = useState('旧');
      return (
        <InOverlay>
          <Field value={text} onChangeText={setText} multiline testID="probe" />
        </InOverlay>
      );
    }
    const u = render(
      <OverlayHost>
        <Controlled />
      </OverlayHost>,
    );
    nativeType(u.getByTestId('probe'), '旧n', 1);
    const sent = toNative.mock.calls.map((c) => c[2]);
    expect(sent).toContain('旧');
  });
});

describe('StepSheet 的输入框', () => {
  const entries: [string, StepDraft, string][] = [
    ['修改', { kind: 'edit', card: CARD }, PREFILL],
    ['自己写一句', { kind: 'own' }, ''],
    ['写由头', { kind: 'premise' }, ''],
  ];

  it.each(entries)('「%s」：连着敲键，JS 一次也不往原生回写文字', (_name, draft, prefill) => {
    const u = render(<Host initial={draft} />);
    const input = u.getByTestId('rp-step-input');
    expect(input.props.value).toBeUndefined();
    let text = prefill;
    for (const [i, ch] of ['n', 'i', 'h', 'a', 'o'].entries()) {
      text += ch;
      nativeType(input, text, i + 1);
    }
    expect(toNative).not.toHaveBeenCalled();
    // 交给原生的初值始终是打开时那一份，没有跟着击键变
    expect(u.getByTestId('rp-step-input').props.text ?? '').toBe(prefill);
  });

  it('「修改」预填原文；不改直接提交用原文，改了用改后的（去掉首尾空白）', () => {
    const onSubmit = jest.fn();
    const draft: StepDraft = { kind: 'edit', card: CARD };
    const u = render(<Host initial={draft} onSubmit={onSubmit} />);
    expect(u.getByTestId('rp-step-input').props.text).toBe(PREFILL);
    fireEvent.press(u.getByTestId('rp-step-submit'));
    expect(onSubmit).toHaveBeenLastCalledWith(draft, PREFILL);

    nativeType(u.getByTestId('rp-step-input'), '  石九把刀递过去\n', 1);
    fireEvent.press(u.getByTestId('rp-step-submit'));
    expect(onSubmit).toHaveBeenLastCalledWith(draft, '石九把刀递过去');
  });

  it('空的、只有空白的不能提交；写了字才能，删光又不能', () => {
    const onSubmit = jest.fn();
    const u = render(<Host initial={{ kind: 'own' }} onSubmit={onSubmit} />);
    const submit = () => u.getByTestId('rp-step-submit');
    expect(submit().props.accessibilityState.disabled).toBe(true);
    fireEvent.press(submit());
    nativeType(u.getByTestId('rp-step-input'), '  \n ', 1);
    expect(submit().props.accessibilityState.disabled).toBe(true);
    fireEvent.press(submit());
    expect(onSubmit).not.toHaveBeenCalled();

    nativeType(u.getByTestId('rp-step-input'), '天亮了', 2);
    expect(submit().props.accessibilityState.disabled).toBe(false);
    nativeType(u.getByTestId('rp-step-input'), '', 3);
    expect(submit().props.accessibilityState.disabled).toBe(true);
    expect(toNative).not.toHaveBeenCalled();
  });

  it('「自己写一句」带着初稿打开：初稿在框里', () => {
    const u = render(<Host initial={{ kind: 'own', text: '上次没写完的' }} />);
    expect(u.getByTestId('rp-step-input').props.text).toBe('上次没写完的');
    expect(u.getByTestId('rp-step-submit').props.accessibilityState.disabled).toBe(false);
  });

  it('关掉再打开：上次敲的字不留，回到这次该有的初值', () => {
    const onSubmit = jest.fn();
    const draft: StepDraft = { kind: 'edit', card: CARD };
    const u = render(<Host initial={draft} onSubmit={onSubmit} />);
    nativeType(u.getByTestId('rp-step-input'), '改了一半', 1);
    // 收起动画还没走完就再打开（输入框还没卸掉）：也得是新的
    act(() => hostApi.open(null));
    act(() => hostApi.open({ kind: 'edit', card: CARD }));
    expect(u.getByTestId('rp-step-input').props.text).toBe(PREFILL);
    fireEvent.press(u.getByTestId('rp-step-submit'));
    expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'edit' }), PREFILL);

    act(() => hostApi.open(null));
    act(() => hostApi.open({ kind: 'own' }));
    expect(u.getByTestId('rp-step-input').props.text ?? '').toBe('');
    expect(u.getByTestId('rp-step-submit').props.accessibilityState.disabled).toBe(true);
  });
});
