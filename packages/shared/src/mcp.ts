/**
 * MCP (Model Context Protocol), both directions:
 *   A. Broken as an MCP server at `/mcp` — MCP clients (Claude Desktop, Claude Code, …) connect with
 *      OAuth 2.1 + PKCE (or a personal access token) and use Broken through tools that map onto the
 *      /api/v1 methods, with the token's scopes.
 *   B. MCP inside Broken — "Ask Broken AI" answers questions with Claude, using Broken's own data
 *      the asker can see plus remote MCP servers an admin connected (Admin → AI → Connected tools).
 *
 * Only type imports from ./types (types.ts doesn't import this file).
 */
import type { Role, WorkspaceSettings } from './types';
import type { Scope } from './apps';
import type { SecretStatus } from './platform';

// ---------------------------------------------------------------- settings

/** Who may connect MCP clients to this workspace. Guests only with 'everyone'. */
export type McpAccess = 'off' | 'members' | 'everyone';

export interface McpSettings {
  /** Broken's MCP server for this workspace. Default 'members' (guests can't). */
  mcpAccess?: McpAccess;
  /** "Ask Broken AI" (/ask and the Ask AI panel). Default on (needs an Anthropic key). */
  aiAssistant?: boolean;
  /** Questions per person per hour. Default ASSISTANT_PER_HOUR. */
  aiAssistantPerHour?: number;
}

declare module './types' {
  interface WorkspaceSettings extends McpSettings {}
}

export const MCP_ACCESS_OPTIONS: { value: McpAccess; label: string }[] = [
  { value: 'members', label: 'Members (not guests)' },
  { value: 'everyone', label: 'Everyone, including guests' },
  { value: 'off', label: 'Off' },
];

export const ASSISTANT_PER_HOUR = 20;
export const MAX_ASSISTANT_PER_HOUR = 500;

export const mcpAccessOf = (s: Partial<Pick<WorkspaceSettings, 'mcpAccess'>> | null | undefined): McpAccess => s?.mcpAccess ?? 'members';

export function canUseMcp(role: Role, s: Partial<Pick<WorkspaceSettings, 'mcpAccess'>> | null | undefined): boolean {
  const a = mcpAccessOf(s);
  if (a === 'off') return false;
  return role !== 'guest' || a === 'everyone';
}

export const assistantAllowed = (s: Partial<Pick<WorkspaceSettings, 'aiAssistant'>> | null | undefined) => s?.aiAssistant !== false;
export const assistantPerHour = (s: Partial<Pick<WorkspaceSettings, 'aiAssistantPerHour'>> | null | undefined) =>
  Math.min(MAX_ASSISTANT_PER_HOUR, Math.max(1, Math.round(s?.aiAssistantPerHour ?? ASSISTANT_PER_HOUR)));

// ---------------------------------------------------------------- Broken as an MCP server

/** Scopes MCP clients may ask for (and get by default when they don't say). */
export const MCP_SCOPES: Scope[] = [
  'channels:read',
  'channels:history',
  'groups:read',
  'groups:history',
  'im:read',
  'im:history',
  'search:read',
  'users:read',
  'chat:write',
  'reactions:read',
  'reactions:write',
  'today:read',
  'reminders:write',
  'users.profile:write',
  'canvases:read',
  'canvases:write',
  'lists:read',
  'lists:write',
];
/** Also grantable when a client asks for it explicitly (not by default). */
export const MCP_OPTIONAL_SCOPES: Scope[] = ['users:read.email', 'pins:read'];

export interface McpToolInfo {
  name: string;
  title: string;
  /** Any one of these lists is enough (conversation tools need the scope for the conversation's kind). */
  scopes: string[];
  readOnly: boolean;
}

