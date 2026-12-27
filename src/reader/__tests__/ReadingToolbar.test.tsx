/**
 * 底部工具栏（阅读页、创作区章节页共用）：两行各有哪些东西、禁用、可点的位置胶囊、
 * 收起后从树里拿掉、无障碍标签。
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { resolveTheme } from '../../lib/settings/styles';
import { paletteFromTheme } from '../../writer/theme';
import { ReadingToolbar, TOOLBAR_HEIGHT, TOOLBAR_LIFT, type ToolbarAction } from '../toolbar/ReadingToolbar';

const palette = paletteFromTheme(resolveTheme('dark'));

function setup(over: Partial<Parameters<typeof ReadingToolbar>[0]> = {}) {
  const calls: string[] = [];
  const hit = (name: string) => () => calls.push(name);
  const actions: ToolbarAction[] = [
    { key: 'toc', label: '目录', icon: 'list', onPress: hit('toc'), testID: 'a-toc' },
    { key: 'bookmarks', label: '书签', icon: 'bookmark', onPress: hit('bookmarks'), testID: 'a-bookmarks' },
    { key: 'type', label: '排版', icon: 'type', onPress: hit('type'), testID: 'a-type', accessibilityLabel: '排版设置' },
  ];
  const props = {
    visible: true,
    palette,
    testID: 'bar',
    prev: { label: '上一章', onPress: hit('prev'), testID: 'prev' },
    position: { label: '第 3 / 12 章', testID: 'pos' },
    next: { label: '下一章', onPress: hit('next'), testID: 'next' },
    actions,
    ...over,
  };
  const utils = render(<ReadingToolbar {...props} />);
  return { calls, props, ...utils };
}

describe('ReadingToolbar', () => {
  it('上面一行翻章、下面一行功能，每个按钮各做各的事', () => {
    const { calls } = setup();
    expect(screen.getByTestId('bar')).toBeTruthy();
    expect(screen.getByTestId('pos')).toHaveTextContent('第 3 / 12 章');
    for (const id of ['prev', 'next', 'a-toc', 'a-bookmarks', 'a-type']) fireEvent.press(screen.getByTestId(id));
    expect(calls).toEqual(['prev', 'next', 'toc', 'bookmarks', 'type']);
    // 功能行是「图标 + 两字」：文字标签都在
    for (const label of ['上一章', '下一章', '目录', '书签', '排版']) expect(screen.getByText(label)).toBeTruthy();
  });

  it('禁用的翻章按钮点不动，并且报给读屏', () => {
    const { calls } = setup({ prev: { label: '上一章', onPress: () => calls.push('prev'), testID: 'prev', disabled: true } });
    fireEvent.press(screen.getByTestId('prev'));
    expect(calls).toEqual([]);
    expect(screen.getByTestId('prev').props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('位置：没给 onPress 只是一行字；给了就是可点的胶囊', () => {
    const first = setup();
    expect(screen.getByTestId('pos').props.accessibilityRole).not.toBe('button');
    first.unmount();

    const opened: string[] = [];
    setup({ position: { label: '3 / 12 章', testID: 'pos', onPress: () => opened.push('jump'), accessibilityLabel: '进度，点一下拖动跳转' } });
    const chip = screen.getByTestId('pos');
    expect(chip.props.accessibilityRole).toBe('button');
    expect(chip.props.accessibilityLabel).toBe('进度，点一下拖动跳转');
    expect(chip).toHaveTextContent('3 / 12 章');
    fireEvent.press(chip);
    expect(opened).toEqual(['jump']);
  });

  it('无障碍：整条是 toolbar，按钮默认用自己的文字当标签，也可以另给', () => {
    setup();
    expect(screen.getByTestId('bar').props.accessibilityRole).toBe('toolbar');
    expect(screen.getByTestId('a-toc').props.accessibilityLabel).toBe('目录');
    expect(screen.getByTestId('a-type').props.accessibilityLabel).toBe('排版设置');
    expect(screen.getByTestId('next').props.accessibilityLabel).toBe('下一章');
  });

  it('一开始收着就不在树里；收起时滑下去之后才拿掉，期间不接点按', async () => {
    const { props, rerender } = setup({ visible: false });
    expect(screen.queryByTestId('bar')).toBeNull();

    rerender(<ReadingToolbar {...props} visible />);
    expect(screen.getByTestId('bar').props.pointerEvents).toBe('auto');

    rerender(<ReadingToolbar {...props} visible={false} />);
    // 还在往下滑的这一小段：不能再点到上面的按钮
    expect(screen.queryByTestId('bar')?.props.pointerEvents ?? 'none').toBe('none');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(screen.queryByTestId('bar')).toBeNull();
  });

  it('浮在正文上的胶囊要让开的高度，跟着工具栏自己的高度走', () => {
    expect(TOOLBAR_HEIGHT).toBeGreaterThan(44 * 2); // 两行各不小于一个可点区域
    expect(TOOLBAR_LIFT).toBeGreaterThan(TOOLBAR_HEIGHT);
  });
});
