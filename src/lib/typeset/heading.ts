/**
 * 精排 · 章首版式：把一行章节标题拆成「小字序号」和「大字章名」。
 *
 * txt 里的标题千奇百怪（真实样本见 docs/reports/2026-12-24-next-level.md）：
 *   第一章 荒唐梦境 / 第476章 何以止战？ / 第1章开幕：正在前往… / 第三回：游龙戏蝶
 *   第一卷 七玄门风云 / 第三集 禹州篇 第四章 再见丽蝶 / 楔子 / 第60章 / 第七集完
 *
 * 纯函数，不依赖 react / react-native。解析不出来就原样返回（kind: 'plain'），
 * 宁可不拆，也不把标题拆坏。
 */

export type HeadingKind = 'chapter' | 'volume' | 'special' | 'plain';

export interface HeadingParts {
  kind: HeadingKind;
  /** 标题上方的小字一行（序号、卷名），没有就不显示。 */
  eyebrow?: string;
  /** 大字标题。 */
  title: string;
}

const NUM = '[0-9０-９零〇一二两三四五六七八九十百千万億壹贰叁肆伍陆柒捌玖拾佰仟]+';
const VOLUME_RE = new RegExp(`^(第${NUM}[卷集部篇]|卷${NUM})`);
const CHAPTER_RE = new RegExp(`^(第${NUM}[章回节话幕節話])`);
/** 卷章同行时，卷名后面出现的章级标记（前面必须是空白，免得误切卷名里的字）。 */
const INNER_CHAPTER_RE = new RegExp(`(?:^|\\s)(第${NUM}[章回节话幕節話])`);
const SPECIAL_WORDS = '楔\\s?子|序\\s?章|序\\s?言|引\\s?子|前\\s?言|后\\s?记|後\\s?記|尾\\s?声|终\\s?章|番外|特典|序';
const SPECIAL_RE = new RegExp(`^(${SPECIAL_WORDS})(?=$|[\\s：:、·—\\-])`);
const INNER_SPECIAL_RE = new RegExp(`(?:^|\\s)(${SPECIAL_WORDS})$`);
/** 序号和章名之间常见的分隔符。 */
const LEADING_SEP_RE = /^[\s：:、．.·—\-]+/;

function squash(s: string): string {
  return s.replace(/[\s　]+/g, ' ').trim();
}

function stripSep(s: string): string {
  return s.replace(LEADING_SEP_RE, '').trim();
}

function join(parts: Array<string | undefined>): string | undefined {
  const kept = parts.filter((p): p is string => !!p && p.length > 0);
  return kept.length > 0 ? kept.join(' · ') : undefined;
}

function build(kind: HeadingKind, eyebrow: string | undefined, title: string): HeadingParts {
  return eyebrow ? { kind, eyebrow, title } : { kind, title };
}

export function parseHeading(raw: string): HeadingParts {
  const s = squash(raw);

  const vol = VOLUME_RE.exec(s);
  if (vol) {
    const volOrd = vol[1];
    const rest = s.slice(volOrd.length).trim();

    // 卷章同行：第三集 禹州篇 第四章 再见丽蝶
    const inner = INNER_CHAPTER_RE.exec(rest);
    if (inner) {
      const at = inner.index + inner[0].length - inner[1].length;
      const volName = rest.slice(0, at).trim();
      const chName = stripSep(rest.slice(at + inner[1].length));
      return chName
        ? build('chapter', join([volOrd, volName, inner[1]]), chName)
        : build('chapter', join([volOrd, volName]), inner[1]);
    }
    // 第一集 天风之战 楔 子
    const innerSpecial = INNER_SPECIAL_RE.exec(rest);
    if (innerSpecial && innerSpecial.index > 0) {
      const volName = rest.slice(0, innerSpecial.index).trim();
      return build('chapter', join([volOrd, volName]), innerSpecial[1].replace(/\s/g, ''));
    }

    const name = stripSep(rest);
    // 第七集完 这类只多一个字的，不拆。
    if ([...name].length <= 1) return { kind: 'volume', title: s };
    return { kind: 'volume', eyebrow: volOrd, title: name };
  }

  const ch = CHAPTER_RE.exec(s);
  if (ch) {
    const name = stripSep(s.slice(ch[1].length));
    return name ? { kind: 'chapter', eyebrow: ch[1], title: name } : { kind: 'chapter', title: ch[1] };
  }

  const sp = SPECIAL_RE.exec(s);
  if (sp) {
    const word = sp[1].replace(/\s/g, '');
    const name = stripSep(s.slice(sp[1].length));
    return name ? { kind: 'special', eyebrow: word, title: name } : { kind: 'special', title: word };
  }

  return { kind: 'plain', title: s };
}
