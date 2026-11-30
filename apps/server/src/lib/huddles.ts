import { AccessToken, RoomConfiguration, RoomServiceClient, TrackSource, WebhookReceiver } from 'livekit-server-sdk';
import { scopeHuddles } from './clients/huddles';
import {
  HUDDLE_RING_MS,
  HUDDLE_STARTED_TEXT,
  HUDDLE_TOKEN_TTL_SECONDS,
  huddleSettings,
  huddleSummaryText,
  isDndActive,
  type Huddle,
  type HuddleCapability,
  type HuddleJoin,
  type HuddleRing,
  type NotificationPayload,
  type WorkspaceSettings,
} from '@huddle/shared';
import { one, pool, q, tx, type Queryable } from '../db';
import { emit, rooms } from '../realtime';
import { HttpError, notFound, forbidden } from './errors';
import { livekitRuntime } from './runtimeConfig';
import { hydrateMessages } from './serialize';
import { addChannelMembers, loadChannel, type Tenant } from './tenant';
import { badgeCount, loadPrefs, sendWebPush, userClients } from './notify';
import { mobileDevices, sendMobilePush } from './notify/mobile';
import { isActiveSomewhere } from './notify/presence';

/**
 * huddles: live calls in a channel or DM on a self-hosted LiveKit server.
 *
 *  - The LiveKit room name is the huddle id; a participant's identity is their user id.
 *  - Tokens are only issued to people who can see the conversation (loadChannel), are short-lived,
 *    and only grant joining that one room (publish mic/camera/screen, subscribe, data).
 *  - State (who's in, when it started and ended) is kept in the database from three sources:
 *    what clients report (join → in, leave → out), LiveKit's signed webhooks, and a 15-second
 *    reconcile poll of LiveKit's API (jobs.ts), so a misconfigured webhook doesn't leave
 *    huddles "live" forever.
 *  - A huddle ends when the last person leaves; its message turns into
 *    "A huddle happened · 3 participants · 25 min".
 */

/** How long someone counts as "in" after getting a token before LiveKit must confirm it (reconcile). */
export const JOIN_GRACE_MS = 45_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// ---------------------------------------------------------------- LiveKit API (overridable for tests)

export interface RoomApi {
  listParticipants(room: string): Promise<{ identity: string; sid: string }[]>;
  deleteRoom(room: string): Promise<void>;
  listRooms(): Promise<{ name: string }[]>;
}
type Rt = ReturnType<typeof livekitRuntime>;
let roomApiFactory: ((rt: Rt) => RoomApi) | null = null;
let cached: { key: string; api: RoomApi } | null = null;

/** Tests: replace the LiveKit RoomService client (null restores the real one). */
export function setRoomApiForTests(f: ((rt: Rt) => RoomApi) | null) {
  roomApiFactory = f;
  cached = null;
}

export function roomApi(): RoomApi | null {
  const rt = livekitRuntime();
  if (!rt.configured) return null;
  if (roomApiFactory) return roomApiFactory(rt);
  const key = `${rt.apiUrl.value}|${rt.apiKey.value}|${rt.apiSecret.value}`;
  if (cached?.key !== key) cached = { key, api: new RoomServiceClient(rt.apiUrl.value, rt.apiKey.value, rt.apiSecret.value) };
  return cached.api;
}

/** LiveKit says the room doesn't exist (as opposed to "couldn't reach LiveKit"). */
const isNotFound = (e: any) => e?.code === 'not_found' || e?.status === 404 || /not.?found|does not exist/i.test(String(e?.message ?? ''));

/** URL for clients: LiveKit accepts ws(s); http(s) values are converted. */
export const clientUrl = (u: string) => u.replace(/^http(s?):/, 'ws$1:');

// ---------------------------------------------------------------- capability

export function capabilityFor(settings: WorkspaceSettings): HuddleCapability {
  const s = huddleSettings(settings);
  const configured = livekitRuntime().configured;
  return { available: configured && s.enabled, configured, enabled: s.enabled, maxParticipants: s.maxParticipants };
}

