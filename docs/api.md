# Huddle developer platform

Huddle's apps platform lets data flow in and out of a workspace: a public REST API, bot and personal
tokens with scopes, an OAuth 2.0 install flow, incoming webhooks, the Events API (signed outgoing
webhooks with retries), app slash commands and interactive messages (Block Kit-lite).

- In the product: **Apps** (More → Apps, `/w/:wid/apps`), **Admin → Apps**, **Account & security →
  API tokens**, channel details → **Apps**, and the docs page at **`/developers`**.
- Machine-readable: **`GET /api/v1/openapi.json`** (OpenAPI 3.1, generated from the method table).
- Code: `apps/server/src/lib/apps/*`, `apps/server/src/routes/apps.ts`, `packages/shared/src/apps.ts`,
  migration `apps/server/migrations/008_apps.sql`, tests `apps/server/test/apps.test.ts`.

---

## 1. Apps, bots and tokens

An **app** is built in one workspace (its *home* workspace). Creating one also creates its **bot user**
(`users.is_bot = true`, like Huddlebot; it can't sign in). Installing the app in a workspace makes the
bot a member of that workspace — *not* of any channel. People add the bot to conversations
(channel details → Apps → Add an app, `/invite @Deploybot`, or `conversations.invite`).

Credentials (all shown **once**; only hashes or sealed values are stored):

| Credential | Format | Stored as | Used for |
| --- | --- | --- | --- |
| Client ID | `<base36>.<hex>` | plain | OAuth |
| Client secret | `hdcs_…` | SHA-256 | `/api/oauth/token` |
| Signing secret | `hdss_…` | AES-256-GCM (`lib/secrets.ts`, bound to the app id) | signing requests to the app |
| Bot token | `hdb_…` | SHA-256 (+ hint `hdb_…abcd`) | API calls as the bot, one per installation |
| Personal token | `hdp_…` | SHA-256 | API calls as a person, scoped, expiring (7/30/90/365 days) |
| Webhook URL | `…/api/v1/webhooks/hdw_…` | SHA-256 | posting into one channel |
| Response URL | `…/api/v1/respond/hdr_…` | SHA-256 | answering a command/click (30 min, 5 uses) |

All secrets are 256-bit random values with a recognisable prefix (secret scanners, logs). Tokens
record `last_used_at` / IP (at most once a minute) and the installation's `last_activity_at`.
Regenerating a bot token, re-installing, revoking, disabling or uninstalling stops the old token at once.

**Who may do what** (workspace settings, Admin → Apps → Policies):

| Setting | Default | Meaning |
| --- | --- | --- |
| `whoCanCreateApps` | `everyone` | "Build an app". Guests never can. |
| `whoCanInstallApps` | `everyone` | Install from the app's settings or the OAuth consent page. |
| `appInstallsRequireApproval` | `false` | Members' installs become requests that an admin approves (admins get a Huddlebot DM). After approval the member installs again to get a token. |

App settings can be changed by the app's creator and the admins of its home workspace. Platform
admins can switch off **third-party apps** (apps installed outside their home workspace) for the
whole server: `PATCH /api/platform/apps {allowThirdPartyApps}` (console → Policies → Apps). When off,
those installs are refused, their tokens return `invalid_auth`, and their events/commands stop.

### Scopes

Modelled on Slack's: `channels:read|history|write`, `groups:read|history|write` (private channels),
`im:read|history|write` (DMs and group DMs), `chat:write`, `chat:write.customize`, `reactions:read|write`,
`pins:read|write`, `users:read`, `users:read.email`, `files:read|write`, `search:read`, `team:read`,
`commands`, `incoming-webhook`. Definitions, groups and helpers (`scopeAllows`, `conversationScope`)
live in `packages/shared/src/apps.ts`; `commands`, `incoming-webhook` and `chat:write.customize` are
bot-only.

### What a token can see

A token can never do more than its user:

- **Personal tokens** act as the person (same role, same channels), intersected with their scopes.
- **Bot tokens** act as the bot, intersected with the installation's scopes, and **bots only see
  conversations they are members of** — public channels included. This is enforced once, in
  `loadChannel` (`lib/tenant.ts`: a non-member bot gets 404, like a guest), so every route inherits
  it; the few workspace-wide lists (`conversations.list`, `search.messages`, `files.list`) are
  filtered to the bot's channels as well.
- Every call re-checks that the token's user is still an active member and the workspace isn't
  suspended. Everything stays tenant-scoped: a token belongs to exactly one workspace.
- **People and emails follow the workspace's rules for the token's user** (harden): `users.*` go
  through `/members` and `/profiles`, so a guest's token only sees people who share a conversation
  with them, and `users:read.email` only returns addresses the token's user may see under
  "Who can see email addresses" (`showEmailTo`; bots count as members, so with "Admins and owners
  only" bot tokens get empty `email` fields). Bot addresses (reserved `*.huddle.invalid`) are never
  returned. `user_change` events never carry email or phone.
- **Bot users can't sign in.** Each app's bot has an address on the reserved `bots.huddle.invalid`
  domain (nobody can register, switch to or sign in with one), no password, and never holds a
  session; bot and personal tokens are API tokens, checked by `/api/v1` on every call and then run
  through the normal routes as short-lived internal calls (so per-workspace "sign out everywhere"
  doesn't affect them; revoke the token or uninstall the app instead).
- **Deleted content:** messages whose author's account was deleted have `userId: null` and
  `authorDeleted: true`; a deleted thread root that still has replies is returned as a placeholder
  (`deleted: true`, empty `text`, no files/reactions/blocks). Events use `user: null` for deleted authors.
- **Files:** `files.upload` without `channel` leaves an unattached upload; like any upload it is
  deleted (bytes included) after 24 hours unless it's shared in a message. Deleting a message
  deletes its files' bytes (storage GC).
- **Rate limits** (section 2) are per token and kept apart from the sign-in lockouts (per account):
  hitting one never trips the other.

---

## 2. REST API v1

`POST /api/v1/<method>` with JSON or form-encoded arguments (`GET` with query parameters works for
read-only methods). `Authorization: Bearer <hdb_… | hdp_…>`.

```bash
curl -X POST http://localhost:4000/api/v1/chat.postMessage \
  -H "Authorization: Bearer $HUDDLE_TOKEN" -H "Content-Type: application/json" \
  -H "Idempotency-Key: deploy-412" \
  -d '{"channel":"<channel id>","text":"Deploy finished :rocket:"}'
```

```json
{ "ok": true, "channel": "…", "message": { "id": "…", "text": "Deploy finished :rocket:", "userId": "…", "blocks": null, "app": { "id": "…", "name": "Deploybot" } } }
```

**Errors** use real HTTP statuses and one shape: `{ "ok": false, "error": "<stable code>", "message": "…" }`
(`missing_scope` adds `needed` and `provided`). Common codes: `not_authed`, `invalid_auth`,
`account_inactive`, `missing_scope`, `invalid_arguments`, `channel_not_found`, `message_not_found`,
`user_not_found`, `not_allowed_token_type`, `ratelimited`, `unknown_method`.

**Pagination**: list methods take `cursor` and `limit`, and return `responseMetadata.nextCursor`
(empty string at the end). Cursors are opaque.

**Idempotency**: send `Idempotency-Key` on any write; the first successful answer is replayed (with
`Idempotent-Replayed: true`) for 24 hours per token. A concurrent duplicate gets
`409 request_in_progress`; failures are not stored, so they can be retried with the same key.

**Rate limits** (per token, per method, per minute; in memory per instance): Tier 1 = 5, Tier 2 = 20,
Tier 3 = 50, Tier 4 = 100; `chat.postMessage` 60 per conversation; incoming webhooks 60 per webhook.
Over the limit: `429` + `Retry-After` (seconds).

### Methods

| Method | Scopes | Tier |
| --- | --- | --- |
| `auth.test` | — | 4 |
| `team.info` | team:read | 3 |
| `conversations.list` (`types`=public,private,dm,group_dm) | channels/groups/im:read | 2 |
| `conversations.info` · `members` | …:read by kind | 3 · 4 |
| `conversations.history` (newest first) · `replies` | …:history by kind | 3 |
| `conversations.create` · `invite` · `archive` | channels/groups:write | 2 · 3 · 2 |
| `conversations.join` (personal tokens) | channels:write | 3 |
| `conversations.open` (DM with up to 8 people) | im:write | 3 |
| `chat.postMessage` (`text` required; `blocks`, `threadId`, `replyBroadcast`, `username`/`iconEmoji` with chat:write.customize) | chat:write | 60/conv |
| `chat.update` · `chat.delete` | chat:write | 3 |
| `chat.postEphemeral` (`user` must be in the conversation) | chat:write | 4 |
| `chat.getPermalink` | — | 4 |
| `reactions.add` · `remove` · `get` | reactions:write / read | 3 · 2 · 3 |
| `users.list` · `info` · `profile.get` (emails only with users:read.email) | users:read | 2 · 4 · 4 |
| `users.lookupByEmail` | users:read.email | 3 |
| `files.upload` (multipart `file`, or JSON `filename` + `content`/`contentBase64`; optional `channel`) | files:write | 2 |
| `files.list` · `files.info` · `GET files.download?file=` | files:read | 3 · 4 · 3 |
| `search.messages` | search:read | 2 |
| `pins.add` · `remove` · `list` | pins:write / read | 2 |

Each method runs **through the real workspace routes** as the token's user (`callAs` with the
token's actor, see §8), so permission checks, edit windows, posting policies, archived channels,
notifications, realtime events and link previews are exactly what a person would get.

---

## 3. Incoming webhooks

With the `incoming-webhook` scope, anyone in a channel (not guests) can create a URL for an installed
app (channel details → Apps, or the app's settings → Incoming webhooks). The bot joins the
channel. The URL is shown once.

```bash
curl -X POST -H 'Content-Type: application/json' \
  -d '{"text":"Build #412 passed","username":"CI","iconEmoji":"✅","blocks":[…]}' \
  https://chat.example.com/api/v1/webhooks/hdw_…
```

`icon_emoji` (Slack spelling) works too; `threadId` posts in a thread. Revoke from the same places
(creator, the app's developers or an admin). Revoked, disabled or uninstalled → `404 no_service`.

---

## 4. Events API

1. Save a **Request URL** (app settings → Events). Huddle POSTs
   `{"type":"url_verification","challenge":"…"}`; answer with the challenge (JSON `{"challenge":…}` or
   plain text). Only verified URLs are saved.
2. Subscribe to events. Each needs a scope on the installation:

| Event | Scope | Visibility |
| --- | --- | --- |
| `message.channels` / `message.groups` / `message.im` | channels/groups/im:history | bot is a member (includes `subtype: message_changed / message_deleted`) |
| `app_mention` | — | bot is mentioned in a conversation it's in |
| `reaction_added` / `reaction_removed` | reactions:read | bot is a member |
| `channel_created` | channels:read | public channels only |
| `channel_archive` / `channel_unarchive` / `channel_rename` | channels:read | bot is a member |
| `member_joined_channel` / `member_left_channel` | channels:read | bot is a member |
| `user_change` | users:read | workspace |
| `file_shared` | files:read | bot is a member |
| `pin_added` / `pin_removed` | pins:read | bot is a member |

Envelope:

```json
{ "type": "event_callback", "appId": "…", "workspaceId": "…", "eventId": "Ev…", "eventTime": 1767225600,
  "event": { "type": "message", "channel": "…", "channelType": "public", "user": "…", "text": "…", "messageId": "…", "threadId": null, "files": [] } }
```

An app never receives events caused by its own bot.

**Delivery**: queued in `app_deliveries`, sent right away, 3 s timeout. Non-2xx or timeout → retried
after 1 min, then 4 min (3 attempts; `X-Huddle-Retry-Num`, `X-Huddle-Retry-Reason`). After
`DELIVERY.disableAfter` (10) deliveries in a row fail every attempt, the app's events are switched
off, an `app.events_disabled` audit entry is written and the developers get a Huddlebot DM. Saving
the Request URL again re-verifies it and switches events back on. The **delivery log** (app settings)
shows the last 100 requests — events, URL checks, commands, interactions — with status, HTTP code,
response time, attempts, payload, and **Redeliver** for events. The queue is processed by the 15 s
background job (`runAppDeliveries` in `jobs.ts`) and kicked immediately when an event is queued;
rows are claimed with `FOR UPDATE SKIP LOCKED`, so several instances can run it.

### Signing (every request to your app)

```
X-Huddle-Request-Timestamp: 1767225600
X-Huddle-Signature: v0=<hex HMAC-SHA256(signing secret, "v0:" + timestamp + ":" + raw body)>
```

Reject requests older than **5 minutes** (replay window) and compare in constant time:

```js
import crypto from 'node:crypto';
function verify(rawBody, ts, sig, secret) {
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const mine = 'v0=' + crypto.createHmac('sha256', secret).update(`v0:${ts}:${rawBody}`).digest('hex');
  return mine.length === sig.length && crypto.timingSafeEqual(Buffer.from(mine), Buffer.from(sig));
}
```

(`signRequest` / `verifyRequest` in `apps/server/src/lib/apps/crypto.ts` are the reference.)

### SSRF protection

Request URLs, command URLs and Interactivity URLs go through the link-preview guard
(`lib/unfurl.ts`): http(s) only, standard ports (80/443/8080/8443), no credentials in the URL, our own
DNS resolution with every address checked against private, loopback, link-local, CGNAT, metadata
and other non-public ranges, then a connection to exactly the vetted address (no DNS rebinding); no
redirects; 64 KB response cap. `APP_URL_ALLOW_HOSTS=host1,host2` lifts the check for named hosts
(an integration on the same private network as a self-hosted server, or a local test app).

---

## 5. Slash commands

Register commands in the app's settings (installation needs `commands`). They appear in the `/` menu
with the app's icon (`CommandInfo.app`) through the command registry's provider hook
(`registerCommandProvider`); built-ins win on name clashes, and the first installed app wins between
apps. Running `/deploy api` POSTs (signed, 3 s timeout):

```json
{ "type": "slash_command", "appId": "…", "workspaceId": "…", "channelId": "…", "channelName": "general",
  "userId": "…", "userName": "Ada Lovelace", "command": "/deploy", "text": "api",
  "responseUrl": "https://…/api/v1/respond/hdr_…", "triggerId": "…", "threadId": null }
```

Answer in the response or later at `responseUrl` (30 min, up to 5 times) with:

```json
{ "text": "Deploying api…", "blocks": [], "responseType": "ephemeral" | "in_channel", "replaceOriginal": false, "deleteOriginal": false }
```

`ephemeral` (default) is shown only to the person; `in_channel` is posted by the bot (it joins a
public channel if needed; in a private conversation it must have been added). If the app doesn't
answer, the person sees a short explanation. Every invocation is in the delivery log.

## 6. Interactive messages (Block Kit-lite)

`blocks` on `chat.postMessage`, `chat.update`, `chat.postEphemeral`, webhooks and responses. Only bot
tokens may send blocks; `text` is always required (notifications, search, email digests, older
clients). Validated server-side by `validateBlocks` (shared), which also accepts Slack snake_case:

- `header` (≤150) · `divider` · `image` (`imageUrl` https only, `altText`, `title`)
- `section`: `text` (`mrkdwn` | `plain_text`, ≤3000), `fields` (≤10), `accessory` (button or image)
- `context`: ≤10 text/image elements · `actions`: ≤10 `button`s (`actionId`, `text` ≤75, `value`, `url` https, `style` primary|danger) and `static_select`s (≤100 options)
- ≤50 blocks, ≤32 KB, unique `actionId`s

Web and mobile render blocks without HTML (markdown goes through the normal message renderer). A
click calls `POST /api/w/:wid/apps/actions` (the person must be able to see the message); the server
checks the action exists in the stored blocks and POSTs a signed payload to the Interactivity URL:

```json
{ "type": "block_actions", "appId": "…", "workspaceId": "…", "user": { "id": "…", "name": "Ada" },
  "channel": { "id": "…", "name": "general" }, "container": { "type": "message", "messageId": "…", "channelId": "…" },
  "message": { "id": "…", "text": "…", "blocks": [] },
  "actions": [{ "actionId": "approve", "blockId": "decide", "type": "button", "value": "412", "selectedOption": null, "actionTs": "…" }],
  "responseUrl": "…", "triggerId": "…" }
```

Answer synchronously or via `responseUrl` with `{"replaceOriginal": true, "text", "blocks"}` to
update the message, `{"deleteOriginal": true}` to remove it, or any ephemeral/in_channel answer.
Ephemeral app messages keep working buttons for 30 minutes (`app_ephemerals`).

## 7. OAuth 2.0 install

1. Add redirect URLs (https, or http://localhost) and turn on distribution (app settings →
   Permissions & install).
2. Send the person to `<APP_URL>/oauth/authorize?clientId=…&scope=chat:write%20channels:read&redirectUri=…&state=…`
   (`client_id`/`redirect_uri` spellings work). The redirect URI must **exactly** match a registered
   one; unknown scopes are refused. The consent page lists the scopes and the workspaces the person
   can install into (with the approval rule).
3. Allow → the browser is sent to `redirectUri?code=hdc_…&state=…` (or `?error=access_denied&state=…`). Check `state`.
4. Exchange the code within 10 minutes, once:

```bash
curl -X POST https://chat.example.com/api/oauth/token \
  -d client_id=… -d client_secret=hdcs_… -d code=hdc_… -d redirect_uri=… -d grant_type=authorization_code
# client_secret_basic (Authorization: Basic) works too
```

```json
{ "ok": true, "accessToken": "hdb_…", "tokenType": "bot", "scope": "chat:write,channels:read", "appId": "…", "botUserId": "…", "workspace": { "id": "…", "name": "Acme" } }
```

Codes are stored hashed, single-use (the first exchange marks them used, even if it then fails the
redirect check), bound to the app and the redirect URI. Each exchange issues a new bot token and
revokes the previous one for that installation.

---

## 8. Extending the platform (MCP server, Workflow Builder)

Later features should reuse these pieces instead of adding parallel auth or event plumbing:

| Need | Use | Where |
| --- | --- | --- |
| Authenticate a token | `authenticateApiToken(raw, ip)` → `ApiCaller { tokenId, kind, userId, workspaceId, appId, installationId, scopes, actor }` | `lib/apps/tokens.ts` |
| Check scopes | `scopeAllows(granted, needed)`, `conversationScope(kind, 'read'|'history'|'write')`, `SCOPES` | `shared/src/apps.ts` |
| Run an operation as a token | `METHODS` / `METHOD_MAP` + `runMethod(app, caller, def, params)` — name, summary, zod params, scopes, tier; returns plain JSON or throws `ApiError(status, code)` | `lib/apps/api.ts` |
| Call any workspace route as a token | `callAs(app, userId, method, url, body, caller.actor)` — the actor flows into `req.auth.app` → `req.tenant.app` (bot visibility in `loadChannel`) | `lib/internal.ts` |
| Describe tools | `openApiDocument()` (OpenAPI 3.1 from `METHODS`, with `x-huddle-scopes`, `x-huddle-tier`, `x-huddle-events`) | `lib/apps/openapi.ts` |
| Subscribe to everything that happens | `onAppEvent(listener)` — every published event (`workspaceId`, `type`, `channelId`, `channelKind`, `actorId`, `event`) before per-app filtering; listeners must check visibility themselves | `lib/apps/events.ts` |
| Publish a new event type | add it to `APP_EVENT_TYPES` (shared) and a line to `TAPS` (`"<METHOD> <route>"` → publisher) | `shared/src/apps.ts`, `lib/apps/taps.ts` |
| Send a signed request to an app/endpoint | `sendOnce(app, wid, kind, type, url, payload)` (logged) or `enqueueDelivery(...)` (queued with retries) — both SSRF-guarded via `postJson` | `lib/apps/deliveries.ts`, `lib/apps/http.ts` |
| Post / answer as an app | `applyAppResponse(app, RespondContext, {text, blocks, responseType, replaceOriginal})`, `sendEphemeral(...)`, `createResponseUrl(...)` | `lib/apps/interact.ts`, `lib/apps/api.ts` |
| Messages with blocks | `validateBlocks`, `findAction` (shared); `appMessageShape`/`prepareAppMessage`/`saveAppMessage` | `shared/src/apps.ts`, `lib/apps/messages.ts` |
| Rate limits | `take(key, max)` → seconds to wait | `lib/apps/ratelimit.ts` |

Suggestions:

- **MCP server** (built — see [mcp.md](mcp.md): `lib/mcp/*`, `routes/mcp.ts`): accept `hdp_`/`hdb_` tokens via `authenticateApiToken`; expose each `METHODS`
  entry as a tool (`name`, `summary`, JSON schema from `openApiDocument().paths[...]`), execute with
  `runMethod`, and map `ApiError` to tool errors. Scopes, bot visibility, rate tiers and tenant
  scoping then come for free. Use `onAppEvent` for resource-change notifications (filter to what the
  token's user can see, e.g. with `loadChannel`).
- **Workflow Builder**: triggers = `onAppEvent` listeners (and slash commands via
  `registerCommandProvider`); steps = `runMethod` with a workflow-owned actor (create an app/bot per
  workflow, or a personal-token-like caller for the workflow's owner); buttons in workflow messages
  = blocks + `handleBlockAction`, or point `interactivity_url` at an internal endpoint.

## 9. Tables (migration 008_apps.sql)

`apps`, `app_commands`, `app_installations` (status active|pending|disabled, scopes, installer,
last activity), `api_tokens` (bot + personal, hashed), `app_oauth_codes`, `app_webhooks`,
`app_deliveries` (queue + log), `app_response_urls`, `app_ephemerals`, `api_idempotency`, and
`messages.blocks / app_id / app_profile`.

Audit log actions: `app.created|updated|deleted|installed|reinstalled|uninstalled|enabled|disabled`,
`app.install_requested|install_approved|install_denied`, `app.token_regenerated`,
`app.client_secret_regenerated`, `app.signing_secret_regenerated`, `app.events_url_changed`,
`app.events_disabled`, `app.webhook_created|webhook_revoked`, `api_token.created|revoked`; platform
audit: `apps.third_party_changed`.

## 10. Known limits

- Rate-limit counters and the "one run at a time" delivery kick are per instance (as with sign-in
  limits); the queue itself is safe across instances.
- No user-token OAuth scopes (OAuth issues bot tokens; people use personal tokens), no modals /
  `views.*`, no `chat.scheduleMessage`, no Socket Mode.
- Images in blocks load directly from the app's https host (no image proxy).
