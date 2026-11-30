import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { pool } from '../src/db';
import { Client, setup, signup, workspaceWith } from './helpers';

let app: FastifyInstance;
beforeAll(async () => {
  app = await setup();
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

function multipart(name: string, type: string, content: Buffer | string) {
  const boundary = '----huddlepeople';
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { payload: Buffer.concat([head, Buffer.from(content), tail]), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
async function upload(c: Client, url: string, name: string, type: string, content: Buffer | string) {
  const mp = multipart(name, type, content);
  return app.inject({ method: 'POST', url: `/api${url}`, payload: mp.payload, headers: { ...mp.headers, authorization: `Bearer ${c.token}` } });
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const channelNamed = async (c: Client, w: string, name: string) => (await c.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === name);

describe('user groups', () => {
  it('admins manage groups; members can when the policy allows; guests never', async () => {
    const owner = await signup(app, 'own@grp.test', 'Owner');
    const mem = await signup(app, 'mem@grp.test', 'Mem');
    const guest = await signup(app, 'guest@grp.test', 'Guest');
    const w = await workspaceWith(app, owner, [mem]);
    const gen = await channelNamed(owner, w, 'general');
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [gen.id] });
    await guest.ok('POST', `/invites/${invite.token}/accept`);

    expect((await mem.req('POST', `/w/${w}/groups`, { handle: 'design', name: 'Design' })).status).toBe(403);
    const { group } = await owner.ok('POST', `/w/${w}/groups`, { handle: '@Design', name: 'Design team', memberIds: [mem.userId] });
    expect(group.handle).toBe('design');
    expect(group.memberIds).toEqual([mem.userId]);
    expect((await owner.req('POST', `/w/${w}/groups`, { handle: 'design', name: 'Dup' })).status).toBe(409);
    expect((await owner.req('POST', `/w/${w}/groups`, { handle: 'here', name: 'Nope' })).status).toBe(400);

    await owner.ok('PATCH', `/w/${w}`, { settings: { whoCanManageUserGroups: 'everyone' } });
    expect((await mem.ok('POST', `/w/${w}/groups`, { handle: 'eng', name: 'Engineering' })).group.handle).toBe('eng');
    expect((await guest.req('POST', `/w/${w}/groups`, { handle: 'g', name: 'G' })).status).toBe(403);
    // Everyone can list groups (so they can mention them).
    expect((await guest.ok('GET', `/w/${w}/groups`)).groups.map((g: any) => g.handle)).toEqual(['design', 'eng']);
    await owner.ok('DELETE', `/w/${w}/groups/${group.id}`);
    expect((await owner.ok('GET', `/w/${w}/groups`)).groups).toHaveLength(1);
    const audit = (await owner.ok('GET', `/w/${w}/audit-log`)).entries.map((e: any) => e.action);
    expect(audit).toEqual(expect.arrayContaining(['group.created', 'group.deleted']));
  });

  it('members join default channels, and group mentions count as mentions', async () => {
    const owner = await signup(app, 'o@gm.test', 'Owner');
    const ana = await signup(app, 'ana@gm.test', 'Ana');
    const bo = await signup(app, 'bo@gm.test', 'Bo');
    const w = await workspaceWith(app, owner, [ana, bo]);
    const { channel: design } = await owner.ok('POST', `/w/${w}/channels`, { name: 'design', kind: 'public' });
    const { channel: secret } = await owner.ok('POST', `/w/${w}/channels`, { name: 'secret', kind: 'private' });
    // Private default channels are fine when the editor is in them; a stranger's private channel is not.
    const { channel: other } = await ana.ok('POST', `/w/${w}/channels`, { name: 'anas-private', kind: 'private' });
    expect((await owner.req('POST', `/w/${w}/groups`, { handle: 'x', name: 'X', defaultChannelIds: [other.id] })).status).toBe(400);

    const { group } = await owner.ok('POST', `/w/${w}/groups`, { handle: 'design', name: 'Design', memberIds: [ana.userId], defaultChannelIds: [design.id, secret.id] });
    expect((await ana.ok('GET', `/w/${w}/channels`)).channels.map((c: any) => c.name)).toEqual(expect.arrayContaining(['design', 'secret']));
    // Adding a member later joins them too.
    await owner.ok('PATCH', `/w/${w}/groups/${group.id}`, { memberIds: [ana.userId, bo.userId] });
    expect((await bo.ok('GET', `/w/${w}/channels`)).channels.map((c: any) => c.name)).toEqual(expect.arrayContaining(['design', 'secret']));

    const gen = await channelNamed(owner, w, 'general');
    const { message } = await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: `hey <@&${group.id}> please review` });
    expect(message.mentions.sort()).toEqual([ana.userId, bo.userId].sort());
    const side = await channelNamed(ana, w, 'general');
    expect(side.mentionCount).toBe(1);
    const act = (await ana.ok('GET', `/w/${w}/activity`)).items;
    expect(act[0]).toMatchObject({ kind: 'mention', message: { id: message.id } });
    // Editing the group mention away removes the mention.
    const edited = (await owner.ok('PATCH', `/w/${w}/messages/${message.id}`, { body: 'never mind' })).message;
    expect(edited.mentions).toEqual([]);
    expect((await channelNamed(ana, w, 'general')).mentionCount).toBe(0);
  });

  it("a group id from another workspace doesn't resolve", async () => {
    const a = await signup(app, 'a@gx.test');
    const b = await signup(app, 'b@gx.test');
    const wa = await workspaceWith(app, a);
    const wb = await workspaceWith(app, b);
    const { group } = await b.ok('POST', `/w/${wb}/groups`, { handle: 'team', name: 'Team', memberIds: [b.userId] });
    const gen = await channelNamed(a, wa, 'general');
    const { message } = await a.ok('POST', `/w/${wa}/channels/${gen.id}/messages`, { body: `<@&${group.id}>` });
    expect(message.mentions).toEqual([]);
    expect((await a.req('PATCH', `/w/${wa}/groups/${group.id}`, { name: 'hijack' })).status).toBe(404);
    expect((await a.req('PATCH', `/w/${wb}/groups/${group.id}`, { name: 'hijack' })).status).toBe(404);
  });
});

describe('sidebar sections & stars', () => {
  it('creates, reorders, stars, moves and syncs prefs', async () => {
    const a = await signup(app, 'a@sb.test');
    const b = await signup(app, 'b@sb.test');
    const w = await workspaceWith(app, a, [b]);
    const gen = await channelNamed(a, w, 'general');
    const s1 = (await a.ok('POST', `/w/${w}/sidebar/sections`, { name: 'Projects' })).section;
    const s2 = (await a.ok('POST', `/w/${w}/sidebar/sections`, { name: 'Social' })).section;
    await a.ok('PUT', `/w/${w}/sidebar/sections/order`, { ids: [s2.id, s1.id] });
    await a.ok('PATCH', `/w/${w}/sidebar/sections/${s1.id}`, { name: 'Work', collapsed: true });
    await a.ok('PUT', `/w/${w}/sidebar/channels/${gen.id}`, { sectionId: s1.id });
    await a.ok('PUT', `/w/${w}/sidebar/channels/${gen.id}`, { starred: true });
    await a.ok('PATCH', `/w/${w}/sidebar/prefs`, { sort: 'recent', unreadsOnly: true, collapsed: ['dms'] });
    await a.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'hi' });
    const { sidebar } = await a.ok('GET', `/w/${w}/sidebar`);
    expect(sidebar.sections.map((s: any) => [s.name, s.collapsed])).toEqual([
      ['Social', false],
      ['Work', true],
    ]);
    expect(sidebar.items).toEqual([{ channelId: gen.id, sectionId: s1.id, starred: true }]);
    expect(sidebar).toMatchObject({ sort: 'recent', unreadsOnly: true, collapsed: ['dms'] });
    expect(sidebar.lastActivity[gen.id]).toBeTruthy();

    // b sees none of it and can't touch a's sections.
    expect((await b.ok('GET', `/w/${w}/sidebar`)).sidebar).toMatchObject({ sections: [], items: [], sort: 'alpha' });
    expect((await b.req('PATCH', `/w/${w}/sidebar/sections/${s1.id}`, { name: 'x' })).status).toBe(404);
    expect((await b.req('PUT', `/w/${w}/sidebar/channels/${gen.id}`, { sectionId: s1.id })).status).toBe(404);
    // Can't file a channel you're not in.
    const { channel: priv } = await a.ok('POST', `/w/${w}/channels`, { name: 'priv', kind: 'private' });
    expect((await b.req('PUT', `/w/${w}/sidebar/channels/${priv.id}`, { starred: true })).status).toBe(404);

    // Deleting a section returns its channels to the default sections.
    await a.ok('DELETE', `/w/${w}/sidebar/sections/${s1.id}`);
    expect((await a.ok('GET', `/w/${w}/sidebar`)).sidebar.items).toEqual([{ channelId: gen.id, sectionId: null, starred: true }]);
  });
});

