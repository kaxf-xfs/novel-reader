/* @jest-environment node */
import { isSceneDivider, isSiteWatermark } from '../lines';

describe('isSceneDivider', () => {
  it.each([
    '※　　　　　　　※　　　',
    '＊＊＊＊＊＊＊＊＊＊＊＊',
    '************',
    '————————————',
    '－－－－－－－－－－－－',
    '============',
    '------------',
    '* * *',
    '☆☆☆',
    '~~~~~~',
    '━━━━━━━━',
    '────────',
  ])('recognises %s', (line) => {
    expect(isSceneDivider(line)).toBe(true);
  });

  it.each([
    '……',
    '......',
    '第七集完',
    '——他走了',
    '※ 注：以下为番外',
    '**',
    '—',
    '',
    '1 2 3',
  ])('rejects %s', (line) => {
    expect(isSceneDivider(line)).toBe(false);
  });
});

describe('isSiteWatermark', () => {
  it.each([
    '更多精校小说尽在知轩藏书下载：https://zxcs.zip/',
    '本文下载自丟书屋(DIUSHUWU.COM)欢迎访问。',
    '本文下载自丟书屋(DＩUＳHUWU．COＭ)欢迎访问。',
    '你想看的小说都在丟书屋给你下载好啦： DIUSHUWU.COM',
    'DIUSHUＷＵ.COM',
    '作者有话要说：精品小说都在这连载呢：丟书屋（DIUSHUWU.COM）',
    '更多电子书请访问爱下电子书,简体:https://ixdzs8.com;繁体:https://ixdzs8.tw',
    '------章节内容开始-------',
    '请记住本站最新网址 www.example.org',
    '网址：ＤＩUSHUＷU.ＣＯＭ',
    '丟书屋(DIUSHUWU.CＯM)',
    '在浏览器中输入：DIUSHUWU.COM',
    '作者有话要说：喜欢小说的欢迎访问：丟书屋 DIUSHUWU.COM',
    '作者：爱小说，爱丟书屋：DIUSHUWU.COM，十万本小说等着你',
    '更多好看的文章：DIUSHUWU．COM',
  ])('flags %s', (line) => {
    expect(isSiteWatermark(line)).toBe(true);
  });

  it.each([
    '经过他几日的绞尽脑汁，一整套修炼的法门，被他从书中整理了出来。',
    '“周家嫂子，这整理是什么意思？”',
    '求月票。',
    'ps：先行版已经领先很多，码字不易。',
    '他打开电脑，输入了 3.14 这个数字。',
    'Mr. Smith 走了进来。',
    '',
  ])('keeps %s', (line) => {
    expect(isSiteWatermark(line)).toBe(false);
  });

  // 都市文里人物会上网、会留邮箱：带网址的叙述是正文，藏掉就是丢了一段。
  it.each([
    '他打开了 www.baidu.com，搜了半天也没找到。',
    '我的邮箱是 abc@163.com',
    '“加我邮箱 abc@163.com 吧。”她说。',
    '他在浏览器里输入 www.baidu.com，开始下载小说。',
    '屏幕上跳出一行字，说 www.example.com 无法访问，他皱起了眉。',
    'Thank you.Me too',
    '她笑着说了句 See you.Top secret，就挂了电话。',
    '林默把 github.com 上的代码又看了一遍。',
  ])('keeps prose that merely mentions a link: %s', (line) => {
    expect(isSiteWatermark(line)).toBe(false);
  });

  it('never flags a long prose paragraph even if it mentions a domain', () => {
    const prose = `${'他坐在电脑前，沉默了很久，'.repeat(10)}最后在浏览器里敲下 example.com 这个地址。`;
    expect(isSiteWatermark(prose)).toBe(false);
  });
});
