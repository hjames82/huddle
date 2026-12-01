/**
 * Developer platform ("apps"): scopes, tokens, events, Block Kit-lite message blocks and the
 * settings that govern who may build and install apps. Shared by server, web and mobile.
 *
 * Only type imports from ./types here — types.ts imports DEFAULT_APPS_SETTINGS from this file.
 *
 * Extension points (see docs/api.md → "Extending the platform"):
 *   - SCOPES / scopeAllows()       one scope vocabulary for bot tokens, personal tokens, OAuth and
 *                                  anything later built on top (an MCP server, Workflow Builder).
 *   - APP_EVENT_TYPES              the event catalogue the server publishes (also to in-process
 *                                  subscribers via onAppEvent on the server).
 *   - validateBlocks()             the only way blocks get into a message.
 */
import type { Audience, Role, WorkspaceSettings } from './types';

// ---------------------------------------------------------------- settings

export interface AppsSettings {
  /** Who may create apps in this workspace ("Build an app"). Guests never can. */
  whoCanCreateApps: Audience;
  /** Who may install apps (add them to the workspace). */
  whoCanInstallApps: Audience;
  /** Installs by non-admins wait for an admin to approve them. */
  appInstallsRequireApproval: boolean;
}

export const DEFAULT_APPS_SETTINGS: AppsSettings = {
  whoCanCreateApps: 'everyone',
  whoCanInstallApps: 'everyone',
  appInstallsRequireApproval: false,
};

const admin = (r: Role) => r === 'owner' || r === 'admin';

export function canCreateApps(role: Role, s: Pick<WorkspaceSettings, 'whoCanCreateApps'>): boolean {
  if (role === 'guest') return false;
  return admin(role) || (s.whoCanCreateApps ?? 'everyone') === 'everyone';
}

/** 'install' = may install now, 'request' = may ask an admin, 'no' = may not. */
export function installRight(role: Role, s: Pick<WorkspaceSettings, 'whoCanInstallApps' | 'appInstallsRequireApproval'>): 'install' | 'request' | 'no' {
  if (role === 'guest') return 'no';
  if (admin(role)) return 'install';
  if (s.appInstallsRequireApproval) return 'request';
  return (s.whoCanInstallApps ?? 'everyone') === 'everyone' ? 'install' : 'no';
}

// ---------------------------------------------------------------- scopes

export const SCOPES = {
  'channels:read': 'View basic information about public channels',
  'channels:history': 'View messages in public channels',
  'channels:write': 'Create, join, archive public channels and add people to them',
  'groups:read': 'View basic information about private channels',
  'groups:history': 'View messages in private channels',
  'groups:write': 'Create and manage private channels',
  'im:read': 'View basic information about direct messages',
  'im:history': 'View messages in direct messages',
  'im:write': 'Start direct messages with people',
  'chat:write': 'Send, edit and delete messages',
  'chat:write.customize': 'Send messages with a customized name and icon',
  'reactions:read': 'View emoji reactions',
  'reactions:write': 'Add and remove emoji reactions',
  'pins:read': 'View pinned messages',
  'pins:write': 'Pin and unpin messages',
  'users:read': 'View people in the workspace',
  'users:read.email': 'View email addresses of people in the workspace',
  'files:read': 'View files shared in conversations',
  'files:write': 'Upload files',
  'search:read': 'Search messages',
  'team:read': 'View the workspace name and icon',
  commands: 'Add slash commands',
  'incoming-webhook': 'Post messages to specific channels with a webhook URL',
  // ---- mcp (personal: what an assistant can do for you)
  'today:read': 'View your Today inbox and action items',
  'reminders:write': 'Create reminders for you',
  'users.profile:write': 'Set your status',
  // ---- canvases & lists (MCP tools and the API): the same sharing rules as in the app
  'canvases:read': 'View canvases you can open',
  'canvases:write': 'Create and edit canvases',
  'lists:read': 'View lists you can open',
  'lists:write': 'Create and edit lists and their items',
  // ---- scale (P1-9): compliance; only a workspace owner can grant it
  'auditlogs:read': 'Read the workspace audit log (an owner must approve)',
} as const;
export type Scope = keyof typeof SCOPES;
export const SCOPE_LIST = Object.keys(SCOPES) as Scope[];
export const isScope = (s: string): s is Scope => s in SCOPES;

