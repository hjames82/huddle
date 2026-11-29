import { describe, expect, it } from 'vitest';
import {
  buildSidebar,
  canDeleteFile,
  canManageUserGroups,
  decodeGroupMentions,
  DEFAULT_SIDEBAR,
  encodeGroupMentions,
  extractGroupMentions,
  fileKind,
  groupHandleProblem,
  highlightRuns,
  isValidTimeZone,
  normalizeGroupHandle,
  parseBodyWithGroups,
  parseDateRange,
  parseSearchQuery,
  removeSearchToken,
  timeZoneDiffLabel,
  timeZoneOffsetMinutes,
} from './people';
import { DEFAULT_WORKSPACE_SETTINGS, type Channel } from './types';

const G = '11111111-2222-3333-4444-555555555555';
const NOW = new Date(2026, 10, 29, 12, 0); // 29 Nov 2026, local time

describe('search query parsing', () => {
  it('pulls out modifiers and leaves free text', () => {
    const p = parseSearchQuery('launch plan from:@ada in:#design has:file is:thread', NOW);
    expect(p.text).toBe('launch plan');
    expect(p.terms).toEqual(['launch', 'plan']);
    expect(p.from).toEqual(['ada']);
    expect(p.in).toEqual(['design']);
    expect(p.has).toEqual(['file']);
    expect(p.is).toEqual(['thread']);
    expect(p.invalid).toEqual([]);
  });

  it('handles quoted values, to:me, with:, in:@dm', () => {
    const p = parseSearchQuery('from:"Ada Lovelace" to:me with:@linus in:@grace "exact phrase"', NOW);
    expect(p.from).toEqual(['ada lovelace']);
    expect(p.toMe).toBe(true);
    expect(p.with).toEqual(['linus']);
    expect(p.in).toEqual(['@grace']);
    expect(p.text).toBe('"exact phrase"');
    expect(p.terms).toEqual(['exact phrase']);
  });

  it('turns dates into an inclusive/exclusive range', () => {
    expect(parseSearchQuery('before:2026-03-10', NOW)).toMatchObject({ dateTo: '2026-03-10' });
    expect(parseSearchQuery('after:2026-03-10', NOW)).toMatchObject({ dateFrom: '2026-03-11' });
    expect(parseSearchQuery('on:2026-02-28', NOW)).toMatchObject({ dateFrom: '2026-02-28', dateTo: '2026-03-01' });
    expect(parseSearchQuery('during:2026-12', NOW)).toMatchObject({ dateFrom: '2026-12-01', dateTo: '2027-01-01' });
    expect(parseSearchQuery('during:2025', NOW)).toMatchObject({ dateFrom: '2025-01-01', dateTo: '2026-01-01' });
    // the most recent March / December
    expect(parseDateRange('march', NOW)).toEqual({ start: '2026-03-01', end: '2026-04-01' });
    expect(parseDateRange('dec', NOW)).toEqual({ start: '2025-12-01', end: '2026-01-01' });
    expect(parseSearchQuery('on:today', NOW)).toMatchObject({ dateFrom: '2026-11-29', dateTo: '2026-11-30' });
    // combined modifiers narrow the window
    expect(parseSearchQuery('during:2026 after:2026-06-30 before:2026-08-01', NOW)).toMatchObject({ dateFrom: '2026-07-01', dateTo: '2026-08-01' });
  });

  it('flags nonsense and keeps unknown key:value words as text', () => {
    const p = parseSearchQuery('before:soon has:cats is:fun https://x.test/a', NOW);
    expect(p.invalid).toEqual(['before:soon', 'has:cats', 'is:fun']);
    expect(p.text).toBe('https://x.test/a');
    expect(parseSearchQuery('on:2026-02-30', NOW).invalid).toEqual(['on:2026-02-30']);
  });

  it('removes a token and highlights terms', () => {
    expect(removeSearchToken('cats from:@ada has:file', 'from:@ada')).toBe('cats has:file');
    expect(highlightRuns('Launch the launcher', ['launch'])).toEqual([
      { text: 'Launch', hit: true },
      { text: ' the ', hit: false },
      { text: 'launch', hit: true },
      { text: 'er', hit: false },
    ]);
    expect(highlightRuns('a.b', ['.'])).toHaveLength(3); // regex characters are escaped
  });
});

