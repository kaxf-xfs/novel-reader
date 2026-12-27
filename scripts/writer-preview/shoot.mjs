// 用无头 Chrome 按手机尺寸（390×844，2 倍像素）给预览的各个场景截图。无窗口、无声音。
// 用法：node scripts/writer-preview/shoot.mjs <预览目录> <截图输出目录> [场景名...]
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [dist, outDir, ...only] = process.argv.slice(2);
if (!dist || !outDir) {
  console.error('用法：node shoot.mjs <预览目录> <截图输出目录> [场景名...]');
  process.exit(1);
}
const CHROME = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
].find((p) => p && existsSync(p));
if (!CHROME) {
  console.error('找不到 Chrome，用 CHROME_PATH 指定');
  process.exit(1);
}

// name → [地址参数, 虚拟时间预算（毫秒）]
const SHOTS = {
  '01-welcome': ['scene=welcome', 2500],
  '02-home': ['scene=home', 3000],
  '03-home-offline': ['scene=offline', 9000],
  '04-connection': ['scene=home&do=click:conn-pill,wait:900', 4500],
  '05-saves': ['scene=saves', 3000],
  '06-saves-new': ['scene=saves&do=click:new-save,wait:900', 4500],
  '07-story-reading': ['scene=story-choose&theme=dark&do=top', 3500],
  '08-story-cards': ['scene=story-choose&theme=dark&do=end', 3500],
  '09-story-card-selected': ['scene=story-choose&theme=dark&do=end,click:card-5,wait:400,end', 4500],
  '10-story-writing-start': ['scene=story-writing&theme=dark&do=hold:writer-chunk-0,end,click:card-0,wait:300,click:card-0-go,wait:1200,end', 6000],
  '11-story-writing-stream': ['scene=story-writing&theme=dark&do=hold:writer-chunk-34,end,click:card-0,wait:300,click:card-0-go,wait:3500,end', 9000],
  '12-story-review': ['scene=story-review&theme=dark&do=end,wait:400,end', 4500],
  '13-story-advancing': ['scene=story-review&theme=dark&do=hold:director_actions,end,click:review-approve,wait:900,end', 5500],
  '14-story-failed': ['scene=story-failed&theme=dark&do=end,click:card-0,wait:300,click:card-0-go,wait:1500,end,wait:300,end', 7000],
  '15-story-offline': ['scene=story-offline&theme=dark', 9000],
  '16-story-opening': ['scene=story-opening&theme=warmWhite', 3500],
  '17-story-compose': ['scene=story-choose&theme=dark&do=end,click:alt-custom,wait:900', 5000],
  '18-story-toc': ['scene=story-choose&theme=dark&do=click:open-toc,wait:900', 4500],
  '19-story-more': ['scene=story-choose&theme=dark&do=click:open-more,wait:900', 4500],
  '20-story-cards-paper': ['scene=story-choose&theme=paper&do=end', 3500],
  '21-story-cards-sepia-kai': ['scene=story-choose&theme=sepia&font=cangEr&do=end', 4000],
  '22-story-reading-warm-kai': ['scene=story-choose&theme=warmWhite&font=cangEr&do=top', 4000],
  '23-story-cards-green': ['scene=story-choose&theme=green&do=end', 3500],
  '24-story-cards-black': ['scene=story-choose&theme=black&do=end,click:card-3,wait:500', 4500],
  '25-story-stale': ['scene=story-stale&theme=dark&do=end,wait:400,end', 4500],
  '26-story-phase2applied': ['scene=story-phase2applied&theme=paper&do=end,wait:400,end', 4500],
  '27-direct-home': ['scene=direct-home', 3000],
  '28-direct-new': ['scene=direct-home&do=click:direct-new,wait:900', 4500],
  '29-direct-play': ['scene=direct-play&theme=dark&do=wait:400,end:direct-list,wait:300,end:direct-list', 4500],
  '30-direct-play-top': ['scene=direct-play&theme=sepia&do=top:direct-list', 4000],
  '31-direct-writing': ['scene=direct-writing&theme=dark&do=wait:1500', 4500],
  '32-story-polling': ['scene=story-writing-polling&theme=dark&do=hold:critic,end,click:card-0,wait:300,click:card-0-go,wait:3500,end', 9000],
  // 2026-12-25：连接稳定性、加载速度、开新档
  '40-saves-recent5': ['scene=saves', 3000],
  '41-saves-expanded': ['scene=saves&do=click:saves-more,wait:400', 3500],
  '42-saves-cached-offline': ['scene=saves-cached-offline', 9000],
  '43-story-verifying': ['scene=story-verifying&theme=dark&do=end', 3500],
  '44-story-cached-offline': ['scene=story-cached-offline&theme=dark&do=end,wait:400,end', 9000],
  '45-story-offline-nonet': ['scene=story-offline&theme=dark&net=0', 9000],
  '46-story-opening-presets': ['scene=story-opening&theme=warmWhite', 3500],
  '47-story-opening-picked': ['scene=story-opening&theme=warmWhite&do=click:preset-1,wait:400', 4000],
  '48-home-offline-diagnosed': ['scene=offline', 9000],
  // 2026-12-25 第二轮：预设区折叠、切章底栏、回到最新、进度卡挪到正文下面、首页按最近活动排
  '50-opening-picked': ['scene=story-opening&theme=warmWhite&do=click:preset-1,wait:500', 4000],
  '51-opening-collapsed': ['scene=story-opening&theme=warmWhite&do=click:presets-toggle,wait:500', 4000],
  '52-opening-reopen': ['scene=story-opening&theme=warmWhite&do=click:preset-1,wait:400,click:preset-picked,wait:500', 4500],
  '53-story-bar': ['scene=story-choose&theme=dark&do=wait:300,click:story-block-c2-1,wait:500', 4000],
  '54-story-prev-chapter': ['scene=story-choose&theme=dark&do=wait:300,click:story-block-c2-1,wait:300,click:bar-prev,wait:900', 5000],
  '55-story-toc-jump': ['scene=story-choose&theme=dark&do=click:open-toc,wait:900,click:toc-0,wait:1200', 5500],
  '56-story-back-to-latest': ['scene=story-choose&theme=dark&long=1&do=click:open-toc,wait:900,click:toc-0,wait:1200,click:back-to-latest,wait:2000', 8000],
  '57-story-bar-latest': ['scene=story-choose&theme=paper&do=end,wait:300,click:story-block-c2-3,wait:500', 4500],
  // 2026-12-26：行动卡上的「修改」入口、点开后的编辑框
  '58-story-card-edit-entry': ['scene=story-choose&theme=dark&do=end', 3500],
  '59-story-card-edit-open': ['scene=story-choose&theme=dark&do=end,click:card-edit-5,wait:600', 4500],
  // 2026-12-26：章节页顶栏的本章字数、本章阅读进度（长章：顶部 / 读到一半 / 读到底）
  '60-story-header-top': ['scene=story-choose&theme=dark&long=1&do=top', 4500],
  '61-story-header-mid': ['scene=story-choose&theme=dark&long=1&do=pos:2200,wait:500', 6000],
  '62-story-header-bottom': ['scene=story-choose&theme=dark&long=1&do=end', 4500],
  // 2026-12-26：点正文出来的底部工具栏（前文 / 最新一章；深浅色；iPhone SE 的 375×667 和最窄的 320×568）
  '63-story-toolbar-dark': ['scene=story-choose&theme=dark&do=wait:300,click:story-block-c2-1,wait:500', 4000],
  '64-story-toolbar-paper-latest': ['scene=story-choose&theme=paper&do=end,wait:300,click:story-block-c2-3,wait:500', 4500],
  '65-story-toolbar-se': ['scene=story-choose&theme=dark&w=375&h=667&do=wait:300,click:story-block-c2-1,wait:500', 4000],
  '66-story-toolbar-320': ['scene=story-choose&theme=sepia&w=320&h=568&do=wait:300,click:story-block-c2-1,wait:500', 4000],
  // 看前文时：「回到最新」胶囊要让到工具栏上面，不能压在一起
  '67-story-toolbar-pill': ['scene=story-choose&theme=dark&do=click:open-toc,wait:900,click:toc-0,wait:1200,click:story-block-c1-1,wait:500', 6000],
  // 2026-12-26：流断了之后（锁屏、切 App）正文接着往下长；旧版电脑端对照
  '68-story-polling-livetext': ['scene=story-writing-polling&theme=dark&long=1&do=hold:writer-chunk-90,end,click:card-0,wait:300,click:card-0-go,wait:6000,end', 12000],
  '69-story-polling-old': ['scene=story-writing-polling-old&theme=dark&long=1&do=hold:writer-chunk-90,end,click:card-0,wait:300,click:card-0-go,wait:6000,end', 12000],
  // 2026-12-26 晚：顶栏并成一行（常规宽 / SE 宽 / 存档名很长）、底栏章内菜单、跳转后「回到刚才」、到本章末尾
  // 小屏用 w= / h=（手机画面和截图窗口都按这个尺寸）
  '70-nav-header': ['scene=story-choose&theme=dark&long=1&do=pos:2200,wait:500', 6000],
  '71-nav-header-se': ['scene=story-choose&theme=dark&long=1&w=375&h=667&do=pos:2200,wait:500', 6000],
  '72-nav-header-se-longname': ['scene=story-choose&theme=paper&long=1&sname=雪夜渡口那一档（重开第三次）&w=375&h=667&do=pos:2200,wait:500', 6000],
  '73-nav-position-menu': ['scene=story-choose&theme=dark&long=1&do=pos:2200,wait:500,tap,wait:400,click:bar-position,wait:400', 7000],
  '74-nav-jump-back-bar': ['scene=story-choose&theme=dark&long=1&do=pos:2200,wait:500,tap,wait:400,click:bar-prev,wait:1200', 7500],
  '75-nav-jump-back-toc': ['scene=story-choose&theme=paper&long=1&do=pos:2200,wait:500,click:open-toc,wait:900,click:toc-0,wait:1200', 8000],
  '76-nav-chapter-end': ['scene=story-choose&theme=dark&long=1&do=click:open-toc,wait:900,click:toc-0,wait:1200,tap,wait:400,click:bar-position,wait:400,click:menu-chapter-end,wait:2000', 9000],
  '77-nav-jump-back-se': ['scene=story-choose&theme=dark&long=1&do=pos:2200,wait:500,tap,wait:400,click:bar-prev,wait:1200&w=375&h=667', 7500],
  // 2026-12-27 合并 nr-story-nav + 新底栏：看前文时「回到最新」（等「回到刚才」8 秒收起后）要让到两行底栏上面；
  // 写的时候离开章末，「正在写」胶囊同样让开底栏
  '78-nav-latest-pill-bar': ['scene=story-choose&theme=dark&long=1&do=click:open-toc,wait:900,click:toc-0,wait:9500,tap,wait:500', 16000],
  '79-nav-writing-pill-bar': ['scene=story-writing-polling&theme=paper&long=1&do=hold:writer-chunk-90,end,click:card-0,wait:300,click:card-0-go,wait:4000,pos:1200,wait:500,tap,wait:500', 12000],
  // 2026-12-26：创作区首页显示自写小说的定稿封面（书名换成真书名）
  '80-home-covers': ['scene=home&real=1', 3000],
  '81-home-covers-end': ['scene=home&real=1&do=show:novel-n4,wait:300', 3000],
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function killTree(child) {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else child.kill('SIGKILL');
  } catch {
    /* 已经退出 */
  }
}

