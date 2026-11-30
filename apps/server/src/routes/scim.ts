import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { emailDomainOf, groupHandleProblem, isReservedEmail, normalizeGroupHandle, RESERVED_EMAIL_DOMAIN, scimBaseUrl, SCIM_SCHEMAS, SCIM_TOKEN_PREFIX } from '@huddle/shared';
import { config } from '../config';
import { one, pool, q, tx, type Queryable } from '../db';
import { HttpError } from '../lib/errors';
import { hit, type Limit } from '../lib/ratelimit';
import { sha256 } from '../lib/totp';
import { audit } from '../lib/audit';
import { addChannelMembers, addWorkspaceMember } from '../lib/tenant';
import { emitMember } from '../lib/control';
import { revokeWorkspaceSessions } from '../lib/harden';
import { emit, kickFromWorkspace, rooms } from '../realtime';
import { GROUP_SELECT, toGroup } from '../lib/groups';
import { toChannel } from '../lib/serialize';
import { confirmEmailFor, createProvisionedUser, verifiedDomain } from '../lib/sso/provision';

/**
 * sso: SCIM 2.0 service provider (RFC 7643 / 7644) per workspace at /scim/v2/<workspaceId>,
 * authenticated with a workspace SCIM bearer token (Admin → Security → Single sign-on; stored as
 * a SHA-256 hash). Users are this workspace's members; Groups are its user groups.
 *
 *  - Only addresses on the workspace's verified domains can be provisioned, so a workspace can
 *    never take over someone else's account.
 *  - active=false (PATCH / PUT) and DELETE deactivate the membership and sign the person out of
 *    this workspace on every device (their account and other workspaces are untouched). Owners
 *    can't be deactivated through SCIM.
 *  - Unknown attributes are accepted and ignored (identity providers send many), unknown filters
 *    are refused with invalidFilter, as the RFC asks.
 */

const UUID = /^[0-9a-f-]{36}$/;
const MAX_COUNT = 200;
const SCIM_LIMIT: Limit = { max: 600, windowMs: 60_000 };
const JSON_TYPE = 'application/scim+json; charset=utf-8';

class ScimError extends Error {
  constructor(public status: number, public detail: string, public scimType?: string) {
    super(detail);
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    scim: { workspaceId: string; tokenId: string } | null;
  }
}

const send = (reply: FastifyReply, status: number, body: unknown) => reply.code(status).type(JSON_TYPE).send(body);
const errorBody = (status: number, detail: string, scimType?: string) => ({ schemas: [SCIM_SCHEMAS.error], status: String(status), ...(scimType ? { scimType } : {}), detail });

const base = (wid: string) => scimBaseUrl(config.apiPublicUrl, wid);
const truthy = (v: unknown) => v === true || (typeof v === 'string' && v.toLowerCase() === 'true');
/** Attribute values as trimmed text, capped (names, ids, addresses — nothing we store is longer). */
const str = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 500) : typeof v === 'number' ? String(v) : '');
const isEmail = (s: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s);

// ---------------------------------------------------------------- filters

interface Cond {
  attr: string;
  value: string | boolean | null;
}

/** `userName eq "a@b.com"`, `externalId eq "x" and active eq true`, `emails[type eq "work"].value eq "…"`. Only eq. */
export function parseFilter(filter: string | undefined): Cond[] {
  if (!filter?.trim()) return [];
  const out: Cond[] = [];
  let rest = filter.trim();
  const re = /^([A-Za-z][\w:.-]*(?:\[[^\]]*\])?(?:\.[A-Za-z]\w*)?)\s+eq\s+("((?:[^"\\]|\\.)*)"|true|false|null)\s*/i;
  for (;;) {
    const m = re.exec(rest);
    if (!m) throw new ScimError(400, `Unsupported filter: ${filter.slice(0, 200)}. Use attribute eq "value".`, 'invalidFilter');
    const raw = m[2].toLowerCase();
    out.push({ attr: m[1].toLowerCase().replace(/\[type eq "work"\]/, ''), value: m[3] !== undefined ? JSON.parse(`"${m[3]}"`) : raw === 'null' ? null : raw === 'true' });
    rest = rest.slice(m[0].length);
    if (!rest) break;
    const and = /^and\s+/i.exec(rest);
    if (!and) throw new ScimError(400, 'Only "and" is supported between filter expressions', 'invalidFilter');
    rest = rest.slice(and[0].length);
  }
  return out;
}

function paging(qy: Record<string, string | undefined>) {
  const startIndex = Math.max(1, Math.floor(Number(qy.startIndex ?? 1)) || 1);
  const c = qy.count === undefined ? 100 : Math.floor(Number(qy.count));
  const count = Number.isFinite(c) ? Math.min(MAX_COUNT, Math.max(0, c)) : 100;
  return { startIndex, count };
}

const listResponse = (resources: unknown[], total: number, startIndex: number) => ({
  schemas: [SCIM_SCHEMAS.listResponse],
  totalResults: total,
  startIndex,
  itemsPerPage: resources.length,
  Resources: resources,
});

// ---------------------------------------------------------------- users