function requireAvailable(t: Tenant) {
  const c = capabilityFor(t.settings);
  if (!c.enabled) throw new HttpError(403, 'huddles_disabled', 'Huddles are turned off in this workspace');
  if (!c.configured) throw new HttpError(503, 'huddles_unavailable', 'Huddles aren’t set up on this server yet');
  return c;
}

// ---------------------------------------------------------------- serialization

export async function toHuddles(rows: any[], db: Queryable = pool): Promise<Huddle[]> {
  if (!rows.length) return [];
  const parts = await q(
    `SELECT huddle_id, user_id, last_joined_at, left_at FROM huddle_participants WHERE huddle_id = ANY($1) ORDER BY first_joined_at, user_id`,
    [rows.map((r) => r.id)],
    db,
  );
  return rows.map((r) => {
    const mine = parts.filter((p) => p.huddle_id === r.id);
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      channelId: r.channel_id,
      startedBy: r.started_by,
      startedAt: r.started_at,
      endedAt: r.ended_at,
      messageId: r.message_id,
      participants: r.ended_at ? [] : mine.filter((p) => !p.left_at).map((p) => ({ userId: p.user_id, joinedAt: p.last_joined_at })),
      everJoinedIds: mine.map((p) => p.user_id),
      peakParticipants: r.peak_participants,
    };
  });
}
export const toHuddle = async (row: any, db?: Queryable) => (await toHuddles([row], db))[0];

const liveRow = (channelId: string, db?: Queryable) => one(`SELECT * FROM huddles WHERE channel_id=$1 AND ended_at IS NULL`, [channelId], db);

/** A huddle the caller can see (via the conversation), else 404. */
export async function loadHuddle(t: Tenant, hid: string) {
  if (!UUID.test(hid)) throw notFound('Huddle not found');
  const row = await one(`SELECT * FROM huddles WHERE id=$1 AND workspace_id=$2`, [hid, t.workspace.id]);
  if (!row) throw notFound('Huddle not found');
  const { channel } = await loadChannel(t, row.channel_id).catch(() => {
    throw notFound('Huddle not found');
  });
  return { row, channel };
}

async function broadcast(row: any) {
  const huddle = await toHuddle(row);
  emit()?.to(rooms.ch(row.channel_id)).emit('huddle.updated', { workspaceId: row.workspace_id, channelId: row.channel_id, huddle });
  return huddle;
}

async function emitMessage(messageId: string | null, viewerId: string, event: 'message.created' | 'message.updated') {
  if (!messageId) return;
  const row = await one(`SELECT * FROM messages WHERE id=$1`, [messageId]);
  if (!row) return;
  const [m] = await hydrateMessages([row], viewerId, undefined, { raw: true });
  emit()?.to(rooms.ch(row.channel_id)).emit(event, { message: { ...m, saved: event === 'message.created' ? false : undefined } });
}

// ---------------------------------------------------------------- participant state

/** Someone is in the huddle (token issued, webhook, or reconcile). No-op once it ended. */
export async function markJoined(huddleId: string, userId: string, opts: { sid?: string | null; resetSid?: boolean } = {}) {
  const r = await one(
    `INSERT INTO huddle_participants (huddle_id, user_id, workspace_id, livekit_sid)
     SELECT h.id, $2, h.workspace_id, $3 FROM huddles h WHERE h.id=$1 AND h.ended_at IS NULL
     ON CONFLICT (huddle_id, user_id) DO UPDATE SET
       last_joined_at = CASE WHEN $4 OR huddle_participants.left_at IS NOT NULL THEN now() ELSE huddle_participants.last_joined_at END,
       left_at = NULL,
       livekit_sid = CASE WHEN $4 THEN EXCLUDED.livekit_sid ELSE COALESCE(EXCLUDED.livekit_sid, huddle_participants.livekit_sid) END
     RETURNING (xmax = 0) AS inserted`,
    [huddleId, userId, opts.sid ?? null, !!opts.resetSid],
  );
  if (!r) return null;
  const row = await one(
    `UPDATE huddles SET peak_participants = GREATEST(peak_participants,
       (SELECT count(*)::int FROM huddle_participants WHERE huddle_id=$1 AND left_at IS NULL))
     WHERE id=$1 RETURNING *`,
    [huddleId],
  );
  emit()?.to(rooms.user(userId)).emit('huddle.ring.ended', { workspaceId: row.workspace_id, huddleId });
  return broadcast(row);
}

