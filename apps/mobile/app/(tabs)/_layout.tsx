import React from 'react';
import { Text, type ColorValue } from 'react-native';
import { Redirect } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { useUnreadThreads } from '../../src/threads';

function Icon({ glyph, color }: { glyph: string; color: ColorValue }) {
  return <Text style={{ fontSize: 20, color }}>{glyph}</Text>;
}

export default function TabsLayout() {
  const t = useTheme();
  const { state } = useStore();
  if (state.ready && !state.user) return <Redirect href="/sign-in" />;
  if (state.ready && !state.workspace) return <Redirect href="/workspaces" />;
  const mentions = state.channels.reduce((n, c) => n + (c.muted ? 0 : c.mentionCount ?? 0), 0);
  const unreadThreads = useUnreadThreads();
  return (
    <Tabs screenOptions={{ tabBarActiveTintColor: t.accent, headerTitleStyle: { color: t.text } }}>
      <Tabs.Screen
        name="home"
        options={{
          title: state.workspace?.name ?? 'Home',
          tabBarLabel: 'Home',
          tabBarBadge: mentions || undefined,
          tabBarIcon: ({ color }) => <Icon glyph="⌂" color={color} />,
        }}
      />
      <Tabs.Screen
        name="threads"
        options={{
          title: 'Threads',
          tabBarBadge: unreadThreads || undefined,
          tabBarIcon: ({ color }) => <Icon glyph="≡" color={color} />,
          href: state.workspace?.settings.features.threads === false ? null : undefined,
        }}
      />
      <Tabs.Screen name="activity" options={{ title: 'Activity', tabBarIcon: ({ color }) => <Icon glyph="@" color={color} /> }} />
      <Tabs.Screen name="search" options={{ title: 'Search', tabBarIcon: ({ color }) => <Icon glyph="⌕" color={color} /> }} />
      <Tabs.Screen name="you" options={{ title: 'You', tabBarIcon: ({ color }) => <Icon glyph="☺" color={color} /> }} />
    </Tabs>
  );
}
