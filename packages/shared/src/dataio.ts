/**
 * dataio: data in and out of Huddle.
 *
 *  - Slack import (Admin → Import & export): upload a Slack export ZIP, preview, import in the background.
 *  - Exports: a Slack-compatible ZIP of the workspace (owners only — harden P0-15), and a
 *    personal "Download my data" archive for anyone.
 *  - Email into channels: each channel can get its own inbound address (admins switch it on).
 *  - RSS/Atom feeds into channels (`/feed subscribe <url>`, channel details → Integrations).
 *
 * Message conversion between Slack mrkdwn and Huddle markup lives here so the server, its tests
 * and any client agree on it.
 */
import type { Channel, Role, WorkspaceSettings } from './types';
import { isAdmin } from './permissions';

// ---------------------------------------------------------------- workspace settings

export interface DataioSettings {
  /** Channels can get an inbound email address (off by default; the server also needs inbound email configured). */
  emailToChannels: boolean;
  /** People can subscribe channels to RSS/Atom feeds. */
  channelFeeds: boolean;
}

export const DEFAULT_DATAIO_SETTINGS: DataioSettings = { emailToChannels: false, channelFeeds: true };

declare module './types' {
  interface WorkspaceSettings extends DataioSettings {}
}

// ---------------------------------------------------------------- permissions

/** Importing from Slack: workspace admins and owners. */
export function canImportData(role: Role): boolean {
  return isAdmin(role);
}

/** Full workspace exports: owners only (harden P0-15: export policy is owner-only). Admins see a note. */
export function canExportWorkspace(role: Role): boolean {
  return role === 'owner';
}

/** Only owners may include direct messages in a workspace export (the existing export rule). */
export function canExportDirectMessages(role: Role): boolean {
  return role === 'owner';
}

/**
 * Per-channel CSV export (channel details). Public channels: admins and owners (their history is open
 * to every member anyway). Private channels, DMs and group DMs: owners only, like workspace exports (P0-15).
 */
export function canExportChannel(role: Role, channel: Pick<Channel, 'kind'>): boolean {
  if (channel.kind === 'public') return isAdmin(role);
  return role === 'owner';
}

/** Who sees (and gets live updates for) a dataio job: its creator while allowed, plus imports → admins, workspace exports → owners. */
export function canSeeDataioJob(job: { kind: DataioJobKind; createdBy: string | null }, viewer: { userId: string; role: Role }): boolean {
  if (job.kind === 'personal_export') return job.createdBy === viewer.userId;
  if (job.kind === 'workspace_export') return canExportWorkspace(viewer.role);
  return canImportData(viewer.role);
}

/** Who may add or remove RSS feeds in a channel: its members who can post (not guests), or admins. */
export function canManageFeeds(role: Role, channel: Pick<Channel, 'kind' | 'isMember' | 'isArchived' | 'postingPolicy'>, s?: Pick<WorkspaceSettings, 'channelFeeds'>): boolean {
  if (s && s.channelFeeds === false) return false;
  if (channel.kind !== 'public' && channel.kind !== 'private') return false;
  if (channel.isArchived || role === 'guest') return false;
  if (isAdmin(role)) return true;
  return !!channel.isMember && channel.postingPolicy !== 'admins';
}

/** Who may create, change or remove a channel's email address (when the workspace allows it). */
export function canManageChannelEmail(role: Role, channel: Pick<Channel, 'kind' | 'isArchived'>, s?: Pick<WorkspaceSettings, 'emailToChannels'>): boolean {
  if (s && !s.emailToChannels) return false;
  if (channel.kind !== 'public' && channel.kind !== 'private') return false;
  return isAdmin(role) && !channel.isArchived;
}

// ---------------------------------------------------------------- jobs

export type DataioJobKind = 'slack_import' | 'workspace_export' | 'personal_export';
export type DataioJobStatus =
  | 'pending_analysis'
  | 'analyzing'
  | 'ready'
  | 'queued'
  | 'running'
  | 'done'
  | 'failed'
  | 'canceled'
  | 'expired';

export const DATAIO_ACTIVE_STATUSES: DataioJobStatus[] = ['pending_analysis', 'analyzing', 'queued', 'running'];