/** Scopes grouped for pickers (authorize page, token creation). */
export const SCOPE_GROUPS: { label: string; scopes: Scope[] }[] = [
  { label: 'Channels', scopes: ['channels:read', 'channels:history', 'channels:write'] },
  { label: 'Private channels', scopes: ['groups:read', 'groups:history', 'groups:write'] },
  { label: 'Direct messages', scopes: ['im:read', 'im:history', 'im:write'] },
  { label: 'Messages', scopes: ['chat:write', 'chat:write.customize', 'reactions:read', 'reactions:write', 'pins:read', 'pins:write'] },
  { label: 'People', scopes: ['users:read', 'users:read.email'] },
  { label: 'Files & search', scopes: ['files:read', 'files:write', 'search:read'] },
  { label: 'Workspace & integrations', scopes: ['team:read', 'commands', 'incoming-webhook'] },
  { label: 'You', scopes: ['today:read', 'reminders:write', 'users.profile:write'] }, // mcp
  { label: 'Canvases & lists', scopes: ['canvases:read', 'canvases:write', 'lists:read', 'lists:write'] },
  { label: 'Compliance (owners only)', scopes: ['auditlogs:read'] }, // scale
];

/** scale: scopes only a workspace owner may grant (install, approve, personal tokens). */
export const OWNER_ONLY_SCOPES: Scope[] = ['auditlogs:read'];

/** Scopes that only make sense for an app's bot (not for personal tokens). */
export const BOT_ONLY_SCOPES: Scope[] = ['commands', 'incoming-webhook', 'chat:write.customize'];

export function scopeAllows(granted: readonly string[], needed: string | readonly string[]): boolean {
  const list = typeof needed === 'string' ? [needed] : needed;
  return list.every((s) => granted.includes(s));
}

/** Which read/history/write scope a conversation kind needs. */
export function conversationScope(kind: 'public' | 'private' | 'dm' | 'group_dm', what: 'read' | 'history' | 'write'): Scope {
  const prefix = kind === 'public' ? 'channels' : kind === 'private' ? 'groups' : 'im';
  return `${prefix}:${what}` as Scope;
}

export function normalizeScopes(list: unknown): Scope[] {
  const raw = Array.isArray(list) ? list : typeof list === 'string' ? list.split(/[\s,]+/) : [];
  return SCOPE_LIST.filter((s) => raw.includes(s));
}

// ---------------------------------------------------------------- tokens

/** Token prefixes: easy to recognise in logs and by secret scanners. Only hashes are stored. */
export const TOKEN_PREFIX = { bot: 'hdb_', user: 'hdp_', webhook: 'hdw_', clientSecret: 'hdcs_', signingSecret: 'hdss_' } as const;
export type TokenKind = 'bot' | 'user';

export const PAT_EXPIRY_DAYS = [7, 30, 90, 365] as const;

