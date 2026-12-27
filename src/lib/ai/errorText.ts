/**
 * AI 出错时给用户看的话——全 App 只有这一个来源（问书面板、图鉴、续读回顾卡都引用它），
 * 避免同一个问题在不同地方出现几种说法。原则：说清发生了什么、接下来能做什么；
 * 不显示状态码和服务端原始报错。
 */

import { AiError } from './client';

export function aiErrorText(e: unknown): string {
  if (!(e instanceof AiError)) return '这次没有成功，再试一次看看。';
  switch (e.kind) {
    case 'no-key':
      return '还没有填 API Key。到「设置」里填好就能用了。';
    case 'auth':
      return 'API Key 不对或已经失效，请到「设置」里检查一下。';
    case 'cancelled':
      return '已停止。';
    case 'timeout':
      return 'AI 服务太久没有回应，稍后再试一次。';
    case 'insufficient-balance':
      return 'AI 服务的账户余额不足，充值后再试。';
    case 'rate-limited':
      return '请求太频繁，被 AI 服务限流了，等一会儿再试。';
    case 'network':
      return '连不上 AI 服务，请检查网络后再试。';
    case 'bad-response':
      return 'AI 服务返回的内容无法识别。可以展开「详情」看它返回了什么，或到「设置」里点「测试连接」检查服务地址。';
    case 'not-ai-endpoint':
      return '这个服务地址返回的是网页，不是 AI 接口。请到「设置」里检查服务地址（例如 https://api.deepseek.com）。';
    case 'empty-response':
      return 'AI 这次没有给出回答（思考型模型可能把长度用完了）。再试一次；常遇到的话，到「设置」里换成不带思考的模型。';
    case 'http':
      if (e.status === 404) return '找不到这个模型或接口，请到「设置」里检查服务地址和模型名。';
      if (e.status === 400) return 'AI 服务没有接受这次请求，可能是模型名不对，或已读内容超出了模型的长度上限。';
      if (e.status != null && e.status >= 500) return 'AI 服务暂时出了问题，稍后再试一次。';
      return '这次没有成功，再试一次看看。';
    default:
      return '这次没有成功，再试一次看看。';
  }
}

/** 这个错误是不是要用户去「设置」里才能解决（界面据此把按钮从「重试」换成「去设置」）。 */
export function aiErrorNeedsSettings(e: unknown): boolean {
  if (!(e instanceof AiError)) return false;
  if (e.kind === 'no-key' || e.kind === 'auth' || e.kind === 'bad-response' || e.kind === 'not-ai-endpoint') return true;
  return e.kind === 'http' && e.status === 404;
}
