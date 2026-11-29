import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { decodeGroupMentions, type Member } from '@huddle/shared';
import { groupRegistry } from './groupRegistry';

/**
 * Local notifications for mentions and DMs, raised from realtime events.
 * TODO(push): register an Expo push token (Notifications.getExpoPushTokenAsync) and send it
 * to the server so people are notified when the app is fully closed. The server has no
 * push-token endpoint yet.
 */
let enabled = false;

export async function setupNotifications() {
  if (Platform.OS === 'web') return;
  try {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('messages', {
        name: 'Messages',
        importance: Notifications.AndroidImportance.HIGH,
      });
    }
    const current = await Notifications.getPermissionsAsync();
    const status = current.granted ? current : await Notifications.requestPermissionsAsync();
    enabled = status.granted;
    // Tapping a notification opens the conversation.
    Notifications.addNotificationResponseReceivedListener((r) => {
      const d = r.notification.request.content.data as { channelId?: string; parentId?: string | null };
      if (d?.parentId) router.push(`/thread/${d.parentId}`);
      else if (d?.channelId) router.push(`/channel/${d.channelId}`);
    });
  } catch {
    enabled = false;
  }
}

export function notify(title: string, body: string, data: Record<string, unknown>) {
  if (!enabled) return;
  Notifications.scheduleNotificationAsync({
    content: { title, body: body.slice(0, 200), data },
    trigger: Platform.OS === 'android' ? { channelId: 'messages' } : null,
  }).catch(() => {});
}

/** Message body → plain text with names instead of mention tokens. */
export function plainText(body: string, members: Record<string, Member>): string {
  return decodeGroupMentions(body, groupRegistry)
    .replace(/<@([0-9a-f-]{36})>/g, (_, id) => `@${members[id]?.displayName ?? 'someone'}`)
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1');
}
