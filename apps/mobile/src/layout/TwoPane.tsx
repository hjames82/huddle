import React, { useCallback, useRef, useState } from 'react';
import { StyleSheet, View, type HostInstance, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { computeSplit } from '@huddle/shared';
import { useTheme } from '../theme';
import { Text } from '../ui/Text';
import { Icon, type IconName } from '../ui/Icon';
import { ChannelView } from '../screens/ChannelView';
import { ThreadView } from '../screens/ThreadView';
import { useAdaptive } from './adaptive';
import { DetailPaneScope, PaneHostProvider, useCollapseIntoStack, usePaneHostState, type PaneKey } from './panes';

/** Pads the left and right safe-area insets (landscape notch / camera side, side-presented bars). */
export function SideInsets({ style, children }: { style?: StyleProp<ViewStyle>; children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  return <View style={[{ flex: 1, paddingLeft: insets.left, paddingRight: insets.right }, style]}>{children}</View>;
}

/**
 * A tab's list with a detail pane beside it on regular-width windows (see panes.tsx). On compact
 * windows only the list shows and rows push screens as before. When partially folded with a
 * vertical fold, the divider sits on the fold and neither pane draws in it.
 */
export function TwoPane({
  paneKey,
  children,
  emptyIcon = 'message-circle',
  emptyTitle = 'Nothing open',
  emptyBody,
}: {
  paneKey: PaneKey;
  /** The list (leading pane). */
  children: React.ReactNode;
  emptyIcon?: IconName;
  emptyTitle?: string;
  emptyBody?: string;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { wide, fold, width } = useAdaptive();
  const host = usePaneHostState(paneKey, wide);
  useCollapseIntoStack(host);

  // Where this container sits in the window (the fold position is in window coordinates).
  const ref = useRef<HostInstance>(null);
  const [frame, setFrame] = useState<{ x: number; width: number } | null>(null);
  const onLayout = useCallback(() => {
    ref.current?.measureInWindow((x, _y, w) => {
      if (Number.isFinite(x) && w > 0) setFrame((f) => (f && f.x === x && f.width === w ? f : { x, width: w }));
    });
  }, []);

  if (!wide) {
    return (
      <PaneHostProvider host={host}>
        <SideInsets style={{ backgroundColor: t.bg }}>{children}</SideInsets>
      </PaneHostProvider>
    );
  }

  const cw = frame?.width ?? width;
  const cx = frame?.x ?? 0;
  const split = computeSplit(cw - insets.left - insets.right, cx + insets.left, fold, StyleSheet.hairlineWidth);
  const top = host.stack[host.stack.length - 1];
  const depth = host.stack.length - 1;

  return (
    <PaneHostProvider host={host}>
      <View ref={ref} onLayout={onLayout} style={[s.row, { backgroundColor: t.bg }]}>
        <View style={{ width: split.listWidth + insets.left, paddingLeft: insets.left }}>
          {children}
        </View>
        {split.atFold ? (
          // The fold: kept clear of content and controls, with a hairline on its centre.
          <View style={{ width: split.gutter, alignItems: 'center' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <View style={{ flex: 1, width: StyleSheet.hairlineWidth, backgroundColor: t.line }} />
          </View>
        ) : (
          <View style={{ width: split.gutter, backgroundColor: t.line }} />
        )}
        <View style={{ flex: 1, minWidth: 0, paddingRight: insets.right }}>
          {top ? (
            <DetailPaneScope depth={depth}>
              {top.kind === 'channel' ? (
                <ChannelView key={`c:${top.id}:${top.focus ?? ''}`} id={top.id} focus={top.focus} />
              ) : (
                <ThreadView key={`t:${top.id}:${top.focus ?? ''}`} id={top.id} focus={top.focus} />
              )}
            </DetailPaneScope>
          ) : (
            <View style={[s.empty, { paddingTop: insets.top }]}>
              <View style={[s.emptyIcon, { backgroundColor: t.accentSoft }]}>
                <Icon name={emptyIcon} size={28} color={t.accentText} />
              </View>
              <Text style={{ fontSize: 18, fontWeight: '800', textAlign: 'center' }} accessibilityRole="header">
                {emptyTitle}
              </Text>
              {emptyBody ? <Text style={{ color: t.muted, fontSize: 15, lineHeight: 21, textAlign: 'center', maxWidth: 360 }}>{emptyBody}</Text> : null}
            </View>
          )}
        </View>
      </View>
    </PaneHostProvider>
  );
}

const s = StyleSheet.create({
  row: { flex: 1, flexDirection: 'row' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24 },
  emptyIcon: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
});
