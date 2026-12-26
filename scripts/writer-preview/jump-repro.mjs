// 复现 / 回归：「章末往下滑看行动卡，页面被拉回正文末尾」（2026-12-25 追加 2）。
//
// 用无头 Chrome 打开预览（带 mvcp=1：照 iOS 原生源码模拟 maintainVisibleContentPosition），
// 按真机上的操作走几条路径，记录：读者自己滑到的位置、最后停在哪、中间有没有「程序发起的滚动」
// 和「保持可见位置」的自动修正。无窗口、无声音，不碰真后端。
//
// 用法：node scripts/writer-preview/jump-repro.mjs <预览目录> [场景名...]
// 先按 README 打包预览。输出一张表；任何一条路径被拉走（最后位置和读者滑到的差 > 40px）就以退出码 1 结束。
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [dist, ...only] = process.argv.slice(2);
if (!dist) {
  console.error('用法：node jump-repro.mjs <预览目录> [场景名...]');
  process.exit(1);
}
const CHROME = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find(
  (p) => p && existsSync(p),
);
const PORT = Number(process.env.CDP_PORT) || 9339;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frame = pathToFileURL(resolve(dist, 'frame.html')).href;

// 在页面里跑的小工具（字符串注入）
const PAGE_HELPERS = `
window.__h = {
  byId: (id) => document.querySelector('[data-testid="' + id + '"]'),
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  async waitFor(id, ms = 20000) {
    const t = Date.now();
    for (;;) { const el = __h.byId(id); if (el) return el; if (Date.now() - t > ms) return null; await __h.wait(50); }
  },
  list: () => __h.byId('story-list'),
  // 「接下来」面板顶边在列表内容里的位置
  footerTop() {
    const l = __h.list(); const mark = __h.byId('card-0');
    if (!l || !mark) return null;
    return mark.getBoundingClientRect().top - l.firstElementChild.getBoundingClientRect().top;
  },
  // 读者用手指往下滑：一步步改 scrollTop（标记成「用户滚动」，不算程序滚动）
  async userScrollTo(y, steps = 8) {
    const l = __h.list(); const from = l.scrollTop;
    for (let i = 1; i <= steps; i += 1) {
      window.__userScroll = true; l.scrollTop = from + ((y - from) * i) / steps; window.__userScroll = false;
      await __h.wait(40);
    }
    return l.scrollTop;
  },
};
true;
`;

/** 各条路径：返回 { intended, final, log } */
const SCENARIOS = {
  // 用户原话的路径：新开一档 → 挑开头写第一章 → 写完点头 → 出卡 → 滑到章末 → 往下翻卡片
  'opening-to-cards': {
    query: 'scene=story-opening&theme=dark&long=1&step=4',
    run: `(async () => {
      (await __h.waitFor('preset-0')).click(); await __h.wait(200);
      (await __h.waitFor('preset-go')).click();
      // 写的时候读者跟着看（停在最后）
      for (let i = 0; i < 400; i += 1) {
        if (__h.byId('review-approve') || __h.byId('card-0')) break;
        await __h.wait(50);
      }
      const approve = __h.byId('review-approve'); if (approve) approve.click();
      await __h.waitFor('card-0');
      await __h.wait(600);
      const ft = __h.footerTop();
      // 先让「（本章完）」露在屏幕上半截，然后往下翻卡片
      await __h.userScrollTo(ft - 260);
      await __h.wait(500);
      const intended = await __h.userScrollTo(ft + 360, 10);
      await __h.wait(4000);
      return { intended, final: __h.list().scrollTop, log: window.__mvcp.log, mvcp: window.__mvcp.enabled };
    })()`,
  },
  // 第二次进同一个存档（上次停在行动卡那儿）：先显示缓存、回到上次的位置，电脑 1.2 秒后才回话
  'reopen-at-cards': {
    query: 'scene=saves&theme=dark&long=1&lag=1200',
    run: `(async () => {
      (await __h.waitFor('save-s1')).click();
      await __h.waitFor('card-0', 30000);
      await __h.wait(1500);
      await __h.userScrollTo(__h.footerTop() + 200);
      await __h.wait(300);
      await __h.userScrollTo(__h.footerTop() + 200, 2);
      await __h.wait(1200); // 等它记下读到的位置
      const backs = document.querySelectorAll('[data-testid="nav-back"]'); backs[backs.length - 1].click();
      await __h.wait(800);
      window.__mvcp.log.length = 0;
      (await __h.waitFor('save-s1')).click();
      await __h.waitFor('card-0', 30000);
      await __h.wait(1500);
      // 回到上次的位置：应该还在行动卡那一带（离开时停在「接下来」下面 200px）
      const landed = __h.list().scrollTop - __h.footerTop();
      if (Math.abs(landed - 200) > 60) return { intended: 200, final: landed, log: window.__mvcp.log, mvcp: window.__mvcp.enabled, note: '回到上次位置没落准' };
      const intended = await __h.userScrollTo(__h.list().scrollTop + 160, 6);
      await __h.wait(4000);
      return { intended, final: __h.list().scrollTop, log: window.__mvcp.log, mvcp: window.__mvcp.enabled };
    })()`,
  },
  // 读者往下翻卡片时点开一张看全文，再接着往下滑
  'expand-card': {
    query: 'scene=story-choose&theme=dark&long=1',
    run: `(async () => {
      await __h.waitFor('card-0');
      await __h.wait(500);
      const ft = __h.footerTop();
      await __h.userScrollTo(ft + 100);
      __h.byId('card-1').click();
      await __h.wait(300);
      const intended = await __h.userScrollTo(__h.list().scrollTop + 240);
      await __h.wait(3000);
      return { intended, final: __h.list().scrollTop, log: window.__mvcp.log, mvcp: window.__mvcp.enabled };
    })()`,
  },
};

