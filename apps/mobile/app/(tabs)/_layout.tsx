import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Redirect } from 'expo-router';
import { Tabs, type BottomTabBarProps } from 'expo-router/js-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { useAssignedCount } from '../../src/actions';
import { useInbox } from '../../src/inbox';
import { Text } from '../../src/ui/Text';
import { Icon, type IconName } from '../../src/ui/Icon';
import { Badge } from '../../src/ui/primitives';
import { AnnouncementBanner } from '../../src/components/AnnouncementBanner';

/**
 * v2 tabs: Today (triage), Conversations, Actions, You. DMs and Activity stay as routes
 * (reached from Conversations and the Today bell) but are not in the bar.
 */
const TABS: Record<string, { label: string; icon: IconName }> = {
  today: { label: 'Today', icon: 'sun' },
  home: { label: 'Conversations', icon: 'message-circle' },
  tasks: { label: 'Actions', icon: 'check-square' },
  you: { label: 'You', icon: 'user' },
};

/** Light bottom bar: stroke icons, a soft accent pill behind the current tab, hot count badges. */
function TabBar({ state, emitter, navigateToTab }: BottomTabBarProps) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { state: store } = useStore();
  const today = useInbox().count;
  const assigned = useAssignedCount() ?? 0;
  const convos = store.channels.filter(
    (c) => !c.muted && ((c.mentionCount ?? 0) > 0 || ((c.kind === 'dm' || c.kind === 'group_dm') && (c.unreadCount ?? 0) > 0)),
  ).length;
  const badges: Record<string, number> = { today, home: convos, tasks: assigned };
  return (
    <>
    <AnnouncementBanner />
    <View style={[s.bar, { backgroundColor: t.bg, borderTopColor: t.line, paddingBottom: Math.max(insets.bottom, 8) }]} accessibilityRole="tablist">
      {state.routes.map((route, i) => {
        const meta = TABS[route.name];
        if (!meta) return null;
        const focused = state.index === i;
        const color = focused ? t.accentText : t.muted;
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
            <View style={[s.iconPill, focused && { backgroundColor: t.accentSoft }]}>
              <Icon name={meta.icon} size={21} color={color} />
              {badge ? (
                <View style={s.badge}>
                  <Badge count={badge} small />
                </View>
              ) : null}
            </View>
            <Text style={{ fontSize: 11, color: focused ? t.text : t.muted, fontWeight: focused ? '800' : '600', marginTop: 3 }} numberOfLines={1}>
              {meta.label}
            </Text>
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
      <Tabs.Screen name="home" options={{ title: 'Conversations' }} />
      <Tabs.Screen name="tasks" options={{ title: 'Actions' }} />
      <Tabs.Screen name="you" options={{ title: 'You' }} />
      <Tabs.Screen name="dms" options={{ title: 'Direct messages' }} />
      <Tabs.Screen name="activity" options={{ title: 'Activity' }} />
    </Tabs>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 6 },
  tab: { flex: 1, alignItems: 'center', minHeight: 48 },
  iconPill: { width: 56, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: -4, left: 32 },
});