export interface DataioProgress {
  /** What the job is doing right now, in plain words ("Importing #general"). */
  phase: string;
  done: number;
  total: number;
}

export interface ImportPreviewUser {
  slackId: string;
  name: string;
  email: string | null;
  isBot: boolean;
}

export interface ImportPreviewChannel {
  slackId: string;
  name: string;
  kind: 'public' | 'private' | 'dm' | 'group_dm';
  archived: boolean;
  messages: number;
  /** create = new channel; merge = into an existing channel of the same name; rename = name taken, gets a suffix; existing = imported before. */
  action: 'create' | 'merge' | 'rename' | 'existing';
  targetName: string;
}

export interface ImportPreview {
  teamId: string;
  /** Business+ exports include DMs; Free/Pro exports usually don't. */
  hasDirectMessages: boolean;
  users: { total: number; matched: number; placeholders: number; bots: number; alreadyImported: number };
  /** People with no Huddle member of the same email (first 200). They get placeholders that can be claimed later. */
  unmatched: ImportPreviewUser[];
  channels: ImportPreviewChannel[];
  totals: { messages: number; threads: number; replies: number; reactions: number; files: number; pins: number };
  from: string | null;
  to: string | null;
  warnings: string[];
}

export interface ImportOptions {
  /** Download files from Slack when their URLs are reachable (otherwise they stay as links). */
  downloadFiles: boolean;
  /** Import DMs and group DMs found in the export. */
  includeDirectMessages: boolean;
}

export interface ImportReport {
  users: { matched: number; placeholders: number; bots: number };
  channels: { created: number; merged: number; dms: number };
  messages: { imported: number; skipped: number; replies: number; edits: number };
  reactions: number;
  pins: number;
  files: { downloaded: number; fromArchive: number; linked: number; failed: number };
  warnings: string[];
}

export interface ExportOptions {
  /** Channel ids to include; empty = all the exporter may export. */
  channelIds: string[];
  /** Inclusive ISO dates (YYYY-MM-DD), or null for no bound. */
  from: string | null;
  to: string | null;
  includeCsv: boolean;
  includeFiles: boolean;
  /** Owners only. */
  includeDirectMessages: boolean;
}

export interface ExportReport {
  channels: number;
  messages: number;
  files: number;
  bytes: number;
}

export interface DataioJob {
  id: string;
  workspaceId: string;
  kind: DataioJobKind;
  status: DataioJobStatus;
  createdBy: string | null;
  createdByName: string | null;
  /** Uploaded file name for imports. */
  filename: string | null;
  progress: DataioProgress | null;
  preview: ImportPreview | null;
  importOptions: ImportOptions | null;
  exportOptions: ExportOptions | null;
  report: ImportReport | ExportReport | null;
  error: string | null;
  /** Size of the export archive, when done. */
  size: number | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** When the export's download stops working. */
  expiresAt: string | null;
}

/** Realtime: a job changed (sent to the job's creator and, for workspace jobs, the workspace admins). */
export interface DataioJobPayload {
  workspaceId: string;
  job: DataioJob;
}

/** An imported person who had no Huddle account yet. Their messages move to the real member once claimed. */
export interface ImportedPlaceholder {
  userId: string;
  slackId: string;
  name: string;
  email: string | null;
  isBot: boolean;
  messages: number;
  claimedBy: string | null;
  claimedAt: string | null;
}

export const DATAIO_LIMITS = {
  /** Largest Slack export ZIP an admin can upload. */
  maxUploadMb: 2048,
  /** Export downloads work this long. */
  exportTtlDays: 7,
  /** Newest feed items posted per poll (older new ones are only remembered). */
  maxFeedItemsPerPoll: 5,
  feedPollMinutes: 10,
  maxFeedsPerChannel: 20,
} as const;

// ---------------------------------------------------------------- feeds & email

export interface ChannelFeed {
  id: string;
  channelId: string;
  url: string;
  title: string;
  createdBy: string | null;
  createdAt: string;
  lastPolledAt: string | null;
  lastItemAt: string | null;
  lastError: string | null;
  /** Paused after repeated errors; subscribing again resumes it. */
  paused: boolean;
}

export interface ChannelEmail {
  channelId: string;
  /** Full address, or null when the server has no inbound domain configured. */
  address: string | null;
  enabled: boolean;
  /** Empty = anyone may email the channel. */
  allowedDomains: string[];
  createdAt: string;
  lastReceivedAt: string | null;
}

