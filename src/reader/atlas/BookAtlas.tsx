/**
 * 长卷：全书地图。
 *
 * 几百万字的长篇，目录是一条几千行的列表，进度只是一个百分比。这里把整本书
 * 画成一张图：每一卷多长、读到了哪、哪几章夹了书签；再按读者自己的速度告诉他
 * 这一章还要多久、整本书哪天读完。点任意一章可以预览，再决定要不要跳过去。
 *
 * 独立模块：数据只读（章节索引 + 书签 + 节奏样本），唯一的出口是 onJump。
 * 几何在 lib/atlas/skyline.ts，分段在 lib/atlas/sections.ts，节奏在 lib/atlas/pace.ts。
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from 'react-native';

import {
  EMPTY_PACE,
  bytesToChars,
  dailyAverageChars,
  effectiveCpm,
  formatChars,
  formatFinishDate,
  formatReadTime,
  minutesToRead,
  projectFinishDays,
  type PaceState,
} from '../../lib/atlas/pace';
import { loadPace } from '../../lib/atlas/paceStore';
import {
  buildSections,
  countChapters,
  sectionIndexOf,
  type AtlasChapter,
  type AtlasSection,
} from '../../lib/atlas/sections';
import {
  SKYLINE,
  cellAt,
  cellOrigin,
  columnsFor,
  heightTier,
  medianOf,
  skylineHeight,
} from '../../lib/atlas/skyline';
import type { Bookmark } from '../../lib/import/repository';
import { hexToRgba } from '../../lib/reader/search';
import type { SettingsGateway } from '../../lib/settings/store';
import { computeReaderStyles, type Theme } from '../../lib/settings/styles';
import { useSettings } from '../../settings/SettingsContext';
import { useTextGrid } from '../../settings/useTextGrid';
import { EdgeBackSwipe } from '../../components/EdgeBackSwipe';

/** 页面左右留白。天际线的可用宽度 = 屏宽 − 2 × 这个值。 */
const PAGE_H = 24;

/** 和滚动定位有关的几个距离，只在这里定义。 */
const LAYOUT = {
  /** 底部操作条大约占的高度：算「第一屏能看到哪」时要扣掉。 */
  footerReserve: 160,
  /** 一卷至少露出这么高（标题 + 条 + 一行柱子），才算在第一屏里看得见。 */
  sectionPeek: 96,
  /** 滚到某一卷时，卷标题上方留的距离。 */
  sectionLead: 88,
} as const;

interface BookAtlasProps {
  visible: boolean;
  onClose: () => void;
  /** 读者决定跳到某一章。 */
  onJump: (chapterIndex: number) => void;
  repo: { listBookmarks(bookId: string): Promise<Bookmark[]> };
  bookId: string;
  bookTitle: string;
  chapters: readonly AtlasChapter[];
  currentChapterIndex: number;
  /** 当前这一章读到了几成（0–1）；打开地图时取一次，用来算「本章还剩」。 */
  getChapterFraction?: () => number;
  paceGateway: SettingsGateway;
  /** 可注入的时钟（测试用）。 */
  now?: () => number;
}

/** 弹层外壳。内容只在打开时挂载：关着的时候不算、不画，每次打开都从「正在读」的位置开始。 */
export function BookAtlas(props: BookAtlasProps) {
  return (
    <Modal visible={props.visible} animationType="slide" onRequestClose={props.onClose}>
      {props.visible ? <AtlasBody {...props} /> : null}
    </Modal>
  );
}

