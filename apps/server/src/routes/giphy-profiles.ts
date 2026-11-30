import type { FastifyInstance } from 'fastify';
import { canSeePerson, visiblePeople } from '../lib/harden';
import {
  BANNER_COLORS,
  createsManagerCycle,
  fieldValueProblem,
  isAdmin,
  isSafeLink,
  isValidDate,
  isValidWorkingHours,
  linkHost,
  normalizeExpertise,
  PROFILE_LIMITS,
  visibleFields,
  type MemberProfile,
  type ProfileField,
  type ProfileLink,
  type WorkingHours,
} from '@huddle/shared';
import { one, q, tx, type Queryable } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { requireAdmin, type Tenant } from '../lib/tenant';
import { audit } from '../lib/audit';
import { storage } from '../lib/storage';
import { emit, rooms } from '../realtime';
import { pageReq } from '../lib/scale/paginate';
import { pageArray } from '../lib/scale/lists';

const UUID = /^[0-9a-f-]{36}$/;
const MAX_BANNER = 2 * 1024 * 1024;

/** Same sniffing as profile photos: only PNG, JPEG, GIF and WebP. */
function imageType(b: Buffer): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && b.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export const toProfileField = (r: any): ProfileField => ({
  id: r.id,
  workspaceId: r.workspace_id,
  name: r.name,
  type: r.type,
  options: r.options ?? [],
  visibility: r.visibility,
  required: r.required,
  position: r.position,
});

async function loadFields(wid: string, db?: Queryable): Promise<ProfileField[]> {
  return (await q(`SELECT * FROM profile_fields WHERE workspace_id=$1 ORDER BY position, created_at`, [wid], db)).map(toProfileField);
}

function dateOnly(v: unknown): string | null {
  if (!v) return null;
  if (typeof v === 'string') return v.slice(0, 10);
  if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  return null;
}

function toProfile(wid: string, uid: string, r: any | null, fields: Record<string, string>, reportIds: string[]): MemberProfile {
  return {
    userId: uid,
    workspaceId: wid,
    bannerColor: r?.banner_color ?? null,
    bannerUrl: r?.banner_key ? `/api/w/${wid}/profiles/${uid}/banner?v=${r.banner_version}` : null,
    about: r?.about ?? '',
    workingHours: r?.working_hours ?? null,
    startDate: dateOnly(r?.start_date),
    managerId: r?.manager_id ?? null,
    reportIds,
    links: r?.links ?? [],
    expertise: r?.expertise ?? [],
    fields,
  };
}

/** Every member's profile as `t` may see it (admins-only fields are left out for members). */
async function profilesFor(t: Tenant, only?: string): Promise<MemberProfile[]> {
  const wid = t.workspace.id;
  const admin = isAdmin(t.role);
  const [rows, vals] = await Promise.all([
    q(
      `SELECT mp.*, wm.user_id, wm.deactivated_at IS NOT NULL AS deactivated
       FROM workspace_members wm
       LEFT JOIN member_profiles mp ON mp.workspace_id = wm.workspace_id AND mp.user_id = wm.user_id
       WHERE wm.workspace_id=$1 AND (wm.deactivated_at IS NULL OR $2)`,
      [wid, admin],
    ),
    q(
      `SELECT v.user_id, v.field_id, v.value FROM profile_field_values v JOIN profile_fields f ON f.id = v.field_id
       WHERE v.workspace_id=$1 AND f.workspace_id=$1 AND (f.visibility='everyone' OR $2) AND ($3::uuid IS NULL OR v.user_id=$3)`,
      [wid, admin, only ?? null],
    ),
  ]);
  const active = new Set(rows.filter((r) => !r.deactivated).map((r) => r.user_id));
  const reports = new Map<string, string[]>();
  for (const r of rows) {
    if (!r.manager_id || !active.has(r.user_id)) continue;
    reports.set(r.manager_id, [...(reports.get(r.manager_id) ?? []), r.user_id]);
  }
  const fv = new Map<string, Record<string, string>>();
  for (const v of vals) fv.set(v.user_id, { ...(fv.get(v.user_id) ?? {}), [v.field_id]: v.value });
  return rows
    .filter((r) => !only || r.user_id === only)
    .map((r) => {
      const p = toProfile(wid, r.user_id, r.workspace_id ? r : null, fv.get(r.user_id) ?? {}, reports.get(r.user_id) ?? []);
      // A deactivated manager isn't shown as anyone's manager.
      if (p.managerId && !active.has(p.managerId) && !admin) p.managerId = null;
      return p;
    });
}

