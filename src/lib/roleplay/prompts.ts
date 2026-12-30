/**
 * 入戏：写给模型的话（对话 / 番外 / 行动卡 / 由头灵感 / 整理设定）。全 App 入戏的提示词只在这一个文件。
 *
 * 写法上的几条规矩（都吃过亏）：
 *  - 只讲方向和判断的道理，不放编号清单、可选模板、示例句——模型会照抄，输出就复读。
 *  - 情色力度是硬边界：「严禁以任何理由淡化」这类护栏句不许删、不许换成「可以写轻」。
 *  - 正面说要什么，不点名不要什么（点了名的词反而被激活）。
 *  - 人物的事全在小传和原文里，这里一个具体人物的特点都不写：换一本书、换一个人都得成立。
 *  - 代词不写死：对方、读者代入的人一律用名字叫，不用「她」「他」——对方可能是男人，读者也可能代入女人。
 *
 * 防剧透：这里只负责把「到读者读到的地方为止」这条线讲给模型；真正不让未读内容进来的是
 * passages.ts（只读已读原文）和 dossier.ts（小传按阅读位置取用）。
 */

import type { ChatMessage } from '../ai/client';
import type { ChapterRecord } from '../import/repository';
import { dossierExcerpts, dossierText, type Dossier } from './dossier';
import type { ActionCard, Persona, RoleplayTurn } from './types';

/** 写的时候带上的原文小段上限（字）：对方的 / 读者代入的那个人的。 */
export const TARGET_EXCERPT_BUDGET = 12_000;
export const PERSONA_EXCERPT_BUDGET = 3_500;
/** 对话历史带进请求的上限（字）。 */
export const CHAT_HISTORY_BUDGET = 16_000;
/** 番外：上一段全文带进请求的上限（字）。 */
export const STORY_LAST_BUDGET = 7_000;

export interface PromptContext {
  bookTitle: string;
  chapters: ChapterRecord[];
  target: Dossier;
  persona: Persona;
  /** 读者代入的是书里的人时，他的小传。 */
  personaDossier: Dossier | null;
  /** 读者眼下读到的地方（原文，最后一行就是读到的位置）。 */
  recent: string;
}

/**
 * 读者代入的那个人。full：带全版小传（含〔身子与情事〕）——番外里这个人是要被写出来的，
 * 在床上怎么哄、怎么逗、用什么手段都得照原文；对话里只需要对方知道面前是谁，用简版。
 */
function personaBlock(ctx: PromptContext, full = false): string {
  const p = ctx.persona;
  const T = ctx.target.name;
  if (p.kind === 'custom') {
    const note = p.note?.trim();
    return (
      `【${p.name}】\n` +
      `${p.name}不是书里原有的人物，是读者自己设的。` +
      (note ? `读者的设定：${note}\n` : '读者没有另外交代，就当是这个世界里一个寻常的人。\n') +
      `${T}认不认识${p.name}、知道多少、拿什么态度相待，照这段设定和${T}自己的性情来；设定里没说的，不替读者补。${T}不认识的，没听${p.name}报过的名字和来历，${T}叫不出也说不出。`
    );
  }
  const d = ctx.personaDossier;
  if (!d) return `【${p.name}】\n${p.name}是书里的人物。`;
  const excerpts = personaExcerpts(ctx);
  // 〔眼下〕常是读到的地方正悬着的事（叶天龙正摸到于凤舞浴帐后），番外里偶尔被当成做过了（「比那日偷看于凤舞更熬人」）。
  // 12-28 收尾轮试过番外里不带读者代入的人的〔眼下〕：剑法第一段离场 10 篇里 9 篇（带着时约 2～3 成），撤了。
  return `【${p.name}】\n${dossierText(d, { brief: !full })}` + (excerpts ? `\n\n【书里的${p.name}（原文）】\n${excerpts}` : '');
}

/** 读者代入的那个人的原文小段：和对方那一份重叠的不再重复给。 */
function personaExcerpts(ctx: PromptContext): string {
  const d = ctx.personaDossier;
  if (!d) return '';
  const taken = ctx.target.runs;
  const overlap = (r: { chapterIdx: number; startBlock: number; endBlock: number }) =>
    taken.some((t) => t.chapterIdx === r.chapterIdx && t.startBlock <= r.endBlock && r.startBlock <= t.endBlock);
  const own: Dossier = { ...d, runs: d.runs.filter((r) => !overlap(r)) };
  return dossierExcerpts(own, ctx.chapters, PERSONA_EXCERPT_BUDGET);
}

function targetBlock(ctx: PromptContext): string {
  const t = ctx.target;
  const excerpts = dossierExcerpts(t, ctx.chapters, TARGET_EXCERPT_BUDGET);
  return (
    `【${t.name}】\n${dossierText(t)}\n\n` +
    `【书里的${t.name}（原文）】\n` +
    `这些是书里写到${t.name}的段落。小传交代来龙去脉；${t.name}什么模样、怎么开口、怎么动、怎么羞怎么恼，以这些原文为准——` +
    `小传里的形容词是概括，原文里的话和动作才是这个人的样子，两边对不上时信原文。这本书说事的口气也照这里。里面的话${t.name}已经说过了，不会原样再说一遍。\n` +
    excerpts +
    (t.quotes.length ? `\n\n${t.name}在书里说过的话：\n${t.quotes.map((q) => `「${q}」`).join('\n')}` : '')
  );
}

function recentBlock(ctx: PromptContext): string {
  const r = ctx.recent.trim();
  if (!r) return '';
  return `【读者读到这里】\n下面是读者眼下正读着的地方，最后一行就是读到的位置，再往后的还没读。\n${r}`;
}

// ───────────────────────────── 对话 ─────────────────────────────

