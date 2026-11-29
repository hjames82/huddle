import { useStore } from './store';
import { useUnreadThreads } from './threads';

/** Activity tab badge: unread @mentions in channels plus followed threads with new replies. */
export function useActivityBadge() {
  const { state } = useStore();
  const threads = useUnreadThreads();
  const mentions = state.channels.reduce((n, c) => (c.kind === 'dm' || c.kind === 'group_dm' || c.muted ? n : n + (c.mentionCount ?? 0)), 0);
  return mentions + threads;
}
