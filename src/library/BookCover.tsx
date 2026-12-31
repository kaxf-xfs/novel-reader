/**
 * 书封面：书架上统一用它渲染。三档，按顺序找：
 *  1. 定稿插画（coverArt.ts，按书名对，图上自带书名）；
 *  2. 手机本地下载的封面（电脑自动画的，见 lib/library/localCovers.ts；要传 bookId 才找）
 *     ——图上没有字，书名由这里叠在下方约 1/3：金色衬线字 + 深色半透明压底；
 *  3. 原来那套纯色占位封面（buildCover）。
 * 框固定 2:3，图本身也是 2:3，「cover」只做等比贴边，不会变形。
 */
import { useState, useSyncExternalStore } from 'react';
import { Image, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';

import { buildCover } from '../lib/library/cover';
import { getCoverArt } from '../lib/library/coverArt';
import { localCoverUri, subscribeLocalCovers } from '../lib/library/localCovers';

interface BookCoverProps {
  title: string;
  /** 书的 id：传了才会去找本地下载的封面（创作区那几本没有 id，不传）。 */
  bookId?: string;
  /** 宽度（pt）；高度按 2:3 自动算。 */
  width: number;
  radius?: number;
  /** 外框额外样式（例如 hero 卡的投影）。 */
  style?: StyleProp<ViewStyle>;
  placeholderTextStyle?: StyleProp<TextStyle>;
  /** 占位字的留白；有插画时贴边。 */
  placeholderPadding?: number;
}

/** 叠在图上的书名：去掉书名号、引号和空白。 */
function overlayTitle(title: string): string {
  return title.replace(/[《》「」【】〈〉“”‘’"'\s]/g, '') || title.trim();
}

export function BookCover({ title, bookId, width, radius = 6, style, placeholderTextStyle, placeholderPadding = 6 }: BookCoverProps) {
  const art = getCoverArt(title);
  const cover = buildCover(title);
  const localUri = useSyncExternalStore(subscribeLocalCovers, () => (art ? null : localCoverUri(bookId)));
  // 本地那张万一显示不出来（文件没了 / 坏了）：这一张就不画了，退回色块
  const [brokenUri, setBrokenUri] = useState<string | null>(null);
  const local = localUri !== null && localUri !== brokenUri ? localUri : null;
  const height = Math.round((width * 3) / 2);
  const titleSize = Math.max(8, Math.min(16, Math.round(width * 0.2)));

  return (
    <View
      style={[
        styles.frame,
        { width, height, borderRadius: radius, backgroundColor: cover.background },
        !art && !local && { padding: placeholderPadding },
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
      ) : local ? (
        <>
          <Image
            source={{ uri: local }}
            style={[styles.art, { borderRadius: radius }]}
            resizeMode="cover"
            testID="book-cover-local"
            onError={() => setBrokenUri(local)}
            accessibilityIgnoresInvertColors
          />
          <View
            style={[styles.titleBand, { borderBottomLeftRadius: radius, borderBottomRightRadius: radius }]}
            pointerEvents="none"
          >
            <View style={styles.titleFade} />
            <View style={[styles.titleSolid, { paddingHorizontal: Math.max(2, Math.round(width * 0.06)) }]}>
              <Text
                testID="book-cover-title"
                style={[styles.titleText, { fontSize: titleSize, lineHeight: Math.round(titleSize * 1.25) }]}
                numberOfLines={2}
                adjustsFontSizeToFit
                minimumFontScale={0.7}
              >
                {overlayTitle(title)}
              </Text>
            </View>
          </View>
        </>
      ) : (
        <Text style={[placeholderTextStyle, { color: cover.textColor }]} numberOfLines={2}>
          {cover.label}
        </Text>
      )}
    </View>
  );
}

const TITLE_GOLD = '#ecd29a';

const styles = StyleSheet.create({
  frame: { alignItems: 'center', justifyContent: 'center' },
  art: { width: '100%', height: '100%' },
  // 下方约 1/3 的压底：上面一小条浅一点（没装渐变库，用两档透明度过渡），下面是放书名的深色条
  titleBand: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '38%', overflow: 'hidden' },
  titleFade: { height: '16%', backgroundColor: 'rgba(14, 11, 8, 0.32)' },
  titleSolid: { flex: 1, backgroundColor: 'rgba(14, 11, 8, 0.64)', alignItems: 'center', justifyContent: 'center' },
  titleText: {
    color: TITLE_GOLD,
    fontFamily: 'Songti SC',
    fontWeight: '700',
    textAlign: 'center',
    textShadowColor: 'rgba(0, 0, 0, 0.6)',
    textShadowRadius: 2,
    textShadowOffset: { width: 0, height: 1 },
  },
});
