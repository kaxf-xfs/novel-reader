/**
 * 单手（右手拇指）手势：底部面板往下拖关闭、全屏页右边缘左滑返回。
 * 判定阈值的边界在 lib/gesture 的纯函数单测里；这里走一遍真实的 PanResponder 响应链，确认接得上。
 */
import { act, configure, fireEvent, waitFor } from '@testing-library/react-native';
import { useState } from 'react';
import { Dimensions, FlatList, Keyboard, ScrollView, Text } from 'react-native';

import { InMemoryChatStore } from '../../lib/ai/chatThread';
import { AiPanel, type AiPanelProps } from '../../reader/AiPanel';
import { BookmarksSheet } from '../../reader/BookmarksSheet';
import { ProgressJumpSheet } from '../../reader/ProgressJumpSheet';
import { TocSheet } from '../../reader/TocSheet';
import { useAiChat, type AiChatRunParams, type AiChatRunResult } from '../../reader/useAiChat';
import { InMemorySettingsGateway } from '../../lib/settings/store';
import { AiConfigProvider } from '../../settings/AiConfigContext';
import { AiSettingsModal } from '../../settings/AiSettingsModal';
import { ReaderSettingsSheet } from '../../settings/ReaderSettingsSheet';
import { drag } from '../../test-utils/gesture';
import { renderWithSettings } from '../../test-utils/render';
import { EdgeBackSwipe } from '../EdgeBackSwipe';

configure({ asyncUtilTimeout: 8000 });
jest.setTimeout(60_000);

const W = Dimensions.get('window').width;

/** 慢慢往下拖 dy（每步 100ms，速度很低，只看距离）。 */
const slowDown = (dy: number) => ({ from: { x: 200, y: 100 }, to: { x: 200, y: 100 + dy }, steps: 10, stepMs: 100 });
/** 往下一甩：短距离、很快。 */
const flick = (dy: number) => ({ from: { x: 200, y: 100 }, to: { x: 200, y: 100 + dy }, steps: 3, stepMs: 8 });

function ChatHarness(props: Partial<AiPanelProps> & { run?: (p: AiChatRunParams) => Promise<AiChatRunResult> }) {
  const { run = async () => ({ text: '回答' }), ...panel } = props;
  // store 要稳定（每次渲染新建一个会让 useAiChat 反复重载）
  const [store] = useState(() => new InMemoryChatStore());
  const chat = useAiChat({ store, bookId: 'b1', getChapterIdx: () => 3, run });
  return (
    <AiPanel
      visible
      onClose={() => {}}
      configured
      consented
      onOpenSettings={() => {}}
      onConsent={() => {}}
      chat={chat}
      scopeLabel="第四章"
      suggestions={[{ label: '前情提要', text: '前情提要', kind: 'recap' }]}
      currentChapterIdx={3}
      chapterTitleOf={(i) => `第${i + 1}章`}
      {...panel}
    />
  );
}