async function oneProfile(t: Tenant, uid: string): Promise<MemberProfile> {
  if (!(await canSeePerson(t, uid))) throw notFound('Person not found'); // harden: guest isolation
  const [p] = await profilesFor(t, uid);
  if (!p) throw notFound('Person not found');
  const shared = await one(
    `SELECT count(*)::int AS n FROM channel_members a JOIN channel_members b ON b.channel_id = a.channel_id
     JOIN channels c ON c.id = a.channel_id
     WHERE a.user_id=$1 AND b.user_id=$2 AND c.workspace_id=$3 AND c.kind IN ('public','private') AND NOT c.is_archived`,
    [t.userId, uid, t.workspace.id],
  );
  p.sharedChannelCount = shared?.n ?? 0;
  if (uid === t.userId) {
    const r = await one(`SELECT completeness_dismissed FROM member_profiles WHERE workspace_id=$1 AND user_id=$2`, [t.workspace.id, uid]);
    p.completenessDismissed = !!r?.completeness_dismissed;
  }
  return p;
}

function pushProfiles(wid: string, userIds: (string | null | undefined)[]) {
  const ids = [...new Set(userIds.filter((x): x is string => !!x))];
  // harden: members only (guests refetch profiles of people they share a conversation with on demand).
  if (ids.length) emit()?.to(rooms.members(wid)).emit('profile.updated', { workspaceId: wid, userIds: ids });
}

const Hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const WorkingHoursZ = z.object({
  tz: z.string().max(64).nullable(),
  days: z.array(z.object({ start: Hhmm, end: Hhmm }).nullable()).length(7),
});
const LinkZ = z.object({ label: z.string().trim().max(PROFILE_LIMITS.linkLabel).default(''), url: z.string().trim().max(PROFILE_LIMITS.linkUrl) });
const ProfilePatch = z
  .object({
    bannerColor: z.string().nullable(),
    about: z.string().max(PROFILE_LIMITS.about),
    workingHours: WorkingHoursZ.nullable(),
    startDate: z.string().max(10).nullable(),
    managerId: z.string().uuid().nullable(),
    links: z.array(LinkZ).max(PROFILE_LIMITS.links),
    expertise: z.array(z.string().max(100)).max(50),
    fields: z.record(z.string().uuid(), z.string().max(PROFILE_LIMITS.fieldValue)),
  })
  .partial()
  .strict();

const FieldBody = z.object({
  name: z.string().trim().min(1).max(PROFILE_LIMITS.fieldName),
  type: z.enum(['text', 'long_text', 'date', 'link', 'select']),
  options: z.array(z.string().trim().min(1).max(PROFILE_LIMITS.optionLen)).max(PROFILE_LIMITS.options).default([]),
  visibility: z.enum(['everyone', 'admins']).default('everyone'),
  required: z.boolean().default(false),
});

function cleanOptions(type: string, options: string[]): string[] {
  if (type !== 'select') return [];
  const out = [...new Set(options.map((o) => o.trim()).filter(Boolean))];
  if (!out.length) throw badRequest('Add at least one option for a select field');
  return out;
}