const USER_SELECT = `
  SELECT u.id, u.email, u.display_name, u.created_at, wm.role, wm.deactivated_at, wm.joined_at,
         su.external_id, su.user_name, su.given_name, su.family_name, su.created_at AS scim_created, su.updated_at AS scim_updated
  FROM workspace_members wm
  JOIN users u ON u.id = wm.user_id
  LEFT JOIN scim_users su ON su.workspace_id = wm.workspace_id AND su.user_id = wm.user_id
  WHERE wm.workspace_id = $1 AND NOT u.is_bot AND u.email NOT LIKE '%@${RESERVED_EMAIL_DOMAIN}'`;

function toScimUser(wid: string, r: any) {
  const given = r.given_name || '';
  const family = r.family_name || '';
  return {
    schemas: [SCIM_SCHEMAS.user],
    id: r.id,
    ...(r.external_id ? { externalId: r.external_id } : {}),
    userName: r.user_name || r.email,
    name: { givenName: given, familyName: family, formatted: [given, family].filter(Boolean).join(' ') || r.display_name },
    displayName: r.display_name,
    emails: [{ value: r.email, type: 'work', primary: true }],
    active: !r.deactivated_at,
    meta: {
      resourceType: 'User',
      created: new Date(r.scim_created ?? r.joined_at ?? r.created_at).toISOString(),
      lastModified: new Date(r.scim_updated ?? r.joined_at ?? r.created_at).toISOString(),
      location: `${base(wid)}/Users/${r.id}`,
    },
  };
}

async function loadScimUser(wid: string, id: string, db?: Queryable) {
  if (!UUID.test(id)) throw new ScimError(404, 'User not found');
  const r = await one(`${USER_SELECT} AND u.id=$2`, [wid, id], db);
  if (!r) throw new ScimError(404, 'User not found');
  return r;
}

/** What a SCIM request says about a user, normalised. Undefined = not given. */
interface UserPatch {
  userName?: string;
  email?: string;
  givenName?: string;
  familyName?: string;
  displayName?: string;
  externalId?: string | null;
  active?: boolean;
}

function primaryEmail(emails: unknown): string | undefined {
  if (!Array.isArray(emails)) return undefined;
  const list = emails.filter((e) => e && typeof e.value === 'string');
  const pick = list.find((e) => truthy(e.primary)) ?? list.find((e) => e.type === 'work') ?? list[0];
  return pick ? str(pick.value).toLowerCase() : undefined;
}

function userPatchFromResource(b: any): UserPatch {
  const p: UserPatch = {};
  if (b.userName !== undefined) p.userName = str(b.userName);
  const email = primaryEmail(b.emails);
  if (email) p.email = email;
  if (b.name && typeof b.name === 'object') {
    if (b.name.givenName !== undefined) p.givenName = str(b.name.givenName);
    if (b.name.familyName !== undefined) p.familyName = str(b.name.familyName);
  }
  if (b.displayName !== undefined) p.displayName = str(b.displayName);
  if (b.externalId !== undefined) p.externalId = str(b.externalId) || null;
  if (b.active !== undefined) p.active = truthy(b.active);
  return p;
}

/** Apply one PATCH operation (RFC 7644 §3.5.2) to a user patch. Okta and Entra shapes. */
function applyUserOp(p: UserPatch, op: any) {
  const kind = str(op?.op).toLowerCase();
  if (!['add', 'replace', 'remove'].includes(kind)) throw new ScimError(400, `Unsupported PATCH op "${str(op?.op)}"`, 'invalidSyntax');
  // emails[type eq "work"].value → emails.value
  const path = str(op.path).toLowerCase().replace(/\[[^\]]*\]/g, '');
  const v = op.value;
  if (!path) {
    if (kind === 'remove') throw new ScimError(400, 'remove needs a path', 'noTarget');
    if (!v || typeof v !== 'object') throw new ScimError(400, 'PATCH without a path needs an object value', 'invalidValue');
    // Entra sends {"name.givenName": "…"} keys; Okta sends {"active": false}.
    for (const [k, val] of Object.entries(v)) applyUserOp(p, { op: kind, path: k, value: val });
    return;
  }
  const value = kind === 'remove' ? undefined : v;
  switch (path) {
    case 'active':
      if (kind !== 'remove') p.active = truthy(value);
      break;
    case 'username':
      if (kind !== 'remove') p.userName = str(value);
      break;
    case 'displayname':
      p.displayName = str(value);
      break;
    case 'externalid':
      p.externalId = str(value) || null;
      break;
    case 'name.givenname':
      p.givenName = str(value);
      break;
    case 'name.familyname':
      p.familyName = str(value);
      break;
    case 'name':
      if (value && typeof value === 'object') {
        if (value.givenName !== undefined) p.givenName = str(value.givenName);
        if (value.familyName !== undefined) p.familyName = str(value.familyName);
      }
      break;
    case 'emails':
    case 'emails.value': {
      const e = Array.isArray(value) ? primaryEmail(value) : str(value).toLowerCase();
      if (e) p.email = e;
      break;
    }
    default:
      // e.g. title, phoneNumbers, addresses, enterprise extension attributes: accepted, not stored.
      break;
  }
}

/** The address to provision: the primary email, or a userName that is an email. */
function addressFor(p: UserPatch): string {
  const e = p.email || (p.userName && isEmail(p.userName) ? p.userName.toLowerCase() : '');
  if (!e || !isEmail(e)) throw new ScimError(400, 'userName or a primary email must be an email address', 'invalidValue');
  if (isReservedEmail(e)) throw new ScimError(400, 'That email address can’t be used', 'invalidValue');
  return e;
}

