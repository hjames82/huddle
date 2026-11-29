import { describe, expect, it } from 'vitest';
import {
  canCloseIntent,
  canMarkDone,
  canSeeReceipts,
  defaultIntentTargets,
  deliveryPlan,
  deliveryPrompt,
  deliveryRecipientIds,
  intentProgress,
  nextScheduleStart,
  parseIntentShortcut,
  progressLabel,
  receiptLabel,
  receiptsFor,
  recipientAvailability,
  workingHoursOf,
  type MessageIntent,
} from './actions';
import { DEFAULT_WORKSPACE_SETTINGS } from './types';

const intent = (o: Partial<MessageIntent> = {}): MessageIntent => ({ kind: 'action', dueAt: null, closedAt: null, closedBy: null, targets: [], ...o });

describe('intent tags', () => {
  it('parses /fyi, /action and /needs-reply shortcuts (/ask is Huddle AI)', () => {
    expect(parseIntentShortcut('/fyi deploy is done')).toEqual({ intent: 'fyi', rest: 'deploy is done' });
    expect(parseIntentShortcut('/action <@u1> please review')).toEqual({ intent: 'action', rest: '<@u1> please review' });
    expect(parseIntentShortcut('/needs-reply thoughts?')).toEqual({ intent: 'reply', rest: 'thoughts?' });
    expect(parseIntentShortcut('/reply thoughts?')).toEqual({ intent: 'reply', rest: 'thoughts?' });
    expect(parseIntentShortcut('/ask what did we decide?')).toBeNull();
    expect(parseIntentShortcut('/remind me later')).toBeNull();
    expect(parseIntentShortcut('hello /fyi')).toBeNull();
  });

  it('defaults targets to mentions, or the other people in a DM', () => {
    expect(defaultIntentTargets('me', ['a', 'me', 'a'], { kind: 'public' })).toEqual(['a']);
    expect(defaultIntentTargets('me', [], { kind: 'public' })).toEqual([]);
    expect(defaultIntentTargets('me', [], { kind: 'dm', memberIds: ['me', 'b'] })).toEqual(['b']);
  });

  it('counts progress and enforces who can tick and close', () => {
    const i = intent({ targets: [{ userId: 'a', doneAt: '2026-01-01T00:00:00Z' }, { userId: 'b', doneAt: null }, { userId: 'c', doneAt: null }] });
    expect(intentProgress(i)).toMatchObject({ done: 1, total: 3, outstanding: ['b', 'c'], complete: false });
    expect(progressLabel(i)).toBe('1 of 3 done');
    expect(progressLabel({ ...i, kind: 'reply' })).toBe('1 of 3 replied');
    expect(canMarkDone('b', i)).toBe(true);
    expect(canMarkDone('z', i)).toBe(false);
    expect(canMarkDone('b', { ...i, closedAt: 'x' })).toBe(false);
    expect(canMarkDone('b', { ...i, kind: 'reply' })).toBe(false);
    expect(canCloseIntent('member', 'author', { userId: 'author', intent: i })).toBe(true);
    expect(canCloseIntent('member', 'b', { userId: 'author', intent: i })).toBe(false);
    expect(canCloseIntent('admin', 'x', { userId: 'author', intent: i })).toBe(true);
    expect(canCloseIntent('owner', 'x', { userId: 'author', intent: { ...i, kind: 'fyi' } })).toBe(false);
  });
});

