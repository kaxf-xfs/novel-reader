/**
 * 增量1: 书签列表（复用目录 modal 风格）+ 收藏当前位置 + 回跳 + 删除。
 * 单手：底部一行「关闭 ｜ 收藏当前位置」（主操作在右下，右手拇指够得着；右上角那个保留）；
 * 标题行往下拖、列表到顶继续下拉都能关；左右边缘横划返回。
 */
import { Animated, FlatList, Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { EdgeBackSwipe } from '../components/EdgeBackSwipe';
import { useSheetDrag } from '../components/useSheetDrag';
import type { Bookmark } from '../lib/import/repository';
import { formatRelativeTime } from '../lib/library/time';
import { resolveTheme } from '../lib/settings/styles';
import { useSettings } from '../settings/SettingsContext';

interface BookmarksSheetProps {
  visible: boolean;
  bookmarks: Bookmark[];
  chapterTitles: Record<number, string>;
  onAddCurrent: () => void;
  onJump: (chapterIndex: number, blockIndex: number) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

export function BookmarksSheet({
  visible,
  bookmarks,
  chapterTitles,
  onAddCurrent,
  onJump,
  onDelete,
  onClose,
}: BookmarksSheetProps) {
  const { settings } = useSettings();
  const theme = resolveTheme(settings.themeId);
  const drag = useSheetDrag({ visible, onDismiss: onClose });

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <EdgeBackSwipe onBack={onClose} enabled={visible}>
      <Animated.View
        testID="bookmarks-sheet"
        onLayout={drag.onSheetLayout}
        style={[styles.container, { backgroundColor: theme.background }, drag.sheetStyle]}
      >
        <View testID="bookmarks-drag-handle" style={[styles.header, { borderBottomColor: theme.border }]} {...drag.handlers}>
          <Text style={[styles.title, { color: theme.heading }]}>书签</Text>
          <Pressable testID="bookmark-add" onPress={onAddCurrent} hitSlop={10}>
            <Text style={[styles.add, { color: theme.accent }]}>＋ 收藏当前位置</Text>
          </Pressable>
        </View>

        <FlatList
          {...drag.scrollProps()}
          data={bookmarks}
          keyExtractor={(b) => b.id}
          renderItem={({ item }) => (
            <Pressable
              style={({ pressed }) => [styles.row, pressed && styles.pressed]}
              onPress={() => {
                onJump(item.chapterIndex, item.blockIndex);
                onClose();
              }}
              onLongPress={() => onDelete(item.id)}
            >
              <Text numberOfLines={1} style={[styles.rowChapter, { color: theme.subtle }]}>
                {chapterTitles[item.chapterIndex] ?? ''} · {formatRelativeTime(item.createdAt)}
              </Text>
              <Text numberOfLines={2} style={[styles.rowSnippet, { color: theme.text }]}>
                {item.snippet}
              </Text>
            </Pressable>
          )}
          ListEmptyComponent={
            <Text style={[styles.empty, { color: theme.subtle }]}>
              还没有书签，点「收藏当前位置」添加
            </Text>
          }
        />

        <View style={[styles.bottomBar, { borderTopColor: theme.border }]}>
          <Pressable
            testID="bookmarks-close"
            accessibilityRole="button"
            style={({ pressed }) => [styles.bottomBtn, pressed && styles.pressed]}
            onPress={onClose}
          >
            <Text style={[styles.closeBarText, { color: theme.text }]}>关闭</Text>
          </Pressable>
          <View style={[styles.bottomDivider, { backgroundColor: theme.border }]} />
          <Pressable
            testID="bookmark-add-bottom"
            accessibilityRole="button"
            style={({ pressed }) => [styles.bottomBtn, pressed && styles.pressed]}
            onPress={onAddCurrent}
          >
            <Text style={[styles.closeBarText, { color: theme.accent }]}>＋ 收藏当前位置</Text>
          </Pressable>
        </View>
      </Animated.View>
      </EdgeBackSwipe>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, paddingTop: 56 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { fontSize: 20, fontWeight: '600' },
  add: { fontSize: 14, fontWeight: '600' },
  row: { paddingHorizontal: 22, paddingVertical: 14 },
  rowChapter: { fontSize: 12, marginBottom: 4 },
  rowSnippet: { fontSize: 15, lineHeight: 22 },
  pressed: { opacity: 0.6 },
  empty: { textAlign: 'center', marginTop: 48, fontSize: 14, paddingHorizontal: 30, lineHeight: 22 },
  // 底部一行两个等宽按钮：左「关闭」，右「收藏当前位置」（主操作放右边，右手拇指最顺）。
  bottomBar: { flexDirection: 'row', alignItems: 'stretch', paddingBottom: 18, borderTopWidth: StyleSheet.hairlineWidth },
  bottomBtn: { flex: 1, minHeight: 56, alignItems: 'center', justifyContent: 'center' },
  bottomDivider: { width: StyleSheet.hairlineWidth, marginVertical: 14 },
  closeBarText: { fontSize: 16, fontWeight: '600' },
});