/**
 * Someone left. With `sid`, only if it's their current LiveKit connection (a late "left" from a
 * device they moved away from is ignored). Ends the huddle when nobody is left.
 */
export async function markLeft(huddleId: string, userId: string, opts: { sid?: string } = {}) {
  const r = await one(
    `UPDATE huddle_participants SET left_at=now()
     WHERE huddle_id=$1 AND user_id=$2 AND left_at IS NULL AND ($3::text IS NULL OR livekit_sid = $3)
     RETURNING huddle_id`,
    [huddleId, userId, opts.sid ?? null],
  );
  if (!r) return null;
  const left = await one(`SELECT count(*)::int AS n FROM huddle_participants WHERE huddle_id=$1 AND left_at IS NULL`, [huddleId]);
  if (left.n === 0) return endHuddle(huddleId);
  const row = await one(`SELECT * FROM huddles WHERE id=$1`, [huddleId]);
  return row ? broadcast(row) : null;
}

/** End a huddle (idempotent): everyone out, the message becomes the summary, the LiveKit room closes. */
export async function endHuddle(huddleId: string): Promise<Huddle | null> {
  const row = await tx(async (c) => {
    const h = await one(`UPDATE huddles SET ended_at=now() WHERE id=$1 AND ended_at IS NULL RETURNING *`, [huddleId], c);
    if (!h) return null;
    await q(`UPDATE huddle_participants SET left_at=now() WHERE huddle_id=$1 AND left_at IS NULL`, [huddleId], c);
    const n = (await one(`SELECT count(*)::int AS n FROM huddle_participants WHERE huddle_id=$1`, [huddleId], c)).n as number;
    const ms = new Date(h.ended_at).getTime() - new Date(h.started_at).getTime();
    if (h.message_id) await q(`UPDATE messages SET body=$2 WHERE id=$1`, [h.message_id, huddleSummaryText(Math.max(1, n), ms)], c);
    return h;
  });
  if (!row) return null;
  const huddle = await broadcast(row);
  emit()?.to(rooms.ch(row.channel_id)).emit('huddle.ring.ended', { workspaceId: row.workspace_id, huddleId });
  await emitMessage(row.message_id, row.started_by ?? '', 'message.updated');
  // Disconnects anyone still connected (e.g. huddles turned off). Best effort.
  roomApi()
    ?.deleteRoom(huddleId)
    .catch(() => {});
  return huddle;
}

// ---------------------------------------------------------------- tokens

async function issueToken(t: Tenant, huddleId: string, max: number): Promise<{ token: string; url: string; expiresAt: string }> {
  const rt = livekitRuntime();
  const me = await one(`SELECT display_name, avatar_url FROM users WHERE id=$1`, [t.userId]);
  const at = new AccessToken(rt.apiKey.value, rt.apiSecret.value, {
    identity: t.userId,
    name: me?.display_name ?? 'Someone',
    ttl: HUDDLE_TOKEN_TTL_SECONDS,
    metadata: JSON.stringify({ workspaceId: t.workspace.id }),
  });
  at.addGrant({
    roomJoin: true,
    room: huddleId,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
    canPublishSources: [TrackSource.MICROPHONE, TrackSource.CAMERA, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO],
    canUpdateOwnMetadata: false,
  });
  // LiveKit enforces the size limit too, and closes the room soon after everyone has left.
  at.roomConfig = new RoomConfiguration({ name: huddleId, maxParticipants: max, emptyTimeout: 60, departureTimeout: 20 });
  return { token: await at.toJwt(), url: clientUrl(rt.url.value), expiresAt: new Date(Date.now() + HUDDLE_TOKEN_TTL_SECONDS * 1000).toISOString() };
}

