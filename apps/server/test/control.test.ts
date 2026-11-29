import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { pool, q } from '../src/db';
import { runRetention } from '../src/jobs';
import { runGuestExpiry } from '../src/lib/control';
import { Client, mailbox, setup, signup, workspaceWith } from './helpers';

let app: FastifyInstance;
beforeAll(async () => {
  app = await setup();
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

const channelNamed = async (c: Client, w: string, name: string) => (await c.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === name);
const actions = async (c: Client, w: string) => (await c.ok('GET', `/w/${w}/audit-log`)).entries.map((e: any) => e.action) as string[];

/** Messages Huddlebot sent this person in a workspace (oldest first). */
async function botMessages(c: Client, w: string): Promise<string[]> {
  const chans = (await c.ok('GET', `/w/${w}/channels`)).channels;
  const members = (await c.ok('GET', `/w/${w}/members`)).members;
  const bot = members.find((m: any) => m.isBot);
  if (!bot) return [];
  const dm = chans.find((x: any) => x.kind === 'dm' && x.memberIds.includes(bot.userId));
  if (!dm) return [];
  return (await c.ok('GET', `/w/${w}/channels/${dm.id}/messages`)).messages.map((m: any) => m.body);
}

async function addGuest(owner: Client, w: string, guest: Client, extra: Record<string, unknown> = {}) {
  const gen = await channelNamed(owner, w, 'general');
  const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [gen.id], ...extra });
  await guest.ok('POST', `/invites/${invite.token}/accept`);
  return invite;
}

describe('policy presets', () => {
  it('previews a diff, applies atomically, audits, and is admin-only and tenant-scoped', async () => {
    const owner = await signup(app, 'own@preset.test', 'Owner');
    const mem = await signup(app, 'mem@preset.test', 'Mem');
    const other = await signup(app, 'other@preset.test', 'Other');
    const w = await workspaceWith(app, owner, [mem]);
    const w2 = await workspaceWith(app, other);

    const { changes } = await owner.ok('GET', `/w/${w}/control/presets/client`);
    const keys = changes.map((c: any) => c.key);
    expect(keys).toEqual(expect.arrayContaining(['guestExpiryDays', 'messageRetentionDays', 'whoCanInvite', 'requireVerifiedEmail', 'recommend2fa']));
    expect(keys).not.toContain('readReceiptsOnAnnouncements'); // not a setting in this build
    expect(changes.find((c: any) => c.key === 'messageRetentionDays')).toMatchObject({ fromLabel: 'Forever', toLabel: '365 days' });

    expect((await mem.req('GET', `/w/${w}/control/presets/client`)).status).toBe(403);
    expect((await mem.req('POST', `/w/${w}/control/presets/client/apply`)).status).toBe(403);
    expect((await other.req('POST', `/w/${w}/control/presets/client/apply`)).status).toBe(404);
    expect((await owner.req('GET', `/w/${w}/control/presets/nope`)).status).toBe(404);

    const r = await owner.ok('POST', `/w/${w}/control/presets/client/apply`);
    expect(r.changes.length).toBe(changes.length);
    expect(r.workspace.settings).toMatchObject({ guestExpiryDays: 30, messageRetentionDays: 365, whoCanInvite: 'admins', requireVerifiedEmail: true });
    expect((await owner.ok('GET', `/w/${w}/control/presets/client`)).changes).toEqual([]);
    const log = (await owner.ok('GET', `/w/${w}/audit-log`)).entries;
    const entry = log.find((e: any) => e.action === 'workspace.preset_applied');
    expect(entry.metadata.preset).toBe('Client-facing');
    expect(Object.keys(entry.metadata.settings).sort()).toEqual([...keys].sort());
    expect(log.map((e: any) => e.action)).toContain('security.policy_changed'); // requireVerifiedEmail is a security policy

    // The other workspace is untouched.
    expect((await other.ok('GET', `/w/${w2}`)).workspace.settings.messageRetentionDays).toBeNull();
  });

  it('settings accept "everyone_with_approval" and old values keep working', async () => {
    const owner = await signup(app, 'own@aud.test', 'Owner');
    const w = await workspaceWith(app, owner);
    await owner.ok('PATCH', `/w/${w}`, { settings: { whoCanInvite: 'everyone_with_approval', whoCanCreatePublicChannels: 'admins', recommend2fa: true, guestExpiryDays: 7 } });
    const s = (await owner.ok('GET', `/w/${w}`)).workspace.settings;
    expect(s).toMatchObject({ whoCanInvite: 'everyone_with_approval', whoCanCreatePublicChannels: 'admins', recommend2fa: true, guestExpiryDays: 7 });
    expect((await owner.req('PATCH', `/w/${w}`, { settings: { whoCanInvite: 'sometimes' } })).status).toBe(400);
  });
});

