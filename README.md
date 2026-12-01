# Broken

A multi-tenant team chat app — channels, DMs, threads, reactions, files, search — built to be
**simpler to use than Slack** and to give **workspace admins far more control**.

| App | Stack | Path |
| --- | --- | --- |
| API + realtime | Node 22, Fastify 5, Socket.IO, PostgreSQL (optional Redis) | `apps/server` |
| Web | React 18, Vite, TypeScript | `apps/web` |
| Website | Static site built as a second Vite entry (`home/index.html`), served by Caddy at `/`, `/pricing`, `/help`, `/checkout`, `/terms`, `/privacy`… (signed-in visitors at `/` go to their workspace). Prices and site settings: `apps/web/home/config.ts` + `packages/shared/src/billing.ts`. | `apps/web/home` |
| Mobile (iOS / Android) | React Native, Expo, expo-router | `apps/mobile` |
| Shared | Types, permission rules, message formatting, typed API client | `packages/shared` |

The web and mobile apps share one API client and one permissions module with the server, so a
button is only shown when the server will actually allow the action.

## Features

**Messaging**
- **Today:** the landing view — unread DMs, @mentions (people, groups, @here/@channel), new thread replies and due reminders in one prioritised list. Triage like email: Done, Snooze (in your time zone) and Undo, with `j`/`k`/`e`/`s`/`Enter` on the web and swipe actions on mobile, synced live across devices. Other features can add their own item kinds.
- **AI catch-up (optional):** "Summarize" a channel or thread and "Catch me up" on Today with Claude — only messages you can see, with an "Action items for you" section. Each workspace adds its own Anthropic API key in Admin → AI (stored encrypted, never shown again, checked with "Verify"); admins set an hourly limit per person or turn it off.
- **Channels and conversations:** public and private channels, 1:1 and group DMs.
- **Threads:** "Also send to channel", plus a Threads view of followed threads with their own unread counts.
- **Formatting:** bold, italic, strike, code, code blocks, quotes and lists, with a toolbar and shortcuts. `#channel` links.
- **Emoji:** a full picker, `:shortcodes:`, and custom workspace emoji. Reactions.
- **Mentions:** @people, @user groups (`@design`), and `@here`/`@channel`.
- **Message actions:** edit and delete, pins, saved items, message links, share/forward, and mark as unread with a "New messages" line.
- **Media:** link previews (protected against SSRF), file and image uploads with an image viewer, and a Files browser.
- **Writing:** drafts synced across devices, scheduled messages, reminders from Brokenbot, and a `/` command menu (`/remind`, `/status`, `/dnd`, `/invite`, `/msg`, `/shrug`…).
- **Search:** Slack-style filters (`from:`, `in:`, `has:link`, `before:`, `during:`…) across messages, files, channels and people.
- **Feeds and email into channels:** `/feed subscribe <url>` posts new RSS/Atom items to a channel; admins can give a channel its own email address (Brevo inbound parsing or any JSON/MIME webhook), limited to sender domains if they like.
- **GIFs:** search GIPHY from the composer or preview with `/giphy cats` (Send / Shuffle / Cancel, only you see it). The key stays on the server; admins choose on/off and the content rating; reduced motion and an "Autoplay GIFs" preference are respected.
- **Rich profiles:** banner, About me, working hours ("9–6 · 3:42 PM local time"), start date, manager and reports, links, expertise and admin-defined custom fields (with admins-only visibility), a hover card on names, a "Complete your profile" checklist, and a directory you can filter by expertise, manager, custom fields and who's working now.
- **People and sidebar:** profiles with photos, pronouns and local time. Status that clears itself, Away, and Do Not Disturb with schedules. Custom sidebar sections, starred channels and sorting.
- **Live updates:** typing indicators, presence, and unread and mention badges synced across devices. An Activity feed and a quick switcher.
- **Notifications:** one server-side engine for DMs, mentions, @groups, @channel/@here, highlight keywords and followed threads, honouring per-channel levels, mute, Do Not Disturb and schedules. Delivered in-app, as browser push (tab closed), as mobile push (straight to Apple's APNs for the Xcode-built iOS app, or Expo; with deep links and badges), and as a batched email when you've been away — never for a conversation you're looking at. Preferences on web and mobile, with a test button.

**Huddles & Clips** (self-hosted calls)
- **Huddles:** start a live audio call in any channel or DM with the headphones button; turn on your camera or share your screen. A green headphones dot marks live huddles in the sidebar, the header shows who's in with a **Join** button, and a floating bar (bottom of the sidebar) has mute, camera, screen share, devices, invite and leave. Expand it to a full window: video grid with the active speaker highlighted, a shared screen shown large, emoji reactions. DM huddles ring (incoming-call card, push when the app is closed), never during Do Not Disturb. Each huddle posts a message — "A huddle happened · 3 participants · 25 min" afterwards — whose thread is the huddle chat. Microphone/camera/speaker pickers and a noise-suppression switch.
- **Clips:** record a short video or audio message (up to 5 minutes) in the composer; it plays inline.
- **Self-hosted:** media goes through the bundled LiveKit server (open source), not a third party. Admins turn huddles on/off and cap their size; platform admins manage the LiveKit connection in the console. Mobile huddles need a native build (Xcode on a Mac, or an EAS development build; not Expo Go).
**Apps & API** (developer platform — see [docs/api.md](docs/api.md) and `/developers`)
- **Build an app:** a bot user, client/signing secrets, scoped bot tokens (`hdb_…`), an OAuth 2.0 install flow with optional admin approval, and a delivery log. People add the bot to the conversations it may see.
- **Public REST API v1:** Slack-style methods (`chat.postMessage`, `conversations.history`, `users.list`, `files.upload`, `search.messages`…) with plain JSON, cursors, tiered rate limits, idempotency keys and an OpenAPI 3.1 document. Personal tokens (`hdp_…`) for scripts: scoped, expiring, revocable.
- **Data in and out:** incoming webhooks per channel, the Events API (signed, retried, SSRF-protected), app slash commands in the `/` menu, and interactive messages with buttons and menus on web and mobile.
- **Control:** Admin → Apps (scopes, who installed, last activity, turn off, uninstall, everyone's tokens, who can build/install apps), and a platform-wide "Allow third-party apps" switch.
- **MCP** ([docs/mcp.md](docs/mcp.md)): Broken is an MCP server at `/mcp` (OAuth 2.1 + PKCE with dynamic client registration, or a personal token) so Claude Desktop, Claude Code and other MCP apps can search, read, post, react, see Today and action items, set status and create reminders as you; Account & security → Connected apps. *Ask Broken AI* (`/ask`, the Ask AI panel, mobile screen) answers questions with Claude from what you can see plus admin-connected remote MCP servers (Admin → AI → Connected tools).
**Collaboration** (collab)
- **Polls:** `/poll "Question" "Option A" "Option B"` or *+ → Create a poll* (2–10 options, single or multiple choice, anonymous, optional closing time). Vote and change your vote with one tap, live result bars and voters (never for anonymous polls — not even for the creator or admins); the creator or an admin can close and reopen. Works in channels, threads and DMs, on web and mobile.
- **Canvases:** a *Canvas* tab on every channel and DM, plus standalone canvases you share with people, channels or the whole workspace (*Can view* / *Can edit*; guests read-only). Real-time co-editing (Yjs over the existing Socket.IO connection) with live cursors, headings, lists, checklists, quotes, code, tables, images, links, @mentions and #channels. Version history with restore, *Download as Markdown*. Mobile renders canvases natively and lets you tick checklists.
- **Lists:** trackers with typed columns (text, person, date, select, checkbox, number), table and board views, filters and sort, an item drawer with comments, live updates, sharing like canvases, *Export CSV*. Mobile shows items as cards you can edit.
- **Bookmarks:** links, canvases, lists and folders under the channel header, drag to reorder. Members edit (guests read-only), or only channel managers if the channel says so.
- **Search:** a *Canvases & lists* tab finds canvas text, lists and list items you can open.
- **Privacy & cleanup:** canvases, lists and polls follow the security rules — guests only see people they share a conversation with (cursors, list CSVs, voter names), signing someone out of a workspace or demoting them closes their open canvases at once, archived channels make canvases, bookmarks and polls read-only, deleted accounts show as "Deleted user", canvas images are deleted with their canvas, and owner exports include canvases (Markdown) and lists (CSV).

**Workflows** (Workflow Builder — see [docs/workflows.md](docs/workflows.md))
- **Build without code:** a trigger (⚡ shortcut in a channel, someone joins a channel, an emoji reaction, a message matching a keyword or safe regex, a daily/weekly/monthly schedule in the workspace time zone, an incoming webhook, or any Events API event) plus steps — messages and DMs with `{{variables}}`, forms (person or whole channel), add to channel, reminders, reactions, topic, “Action needed” items, HTTP requests with encrypted secret headers, if/else, waits and Approve/Deny approvals. Templates, a visual step editor with a variable picker, test runs, versions, collaborators.
- **Safe to run:** workflows act as their publisher (never more), post as the Workflows bot with the workflow’s name, and only fire in channels they’re added to. A durable Postgres queue (multi-instance, idempotent steps, delays survive restarts, retries for failed HTTP calls), loop protection and per-workflow rate limits. Run history with step-level details, Admin → Workflows, and mobile forms/shortcuts.
- **Connect other tools:** Zapier, Make and n8n send data in through a workflow’s secret webhook URL and receive it through the HTTP request step (SSRF-protected).

**Getting things done** (actions)
- **Intent tags:** mark a message *FYI*, *Needs reply* or *Action needed* (composer flag button, or start it with `/fyi`, `/needs-reply`, `/action`). The tag shows as a small coloured label.
- **Action items:** assign people (default: whoever you mention), with an optional due date. Each assignee ticks their own *Done*; the sender sees "2 of 3 done" and who's outstanding; the sender or an admin can close it. *Needs reply* tracks whether the people you mentioned (or DM'd) replied, in the thread or the DM. Everything updates live. "Assigned to me" / "Waiting on others" collect them across conversations.
- **Read receipts for important messages only:** the sender can ask for them per message, and they're automatic in announcement (admin-only) channels and for @channel posts by admins. The sender and admins see "Seen by 18 of 24" and who hasn't seen it. *Privacy:* ordinary messages never record or show who has seen them, recipients can see that a message asks for receipts, only the sender and admins see the list, and admins can switch receipts off for the whole workspace.
- **Respectful delivery:** DMing or @mentioning someone outside their working hours (their notification schedule, or 9–18 on weekdays in their time zone) or with notifications paused suggests "Linus is offline (11:40 PM in Berlin). Deliver at 9:00 AM their time?" — one tap schedules it; *Send now* is always there.
- **Quiet hours by default:** new members get notifications on weekdays 9:00–18:00 in their own time zone (applied once their zone is known; admins can turn this default off), with a one-line notice and a link to change it. Existing members are unaffected.

**Accounts & security**
- **Sign-in:** email & password, passwordless email link / 6-digit code, Google and Sign in with Apple (shown when configured; native on iOS), linking/unlinking providers, password reset by email, email confirmation.
- **Two-factor authentication:** any authenticator app, QR setup, 10 recovery codes.
- **Single sign-on & provisioning:** each workspace can connect its own SAML 2.0 or OpenID Connect identity provider (Okta, Microsoft Entra ID, Google Workspace…) after verifying its email domains by DNS. Email-first sign-in offers or requires *Continue with SSO* (web and mobile); owners choose optional / required for members (owners keep a break-glass password) / required for everyone, just-in-time accounts, and whether to trust the IdP's MFA. A setup wizard has a test sign-in that shows exactly what the IdP sent. SCIM 2.0 creates, updates and deactivates members and syncs user groups.
- **Sessions:** see every signed-in device and sign any of them out; sign-out and password changes take effect immediately.

**Easier to use**
- New members are put in the workspace's default channels automatically, and see the admin's welcome message.
- Posting in a public channel you're previewing joins it for you (no separate "Join" step).
- DMs between the same people are always reused; you never end up with duplicates.
- Admins can switch off threads, reactions, pins or uploads to keep a workspace minimal.
- Every policy is a plain-language toggle with a sensible default.

**Workspace control** (Admin console)

| Area | Controls |
| --- | --- |
| Roles | Owner, Admin, Member, Guest. Only owners can create or demote owners, and the last owner can't leave. |
| Permissions | Who can create public or private channels, who can invite, whether DMs are allowed. |
| Messaging | Edit window (forever / never / N minutes), delete policy (authors + admins, or admins only), announcement-only channels. |
| Guests | On/off. Guests see only the channels they were invited to, and can't browse or create channels. |
| Clients | Invite people from client companies into **client channels** (*Invite a client*, or *New client channel* to create the private channel and invite in one step; company label and access end date). Each client only sees your team's and their own company's messages, reactions, files, votes, presence and profiles — never other clients (same-company visibility can be switched off in Admin → Clients). They can't browse, join or be linked into anything else and only DM staff they share a channel with. Admin → Clients lists them by company; staff can *See this channel as* a client. Enforced on the server everywhere: history, threads, search, Today, unreads, notifications, email digests, realtime, API tokens and MCP. |
| Security | Allowed email domains for invites and sign-ups. Optional auto-join for your company domain. Allowed sign-in methods (password / email link / Google / Apple), required two-factor authentication, required confirmed email. Sign a member out on every device. Deactivate people instantly; their live connections are dropped too. |
| Retention | Automatically delete messages older than N days (an hourly job). |
| Files | On/off, plus a per-file size limit. |
| Visibility | Audit log of admin actions, a 14-day activity chart, and a full JSON export (owners only). |
| Import & export | Import a Slack export ZIP (preview first, live progress, re-import never duplicates, people matched by email and imported history claimed when they join), a Slack-compatible ZIP export for owners (dates, channels, CSV, files, optionally DMs) with an emailed download that's deleted after 7 days, per-channel CSV (public channels: admins; private channels and DMs: owners), and "Download my data" for everyone. |
| AI | The workspace's own Anthropic API key (write-only, verify button), AI summaries on/off, summaries per person per hour; Ask Broken AI on/off and hourly limit, connected MCP tool servers, who may connect MCP apps (and everyone's connections). |

