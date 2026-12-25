/** 人物卡内嵌的「以我为中心」小图：≤8 个邻居，固定几何，无拖拽缩放。
 * 一个邻居一个节点、一条边；边中点标关系；颜色全部来自主题。
 *
 * 排版规则（都是为了「字不压线、线不穿圆」）：
 *  - 连线两端都停在圆周外一点，不穿进圆里；
 *  - 邻居的名字放在圆的上方或下方、背向连线的一侧，所以永远不会落在连线上；
 *  - 中心人物不再写名字（人物卡头部已经有），圆里的首字足够。 */
import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Rect, Text as SvgText } from 'react-native-svg';

import type { Character, Relation } from '../lib/ai/codex';
import { egoNetwork, type EgoNode } from '../lib/ai/codexRelations';
import type { Theme } from '../lib/settings/styles';
import { avatarTint, nameInitial } from './CodexAvatar';

export interface EgoGraphProps {
  focalName: string;
  characters: Character[];
  relations: Relation[];
  width: number;
  height: number;
  theme: Theme;
  onSelectCharacter: (name: string) => void;
}

const NODE_RADIUS = 15;
const FOCAL_RADIUS = 22;
const HIT_RADIUS = 24;
/** 连线离圆周的空隙。 */
const EDGE_GAP = 5;
const LABEL_FONT = 11;
const NAME_FONT = 12;
const EDGE_LABEL_MAX = 5;
const NAME_MAX = 5;

export function clip(s: string, max: number): string {
  const chars = [...s];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : s;
}

/**
 * 邻居名字的位置：上半圈的节点名字在圆的上方，其余（含正左、正右）在圆的下方，一律居中。
 * 连线总是从「朝向中心」的一侧进圆——上半圈从下面进、下半圈从上面进、左右从侧面进——
 * 所以名字永远不在线上；而且两侧不用为名字留宽边距，半径可以放开。
 */
function nameAnchor(n: EgoNode): { x: number; y: number } {
  const above = Math.sin(n.angle ?? Math.PI / 2) < -0.01;
  return above ? { x: n.x, y: n.y - NODE_RADIUS - 7 } : { x: n.x, y: n.y + NODE_RADIUS + NAME_FONT + 4 };
}

export function EgoGraph({ focalName, characters, relations, width, height, theme, onSelectCharacter }: EgoGraphProps) {
  const { nodes, edges, hiddenCount } = useMemo(
    () => egoNetwork(focalName, characters, relations, { width, height }),
    [focalName, characters, relations, width, height],
  );

  // 把每条边缩到「两端都在圆周外」，标签放在缩短后线段的中点。
  const segments = useMemo(
    () =>
      edges.map((e) => {
        const dx = e.x2 - e.x1;
        const dy = e.y2 - e.y1;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        const a = FOCAL_RADIUS + EDGE_GAP;
        const b = len - NODE_RADIUS - EDGE_GAP;
        const sx = e.x1 + ux * a;
        const sy = e.y1 + uy * a;
        const ex = e.x1 + ux * Math.max(a, b);
        const ey = e.y1 + uy * Math.max(a, b);
        return { to: e.to, kinds: e.kinds, sx, sy, ex, ey, mx: (sx + ex) / 2, my: (sy + ey) / 2 };
      }),
    [edges],
  );

  return (
    <View>
      <Svg testID="ego-graph" width={width} height={height}>
        {segments.map((s) => (
          <Line
            key={`edge-${s.to}`}
            testID={`ego-edge-${s.to}`}
            x1={s.sx}
            y1={s.sy}
            x2={s.ex}
            y2={s.ey}
            stroke={theme.subtle}
            strokeOpacity={0.45}
            strokeWidth={1}
            strokeLinecap="round"
          />
        ))}
        {segments.map((s) => {
          const label = clip(s.kinds.join('/'), EDGE_LABEL_MAX);
          const w = [...label].length * LABEL_FONT + 8;
          return (
            <React.Fragment key={`label-${s.to}`}>
              <Rect x={s.mx - w / 2} y={s.my - 9} width={w} height={18} rx={5} fill={theme.background} />
              <SvgText x={s.mx} y={s.my + LABEL_FONT * 0.36} fontSize={LABEL_FONT} textAnchor="middle" fill={theme.subtle}>
                {label}
              </SvgText>
            </React.Fragment>
          );
        })}
        {nodes.map((n) => {
          const r = n.focal ? FOCAL_RADIUS : NODE_RADIUS;
          const initialSize = n.focal ? 17 : 13;
          const name = n.focal ? null : nameAnchor(n);
          return (
            <React.Fragment key={n.name}>
              <Circle
                testID={n.focal ? `ego-node-${n.name}` : undefined}
                cx={n.x}
                cy={n.y}
                r={r}
                fill={n.focal ? theme.accent : avatarTint(n.name, theme.accent)}
              />
              <SvgText
                x={n.x}
                y={n.y + initialSize * 0.36}
                fontSize={initialSize}
                fontWeight="700"
                textAnchor="middle"
                fill={n.focal ? theme.background : theme.accent}
              >
                {nameInitial(n.name)}
              </SvgText>
              {name && (
                <SvgText x={name.x} y={name.y} fontSize={NAME_FONT} textAnchor="middle" fill={theme.text}>
                  {clip(n.name, NAME_MAX)}
                </SvgText>
              )}
            </React.Fragment>
          );
        })}
        {nodes
          .filter((n) => !n.focal)
          .map((n) => (
            <Circle
              key={`hit-${n.name}`}
              testID={`ego-node-${n.name}`}
              cx={n.x}
              cy={n.y}
              r={HIT_RADIUS}
              fill="transparent"
              onPress={() => onSelectCharacter(n.name)}
            />
          ))}
      </Svg>
      {hiddenCount > 0 && (
        <Text testID="ego-hidden-note" style={[styles.note, { color: theme.subtle }]}>
          另有 {hiddenCount} 人，见下方列表
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  note: { fontSize: 13, lineHeight: 19, textAlign: 'center', marginTop: 4 },
});
