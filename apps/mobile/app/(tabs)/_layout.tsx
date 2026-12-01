import React from 'react';
import { Platform, View } from 'react-native';
import { Redirect } from 'expo-router';
import { NativeTabs } from 'expo-router/native-tabs';
import Feather from '@expo/vector-icons/Feather';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useStore } from '../../src/store';
import { fonts, useTheme } from '../../src/theme';
import { useAssignedCount } from '../../src/actions';
import { useInbox } from '../../src/inbox';
import { AnnouncementBanner } from '../../src/components/AnnouncementBanner';
import { WebTabs } from '../../src/layout/WebTabs';

/**
 * v2 tabs: Today (triage), Conversations, Actions, You — as the SYSTEM tab bar (UITabBarController
 * on iOS, Material bottom navigation on Android) via expo-router's NativeTabs, so the system can
 * place it (e.g. vertically at the side of the display on iPhone Duo, as a sidebar where iOS
 * offers one) and keep it out of the fold and the camera. Every item has an icon and a title.
 * DMs and Activity are stack screens (/dms, /activity) reached from Conversations and Today.
 */
/** Android: the app's Feather glyphs, rendered to images for the Material bar (iOS uses SF Symbols). */
const androidIcon = (name: React.ComponentProps<typeof Feather>['name']) =>
  Platform.OS === 'android' ? <NativeTabs.Trigger.VectorIcon family={Feather} name={name} /> : undefined;
const badge = (n: number) => (n > 0 ? (n > 99 ? '99+' : String(n)) : undefined);

export default function TabsLayout() {
  const t = useTheme();
  const { state } = useStore();
  const today = useInbox().count;
  const assigned = useAssignedCount() ?? 0;
  const convos = state.channels.filter(
    (c) => !c.muted && ((c.mentionCount ?? 0) > 0 || ((c.kind === 'dm' || c.kind === 'group_dm') && (c.unreadCount ?? 0) > 0)),
  ).length;
  if (state.ready && !state.user) return <Redirect href="/sign-in" />;
  if (state.ready && !state.workspace) return <Redirect href="/workspaces" />;
  if (Platform.OS === 'web') {
    return (
      <WebTabs
        tabs={[
          { name: 'today', label: 'Today', icon: 'sun', badge: today },
          { name: 'home', label: 'Conversations', icon: 'message-circle', badge: convos },
          { name: 'tasks', label: 'Actions', icon: 'check-square', badge: assigned },
          { name: 'you', label: 'You', icon: 'user' },
        ]}
      />
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      {/* Platform announcement: above the tabs, clear of the status bar / camera. */}
      <AnnouncementBanner edge="top" />
      {/* The tabs' safe area is measured from here, so a banner above them isn't counted twice. */}
      <SafeAreaProvider style={{ flex: 1 }}>
        <NativeTabs
          tintColor={t.accentInk}
          iconColor={{ default: t.muted, selected: t.accentInk }}
          labelStyle={{ default: { color: t.muted, fontFamily: fonts.semibold, fontSize: 11 }, selected: { color: t.text, fontFamily: fonts.bold, fontSize: 11 } }}
          backgroundColor={t.bg}
          badgeBackgroundColor={t.badge}
          badgeTextColor="#FFFFFF"
          indicatorColor={t.accentSoft}
          rippleColor={t.accentSoft}
          labelVisibilityMode="labeled"
        >
          <NativeTabs.Trigger name="today" accessibilityLabel={today ? `Today, ${today} new` : 'Today'}>
            <NativeTabs.Trigger.Label>Today</NativeTabs.Trigger.Label>
            <NativeTabs.Trigger.Icon sf="sun.max" src={androidIcon("sun")} />
            <NativeTabs.Trigger.Badge hidden={!today}>{badge(today)}</NativeTabs.Trigger.Badge>
          </NativeTabs.Trigger>
          <NativeTabs.Trigger name="home" accessibilityLabel={convos ? `Conversations, ${convos} new` : 'Conversations'}>
            <NativeTabs.Trigger.Label>Conversations</NativeTabs.Trigger.Label>
            <NativeTabs.Trigger.Icon sf="bubble.left.and.bubble.right" src={androidIcon("message-circle")} />
            <NativeTabs.Trigger.Badge hidden={!convos}>{badge(convos)}</NativeTabs.Trigger.Badge>
          </NativeTabs.Trigger>
          <NativeTabs.Trigger name="tasks" accessibilityLabel={assigned ? `Actions, ${assigned} assigned to you` : 'Actions'}>
            <NativeTabs.Trigger.Label>Actions</NativeTabs.Trigger.Label>
            <NativeTabs.Trigger.Icon sf="checklist" src={androidIcon("check-square")} />
            <NativeTabs.Trigger.Badge hidden={!assigned}>{badge(assigned)}</NativeTabs.Trigger.Badge>
          </NativeTabs.Trigger>
          <NativeTabs.Trigger name="you">
            <NativeTabs.Trigger.Label>You</NativeTabs.Trigger.Label>
            <NativeTabs.Trigger.Icon sf="person.crop.circle" src={androidIcon("user")} />
          </NativeTabs.Trigger>
        </NativeTabs>
      </SafeAreaProvider>
    </View>
  );
}
