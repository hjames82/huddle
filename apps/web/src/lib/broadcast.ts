import { broadcastCheck, broadcastConfirmText, broadcastKind, type Channel, type Role, type WorkspaceSettings } from '@huddle/shared';

/**
 * Before sending @channel/@here to a large channel: ask first (Slack-style), or explain that
 * only admins can. Returns false when the person cancels; throws when it isn't allowed.
 */
export function confirmBroadcast(body: string, channel: Channel | undefined, role: Role, settings: WorkspaceSettings): boolean {
  const kind = broadcastKind(body);
  if (!kind || !channel || channel.kind === 'dm') return true;
  const n = channel.memberCount ?? 0;
  const check = broadcastCheck(role, n, settings);
  if (!check.allowed) throw new Error(`Only admins can use @channel or @here in channels with more than ${settings.largeChannelSize} members.`);
  return !check.confirm || window.confirm(broadcastConfirmText(n, kind));
}
