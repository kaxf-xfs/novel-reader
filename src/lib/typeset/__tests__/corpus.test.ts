/* @jest-environment node */
/**
 * 精排在 9 本真实样本上的验证（reference/example_novels，gitignore，CI 里自动跳过）。
 *
 * 合成用例证明规则对；这里证明规则在真书上不闯祸：
 *  - 一行都不能丢字、不能抛错；
 *  - 被隐藏的只能是站点水印，正文一行都不能误伤；
 *  - 章节标题拆完不能丢字。
 */
import fs from 'fs';
import path from 'path';

import { decodeToUtf8 } from '../../encoding/index';
import { parseChapters } from '../../parser/index';
import { splitBlocks } from '../../reader/blocks';
import { NOVELS_DIR, describeCorpus } from '../../../test-utils/corpus';
import { typesetBlock, type TypesetOptions } from '../index';
import { parseHeading } from '../heading';
import { isSceneDivider, isSiteWatermark } from '../lines';
import { normalizePunct } from '../punct';

const ALL: TypesetOptions = { layout: true, dialogue: true, cleanup: true };

const BOOKS = [
  '《昊天传》.txt',
  '《春秋风华录》 .txt',
  '《风月大陆》.txt',
  '凡人修仙传.txt',
  '如影逐形.txt',
  '无职转生：剑，魔法帽与恋爱系统.txt',
  '晚明.txt',
  '魔天记.txt',
  '龙魂侠影.txt',
];

interface Survey {
  lines: string[];
  hidden: string[];
  dividers: number;
  changed: number;
  dialogueLines: number;
  titles: string[];
}

const cache = new Map<string, Survey>();

function survey(file: string): Survey {
  const hit = cache.get(file);
  if (hit) return hit;
  const text = decodeToUtf8(new Uint8Array(fs.readFileSync(path.join(NOVELS_DIR, file))));
  const lines = splitBlocks(text);
  const s: Survey = { lines, hidden: [], dividers: 0, changed: 0, dialogueLines: 0, titles: [] };
  for (const line of lines) {
    const node = typesetBlock(line, false, ALL);
    if (node.kind === 'hidden') s.hidden.push(line);
    else if (node.kind === 'divider') s.dividers += 1;
    else if (node.kind === 'paragraph') {
      const shown = node.runs.map((r) => r.text).join('');
      if (shown !== line) s.changed += 1;
      if (node.runs.some((r) => r.dialogue)) s.dialogueLines += 1;
    }
  }
  s.titles = parseChapters(text).chapters.map((c) => c.title);
  cache.set(file, s);
  return s;
}

/** 去掉空白和标题里用作分隔的符号，只比「字」。 */
const lettersOf = (t: string) => t.replace(/[\s　：:、．.·—\-]/g, '');

