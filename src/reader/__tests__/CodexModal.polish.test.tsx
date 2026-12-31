import { fireEvent } from '@testing-library/react-native';

import { EMPTY_CODEX, type Character, type Codex } from '../../lib/ai/codex';
import { renderWithSettings } from '../../test-utils/render';
import { CodexModal, type CodexModalProps } from '../CodexModal';
import { CODEX_BUSY_HINT } from '../CodexStatusBar';

const base: CodexModalProps = {
  visible: true,
  onClose: jest.fn(),
  configured: true,
  consented: true,
  onOpenSettings: jest.fn(),
  onConsent: jest.fn(),
  codex: EMPTY_CODEX,
  complete: true,
  versionMismatch: false,
  currentChapterLabel: '第十章',
  busy: false,
  progress: null,
  error: null,
  onComplete: jest.fn(),
  onRebuild: jest.fn(),
  onCancel: jest.fn(),
};

function char(over: Partial<Character>): Character {
  return { name: 'X', aliases: [], identity: [], groups: [], firstChapterIdx: 0, ...over };
}

const codex: Codex = {
  characters: [
    char({ name: '甲', identity: [{ text: '主角', idx: 1 }], groups: [{ name: '青云门', idx: 1 }] }),
    char({ name: '乙', identity: [{ text: '师父', idx: 1 }] }),
    char({ name: '丙' }),
  ],
  terms: [
    { name: '青云诀', category: '功法', def: [{ text: '入门吐纳法', idx: 1 }], firstChapterIdx: 0 },
    { name: '天南', category: '地理', def: [{ text: 'x'.repeat(120), idx: 1 }], firstChapterIdx: 0 },
  ],
  relations: [
    { from: '甲', to: '乙', kind: '师徒', idx: 1 },
    { from: '乙', to: '甲', kind: '仇敌', idx: 2 },
    { from: '乙', to: '丙', kind: '同门', idx: 2 },
  ],
};

