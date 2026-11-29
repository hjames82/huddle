import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Redirect } from 'expo-router';
import { Tabs, type BottomTabBarProps } from 'expo-router/js-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { useActivityBadge } from '../../src/activity';
import { useInbox } from '../../src/inbox';
import { Text } from '../../src/ui/Text';
import { Icon, type IconName } from '../../src/ui/Icon';
import { Badge } from '../../src/ui/primitives';
import { AnnouncementBanner } from '../../src/components/AnnouncementBanner';

const TABS: Record<string, { label: string; icon: IconName }> = {
  today: { label: 'Today', icon: 'sun' },
  home: { label: 'Home', icon: 'home' },
  dms: { label: 'DMs', icon: 'message-circle' },
  activity: { label: 'Activity', icon: 'bell' },
  you: { label: 'You', icon: 'user' },
};

/** Bottom tab bar per the mockup: stroke icons, 11pt labels, red count badges. */
function TabBar({ state, emitter, navigateToTab }: BottomTabBarProps) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { state: store } = useStore();
  const activity = useActivityBadge();
  const today = useInbox().count;
  const dmUnread = store.channels.filter(
    (c) => (c.kind === 'dm' || c.kind === 'group_dm') && !c.muted && ((c.mentionCount ?? 0) > 0 || (c.unreadCount ?? 0) > 0),
  ).length;
  const badges: Record<string, number> = { today, dms: dmUnread, activity };
  return (
    <>
    <AnnouncementBanner />
    <View style={[s.bar, { backgroundColor: t.bg, borderTopColor: t.border, paddingBottom: Math.max(insets.bottom, 8) }]} accessibilityRole="tablist">
      {state.routes.map((route, i) => {
        const meta = TABS[route.name];
        if (!meta) return null;
        const focused = state.index === i;
        const color = focused ? t.text : t.muted;
        const badge = badges[route.name] ?? 0;
        return (
          <Pressable
            key={route.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: focused }}
            accessibilityLabel={badge ? `${meta.label}, ${badge} new` : meta.label}
            onPress={() => {
              const e = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
              if (!focused && !e.defaultPrevented) navigateToTab(route.key);
            }}
            style={s.tab}
          >
            <View>
              <Icon name={meta.icon} size={24} color={color} />
              {badge ? (
                <View style={s.badge}>
                  <Badge count={badge} small />
                </View>
              ) : null}
            </View>
            <Text style={{ fontSize: 11, color, fontWeight: focused ? '900' : '700', marginTop: 4 }}>{meta.label}</Text>
          </Pressable>
        );
      })}
    </View>
    </>
  );
}

export default function TabsLayout() {
  const { state } = useStore();
  if (state.ready && !state.user) return <Redirect href="/sign-in" />;
  if (state.ready && !state.workspace) return <Redirect href="/workspaces" />;
  return (
    <Tabs tabBar={(p) => <TabBar {...p} />} screenOptions={{ headerShown: false }}>
      <Tabs.Screen name="today" options={{ title: 'Today' }} />
      <Tabs.Screen name="home" options={{ title: 'Home' }} />
      <Tabs.Screen name="dms" options={{ title: 'DMs' }} />
      <Tabs.Screen name="activity" options={{ title: 'Activity' }} />
      <Tabs.Screen name="you" options={{ title: 'You' }} />
    </Tabs>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8 },
  tab: { flex: 1, alignItems: 'center', minHeight: 44 },
  badge: { position: 'absolute', top: -5, left: 14 },
});
