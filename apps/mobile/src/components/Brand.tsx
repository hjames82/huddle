import React from 'react';
import { View } from 'react-native';
import { useTheme } from '../theme';

/**
 * Huddle's v2 mark: two arcs over a dot (people tuning in) in white on the look's accent,
 * on a rounded square — as in the approved desktop mockup.
 */
export function BrandMark({ size = 44 }: { size?: number }) {
  const t = useTheme();
  const stroke = Math.max(2, Math.round(size * 0.075));
  const outer = Math.round(size * 0.5);
  const inner = Math.round(size * 0.28);
  const dot = Math.max(3, Math.round(size * 0.1));
  const arc = (d: number) => (
    <View style={{ width: d, height: d / 2, overflow: 'hidden', alignItems: 'center' }}>
      <View style={{ width: d, height: d, borderRadius: d / 2, borderWidth: stroke, borderColor: t.onAccent }} />
    </View>
  );
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.3), backgroundColor: t.accent, alignItems: 'center', justifyContent: 'center' }}
    >
      <View style={{ width: outer, height: outer / 2 + dot / 2, alignItems: 'center', marginTop: Math.round(size * 0.08) }}>
        <View style={{ position: 'absolute', top: 0 }}>{arc(outer)}</View>
        <View style={{ position: 'absolute', top: (outer - inner) / 2 }}>{arc(inner)}</View>
        <View style={{ position: 'absolute', top: outer / 2 - dot / 2, width: dot, height: dot, borderRadius: dot / 2, backgroundColor: t.onAccent }} />
      </View>
    </View>
  );
}