/** Make sure the caller is a member of the conversation (public channels: join it, like posting does). */
async function ensureMember(t: Tenant, channel: { id: string; kind: string; isMember?: boolean; isArchived: boolean }) {
  if (channel.isArchived) throw forbidden('This channel is archived');
  if (channel.isMember) return;
  if (channel.kind !== 'public' || t.role === 'guest') throw forbidden('Join the conversation first');
  await addChannelMembers(pool, t.workspace.id, channel.id, [t.userId]);
}

async function joinRow(t: Tenant, row: any): Promise<HuddleJoin> {
  const cap = requireAvailable(t);
  if (row.ended_at) throw new HttpError(409, 'huddle_ended', 'This huddle has ended');
  const others = await one(
    `SELECT count(*)::int AS n FROM huddle_participants WHERE huddle_id=$1 AND left_at IS NULL AND user_id <> $2`,
    [row.id, t.userId],
  );
  if (others.n >= cap.maxParticipants) throw new HttpError(409, 'huddle_full', `This huddle is full (${cap.maxParticipants} people)`);
  // clients: nobody shares a call with someone they may not see (a client and another company's client).
  const hiddenIn = await one(
    `SELECT 1 FROM huddle_participants WHERE huddle_id=$1 AND left_at IS NULL AND user_id <> $2 AND NOT huddle_client_sees($3, $2, user_id) LIMIT 1`,
    [row.id, t.userId, t.workspace.id],
  );
  if (hiddenIn) throw new HttpError(409, 'huddle_unavailable', 'You can’t join this huddle right now. Ask a teammate to start a new one with you.');
  const tok = await issueToken(t, row.id, cap.maxParticipants);
  // Counted as "in" right away (reconcile drops them if they never connect); a new token
  // means a new connection, so forget the old LiveKit sid.
  const huddle = (await markJoined(row.id, t.userId, { resetSid: true })) ?? (await toHuddle(row));
  return { huddle: (await scopeHuddles(t, [huddle]))[0], identity: t.userId, ...tok };
}

/** Start a huddle in a conversation, or join the one that's live there. */
export async function startOrJoin(t: Tenant, channelId: string): Promise<HuddleJoin> {
  requireAvailable(t);
  const { channel } = await loadChannel(t, channelId);
  await ensureMember(t, channel);
  let row = await liveRow(channelId);
  let created = false;
  if (!row) {
    row = await tx(async (c) => {
      const h = await one(
        `INSERT INTO huddles (workspace_id, channel_id, started_by) VALUES ($1,$2,$3)
         ON CONFLICT (channel_id) WHERE ended_at IS NULL DO NOTHING RETURNING *`,
        [t.workspace.id, channelId, t.userId],
        c,
      );
      if (!h) return null; // someone else started one at the same moment
      const m = await one(
        `INSERT INTO messages (workspace_id, channel_id, user_id, body, huddle_id) VALUES ($1,$2,$3,$4,$5) RETURNING id, created_at`,
        [t.workspace.id, channelId, t.userId, HUDDLE_STARTED_TEXT, h.id],
        c,
      );
      await q(`UPDATE channel_members SET last_read_at=$3 WHERE channel_id=$1 AND user_id=$2`, [channelId, t.userId, m.created_at], c);
      return one(`UPDATE huddles SET message_id=$2 WHERE id=$1 RETURNING *`, [h.id, m.id], c);
    });
    if (row) created = true;
    else row = await liveRow(channelId);
    if (!row) throw new HttpError(409, 'huddle_ended', 'That huddle just ended. Try again.');
  }
  const join = await joinRow(t, row);
  if (created) {
    await emitMessage(row.message_id, t.userId, 'message.created');
    // Calls ring in DMs; in channels people see the live indicator instead (and can be invited).
    if (channel.kind === 'dm' || channel.kind === 'group_dm') {
      const others = await q<{ user_id: string }>(`SELECT user_id FROM channel_members WHERE channel_id=$1 AND user_id <> $2`, [channelId, t.userId]);
      await ring(t, row, channel, others.map((o) => o.user_id));
    }
  }
  return join;
}