describe('profiles', () => {
  it('updates pronouns/phone/timezone and validates them', async () => {
    const a = await signup(app, 'a@prof.test', 'Ada');
    const b = await signup(app, 'b@prof.test', 'Bob');
    const w = await workspaceWith(app, a, [b]);
    const { user } = await a.ok('PATCH', '/me/profile', { pronouns: 'she/her', phone: '+44 20 7946 0000', timezone: 'Europe/London' });
    expect(user).toMatchObject({ pronouns: 'she/her', phone: '+44 20 7946 0000', timezone: 'Europe/London' });
    expect((await a.req('PATCH', '/me/profile', { timezone: 'Mars/Base' })).status).toBe(400);
    expect((await a.req('PATCH', '/me/profile', { phone: '<script>' })).status).toBe(400);
    const m = (await b.ok('GET', `/w/${w}/members`)).members.find((x: any) => x.userId === a.userId);
    expect(m).toMatchObject({ pronouns: 'she/her', timezone: 'Europe/London' });
  });

  it('uploads a photo (images ≤2MB only) visible to workspace-mates only', async () => {
    const a = await signup(app, 'a@av.test');
    const b = await signup(app, 'b@av.test');
    const out = await signup(app, 'out@av.test');
    await workspaceWith(app, a, [b]);
    await workspaceWith(app, out);
    expect((await upload(a, '/me/avatar', 'x.png', 'image/png', '<svg onload=alert(1)>')).statusCode).toBe(400);
    expect((await upload(a, '/me/avatar', 'big.png', 'image/png', Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]))).statusCode).toBe(400);
    const ok = await upload(a, '/me/avatar', 'me.png', 'image/png', PNG);
    expect(ok.statusCode).toBe(200);
    const url: string = ok.json().user.avatarUrl;
    expect(url).toMatch(new RegExp(`^/api/avatars/${a.userId}\\?v=`));
    const get = (c: Client) => app.inject({ url: `${url}`, headers: { authorization: `Bearer ${c.token}` } });
    const mine = await get(b);
    expect(mine.statusCode).toBe(200);
    expect(mine.headers['content-type']).toBe('image/png');
    expect(mine.headers['x-content-type-options']).toBe('nosniff');
    expect((await get(out)).statusCode).toBe(404);
    expect((await app.inject({ url })).statusCode).toBe(401);
    await a.ok('DELETE', '/me/avatar');
    expect((await get(b)).statusCode).toBe(404);
  });
});

