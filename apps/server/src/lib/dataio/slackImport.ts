import path from 'node:path';
import type pg from 'pg';
import {
  emojiByName,
  extractMentions,
  hasBroadcast,
  normalizeChannelName,
  shortcodesToEmoji,
  slackToHuddle,
  type ImportOptions,
  type ImportPreview,
  type ImportPreviewChannel,
  type ImportReport,
} from '@huddle/shared';
import { one, pool, q, tx } from '../../db';
import { storage } from '../storage';
import { queueStorageRemoval } from '../harden/storage';
import { safeFetch } from '../unfurl';
import { audit } from '../audit';
import { emit, joinChannelRoom, rooms } from '../../realtime';
import { toChannel } from '../serialize';
import { uploadCapMb } from '../platform';
import { mergeSettings, DEFAULT_WORKSPACE_SETTINGS } from '@huddle/shared';
import { ZipReader } from './zip';
import { checkCancel, dataioConfig, emitJob, localJobFile, progressReporter } from './core';

/**
 * Slack export → Broken.
 *
 * Understands the standard "Export workspace data" ZIP (users.json, channels.json, groups.json,
 * dms.json, mpims.json and one folder per conversation with a JSON file per day) from Free/Pro and
 * Business+/Enterprise exports, plus files under __uploads/<file id>/ when an export tool includes them.
 *
 * Everything imported is recorded in dataio_slack_map, so running the same export again (or a newer
 * export of the same workspace) only adds what's new, and a job interrupted by a restart resumes
 * from the next unprocessed day file.
 */

interface SlackUser {
  id: string;
  team_id?: string;
  name?: string;
  real_name?: string;
  deleted?: boolean;
  is_bot?: boolean;
  is_app_user?: boolean;
  profile?: { email?: string; real_name?: string; display_name?: string; title?: string };
}
interface SlackChannel {
  id: string;
  name?: string;
  created?: number;
  creator?: string;
  is_archived?: boolean;
  is_general?: boolean;
  members?: string[];
  topic?: { value?: string };
  purpose?: { value?: string };
}
interface SlackFile {
  id?: string;
  name?: string;
  title?: string;
  mimetype?: string;
  size?: number;
  mode?: string;
  url_private?: string;
  url_private_download?: string;
  permalink?: string;
}
interface SlackMessage {
  type?: string;
  subtype?: string;
  user?: string;
  bot_id?: string;
  username?: string;
  bot_profile?: { name?: string };
  user_profile?: { real_name?: string; display_name?: string; name?: string };
  text?: string;
  ts?: string;
  thread_ts?: string;
  edited?: { ts?: string };
  reactions?: { name: string; users?: string[] }[];
  files?: SlackFile[];
  attachments?: { fallback?: string; text?: string; title?: string; title_link?: string; pretext?: string }[];
  pinned_to?: string[];
}

type Kind = 'public' | 'private' | 'dm' | 'group_dm';
interface Conversation extends SlackChannel {
  kind: Kind;
  folder: string;
}
interface Export {
  zip: ZipReader;
  teamId: string;
  users: SlackUser[];
  conversations: Conversation[];
  /** folder → sorted day-file entry names */
  days: Map<string, string[]>;
  /** Slack file id → archive entry name (__uploads/F123/name.png) */
  uploads: Map<string, string>;
}

const SKIP_SUBTYPES = new Set([
  'channel_join', 'channel_leave', 'channel_topic', 'channel_purpose', 'channel_name', 'channel_archive', 'channel_unarchive',
  'group_join', 'group_leave', 'group_topic', 'group_purpose', 'group_name', 'group_archive', 'group_unarchive',
  'pinned_item', 'unpinned_item', 'bot_add', 'bot_remove', 'channel_convert_to_private', 'channel_convert_to_public',
  'reminder_add', 'joiner_notification', 'channel_posting_permissions', 'huddle_thread',
]);
const MAX_BODY = 40_000;
const MAX_JSON = 256 * 1024 * 1024;

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
/** Slack "1700000000.123456" → ISO time keeping the microseconds (they make Slack timestamps unique). */
const tsDate = (ts: string | undefined) => {
  const m = ts ? /^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(ts) : null;
  return m ? new Date(Number(m[1]) * 1000).toISOString().replace(/\.\d{3}Z$/, `.${(m[2] ?? '').padEnd(6, '0')}Z`) : null;
};

