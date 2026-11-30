import { canExportWorkspace, csvRow, DELETED_MESSAGE_TEXT, DELETED_USER_ID, DELETED_USER_NAME, emojiName, huddleToSlack, reactionSummary, readableBody, slackTs, type ExportOptions, type ExportReport } from '@huddle/shared';
import { one, q } from '../../db';
import { storage } from '../storage';
import { audit } from '../audit';
import { config } from '../../config';
import { deliver } from '../mailer';
import { render } from '../emails/layout';
import { ZipWriter } from './zip';
import { addCollabToZip } from './collabExport';
import { addEditHistoryToZip } from '../chan';
import { checkCancel, dataioConfig, fileSize, jobPath, newJobFile, persistJobFile, progressReporter } from './core';

/**
 * Exports.
 *
 * Workspace export (admins): a Slack-compatible ZIP — users.json, channels.json, groups.json, and for
 * owners who ask, dms.json/mpims.json; one folder per conversation with a JSON file per UTC day; files
 * under __uploads/<id>/ when included; csv/<channel>.csv when asked. Huddle's own importer (and other
 * tools that read Slack exports) can import it again.
 *
 * Personal export ("Download my data"): your profile, every message you wrote in the workspace (with
 * where it was posted), your reactions and the files you uploaded.
 */

const PAGE = 2000;
const tsOf = (r: { sec: string | number; us: number }) => `${r.sec}.${String(r.us).padStart(6, '0')}`;
const TS_COLS = `floor(extract(epoch from m.created_at))::bigint AS sec, (extract(microseconds from m.created_at)::bigint % 1000000)::int AS us`;
const day = (iso: string) => iso.slice(0, 10);
const safeName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'file';

async function memberInfo(workspaceId: string, userId: string) {
  return one(
    `SELECT wm.role, wm.deactivated_at FROM workspace_members wm WHERE wm.workspace_id=$1 AND wm.user_id=$2`,
    [workspaceId, userId],
  );
}

/** Messages of one channel in date order, a page at a time, with reactions, files and pins. */
async function* channelMessages(channelId: string, workspaceId: string, from: string | null, to: string | null) {
  let after: { at: string; id: string } | null = null;
  for (;;) {
    const rows: any[] = await q(
      `SELECT m.*, ${TS_COLS},
              floor(extract(epoch from p.created_at))::bigint AS p_sec, (extract(microseconds from p.created_at)::bigint % 1000000)::int AS p_us,
              EXISTS (SELECT 1 FROM pins pn WHERE pn.message_id=m.id) AS pinned
       FROM messages m LEFT JOIN messages p ON p.id = m.parent_id
       WHERE m.channel_id=$1 AND m.workspace_id=$2
         AND ($3::date IS NULL OR m.created_at >= $3::date)
         AND ($4::date IS NULL OR m.created_at < $4::date + 1)
         AND ($5::timestamptz IS NULL OR (m.created_at, m.id) > ($5::timestamptz, $6::uuid))
       ORDER BY m.created_at, m.id LIMIT ${PAGE}`,
      [channelId, workspaceId, from, to, after?.at ?? null, after?.id ?? null],
    );
    if (!rows.length) return;
    const ids = rows.map((r) => r.id);
    const [reacts, files] = await Promise.all([
      q(`SELECT message_id, emoji, user_id FROM reactions WHERE message_id = ANY($1) ORDER BY created_at`, [ids]),
      q(`SELECT * FROM attachments WHERE message_id = ANY($1) AND workspace_id=$2 ORDER BY created_at`, [ids, workspaceId]),
    ]);
    for (const r of rows) {
      r.reactions = reacts.filter((x) => x.message_id === r.id);
      r.files = files.filter((x) => x.message_id === r.id);
    }
    yield rows;
    if (rows.length < PAGE) return;
    after = { at: rows[rows.length - 1].created_at, id: rows[rows.length - 1].id };
  }
}

function slackReactions(list: { emoji: string; user_id: string }[]) {
  const by = new Map<string, string[]>();
  for (const r of list) {
    const name = r.emoji.startsWith(':') ? r.emoji.replace(/:/g, '') : emojiName(r.emoji) ?? r.emoji;
    if (!by.has(name)) by.set(name, []);
    by.get(name)!.push(r.user_id);
  }
  return [...by].map(([name, users]) => ({ name, users, count: users.length }));
}