async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => {
    ws.onopen = r;
    ws.onerror = j;
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  const send = (method, params = {}) =>
    new Promise((r) => {
      id += 1;
      pending.set(id, r);
      ws.send(JSON.stringify({ id, method, params }));
    });
  return { send, close: () => ws.close() };
}

const profile = resolve(tmpdir(), 'writer-jump-repro-profile');
rmSync(profile, { recursive: true, force: true });
const chrome = spawn(
  CHROME,
  ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio', '--disable-gpu', '--allow-file-access-from-files', 'about:blank'],
  { stdio: 'ignore' },
);
let failed = 0;
try {
  let pageWs = null;
  for (let i = 0; i < 60 && !pageWs; i += 1) {
    await sleep(250);
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      pageWs = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl ?? null;
    } catch {
      /* 还没起来 */
    }
  }
  if (!pageWs) throw new Error('浏览器没起来');
  const { send, close } = await cdp(pageWs);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: false });
  const rows = [];
  for (const [name, sc] of Object.entries(SCENARIOS)) {
    if (only.length && !only.some((o) => name.includes(o))) continue;
    await send('Page.navigate', { url: `${frame}?${sc.query}&mvcp=1` });
    await sleep(1500);
    await send('Runtime.evaluate', { expression: PAGE_HELPERS });
    const r = await send('Runtime.evaluate', { expression: sc.run, awaitPromise: true, returnByValue: true, timeout: 90_000 });
    const v = r.result?.result?.value;
    if (!v || !Array.isArray(v.log) || !Number.isFinite(v.final)) {
      rows.push({ name, error: JSON.stringify(v ?? r.result?.exceptionDetails ?? r.result).slice(0, 300) });
      failed += 1;
      continue;
    }
    const drift = Math.round(v.final - v.intended);
    const pulled = Math.abs(drift) > 40;
    if (pulled) failed += 1;
    rows.push({ name, intended: Math.round(v.intended), final: Math.round(v.final), drift, pulled, log: v.log, mvcp: v.mvcp, note: v.note });
  }
  close();
  for (const r of rows) {
    if (r.error) {
      console.log(`✗ ${r.name}：脚本出错 ${r.error}`);
      continue;
    }
    console.log(`${r.pulled ? '✗ 被拉走' : '✓ 没动'}  ${r.name}：读者滑到 ${r.intended}，最后停在 ${r.final}（差 ${r.drift}px）${r.mvcp ? '' : '　[列表没开 maintainVisibleContentPosition]'}${r.note ? `　${r.note}` : ''}`);
    for (const e of r.log) {
      if (e.kind === 'adjust') console.log(`    ${e.t}ms 自动修正 ${e.delta > 0 ? '+' : ''}${e.delta}px（${e.from}→${e.to}，锚点：${e.anchor}）`);
      else if (e.kind === 'programmatic') console.log(`    ${e.t}ms 程序滚动 ${e.from}→${e.to ?? '?'}`);
      else console.log(`    ${e.t}ms 锚点被卸载：${e.anchor}（真机上这时按回收视图的位置挪，挪多少不定）`);
    }
  }
} finally {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' });
    else chrome.kill('SIGKILL');
  } catch {
    /* 已经退出 */
  }
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