async function assertVerified(wid: string, email: string, db?: Queryable) {
  if (!(await verifiedDomain(wid, email, undefined, db)))
    throw new ScimError(400, `${emailDomainOf(email)} isn’t a verified domain of this workspace. Verify it in Admin → Security → Single sign-on.`, 'invalidValue');
}

const displayNameOf = (p: UserPatch, fallback: string) =>
  (p.displayName || [p.givenName, p.familyName].filter(Boolean).join(' ').trim() || fallback).slice(0, 80);

async function setActive(wid: string, uid: string, active: boolean, role: string, c: Queryable) {
  if (!active && role === 'owner') throw new ScimError(400, 'Owners can’t be deactivated through SCIM. Change their role in Huddle first.', 'mutability');
  await q(`UPDATE workspace_members SET deactivated_at=${active ? 'NULL' : 'now()'} WHERE workspace_id=$1 AND user_id=$2`, [wid, uid], c);
  await audit(wid, null, active ? 'member.reactivated' : 'member.deactivated', { type: 'user', id: uid }, { via: 'scim' }, c);
}

/** After a deactivation commits: sign them out of this workspace everywhere and drop live connections. */
async function afterDeactivate(wid: string, uid: string) {
  await revokeWorkspaceSessions(wid, uid);
  const chans = await q(`SELECT channel_id FROM channel_members WHERE workspace_id=$1 AND user_id=$2`, [wid, uid]);
  kickFromWorkspace(uid, wid, chans.map((c) => c.channel_id));
}

/** Update an existing member from a SCIM patch (PUT / PATCH). */
async function updateUser(wid: string, uid: string, p: UserPatch) {
  const before = await loadScimUser(wid, uid);
  const deactivating = p.active === false && !before.deactivated_at;
  const reactivating = p.active === true && !!before.deactivated_at;
  await tx(async (c) => {
    // The workspace controls the account's profile only when the account is on one of its verified domains.
    const owned = !!(await verifiedDomain(wid, before.email, undefined, c));
    const newEmail = p.email || (p.userName && isEmail(p.userName) ? p.userName.toLowerCase() : undefined);
    if (newEmail && newEmail !== before.email) {
      if (!owned) throw new ScimError(400, 'This person’s address isn’t on a verified domain of this workspace, so SCIM can’t change it', 'mutability');
      await assertVerified(wid, newEmail, c);
      if (await one(`SELECT 1 FROM users WHERE email=$1`, [newEmail], c)) throw new ScimError(409, 'Another account already uses that email address', 'uniqueness');
      await q(`UPDATE users SET email=$2, email_verified_at=now() WHERE id=$1`, [uid, newEmail], c);
    }
    if (owned && (p.displayName !== undefined || p.givenName !== undefined || p.familyName !== undefined)) {
      const given = p.givenName ?? before.given_name ?? '';
      const family = p.familyName ?? before.family_name ?? '';
      const name = displayNameOf({ displayName: p.displayName, givenName: given, familyName: family }, before.display_name);
      await q(`UPDATE users SET display_name=$2 WHERE id=$1`, [uid, name], c);
    }
    await q(
      `INSERT INTO scim_users (workspace_id, user_id, external_id, user_name, given_name, family_name) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET
         external_id = CASE WHEN $7 THEN EXCLUDED.external_id ELSE scim_users.external_id END,
         user_name = EXCLUDED.user_name, given_name = EXCLUDED.given_name, family_name = EXCLUDED.family_name, updated_at = now()`,
      [
        wid,
        uid,
        p.externalId ?? before.external_id ?? null,
        p.userName || before.user_name || newEmail || before.email,
        p.givenName ?? before.given_name ?? '',
        p.familyName ?? before.family_name ?? '',
        p.externalId !== undefined,
      ],
      c,
    );
    if (deactivating || reactivating) await setActive(wid, uid, !deactivating, before.role, c);
  });
  if (deactivating) await afterDeactivate(wid, uid);
  await emitMember(wid, uid).catch(() => {});
  return loadScimUser(wid, uid);
}