export interface ApiTokenInfo {
  id: string;
  kind: TokenKind;
  name: string;
  /** e.g. "hdp_…k3Xz" — never the token. */
  hint: string;
  scopes: Scope[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  revokedAt: string | null;
}

// ---------------------------------------------------------------- events

/** Events apps can subscribe to, and the scope the app needs to receive each one. */
export const APP_EVENT_TYPES = {
  'message.channels': { scope: 'channels:history', description: 'A message was posted in a public channel the app is in' },
  'message.groups': { scope: 'groups:history', description: 'A message was posted in a private channel the app is in' },
  'message.im': { scope: 'im:history', description: 'A message was posted in a direct message with the app' },
  app_mention: { scope: null, description: 'Someone mentioned the app' },
  reaction_added: { scope: 'reactions:read', description: 'A reaction was added to a message the app can see' },
  reaction_removed: { scope: 'reactions:read', description: 'A reaction was removed' },
  channel_created: { scope: 'channels:read', description: 'A public channel was created' },
  channel_archive: { scope: 'channels:read', description: 'A channel the app is in was archived' },
  channel_unarchive: { scope: 'channels:read', description: 'A channel the app is in was unarchived' },
  channel_rename: { scope: 'channels:read', description: 'A channel the app is in was renamed' },
  member_joined_channel: { scope: 'channels:read', description: 'Someone joined a channel the app is in' },
  member_left_channel: { scope: 'channels:read', description: 'Someone left a channel the app is in' },
  user_change: { scope: 'users:read', description: 'Someone changed their profile' },
  file_shared: { scope: 'files:read', description: 'A file was shared in a channel the app is in' },
  pin_added: { scope: 'pins:read', description: 'A message was pinned in a channel the app is in' },
  pin_removed: { scope: 'pins:read', description: 'A message was unpinned' },
} as const satisfies Record<string, { scope: Scope | null; description: string }>;
export type AppEventType = keyof typeof APP_EVENT_TYPES;
export const APP_EVENT_LIST = Object.keys(APP_EVENT_TYPES) as AppEventType[];

/** The JSON body POSTed to an app's Request URL. */
export interface EventEnvelope<E = Record<string, unknown>> {
  type: 'event_callback';
  appId: string;
  workspaceId: string;
  eventId: string;
  /** Unix seconds. */
  eventTime: number;
  event: E & { type: string };
}

// ---------------------------------------------------------------- blocks (Block Kit-lite)

export interface TextObject {
  type: 'mrkdwn' | 'plain_text';
  text: string;
}
export interface ButtonElement {
  type: 'button';
  actionId: string;
  text: string;
  value?: string;
  url?: string;
  style?: 'primary' | 'danger';
}
export interface SelectOption {
  text: string;
  value: string;
}
export interface StaticSelectElement {
  type: 'static_select';
  actionId: string;
  placeholder?: string;
  options: SelectOption[];
  initialOption?: SelectOption;
}
export interface ImageElement {
  type: 'image';
  imageUrl: string;
  altText: string;
}
export type MessageBlock =
  | { type: 'header'; blockId?: string; text: string }
  | { type: 'section'; blockId?: string; text?: TextObject; fields?: TextObject[]; accessory?: ButtonElement | ImageElement }
  | { type: 'divider'; blockId?: string }
  | { type: 'image'; blockId?: string; imageUrl: string; altText: string; title?: string }
  | { type: 'context'; blockId?: string; elements: (TextObject | ImageElement)[] }
  | { type: 'actions'; blockId?: string; elements: (ButtonElement | StaticSelectElement)[] };

export const BLOCK_LIMITS = {
  blocks: 50,
  json: 32_000,
  header: 150,
  text: 3000,
  fields: 10,
  field: 2000,
  contextElements: 10,
  actionElements: 10,
  buttonText: 75,
  value: 2000,
  id: 255,
  url: 2000,
  options: 100,
  optionText: 75,
  optionValue: 150,
};

type V<T> = { ok: true; value: T } | { ok: false; error: string };

const camel = (k: string) => k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
/** Accept Slack-style snake_case keys too (action_id, image_url, alt_text, …). */
function camelize(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(camelize);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [camel(k), camelize(x)]));
  return v;
}

function str(v: unknown, path: string, max: number, opts: { optional?: boolean; min?: number } = {}): string | undefined {
  if (v === undefined || v === null) {
    if (opts.optional) return undefined;
    throw new Error(`${path} is required`);
  }
  // Slack sends text objects for button text etc.; take their text.
  if (typeof v === 'object' && typeof (v as any).text === 'string') v = (v as any).text;
  if (typeof v !== 'string') throw new Error(`${path} must be a string`);
  if (v.length < (opts.min ?? (opts.optional ? 0 : 1))) throw new Error(`${path} is empty`);
  if (v.length > max) throw new Error(`${path} is longer than ${max} characters`);
  return v;
}

function httpsUrl(v: unknown, path: string, optional = false): string | undefined {
  const s = str(v, path, BLOCK_LIMITS.url, { optional });
  if (s === undefined) return undefined;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new Error(`${path} is not a valid URL`);
  }
  if (u.protocol !== 'https:') throw new Error(`${path} must be an https:// URL`);
  return u.toString();
}

function textObj(v: unknown, path: string, max: number): TextObject {
  if (typeof v === 'string') return { type: 'mrkdwn', text: str(v, path, max)! };
  if (!v || typeof v !== 'object') throw new Error(`${path} must be a text object`);
  const t = (v as any).type ?? 'mrkdwn';
  if (t !== 'mrkdwn' && t !== 'plain_text') throw new Error(`${path}.type must be mrkdwn or plain_text`);
  return { type: t, text: str((v as any).text, `${path}.text`, max)! };
}

