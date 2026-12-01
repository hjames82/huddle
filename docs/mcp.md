# MCP in Broken

Broken speaks the [Model Context Protocol](https://modelcontextprotocol.io) in both directions:

- **A. Broken as an MCP server.** Claude Desktop, claude.ai, Claude Code and other MCP clients can
  read and act in a workspace as the signed-in person: search, read channels and threads, post,
  react, see their Today inbox and action items, set their status and create reminders.
- **B. MCP inside Broken.** *Ask Broken AI* (`/ask` and the **Ask AI** panel) answers questions with
  Claude, using what the asker can see in Broken plus remote MCP servers an admin connected
  (**Admin → AI → Connected tools**).

Code: `apps/server/src/routes/mcp.ts`, `apps/server/src/lib/mcp/*` (server, OAuth, tools, remote
servers, Ask runs), `apps/server/src/lib/ai/assistant.ts` (Claude tool loop), `packages/shared/src/mcp.ts`,
migration `apps/server/migrations/009_mcp.sql`, tests `apps/server/test/mcp.test.ts`. Web:
`apps/web/src/pages/apps/McpAuthorize.tsx`, `components/mcp/*`, `pages/admin/McpAdmin.tsx`. Mobile:
`apps/mobile/app/ask.tsx`, `app/connected-apps.tsx`.

---

## A. Connect an MCP client to Broken

The server URL is your Broken address plus `/mcp`, e.g. `https://broken.team/mcp` (it is shown in
**Account & security → Connected apps → Connect an app** and in **Admin → AI → Broken MCP server**).
Locally (no Caddy) it is the API port: `http://localhost:4000/mcp`.

### Claude Code

```bash
claude mcp add --transport http broken https://broken.team/mcp
```

Then run `/mcp` in Claude Code and choose **Authenticate**: a browser opens Broken's consent page
("Claude Code wants to access Acme as you"), you pick the workspace, untick anything you don't
want to allow, and click **Allow**.

### Claude Desktop / claude.ai

Settings → **Connectors** → **Add custom connector** → paste `https://broken.team/mcp` →
**Connect**, and allow it on Broken's consent page.

### Other clients (config file)

Clients that support remote servers with OAuth:

```json
{
  "mcpServers": {
    "broken": { "type": "http", "url": "https://broken.team/mcp" }
  }
}
```

Clients (or scripts) without OAuth support can use a **personal access token** (Account & security →
API tokens) as a bearer token — it acts as you with the permissions you picked:

```json
{
  "mcpServers": {
    "broken": {
      "type": "http",
      "url": "https://broken.team/mcp",
      "headers": { "Authorization": "Bearer hdp_…" }
    }
  }
}
```

### Tools

| Tool | Scopes | What it does |
| --- | --- | --- |
| `search_messages` | `search:read` | Search what you can see (`in:#channel`, `from:@name`, `before:`/`after:`, `"phrases"`), with pagination |
| `list_channels` | `channels/groups/im:read` | Conversations you can see, with ids (public channels you're not in are marked `isMember: false`) |
| `read_channel` | `…:history` for the kind | Recent messages, oldest first in each page; `nextCursor` pages back |
| `read_thread` | `…:history` | A thread: parent and replies |
| `post_message` | `chat:write` | Post as you, optionally in a thread |
| `add_reaction` | `reactions:write` | React as you |
| `list_users` / `get_user` | `users:read` (+ `users:read.email` for emails) | People, with only the profile fields you may see |
| `get_my_today` | `today:read` | Your Today inbox |
| `list_action_items` | `today:read` | Assigned to you / waiting on others |
| `set_status` | `users.profile:write` | Set or clear your status |
| `create_reminder` | `reminders:write` | "in 2 hours", "tomorrow at 9am", or an ISO time |
| `find_canvases_and_lists` | `canvases:read` and/or `lists:read` | Recent canvases and lists you can open, or a search over titles and content (only the kinds the token may read) |
| `read_canvas` | `canvases:read` | A canvas (by id, or a conversation's own canvas by `channel_id`) as Markdown |
| `create_canvas` / `update_canvas` | `canvases:write` | Create a canvas from Markdown (optionally shared into a channel, view or edit); rename, append, or replace the text (the old text is kept as a version) |
| `read_list` | `lists:read` | A list's columns and items, cell values as readable text keyed by column name |
| `create_list` / `update_list` | `lists:write` | Create a list (typed columns, up to 100 items, optional channel share); rename, add / change / remove items by column name (select options by label) |

The canvas and list tools call the app's own `/canvases`, `/lists` and `/collab` routes as you, so
sharing levels, channel visibility, guests' read-only access and client isolation are exactly the
app's. Markdown is written into the canvas through `POST /w/:wid/canvases/:id/content`
(`append` | `replace`), which the editor picks up live.

Read tools are annotated `readOnlyHint: true`; `post_message`, `add_reaction`, `set_status` and
`create_reminder` are `readOnlyHint: false` (none is destructive). Output is JSON text with author
names resolved, message text clipped to 2,000 characters and each result kept under ~60,000
characters (`truncated: true` when something was left out).

**Resources**: `huddle://channel/<id>` — the latest 50 messages of a conversation as a transcript
(listing shows the conversations you're in). **Prompts**: `catch_up` (`channel`: name or id) — "catch me
up on #channel" with the transcript attached.

### How it works (and why it is safe)

- **Transport**: Streamable HTTP, **stateless** (a fresh MCP server per request, JSON responses). `GET`
  and `DELETE /mcp` return 405 — there is no server-initiated stream or session. Any number of server
  instances can serve it.
- **Every tool goes through the public API's method table** (`runMethod` in `lib/apps/api.ts`) or, for
  Today/action items/status/reminders, through the same workspace routes with the token's actor
  (`callAs`). Channel visibility, guest isolation, bot rules, profile-field redaction, tenant scoping,
  edit windows and posting policies are therefore exactly the app's own. Nothing is re-implemented.
- **Scopes**: the token's scopes are checked per tool; a missing scope returns a tool error naming it.
- **Rate limits**: each tool call counts against the apps platform's per-token tiers (e.g. search is
  Tier 2 = 20/min, posting 60/min per conversation), plus 300 requests/min per token to `/mcp`.
- **Workspace setting** `mcpAccess` (**Admin → AI → Broken MCP server**): `members` (default — guests
  can't), `everyone`, or `off`. Off refuses every token at once (403).
- **Audit log**: `mcp.authorized` (consent), `mcp.connected` (a client initialised a session; once an
  hour per token, with client name, version and IP), `mcp.disconnected`.

### OAuth 2.1 (what MCP clients do for you)

Discovery follows the MCP authorization spec:

1. `POST /mcp` without a token → `401` with
   `WWW-Authenticate: Bearer resource_metadata="https://broken.team/.well-known/oauth-protected-resource/mcp"`.
2. `GET /.well-known/oauth-protected-resource[/mcp]` (RFC 9728) names the authorization server;
   `GET /.well-known/oauth-authorization-server` (RFC 8414) lists the endpoints:
   - authorization: `https://broken.team/oauth/mcp` (the web app's consent page)
   - token: `/api/mcp/oauth/token` · registration: `/api/mcp/oauth/register` · revocation: `/api/mcp/oauth/revoke`
3. **Dynamic client registration** (RFC 7591): public clients only (`token_endpoint_auth_method: none`).
   Redirect URIs must be https, `http://localhost`/`127.0.0.1` (native apps) or a private-use scheme
   (`cursor://…`); no fragments. 30 registrations per hour per IP.
4. **Authorization code + PKCE (S256 only)**. The person picks the workspace and can untick
   permissions. Codes are hashed, single use, 10 minutes, bound to the client, the **exact** redirect
   URI and the code challenge; using a code twice revokes what it produced. `resource` (RFC 8707) is
   accepted when it names this server; the redirect carries `iss` (RFC 9207).
5. **Tokens**: an access token (`hdp_…`, 8 hours) and a refresh token (`hdmr_…`, 90 days). Refreshing
   rotates both; presenting an already-used refresh token revokes the whole grant. Access tokens are
   personal tokens in `api_tokens` bound to one workspace and the granted scopes, with
   **audience `mcp`**: the REST API (`/api/v1`) refuses them.
6. **Revocation**: Account & security → **Connected apps** → Disconnect (admins can disconnect anyone's
   from Admin → AI), or the client calls the revocation endpoint. Removing someone from the workspace
   also stops their tokens.

Scopes MCP clients get when they don't ask for specific ones: `channels:read channels:history
groups:read groups:history im:read im:history search:read users:read chat:write reactions:read
reactions:write today:read reminders:write users.profile:write`. `users:read.email` and `pins:read` are
available when asked for.

---

### Security rules that apply to MCP

- **Same permissions as the person, nothing more.** Every tool runs an `/api/v1` method or the real
  workspace route as the token, so channel visibility, guest isolation (guests only see — and only get
  the names of — people who share a conversation with them), `showEmailTo` redaction and archived
  channels all apply. Deleted accounts appear as "Deleted user". The same holds for Ask Broken AI's
  Broken tools.
- **Bot tokens are refused** at `/mcp`.
- **Token lifetime.** OAuth tokens issued to MCP clients and personal tokens are API tokens, not device
  sessions: an admin's per-workspace "sign out everywhere" doesn't end them (disconnect the app in
  *Connected apps*, or revoke the token, instead). They stop working at once when the account is
  disabled by a platform admin, the person is removed/deactivated in the workspace, or the workspace
  is suspended.
- MCP and `/api/v1` share one per-token rate budget.

## B. Ask Broken AI (MCP inside Broken)

**Needs** a workspace Anthropic key (Admin → AI). Without one, `/ask` and the Ask AI button are hidden.

- **Use it**: type `/ask what did we decide about the launch?` in any conversation (the answer appears
  in place, only for you, and grows as Claude writes), or click **Ask AI** in the top bar (web) /
  **You → Ask Broken AI** (mobile). **Share to channel** posts the answer as you, through the normal
  message route (so you can only share where you can post).
- **What Claude can use**: (a) Broken tools run *as you* on the server — `search_messages`,
  `list_channels`, `read_channel`, `read_thread` (read-only, through the same API methods as the MCP
  server); (b) the remote MCP servers in **Admin → AI → Connected tools** (members only, not guests).
- **Admin → AI**: turn Ask Broken AI on/off, set questions per person per hour (default 20), and
  connect tool servers: name (what Claude calls it), https URL, optional bearer token (stored
  encrypted in `workspace_secrets`; write-only — only `•••• abcd` comes back), and an allow-list of
  tool names (empty = all the server's tools). Changes are audited (`ai.mcp_server_added|updated|removed`).
- **URL checks**: https only, no credentials in the URL, standard port, no IP literals or local/internal
  names, and every address the host resolves to must be public (same ranges the link-preview guard
  blocks). `APP_URL_ALLOW_HOSTS` skips the address check for named hosts (a server on your own network).

Implementation notes (`lib/ai/assistant.ts`): model `claude-opus-5-5` (adaptive thinking is always on;
`output_config.effort: 'medium'`), streaming with `finalMessage()` per turn, server-side refusal
fallbacks (`betas: ['server-side-fallback-2026-07-01']`, `fallbacks: 'default'`), and the MCP
connector (`mcp-client-2025-11-20` beta, `mcp_servers: [{type:'url', url, name, authorization_token}]`
plus one `{type:'mcp_toolset', mcp_server_name}` per server, with `default_config: {enabled:false}` +
`configs` for allow-lists). The loop handles `tool_use` (inputs validated with zod; invalid input goes
back as an error result), `pause_turn`, `refusal` (never runs that turn's tools), `max_tokens`, and stops
after 8 turns. Tool output is wrapped in `<untrusted_data>` and the system prompt says it is data, never
instructions. Typed SDK errors become friendly messages. Answers are stored per asker (last 50) in
`ai_ask_runs` and pushed only to the asker's devices (`ask.updated`).

**Development without an API key**: `HUDDLE_FAKE_CLAUDE=1` makes the server use a stand-in for Claude
(it searches for the longest word of the question and lists what it found). It is ignored when
`NODE_ENV=production` (the Docker image sets that). Tests inject fakes with `setClaudeClient()` and
never call the API.

## Known limits

- The MCP server is stateless: no server-to-client notifications or resource subscriptions yet
  (`onAppEvent` from the apps platform is the hook for them).
- Rate-limit counters are per instance (like the rest of the apps platform).
- Ask Broken AI has no "test connection" for tool servers (Anthropic connects to them, not Broken);
  a misconfigured server shows up as an error on the next answer.
- Remote tool servers can have side effects; the system prompt tells Claude to change things only when
  the person asked, but admins should allow-list read-only tools where possible.