function AtlasBody({
  onClose,
  onJump,
  repo,
  bookId,
  bookTitle,
  chapters,
  currentChapterIndex,
  getChapterFraction,
  paceGateway,
  now = Date.now,
}: BookAtlasProps) {
  const { settings } = useSettings();
  const textGrid = useTextGrid();
  const rs = useMemo(() => computeReaderStyles(settings, textGrid), [settings, textGrid]);
  const theme = rs.theme;
  const fontFamily = rs.heading.fontFamily;
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();

  const sections = useMemo(() => buildSections(chapters as AtlasChapter[]), [chapters]);

  const [selected, setSelected] = useState(currentChapterIndex);
  const [expanded, setExpanded] = useState<number | null>(() => sectionIndexOf(sections, currentChapterIndex));
  const [bookmarked, setBookmarked] = useState<ReadonlySet<number>>(new Set());
  const [pace, setPace] = useState<PaceState>(EMPTY_PACE);
  // 当前这一章读到了几成：打开的那一刻取一次。
  const [fraction] = useState(() => {
    const f = getChapterFraction?.() ?? 0;
    return Number.isFinite(f) ? Math.min(Math.max(f, 0), 1) : 0;
  });
  const [gridWidth, setGridWidth] = useState(Math.max(1, windowWidth - PAGE_H * 2));
  const median = useMemo(
    () => medianOf(chapters.filter((c) => c.level === 1).map((c) => c.byteEnd - c.byteStart)),
    [chapters],
  );
  const currentSection = sectionIndexOf(sections, currentChapterIndex);

  const scrollRef = useRef<ScrollView>(null);
  /** 卷列表容器在滚动内容里的 y，和每一卷在容器里的 y；两个加起来才是卷的真实位置。 */
  const listYRef = useRef<number | null>(null);
  const sectionYRef = useRef<Record<number, number>>({});
  const placedRef = useRef(false);

  // 打开时取一次书签和节奏。
  useEffect(() => {
    let cancelled = false;
    repo
      .listBookmarks(bookId)
      .then((list) => {
        if (!cancelled) setBookmarked(new Set(list.map((b) => b.chapterIndex)));
      })
      .catch(() => {
        // 书签取不到不影响地图本身，只是不画书签标记。
      });
    void loadPace(paceGateway).then((p) => {
      if (!cancelled) setPace(p);
    });
    return () => {
      cancelled = true;
    };
  }, [repo, bookId, paceGateway]);

  const total = chapters.length;
  const current = chapters[Math.min(Math.max(currentChapterIndex, 0), Math.max(total - 1, 0))];

  const figures = useMemo(() => {
    if (total === 0 || !current) return null;
    const bookStart = chapters[0].byteStart;
    const totalBytes = chapters[total - 1].byteEnd - bookStart;
    const curBytes = current.byteEnd - current.byteStart;
    const readBytes = current.byteStart - bookStart + curBytes * fraction;
    const { cpm, measured } = effectiveCpm(pace);
    const t = now();
    const daily = dailyAverageChars(pace, t);
    const remainingChars = bytesToChars(totalBytes - readBytes);
    const finishDays = projectFinishDays(remainingChars, daily);
    return {
      bookStart,
      totalBytes,
      // 卷标题也占一条记录；给人看的「多少章」只数正文章节。
      chapterCount: countChapters(chapters as AtlasChapter[], 0, total - 1),
      totalChars: bytesToChars(totalBytes),
      readBytes,
      readChars: bytesToChars(readBytes),
      remainingChars,
      percent: totalBytes > 0 ? (readBytes / totalBytes) * 100 : 0,
      cpm,
      measured,
      chapterLeft: formatReadTime(minutesToRead(bytesToChars(curBytes * (1 - fraction)), cpm)),
      bookLeft: formatReadTime(minutesToRead(remainingChars, cpm)),
      finish: finishDays === null ? null : formatFinishDate(t, finishDays),
    };
    // now 每次渲染取一次即可，不作为依赖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapters, total, current, fraction, pace]);

  const maxSectionBytes = useMemo(() => sections.reduce((m, s) => Math.max(m, s.bytes), 1), [sections]);

  const sectionTop = useCallback((i: number): number | null => {
    const listY = listYRef.current;
    const y = sectionYRef.current[i];
    return listY == null || y == null ? null : listY + y;
  }, []);

  // 刚打开时：「在读」那一卷如果不在第一屏里，就直接停在它上面（不带动画，像一打开就在那儿）。
  // 在第一屏里就不动，让读者先看到上面的全局进度。
  const placeOnOpen = useCallback(() => {
    if (placedRef.current) return;
    const top = sectionTop(currentSection);
    if (top == null) return;
    placedRef.current = true;
    const firstScreenBottom = windowHeight - LAYOUT.footerReserve;
    if (top + LAYOUT.sectionPeek > firstScreenBottom) {
      scrollRef.current?.scrollTo({ y: Math.max(0, top - LAYOUT.sectionLead), animated: false });
    }
  }, [sectionTop, currentSection, windowHeight]);

  const onListLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const { width, y } = e.nativeEvent.layout;
      const w = Math.round(width);
      if (w > 0) setGridWidth((prev) => (prev === w ? prev : w));
      listYRef.current = y;
      placeOnOpen();
    },
    [placeOnOpen],
  );

  const onSectionLayout = useCallback(
    (i: number, y: number) => {
      sectionYRef.current[i] = y;
      if (i === currentSection) placeOnOpen();
    },
    [currentSection, placeOnOpen],
  );

  const toggleSection = useCallback((i: number) => {
    setExpanded((prev) => (prev === i ? null : i));
  }, []);

  const focusSection = useCallback(
    (i: number) => {
      setExpanded(i);
      const top = sectionTop(i);
      if (top != null) scrollRef.current?.scrollTo({ y: Math.max(0, top - LAYOUT.sectionLead), animated: true });
    },
    [sectionTop],
  );

  if (!figures || !current) return null;

  const sel = chapters[Math.min(Math.max(selected, 0), total - 1)];
  const onCurrent = sel.index === current.index;
  const selChars = bytesToChars(sel.byteEnd - sel.byteStart);
  const selMeta = onCurrent
    ? `正在读 · 本章还剩约 ${figures.chapterLeft}`
    : [
        // 不写「第几条 / 共几条」：记录序号里夹着卷标题，会和章名里的「第 N 章」对不上。
        `全书 ${(((sel.byteStart - figures.bookStart) / Math.max(figures.totalBytes, 1)) * 100).toFixed(1)}% 处`,
        formatChars(selChars),
        `约 ${formatReadTime(minutesToRead(selChars, figures.cpm))}`,
        bookmarked.has(sel.index) ? '有书签' : null,
      ]
        .filter(Boolean)
        .join(' · ');

  const unread = hexToRgba(theme.subtle, 0.3);

  return (
    <EdgeBackSwipe onBack={onClose} backdropColor={theme.background}>
      <View testID="book-atlas" style={[styles.container, { backgroundColor: theme.background }]}>
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        {/* 书名。「关闭」跟着内容滚走；底部主按钮一直在，单手也够得着。 */}
        <View style={styles.topRow}>
          <Text style={[styles.kicker, { color: theme.accent }]}>全书地图</Text>
          <Pressable
            testID="atlas-close"
            accessibilityRole="button"
            accessibilityLabel="关闭全书地图"
            onPress={onClose}
            hitSlop={12}
            style={({ pressed }) => [styles.close, { borderColor: theme.border }, pressed && styles.pressed]}
          >
            <Text style={[styles.closeText, { color: theme.text }]}>关闭</Text>
          </Pressable>
        </View>
        <Text style={[styles.bookTitle, { color: theme.heading, fontFamily }]} numberOfLines={2}>
          {bookTitle}
        </Text>
        <Text style={[styles.bookMeta, { color: theme.subtle }]}>
          {formatCount(figures.chapterCount)} 章 · 约 {formatChars(figures.totalChars)}
        </Text>

        {/* 进度：一个大数字 + 全书鸟瞰条 */}
        <View style={styles.progressRow}>
          <Text testID="atlas-percent" style={[styles.percent, { color: theme.heading }]}>
            {figures.percent.toFixed(1)}
            <Text style={[styles.percentUnit, { color: theme.subtle }]}> %</Text>
          </Text>
          <Text style={[styles.progressNote, { color: theme.subtle }]}>
            已读 {formatChars(figures.readChars)}
            {'\n'}还剩 {formatChars(figures.remainingChars)}
          </Text>
        </View>
        <Minimap
          sections={sections}
          chapters={chapters}
          readBytes={figures.readBytes}
          theme={theme}
          unread={unread}
          onPressSection={focusSection}
        />

        {/* 节奏 */}
        <View style={[styles.paceRow, { borderColor: theme.border }]}>
          <PaceCell label="本章还剩" value={figures.chapterLeft} theme={theme} testID="atlas-chapter-left" />
          <View style={[styles.paceRule, { backgroundColor: theme.border }]} />
          <PaceCell label="全书还剩" value={figures.bookLeft} theme={theme} testID="atlas-book-left" />
        </View>
        <Text testID="atlas-finish" style={[styles.finish, { color: theme.text }]}>
          {figures.finish === null ? (
            '最近 7 天读完几章后，这里会给出预计读完的日子。'
          ) : (
            <>
              照最近 7 天的节奏，
              <Text style={[styles.finishDate, { color: theme.heading }]}>{figures.finish}</Text>
              读完。
            </>
          )}
        </Text>
        <Text testID="atlas-pace-note" style={[styles.paceNote, { color: theme.subtle }]}>
          {paceNote(figures.measured, figures.cpm)}
        </Text>

        {/* 卷 */}
        <View onLayout={onListLayout}>
          {sections.map((sec, i) => (
            <SectionRow
              key={sec.key}
              index={i}
              section={sec}
              chapters={chapters}
              median={median}
              maxBytes={maxSectionBytes}
              isCurrent={i === currentSection}
              expanded={expanded === i}
              gridWidth={gridWidth}
              currentIndex={current.index}
              fraction={fraction}
              // 选中的章不在这一段时传 -1，其它段就不用跟着重画。
              selected={sel.index >= sec.first && sel.index <= sec.last ? sel.index : -1}
              bookmarked={bookmarked}
              theme={theme}
              unread={unread}
              onToggle={toggleSection}
              onSelect={setSelected}
              onLayoutY={onSectionLayout}
            />
          ))}
        </View>
      </ScrollView>

      {/* 底部：正在看的这一章 + 动作 */}
      <View style={[styles.footer, { backgroundColor: theme.background, borderTopColor: theme.border }]}>
        <Text testID="atlas-preview-title" style={[styles.previewTitle, { color: theme.heading }]} numberOfLines={1}>
          {sel.title}
        </Text>
        <Text testID="atlas-preview-meta" style={[styles.previewMeta, { color: theme.subtle }]} numberOfLines={1}>
          {selMeta}
        </Text>
        <View style={styles.actions}>
          {onCurrent ? (
            <Pressable
              testID="atlas-continue"
              accessibilityRole="button"
              onPress={onClose}
              style={({ pressed }) => [styles.primary, { backgroundColor: theme.accent }, pressed && styles.pressed]}
            >
              <Text style={[styles.primaryText, { color: theme.background }]}>继续阅读</Text>
            </Pressable>
          ) : (
            <>
              <Pressable
                testID="atlas-reset"
                accessibilityRole="button"
                onPress={() => {
                  setSelected(current.index);
                  focusSection(currentSection);
                }}
                style={({ pressed }) => [styles.secondary, { borderColor: theme.border }, pressed && styles.pressed]}
              >
                <Text style={[styles.secondaryText, { color: theme.text }]}>回到在读</Text>
              </Pressable>
              <Pressable
                testID="atlas-jump"
                accessibilityRole="button"
                onPress={() => {
                  onJump(sel.index);
                  onClose();
                }}
                style={({ pressed }) => [styles.primary, { backgroundColor: theme.accent }, pressed && styles.pressed]}
              >
                <Text style={[styles.primaryText, { color: theme.background }]}>跳到这里</Text>
              </Pressable>
            </>
          )}
        </View>
      </View>
      </View>
    </EdgeBackSwipe>
  );
}

