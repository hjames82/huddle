import type {
  ActivityItem,
  Attachment,
  AuditEntry,
  Channel,
  Invite,
  Member,
  Message,
  NotifyLevel,
  Reaction,
  Role,
  SearchResult,
  User,
  Workspace,
  WorkspaceSettings,
  WorkspaceStats,
  WorkspaceSummary,
  Audience,
} from './types';
import type { ThreadState, ThreadSummary } from './threads';
import type { CommandInfo, CommandResponse, DndSchedule, Draft, Reminder, ScheduledMessage } from './commands';
import type { FileItem, FileTypeFilter, SearchTab, SidebarPrefs, SidebarSection, SidebarState, UserGroup } from './people';
import type { CustomEmoji } from './composer';
import type { AccessProblem, AccountDeletionPreview, AccountDeletionRequest, AccountDeletionResult, AccountSecurity, AuthProviders, LoginResult, SessionInfo, TwoFactorSetup, WorkspaceSecurityOverview } from './auth';
import type { NotificationPrefs, PushStatus, TestNotificationResult } from './notify';
import type { ApprovalRequest, ChannelRetention, DataSummary, HealthFixAction, HealthReport, NewApprovalRequest, PresetId, SettingChange } from './control';
import type { ActionListItem, IntentKind, MessageMetaInput, ReceiptDetail, ReceiptSummary } from './actions';
import type { AiCapability, InboxResponse, SnoozePreset, SummaryResult, SummaryScope } from './inbox';
import { signFileUrl, type FileKey } from './scale';
import type * as Scale from './scale';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  getToken: () => string | null | Promise<string | null>;
  fetch?: typeof fetch;
}

type Json = Record<string, unknown> | unknown[] | undefined;

/** Typed REST client used by both the web and mobile apps. */
export class ApiClient {
  private f: typeof fetch;
  constructor(private opts: ApiClientOptions) {
    this.f = opts.fetch ?? ((...a) => fetch(...a));
  }

  get baseUrl() {
    return this.opts.baseUrl;
  }

  /** Point the client at another server (mobile: the server address chosen on the sign-in screen). */
  setBaseUrl(url: string) {
    this.opts = { ...this.opts, baseUrl: url.replace(/\/$/, '') };
  }

