/** 「本章出场」：返回在 text 里出现过的人物 canonical 名。
 * 匹配 name 或任一 alias；长度 <2 的名字/别名忽略（单字误伤）。结果去重，保持 characters 顺序。 */
import type { Character } from './codex';

export function charactersInText(characters: Character[], text: string): string[] {
  if (!text) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of characters) {
    if (seen.has(c.name)) continue;
    const hit =
      (c.name.length >= 2 && text.includes(c.name)) ||
      c.aliases.some((a) => a.text.length >= 2 && text.includes(a.text));
    if (hit) {
      seen.add(c.name);
      out.push(c.name);
    }
  }
  return out;
}