/** 起一个无头浏览器截一张图。文件出现且大小不再变就算成，然后结束浏览器。 */
async function shoot(args, file) {
  const child = spawn(CHROME, args, { stdio: 'ignore' });
  let exited = false;
  child.on('exit', () => {
    exited = true;
  });
  const deadline = Date.now() + SHOT_TIMEOUT_MS;
  let lastSize = -1;
  let ok = false;
  while (Date.now() < deadline) {
    await sleep(400);
    if (existsSync(file)) {
      const size = statSync(file).size;
      if (size > 0 && size === lastSize) {
        ok = true;
        break;
      }
      lastSize = size;
    } else if (exited) {
      break;
    }
  }
  if (!exited) killTree(child);
  return ok;
}

mkdirSync(outDir, { recursive: true });
// 用单独的浏览器配置目录：不和正在用的 Chrome 共用一份配置（共用时命令会被转交给已开着的
// 那个浏览器，既截不到图，还可能在用户眼前弹出标签页）。
const profile = resolve(tmpdir(), 'writer-preview-chrome-profile');
const base = pathToFileURL(resolve(dist, 'index.html')).href;
const SHOT_TIMEOUT_MS = Number(process.env.SHOT_TIMEOUT_MS) || 120_000;
const failed = [];
for (const [name, [query, budget]] of Object.entries(SHOTS)) {
  if (only.length && !only.some((o) => name.includes(o))) continue;
  const file = resolve(outDir, `${name}.png`);
  // 场景参数里带 w= / h= 就按那个尺寸开窗口（默认 390×844）
  const size = new URLSearchParams(query);
  const args = [
    '--headless=new',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-gpu',
    '--mute-audio',
    '--hide-scrollbars',
    '--allow-file-access-from-files',
    '--force-device-scale-factor=2',
    `--window-size=${size.get('w') ?? 390},${size.get('h') ?? 844}`,
    `--virtual-time-budget=${budget}`,
    `--screenshot=${file}`,
    `${base}?${query}`,
  ];
  // 截图写出来就算成：有时浏览器截完迟迟不退出（机器忙、后台任务没收尾），不等它，直接结束掉
  let ok = false;
  for (let attempt = 0; attempt < 2 && !ok; attempt += 1) {
    rmSync(file, { force: true });
    ok = await shoot(args, file);
  }
  if (!ok) {
    failed.push(name);
    console.log('✗', name);
    continue;
  }
  console.log('✓', name);
}
if (failed.length) {
  console.log(`没截成的 ${failed.length} 张：${failed.join(', ')}`);
  process.exitCode = 1;
}
