import { describe, expect, it } from 'vitest';
import { canCreateApps, conversationScope, DEFAULT_WORKSPACE_SETTINGS, installRight, normalizeScopes, scopeAllows, validateBlocks } from './index';

describe('apps permissions', () => {
  const s = DEFAULT_WORKSPACE_SETTINGS;
  it('who can create and install apps', () => {
    expect(canCreateApps('member', s)).toBe(true);
    expect(canCreateApps('guest', s)).toBe(false);
    expect(canCreateApps('member', { ...s, whoCanCreateApps: 'admins' })).toBe(false);
    expect(canCreateApps('admin', { ...s, whoCanCreateApps: 'admins' })).toBe(true);
    expect(installRight('member', s)).toBe('install');
    expect(installRight('member', { ...s, whoCanInstallApps: 'admins' })).toBe('no');
    expect(installRight('member', { ...s, appInstallsRequireApproval: true })).toBe('request');
    expect(installRight('owner', { ...s, appInstallsRequireApproval: true })).toBe('install');
    expect(installRight('guest', s)).toBe('no');
  });
  it('scopes', () => {
    expect(normalizeScopes('chat:write channels:read bogus')).toEqual(['channels:read', 'chat:write']);
    expect(scopeAllows(['chat:write'], 'chat:write')).toBe(true);
    expect(scopeAllows(['chat:write'], ['chat:write', 'users:read'])).toBe(false);
    expect(conversationScope('private', 'history')).toBe('groups:history');
    expect(conversationScope('group_dm', 'read')).toBe('im:read');
  });
  it('blocks accept no blocks and reject non-https images', () => {
    expect(validateBlocks(undefined)).toEqual({ ok: true, value: [] });
    expect(validateBlocks([{ type: 'image', image_url: 'http://x.test/a.png', alt_text: 'a' }]).ok).toBe(false);
  });
});