/** The tools Broken's MCP server offers (descriptions and schemas live on the server). */
export const MCP_TOOLS: McpToolInfo[] = [
  { name: 'search_messages', title: 'Search messages', scopes: ['search:read'], readOnly: true },
  { name: 'list_channels', title: 'List conversations', scopes: ['channels:read | groups:read | im:read'], readOnly: true },
  { name: 'read_channel', title: 'Read a conversation', scopes: ['channels:history | groups:history | im:history'], readOnly: true },
  { name: 'read_thread', title: 'Read a thread', scopes: ['channels:history | groups:history | im:history'], readOnly: true },
  { name: 'post_message', title: 'Post a message', scopes: ['chat:write'], readOnly: false },
  { name: 'add_reaction', title: 'Add a reaction', scopes: ['reactions:write'], readOnly: false },
  { name: 'list_users', title: 'List people', scopes: ['users:read'], readOnly: true },
  { name: 'get_user', title: 'Get a person', scopes: ['users:read'], readOnly: true },
  { name: 'get_my_today', title: 'My Today inbox', scopes: ['today:read'], readOnly: true },
  { name: 'list_action_items', title: 'My action items', scopes: ['today:read'], readOnly: true },
  { name: 'set_status', title: 'Set my status', scopes: ['users.profile:write'], readOnly: false },
  { name: 'create_reminder', title: 'Create a reminder', scopes: ['reminders:write'], readOnly: false },
  { name: 'find_canvases_and_lists', title: 'Find canvases and lists', scopes: ['canvases:read | lists:read'], readOnly: true },
  { name: 'read_canvas', title: 'Read a canvas', scopes: ['canvases:read'], readOnly: true },
  { name: 'create_canvas', title: 'Create a canvas', scopes: ['canvases:write'], readOnly: false },
  { name: 'update_canvas', title: 'Edit a canvas', scopes: ['canvases:write'], readOnly: false },
  { name: 'read_list', title: 'Read a list', scopes: ['lists:read'], readOnly: true },
  { name: 'create_list', title: 'Create a list', scopes: ['lists:write'], readOnly: false },
  { name: 'update_list', title: 'Edit a list', scopes: ['lists:write'], readOnly: false },
];

/** The consent page ("<Client> wants to access <workspace> as you"). */
export interface McpAuthorizeInfo {
  client: { id: string; name: string; clientUri: string | null; redirectHost: string };
  scopes: { scope: Scope; description: string; write: boolean }[];
  workspaces: { id: string; name: string; allowed: boolean; reason?: string }[];
}

export interface McpAuthorizeRequest {
  clientId: string;
  redirectUri: string;
  responseType: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scope?: string;
  state?: string;
  resource?: string;
}

/** Account & security → Connected apps: one OAuth grant to an MCP client. */
export interface McpConnection {
  id: string;
  clientName: string;
  clientUri: string | null;
  scopes: Scope[];
  createdAt: string;
  lastUsedAt: string | null;
}

// ---------------------------------------------------------------- MCP inside Broken (Ask Broken AI)

/** Admin → AI → Connected tools. The bearer token is write-only (only its status comes back). */
export interface RemoteMcpServer {
  id: string;
  /** Identifier Claude sees (letters, numbers, - and _). */
  name: string;
  url: string;
  description: string;
  /** null = every tool the server offers. */
  allowedTools: string[] | null;
  enabled: boolean;
  token: SecretStatus;
  createdAt: string;
  updatedAt: string;
}

export const REMOTE_MCP_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const MAX_REMOTE_MCP_SERVERS = 10;

export type AskStatus = 'running' | 'done' | 'error' | 'refused';

export interface AskRun {
  id: string;
  question: string;
  /** Markdown-ish text (render with the normal message formatter). Grows while running. */
  answer: string;
  status: AskStatus;
  error: string | null;
  /** Tools the assistant used, e.g. "search_messages", "linear: list_issues". */
  toolsUsed: string[];
  /** Hit the output limit: the answer may be cut short. */
  incomplete: boolean;
  channelId: string | null;
  parentId: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface AssistantInfo {
  /** /ask and the Ask AI panel are available to this person. */
  available: boolean;
  /** Why not, when it isn't (for admins). */
  reason?: 'no_key' | 'disabled';
  perHour: number;
  /** Remote tool servers this person's questions can use. */
  remote: { name: string; description: string }[];
}

export const ASK_MAX_QUESTION = 2000;

/** Plain text for "Share to channel". */
export function askShareText(run: Pick<AskRun, 'question' | 'answer'>): string {
  const q = run.question.replace(/\s+/g, ' ').trim();
  return `**Broken AI** — answer to “${q.length > 200 ? q.slice(0, 200) + '…' : q}”\n\n${run.answer.trim()}`;
}

declare module './commands' {
  interface Ephemeral {
    /** mcp: an /ask answer (only the asker sees it); `text` is the answer so far. */
    ask?: { runId: string; question: string; status: AskStatus };
  }
}