export async function openSlackExport(file: string): Promise<Export> {
  const zip = await ZipReader.open(file, dataioConfig.zipLimits);
  try {
    // Exports are sometimes zipped with a top-level folder; find where users.json lives.
    const usersEntry = zip.entries.find((e) => /(^|\/)users\.json$/.test(e.name) && e.name.split('/').length <= 2);
    const channelsEntry = zip.entries.find((e) => /(^|\/)channels\.json$/.test(e.name) && e.name.split('/').length <= 2);
    if (!usersEntry || !channelsEntry) throw new Error('This doesn’t look like a Slack export: users.json and channels.json are missing.');
    const root = usersEntry.name.slice(0, usersEntry.name.length - 'users.json'.length);
    const users = arr<SlackUser>(await zip.json(`${root}users.json`, MAX_JSON)).filter((u) => u && typeof u.id === 'string');
    const conversations: Conversation[] = [];
    const add = (list: SlackChannel[], kind: Kind) => {
      for (const c of list) {
        if (!c || typeof c.id !== 'string') continue;
        const folder = kind === 'dm' ? c.id : String(c.name ?? c.id);
        conversations.push({ ...c, kind, folder });
      }
    };
    add(arr(await zip.json(`${root}channels.json`, MAX_JSON)), 'public');
    add(arr(await zip.json(`${root}groups.json`, MAX_JSON)), 'private');
    add(arr(await zip.json(`${root}mpims.json`, MAX_JSON)), 'group_dm');
    add(arr(await zip.json(`${root}dms.json`, MAX_JSON)), 'dm');
    const days = new Map<string, string[]>();
    const uploads = new Map<string, string>();
    for (const e of zip.entries) {
      if (e.isDir || e.isSymlink || !e.name.startsWith(root)) continue;
      const rel = e.name.slice(root.length);
      const up = /^__uploads\/([A-Za-z0-9]+)\/[^/]+$/.exec(rel);
      if (up) {
        uploads.set(up[1], e.name);
        continue;
      }
      const m = /^([^/]+)\/(\d{4}-\d{2}-\d{2})\.json$/.exec(rel);
      if (!m) continue;
      if (!days.has(m[1])) days.set(m[1], []);
      days.get(m[1])!.push(e.name);
    }
    for (const l of days.values()) l.sort();
    const teamId = users.find((u) => u.team_id)?.team_id ?? 'slack';
    return { zip, teamId: String(teamId).slice(0, 64), users, conversations, days, uploads };
  } catch (e) {
    await zip.close();
    throw e;
  }
}

async function readDay(x: Export, entry: string): Promise<SlackMessage[]> {
  const list = arr<SlackMessage>(await x.zip.json(entry, MAX_JSON)).filter((m) => m && typeof m.ts === 'string' && tsDate(m.ts));
  return list.sort((a, b) => Number(a.ts) - Number(b.ts));
}

const displayName = (u: SlackUser) =>
  (u.profile?.real_name || u.real_name || u.profile?.display_name || u.name || u.id).trim().slice(0, 80) || u.id;
const isBotUser = (u: SlackUser) => !!(u.is_bot || u.is_app_user) || u.id === 'USLACKBOT';
const userEmail = (u: SlackUser) => {
  const e = u.profile?.email?.trim().toLowerCase();
  return e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
};

async function loadMap(workspaceId: string, teamId: string, kind: string, db: pg.PoolClient | typeof pool = pool) {
  const rows = await q<{ slack_id: string; huddle_id: string }>(
    `SELECT slack_id, huddle_id FROM dataio_slack_map WHERE workspace_id=$1 AND team_id=$2 AND kind=$3`,
    [workspaceId, teamId, kind],
    db,
  );
  return new Map(rows.map((r) => [r.slack_id, r.huddle_id]));
}

async function activeMemberEmails(workspaceId: string) {
  const rows = await q<{ email: string; user_id: string }>(
    `SELECT lower(u.email) AS email, wm.user_id FROM workspace_members wm JOIN users u ON u.id=wm.user_id
     WHERE wm.workspace_id=$1 AND wm.deactivated_at IS NULL AND NOT u.is_bot`,
    [workspaceId],
  );
  return new Map(rows.map((r) => [r.email, r.user_id]));
}

