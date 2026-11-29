/**
 * huddles: live audio/video/screen-share calls in a channel or DM, carried by a self-hosted
 * LiveKit server (open-source SFU), plus Clips (short recorded audio/video messages).
 *
 * Shared by the server (validation, summary text) and the web and mobile apps.
 * Only type imports from ./types here (types.ts must stay free of cycles).
 */
import type { Attachment, ChannelKind, Role, WorkspaceSettings } from './types';
import type { SecretStatus, ValueSource } from './platform';

// ---------------------------------------------------------------- workspace settings

export interface HuddleSettings {
  /** Members can start and join huddles in this workspace. */
  enabled: boolean;
  /** Most people in one huddle at once. */
  maxParticipants: number;
}
export const DEFAULT_HUDDLE_SETTINGS: HuddleSettings = { enabled: true, maxParticipants: 50 };
export const MAX_HUDDLE_PARTICIPANTS = 200;

declare module './types' {
  interface WorkspaceSettings {
    /** Missing = DEFAULT_HUDDLE_SETTINGS. */
    huddles?: HuddleSettings;
  }
  interface Message {
    /** This message announces a huddle (render it as a huddle card). */
    huddleId?: string | null;
  }
}

export function huddleSettings(s: Partial<Pick<WorkspaceSettings, 'huddles'>> | null | undefined): HuddleSettings {
  const h = s?.huddles;
  const max = Number(h?.maxParticipants);
  return {
    enabled: typeof h?.enabled === 'boolean' ? h.enabled : DEFAULT_HUDDLE_SETTINGS.enabled,
    maxParticipants: Number.isInteger(max) && max >= 2 && max <= MAX_HUDDLE_PARTICIPANTS ? max : DEFAULT_HUDDLE_SETTINGS.maxParticipants,
  };
}

// ---------------------------------------------------------------- state

export interface HuddleParticipant {
  userId: string;
  /** When they (last) joined. */
  joinedAt: string;
}

export interface Huddle {
  id: string;
  workspaceId: string;
  channelId: string;
  startedBy: string | null;
  startedAt: string;
  /** null while it's live. */
  endedAt: string | null;
  /** The huddle message in the channel; its thread is the huddle chat. */
  messageId: string | null;
  /** In the huddle right now (empty once it ended). */
  participants: HuddleParticipant[];
  /** Everyone who joined at some point, first joiners first. */
  everJoinedIds: string[];
  peakParticipants: number;
}

export const isLive = (h: Pick<Huddle, 'endedAt'> | null | undefined): boolean => !!h && !h.endedAt;

/** What a client needs to know before showing huddle buttons. */
export interface HuddleCapability {
  /** Buttons are shown: LiveKit is set up on this server and the workspace allows huddles. */
  available: boolean;
  /** LiveKit URL, key and secret are set (platform). */
  configured: boolean;
  /** Workspace admins allow huddles. */
  enabled: boolean;
  maxParticipants: number;
}

/** POST …/huddle: a short-lived LiveKit access token for this huddle's room. */
export interface HuddleJoin {
  huddle: Huddle;
  /** LiveKit server URL for the client (wss://…). */
  url: string;
  token: string;
  /** Token expiry; the connection itself is kept alive by LiveKit after joining. */
  expiresAt: string;
  /** Your LiveKit identity (your user id). */
  identity: string;
}

export interface HuddleRing {
  workspaceId: string;
  huddle: Huddle;
  channelId: string;
  channelKind: ChannelKind;
  /** "#design" or "" for DMs. */
  channelName: string;
  fromUserId: string;
  /** Ringing stops by itself after this many ms (clients show a missed call). */
  timeoutMs: number;
}

export const HUDDLE_RING_MS = 30_000;
/** Access tokens are only good for connecting; LiveKit refreshes them for connected clients. */
export const HUDDLE_TOKEN_TTL_SECONDS = 10 * 60;

/** Data-channel topic for in-huddle emoji reactions. */
export const HUDDLE_REACTION_TOPIC = 'huddle.reaction';
export const HUDDLE_REACTIONS = ['👍', '👏', '😂', '🎉', '❤️', '🙌', '👋', '🤔'];

