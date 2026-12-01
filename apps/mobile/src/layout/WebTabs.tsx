import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Tabs, type BottomTabBarProps } from 'expo-router/js-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme';
import { Text } from '../ui/Text';
import { Icon, type IconName } from '../ui/Icon';
import { Badge } from '../ui/primitives';
import { AnnouncementBanner } from '../components/AnnouncementBanner';

/**
 * Web preview only (`expo start --web`): iOS and Android use the system tab bar (NativeTabs in
 * app/(tabs)/_layout.tsx). NativeTabs on web is a floating top bar that covers the tab headers,
 * so the web build keeps the drawn bottom bar. Same tabs, titles, icons and badges.
 */
export type TabMeta = { name: string; label: string; icon: IconName; badge?: number };

function TabBar({ state, emitter, navigateToTab, tabs }: BottomTabBarProps & { tabs: TabMeta[] }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <>
      <AnnouncementBanner />
      <View style={[s.bar, { backgroundColor: t.bg, borderTopColor: t.line, paddingBottom: Math.max(insets.bottom, 8), paddingLeft: insets.left, paddingRight: insets.right }]} accessibilityRole="tablist">
        {state.routes.map((route, i) => {
          const meta = tabs.find((x) => x.name === route.name);
          if (!meta) return null;
          const focused = state.index === i;
          const color = focused ? t.accentText : t.muted;
          const badge = meta.badge ?? 0;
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

export function WebTabs({ tabs }: { tabs: TabMeta[] }) {
  return (
    <Tabs tabBar={(p) => <TabBar {...p} tabs={tabs} />} screenOptions={{ headerShown: false }}>
      {tabs.map((x) => (
        <Tabs.Screen key={x.name} name={x.name} options={{ title: x.label }} />
      ))}
    </Tabs>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 6 },
  tab: { flex: 1, alignItems: 'center', minHeight: 48 },
  iconPill: { width: 56, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: -4, left: 32 },
});