describe('read receipts', () => {
  const s = DEFAULT_WORKSPACE_SETTINGS;
  const pub = { kind: 'public' as const, postingPolicy: 'everyone' as const };
  it('are on only when asked, in announcement channels, or for @channel by admins', () => {
    expect(receiptsFor('member', pub, 'hi', undefined, s)).toBe(false);
    expect(receiptsFor('member', pub, 'hi', true, s)).toBe(true);
    expect(receiptsFor('admin', { ...pub, postingPolicy: 'admins' }, 'hi', undefined, s)).toBe(true);
    expect(receiptsFor('admin', { ...pub, postingPolicy: 'admins' }, 'hi', false, s)).toBe(false);
    expect(receiptsFor('admin', pub, '@channel heads up', undefined, s)).toBe(true);
    expect(receiptsFor('member', pub, '@channel heads up', undefined, s)).toBe(false);
    expect(receiptsFor('admin', pub, '@here heads up', undefined, s)).toBe(false);
    expect(receiptsFor('admin', { kind: 'dm', postingPolicy: 'everyone' }, '@channel', undefined, s)).toBe(false);
  });
  it('are never on when the workspace turns them off', () => {
    const off = { ...s, allowReadReceipts: false };
    expect(receiptsFor('owner', { ...pub, postingPolicy: 'admins' }, '@channel', true, off)).toBe(false);
    expect(canSeeReceipts('owner', 'x', { userId: 'x', receipts: true }, off)).toBe(false);
  });
  it('are visible to the sender and admins only', () => {
    const m = { userId: 'author', receipts: true };
    expect(canSeeReceipts('member', 'author', m, s)).toBe(true);
    expect(canSeeReceipts('member', 'other', m, s)).toBe(false);
    expect(canSeeReceipts('guest', 'other', m, s)).toBe(false);
    expect(canSeeReceipts('admin', 'other', m, s)).toBe(true);
    expect(canSeeReceipts('admin', 'other', { ...m, receipts: false }, s)).toBe(false);
  });
  it('labels', () => {
    expect(receiptLabel({ seen: 18, total: 24 })).toBe('Seen by 18 of 24');
    expect(receiptLabel({ seen: 3, total: 3 })).toBe('Seen by all 3');
    expect(receiptLabel({ seen: 1, total: 1 })).toBe('Seen');
  });
});