**Platform control** (Platform admin console at `/platform`, for the people who run the server)

| Area | Controls |
| --- | --- |
| Overview | Totals, storage, version, health (database, migrations, background jobs, email / GIF / Google status, realtime connections). |
| Workspaces | Search all workspaces; suspend / unsuspend with a reason (blocks web, mobile, API and realtime), transfer ownership, delete. Never shows message content. |
| Users | Search all accounts; disable (signs out everywhere at once), sign out, reset 2FA, confirm email, grant / revoke platform admin, delete. |
| Integrations | Brevo / SMTP / off with a test email, GIPHY key with test search, Google sign-in, Sign in with Apple — entered in the browser, encrypted at rest, write-only, live without a restart; `.env` still works as a fallback. |
| Policies | Who can create workspaces, invite-only sign-up, an announcement banner for everyone, a server-wide upload cap, required 2FA for platform admins. |
| Audit | Every console action, filterable. |

Platform admins come from `PLATFORM_ADMIN_EMAILS`, `./scripts/make-platform-admin.sh <email>`, or another platform admin. Everyone else gets `404` from `/api/platform/*`. See DEPLOY.md → Platform admin console.

## Multi-tenancy

A shared database with workspace-scoped rows:

- Every tenant-owned table has a `workspace_id` column.
- All tenant routes live under `/api/w/:workspaceId/…`. A single `preHandler` hook
  (`apps/server/src/lib/tenant.ts`) checks that the caller is an active member before any route runs.