function blockId(v: any, path: string) {
  const id = str(v.blockId, `${path}.blockId`, BLOCK_LIMITS.id, { optional: true });
  return id ? { blockId: id } : {};
}

function button(v: any, path: string, ids: Set<string>): ButtonElement {
  const actionId = str(v.actionId, `${path}.actionId`, BLOCK_LIMITS.id)!;
  if (ids.has(actionId)) throw new Error(`${path}.actionId "${actionId}" is used twice`);
  ids.add(actionId);
  const b: ButtonElement = { type: 'button', actionId, text: str(v.text, `${path}.text`, BLOCK_LIMITS.buttonText)! };
  const value = str(v.value, `${path}.value`, BLOCK_LIMITS.value, { optional: true });
  if (value !== undefined) b.value = value;
  const url = httpsUrl(v.url, `${path}.url`, true);
  if (url) b.url = url;
  if (v.style !== undefined) {
    if (v.style !== 'primary' && v.style !== 'danger') throw new Error(`${path}.style must be primary or danger`);
    b.style = v.style;
  }
  return b;
}

function image(v: any, path: string): ImageElement {
  return { type: 'image', imageUrl: httpsUrl(v.imageUrl, `${path}.imageUrl`)!, altText: str(v.altText, `${path}.altText`, BLOCK_LIMITS.field)! };
}

function option(v: any, path: string): SelectOption {
  if (!v || typeof v !== 'object') throw new Error(`${path} must be an option`);
  return { text: str(v.text, `${path}.text`, BLOCK_LIMITS.optionText)!, value: str(v.value, `${path}.value`, BLOCK_LIMITS.optionValue)! };
}

function select(v: any, path: string, ids: Set<string>): StaticSelectElement {
  const actionId = str(v.actionId, `${path}.actionId`, BLOCK_LIMITS.id)!;
  if (ids.has(actionId)) throw new Error(`${path}.actionId "${actionId}" is used twice`);
  ids.add(actionId);
  if (!Array.isArray(v.options) || v.options.length === 0) throw new Error(`${path}.options needs at least one option`);
  if (v.options.length > BLOCK_LIMITS.options) throw new Error(`${path}.options has more than ${BLOCK_LIMITS.options} options`);
  const options = v.options.map((o: unknown, i: number) => option(o, `${path}.options[${i}]`));
  const s: StaticSelectElement = { type: 'static_select', actionId, options };
  const ph = str(v.placeholder, `${path}.placeholder`, BLOCK_LIMITS.header, { optional: true });
  if (ph) s.placeholder = ph;
  if (v.initialOption) {
    const io = option(v.initialOption, `${path}.initialOption`);
    if (!options.some((o: SelectOption) => o.value === io.value)) throw new Error(`${path}.initialOption is not one of the options`);
    s.initialOption = io;
  }
  return s;
}