describeCorpus('精排 × 真实样本', () => {
  it.each(BOOKS)('%s：每一行排完都不丢字，标点规范是幂等的', (file) => {
    const { lines } = survey(file);
    expect(lines.length).toBeGreaterThan(1000);
    for (const line of lines) {
      const node = typesetBlock(line, false, ALL);
      if (node.kind !== 'paragraph') continue;
      const shown = node.runs.map((r) => r.text).join('');
      const expected = normalizePunct(line);
      if (shown !== expected) throw new Error(`runs 拼不回去：${line.slice(0, 60)}`);
      if (normalizePunct(expected) !== expected) throw new Error(`不幂等：${line.slice(0, 60)}`);
      // 规范标点只换符号：汉字一个不多一个不少
      if (shown.replace(/[^㐀-鿿]/g, '') !== line.replace(/[^㐀-鿿]/g, '')) {
        throw new Error(`汉字变了：${line.slice(0, 60)}`);
      }
    }
  });

  it.each(BOOKS)('%s：被隐藏的行全是站点水印（带网址或域名的短行）', (file) => {
    const { hidden } = survey(file);
    for (const line of hidden) {
      expect(isSiteWatermark(line)).toBe(true);
      expect([...line].length).toBeLessThanOrEqual(90);
      // 一行里要么有网址 / 域名，要么是下载站插的「章节内容开始」框线
      expect(line).toMatch(/[a-zA-Zａ-ｚＡ-Ｚ]{3,}|章节内容/);
    }
  });

  it('隐藏的水印行数量和人工核对过的一致', () => {
    const counts = Object.fromEntries(BOOKS.map((f) => [f, survey(f).hidden.length]));
    expect(counts).toMatchInlineSnapshot(`
{
  "《昊天传》.txt": 0,
  "《春秋风华录》 .txt": 0,
  "《风月大陆》.txt": 0,
  "凡人修仙传.txt": 2,
  "如影逐形.txt": 194,
  "无职转生：剑，魔法帽与恋爱系统.txt": 2,
  "晚明.txt": 2,
  "魔天记.txt": 2,
  "龙魂侠影.txt": 0,
}
`);
  });

  it('被隐藏的行逐条核对过：全是站点广告，没有一行正文', () => {
    // 全角字母、全角句点折成半角再比（DＩUＳHUWU．COＭ 这种防屏蔽写法）
    const fold = (l: string) => l.normalize('NFKC').toLowerCase();
    const unique = (f: string) => [...new Set(survey(f).hidden)];

    // 三本知轩藏书的精校本：文件头尾各一行
    for (const f of ['凡人修仙传.txt', '晚明.txt', '魔天记.txt']) {
      expect(unique(f)).toEqual(['更多精校小说尽在知轩藏书下载：https://zxcs.zip/']);
    }
    expect(unique('无职转生：剑，魔法帽与恋爱系统.txt').map((l) => l.slice(0, 24))).toEqual([
      '------章节内容开始-------',
      '更多电子书请访问爱下电子书,简体:https:/',
    ]);
    // 如影逐形：194 行、130 多种写法，全是同一个下载站插进正文的广告
    const diushu = survey('如影逐形.txt').hidden;
    expect(diushu.length).toBe(194);
    expect(unique('如影逐形.txt').length).toBeGreaterThan(100);
    for (const line of diushu) expect(fold(line)).toContain('diushuwu.com');
  });

  it('场景分隔行都被认出来', () => {
    const counts = Object.fromEntries(BOOKS.map((f) => [f, survey(f).dividers]));
    expect(counts).toMatchInlineSnapshot(`
{
  "《昊天传》.txt": 1,
  "《春秋风华录》 .txt": 0,
  "《风月大陆》.txt": 399,
  "凡人修仙传.txt": 4,
  "如影逐形.txt": 0,
  "无职转生：剑，魔法帽与恋爱系统.txt": 5,
  "晚明.txt": 4,
  "魔天记.txt": 4,
  "龙魂侠影.txt": 33,
}
`);
    for (const f of BOOKS) {
      // 没认出来的纯符号行应该为零
      const missed = survey(f).lines.filter(
        (l) => /^[\s　*＊\-—－=＝※☆★]+$/.test(l) && [...l.replace(/[\s　]/g, '')].length >= 3 && !isSceneDivider(l),
      );
      expect(missed).toEqual([]);
    }
  });

  it('标点规范和对话着色各自影响了多少行', () => {
    const stats = Object.fromEntries(
      BOOKS.map((f) => {
        const s = survey(f);
        const pct = (n: number) => `${((n / s.lines.length) * 100).toFixed(1)}%`;
        return [f, { 改了标点: pct(s.changed), 有对话: pct(s.dialogueLines) }];
      }),
    );
    expect(stats).toMatchInlineSnapshot(`
{
  "《昊天传》.txt": {
    "改了标点": "1.6%",
    "有对话": "52.7%",
  },
  "《春秋风华录》 .txt": {
    "改了标点": "2.9%",
    "有对话": "30.0%",
  },
  "《风月大陆》.txt": {
    "改了标点": "0.9%",
    "有对话": "40.8%",
  },
  "凡人修仙传.txt": {
    "改了标点": "0.0%",
    "有对话": "27.9%",
  },
  "如影逐形.txt": {
    "改了标点": "0.0%",
    "有对话": "62.3%",
  },
  "无职转生：剑，魔法帽与恋爱系统.txt": {
    "改了标点": "3.9%",
    "有对话": "18.6%",
  },
  "晚明.txt": {
    "改了标点": "0.0%",
    "有对话": "55.2%",
  },
  "魔天记.txt": {
    "改了标点": "0.0%",
    "有对话": "24.2%",
  },
  "龙魂侠影.txt": {
    "改了标点": "0.1%",
    "有对话": "50.7%",
  },
}
`);
  });

  it.each(BOOKS)('%s：章节标题拆成「序号 + 章名」后一个字都不少', (file) => {
    const { titles } = survey(file);
    for (const title of titles) {
      const parts = parseHeading(title);
      expect(parts.title.length).toBeGreaterThan(0);
      const rebuilt = lettersOf(`${parts.eyebrow ?? ''}${parts.title}`);
      if (rebuilt !== lettersOf(title)) throw new Error(`标题丢字：「${title}」→ ${JSON.stringify(parts)}`);
    }
  });

  it('标题版式的分布', () => {
    const dist = Object.fromEntries(
      BOOKS.map((f) => {
        const kinds: Record<string, number> = {};
        for (const t of survey(f).titles) {
          const k = parseHeading(t).kind;
          kinds[k] = (kinds[k] ?? 0) + 1;
        }
        return [f, kinds];
      }),
    );
    expect(dist).toMatchInlineSnapshot(`
{
  "《昊天传》.txt": {
    "chapter": 98,
  },
  "《春秋风华录》 .txt": {
    "chapter": 212,
    "special": 1,
  },
  "《风月大陆》.txt": {
    "chapter": 368,
    "volume": 1,
  },
  "凡人修仙传.txt": {
    "chapter": 2451,
    "volume": 12,
  },
  "如影逐形.txt": {
    "chapter": 412,
  },
  "无职转生：剑，魔法帽与恋爱系统.txt": {
    "chapter": 464,
    "volume": 3,
  },
  "晚明.txt": {
    "chapter": 570,
    "special": 1,
    "volume": 6,
  },
  "魔天记.txt": {
    "chapter": 1584,
    "volume": 7,
  },
  "龙魂侠影.txt": {
    "chapter": 511,
    "plain": 2,
    "special": 1,
    "volume": 51,
  },
}
`);
  });
});