- Non-members get `404`, never `403`, so workspace ids can't be probed.
- Every query also filters on `workspace_id`, so an id from another workspace never resolves.
- Realtime rooms are joined only after the server checks membership.
- Tests in `apps/server/test` try to cross tenant boundaries through REST, search and sockets.
- One user account can belong to many workspaces, each with its own role.

## Quick start (local)

Requires Node 22, pnpm 10 and PostgreSQL 16.

```bash
git clone https://github.com/hjames82/huddle.git && cd huddle
```

```bash
pnpm install
```

```bash
cp apps/server/.env.example apps/server/.env   # edit DATABASE_URL / JWT_SECRET
```

```bash
pnpm seed          # runs migrations + demo data (ada@acme.test / password123)
```

```bash
pnpm dev:server    # http://localhost:4000
```

```bash
pnpm dev:web       # http://localhost:5173
```

```bash
pnpm dev:mobile    # Expo dev server (see apps/mobile/README.md)
```

**iOS app on your Mac (Xcode, no Expo Go or EAS):** the Xcode project is committed in
`apps/mobile/ios`. `./scripts/ios-setup.sh` installs everything and points the app at your Broken
server, then `pnpm ios:build` (Simulator), `pnpm ios:build --device` (your iPhone) or
`pnpm ios:build --archive` (TestFlight). See [apps/mobile/README.md → iOS app](apps/mobile/README.md#ios-app-xcode-on-your-mac).

Tests (need a `huddle_test` database, or set `TEST_DATABASE_URL`):

```bash
pnpm typecheck && pnpm test
```

## Build everything on a Mac (web, Android, iOS)

```bash
./scripts/mac-build-all.sh
```

Updates the code, rebuilds and restarts the web app in Docker, builds the Android APK
(`dist/broken-android.apk`) and installs it on a phone plugged in by USB, and builds the iOS app
and launches it in the Simulator (`--ios-device` for a connected iPhone). The phone apps point at
this Mac (`http://<Wi-Fi IP>:<web port>`; override with `--server`). The first run installs Java 17
and the Android SDK with Homebrew and takes a while; Xcode must already be installed for iOS.
`--skip-web`, `--skip-android`, `--skip-ios` build only part of it; `--help` lists everything.

## Run it in Docker (local machine or DigitalOcean)

```bash
./scripts/setup.sh                       # local: http://localhost:8080
```

```bash
./scripts/setup.sh broken.team      # server with a domain: automatic HTTPS
```

This starts three containers: Postgres, the API server, and Caddy (which serves the web app and
proxies the API). Backup and restore scripts are included. See **[DEPLOY.md](DEPLOY.md)** for the
full guide, including moving to DigitalOcean.

## Production notes / next steps

- **Files** are stored on local disk or an S3-compatible bucket (DigitalOcean Spaces, AWS S3, MinIO) — Platform admin → Integrations → File storage; `scripts/migrate-storage.sh` moves existing files (DEPLOY.md → 6e). File links are short-lived signed URLs; per-workspace quotas apply.
- **Email**: invites return a shareable link. Plug an email provider into `POST /w/:wid/invites` to send them.
- **Stronger isolation**: add Postgres row-level security keyed on `workspace_id` as defence in depth, or move large tenants to their own database.
- **Roadmap**:
  - Phase 2: push and email notifications, password reset, Google sign-in, 2FA.
  - Phase 3: Huddles (audio and video calls).
  - Phase 4: webhooks, bots, workflows, polls and canvases.
  - Phase 5: SSO/SCIM, shared channels, and import from Slack.