export async function joinHuddle(t: Tenant, hid: string): Promise<HuddleJoin> {
  requireAvailable(t);
  const { row, channel } = await loadHuddle(t, hid);
  await ensureMember(t, channel);
  return joinRow(t, row);
}

// ---------------------------------------------------------------- ringing

/**
 * Ring people: an incoming-call screen on their open apps, and a push when no app is in the
 * foreground. Skips people in Do Not Disturb, bots, deactivated members and anyone already in.
 * Only people who can see the conversation are rung (callers pass channel members, or check).
 */
export async function ring(t: Tenant, row: any, channel: { id: string; kind: string; name: string }, userIds: string[]) {
  const rung: string[] = [];
  const skipped: string[] = [];
  if (!userIds.length) return { rung, skipped };
  const rows = await q(
    `SELECT wm.user_id, wm.dnd_until, wm.dnd_schedule, u.is_bot,
       EXISTS (SELECT 1 FROM huddle_participants p WHERE p.huddle_id=$3 AND p.user_id=wm.user_id AND p.left_at IS NULL) AS inside
     FROM workspace_members wm JOIN users u ON u.id = wm.user_id
     WHERE wm.workspace_id=$1 AND wm.user_id = ANY($2) AND wm.deactivated_at IS NULL`,
    [t.workspace.id, userIds, row.id],
  );
  const from = await one(`SELECT display_name FROM users WHERE id=$1`, [t.userId]);
  const huddle = await toHuddle(row);
  const now = new Date();
  for (const r of rows) {
    if (r.user_id === t.userId || r.is_bot || r.inside) continue;
    if (isDndActive({ dndUntil: r.dnd_until, dndSchedule: r.dnd_schedule }, now)) {
      skipped.push(r.user_id);
      continue;
    }
    rung.push(r.user_id);
    const payload: HuddleRing = {
      workspaceId: t.workspace.id,
      huddle,
      channelId: channel.id,
      channelKind: channel.kind as HuddleRing['channelKind'],
      channelName: channel.kind === 'public' || channel.kind === 'private' ? channel.name : '',
      fromUserId: t.userId,
      timeoutMs: HUDDLE_RING_MS,
    };
    emit()?.to(rooms.member(t.workspace.id, r.user_id)).emit('huddle.ring', payload);
    pushRing(r.user_id, payload, from?.display_name ?? 'Someone', t.workspace.name).catch((e) => console.error('huddle ring push failed', e?.message ?? e));
  }
  return { rung, skipped };
}

/** Push (phone / browser) only when none of their apps is open in the foreground; the open app rings itself. */
async function pushRing(userId: string, ring: HuddleRing, fromName: string, workspaceName: string) {
  const clients = await userClients(userId);
  if (isActiveSomewhere(clients)) return;
  const prefs = await loadPrefs(ring.workspaceId, userId);
  const isDm = ring.channelKind === 'dm';
  const payload: NotificationPayload = {
    id: `huddle-${ring.huddle.id}`,
    workspaceId: ring.workspaceId,
    workspaceName,
    channelId: ring.channelId,
    messageId: ring.huddle.messageId,
    parentId: null,
    reason: 'dm',
    title: isDm ? `${fromName} is calling you` : `${fromName} invited you to a huddle`,
    body: ring.channelName ? `Huddle in #${ring.channelName} · tap to join` : 'Huddle · tap to join',
    path: `/w/${ring.workspaceId}/c/${ring.channelId}?huddle=${ring.huddle.id}`,
    sound: prefs.sounds,
  };
  if (prefs.mobilePush) {
    const devices = await mobileDevices(userId);
    if (devices.length) {
      const badge = await badgeCount(userId);
      await sendMobilePush(devices, {
        title: payload.title,
        body: payload.body,
        sound: payload.sound ? 'default' : null,
        badge,
        channelId: 'messages',
        priority: 'high',
        threadId: payload.channelId,
        data: { url: `huddle:/${payload.path}`, workspaceId: payload.workspaceId, channelId: payload.channelId, huddleId: ring.huddle.id, id: payload.id },
      });
    }
  }
  if (prefs.webPush) await sendWebPush(userId, payload);
}

