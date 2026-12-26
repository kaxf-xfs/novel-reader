/**
 * 书封面：书架上统一用它渲染。有定稿插画（coverArt.ts）就画图，没有就画
 * 原来那套纯色占位封面（buildCover）。框固定 2:3，插画本身也是 2:3，
 * 「cover」只做等比贴边，不会变形也不会裁掉封面上的标题字。
 */
import { Image, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';

import { buildCover } from '../lib/library/cover';
import { getCoverArt } from '../lib/library/coverArt';

interface BookCoverProps {
  title: string;
  /** 宽度（pt）；高度按 2:3 自动算。 */
  width: number;
  radius?: number;
  /** 外框额外样式（例如 hero 卡的投影）。 */
  style?: StyleProp<ViewStyle>;
  placeholderTextStyle?: StyleProp<TextStyle>;
  /** 占位字的留白；有插画时贴边。 */
  placeholderPadding?: number;
}

export function BookCover({ title, width, radius = 6, style, placeholderTextStyle, placeholderPadding = 6 }: BookCoverProps) {
  const art = getCoverArt(title);
  const cover = buildCover(title);
  return (
    <View
      style={[
        styles.frame,
        { width, height: Math.round((width * 3) / 2), borderRadius: radius, backgroundColor: cover.background },
        !art && { padding: placeholderPadding },
        style,
      ]}
    >
      {art ? (
        <Image
          source={art}
          style={[styles.art, { borderRadius: radius }]}
          resizeMode="cover"
          testID="book-cover-art"
          accessibilityIgnoresInvertColors
        />
      ) : (
        <Text style={[placeholderTextStyle, { color: cover.textColor }]} numberOfLines={2}>
          {cover.label}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { alignItems: 'center', justifyContent: 'center' },
  art: { width: '100%', height: '100%' },
});
