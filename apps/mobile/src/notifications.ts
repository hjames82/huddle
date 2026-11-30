import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { emojiByName, messageToPlain, type Member } from '@huddle/shared';
import { groupRegistry } from './groupRegistry';
import { api } from './api';

/**
 * Device notifications.
 *  - Remote push (app closed / in the background) comes from the server, either through the
 *    Expo push service (builds with an EAS project id register an Expo push token) or, on iOS
 *    builds made in Xcode without one, straight from Apple: the app registers its native APNs
 *    device token and the server sends with its APNs key (see `registerPushToken`).
 *  - While the app is open, the server's `notification` socket event is shown as a local
 *    banner instead (src/notify.tsx), and the server doesn't push to a phone in the foreground.
 * Tapping either opens the conversation (switching workspace when needed).
 */
let enabled = false;
let pushToken: string | null = null;

/** EAS project id: EXPO_PUBLIC_EAS_PROJECT_ID, or extra.eas.projectId in app.json / app.config.js. */
export function easProjectId(): string | null {
  const fromEnv = process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
  const extra = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId;
  return fromEnv || extra || (Constants as unknown as { easConfig?: { projectId?: string } }).easConfig?.projectId || null;
}

type NotificationData = {
  url?: string;
  workspaceId?: string;
  channelId?: string;
  messageId?: string | null;
  parentId?: string | null;
};

/** Open what a notification points at. Message links go through /w/:wid/c/:cid/m/:mid, which switches workspace. */
export function openFromNotification(d: NotificationData | undefined) {
  if (!d) return;
  if (d.workspaceId && d.channelId && d.messageId) router.push(`/w/${d.workspaceId}/c/${d.channelId}/m/${d.messageId}`);
  else if (d.workspaceId && d.channelId) router.push(`/w/${d.workspaceId}/c/${d.channelId}`);
  else if (d.parentId) router.push(`/thread/${d.parentId}`);
  else if (d.channelId) router.push(`/channel/${d.channelId}`);
}

export async function setupNotifications() {
  if (Platform.OS === 'web') return;
  try {
    Notifications.setNotificationHandler({
      handleNotification: async (n) => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: n.request.content.sound !== null && n.request.content.sound !== undefined,
        shouldSetBadge: true,
      }),
    });
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('messages', {
        name: 'Messages',
        importance: Notifications.AndroidImportance.HIGH,
        sound: 'default',
      });
    }
    const current = await Notifications.getPermissionsAsync();
    const status = current.granted ? current : await Notifications.requestPermissionsAsync();
    enabled = status.granted;
    // Tapping a notification opens the conversation.
    Notifications.addNotificationResponseReceivedListener((r) => openFromNotification(r.notification.request.content.data as NotificationData));
    // …including the one that launched the app.
    const last = await Notifications.getLastNotificationResponseAsync();
    if (last) setTimeout(() => openFromNotification(last.notification.request.content.data as NotificationData), 300);
    // Tokens can rotate; keep the server's copy current.
    Notifications.addPushTokenListener(() => {
      registerPushToken().catch(() => {});
    });
  } catch {
    enabled = false;
  }
}

export type PushRegistration = 'registered' | 'not-configured' | 'denied' | 'unsupported' | 'failed';

/**
 * Register this device for push for the signed-in account: an Expo push token when the build has
 * an EAS project id, otherwise (iOS) the native APNs device token, which the server pushes to
 * directly once a platform admin adds an APNs key (Platform admin → Integrations).
 */
export async function registerPushToken(): Promise<PushRegistration> {
  if (Platform.OS === 'web') return 'unsupported';
  const projectId = easProjectId();
  if (!projectId && Platform.OS !== 'ios') return 'not-configured';
  try {
    const perm = await Notifications.getPermissionsAsync();
    if (!perm.granted) return 'denied';
    if (projectId) {
      const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
      await api.registerPushToken({ token: data, platform: Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'unknown' });
      pushToken = data;
    } else {
      // Fails without the Push Notifications entitlement (free Apple teams) and on some simulators.
      const { data } = await Notifications.getDevicePushTokenAsync();
      if (typeof data !== 'string' || !data) return 'failed';
      await api.registerPushToken({ token: data, platform: 'ios', kind: 'apns' });
      pushToken = data;
    }
    return 'registered';
  } catch {
    // e.g. simulators, Expo Go on Android, a build without the push entitlement, or no network.
    return 'failed';
  }
}

/** On sign-out (while still signed in): stop pushing this account's notifications to this device. */
export async function unregisterPushToken() {
  const t = pushToken;
  pushToken = null;
  if (t) await api.unregisterPushToken(t).catch(() => {});
}

export async function setBadge(count: number) {
  if (Platform.OS === 'web') return;
  await Notifications.setBadgeCountAsync(count).catch(() => false);
}

/** Show a local notification now (used for in-app banners while the app is open). */
export function notify(title: string, body: string, data: Record<string, unknown>, opts: { sound?: boolean } = {}) {
  if (!enabled) return;
  Notifications.scheduleNotificationAsync({
    content: { title, body: body.slice(0, 200), data, sound: opts.sound === false ? undefined : 'default' },
    trigger: Platform.OS === 'android' ? { channelId: 'messages' } : null,
  }).catch(() => {});
}

/** Message body → plain text with names instead of mention tokens. */
export function plainText(body: string, members: Record<string, Member>): string {
  return messageToPlain(body, {
    userName: (id) => members[id]?.displayName ?? 'someone',
    groupName: (id) => groupRegistry[id]?.handle,
    emoji: emojiByName,
  });
}
