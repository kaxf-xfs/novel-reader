/**
 * 不让屏幕自动锁上（创作区写正文的时候用）。
 *
 * 为什么：写一章要三四分钟，手机默认 30 秒没碰就锁屏，一锁屏 iOS 就把实时流掐了，
 * 读者看到的正文就不再往下长（2026-12-26 用户反馈「要等整章写完才看得到」的主要原因）。
 *
 * 用的是 expo 包自带的 ExpoKeepAwake 原生模块（expo 的依赖，已经随安装包链接进去了），
 * 不在 package.json 里另加 expo-keep-awake：改依赖可能改变原生指纹（runtimeVersion 用的是
 * fingerprint），在线更新就推不到已经装好的 App 上。原生模块不在（网页预览、测试）就什么都不做。
 *
 * 用到时才 require('expo')，而且包在 try 里：App 入口（index.ts）本来就引了 expo，真机上没有
 * 额外开销；网页预览（scripts/writer-preview）里 expo 的入口一执行就出错，顶层 import 会让整页白屏。
 */

type RequireOptional = <T>(name: string) => T | null;

interface KeepAwakeModule {
  activate(tag: string): Promise<unknown>;
  deactivate(tag: string): Promise<unknown>;
}

let mod: KeepAwakeModule | null | undefined;

function native(): KeepAwakeModule | null {
  if (mod === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { requireOptionalNativeModule } = require('expo') as { requireOptionalNativeModule: RequireOptional };
      mod = requireOptionalNativeModule<KeepAwakeModule>('ExpoKeepAwake');
    } catch {
      mod = null;
    }
  }
  return mod;
}

/** on = 不让屏幕自动锁；off = 恢复系统设置。tag 区分不同的使用方。 */
export function setKeepAwake(tag: string, on: boolean): void {
  const m = native();
  if (!m) return;
  try {
    void (on ? m.activate(tag) : m.deactivate(tag)).catch(() => {});
  } catch {
    /* 原生调用失败：不影响阅读 */
  }
}
