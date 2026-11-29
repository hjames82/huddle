import React from 'react';
import { View } from 'react-native';
import { useTheme } from '../theme';

/** Huddle's mark: three overlapping speech dots on a white rounded square. */
export function BrandMark({ size = 44 }: { size?: number }) {
  const t = useTheme();
  const d = Math.round(size * 0.26);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.24), backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center', flexDirection: 'row' }}
    >
      {[t.accent, t.active, t.sidebar].map((c, i) => (
        <View key={i} style={{ width: d, height: d, borderRadius: d / 2, backgroundColor: c, marginLeft: i ? -Math.round(d * 0.25) : 0, borderWidth: 2, borderColor: '#FFFFFF' }} />
      ))}
    </View>
  );
}