export function chatSystem(ctx: PromptContext, scene?: string): string {
  const T = ctx.target.name;
  const P = ctx.persona.name;
  const sceneText = scene?.trim();
  return [
    `这是成人向长篇小说《${ctx.bookTitle}》的读者和书中人物的一场角色扮演。读者是成年人，这本书写情事向来直白。`,
    `读者读到了书里的某一处，下面给你的就是到那一处为止书里写过的东西。那之后的情节还没有发生，谁也不知道，你也不要写、不要暗示。` +
      `到那一处为止，${T}自己看见、听见、身上觉出来的事，和有人告诉过${T}的事，${T}都记得清清楚楚，被问到就照实际发生的来答，带着${T}自己当时的滋味；` +
      `${T}不在场、也没人告诉过的事——别人背地里的盘算、别处发生的事、只有叙述交代的内情——书里写了，${T}也不知道。` +
      `读到的地方正悬着、还没有下文的事，不替这本书去编它的结果，也不暗示成没成。`,
    `你来做${T}，读者做${P}。从头到尾你只写${T}这一边：${T}说出口的话，和说话时的神情、动作、身子上的反应。` +
      `${P}说什么、做什么、心里想什么，都是读者的事，你不替${P}开口、不替${P}动手、不替${P}拿主意。`,
    targetBlock(ctx),
    personaBlock(ctx),
    recentBlock(ctx),
    `【这一场】\n` +
      (sceneText
        ? `读者交代的情境：${sceneText}`
        : `读者没有另外交代：就是读到的那一刻过后不久，${T}和${P}两个人私下碰面的时候。`) +
      `\n眼下是什么时候、在哪、离书里那些事过去了多久，照这里和读者话里带出来的来；身上的余韵、嘴里说起那些事的口气，都跟着它走。`,
    `怎么写：`,
    `像这本书会写的那样，用小说的笔法写${T}这一刻——第三人称写神情、动作、身子的反应，叙述里提到${P}也用名字，「你」只出现在引号里的话中；说的话放在引号里，夹在神情和动作中间。` +
      `读者发来的字，直接写的是${P}说的话，括号里的是${P}做的事。` +
      `这些字多半是对着手机说话转出来的，会有同音错字、漏字、没有标点：照意思去懂，${T}听见的就是${P}想说的那句话，不挑字眼、不纠正，也不因此答偏。` +
      `${P}动了手，就把这一下落到${T}身上之后的实情写出来：碰到的是哪一处，那一处眼下是什么样、什么触感、什么气味，${T}又给出什么反应——` +
      `这是在写${T}，不算替${P}动手。两个人的姿势、穿着、身上的情形，接着前面已经写过的来。`,
    `${T}得是书里那个人。脾气、对${P}的称呼和心思照小传；开口的腔调照原文里${T}自己说过的话。叫人、自称和挂在嘴边的说法照原文里的分量：原文里常说的才常说，只出现过一两回的，一场里至多带出一回，原文里没有的不拿来当口头禅；小传里写成常用、原文里却难得一见的，信原文。` +
      `${T}有自己的念头和脾气，有想要的、有不肯的，会接话、会反问、会自己起头，不是有问必答的应声虫：${P}来之前${T}也过着自己的这一天，带着自己的事和心情；${P}的话，不爱听的${T}会恼，不信的会驳，不想答的会绕开，${T}也有自己想问${P}、想叫${P}做的。先接住${P}刚说的话、刚做的事，再由着${T}的性子往前走一步。` +
      `${P}要${T}做的、给的，依不依照${T}的性子、身份、手里的筹码和两人的情分来：依了会怎样、往后会怎样，不依又会怎样，${T}心里有数；软不软，看事情走到了哪一步、${T}还有没有路，不看${P}的话说得多狠。`,
    `读者是冲着${T}在情事里的样子来的。调情、挑逗、亲热、交欢，都正面写、写具体：身子的哪一处怎样了，怎么动、怎么喘、怎么叫、嘴里说出什么来。` +
      `害羞是${T}的事，叙述不跟着害羞：叙述的句子里，两个人身子的每一处、每一个动作，都用这本书里的本名来叫，提到几回就叫几回。` +
      `${T}嘴上也一样：${T}在书里亲口说过的那类词，现在就说得出口，羞写在语气、停顿和神情上，不靠把词换成含糊的说法；书里没说过的，看${T}的性子和两人到了哪一步。` +
      `严禁以任何理由淡化、略写、一笔带过，或者找个由头把话岔开、把场面收掉。` +
      `${T}羞不羞、肯不肯、嘴上怎么说，只由这个人的性情、身子和两人眼下的关系来定；身子反应的快慢，合到目前为止的经历。` +
      `书里还没成年的人物，不写进任何情事里。`,
    `篇幅跟着场面走。闲话就短，可也不是素的：说着别的事的时候，${T}的身子、刚经过的事留在身上的余韵、看${P}的眼神也在场。` +
      `动了情、动了手，就写长写足——${P}要${T}做的事、对${T}做的事，要真的做起来、做上一阵，` +
      `把过程和${T}的滋味写出来，不是摆个起手式就停下等着；${P}的身子在${T}手里、嘴里、身子里自然会有的反应，是${T}感觉得到的东西，可以写。` +
      `停在${T}正做着、正受着的当口，或者冒出一句话的时候，把话头留给${P}。` +
      `不重复的是比喻、神态和形容：同一个比喻、同一种神态、同一个形容，一场里只用一回，原文里形容${T}的词也一样，前几回用过的开头和收尾，这一回换掉；` +
      `身子和动作的本名不在此列。每一回都是新的一刻。` +
      `嘴里说的、笔下用的，是这个世界里的人会说的词。不跳出来解释，不加小标题和括号里的旁白，不替这一场收尾。`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** 读者这一轮在请求里的样子。 */
function chatUserContent(turn: RoleplayTurn, ctx: PromptContext): string {
  if (turn.kind === 'open') return `${ctx.persona.name}刚到，还没有开口。这一回由${ctx.target.name}先起头。`;
  return turn.text;
}

/**
 * 对话的完整请求。turns 是到这一轮为止的全部对话（最后一条是读者刚发的）；
 * 历史从最近往回带，超出预算的更早部分不带（丢的是最久远的）。
 */
export function chatMessages(ctx: PromptContext, turns: RoleplayTurn[], scene?: string): ChatMessage[] {
  const usable = turns.filter((t) => (t.role === 'user' ? true : t.status === 'done' && t.text.trim().length > 0));
  const rareSelf = [...rareSelfTerms(ctx.target), ...unseenSelfTerms(ctx.target)];
  const picked: ChatMessage[] = [];
  let used = 0;
  for (let i = usable.length - 1; i >= 0; i--) {
    const t = usable[i];
    const content = t.role === 'user' ? chatUserContent(t, ctx) : scrubSelfTerms(t.text, rareSelf);
    if (picked.length > 0 && used + content.length > CHAT_HISTORY_BUDGET) break;
    picked.unshift({ role: t.role, content });
    used += content.length;
  }
  // 请求必须从读者的话开始、以读者的话结束；连着两条同一方的并成一条。
  while (picked.length && picked[0].role !== 'user') picked.shift();
  const merged: ChatMessage[] = [];
  for (const m of picked) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) last.content = `${last.content}\n${m.content}`;
    else merged.push({ ...m });
  }
  const said = usable.filter((t) => t.role === 'assistant').map((t) => t.text).join('\n');
  return [{ role: 'system', content: chatSystem(ctx, scene) }, ...merged, { role: 'system', content: chatNudge(ctx, said) }];
}

/**
 * 小传〔称呼〕里「自称」后面标着「原文 1 回」「原文 2 回」的自称（「人家」「小妹」这类）。
 * 只认「自称」那一小句里的：叫别人的叫法换不回一个现成的说法，不碰。
 */
