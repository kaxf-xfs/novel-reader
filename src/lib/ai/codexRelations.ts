/**
 * 增量 8.5: 关系呈现从整体网状图改为按势力分组的树状/标签列表。空间布局算法
 * （原 factionLayout.ts 的 layoutFactionGraph）已删除；分组逻辑（primaryGroup/
 * UNGROUPED）本身没问题，保留并导出。
 *
 * 关键红线：Relation.kind 的方向是 LLM 逐块独立推断的自由文本，没有跨块一致性
 * 校验，codexMerge.ts 的去重 key 含 kind 但不含方向无关性，会让 (A,B,师徒) 和
 * (B,A,师徒) 同时保留。buildGroupedRoster 在建树前必须把树类关系按无序对+kind
 * 归一化，合并互为反向的重复关系，且已经挂树的这对关系不能再落进芯片。
 */
import type { Character, Relation } from './codex';
import { characterScore, relationDegrees } from './codexRank';
import { kinTerm, kinTermOf } from './kinTerm';

export const UNGROUPED = '散';

export function primaryGroup(c: Character): string | null {
  if (!c.groups.length) return null;
  return c.groups.reduce((best, g) => (g.idx > best.idx ? g : best)).name;
}

/**
 * 能挂成上下级树的关系。v3 词表里是「亲属（只算上下辈，见 isTreeKind）/ 师徒 / 主仆 / 上下级」
 *（抽取约定了方向：长→幼、师→徒、主→仆、上→下，正好是「from 在上」）；其余是旧图鉴里自由文本的
 * 常见写法，照旧认。
 */
export const TREE_KINDS: ReadonlySet<string> = new Set([
  '亲属', '师徒', '师父', '师傅', '徒弟', '父子', '母子', '父女', '母女', '亲缘', '血缘', '家族', '主仆', '上下级',
]);