/** Enhanced profiles + admin-defined profile fields (all under /w/:wid). */
export async function profileRoutes(app: FastifyInstance) {
  app.get('/profiles', async (req) => {
    // harden: guests only see profiles of people they share a conversation with.
    const vis = await visiblePeople(req.tenant);
    const all = await profilesFor(req.tenant);
    const list = vis ? all.filter((p) => vis.has(p.userId)) : all;
    const pg = pageReq(req.query, 1); // scale (P1-2): ?limit=&cursor= pages by user id; without limit all, as before
    if (!pg.limit) return { profiles: list };
    const page = pageArray(list, pg, (p) => p.userId);
    return { profiles: page.items, nextCursor: page.nextCursor };
  });

  app.get('/profiles/:uid', async (req) => {
    const t = req.tenant;
    const { uid } = req.params as { uid: string };
    const id = uid === 'me' ? t.userId : uid;
    if (!UUID.test(id)) throw notFound('Person not found');
    return { profile: await oneProfile(t, id) };
  });

  app.patch('/profiles/:uid', async (req) => {
    const t = req.tenant;
    const wid = t.workspace.id;
    const { uid } = req.params as { uid: string };
    const target = uid === 'me' ? t.userId : uid;
    if (!UUID.test(target)) throw notFound('Person not found');
    const self = target === t.userId;
    const admin = isAdmin(t.role);
    const b = parse(ProfilePatch, req.body);
    if (!self) {
      // Admins keep the org chart and HR-style fields tidy; everything else is the person's own.
      if (!admin) throw forbidden('You can only edit your own profile');
      const extra = Object.keys(b).filter((k) => !['managerId', 'startDate', 'fields'].includes(k));
      if (extra.length) throw forbidden('Admins can only change the manager, start date and profile fields of other people');
    }
    const member = await one(
      `SELECT wm.user_id FROM workspace_members wm JOIN users u ON u.id = wm.user_id
       WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.deactivated_at IS NULL`,
      [wid, target],
    );
    if (!member) throw notFound('Person not found');

    if (b.bannerColor && !(BANNER_COLORS as readonly string[]).includes(b.bannerColor)) throw badRequest('Pick one of the banner colours');
    if (b.workingHours && !isValidWorkingHours(b.workingHours as WorkingHours)) throw badRequest('Working hours: check the times and time zone');
    if (b.startDate && !isValidDate(b.startDate)) throw badRequest('Start date must be a date (YYYY-MM-DD)');
    let links: ProfileLink[] | undefined;
    if (b.links) {
      links = b.links.map((l) => {
        if (!isSafeLink(l.url)) throw badRequest("Links must be full web addresses starting with http:// or https://");
        return { label: l.label || linkHost(l.url), url: l.url };
      });
    }
    const expertise = b.expertise ? normalizeExpertise(b.expertise) : undefined;

    const fields = await loadFields(wid);
    const byId = new Map(fields.map((f) => [f.id, f]));
    const fieldWrites: [string, string][] = [];
    for (const [fid, raw] of Object.entries(b.fields ?? {})) {
      const f = byId.get(fid);
      // Admins-only fields don't exist as far as members are concerned.
      if (!f || (f.visibility === 'admins' && !admin)) throw badRequest('Unknown profile field');
      const v = f.type === 'long_text' ? raw.trim() : raw.trim().replace(/\s+/g, ' ');
      const problem = fieldValueProblem(f, v);
      if (problem) throw badRequest(problem);
      if (!v && f.required) throw badRequest(`${f.name} is required`);
      fieldWrites.push([fid, v]);
    }

    const before = await tx(async (c) => {
      // One profile write at a time per workspace, so two people can't form a manager loop concurrently.
      await q(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`profiles:${wid}`], c);
      const cur = await one(`SELECT * FROM member_profiles WHERE workspace_id=$1 AND user_id=$2`, [wid, target], c);
      if (b.managerId !== undefined && b.managerId !== null) {
        const mgr = await one(
          `SELECT 1 FROM workspace_members wm JOIN users u ON u.id = wm.user_id
           WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.deactivated_at IS NULL AND NOT u.is_bot`,
          [wid, b.managerId],
          c,
        );
        if (!mgr) throw badRequest('Pick a manager from this workspace');
        const chain = await q(`SELECT user_id, manager_id FROM member_profiles WHERE workspace_id=$1`, [wid], c);
        const managerOf = new Map<string, string | null>(chain.map((r) => [r.user_id, r.manager_id]));
        if (createsManagerCycle(target, b.managerId, managerOf))
          throw badRequest(b.managerId === target ? 'You can’t be your own manager' : 'That would make a reporting loop (they already report to this person)', 'manager_cycle');
      }
      const next = {
        banner_color: b.bannerColor !== undefined ? b.bannerColor : (cur?.banner_color ?? null),
        about: b.about !== undefined ? b.about.trim() : (cur?.about ?? ''),
        working_hours: b.workingHours !== undefined ? b.workingHours : (cur?.working_hours ?? null),
        start_date: b.startDate !== undefined ? b.startDate : dateOnly(cur?.start_date),
        manager_id: b.managerId !== undefined ? b.managerId : (cur?.manager_id ?? null),
        links: links ?? cur?.links ?? [],
        expertise: expertise ?? cur?.expertise ?? [],
      };
      await q(
        `INSERT INTO member_profiles (workspace_id, user_id, banner_color, about, working_hours, start_date, manager_id, links, expertise, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET banner_color=EXCLUDED.banner_color, about=EXCLUDED.about,
           working_hours=EXCLUDED.working_hours, start_date=EXCLUDED.start_date, manager_id=EXCLUDED.manager_id,
           links=EXCLUDED.links, expertise=EXCLUDED.expertise, updated_at=now()`,
        [wid, target, next.banner_color, next.about, next.working_hours ? JSON.stringify(next.working_hours) : null, next.start_date, next.manager_id, JSON.stringify(next.links), next.expertise],
        c,
      );
      for (const [fid, v] of fieldWrites) {
        if (v) {
          await q(
            `INSERT INTO profile_field_values (field_id, user_id, workspace_id, value) VALUES ($1,$2,$3,$4)
             ON CONFLICT (field_id, user_id) DO UPDATE SET value=EXCLUDED.value`,
            [fid, target, wid, v],
            c,
          );
        } else await q(`DELETE FROM profile_field_values WHERE field_id=$1 AND user_id=$2`, [fid, target], c);
      }
      return cur;
    });
    if (!self) {
      await audit(wid, t.userId, 'profile.updated_by_admin', { type: 'user', id: target }, { changed: Object.keys(b) });
    }
    pushProfiles(wid, [target, before?.manager_id, b.managerId]);
    return { profile: await oneProfile(t, target) };
  });

  app.post('/profiles/me/banner', async (req) => {
    const t = req.tenant;
    const file = await req.file({ limits: { fileSize: MAX_BANNER } });
    if (!file) throw badRequest('No file');
    const tooBig = () => badRequest('Banner images must be 2 MB or smaller', 'file_too_large');
    const buf = await file.toBuffer().catch(() => {
      throw tooBig();
    });
    if (file.file.truncated || buf.length > MAX_BANNER) throw tooBig();
    if (!imageType(buf)) throw badRequest('Banner images must be PNG, JPEG, GIF or WebP', 'invalid_image');
    const key = await storage.put(t.workspace.id, buf);
    const old = await one(`SELECT banner_key FROM member_profiles WHERE workspace_id=$1 AND user_id=$2`, [t.workspace.id, t.userId]);
    await q(
      `INSERT INTO member_profiles (workspace_id, user_id, banner_key, banner_version) VALUES ($1,$2,$3,$4)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET banner_key=EXCLUDED.banner_key, banner_version=EXCLUDED.banner_version, updated_at=now()`,
      [t.workspace.id, t.userId, key, Date.now()],
    );
    if (old?.banner_key) await storage.remove(old.banner_key);
    pushProfiles(t.workspace.id, [t.userId]);
    return { profile: await oneProfile(t, t.userId) };
  });

  app.delete('/profiles/me/banner', async (req) => {
    const t = req.tenant;
    const old = await one(`SELECT banner_key FROM member_profiles WHERE workspace_id=$1 AND user_id=$2`, [t.workspace.id, t.userId]);
    await q(`UPDATE member_profiles SET banner_key=NULL, updated_at=now() WHERE workspace_id=$1 AND user_id=$2`, [t.workspace.id, t.userId]);
    if (old?.banner_key) await storage.remove(old.banner_key);
    pushProfiles(t.workspace.id, [t.userId]);
    return { profile: await oneProfile(t, t.userId) };
  });

  /** Banner images are served only to members of this workspace (checked by resolveTenant). */
  app.get('/profiles/:uid/banner', async (req, reply) => {
    const t = req.tenant;
    const { uid } = req.params as { uid: string };
    if (!UUID.test(uid)) throw notFound();
    const row = await one(
      `SELECT mp.banner_key FROM member_profiles mp JOIN workspace_members wm ON wm.workspace_id=mp.workspace_id AND wm.user_id=mp.user_id
       WHERE mp.workspace_id=$1 AND mp.user_id=$2 AND mp.banner_key IS NOT NULL`,
      [t.workspace.id, uid],
    );
    if (!row) throw notFound();
    const buf = await storage.read(row.banner_key).catch(() => null);
    const type = buf && imageType(buf);
    if (!buf || !type) throw notFound();
    return reply
      .header('Content-Type', type)
      .header('Cache-Control', 'private, max-age=86400')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'")
      .send(buf);
  });

  app.put('/profiles/me/completeness', async (req, reply) => {
    const t = req.tenant;
    const b = parse(z.object({ dismissed: z.boolean() }).strict(), req.body);
    await q(
      `INSERT INTO member_profiles (workspace_id, user_id, completeness_dismissed) VALUES ($1,$2,$3)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET completeness_dismissed=EXCLUDED.completeness_dismissed`,
      [t.workspace.id, t.userId, b.dismissed],
    );
    reply.code(204);
  });

  // ---------------------------------------------------------------- admin-defined profile fields
  app.get('/profile-fields', async (req) => ({ fields: visibleFields(await loadFields(req.tenant.workspace.id), req.tenant.role) }));

  app.post('/profile-fields', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const b = parse(FieldBody.strict(), req.body);
    const options = cleanOptions(b.type, b.options);
    const count = await one(`SELECT count(*)::int AS n, COALESCE(max(position), -1) AS top FROM profile_fields WHERE workspace_id=$1`, [t.workspace.id]);
    if (count.n >= PROFILE_LIMITS.fields) throw badRequest(`A workspace can have up to ${PROFILE_LIMITS.fields} profile fields`);
    const dup = await one(`SELECT 1 FROM profile_fields WHERE workspace_id=$1 AND lower(name)=lower($2)`, [t.workspace.id, b.name]);
    if (dup) throw conflict('There is already a field with that name');
    const row = await one(
      `INSERT INTO profile_fields (workspace_id, name, type, options, visibility, required, position) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [t.workspace.id, b.name, b.type, options, b.visibility, b.required, count.top + 1],
    );
    await audit(t.workspace.id, t.userId, 'profile_field.created', { type: 'profile_field', id: row.id }, { name: b.name, type: b.type, visibility: b.visibility });
    emit()?.to(rooms.ws(t.workspace.id)).emit('profileFields.updated', { workspaceId: t.workspace.id });
    return { field: toProfileField(row) };
  });

  app.patch('/profile-fields/:id', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) throw notFound('Field not found');
    const cur = await one(`SELECT * FROM profile_fields WHERE id=$1 AND workspace_id=$2`, [id, t.workspace.id]);
    if (!cur) throw notFound('Field not found');
    const b = parse(FieldBody.partial().strict(), req.body);
    const type = b.type ?? cur.type;
    const options = b.options !== undefined || b.type !== undefined ? cleanOptions(type, b.options ?? cur.options) : cur.options;
    if (b.name && b.name.toLowerCase() !== cur.name.toLowerCase()) {
      const dup = await one(`SELECT 1 FROM profile_fields WHERE workspace_id=$1 AND lower(name)=lower($2) AND id<>$3`, [t.workspace.id, b.name, id]);
      if (dup) throw conflict('There is already a field with that name');
    }
    const field = await tx(async (c) => {
      const row = await one(
        `UPDATE profile_fields SET name=$3, type=$4, options=$5, visibility=$6, required=$7 WHERE id=$1 AND workspace_id=$2 RETURNING *`,
        [id, t.workspace.id, b.name ?? cur.name, type, options, b.visibility ?? cur.visibility, b.required ?? cur.required],
        c,
      );
      const f = toProfileField(row);
      // Values that no longer fit (new type, removed option) are cleared rather than shown wrong.
      if (type !== cur.type || options.join('\u0000') !== (cur.options ?? []).join('\u0000')) {
        const vals = await q(`SELECT user_id, value FROM profile_field_values WHERE field_id=$1`, [id], c);
        const bad = vals.filter((v) => fieldValueProblem(f, v.value)).map((v) => v.user_id);
        if (bad.length) await q(`DELETE FROM profile_field_values WHERE field_id=$1 AND user_id = ANY($2)`, [id, bad], c);
      }
      return f;
    });
    await audit(t.workspace.id, t.userId, 'profile_field.updated', { type: 'profile_field', id }, { changed: Object.keys(b) });
    emit()?.to(rooms.ws(t.workspace.id)).emit('profileFields.updated', { workspaceId: t.workspace.id });
    return { field };
  });

  app.delete('/profile-fields/:id', async (req, reply) => {
    const t = req.tenant;
    requireAdmin(t);
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) throw notFound('Field not found');
    const row = await one(`DELETE FROM profile_fields WHERE id=$1 AND workspace_id=$2 RETURNING name`, [id, t.workspace.id]);
    if (!row) throw notFound('Field not found');
    await audit(t.workspace.id, t.userId, 'profile_field.deleted', { type: 'profile_field', id }, { name: row.name });
    emit()?.to(rooms.ws(t.workspace.id)).emit('profileFields.updated', { workspaceId: t.workspace.id });
    reply.code(204);
  });

  app.put('/profile-fields/order', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const b = parse(z.object({ ids: z.array(z.string().uuid()).max(PROFILE_LIMITS.fields) }).strict(), req.body);
    await tx(async (c) => {
      for (const [i, fid] of b.ids.entries()) await q(`UPDATE profile_fields SET position=$3 WHERE id=$1 AND workspace_id=$2`, [fid, t.workspace.id, i], c);
    });
    emit()?.to(rooms.ws(t.workspace.id)).emit('profileFields.updated', { workspaceId: t.workspace.id });
    return { fields: await loadFields(t.workspace.id) };
  });
}