export interface ChannelIntegrations {
  feeds: ChannelFeed[];
  email: ChannelEmail | null;
  /** Server has an inbound email domain + secret configured. */
  emailAvailable: boolean;
  canManageFeeds: boolean;
  canManageEmail: boolean;
}

/** Lower-cased email domains, "@" and leading dots removed; null if any entry isn't a domain. */
export function normalizeDomains(list: string[]): string[] | null {
  const out = new Set<string>();
  for (const raw of list) {
    const d = raw.trim().toLowerCase().replace(/^@+/, '').replace(/^\.+/, '');
    if (!d) continue;
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) || d.length > 253) return null;
    out.add(d);
  }
  return [...out];
}

/** Is `email` from one of `domains` (or a subdomain of one)? Empty list allows everyone. */
export function senderAllowed(email: string, domains: string[]): boolean {
  if (!domains.length) return true;
  const at = email.lastIndexOf('@');
  if (at < 1) return false;
  const d = email.slice(at + 1).trim().toLowerCase();
  return domains.some((x) => d === x || d.endsWith(`.${x}`));
}

// ---------------------------------------------------------------- Slack mrkdwn → Huddle markup

export interface SlackResolver {
  /** Huddle user id for a Slack user id. */
  user: (slackId: string) => string | null | undefined;
  /** Huddle channel id for a Slack channel id. */
  channel: (slackId: string) => string | null | undefined;
}

const decodeSlackEntities = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/**
 * Slack's message text → Huddle's markup. Slack escapes &, < and > in text and wraps every
 * special token in <…>. Formatting (*bold*, _italic_, ~strike~, `code`, ```blocks```, > quotes)
 * already means the same thing in Huddle, so only tokens and entities need translating:
 *   <@U1> / <@U1|ada>     → <@uuid> (or @ada when the person wasn't imported)
 *   <#C1|general>         → <#uuid> (or #general)
 *   <!here> <!channel> <!everyone> → @here …   <!subteam^S1|@design> → @design
 *   <!date^…|fallback>    → fallback
 *   <https://x|label>     → [label](https://x)    <https://x> → https://x    <mailto:a@b|a@b> → a@b
 * Any literal "<@…>" or "<#…>" a person typed (escaped by Slack) is defused so it can't turn
 * into a mention after decoding.
 */