// ---------------------------------------------------------------- webhooks + reconcile

/**
 * A LiveKit webhook (signed with our API secret: a JWT in Authorization carrying the body's
 * sha256). Throws 401 for a bad signature. Returns what it did, for tests and logs.
 */
export async function handleWebhook(body: string, auth: string | undefined): Promise<string> {
  const rt = livekitRuntime();
  if (!rt.configured) throw new HttpError(404, 'not_found', 'Not found');
  let ev;
  try {
    ev = await new WebhookReceiver(rt.apiKey.value, rt.apiSecret.value).receive(body, auth);
  } catch {
    throw new HttpError(401, 'invalid_signature', 'Invalid webhook signature');
  }
  const room = ev.room?.name ?? '';
  if (!UUID.test(room)) return 'ignored';
  const h = await one(`SELECT id, workspace_id FROM huddles WHERE id=$1`, [room]);
  if (!h) return 'ignored';
  const identity = ev.participant?.identity ?? '';
  const sid = ev.participant?.sid || undefined;
  switch (ev.event) {
    case 'participant_joined': {
      if (!UUID.test(identity)) return 'ignored';
      // Only people who are (still) members of the workspace count.
      const m = await one(`SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 AND deactivated_at IS NULL`, [h.workspace_id, identity]);
      if (!m) return 'ignored';
      await markJoined(room, identity, { sid: sid ?? null, resetSid: true });
      return 'joined';
    }
    case 'participant_left':
    case 'participant_connection_aborted':
      if (!UUID.test(identity)) return 'ignored';
      await markLeft(room, identity, { sid });
      return 'left';
    case 'room_finished':
      await endHuddle(room);
      return 'ended';
    default:
      return 'ignored';
  }
}

/**
 * Every 15 seconds (jobs.ts): compare live huddles with LiveKit's view of each room. Catches
 * missed or misconfigured webhooks, closed tabs and people who never connected. If LiveKit
 * can't be reached nothing changes, except huddles live for over 12 hours are ended.
 */
export async function reconcileHuddles(): Promise<number> {
  const live = await q(`SELECT * FROM huddles WHERE ended_at IS NULL`);
  if (!live.length) return 0;
  const api = roomApi();
  let changed = 0;
  for (const h of live) {
    let present: Map<string, string> | null = null;
    if (api) {
      try {
        present = new Map((await api.listParticipants(h.id)).map((p) => [p.identity, p.sid]));
      } catch (e) {
        present = isNotFound(e) ? new Map() : null;
      }
    }
    if (!present) {
      if (Date.now() - new Date(h.started_at).getTime() > 12 * 3600_000 && (await endHuddle(h.id))) changed++;
      continue;
    }
    const inside = await q(`SELECT user_id, last_joined_at FROM huddle_participants WHERE huddle_id=$1 AND left_at IS NULL`, [h.id]);
    const stale = Date.now() - JOIN_GRACE_MS;
    for (const p of inside) {
      if (!present.has(p.user_id) && new Date(p.last_joined_at).getTime() < stale) {
        await markLeft(h.id, p.user_id);
        changed++;
      }
    }
    for (const [identity, sid] of present) {
      if (!UUID.test(identity) || inside.some((p) => p.user_id === identity)) continue;
      const m = await one(`SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 AND deactivated_at IS NULL`, [h.workspace_id, identity]);
      if (m && (await markJoined(h.id, identity, { sid, resetSid: true }))) changed++;
    }
    // Nobody ever made it in.
    if (!inside.length && !present.size && new Date(h.started_at).getTime() < stale && (await endHuddle(h.id))) changed++;
  }
  return changed;
}

/** End every live huddle in a workspace (huddles turned off). */
export async function endWorkspaceHuddles(workspaceId: string): Promise<number> {
  const live = await q<{ id: string }>(`SELECT id FROM huddles WHERE workspace_id=$1 AND ended_at IS NULL`, [workspaceId]);
  let n = 0;
  for (const h of live) if (await endHuddle(h.id)) n++;
  return n;
}
