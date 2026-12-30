/**
 * 2026-12-30 全 App 补「边缘横划返回」：每一个之前只能点按钮 / 点遮罩 / 只认左边缘的页面，
 * 从右边缘往左划（右手拇指）都要能退出去。走真实的 PanResponder 响应链（见 test-utils/gesture），
 * 不直接调 onBack——接没接上手势，只有真的拖一下才看得出来。
 */
import { act, configure, fireEvent, waitFor } from '@testing-library/react-native';
import { useState } from 'react';
import { Animated, Dimensions, Pressable, Text, View } from 'react-native';

import { InMemoryChatStore } from '../../lib/ai/chatThread';
import { InMemoryBookRepository } from '../../lib/import/repository';
import { InMemorySettingsGateway } from '../../lib/settings/store';
import { RenameBookModal } from '../../library/RenameBookModal';
import { AiPanel } from '../../reader/AiPanel';
import { ProgressJumpSheet } from '../../reader/ProgressJumpSheet';
import { ResumeRecapCard } from '../../reader/ResumeRecapCard';
import { useAiChat } from '../../reader/useAiChat';
import { StatsScreen } from '../../screens/StatsScreen';
import { AiConfigProvider } from '../../settings/AiConfigContext';
import { AiSettingsModal } from '../../settings/AiSettingsModal';
import { ReaderSettingsSheet } from '../../settings/ReaderSettingsSheet';
import { drag } from '../../test-utils/gesture';
import { renderWithSettings } from '../../test-utils/render';
import { Stack, useNav, type Route } from '../../writer/Stack';
import { Sheet } from '../../writer/ui';
import { EDGE_BACK_RESTORE_MS, EdgeBackSwipe } from '../EdgeBackSwipe';

configure({ asyncUtilTimeout: 8000 });
jest.setTimeout(60_000);

const W = Dimensions.get('window').width;

/** 右边缘起手往左拖半屏（慢，只看距离）。 */
const fromRight = { from: { x: W - 10, y: 400 }, to: { x: W / 2 - 10, y: 404 }, steps: 8, stepMs: 30 };
/** 左边缘起手往右拖半屏。 */
const fromLeft = { from: { x: 10, y: 400 }, to: { x: W / 2 + 10, y: 404 }, steps: 8, stepMs: 30 };
/** 屏幕中间往左拖：不是边缘起手。 */
const fromMiddle = { from: { x: W / 2, y: 400 }, to: { x: W / 2 - 300, y: 404 }, steps: 8, stepMs: 30 };
/** 右边缘起手往下拖：不是横划。 */
const downAtRightEdge = { from: { x: W - 10, y: 300 }, to: { x: W - 14, y: 600 }, steps: 8, stepMs: 30 };

const wait = (ms: number) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

/** 右边缘左滑要关、而且只关一次；屏幕中间的横拖和边缘的竖拖都不接管。 */
async function expectEdgeCloses(target: Parameters<typeof drag>[0], onClose: jest.Mock) {
  expect(drag(target, fromMiddle).claimed).toBe(false);
  expect(drag(target, downAtRightEdge).claimed).toBe(false);
  expect(onClose).not.toHaveBeenCalled();
  expect(drag(target, fromRight).claimed).toBe(true);
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  await wait(350);
  expect(onClose).toHaveBeenCalledTimes(1);
}

function ChatHarness({ onClose }: { onClose: () => void }) {
  const [store] = useState(() => new InMemoryChatStore());
  const chat = useAiChat({ store, bookId: 'b1', getChapterIdx: () => 3, run: async () => ({ text: '回答' }) });
  return (
    <AiPanel
      visible
      onClose={onClose}
      configured
      consented
      onOpenSettings={() => {}}
      onConsent={() => {}}
      chat={chat}
      scopeLabel="第四章"
      suggestions={[{ label: '前情提要', text: '前情提要', kind: 'recap' }]}
      currentChapterIdx={3}
      chapterTitleOf={(i) => `第${i + 1}章`}
    />
  );
}

