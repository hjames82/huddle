import { describe, expect, it } from 'vitest';
import { canAlsoSendToChannel, canShareInto, extractPermalinks, firstUnreadId, inChannelTimeline, mergeMessage, parsePermalink, permalinkUrl } from './threads';
import type { Message } from './types';

const W = '11111111-1111-4111-8111-111111111111';
const C = '22222222-2222-4222-8222-222222222222';
const M = '33333333-3333-4333-8333-333333333333';

describe('permalinks', () => {
  it('builds and parses message links on any host and the app scheme', () => {
    const url = permalinkUrl('https://chat.example.com/', { workspaceId: W, channelId: C, id: M });
    expect(url).toBe(`https://chat.example.com/w/${W}/c/${C}/m/${M}`);
    expect(parsePermalink(url)).toEqual({ workspaceId: W, channelId: C, messageId: M });
    expect(parsePermalink(`huddle://w/${W}/c/${C}/m/${M}`)?.messageId).toBe(M);
    expect(parsePermalink(`${url}?thread=x`)?.messageId).toBe(M);
    expect(parsePermalink(`${url}/extra`)).toBeNull();
    expect(parsePermalink('https://example.com/w/nope')).toBeNull();
  });
  it('extracts unique links from a body', () => {
    const url = permalinkUrl('http://localhost:5173', { workspaceId: W, channelId: C, id: M });
    expect(extractPermalinks(`see ${url} and ${url}, plus https://x.test`)).toHaveLength(1);
  });
});

describe('thread helpers', () => {
  it('knows what belongs in the channel timeline', () => {
    expect(inChannelTimeline({ parentId: null })).toBe(true);
    expect(inChannelTimeline({ parentId: M })).toBe(false);
    expect(inChannelTimeline({ parentId: M, alsoInChannel: true })).toBe(true);
  });
  it('keeps per-viewer fields a broadcast omits', () => {
    const prev = { id: M, saved: true, shared: { available: false, id: C }, unfurls: [] } as unknown as Message;
    const next = { id: M, body: 'edited' } as unknown as Message;
    expect(mergeMessage(prev, next)).toMatchObject({ body: 'edited', saved: true, shared: { available: false, id: C } });
  });
  it('places the New line after the last read point, skipping your own messages', () => {
    const msgs = [
      { id: 'a', createdAt: '2026-01-01T10:00:00.000Z', userId: 'me' },
      { id: 'b', createdAt: '2026-01-01T10:05:00.000Z', userId: 'me' },
      { id: 'c', createdAt: '2026-01-01T10:06:00.000Z', userId: 'you' },
    ];
    expect(firstUnreadId(msgs, '2026-01-01T10:01:00.000Z', 'me')).toBe('c');
    expect(firstUnreadId(msgs, null, 'me')).toBeNull();
  });
  it('follows posting policy for also-send and sharing', () => {
    const ann = { postingPolicy: 'admins' as const, isArchived: false, isMember: true };
    expect(canAlsoSendToChannel('member', ann)).toBe(false);
    expect(canAlsoSendToChannel('admin', ann)).toBe(true);
    expect(canShareInto('member', { ...ann, postingPolicy: 'everyone', isMember: false })).toBe(false);
  });
});