describe('search with modifiers', () => {
  it('filters by person, channel, attachments, saved, dates and DMs — only what you can see', async () => {
    const ada = await signup(app, 'ada@srch.test', 'Ada Lovelace');
    const bob = await signup(app, 'bob@srch.test', 'Bob Builder');
    const out = await signup(app, 'out@srch.test', 'Outsider');
    const w = await workspaceWith(app, ada, [bob]);
    const wo = await workspaceWith(app, out);
    const gen = await channelNamed(ada, w, 'general');
    const rnd = await channelNamed(ada, w, 'random');
    const { channel: priv } = await ada.ok('POST', `/w/${w}/channels`, { name: 'secret-plans', kind: 'private' });
    const post = async (c: Client, cid: string, body: string, extra: object = {}) => (await c.ok('POST', `/w/${w}/channels/${cid}/messages`, { body, ...extra })).message;

    const m1 = await post(ada, gen.id, 'rocket launch on friday');
    const m2 = await post(bob, gen.id, 'launch checklist https://example.com/list');
    const m3 = await post(bob, rnd.id, 'launch party snacks');
    await post(ada, priv.id, 'secret launch date');
    const att = (await upload(bob, `/w/${w}/files`, 'plan.pdf', 'application/pdf', 'pdf!')).json().attachment;
    const m4 = await post(bob, gen.id, 'launch plan attached', { attachmentIds: [att.id] });
    const { channel: dm } = await bob.ok('POST', `/w/${w}/dms`, { userIds: [ada.userId] });
    const m5 = await post(bob, dm.id, 'launch question for you');
    await pool.query(`UPDATE messages SET created_at = '2026-01-15T12:00:00Z' WHERE id=$1`, [m3.id]);
    await ada.ok('POST', `/w/${w}/messages/${m1.id}/save`);
    await bob.ok('POST', `/w/${w}/messages/${m2.id}/reactions`, { emoji: '👍' });
    await out.ok('POST', `/w/${wo}/channels/${(await channelNamed(out, wo, 'general')).id}/messages`, { body: 'launch elsewhere' });

    const ids = async (c: Client, q: string) => (await c.ok('GET', `/w/${w}/search/messages?q=${encodeURIComponent(q)}`)).results.map((r: any) => r.message.id).sort();
    const sorted = (...xs: any[]) => xs.map((x) => x.id).sort();
    expect(await ids(bob, 'launch')).toEqual(sorted(m1, m2, m3, m4, m5)); // not the private channel
    expect(await ids(bob, 'launch from:@ada')).toEqual(sorted(m1));
    expect(await ids(bob, 'from:"Bob Builder" in:#random')).toEqual(sorted(m3));
    expect(await ids(bob, 'launch has:link')).toEqual(sorted(m2));
    expect(await ids(bob, 'has:file')).toEqual(sorted(m4));
    expect(await ids(bob, 'has:reaction')).toEqual(sorted(m2));
    expect(await ids(ada, 'is:saved')).toEqual(sorted(m1));
    expect(await ids(bob, 'is:saved')).toEqual([]);
    expect(await ids(bob, 'launch before:2026-02-01')).toEqual(sorted(m3));
    expect(await ids(bob, 'launch during:2026-01')).toEqual(sorted(m3));
    expect(await ids(bob, 'launch on:2026-01-15')).toEqual(sorted(m3));
    expect(await ids(bob, 'launch after:2026-01-15')).toEqual(sorted(m1, m2, m4, m5));
    expect(await ids(ada, 'to:me')).toEqual(sorted(m5));
    expect(await ids(ada, 'with:@bob')).toEqual(sorted(m5));
    expect(await ids(ada, 'in:@bob')).toEqual(sorted(m5));
    expect(await ids(ada, 'launch in:#secret-plans')).toHaveLength(1);
    expect(await ids(bob, 'launch in:#secret-plans')).toEqual([]);
    expect(await ids(bob, 'from:@nobody')).toEqual([]);
    const r = await bob.ok('GET', `/w/${w}/search/messages?q=${encodeURIComponent('launch has:cats')}`);
    expect(r.invalid).toEqual(['has:cats']);
    expect(r.terms).toEqual(['launch']);
    // Outsider sees nothing from this workspace, even using its id.
    expect((await out.req('GET', `/w/${w}/search/messages?q=launch`)).status).toBe(404);
    expect((await out.ok('GET', `/w/${wo}/search/messages?q=launch`)).results).toHaveLength(1);

    const files = (await bob.ok('GET', `/w/${w}/search/files?q=plan`)).files;
    expect(files.map((f: any) => f.attachment.id)).toEqual([att.id]);
    expect((await bob.ok('GET', `/w/${w}/search/files?q=${encodeURIComponent('from:@ada')}`)).files).toEqual([]);
    const chans = (await bob.ok('GET', `/w/${w}/search/channels?q=secret`)).channels;
    expect(chans).toEqual([]);
    expect((await ada.ok('GET', `/w/${w}/search/channels?q=secret`)).channels.map((c: any) => c.name)).toEqual(['secret-plans']);
    expect((await bob.ok('GET', `/w/${w}/search/people?q=love`)).members.map((m: any) => m.displayName)).toEqual(['Ada Lovelace']);
  });
});