export function slackToHuddle(text: string, r: SlackResolver): string {
  if (!text) return '';
  const out = text.replace(/<([^<>\n]{1,2000})>/g, (_all, inner: string) => {
    const bar = inner.indexOf('|');
    const target = bar === -1 ? inner : inner.slice(0, bar);
    const label = bar === -1 ? '' : decodeSlackEntities(inner.slice(bar + 1));
    if (target.startsWith('@')) {
      const id = r.user(target.slice(1));
      return id ? `<@${id}>` : `@${label || target.slice(1)}`;
    }
    if (target.startsWith('#')) {
      const id = r.channel(target.slice(1));
      return id ? `<#${id}>` : `#${label || target.slice(1)}`;
    }
    if (target.startsWith('!')) {
      const cmd = target.slice(1);
      if (cmd === 'here' || cmd === 'channel' || cmd === 'everyone') return `@${cmd}`;
      if (cmd.startsWith('subteam^')) return label ? (label.startsWith('@') ? label : `@${label}`) : '@group';
      return label || '';
    }
    const url = decodeSlackEntities(target);
    if (/^mailto:/i.test(url)) return label || url.slice(7);
    if (/^https?:\/\//i.test(url)) {
      const clean = label.replace(/[[\]\n]/g, ' ').trim().slice(0, 300);
      return clean && clean !== url && clean !== url.replace(/^https?:\/\//i, '') ? `[${clean}](${url})` : url;
    }
    return label || decodeSlackEntities(inner);
  });
  // Decode what's left; defuse typed tokens ("&lt;@x&gt;") by putting a zero-width space after "<".
  return out.replace(/&lt;([@#!])/g, '<​$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

// ---------------------------------------------------------------- Huddle markup → Slack mrkdwn (exports)

export interface HuddleResolver {
  channelName: (id: string) => string | null | undefined;
}

/** Huddle body → Slack mrkdwn, so exports re-import into Slack-compatible tools. */
export function huddleToSlack(body: string, r: HuddleResolver): string {
  if (!body) return '';
  const tokens: string[] = [];
  const keep = (s: string) => `\u0000${tokens.push(s) - 1}\u0000`;
  let s = body
    .replace(/<@&([0-9a-f-]{36})>/g, (_a, id: string) => keep(`<!subteam^${id}>`))
    .replace(/<@([0-9a-f-]{36})>/g, (_a, id: string) => keep(`<@${id}>`))
    .replace(/<#([0-9a-f-]{36})>/g, (_a, id: string) => {
      const n = r.channelName(id);
      return keep(n ? `<#${id}|${n}>` : `<#${id}>`);
    })
    .replace(/\[([^\]\n]{1,300})\]\((https?:\/\/[^\s()<>]+)\)/g, (_a, label: string, url: string) => keep(`<${url}|${label.replace(/[<>|&]/g, '')}>`))
    .replace(/(^|\s)@(here|channel|everyone)(?![\w])/g, (_a, pre: string, w: string) => `${pre}${keep(`<!${w}>`)}`);
  s = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // Block quotes ("> ") must stay literal for Slack: unescape a leading &gt;.
  s = s.replace(/(^|\n)&gt;/g, '$1>');
  return s.replace(/\u0000(\d+)\u0000/g, (_a, i: string) => tokens[Number(i)]);
}

// ---------------------------------------------------------------- small helpers

/** Mentions and channel links as readable text ("@Ada", "#general"), for CSV and other plain exports. */
export function readableBody(body: string, r: { user: (id: string) => string | null | undefined; channel: (id: string) => string | null | undefined }): string {
  return body
    .replace(/<@&([0-9a-f-]{36})>/g, '@group')
    .replace(/<@([0-9a-f-]{36})>/g, (_a, id: string) => `@${r.user(id) ?? 'someone'}`)
    .replace(/<#([0-9a-f-]{36})>/g, (_a, id: string) => `#${r.channel(id) ?? 'channel'}`);
}

/** ["👍","👍","🎉"] → "👍×2 🎉". */
export function reactionSummary(emoji: string[]): string {
  const counts = new Map<string, number>();
  for (const e of emoji) counts.set(e, (counts.get(e) ?? 0) + 1);
  return [...counts].map(([e, n]) => (n > 1 ? `${e}×${n}` : e)).join(' ');
}

/** Turn ":rocket:" shortcodes into emoji where known (Slack topics and purposes are plain text). */
export function shortcodesToEmoji(s: string, lookup: (name: string) => string | undefined): string {
  return s.replace(/:([a-z0-9_+-]{1,64}):/gi, (all, name: string) => lookup(name.toLowerCase()) ?? all);
}

/** RFC 4180 CSV row. Cells that look like formulas are prefixed with ' so spreadsheets don't run them. */
export function csvRow(cells: (string | number | null | undefined)[]): string {
  return (
    cells
      .map((c) => {
        let v = c === null || c === undefined ? '' : String(c);
        if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
        return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
      })
      .join(',') + '\r\n'
  );
}

/** Slack-style message timestamp ("1700000000.123456") for an ISO time with microseconds. */
export function slackTs(iso: string, micros = 0): string {
  const ms = Date.parse(iso);
  const sec = Math.floor(ms / 1000);
  const us = (ms % 1000) * 1000 + (micros % 1000);
  return `${sec}.${String(us).padStart(6, '0')}`;
}

export const DATAIO_JOB_LABELS: Record<DataioJobKind, string> = {
  slack_import: 'Slack import',
  workspace_export: 'Workspace export',
  personal_export: 'Your data',
};

export function dataioStatusLabel(s: DataioJobStatus): string {
  switch (s) {
    case 'pending_analysis':
    case 'analyzing':
      return 'Checking the file…';
    case 'ready':
      return 'Ready to import';
    case 'queued':
      return 'Waiting to start';
    case 'running':
      return 'In progress';
    case 'done':
      return 'Finished';
    case 'failed':
      return 'Failed';
    case 'canceled':
      return 'Canceled';
    case 'expired':
      return 'Expired';
  }
}
