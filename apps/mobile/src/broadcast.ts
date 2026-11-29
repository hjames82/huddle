import { Alert } from 'react-native';
import { broadcastCheck, broadcastConfirmText, broadcastKind, type Channel, type Role, type WorkspaceSettings } from '@huddle/shared';

/**
 * Before sending @channel/@here to a large channel: ask first (Slack-style), or explain that
 * only admins can. Resolves false when the person cancels; throws when it isn't allowed.
 */
export function confirmBroadcast(body: string, channel: Channel, role: Role, settings: WorkspaceSettings): Promise<boolean> {
  const kind = broadcastKind(body);
  if (!kind || channel.kind === 'dm') return Promise.resolve(true);
  const n = channel.memberCount ?? 0;
  const check = broadcastCheck(role, n, settings);
  if (!check.allowed) return Promise.reject(new Error(`Only admins can use @channel or @here in channels with more than ${settings.largeChannelSize} members.`));
  if (!check.confirm) return Promise.resolve(true);
  return new Promise((resolve) =>
    Alert.alert(kind === 'here' ? 'Notify everyone active?' : `Notify ${n} people?`, broadcastConfirmText(n, kind), [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Send', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) }),
  );
}
