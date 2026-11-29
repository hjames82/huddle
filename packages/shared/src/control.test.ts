import { describe, expect, it } from 'vitest';
import { DEFAULT_WORKSPACE_SETTINGS as D, mergeSettings } from './types';
import * as P from './permissions';
import {
  POLICY_PRESETS,
  channelRetentionLabel,
  describeChangeCount,
  effectiveRetentionDays,
  extendGuestExpiry,
  findPreset,
  guestExpiryLabel,
  matchingPreset,
  presetChanges,
  presetPatch,
  retentionFromDb,
  retentionToDb,
  settingValueLabel,
} from './control';

describe('approval permissions', () => {
  const approval = mergeSettings(D, { whoCanCreatePublicChannels: 'everyone_with_approval', whoCanInvite: 'everyone_with_approval' });

  it('existing values keep working', () => {
    expect(P.canCreateChannel('member', 'public', D)).toBe(true);
    expect(P.canRequestChannel('member', 'public', D)).toBe(false);
    const admins = mergeSettings(D, { whoCanCreatePublicChannels: 'admins', whoCanInvite: 'admins' });
    expect(P.canCreateChannel('member', 'public', admins)).toBe(false);
    expect(P.canRequestChannel('member', 'public', admins)).toBe(false);
    expect(P.canInvite('member', admins)).toBe(false);
    expect(P.canRequestInvite('member', admins)).toBe(false);
  });

  it('members request instead of creating; admins still create directly', () => {
    expect(P.canCreateChannel('member', 'public', approval)).toBe(false);
    expect(P.canRequestChannel('member', 'public', approval)).toBe(true);
    expect(P.canCreateChannel('member', 'private', approval)).toBe(true);
    expect(P.canRequestChannel('member', 'private', approval)).toBe(false);
    expect(P.canCreateChannel('admin', 'public', approval)).toBe(true);
    expect(P.canRequestChannel('admin', 'public', approval)).toBe(false);
    expect(P.canCreateOrRequestChannel('member', approval)).toBe(true);
  });

  it('guests never create or request', () => {
    expect(P.canRequestChannel('guest', 'public', approval)).toBe(false);
    expect(P.canRequestInvite('guest', approval)).toBe(false);
    expect(P.canCreateOrRequestChannel('guest', approval)).toBe(false);
    expect(P.canInviteOrRequest('guest', approval)).toBe(false);
  });

  it('invite requests: members and guests only, guests only when allowed', () => {
    expect(P.canInvite('member', approval)).toBe(false);
    expect(P.canRequestInvite('member', approval)).toBe(true);
    expect(P.canRequestInvite('member', approval, 'guest')).toBe(true);
    expect(P.canRequestInvite('member', approval, 'admin')).toBe(false);
    expect(P.canRequestInvite('member', mergeSettings(approval, { allowGuests: false }), 'guest')).toBe(false);
    expect(P.canInvite('admin', approval, 'guest')).toBe(true);
    expect(P.canInviteOrRequest('member', approval)).toBe(true);
  });

  it('unknown audience values fail closed', () => {
    const weird = mergeSettings(D, { whoCanInvite: 'nonsense' as any });
    expect(P.canInvite('member', weird)).toBe(false);
    expect(P.canRequestInvite('member', weird)).toBe(false);
    expect(P.canInvite('admin', weird)).toBe(true);
  });
});

describe('policy presets', () => {
  it('there are three presets, each only using real settings or clearly optional ones', () => {
    expect(POLICY_PRESETS.map((p) => p.id)).toEqual(['simple', 'company', 'client']);
    for (const p of POLICY_PRESETS)
      for (const k of Object.keys(p.settings)) {
        if (k === 'readReceiptsOnAnnouncements') continue; // optional: only applied if the setting exists
        expect(Object.prototype.hasOwnProperty.call(D, k)).toBe(true);
      }
  });

  it('diffs against current settings and skips unknown keys', () => {
    const client = findPreset('client')!;
    const changes = presetChanges(client, D);
    const keys = changes.map((c) => c.key);
    expect(keys).not.toContain('readReceiptsOnAnnouncements');
    expect(keys).not.toContain('allowGuests'); // already on by default
    expect(keys).toEqual(expect.arrayContaining(['guestExpiryDays', 'messageRetentionDays', 'whoCanInvite', 'requireVerifiedEmail']));
    const inv = changes.find((c) => c.key === 'whoCanInvite')!;
    expect(inv.fromLabel).toBe('Everyone');
    expect(inv.toLabel).toBe('Admins only');
    expect(describeChangeCount(changes.length)).toBe(`This will change ${changes.length} settings`);
  });

  it('includes settings from other features when they exist', () => {
    const withReceipts = { ...D, readReceiptsOnAnnouncements: false };
    expect(presetChanges(findPreset('client')!, withReceipts).map((c) => c.key)).toContain('readReceiptsOnAnnouncements');
  });

  it('applying a patch makes the settings match; a second application changes nothing', () => {
    for (const p of POLICY_PRESETS) {
      const after = mergeSettings(D, presetPatch(p, D));
      expect(presetChanges(p, after)).toEqual([]);
      expect(matchingPreset(after)).not.toBeNull();
    }
    expect(describeChangeCount(0)).toMatch(/already match/);
    expect(describeChangeCount(1)).toBe('This will change 1 setting');
  });

  it('labels values in plain language', () => {
    expect(settingValueLabel('messageRetentionDays', null)).toBe('Forever');
    expect(settingValueLabel('messageRetentionDays', 365)).toBe('365 days');
    expect(settingValueLabel('guestExpiryDays', null)).toBe('No expiry');
    expect(settingValueLabel('allowGuests', false)).toBe('Off');
    expect(settingValueLabel('whoCanInvite', 'everyone_with_approval')).toBe('Everyone, with admin approval');
  });
});

describe('guest expiry and retention helpers', () => {
  const now = new Date('2026-01-10T12:00:00Z');
  it('labels expiry', () => {
    expect(guestExpiryLabel(null, now)).toBe('No expiry');
    expect(guestExpiryLabel('2026-01-09T00:00:00Z', now)).toBe('Expired');
    expect(guestExpiryLabel('2026-01-15T12:00:00Z', now)).toBe('Expires in 5 days');
  });
  it('extends from the later of now and the current expiry', () => {
    expect(extendGuestExpiry('2026-01-20T12:00:00.000Z', 7, now)).toBe('2026-01-27T12:00:00.000Z');
    expect(extendGuestExpiry('2026-01-01T00:00:00.000Z', 7, now)).toBe('2026-01-17T12:00:00.000Z');
    expect(extendGuestExpiry(null, 30, now)).toBe('2026-02-09T12:00:00.000Z');
  });
  it('per-channel retention overrides the workspace', () => {
    expect(effectiveRetentionDays(null, 90)).toBe(90);
    expect(effectiveRetentionDays('forever', 90)).toBe(null);
    expect(effectiveRetentionDays(30, null)).toBe(30);
    expect(channelRetentionLabel(null, 365)).toBe('Workspace default (1 year)');
    expect(channelRetentionLabel('forever', 30)).toBe('Keep forever');
    expect(retentionFromDb(retentionToDb('forever'))).toBe('forever');
    expect(retentionFromDb(retentionToDb(null))).toBe(null);
    expect(retentionFromDb(retentionToDb(14))).toBe(14);
  });
});
