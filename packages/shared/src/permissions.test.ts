import { describe, expect, it } from 'vitest';
import { DEFAULT_WORKSPACE_SETTINGS as D, mergeSettings } from './types';
import * as P from './permissions';
import { extractMentions, parseBody, normalizeChannelName } from './format';

describe('permissions', () => {
  it('guests cannot create channels or invite', () => {
    expect(P.canCreateChannel('guest', 'public', D)).toBe(false);
    expect(P.canInvite('guest', D)).toBe(false);
  });
  it('respects admin-only channel creation', () => {
    const s = mergeSettings(D, { whoCanCreatePublicChannels: 'admins' });
    expect(P.canCreateChannel('member', 'public', s)).toBe(false);
    expect(P.canCreateChannel('member', 'private', s)).toBe(true);
    expect(P.canCreateChannel('admin', 'public', s)).toBe(true);
  });
  it('only owners can mint owners; admins cannot demote owners', () => {
    expect(P.canChangeRole('admin', 'member', 'owner')).toBe(false);
    expect(P.canChangeRole('admin', 'owner', 'member')).toBe(false);
    expect(P.canChangeRole('owner', 'admin', 'owner')).toBe(true);
  });
  it('edit window', () => {
    const msg = { userId: 'u', createdAt: new Date(Date.now() - 10 * 60_000).toISOString() };
    expect(P.canEditMessage('u', msg, D)).toBe(true);
    expect(P.canEditMessage('u', msg, mergeSettings(D, { messageEditWindowMinutes: 5 }))).toBe(false);
    expect(P.canEditMessage('u', msg, mergeSettings(D, { messageEditWindowMinutes: 0 }))).toBe(false);
    expect(P.canEditMessage('x', msg, D)).toBe(false);
  });
  it('delete policy', () => {
    const s = mergeSettings(D, { whoCanDeleteMessages: 'admins_only' });
    expect(P.canDeleteMessage('member', 'u', { userId: 'u' }, D)).toBe(true);
    expect(P.canDeleteMessage('member', 'u', { userId: 'u' }, s)).toBe(false);
    expect(P.canDeleteMessage('admin', 'a', { userId: 'u' }, s)).toBe(true);
  });
  it('email domains', () => {
    const s = mergeSettings(D, { allowedEmailDomains: ['acme.com'] });
    expect(P.emailDomainAllowed('a@ACME.com', s)).toBe(true);
    expect(P.emailDomainAllowed('a@evil.com', s)).toBe(false);
  });
  it('mergeSettings merges features deeply', () => {
    const s = mergeSettings(D, { features: { threads: false } as any });
    expect(s.features.threads).toBe(false);
    expect(s.features.reactions).toBe(true);
  });
});

describe('format', () => {
  const id = '11111111-2222-3333-4444-555555555555';
  it('extracts mentions', () => {
    expect(extractMentions(`hi <@${id}> and <@${id}>`)).toEqual([id]);
  });
  it('parses segments', () => {
    const segs = parseBody(`**hey** <@${id}> see https://x.io and \`code\` @here`);
    expect(segs.map((s) => s.type)).toEqual(['bold', 'text', 'mention', 'text', 'link', 'text', 'code', 'text', 'broadcast']);
  });
  it('normalizes channel names', () => {
    expect(normalizeChannelName('  Marketing Team!! ')).toBe('marketing-team');
  });
});