/** A JSON reaction sent over LiveKit's data channel. Anything else is ignored. */
export function parseHuddleReaction(data: Uint8Array | string): string | null {
  try {
    const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
    if (text.length > 200) return null;
    const o = JSON.parse(text);
    return typeof o?.emoji === 'string' && HUDDLE_REACTIONS.includes(o.emoji) ? o.emoji : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- text

/** "25 min", "1 h 5 min", "less than a minute". */
export function huddleDuration(ms: number): string {
  const min = Math.round(Math.max(0, ms) / 60_000);
  if (min < 1) return 'less than a minute';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/** Body of the huddle message once it's over: "A huddle happened · 3 participants · 25 min". */
export function huddleSummaryText(participants: number, ms: number): string {
  return `A huddle happened · ${participants} ${participants === 1 ? 'participant' : 'participants'} · ${huddleDuration(ms)}`;
}
export const HUDDLE_STARTED_TEXT = 'Started a huddle';

/** "Ada, Linus and 2 others". */
export function namesList(names: string[], max = 2): string {
  if (names.length === 0) return 'No one';
  if (names.length <= max + 1) return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  const rest = names.length - max;
  return `${names.slice(0, max).join(', ')} and ${rest} other${rest === 1 ? '' : 's'}`;
}

// ---------------------------------------------------------------- permissions

/** Huddles can be started here (server enforces the same rule). */
export function canStartHuddle(role: Role, channel: { kind: ChannelKind; isArchived?: boolean; isMember?: boolean }, cap: Pick<HuddleCapability, 'available'>): boolean {
  if (!cap.available || channel.isArchived) return false;
  if (channel.isMember) return true;
  // Public channels you're previewing: joining the huddle joins the channel (not for guests).
  return channel.kind === 'public' && role !== 'guest';
}

// ---------------------------------------------------------------- platform console (LiveKit)

export interface LiveKitIntegration {
  /** Public WebSocket URL clients connect to, e.g. wss://chat.example.com/livekit. */
  url: string;
  urlSource: ValueSource;
  /** Where this server calls LiveKit's API (default: url with ws→http). e.g. http://livekit:7880 in Docker. */
  apiUrl: string;
  apiUrlSource: ValueSource;
  apiKey: string;
  apiKeySource: ValueSource;
  apiSecret: SecretStatus & { source: ValueSource };
  /** Point LiveKit's webhook here (deploy/livekit.yaml does it for the Docker setup). */
  webhookUrl: string;
  /** Last signed webhook received (any instance), null if none yet. */
  lastWebhookAt: string | null;
  configured: boolean;
}

/** null clears a value (falls back to .env); a missing field leaves it as it is. */
export interface LiveKitIntegrationPatch {
  url?: string | null;
  apiUrl?: string | null;
  apiKey?: string | null;
  apiSecret?: string | null;
}

export interface LiveKitTestResult {
  ok: boolean;
  message: string;
  latencyMs?: number;
}

/** null when it's a usable public LiveKit URL, else a message. */
export function liveKitUrlProblem(v: string): string | null {
  const s = v.trim();
  if (!s) return 'Enter the LiveKit URL, like wss://chat.example.com/livekit';
  try {
    const u = new URL(s);
    if (!['ws:', 'wss:', 'http:', 'https:'].includes(u.protocol)) return 'Use a wss:// (or ws:// for local testing) URL';
    if (u.username || u.password) return 'The URL can’t contain a user name or password';
    return null;
  } catch {
    return 'That isn’t a valid URL';
  }
}

// ---------------------------------------------------------------- clips

/** Clips are short recorded audio/video messages, sent as an attachment. */
export const CLIP_MAX_SECONDS = 5 * 60;
const CLIP_RE = /^clip-(audio|video)-\d{8}-\d{6}\.[a-z0-9]+$/;

/** "clip-video-20261129-143005.webm" (the name marks it as a clip). */
export function clipFilename(kind: 'audio' | 'video', mimeType: string, at = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
  const ext = /mp4/.test(mimeType) ? 'mp4' : /ogg/.test(mimeType) ? 'ogg' : /aac|m4a/.test(mimeType) ? 'm4a' : /quicktime|mov/.test(mimeType) ? 'mov' : 'webm';
  return `clip-${kind}-${stamp}.${ext}`;
}

export function isClip(a: Pick<Attachment, 'filename'>): boolean {
  return CLIP_RE.test(a.filename);
}

/** Audio or video that plays inline (clips, and any other media file). */
export function mediaKind(a: Pick<Attachment, 'mimeType' | 'filename'>): 'audio' | 'video' | null {
  if (/^video\//.test(a.mimeType)) return CLIP_RE.test(a.filename) && a.filename.startsWith('clip-audio') ? 'audio' : 'video';
  if (/^audio\//.test(a.mimeType)) return 'audio';
  return null;
}

/** "1:05" */
export function clipTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