describe('AI 伴读面板：往下拖就关', () => {
  it('按住顶部（把手 / 标题行）往下拖够远，松手就关', async () => {
    const onClose = jest.fn();
    const { getByTestId } = renderWithSettings(<ChatHarness onClose={onClose} />);
    const { claimed } = drag(getByTestId('ai-drag-handle'), slowDown(260));
    expect(claimed).toBe(true);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('拖得不够远、慢慢松手：弹回，不关', async () => {
    const onClose = jest.fn();
    const { getByTestId } = renderWithSettings(<ChatHarness onClose={onClose} />);
    drag(getByTestId('ai-drag-handle'), slowDown(50));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 400));
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('往下一甩：距离短也关', async () => {
    const onClose = jest.fn();
    const { getByTestId } = renderWithSettings(<ChatHarness onClose={onClose} />);
    drag(getByTestId('ai-drag-handle'), flick(40));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('横着拖、往上推都不接管（不和边缘返回 / 横滑抢）', () => {
    const { getByTestId } = renderWithSettings(<ChatHarness />);
    const handle = getByTestId('ai-drag-handle');
    expect(drag(handle, { from: { x: 100, y: 100 }, to: { x: 300, y: 120 } }).claimed).toBe(false);
    expect(drag(handle, { from: { x: 100, y: 300 }, to: { x: 100, y: 100 } }).claimed).toBe(false);
  });

  it('顶部的按钮照常能点（「完成」还在）', () => {
    const onClose = jest.fn();
    const { getByTestId } = renderWithSettings(<ChatHarness onClose={onClose} />);
    fireEvent.press(getByTestId('ai-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('还没开聊时，在空状态列表顶端继续下拉也关', async () => {
    const onClose = jest.fn();
    const { findByTestId } = renderWithSettings(<ChatHarness onClose={onClose} />);
    const empty = await findByTestId('ai-empty');
    const metrics = { contentSize: { height: 500 }, layoutMeasurement: { height: 600 } };
    fireEvent(empty, 'scrollEndDrag', { nativeEvent: { contentOffset: { y: -20 }, ...metrics } });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent(empty, 'scrollEndDrag', { nativeEvent: { contentOffset: { y: -70 }, ...metrics } });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('对话列表是倒置的：滚到最早那条（视觉顶端）再往下拉才关', async () => {
    const onClose = jest.fn();
    const { findByTestId, getByTestId } = renderWithSettings(<ChatHarness onClose={onClose} />);
    fireEvent.press(await findByTestId('ai-suggestion-0'));
    const thread = await findByTestId('ai-thread');
    await waitFor(() => expect(getByTestId('ai-thread')).toBeTruthy());
    const metrics = { contentSize: { height: 2000 }, layoutMeasurement: { height: 600 } };
    // 停在最新的位置往视觉底部拉（offset 为负）：不关
    fireEvent(thread, 'scrollEndDrag', { nativeEvent: { contentOffset: { y: -80 }, ...metrics } });
    expect(onClose).not.toHaveBeenCalled();
    // 已经在最早那条、继续往下拉过头
    fireEvent(thread, 'scrollEndDrag', { nativeEvent: { contentOffset: { y: 1470 }, ...metrics } });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  describe('底部输入栏往下划', () => {
    let listeners: Record<string, (() => void)[]>;
    beforeEach(() => {
      listeners = {};
      jest.spyOn(Keyboard, 'addListener').mockImplementation(((name: string, cb: () => void) => {
        (listeners[name] ??= []).push(cb);
        return { remove: () => {} };
      }) as unknown as typeof Keyboard.addListener);
    });
    afterEach(() => jest.restoreAllMocks());

    const keyboard = (up: boolean) =>
      act(() => {
        for (const name of up ? ['keyboardWillShow', 'keyboardDidShow'] : ['keyboardWillHide', 'keyboardDidHide']) {
          listeners[name]?.forEach((cb) => cb());
        }
      });

    it('键盘弹着：只收键盘，面板不动、不关', async () => {
      const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
      const onClose = jest.fn();
      const { getByTestId } = renderWithSettings(<ChatHarness onClose={onClose} />);
      keyboard(true);
      const { claimed } = drag(getByTestId('ai-composer-area'), slowDown(300));
      expect(claimed).toBe(true);
      expect(dismiss).toHaveBeenCalled();
      await act(async () => {
        await new Promise((r) => setTimeout(r, 400));
      });
      expect(onClose).not.toHaveBeenCalled();
    });

    it('键盘收着：往下划就关面板', async () => {
      jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
      const onClose = jest.fn();
      const { getByTestId } = renderWithSettings(<ChatHarness onClose={onClose} />);
      keyboard(true);
      keyboard(false);
      drag(getByTestId('ai-composer-area'), slowDown(300));
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('在输入框里起手的拖动（移光标、滚输入框）不接管', () => {
      const onClose = jest.fn();
      const { getByTestId } = renderWithSettings(<ChatHarness onClose={onClose} />);
      // 触摸事件从输入框一路冒泡：先到包着输入框的那层，抬手时到输入栏（直接调，见 test-utils/gesture）
      act(() => getByTestId('ai-input-wrap').props.onTouchStart());
      expect(drag(getByTestId('ai-composer-area'), slowDown(300)).claimed).toBe(false);
      // 手指抬起后恢复
      act(() => getByTestId('ai-composer-area').props.onTouchEnd());
      expect(drag(getByTestId('ai-composer-area'), slowDown(300)).claimed).toBe(true);
    });
  });
});

describe('其他底部面板：同一套下拖关闭', () => {
  it('排版面板：整张面板往下拖就关，里面的按钮照常点', async () => {
    const onClose = jest.fn();
    const { getByTestId, getAllByText } = renderWithSettings(<ReaderSettingsSheet visible onClose={onClose} />);
    fireEvent.press(getAllByText('＋')[0]);
    expect(onClose).not.toHaveBeenCalled();
    drag(getByTestId('reader-settings-sheet'), slowDown(200));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('排版面板（入戏里的同层版本）也一样', async () => {
    const onClose = jest.fn();
    const { getByTestId } = renderWithSettings(<ReaderSettingsSheet visible inline onClose={onClose} />);
    drag(getByTestId('reader-settings-sheet'), slowDown(200));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('进度面板：往下拖关；滑轨上的拖动不让给面板', async () => {
    const onClose = jest.fn();
    const onJump = jest.fn();
    const chapters = Array.from({ length: 10 }, (_, i) => ({ index: i, title: `第${i + 1}章` }));
    const { getByTestId } = renderWithSettings(
      <ProgressJumpSheet visible chapters={chapters} currentIndex={2} onJump={onJump} onClose={onClose} />,
    );
    const sheet = getByTestId('progress-jump-sheet');
    drag(sheet, slowDown(200));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onJump).not.toHaveBeenCalled();
  });

  it('AI 设置：按住把手 / 标题往下拖就关；表单列表到顶继续下拉也关', async () => {
    const onClose = jest.fn();
    const modal = () => (
      <AiConfigProvider gateway={new InMemorySettingsGateway()}>
        <AiSettingsModal visible onClose={onClose} />
      </AiConfigProvider>
    );
    const first = renderWithSettings(modal());
    drag(first.getByTestId('ai-settings-drag-handle'), slowDown(220));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    first.unmount();
    const { UNSAFE_getByType } = renderWithSettings(modal());
    fireEvent(UNSAFE_getByType(ScrollView), 'scrollEndDrag', {
      nativeEvent: { contentOffset: { y: -70 }, contentSize: { height: 900 }, layoutMeasurement: { height: 600 } },
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
  });

  it('目录：标题行往下拖、章节列表到顶继续下拉都能关', async () => {
    const onClose = jest.fn();
    const chapters = Array.from({ length: 30 }, (_, i) => ({ index: i, title: `第${i + 1}章` }));
    const toc = () => <TocSheet visible chapters={chapters} currentIndex={0} onSelect={() => {}} onClose={onClose} />;
    const first = renderWithSettings(toc());
    drag(first.getByTestId('toc-drag-handle'), slowDown(220));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    first.unmount();
    const { UNSAFE_getByType } = renderWithSettings(toc());
    fireEvent(UNSAFE_getByType(FlatList), 'scrollEndDrag', {
      nativeEvent: { contentOffset: { y: -70 }, contentSize: { height: 1440 }, layoutMeasurement: { height: 600 } },
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
  });

  it('书签：底部右边有「收藏当前位置」，左边「关闭」', () => {
    const onAdd = jest.fn();
    const onClose = jest.fn();
    const { getByTestId } = renderWithSettings(
      <BookmarksSheet
        visible
        bookmarks={[]}
        chapterTitles={{}}
        onAddCurrent={onAdd}
        onJump={() => {}}
        onDelete={() => {}}
        onClose={onClose}
      />,
    );
    fireEvent.press(getByTestId('bookmark-add-bottom'));
    expect(onAdd).toHaveBeenCalledTimes(1);
    // 原来右上角的入口还在
    fireEvent.press(getByTestId('bookmark-add'));
    expect(onAdd).toHaveBeenCalledTimes(2);
    fireEvent.press(getByTestId('bookmarks-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('全屏页：右边缘往左滑也返回', () => {
  const page = (onBack: () => void, extra: Partial<Parameters<typeof EdgeBackSwipe>[0]> = {}) => (
    <EdgeBackSwipe onBack={onBack} {...extra}>
      <Text>页面</Text>
    </EdgeBackSwipe>
  );
  const fromRight = (dx: number, stepMs = 30) => ({
    from: { x: W - 10, y: 300 },
    to: { x: W - 10 + dx, y: 304 },
    steps: 8,
    stepMs,
  });

  it('右边缘起手往左拖够远：返回（只返回一次）', async () => {
    const onBack = jest.fn();
    const { getByTestId } = renderWithSettings(page(onBack));
    const { claimed } = drag(getByTestId('edge-back-page'), fromRight(-W / 2));
    expect(claimed).toBe(true);
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 400));
    });
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('右边缘往右拖、屏幕中间往左拖都不接管', () => {
    const onBack = jest.fn();
    const { getByTestId } = renderWithSettings(page(onBack));
    const target = getByTestId('edge-back-page');
    expect(drag(target, fromRight(40)).claimed).toBe(false);
    expect(drag(target, { from: { x: W / 2, y: 300 }, to: { x: W / 2 - 200, y: 300 } }).claimed).toBe(false);
  });

  it('左边缘右滑照旧', async () => {
    const onBack = jest.fn();
    const { getByTestId } = renderWithSettings(page(onBack));
    const target = getByTestId('edge-back-page');
    expect(drag(target, { from: { x: 10, y: 300 }, to: { x: 10 + W / 2, y: 304 }, steps: 8, stepMs: 30 }).claimed).toBe(true);
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });

  it("sides='left' 时右边缘不接管", () => {
    const { getByTestId } = renderWithSettings(page(jest.fn(), { sides: 'left' }));
    expect(drag(getByTestId('edge-back-page'), fromRight(-W / 2)).claimed).toBe(false);
  });
});
