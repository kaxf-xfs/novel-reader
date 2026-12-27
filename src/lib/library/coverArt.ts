/**
 * 定稿封面插画（assets/covers/*.jpg，683×1024，2:3）。
 *
 * 书从 .txt 导入，库里只有书名（BookRecord.title），没有封面字段，也没有稳定的
 * 外部书 id；所以按「归一化后的书名」对齐。没有插画的书继续走 buildCover() 的
 * 占位封面（纯色 + 头两个字），不动数据库、不用重新导入。
 *
 * 图片用 require 静态引用：Metro 把它们当成本地资源打进 JS 包/在线更新包，
 * 不需要改原生配置，也不需要重出 ipa。
 */
import type { ImageSourcePropType } from 'react-native';

/** 书名 → 插画。键是书名（不用带作者或副标题）；文件名用拼音，避免中文路径在打包工具里出岔子。 */
const COVER_ART: Readonly<Record<string, ImageSourcePropType>> = {
  春秋风华录: require('../../../assets/covers/chunqiu.jpg'),
  如影逐形: require('../../../assets/covers/ruying.jpg'),
  昊天传: require('../../../assets/covers/haotian.jpg'),
  凡人修仙传: require('../../../assets/covers/fanren.jpg'),
  魔天记: require('../../../assets/covers/motianji.jpg'),
  晚明: require('../../../assets/covers/wanming.jpg'),
  龙魂侠影: require('../../../assets/covers/longhun.jpg'),
  '无职转生：剑，魔法帽与恋爱系统': require('../../../assets/covers/wuzhi.jpg'),
  风月大陆: require('../../../assets/covers/fengyue.jpg'),
  // 创作区（电脑上 ai-writer 里自己在写的书）：书名就是 ai-writer 里的小说名，创作区首页直接拿它调 BookCover。
  江山美人赋: require('../../../assets/covers/jiangshan.jpg'),
  夏洛蒂娜女仆洋馆: require('../../../assets/covers/xialuodina.jpg'),
  神女赋: require('../../../assets/covers/shennv.jpg'),
  翻云覆雨: require('../../../assets/covers/fanyun.jpg'),
};

/**
 * 常见简称 → 书名。只放有把握的：比如《无职转生》同人在别处可能被叫成短名。
 */
const ALIASES: Readonly<Record<string, string>> = {
  无职转生: '无职转生：剑，魔法帽与恋爱系统',
};

/** 书名比较前去掉括号、引号、空白和常见标点，半角全角都当一样。 */
export function normalizeCoverTitle(title: string): string {
  return title
    .replace(/[《》「」【】〈〉“”‘’"'「」\s]/g, '')
    .replace(/[：:，,、。.·・—\-_~～]/g, '')
    .toLowerCase();
}

const ART_BY_KEY: Readonly<Record<string, ImageSourcePropType>> = Object.fromEntries(
  Object.entries(COVER_ART).map(([title, source]) => [normalizeCoverTitle(title), source]),
);

const ALIAS_KEY: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(ALIASES).map(([alias, title]) => [normalizeCoverTitle(alias), normalizeCoverTitle(title)]),
);

/** 按书名取定稿封面；没有就返回 null（调用方继续画占位封面）。 */
export function getCoverArt(title: string): ImageSourcePropType | null {
  const key = normalizeCoverTitle(title);
  if (!key) return null;
  const direct = ART_BY_KEY[key];
  if (direct) return direct;
  const canonical = ALIAS_KEY[key];
  if (canonical) return ART_BY_KEY[canonical] ?? null;
  // 导入的文件名常带后缀（「昊天传 作者：瘦不了」「凡人修仙传（精校版）」），按书名开头再找一次，取最长的那个。
  const prefixKeys = [...Object.keys(ART_BY_KEY), ...Object.keys(ALIAS_KEY)]
    .filter((k) => key.startsWith(k))
    .sort((a, b) => b.length - a.length);
  const hit = prefixKeys[0];
  if (!hit) return null;
  return ART_BY_KEY[hit] ?? ART_BY_KEY[ALIAS_KEY[hit]] ?? null;
}