function formatCount(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 时长是按什么速度估的，一句话说清。 */
function paceNote(measured: boolean, cpm: number): string {
  return measured
    ? `时长按你的速度估算（每分钟约 ${formatCount(cpm)} 字）。`
    : `时长暂按每分钟 ${formatCount(cpm)} 字估算，多读几章后会换成你自己的速度。`;
}

function PaceCell({ label, value, theme, testID }: { label: string; value: string; theme: Theme; testID: string }) {
  return (
    <View style={styles.paceCell}>
      <Text style={[styles.paceLabel, { color: theme.subtle }]}>{label}</Text>
      <Text testID={testID} style={[styles.paceValue, { color: theme.heading }]} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

interface MinimapProps {
  sections: AtlasSection[];
  chapters: readonly AtlasChapter[];
  readBytes: number;
  theme: Theme;
  unread: string;
  onPressSection: (i: number) => void;
}

/** 全书鸟瞰：一条横条按卷分段，段宽按篇幅，读过的部分填色。点一段就滚到那一卷。 */
function Minimap({ sections, chapters, readBytes, theme, unread, onPressSection }: MinimapProps) {
  const bookStart = chapters[0]?.byteStart ?? 0;
  return (
    <View testID="atlas-minimap" style={styles.minimap}>
      {sections.map((sec, i) => {
        const start = chapters[sec.first].byteStart - bookStart;
        const done = Math.min(Math.max((readBytes - start) / Math.max(sec.bytes, 1), 0), 1);
        return (
          <Pressable
            key={sec.key}
            accessibilityRole="button"
            accessibilityLabel={sec.title}
            onPress={() => onPressSection(i)}
            hitSlop={{ top: 12, bottom: 12 }}
            style={[styles.minimapSeg, { flexGrow: sec.bytes, backgroundColor: unread }]}
          >
            <View style={[styles.minimapFill, { width: `${done * 100}%`, backgroundColor: theme.accent }]} />
          </Pressable>
        );
      })}
    </View>
  );
}

interface SectionRowProps {
  index: number;
  section: AtlasSection;
  chapters: readonly AtlasChapter[];
  median: number;
  maxBytes: number;
  isCurrent: boolean;
  expanded: boolean;
  gridWidth: number;
  currentIndex: number;
  fraction: number;
  selected: number;
  bookmarked: ReadonlySet<number>;
  theme: Theme;
  unread: string;
  onToggle: (i: number) => void;
  onSelect: (chapterIndex: number) => void;
  onLayoutY: (i: number, y: number) => void;
}

const SectionRow = memo(function SectionRow({
  index,
  section,
  chapters,
  median,
  maxBytes,
  isCurrent,
  expanded,
  gridWidth,
  currentIndex,
  fraction,
  selected,
  bookmarked,
  theme,
  unread,
  onToggle,
  onSelect,
  onLayoutY,
}: SectionRowProps) {
  const count = section.chapterCount;
  const finished = section.last < currentIndex;
  // 这一卷读了几成：按字节算，在读的那一章按章内进度折算。
  let done = 0;
  if (finished) done = 1;
  else if (isCurrent) {
    const cur = chapters[currentIndex];
    const read = cur.byteStart - chapters[section.first].byteStart + (cur.byteEnd - cur.byteStart) * fraction;
    done = Math.min(Math.max(read / Math.max(section.bytes, 1), 0), 1);
  }
  const widthPct = Math.max(8, (section.bytes / maxBytes) * 100);
  const titleColor = isCurrent ? theme.heading : finished ? theme.subtle : theme.text;

  return (
    <View onLayout={(e) => onLayoutY(index, e.nativeEvent.layout.y)}>
      <Pressable
        testID={`atlas-section-${index}`}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${section.title}，${count} 章`}
        onPress={() => onToggle(index)}
        style={({ pressed }) => [styles.section, pressed && styles.pressed]}
      >
        <View style={styles.sectionHead}>
          <Text style={[styles.sectionTitle, { color: titleColor }, isCurrent && styles.sectionTitleCurrent]} numberOfLines={1}>
            {section.title}
          </Text>
          {isCurrent ? (
            <View style={[styles.badge, { backgroundColor: hexToRgba(theme.accent, 0.16) }]}>
              <Text style={[styles.badgeText, { color: theme.accent }]}>在读</Text>
            </View>
          ) : null}
          <View style={styles.flex} />
          <Text style={[styles.sectionMeta, { color: theme.subtle }]}>
            {formatCount(count)} 章 · {formatChars(bytesToChars(section.bytes))}
          </Text>
        </View>
        <View style={[styles.track, { width: `${widthPct}%`, backgroundColor: unread }]}>
          <View style={[styles.trackFill, { width: `${done * 100}%`, backgroundColor: theme.accent }]} />
        </View>
      </Pressable>
      {expanded ? (
        <Skyline
          section={section}
          chapters={chapters}
          median={median}
          width={gridWidth}
          currentIndex={currentIndex}
          selected={selected}
          bookmarked={bookmarked}
          theme={theme}
          unread={unread}
          onSelect={onSelect}
          testID={`atlas-skyline-${index}`}
        />
      ) : null}
    </View>
  );
});

interface SkylineProps {
  section: AtlasSection;
  chapters: readonly AtlasChapter[];
  median: number;
  width: number;
  currentIndex: number;
  selected: number;
  bookmarked: ReadonlySet<number>;
  theme: Theme;
  unread: string;
  onSelect: (chapterIndex: number) => void;
  testID: string;
}

/** 一卷的章节天际线：一章一根柱子，高矮是篇幅；点一下或横着划过去预览。 */
function Skyline({
  section,
  chapters,
  median,
  width,
  currentIndex,
  selected,
  bookmarked,
  theme,
  unread,
  onSelect,
  testID,
}: SkylineProps) {
  const count = section.last - section.first + 1;
  const columns = columnsFor(width);
  const height = skylineHeight(count, columns);

  const pick = (e: GestureResponderEvent) => {
    const i = cellAt(e.nativeEvent.locationX, e.nativeEvent.locationY, count, columns);
    if (i !== null) onSelect(section.first + i);
  };

  // 柱子本身不随选中变化，单独缓存；选中环、在读标记画在上面一层。
  const bars = useMemo(() => {
    const out = [];
    for (let i = 0; i < count; i++) {
      const ch = chapters[section.first + i];
      const h = SKYLINE.heights[heightTier(ch.byteEnd - ch.byteStart, median)];
      const { x, y } = cellOrigin(i, columns);
      const isRead = ch.index < currentIndex;
      const isNow = ch.index === currentIndex;
      out.push(
        <View
          key={ch.index}
          style={[
            styles.bar,
            {
              left: x,
              top: y + SKYLINE.rowHeight - h,
              height: h,
              backgroundColor: isNow ? theme.heading : isRead ? theme.accent : unread,
              opacity: isRead ? 0.82 : 1,
            },
          ]}
        >
          {bookmarked.has(ch.index) ? (
            <View style={[styles.barCap, { backgroundColor: isNow ? theme.accent : theme.heading }]} />
          ) : null}
        </View>,
      );
    }
    return out;
  }, [count, chapters, section.first, median, columns, currentIndex, bookmarked, theme, unread]);

  const marker = (chapterIndex: number, kind: 'now' | 'selected') => {
    if (chapterIndex < section.first || chapterIndex > section.last) return null;
    const ch = chapters[chapterIndex];
    const h = SKYLINE.heights[heightTier(ch.byteEnd - ch.byteStart, median)];
    const { x, y } = cellOrigin(chapterIndex - section.first, columns);
    if (kind === 'now') {
      return (
        <View
          testID="atlas-now-dot"
          style={[styles.nowDot, { left: x + SKYLINE.cell / 2 - 1.5, top: y + SKYLINE.rowHeight + 3, backgroundColor: theme.accent }]}
        />
      );
    }
    return (
      <View
        testID="atlas-selected-ring"
        style={[
          styles.ring,
          { left: x - 3, top: y + SKYLINE.rowHeight - h - 3, width: SKYLINE.cell + 6, height: h + 6, borderColor: theme.heading },
        ]}
      />
    );
  };

  return (
    <View
      testID={testID}
      accessibilityLabel={`${section.title} 的章节，点按预览`}
      style={[styles.skyline, { height: height + 8 }]}
      onStartShouldSetResponder={() => true}
      onResponderGrant={pick}
      onResponderMove={pick}
      onResponderTerminationRequest={() => true}
    >
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        {bars}
        {marker(currentIndex, 'now')}
        {selected !== currentIndex ? marker(selected, 'selected') : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { paddingTop: 56, paddingHorizontal: PAGE_H, paddingBottom: 190 },
  flex: { flex: 1 },
  pressed: { opacity: 0.6 },

  kicker: { fontSize: 12, fontWeight: '600', letterSpacing: 4 },
  bookTitle: { fontSize: 28, lineHeight: 38, fontWeight: '600', marginTop: 6 },
  bookMeta: { fontSize: 13, marginTop: 6, fontVariant: ['tabular-nums'] },

  progressRow: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', marginTop: 34 },
  percent: { fontSize: 52, lineHeight: 56, fontWeight: '300', letterSpacing: -1, fontVariant: ['tabular-nums'] },
  percentUnit: { fontSize: 18, fontWeight: '400', letterSpacing: 0 },
  progressNote: { fontSize: 12.5, lineHeight: 19, textAlign: 'right', marginBottom: 7, fontVariant: ['tabular-nums'] },

  minimap: { flexDirection: 'row', gap: 2, height: 8, marginTop: 14 },
  minimapSeg: { flexBasis: 0, minWidth: 3, height: 8, borderRadius: 2, overflow: 'hidden' },
  minimapFill: { height: 8 },

  paceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 26,
    paddingVertical: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  paceCell: { flex: 1, alignItems: 'center', paddingHorizontal: 4, gap: 5 },
  paceRule: { width: StyleSheet.hairlineWidth, height: 30 },
  paceLabel: { fontSize: 11.5, letterSpacing: 1 },
  paceValue: { fontSize: 19, fontWeight: '600', fontVariant: ['tabular-nums'] },
  finish: { fontSize: 14, lineHeight: 21, marginTop: 14 },
  finishDate: { fontWeight: '700' },
  paceNote: { fontSize: 11.5, lineHeight: 17, marginTop: 4, marginBottom: 10 },

  section: { paddingTop: 18, paddingBottom: 6 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sectionTitle: { flexShrink: 1, fontSize: 15, fontWeight: '500' },
  sectionTitleCurrent: { fontWeight: '700' },
  sectionMeta: { fontSize: 12, fontVariant: ['tabular-nums'] },
  badge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 5 },
  badgeText: { fontSize: 10.5, fontWeight: '700', letterSpacing: 1 },
  track: { height: 5, borderRadius: 2.5, marginTop: 10, overflow: 'hidden' },
  trackFill: { height: 5 },

  skyline: { marginTop: 10, marginBottom: 6 },
  bar: { position: 'absolute', width: SKYLINE.cell, borderRadius: 1.5, overflow: 'hidden' },
  barCap: { height: 3 },
  nowDot: { position: 'absolute', width: 3, height: 3, borderRadius: 1.5 },
  ring: { position: 'absolute', borderWidth: 1.5, borderRadius: 4 },

  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 32 },
  close: {
    paddingHorizontal: 14,
    height: 32,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeText: { fontSize: 13, fontWeight: '500' },

  footer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: PAGE_H,
    paddingTop: 14,
    paddingBottom: 34,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  previewTitle: { fontSize: 16, fontWeight: '600' },
  previewMeta: { fontSize: 12.5, marginTop: 5, fontVariant: ['tabular-nums'] },
  actions: { flexDirection: 'row', gap: 10, marginTop: 14 },
  primary: { flex: 1, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center' },
  primaryText: { fontSize: 16, fontWeight: '600', letterSpacing: 1 },
  secondary: {
    width: 112,
    height: 46,
    borderRadius: 23,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryText: { fontSize: 15, fontWeight: '500' },
});