const README = `This archive was exported from Huddle.

Layout (compatible with Slack's "Export workspace data" format):
  users.json            people (ids are Huddle ids)
  channels.json         public channels
  groups.json           private channels
  dms.json, mpims.json  direct messages (only in owner exports that include them)
  <channel>/<day>.json  messages per day (UTC); DMs use the conversation id as folder name
  __uploads/<id>/<name> files, when included
  csv/<channel>.csv     one CSV per channel, when included
  canvases/<title>.md   canvases as Markdown, with a .json copy (standalone ones and those of the exported channels)
  lists/<title>.csv     lists as CSV, with a .json copy (columns and items)

Canvases and lists aren't imported back by the Slack importer (Slack has no such objects).

Import it into another Huddle workspace from Admin → Import & export.
`;

export async function runWorkspaceExport(job: any): Promise<ExportReport> {
  const w = job.workspace_id as string;
  const opts = job.options as ExportOptions;
  const me = job.created_by ? await memberInfo(w, job.created_by) : null;
  if (!me || me.deactivated_at || !canExportWorkspace(me.role)) throw new Error('Only workspace owners can export workspace data.'); // harden (P0-15)
  const kinds = ['public', 'private', ...(opts.includeDirectMessages && me.role === 'owner' ? ['dm', 'group_dm'] : [])];
  const progress = progressReporter(job.id);
  await progress.set('Collecting channels', 0, 1, true);
  const ws = await one(`SELECT name, slug FROM workspaces WHERE id=$1`, [w]);
  const channels = await q(
    `SELECT c.*, COALESCE(array_agg(cm.user_id) FILTER (WHERE cm.user_id IS NOT NULL), '{}') AS member_ids
     FROM channels c LEFT JOIN channel_members cm ON cm.channel_id = c.id
     WHERE c.workspace_id=$1 AND c.kind = ANY($2) AND (cardinality($3::uuid[]) = 0 OR c.id = ANY($3::uuid[]))
     GROUP BY c.id ORDER BY c.kind, c.name`,
    [w, kinds, opts.channelIds ?? []],
  );
  const members = await q(
    `SELECT wm.*, u.email, u.display_name, u.avatar_url, u.is_bot, p.email AS claim_email, p.user_id AS placeholder
     FROM workspace_members wm JOIN users u ON u.id = wm.user_id
     LEFT JOIN dataio_placeholders p ON p.workspace_id = wm.workspace_id AND p.user_id = wm.user_id
     WHERE wm.workspace_id=$1 ORDER BY u.display_name`,
    [w],
  );
  const key = await newJobFile('exports', w, job.id);
  const zip = await ZipWriter.create(jobPath(key));
  const report: ExportReport = { channels: channels.length, messages: 0, files: 0, bytes: 0 };
  try {
    await zip.addBuffer('README.txt', README);
    const users = members.map((m) => {
      const email = m.placeholder ? m.claim_email : m.email;
      return {
        id: m.user_id,
        team_id: w,
        name: (email ?? m.display_name).split('@')[0].toLowerCase().slice(0, 40),
        real_name: m.display_name,
        deleted: !!m.deactivated_at,
        is_bot: !!m.is_bot,
        is_admin: m.role === 'admin' || m.role === 'owner',
        is_owner: m.role === 'owner',
        is_restricted: m.role === 'guest',
        profile: { email: email ?? undefined, real_name: m.display_name, display_name: m.display_name, title: m.title ?? '', image_72: m.avatar_url ?? undefined },
      };
    });
    // harden (P0-9): messages whose author's account was deleted point at one "Deleted user" entry.
    const orphans = await one(`SELECT EXISTS (SELECT 1 FROM messages WHERE workspace_id=$1 AND user_id IS NULL) AS any`, [w]);
    if (orphans?.any)
      users.push({
        id: DELETED_USER_ID,
        team_id: w,
        name: 'deleted-user',
        real_name: DELETED_USER_NAME,
        deleted: true,
        is_bot: false,
        is_admin: false,
        is_owner: false,
        is_restricted: false,
        profile: { email: undefined, real_name: DELETED_USER_NAME, display_name: DELETED_USER_NAME, title: '', image_72: undefined },
      });
    await zip.addBuffer('users.json', JSON.stringify(users, null, 2));
    const names = new Map(channels.map((c) => [c.id as string, c.name as string]));
    const folder = (c: any) => (c.kind === 'public' || c.kind === 'private' ? safeName(c.name) : c.kind === 'group_dm' ? `mpdm-${c.id}` : c.id);
    const meta = (c: any) => ({
      id: c.id,
      name: c.kind === 'group_dm' ? `mpdm-${c.id}` : c.kind === 'dm' ? undefined : c.name,
      created: Math.floor(Date.parse(c.created_at) / 1000),
      creator: c.created_by,
      is_archived: c.is_archived,
      is_general: c.is_default,
      members: c.member_ids,
      topic: { value: c.topic, creator: '', last_set: 0 },
      purpose: { value: c.description, creator: '', last_set: 0 },
    });
    const of = (k: string) => channels.filter((c) => c.kind === k).map(meta);
    await zip.addBuffer('channels.json', JSON.stringify(of('public'), null, 2));
    await zip.addBuffer('groups.json', JSON.stringify(of('private'), null, 2));
    if (kinds.includes('dm')) {
      await zip.addBuffer('dms.json', JSON.stringify(of('dm'), null, 2));
      await zip.addBuffer('mpims.json', JSON.stringify(of('group_dm'), null, 2));
    }
    const resolve = { channelName: (id: string) => names.get(id) };
    const emails = new Map(users.map((u) => [u.id, u.profile.email ?? '']));
    const displayNames = new Map(members.map((m) => [m.user_id as string, m.display_name as string]));

    let i = 0;
    for (const c of channels) {
      await checkCancel(job.id);
      await progress.set(c.kind === 'public' || c.kind === 'private' ? `Exporting #${c.name}` : 'Exporting direct messages', i++, channels.length);
      let current: string | null = null;
      let bucket: unknown[] = [];
      let csv = opts.includeCsv ? csvRow(['timestamp', 'channel', 'author', 'author_email', 'text', 'thread_ts', 'ts', 'edited_at', 'reactions', 'files']) : '';
      const flush = async () => {
        if (current && bucket.length) await zip.addBuffer(`${folder(c)}/${current}.json`, JSON.stringify(bucket, null, 2));
        bucket = [];
      };
      for await (const page of channelMessages(c.id, w, opts.from, opts.to)) {
        for (const m of page) {
          const d = day(m.created_at);
          if (d !== current) {
            await flush();
            current = d;
          }
          const ts = tsOf(m);
          const author = m.user_id ?? DELETED_USER_ID;
          const parentTs0 = m.parent_id && m.p_sec != null ? `${m.p_sec}.${String(m.p_us).padStart(6, '0')}` : null;
          if (m.deleted_at) {
            // harden (P0-9): a deleted thread root kept for its replies — Slack's "tombstone", no content.
            bucket.push({ type: 'message', subtype: 'tombstone', hidden: true, user: author, text: DELETED_MESSAGE_TEXT, ts, thread_ts: ts, reply_count: m.reply_count });
            if (opts.includeCsv)
              csv += csvRow([m.created_at, c.kind === 'public' || c.kind === 'private' ? c.name : folder(c), '', '', DELETED_MESSAGE_TEXT, parentTs0 ?? '', ts, '', '', '']);
            report.messages++;
            continue;
          }
          const files: unknown[] = [];
          for (const f of m.files) {
            const entry = { id: f.id, name: f.filename, title: f.filename, mimetype: f.mime_type, size: f.size };
            if (opts.includeFiles) {
              await zip.addStream(zip.uniqueName(`__uploads/${f.id}/${safeName(f.filename)}`), () => storage.stream(f.storage_key)).then(
                () => report.files++,
                () => {},
              );
            }
            files.push(entry);
          }
          const text = huddleToSlack(m.body, resolve);
          const parentTs = parentTs0;
          bucket.push({
            type: 'message',
            ...(m.parent_id && m.also_in_channel ? { subtype: 'thread_broadcast' } : {}),
            user: author,
            ...(m.user_id ? {} : { user_profile: { real_name: DELETED_USER_NAME, display_name: DELETED_USER_NAME } }),
            text,
            ts,
            ...(parentTs ? { thread_ts: parentTs, parent_user_id: undefined } : m.reply_count > 0 ? { thread_ts: ts, reply_count: m.reply_count } : {}),
            ...(m.edited_at ? { edited: { user: author, ts: slackTs(m.edited_at) } } : {}),
            ...(m.reactions.length ? { reactions: slackReactions(m.reactions) } : {}),
            ...(files.length ? { files } : {}),
            ...(m.pinned ? { pinned_to: [c.id] } : {}),
          });
          if (opts.includeCsv) {
            csv += csvRow([
              m.created_at,
              c.kind === 'public' || c.kind === 'private' ? c.name : folder(c),
              m.user_id ? displayNames.get(m.user_id) ?? '' : DELETED_USER_NAME,
              m.user_id ? emails.get(m.user_id) ?? '' : '',
              readableBody(m.body, { user: (id) => displayNames.get(id), channel: (id) => names.get(id) }),
              parentTs ?? '',
              ts,
              m.edited_at ?? '',
              reactionSummary(m.reactions.map((r: any) => r.emoji)),
              m.files.map((f: any) => f.filename).join('; '),
            ]);
          }
          report.messages++;
        }
        await q(`UPDATE dataio_jobs SET heartbeat_at=now() WHERE id=$1`, [job.id]);
      }
      await flush();
      if (opts.includeCsv) await zip.addBuffer(`csv/${folder(c)}.csv`, '\uFEFF' + csv);
    }
    await addCollabToZip(zip, w, { channelIds: channels.map((c) => c.id) }); // collab: canvases + lists
    await addEditHistoryToZip(zip, w, channels.map((c) => c.id)); // chan: previous versions of edited messages
    await zip.finish();
  } catch (e) {
    await zip.abort();
    throw e;
  }
  report.bytes = await fileSize(key);
  await persistJobFile(key); // scale: to the bucket when files live in S3
  await finishExport(job, key, report.bytes);
  await audit(w, job.created_by, 'dataio.export.completed', { type: 'export', id: job.id }, {
    channels: report.channels,
    messages: report.messages,
    files: report.files,
    includeDirectMessages: kinds.includes('dm'),
    from: opts.from,
    to: opts.to,
  });
  await notifyReady(job, ws?.name ?? 'your workspace', false);
  return report;
}

