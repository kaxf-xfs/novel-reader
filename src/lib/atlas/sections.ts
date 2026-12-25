/**
 * 长卷 · 分段：把一本书的几千个章节归成十几二十段，地图才画得下、看得懂。
 *
 * 三种来源，按优先级：
 *  1. 解析器认出的卷（level 0：第一卷 七玄门风云）；
 *  2. 卷章同行的标题里带的卷前缀（第三集 禹州篇 第四章 …）；
 *  3. 都没有：按整百切（第 1–100 章）。
 *
 * 不变量：各段首尾相接、恰好覆盖全部章节，字节数之和等于全书。
 * 纯函数，不依赖 react / react-native。
 */

import { parseHeading } from '../typeset/heading';

/** 分段只需要章节记录里的这几个字段。 */
export interface AtlasChapter {
  index: number;
  title: string;
  level: 0 | 1;
  byteStart: number;
  byteEnd: number;
}

export interface AtlasSection {
  key: string;
  title: string;
  /** 段内首条 / 末条记录的下标（都包含）。卷标题自己也是一条记录。 */
  first: number;
  last: number;
  /** 段内真正的章数（不算卷标题那一条）；给人看的数字用这个。 */
  chapterCount: number;
  bytes: number;
}

/** 这么短的书不分段。 */
const SINGLE_SECTION_MAX = 60;
/** 段数上限：再多，卷列表就长得没法一眼看完。 */
const MAX_SECTIONS = 24;
const RUN_SIZES = [50, 100, 200, 500];
/** 一段最多这么多条记录：再多，展开时一次要画的柱子太多。 */
const MAX_SECTION_RECORDS = 500;
/** 只有一条记录、内容不足这么多字节的「卷」是「第七集完」这类标记，并进上一段。 */
const STUB_BYTES = 600;
/** 卷章同行至少要覆盖这么大比例的章节，才按它分段。 */
const PREFIX_COVERAGE = 0.8;

/** 一段记录里有几章正文（level 1）；全是卷标题时按记录数算，免得显示 0 章。 */
export function countChapters(chapters: readonly AtlasChapter[], first: number, last: number): number {
  let n = 0;
  for (let i = first; i <= last; i++) if (chapters[i].level === 1) n += 1;
  return n > 0 ? n : last - first + 1;
}

function make(chapters: AtlasChapter[], first: number, last: number, title: string): AtlasSection {
  return {
    key: `${first}-${last}`,
    title,
    first,
    last,
    chapterCount: countChapters(chapters, first, last),
    bytes: chapters[last].byteEnd - chapters[first].byteStart,
  };
}

function byVolumes(chapters: AtlasChapter[]): AtlasSection[] | null {
  const starts: number[] = [];
  chapters.forEach((c, i) => {
    if (c.level === 0) starts.push(i);
  });
  if (starts.length < 2) return null;

  const out: AtlasSection[] = [];
  if (starts[0] > 0) out.push(make(chapters, 0, starts[0] - 1, '开篇'));
  starts.forEach((start, k) => {
    const end = (starts[k + 1] ?? chapters.length) - 1;
    const sec = make(chapters, start, end, chapters[start].title.replace(/[\s　]+/g, ' ').trim());
    const prev = out[out.length - 1];
    if (prev && start === end && sec.bytes < STUB_BYTES) {
      out[out.length - 1] = make(chapters, prev.first, end, prev.title);
    } else {
      out.push(sec);
    }
  });
  return out.length >= 2 ? out : null;
}

/** 「第三集 · 禹州篇 · 第四章」→「第三集 禹州篇」；不是卷章同行就返回 null。 */
function volumePrefix(title: string): string | null {
  const parts = parseHeading(title);
  if (parts.kind !== 'chapter' || !parts.eyebrow) return null;
  const segs = parts.eyebrow.split(' · ');
  if (!/^(第.+[卷集部篇]|卷.+)$/.test(segs[0])) return null;
  // 最后一段是章序号（第四章）时去掉；「第一集 · 天风之战」+ 楔子 这种没有章序号，全留。
  const keep = /[章回节话幕節話]$/.test(segs[segs.length - 1]) ? segs.slice(0, -1) : segs;
  return keep.length > 0 ? keep.join(' ') : null;
}

function byTitlePrefix(chapters: AtlasChapter[]): AtlasSection[] | null {
  const prefixes = chapters.map((c) => volumePrefix(c.title));
  const covered = prefixes.filter((p) => p !== null).length;
  if (covered < chapters.length * PREFIX_COVERAGE) return null;

  const out: AtlasSection[] = [];
  let start = 0;
  let current = prefixes[0];
  for (let i = 1; i <= chapters.length; i++) {
    // 没前缀的零星章节（后记、番外）跟着前一段走。
    const p = i < chapters.length ? prefixes[i] ?? current : undefined;
    if (p !== current) {
      out.push(make(chapters, start, i - 1, current ?? '开篇'));
      start = i;
      current = p ?? null;
    }
  }
  return out.length >= 2 ? out : null;
}

function byRuns(chapters: AtlasChapter[]): AtlasSection[] {
  const n = chapters.length;
  if (n <= SINGLE_SECTION_MAX) return [make(chapters, 0, n - 1, '全书')];
  // 上万章的书宁可段数超一点，也不让单段超过上限。
  const size = RUN_SIZES.find((s) => Math.ceil(n / s) <= MAX_SECTIONS) ?? MAX_SECTION_RECORDS;
  const out: AtlasSection[] = [];
  for (let first = 0; first < n; first += size) {
    const last = Math.min(n - 1, first + size - 1);
    out.push(make(chapters, first, last, `第 ${first + 1}–${last + 1} 章`));
  }
  return out;
}

/**
 * 一卷太长就均分成几段（「第三卷 魔道入侵 · 1/3」）。
 * 地图展开一段时一章画一根柱子，一口气画上千根会卡。
 */
function splitOversized(chapters: AtlasChapter[], sections: AtlasSection[]): AtlasSection[] {
  const out: AtlasSection[] = [];
  for (const sec of sections) {
    const count = sec.last - sec.first + 1;
    if (count <= MAX_SECTION_RECORDS) {
      out.push(sec);
      continue;
    }
    const parts = Math.ceil(count / MAX_SECTION_RECORDS);
    const size = Math.ceil(count / parts);
    for (let k = 0; k < parts; k++) {
      const first = sec.first + k * size;
      const last = Math.min(sec.last, first + size - 1);
      out.push(make(chapters, first, last, `${sec.title} · ${k + 1}/${parts}`));
    }
  }
  return out;
}

export function buildSections(chapters: AtlasChapter[]): AtlasSection[] {
  if (chapters.length === 0) return [];
  const named = byVolumes(chapters) ?? byTitlePrefix(chapters);
  return named ? splitOversized(chapters, named) : byRuns(chapters);
}

/** 某一章落在第几段；越界时夹到最近的一段，没有段返回 -1。 */
export function sectionIndexOf(sections: AtlasSection[], chapterIndex: number): number {
  if (sections.length === 0) return -1;
  let lo = 0;
  let hi = sections.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sections[mid].last < chapterIndex) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