async function takenNames(workspaceId: string) {
  const rows = await q<{ name: string; kind: string; id: string }>(
    `SELECT id, name, kind FROM channels WHERE workspace_id=$1 AND kind IN ('public','private')`,
    [workspaceId],
  );
  return new Map(rows.map((r) => [r.name, r]));
}

function plannedChannel(c: Conversation, taken: Map<string, { kind: string; id: string }>, mapped: Map<string, string>, used: Set<string>) {
  if (mapped.has(c.id)) return { action: 'existing' as const, name: c.name ?? '', existingId: mapped.get(c.id)! };
  if (c.kind === 'dm' || c.kind === 'group_dm') return { action: 'create' as const, name: c.name ?? c.id, existingId: null };
  const base = normalizeChannelName(c.name ?? '') || `slack-${c.id.toLowerCase()}`;
  const same = taken.get(base);
  if (same && same.kind === c.kind && !used.has(base)) {
    used.add(base);
    return { action: 'merge' as const, name: base, existingId: same.id };
  }
  let name = base;
  for (let i = 1; taken.has(name) || used.has(name); i++) name = `${base.slice(0, 70)}-${i === 1 ? 'slack' : `slack-${i}`}`;
  used.add(name);
  return { action: name === base ? ('create' as const) : ('rename' as const), name, existingId: null };
}

// ---------------------------------------------------------------- dry run

