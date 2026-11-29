import { listOpenActionItemsForUser } from '../actions';
import { registerInboxProvider } from './providers';

/**
 * "Action needed" / "Needs reply" messages waiting on the person show up in Today.
 * Done in Today only hides the item: ticking the action itself stays an explicit choice on the message.
 */
export function registerActionItemsInboxProvider() {
  registerInboxProvider({
    kind: 'action_item',
    async list(t, userId) {
      const items = await listOpenActionItemsForUser(t.workspace.id, userId, { includeReplies: true, limit: 200 });
      return items.map((it) => {
        const m = it.message;
        const where = it.channelKind === 'dm' || it.channelKind === 'group_dm' ? 'in a direct message' : `in #${it.channelName}`;
        const due = it.dueAt ? ` · due ${new Date(it.dueAt).toISOString().slice(0, 10)}` : '';
        return {
          refId: m.id,
          priority: it.overdue ? 96 : it.kind === 'action' ? 88 : 72,
          activityAt: m.createdAt,
          title: it.kind === 'action' ? (it.overdue ? 'Overdue action' : 'Action needed') : 'Needs your reply',
          subtitle: `${it.kind === 'action' ? 'Assigned to you' : 'Waiting on you'} ${where}${due}`,
          preview: m.body,
          actorId: m.userId,
          channelId: m.channelId,
          count: 1,
          reason: it.kind,
          target: m.parentId
            ? { type: 'thread' as const, channelId: m.channelId, threadId: m.parentId, messageId: m.id }
            : { type: 'channel' as const, channelId: m.channelId, messageId: m.id },
        };
      });
    },
  });
}
