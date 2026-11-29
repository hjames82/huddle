import { useColorScheme } from 'react-native';

const light = {
  bg: '#FFFFFF',
  surface: '#F5F5F7',
  card: '#FFFFFF',
  border: '#E3E3E8',
  text: '#1C1C1E',
  muted: '#6B6B73',
  accent: '#4F46E5',
  accentText: '#FFFFFF',
  accentSoft: '#EEF0FF',
  danger: '#D92D20',
  mention: '#FFF4D6',
  mentionText: '#8A5A00',
  online: '#16A34A',
  code: '#F0F0F3',
};
const dark: typeof light = {
  bg: '#111114',
  surface: '#1A1A1F',
  card: '#1F1F25',
  border: '#2E2E36',
  text: '#F2F2F5',
  muted: '#9A9AA3',
  accent: '#8B85FF',
  accentText: '#0B0B10',
  accentSoft: '#26244A',
  danger: '#FF6B5E',
  mention: '#3A3018',
  mentionText: '#F5C96A',
  online: '#22C55E',
  code: '#2A2A31',
};

export type Theme = typeof light;
export function useTheme(): Theme {
  return useColorScheme() === 'dark' ? dark : light;
}
export const themes = { light, dark };