/** 去掉括注的关系词：「师徒（记名弟子）」→「师徒」。旧数据、模型把说明写进 kind 时都会有括注。 */
export function baseKind(kind: string): string {
  const cut = kind.search(/[（(]/u);
  return (cut > 0 ? kind.slice(0, cut) : kind).trim();
}

/**
 * 「亲属」里只有上下辈的才挂树（父子、母女、养父子、祖孙、叔侄、舅甥、婆媳、翁婿……）。兄妹、姐弟、
 * 堂表亲是平辈，挂成上下级就成了「妹妹是哥哥的孩子」，当标签显示。说明里带平辈字眼的（「同父异母兄妹」
 * 「表叔侄」）一律按平辈算，没有说明的也不挂——拿不准就不画成上下级。
 */
const KIN_VERTICAL_RE = /[父母][子女]|父母|祖孙|爷孙|[叔伯姑][侄甥]|[舅姨]甥|婆媳|翁婿|岳婿|公媳/u;
const KIN_LATERAL_RE = /[兄弟姐妹姊嫂堂表]|妯娌|连襟/u;

function isVerticalKin(detail: string): boolean {
  return KIN_VERTICAL_RE.test(detail) && !KIN_LATERAL_RE.test(detail);
}

/** kind 里的括注（旧数据、模型把说明写进 kind）：「亲属（父子）」→「父子」。 */
function kindBracket(kind: string): string {
  return /[（(]\s*(.+?)\s*[）)]\s*$/u.exec(kind)?.[1] ?? '';
}

/** 这条关系能不能挂成上下级树。「亲属」要看说明（note，没有就看 kind 的括注）是不是上下辈。 */
export function isTreeKind(kind: string, note?: string): boolean {
  const base = baseKind(kind);
  if (base === '亲属') return isVerticalKin(note?.trim() || kindBracket(kind));
  return TREE_KINDS.has(base);
}

/** 界面上显示的关系：有说明就带上（「亲属（父子）」），没有（旧数据）就是 kind 本身。 */
export function relationLabel(r: Pick<Relation, 'kind' | 'note'>): string {
  const note = r.note?.trim();
  return note && note !== r.kind ? `${r.kind}（${note}）` : r.kind;
}

/** 连线上放得下的字数。 */
const SHORT_LABEL_MAX = 4;

/**
 * 放不下长字的地方（关系图连线上）用的短写法：亲属的说明够短就原样写（「生父」「哥哥」「姐姐」——归成
 * 「父子」「兄弟」「姐妹」会把晚辈一头的性别说错：父亲和女儿、哥哥和妹妹）；太长的写亲属词
 *（「父子，表面不认亲」→「父子」）；亲属词归不出来又太长的（「被保罗一家视为家人」）就只写「亲属」。
 * 其余只写关系词。
 */
export function relationShortLabel(r: Pick<Relation, 'kind' | 'note'>): string {
  if (baseKind(r.kind) === '亲属') {
    const raw = r.note?.trim() ?? '';
    if (raw && [...raw].length <= SHORT_LABEL_MAX) return raw;
    const term = kinTerm(r.note);
    if (term && [...term].length <= SHORT_LABEL_MAX) return term;
  }
  return baseKind(r.kind) || r.kind;
}

/**
 * 同一对人的几条关系算不算「同一句话」的键：亲属按亲属词（旧图鉴里同一对人的「父子」可能存了好几条，
 * 说明各不相同），其余按显示的文字。
 */
function relationDisplayKey(r: Pick<Relation, 'kind' | 'note'>): string {
  const term = kinTermOf(r);
  return term ? `亲属|${term}` : relationLabel(r);
}

export interface RelationChip {
  otherName: string;
  /** 显示用的文字（relationLabel）。 */
  kind: string;
}

/** 建芯片时用：带着去重键，交出去之前拿掉。 */
interface KeyedChip extends RelationChip {
  key: string;
}

export interface RosterNode {
  name: string;
  subtitle?: string;
  depth: number;
  chips: RelationChip[];
}

export interface GroupSection {
  group: string;
  nodes: RosterNode[];
}

function sortedPairKey(a: string, b: string, kind: string): string {
  const [x, y] = [a, b].sort();
  return `${x}|${y}|${kind}`;
}

export function buildGroupedRoster(characters: Character[], relations: Relation[]): GroupSection[] {
  const charByName = new Map(characters.map((c) => [c.name, c]));
  const groupOf = new Map<string, string>(characters.map((c) => [c.name, primaryGroup(c) ?? UNGROUPED]));

  // 1) 归一化树类关系：互为反向的同一对+kind 合并成一条，方向按较小 idx 的那次
  //    揭示为准（更早出现的判断更值得信任；平局按 from 字符序，保证确定性）。
  //    同一对人的「亲属」说法不一（既有父女又有兄妹——合并会把不同说明都留下）：哪条对说不准，
  //    这一对都当标签显示，不挂树（挂了树，另一条说法就被「树边与芯片互斥」挡掉了）。
  const pairKey = (r: Relation) => [r.from, r.to].sort().join('|');
  const mixedKinPairs = new Set<string>();
  for (const r of relations) {
    if (baseKind(r.kind) === '亲属' && !isTreeKind(r.kind, r.note)) mixedKinPairs.add(pairKey(r));
  }
  const treeRelBySortedKey = new Map<string, Relation>();
  const nonTreeRelations: Relation[] = [];
  for (const r of relations) {
    if (!isTreeKind(r.kind, r.note) || (baseKind(r.kind) === '亲属' && mixedKinPairs.has(pairKey(r)))) {
      nonTreeRelations.push(r);
      continue;
    }
    const key = sortedPairKey(r.from, r.to, baseKind(r.kind));
    const existing = treeRelBySortedKey.get(key);
    if (!existing) {
      treeRelBySortedKey.set(key, r);
    } else if (r.idx < existing.idx || (r.idx === existing.idx && r.from < existing.from)) {
      treeRelBySortedKey.set(key, r); // 更早揭示（或确定性平局）的方向胜出
    }
  }
  const canonicalTreeRelations = [...treeRelBySortedKey.values()];

  // 2) 组内建树：只在同组内的树类关系里建父子关系；跨组的树类关系降级为芯片。
  const parentOf = new Map<string, string>(); // child -> parent，先到者赢（防环/多父）
  const childrenOf = new Map<string, string[]>();
  const treePairsRendered = new Set<string>(); // "A|B" 双向 key，标记这对已经是树边，芯片阶段要跳过
  for (const r of canonicalTreeRelations) {
    const gf = groupOf.get(r.from);
    const gt = groupOf.get(r.to);
    if (gf === undefined || gt === undefined || gf !== gt) {
      nonTreeRelations.push(r); // 跨组的树类关系当芯片处理
      continue;
    }
    if (parentOf.has(r.to)) continue; // 已经有父节点了（先到者赢，防止多父/环）
    if (isAncestor(parentOf, r.from, r.to)) continue; // 会成环，跳过，保留为孤儿（不建这条边）
    parentOf.set(r.to, r.from);
    childrenOf.set(r.from, [...(childrenOf.get(r.from) ?? []), r.to]);
    const [x, y] = [r.from, r.to].sort();
    treePairsRendered.add(`${x}|${y}`);
  }

  // 3) 非树关系（含跨组树类关系降级）→ 芯片，排除已经渲染为树边的那一对。
  const chipsByName = new Map<string, KeyedChip[]>();
  for (const r of nonTreeRelations) {
    const [x, y] = [r.from, r.to].sort();
    if (treePairsRendered.has(`${x}|${y}`)) continue; // 树边与芯片互斥
    const label = relationLabel(r);
    const key = relationDisplayKey(r);
    addChip(chipsByName, r.from, { otherName: r.to, kind: label, key });
    addChip(chipsByName, r.to, { otherName: r.from, kind: label, key });
  }
  const chipsOf = (name: string): RelationChip[] =>
    (chipsByName.get(name) ?? []).map(({ otherName, kind }) => ({ otherName, kind }));

  // 4) 按组分桶，组内先放根节点（无父）再深度优先展开子树。
  const sections = new Map<string, RosterNode[]>();
  for (const c of characters) {
    const g = groupOf.get(c.name) ?? UNGROUPED;
    if (!sections.has(g)) sections.set(g, []);
  }
  const visited = new Set<string>();
  function emit(name: string, depth: number, group: string) {
    if (visited.has(name)) return;
    visited.add(name);
    const subtitle = characterSubtitle(charByName.get(name));
    sections.get(group)!.push({ name, subtitle, depth, chips: chipsOf(name) });
    for (const child of childrenOf.get(name) ?? []) emit(child, depth + 1, group);
  }
  for (const c of characters) {
    const g = groupOf.get(c.name) ?? UNGROUPED;
    if (!parentOf.has(c.name)) emit(c.name, 0, g); // 根节点（没有父）先展开
  }
  for (const c of characters) emit(c.name, 0, groupOf.get(c.name) ?? UNGROUPED); // 兜底：理论上不会再有遗漏

  // 人数多的势力在前，「散」放最后；同人数保持首次出现的次序（sort 稳定）。
  return [...sections.entries()]
    .map(([group, nodes]) => ({ group, nodes }))
    .sort((a, b) => {
      if ((a.group === UNGROUPED) !== (b.group === UNGROUPED)) return a.group === UNGROUPED ? 1 : -1;
      return b.nodes.length - a.nodes.length;
    });
}

/**
 * 同一对人物、同一个说法只留一个芯片（双向重复的关系会各自生成一次；亲属按亲属词算，
 * 「父子」「父子，关系疏远」只出最早那一个）。
 */
function addChip(map: Map<string, KeyedChip[]>, name: string, chip: KeyedChip) {
  const list = map.get(name) ?? [];
  if (!list.some((c) => c.otherName === chip.otherName && c.key === chip.key)) list.push(chip);
  map.set(name, list);
}

function isAncestor(parentOf: Map<string, string>, candidateAncestor: string, node: string): boolean {
  let cur: string | undefined = candidateAncestor;
  const guard = new Set<string>();
  while (cur !== undefined) {
    if (cur === node) return true;
    if (guard.has(cur)) return false; // 已经检测到环，安全退出
    guard.add(cur);
    cur = parentOf.get(cur);
  }
  return false;
}

function characterSubtitle(c: Character | undefined): string | undefined {
  if (!c) return undefined;
  return c.bio?.[0]?.text ?? c.identity?.[0]?.text;
}

/**
 * 一个邻居聚合后的关系：同一对人物的多种关系合并成 kinds（去重、保持首次出现顺序）。
 * 亲属按亲属词去重：同一对人的「生父」「父子」「父子，暗中庇佑」只出最早那一条；
 * 亲属词不同的（「父子」和「养父子」）各出一条。
 */
export interface NeighborRelation {
  name: string;
  /** 显示用的文字（relationLabel），列表里用。 */
  kinds: string[];
  /** 短写法（relationShortLabel），关系图连线上用。 */
  shortKinds: string[];
}

/** 焦点人物的全部直接邻居（按邻居聚合），只含 characters 里存在的人物。顺序 = 首次出现顺序。 */
export function neighborRelations(focalName: string, characters: Character[], relations: Relation[]): NeighborRelation[] {
  const known = new Set(characters.map((c) => c.name));
  const byName = new Map<string, { kinds: string[]; shortKinds: string[]; keys: Set<string>; shortKeys: Set<string> }>();
  for (const r of relations) {
    if (r.from !== focalName && r.to !== focalName) continue;
    const other = r.from === focalName ? r.to : r.from;
    if (other === focalName || !known.has(other)) continue;
    const entry = byName.get(other) ?? { kinds: [], shortKinds: [], keys: new Set<string>(), shortKeys: new Set<string>() };
    const key = relationDisplayKey(r);
    if (!entry.keys.has(key)) {
      entry.keys.add(key);
      entry.kinds.push(relationLabel(r));
    }
    // 短写法显示的是原称谓，去重还是按亲属词：同一对人的「生父」「父子」只出最早那条
    const short = relationShortLabel(r);
    const term = kinTermOf(r);
    const shortKey = term ? `亲属|${term}` : short;
    if (!entry.shortKeys.has(shortKey) && !entry.shortKinds.includes(short)) entry.shortKinds.push(short);
    entry.shortKeys.add(shortKey);
    byName.set(other, entry);
  }
  return [...byName.entries()].map(([name, e]) => ({ name, kinds: e.kinds, shortKinds: e.shortKinds }));
}

export interface EgoNode {
  name: string;
  x: number;
  y: number;
  focal: boolean;
  /** 邻居相对中心的方向（弧度，-π/2 = 正上方）；界面据此把名字放在圆的外侧，不压连线。中心节点没有。 */
  angle?: number;
}

export interface EgoEdge {
  /** 邻居名（一个邻居一条边）。 */
  to: string;
  /** 连线上的字：短写法（relationShortLabel）。 */
  kinds: string[];
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** 边中点，放关系标签用。 */
  mx: number;
  my: number;
}

const DEFAULT_EGO_CAP = 8;
/** 节点圆半径 + 圆下文字占位，决定四周留白。 */
const EGO_SIDE_MARGIN = 42;
const EGO_TOP_MARGIN = 38;
const EGO_BOTTOM_MARGIN = 38;

export function egoNetwork(
  focalName: string,
  characters: Character[],
  relations: Relation[],
  opts: { width: number; height: number; cap?: number },
): { nodes: EgoNode[]; edges: EgoEdge[]; hiddenCount: number } {
  const { width, height, cap = DEFAULT_EGO_CAP } = opts;
  const cx = width / 2;
  const cy = height / 2;

  const all = neighborRelations(focalName, characters, relations);
  // 超过上限时保留更重要的邻居；平局按名字，保证确定性。
  const degrees = relationDegrees(relations);
  const charByName = new Map(characters.map((c) => [c.name, c]));
  const score = (name: string) => {
    const c = charByName.get(name);
    return c ? characterScore(c, degrees.get(name) ?? 0) : 0;
  };
  const kept =
    all.length <= cap
      ? all
      : all
          .map((n, i) => ({ n, i, s: score(n.name) }))
          .sort((a, b) => b.s - a.s || (a.n.name < b.n.name ? -1 : a.n.name > b.n.name ? 1 : 0))
          .slice(0, cap)
          .sort((a, b) => a.i - b.i)
          .map((x) => x.n);

  const nodes: EgoNode[] = [{ name: focalName, x: cx, y: cy, focal: true }];
  const rx = Math.max(0, width / 2 - EGO_SIDE_MARGIN);
  const ry = Math.max(0, Math.min(cy - EGO_TOP_MARGIN, height - cy - EGO_BOTTOM_MARGIN));
  const edges: EgoEdge[] = [];
  kept.forEach((n, i) => {
    // 从正上方（-90°）起顺时针均匀排布，椭圆半径。
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / kept.length;
    const x = cx + rx * Math.cos(angle);
    const y = cy + ry * Math.sin(angle);
    nodes.push({ name: n.name, x, y, focal: false, angle });
    edges.push({ to: n.name, kinds: n.shortKinds, x1: cx, y1: cy, x2: x, y2: y, mx: (cx + x) / 2, my: (cy + y) / 2 });
  });

  return { nodes, edges, hiddenCount: all.length - kept.length };
}
