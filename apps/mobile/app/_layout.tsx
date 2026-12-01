import React, { useEffect } from 'react';
import { View } from 'react-native';
import { THEMES } from '@huddle/shared';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider as NavThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import * as SplashScreen from 'expo-splash-screen';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { StoreProvider } from '../src/store';
import { CommandsProvider } from '../src/commands';
import { PeopleProvider } from '../src/people';
import { NotifyProvider } from '../src/notify';
import { GiphyProvider } from '../src/giphy';
import { setupNotifications } from '../src/notifications';
import { fonts, ThemeProvider, useTheme } from '../src/theme';
import { useAppFonts } from '../src/ui/fonts';
import { ToastProvider } from '../src/ui/Toast';
import { InboxProvider } from '../src/inbox';
import { HuddleProvider } from '../src/huddles/state';
import { HuddleFrame } from '../src/huddles/ui';
import { OutboxHost } from '../src/polish/outbox';
import { useReducedMotion } from '../src/ui/motion';
import { DetailProvider } from '../src/layout/panes';

// Keep the native splash (the Broken tile, app.json → expo-splash-screen) up until the fonts are in.
SplashScreen.preventAutoHideAsync().catch(() => {});

function ThemedApp() {
  const t = useTheme();
  const base = t.dark ? DarkTheme : DefaultTheme;
  // The root view shows behind the keyboard and during transitions: keep it on the theme colour
  // so dark mode never flashes white.
  useEffect(() => {
    SystemUI.setBackgroundColorAsync(t.bg).catch(() => {});
  }, [t.bg]);
  return (
    <NavThemeProvider
      value={{
        ...base,
        colors: { ...base.colors, primary: t.accent, background: t.bg, card: t.bg, text: t.text, border: t.border, notification: t.badge },
      }}
    >
      <StoreBound />
    </NavThemeProvider>
  );
}

