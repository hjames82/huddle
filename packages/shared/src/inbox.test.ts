import { describe, expect, it } from 'vitest';
import { aiSummariesAllowed, compareInbox, inboxFilterOf, inboxKey, parseInboxKey, snoozePresetTime, type InboxItem } from './inbox';
import { DEFAULT_WORKSPACE_SETTINGS } from './types';

const item = (key: string, priority: number, activityAt: string) => ({ key, priority, activityAt, kind: key.split(':')[0] }) as InboxItem;

describe('inbox helpers', () => {
  it('builds and parses stable keys', () => {
    expect(inboxKey('dm', 'abc')).toBe('dm:abc');
    expect(parseInboxKey('action_item:x:y')).toEqual({ kind: 'action_item', refId: 'x:y' });
    expect(parseInboxKey('nokey')).toBeNull();
    expect(parseInboxKey(':x')).toBeNull();
  });

  it('sorts by priority, then newest first', () => {
    const list = [item('thread:1', 40, '2026-01-02T00:00:00Z'), item('dm:1', 80, '2026-01-01T00:00:00Z'), item('mention:1', 80, '2026-01-03T00:00:00Z')];
    expect(list.sort(compareInbox).map((i) => i.key)).toEqual(['mention:1', 'dm:1', 'thread:1']);
  });

  it('maps kinds to filters, unknown kinds to Other', () => {
    expect(inboxFilterOf({ kind: 'mention' })).toBe('mentions');
    expect(inboxFilterOf({ kind: 'action_item' })).toBe('actions');
    expect(inboxFilterOf({ kind: 'something_new' })).toBe('other');
  });

  it('snooze presets use the person’s time zone', () => {
    const now = new Date('2026-03-10T20:00:00Z'); // Tuesday
    expect(snoozePresetTime('1h', now, 'UTC').toISOString()).toBe('2026-03-10T21:00:00.000Z');
    expect(snoozePresetTime('tomorrow', now, 'America/New_York').toISOString()).toBe('2026-03-11T13:00:00.000Z');
    expect(snoozePresetTime('next_week', now, 'Europe/London').toISOString()).toBe('2026-03-16T09:00:00.000Z');
  });

  it('AI summaries default to on', () => {
    expect(DEFAULT_WORKSPACE_SETTINGS.aiSummaries).toBe(true);
    expect(aiSummariesAllowed({ aiSummaries: false })).toBe(false);
    expect(aiSummariesAllowed(undefined)).toBe(true);
  });
});