function block(raw: unknown, i: number, ids: Set<string>): MessageBlock {
  const path = `blocks[${i}]`;
  if (!raw || typeof raw !== 'object') throw new Error(`${path} must be an object`);
  const v = raw as any;
  switch (v.type) {
    case 'header':
      return { type: 'header', ...blockId(v, path), text: str(v.text, `${path}.text`, BLOCK_LIMITS.header)! };
    case 'divider':
      return { type: 'divider', ...blockId(v, path) };
    case 'image': {
      const b: MessageBlock = { type: 'image', ...blockId(v, path), imageUrl: httpsUrl(v.imageUrl, `${path}.imageUrl`)!, altText: str(v.altText, `${path}.altText`, BLOCK_LIMITS.field)! };
      const title = str(v.title, `${path}.title`, BLOCK_LIMITS.header, { optional: true });
      return title ? { ...b, title } : b;
    }
    case 'section': {
      const b: Extract<MessageBlock, { type: 'section' }> = { type: 'section', ...blockId(v, path) };
      if (v.text !== undefined) b.text = textObj(v.text, `${path}.text`, BLOCK_LIMITS.text);
      if (v.fields !== undefined) {
        if (!Array.isArray(v.fields) || v.fields.length > BLOCK_LIMITS.fields) throw new Error(`${path}.fields allows up to ${BLOCK_LIMITS.fields} items`);
        b.fields = v.fields.map((f: unknown, j: number) => textObj(f, `${path}.fields[${j}]`, BLOCK_LIMITS.field));
      }
      if (!b.text && !b.fields?.length) throw new Error(`${path} needs text or fields`);
      if (v.accessory !== undefined) {
        const a = v.accessory;
        if (a?.type === 'button') b.accessory = button(a, `${path}.accessory`, ids);
        else if (a?.type === 'image') b.accessory = image(a, `${path}.accessory`);
        else throw new Error(`${path}.accessory must be a button or an image`);
      }
      return b;
    }
    case 'context': {
      if (!Array.isArray(v.elements) || !v.elements.length || v.elements.length > BLOCK_LIMITS.contextElements)
        throw new Error(`${path}.elements needs 1–${BLOCK_LIMITS.contextElements} items`);
      return {
        type: 'context',
        ...blockId(v, path),
        elements: v.elements.map((e: any, j: number) => (e?.type === 'image' ? image(e, `${path}.elements[${j}]`) : textObj(e, `${path}.elements[${j}]`, BLOCK_LIMITS.field))),
      };
    }
    case 'actions': {
      if (!Array.isArray(v.elements) || !v.elements.length || v.elements.length > BLOCK_LIMITS.actionElements)
        throw new Error(`${path}.elements needs 1–${BLOCK_LIMITS.actionElements} items`);
      return {
        type: 'actions',
        ...blockId(v, path),
        elements: v.elements.map((e: any, j: number) => {
          if (e?.type === 'button') return button(e, `${path}.elements[${j}]`, ids);
          if (e?.type === 'static_select') return select(e, `${path}.elements[${j}]`, ids);
          throw new Error(`${path}.elements[${j}] must be a button or static_select`);
        }),
      };
    }
    default:
      throw new Error(`${path}.type "${String(v.type)}" is not supported`);
  }
}