export async function analyzeImport(job: any): Promise<ImportPreview> {
  const progress = progressReporter(job.id);
  await progress.set('Reading the archive', 0, 1, true);
  const x = await openSlackExport(await localJobFile(job.file_key));
  try {
    const w = job.workspace_id as string;
    const [emails, userMap, botMap, chMap, taken] = await Promise.all([
      activeMemberEmails(w),
      loadMap(w, x.teamId, 'user'),
      loadMap(w, x.teamId, 'bot'),
      loadMap(w, x.teamId, 'channel'),
      takenNames(w),
    ]);
    const preview: ImportPreview = {
      teamId: x.teamId,
      hasDirectMessages: x.conversations.some((c) => c.kind === 'dm' || c.kind === 'group_dm'),
      users: { total: x.users.length, matched: 0, placeholders: 0, bots: 0, alreadyImported: 0 },
      unmatched: [],
      channels: [],
      totals: { messages: 0, threads: 0, replies: 0, reactions: 0, files: 0, pins: 0 },
      from: null,
      to: null,
      warnings: [],
    };
    for (const u of x.users) {
      if (userMap.has(u.id)) preview.users.alreadyImported++;
      else if (isBotUser(u)) preview.users.bots++;
      else if (userEmail(u) && emails.has(userEmail(u)!)) preview.users.matched++;
      else {
        preview.users.placeholders++;
        if (preview.unmatched.length < 200) preview.unmatched.push({ slackId: u.id, name: displayName(u), email: userEmail(u), isBot: false });
      }
    }
    const used = new Set<string>();
    const total = [...x.days.values()].reduce((n, l) => n + l.length, 0);
    let done = 0;
    let min = Infinity;
    let max = -Infinity;
    const botIds = new Set<string>();
    for (const c of x.conversations) {
      const plan = plannedChannel(c, taken, chMap, used);
      let count = 0;
      for (const entry of x.days.get(c.folder) ?? []) {
        await checkCancel(job.id);
        const msgs = await readDay(x, entry);
        for (const m of msgs) {
          if (m.subtype && SKIP_SUBTYPES.has(m.subtype)) continue;
          count++;
          const t = Number(m.ts);
          min = Math.min(min, t);
          max = Math.max(max, t);
          if (m.thread_ts && m.thread_ts !== m.ts) preview.totals.replies++;
          else if (m.thread_ts) preview.totals.threads++;
          preview.totals.files += arr(m.files).length;
          preview.totals.reactions += arr<{ users?: string[] }>(m.reactions).reduce((n, r) => n + arr(r.users).length, 0);
          if (arr(m.pinned_to).includes(c.id)) preview.totals.pins++;
          if (m.subtype === 'bot_message' && m.bot_id && !m.user && !botMap.has(m.bot_id)) botIds.add(m.bot_id);
        }
        done++;
        await progress.set(`Checking ${c.kind === 'dm' || c.kind === 'group_dm' ? 'direct messages' : `#${c.name}`}`, done, total);
      }
      preview.totals.messages += count;
      const row: ImportPreviewChannel = {
        slackId: c.id,
        name: c.kind === 'dm' ? 'Direct message' : c.name ?? c.id,
        kind: c.kind,
        archived: !!c.is_archived,
        messages: count,
        action: plan.action,
        targetName: plan.name,
      };
      preview.channels.push(row);
    }
    preview.users.bots += botIds.size;
    if (isFinite(min)) preview.from = new Date(min * 1000).toISOString();
    if (isFinite(max)) preview.to = new Date(max * 1000).toISOString();
    const orphan = [...x.days.keys()].filter((f) => !x.conversations.some((c) => c.folder === f));
    if (orphan.length) preview.warnings.push(`${orphan.length} folder${orphan.length === 1 ? '' : 's'} without a matching channel will be skipped (${orphan.slice(0, 5).join(', ')}).`);
    if (preview.totals.files && !x.uploads.size) preview.warnings.push('Files aren’t inside the export. They’re kept as links unless you choose to download them from Slack.');
    if (!preview.totals.messages) preview.warnings.push('No messages were found in this export.');
    await progress.flush();
    return preview;
  } finally {
    await x.zip.close();
  }
}

// ---------------------------------------------------------------- import

interface Ctx {
  job: any;
  w: string;
  team: string;
  x: Export;
  opts: ImportOptions;
  users: Map<string, string>;
  bots: Map<string, string>;
  channels: Map<string, string>;
  memberIds: Set<string>;
  report: ImportReport;
  fileLimitBytes: number;
  filesAllowed: boolean;
}

async function mapSet(c: pg.PoolClient, ctx: Ctx, kind: string, slackId: string, huddleId: string) {
  await q(
    `INSERT INTO dataio_slack_map (workspace_id, team_id, kind, slack_id, huddle_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    [ctx.w, ctx.team, kind, slackId, huddleId],
    c,
  );
}

/** A deactivated, sign-in-less account standing in for a Slack person (or bot) with no Broken member. */
async function createPlaceholder(c: pg.PoolClient, ctx: Ctx, slackId: string, name: string, email: string | null, isBot: boolean) {
  const synthetic = `${slackId.toLowerCase().replace(/[^a-z0-9]/g, '')}.${ctx.team.toLowerCase().replace(/[^a-z0-9]/g, '')}.${ctx.w}@imported.huddle.invalid`;
  const u = await one(
    `INSERT INTO users (email, password_hash, display_name, is_bot) VALUES ($1, NULL, $2, $3)
     ON CONFLICT (email) DO UPDATE SET display_name = users.display_name RETURNING id`,
    [synthetic, name, isBot],
    c,
  );
  await q(
    `INSERT INTO workspace_members (workspace_id, user_id, role, deactivated_at) VALUES ($1,$2,'member', now())
     ON CONFLICT (workspace_id, user_id) DO NOTHING`,
    [ctx.w, u.id],
    c,
  );
  await q(
    `INSERT INTO dataio_placeholders (workspace_id, user_id, slack_id, name, email, is_bot) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
    [ctx.w, u.id, slackId, name, email, isBot],
    c,
  );
  ctx.memberIds.add(u.id);
  return u.id as string;
}

async function importUsers(ctx: Ctx) {
  const emails = await activeMemberEmails(ctx.w);
  await tx(async (c) => {
    for (const u of ctx.x.users) {
      if (ctx.users.has(u.id)) continue;
      const email = userEmail(u);
      let id = !isBotUser(u) && email ? emails.get(email) : undefined;
      if (id) ctx.report.users.matched++;
      else {
        id = await createPlaceholder(c, ctx, u.id, displayName(u), email, isBotUser(u));
        if (isBotUser(u)) ctx.report.users.bots++;
        else ctx.report.users.placeholders++;
      }
      ctx.users.set(u.id, id);
      ctx.memberIds.add(id);
      await mapSet(c, ctx, 'user', u.id, id);
    }
  });
}

/** Authors that aren't in users.json (deleted, external, bots): placeholders created on first sight. */
async function authorOf(c: pg.PoolClient, ctx: Ctx, m: SlackMessage): Promise<string> {
  if (m.user && ctx.users.has(m.user)) return ctx.users.get(m.user)!;
  if (m.user) {
    const name = (m.user_profile?.real_name || m.user_profile?.display_name || m.user_profile?.name || `Slack user ${m.user}`).slice(0, 80);
    const id = await createPlaceholder(c, ctx, m.user, name, null, false);
    ctx.users.set(m.user, id);
    ctx.report.users.placeholders++;
    await mapSet(c, ctx, 'user', m.user, id);
    return id;
  }
  const botKey = m.bot_id || `name:${(m.username || 'bot').slice(0, 40)}`;
  if (ctx.bots.has(botKey)) return ctx.bots.get(botKey)!;
  const name = (m.username || m.bot_profile?.name || 'Slack bot').slice(0, 80);
  const id = await createPlaceholder(c, ctx, botKey.replace(/^name:/, 'B'), name, null, true);
  ctx.bots.set(botKey, id);
  ctx.report.users.bots++;
  await mapSet(c, ctx, 'bot', botKey, id);
  return id;
}

async function importChannels(ctx: Ctx) {
  const taken = await takenNames(ctx.w);
  const used = new Set<string>();
  const io = emit();
  for (const conv of ctx.x.conversations) {
    if ((conv.kind === 'dm' || conv.kind === 'group_dm') && !ctx.opts.includeDirectMessages) continue;
    const members = [...new Set(arr<string>(conv.members).map((s) => ctx.users.get(s)).filter((v): v is string => !!v))];
    const plan = plannedChannel(conv, taken, ctx.channels, used);
    const created = tsDate(String(conv.created ?? '')) ?? new Date().toISOString();
    const row = await tx(async (c) => {
      let ch: any;
      if (plan.existingId) {
        ch = await one(`SELECT * FROM channels WHERE id=$1 AND workspace_id=$2`, [plan.existingId, ctx.w], c);
        if (!ch) return null;
        if (plan.action === 'merge') ctx.report.channels.merged++;
      } else if (conv.kind === 'dm' || conv.kind === 'group_dm') {
        if (!members.length) return null;
        const ids = [...members].sort();
        const key = ids.join(',');
        ch = await one(
          `INSERT INTO channels (workspace_id, name, kind, dm_key, created_by, created_at) VALUES ($1,$2,$3,$2,$4,$5)
           ON CONFLICT (workspace_id, dm_key) WHERE dm_key IS NOT NULL DO UPDATE SET dm_key=EXCLUDED.dm_key RETURNING *`,
          [ctx.w, key, ids.length > 2 ? 'group_dm' : 'dm', ctx.users.get(conv.creator ?? '') ?? ids[0], created],
          c,
        );
        ctx.report.channels.dms++;
      } else {
        ch = await one(
          `INSERT INTO channels (workspace_id, name, topic, description, kind, is_archived, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
          [
            ctx.w,
            plan.name,
            shortcodesToEmoji(slackToHuddle(conv.topic?.value ?? '', resolver(ctx)), emojiByName).slice(0, 250),
            shortcodesToEmoji(slackToHuddle(conv.purpose?.value ?? '', resolver(ctx)), emojiByName).slice(0, 1000),
            conv.kind,
            !!conv.is_archived,
            ctx.users.get(conv.creator ?? '') ?? ctx.job.created_by,
            created,
          ],
          c,
        );
        taken.set(plan.name, { name: plan.name, kind: conv.kind, id: ch.id });
        ctx.report.channels.created++;
      }
      for (const u of members) {
        await q(
          `INSERT INTO channel_members (channel_id, user_id, workspace_id, last_read_at) VALUES ($1,$2,$3, now()) ON CONFLICT DO NOTHING`,
          [ch.id, u, ctx.w],
          c,
        );
      }
      await mapSet(c, ctx, 'channel', conv.id, ch.id);
      return ch;
    });
    if (!row) continue;
    ctx.channels.set(conv.id, row.id);
    // Live clients: matched members see their new channels at once.
    const live = members.filter((m) => !ctx.x.users.find((u) => ctx.users.get(u.id) === m && isBotUser(u)));
    joinChannelRoom(live, row.id);
    for (const u of live) io?.to(rooms.user(u)).emit('channel.upserted', { channel: { ...toChannel(row), isMember: true } });
  }
}

const resolver = (ctx: Ctx) => ({
  user: (id: string) => ctx.users.get(id),
  channel: (id: string) => ctx.channels.get(id),
});

function emojiFor(name: string) {
  const base = name.split('::')[0];
  return emojiByName(base) ?? `:${base.slice(0, 30)}:`;
}

/** Store one Slack file as a Broken attachment: from the archive, or downloaded when allowed. */
async function attachFile(ctx: Ctx, f: SlackFile): Promise<{ key: string; size: number } | null> {
  if (!ctx.filesAllowed || !f.id) return null;
  const inZip = ctx.x.uploads.get(f.id);
  if (inZip) {
    const e = ctx.x.zip.get(inZip)!;
    if (e.size > ctx.fileLimitBytes) return null;
    const buf = await ctx.x.zip.read(e, ctx.fileLimitBytes);
    ctx.report.files.fromArchive++;
    return { key: await storage.put(ctx.w, buf), size: buf.length };
  }
  if (!ctx.opts.downloadFiles) return null;
  const url = f.url_private_download || f.url_private;
  if (!url) return null;
  try {
    // Never send credentials; only files whose URL works on its own (e.g. public or tokenised links) come through.
    const r = await safeFetch(url, { maxBytes: ctx.fileLimitBytes, timeoutMs: 30_000, accept: /^(?!text\/html)/ });
    if (!r || r.status !== 200 || !r.body.length) {
      ctx.report.files.failed++;
      return null;
    }
    ctx.report.files.downloaded++;
    return { key: await storage.put(ctx.w, r.body), size: r.body.length };
  } catch {
    ctx.report.files.failed++;
    return null;
  }
}

function bodyFor(ctx: Ctx, m: SlackMessage, unattached: SlackFile[]) {
  let text = slackToHuddle(m.text ?? '', resolver(ctx));
  if (m.subtype === 'me_message' && text) text = `_${text}_`;
  if (m.subtype === 'tombstone') text = '_This message was deleted._';
  if (!text.trim()) {
    const parts = arr<NonNullable<SlackMessage['attachments']>[number]>(m.attachments)
      .map((a) => a.fallback || a.pretext || a.text || a.title || '')
      .filter(Boolean)
      .map((s) => slackToHuddle(s, resolver(ctx)));
    text = parts.join('\n');
  }
  const links = unattached.map((f) => {
    const name = (f.title || f.name || 'file').replace(/[[\]\n]/g, ' ').slice(0, 200);
    if (f.mode === 'tombstone' || f.mode === 'hidden_by_limit') return `📎 ${name} (not available)`;
    const url = f.permalink || f.url_private;
    return url && /^https?:\/\//.test(url) ? `📎 [${name}](${url})` : `📎 ${name}`;
  });
  return [text.trim(), ...links].filter(Boolean).join('\n').slice(0, MAX_BODY);
}

async function importDay(ctx: Ctx, conv: Conversation, entry: string) {
  const chId = ctx.channels.get(conv.id);
  if (!chId) return;
  const msgs = await readDay(ctx.x, entry);
  if (!msgs.length) return;
  const keys = msgs.map((m) => `${conv.id}:${m.ts}`);
  const known = new Map(
    (
      await q<{ slack_id: string; huddle_id: string }>(
        `SELECT slack_id, huddle_id FROM dataio_slack_map WHERE workspace_id=$1 AND team_id=$2 AND kind='message' AND slack_id = ANY($3)`,
        [ctx.w, ctx.team, [...keys, ...msgs.filter((m) => m.thread_ts).map((m) => `${conv.id}:${m.thread_ts}`)]],
      )
    ).map((r) => [r.slack_id, r.huddle_id]),
  );
  // Download files outside the transaction (network), keyed by Slack file id.
  const stored = new Map<string, { key: string; size: number }>();
  for (const m of msgs) {
    if (known.has(`${conv.id}:${m.ts}`)) continue;
    for (const f of arr<SlackFile>(m.files)) {
      if (!f.id || stored.has(f.id)) continue;
      const s = await attachFile(ctx, f);
      if (s) stored.set(f.id, s);
    }
  }
  // harden (P0-8): bytes stored above that end up on no attachment row (skipped message, failed
  // transaction) go to storage_gc; the drain keeps any key a row still references.
  const usedKeys = new Set<string>();
  try {
    await importDayTx(ctx, conv, chId, msgs, known, stored, usedKeys);
  } catch (e) {
    usedKeys.clear(); // rolled back: nothing kept any of them
    throw e;
  } finally {
    await queueStorageRemoval([...stored.values()].map((s) => s.key).filter((k) => !usedKeys.has(k)), 'import_unused').catch(() => {});
  }
}

async function importDayTx(
  ctx: Ctx,
  conv: Conversation,
  chId: string,
  msgs: SlackMessage[],
  known: Map<string, string>,
  stored: Map<string, { key: string; size: number }>,
  usedKeys: Set<string>,
) {
  await tx(async (c) => {
    for (const m of msgs) {
      const key = `${conv.id}:${m.ts}`;
      if (m.subtype && SKIP_SUBTYPES.has(m.subtype)) continue;
      let id = known.get(key);
      if (id) {
        ctx.report.messages.skipped++;
      } else {
        const files = arr<SlackFile>(m.files);
        const unattached = files.filter((f) => !f.id || !stored.has(f.id));
        const body = bodyFor(ctx, m, unattached);
        const hasFiles = files.some((f) => f.id && stored.has(f.id));
        if (!body && !hasFiles) continue;
        const author = await authorOf(c, ctx, m);
        const created = tsDate(m.ts)!;
        const isReply = !!m.thread_ts && m.thread_ts !== m.ts;
        const parentId = isReply ? known.get(`${conv.id}:${m.thread_ts}`) ?? null : null;
        // harden (P0-9): Slack "tombstones" (and Broken's own exported placeholders) stay placeholders:
        // no content, kept for their replies.
        const tomb = m.subtype === 'tombstone' && !isReply;
        const text = tomb ? '' : body;
        const mentions = tomb ? [] : extractMentions(body).filter((u) => ctx.memberIds.has(u));
        const row = await one(
          `INSERT INTO messages (workspace_id, channel_id, user_id, parent_id, body, mentions, broadcast, also_in_channel, edited_at, created_at, deleted_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
          [ctx.w, chId, author, parentId, text, mentions, !tomb && conv.kind !== 'dm' && hasBroadcast(body), !!parentId && m.subtype === 'thread_broadcast', tomb ? null : tsDate(m.edited?.ts), created, tomb ? created : null],
          c,
        );
        id = row.id as string;
        if (parentId) {
          await q(
            `UPDATE messages SET reply_count = reply_count + 1, last_reply_at = GREATEST(COALESCE(last_reply_at, $2), $2) WHERE id=$1`,
            [parentId, created],
            c,
          );
          ctx.report.messages.replies++;
        }
        if (m.edited?.ts) ctx.report.messages.edits++;
        for (const f of tomb ? [] : files) {
          const s = f.id ? stored.get(f.id) : undefined;
          if (!s) continue;
          usedKeys.add(s.key);
          const a = await one(
            `INSERT INTO attachments (workspace_id, message_id, uploader_id, filename, mime_type, size, storage_key, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
            [ctx.w, id, author, path.basename(f.name || f.title || 'file').slice(0, 255), (f.mimetype || 'application/octet-stream').slice(0, 120), s.size, s.key, created],
            c,
          );
          await mapSet(c, ctx, 'file', f.id!, a.id);
        }
        ctx.report.files.linked += unattached.length;
        await mapSet(c, ctx, 'message', key, id);
        known.set(key, id);
        ctx.report.messages.imported++;
      }
      // Reactions and pins are idempotent, so they're applied for already-imported messages too.
      for (const r of arr<{ name: string; users?: string[] }>(m.reactions)) {
        if (typeof r?.name !== 'string') continue;
        for (const su of arr<string>(r.users)) {
          const u = ctx.users.get(su);
          if (!u) continue;
          const ins = await q(
            `INSERT INTO reactions (message_id, user_id, workspace_id, emoji, created_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING 1`,
            [id, u, ctx.w, emojiFor(r.name), tsDate(m.ts)],
            c,
          );
          ctx.report.reactions += ins.length;
        }
      }
      if (arr(m.pinned_to).includes(conv.id)) {
        const ins = await q(
          `INSERT INTO pins (message_id, channel_id, workspace_id, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING 1`,
          [id, chId, ctx.w, tsDate(m.ts)],
          c,
        );
        ctx.report.pins += ins.length;
      }
    }
  });
}

export function emptyImportReport(): ImportReport {
  return {
    users: { matched: 0, placeholders: 0, bots: 0 },
    channels: { created: 0, merged: 0, dms: 0 },
    messages: { imported: 0, skipped: 0, replies: 0, edits: 0 },
    reactions: 0,
    pins: 0,
    files: { downloaded: 0, fromArchive: 0, linked: 0, failed: 0 },
    warnings: [],
  };
}

export async function runImport(job: any): Promise<ImportReport> {
  const progress = progressReporter(job.id);
  await progress.set('Reading the archive', 0, 1, true);
  const x = await openSlackExport(await localJobFile(job.file_key));
  const w = job.workspace_id as string;
  try {
    const ws = await one(`SELECT settings FROM workspaces WHERE id=$1`, [w]);
    const settings = mergeSettings(DEFAULT_WORKSPACE_SETTINGS, ws?.settings);
    const opts: ImportOptions = { downloadFiles: !!job.options?.downloadFiles, includeDirectMessages: job.options?.includeDirectMessages !== false };
    const members = await q<{ user_id: string }>(`SELECT user_id FROM workspace_members WHERE workspace_id=$1`, [w]);
    const ctx: Ctx = {
      job,
      w,
      team: x.teamId,
      x,
      opts,
      users: await loadMap(w, x.teamId, 'user'),
      bots: await loadMap(w, x.teamId, 'bot'),
      channels: await loadMap(w, x.teamId, 'channel'),
      memberIds: new Set(members.map((r) => r.user_id)),
      report: { ...emptyImportReport(), ...(job.report ?? {}) },
      fileLimitBytes: Math.min(settings.maxFileSizeMb, uploadCapMb()) * 1024 * 1024,
      filesAllowed: settings.features.fileUploads,
    };
    if (!job.cursor?.setupDone) {
      await progress.set('Matching people', 0, 1, true);
      await importUsers(ctx);
      await progress.set('Creating channels', 0, 1, true);
      await importChannels(ctx);
      await q(`UPDATE dataio_jobs SET cursor = cursor || '{"setupDone":true}'::jsonb, report=$2 WHERE id=$1`, [job.id, ctx.report]);
    }
    const work: { conv: Conversation; entry: string }[] = [];
    for (const conv of x.conversations) {
      if ((conv.kind === 'dm' || conv.kind === 'group_dm') && !opts.includeDirectMessages) continue;
      for (const entry of x.days.get(conv.folder) ?? []) work.push({ conv, entry });
    }
    const start = Number(job.cursor?.next ?? 0);
    for (let i = start; i < work.length; i++) {
      await checkCancel(job.id);
      const { conv, entry } = work[i];
      await importDay(ctx, conv, entry);
      await q(`UPDATE dataio_jobs SET cursor = jsonb_set(cursor, '{next}', to_jsonb($2::int)), report=$3, heartbeat_at=now() WHERE id=$1`, [job.id, i + 1, ctx.report]);
      const label = conv.kind === 'dm' || conv.kind === 'group_dm' ? 'direct messages' : `#${ctx.x.conversations.find((c) => c.id === conv.id)?.name ?? conv.folder}`;
      await progress.set(`Importing ${label}`, i + 1, work.length);
    }
    if (!opts.downloadFiles && ctx.report.files.linked) ctx.report.warnings = [...new Set([...ctx.report.warnings, 'Files were kept as links to Slack.'])];
    await progress.set('Finished', work.length, work.length, true);
    await audit(w, job.created_by, 'dataio.import.completed', { type: 'import', id: job.id }, {
      messages: ctx.report.messages.imported,
      channels: ctx.report.channels.created,
      placeholders: ctx.report.users.placeholders,
    });
    emit()?.to(rooms.ws(w)).emit('workspace.updated', { workspaceId: w });
    return ctx.report;
  } finally {
    await x.zip.close();
    await emitJob(job.id).catch(() => {});
  }
}