describe('CodexModal — states', () => {
  it('loaded=false shows a loading placeholder, not the empty state', () => {
    const { getByTestId, queryByTestId } = renderWithSettings(<CodexModal {...base} loaded={false} />);
    expect(getByTestId('codex-loading')).toBeTruthy();
    expect(queryByTestId('codex-empty-fresh')).toBeNull();
  });

  it('hasReadChapters=false says to finish the first chapter', () => {
    const { getByTestId } = renderWithSettings(<CodexModal {...base} hasReadChapters={false} />);
    expect(getByTestId('codex-empty-no-chapters')).toHaveTextContent('读完第一章', { exact: false });
  });

  it('empty + idle shows the fresh state with a start button wired to onComplete', () => {
    const onComplete = jest.fn();
    const { getByTestId } = renderWithSettings(<CodexModal {...base} onComplete={onComplete} />);
    expect(getByTestId('codex-empty-fresh')).toHaveTextContent('还没有整理过这本书', { exact: false });
    fireEvent.press(getByTestId('codex-empty-start'));
    expect(onComplete).toHaveBeenCalled();
  });

  it('empty + incomplete offers exactly one way to start (no duplicate button in the status bar)', () => {
    const { getByTestId, queryByTestId } = renderWithSettings(<CodexModal {...base} complete={false} pendingChapters={30} />);
    expect(getByTestId('codex-empty-start')).toBeTruthy();
    expect(queryByTestId('codex-complete')).toBeNull();
  });

  it('empty + busy shows "正在第一次整理"', () => {
    const { getByTestId, queryByTestId } = renderWithSettings(<CodexModal {...base} busy progress={{ done: 3, total: 54 }} />);
    expect(getByTestId('codex-empty-busy')).toHaveTextContent('正在第一次整理', { exact: false });
    expect(queryByTestId('codex-empty-start')).toBeNull();
    expect(getByTestId('codex-progress')).toHaveTextContent('正在整理人物和设定 3/54…', { exact: false });
  });

  it('polish phase has its own wording and the keep-reading hint is shown', () => {
    const { getByTestId, getByText } = renderWithSettings(
      <CodexModal {...base} codex={codex} busy progress={{ done: 2, total: 10, phase: 'polish' }} />,
    );
    expect(getByTestId('codex-progress')).toHaveTextContent('正在润色人物简介 2/10…', { exact: false });
    expect(getByText(CODEX_BUSY_HINT)).toBeTruthy();
  });

  // 2026-12-30：进度按章数显示，从已经存好的位置数起；说明写清「离开也接着整理，要停按停止」。
  it('shows chapter-based progress ("已整理 x / 共 y 章") when the job reports chapters', () => {
    const { getByTestId } = renderWithSettings(
      <CodexModal {...base} codex={codex} busy progress={{ done: 2, total: 20, phase: 'extract', chapters: { done: 120, total: 300 } }} />,
    );
    expect(getByTestId('codex-progress')).toHaveTextContent('正在整理人物和设定 · 已整理 120 / 共 300 章');
    expect(getByTestId('codex-busy-hint')).toHaveTextContent('离开这本书也接着整理，要停按「停止」', { exact: false });
    expect(getByTestId('codex-busy-hint')).toHaveTextContent('回来自动接着整理', { exact: false });
    expect(getByTestId('codex-cancel')).toBeTruthy();
  });

  it('summarize phase counts chapters too ("已梳理 x / 共 y 章")', () => {
    const { getByTestId } = renderWithSettings(
      <CodexModal {...base} codex={codex} busy progress={{ done: 5, total: 200, phase: 'summarize', chapters: { done: 105, total: 300 } }} />,
    );
    expect(getByTestId('codex-progress')).toHaveTextContent('正在梳理已读章节 · 已梳理 105 / 共 300 章');
  });

  it('busy without progress still renders a status line; content stays visible', () => {
    const { getByTestId } = renderWithSettings(<CodexModal {...base} codex={codex} busy progress={null} />);
    expect(getByTestId('codex-progress')).toHaveTextContent('正在整理人物和设定…', { exact: false });
    expect(getByTestId('codex-character-甲')).toBeTruthy();
  });

  it('incomplete + idle shows pending count and keeps existing content visible', () => {
    const { getByTestId } = renderWithSettings(
      <CodexModal {...base} codex={codex} complete={false} pendingChapters={7} currentChapterLabel="第四十二章" />,
    );
    expect(getByTestId('codex-complete')).toHaveTextContent('第四十二章', { exact: false });
    expect(getByTestId('codex-character-甲')).toBeTruthy();
  });

  it('error shows the message and a retry button wired to onComplete', () => {
    const onComplete = jest.fn();
    const { getByTestId } = renderWithSettings(<CodexModal {...base} codex={codex} error="网络不通，请检查后重试。" onComplete={onComplete} />);
    expect(getByTestId('codex-error')).toHaveTextContent('网络不通', { exact: false });
    fireEvent.press(getByTestId('codex-retry'));
    expect(onComplete).toHaveBeenCalled();
  });

  it('rebuild needs an inline confirmation and can be cancelled', () => {
    const onRebuild = jest.fn();
    const { getByTestId, queryByTestId } = renderWithSettings(<CodexModal {...base} codex={codex} versionMismatch onRebuild={onRebuild} />);
    fireEvent.press(getByTestId('codex-rebuild'));
    fireEvent.press(getByTestId('codex-rebuild-cancel'));
    expect(onRebuild).not.toHaveBeenCalled();
    expect(queryByTestId('codex-rebuild-confirm')).toBeNull();
    expect(getByTestId('codex-rebuild')).toBeTruthy();
  });

  it('有章没整理全：说清是哪几章，并给重建入口（版本没变也给）', () => {
    const onRebuild = jest.fn();
    const { getByTestId, queryByTestId } = renderWithSettings(
      <CodexModal {...base} codex={codex} missedChapters={['第一章 甲', '第二章 乙', '第三章 丙', '第四章 丁']} onRebuild={onRebuild} />,
    );
    expect(getByTestId('codex-missed')).toHaveTextContent('有 4 章', { exact: false });
    expect(getByTestId('codex-missed')).toHaveTextContent('第一章 甲、第二章 乙、第三章 丙 等', { exact: false });
    expect(queryByTestId('codex-version-hint')).toBeNull();
    fireEvent.press(getByTestId('codex-rebuild'));
    fireEvent.press(getByTestId('codex-rebuild-confirm'));
    expect(onRebuild).toHaveBeenCalled();
  });

  // 内容审核挡章兜底（2026-12-30）：一行小字，两种文案。
  it('有章没整理出来：说是哪几章、给重建入口；不写「被审核挡下」「内容太多」', () => {
    const onRebuild = jest.fn();
    const { getByTestId, queryByTestId } = renderWithSettings(
      <CodexModal {...base} codex={codex} fallbackNote={{ skipped: ['第138章', '上架感言'], proCount: 14, proUsd: 0.03 }} onRebuild={onRebuild} />,
    );
    const el = getByTestId('codex-skipped');
    expect(el).toHaveTextContent('有 2 章没整理出来：第138章、上架感言。重建图鉴会再试一次（消耗 API）。');
    expect(el).not.toHaveTextContent('审核', { exact: false });
    expect(el).not.toHaveTextContent('内容太多', { exact: false });
    expect(queryByTestId('codex-pro-note')).toBeNull(); // 有没做出来的就只说这一行
    fireEvent.press(getByTestId('codex-rebuild'));
    fireEvent.press(getByTestId('codex-rebuild-confirm'));
    expect(onRebuild).toHaveBeenCalled();
  });

  it('都做出来了、只是有的章换了 Pro：说多花了多少，不给重建入口', () => {
    const { getByTestId, queryByTestId } = renderWithSettings(
      <CodexModal {...base} codex={codex} fallbackNote={{ skipped: [], proCount: 14, proUsd: 0.028 }} />,
    );
    expect(getByTestId('codex-pro-note')).toHaveTextContent('有 14 章换用 DeepSeek Pro 整理，多花约 $0.03。');
    expect(queryByTestId('codex-skipped')).toBeNull();
    expect(queryByTestId('codex-rebuild')).toBeNull();
  });

  it('换 Pro 到了上限：那一行里说明后面的没再换；花得很少写「不到 $0.01」', () => {
    const a = renderWithSettings(
      <CodexModal {...base} codex={codex} fallbackNote={{ skipped: ['第9章'], proCount: 60, proUsd: 0.12, capHit: true }} />,
    );
    expect(a.getByTestId('codex-skipped')).toHaveTextContent('到了上限（60 次）', { exact: false });
    a.unmount();
    const b = renderWithSettings(<CodexModal {...base} codex={codex} fallbackNote={{ skipped: [], proCount: 2, proUsd: 0.004 }} />);
    expect(b.getByTestId('codex-pro-note')).toHaveTextContent('有 2 章换用 DeepSeek Pro 整理，多花不到 $0.01。');
  });

  it('没有漏章、版本也没变：不出现重建那一块', () => {
    const { queryByTestId } = renderWithSettings(<CodexModal {...base} codex={codex} />);
    expect(queryByTestId('codex-missed')).toBeNull();
    expect(queryByTestId('codex-rebuild')).toBeNull();
  });

  it('进度条用总进度 ratio（小结和抽取交替时不来回跳）', () => {
    const { getByTestId } = renderWithSettings(
      <CodexModal {...base} codex={codex} busy progress={{ done: 1, total: 6, phase: 'extract', chapters: { done: 15, total: 320, ratio: 0.2 } }} />,
    );
    expect(getByTestId('codex-progress')).toHaveTextContent('已整理 15 / 共 320 章', { exact: false });
    expect(getByTestId('codex-progress-fill')).toHaveStyle({ width: '20%' });
  });

  it('search with no hits says so', () => {
    const { getByTestId } = renderWithSettings(<CodexModal {...base} codex={codex} />);
    fireEvent.changeText(getByTestId('codex-character-search'), '不存在的人');
    expect(getByTestId('codex-no-match')).toHaveTextContent('没有找到「不存在的人」', { exact: false });
  });

  it('gates hide all content', () => {
    const { queryByTestId } = renderWithSettings(<CodexModal {...base} codex={codex} consented={false} />);
    expect(queryByTestId('codex-character-甲')).toBeNull();
    expect(queryByTestId('codex-tab-terms')).toBeNull();
  });
});

