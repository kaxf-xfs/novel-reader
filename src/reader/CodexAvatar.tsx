/** 图鉴里的圆形字标头像：名字首字 + 由名字哈希、从主题强调色衍生出的几档底色。 */
import { StyleSheet, Text, View } from 'react-native';

import type { Theme } from '../lib/settings/styles';

/** 强调色上叠不同透明度，得到同色系几档底色（深浅主题下都跟主题搭）。 */
const TINT_ALPHAS = ['1f', '26', '2e'] as const; // 约 12%～18%

export function nameInitial(name: string): string {
  return [...name.trim()][0] ?? '?';
}

export function nameHash(name: string): number {
  let h = 5381;
  for (const ch of name) h = ((h * 33) ^ (ch.codePointAt(0) ?? 0)) >>> 0;
  return h;
}

/** 确定性底色：同名同色；accent 不是 #rrggbb 时原样返回。 */
export function avatarTint(name: string, accent: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(accent)) return accent;
  return `${accent}${TINT_ALPHAS[nameHash(name) % TINT_ALPHAS.length]}`;
}

/** solid=true 用实心强调色（中心人物/选中态）；默认淡底 + 强调色字，避免一屏五颜六色。 */
export function Avatar({ name, theme, size = 40, solid = false }: { name: string; theme: Theme; size?: number; solid?: boolean }) {
  return (
    <View
      style={[
        styles.circle,
        { width: size, height: size, borderRadius: size / 2, backgroundColor: solid ? theme.accent : avatarTint(name, theme.accent) },
      ]}
    >
      <Text style={{ color: solid ? theme.background : theme.accent, fontSize: Math.round(size * 0.42), fontWeight: '700' }}>{nameInitial(name)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  circle: { alignItems: 'center', justifyContent: 'center' },
});