describe('user groups', () => {
  it('validates handles', () => {
    expect(normalizeGroupHandle(' @Design Team ')).toBe('design-team');
    expect(groupHandleProblem('design')).toBeNull();
    expect(groupHandleProblem('here')).toMatch(/reserved/);
    expect(groupHandleProblem('-x')).toMatch(/lowercase/);
  });

  it('encodes, extracts, decodes and renders group mentions', () => {
    const groups = [{ id: G, handle: 'design' }];
    const enc = encodeGroupMentions('hey @design. and @designers and email@design', groups);
    expect(enc).toBe(`hey <@&${G}>. and @designers and email@design`);
    expect(extractGroupMentions(enc)).toEqual([G]);
    expect(decodeGroupMentions(enc, new Map([[G, { handle: 'design' }]]))).toBe('hey @design. and @designers and email@design');
    expect(parseBodyWithGroups(`**hi** <@&${G}> \`<@&${G}>\``)).toEqual([
      { type: 'bold', text: 'hi' },
      { type: 'text', text: ' ' },
      { type: 'group', groupId: G },
      { type: 'text', text: ' ' },
      { type: 'code', text: `<@&${G}>` },
    ]);
  });

  it('permission follows the workspace setting', () => {
    const s = { ...DEFAULT_WORKSPACE_SETTINGS };
    expect(s.whoCanManageUserGroups).toBe('admins');
    expect(canManageUserGroups('admin', s)).toBe(true);
    expect(canManageUserGroups('member', s)).toBe(false);
    expect(canManageUserGroups('member', { ...s, whoCanManageUserGroups: 'everyone' })).toBe(true);
    expect(canManageUserGroups('guest', { ...s, whoCanManageUserGroups: 'everyone' })).toBe(false);
    expect(canDeleteFile('member', 'u1', { uploaderId: 'u1' })).toBe(true);
    expect(canDeleteFile('member', 'u1', { uploaderId: 'u2' })).toBe(false);
    expect(canDeleteFile('admin', 'u1', { uploaderId: null })).toBe(true);
  });
});

describe('sidebar', () => {
  const ch = (id: string, name: string, kind: Channel['kind'] = 'public', extra: Partial<Channel> = {}): Channel => ({
    id,
    workspaceId: 'w',
    name,
    topic: '',
    description: '',
    kind,
    isArchived: false,
    isDefault: false,
    postingPolicy: 'everyone',
    createdBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  });
  const channels = [ch('a', 'alpha'), ch('b', 'beta', 'public', { unreadCount: 2 }), ch('c', 'gamma', 'private'), ch('d', 'zed', 'dm')];
  const label = (c: Channel) => c.name;

  it('places every channel once: starred, custom sections, channels, dms', () => {
    const st = {
      ...DEFAULT_SIDEBAR,
      sections: [{ id: 's1', name: 'Projects', position: 0, collapsed: false }],
      items: [
        { channelId: 'c', sectionId: 's1', starred: false },
        { channelId: 'b', sectionId: 's1', starred: true },
        { channelId: 'd', sectionId: 'gone', starred: false },
      ],
    };
    const g = buildSidebar(channels, st, { label });
    expect(g.map((x) => [x.key, x.channels.map((c) => c.id)])).toEqual([
      ['starred', ['b']],
      ['s1', ['c']],
      ['channels', ['a']],
      ['dms', ['d']],
    ]);
  });

  it('sorts by recent activity and filters to unreads', () => {
    const st = { ...DEFAULT_SIDEBAR, sort: 'recent' as const, lastActivity: { a: '2026-03-01T00:00:00Z', c: '2026-04-01T00:00:00Z' } };
    expect(buildSidebar(channels, st, { label }).find((x) => x.key === 'channels')!.channels.map((c) => c.id)).toEqual(['c', 'a', 'b']);
    const unread = buildSidebar(channels, { ...st, unreadsOnly: true }, { label, keepId: 'a' });
    expect(unread.find((x) => x.key === 'channels')!.channels.map((c) => c.id)).toEqual(['a', 'b']);
  });
});

describe('profiles & files', () => {
  it('time zones', () => {
    expect(isValidTimeZone('Europe/London')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    const jan = new Date('2026-01-15T12:00:00Z');
    expect(timeZoneOffsetMinutes('Asia/Kolkata', jan)).toBe(330);
    expect(timeZoneOffsetMinutes('America/New_York', jan)).toBe(-300);
    expect(timeZoneDiffLabel('Asia/Tokyo', 'UTC', jan)).toBe('9 hours ahead of you');
    expect(timeZoneDiffLabel('UTC', 'Asia/Kolkata', jan)).toBe('5.5 hours behind you');
    expect(timeZoneDiffLabel('UTC', 'Etc/UTC', jan)).toBe('same time as you');
  });
  it('classifies files', () => {
    expect(fileKind('image/png')).toBe('image');
    expect(fileKind('application/pdf')).toBe('pdf');
    expect(fileKind('application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe('doc');
    expect(fileKind('application/octet-stream', 'notes.md')).toBe('doc');
    expect(fileKind('application/zip', 'a.zip')).toBe('other');
  });
});