describe('阅读页的面板：边缘横划也能关', () => {
  it('AI 伴读', async () => {
    const onClose = jest.fn();
    const { getByTestId } = renderWithSettings(<ChatHarness onClose={onClose} />);
    await expectEdgeCloses(getByTestId('ai-edge-back-page'), onClose);
  });

  it('AI 伴读：左边缘往右划一样关', async () => {
    const onClose = jest.fn();
    const { getByTestId } = renderWithSettings(<ChatHarness onClose={onClose} />);
    expect(drag(getByTestId('ai-edge-back-page'), fromLeft).claimed).toBe(true);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('AI 伴读：手指按在那排横向滚动的快捷提问上，从右边缘往左拖是在滚它，不关面板', async () => {
    const onClose = jest.fn();
    const { getByTestId, findByTestId } = renderWithSettings(<ChatHarness onClose={onClose} />);
    fireEvent.press(await findByTestId('ai-suggestion-0'));
    const bar = await findByTestId('ai-quick-bar');
    act(() => bar.props.onTouchStart());
    expect(drag(getByTestId('ai-edge-back-page'), fromRight).claimed).toBe(false);
    // 手指抬起后恢复
    act(() => getByTestId('ai-quick-bar').props.onTouchEnd());
    expect(drag(getByTestId('ai-edge-back-page'), fromRight).claimed).toBe(true);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('AI 设置（和点遮罩一样，不保存）', async () => {
    const onClose = jest.fn();
    const gateway = new InMemorySettingsGateway();
    const { getByTestId } = renderWithSettings(
      <AiConfigProvider gateway={gateway}>
        <AiSettingsModal visible onClose={onClose} />
      </AiConfigProvider>,
    );
    fireEvent.changeText(getByTestId('ai-model'), 'changed-model');
    await expectEdgeCloses(getByTestId('ai-settings-edge-back-page'), onClose);
    expect(String(await gateway.read())).not.toContain('changed-model');
  });

  it('排版', async () => {
    const onClose = jest.fn();
    const { getByTestId } = renderWithSettings(<ReaderSettingsSheet visible onClose={onClose} />);
    await expectEdgeCloses(getByTestId('reader-settings-edge-back-page'), onClose);
  });

  it('排版（入戏里的同层版本）不自己接边缘手势：由入戏那一页的边缘返回先收起它', () => {
    const { queryByTestId, getByTestId } = renderWithSettings(<ReaderSettingsSheet visible inline onClose={() => {}} />);
    expect(getByTestId('reader-settings-inline')).toBeTruthy();
    expect(queryByTestId('reader-settings-edge-back')).toBeNull();
  });

  it('进度', async () => {
    const onClose = jest.fn();
    const onJump = jest.fn();
    const chapters = Array.from({ length: 10 }, (_, i) => ({ index: i, title: `第${i + 1}章` }));
    const { getByTestId } = renderWithSettings(
      <ProgressJumpSheet visible chapters={chapters} currentIndex={2} onJump={onJump} onClose={onClose} />,
    );
    await expectEdgeCloses(getByTestId('progress-jump-edge-back-page'), onClose);
    expect(onJump).not.toHaveBeenCalled();
  });

  it('前情回顾卡：在卡上往左或往右一划就收起；竖着划、轻轻一蹭都不收', async () => {
    const onDismiss = jest.fn();
    const { findByTestId, getByTestId } = renderWithSettings(
      <ResumeRecapCard
        visible
        chapterLabel="第 12 章"
        daysSinceRead={12}
        loadCachedRecap={async () => ({ kind: 'text' as const, text: '前情回顾内容' })}
        generateRecap={async () => '生成结果'}
        onDismiss={onDismiss}
      />,
    );
    await findByTestId('recap-text');
    const card = getByTestId('resume-recap-card');
    const swipe = (x0: number, y0: number, x1: number, y1: number) => {
      fireEvent(card, 'touchStart', { nativeEvent: { touches: [{ pageX: x0, pageY: y0 }] } });
      fireEvent(card, 'touchEnd', { nativeEvent: { changedTouches: [{ pageX: x1, pageY: y1 }] } });
    };
    swipe(200, 150, 204, 260); // 竖着划
    swipe(200, 150, 230, 152); // 太短
    swipe(200, 150, 280, 220); // 斜着划
    expect(onDismiss).not.toHaveBeenCalled();
    swipe(300, 150, 200, 158); // 往左
    expect(onDismiss).toHaveBeenCalledTimes(1);
    swipe(100, 150, 200, 158); // 往右
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });
});

describe('书架这边', () => {
  it('重命名弹窗：边缘横划 = 取消，不保存', async () => {
    const onClose = jest.fn();
    const onSave = jest.fn();
    const book = {
      id: 'bk1', title: '旧名', originalName: '旧名.txt', encoding: 'utf-8' as const, sizeBytes: 10,
      importedAt: 1, coverColor: '#E8D5B7', strategy: 'regex' as const, normalizedPath: 'file:///bk1.txt',
    };
    const { getByTestId, getByPlaceholderText } = renderWithSettings(
      <RenameBookModal visible book={book} onSave={onSave} onClose={onClose} />,
    );
    fireEvent.changeText(getByPlaceholderText('书名'), '新名');
    await expectEdgeCloses(getByTestId('rename-edge-back-page'), onClose);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('阅读统计：右边缘往左划、左边缘往右划都回书架', async () => {
    const stats = () => {
      const onBack = jest.fn();
      const u = renderWithSettings(<StatsScreen repo={new InMemoryBookRepository()} onBack={onBack} />);
      return { ...u, onBack };
    };
    const a = stats();
    await a.findByTestId('stats-screen');
    await expectEdgeCloses(a.getByTestId('stats-edge-back-page'), a.onBack);
    a.unmount();

    const b = stats();
    await b.findByTestId('stats-screen');
    expect(drag(b.getByTestId('stats-edge-back-page'), fromLeft).claimed).toBe(true);
    await waitFor(() => expect(b.onBack).toHaveBeenCalledTimes(1));
  });
});

describe('创作区', () => {
  function Page({ route }: { route: Route }) {
    const nav = useNav();
    return (
      <View>
        <Text testID={`page-${route.name}`}>{route.name}</Text>
        <Pressable testID={`push-from-${route.name}`} onPress={() => nav.push({ name: 'directHome' })} />
      </View>
    );
  }
  const stack = () => renderWithSettings(<Stack initial={{ name: 'home' }} render={(route) => <Page route={route} />} />);
  /** 进到第二页，等进场动画放完（放完之前不接手势）。 */
  async function pushed() {
    const u = stack();
    fireEvent.press(u.getByTestId('push-from-home'));
    await u.findByTestId('page-directHome');
    await wait(600);
    return u;
  }

  it('页面栈：最底下那一页没有东西可退，不接手势', () => {
    const u = stack();
    expect(u.queryByTestId('stack-top-page')).toBeNull();
  });

  it('页面栈：右边缘往左划退一层', async () => {
    const u = await pushed();
    const top = u.getByTestId('stack-top-page');
    expect(drag(top, fromMiddle).claimed).toBe(false);
    expect(drag(top, downAtRightEdge).claimed).toBe(false);
    expect(u.getByTestId('page-directHome')).toBeTruthy();
    expect(drag(top, fromRight).claimed).toBe(true);
    // 等消失用 not.toBeOnTheScreen()，别写 toBeNull()：东西还在时 jest 会把整棵树打印一遍（几秒、同步），堵住定时器。见 docs/reports/2026-12-30-roleplay-layers-flake.md
    await waitFor(() => expect(u.queryByTestId('page-directHome')).not.toBeOnTheScreen());
    expect(u.getByTestId('page-home')).toBeTruthy();
    expect(u.queryByTestId('stack-top-page')).toBeNull();
  });

  it('页面栈：左边缘往右划照旧退一层', async () => {
    const u = await pushed();
    expect(drag(u.getByTestId('stack-top-page'), fromLeft).claimed).toBe(true);
    await waitFor(() => expect(u.queryByTestId('page-directHome')).not.toBeOnTheScreen());
    expect(u.getByTestId('page-home')).toBeTruthy();
  });

  it('页面栈：划得不够远就弹回，还在这一页，接着还能再划', async () => {
    const u = await pushed();
    const top = u.getByTestId('stack-top-page');
    // 一共划 96pt（不到屏宽的三分之一），每步 12pt / 100ms（很慢，不算一甩）
    const short = { from: { x: W - 10, y: 400 }, to: { x: W - 106, y: 402 }, steps: 8, stepMs: 100 };
    expect(drag(top, short).claimed).toBe(true);
    await wait(600);
    expect(u.getByTestId('page-directHome')).toBeTruthy();
    expect(drag(u.getByTestId('stack-top-page'), fromRight).claimed).toBe(true);
    await waitFor(() => expect(u.queryByTestId('page-directHome')).not.toBeOnTheScreen());
  });

  it('底部浮层（Sheet）：边缘横划也关', async () => {
    const onClose = jest.fn();
    const { getByTestId } = renderWithSettings(
      <Sheet visible onClose={onClose} title="新开一档" testID="a-sheet">
        <Text>内容</Text>
      </Sheet>,
    );
    await expectEdgeCloses(getByTestId('sheet-edge-back-page'), onClose);
  });

  it('画在宿主页面里的浮层（inline）不自己接边缘手势', () => {
    const { queryByTestId, getByTestId } = renderWithSettings(
      <Sheet visible inline onClose={() => {}} testID="a-sheet">
        <Text>内容</Text>
      </Sheet>,
    );
    expect(getByTestId('a-sheet')).toBeTruthy();
    expect(queryByTestId('sheet-edge-back')).toBeNull();
  });
});

describe('EdgeBackSwipe 新加的两条规矩', () => {
  it('isBlocked 返回 true 时不接管', () => {
    let blocked = true;
    const onBack = jest.fn();
    const { getByTestId } = renderWithSettings(
      <EdgeBackSwipe onBack={onBack} isBlocked={() => blocked}>
        <Text>页面</Text>
      </EdgeBackSwipe>,
    );
    expect(drag(getByTestId('edge-back-page'), fromRight).claimed).toBe(false);
    blocked = false;
    expect(drag(getByTestId('edge-back-page'), fromRight).claimed).toBe(true);
  });

  it('划出去了但外面没把页面关掉（比如面板正忙不让关）：页面不会丢在屏幕外，过一会儿手势重新可用', async () => {
    const onBack = jest.fn(); // 什么都不做：页面还在
    const { getByTestId } = renderWithSettings(
      <EdgeBackSwipe onBack={onBack}>
        <Text>页面</Text>
      </EdgeBackSwipe>,
    );
    const target = () => getByTestId('edge-back-page');
    expect(drag(target(), fromRight).claimed).toBe(true);
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
    // 刚返回、还没到时间：不重复接管（免得连退两层）
    expect(drag(target(), fromRight).claimed).toBe(false);
    await wait(EDGE_BACK_RESTORE_MS + 100);
    expect(drag(target(), fromRight).claimed).toBe(true);
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(2));
  });

  it('外面已经在关了（enabled=false，比如 Modal 正在放关闭动画）：到点不复位，面板不会闪回来', async () => {
    const onBack = jest.fn();
    function Host() {
      const [visible, setVisible] = useState(true);
      return (
        <EdgeBackSwipe
          enabled={visible}
          onBack={() => {
            onBack();
            setVisible(false);
          }}
        >
          <Text>页面</Text>
        </EdgeBackSwipe>
      );
    }
    const { getByTestId } = renderWithSettings(<Host />);
    const target = () => getByTestId('edge-back-page');
    expect(drag(target(), fromRight).claimed).toBe(true);
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));

    const setValue = jest.spyOn(Animated.Value.prototype, 'setValue');
    await wait(EDGE_BACK_RESTORE_MS + 100);
    expect(setValue).not.toHaveBeenCalledWith(0); // 没把 translateX 写回 0
    setValue.mockRestore();
  });

  it('划走后面板关掉又马上打开（enabled false→true）：清掉复位定时器、位置归零，手势照常能用', async () => {
    const onBack = jest.fn();
    let setVisible!: (v: boolean) => void;
    function Host() {
      const [visible, setVisibleState] = useState(true);
      setVisible = setVisibleState;
      return (
        <EdgeBackSwipe
          enabled={visible}
          onBack={() => {
            onBack();
            setVisibleState(false);
          }}
        >
          <Text>页面</Text>
        </EdgeBackSwipe>
      );
    }
    const { getByTestId } = renderWithSettings(<Host />);
    const target = () => getByTestId('edge-back-page');
    expect(drag(target(), fromRight).claimed).toBe(true);
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
    expect(drag(target(), fromRight).claimed).toBe(false); // 关着：不接管
    act(() => setVisible(true)); // 马上又打开（这时复位定时器还在等）
    expect(drag(target(), fromRight).claimed).toBe(true);
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(2));
  });
});
