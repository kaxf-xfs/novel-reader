/**
 * 增量 SSE 解析：把陆续到达的文本喂进来，吐出完整的事件。
 *
 * 后端两种写法都要认：
 *   event: progress\ndata: {...}\n\n      （主流程）
 *   data: {"type":"content",...}\n\n      （旧版直写，没有 event 行）
 * 数据一律是 JSON；解析不了的事件丢掉（不让一条坏数据中断整条流）。
 */

export interface SseEvent {
  /** event 行的名字；没有 event 行时为 'message'。 */
  event: string;
  data: unknown;
}

export class SseParser {
  private buf = '';

  /** 喂一段文本，返回这段文本补齐出来的所有事件。 */
  feed(chunk: string): SseEvent[] {
    this.buf += chunk;
    // 统一换行，事件之间以空行分隔
    if (this.buf.includes('\r')) this.buf = this.buf.replace(/\r\n?/g, '\n');
    const out: SseEvent[] = [];
    let idx: number;
    while ((idx = this.buf.indexOf('\n\n')) >= 0) {
      const block = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + 2);
      const ev = parseBlock(block);
      if (ev) out.push(ev);
    }
    return out;
  }

  /** 流结束时调：缓冲里剩下的半条事件没有结尾空行，直接丢弃。 */
  reset(): void {
    this.buf = '';
  }
}

function parseBlock(block: string): SseEvent | null {
  let event = 'message';
  const dataLines: string[] = [];
  for (const line of block.split('\n')) {
    if (!line || line.startsWith(':')) continue; // 空行 / 注释（心跳）
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
  }
  if (dataLines.length === 0) return null;
  try {
    return { event, data: JSON.parse(dataLines.join('\n')) };
  } catch {
    return null;
  }
}