  async request<T>(method: string, path: string, body?: Json | FormData): Promise<T> {
    const token = await this.opts.getToken();
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    if (body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
    const res = await this.f(`${this.opts.baseUrl}/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
    });
    if (res.status === 204) return undefined as T;
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.code ?? 'error', data.message ?? res.statusText);
    return data as T;
  }

  // ---- auth / profile
  register(b: { email: string; password: string; displayName: string; inviteToken?: string }) {
    return this.request<{ token: string; user: User }>('POST', '/auth/register', b);
  }
  login(b: { email: string; password: string }) {
    return this.request<{ token: string; user: User }>('POST', '/auth/login', b);
  }
  me() {
    return this.request<{ user: User }>('GET', '/me');
  }
  updateMe(b: Partial<Pick<User, 'displayName' | 'avatarUrl'>> & { uiPrefs?: Partial<import('./design').UiPrefs> }) {
    return this.request<{ user: User }>('PATCH', '/me', b);
  }

  // ---- workspaces
  listWorkspaces() {
    return this.request<{ workspaces: WorkspaceSummary[] }>('GET', '/workspaces');
  }
  createWorkspace(b: { name: string; slug?: string }) {
    return this.request<{ workspace: WorkspaceSummary }>('POST', '/workspaces', b);
  }
  joinableWorkspaces() {
    return this.request<{ workspaces: Workspace[] }>('GET', '/workspaces/joinable');
  }
  joinWorkspace(wid: string) {
    return this.request<{ workspace: WorkspaceSummary }>('POST', `/workspaces/${wid}/join`);
  }
  getWorkspace(wid: string) {
    return this.request<{ workspace: WorkspaceSummary; member: Member }>('GET', `/w/${wid}`);
  }
  updateWorkspace(wid: string, b: { name?: string; iconUrl?: string | null; settings?: Partial<WorkspaceSettings> }) {
    return this.request<{ workspace: Workspace }>('PATCH', `/w/${wid}`, b);
  }
  deleteWorkspace(wid: string) {
    return this.request<void>('DELETE', `/w/${wid}`);
  }

  // ---- members
  listMembers(wid: string) {
    return this.request<{ members: Member[] }>('GET', `/w/${wid}/members`);
  }
  updateMyMembership(wid: string, b: { title?: string; statusText?: string; statusEmoji?: string }) {
    return this.request<{ member: Member }>('PATCH', `/w/${wid}/members/me`, b);
  }
  updateMember(wid: string, uid: string, b: { role?: Role; deactivated?: boolean }) {
    return this.request<{ member: Member }>('PATCH', `/w/${wid}/members/${uid}`, b);
  }
  leaveWorkspace(wid: string) {
    return this.request<void>('DELETE', `/w/${wid}/members/me`);
  }

  // ---- invites
  createInvite(wid: string, b: { email?: string; role?: Role; channelIds?: string[]; guestExpiresAt?: string | null; guestKind?: import('./chan').GuestKind }) {
    return this.request<{ invite: Invite; url: string }>('POST', `/w/${wid}/invites`, b);
  }
  listInvites(wid: string) {
    return this.request<{ invites: Invite[] }>('GET', `/w/${wid}/invites`);
  }
  revokeInvite(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/invites/${id}`);
  }
  previewInvite(token: string) {
    return this.request<{ workspace: Pick<Workspace, 'id' | 'name' | 'iconUrl'>; role: Role; email: string | null }>(
      'GET',
      `/invites/${token}`,
    );
  }
  acceptInvite(token: string) {
    return this.request<{ workspace: WorkspaceSummary }>('POST', `/invites/${token}/accept`);
  }

  // ---- channels
  listChannels(wid: string) {
    return this.request<{ channels: Channel[] }>('GET', `/w/${wid}/channels`);
  }
  browseChannels(wid: string) {
    return this.request<{ channels: Channel[] }>('GET', `/w/${wid}/channels/browse`);
  }
  createChannel(
    wid: string,
    b: {
      name: string;
      kind: 'public' | 'private';
      topic?: string;
      description?: string;
      memberIds?: string[];
      iconEmoji?: string | null;
      iconColor?: string | null;
    },
  ) {
    return this.request<{ channel: Channel }>('POST', `/w/${wid}/channels`, b);
  }
  openDm(wid: string, userIds: string[]) {
    return this.request<{ channel: Channel }>('POST', `/w/${wid}/dms`, { userIds });
  }
  getChannel(wid: string, cid: string) {
    return this.request<{ channel: Channel }>('GET', `/w/${wid}/channels/${cid}`);
  }
  updateChannel(
    wid: string,
    cid: string,
    b: {
      name?: string;
      topic?: string;
      description?: string;
      postingPolicy?: Audience;
      isDefault?: boolean;
      iconEmoji?: string | null;
      iconColor?: string | null;
    },
  ) {
    return this.request<{ channel: Channel }>('PATCH', `/w/${wid}/channels/${cid}`, b);
  }
  archiveChannel(wid: string, cid: string, archived = true) {
    return this.request<{ channel: Channel }>('POST', `/w/${wid}/channels/${cid}/${archived ? 'archive' : 'unarchive'}`);
  }
  joinChannel(wid: string, cid: string) {
    return this.request<{ channel: Channel }>('POST', `/w/${wid}/channels/${cid}/join`);
  }
  leaveChannel(wid: string, cid: string) {
    return this.request<void>('POST', `/w/${wid}/channels/${cid}/leave`);
  }
  channelMembers(wid: string, cid: string) {
    return this.request<{ userIds: string[] }>('GET', `/w/${wid}/channels/${cid}/members`);
  }
  addChannelMembers(wid: string, cid: string, userIds: string[]) {
    return this.request<{ userIds: string[] }>('POST', `/w/${wid}/channels/${cid}/members`, { userIds });
  }
  removeChannelMember(wid: string, cid: string, uid: string) {
    return this.request<void>('DELETE', `/w/${wid}/channels/${cid}/members/${uid}`);
  }
  markRead(wid: string, cid: string) {
    return this.request<{ lastReadAt: string }>('POST', `/w/${wid}/channels/${cid}/read`);
  }
  setChannelPrefs(wid: string, cid: string, b: { notify?: NotifyLevel | 'default'; muted?: boolean }) {
    return this.request<{ channel: Channel }>('PATCH', `/w/${wid}/channels/${cid}/prefs`, b);
  }

  // ---- messages
  listMessages(wid: string, cid: string, q: { before?: string; limit?: number } = {}) {
    const p = new URLSearchParams();
    if (q.before) p.set('before', q.before);
    if (q.limit) p.set('limit', String(q.limit));
    const qs = p.toString();
    return this.request<{ messages: Message[]; hasMore: boolean }>(
      'GET',
      `/w/${wid}/channels/${cid}/messages${qs ? `?${qs}` : ''}`,
    );
  }
  postMessage(wid: string, cid: string, b: { body: string; parentId?: string; attachmentIds?: string[] } & MessageMetaInput) {
    return this.request<{ message: Message }>('POST', `/w/${wid}/channels/${cid}/messages`, b);
  }
  editMessage(wid: string, mid: string, body: string) {
    return this.request<{ message: Message }>('PATCH', `/w/${wid}/messages/${mid}`, { body });
  }
  deleteMessage(wid: string, mid: string) {
    return this.request<void>('DELETE', `/w/${wid}/messages/${mid}`);
  }
  getThread(wid: string, mid: string) {
    return this.request<{ parent: Message; replies: Message[] }>('GET', `/w/${wid}/messages/${mid}/thread`);
  }
  toggleReaction(wid: string, mid: string, emoji: string) {
    return this.request<{ reactions: Reaction[] }>('POST', `/w/${wid}/messages/${mid}/reactions`, { emoji });
  }
  setPinned(wid: string, mid: string, pinned: boolean) {
    return this.request<void>(pinned ? 'POST' : 'DELETE', `/w/${wid}/messages/${mid}/pin`);
  }
  listPins(wid: string, cid: string) {
    return this.request<{ messages: Message[] }>('GET', `/w/${wid}/channels/${cid}/pins`);
  }
  setSaved(wid: string, mid: string, saved: boolean) {
    return this.request<void>(saved ? 'POST' : 'DELETE', `/w/${wid}/messages/${mid}/save`);
  }
  listSaved(wid: string) {
    return this.request<{ items: SearchResult[] }>('GET', `/w/${wid}/saved`);
  }

  // ---- files
  uploadFile(wid: string, form: FormData) {
    return this.request<{ attachment: Attachment }>('POST', `/w/${wid}/files`, form);
  }
  /**
   * Absolute URL for an attachment (or any /api file route) for <img>/<a> tags that can't send headers.
   * scale: signed with the short-lived file key (see startFileKeys); the session token never goes in a URL.
   * The second argument is ignored (kept so older callers compile).
   */
  fileUrl(a: Pick<Attachment, 'url'>, _legacyToken?: string | null) {
    if (/^[a-z]+:/i.test(a.url)) return a.url;
    return `${this.opts.baseUrl}${signFileUrl(this.currentFileKey(), a.url)}`;
  }

  // ---- discovery
  search(wid: string, q: string, opts: { channelId?: string; userId?: string } = {}) {
    const p = new URLSearchParams({ q });
    if (opts.channelId) p.set('channelId', opts.channelId);
    if (opts.userId) p.set('userId', opts.userId);
    return this.request<{ results: SearchResult[] }>('GET', `/w/${wid}/search?${p}`);
  }
  activity(wid: string) {
    return this.request<{ items: ActivityItem[] }>('GET', `/w/${wid}/activity`);
  }

  // ---- admin
  auditLog(wid: string, before?: string) {
    return this.request<{ entries: AuditEntry[] }>('GET', `/w/${wid}/audit-log${before ? `?before=${before}` : ''}`);
  }
  adminChannels(wid: string) {
    return this.request<{ channels: Channel[] }>('GET', `/w/${wid}/admin/channels`);
  }
  stats(wid: string) {
    return this.request<{ stats: WorkspaceStats }>('GET', `/w/${wid}/stats`);
  }
  exportUrl(wid: string) {
    return `${this.opts.baseUrl}/api/w/${wid}/export`;
  }

  // ---- threads
  /** One message the caller can see, with its channel (used to open permalinks). */
  getMessage(wid: string, mid: string) {
    return this.request<{ message: Message; channel: Channel }>('GET', `/w/${wid}/messages/${mid}`);
  }
  /** A page of channel history: before/after a message, or `around` one (limit before + limit after). */
  listMessagePage(wid: string, cid: string, q: { before?: string; after?: string; around?: string; limit?: number }) {
    const p = new URLSearchParams();
    for (const k of ['before', 'after', 'around'] as const) if (q[k]) p.set(k, q[k]!);
    if (q.limit) p.set('limit', String(q.limit));
    return this.request<{ messages: Message[]; hasMore: boolean; hasMoreAfter: boolean }>(
      'GET',
      `/w/${wid}/channels/${cid}/messages?${p}`,
    );
  }
  /** Reply in a thread, optionally also sending it to the channel. */
  postReply(wid: string, cid: string, b: { body: string; parentId: string; attachmentIds?: string[]; alsoInChannel?: boolean } & MessageMetaInput) {
    return this.request<{ message: Message }>('POST', `/w/${wid}/channels/${cid}/messages`, b);
  }
  /** Share (forward) a message into a channel or DM, with an optional comment. */
  shareMessage(wid: string, mid: string, b: { channelId: string; comment?: string }) {
    return this.request<{ message: Message }>('POST', `/w/${wid}/channels/${b.channelId}/messages`, {
      body: b.comment ?? '',
      sharedMessageId: mid,
    });
  }
  /** Mark a channel (or a thread, for replies) unread starting at this message. */
  markUnreadFrom(wid: string, mid: string, scope?: 'channel' | 'thread') {
    return this.request<{ lastReadAt: string; channelId: string; threadId: string | null }>(
      'POST',
      `/w/${wid}/messages/${mid}/unread`,
      scope ? { scope } : {},
    );
  }
  markAllRead(wid: string) {
    return this.request<{ channelIds: string[] }>('POST', `/w/${wid}/read-all`);
  }
  listThreads(wid: string, q: { before?: string } = {}) {
    return this.request<{ threads: ThreadSummary[]; unreadThreads: number; hasMore: boolean }>(
      'GET',
      `/w/${wid}/threads${q.before ? `?before=${encodeURIComponent(q.before)}` : ''}`,
    );
  }
  unreadThreads(wid: string) {
    return this.request<{ unreadThreads: number }>('GET', `/w/${wid}/threads/unread`);
  }
  getThreadState(wid: string, mid: string) {
    return this.request<{ state: ThreadState }>('GET', `/w/${wid}/threads/${mid}`);
  }
  setFollowing(wid: string, mid: string, following: boolean) {
    return this.request<{ state: ThreadState }>(following ? 'POST' : 'DELETE', `/w/${wid}/threads/${mid}/follow`);
  }
  markThreadRead(wid: string, mid: string) {
    return this.request<{ state: ThreadState }>('POST', `/w/${wid}/threads/${mid}/read`);
  }
  markAllThreadsRead(wid: string) {
    return this.request<void>('POST', `/w/${wid}/threads/read-all`);
  }
  // ---- commands (drafts, scheduled messages, reminders, slash commands, availability)
  listDrafts(wid: string) {
    return this.request<{ drafts: Draft[] }>('GET', `/w/${wid}/drafts`);
  }
  /** Save (or, with an empty body, delete) the draft for a channel or thread. */
  saveDraft(wid: string, b: { channelId: string; parentId?: string | null; body: string }) {
    return this.request<{ draft: Draft | null }>('PUT', `/w/${wid}/drafts`, b);
  }
  deleteDraft(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/drafts/${id}`);
  }
  listSent(wid: string) {
    return this.request<{ items: SearchResult[] }>('GET', `/w/${wid}/sent`);
  }
  listScheduled(wid: string) {
    return this.request<{ scheduled: ScheduledMessage[] }>('GET', `/w/${wid}/scheduled`);
  }
  scheduleMessage(wid: string, b: { channelId: string; parentId?: string | null; body: string; attachmentIds?: string[]; sendAt: string } & MessageMetaInput) {
    return this.request<{ scheduled: ScheduledMessage }>('POST', `/w/${wid}/scheduled`, b);
  }
  updateScheduled(wid: string, id: string, b: { body?: string; sendAt?: string }) {
    return this.request<{ scheduled: ScheduledMessage }>('PATCH', `/w/${wid}/scheduled/${id}`, b);
  }
  sendScheduledNow(wid: string, id: string) {
    return this.request<{ scheduled: ScheduledMessage }>('POST', `/w/${wid}/scheduled/${id}/send`);
  }
  cancelScheduled(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/scheduled/${id}`);
  }
  listReminders(wid: string) {
    return this.request<{ reminders: Reminder[] }>('GET', `/w/${wid}/reminders`);
  }
  /** Give either `remindAt` (ISO) or `when` (a phrase like "tomorrow at 9am"). */
  createReminder(wid: string, b: { text?: string; messageId?: string; remindAt?: string; when?: string }) {
    return this.request<{ reminder: Reminder }>('POST', `/w/${wid}/reminders`, b);
  }
  updateReminder(wid: string, id: string, b: { text?: string; remindAt?: string }) {
    return this.request<{ reminder: Reminder }>('PATCH', `/w/${wid}/reminders/${id}`, b);
  }
  completeReminder(wid: string, id: string) {
    return this.request<{ reminder: Reminder }>('POST', `/w/${wid}/reminders/${id}/complete`);
  }
  deleteReminder(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/reminders/${id}`);
  }
  listCommands(wid: string) {
    return this.request<{ commands: CommandInfo[] }>('GET', `/w/${wid}/commands`);
  }
  runCommand(wid: string, b: { channelId: string; parentId?: string | null; text: string }) {
    return this.request<CommandResponse>('POST', `/w/${wid}/commands`, b);
  }
  updateAvailability(
    wid: string,
    b: { manualAway?: boolean; dndUntil?: string | null; dndSchedule?: DndSchedule | null; timezone?: string },
  ) {
    return this.request<{ member: Member }>('PATCH', `/w/${wid}/me/availability`, b);
  }
  setStatus(wid: string, b: { statusEmoji: string; statusText: string; expiresAt: string | null }) {
    return this.request<{ member: Member }>('PUT', `/w/${wid}/me/status`, b);
  }
  // ---- people
  // user groups
  listGroups(wid: string) {
    return this.request<{ groups: UserGroup[] }>('GET', `/w/${wid}/groups`);
  }
  createGroup(wid: string, b: { handle: string; name: string; description?: string; memberIds?: string[]; defaultChannelIds?: string[] }) {
    return this.request<{ group: UserGroup }>('POST', `/w/${wid}/groups`, b);
  }
  updateGroup(
    wid: string,
    gid: string,
    b: Partial<{ handle: string; name: string; description: string; memberIds: string[]; defaultChannelIds: string[] }>,
  ) {
    return this.request<{ group: UserGroup }>('PATCH', `/w/${wid}/groups/${gid}`, b);
  }
  deleteGroup(wid: string, gid: string) {
    return this.request<void>('DELETE', `/w/${wid}/groups/${gid}`);
  }
  // sidebar sections, stars and sorting (synced across devices)
  getSidebar(wid: string) {
    return this.request<{ sidebar: SidebarState }>('GET', `/w/${wid}/sidebar`);
  }
  createSidebarSection(wid: string, name: string) {
    return this.request<{ section: SidebarSection }>('POST', `/w/${wid}/sidebar/sections`, { name });
  }
  updateSidebarSection(wid: string, id: string, b: { name?: string; collapsed?: boolean }) {
    return this.request<{ section: SidebarSection }>('PATCH', `/w/${wid}/sidebar/sections/${id}`, b);
  }
  reorderSidebarSections(wid: string, ids: string[]) {
    return this.request<void>('PUT', `/w/${wid}/sidebar/sections/order`, { ids });
  }
  deleteSidebarSection(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/sidebar/sections/${id}`);
  }
  setSidebarChannel(wid: string, cid: string, b: { sectionId?: string | null; starred?: boolean }) {
    return this.request<void>('PUT', `/w/${wid}/sidebar/channels/${cid}`, b);
  }
  setSidebarPrefs(wid: string, b: Partial<SidebarPrefs>) {
    return this.request<void>('PATCH', `/w/${wid}/sidebar/prefs`, b);
  }
  // profile
  updateProfile(b: Partial<{ pronouns: string; phone: string; timezone: string | null }>) {
    return this.request<{ user: User }>('PATCH', '/me/profile', b);
  }
  uploadAvatar(form: FormData) {
    return this.request<{ user: User }>('POST', '/me/avatar', form);
  }
  removeAvatar() {
    return this.request<{ user: User }>('DELETE', '/me/avatar');
  }
  /** Absolute avatar / banner URL; uploaded photos are signed like fileUrl (scale). */
  avatarSrc(url: string | null | undefined, _legacyToken?: string | null) {
    if (!url) return null;
    if (!url.startsWith('/api/')) return url;
    return `${this.opts.baseUrl}${signFileUrl(this.currentFileKey(), url)}`;
  }
  // search (Slack-style modifiers are parsed on the server too)
  searchAll<T extends SearchTab>(wid: string, tab: T, q: string, opts: { tz?: string } = {}) {
    const p = new URLSearchParams({ q });
    if (opts.tz) p.set('tz', opts.tz);
    return this.request<
      T extends 'messages'
        ? { results: SearchResult[]; terms: string[]; invalid: string[] }
        : T extends 'files'
          ? { files: FileItem[]; terms: string[]; invalid: string[] }
          : T extends 'channels'
            ? { channels: Channel[] }
            : { members: Member[] }
    >('GET', `/w/${wid}/search/${tab}?${p}`);
  }
  // files browser
  listFiles(wid: string, q: { scope?: 'all' | 'mine'; channelId?: string; type?: FileTypeFilter; q?: string; before?: string } = {}) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v) p.set(k, v);
    const qs = p.toString();
    return this.request<{ files: FileItem[]; hasMore: boolean }>('GET', `/w/${wid}/files${qs ? `?${qs}` : ''}`);
  }
  deleteFile(wid: string, fid: string) {
    return this.request<void>('DELETE', `/w/${wid}/files/${fid}`);
  }
  // ---- composer
  listCustomEmoji(wid: string) {
    return this.request<{ emoji: CustomEmoji[] }>('GET', `/w/${wid}/custom-emoji`);
  }
  /** `form` needs a `name` field followed by the `file` (png, gif, jpeg or webp, at most 256 KB). */
  addCustomEmoji(wid: string, form: FormData) {
    return this.request<{ emoji: CustomEmoji }>('POST', `/w/${wid}/custom-emoji`, form);
  }
  deleteCustomEmoji(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/custom-emoji/${id}`);
  }
  /** Absolute image URL for a custom emoji (scale: signed ?fk= link for <img> tags). */
  customEmojiUrl(e: Pick<CustomEmoji, 'url'>) {
    return this.fileUrl(e);
  }
  /** Remove one link preview from your own message. */
  removeLinkPreview(wid: string, mid: string, url: string) {
    return this.request<{ message: Message }>('POST', `/w/${wid}/messages/${mid}/previews/remove`, { url });
  }

  // ---- auth
  /** Which sign-in buttons to show (Google only when the server is configured for it). */
  authProviders() {
    return this.request<AuthProviders>('GET', '/auth/providers');
  }
  /** Password sign-in. May ask for a 2FA code instead of signing in (see verifyTwoFactor). */
  signIn(b: { email: string; password: string; device?: string }) {
    return this.request<LoginResult>('POST', '/auth/login', b);
  }
  verifyTwoFactor(b: { pendingToken: string; code: string; device?: string }) {
    return this.request<{ token: string; user: User }>('POST', '/auth/2fa/verify', b);
  }
  /** Trade the one-time code from the Google callback redirect for a session. */
  exchangeLoginCode(b: { code: string; device?: string }) {
    return this.request<LoginResult>('POST', '/auth/exchange', b);
  }
  /** URL to open (browser redirect / auth session) to sign in with Google. */
  googleSignInUrl(o: { platform: 'web' | 'mobile'; next?: string; redirect?: string }) {
    const p = new URLSearchParams({ platform: o.platform });
    if (o.next) p.set('next', o.next);
    if (o.redirect) p.set('redirect', o.redirect);
    return `${this.opts.baseUrl}/api/auth/google/start?${p}`;
  }
  /** Revokes this device's session on the server. */
  signOut() {
    return this.request<void>('POST', '/auth/logout');
  }
  accountSecurity() {
    return this.request<{ security: AccountSecurity }>('GET', '/auth/account');
  }
  listSessions() {
    return this.request<{ sessions: SessionInfo[] }>('GET', '/auth/sessions');
  }
  revokeSession(id: string) {
    return this.request<void>('DELETE', `/auth/sessions/${id}`);
  }
  revokeOtherSessions() {
    return this.request<{ revoked: number }>('POST', '/auth/sessions/revoke-others');
  }
  changePassword(b: { currentPassword?: string; newPassword: string }) {
    return this.request<{ ok: true }>('POST', '/auth/password', b);
  }
  requestPasswordReset(b: { email: string }) {
    return this.request<{ ok: true }>('POST', '/auth/password/forgot', b);
  }
  resetPassword(b: { token: string; password: string }) {
    return this.request<{ ok: true }>('POST', '/auth/password/reset', b);
  }
  sendVerificationEmail() {
    return this.request<{ ok: true }>('POST', '/auth/email/verify/send');
  }
  verifyEmail(b: { token: string }) {
    return this.request<{ ok: true; email: string }>('POST', '/auth/email/verify', b);
  }
  changeEmail(b: { email: string; password?: string }) {
    return this.request<{ ok: true }>('POST', '/auth/email/change', b);
  }
  startTwoFactorSetup() {
    return this.request<TwoFactorSetup>('POST', '/auth/2fa/setup');
  }
  enableTwoFactor(b: { code: string }) {
    return this.request<{ recoveryCodes: string[] }>('POST', '/auth/2fa/enable', b);
  }
  disableTwoFactor(b: { password?: string; code: string }) {
    return this.request<{ ok: true }>('POST', '/auth/2fa/disable', b);
  }
  regenerateRecoveryCodes(b: { code: string }) {
    return this.request<{ recoveryCodes: string[] }>('POST', '/auth/2fa/recovery-codes', b);
  }
  // ---- account deletion
  /** What deleting the account involves: how to confirm, workspaces that need a decision, legal hold. */
  accountDeletionPreview() {
    return this.request<{ preview: AccountDeletionPreview }>('GET', '/me/delete');
  }
  /** Accounts without a password or 2FA: email a confirmation code. */
  requestAccountDeletionCode() {
    return this.request<{ ok: true; email: string }>('POST', '/me/delete/code');
  }
  /** Permanently deletes the signed-in account. The session ends; sign the device out afterwards. */
  deleteAccount(b: AccountDeletionRequest) {
    return this.request<AccountDeletionResult>('POST', '/me/delete', b as unknown as Json);
  }
  /** null when the caller can use the workspace; otherwise what they must do first. */
  workspaceAccess(wid: string) {
    return this.request<{ problem: AccessProblem | null }>('GET', `/workspaces/${wid}/access`);
  }
  workspaceSecurity(wid: string) {
    return this.request<{ overview: WorkspaceSecurityOverview }>('GET', `/w/${wid}/security`);
  }
  /** Admin: sign a member out on every device. */
  revokeMemberSessions(wid: string, uid: string) {
    return this.request<{ revoked: number }>('POST', `/w/${wid}/members/${uid}/sessions/revoke`);
  }
  // ---- notify
  getNotificationPrefs(wid: string) {
    return this.request<{ prefs: NotificationPrefs; push: PushStatus }>('GET', `/w/${wid}/notify/prefs`);
  }
  updateNotificationPrefs(wid: string, b: Partial<NotificationPrefs>) {
    return this.request<{ prefs: NotificationPrefs }>('PATCH', `/w/${wid}/notify/prefs`, b);
  }
  /** Sends a test notification to every enabled channel (in-app, mobile push, browser push). */
  sendTestNotification(wid: string) {
    return this.request<TestNotificationResult>('POST', `/w/${wid}/notify/test`);
  }
  /** `kind: 'apns'` registers a native APNs device token (hex) for direct delivery; the default is an Expo push token. */
  registerPushToken(b: { token: string; platform: 'ios' | 'android' | 'web' | 'unknown'; kind?: 'expo' | 'apns' }) {
    return this.request<void>('POST', '/notify/push-tokens', b);
  }
  unregisterPushToken(token: string) {
    return this.request<void>('DELETE', '/notify/push-tokens', { token });
  }
  /** Unread mentions + DMs across all workspaces (the app icon badge). */
  notificationBadge() {
    return this.request<{ count: number }>('GET', '/notify/badge');
  }
  webPushKey() {
    return this.request<{ publicKey: string | null }>('GET', '/notify/web-push/key');
  }
  subscribeWebPush(b: { endpoint: string; keys: { p256dh: string; auth: string } }) {
    return this.request<void>('POST', '/notify/web-push/subscriptions', b);
  }
  unsubscribeWebPush(endpoint: string) {
    return this.request<void>('DELETE', '/notify/web-push/subscriptions', { endpoint });
  }
  /** Email unsubscribe links (no sign-in needed; the token is the credential). */
  emailUnsubscribeInfo(token: string) {
    return this.request<{ workspaceName: string; email: string; frequency: string }>('GET', `/notify/unsubscribe?token=${encodeURIComponent(token)}`);
  }
  emailUnsubscribe(token: string) {
    return this.request<{ workspaceName: string }>('POST', '/notify/unsubscribe', { token });
  }
  // ---- control
  /** Preview what a policy preset would change (computed by the server against current settings). */
  previewPreset(wid: string, preset: PresetId) {
    return this.request<{ changes: SettingChange[] }>('GET', `/w/${wid}/control/presets/${preset}`);
  }
  applyPreset(wid: string, preset: PresetId) {
    return this.request<{ workspace: Workspace; changes: SettingChange[] }>('POST', `/w/${wid}/control/presets/${preset}/apply`);
  }
  createRequest(wid: string, b: NewApprovalRequest) {
    return this.request<{ request: ApprovalRequest }>('POST', `/w/${wid}/requests`, b);
  }
  /** Admins: every request (pending first). Members: their own. */
  listRequests(wid: string, opts: { status?: 'pending' | 'all'; mine?: boolean } = {}) {
    const qs = [opts.status ? `status=${opts.status}` : '', opts.mine ? 'mine=1' : ''].filter(Boolean).join('&');
    return this.request<{ requests: ApprovalRequest[] }>('GET', `/w/${wid}/requests${qs ? `?${qs}` : ''}`);
  }
  pendingRequestCount(wid: string) {
    return this.request<{ pending: number }>('GET', `/w/${wid}/requests/count`);
  }
  approveRequest(wid: string, id: string, b: { note?: string } = {}) {
    return this.request<{ request: ApprovalRequest }>('POST', `/w/${wid}/requests/${id}/approve`, b);
  }
  denyRequest(wid: string, id: string, b: { note?: string } = {}) {
    return this.request<{ request: ApprovalRequest }>('POST', `/w/${wid}/requests/${id}/deny`, b);
  }
  cancelRequest(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/requests/${id}`);
  }
  /** Admin: set or clear when a guest's access ends (extending an expired guest reactivates them). */
  setGuestExpiry(wid: string, uid: string, guestExpiresAt: string | null) {
    return this.request<{ member: Member }>('PUT', `/w/${wid}/members/${uid}/guest-expiry`, { guestExpiresAt });
  }
  /** Admin: override the workspace retention for one channel (null = follow the workspace). */
  setChannelRetention(wid: string, cid: string, retentionDays: ChannelRetention) {
    return this.request<{ channel: Channel }>('PUT', `/w/${wid}/channels/${cid}/retention`, { retentionDays });
  }
  healthCheck(wid: string) {
    return this.request<{ report: HealthReport }>('GET', `/w/${wid}/control/health`);
  }
  fixHealth(wid: string, action: HealthFixAction) {
    return this.request<{ fixed: number; report: HealthReport }>('POST', `/w/${wid}/control/health/fix`, { action });
  }
  dataSummary(wid: string) {
    return this.request<{ summary: DataSummary }>('GET', `/w/${wid}/control/data`);
  }

  // ---- actions (intent tags, action items, read receipts, quiet hours)
  setIntent(wid: string, mid: string, b: { intent: IntentKind | null; assigneeIds?: string[]; dueAt?: string | null }) {
    return this.request<{ message: Message }>('PUT', `/w/${wid}/messages/${mid}/intent`, b);
  }
  markActionDone(wid: string, mid: string, done: boolean) {
    return this.request<{ message: Message }>('POST', `/w/${wid}/messages/${mid}/intent/done`, { done });
  }
  closeIntent(wid: string, mid: string, closed: boolean) {
    return this.request<{ message: Message }>('POST', `/w/${wid}/messages/${mid}/intent/close`, { closed });
  }
  assignedToMe(wid: string) {
    return this.request<{ items: ActionListItem[] }>('GET', `/w/${wid}/actions/assigned`);
  }
  waitingOnOthers(wid: string) {
    return this.request<{ items: ActionListItem[] }>('GET', `/w/${wid}/actions/waiting`);
  }
  reportSeen(wid: string, messageIds: string[]) {
    return this.request<{ recorded: number }>('POST', `/w/${wid}/receipts/seen`, { messageIds });
  }
  receiptSummaries(wid: string, messageIds: string[]) {
    return this.request<{ summaries: ReceiptSummary[] }>('POST', `/w/${wid}/receipts/summary`, { messageIds });
  }
  receiptDetail(wid: string, mid: string) {
    return this.request<{ receipts: ReceiptDetail }>('GET', `/w/${wid}/messages/${mid}/receipts`);
  }
  quietHours(wid: string) {
    return this.request<{ state: 'pending' | 'applied' | 'custom' | null; notice: boolean; schedule: DndSchedule | null }>('GET', `/w/${wid}/quiet-hours`);
  }
  dismissQuietHoursNotice(wid: string) {
    return this.request<void>('POST', `/w/${wid}/quiet-hours/notice`);
  }

  // ---- giphy
  /** Whether to show GIF UI in this workspace (the GIPHY key stays on the server). */
  gifConfig(wid: string) {
    return this.request<{ capability: import('./giphy').GifCapability }>('GET', `/w/${wid}/gifs/config`);
  }
  searchGifs(wid: string, q: string, o: { offset?: number; limit?: number } = {}) {
    const p = new URLSearchParams({ q, offset: String(o.offset ?? 0), limit: String(o.limit ?? 24) });
    return this.request<import('./giphy').GifPage>('GET', `/w/${wid}/gifs/search?${p}`);
  }
  trendingGifs(wid: string, o: { offset?: number; limit?: number } = {}) {
    const p = new URLSearchParams({ offset: String(o.offset ?? 0), limit: String(o.limit ?? 24) });
    return this.request<import('./giphy').GifPage>('GET', `/w/${wid}/gifs/trending?${p}`);
  }
  /** Post a GIF (optionally with a caption) to a channel or thread. */
  postGif(wid: string, cid: string, b: { gif: import('./giphy').Gif; body?: string; parentId?: string | null; alsoInChannel?: boolean }) {
    return this.request<{ message: Message }>('POST', `/w/${wid}/channels/${cid}/messages`, { ...b, body: b.body ?? '', parentId: b.parentId ?? undefined });
  }
  setGifPrefs(b: { autoplayGifs: boolean }) {
    return this.request<{ user: User }>('PUT', '/me/gif-prefs', b);
  }
  listProfiles(wid: string) {
    return this.request<{ profiles: import('./giphy').MemberProfile[] }>('GET', `/w/${wid}/profiles`);
  }
  getProfile(wid: string, uid: string) {
    return this.request<{ profile: import('./giphy').MemberProfile }>('GET', `/w/${wid}/profiles/${uid}`);
  }
  /** Update your own profile, or (admins) someone else's manager, start date and fields. */
  updateMemberProfile(wid: string, uid: string, b: import('./giphy').ProfileUpdate) {
    return this.request<{ profile: import('./giphy').MemberProfile }>('PATCH', `/w/${wid}/profiles/${uid}`, b as Json);
  }
  uploadBanner(wid: string, form: FormData) {
    return this.request<{ profile: import('./giphy').MemberProfile }>('POST', `/w/${wid}/profiles/me/banner`, form);
  }
  removeBanner(wid: string) {
    return this.request<{ profile: import('./giphy').MemberProfile }>('DELETE', `/w/${wid}/profiles/me/banner`);
  }
  dismissProfileCompleteness(wid: string, dismissed = true) {
    return this.request<void>('PUT', `/w/${wid}/profiles/me/completeness`, { dismissed });
  }
  listProfileFields(wid: string) {
    return this.request<{ fields: import('./giphy').ProfileField[] }>('GET', `/w/${wid}/profile-fields`);
  }
  createProfileField(wid: string, b: Omit<import('./giphy').ProfileField, 'id' | 'workspaceId' | 'position'>) {
    return this.request<{ field: import('./giphy').ProfileField }>('POST', `/w/${wid}/profile-fields`, b as Json);
  }
  updateProfileField(wid: string, id: string, b: Partial<Omit<import('./giphy').ProfileField, 'id' | 'workspaceId' | 'position'>>) {
    return this.request<{ field: import('./giphy').ProfileField }>('PATCH', `/w/${wid}/profile-fields/${id}`, b as Json);
  }
  deleteProfileField(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/profile-fields/${id}`);
  }
  reorderProfileFields(wid: string, ids: string[]) {
    return this.request<{ fields: import('./giphy').ProfileField[] }>('PUT', `/w/${wid}/profile-fields/order`, { ids });
  }
  // ---- inbox
  /** Today: everything waiting for you, prioritised, plus snoozed items. */
  inbox(wid: string) {
    return this.request<InboxResponse>('GET', `/w/${wid}/inbox`);
  }
  inboxCount(wid: string) {
    return this.request<{ count: number }>('GET', `/w/${wid}/inbox/count`);
  }
  /** Done (archive). DMs, threads and mentions are marked read; reminders are completed. */
  inboxDone(wid: string, keys: string[]) {
    return this.request<{ ok: true }>('POST', `/w/${wid}/inbox/done`, { keys });
  }
  /** Snooze until a preset (in your time zone) or an exact time. */
  inboxSnooze(wid: string, keys: string[], when: { preset: SnoozePreset } | { until: string }) {
    return this.request<{ snoozedUntil: string }>('POST', `/w/${wid}/inbox/snooze`, { keys, ...when });
  }
  /** Undo Done / Snooze. */
  inboxRestore(wid: string, keys: string[]) {
    return this.request<{ ok: true }>('POST', `/w/${wid}/inbox/restore`, { keys });
  }
  aiCapability(wid: string) {
    return this.request<AiCapability>('GET', `/w/${wid}/ai`);
  }
  /** AI catch-up for a channel (unread, or the last 24h), a thread, or everything unread ("today"). */
  summarize(wid: string, scope: SummaryScope) {
    return this.request<SummaryResult>('POST', `/w/${wid}/ai/summarize`, scope);
  }
  // ---- platform
  /** The platform-wide announcement for you (null when there is none or you dismissed it). */
  announcement() {
    return this.request<{ announcement: import('./platform').Announcement | null }>('GET', '/announcement');
  }
  dismissAnnouncement(id: string) {
    return this.request<{ ok: true }>('POST', '/announcement/dismiss', { id });
  }
  platformInfo() {
    return this.request<import('./platform').PlatformPublicInfo>('GET', '/platform-info');
  }
  platformSession() {
    return this.request<import('./platform').PlatformSession>('GET', '/platform/session');
  }
  /** comingsoon: whether the public website is offline (Coming Soon), and where that comes from. */
  platformSite() {
    return this.request<import('./site').PlatformSiteStatus>('GET', '/platform/site');
  }
  /** comingsoon: take the website offline (true), put it online (false), or follow COMING_SOON again (null). */
  platformSetSite(offline: boolean | null) {
    return this.request<import('./site').PlatformSiteStatus>('PUT', '/platform/site', { offline });
  }
  platformOverview() {
    return this.request<import('./platform').PlatformOverview>('GET', '/platform/overview');
  }
  platformWorkspaces(params: { q?: string; status?: import('./platform').WorkspaceStatusFilter; page?: number } = {}) {
    return this.request<import('./platform').PageOf<import('./platform').PlatformWorkspaceRow>>('GET', `/platform/workspaces${qs(params)}`);
  }
  platformWorkspace(id: string) {
    return this.request<{ workspace: import('./platform').PlatformWorkspaceDetail }>('GET', `/platform/workspaces/${id}`);
  }
  platformSuspendWorkspace(id: string, reason: string) {
    return this.request<{ ok: true }>('POST', `/platform/workspaces/${id}/suspend`, { reason });
  }
  platformUnsuspendWorkspace(id: string) {
    return this.request<{ ok: true }>('POST', `/platform/workspaces/${id}/unsuspend`, {});
  }
  platformTransferOwnership(id: string, userId: string) {
    return this.request<{ ok: true }>('POST', `/platform/workspaces/${id}/transfer-ownership`, { userId });
  }
  platformDeleteWorkspace(id: string, confirmName: string) {
    return this.request<void>('POST', `/platform/workspaces/${id}/delete`, { confirmName });
  }
  platformUsers(params: { q?: string; filter?: 'all' | 'disabled' | 'admins' | 'unverified'; page?: number } = {}) {
    return this.request<import('./platform').PageOf<import('./platform').PlatformUserRow>>('GET', `/platform/users${qs(params)}`);
  }
  platformUser(id: string) {
    return this.request<{ user: import('./platform').PlatformUserDetail }>('GET', `/platform/users/${id}`);
  }
  platformUserAction(id: string, action: 'disable' | 'enable' | 'sign-out' | 'reset-2fa' | 'verify-email' | 'resend-verification', body: { reason?: string } = {}) {
    return this.request<{ ok: true }>('POST', `/platform/users/${id}/${action}`, body);
  }
  platformSetAdmin(id: string, admin: boolean) {
    return this.request<{ ok: true }>('POST', `/platform/users/${id}/platform-admin`, { admin });
  }
  platformDeleteUser(id: string, confirmEmail: string) {
    return this.request<void>('POST', `/platform/users/${id}/delete`, { confirmEmail });
  }
  platformIntegrations() {
    return this.request<import('./platform').Integrations>('GET', '/platform/integrations');
  }
  platformUpdateIntegrations(b: import('./platform').IntegrationsPatch) {
    return this.request<import('./platform').Integrations>('PATCH', '/platform/integrations', b as Json);
  }
  platformTestEmail(to: string) {
    return this.request<{ ok: boolean; message: string }>('POST', '/platform/integrations/email/test', { to });
  }
  platformTestGiphy(q: string) {
    return this.request<{ ok: boolean; message: string; count?: number }>('POST', '/platform/integrations/giphy/test', { q });
  }
  platformPolicies() {
    return this.request<import('./platform').PlatformPolicies>('GET', '/platform/policies');
  }
  platformUpdatePolicies(b: import('./platform').PlatformPoliciesPatch) {
    return this.request<import('./platform').PlatformPolicies>('PATCH', '/platform/policies', b as Json);
  }
  platformAudit(params: { action?: string; actor?: string; q?: string; before?: string } = {}) {
    return this.request<{ entries: import('./platform').PlatformAuditEntry[]; actions: string[] }>('GET', `/platform/audit${qs(params)}`);
  }
  /** Workspace admins: the workspace's own Anthropic key and AI limits. */
  workspaceAi(wid: string) {
    return this.request<import('./platform').WorkspaceAiSettings>('GET', `/w/${wid}/ai/settings`);
  }
  setWorkspaceAiKey(wid: string, apiKey: string | null) {
    return this.request<import('./platform').WorkspaceAiSettings>('PUT', `/w/${wid}/ai/key`, { apiKey });
  }
  /** Checks a key (or the saved one) with a cheap Models API call. */
  verifyWorkspaceAiKey(wid: string, apiKey?: string) {
    return this.request<import('./platform').AiKeyCheck>('POST', `/w/${wid}/ai/verify`, apiKey ? { apiKey } : {});
  }

  // ---- signin
  /** Passwordless sign-in: email a one-time link + 6-digit code. Same answer whether or not the account exists. */
  requestEmailSignIn(b: import('./signin').EmailSignInRequest) {
    return this.request<{ ok: true }>('POST', '/auth/email-link/send', b as unknown as Json);
  }
  /** Sign in with the emailed link's token, or the address and the 6-digit code. */
  verifyEmailSignIn(b: import('./signin').EmailSignInVerify) {
    return this.request<LoginResult & { next?: string | null }>('POST', '/auth/email-link/verify', b as Json);
  }
  /** URL to open (browser redirect / auth session) to sign in with Apple (web flow). */
  appleSignInUrl(o: { platform: 'web' | 'mobile'; next?: string; redirect?: string; inviteToken?: string }) {
    const p = new URLSearchParams({ platform: o.platform });
    if (o.next) p.set('next', o.next);
    if (o.redirect) p.set('redirect', o.redirect);
    if (o.inviteToken) p.set('invite', o.inviteToken);
    return `${this.opts.baseUrl}/api/auth/apple/start?${p}`;
  }
  /** Single-use nonce for native Sign in with Apple (pass it to the system sheet). */
  appleNonce() {
    return this.request<{ nonce: string }>('POST', '/auth/apple/nonce');
  }
  /** Native Sign in with Apple (iOS): the identity token from the system sheet. */
  appleNativeSignIn(b: {
    identityToken: string;
    nonce: string;
    authorizationCode?: string | null;
    fullName?: { givenName?: string | null; familyName?: string | null } | null;
    device?: string;
    inviteToken?: string;
  }) {
    return this.request<LoginResult>('POST', '/auth/apple/native', b as Json);
  }
  /** Link Apple to the signed-in account with a native identity token (iOS). */
  appleNativeLink(b: { identityToken: string; nonce: string; password?: string }) {
    return this.request<{ security: AccountSecurity }>('POST', '/auth/apple/native/link', b as Json);
  }
  /** Start linking Google/Apple to the signed-in account: open the returned URL in a browser. */
  startLinkProvider(provider: import('./signin').LinkableProvider, b: { platform: 'web' | 'mobile'; redirect?: string; next?: string; password?: string }) {
    return this.request<{ url: string }>('POST', `/auth/${provider}/link`, b as Json);
  }
  /** Remove Google/Apple from the account (refused when it is the last way to sign in). */
  unlinkProvider(provider: import('./signin').LinkableProvider, b: { password?: string } = {}) {
    return this.request<{ security: AccountSecurity }>('POST', `/auth/${provider}/unlink`, b as Json);
  }

  // ---- huddles
  /** Whether huddle buttons should show (LiveKit set up on the server and allowed in the workspace). */
  huddleConfig(wid: string) {
    return this.request<{ capability: import('./huddles').HuddleCapability }>('GET', `/w/${wid}/huddles/config`);
  }
  /** Live huddles in conversations you can see (sidebar indicators). */
  listHuddles(wid: string) {
    return this.request<{ huddles: import('./huddles').Huddle[] }>('GET', `/w/${wid}/huddles`);
  }
  getHuddle(wid: string, hid: string) {
    return this.request<{ huddle: import('./huddles').Huddle }>('GET', `/w/${wid}/huddles/${hid}`);
  }
  /** Start a huddle in a conversation, or join the one that's live there. */
  startHuddle(wid: string, cid: string) {
    return this.request<import('./huddles').HuddleJoin>('POST', `/w/${wid}/channels/${cid}/huddle`, {});
  }
  joinHuddle(wid: string, hid: string) {
    return this.request<import('./huddles').HuddleJoin>('POST', `/w/${wid}/huddles/${hid}/join`, {});
  }
  leaveHuddle(wid: string, hid: string) {
    return this.request<{ huddle: import('./huddles').Huddle }>('POST', `/w/${wid}/huddles/${hid}/leave`, {});
  }
  /** Ring people who can see the conversation. Returns who was rung (DND and people already in are skipped). */
  inviteToHuddle(wid: string, hid: string, userIds: string[]) {
    return this.request<{ rung: string[]; skipped: string[] }>('POST', `/w/${wid}/huddles/${hid}/invite`, { userIds });
  }
  declineHuddle(wid: string, hid: string) {
    return this.request<void>('POST', `/w/${wid}/huddles/${hid}/decline`, {});
  }
  /** billing: whether this server sells plans, and the list prices (no sign-in needed). */
  billingPlans() {
    return this.request<{ configured: boolean; trialDays: number; freeMemberLimit: number; plans: import('./billing').BillingPlanInfo[] }>('GET', '/billing/plans');
  }
  /** billing: the workspace's plan (Stripe). */
  billing(wid: string) {
    return this.request<{ billing: import('./billing').WorkspaceBilling }>('GET', `/w/${wid}/billing`);
  }
  /** billing: owners start a Stripe Checkout session; open the returned url. */
  billingCheckout(wid: string, plan: 'pro' | 'business', interval: import('./billing').BillingInterval) {
    return this.request<{ url: string }>('POST', `/w/${wid}/billing/checkout`, { plan, interval });
  }
  /** billing: owners open Stripe's customer portal (card, invoices, cancel). */
  billingPortal(wid: string) {
    return this.request<{ url: string }>('POST', `/w/${wid}/billing/portal`, {});
  }
  /** billing: how a Checkout session ended (the website's /checkout/success page); a paid one is applied at once. */
  billingConfirmCheckout(wid: string, sessionId: string) {
    return this.request<{ status: string; billing: import('./billing').WorkspaceBilling }>('GET', `/w/${wid}/billing/checkout/${encodeURIComponent(sessionId)}`);
  }
  /** Admin → Huddles. */
  updateHuddleSettings(wid: string, s: import('./huddles').HuddleSettings) {
    return this.request<{ settings: import('./huddles').HuddleSettings; capability: import('./huddles').HuddleCapability; ended: number }>('PUT', `/w/${wid}/huddles/settings`, s as unknown as Json);
  }
  /** Platform console → Integrations → Huddles (LiveKit). */
  platformLiveKit() {
    return this.request<import('./huddles').LiveKitIntegration>('GET', '/platform/livekit');
  }
  platformUpdateLiveKit(patch: import('./huddles').LiveKitIntegrationPatch) {
    return this.request<import('./huddles').LiveKitIntegration>('PATCH', '/platform/livekit', patch as Json);
  }
  platformTestLiveKit() {
    return this.request<import('./huddles').LiveKitTestResult>('POST', '/platform/livekit/test', {});
  }
  // ---- harden
  /** Admin: change someone's role. Demoting to guest needs the channels they keep. */
  changeMemberRole(wid: string, uid: string, b: { role: Role; channelIds?: string[] }) {
    return this.request<{ member: Member }>('PATCH', `/w/${wid}/members/${uid}`, b);
  }
  /** Admin: the public/private channels someone is in. */
  memberChannels(wid: string, uid: string) {
    return this.request<{ channelIds: string[] }>('GET', `/w/${wid}/members/${uid}/channels`);
  }
  // ---- apps
  /** Apps you can manage in this workspace, and whether you may create one. */
  listMyApps(wid: string) {
    return this.request<{ apps: import('./apps').AppSummary[]; canCreate: boolean }>('GET', `/w/${wid}/apps`);
  }
  /** Apps installed in this workspace (any member). */
  appDirectory(wid: string) {
    return this.request<{ apps: (import('./apps').AppSummary & { scopes: import('./apps').Scope[]; installedAt: string })[] }>('GET', `/w/${wid}/apps/directory`);
  }
  /** Returns the client secret and signing secret once. */
  createApp(wid: string, b: { name: string; description?: string; iconEmoji?: string | null; iconColor?: string | null }) {
    return this.request<{ app: import('./apps').AppDetail; clientSecret: string; signingSecret: string }>('POST', `/w/${wid}/apps`, b);
  }
  getApp(wid: string, id: string) {
    return this.request<{ app: import('./apps').AppDetail }>('GET', `/w/${wid}/apps/${id}`);
  }
  updateApp(
    wid: string,
    id: string,
    b: Partial<{ name: string; description: string; iconEmoji: string | null; iconColor: string | null; botScopes: string[]; redirectUrls: string[]; distributed: boolean; interactivityUrl: string | null; eventTypes: string[] }>,
  ) {
    return this.request<{ app: import('./apps').AppDetail }>('PATCH', `/w/${wid}/apps/${id}`, b);
  }
  deleteApp(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/apps/${id}`);
  }
  /** Verifies the URL with a challenge, then saves it (null clears it). */
  setAppEventUrl(wid: string, id: string, url: string | null) {
    return this.request<{ app: import('./apps').AppDetail }>('PUT', `/w/${wid}/apps/${id}/events/url`, { url });
  }
  regenerateAppSecret(wid: string, id: string, which: 'client' | 'signing') {
    return this.request<{ secret: string; hint: string }>('POST', `/w/${wid}/apps/${id}/secrets/${which}`);
  }
  installApp(wid: string, id: string) {
    return this.request<{ status: 'active' | 'pending'; installation: import('./apps').AppInstallation; botToken?: string }>('POST', `/w/${wid}/apps/${id}/install`);
  }
  regenerateBotToken(wid: string, id: string) {
    return this.request<{ botToken: string }>('POST', `/w/${wid}/apps/${id}/token`);
  }
  addAppCommand(wid: string, id: string, b: { command: string; url: string; description?: string; usageHint?: string }) {
    return this.request<{ command: import('./apps').AppCommandDef }>('POST', `/w/${wid}/apps/${id}/commands`, b);
  }
  deleteAppCommand(wid: string, id: string, cmdId: string) {
    return this.request<void>('DELETE', `/w/${wid}/apps/${id}/commands/${cmdId}`);
  }
  appDeliveries(wid: string, id: string) {
    return this.request<{ deliveries: import('./apps').DeliveryInfo[] }>('GET', `/w/${wid}/apps/${id}/deliveries`);
  }
  redeliver(wid: string, id: string, deliveryId: string) {
    return this.request<{ delivery: import('./apps').DeliveryInfo }>('POST', `/w/${wid}/apps/${id}/deliveries/${deliveryId}/redeliver`);
  }
  appWebhooks(wid: string, id: string) {
    return this.request<{ webhooks: import('./apps').IncomingWebhookInfo[] }>('GET', `/w/${wid}/apps/${id}/webhooks`);
  }
  channelWebhooks(wid: string, cid: string) {
    return this.request<{ webhooks: import('./apps').IncomingWebhookInfo[] }>('GET', `/w/${wid}/channels/${cid}/webhooks`);
  }
  /** Returns the webhook URL once. */
  createWebhook(wid: string, b: { appId: string; channelId: string }) {
    return this.request<{ webhook: import('./apps').IncomingWebhookInfo; url: string }>('POST', `/w/${wid}/webhooks`, b);
  }
  revokeWebhook(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/webhooks/${id}`);
  }
  /** A click on a button / select in an app's message or ephemeral reply. */
  appAction(wid: string, b: { messageId?: string; ephemeralId?: string; actionId: string; blockId?: string | null; value?: string | null }) {
    return this.request<{ ok: boolean; error?: string; workflowForm?: import('./workflows').WorkflowFormRequest }>('POST', `/w/${wid}/apps/actions`, b); // workflows: workflowForm
  }
  listApiTokens(wid: string) {
    return this.request<{ tokens: import('./apps').ApiTokenInfo[] }>('GET', `/w/${wid}/tokens`);
  }
  /** Returns the token once. */
  createApiToken(wid: string, b: { name: string; scopes: string[]; expiresInDays: number }) {
    return this.request<{ token: string; info: import('./apps').ApiTokenInfo }>('POST', `/w/${wid}/tokens`, b);
  }
  revokeApiToken(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/tokens/${id}`);
  }
  adminApps(wid: string) {
    return this.request<{ apps: import('./apps').InstalledAppRow[]; personalTokens: (import('./apps').ApiTokenInfo & { userId: string; userName: string })[]; thirdPartyAllowed: boolean }>(
      'GET',
      `/w/${wid}/admin/apps`,
    );
  }
  /** Approve / re-enable ('active') or turn off ('disabled') an installation. */
  setAppInstallStatus(wid: string, installationId: string, status: 'active' | 'disabled') {
    return this.request<{ installation: import('./apps').AppInstallation }>('PATCH', `/w/${wid}/admin/apps/${installationId}`, { status });
  }
  uninstallApp(wid: string, installationId: string) {
    return this.request<void>('DELETE', `/w/${wid}/admin/apps/${installationId}`);
  }
  oauthAuthorizeInfo(p: { clientId: string; scope: string; redirectUri?: string; state?: string }) {
    return this.request<import('./apps').AuthorizeInfo>('GET', `/oauth/authorize/info${qs(p)}`);
  }
  oauthAuthorize(b: { clientId: string; scope: string; redirectUri?: string; state?: string; workspaceId: string; decision: 'allow' | 'deny' }) {
    return this.request<{ redirect?: string; pending?: boolean }>('POST', '/oauth/authorize', b);
  }
  openApiSpec() {
    return this.request<Record<string, any>>('GET', '/v1/openapi.json');
  }
  platformApps() {
    return this.request<import('./apps').PlatformAppsInfo>('GET', '/platform/apps');
  }
  setPlatformApps(b: { allowThirdPartyApps: boolean }) {
    return this.request<import('./apps').PlatformAppsInfo>('PATCH', '/platform/apps', b);
  }
  // ---- dataio
  dataioStatus(wid: string) {
    return this.request<{ emailAvailable: boolean; inboundDomain: string | null; maxUploadMb: number; exportTtlDays: number }>('GET', `/w/${wid}/dataio/status`);
  }
  listDataioJobs(wid: string, kind?: import('./dataio').DataioJobKind) {
    return this.request<{ jobs: import('./dataio').DataioJob[] }>('GET', `/w/${wid}/dataio/jobs${qs({ kind })}`);
  }
  getDataioJob(wid: string, id: string) {
    return this.request<{ job: import('./dataio').DataioJob }>('GET', `/w/${wid}/dataio/jobs/${id}`);
  }
  /** Upload a Slack export ZIP (FormData with a `file` field). */
  uploadSlackExport(wid: string, form: FormData) {
    return this.request<{ job: import('./dataio').DataioJob }>('POST', `/w/${wid}/dataio/imports`, form);
  }
  startImport(wid: string, id: string, b: import('./dataio').ImportOptions) {
    return this.request<{ job: import('./dataio').DataioJob }>('POST', `/w/${wid}/dataio/imports/${id}/start`, b as unknown as Json);
  }
  cancelDataioJob(wid: string, id: string) {
    return this.request<{ job: import('./dataio').DataioJob }>('POST', `/w/${wid}/dataio/jobs/${id}/cancel`);
  }
  deleteDataioJob(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/dataio/jobs/${id}`);
  }
  startWorkspaceExport(wid: string, b: Partial<import('./dataio').ExportOptions>) {
    return this.request<{ job: import('./dataio').DataioJob }>('POST', `/w/${wid}/dataio/exports`, b as Json);
  }
  startPersonalExport(wid: string) {
    return this.request<{ job: import('./dataio').DataioJob }>('POST', `/w/${wid}/dataio/personal-export`);
  }
  /** A link that downloads the finished archive for a few minutes (open it directly). */
  dataioDownloadLink(wid: string, id: string) {
    return this.request<{ url: string; expiresAt: string }>('POST', `/w/${wid}/dataio/jobs/${id}/download`);
  }
  importedPlaceholders(wid: string) {
    return this.request<{ placeholders: import('./dataio').ImportedPlaceholder[] }>('GET', `/w/${wid}/dataio/placeholders`);
  }
  mergePlaceholder(wid: string, placeholderId: string, userId: string) {
    return this.request<{ placeholders: import('./dataio').ImportedPlaceholder[] }>('POST', `/w/${wid}/dataio/placeholders/${placeholderId}/claim`, { userId });
  }
  /** Admin CSV of one channel (fetch with the bearer token). */
  channelCsvUrl(wid: string, cid: string) {
    return `${this.opts.baseUrl}/api/w/${wid}/channels/${cid}/export.csv`;
  }
  channelIntegrations(wid: string, cid: string) {
    return this.request<{ integrations: import('./dataio').ChannelIntegrations }>('GET', `/w/${wid}/channels/${cid}/integrations`);
  }
  addChannelFeed(wid: string, cid: string, url: string) {
    return this.request<{ feed: import('./dataio').ChannelFeed; existed: boolean }>('POST', `/w/${wid}/channels/${cid}/feeds`, { url });
  }
  removeChannelFeed(wid: string, cid: string, fid: string) {
    return this.request<void>('DELETE', `/w/${wid}/channels/${cid}/feeds/${fid}`);
  }
  setChannelEmail(wid: string, cid: string, b: { enabled?: boolean; allowedDomains?: string[]; rotate?: boolean }) {
    return this.request<{ email: import('./dataio').ChannelEmail }>('PUT', `/w/${wid}/channels/${cid}/email`, b);
  }
  removeChannelEmail(wid: string, cid: string) {
    return this.request<void>('DELETE', `/w/${wid}/channels/${cid}/email`);
  }
  // ---- collab (polls, canvases, lists, channel bookmarks)
  createPoll(wid: string, channelId: string, b: import('./collab').NewPollInput) {
    return this.request<{ message: Message }>('POST', `/w/${wid}/channels/${channelId}/polls`, b as unknown as Json);
  }
  getPoll(wid: string, messageId: string) {
    return this.request<{ poll: import('./collab').Poll }>('GET', `/w/${wid}/messages/${messageId}/poll`);
  }
  votePoll(wid: string, messageId: string, optionIds: string[]) {
    return this.request<{ poll: import('./collab').Poll }>('PUT', `/w/${wid}/messages/${messageId}/poll/votes`, { optionIds });
  }
  closePoll(wid: string, messageId: string, closed: boolean) {
    return this.request<{ poll: import('./collab').Poll }>('POST', `/w/${wid}/messages/${messageId}/poll/close`, { closed });
  }
  collabLibrary(wid: string) {
    return this.request<import('./collab').CollabLibrary>('GET', `/w/${wid}/collab/library`);
  }
  collabCard(wid: string, kind: import('./collab').CollabKind, id: string) {
    return this.request<{ card: import('./collab').CollabCard }>('GET', `/w/${wid}/collab/card/${kind}/${id}`);
  }
  collabSearch(wid: string, q: string) {
    return this.request<{ hits: import('./collab').CollabSearchHit[] }>('GET', `/w/${wid}/collab/search${qs({ q })}`);
  }
  createCanvas(wid: string, b: { title?: string; shares?: import('./collab').CollabShare[] } = {}) {
    return this.request<{ canvas: import('./collab').Canvas }>('POST', `/w/${wid}/canvases`, b as Json);
  }
  getCanvas(wid: string, id: string) {
    return this.request<{ canvas: import('./collab').Canvas }>('GET', `/w/${wid}/canvases/${id}`);
  }
  channelCanvas(wid: string, channelId: string) {
    return this.request<{ canvas: import('./collab').Canvas | null; canCreate: boolean }>('GET', `/w/${wid}/channels/${channelId}/canvas`);
  }
  startChannelCanvas(wid: string, channelId: string) {
    return this.request<{ canvas: import('./collab').Canvas }>('POST', `/w/${wid}/channels/${channelId}/canvas`);
  }
  renameCanvas(wid: string, id: string, title: string) {
    return this.request<{ canvas: import('./collab').Canvas }>('PATCH', `/w/${wid}/canvases/${id}`, { title });
  }
  deleteCanvas(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/canvases/${id}`);
  }
  setCanvasShares(wid: string, id: string, shares: import('./collab').CollabShare[]) {
    return this.request<{ shares: import('./collab').CollabShare[] }>('PUT', `/w/${wid}/canvases/${id}/shares`, { shares } as unknown as Json);
  }
  shareCanvasToChannel(wid: string, id: string, channelId: string, level: import('./collab').CollabLevel = 'view') {
    return this.request<{ shares: import('./collab').CollabShare[] }>('POST', `/w/${wid}/canvases/${id}/share-channel`, { channelId, level });
  }
  canvasVersions(wid: string, id: string) {
    return this.request<{ versions: import('./collab').CanvasVersion[] }>('GET', `/w/${wid}/canvases/${id}/versions`);
  }
  canvasVersion(wid: string, id: string, versionId: string) {
    return this.request<{ version: import('./collab').CanvasVersion; doc: import('./collab').CanvasNode }>('GET', `/w/${wid}/canvases/${id}/versions/${versionId}`);
  }
  saveCanvasVersion(wid: string, id: string) {
    return this.request<{ ok: boolean }>('POST', `/w/${wid}/canvases/${id}/versions`);
  }
  restoreCanvasVersion(wid: string, id: string, versionId: string) {
    return this.request<{ canvas: import('./collab').Canvas }>('POST', `/w/${wid}/canvases/${id}/versions/${versionId}/restore`);
  }
  toggleCanvasChecklist(wid: string, id: string, index: number, checked: boolean) {
    return this.request<{ doc: import('./collab').CanvasNode }>('POST', `/w/${wid}/canvases/${id}/checklist`, { index, checked });
  }
  attachCanvasFile(wid: string, id: string, attachmentId: string) {
    return this.request<{ fileId: string }>('POST', `/w/${wid}/canvases/${id}/files`, { attachmentId });
  }
  canvasFileUrl(wid: string, id: string, fileId: string) {
    return this.fileUrl({ url: `/api/w/${wid}/canvases/${id}/files/${fileId}` }); // scale: signed ?fk=
  }
  canvasMarkdownUrl(wid: string, id: string) {
    return this.fileUrl({ url: `/api/w/${wid}/canvases/${id}/markdown` });
  }
  createList(wid: string, b: { title: string; description?: string; columns?: import('./collab').ListColumn[]; shares?: import('./collab').CollabShare[] }) {
    return this.request<{ list: import('./collab').List; items: import('./collab').ListItem[] }>('POST', `/w/${wid}/lists`, b as unknown as Json);
  }
  getList(wid: string, id: string) {
    return this.request<{ list: import('./collab').List; items: import('./collab').ListItem[] }>('GET', `/w/${wid}/lists/${id}`);
  }
  updateList(wid: string, id: string, b: { title?: string; description?: string; columns?: import('./collab').ListColumn[] }) {
    return this.request<{ list: import('./collab').List; items?: import('./collab').ListItem[] }>('PATCH', `/w/${wid}/lists/${id}`, b as unknown as Json);
  }
  deleteList(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/lists/${id}`);
  }
  setListShares(wid: string, id: string, shares: import('./collab').CollabShare[]) {
    return this.request<{ shares: import('./collab').CollabShare[] }>('PUT', `/w/${wid}/lists/${id}/shares`, { shares } as unknown as Json);
  }
  shareListToChannel(wid: string, id: string, channelId: string, level: import('./collab').CollabLevel = 'view') {
    return this.request<{ shares: import('./collab').CollabShare[] }>('POST', `/w/${wid}/lists/${id}/share-channel`, { channelId, level });
  }
  listCsvUrl(wid: string, id: string) {
    return this.fileUrl({ url: `/api/w/${wid}/lists/${id}/csv` });
  }
  addListItem(wid: string, id: string, values: Record<string, import('./collab').ListValue>, position?: number) {
    return this.request<{ item: import('./collab').ListItem }>('POST', `/w/${wid}/lists/${id}/items`, { values, ...(position !== undefined ? { position } : {}) });
  }
  updateListItem(wid: string, id: string, itemId: string, b: { values?: Record<string, import('./collab').ListValue>; position?: number }) {
    return this.request<{ item: import('./collab').ListItem }>('PATCH', `/w/${wid}/lists/${id}/items/${itemId}`, b as Json);
  }
  deleteListItem(wid: string, id: string, itemId: string) {
    return this.request<void>('DELETE', `/w/${wid}/lists/${id}/items/${itemId}`);
  }
  listItemComments(wid: string, id: string, itemId: string) {
    return this.request<{ comments: import('./collab').ListComment[] }>('GET', `/w/${wid}/lists/${id}/items/${itemId}/comments`);
  }
  addListItemComment(wid: string, id: string, itemId: string, body: string) {
    return this.request<{ comment: import('./collab').ListComment }>('POST', `/w/${wid}/lists/${id}/items/${itemId}/comments`, { body });
  }
  bookmarks(wid: string, channelId: string) {
    return this.request<import('./collab').BookmarksState>('GET', `/w/${wid}/channels/${channelId}/bookmarks`);
  }
  addBookmark(wid: string, channelId: string, b: { kind: import('./collab').BookmarkKind; title?: string; url?: string; emoji?: string | null; refId?: string; parentId?: string | null }) {
    return this.request<import('./collab').BookmarksState & { bookmark: import('./collab').Bookmark }>('POST', `/w/${wid}/channels/${channelId}/bookmarks`, b as Json);
  }
  updateBookmark(wid: string, channelId: string, id: string, b: { title?: string; url?: string; emoji?: string | null; parentId?: string | null }) {
    return this.request<import('./collab').BookmarksState>('PATCH', `/w/${wid}/channels/${channelId}/bookmarks/${id}`, b as Json);
  }
  removeBookmark(wid: string, channelId: string, id: string) {
    return this.request<import('./collab').BookmarksState>('DELETE', `/w/${wid}/channels/${channelId}/bookmarks/${id}`);
  }
  reorderBookmarks(wid: string, channelId: string, ids: string[]) {
    return this.request<import('./collab').BookmarksState>('PUT', `/w/${wid}/channels/${channelId}/bookmarks/order`, { ids });
  }
  setBookmarksPolicy(wid: string, channelId: string, policy: import('./collab').BookmarksPolicy) {
    return this.request<import('./collab').BookmarksState>('PUT', `/w/${wid}/channels/${channelId}/bookmarks/policy`, { policy });
  }
  // ---- mcp
  mcpInfo(wid: string) {
    return this.request<{ url: string; access: import('./mcp').McpAccess; allowed: boolean }>('GET', `/w/${wid}/mcp/info`);
  }
  mcpConnections(wid: string) {
    return this.request<{ connections: import('./mcp').McpConnection[] }>('GET', `/w/${wid}/mcp/connections`);
  }
  disconnectMcp(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/mcp/connections/${id}`);
  }
  adminMcpConnections(wid: string) {
    return this.request<{ connections: (import('./mcp').McpConnection & { userId: string; userName: string })[] }>('GET', `/w/${wid}/admin/mcp/connections`);
  }
  mcpAuthorizeInfo(p: import('./mcp').McpAuthorizeRequest) {
    return this.request<import('./mcp').McpAuthorizeInfo>('GET', `/mcp/oauth/authorize/info${qs({ ...p })}`);
  }
  mcpAuthorize(b: import('./mcp').McpAuthorizeRequest & { workspaceId: string; decision: 'allow' | 'deny'; scopes?: string[] }) {
    return this.request<{ redirect: string }>('POST', '/mcp/oauth/authorize', { ...b });
  }
  remoteMcpServers(wid: string) {
    return this.request<{ servers: import('./mcp').RemoteMcpServer[] }>('GET', `/w/${wid}/admin/mcp/servers`);
  }
  addRemoteMcpServer(wid: string, b: { name: string; url: string; description?: string; token?: string | null; allowedTools?: string[] | null; enabled?: boolean }) {
    return this.request<{ server: import('./mcp').RemoteMcpServer }>('POST', `/w/${wid}/admin/mcp/servers`, b);
  }
  updateRemoteMcpServer(wid: string, id: string, b: { name?: string; url?: string; description?: string; token?: string | null; allowedTools?: string[] | null; enabled?: boolean }) {
    return this.request<{ server: import('./mcp').RemoteMcpServer }>('PATCH', `/w/${wid}/admin/mcp/servers/${id}`, b);
  }
  deleteRemoteMcpServer(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/admin/mcp/servers/${id}`);
  }
  assistantInfo(wid: string) {
    return this.request<import('./mcp').AssistantInfo>('GET', `/w/${wid}/ask/info`);
  }
  askHistory(wid: string) {
    return this.request<{ runs: import('./mcp').AskRun[] }>('GET', `/w/${wid}/ask`);
  }
  ask(wid: string, b: { question: string; channelId?: string | null; parentId?: string | null }) {
    return this.request<{ run: import('./mcp').AskRun }>('POST', `/w/${wid}/ask`, b);
  }
  getAsk(wid: string, id: string) {
    return this.request<{ run: import('./mcp').AskRun }>('GET', `/w/${wid}/ask/${id}`);
  }
  deleteAsk(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/ask/${id}`);
  }
  shareAsk(wid: string, id: string, b: { channelId?: string; parentId?: string | null } = {}) {
    return this.request<{ messageId: string; channelId: string }>('POST', `/w/${wid}/ask/${id}/share`, b);
  }
  // ---- workflows
  listWorkflows(wid: string, view: 'mine' | 'shared' | 'workspace' | 'all' = 'all') {
    return this.request<{ workflows: import('./workflows').WorkflowSummary[]; canCreate: boolean }>('GET', `/w/${wid}/workflows${qs({ view })}`);
  }
  createWorkflow(wid: string, b: { name: string; description?: string; iconEmoji?: string | null; templateId?: string; definition?: import('./workflows').WorkflowDefinition }) {
    return this.request<{ workflow: import('./workflows').WorkflowDetail }>('POST', `/w/${wid}/workflows`, b);
  }
  getWorkflow(wid: string, id: string) {
    return this.request<{ workflow: import('./workflows').WorkflowDetail }>('GET', `/w/${wid}/workflows/${id}`);
  }
  updateWorkflow(wid: string, id: string, b: { name?: string; description?: string; iconEmoji?: string | null; draft?: import('./workflows').WorkflowDefinition }) {
    return this.request<{ workflow: import('./workflows').WorkflowDetail }>('PATCH', `/w/${wid}/workflows/${id}`, b as Record<string, unknown>);
  }
  deleteWorkflow(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/workflows/${id}`);
  }
  publishWorkflow(wid: string, id: string) {
    return this.request<{ workflow: import('./workflows').WorkflowDetail; webhookUrl: string | null }>('POST', `/w/${wid}/workflows/${id}/publish`);
  }
  setWorkflowEnabled(wid: string, id: string, enabled: boolean) {
    return this.request<{ workflow: import('./workflows').WorkflowDetail }>('POST', `/w/${wid}/workflows/${id}/enabled`, { enabled });
  }
  regenerateWorkflowWebhook(wid: string, id: string) {
    return this.request<{ webhookUrl: string; hint: string }>('POST', `/w/${wid}/workflows/${id}/webhook`);
  }
  setWorkflowCollaborators(wid: string, id: string, userIds: string[]) {
    return this.request<{ workflow: import('./workflows').WorkflowDetail }>('PUT', `/w/${wid}/workflows/${id}/collaborators`, { userIds });
  }
  addWorkflowToChannel(wid: string, id: string, channelId: string) {
    return this.request<{ workflow: import('./workflows').WorkflowDetail }>('POST', `/w/${wid}/workflows/${id}/channels`, { channelId });
  }
  removeWorkflowFromChannel(wid: string, id: string, channelId: string) {
    return this.request<{ workflow: import('./workflows').WorkflowDetail }>('DELETE', `/w/${wid}/workflows/${id}/channels/${channelId}`);
  }
  workflowShortcuts(wid: string, channelId: string) {
    return this.request<{ shortcuts: import('./workflows').WorkflowShortcut[] }>('GET', `/w/${wid}/workflows/shortcuts${qs({ channelId })}`);
  }
  runWorkflow(wid: string, id: string, channelId: string) {
    return this.request<import('./workflows').WorkflowStartResult>('POST', `/w/${wid}/workflows/${id}/run`, { channelId });
  }
  testWorkflow(wid: string, id: string, b: { channelId?: string; sample?: Record<string, unknown> } = {}) {
    return this.request<import('./workflows').WorkflowStartResult>('POST', `/w/${wid}/workflows/${id}/test`, b);
  }
  workflowRuns(wid: string, id: string, before?: string) {
    return this.request<{ runs: import('./workflows').WorkflowRunInfo[] }>('GET', `/w/${wid}/workflows/${id}/runs${qs({ before })}`);
  }
  workflowRun(wid: string, runId: string) {
    return this.request<{ run: import('./workflows').WorkflowRunDetail }>('GET', `/w/${wid}/workflows/runs/${runId}`);
  }
  retryWorkflowRun(wid: string, runId: string) {
    return this.request<{ run: import('./workflows').WorkflowRunInfo }>('POST', `/w/${wid}/workflows/runs/${runId}/retry`);
  }
  cancelWorkflowRun(wid: string, runId: string) {
    return this.request<{ run: import('./workflows').WorkflowRunInfo }>('POST', `/w/${wid}/workflows/runs/${runId}/cancel`);
  }
  pendingWorkflowForms(wid: string) {
    return this.request<{ forms: import('./workflows').WorkflowFormRequest[] }>('GET', `/w/${wid}/workflows/forms`);
  }
  workflowForm(wid: string, runId: string, stepId: string) {
    return this.request<{ form: import('./workflows').WorkflowFormRequest }>('GET', `/w/${wid}/workflows/forms/${runId}/${stepId}`);
  }
  submitWorkflowForm(wid: string, runId: string, stepId: string, values: Record<string, unknown>) {
    return this.request<{ ok: boolean; next: import('./workflows').WorkflowFormRequest | null }>('POST', `/w/${wid}/workflows/forms/${runId}/${stepId}`, { values });
  }
  adminWorkflows(wid: string) {
    return this.request<{ workflows: import('./workflows').AdminWorkflowRow[] }>('GET', `/w/${wid}/admin/workflows`);
  }
  adminSetWorkflowDisabled(wid: string, id: string, disabled: boolean) {
    return this.request<{ ok: boolean }>('PATCH', `/w/${wid}/admin/workflows/${id}`, { disabled });
  }

  // ---- sso
  /** Email-first sign-in: does this address's domain use single sign-on? */
  ssoDiscover(email: string) {
    return this.request<{ sso: import('./sso').SsoDiscovery | null }>('POST', '/auth/sso/discover', { email });
  }
  /** URL to open (browser redirect / auth session) to sign in with SSO, by email domain or workspace. */
  ssoSignInUrl(o: { email?: string; workspaceId?: string; platform: 'web' | 'mobile'; next?: string; redirect?: string }) {
    const p = new URLSearchParams({ platform: o.platform });
    if (o.email) p.set('email', o.email);
    if (o.workspaceId) p.set('workspace', o.workspaceId);
    if (o.next) p.set('next', o.next);
    if (o.redirect) p.set('redirect', o.redirect);
    return `${this.opts.baseUrl}/api/auth/sso/start?${p}`;
  }
  ssoAdmin(wid: string) {
    return this.request<import('./sso').SsoAdminState>('GET', `/w/${wid}/sso`);
  }
  updateSsoSettings(wid: string, b: import('./sso').SsoSettingsPatch) {
    return this.request<import('./sso').SsoAdminState>('PATCH', `/w/${wid}/sso/settings`, b as unknown as Json);
  }
  createSsoConnection(wid: string, b: import('./sso').SsoConnectionInput & { protocol: import('./sso').SsoProtocol }) {
    return this.request<{ connection: import('./sso').SsoConnection; problems: string[]; discoveryError: string | null }>('POST', `/w/${wid}/sso/connections`, b as unknown as Json);
  }
  updateSsoConnection(wid: string, id: string, b: import('./sso').SsoConnectionInput) {
    return this.request<{ connection: import('./sso').SsoConnection; problems: string[]; discoveryError: string | null }>('PATCH', `/w/${wid}/sso/connections/${id}`, b as unknown as Json);
  }
  rediscoverSsoConnection(wid: string, id: string) {
    return this.request<{ connection: import('./sso').SsoConnection; problems: string[]; discoveryError: string | null }>('POST', `/w/${wid}/sso/connections/${id}/discover`);
  }
  deleteSsoConnection(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/sso/connections/${id}`);
  }
  /** Start a test sign-in: open `url` (or post `form`); the IdP returns to Admin with ?ssoTest=<id>. */
  testSsoConnection(wid: string, id: string) {
    return this.request<{ url: string } | { form: { action: string; fields: Record<string, string> } }>('POST', `/w/${wid}/sso/connections/${id}/test`);
  }
  ssoTestResult(wid: string, id: string) {
    return this.request<{ result: import('./sso').SsoTestResult }>('GET', `/w/${wid}/sso/tests/${id}`);
  }
  addSsoDomain(wid: string, domain: string) {
    return this.request<{ domain: import('./sso').SsoDomain }>('POST', `/w/${wid}/sso/domains`, { domain });
  }
  verifySsoDomain(wid: string, id: string) {
    return this.request<{ domain: import('./sso').SsoDomain }>('POST', `/w/${wid}/sso/domains/${id}/verify`);
  }
  setSsoDomainConnection(wid: string, id: string, connectionId: string | null) {
    return this.request<{ domain: import('./sso').SsoDomain }>('PATCH', `/w/${wid}/sso/domains/${id}`, { connectionId });
  }
  removeSsoDomain(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/sso/domains/${id}`);
  }
  /** The token is shown once. */
  createScimToken(wid: string, label: string) {
    return this.request<{ token: string; id: string; baseUrl: string }>('POST', `/w/${wid}/sso/scim-tokens`, { label });
  }
  revokeScimToken(wid: string, id: string) {
    return this.request<void>('DELETE', `/w/${wid}/sso/scim-tokens/${id}`);
  }
  // ---- chan
  /** Make someone a channel manager (or not). Admins and the channel's managers. */
  setChannelManager(wid: string, cid: string, uid: string, manager: boolean) {
    return this.request<{ channel: Channel }>('PUT', `/w/${wid}/channels/${cid}/managers/${uid}`, { manager });
  }
  /** Public ↔ private, or a group DM → private channel (pass a name). */
  convertChannel(wid: string, cid: string, to: 'public' | 'private', name?: string) {
    return this.request<{ channel: Channel }>('POST', `/w/${wid}/channels/${cid}/convert`, name ? { to, name } : { to });
  }
  setGuestKind(wid: string, uid: string, guestKind: import('./chan').GuestKind) {
    return this.request<{ member: Member }>('PUT', `/w/${wid}/members/${uid}/guest-kind`, { guestKind });
  }
  messageHistory(wid: string, mid: string) {
    return this.request<import('./chan').EditHistory>('GET', `/w/${wid}/messages/${mid}/history`);
  }
  allUnreads(wid: string) {
    return this.request<{ groups: import('./chan').UnreadGroup[] }>('GET', `/w/${wid}/unreads`);
  }
  /** scale: All unreads a page of conversations at a time (newest activity first). */
  unreadsPage(wid: string, p: { limit?: number; cursor?: string | null } = {}) {
    return this.request<{ groups: import('./chan').UnreadGroup[]; nextCursor: string | null }>('GET', `/w/${wid}/unreads${qs({ limit: p.limit ?? 20, cursor: p.cursor ?? undefined })}`);
  }

  // ---- polish
  /** Post (or re-post after a failure) a queued message; the client id makes retries idempotent. */
  sendOutgoing(wid: string, o: import('./polish').OutgoingMessage) {
    return this.request<{ message: Message }>('POST', `/w/${wid}/channels/${o.channelId}/messages`, {
      body: o.body,
      clientMsgId: o.clientMsgId,
      ...(o.parentId ? { parentId: o.parentId } : {}),
      ...(o.attachmentIds?.length ? { attachmentIds: o.attachmentIds } : {}),
      ...(o.alsoInChannel ? { alsoInChannel: true } : {}),
      ...(o.meta ?? {}),
    });
  }
  onboarding(wid: string) {
    return this.request<{ onboarding: import('./polish').OnboardingState }>('GET', `/w/${wid}/onboarding`);
  }
  updateOnboarding(wid: string, b: { step?: import('./polish').OnboardingStepId; done?: boolean; dismissed?: boolean }) {
    return this.request<{ onboarding: import('./polish').OnboardingState }>('POST', `/w/${wid}/onboarding`, b);
  }

  // ---- scale
  private fileKey: FileKey | null = null;
  private fileKeyAt = 0;
  private fileKeyTimer: ReturnType<typeof setTimeout> | null = null;
  private fileKeyLoading: Promise<FileKey | null> | null = null;
  private fileKeyListeners = new Set<() => void>();
  private fileKeyVersion = 0;
  /** The file key, if it's still valid (null → file URLs aren't signed yet). */
  currentFileKey(): FileKey | null {
    const k = this.fileKey;
    if (!k) return null;
    // Local clock: expire it ttl seconds after it was fetched (the server's clock may differ).
    if (Date.now() - this.fileKeyAt > k.ttl * 1000 - 5000) {
      void this.refreshFileKey();
      return k;
    }
    return k;
  }
  /** Fetch a fresh file key (GET /files/key); listeners re-render images with new URLs. */
  refreshFileKey(): Promise<FileKey | null> {
    if (this.fileKeyLoading) return this.fileKeyLoading;
    this.fileKeyLoading = this.request<{ fileKey: FileKey }>('GET', '/files/key')
      .then(({ fileKey }) => {
        this.fileKey = fileKey;
        this.fileKeyAt = Date.now();
        this.fileKeyVersion++;
        this.fileKeyListeners.forEach((fn) => fn());
        this.scheduleFileKey(fileKey.ttl);
        return fileKey;
      })
      .catch(() => {
        this.scheduleFileKey(60); // offline / signed out: try again in a minute
        return null;
      })
      .finally(() => {
        this.fileKeyLoading = null;
      });
    return this.fileKeyLoading;
  }
  private scheduleFileKey(ttl: number) {
    if (this.fileKeyTimer) clearTimeout(this.fileKeyTimer);
    // Renew at ~70% of the lifetime, so every URL on screen is still valid for a few minutes.
    this.fileKeyTimer = setTimeout(() => void this.refreshFileKey(), Math.max(15, ttl * 0.7) * 1000);
  }
  /** Start signing file URLs (after sign-in). Resolves once the first key is in. */
  startFileKeys(): Promise<FileKey | null> {
    return this.refreshFileKey();
  }
  /** Forget the key (sign-out). */
  stopFileKeys() {
    if (this.fileKeyTimer) clearTimeout(this.fileKeyTimer);
    this.fileKeyTimer = null;
    this.fileKey = null;
    this.fileKeyVersion++;
    this.fileKeyListeners.forEach((fn) => fn());
  }
  /** Subscribe to key changes (for useSyncExternalStore); returns an unsubscribe function. */
  onFileKeyChange(fn: () => void): () => void {
    this.fileKeyListeners.add(fn);
    return () => {
      this.fileKeyListeners.delete(fn);
    };
  }
  fileKeySnapshot = () => this.fileKeyVersion;

  /** Upload with progress (XMLHttpRequest: browsers and React Native). Falls back to uploadFile without XHR. */
  async uploadFileProgress(wid: string, form: FormData, onProgress?: (sent: number, total: number) => void, signal?: AbortSignal): Promise<{ attachment: Attachment }> {
    if (typeof XMLHttpRequest === 'undefined') return this.uploadFile(wid, form);
    const token = await this.opts.getToken();
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${this.opts.baseUrl}/api/w/${wid}/files`);
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.upload.onprogress = (e) => onProgress?.(e.loaded, e.lengthComputable ? e.total : 0);
      xhr.onload = () => {
        let data: any = {};
        try {
          data = JSON.parse(xhr.responseText || '{}');
        } catch {
          /* not JSON */
        }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(new ApiError(xhr.status, data.code ?? 'error', data.message ?? (xhr.status === 413 ? 'The file is too large' : 'Upload failed')));
      };
      xhr.onerror = () => reject(new ApiError(0, 'network', 'The upload failed. Check your connection and try again.'));
      xhr.onabort = () => reject(new ApiError(0, 'aborted', 'Upload canceled'));
      signal?.addEventListener('abort', () => xhr.abort());
      xhr.send(form);
    });
  }
  storageUsage(wid: string) {
    return this.request<{ usage: Scale.StorageUsage }>('GET', `/w/${wid}/storage`);
  }
  platformStorage() {
    return this.request<Scale.StorageIntegration>('GET', '/platform/storage');
  }
  platformUpdateStorage(b: Scale.StorageIntegrationPatch) {
    return this.request<Scale.StorageIntegration>('PATCH', '/platform/storage', b as Json);
  }
  platformTestStorage() {
    return this.request<Scale.StorageTestResult>('POST', '/platform/storage/test');
  }
  platformSetWorkspaceQuota(workspaceId: string, quotaMb: number | null) {
    return this.request<{ usage: Scale.StorageUsage; quotaMb: number | null }>('PUT', `/platform/workspaces/${workspaceId}/storage-quota`, { quotaMb });
  }
  platformWorkspaceStorage(workspaceId: string) {
    return this.request<{ usage: Scale.StorageUsage; quotaMb: number | null }>('GET', `/platform/workspaces/${workspaceId}/storage-quota`);
  }
  // pagination: pages of lists that used to come back whole
  membersPage(wid: string, p: Scale.PageParams & { q?: string; bots?: boolean } = {}) {
    return this.request<{ members: Member[] } & Scale.Paged>('GET', `/w/${wid}/members${qs({ limit: p.limit ?? 50, cursor: p.cursor, q: p.q, bots: p.bots === false ? 0 : undefined })}`);
  }
  profilesPage(wid: string, p: Scale.PageParams = {}) {
    return this.request<{ profiles: import('./giphy').MemberProfile[] } & Scale.Paged>('GET', `/w/${wid}/profiles${qs({ limit: p.limit ?? 50, cursor: p.cursor })}`);
  }
  browseChannelsPage(wid: string, p: Scale.PageParams & { q?: string } = {}) {
    return this.request<{ channels: Channel[] } & Scale.Paged>('GET', `/w/${wid}/channels/browse${qs({ limit: p.limit ?? 50, cursor: p.cursor, q: p.q })}`);
  }
  channelMembersPage(wid: string, cid: string, p: Scale.PageParams = {}) {
    return this.request<{ userIds: string[] } & Scale.Paged>('GET', `/w/${wid}/channels/${cid}/members${qs({ limit: p.limit ?? 100, cursor: p.cursor })}`);
  }
  savedPage(wid: string, p: Scale.PageParams = {}) {
    return this.request<{ items: SearchResult[] } & Scale.Paged>('GET', `/w/${wid}/saved${qs({ limit: p.limit ?? 30, cursor: p.cursor })}`);
  }
  activityPage(wid: string, p: Scale.PageParams = {}) {
    return this.request<{ items: ActivityItem[] } & Scale.Paged>('GET', `/w/${wid}/activity${qs({ limit: p.limit ?? 30, cursor: p.cursor })}`);
  }
  searchPage<T extends SearchTab>(wid: string, tab: T, q: string, p: Scale.PageParams & { tz?: string; sort?: Scale.SearchSort } = {}) {
    return this.request<
      (T extends 'messages'
        ? { results: SearchResult[]; terms: string[]; invalid: string[] }
        : T extends 'files'
          ? { files: (FileItem & { textMatch?: Scale.FileTextMatch | null })[]; terms: string[]; invalid: string[] }
          : T extends 'channels'
            ? { channels: Channel[] }
            : { members: Member[] }) &
        Scale.Paged
    >('GET', `/w/${wid}/search/${tab}${qs({ q, tz: p.tz, sort: p.sort, limit: p.limit ?? 30, cursor: p.cursor })}`);
  }
  filesPage(wid: string, f: { scope?: 'all' | 'mine'; channelId?: string; type?: FileTypeFilter; q?: string } & Scale.PageParams = {}) {
    return this.request<{ files: FileItem[]; hasMore: boolean } & Scale.Paged>(
      'GET',
      `/w/${wid}/files${qs({ scope: f.scope, channelId: f.channelId, type: f.type, q: f.q, limit: f.limit ?? 50, cursor: f.cursor })}`,
    );
  }
  auditLogPage(wid: string, p: Scale.PageParams & { action?: string; from?: string; to?: string } = {}) {
    return this.request<{ entries: AuditEntry[] } & Scale.Paged>('GET', `/w/${wid}/audit-log${qs({ limit: p.limit ?? 50, cursor: p.cursor, action: p.action, from: p.from, to: p.to })}`);
  }
  /** Audit log export (owners): fetch with the bearer token, then save the blob. */
  async auditLogExport(wid: string, o: { format: Scale.AuditExportFormat; from?: string; to?: string }): Promise<Blob> {
    const token = await this.opts.getToken();
    const res = await this.f(`${this.opts.baseUrl}/api/w/${wid}/audit-log/export${qs(o)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) {
      const data: any = await res.json().catch(() => ({}));
      throw new ApiError(res.status, data.code ?? 'error', data.message ?? res.statusText);
    }
    return res.blob();
  }
  legalHolds(wid: string) {
    return this.request<{ holds: Scale.LegalHold[] }>('GET', `/w/${wid}/legal-holds`);
  }
  createLegalHold(wid: string, b: Scale.LegalHoldInput) {
    return this.request<{ hold: Scale.LegalHold }>('POST', `/w/${wid}/legal-holds`, b as unknown as Json);
  }
  updateLegalHold(wid: string, id: string, b: Partial<Scale.LegalHoldInput>) {
    return this.request<{ hold: Scale.LegalHold }>('PATCH', `/w/${wid}/legal-holds/${id}`, b as unknown as Json);
  }
  releaseLegalHold(wid: string, id: string) {
    return this.request<{ hold: Scale.LegalHold; removedCopies: number }>('POST', `/w/${wid}/legal-holds/${id}/release`);
  }
  legalHoldItems(wid: string, id: string, p: Scale.PageParams = {}) {
    return this.request<{ items: Scale.LegalHoldItem[] } & Scale.Paged>('GET', `/w/${wid}/legal-holds/${id}/items${qs({ limit: p.limit ?? 50, cursor: p.cursor })}`);
  }
  /** Everything a hold covers, as JSON (owners). */
  async legalHoldExport(wid: string, id: string): Promise<Blob> {
    const token = await this.opts.getToken();
    const res = await this.f(`${this.opts.baseUrl}/api/w/${wid}/legal-holds/${id}/export`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) throw new ApiError(res.status, 'error', res.statusText);
    return res.blob();
  }

  // ---- clients
  setClientChannel(wid: string, cid: string, clientChannel: boolean) {
    return this.request<{ channel: Channel }>('PUT', `/w/${wid}/channels/${cid}/client-channel`, { clientChannel });
  }
  createClientChannel(wid: string, b: import('./clients').ClientChannelInput) {
    return this.request<{ channel: Channel; invited: import('./clients').ClientInviteResult | null }>('POST', `/w/${wid}/client-channels`, b as unknown as Json);
  }
  inviteClients(wid: string, b: import('./clients').ClientInviteInput) {
    return this.request<import('./clients').ClientInviteResult>('POST', `/w/${wid}/clients/invites`, b as unknown as Json);
  }
  listClients(wid: string) {
    return this.request<{ companies: { company: string; members: (Member & { channelIds: string[] })[] }[] }>('GET', `/w/${wid}/clients`);
  }
  updateClient(wid: string, uid: string, b: { isClient?: boolean; company?: string }) {
    return this.request<{ member: Member }>('PATCH', `/w/${wid}/clients/${uid}`, b);
  }
  clientView(wid: string, cid: string, uid: string, p: { before?: string; limit?: number } = {}) {
    return this.request<import('./clients').ClientViewPreview>('GET', `/w/${wid}/channels/${cid}/client-view/${uid}${qs({ before: p.before, limit: p.limit })}`);
  }
}

/** ?a=1&b=x for the defined, non-empty values. */
function qs(params: Record<string, string | number | undefined | null>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}