describe('CodexModal — characters', () => {
  it('ranks the most connected character first and shows the count', () => {
    const { getByTestId, getAllByTestId } = renderWithSettings(<CodexModal {...base} codex={codex} />);
    // 数量并进了搜索框的提示里，不再单独占一行
    expect(getByTestId('codex-character-search').props.placeholder).toBe('搜索 3 个人物、别名或势力');
    const ids = getAllByTestId(/^codex-character-[甲乙丙]$/).map((n) => n.props.testID);
    expect(ids[0]).toBe('codex-character-乙');
  });

  it('puts presentNames in a pinned group, not repeated in the rest', () => {
    const { getByText, getAllByTestId } = renderWithSettings(<CodexModal {...base} codex={codex} presentNames={['丙']} />);
    expect(getByText('本章出场 1')).toBeTruthy();
    expect(getByText('全部人物 2')).toBeTruthy();
    expect(getAllByTestId('codex-character-丙')).toHaveLength(1);
  });

  it('does not group while searching', () => {
    const { getByTestId, queryByText } = renderWithSettings(<CodexModal {...base} codex={codex} presentNames={['丙']} />);
    fireEvent.changeText(getByTestId('codex-character-search'), '甲');
    expect(queryByText('本章出场 1')).toBeNull();
  });

  it('has a back stack: A -> B -> back to A -> back to the list', () => {
    const { getByTestId, queryByTestId } = renderWithSettings(<CodexModal {...base} codex={codex} />);
    fireEvent.press(getByTestId('codex-character-甲'));
    expect(getByTestId('codex-character-detail')).toHaveTextContent('主角', { exact: false });
    fireEvent.press(getByTestId('codex-relation-乙'));
    expect(getByTestId('codex-character-detail')).toHaveTextContent('师父', { exact: false });
    fireEvent.press(getByTestId('codex-character-back'));
    expect(getByTestId('codex-character-detail')).toHaveTextContent('主角', { exact: false });
    fireEvent.press(getByTestId('codex-character-back'));
    expect(queryByTestId('codex-character-detail')).toBeNull();
    expect(getByTestId('codex-character-list')).toBeTruthy();
  });

  it('merges multiple relations with one person into one row', () => {
    const { getByTestId } = renderWithSettings(<CodexModal {...base} codex={codex} />);
    fireEvent.press(getByTestId('codex-character-甲'));
    expect(getByTestId('codex-relation-乙')).toHaveTextContent('师徒 / 仇敌', { exact: false });
  });

  it('says so when a character has no relations (and draws no graph)', () => {
    const { getByTestId, queryByTestId } = renderWithSettings(
      <CodexModal {...base} codex={{ ...codex, relations: [] }} />,
    );
    fireEvent.press(getByTestId('codex-character-甲'));
    expect(getByTestId('codex-no-relations')).toBeTruthy();
    expect(queryByTestId('ego-graph')).toBeNull();
  });

  it('shows the ask-AI button only when onAskAbout is given', () => {
    const onAsk = jest.fn();
    const a = renderWithSettings(<CodexModal {...base} codex={codex} />);
    fireEvent.press(a.getByTestId('codex-character-甲'));
    expect(a.queryByTestId('codex-ask-about')).toBeNull();
    a.unmount();
    const b = renderWithSettings(<CodexModal {...base} codex={codex} onAskAbout={onAsk} />);
    fireEvent.press(b.getByTestId('codex-character-甲'));
    expect(b.getByTestId('codex-ask-about')).toHaveTextContent('问 AI：甲', { exact: false });
    fireEvent.press(b.getByTestId('codex-ask-about'));
    expect(onAsk).toHaveBeenCalledWith('甲');
  });

  it('timeline: sorted by idx, collapsed to the latest 6, expandable with a count', () => {
    const events = Array.from({ length: 10 }, (_, i) => ({ text: `事件${10 - i}`, idx: 10 - i })); // 故意倒序
    const c = { ...codex, characters: [char({ name: '甲', events }), ...codex.characters.slice(1)] };
    const { getByTestId, queryByText, getByText } = renderWithSettings(<CodexModal {...base} codex={c} />);
    fireEvent.press(getByTestId('codex-character-甲'));
    expect(queryByText('事件10')).toBeTruthy();
    expect(queryByText('事件5')).toBeTruthy();
    expect(queryByText('事件4')).toBeNull();
    expect(getByTestId('codex-events-toggle')).toHaveTextContent('展开全部 10 条', { exact: false });
    fireEvent.press(getByTestId('codex-events-toggle'));
    expect(getByText('事件1')).toBeTruthy();
    expect(getByTestId('codex-events-toggle')).toHaveTextContent('收起', { exact: false });
  });

  it('survives long names, a 200-char bio, 30 events and 8+ neighbors', () => {
    const names = Array.from({ length: 12 }, (_, i) => `邻居名字很长很长${i}`);
    const c: Codex = {
      characters: [
        char({
          name: '八个字的人名啊啊啊',
          bio: [{ text: '长'.repeat(200), idx: 1 }],
          groups: [{ name: '十二个字的势力名字啊啊啊啊', idx: 1 }],
          events: Array.from({ length: 30 }, (_, i) => ({ text: `经历${i}`, idx: i })),
        }),
        ...names.map((n) => char({ name: n })),
      ],
      terms: [],
      relations: names.map((n, i) => ({ from: '八个字的人名啊啊啊', to: n, kind: '结盟', idx: i })),
    };
    const { getByTestId } = renderWithSettings(<CodexModal {...base} codex={c} />);
    fireEvent.press(getByTestId('codex-character-八个字的人名啊啊啊'));
    expect(getByTestId('ego-hidden-note')).toHaveTextContent('另有 4 人', { exact: false });
    expect(getByTestId('codex-events-toggle')).toHaveTextContent('展开全部 30 条', { exact: false });
  });
});

