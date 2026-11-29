import React from 'react';
import Feather from '@expo/vector-icons/Feather';
import type { StyleProp, TextStyle } from 'react-native';
import { useTheme } from '../theme';

/** Feather stroke icons: the app's one icon set. */
export type IconName = React.ComponentProps<typeof Feather>['name'];

export function Icon({ name, size = 20, color, style }: { name: IconName; size?: number; color?: string; style?: StyleProp<TextStyle> }) {
  const t = useTheme();
  return <Feather name={name} size={size} color={color ?? t.muted} style={style} accessibilityElementsHidden importantForAccessibility="no" />;
}