export async function runPersonalExport(job: any): Promise<ExportReport> {
  const w = job.workspace_id as string;
  const uid = job.created_by as string;
  const me = await memberInfo(w, uid);
  if (!me || me.deactivated_at) throw new Error('You are no longer a member of this workspace.');
  const progress = progressReporter(job.id);
  await progress.set('Collecting your profile', 0, 1, true);
  const ws = await one(`SELECT name FROM workspaces WHERE id=$1`, [w]);
  const user = await one(
    `SELECT u.id, u.email, u.display_name, u.pronouns, u.phone, u.timezone, u.avatar_url, u.created_at, wm.role, wm.title, wm.status_text, wm.status_emoji, wm.joined_at
     FROM users u JOIN workspace_members wm ON wm.user_id=u.id AND wm.workspace_id=$2 WHERE u.id=$1`,
    [uid, w],
  );
  const profile = await one(`SELECT * FROM member_profiles WHERE workspace_id=$1 AND user_id=$2`, [w, uid]).catch(() => null);
  const key = await newJobFile('exports', w, job.id);
  const zip = await ZipWriter.create(jobPath(key));
  const report: ExportReport = { channels: 0, messages: 0, files: 0, bytes: 0 };
  try {
    await zip.addBuffer(
      'profile.json',
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          workspace: { id: w, name: ws?.name },
          account: { id: user.id, email: user.email, displayName: user.display_name, pronouns: user.pronouns, phone: user.phone, timezone: user.timezone, avatarUrl: user.avatar_url, createdAt: user.created_at },
          membership: { role: user.role, title: user.title, status: `${user.status_emoji} ${user.status_text}`.trim(), joinedAt: user.joined_at },
          profile: profile ? Object.fromEntries(Object.entries(profile).filter(([k]) => !['workspace_id', 'user_id'].includes(k))) : null,
        },
        null,
        2,
      ),
    );
    const messages: unknown[] = [];
    let csv = csvRow(['created_at', 'conversation', 'kind', 'thread_parent_id', 'text', 'edited_at', 'files']);
    let after: { at: string; id: string } | null = null;
    for (;;) {
      await checkCancel(job.id);
      const rows: any[] = await q(
        `SELECT m.id, m.parent_id, m.body, m.created_at, m.edited_at, m.deleted_at, c.id AS channel_id, c.name AS channel_name, c.kind AS channel_kind
         FROM messages m JOIN channels c ON c.id = m.channel_id
         WHERE m.workspace_id=$1 AND m.user_id=$2 AND ($3::timestamptz IS NULL OR (m.created_at, m.id) > ($3::timestamptz, $4::uuid))
         ORDER BY m.created_at, m.id LIMIT ${PAGE}`,
        [w, uid, after?.at ?? null, after?.id ?? null],
      );
      if (!rows.length) break;
      const files = await q(`SELECT id, message_id, filename FROM attachments WHERE message_id = ANY($1)`, [rows.map((r) => r.id)]);
      for (const m of rows) {
        const conv = m.channel_kind === 'public' || m.channel_kind === 'private' ? `#${m.channel_name}` : 'Direct message';
        const mine = files.filter((f) => f.message_id === m.id);
        messages.push({ id: m.id, conversation: { id: m.channel_id, name: conv, kind: m.channel_kind }, threadParentId: m.parent_id, ...(m.deleted_at ? { deleted: true } : {}), text: m.body, createdAt: m.created_at, editedAt: m.edited_at, files: mine.map((f) => `files/${f.id}-${safeName(f.filename)}`) });
        csv += csvRow([m.created_at, conv, m.channel_kind, m.parent_id ?? '', m.body, m.edited_at ?? '', mine.map((f) => f.filename).join('; ')]);
      }
      report.messages += rows.length;
      await progress.set('Collecting your messages', report.messages, report.messages);
      if (rows.length < PAGE) break;
      after = { at: rows[rows.length - 1].created_at, id: rows[rows.length - 1].id };
    }
    await zip.addBuffer('messages.json', JSON.stringify(messages, null, 2));
    await zip.addBuffer('messages.csv', '\uFEFF' + csv);
    const reactions = await q(
      `SELECT r.message_id, r.emoji, r.created_at FROM reactions r WHERE r.workspace_id=$1 AND r.user_id=$2 ORDER BY r.created_at`,
      [w, uid],
    );
    await zip.addBuffer('reactions.json', JSON.stringify(reactions.map((r) => ({ messageId: r.message_id, emoji: r.emoji, createdAt: r.created_at })), null, 2));
    const uploads = await q(`SELECT * FROM attachments WHERE workspace_id=$1 AND uploader_id=$2 ORDER BY created_at`, [w, uid]);
    let n = 0;
    for (const f of uploads) {
      await progress.set('Adding your files', n++, uploads.length);
      await zip.addStream(zip.uniqueName(`files/${f.id}-${safeName(f.filename)}`), () => storage.stream(f.storage_key)).then(
        () => report.files++,
        () => {},
      );
    }
    await addCollabToZip(zip, w, { createdBy: uid, role: user.role }); // collab: canvases + lists you created
    await zip.finish();
  } catch (e) {
    await zip.abort();
    throw e;
  }
  report.bytes = await fileSize(key);
  await persistJobFile(key); // scale: to the bucket when files live in S3
  await finishExport(job, key, report.bytes);
  await audit(w, uid, 'dataio.personal_export.completed', { type: 'user', id: uid }, { messages: report.messages, files: report.files });
  await notifyReady(job, ws?.name ?? 'your workspace', true);
  return report;
}