describe('CodexModal — terms and relations tabs', () => {
  it('filters terms by category chip and shows counts', () => {
    const { getByTestId, queryByText } = renderWithSettings(<CodexModal {...base} codex={codex} />);
    fireEvent.press(getByTestId('codex-tab-terms'));
    expect(getByTestId('codex-term-chip-all')).toHaveTextContent('全部 2', { exact: false });
    expect(getByTestId('codex-term-chip-功法')).toHaveTextContent('功法 1', { exact: false });
    fireEvent.press(getByTestId('codex-term-chip-功法'));
    expect(queryByText('天南')).toBeNull();
    expect(queryByText('青云诀')).toBeTruthy();
  });

  it('long definitions are tappable to expand/collapse', () => {
    const { getByTestId, getByText } = renderWithSettings(<CodexModal {...base} codex={codex} />);
    fireEvent.press(getByTestId('codex-tab-terms'));
    expect(getByText('展开')).toBeTruthy();
    fireEvent.press(getByTestId('codex-term-天南'));
    expect(getByText('收起')).toBeTruthy();
  });

  it('tab is named 关系 and tapping a roster node opens that character card', () => {
    const { getByTestId, getByText } = renderWithSettings(<CodexModal {...base} codex={codex} />);
    expect(getByText('关系')).toBeTruthy();
    fireEvent.press(getByTestId('codex-tab-graph'));
    fireEvent.press(getByTestId('roster-node-乙'));
    expect(getByTestId('codex-character-detail')).toHaveTextContent('师父', { exact: false });
  });
});
