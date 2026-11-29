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
import type { CustomEmoji } from './composer';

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
  register(b: { email: string; password: string; displayName: string }) {
    return this.request<{ token: string; user: User }>('POST', '/auth/register', b);
  }
  login(b: { email: string; password: string }) {
    return this.request<{ token: string; user: User }>('POST', '/auth/login', b);
  }
  me() {
    return this.request<{ user: User }>('GET', '/me');
  }
  updateMe(b: Partial<Pick<User, 'displayName' | 'avatarUrl'>>) {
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
  createInvite(wid: string, b: { email?: string; role?: Role; channelIds?: string[] }) {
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
    b: { name: string; kind: 'public' | 'private'; topic?: string; description?: string; memberIds?: string[] },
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
    b: { name?: string; topic?: string; description?: string; postingPolicy?: Audience; isDefault?: boolean },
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
  setChannelPrefs(wid: string, cid: string, b: { notify?: NotifyLevel; muted?: boolean }) {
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
  postMessage(wid: string, cid: string, b: { body: string; parentId?: string; attachmentIds?: string[] }) {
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
  /** Absolute URL for an attachment (append token for <img> tags that can't send headers). */
  fileUrl(a: Pick<Attachment, 'url'>, token?: string | null) {
    return `${this.opts.baseUrl}${a.url}${token ? `?token=${encodeURIComponent(token)}` : ''}`;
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
  /** Absolute image URL for a custom emoji (token in the query for <img> tags). */
  customEmojiUrl(e: Pick<CustomEmoji, 'url'>, token?: string | null) {
    return this.fileUrl(e, token);
  }
  /** Remove one link preview from your own message. */
  removeLinkPreview(wid: string, mid: string, url: string) {
    return this.request<{ message: Message }>('POST', `/w/${wid}/messages/${mid}/previews/remove`, { url });
  }
}
