import React, { useEffect } from 'react';
import { useColorScheme } from 'react-native';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StoreProvider } from '../src/store';
import { CommandsProvider } from '../src/commands';
import { PeopleProvider } from '../src/people';
import { NotifyProvider } from '../src/notify';
import { setupNotifications } from '../src/notifications';
import { themes } from '../src/theme';

export default function RootLayout() {
  const scheme = useColorScheme();
  const t = scheme === 'dark' ? themes.dark : themes.light;
  const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
  useEffect(() => {
    setupNotifications();
  }, []);
  return (
    <SafeAreaProvider>
      <ThemeProvider value={{ ...base, colors: { ...base.colors, primary: t.accent, background: t.bg, card: t.bg, text: t.text, border: t.border } }}>
        <StoreProvider>
          <PeopleProvider>
            <CommandsProvider>
              <NotifyProvider>
              <StatusBar style="auto" />
              <Stack screenOptions={{ headerBackTitle: 'Back', headerTintColor: t.accent, headerTitleStyle: { color: t.text } }}>
                <Stack.Screen name="index" options={{ headerShown: false }} />
                <Stack.Screen name="sign-in" options={{ headerShown: false }} />
                <Stack.Screen name="workspaces" options={{ title: 'Workspaces' }} />
                <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
                <Stack.Screen name="new-channel" options={{ title: 'New channel', presentation: 'modal' }} />
                <Stack.Screen name="new-dm" options={{ title: 'New message', presentation: 'modal' }} />
                <Stack.Screen name="browse" options={{ title: 'Browse channels', presentation: 'modal' }} />
                <Stack.Screen name="invite/[token]" options={{ title: 'Invitation' }} />
                <Stack.Screen name="channel-info/[id]" options={{ title: 'Details' }} />
                <Stack.Screen name="thread/[id]" options={{ title: 'Thread' }} />
                <Stack.Screen name="share/[id]" options={{ title: 'Share message', presentation: 'modal' }} />
                <Stack.Screen name="admin/index" options={{ title: 'Admin' }} />
                <Stack.Screen name="admin/members" options={{ title: 'Members & invites' }} />
                <Stack.Screen name="admin/policies" options={{ title: 'Policies' }} />
                <Stack.Screen name="admin/audit" options={{ title: 'Audit log' }} />
                <Stack.Screen name="drafts" options={{ title: 'Drafts & sent' }} />
                <Stack.Screen name="reminders" options={{ title: 'Reminders' }} />
                <Stack.Screen name="availability" options={{ title: 'Notifications & availability' }} />
                <Stack.Screen name="profile/[id]" options={{ title: 'Profile', presentation: 'modal' }} />
                <Stack.Screen name="directory" options={{ title: 'People & groups' }} />
                <Stack.Screen name="group/[id]" options={{ title: 'User group' }} />
                <Stack.Screen name="group-edit" options={{ title: 'User group', presentation: 'modal' }} />
                <Stack.Screen name="files" options={{ title: 'Files' }} />
                <Stack.Screen name="sidebar-sections" options={{ title: 'Sidebar', presentation: 'modal' }} />
                <Stack.Screen name="security" options={{ title: 'Account & security' }} />
                <Stack.Screen name="two-factor-setup" options={{ title: 'Two-factor authentication' }} />
                <Stack.Screen name="forgot-password" options={{ title: 'Reset password' }} />
                <Stack.Screen name="auth" options={{ title: 'Signing in', headerShown: false }} />
                <Stack.Screen name="notifications" options={{ title: 'Notifications' }} />
              </Stack>
              </NotifyProvider>
            </CommandsProvider>
          </PeopleProvider>
        </StoreProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