describe('respectful delivery', () => {
  const berlin = { userId: 'l', displayName: 'Linus Torvalds', timezone: 'Europe/Berlin' };

  it('uses the default weekday 9–18 hours when no schedule is set, and nothing without a zone', () => {
    expect(workingHoursOf({ timezone: 'Europe/Berlin' })).toEqual({ days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00', tz: 'Europe/Berlin' });
    expect(workingHoursOf({ timezone: null })).toBeNull();
    expect(recipientAvailability({ userId: 'x', displayName: 'X' }, new Date('2026-11-25T03:00:00Z')).offline).toBe(false);
  });

  it('finds the next start in the recipient zone (late evening → 9:00 tomorrow)', () => {
    // Wed 25 Nov 2026, 22:40 UTC = 23:40 in Berlin (CET, UTC+1).
    const now = new Date('2026-11-25T22:40:00Z');
    const a = recipientAvailability(berlin, now);
    expect(a).toMatchObject({ offline: true, reason: 'hours', tz: 'Europe/Berlin' });
    expect(a.nextStart!.toISOString()).toBe('2026-11-26T08:00:00.000Z');
    const p = deliveryPrompt(deliveryPlan([berlin], now), now, 'America/New_York')!;
    expect(p.text).toBe('Linus is offline (11:40 PM in Berlin). Deliver tomorrow at 9:00 AM their time?');
    expect(p.detail).toBe("That's tomorrow at 3:00 AM your time.");
  });

  it('early morning delivers later the same day; Friday evening waits for Monday', () => {
    const early = new Date('2026-11-26T05:00:00Z'); // Thu 06:00 Berlin
    expect(recipientAvailability(berlin, early).nextStart!.toISOString()).toBe('2026-11-26T08:00:00.000Z');
    expect(deliveryPrompt(deliveryPlan([berlin], early), early)!.text).toBe('Linus is offline (6:00 AM in Berlin). Deliver at 9:00 AM their time?');
    const fri = new Date('2026-11-27T19:00:00Z'); // Fri 20:00 Berlin
    expect(recipientAvailability(berlin, fri).nextStart!.toISOString()).toBe('2026-11-30T08:00:00.000Z');
  });

  it('is not offline during working hours', () => {
    expect(recipientAvailability(berlin, new Date('2026-11-26T10:00:00Z')).offline).toBe(false);
    expect(deliveryPrompt(deliveryPlan([berlin], new Date('2026-11-26T10:00:00Z')))).toBeNull();
  });

  it('handles DST: 9:00 New York is 13:00 UTC in summer and 14:00 UTC in winter', () => {
    const ny = { userId: 'g', displayName: 'Grace', timezone: 'America/New_York' };
    // Sat 7 Mar 2026 → next start is Mon 9 Mar, after the US switch to EDT on Sun 8 Mar.
    expect(recipientAvailability(ny, new Date('2026-03-07T15:00:00Z')).nextStart!.toISOString()).toBe('2026-03-09T13:00:00.000Z');
    // Sat 31 Oct 2026 → Mon 2 Nov, after the switch back to EST on Sun 1 Nov.
    expect(recipientAvailability(ny, new Date('2026-10-31T15:00:00Z')).nextStart!.toISOString()).toBe('2026-11-02T14:00:00.000Z');
    // Europe switches on 29 Mar 2026: Fri 27 Mar evening → Mon 30 Mar 09:00 CEST = 07:00 UTC.
    expect(recipientAvailability(berlin, new Date('2026-03-27T20:00:00Z')).nextStart!.toISOString()).toBe('2026-03-30T07:00:00.000Z');
  });

  it('a start inside the spring-forward gap still lands on a real instant after now', () => {
    const s = { days: [0], start: '02:30', end: '04:00', tz: 'America/New_York' };
    const at = nextScheduleStart(s, new Date('2026-03-07T12:00:00Z'))!;
    expect(at > new Date('2026-03-08T06:00:00Z')).toBe(true);
    expect(at < new Date('2026-03-08T09:00:00Z')).toBe(true);
  });

  it('honours custom schedules (overnight windows, half-hour zones) and empty ones', () => {
    const nurse = { userId: 'n', displayName: 'Nina', timezone: 'Asia/Kolkata', dndSchedule: { days: [1, 2, 3, 4, 5], start: '22:00', end: '06:00', tz: 'Asia/Kolkata' } };
    // Mon 30 Nov 2026 12:00 IST (06:30 UTC) is outside 22:00–06:00 → back at 22:00 IST = 16:30 UTC.
    expect(recipientAvailability(nurse, new Date('2026-11-30T06:30:00Z')).nextStart!.toISOString()).toBe('2026-11-30T16:30:00.000Z');
    // Tue 01:00 IST belongs to Monday's window → available.
    expect(recipientAvailability(nurse, new Date('2026-11-30T19:30:00Z')).offline).toBe(false);
    const never = { ...nurse, dndSchedule: { ...nurse.dndSchedule, days: [] } };
    const a = recipientAvailability(never, new Date('2026-11-30T06:30:00Z'));
    expect(a.offline).toBe(true);
    expect(a.nextStart).toBeNull();
  });

  it('do not disturb: until it ends, or the next start after it if that falls outside hours', () => {
    const now = new Date('2026-11-26T10:00:00Z'); // Thu 11:00 Berlin
    const snoozed = { ...berlin, dndUntil: '2026-11-26T12:00:00Z' };
    expect(recipientAvailability(snoozed, now)).toMatchObject({ offline: true, reason: 'dnd' });
    expect(recipientAvailability(snoozed, now).nextStart!.toISOString()).toBe('2026-11-26T12:00:00.000Z');
    const late = { ...berlin, dndUntil: '2026-11-26T20:00:00Z' }; // 21:00 Berlin → next morning
    expect(recipientAvailability(late, now).nextStart!.toISOString()).toBe('2026-11-27T08:00:00.000Z');
    expect(deliveryPrompt(deliveryPlan([snoozed], now), now)!.text).toBe('Linus has notifications paused (11:00 AM in Berlin). Deliver at 1:00 PM their time?');
  });

  it('several people: the latest of their next start times, and says so', () => {
    const now = new Date('2026-11-26T03:00:00Z'); // Thu 04:00 Berlin, Wed 22:00 New York, Thu 12:00 Tokyo
    const people = [
      berlin,
      { userId: 'g', displayName: 'Grace Hopper', timezone: 'America/New_York' },
      { userId: 'k', displayName: 'Ken', timezone: 'Asia/Tokyo' },
      { userId: 'bot', displayName: 'Huddlebot', timezone: 'UTC', isBot: true },
    ];
    const plan = deliveryPlan(people, now);
    expect(plan.offline.map((o) => o.userId)).toEqual(['l', 'g']);
    expect(plan.deliverAt!.toISOString()).toBe('2026-11-26T14:00:00.000Z'); // 9:00 New York
    expect(plan.latest!.userId).toBe('g');
    expect(deliveryPrompt(plan, now)!.text).toBe(
      "Linus and Grace are offline or have notifications paused. Deliver tomorrow at 9:00 AM Grace's time, the latest of their start times?",
    );
  });

  it('recipients are the DM members plus mentions, never me', () => {
    expect(deliveryRecipientIds('me', { kind: 'dm', memberIds: ['me', 'a'] }, 'hey')).toEqual(['a']);
    const b = '00000000-0000-4000-8000-00000000000b';
    const me = '00000000-0000-4000-8000-00000000000a';
    expect(deliveryRecipientIds(me, { kind: 'public', memberIds: undefined }, `hi <@${b}> and <@${me}>`)).toEqual([b]);
  });
});
