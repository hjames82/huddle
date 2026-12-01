import React, { createContext, useContext, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useTheme } from '../theme';
import { Text } from '../ui/Text';
import { Icon, type IconName } from '../ui/Icon';
import { motion } from '../ui/motion'; // polish: Reduce Motion

const native = Platform.OS !== 'web';
const THRESHOLD = 88;

/** `wasSwiped()` is true right after a swipe, so the row's own onPress can ignore the release. */
const Guard = createContext<() => boolean>(() => false);
export const useSwipeGuard = () => useContext(Guard);

/**
 * A row you can swipe: right for the primary action (e.g. Done), left for the secondary one
 * (e.g. Snooze). Built on PanResponder + Animated so it needs no gesture-handler root.
 * Screen-reader users get the same actions through `accessibilityActions`.
 */
export function SwipeRow({
  children,
  onSwipeRight,
  onSwipeLeft,
  right = { label: 'Done', icon: 'check' },
  left = { label: 'Snooze', icon: 'clock' },
  radius = 0,
  inset = 0,
}: {
  children: React.ReactNode;
  onSwipeRight?: () => void;
  onSwipeLeft?: () => void;
  right?: { label: string; icon: IconName };
  left?: { label: string; icon: IconName };
  /** v2 rounded rows: corner radius and horizontal inset of the swipe surface. */
  radius?: number;
  inset?: number;
}) {
  const t = useTheme();
  // The row's own width (it may sit in a list pane narrower than the window); the window until measured.
  const win = useWindowDimensions();
  const [rowWidth, setRowWidth] = useState<number | null>(null);
  const width = rowWidth ?? win.width;
  const x = useRef(new Animated.Value(0)).current;
  const swipedAt = useRef(0);
  const wasSwiped = useMemo(() => () => Date.now() - swipedAt.current < 400, []);
  const cbs = useRef({ onSwipeRight, onSwipeLeft });
  cbs.current = { onSwipeRight, onSwipeLeft };

  const pan = useMemo(() => {
    const back = () => Animated.spring(x, { toValue: 0, useNativeDriver: native, bounciness: 4 }).start();
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.6,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        swipedAt.current = Date.now();
      },
      onPanResponderMove: (_, g) => {
        swipedAt.current = Date.now();
        if ((g.dx > 0 && !cbs.current.onSwipeRight) || (g.dx < 0 && !cbs.current.onSwipeLeft)) return;
        x.setValue(g.dx);
      },
      onPanResponderRelease: (_, g) => {
        swipedAt.current = Date.now();
        if (g.dx > THRESHOLD && cbs.current.onSwipeRight) {
          Animated.timing(x, { toValue: width, duration: motion(160), useNativeDriver: native }).start(() => {
            cbs.current.onSwipeRight?.();
            x.setValue(0);
          });
        } else if (g.dx < -THRESHOLD && cbs.current.onSwipeLeft) {
          back();
          cbs.current.onSwipeLeft?.();
        } else back();
      },
      onPanResponderTerminate: back,
    });
  }, [x, width]);

  const doneOpacity = x.interpolate({ inputRange: [0, THRESHOLD], outputRange: [0, 1], extrapolate: 'clamp' });
  const snoozeOpacity = x.interpolate({ inputRange: [-THRESHOLD, 0], outputRange: [1, 0], extrapolate: 'clamp' });
  const actions = [
    ...(onSwipeRight ? [{ name: 'done', label: right.label }] : []),
    ...(onSwipeLeft ? [{ name: 'snooze', label: left.label }] : []),
  ];

  return (
    <View
      style={{ overflow: 'hidden', borderRadius: radius, marginHorizontal: inset }}
      onLayout={(e) => setRowWidth(e.nativeEvent.layout.width)}
      accessibilityActions={actions}
      onAccessibilityAction={(e) => (e.nativeEvent.actionName === 'done' ? onSwipeRight?.() : e.nativeEvent.actionName === 'snooze' ? onSwipeLeft?.() : undefined)}
    >
      <Animated.View style={[StyleSheet.absoluteFill, s.under, { backgroundColor: t.successFill, opacity: doneOpacity, justifyContent: 'flex-start' }]}>
        <Icon name={right.icon} size={20} color="#FFFFFF" />
        <Text style={s.label}>{right.label}</Text>
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, s.under, { backgroundColor: '#B45309', opacity: snoozeOpacity, justifyContent: 'flex-end' }]}>
        <Text style={s.label}>{left.label}</Text>
        <Icon name={left.icon} size={20} color="#FFFFFF" />
      </Animated.View>
      <Animated.View {...pan.panHandlers} style={{ transform: [{ translateX: x }], backgroundColor: t.bg, borderRadius: radius }}>
        <Guard.Provider value={wasSwiped}>{children}</Guard.Provider>
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  under: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 24 },
  label: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
});