function StoreBound() {
  const t = useTheme();
  const reduceMotion = useReducedMotion(); // polish: no screen slides with Reduce Motion
  // Every edge's safe area: in landscape and on iPhone Duo the camera / rounded corners / bars can
  // be on the left or right. Screens pad top and bottom themselves; the sides are padded here
  // (the tabs pad their own panes).
  const insets = useSafeAreaInsets();
  return (
    <GiphyProvider>
    <PeopleProvider>
      <CommandsProvider>
        <NotifyProvider>
          <ToastProvider>
            <InboxProvider>
            <HuddleProvider>
            <HuddleFrame>
            <StatusBar style={t.dark ? 'light' : 'dark'} />
            <OutboxHost />
            <DetailProvider>
            <Stack
              screenOptions={{
                headerBackTitle: 'Back',
                // v2: light surface headers, text-coloured back arrow (the accent stays for actions).
                headerTintColor: t.text,
                headerStyle: { backgroundColor: t.bg },
                headerTitleStyle: { color: t.text, fontFamily: fonts.black, fontSize: 17 },
                headerBackTitleStyle: { fontFamily: fonts.semibold },
                headerShadowVisible: false,
                contentStyle: { backgroundColor: t.bg, paddingLeft: insets.left, paddingRight: insets.right },
                ...(reduceMotion ? { animation: 'none' as const } : {}),
              }}
            >
              <Stack.Screen name="index" options={{ headerShown: false }} />
              <Stack.Screen name="sign-in" options={{ headerShown: false }} />
              <Stack.Screen name="workspaces" options={{ title: 'Workspaces' }} />
              <Stack.Screen name="(tabs)" options={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }} />
              <Stack.Screen name="dms" options={{ headerShown: false }} />
              <Stack.Screen name="activity" options={{ headerShown: false }} />
              <Stack.Screen name="channel/[id]" options={{ headerShown: false }} />
              <Stack.Screen name="thread/[id]" options={{ headerShown: false }} />
              <Stack.Screen name="search" options={{ headerShown: false, animation: 'fade' }} />
              <Stack.Screen name="threads" options={{ title: 'Threads' }} />
              <Stack.Screen name="later" options={{ title: 'Later' }} />
              <Stack.Screen name="my-data" options={{ title: 'Your data' }} />
              <Stack.Screen name="actions" options={{ title: 'Action items' }} />
              <Stack.Screen name="new-channel" options={{ title: 'New channel', presentation: 'modal' }} />
              <Stack.Screen name="new-dm" options={{ title: 'New message', presentation: 'modal' }} />
              <Stack.Screen name="browse" options={{ title: 'Browse channels', presentation: 'modal' }} />
              <Stack.Screen name="invite/[token]" options={{ title: 'Invitation' }} />
              <Stack.Screen name="channel-info/[id]" options={{ title: 'Details' }} />
              <Stack.Screen name="share/[id]" options={{ title: 'Forward message', presentation: 'modal' }} />
              <Stack.Screen name="admin/index" options={{ title: 'Admin' }} />
              <Stack.Screen name="admin/members" options={{ title: 'Members & invites' }} />
              <Stack.Screen name="admin/policies" options={{ title: 'Policies' }} />
              <Stack.Screen name="admin/audit" options={{ title: 'Audit log' }} />
              <Stack.Screen name="admin/requests" options={{ title: 'Requests' }} />
              <Stack.Screen name="admin/presets" options={{ title: 'Policy presets' }} />
              <Stack.Screen name="admin/data" options={{ title: 'Your data' }} />
              {/* polish: mobile admin parity, canvases & lists, workflow runs, huddle invites */}
              <Stack.Screen name="admin/channels" options={{ title: 'Channels' }} />
              <Stack.Screen name="admin/emoji" options={{ title: 'Custom emoji' }} />
              <Stack.Screen name="admin/profile-fields" options={{ title: 'Profile fields' }} />
              <Stack.Screen name="admin/apps" options={{ title: 'Apps' }} />
              <Stack.Screen name="admin/mcp-tools" options={{ title: 'Connected tools' }} />
              <Stack.Screen name="admin/sso" options={{ title: 'Single sign-on' }} />
              <Stack.Screen name="canvases" options={{ title: 'Canvases & lists' }} />
              <Stack.Screen name="workflow-runs" options={{ title: 'Workflow runs' }} />
              <Stack.Screen name="huddle-invite" options={{ title: 'Invite to huddle', presentation: 'modal' }} />
              <Stack.Screen name="invite-people" options={{ title: 'Invite people', presentation: 'modal' }} />
              <Stack.Screen name="invite-client" options={{ title: 'Invite a client', presentation: 'modal' }} />
              {/* clients: create a client channel, "See as <client>" preview, Admin → Clients */}
              <Stack.Screen name="new-client-channel" options={{ title: 'New client channel', presentation: 'modal' }} />
              <Stack.Screen name="client-view" options={{ title: 'Client view' }} />
              <Stack.Screen name="admin/clients" options={{ title: 'Clients' }} />
              <Stack.Screen name="drafts" options={{ title: 'Drafts & sent' }} />
              <Stack.Screen name="reminders" options={{ title: 'Reminders' }} />
              <Stack.Screen name="availability" options={{ title: 'Availability' }} />
              <Stack.Screen name="appearance" options={{ title: 'Appearance' }} />
              <Stack.Screen name="edit-profile" options={{ title: 'Edit profile', presentation: 'modal' }} />
              <Stack.Screen name="profile/[id]" options={{ title: 'Profile', presentation: 'modal' }} />
              <Stack.Screen name="profile-details" options={{ title: 'Profile details', presentation: 'modal' }} />
              <Stack.Screen name="directory" options={{ title: 'People & groups' }} />
              <Stack.Screen name="group/[id]" options={{ title: 'User group' }} />
              <Stack.Screen name="group-edit" options={{ title: 'User group', presentation: 'modal' }} />
              <Stack.Screen name="files" options={{ title: 'Files' }} />
              <Stack.Screen name="apps" options={{ title: 'Apps' }} />
              <Stack.Screen name="workflows" options={{ title: 'Workflows' }} />
              <Stack.Screen name="workflow-form" options={{ title: 'Form', presentation: 'modal' }} />
              <Stack.Screen name="sidebar-sections" options={{ title: 'Sections', presentation: 'modal' }} />
              <Stack.Screen name="security" options={{ title: 'Account & security' }} />
              <Stack.Screen name="delete-account" options={{ title: 'Delete account' }} />
              <Stack.Screen name="two-factor-setup" options={{ title: 'Two-factor authentication' }} />
              <Stack.Screen name="forgot-password" options={{ title: 'Reset password' }} />
              <Stack.Screen name="auth" options={{ title: 'Signing in', headerShown: false }} />
              <Stack.Screen name="auth/email" options={{ title: 'Signing in', headerShown: false }} />
              <Stack.Screen name="notifications" options={{ title: 'Notifications' }} />
              <Stack.Screen name="huddle" options={{ headerShown: false, presentation: 'fullScreenModal', animation: 'slide_from_bottom' }} />
              <Stack.Screen name="ask" options={{ title: 'Ask Broken AI' }} />
              <Stack.Screen name="connected-apps" options={{ title: 'Connected apps' }} />
            </Stack>
            </DetailProvider>
            </HuddleFrame>
            </HuddleProvider>
            </InboxProvider>
          </ToastProvider>
        </NotifyProvider>
      </CommandsProvider>
    </PeopleProvider>
    </GiphyProvider>
  );
}

export default function RootLayout() {
  const fontsReady = useAppFonts();
  useEffect(() => {
    setupNotifications();
  }, []);
  useEffect(() => {
    if (fontsReady) SplashScreen.hideAsync().catch(() => {});
  }, [fontsReady]);
  return (
    <SafeAreaProvider>
      <KeyboardProvider statusBarTranslucent navigationBarTranslucent>
        <StoreProvider>
          <ThemeProvider>{fontsReady ? <ThemedApp /> : <View style={{ flex: 1, backgroundColor: THEMES.calm.light.bg }} />}</ThemeProvider>
        </StoreProvider>
      </KeyboardProvider>
    </SafeAreaProvider>
  );
}
