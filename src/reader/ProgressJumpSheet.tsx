/**
 * 增量1: 进度拖动跳转浮层。原生 slider 不在 ipa，故用 RN 内置 PanResponder
 * 自绘轨道。拖动实时预览目标章标题，松手跳转。
 * 整张面板往下拖就关（useSheetDrag）；在滑轨上起手的拖动永远归滑轨，不会被下拖抢走。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Modal,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';

import type { TocEntry } from '../lib/reader/toc';
import { chapterIndexToFraction, fractionToChapterIndex } from '../lib/reader/seek';
import { resolveTheme } from '../lib/settings/styles';
import { useSettings } from '../settings/SettingsContext';
import { EdgeBackSwipe } from '../components/EdgeBackSwipe';
import { useSheetDrag } from '../components/useSheetDrag';

interface ProgressJumpSheetProps {
  visible: boolean;
  chapters: TocEntry[];
  currentIndex: number;
  onJump: (index: number) => void;
  onClose: () => void;
  /** 传了就在滑轨下面多一个「全书地图」入口（见 reader/atlas/BookAtlas）。 */
  onOpenAtlas?: () => void;
}

export function ProgressJumpSheet({
  visible,
  chapters,
  currentIndex,
  onJump,
  onClose,
  onOpenAtlas,
}: ProgressJumpSheetProps) {
  const { settings } = useSettings();
  const theme = resolveTheme(settings.themeId);
  const total = chapters.length;
  const drag = useSheetDrag({ visible, onDismiss: onClose });

  const [previewIndex, setPreviewIndex] = useState(currentIndex);
  const trackWidthRef = useRef(1);
  const trackLeftRef = useRef(0);

  // 每次打开时（或打开期间当前章变化时）把预览重置到当前章。
  useEffect(() => {
    if (visible) setPreviewIndex(currentIndex);
  }, [visible, currentIndex]);

  const previewRef = useRef(previewIndex);
  previewRef.current = previewIndex;

  const onJumpRef = useRef(onJump);
  onJumpRef.current = onJump;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const setFromX = (pageX: number) => {
    const f = (pageX - trackLeftRef.current) / trackWidthRef.current;
    setPreviewIndex(fractionToChapterIndex(f, total));
  };

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        // 拖滑轨时手指往下偏了，也不交给面板的「下拖关闭」。
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => setFromX(e.nativeEvent.pageX),
        onPanResponderMove: (e) => setFromX(e.nativeEvent.pageX),
        onPanResponderRelease: () => {
          // previewRef/onJumpRef/onCloseRef 持有最新值，规避闭包捕获旧值。
          onJumpRef.current(previewRef.current);
          onCloseRef.current();
        },
      }),
    [total],
  );

  const onTrackLayout = (e: LayoutChangeEvent) => {
    trackWidthRef.current = Math.max(1, e.nativeEvent.layout.width);
    e.currentTarget.measure?.((_x, _y, _w, _h, px) => {
      trackLeftRef.current = px;
    });
  };

  const fraction = chapterIndexToFraction(previewIndex, total);
  const title = chapters[previewIndex]?.title ?? '';

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      {/* 左右边缘往中间横划也关。滑轨上起手的拖动仍然归滑轨（它不把手势让出去）。 */}
      <EdgeBackSwipe onBack={onClose} enabled={visible} shadow={false} testID="progress-jump-edge-back">
      <Animated.View style={[styles.backdrop, drag.backdropStyle]}>
        <Pressable testID="progress-jump-backdrop" accessibilityLabel="关闭" style={StyleSheet.absoluteFill} onPress={onClose} />
      </Animated.View>
      <Animated.View
        testID="progress-jump-sheet"
        onLayout={drag.onSheetLayout}
        style={[styles.sheet, { backgroundColor: theme.background, borderTopColor: theme.border }, drag.sheetStyle]}
        {...drag.handlers}
      >
        {/* 把手：告诉人这张面板能往下拖掉（整张都能拖，不只这里）。 */}
        <View style={[styles.grabber, { backgroundColor: theme.subtle }]} />
        <Text style={[styles.preview, { color: theme.heading }]} numberOfLines={1}>
          {title}
        </Text>
        <Text style={[styles.pct, { color: theme.subtle }]}>
          {total > 0 ? Math.round(fraction * 100) : 0}%
        </Text>
        <View
          style={styles.trackHit}
          onLayout={onTrackLayout}
          {...pan.panHandlers}
        >
          <View style={[styles.track, { backgroundColor: theme.border }]}>
            <View
              style={[styles.fill, { backgroundColor: theme.accent, width: `${fraction * 100}%` }]}
            />
            <View
              style={[styles.thumb, { backgroundColor: theme.accent, left: `${fraction * 100}%` }]}
            />
          </View>
        </View>
        {onOpenAtlas ? (
          <Pressable
            testID="atlas-open"
            accessibilityRole="button"
            onPress={onOpenAtlas}
            style={({ pressed }) => [
              styles.atlasEntry,
              { borderColor: theme.border },
              pressed && styles.atlasEntryPressed,
            ]}
          >
            <Text style={[styles.atlasEntryText, { color: theme.text }]}>全书地图</Text>
            <Text style={[styles.atlasEntryHint, { color: theme.subtle }]}>各卷篇幅 · 剩余时间</Text>
            <Text style={[styles.atlasEntryArrow, { color: theme.subtle }]}>›</Text>
          </Pressable>
        ) : null}
      </Animated.View>
      </EdgeBackSwipe>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    paddingHorizontal: 26,
    paddingTop: 8,
    paddingBottom: 44,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  grabber: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, opacity: 0.4, marginBottom: 12 },
  preview: { fontSize: 16, fontWeight: '600', textAlign: 'center' },
  pct: { fontSize: 13, textAlign: 'center', marginTop: 6, fontVariant: ['tabular-nums'] },
  trackHit: { paddingVertical: 18, marginTop: 10 },
  track: { height: 4, borderRadius: 2, justifyContent: 'center' },
  fill: { height: 4, borderRadius: 2 },
  thumb: {
    position: 'absolute',
    width: 18,
    height: 18,
    borderRadius: 9,
    marginLeft: -9,
    top: -7,
  },
  atlasEntry: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 48,
    marginTop: 6,
    paddingHorizontal: 16,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  atlasEntryPressed: { opacity: 0.6 },
  atlasEntryText: { fontSize: 15, fontWeight: '600' },
  atlasEntryHint: { flex: 1, fontSize: 12.5, marginLeft: 10 },
  atlasEntryArrow: { fontSize: 20, lineHeight: 22 },
});
