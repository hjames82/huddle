import { matchKeyword, type ChannelKind, type NotificationPrefs, type NotifyLevel, type NotifyReason } from '@huddle/shared';

/**
 * The notification decision engine. Pure: given the facts about one message and one
 * recipient, decide whether that person is notified and why. Every delivery channel
 * (in-app, mobile push, browser push, email digests) is driven by this one function, so
 * the rules below are the single source of truth — and are unit-tested in isolation.
 *
 * Rules (Slack semantics):
 *  - Never the author, bots, deactivated people, or people who aren't in the conversation.
 *  - Triggers, strongest first: direct message, direct @mention, user-group mention,
 *    @channel/@everyone (and @here for people who are active), a highlight keyword,
 *    a reply in a thread you follow (if thread notifications are on), or any new message
 *    in the timeline (only for "All new messages").
 *  - The channel's own setting wins over the workspace-wide one; "default" follows it.
 *  - Muted conversations and "Nothing" never notify. "Mentions" allows everything but `all`.
 *  - Do Not Disturb (snoozed, or outside the notification schedule) pauses everything; the
 *    decision says what it *would* have been, so missed-activity emails can still include it.
 */

export interface MessageFacts {
  authorId: string;
  channelKind: ChannelKind;
  parentId: string | null;
  /** A thread reply that was also sent to the channel timeline. */
  alsoInChannel: boolean;
  /** Everyone mentioned, with user groups expanded (messages.mentions). */
  mentions: string[];
  /** People mentioned by name (`<@id>` tokens), as opposed to through a group. */
  directMentions: string[];
  /** @channel/@everyone, @here, or none. Never set in 1:1 DMs. */
  broadcast: 'here' | 'channel' | null;
  /** Plain text of the message (names instead of tokens), for keyword matching. */
  text: string;
}

export interface RecipientFacts {
  userId: string;
  /** Member of the conversation. */
  isMember: boolean;
  deactivated: boolean;
  isBot: boolean;
  /** Per-conversation override ('default' = follow prefs.level). */
  channelNotify: NotifyLevel | 'default';
  muted: boolean;
  prefs: NotificationPrefs;
  /** Follows the thread this message replies to. */
  followsThread: boolean;
  /** Online and not set to away (for @here). */
  activeNow: boolean;
  /** Do Not Disturb or outside their notification schedule right now. */
  dnd: boolean;
}

export type SkipReason =
  | 'author'
  | 'bot'
  | 'deactivated'
  | 'not_member'
  | 'muted'
  | 'level_none'
  | 'level_mentions'
  | 'no_trigger'
  | 'dnd';

export type Decision =
  | { notify: true; reason: Exclude<NotifyReason, 'test'>; keyword?: string }
  | { notify: false; skip: SkipReason; wouldBe?: Exclude<NotifyReason, 'test'> };

const isDmKind = (k: ChannelKind) => k === 'dm' || k === 'group_dm';

/** What would make this message notable for this person, before levels, mute and DND. */
function trigger(m: MessageFacts, r: RecipientFacts): { reason: Exclude<NotifyReason, 'test'>; keyword?: string } | null {
  const inTimeline = !m.parentId || m.alsoInChannel;
  if (isDmKind(m.channelKind) && inTimeline) return { reason: 'dm' };
  if (m.directMentions.includes(r.userId)) return { reason: 'mention' };
  if (m.mentions.includes(r.userId)) return { reason: 'group' };
  if (m.broadcast === 'channel' || (m.broadcast === 'here' && r.activeNow)) return { reason: 'broadcast' };
  const kw = matchKeyword(m.text, r.prefs.keywords);
  if (kw) return { reason: 'keyword', keyword: kw };
  if (m.parentId && r.followsThread && r.prefs.threadReplies) return { reason: 'thread' };
  if (inTimeline) return { reason: 'all' };
  return null;
}

export function decide(m: MessageFacts, r: RecipientFacts): Decision {
  if (r.userId === m.authorId) return { notify: false, skip: 'author' };
  if (r.isBot) return { notify: false, skip: 'bot' };
  if (r.deactivated) return { notify: false, skip: 'deactivated' };
  if (!r.isMember) return { notify: false, skip: 'not_member' };
  const t = trigger(m, r);
  if (!t) return { notify: false, skip: 'no_trigger' };
  if (r.muted) return { notify: false, skip: 'muted', wouldBe: t.reason };
  const level = r.channelNotify === 'default' ? r.prefs.level : r.channelNotify;
  if (level === 'none') return { notify: false, skip: 'level_none', wouldBe: t.reason };
  if (level === 'mentions' && t.reason === 'all') return { notify: false, skip: 'level_mentions' };
  if (r.dnd) return { notify: false, skip: 'dnd', wouldBe: t.reason };
  return { notify: true, ...t };
}

/** Reasons that are summarized in missed-activity emails (DMs and mentions, Slack-style). */
export const EMAIL_REASONS: NotifyReason[] = ['dm', 'mention', 'group', 'broadcast', 'keyword'];