describe('requests & approvals', () => {
  it('channel requests: member asks, admins hear about it, approve creates it as the requester', async () => {
    const owner = await signup(app, 'own@req.test', 'Owner');
    const admin = await signup(app, 'adm@req.test', 'Adm');
    const mem = await signup(app, 'mem@req.test', 'Mem');
    const guest = await signup(app, 'guest@req.test', 'Guest');
    const w = await workspaceWith(app, owner, [mem]);
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'admin' });
    await admin.ok('POST', `/invites/${invite.token}/accept`);
    await addGuest(owner, w, guest);
    await owner.ok('PATCH', `/w/${w}`, { settings: { whoCanCreatePublicChannels: 'everyone_with_approval' } });

    // Direct creation is blocked, private still allowed directly.
    expect((await mem.req('POST', `/w/${w}/channels`, { name: 'design', kind: 'public' })).status).toBe(403);
    expect((await mem.req('POST', `/requests`, {})).status).toBe(404); // not a tenant route
    expect((await mem.req('POST', `/w/${w}/requests`, { kind: 'channel', details: { name: 'x', kind: 'private' } })).body.code).toBe('not_needed');
    expect((await guest.req('POST', `/w/${w}/requests`, { kind: 'channel', details: { name: 'g', kind: 'public' } })).status).toBe(403);

    const { request } = await mem.ok('POST', `/w/${w}/requests`, { kind: 'channel', details: { name: 'Design Crit', purpose: 'Weekly critique', kind: 'public' }, reason: 'For the design team' });
    expect(request).toMatchObject({ kind: 'channel', status: 'pending', requesterName: 'Mem', details: { name: 'design-crit', kind: 'public', purpose: 'Weekly critique' } });
    expect((await mem.req('POST', `/w/${w}/requests`, { kind: 'channel', details: { name: 'design-crit', kind: 'public' } })).status).toBe(409);

    // Admins get a Huddlebot DM and see it in the queue; members only see their own.
    for (const a of [owner, admin]) expect((await botMessages(a, w)).at(-1)).toMatch(/Mem.*create public channel #design-crit/);
    expect((await owner.ok('GET', `/w/${w}/requests/count`)).pending).toBe(1);
    expect((await owner.ok('GET', `/w/${w}/requests?status=pending`)).requests).toHaveLength(1);
    expect((await guest.ok('GET', `/w/${w}/requests`)).requests).toHaveLength(0);
    expect((await mem.ok('GET', `/w/${w}/requests`)).requests).toHaveLength(1);

    expect((await mem.req('POST', `/w/${w}/requests/${request.id}/approve`)).status).toBe(403);
    const approved = (await admin.ok('POST', `/w/${w}/requests/${request.id}/approve`, { note: 'Enjoy' })).request;
    expect(approved).toMatchObject({ status: 'approved', decidedByName: 'Adm', decisionNote: 'Enjoy' });
    const ch = await channelNamed(mem, w, 'design-crit');
    expect(ch).toMatchObject({ kind: 'public', createdBy: mem.userId, description: 'Weekly critique', isMember: true });
    expect(approved.result.channelId).toBe(ch.id);
    expect((await botMessages(mem, w)).at(-1)).toMatch(/#design-crit\*\* was approved by Adm/);
    expect((await admin.req('POST', `/w/${w}/requests/${request.id}/approve`)).status).toBe(409);
    expect((await owner.ok('GET', `/w/${w}/requests/count`)).pending).toBe(0);
    expect(await actions(owner, w)).toEqual(expect.arrayContaining(['request.created', 'request.approved', 'channel.created']));

    // Deny with a note, then cancel flow.
    const r2 = (await mem.ok('POST', `/w/${w}/requests`, { kind: 'channel', details: { name: 'random-2', kind: 'public' } })).request;
    const denied = (await owner.ok('POST', `/w/${w}/requests/${r2.id}/deny`, { note: 'Use #random' })).request;
    expect(denied).toMatchObject({ status: 'denied', decisionNote: 'Use #random' });
    expect((await botMessages(mem, w)).at(-1)).toMatch(/didn't approve.*\n> Use #random/);
    expect(await channelNamed(owner, w, 'random-2')).toBeUndefined();
    const r3 = (await mem.ok('POST', `/w/${w}/requests`, { kind: 'channel', details: { name: 'r3', kind: 'public' } })).request;
    expect((await admin.req('DELETE', `/w/${w}/requests/${r3.id}`)).status).toBe(404); // only the requester can withdraw
    await mem.ok('DELETE', `/w/${w}/requests/${r3.id}`);
    expect((await owner.req('POST', `/w/${w}/requests/${r3.id}/approve`)).status).toBe(409);
    expect(await actions(owner, w)).toEqual(expect.arrayContaining(['request.denied', 'request.cancelled']));

    // "admins" (no approval) stays a hard no for members.
    await owner.ok('PATCH', `/w/${w}`, { settings: { whoCanCreatePublicChannels: 'admins' } });
    expect((await mem.req('POST', `/w/${w}/requests`, { kind: 'channel', details: { name: 'nope', kind: 'public' } })).status).toBe(403);
  });

  it('invite requests: guest channels are limited to what the requester can see; approval sends the invite', async () => {
    const owner = await signup(app, 'own@ireq.test', 'Owner');
    const mem = await signup(app, 'mem@ireq.test', 'Mem');
    const invitee = await signup(app, 'client@ireq.test', 'Client');
    const w = await workspaceWith(app, owner, [mem]);
    await owner.ok('PATCH', `/w/${w}`, { settings: { whoCanInvite: 'everyone_with_approval' } });
    expect((await mem.req('POST', `/w/${w}/invites`, { role: 'member' })).status).toBe(403);
    const gen = await channelNamed(mem, w, 'general');
    const secret = (await owner.ok('POST', `/w/${w}/channels`, { name: 'secret', kind: 'private' })).channel;

    const bad = await mem.req('POST', `/w/${w}/requests`, { kind: 'invite', details: { email: 'client@ireq.test', role: 'guest', channelIds: [secret.id] } });
    expect(bad.status).toBe(400);
    expect((await mem.req('POST', `/w/${w}/requests`, { kind: 'invite', details: { email: 'x@ireq.test', role: 'admin', channelIds: [] } })).status).toBe(400);
    expect((await mem.req('POST', `/w/${w}/requests`, { kind: 'invite', details: { email: 'own@ireq.test', role: 'member' } })).status).toBe(400); // already here

    const expires = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const { request } = await mem.ok('POST', `/w/${w}/requests`, {
      kind: 'invite',
      details: { email: 'Client@ireq.test', role: 'guest', channelIds: [gen.id], guestExpiresAt: expires },
      reason: 'Agency for the launch',
    });
    expect(request.details).toMatchObject({ email: 'client@ireq.test', role: 'guest', channelIds: [gen.id] });
    mailbox.length = 0;
    const approved = (await owner.ok('POST', `/w/${w}/requests/${request.id}/approve`)).request;
    expect(approved.result.inviteUrl).toMatch(/\/invite\//);
    expect(mailbox.some((m) => m.to === 'client@ireq.test')).toBe(true);
    expect((await botMessages(mem, w)).at(-1)).toMatch(/client@ireq\.test.*approved/);
    const invites = (await owner.ok('GET', `/w/${w}/invites`)).invites;
    const inv = invites.find((i: any) => i.email === 'client@ireq.test');
    expect(inv).toMatchObject({ role: 'guest', invitedBy: mem.userId });
    expect(inv.guestExpiresAt).toBe(expires);
    await invitee.ok('POST', `/invites/${inv.token}/accept`);
    const m = (await owner.ok('GET', `/w/${w}/members`)).members.find((x: any) => x.userId === invitee.userId);
    expect(m).toMatchObject({ role: 'guest', guestExpiresAt: expires });
  });

  it('requests never cross workspaces', async () => {
    const a = await signup(app, 'a@xreq.test', 'A');
    const am = await signup(app, 'am@xreq.test', 'AM');
    const b = await signup(app, 'b@xreq.test', 'B');
    const wa = await workspaceWith(app, a, [am]);
    const wb = await workspaceWith(app, b);
    await a.ok('PATCH', `/w/${wa}`, { settings: { whoCanCreatePublicChannels: 'everyone_with_approval' } });
    const { request } = await am.ok('POST', `/w/${wa}/requests`, { kind: 'channel', details: { name: 'only-a', kind: 'public' } });
    // B is an owner, but of another workspace.
    expect((await b.req('POST', `/w/${wa}/requests/${request.id}/approve`)).status).toBe(404);
    expect((await b.req('POST', `/w/${wb}/requests/${request.id}/approve`)).status).toBe(404);
    expect((await b.req('POST', `/w/${wb}/requests/${request.id}/deny`)).status).toBe(404);
    expect((await b.ok('GET', `/w/${wb}/requests`)).requests).toHaveLength(0);
    expect((await b.ok('GET', `/w/${wb}/requests/count`)).pending).toBe(0);
    expect((await b.req('GET', `/w/${wa}/requests`)).status).toBe(404);
  });
});

describe('guest expiry', () => {
  it('invites carry an expiry, the job warns then deactivates, admins can extend', async () => {
    const owner = await signup(app, 'own@gx.test', 'Owner');
    const mem = await signup(app, 'mem@gx.test', 'Mem');
    const guest = await signup(app, 'guest@gx.test', 'Guesty');
    const guest2 = await signup(app, 'guest2@gx.test', 'Guest Two');
    const w = await workspaceWith(app, owner, [mem]);

    expect((await owner.req('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [], guestExpiresAt: '2000-01-01T00:00:00Z' })).status).toBe(400);
    const soon = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const inv = await addGuest(owner, w, guest, { guestExpiresAt: soon });
    expect(inv.guestExpiresAt).toBe(soon);
    const members = (await owner.ok('GET', `/w/${w}/members`)).members;
    expect(members.find((m: any) => m.userId === guest.userId).guestExpiresAt).toBe(soon);

    // Workspace default applies when the inviter doesn't pick one.
    await owner.ok('PATCH', `/w/${w}`, { settings: { guestExpiryDays: 90 } });
    const inv2 = await addGuest(owner, w, guest2);
    expect(Math.round((new Date(inv2.guestExpiresAt).getTime() - Date.now()) / 86_400_000)).toBe(90);
    // Members never get an expiry.
    const { invite: mInv } = await owner.ok('POST', `/w/${w}/invites`, { role: 'member', guestExpiresAt: soon });
    expect(mInv.guestExpiresAt).toBeNull();

    // Warning 3 days before — exactly once.
    await runGuestExpiry();
    await runGuestExpiry();
    const warnings = (await botMessages(owner, w)).filter((b) => /Heads up: guest \*\*Guesty\*\*/.test(b));
    expect(warnings).toHaveLength(1);

    // Expiry deactivates them, tells the inviter, and is audited (by "System").
    await q(`UPDATE workspace_members SET guest_expires_at = now() - interval '1 minute' WHERE user_id=$1 AND workspace_id=$2`, [guest.userId, w]);
    const r = await runGuestExpiry();
    expect(r.expired).toBeGreaterThanOrEqual(1);
    expect((await guest.req('GET', `/w/${w}/channels`)).status).toBe(404);
    expect((await botMessages(owner, w)).at(-1)).toMatch(/Guesty\*\*'s access .* ended/);
    const log = (await owner.ok('GET', `/w/${w}/audit-log`)).entries;
    expect(log.find((e: any) => e.action === 'member.guest_expired')).toMatchObject({ actorId: null, targetId: guest.userId });

    // Permissions.
    const later = new Date(Date.now() + 30 * 86_400_000).toISOString();
    expect((await mem.req('PUT', `/w/${w}/members/${guest.userId}/guest-expiry`, { guestExpiresAt: later })).status).toBe(403);
    expect((await owner.req('PUT', `/w/${w}/members/${mem.userId}/guest-expiry`, { guestExpiresAt: later })).status).toBe(400);

    // Extending brings them back.
    const ext = await owner.ok('PUT', `/w/${w}/members/${guest.userId}/guest-expiry`, { guestExpiresAt: later });
    expect(ext.member).toMatchObject({ deactivated: false, guestExpiresAt: later });
    expect((await guest.req('GET', `/w/${w}/channels`)).status).toBe(200);
    expect(await actions(owner, w)).toContain('member.guest_expiry_changed');

    // But someone an admin deactivated by hand stays deactivated.
    await owner.ok('PATCH', `/w/${w}/members/${guest2.userId}`, { deactivated: true });
    const ext2 = await owner.ok('PUT', `/w/${w}/members/${guest2.userId}/guest-expiry`, { guestExpiresAt: null });
    expect(ext2.member).toMatchObject({ deactivated: true, guestExpiresAt: null });
  });

  it('cannot touch guests in another workspace', async () => {
    const a = await signup(app, 'a@gxx.test', 'A');
    const g = await signup(app, 'g@gxx.test', 'G');
    const b = await signup(app, 'b@gxx.test', 'B');
    const wa = await workspaceWith(app, a);
    const wb = await workspaceWith(app, b);
    await addGuest(a, wa, g);
    const later = new Date(Date.now() + 86_400_000 * 5).toISOString();
    expect((await b.req('PUT', `/w/${wb}/members/${g.userId}/guest-expiry`, { guestExpiresAt: later })).status).toBe(404);
    expect((await b.req('PUT', `/w/${wa}/members/${g.userId}/guest-expiry`, { guestExpiresAt: later })).status).toBe(404);
  });
});

describe('per-channel retention', () => {
  it('admins override retention per channel and the job honours it', async () => {
    const owner = await signup(app, 'own@ret.test', 'Owner');
    const mem = await signup(app, 'mem@ret.test', 'Mem');
    const other = await signup(app, 'other@ret.test', 'Other');
    const w = await workspaceWith(app, owner, [mem]);
    const w2 = await workspaceWith(app, other);
    const mk = async (name: string) => (await owner.ok('POST', `/w/${w}/channels`, { name, kind: 'public' })).channel;
    const [keep, short, inherit] = [await mk('keep'), await mk('short'), await mk('inherit')];
    const secret = (await mem.ok('POST', `/w/${w}/channels`, { name: 'mem-secret', kind: 'private' })).channel;

    expect((await mem.req('PUT', `/w/${w}/channels/${keep.id}/retention`, { retentionDays: 'forever' })).status).toBe(403);
    expect((await other.req('PUT', `/w/${w2}/channels/${keep.id}/retention`, { retentionDays: 'forever' })).status).toBe(404);
    expect((await owner.req('PUT', `/w/${w}/channels/${keep.id}/retention`, { retentionDays: 0 })).status).toBe(400);
    expect((await owner.ok('PUT', `/w/${w}/channels/${keep.id}/retention`, { retentionDays: 'forever' })).channel.retentionDays).toBe('forever');
    expect((await owner.ok('PUT', `/w/${w}/channels/${short.id}/retention`, { retentionDays: 7 })).channel.retentionDays).toBe(7);
    // Admins can set it on private channels they aren't in.
    expect((await owner.ok('PUT', `/w/${w}/channels/${secret.id}/retention`, { retentionDays: 365 })).channel.retentionDays).toBe(365);
    expect((await owner.ok('GET', `/w/${w}/channels/${inherit.id}`)).channel.retentionDays).toBeNull();
    const adminList = (await owner.ok('GET', `/w/${w}/admin/channels`)).channels;
    expect(adminList.find((c: any) => c.id === short.id).retentionDays).toBe(7);
    expect(await actions(owner, w)).toContain('channel.retention_changed');

    await owner.ok('PATCH', `/w/${w}`, { settings: { messageRetentionDays: 30 } });
    const post = async (cid: string, daysAgo: number, client: Client = owner) => {
      const { message } = await client.ok('POST', `/w/${w}/channels/${cid}/messages`, { body: `${daysAgo} days ago` });
      await q(`UPDATE messages SET created_at = now() - make_interval(days => $2) WHERE id=$1`, [message.id, daysAgo]);
      return message.id as string;
    };
    const ids = {
      keepOld: await post(keep.id, 400),
      shortOld: await post(short.id, 10),
      shortNew: await post(short.id, 1),
      inheritOld: await post(inherit.id, 40),
      inheritNew: await post(inherit.id, 20),
      secretMid: await post(secret.id, 100, mem),
    };
    // Another workspace with no retention keeps everything.
    const g2 = await channelNamed(other, w2, 'general');
    const { message: foreign } = await other.ok('POST', `/w/${w2}/channels/${g2.id}/messages`, { body: 'old' });
    await q(`UPDATE messages SET created_at = now() - interval '1000 days' WHERE id=$1`, [foreign.id]);

    await runRetention();
    const left = new Set((await q(`SELECT id FROM messages WHERE id = ANY($1)`, [[...Object.values(ids), foreign.id]])).map((r) => r.id));
    expect(left.has(ids.keepOld)).toBe(true);
    expect(left.has(ids.shortOld)).toBe(false);
    expect(left.has(ids.shortNew)).toBe(true);
    expect(left.has(ids.inheritOld)).toBe(false);
    expect(left.has(ids.inheritNew)).toBe(true);
    expect(left.has(ids.secretMid)).toBe(true); // 365-day override beats the 30-day workspace policy
    expect(left.has(foreign.id)).toBe(true);
  });
});

describe('health check', () => {
  it('finds problems, fixes them in one click, and stays inside the workspace', async () => {
    const owner = await signup(app, 'own@hc.test', 'Owner');
    const mem = await signup(app, 'mem@hc.test', 'Mem');
    const guest = await signup(app, 'guest@hc.test', 'Old Guest');
    const guest2 = await signup(app, 'guest2@hc.test', 'New Guest');
    const other = await signup(app, 'other@hc.test', 'Other');
    const w = await workspaceWith(app, owner, [mem]);
    const w2 = await workspaceWith(app, other);
    await addGuest(owner, w, guest);
    await addGuest(owner, w, guest2);
    await q(`UPDATE workspace_members SET last_seen_at = now() - interval '70 days', joined_at = now() - interval '100 days' WHERE user_id=$1 AND workspace_id=$2`, [guest.userId, w]);
    await q(`UPDATE workspace_members SET last_seen_at = now() WHERE user_id=$1 AND workspace_id=$2`, [guest2.userId, w]);
    const empty = (await owner.ok('POST', `/w/${w}/channels`, { name: 'empty-one', kind: 'public' })).channel;
    await owner.ok('POST', `/w/${w}/channels/${empty.id}/leave`);
    const quiet = (await mem.ok('POST', `/w/${w}/channels`, { name: 'quiet', kind: 'private' })).channel;
    await q(`UPDATE channels SET created_at = now() - interval '200 days' WHERE id=$1`, [quiet.id]);
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, { email: 'late@hc.test' });
    await q(`UPDATE invites SET created_at = now() - interval '15 days' WHERE id=$1`, [invite.id]);
    await owner.ok('PATCH', `/w/${w}`, { settings: { recommend2fa: true } });

    expect((await mem.req('GET', `/w/${w}/control/health`)).status).toBe(403);
    expect((await mem.req('POST', `/w/${w}/control/health/fix`, { action: 'archive_empty_channels' })).status).toBe(403);
    expect((await other.req('GET', `/w/${w}/control/health`)).status).toBe(404);

    const { report } = await owner.ok('GET', `/w/${w}/control/health`);
    const byId = Object.fromEntries(report.findings.map((f: any) => [f.id, f]));
    expect(byId.inactive_guests.items.map((i: any) => i.label)).toEqual(['Old Guest']);
    expect(byId.guests_without_expiry.count).toBe(2);
    expect(byId.empty_channels.items.map((i: any) => i.label)).toEqual(['empty-one']);
    expect(byId.stale_channels.items.map((i: any) => i.label)).toEqual(['quiet']);
    expect(byId.private_channels_without_admin.items.map((i: any) => i.label)).toEqual(['quiet']);
    expect(byId.members_without_2fa.count).toBe(4);
    expect(byId.email_not_configured).toBeTruthy();
    expect(byId.stale_invites.items.map((i: any) => i.label)).toEqual(['late@hc.test']);
    expect(byId.single_owner.link.tab).toBe('members');
    expect(report.passed + report.findings.length).toBe(report.total);

    // The other workspace only sees its own (just the single owner & email checks).
    const r2 = (await other.ok('GET', `/w/${w2}/control/health`)).report;
    expect(r2.findings.map((f: any) => f.id).sort()).toEqual(['email_not_configured', 'single_owner']);

    // One-click fixes.
    expect((await owner.ok('POST', `/w/${w}/control/health/fix`, { action: 'set_guest_expiry' })).fixed).toBe(2);
    expect((await owner.ok('POST', `/w/${w}/control/health/fix`, { action: 'archive_empty_channels' })).fixed).toBe(1);
    expect((await owner.ok('POST', `/w/${w}/control/health/fix`, { action: 'revoke_stale_invites' })).fixed).toBe(1);
    const last = await owner.ok('POST', `/w/${w}/control/health/fix`, { action: 'deactivate_inactive_guests' });
    expect(last.fixed).toBe(1);
    const ids = last.report.findings.map((f: any) => f.id);
    for (const gone of ['inactive_guests', 'guests_without_expiry', 'empty_channels', 'stale_invites']) expect(ids).not.toContain(gone);
    expect((await guest.req('GET', `/w/${w}/channels`)).status).toBe(404);
    expect((await guest2.ok('GET', `/w/${w}/channels`)).channels.length).toBeGreaterThan(0);
    expect((await owner.ok('GET', `/w/${w}/admin/channels`)).channels.find((c: any) => c.id === empty.id).isArchived).toBe(true);
    expect((await owner.ok('GET', `/w/${w}/invites`)).invites.find((i: any) => i.id === invite.id)).toBeUndefined();
    expect(await actions(owner, w)).toEqual(expect.arrayContaining(['health.fixed', 'member.deactivated', 'channel.archived', 'invite.revoked']));
    expect((await owner.req('POST', `/w/${w}/control/health/fix`, { action: 'drop_tables' })).status).toBe(400);
    // Other workspace's channels untouched.
    expect((await other.ok('GET', `/w/${w2}/channels`)).channels.every((c: any) => !c.isArchived)).toBe(true);
  });
});

describe('your data', () => {
  it('summarises where data lives, for admins only', async () => {
    const owner = await signup(app, 'own@data.test', 'Owner');
    const mem = await signup(app, 'mem@data.test', 'Mem');
    const other = await signup(app, 'other@data.test', 'Other');
    const w = await workspaceWith(app, owner, [mem]);
    const w2 = await workspaceWith(app, other);
    const gen = await channelNamed(owner, w, 'general');
    await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'hello' });
    await owner.ok('PUT', `/w/${w}/channels/${gen.id}/retention`, { retentionDays: 'forever' });
    expect((await mem.req('GET', `/w/${w}/control/data`)).status).toBe(403);
    expect((await other.req('GET', `/w/${w}/control/data`)).status).toBe(404);
    const { summary } = await owner.ok('GET', `/w/${w}/control/data`);
    expect(summary).toMatchObject({ selfHosted: true, database: { engine: 'PostgreSQL' }, exportIncludesDms: true, canDeleteWorkspace: true });
    expect(JSON.stringify(summary.database)).not.toMatch(/postgres:postgres/); // never the credentials
    expect(summary.counts.members).toBe(2);
    expect(summary.counts.messages).toBeGreaterThanOrEqual(1);
    expect(summary.retention.overrides).toEqual([{ channelId: gen.id, name: 'general', kind: 'public', retentionDays: 'forever' }]);
    expect((await other.ok('GET', `/w/${w2}/control/data`)).summary.retention.overrides).toEqual([]);
  });
});
