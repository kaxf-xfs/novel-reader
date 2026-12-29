/**
 * 入戏界面测试的共用夹具：一本小书、图鉴、假的模型服务、把 RoleplayModal 渲染出来。
 * 示例文字是为测试现写的，不是任何一本真实小说的内容。
 */
import { render } from '@testing-library/react-native';

import type { Character, Codex } from '../../../lib/ai/codex';
import { resetStreamState } from '../../../lib/roleplay/engine';
import { createMemoryRoleplayStore, type RoleplayStore } from '../../../lib/roleplay/store';
import { TEST_CONFIG, dossierReply, fakeFetch, kindOf, seedBook, type FakeReply, type FakeRequest } from '../../../lib/roleplay/testing/fixtures';
import { InMemorySettingsGateway } from '../../../lib/settings/store';
import { SettingsProvider } from '../../../settings/SettingsContext';
import { __resetLiveSessions } from '../liveSessions';
import { RoleplayModal, type RoleplayModalProps } from '../RoleplayModal';

/** 未读的部分都带着这几个词；任何外发请求里出现它们就是剧透。 */
export const UNREAD = ['雪崩', '公主', '毒酒'];

export const BOOK = [
  { title: '第一章 初见', blocks: ['营里起了风。', '阿岚掀开帐帘，眉眼清秀，一身短甲。', '她看了石九一眼：“你来做什么？”', '石九没有答话。'] },
  {
    title: '第二章 夜谈',
    blocks: ['石九坐在火边。', '阿岚把刀放下，挨着他坐了。', '火光照着两个人。', '阿岚忽然说起一场雪崩。', '石九递给她一杯毒酒。'],
  },
  { title: '第三章 未读', blocks: ['阿岚原来是公主。', '石九死于雪崩。'] },
];
/** 读到第二章第 3 段（「火光照着两个人。」）。 */
export const POS = { chapterIdx: 1, blockIdx: 3 };
export const CHAPTER_LABEL = '第二章 夜谈';

function person(name: string, events: number): Character {
  return {
    name,
    aliases: [],
    identity: [{ text: '营里的人', idx: 0 }],
    groups: [],
    firstChapterIdx: 0,
    events: Array.from({ length: events }, (_, i) => ({ text: `事${i}`, idx: 0 })),
  };
}

/** 石九最要紧（排第一），阿岚其次，老马垫底。 */
export const CODEX: Codex = {
  characters: [person('阿岚', 2), person('石九', 3), person('老马', 0)],
  terms: [],
  relations: [{ from: '石九', to: '阿岚', kind: '旧识', idx: 0 }],
};

export type Reply = (req: FakeRequest) => FakeReply | Promise<FakeReply>;

/** 默认的假模型把设定「整理」成这一句。 */
export const TIDIED_NOTE = '伙房的伙夫，和阿岚不熟，只见过几面。';

/** 默认的假模型：立传、出卡、想由头、整理设定、写正文各回一份合法的。 */
export const defaultReply: Reply = (req) => {
  const k = kindOf(req);
  if (k === 'dossier') return dossierReply(req.body.messages[0].content.includes('人物「阿岚」') ? '阿岚' : '石九');
  if (k === 'cards') return '{"summary":"两人说了话","cards":[{"title":"石九拨旺火堆","desc":"火快灭了"},{"title":"石九添柴","desc":"夜还长"}]}';
  if (k === 'ideas') return '{"ideas":["雨夜，帐中","清晨，河边"]}';
  if (k === 'tidy') return TIDIED_NOTE;
  return '阿岚抬起眼：“坐。”';
};

/** 写正文的请求一直不回，直到被取消（测「停止」用）；别的照 reply 回。 */
export function hangingWrites(base: typeof fetch): typeof fetch {
  const f = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as FakeRequest['body'];
    if (kindOf({ url: '', body }) !== 'write') return base(input, init);
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const e = new Error('aborted');
        e.name = 'AbortError';
        reject(e);
      });
    });
  };
  return f as typeof fetch;
}

export interface SetupOptions {
  reply?: Reply;
  props?: Partial<RoleplayModalProps>;
  store?: RoleplayStore;
  /** 把假的 fetch 再包一层（比如 hangingWrites）。 */
  wrapFetch?: (f: typeof fetch) => typeof fetch;
}

/** 写正文的请求先压着，release() 之后才照 reply 回（测「离开了还接着写」用）。 */
export function gatedWrites() {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((r) => (open = r));
  const wrap = (base: typeof fetch): typeof fetch => {
    const f = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as FakeRequest['body'];
      if (kindOf({ url: '', body }) !== 'write') return base(input, init);
      return gate.then(() => base(input, init));
    };
    return f as typeof fetch;
  };
  return { wrap, release: () => open() };
}

export function setupRoleplay(opts: SetupOptions = {}) {
  resetStreamState();
  // 上一个测试留在后台写的状态机（模块级）停掉、清掉
  __resetLiveSessions();
  const seeded = seedBook(BOOK);
  const store = opts.store ?? createMemoryRoleplayStore();
  const fake = fakeFetch(opts.reply ?? defaultReply);
  const fetchImpl = opts.wrapFetch ? opts.wrapFetch(fake.fetch) : fake.fetch;
  const onClose = jest.fn();
  const onOpenSettings = jest.fn();
  const onConsent = jest.fn();
  const gateway = new InMemorySettingsGateway();
  const base: RoleplayModalProps = {
    visible: true,
    onClose,
    configured: true,
    consented: true,
    onOpenSettings,
    onConsent,
    book: seeded.book,
    chapters: seeded.chapters,
    fs: seeded.fs,
    aiConfig: TEST_CONFIG,
    getPos: () => POS,
    currentChapterLabel: CHAPTER_LABEL,
    codex: CODEX,
    presentNames: ['阿岚'],
    store,
    fetchStream: fetchImpl,
    fetchPlain: fetchImpl,
    ...opts.props,
  };
  const tree = (over: Partial<RoleplayModalProps> = {}) => (
    <SettingsProvider gateway={gateway}>
      <RoleplayModal {...base} {...over} />
    </SettingsProvider>
  );
  const utils = render(tree());
  return {
    ...utils,
    seeded,
    store,
    requests: fake.requests,
    onClose,
    onOpenSettings,
    onConsent,
    /** 用新的 props 重渲染（关掉再开、换阅读位置）。 */
    update: (over: Partial<RoleplayModalProps>) => utils.rerender(tree(over)),
  };
}