describe('files browser', () => {
  it('lists visible files, filters, and lets uploaders or admins delete', async () => {
    const owner = await signup(app, 'o@fb.test', 'Owner');
    const mem = await signup(app, 'm@fb.test', 'Mem');
    const other = await signup(app, 'x@fb.test', 'Other');
    const out = await signup(app, 'out@fb.test', 'Out');
    const w = await workspaceWith(app, owner, [mem, other]);
    await workspaceWith(app, out);
    const gen = await channelNamed(owner, w, 'general');
    const { channel: priv } = await owner.ok('POST', `/w/${w}/channels`, { name: 'priv', kind: 'private' });
    const up = async (c: Client, name: string, type: string, content: Buffer | string = 'data') => (await upload(c, `/w/${w}/files`, name, type, content)).json().attachment;
    const pdf = await up(mem, 'report.pdf', 'application/pdf');
    const img = await up(mem, 'pic.png', 'image/png', PNG);
    const doc = await up(owner, 'notes.txt', 'text/plain');
    const hidden = await up(owner, 'hidden.pdf', 'application/pdf');
    const { message: withText } = await mem.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'see attached', attachmentIds: [pdf.id] });
    const { message: onlyImg } = await mem.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: '', attachmentIds: [img.id] });
    await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: '', attachmentIds: [doc.id] });
    await owner.ok('POST', `/w/${w}/channels/${priv.id}/messages`, { body: '', attachmentIds: [hidden.id] });

    const list = async (c: Client, qs = '') => (await c.ok('GET', `/w/${w}/files${qs}`)).files.map((f: any) => f.attachment.filename).sort();
    expect(await list(mem)).toEqual(['notes.txt', 'pic.png', 'report.pdf']);
    expect(await list(owner)).toEqual(['hidden.pdf', 'notes.txt', 'pic.png', 'report.pdf']);
    expect(await list(mem, '?scope=mine')).toEqual(['pic.png', 'report.pdf']);
    expect(await list(mem, '?type=images')).toEqual(['pic.png']);
    expect(await list(mem, '?type=pdfs')).toEqual(['report.pdf']);
    expect(await list(mem, '?type=docs')).toEqual(['notes.txt']);
    expect(await list(mem, '?q=rep')).toEqual(['report.pdf']);
    expect(await list(mem, `?channelId=${priv.id}`)).toEqual([]);
    expect((await out.req('GET', `/w/${w}/files`)).status).toBe(404);

    // Other members can't delete; outsiders and non-viewers get 404.
    expect((await other.req('DELETE', `/w/${w}/files/${pdf.id}`)).status).toBe(403);
    expect((await mem.req('DELETE', `/w/${w}/files/${hidden.id}`)).status).toBe(404);
    // Uploader deletes: the message keeps its text but loses the file.
    await mem.ok('DELETE', `/w/${w}/files/${pdf.id}`);
    const msgs = (await mem.ok('GET', `/w/${w}/channels/${gen.id}/messages`)).messages;
    expect(msgs.find((m: any) => m.id === withText.id).attachments).toEqual([]);
    // Admin deletes someone else's image-only message: the message goes too, and it's audited.
    await owner.ok('DELETE', `/w/${w}/files/${img.id}`);
    expect((await mem.ok('GET', `/w/${w}/channels/${gen.id}/messages`)).messages.some((m: any) => m.id === onlyImg.id)).toBe(false);
    expect((await owner.ok('GET', `/w/${w}/audit-log`)).entries[0].action).toBe('file.deleted_by_admin');
    expect((await app.inject({ url: `${img.url}`, headers: { authorization: `Bearer ${owner.token}` } })).statusCode).toBe(404);
  });
});