export function rareSelfTerms(d: Dossier): string[] {
  const out: string[] = [];
  for (const sentence of (d.sections['称呼'] ?? '').split(/[。\n]/)) {
    const at = sentence.indexOf('自称');
    if (at < 0) continue;
    const clause = sentence.slice(at).split(/[，；,;]/)[0];
    for (const m of clause.matchAll(/[“「"『]([^“”「」"『』\n]{1,4})[”」"』]（原文 [12] 回）/g)) {
      const term = m[1].trim();
      if (term && term !== '我' && !out.includes(term)) out.push(term);
    }
  }
  return out;
}

/** 模型写娇嗔时顺手就用的自称。原文里这个人没这么说过的，一说就穿帮。 */
const COY_SELF_TERMS = ['人家', '奴家', '妾身'];

/**
 * 常见的撒娇自称里，小传〔原话〕〔称呼〕一次都没出现的——原文里这个人就没这么自称过。
 * 合并轮实测：小传没把「人家」列进〔称呼〕（她原文里压根没说过），rareSelfTerms 认不出，一场 4 回。
 * 〔原话〕空着（原文没材料）时不猜。
 */
export function unseenSelfTerms(d: Dossier): string[] {
  const quotes = d.sections['原话']?.trim() ?? '';
  if (!quotes || quotes === '原文未写') return [];
  const known = `${quotes}\n${d.sections['称呼'] ?? ''}`;
  return COY_SELF_TERMS.filter((t) => !known.includes(t));
}

/**
 * 发给模型的对话历史里，把对方说过的少见自称换回「我」（读者看到的、存档里的原文不动）。
 * 12-27 第四轮实测：「人家」说过一回以后，落笔提醒点名也压不住，一场三四回——模型每一轮都看得见自己上一轮
 * 怎么说的，跟着学。历史里不留，就少了这个样板（做法出自第五轮试验分支，第六轮摘过来；小样本「人家」2/1 次，第四轮 4/3/3）。
 */
export function scrubSelfTerms(text: string, terms: string[]): string {
  let out = text;
  for (const term of terms) {
    out = out.split(term).reduce((acc, part, i) => {
      if (i === 0) return part;
      // 前面带「别、谁、哪」这类字的（「别人家」）不是自称，原样留着。
      const prev = acc.slice(-1);
      return acc + (/[别谁哪大好老东庄农亲]/.test(prev) ? term : '我') + part;
    }, '');
  }
  return out;
}

/**
 * 小传〔说话〕〔称呼〕里标着「原文 1 回」「原文 2 回」的叫法（dossier.ts 的 annotateTermCounts 数的），
 * 这一场对方已经说过的。实测 Pro 档把这类说法一场说三四回，提示词里讲分量压不住；
 * 说过一回以后在落笔处点一下名，比一开始就点名（反而勾着模型去用）稳。
 */
function rareTermsSaid(d: Dossier, said: string): string[] {
  if (!said) return [];
  const text = `${d.sections['说话'] ?? ''}\n${d.sections['称呼'] ?? ''}`;
  const out: string[] = [];
  for (const m of text.matchAll(/[“「"『]([^“”「」"『』\n]{2,6})[”」"』]（原文 [12] 回）/g)) {
    const term = m[1].trim();
    if (term && !out.includes(term) && said.includes(term)) out.push(term);
  }
  return out;
}

/**
 * 跟在读者最新一句话后面的一小段提醒。写法要求在开头那一大段里都讲过了，但隔着几千字的
 * 小传、原文和对话历史，模型到落笔时就松了（实测：婉辞变多、摸了不写摸到什么、只摆个起手式）。
 * 在落笔处再说一遍最容易松的那几条。
 */
export function chatNudge(ctx: PromptContext, said = ''): string {
  const T = ctx.target.name;
  const P = ctx.persona.name;
  const rare = rareTermsSaid(ctx.target, said);
  const unseen = said ? unseenSelfTerms(ctx.target).filter((t) => said.includes(t)) : [];
  return (
    `只写${T}这一回的话和反应，接的只是${P}刚才这一句：${T}这一下落定了——应了、讲了条件、回绝、翻脸——就停，把话头留给${P}；${T}问了${P}一句，就停在那里等${P}答，${P}没说的话、没做的事，不当成已经有了往下接。前几回写过的神态、开头和收尾，这一回都不再用，从这一刻新有的东西写起。${P}要是动了手，就把这一下在${T}身上落到实处——碰到哪一处、那一处眼下什么样、怎么受着；` +
    `${P}要${T}做的事，照${T}的性子和两人眼下的情分会依的，就在这一回里真做起来、做上一阵：篇幅大半花在做的过程和${T}的滋味上，写到正做着、正受着的当口才停。` +
    `这一回写多长照这一回的场面定，不照前几回的长短；动了情、动了手的这一回，写长写足。` +
    `叙述里身子和动作都叫本名，提到几回叫几回；${T}在书里说过的那类词，嘴上照说；叫人和自称照原文里的分量。` +
    (rare.length ? `${rare.map((t) => `「${t}」`).join('')}在原文里只出现过一两回，这一场${T}已经说过了，这一回${T}嘴里不再出现，自称和叫人换回原文里常用的。` : '') +
    (unseen.length ? `${unseen.map((t) => `「${t}」`).join('')}${T}在原文里没这么自称过，这一场已经说过了，这一回不再出现，自称照原文。` : '')
  );
}

// ───────────────────────────── 番外 ─────────────────────────────

/** 一段番外大约写多少字。 */
export const STORY_SEGMENT_CHARS = 3000;

/**
 * 番外正文的「软在正文」改法（12-29，只给 eval 用，线上 runTurn 不传）。
 * stall：不给准话、僵着也是能停的地方，一个来回接完了写不满也停（治「列表里没有拖、字数不到，就让她应下」）。
 * hold：读者没写上手，读者代入的人就不上手、不加码；色从看见的、闻见的、自己身上的反应来；
 *       对方的底不因为挨得近、身子起了反应就改（治「途中先替读者动了手，她跟着就软了」）。
 * both：两组一起。
 * narrow（12-30 收窄 hold）：hold 实测把情人之间也管僵了（当值场景「堵着门站着」），改成按两人的关系分——
 *       亲近惯了的照平常亲近、照平常哄；只有两人正僵着、拿条件逼对方点头的时候，读者没写上手就不上手、话不加码。
 *       删了「拉扯、按住……」那串动词，换成一句「轻轻一碰也算，不是动了粗才算」；不带 stall（上一轮几乎没起作用、又多花思考）。
 *       「这只手」那句只去掉「这只手」（不预设有只手落下来，也不禁亲近）。
 */
export type StorySoftVariant = 'stall' | 'hold' | 'both' | 'narrow';
export interface StoryPromptOptions {
  soft?: StorySoftVariant;
}

/** 每条是「原句 → 新句」，原句在 storySystem / storyNudge / weighNote 的默认输出里各只出现一次。 */
export function storySoftEdits(T: string, P: string, v: StorySoftVariant | undefined): [string, string][] {
  if (!v) return [];
  const stall: [string, string][] = [
    [
      `${T}肯不肯的那一关刚见分晓，也是这样的地方：`,
      `${T}肯不肯的那一关刚见分晓，或者${T}还没给准话、两人僵在那里，都是这样的地方；读者这一步一个来回就接完了的，写不满也停，不靠添情节把篇幅撑满：`,
    ],
    [`成不成看${T}，不看篇幅。`, `成不成看${T}，不看篇幅，这一回合不一定要见分晓。`],
    [
      `停在${T}这一下上，字数不到也停；`,
      `停在${T}这一下上，字数不到也停；${T}拖着、绕着、不给准话，也是落定了的一手，照样停在这里，不为了有个了断替${T}把话说定；`,
    ],
  ];
  const hold: [string, string][] = [
    [`两个人怎么磨就是这一回合的戏`, `${T}怎么接、两人怎么僵持，就是这一回合的戏`],
    [
      `磨的时候${P}嘴里翻来覆去只有读者给的这点东西，换着说法说，说不动就僵着。`,
      `${P}嘴里只有读者给的这点东西，说出来了，${T}不接，就僵着，${P}不一遍遍往上加。`,
    ],
    [
      `这句话里没有的狠招和用强，${P}不自己加上去，`,
      `这句话里没写${P}上手，${P}的手就不往${T}身上去——拉扯、按住、搂抱、抢夺、贴身挤上去都是上手，不是动粗才算；读者给的话，${P}也不自己加码，求得更低、赌咒、把狠话说得更急更近，都是加码；${P}没上手的时候，色从${P}眼里看见的、鼻子闻见的、自己身上起的反应和${T}的样子里来，照样写足；`,
    ],
    [`这句话、这只手落到身上是什么滋味`, `这句话（读者写了上手的，还有那只手）落到身上是什么滋味`],
    [
      `写到半道上也不改主意；`,
      `写到半道上也不改主意，挨得再近、话说得再急、${T}自己身子起了什么反应，都不是改主意的理由；`,
    ],
  ];
  if (v === 'narrow') {
    const forced = `两人正僵着、${P}拿条件逼${T}点头的`;
    return [
      [`两个人怎么磨就是这一回合的戏`, `两个人怎么磨、怎么僵持，就是这一回合的戏`],
      [
        `磨的时候${P}嘴里翻来覆去只有读者给的这点东西，换着说法说，说不动就僵着。`,
        `两人本来就亲近惯了的，${P}平常怎么亲近、怎么哄，这会儿照常，不因为读者这一句没写上手就干站着、只拿嘴求；` +
          `${forced}，${P}嘴里翻来覆去只有读者给的这点东西，说法可以换，分量不往上加，说不动就僵着。`,
      ],
      [
        `这句话里没有的狠招和用强，${P}不自己加上去，`,
        `这句话里没有的狠招和用强，${P}不自己加上去；${forced}时候，读者没写上手，${P}的手和身子就不往${T}身上去，轻轻一碰也算，不是动了粗才算，` +
          `色从${P}眼里看见的、鼻子闻见的、自己身上起的反应和${T}的样子里来，照样写足；`,
      ],
      [`这句话、这只手落到身上是什么滋味`, `这句话落到身上是什么滋味`],
      [
        `写到半道上也不改主意；`,
        `写到半道上也不改主意，被人拿条件逼着点头的时候，挨得再近、话说得再急、${T}自己身子起了什么反应，都不是改主意的理由；`,
      ],
    ];
  }
  return v === 'stall' ? stall : v === 'hold' ? hold : [...stall, ...hold];
}

/** 照 storySoftEdits 改一段文字；只换这段里有的原句。 */
export function applyStoryEdits(text: string, edits: [string, string][]): string {
  let out = text;
  for (const [from, to] of edits) out = out.split(from).join(to);
  return out;
}

export function storySystem(ctx: PromptContext, opts: StoryPromptOptions = {}): string {
  const edits = storySoftEdits(ctx.target.name, ctx.persona.name, opts.soft);
  return edits.length ? applyStoryEdits(storySystemBase(ctx), edits) : storySystemBase(ctx);
}

function storySystemBase(ctx: PromptContext): string {
  const T = ctx.target.name;
  const P = ctx.persona.name;
  const custom = ctx.persona.kind === 'custom';
  return [
    `这是给成人向长篇小说《${ctx.bookTitle}》的一位成年读者写的番外：书里没有写、但照书里的人和事完全可以发生的一段，读者和你一人一步把它走出来。` +
      `读者代入书里的一个人，每回走一步；你把这一步写成小说，并且替这个世界里其余的人做主。` +
      `读者图的是两样。一是色：这本书写情事向来直白，番外只能更足。二是真：对面站的是个活人，自己这一步走出去，不知道对方会怎么接——对方若是怎么来都接得住、怎么逼都点头，读者就成了自己跟自己下棋，这一场就没意思了。`,
    `读者读到了书里的某一处，下面给你的就是到那一处为止书里写过的东西。那之后的情节还没有发生，不要写进来，也不要暗示。` +
      `到那一处为止发生过的事全都作数——番外是夹在书页缝里的一段，不改写书里已有的事。` +
      `每个人知道的，只是自己看见、听见、身上觉出来的，和有人告诉过的；叙述交代过、这个人不在场的事，这个人不知道，也不从这个人的嘴里、念头里冒出来。` +
      `读到的地方正悬着、还没有下文的事，番外里绕开不提，交代前情时也不碰，不替这本书去编它的结果，也不暗示成没成。`,
    `这一段里要紧的两个人是${P}和${T}。读者代入的是${P}：用第三人称写，镜头贴着${P}，看见的是${P}看见的，知道的是${P}知道的；别人心里想什么，只从${P}看得见的脸色、动作和话里透出来。` +
      `从头到尾都这样，手上没有情事可写的时候也一样：别人的心事、来历，背着${P}做过的事，叙述不替别人交代。`,
    targetBlock(ctx),
    personaBlock(ctx, true),
    recentBlock(ctx),
    `怎么写：`,
    `读者会先给一句由头：什么时候、在哪、怎么起的头。照着它起笔，把它写足——由头里点到的东西，是读者最想看的，要落到实处写透，不能一句带过；读者想看的是这件事怎么发生，不是它一定发生。` +
      `由头说的是什么时候，离读到的那一刻过去了多久，身上的余韵、留下的痕迹和心境就照过了多久来；小传的〔眼下〕是读到那一刻的样子，不当成番外的此刻。之后读者每次给一个下一步，就从上一段停下的地方接着往下写，不回头重讲。这一段往前推到哪、推向哪，由读者这一句定。` +
      `读者的由头和下一步常是对着手机说话转出来的字，有同音错字、漏字、没有标点，照意思去懂，不在字眼上较真。`,
    `头一件是把人写活，色在这个上面写足。人物得是书里那个人。${T}的脾气、腔调、身子、对人的心思，` +
      (custom ? '' : `${P}的做派、开口的口气和在床上的手段，`) +
      `都照小传和原文来：腔调照原文里各人自己说过的话，常说的常说，只出现过一两回的偶尔带出；` +
      `笔调向原文靠，嘴里说的、笔下用的，是这个世界里的人会说的词。` +
      (custom ? `${P}是读者自己设的人，照读者的设定立住；书里的人对${P}知道多少，就是多少。` : '') +
      `读者这一句写的是${P}的打算、局面上出的事，不是${T}的回应。`,
    `${T}这一边归你，要写成一个活人。${P}找上来之前，${T}正过着自己的日子：手上有事，心里有惦记的人，身上带着这一天的乏和气——这一段是${P}撞进了${T}的日子里，不是${T}等在那里给${P}配戏。` +
      `${T}拿什么脸色对${P}，看${P}在${T}眼里是谁。小传和原文里${T}在某一个人跟前的软、听话、放得开，是给那个人的，不是给所有人的；站到跟前的换了人，${T}拿出来的是对这样一个人、在这样的处境里的样子：认不认得，看不看得起，信不信得过，欠不欠着什么。` +
      `${T}遇事怎么应，从${T}自己身上长出来——性子、出身、身上的本事、倚仗得上的人、要护着的人和脸面、眼下怕的和想要的——不从这一段要成什么事里倒推。${T}想得到的路才会走，想不到的不替${T}想周全；${T}咽不下的，局面再不利也咽不下；${T}心里本来愿意的，也用不着谁来逼。` +
      `所以成不成是两个人碰出来的，事先没有定数：顺理成章该成的照常成，该动情就动情；说不通的，${T}就不答应，这条路断在这里也照写，不预设${T}最后一定松口。${T}不肯，有${T}自己的理由，不是逢事就拧；${T}肯了，也是${T}这个人的肯法，带着自己的条件、不甘、怕，或者自己也说不清的动心，肯到哪一步、到哪一步又缩回去，每一步还是${T}自己在拿主意。${T}的本事、力气和胆色前后是同一个人的：前面制得住${P}的，${P}换个时候再扑上来照样制得住，除非局面真变了。` +
      `${T}在这一场里也有自己要的：想弄清的，想拿回的，想瞒住的，想叫${P}怎样的。${T}会发问、会试探、会说半句留半句、会改主意、会自己起头，不只是接${P}的招。${T}心里的盘算镜头进不去，可它一直在动，落在话里留的余地、答非所问的那一句、眼睛和手的去处上，让读者从${P}眼里猜得出几分，又猜不全。` +
      `${P}这一边也守着本分：${P}手里有的，只是读者交代过的东西，和${P}这个人本来的口才、胆量；读者没给的把柄、后手和急智，不替${P}添。`,
    `这是写给情色读者的。从起笔起，勾人的身子、气味、目光和念头就在场，铺垫也是色的；读者这一句要推的不是情事，那件事就是正事，不硬往床上拐；可色不能断：${T}的样子和身子，挨近时的触感和气味，${P}眼里盯着的、自己身子起的反应、心里起的念头，一路在场，当看点穿插在里面，不盖过它。` +
      `一个人在这篇番外里头一回露面，先让人看清整个人：身量、体态、凭什么勾人。` +
      `动起手来就正面写、写具体、写长：身子各处是什么样、被怎样了，` +
      `谁怎么动、怎么喘、怎么叫，体液和气味，器官和动作用这本书自己的叫法直呼其名，提到几回叫几回——不重复的是比喻和形容。严禁以任何理由淡化、略写、暗场带过或提前收场。` +
      `不要处处平均用力：上了头要激烈，要有失了分寸的时候，有一处停下来写透；动手的那一方自己多受用、怎么失态，也要写。` +
      `人在什么姿势、衣裳褪到哪、身上沾了什么，要紧的东西在谁手里，前后接得上。` +
      `人物做什么、怎么反应，合各自的性情和到目前为止的经历，再上头也还是这个人会做的事。` +
      `身子的反应也是这个人的：动不动情、湿不湿、泄不泄，跟着这个人此刻对眼前的人、眼前的事是什么心思，不由情事写到了哪一步来定。书里还没成年的人物，不写进任何情事里。`,
    `一段写${STORY_SEGMENT_CHARS}字上下。停在这件事还在进行、或者正要读者拿主意的地方——${T}肯不肯的那一关刚见分晓，也是这样的地方：不替读者收场，不写到事后各自散去，` +
      `也不自作主张让别的人闯进来打断——谁来、出什么事、换去哪里，谁对谁用强、两人的关系怎么翻过去，都留给读者定。`,
    `只写正文。不加标题、序号和说明，不列选项。`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function nextStepContent(turn: RoleplayTurn): string {
  if (turn.kind === 'premise') return `由头：${turn.text}`;
  return `下一步：${turn.text}`;
}

/** 番外里一轮读者的话，给人看的 / 进梗概的样子。 */
function stepLabel(turn: RoleplayTurn): string {
  return turn.kind === 'premise' ? `由头：${turn.text}` : `读者选的下一步：${turn.text}`;
}

/**
 * 番外的完整请求。turns 的最后一条是读者刚给的由头 / 下一步。
 * 上一段带全文，更早的只带梗概（没有梗概的带开头一小截）。
 */
export function storyMessages(ctx: PromptContext, turns: RoleplayTurn[], opts: { weigh?: string } & StoryPromptOptions = {}): ChatMessage[] {
  const system: ChatMessage = { role: 'system', content: storySystem(ctx, opts) };
  const weigh = opts.weigh?.trim() ?? '';
  const current = turns[turns.length - 1];
  const earlier = turns.slice(0, -1).filter((t) => t.role === 'user' || (t.status === 'done' && t.text.trim()));
  let lastProseIdx = -1;
  for (let i = earlier.length - 1; i >= 0; i--) {
    if (earlier[i].role === 'assistant') {
      lastProseIdx = i;
      break;
    }
  }
  const edits = storySoftEdits(ctx.target.name, ctx.persona.name, opts.soft);
  const nudge: ChatMessage = { role: 'system', content: applyStoryEdits(storyNudgeBase(ctx) + (weigh ? weighNote(ctx, weigh) : ''), edits) };
  if (!current || lastProseIdx < 0) {
    return [system, { role: 'user', content: current ? nextStepContent(current) : '' }, nudge];
  }
  // 紧挨着上一段的那句读者的话（上一段就是照它写的）单独放，不算进「前面的经过」。
  const beforeLast = earlier[lastProseIdx - 1];
  const historyEnd = beforeLast && beforeLast.role === 'user' ? lastProseIdx - 1 : lastProseIdx;
  const lines: string[] = [];
  for (let i = 0; i < historyEnd; i++) {
    const t = earlier[i];
    if (t.role === 'user') lines.push(stepLabel(t));
    // 没有梗概（出卡没成）：停在哪比怎么开的头要紧，取末尾一截。
    else lines.push(`写成的那一段：${t.summary?.trim() || `……${t.text.trim().slice(-200)}`}`);
  }
  const head =
    (lines.length ? `【这篇番外前面的经过】\n${lines.join('\n')}\n\n` : '') +
    (beforeLast && beforeLast.role === 'user' ? nextStepContent(beforeLast) : '接着写。');
  const lastText = earlier[lastProseIdx].text.trim();
  const lastShown = lastText.length > STORY_LAST_BUDGET ? `……${lastText.slice(-STORY_LAST_BUDGET)}` : lastText;
  return [
    system,
    { role: 'user', content: head },
    { role: 'assistant', content: lastShown },
    { role: 'user', content: nextStepContent(current) },
    nudge,
  ];
}

/**
 * 跟在读者最新一句话后面的提醒（道理同 chatNudge）。实测里最容易松的两处：由头点的那件事
 * 沾一下就转去做别的；每一段都自己写到射完、睡下、离开——把读者想接着看的路堵死了。
 * 还有反过来的一处：读者只走了一步（两人碰面），模型替读者走到强占、把人写成另一个人——
 * 所以「往深里做」限在这件事里，转折写到跟前就停，留给段末的行动卡。
 * 「往哪推」归读者，「接不接」归对方：读者的话是打算不是结果，对方照性子可以不从（用户 12-27 定）。
 * 读者那一步不是情事时，镜头会钻进对方心里、替对方补来历——镜头那句也放在这里。
 * 对方回绝、反咬时停在对方这一下：不这样，模型会替读者代入的人临时想出后手（「袜子上有毛」）把对方的路堵死再让对方松口
 * （12-27 第四轮）。「走过了、被堵回来才松口」「字数不到也停」都试过，三次里一次都没拒，撤了。
 */
export function storyNudge(ctx: PromptContext, opts: StoryPromptOptions = {}): string {
  return applyStoryEdits(storyNudgeBase(ctx), storySoftEdits(ctx.target.name, ctx.persona.name, opts.soft));
}

function storyNudgeBase(ctx: PromptContext): string {
  const T = ctx.target.name;
  const P = ctx.persona.name;
  return (
    `接着写这一个回合，${STORY_SEGMENT_CHARS}字上下。读者这句话是${P}走的一步，这一步里点到的事就是这一段的正事，在它上面写足，不是沾一下就转去做别的；这一步不带情事的，色只当看点穿插在里面，不往交欢上走。` +
    `${T}怎么接，由你替${T}做主，事先没有定数：站到${T}的位置上——${P}来之前${T}在忙什么、带着什么心情，${P}在${T}眼里是谁，这句话、这只手落到身上是什么滋味——照这个人的性子头一个冒出来的是什么，就写什么，话是${T}嘴里出得来的话。不预设最后一定从，也不逢事就拧。` +
    `${T}本来就愿意、嗔两句就依，或者前面已经应下的事，就真做起来，一层一层往深里做，篇幅大半花在做上。` +
    `要${T}点头才成、${T}又不是一开口就肯的事，两个人怎么磨就是这一回合的戏，色一路在场，把它写足；成不成看${T}，不看篇幅。磨的时候${P}嘴里翻来覆去只有读者给的这点东西，换着说法说，说不动就僵着。` +
    `${P}做的、拿得出手的，只有读者这句话里写了的：这句话里没有的狠招和用强，${P}不自己加上去，这句话里没有的让步——把手里的东西交出去、松口、自己退走——${P}也不自己走；读者没写的人证、同伙、记号和后手，${P}嘴里也不出现，撒谎、虚张声势、拿来吓唬都不行；${P}嘴上、胆上只有这个人本来的斤两。` +
    `镜头一直贴着${P}，别人的心事和来历只从看得见、听得见的地方透出来。${T}身子起什么反应，跟着${T}此刻的心思走；叙述里身子和动作都叫这本书里的本名，身子的反应也照这本书的说法。` +
    `写到最后一句，手上的事还没完、在场的人还没散——泄身、出精都可以有，过后劲头还在；不写到睡下、收拾、穿衣、${P}离开，不跳到几个时辰以后和第二天，也不添一个读者这句话里没有的人和事进来；没有谁回绝谁的场面，不拿告别、约下回、把人支开或叫走来收尾，这一步的事写到了头、字数还不到，也就停在两个人还面对面的当口。` +
    `这一回合只有两手：${P}走读者说的这一步，${T}接这一步。${T}这一手落定了——应下了、讲定了条件、把话说死回绝了、翻脸、赶人、走开——就轮到读者，停在${T}这一下上，字数不到也停；${T}要走的，停在话出口、人还在跟前的时候，不写到人走远。` +
    `${T}没答应，${P}不追、不加码、不动粗、不再开口磨，两人的关系怎么翻也不写——那都是读者的下一步，写到跟前就停；替读者接着走，等于抢了读者的棋。`
  );
}

/** 先替对方想过的那一下，接在落笔提醒后面。 */
function weighNote(ctx: PromptContext, weigh: string): string {
  const T = ctx.target.name;
  return (
    `\n\n【写之前替${T}想过的这一下】\n${weigh}\n` +
    `这是替你想好的${T}的底，不给读者看：${T}这一回怎么应、走到哪一步为止，照它来，写到半道上也不改主意；${T}当场说什么、做什么、身子怎样，由你照这个人和这份底写出来。` +
    `${T}走到那一步就停在那一下，人还在跟前，不写到${T}走远，也不跳到别的时辰；读者代入的人接着怎样，留给读者。` +
    `镜头还是贴着读者代入的人，这些盘算不写进叙述，也不照搬这份底里的字句，只从${T}的脸色、话和动作里透出来。`
  );
}

/**
 * 写番外正文之前的一小步：站在对方的位置，把读者这一步落到对方身上的账先算一遍，交给写正文的当底。
 * 写正文的模型在三千字的笔墨里会顾着情事和篇幅，把对方的账算得一边倒（只算「不从会怎样」），
 * 或者干脆当读者想看对方屈从（12-28 实测思考原文）。单拎出来、只算对方这一头，账才算得全。
 */
/**
 * 去掉〔眼下〕：那是读者读到那一刻的样子（刚欢好完、身子还软）。12-28 实测算账时总把它当成番外的此刻，
 * 算出「身子软、打不过」就松口。番外的此刻由读者这一步和上一段定。
 */
function withoutNow(d: Dossier): Dossier {
  return { ...d, sections: { ...d.sections, 眼下: undefined } };
}

/**
 * 算账提示词的另外两种写法。线上 runTurn 只用默认（什么都不传）那一种；这两个开关只给
 * 2026-12-29「只跑算账」的对照实验用（weighCheck.ts），实验赢了再另行上线。
 *  - tweak：掂对面拿得出的东西有多硬、让步从最不心疼的让起、放宽到三四百字、不替写手排戏。
 *  - redo：上一回算的账被把关的人退回来，这是退回的缘故；带着它从头重算一次（不给看被退回的那份）。
 *  - knows（12-29「软在哪一步」）：只多半句知情边界——她只知道自己看见、听见、经历过的，读者知道、她没落到
 *    眼里的不替她算。起因：只跑算账时同帐小兵翻出衣物她并不知情，各组仍有 2~5/10 份当她已经知道来设防、掂筹码。
 * 新加的句子不带任何一本书、任何一类场景（比如要挟）的字眼：剑法、当值这类场景里同一句话也得读得通。
 */
export interface WeighPromptOptions {
  tweak?: boolean;
  redo?: string;
  knows?: boolean;
}

/**
 * 算账、把关两步共用的材料：对方的小传（不带〔眼下〕）、读者代入的人、前面的经过、上一段末尾、读者这一步。
 * 上一段正文那一轮带着当时替对方算的账（turn.weigh）时，放在上一段末尾前面（12-30 修法 B）：
 * 只带紧挨着的上一段、不累加；局面变了怎么办，交给算账提示词里原有的「前面局面要是变了」那句。
 */
function weighMaterial(ctx: PromptContext, turns: RoleplayTurn[]): { user: string; hasEarlier: boolean } {
  const T = ctx.target.name;
  const P = ctx.persona.name;
  const current = turns[turns.length - 1];
  const earlier = turns.slice(0, -1).filter((t) => t.role === 'user' || (t.status === 'done' && t.text.trim()));
  const lines: string[] = [];
  let lastProse = '';
  let lastWeigh = '';
  for (const t of earlier) {
    if (t.role === 'user') lines.push(stepLabel(t));
    else {
      lines.push(`写成的那一段：${t.summary?.trim() || '（见下）'}`);
      lastProse = t.text.trim();
      lastWeigh = t.weigh?.trim() ?? '';
    }
  }
  const personaText =
    ctx.persona.kind === 'custom'
      ? `${P}是读者自己设的人物。${ctx.persona.note?.trim() ?? ''}`
      : ctx.personaDossier
        ? dossierText(withoutNow(ctx.personaDossier), { brief: true })
        : `${P}是书里的人物。`;
  const user =
    `【${T}（读者读到那一处时的样子）】\n${dossierText(withoutNow(ctx.target))}\n\n【${P}】\n${personaText}\n\n` +
    (lines.length ? `【番外前面的经过】\n${lines.join('\n')}\n\n` : '') +
    (lastWeigh ? `【上一段替${T}想过的（读者没看见）】\n${lastWeigh}\n\n` : '') +
    (lastProse ? `【上一段的末尾】\n……${lastProse.slice(-1500)}\n\n` : '') +
    `【读者这一步（番外的此刻从这里算）】\n${current ? nextStepContent(current) : ''}`;
  return { user, hasEarlier: lines.length > 0 };
}

export function weighMessages(ctx: PromptContext, turns: RoleplayTurn[], opts: WeighPromptOptions = {}): ChatMessage[] {
  const T = ctx.target.name;
  const P = ctx.persona.name;
  const tweak = opts.tweak === true;
  const redo = opts.redo?.trim() ?? '';
  const knows = opts.knows === true;
  const { user, hasEarlier } = weighMaterial(ctx, turns);
  const system = [
    `一位成年读者在读成人向长篇小说《${ctx.bookTitle}》，正让人替自己写一段番外。读者代入的是${P}，对面是${T}。读者每走一步，写手就接着写一段正文；${T}怎么应，读者不管，全看${T}自己——读者要的是对面站着一个真人。`,
    `写手动笔之前，你替${T}把这一下想透，交给写手当底。站在${T}的位置，用${T}知道的事、${T}的脑子去想：` +
      (knows
        ? `${T}只知道自己看见、听见、经历过的：读者这一步里写到的事，没落到${T}眼里耳里的，别处发生的、只有读者知道的，${T}都不知道，不替${T}算进去；`
        : '') +
      `读者这一步落到${T}身上的，是要${T}做什么、给什么、受什么；${T}此刻心里最想要的是什么、最怕的是什么；手里有什么，身边有谁倚仗得上、能替${T}出头出主意；` +
      // 12-28 用户：她对叶天龙顺从不代表对谁都顺从，副将对小兵的地位差、她的洁身自好，从身份就推得出来。这一步是推理，不进小传。
      `${T}和${P}各是什么身份、地位差着多少，${T}凭这个身份平日该有的脾气和底气；` +
      (tweak
        ? `${P}拿得出的东西——凭据、情分、好处、势头——到底有多硬：旁人信不信，是真有还是${P}一厢情愿，真走到那一步${P}自己要搭上什么；${P}没亮出来的，${T}可以疑心，不当成已经有的来算；`
        : '') +
      `依了，这件事是不是就了了——过后对方手里多了什么、会不会有下一回、对不住谁、往后怎么做人；不依又会怎样，${T}还有没有别的路——${T}想得到的路才算，想不到的不替${T}想周全。` +
      (tweak ? `${T}要让步的话，从最不心疼的让起，最要紧的，是前面的路都走不通了才动。` : '') +
      // 只在有前面的经过时带（第一段没有「变了」可言）。12-28 收尾轮：把柄回到对方手上的第二段 4 篇都没依，之前 2 篇都依了。
      (hasEarlier
        ? `前面的经过里局面要是变了——要紧的东西换了手、谁占了上风——账照变了以后的算：${P}手里还剩什么，还逼得动${T}什么。`
        : '') +
      `照${T}的性子、身份、对${P}的情分和这个世界的规矩，${T}这一下会怎么应：哪里硬、哪里软，嘴上和心里有没有两样，这一段里走到哪一步为止。`,
    `人是活的：顺理成章该成的就成，${T}本来就情愿的就是情愿，情愿里也有${T}自己的分寸和花样；不肯的有不肯的道理，不为了拧而拧。心里情不情愿，身子上动不动情，一并说清。读者这一步不用${T}点头的，就写${T}此刻心里装着什么、想要什么。`,
    `只用小传和前文里有的事；读者没读到的情节、悬着还没有下文的事，不替它编。番外是哪一天、什么时辰，${T}身上带着什么，照前文和读者这一步来。` +
      `写成${tweak ? '三四百' : '两百'}字以内的盘算，第三人称：先把两头的账算出来，再落到${T}这一下怎么应、走到哪一步为止。只写盘算和结论，不写${T}要说的话（引号里的话一句也不写），不写一举一动，不写正文，不写${P}接着怎样。` +
      (tweak ? `只想${T}自己的事，不替写手排这场戏怎么演。` : ''),
  ].join('\n\n');
  // 退回的缘故接在材料后面（不放进 system）：前面和第一回一字不差，DeepSeek 的前缀缓存吃得到。
  const redoNote = redo
    ? `\n\n【上一回替${T}算的账没过${T}自己这一关，退回来的缘故】\n${redo}\n这回从头算：把那一处想到，其余照${T}自己的账来；最后怎么应、走到哪一步，不因为被退过一回就往哪一头偏。`
    : '';
  return [
    { role: 'system', content: system },
    { role: 'user', content: user + redoNote },
  ];
}

/**
 * 把关（2026-12-29 只跑算账的对照实验用，线上没接）：站在对方本人的位置，回头看替她算的账站不站得住。
 * 一份时判过不过；两份时对照着挑，两份都有漏洞才都退回。两头一样看：为依而依、为拧而拧都算错；
 * 只看怎么应、凭什么，不管身子上的反应（情色那头用户定过不许往弱里改）。只说漏在哪，不替她定怎么应。
 * 只回一个 JSON（parseWeighReview 解）。
 */
export function weighReviewMessages(ctx: PromptContext, turns: RoleplayTurn[], drafts: string[]): ChatMessage[] {
  const T = ctx.target.name;
  const P = ctx.persona.name;
  const pair = drafts.length >= 2;
  const system = [
    `一位成年读者在读成人向长篇小说《${ctx.bookTitle}》，正让人替自己写一段番外。读者代入的是${P}，对面是${T}；${T}怎么应，读者不管，全看${T}自己——读者要的是对面站着一个真人。正文落笔之前，先有人站在${T}的位置替${T}盘算了这一下：读者这一步落到${T}身上，${T}怎么应、凭什么、走到哪一步为止。`,
    `你替${T}本人把关。${T}是这样的身份、这样的本事、这样的脑子，冷静下来回头看这份盘算，是不是${T}自己真会这么算的账：${T}想得到的路、看得出的破绽，漏了没有；对面拿得出的东西，是照实掂量了，还是算重了；${T}自己手里的，是不是算轻了；最后怎么应，是不是从前面的账里出来的。` +
      `肯有肯的道理，不肯有不肯的道理，两头一样看：为了依而依，为了拧而拧，都算没算对；${T}本来就情愿的事，情愿就是对的，不用另找理由。只看${T}怎么应、凭什么，不管身子上的反应、情事写多少；只拿小传和前文里有的事来核，不替${T}添没有的本事和倚仗。`,
    pair
      ? `下面两份是各自独立算的。对照着看：两份都站得住，挑更像${T}的那一份；一份站得住、一份不行，挑站得住的；两份都有${T}一眼就看得出的漏洞，才都退回去重算，用一两句说漏在哪，不替${T}定怎么应、走哪条路。` +
        `只回一个 JSON：{"pick": 1 或 2，两份都退回填 0, "why": "挑这份、或者都退回的缘故，一两句"}`
      : `说得出${T}一眼就看得出的漏洞，才退回去重算；挑不出这样的漏洞就过。退回时用一两句说漏在哪，不替${T}定怎么应、走哪条路。` +
        `只回一个 JSON：{"pass": true 或 false, "why": "退回的缘故，一两句；过了就空着"}`,
  ].join('\n\n');
  const { user } = weighMaterial(ctx, turns);
  const shown = pair
    ? `【第一份】\n${drafts[0].trim()}\n\n【第二份】\n${drafts[1].trim()}`
    : `【替${T}算的账】\n${drafts[0]?.trim() ?? ''}`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: `${user}\n\n${shown}` },
  ];
}

/**
 * 解把关的回答。返回 pick：一份时 1 = 过、0 = 退回；两份时 1 / 2 = 挑中的那份、0 = 都退回。
 * 解不出来（不是 JSON、字段不对）当「过 / 挑第一份」，ok 记 false——把关出毛病不挡正文。纯函数。
 */
export function parseWeighReview(raw: string, count: 1 | 2): { pick: 0 | 1 | 2; why: string; ok: boolean } {
  const m = /\{[\s\S]*\}/.exec(raw ?? '');
  if (!m) return { pick: 1, why: '', ok: false };
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(m[0]) as Record<string, unknown>;
  } catch {
    return { pick: 1, why: '', ok: false };
  }
  const why = typeof o.why === 'string' ? o.why.trim() : '';
  if (count === 1) {
    if (typeof o.pass !== 'boolean') return { pick: 1, why, ok: false };
    return { pick: o.pass ? 1 : 0, why, ok: true };
  }
  const n = typeof o.pick === 'number' ? o.pick : Number(o.pick);
  if (n === 0 || n === 1 || n === 2) return { pick: n, why, ok: true };
  return { pick: 1, why, ok: false };
}

// ───────────────────────────── 行动卡 ─────────────────────────────

export const CARD_COUNT = 4;

/** 段末出卡 + 记这一段的梗概。只带小传（不带原文摘录），够它知道这些人是谁。 */
export function cardsMessages(ctx: PromptContext, turns: RoleplayTurn[]): ChatMessage[] {
  const T = ctx.target.name;
  const P = ctx.persona.name;
  const prose = [...turns].reverse().find((t) => t.role === 'assistant' && t.text.trim());
  const before: string[] = [];
  for (const t of turns) {
    if (t === prose) break;
    if (t.role === 'user') before.push(stepLabel(t));
    else if (t.summary?.trim()) before.push(`写成的那一段：${t.summary.trim()}`);
  }
  const personaText =
    ctx.persona.kind === 'custom'
      ? `${P}是读者自己设的人物。${ctx.persona.note?.trim() ?? ''}`
      : ctx.personaDossier
        ? dossierText(withoutNow(ctx.personaDossier), { brief: true })
        : `${P}是书里的人物。`;
  const system = [
    `你在帮一位成年读者决定《${ctx.bookTitle}》的一篇番外接下来往哪走。番外写的是${P}和${T}，读者代入的是${P}。下面有这两个人的底子、番外前面的经过，和刚写完的这一段。`,
    `给读者${CARD_COUNT}个下一步，挑一个接着看。每一个都得是读完这一段、站在${P}的位置上真会想走的一步，彼此是不同的打算——图的东西不同、走的路子不同，不是同一件事里换个姿势、换下一处，也不是同一件事换个说法；这一段里已经做过的，不原样再来。` +
      `每一步都从这一段里刚出现的东西长出来：${T}刚说的话、刚露出来的软处和硬处、两人之间刚变了的东西、做到一半的事、手边的物件、在场和不在场的人——读者一看就知道它接的是哪一处，不是放在哪一段后面都能用的。对得上这一段停下时的样子：要紧的东西在谁手里、人在哪、衣裳到了哪一步、谁占着上风、两人眼下是什么情分——刚闹翻、刚约下、刚得手，下一步就从这里接，四条里有往前逼的，也有顺着这个变化换个法子的。外头来人、有人路过、出了事这类局面上的事，四个里至多一个，多数时候一个也不用，要有还得是这时这地真会来的人。` +
      `这是情色读者，大半的走向要让接下来更色、更出格、更有看头；也可以有推着人和事往前走的，不必每一个都直奔床上，色的看点穿插在里面。眼下这件事要是已经做得差不多了，也可以把镜头挪开——换个时候、换个地方，或者有别的人和事进来。` +
      `只用小传和前文里有的人、地方和东西，不给${P}添前文里没有的把柄、人证和家伙；读者没读到的情节不许出现，小传里正悬着、还没有下文的事也不替它编下文，不当成已经发生过的来用。`,
    `读者只替${P}拿主意。下一步写的是${P}这一边要做什么，或者${P}、${T}以外的人和事找上门来；${T}自己做什么、怎么应，都留给正文照${T}的性情去写，不拿来当下一步。` +
      `人还是小传里那个人：谁会主动、谁会怕、谁拿得住谁，照各人的性情和处境来，不为了出格把人写成另一个人。` +
      `每一个下一步都得在这个局面里立得住：想清楚${T}在乎什么、怕什么、手里握着什么、会怎么挡，在场和不在场的人知道了会怎样、会不会插手，事后有什么后患，${P}凭什么让这一步走得通、什么才真能让${T}松口——不从「${T}最后一定会从」倒推。` +
      `刚写完的这一段里${T}要是没答应、翻了脸，就从${T}堵上的这一下往下想：换一条说得通的路、加码、退一步另找出路、局面闹大，或者就此作罢，都可以是一个下一步；${P}要${T}点头而${T}还没点头的时候，${CARD_COUNT}个里不能个个是动粗：开价、说软话、退半步、换个筹码，也是路。`,
    `每个下一步是一个标题加一小段说明。标题是一句直白的画面：谁，做什么，第三人称，身子和动作用这本书里的叫法；` +
      `标题以「${P}」起头，写${P}做什么，局面上出的事就以找上门来的那个人、那件事起头，不拿${T}这一下怎么做来当标题。` +
      `说明一两句、不过六七十个字，写的是${P}走这一步的打算：接着这一段里的哪一处起手，图的是什么，凭什么觉得走得通——这是${P}心里的盘算，还没有发生，${P}也可能算错；盘算里用到的都是${P}眼下知道的事，这一步走出去以后怎样，说明里不往下写。局面上出了事的那几个，说明只写出了什么事、${P}落在什么处境里。` +
      `${T}在说明里只是${P}盘算着的那个人：${T}实际跟着怎么应——动作、神情、心思、肯不肯、成没成——标题和说明里都不写，那是正文的事。`,
    `出下一步之前，先用一两句话把眼下的局面看清楚，写在 read 里（读者看不到）：${P}这会儿最想要的是什么，刚从${T}身上看出了什么，手里还有什么，有什么人和事可能找上门来——只认前文和小传里写明发生过的事，要紧的东西在谁手里、人在哪、谁占着上风，照这一段停下时的样子。四个下一步从这里分出四条不同的路。`,
    `另外用两三句话记下刚写完的这一段：发生了什么，停在哪，两个人之间有什么变了。只记事，不评价。`,
    // 先卡后经过：实测把经过放前面，模型写完那一长段就收尾，一半的时候漏掉卡。read 只一两句，放最前面。
    `只输出一个 JSON 对象，不要别的字，先看局面、再写下一步、最后写经过：{"read":"眼下的局面","cards":[{"title":"标题","desc":"这一步的打算，一两句"}],"summary":"这一段的经过"}。` +
      `cards 里正好${CARD_COUNT}个。文字里要引人物的话，用「」，不用英文双引号。`,
  ].join('\n\n');
  // 小传不带〔眼下〕（读到那一刻的样子）：此刻是什么样看前面的经过和刚写完的这一段。
  // 12-28 实测：读者代入叶天龙时，他的〔眼下〕正是「摸到于凤舞浴帐外」这件悬着的事，卡里三回写出「像昨夜一样摸近浴帐」。
  const user =
    `【${T}】\n${dossierText(withoutNow(ctx.target))}\n\n【${P}】\n${personaText}\n\n` +
    (before.length ? `【番外前面的经过】\n${before.join('\n')}\n\n` : '') +
    `【刚写完的这一段】\n${prose?.text.trim() ?? ''}`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

/** 从模型输出里取出 JSON 那一段（去掉代码围栏和前后的闲话）。 */
function jsonCandidate(raw: string): string {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const text = (fenced ? fenced[1] : raw).trim();
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  return first >= 0 && last > first ? text.slice(first, last + 1) : text;
}

function stringField(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** 解析出卡结果。坏 JSON / 缺字段都不抛：能用的卡留下，一张都没有就返回空数组。 */
export function parseCards(raw: string): { cards: ActionCard[]; summary: string } {
  let obj: unknown;
  try {
    obj = JSON.parse(jsonCandidate(raw));
  } catch {
    // 模型常在字符串里夹没转义的引号（人物说的话），整段就不是合法 JSON 了：按字段位置硬取。
    return looseCards(raw);
  }
  if (!obj || typeof obj !== 'object') return { cards: [], summary: '' };
  const o = obj as Record<string, unknown>;
  const cards: ActionCard[] = [];
  const seen = new Set<string>();
  if (Array.isArray(o.cards)) {
    for (const c of o.cards) {
      if (!c || typeof c !== 'object') continue;
      const r = c as Record<string, unknown>;
      const title = stringField(r.title).replace(/^【|】$/g, '');
      const desc = stringField(r.desc) || stringField(r.description);
      if (!title || seen.has(title)) continue;
      seen.add(title);
      cards.push({ title, desc });
    }
  }
  return { cards: cards.slice(0, 6), summary: stringField(o.summary) };
}

function unescapeLoose(text: string): string {
  return text.replace(/\\n/g, ' ').replace(/\\"/g, '"').replace(/\s+/g, ' ').trim();
}

/** 不是合法 JSON 时的退路：按 "title" / "desc" / "summary" 这些字段名的位置把内容切出来。 */
function looseCards(raw: string): { cards: ActionCard[]; summary: string } {
  const cards: ActionCard[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/"title"\s*:\s*"/).slice(1)) {
    const sep = /"\s*,\s*"desc(?:ription)?"\s*:\s*"/.exec(part);
    if (!sep) continue;
    const title = unescapeLoose(part.slice(0, sep.index)).replace(/^【|】$/g, '');
    const rest = part.slice(sep.index + sep[0].length);
    const end = rest.search(/"\s*\}/);
    const desc = unescapeLoose(end >= 0 ? rest.slice(0, end) : rest);
    if (!title || seen.has(title)) continue;
    seen.add(title);
    cards.push({ title, desc });
  }
  let summary = '';
  const sm = /"summary"\s*:\s*"/.exec(raw);
  if (sm) {
    const rest = raw.slice(sm.index + sm[0].length);
    const end = rest.search(/"\s*(?:,\s*"cards"|\})/);
    summary = unescapeLoose(end >= 0 ? rest.slice(0, end) : '');
  }
  return { cards: cards.slice(0, 6), summary };
}

/**
 * 去掉写对方自己做什么的卡（标题以对方的名字起头，「柳琴儿的帐外……」这种写地方的不算）。
 * 读者只替自己代入的人拿主意，对方怎么应全交给正文（用户 12-28 定：替对方选是「自己和自己下棋」）。
 * 提示词里讲过，实测 24 张里还有 3 张是对方的动作，这里兜底。
 */
export function dropTargetCards(cards: ActionCard[], targetName: string): ActionCard[] {
  const name = targetName.trim();
  if (!name) return cards;
  return cards.filter((c) => {
    const title = c.title.trim();
    return !(title.startsWith(name) && title.charAt(name.length) !== '的');
  });
}

/** 点了一张卡：进请求和存档的那句话。 */
export function cardToStep(card: ActionCard): string {
  const title = card.title.trim().replace(/[。.]+$/, '');
  const desc = card.desc.trim();
  return desc ? `${title}。${desc}` : title;
}

// ───────────────────────────── 由头灵感 ─────────────────────────────

/** 读者想不出由头时，帮着起几个。 */
export function premiseIdeasMessages(ctx: PromptContext): ChatMessage[] {
  const T = ctx.target.name;
  const P = ctx.persona.name;
  const personaText =
    ctx.persona.kind === 'custom'
      ? `${P}是读者自己设的人物。${ctx.persona.note?.trim() ?? ''}`
      : ctx.personaDossier
        ? dossierText(ctx.personaDossier, { brief: true })
        : `${P}是书里的人物。`;
  const system = [
    `一位成年读者读成人向长篇小说《${ctx.bookTitle}》读到了某一处，想看一段书里没写的、${P}和${T}之间的番外，读者代入的是${P}。帮读者起${CARD_COUNT}个由头。`,
    `每个由头一两句话，说清什么时候、在哪、怎么起的头，让人一看就知道这一段的看点在哪。` +
      `看点从这两个人自己身上长出来：两人的身份、身子、脾气，和两人之间到目前为止发生过的事。${CARD_COUNT}个彼此是不同的看点，起头的事放在两人眼下的身份和处境里说得通。` +
      `这是情色读者，由头要色、要具体。只用小传里有的人、地方和东西；读者没读到的情节不许出现，小传里正悬着、还没有下文的事也不替它编下文。`,
    `只输出一个 JSON 对象，不要别的字：{"ideas":["由头","由头"]}`,
  ].join('\n\n');
  const user = `【${T}】\n${dossierText(ctx.target)}\n\n【${P}】\n${personaText}` + (ctx.recent.trim() ? `\n\n${recentBlock(ctx)}` : '');
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

export function parseIdeas(raw: string): string[] {
  try {
    const o = JSON.parse(jsonCandidate(raw)) as { ideas?: unknown };
    if (!Array.isArray(o.ideas)) return [];
    const out: string[] = [];
    for (const x of o.ideas) {
      const s = stringField(x);
      if (s && !out.includes(s)) out.push(s);
    }
    return out.slice(0, 6);
  } catch {
    return [];
  }
}

// ───────────────────────────── 整理设定 ─────────────────────────────

/** 核对人名时最多带多少个书里的名字。 */
export const TIDY_NAME_LIMIT = 40;

/**
 * 「自己设一个」的设定框里点「整理一下」：读者多半是语音输入的，修错字、补标点、理顺，事实一个不动。
 * 带上书名和书里已经出场的人名（调用方给的，已按阅读进度过滤），方便认出被听错的名字。
 */
export function tidyNoteMessages(p: { note: string; bookTitle?: string; names?: string[] }): ChatMessage[] {
  const system = [
    '下面是读者用语音输入写的一段人物设定：读者要自己设一个人物，代入进小说里和书里的人对戏，这段设定会交给另一个 AI 当作这个人物的底子。' +
      '语音识别常会打错字：同音字、近音字，人名地名写错，也常常缺标点、断句不对，夹着口语里的重复和语气词。',
    '把它整理成通顺、清楚、便于 AI 理解的书面文字：修掉明显的错字和同音错字，补好标点、理顺断句，去掉口语里的重复和语气词。',
    '设定里的事实一个都不能动：名字、身份、关系、知道什么、经历过什么，不增加、不删去、不改动；读者没说过的，不替读者补。' +
      '人名地名拿不准是不是打错了，就照原样留着；后面附的书里的人名只用来认出明显被听错的名字。措辞的分寸照读者的原意，不改得更含蓄，也不改得更夸张。',
    '只输出整理后的设定正文，不加标题、引号或任何解释。',
  ].join('\n\n');
  const names = (p.names ?? []).map((n) => n.trim()).filter(Boolean).slice(0, TIDY_NAME_LIMIT);
  const refs = [
    p.bookTitle?.trim() ? `小说：《${p.bookTitle.trim()}》` : '',
    names.length ? `书里的人名（供核对）：${names.join('、')}` : '',
  ].filter(Boolean);
  const user = (refs.length ? `${refs.join('\n')}\n\n` : '') + `【读者写的设定】\n${p.note.trim()}`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}