/** Validate and normalise message blocks (camelCase output; Slack snake_case accepted). */
export function validateBlocks(input: unknown): V<MessageBlock[]> {
  if (input === undefined || input === null) return { ok: true, value: [] };
  if (!Array.isArray(input)) return { ok: false, error: 'blocks must be an array' };
  if (input.length > BLOCK_LIMITS.blocks) return { ok: false, error: `Up to ${BLOCK_LIMITS.blocks} blocks are allowed` };
  try {
    if (JSON.stringify(input).length > BLOCK_LIMITS.json) return { ok: false, error: 'blocks are too large' };
  } catch {
    return { ok: false, error: 'blocks are not valid JSON' };
  }
  const ids = new Set<string>();
  try {
    return { ok: true, value: (camelize(input) as unknown[]).map((b, i) => block(b, i, ids)) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Find an interactive element by action id (and block id when given). */
export function findAction(blocks: MessageBlock[] | null | undefined, actionId: string, blockIdWanted?: string | null): ButtonElement | StaticSelectElement | null {
  for (const b of blocks ?? []) {
    if (blockIdWanted && b.blockId !== blockIdWanted) continue;
    if (b.type === 'actions') for (const e of b.elements) if (e.actionId === actionId) return e;
    if (b.type === 'section' && b.accessory?.type === 'button' && b.accessory.actionId === actionId) return b.accessory;
  }
  return null;
}

// ---------------------------------------------------------------- message identity

/** Which app posted a message, and any per-message name/icon (chat:write.customize). */
export interface MessageApp {
  id: string;
  name: string;
  iconEmoji: string | null;
  iconColor: string | null;
  /** Per-message display name override. */
  username?: string | null;
  /** Per-message emoji icon override. */
  iconOverride?: string | null;
}

declare module './types' {
  interface WorkspaceSettings extends AppsSettings {}
  interface Message {
    /** Interactive blocks (apps only). `body` is always the text fallback. */
    blocks?: MessageBlock[] | null;
    /** Set when an app posted this message. */
    app?: MessageApp | null;
  }
}
declare module './commands' {
  interface Ephemeral {
    // ---- apps: ephemeral replies from apps (slash command responses, postEphemeral)
    blocks?: MessageBlock[] | null;
    app?: MessageApp | null;
  }
  interface CommandInfo {
    /** ---- apps: set for commands that belong to an installed app (shown with its icon). */
    app?: { id: string; name: string; iconEmoji: string | null; iconColor: string | null } | null;
  }
}

// ---------------------------------------------------------------- REST types (workspace app management)

export interface AppSummary {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  iconEmoji: string | null;
  iconColor: string | null;
  botUserId: string;
  createdBy: string | null;
  createdAt: string;
  distributed: boolean;
  /** You can change this app's settings. */
  canManage: boolean;
}

export interface AppCommandDef {
  id: string;
  command: string;
  url: string;
  description: string;
  usageHint: string;
}

export interface AppDetail extends AppSummary {
  clientId: string;
  botScopes: Scope[];
  redirectUrls: string[];
  eventRequestUrl: string | null;
  eventUrlVerifiedAt: string | null;
  eventTypes: AppEventType[];
  eventsDisabledAt: string | null;
  interactivityUrl: string | null;
  commands: AppCommandDef[];
  /** This app's installation in the current workspace, if any. */
  installation: AppInstallation | null;
  clientSecretHint: string;
  signingSecretHint: string;
}

export type InstallStatus = 'active' | 'pending' | 'disabled';

export interface AppInstallation {
  id: string;
  appId: string;
  workspaceId: string;
  status: InstallStatus;
  scopes: Scope[];
  installedBy: string | null;
  installedByName: string | null;
  createdAt: string;
  lastActivityAt: string | null;
  /** Active bot token hint ("hdb_…abcd"), when one exists. */
  botTokenHint: string | null;
}

/** Admin → Apps row. */
export interface InstalledAppRow {
  app: AppSummary;
  installation: AppInstallation;
  /** App is owned by another workspace (installed through OAuth). */
  external: boolean;
}

export interface IncomingWebhookInfo {
  id: string;
  appId: string;
  appName: string;
  channelId: string;
  channelName: string;
  createdBy: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  hint: string;
}

export type DeliveryKind = 'event' | 'url_verification' | 'command' | 'interaction';
export type DeliveryStatus = 'pending' | 'retrying' | 'succeeded' | 'failed';

export interface DeliveryInfo {
  id: string;
  kind: DeliveryKind;
  eventType: string;
  workspaceId: string;
  status: DeliveryStatus;
  attempts: number;
  lastStatus: number | null;
  lastError: string | null;
  responseMs: number | null;
  nextAttemptAt: string | null;
  createdAt: string;
  deliveredAt: string | null;
  payload: unknown;
}

/** GET /oauth/authorize/info: what the consent screen shows. */
export interface AuthorizeInfo {
  app: { id: string; name: string; description: string; iconEmoji: string | null; iconColor: string | null; workspaceName: string };
  scopes: { scope: Scope; description: string }[];
  /** Workspaces the person can choose, with what they're allowed to do in each. */
  workspaces: { id: string; name: string; right: 'install' | 'request' | 'no'; installed: boolean; reason?: string }[];
}

export interface PlatformAppsInfo {
  allowThirdPartyApps: boolean;
  apps: number;
  installations: number;
}

// ---------------------------------------------------------------- slash command & interaction payloads

export interface SlashCommandPayload {
  type: 'slash_command';
  appId: string;
  workspaceId: string;
  channelId: string;
  channelName: string;
  userId: string;
  userName: string;
  command: string;
  text: string;
  responseUrl: string;
  triggerId: string;
  threadId: string | null;
}

export interface BlockActionsPayload {
  type: 'block_actions';
  appId: string;
  workspaceId: string;
  user: { id: string; name: string };
  channel: { id: string; name: string };
  container: { type: 'message'; messageId: string; channelId: string } | { type: 'ephemeral'; ephemeralId: string; channelId: string };
  message: { id: string; text: string; blocks: MessageBlock[]; userId: string; createdAt: string } | null;
  actions: { actionId: string; blockId: string | null; type: 'button' | 'static_select'; value: string | null; selectedOption: SelectOption | null; actionTs: string }[];
  responseUrl: string;
  triggerId: string;
}

/** What an app may send back (synchronously, or later to the response_url). */
export interface AppResponse {
  text?: string;
  blocks?: MessageBlock[];
  responseType?: 'ephemeral' | 'in_channel';
  replaceOriginal?: boolean;
  deleteOriginal?: boolean;
}
