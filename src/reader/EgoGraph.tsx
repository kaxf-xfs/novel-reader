/** 人物卡内嵌的「以我为中心」小图：≤8 个邻居，固定几何，无拖拽缩放。
 * 一个邻居一个节点、一条边；边中点标关系；颜色全部来自主题。 */
import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Rect, Text as SvgText } from 'react-native-svg';

import type { Character, Relation } from '../lib/ai/codex';
import { egoNetwork } from '../lib/ai/codexRelations';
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
const FOCAL_RADIUS = 21;
const HIT_RADIUS = 24;
const LABEL_FONT = 10;
const EDGE_LABEL_MAX = 6;
const NAME_MAX = 5;

export function clip(s: string, max: number): string {
  const chars = [...s];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : s;
}

export function EgoGraph({ focalName, characters, relations, width, height, theme, onSelectCharacter }: EgoGraphProps) {
  const { nodes, edges, hiddenCount } = useMemo(
    () => egoNetwork(focalName, characters, relations, { width, height }),
    [focalName, characters, relations, width, height],
  );

  return (
    <View>
      <Svg testID="ego-graph" width={width} height={height}>
        {edges.map((e) => (
          <Line
            key={`edge-${e.to}`}
            testID={`ego-edge-${e.to}`}
            x1={e.x1}
            y1={e.y1}
            x2={e.x2}
            y2={e.y2}
            stroke={theme.subtle}
            strokeOpacity={0.55}
            strokeWidth={1}
          />
        ))}
        {edges.map((e) => {
          const label = clip(e.kinds.join('/'), EDGE_LABEL_MAX);
          const w = [...label].length * LABEL_FONT + 8;
          return (
            <React.Fragment key={`label-${e.to}`}>
              <Rect x={e.mx - w / 2} y={e.my - 8} width={w} height={16} rx={4} fill={theme.background} />
              <SvgText x={e.mx} y={e.my + 3.5} fontSize={LABEL_FONT} textAnchor="middle" fill={theme.subtle}>
                {label}
              </SvgText>
            </React.Fragment>
          );
        })}
        {nodes.map((n) => {
          const r = n.focal ? FOCAL_RADIUS : NODE_RADIUS;
          return (
            <React.Fragment key={n.name}>
              <Circle
                testID={n.focal ? `ego-node-${n.name}` : undefined}
                cx={n.x}
                cy={n.y}
                r={r}
                fill={n.focal ? theme.accent : avatarTint(n.name, theme.accent)}
                stroke={theme.background}
                strokeWidth={2}
              />
              <SvgText
                x={n.x}
                y={n.y + (n.focal ? 6 : 5)}
                fontSize={n.focal ? 16 : 13}
                fontWeight="700"
                textAnchor="middle"
                fill={n.focal ? theme.background : theme.accent}
              >
                {nameInitial(n.name)}
              </SvgText>
              <SvgText x={n.x} y={n.y + r + 13} fontSize={11} fontWeight={n.focal ? '700' : '400'} textAnchor="middle" fill={theme.text}>
                {clip(n.name, NAME_MAX)}
              </SvgText>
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
  note: { fontSize: 13, lineHeight: 19, textAlign: 'center', marginTop: 8 },
});