async function createUser(wid: string, p: UserPatch) {
  const email = addressFor(p);
  await assertVerified(wid, email);
  const active = p.active !== false;
  const r = await tx(async (c) => {
    let user = await one(`SELECT * FROM users WHERE email=$1 FOR UPDATE`, [email], c);
    if (user && (user.is_bot || user.disabled_at)) throw new ScimError(409, 'That account can’t be provisioned', 'uniqueness');
    const member = user ? await one(`SELECT role, deactivated_at FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [wid, user.id], c) : null;
    if (member) throw new ScimError(409, 'A member with that userName already exists', 'uniqueness');
    let created = false;
    if (!user) {
      user = await createProvisionedUser(c, email, displayNameOf(p, email.split('@')[0]));
      created = true;
    } else {
      user = await confirmEmailFor(c, user);
    }
    await addWorkspaceMember(c, wid, user.id, 'member');
    if (!active) await q(`UPDATE workspace_members SET deactivated_at=now() WHERE workspace_id=$1 AND user_id=$2`, [wid, user.id], c);
    await q(
      `INSERT INTO scim_users (workspace_id, user_id, external_id, user_name, given_name, family_name) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET external_id=EXCLUDED.external_id, user_name=EXCLUDED.user_name,
         given_name=EXCLUDED.given_name, family_name=EXCLUDED.family_name, updated_at=now()`,
      [wid, user.id, p.externalId ?? null, p.userName || email, p.givenName ?? '', p.familyName ?? ''],
      c,
    );
    await audit(wid, null, 'scim.user_provisioned', { type: 'user', id: user.id }, { email, created }, c);
    await audit(wid, user.id, 'member.joined', { type: 'user', id: user.id }, { via: 'scim', role: 'member' }, c);
    return user;
  });
  await emitMember(wid, r.id).catch(() => {});
  return loadScimUser(wid, r.id);
}

async function deactivateUser(wid: string, uid: string) {
  const before = await loadScimUser(wid, uid);
  if (!before.deactivated_at) {
    await tx((c) => setActive(wid, uid, false, before.role, c));
    await afterDeactivate(wid, uid);
    await emitMember(wid, uid).catch(() => {});
  }
}

// ---------------------------------------------------------------- groups

function toScimGroup(wid: string, g: any, withMembers = true, names?: Map<string, string>) {
  return {
    schemas: [SCIM_SCHEMAS.group],
    id: g.id,
    displayName: g.name,
    ...(g.external_id ? { externalId: g.external_id } : {}),
    ...(withMembers
      ? { members: (g.member_ids ?? []).map((id: string) => ({ value: id, $ref: `${base(wid)}/Users/${id}`, ...(names?.get(id) ? { display: names.get(id) } : {}) })) }
      : {}),
    meta: {
      resourceType: 'Group',
      created: new Date(g.created_at).toISOString(),
      lastModified: new Date(g.updated_at).toISOString(),
      location: `${base(wid)}/Groups/${g.id}`,
    },
  };
}

const GROUP_ROWS = `
  SELECT g.*, sg.external_id,
    COALESCE((SELECT array_agg(gm.user_id ORDER BY gm.added_at) FROM user_group_members gm WHERE gm.group_id = g.id), '{}') AS member_ids
  FROM user_groups g LEFT JOIN scim_groups sg ON sg.group_id = g.id
  WHERE g.workspace_id = $1`;

async function memberNames(wid: string, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const rows = await q(`SELECT u.id, u.display_name FROM users u JOIN workspace_members wm ON wm.user_id=u.id AND wm.workspace_id=$1 WHERE u.id = ANY($2)`, [wid, ids]);
  return new Map(rows.map((r) => [r.id as string, r.display_name as string]));
}

async function loadScimGroup(wid: string, id: string, db?: Queryable) {
  if (!UUID.test(id)) throw new ScimError(404, 'Group not found');
  const r = await one(`${GROUP_ROWS} AND g.id=$2`, [wid, id], db);
  if (!r) throw new ScimError(404, 'Group not found');
  return r;
}

/** Members (SCIM ids = user ids) that are members of this workspace. Unknown ids are ignored. */
async function validMemberIds(wid: string, ids: string[], db?: Queryable) {
  const clean = [...new Set(ids.filter((i) => UUID.test(i)))];
  if (!clean.length) return [];
  const rows = await q(`SELECT user_id FROM workspace_members WHERE workspace_id=$1 AND user_id = ANY($2)`, [wid, clean], db);
  return rows.map((r) => r.user_id as string);
}

async function uniqueHandle(wid: string, displayName: string, db: Queryable, exceptId?: string) {
  let h = normalizeGroupHandle(displayName) || 'group';
  if (groupHandleProblem(h)) h = normalizeGroupHandle(`g-${h}`) || 'group';
  for (let i = 1; i < 1000; i++) {
    const cand = i === 1 ? h : `${h.slice(0, 26)}-${i}`;
    const taken = await one(`SELECT 1 FROM user_groups WHERE workspace_id=$1 AND handle=$2 AND ($3::uuid IS NULL OR id<>$3)`, [wid, cand, exceptId ?? null], db);
    if (!taken && !groupHandleProblem(cand)) return cand;
  }
  throw new ScimError(409, 'Could not find a free handle for this group', 'uniqueness');
}

const memberValues = (v: unknown): string[] => (Array.isArray(v) ? v : v ? [v] : []).map((m: any) => str(m?.value ?? m)).filter(Boolean);

/** Set a group's members to `ids` (diffed), and put new members in its default channels. */
async function setGroupMembers(wid: string, gid: string, ids: string[], c: Queryable) {
  await q(`DELETE FROM user_group_members WHERE group_id=$1 AND NOT (user_id = ANY($2))`, [gid, ids], c);
  for (const u of ids) await q(`INSERT INTO user_group_members (group_id, user_id, workspace_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [gid, u, wid], c);
}

async function afterGroupChange(wid: string, gid: string, before: string[]) {
  const row = await one(`${GROUP_SELECT} WHERE g.id=$1 AND g.workspace_id=$2`, [gid, wid]);
  if (!row) return;
  const group = toGroup(row);
  const added = group.memberIds.filter((u) => !before.includes(u));
  for (const cid of group.defaultChannelIds) {
    const joined = await addChannelMembers(pool, wid, cid, added);
    if (!joined.length) continue;
    const ch = toChannel(await one(`SELECT * FROM channels WHERE id=$1`, [cid]));
    for (const u of joined) emit()?.to(rooms.user(u)).emit('channel.upserted', { channel: ch });
  }
  emit()?.to(rooms.ws(wid)).emit('group.upserted', { group });
}

// ---------------------------------------------------------------- discovery documents

function serviceProviderConfig(wid: string) {
  return {
    schemas: [SCIM_SCHEMAS.serviceProviderConfig],
    documentationUri: `${config.appUrl}/developers`,
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: MAX_COUNT },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [
      { type: 'oauthbearertoken', name: 'OAuth Bearer Token', description: 'A SCIM token from Admin → Security → Single sign-on', primary: true },
    ],
    meta: { resourceType: 'ServiceProviderConfig', location: `${base(wid)}/ServiceProviderConfig` },
  };
}

function resourceTypes(wid: string) {
  return [
    {
      schemas: [SCIM_SCHEMAS.resourceType],
      id: 'User',
      name: 'User',
      endpoint: '/Users',
      description: 'Workspace members',
      schema: SCIM_SCHEMAS.user,
      schemaExtensions: [],
      meta: { resourceType: 'ResourceType', location: `${base(wid)}/ResourceTypes/User` },
    },
    {
      schemas: [SCIM_SCHEMAS.resourceType],
      id: 'Group',
      name: 'Group',
      endpoint: '/Groups',
      description: 'User groups (@handles)',
      schema: SCIM_SCHEMAS.group,
      schemaExtensions: [],
      meta: { resourceType: 'ResourceType', location: `${base(wid)}/ResourceTypes/Group` },
    },
  ];
}

const attr = (name: string, o: Record<string, unknown> = {}) => ({
  name,
  type: 'string',
  multiValued: false,
  required: false,
  caseExact: false,
  mutability: 'readWrite',
  returned: 'default',
  uniqueness: 'none',
  ...o,
});

function schemas(wid: string) {
  return [
    {
      schemas: [SCIM_SCHEMAS.schema],
      id: SCIM_SCHEMAS.user,
      name: 'User',
      description: 'Workspace member',
      attributes: [
        attr('userName', { required: true, uniqueness: 'server' }),
        attr('name', { type: 'complex', subAttributes: [attr('givenName'), attr('familyName'), attr('formatted', { mutability: 'readOnly' })] }),
        attr('displayName'),
        attr('emails', { type: 'complex', multiValued: true, subAttributes: [attr('value'), attr('type'), attr('primary', { type: 'boolean' })] }),
        attr('active', { type: 'boolean' }),
        attr('externalId', { caseExact: true }),
      ],
      meta: { resourceType: 'Schema', location: `${base(wid)}/Schemas/${SCIM_SCHEMAS.user}` },
    },
    {
      schemas: [SCIM_SCHEMAS.schema],
      id: SCIM_SCHEMAS.group,
      name: 'Group',
      description: 'User group',
      attributes: [
        attr('displayName', { required: true }),
        attr('members', { type: 'complex', multiValued: true, subAttributes: [attr('value', { mutability: 'immutable' }), attr('display', { mutability: 'readOnly' })] }),
        attr('externalId', { caseExact: true }),
      ],
      meta: { resourceType: 'Schema', location: `${base(wid)}/Schemas/${SCIM_SCHEMAS.group}` },
    },
  ];
}

// ---------------------------------------------------------------- routes

function bodyOf(req: FastifyRequest): any {
  const b = req.body;
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new ScimError(400, 'Send a JSON object', 'invalidSyntax');
  return b;
}

function patchOps(b: any): any[] {
  const ops = b.Operations ?? b.operations;
  if (!Array.isArray(ops) || !ops.length || ops.length > 1000) throw new ScimError(400, 'PATCH needs Operations', 'invalidSyntax');
  return ops;
}

export async function scimRoutes(app: FastifyInstance) {
  app.decorateRequest('scim', null);
  app.addContentTypeParser(['application/scim+json', 'application/json'], { parseAs: 'string', bodyLimit: 1024 * 1024 }, (_req, body, done) => {
    if (!body) return done(null, undefined);
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(new ScimError(400, 'The request body isn’t valid JSON', 'invalidSyntax'), undefined);
    }
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof ScimError) return send(reply, err.status, errorBody(err.status, err.detail, err.scimType));
    if (err instanceof HttpError) return send(reply, err.status, errorBody(err.status, err.message));
    if (err?.statusCode && err.statusCode < 500) return send(reply, err.statusCode, errorBody(err.statusCode, err.message));
    if (err?.code === '22P02') return send(reply, 404, errorBody(404, 'Not found'));
    req.log?.error?.(err);
    return send(reply, 500, errorBody(500, 'Something went wrong'));
  });
  app.setNotFoundHandler((_req, reply) => send(reply, 404, errorBody(404, 'Not found')));

  app.addHook('onRequest', async (req) => {
    const { wid } = req.params as { wid: string };
    const h = req.headers.authorization ?? '';
    const token = /^Bearer\s+(.+)$/i.exec(h)?.[1]?.trim() ?? '';
    if (!UUID.test(wid ?? '') || !token.startsWith(SCIM_TOKEN_PREFIX)) throw new ScimError(401, 'A valid SCIM bearer token is required');
    const t = await one(
      `SELECT t.id, t.last_used_at, w.suspended_at FROM scim_tokens t JOIN workspaces w ON w.id=t.workspace_id
       WHERE t.token_hash=$1 AND t.workspace_id=$2 AND t.revoked_at IS NULL`,
      [sha256(token), wid],
    );
    if (!t) throw new ScimError(401, 'A valid SCIM bearer token is required');
    if (t.suspended_at) throw new ScimError(403, 'This workspace is suspended');
    try {
      await hit(`scim:${t.id}`, SCIM_LIMIT);
    } catch {
      throw new ScimError(429, 'Too many requests. Slow down and retry.');
    }
    req.scim = { workspaceId: wid, tokenId: t.id };
    if (!t.last_used_at || Date.now() - new Date(t.last_used_at).getTime() > 60_000) q(`UPDATE scim_tokens SET last_used_at=now() WHERE id=$1`, [t.id]).catch(() => {});
  });

  // Last-sync status for Admin (best effort).
  app.addHook('onResponse', async (req, reply) => {
    if (!req.scim) return;
    const resource = (req.routeOptions?.url ?? '').split('/').filter(Boolean).slice(3, 4)[0] ?? '';
    const op = `${req.method} ${resource}`.trim();
    const failed = reply.statusCode >= 400 && reply.statusCode !== 404 && reply.statusCode !== 409;
    q(
      `INSERT INTO sso_settings (workspace_id, scim_last_request_at, scim_last_operation, scim_last_error, scim_last_error_at)
       VALUES ($1, now(), $2, $3, CASE WHEN $3::text IS NULL THEN NULL ELSE now() END)
       ON CONFLICT (workspace_id) DO UPDATE SET scim_last_request_at=now(), scim_last_operation=EXCLUDED.scim_last_operation,
         scim_last_error = CASE WHEN $3::text IS NULL THEN sso_settings.scim_last_error ELSE $3 END,
         scim_last_error_at = CASE WHEN $3::text IS NULL THEN sso_settings.scim_last_error_at ELSE now() END`,
      [req.scim.workspaceId, op, failed ? `${op} answered ${reply.statusCode}` : null],
    ).catch(() => {});
  });

  const wid = (req: FastifyRequest) => req.scim!.workspaceId;

  // ---- discovery
  app.get('/ServiceProviderConfig', async (req, reply) => send(reply, 200, serviceProviderConfig(wid(req))));
  app.get('/ResourceTypes', async (req, reply) => {
    const list = resourceTypes(wid(req));
    return send(reply, 200, listResponse(list, list.length, 1));
  });
  app.get('/ResourceTypes/:name', async (req, reply) => {
    const r = resourceTypes(wid(req)).find((x) => x.id === (req.params as any).name);
    if (!r) throw new ScimError(404, 'Resource type not found');
    return send(reply, 200, r);
  });
  app.get('/Schemas', async (req, reply) => {
    const list = schemas(wid(req));
    return send(reply, 200, listResponse(list, list.length, 1));
  });
  app.get('/Schemas/:id', async (req, reply) => {
    const s = schemas(wid(req)).find((x) => x.id === (req.params as any).id);
    if (!s) throw new ScimError(404, 'Schema not found');
    return send(reply, 200, s);
  });

  // ---- Users
  app.get('/Users', async (req, reply) => {
    const w = wid(req);
    const qy = req.query as Record<string, string | undefined>;
    const { startIndex, count } = paging(qy);
    const where: string[] = [];
    const params: unknown[] = [w];
    for (const c of parseFilter(qy.filter)) {
      const v = c.value;
      if (c.attr === 'username') {
        params.push(String(v ?? '').toLowerCase());
        where.push(`(lower(COALESCE(su.user_name, u.email)) = $${params.length} OR lower(u.email) = $${params.length})`);
      } else if (c.attr === 'externalid') {
        params.push(String(v ?? ''));
        where.push(`su.external_id = $${params.length}`);
      } else if (c.attr === 'id') {
        if (!UUID.test(String(v))) where.push('false');
        else (params.push(String(v)), where.push(`u.id = $${params.length}`));
      } else if (c.attr === 'emails.value' || c.attr === 'emails') {
        params.push(String(v ?? '').toLowerCase());
        where.push(`lower(u.email) = $${params.length}`);
      } else if (c.attr === 'active') {
        where.push(v === true ? 'wm.deactivated_at IS NULL' : 'wm.deactivated_at IS NOT NULL');
      } else if (c.attr === 'displayname') {
        params.push(String(v ?? ''));
        where.push(`u.display_name = $${params.length}`);
      } else throw new ScimError(400, `Filtering on ${c.attr} isn’t supported`, 'invalidFilter');
    }
    const sql = `${USER_SELECT}${where.length ? ` AND ${where.join(' AND ')}` : ''}`;
    const total = await one(`SELECT count(*)::int AS n FROM (${sql}) x`, params);
    const rows = count ? await q(`${sql} ORDER BY u.created_at, u.id LIMIT ${count} OFFSET ${startIndex - 1}`, params) : [];
    return send(reply, 200, listResponse(rows.map((r) => toScimUser(w, r)), total.n, startIndex));
  });

  app.get('/Users/:id', async (req, reply) => send(reply, 200, toScimUser(wid(req), await loadScimUser(wid(req), (req.params as any).id))));

  app.post('/Users', async (req, reply) => {
    const r = await createUser(wid(req), userPatchFromResource(bodyOf(req)));
    return send(reply.header('Location', `${base(wid(req))}/Users/${r.id}`), 201, toScimUser(wid(req), r));
  });

  app.put('/Users/:id', async (req, reply) => {
    const w = wid(req);
    const b = bodyOf(req);
    const p = userPatchFromResource(b);
    // PUT replaces: attributes left out are cleared (active defaults to true).
    p.givenName ??= '';
    p.familyName ??= '';
    if (p.active === undefined) p.active = true;
    if (b.externalId === undefined) p.externalId = null;
    const r = await updateUser(w, (req.params as any).id, p);
    await audit(w, null, 'scim.user_updated', { type: 'user', id: r.id }, { via: 'PUT' });
    return send(reply, 200, toScimUser(w, r));
  });

  app.patch('/Users/:id', async (req, reply) => {
    const w = wid(req);
    const p: UserPatch = {};
    for (const op of patchOps(bodyOf(req))) applyUserOp(p, op);
    const r = await updateUser(w, (req.params as any).id, p);
    await audit(w, null, 'scim.user_updated', { type: 'user', id: r.id }, { via: 'PATCH', fields: Object.keys(p) });
    return send(reply, 200, toScimUser(w, r));
  });

  /** DELETE deactivates (history and messages stay); the person shows as active=false afterwards. */
  app.delete('/Users/:id', async (req, reply) => {
    const w = wid(req);
    const { id } = req.params as { id: string };
    await deactivateUser(w, id);
    await q(`DELETE FROM scim_users WHERE workspace_id=$1 AND user_id=$2`, [w, id]);
    await q(`DELETE FROM user_group_members WHERE workspace_id=$1 AND user_id=$2`, [w, id]);
    await audit(w, null, 'scim.user_deleted', { type: 'user', id });
    return reply.code(204).send();
  });

  // ---- Groups
  app.get('/Groups', async (req, reply) => {
    const w = wid(req);
    const qy = req.query as Record<string, string | undefined>;
    const { startIndex, count } = paging(qy);
    const where: string[] = [];
    const params: unknown[] = [w];
    for (const c of parseFilter(qy.filter)) {
      if (c.attr === 'displayname') {
        params.push(String(c.value ?? ''));
        where.push(`lower(g.name) = lower($${params.length})`);
      } else if (c.attr === 'externalid') {
        params.push(String(c.value ?? ''));
        where.push(`sg.external_id = $${params.length}`);
      } else if (c.attr === 'id') {
        if (!UUID.test(String(c.value))) where.push('false');
        else (params.push(String(c.value)), where.push(`g.id = $${params.length}`));
      } else throw new ScimError(400, `Filtering on ${c.attr} isn’t supported`, 'invalidFilter');
    }
    const sql = `${GROUP_ROWS}${where.length ? ` AND ${where.join(' AND ')}` : ''}`;
    const total = await one(`SELECT count(*)::int AS n FROM (${sql}) x`, params);
    const rows = count ? await q(`${sql} ORDER BY g.created_at, g.id LIMIT ${count} OFFSET ${startIndex - 1}`, params) : [];
    const withMembers = !String(qy.excludedAttributes ?? '').toLowerCase().split(',').map((s) => s.trim()).includes('members');
    const names = withMembers ? await memberNames(w, rows.flatMap((r) => r.member_ids ?? [])) : undefined;
    return send(reply, 200, listResponse(rows.map((r) => toScimGroup(w, r, withMembers, names)), total.n, startIndex));
  });

  app.get('/Groups/:id', async (req, reply) => {
    const w = wid(req);
    const g = await loadScimGroup(w, (req.params as any).id);
    const withMembers = !String((req.query as any).excludedAttributes ?? '').toLowerCase().includes('members');
    return send(reply, 200, toScimGroup(w, g, withMembers, await memberNames(w, g.member_ids ?? [])));
  });

  app.post('/Groups', async (req, reply) => {
    const w = wid(req);
    const b = bodyOf(req);
    const name = str(b.displayName).slice(0, 80);
    if (!name) throw new ScimError(400, 'displayName is required', 'invalidValue');
    if (await one(`SELECT 1 FROM user_groups WHERE workspace_id=$1 AND lower(name)=lower($2)`, [w, name])) throw new ScimError(409, 'A group with that displayName already exists', 'uniqueness');
    const gid = await tx(async (c) => {
      const handle = await uniqueHandle(w, name, c);
      const g = await one(`INSERT INTO user_groups (workspace_id, handle, name, description) VALUES ($1,$2,$3,'') RETURNING id`, [w, handle, name], c);
      await q(`INSERT INTO scim_groups (group_id, workspace_id, external_id) VALUES ($1,$2,$3)`, [g.id, w, str(b.externalId) || null], c);
      await setGroupMembers(w, g.id, await validMemberIds(w, memberValues(b.members), c), c);
      await audit(w, null, 'group.created', { type: 'group', id: g.id }, { handle, via: 'scim' }, c);
      return g.id as string;
    });
    await afterGroupChange(w, gid, []);
    const g = await loadScimGroup(w, gid);
    return send(reply.header('Location', `${base(w)}/Groups/${gid}`), 201, toScimGroup(w, g, true, await memberNames(w, g.member_ids)));
  });

  app.put('/Groups/:id', async (req, reply) => {
    const w = wid(req);
    const before = await loadScimGroup(w, (req.params as any).id);
    const b = bodyOf(req);
    const name = str(b.displayName).slice(0, 80) || before.name;
    await tx(async (c) => {
      await q(`UPDATE user_groups SET name=$2, updated_at=now() WHERE id=$1`, [before.id, name], c);
      await q(
        `INSERT INTO scim_groups (group_id, workspace_id, external_id) VALUES ($1,$2,$3) ON CONFLICT (group_id) DO UPDATE SET external_id=EXCLUDED.external_id, updated_at=now()`,
        [before.id, w, str(b.externalId) || null],
        c,
      );
      await setGroupMembers(w, before.id, await validMemberIds(w, memberValues(b.members), c), c);
      await audit(w, null, 'group.updated', { type: 'group', id: before.id }, { via: 'scim' }, c);
    });
    await afterGroupChange(w, before.id, before.member_ids ?? []);
    const g = await loadScimGroup(w, before.id);
    return send(reply, 200, toScimGroup(w, g, true, await memberNames(w, g.member_ids)));
  });

  app.patch('/Groups/:id', async (req, reply) => {
    const w = wid(req);
    const before = await loadScimGroup(w, (req.params as any).id);
    const ops = patchOps(bodyOf(req));
    let members = new Set<string>(before.member_ids ?? []);
    let name: string | null = null;
    let externalId: string | null | undefined;
    for (const op of ops) {
      const kind = str(op?.op).toLowerCase();
      if (!['add', 'replace', 'remove'].includes(kind)) throw new ScimError(400, `Unsupported PATCH op "${str(op?.op)}"`, 'invalidSyntax');
      const path = str(op.path);
      const lower = path.toLowerCase();
      const filtered = /^members\[value eq "([^"]+)"\]$/i.exec(path);
      if (!path) {
        const v = op.value ?? {};
        if (typeof v !== 'object') throw new ScimError(400, 'PATCH without a path needs an object value', 'invalidValue');
        if (v.displayName !== undefined) name = str(v.displayName);
        if (v.externalId !== undefined) externalId = str(v.externalId) || null;
        if (v.members !== undefined) {
          const ids = memberValues(v.members);
          members = kind === 'add' ? new Set([...members, ...ids]) : new Set(ids);
        }
      } else if (lower === 'members') {
        const ids = memberValues(op.value);
        if (kind === 'add') ids.forEach((i) => members.add(i));
        else if (kind === 'replace') members = new Set(ids);
        else if (ids.length) ids.forEach((i) => members.delete(i));
        else members = new Set();
      } else if (filtered) {
        if (kind === 'remove') members.delete(filtered[1]);
        else throw new ScimError(400, 'Use add or remove on members', 'invalidPath');
      } else if (lower === 'displayname') {
        if (kind !== 'remove') name = str(op.value);
      } else if (lower === 'externalid') {
        externalId = kind === 'remove' ? null : str(op.value) || null;
      } else throw new ScimError(400, `Unsupported path ${path}`, 'invalidPath');
    }
    const ids = await validMemberIds(w, [...members]);
    await tx(async (c) => {
      if (name) await q(`UPDATE user_groups SET name=$2, updated_at=now() WHERE id=$1`, [before.id, name.slice(0, 80)], c);
      else await q(`UPDATE user_groups SET updated_at=now() WHERE id=$1`, [before.id], c);
      await q(
        `INSERT INTO scim_groups (group_id, workspace_id, external_id) VALUES ($1,$2,$3) ON CONFLICT (group_id) DO UPDATE SET
           external_id = CASE WHEN $4 THEN EXCLUDED.external_id ELSE scim_groups.external_id END, updated_at=now()`,
        [before.id, w, externalId ?? before.external_id ?? null, externalId !== undefined],
        c,
      );
      await setGroupMembers(w, before.id, ids, c);
      const added = ids.filter((u) => !(before.member_ids ?? []).includes(u));
      const removed = (before.member_ids ?? []).filter((u: string) => !ids.includes(u));
      await audit(w, null, 'group.updated', { type: 'group', id: before.id }, { via: 'scim', ...(added.length ? { added } : {}), ...(removed.length ? { removed } : {}) }, c);
    });
    await afterGroupChange(w, before.id, before.member_ids ?? []);
    // Okta and Entra accept 204 or 200 with the resource; return the resource.
    const g = await loadScimGroup(w, before.id);
    return send(reply, 200, toScimGroup(w, g, true, await memberNames(w, g.member_ids)));
  });

  app.delete('/Groups/:id', async (req, reply) => {
    const w = wid(req);
    const g = await loadScimGroup(w, (req.params as any).id);
    await q(`DELETE FROM user_groups WHERE id=$1 AND workspace_id=$2`, [g.id, w]);
    await audit(w, null, 'group.deleted', { type: 'group', id: g.id }, { handle: g.handle, via: 'scim' });
    emit()?.to(rooms.ws(w)).emit('group.removed', { workspaceId: w, groupId: g.id });
    return reply.code(204).send();
  });
}