async function finishExport(job: any, key: string, size: number) {
  await q(`UPDATE dataio_jobs SET file_key=$2, file_size=$3, expires_at = now() + make_interval(days => $4) WHERE id=$1`, [
    job.id,
    key,
    size,
    dataioConfig.exportTtlDays,
  ]);
}

/** Email the person who asked: the link opens the app, where the download needs them signed in. */
async function notifyReady(job: any, workspaceName: string, personal: boolean) {
  const u = job.created_by ? await one(`SELECT email, display_name FROM users WHERE id=$1`, [job.created_by]) : null;
  if (!u) return;
  const url = personal ? `${config.appUrl}/w/${job.workspace_id}` : `${config.appUrl}/w/${job.workspace_id}/admin/dataio`;
  deliver(
    render({
      to: u.email,
      subject: personal ? `Your data from ${workspaceName} is ready` : `Your export of ${workspaceName} is ready`,
      heading: personal ? 'Your data is ready to download' : 'Your workspace export is ready',
      paragraphs: [
        `Hi ${u.display_name},`,
        personal
          ? `The archive with your profile, messages and files from ${workspaceName} is ready.`
          : `The export of ${workspaceName} you asked for is ready.`,
        `${personal ? 'Download it from Preferences → Your data' : 'Download it from Admin → Import & export'} (you’ll need to be signed in). The download works for ${dataioConfig.exportTtlDays} days.`,
      ],
      button: { label: 'Open downloads', url },
      footer: 'If you didn’t ask for this, tell a workspace admin.',
    }),
  );
}
