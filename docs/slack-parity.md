# Broken vs Slack: parity analysis

*Written 2026-11-29 against `main` at `f28b9d8`. Broken's status comes from reading the code
(`apps/server/src/routes`, `apps/server/migrations`, `packages/shared/src`, `apps/web/src`, `apps/mobile/app`), plus `README.md`
and `DEPLOY.md`. Slack's feature set comes from public sources: the Slack Help Center (search, keyboard shortcuts, guest roles,
data exports), slack.com/security and trust pages, the Slack developer changelog (rate limits, MCP and Real-time Search API),
and Slack's 2026 feature-drop and Slackbot announcements. The sandbox could not fetch slack.com and docs.slack.dev directly, so
those pages were read through search results. Check details marked "(verify)" against the live page before relying on them.*

## Contents

1. [Summary](#summary)
2. [Slack in late 2026: what "parity" means now](#slack-in-late-2026)
3. [Parity matrix](#parity-matrix)
4. [Loopholes found in the code](#loopholes)
5. [Prioritised backlog](#backlog)

Status key: **Done** = equivalent or better than Slack. **Partial** = present, with real gaps. **Missing** = not present.
**In progress** = being built now on parallel branches, so it isn't specified here.

Work in progress on parallel branches (not specified in detail in this document):

- Public REST API with tokens and scopes, apps, incoming webhooks, the Events API, app slash commands and interactive blocks.
- Slack-export import, data exports, and email/RSS into channels.
- Huddles: audio, video and screen share through LiveKit.
- An MCP server.
- Workflow Builder.
- Polls.
- Canvases.

---

<a id="summary"></a>
## 1. Summary

Broken already covers most of the day-to-day messaging that Slack users touch:

- Channels, DMs and threads, with "also send to channel".
- Reactions, custom emoji, pins, saved items, drafts and scheduled messages.
- Reminders, slash commands and status/DND with schedules.
- Search modifiers, link unfurls, GIFs, user groups and rich profiles.
- Sidebar sections.
- A notification engine covering push, web push and email digests.
- AI summaries.

In some areas Broken goes beyond Slack:

- The Today triage inbox.
- Intent tags and action items.
- Read receipts for important messages only.
- Respectful delivery and quiet hours.
- An approval flow for channel and invite requests.
- Policy presets and the platform console.

The large gaps fall into three groups:

1. **Platform.** Apps, the API, webhooks, workflows and MCP are all in progress. Nothing has shipped yet.
2. **Enterprise and compliance.** There is no SSO/SAML or SCIM, no legal holds, no eDiscovery, no DLP and no EKM. There is no
   multi-workspace organization (Enterprise Grid), and no Slack Connect or shared channels.
3. **Collaboration surfaces.** Huddles and canvases are in progress. Clips, Lists, channel bookmarks/tabs, edit history and
   message tombstones are missing.

The most urgent findings are **security loopholes**, not missing features. A member can invite a guest straight into any
private channel. Guests can DM anyone and read every member's email address. Changing a role to guest keeps every channel
membership. A domain auto-join accepts unverified email addresses. A workspace admin can sign a user out of every *other*
workspace. Retention and deletion leave file bytes on disk. Section 4 covers each one.

---

<a id="slack-in-late-2026"></a>
## 2. Slack in late 2026: what "parity" means now

Slack's own direction changed what parity means:

- **Slackbot as an agent (March 31, 2026).** More than 30 Slackbot AI capabilities, built on Claude. They shipped on
  Business+ and Enterprise+ first, with a limited version for Free and Pro from April 2026. Slackbot is now an **MCP client**.
  Other additions: a desktop agent, "Big Mode" full-screen work, and, in the October 2026 feature drop, Slackbot Mini and
  event-triggered tasks. A November 2026 update added Workflow Builder steps that hand off to Slackbot or a third-party agent.
- **Slack MCP server and Real-time Search (RTS) API.** Announced May 2025, limited release October 2025, generally available
  February 17, 2026. The Data Access API became the RTS API (`assistant.search.context`), with per-surface scopes such as
  `search:read.public` and separate private, DM and group-DM scopes.
- **API rate-limit tightening (May 29, 2025).** For commercially distributed apps not in the Marketplace,
  `conversations.history` and `conversations.replies` dropped to Tier 1: 1 request per minute and 15 messages per call.
  Internal apps kept their higher limits. Third-party sources say existing installs moved over on March 3, 2026 (verify).
  Slack is clearly moving bulk read access toward the RTS API and MCP. For Broken this is a *positioning opportunity*: a
  self-hosted install can offer generous, first-party data access.
- **Lists, canvases, huddles and clips** are now core. Since a 2025/26 navigation change, canvases and lists live under Files.
  Lists support CSV import. As of January 2026, canvases and lists can be shared from mobile. Channel templates bundle
  canvases, lists and workflows together.
- **Enterprise baseline.** Enterprise Grid / Enterprise+ includes:
  - EKM (bring your own key).
  - Native DLP, DLP for Slack Connect, and third-party DLP providers.
  - Global retention and legal holds, with eDiscovery through the Discovery API.
  - Data residency.
  - SCIM and JIT provisioning, domain claiming and EMM.
  - The Audit Logs API with anomaly events.
- **Guests.** Slack has two guest types: multi-channel guests (billed) and single-channel guests (up to 5 free per paid
  member). Only owners and admins manage a guest's public-channel access. A guest can only start DMs with members who share
  a channel with them. Guests can be deactivated automatically on a date.
- **Exports.** The standard export covers public channels. Business+ owners can apply to export private channels and DMs.
  Enterprise Grid adds custom per-user and per-channel exports and the Discovery API. Grid exports can't be imported into
  other workspaces.

---

<a id="parity-matrix"></a>
## 3. Parity matrix

### Messaging

| Slack feature | Broken | Notes |
| --- | --- | --- |
| Send, edit and delete messages | Done | Edit window (forever / never / N min) and delete policy are enforced server-side (`packages/shared/src/permissions.ts:95-116`). |
| Rich text formatting (bold, italic, strike, code, quotes, lists, links) | Done | Toolbar and shortcuts. Shared markdown parser in `packages/shared/src/composer-markdown.ts`. |
| WYSIWYG composer | Partial | Markdown with a toolbar, not true WYSIWYG. |
| Emoji reactions, custom emoji | Done | Custom emoji are sniffed as PNG/GIF/JPEG/WebP only, with a workspace cap. |
| Emoji skin tones, emoji packs, emoji aliases | Missing | |
| @mentions, @here/@channel/@everyone, user groups | Done | Large-channel broadcast restriction (`whoCanBroadcastInLargeChannels`). No `@everyone` alias. |
| Mention permissions per channel | Partial | Workspace-wide large-channel rule only. No per-channel @channel setting. |
| Pins | Done | |
| Saved items / Later | Done | Plus reminders on saved items. |
| Drafts synced across devices | Done | |
| Scheduled messages | Done | Re-checked at send time through the normal route (`apps/server/src/lib/scheduled.ts:31`). |
| Reminders (`/remind`, message reminders, recurring) | Done | |
| Share/forward a message | Done | Shared message embeds re-check visibility. |
| Copy message link / permalinks | Done | `GET /messages/:mid` |
| Mark unread | Done | |
| Link unfurls | Done | SSRF-protected. Remove per message. |
| GIFs (GIPHY) | Done | Server-side key, rating, reduced motion. |
| Slash commands (built-in) | Done | `/remind`, `/status`, `/dnd`, `/invite`, `/msg`, `/shrug`, `/giphy`, `/fyi`, `/ask`, `/action`… |
| App slash commands | In progress | |
| Edit history / "edited" log for admins | Done | chan (P1-4): `message_edits` keeps every earlier version; "(edited)" opens the history for the author and admins (workspace setting `whoCanViewEditHistory`: author & admins / everyone / admins); retention prunes old versions; owner exports add `edit_history.json`. |
| "This message was deleted" tombstones | Missing | Hard delete. Deleting a thread root cascades to every reply (`migrations/001_init.sql:89`). |
| Message translation | Missing | |
| Voice and video messages (clips) | Missing | |
| Code snippets (typed, with syntax highlighting) | Partial | Code blocks, but no "create snippet" file type or highlighting language. |
| Polls | In progress | |
| Message priority / read receipts | Done (beyond Slack) | Intent tags, action items and opt-in receipts. |

### Channels

| Slack feature | Broken | Notes |
| --- | --- | --- |
| Public and private channels | Done | |
| Browse and join channels | Done | Preview, and join by posting. |
| Topic, description, channel icon | Done | |
| Archive / unarchive | Done | Archived channels are read-only: no posts, edits, reactions, pins or topic changes (P0-12). |
| Rename channel | Done | |
| Convert public to private (and back, for admins) | Done | chan (P1-6): `POST /channels/:cid/convert`. Public → private by managers and admins (non-members lose access live); private → public by admins only; default channels stay public. Group DM → private channel in place (members and history kept). Audited. |
| Default channels | Done | |
| Posting permissions (admins only) | Done | `postingPolicy`. |
| Posting permissions (threads-only, specific people) | Missing | |
| Channel managers role | Done | chan (P1-5): `channel_members.role`; the creator is the first manager; admins and managers assign managers from the Members tab; managers rename, edit the description, set posting permission and the bookmarks policy, remove people and archive. Not yet: automatic transfer when the last manager is deactivated (admins can always manage). |
| Per-channel retention | Done | `channels.retention_days`. |
| Channel bookmarks / tabs | Missing | |
| Channel canvases | In progress | |
| Channel templates | Missing | |
| Move a channel between workspaces | Missing | Enterprise. |
| Shared channels (Slack Connect) | Missing | |
| Channel member list / add / remove | Done | Guests can only be added by admins (or managers, by setting). Manager and guest-type tags in the member list. |
| Leave channel | Done | You can leave a default channel, but you can't be removed from one. Inconsistent. |
| Channel analytics | Missing | Workspace-level stats only. |
| Email into channel / RSS | In progress | |

### DMs

| Slack feature | Broken | Notes |
| --- | --- | --- |
| 1:1 and group DMs (up to 9 people) | Done | Max 8 others plus self (`channels.ts:98`). DMs are always reused. |
| Convert a group DM to a private channel | Missing | |
| Self-DM / notes to self | Partial | Check that DM-to-self works. The sorted `dm_key` includes only self. |
| Guest DM restrictions (only people sharing a channel) | Missing | Guests can DM anyone. See loopholes. |
| Disable DMs workspace-wide | Done (beyond Slack) | `allowDirectMessages`. |
| DM unread previews | Done | |

### Threads

| Slack feature | Broken | Notes |
| --- | --- | --- |
| Threaded replies, also send to channel | Done | |
| Threads view with unread counts | Done | |
| Follow / unfollow a thread | Done | |
| Turn threads off | Done (beyond Slack) | `features.threads`. |
| Thread summaries (AI) | Done | Requires the workspace's Anthropic key. |

### Search

| Slack feature | Broken | Notes |
| --- | --- | --- |
| Search messages, files, channels, people | Done | `GET /search/:tab`. |
| Modifiers `from: in: to: with: has: is: before: after: on: during:` | Done | `has:link/file/image/reaction/pin`, `is:thread/saved` (`packages/shared/src/people.ts:277-281`). |
| Search within a conversation (Cmd/Ctrl+F) | Partial | `in:` works. Not bound to Cmd/Ctrl+F. |
| Exclude terms, quoted phrases | Partial | Postgres `websearch_to_tsquery` handles quotes and `-term`. The ILIKE fallback ignores them. |
| Sort by relevance or date, filters UI, pagination | Done | scale: sort by relevance / newest / oldest, keyset cursors on every tab (web “Show more”, mobile infinite scroll), `pg_trgm` partial-word and typo matches, highlighted terms. The legacy `GET /search` is a shim over the same engine. |
| Search inside file contents (PDF/doc text) | Done | scale: PDF (unpdf), DOCX (mammoth), TXT and MD text extracted by a background job (size/time limits) and searched with the message's visibility; results show a snippet. |
| AI search answers / enterprise search across connected apps | Missing | |
| Recent searches | Done | Web. |
| Real-time Search API for agents | In progress | Through the API/MCP work. |

### Files

| Slack feature | Broken | Notes |
| --- | --- | --- |
| Upload and share files, images | Done | Per-workspace size limit plus an install-wide cap. |
| Image viewer / lightbox | Done | |
| Files browser with filters | Done | `GET /files` is paginated (`before` cursor). |
| Delete files (uploader / admin) | Done | |
| Previews for PDFs, video, audio | Partial | Served inline for safe MIME types. No thumbnails or transcodes. |
| External storage (S3/GCS) | Done | scale: local disk or any S3-compatible bucket (Spaces, AWS S3, MinIO) via the AWS SDK v3, set in Platform → Integrations → File storage (test button), `scripts/migrate-storage.sh` to move files; optional presigned downloads. |
| Storage quotas / usage per workspace | Done | scale: usage tracked by triggers; platform default + per-workspace quota; Admin → Overview shows usage. |
| Malware scanning | Missing | |
| Orphaned upload cleanup | Done | harden: 24-hour sweeper; scale: aborted / over-limit uploads leave nothing behind. |
| File comments, file sharing across channels | Partial | Forwarding the message works. A file can't be re-shared on its own. |
| Canvases and Lists under Files | In progress (canvases) / Missing (lists) | |

### Notifications

| Slack feature | Broken | Notes |
| --- | --- | --- |
| Per-channel levels (all / mentions / none), mute | Done | |
| Keyword highlights | Done | |
| DND with schedules, snooze | Done | Quiet hours by default (beyond Slack). |
| Desktop / web push / mobile push / email digests | Done | Expo and Web Push. |
| Thread notifications | Done | |
| Notification sounds, per-device schedules | Partial | |
| Badge counts synced across devices | Done | |
| "Respectful delivery" for off-hours recipients | Done (beyond Slack) | |

### Profiles and people

| Slack feature | Broken | Notes |
| --- | --- | --- |
| Profile photo, display name, title, pronouns, phone, time zone | Done | Avatars are sniffed. `avatarUrl` also accepts any external URL (see loopholes). |
| Custom profile fields with admin-only visibility | Done | |
| Custom status with expiry, Away | Done | |
| Working hours, org chart (manager and reports), start date | Done | |
| Member directory with filters | Done | |
| Hide email addresses from members / guests | Missing | Email goes to every member, including guests (`lib/serialize.ts:42-49`). |
| Name pronunciation / audio recording | Missing | |
| Profile hover card | Done | |
| Language and region preferences (i18n) | Missing | UI is English only. |

### Sidebar and navigation

| Slack feature | Broken | Notes |
| --- | --- | --- |
| Custom sections, starred, sort | Done | |
| Quick switcher (Cmd/Ctrl+K) | Done | |
| Activity view | Done | |
| Home / DMs / Activity / Later / More tabs (mobile) | Done | Tabs: Home, DMs, Today, Activity, You. |
| "All unreads" view | Done | chan (P1-14): `GET /unreads`, sidebar item, Mark as read per conversation, keyboard (↑/↓, Enter, M); web and mobile. Muted conversations are left out. |
| History back/forward, previous-unread navigation | Missing | No Alt+Up, Alt+Shift+Up or Ctrl+[. |
| Multiple workspaces with a switcher | Done | |
| Announcement banner | Done | Platform-level. |

### Huddles and clips

| Slack feature | Broken | Notes |
| --- | --- | --- |
| Huddles (audio, video, screen share, threads, reactions) | In progress | LiveKit. |
| Huddle AI notes and transcripts | Missing | Plan it after huddles land. |
| Clips (async audio and video recordings, with transcripts) | Missing | |

### Canvases and Lists

| Slack feature | Broken | Notes |
| --- | --- | --- |
| Canvases (standalone and channel) | In progress | |
| Lists (tables, views, CSV import, item threads) | Missing | |
| Templates | Missing | |

### Workflows and automation

| Slack feature | Broken | Notes |
| --- | --- | --- |
| Workflow Builder (triggers, steps, forms) | In progress | |
| Agent and AI steps in workflows | Missing | Slack added these in November 2026. |
| Built-in bot (Slackbot) | Partial | Brokenbot handles reminders, request notices and failures. No custom auto-responses. |
| Custom Slackbot responses | Missing | |

### Apps and API / platform

| Slack feature | Broken | Notes |
| --- | --- | --- |
| Web API (`chat.*`, `conversations.*`, `users.*`, `reactions.*`, `files.*`, `pins.*`, `search.*`, `usergroups.*`, `team.*`, `admin.*`) | In progress | The internal REST API is complete but session-only. |
| OAuth and scopes, bot tokens | In progress | |
| Events API (`message.*`, `reaction_added/removed`, `channel_*`, `member_joined_channel`, `app_mention`, `team_join`, `user_change`, `file_*`, `pin_*`) | In progress | |
| Incoming webhooks | In progress | |
| Interactivity / Block Kit / modals / App Home | In progress | Interactive blocks are in scope. App Home and modals should be tracked explicitly. |
| Socket Mode | Missing | Not in the in-progress list. Valuable for self-hosters behind NAT. |
| Rate limits per method / tier | Missing | No API rate limiting beyond auth (see loopholes). |
| App directory, admin approval of apps | Missing | Pair with the apps work. |
| SCIM API | Missing | |
| Audit Logs API | Partial | The audit log exists in the UI (`GET /audit-log`), paginated by `before`. No token API, no anomaly events. |
| Discovery API / eDiscovery | Missing | |
| MCP server / RTS API | In progress | |

### AI

| Slack feature | Broken | Notes |
| --- | --- | --- |
| Channel and thread summaries | Done | BYO Anthropic key, hourly limit, visibility-checked. |
| Daily recaps / "catch me up" | Done | "Catch me up" on Today. |
| AI search answers | Missing | |
| Huddle notes, translation, "explain this message", writing help | Missing | |
| Agent in DMs and channels (Slackbot agent, MCP client) | Missing | A natural follow-up to the MCP server. |
| Admin controls for AI | Done | Off, per-person hourly limit, key verify. |

### Admin and security

| Slack feature | Broken | Notes |
| --- | --- | --- |
| Roles: owner, admin, member, guest | Done | |
| Primary owner, channel managers, custom roles / admin-role delegation | Missing | |
| Multi-channel and single-channel guests, guest expiry | Done | chan (P1-8): `guest_kind` on the membership and invite; single-channel guests are refused a second public/private channel by every route (`addChannelMembers`); admins switch the type. Expiry works. |
| Slack Connect-style client access (external people in shared channels who can't see each other) | Done (clients) | Client guests (`workspace_members.is_client`, company label) in client channels (`channels.client_channel`). One SQL rule, `huddle_client_sees()` (migration 014), decides what a viewer may see; every surface uses it (history, threads, search, files, unreads, Today, activity, notifications, email digests, realtime fan-out per recipient, receipts, polls, reactions, huddles, canvases/lists, groups, API v1, MCP). Staff preview a channel as a client. Different from Slack Connect: one workspace, no org-to-org trust. |
| Invite controls, domain allowlist, auto-join by domain | Partial | Auto-join doesn't require a verified email by default. |
| Approval requests for channels and invites | Done (beyond Slack) | |
| Sign-in method policy, required 2FA | Done | |
| SAML SSO / OIDC | Missing | Google and Apple only. |
| Session duration policy, idle timeout | Partial | Fixed 60-day idle timeout (`lib/auth.ts:32`). Not configurable. |
| Sign a user out on every device | Done | Workspace-scoped for workspace admins; account-wide only from the platform console (P0-6). |
| Deactivate / reactivate | Done | |
| Retention policies (workspace and channel) | Done | Files are deleted with their messages (P0-8). Owner-only (P0-15). |
| Legal holds | Done | scale (P1-10): owners hold people/channels (+ date window); immutable copies of edits/deletes with pinned files, retention skips held content, JSON export, release. |
| DLP, EKM, data residency, information barriers | Missing | |
| Audit log | Done | scale (P1-9): cursor pages, CSV/JSON export (owners, platform admins), Audit Logs API (`audit.logs`, `auditlogs:read`, owner-approved). |
| Analytics (members, messages, channels) | Partial | A 14-day chart. No per-member or per-channel analytics, no CSV. |
| Data export | Done | Owner-only (P0-15): Slack-layout ZIP as a background job (files, reactions, pins, threads, edits, membership, CSV; DMs optional), expiring download deleted from disk; legacy JSON export. Channel CSV (public: admins; private/DMs: owners). "Download my data" for everyone. Not yet: emoji and audit log in the archive. |
| Import from Slack | Done | Admins. Preview, resumable/idempotent jobs, placeholders on the reserved domain claimed by verified email or admin merge; tombstones stay placeholders. |
| Workspace policy presets | Done (beyond Slack) | |
| Platform (multi-tenant operator) console | Done (beyond Slack) | |

### Enterprise

| Slack feature | Broken | Notes |
| --- | --- | --- |
| Org of many workspaces (Enterprise Grid / Enterprise+) | Missing | Each workspace is independent. The platform console is operator-level, not customer-org-level. |
| Org-wide policies, channels shared across workspaces | Missing | |
| SCIM / JIT provisioning, domain claiming | Missing | |
| EMM / mobile device management | Missing | |
| Slack Connect (cross-org channels, DMs, external approvals) | Missing | |
| Compliance exports, eDiscovery integrations | Missing | |

### Mobile

| Slack feature | Broken | Notes |
| --- | --- | --- |
| Messaging, threads, reactions, files, search, DMs | Done | |
| Push with deep links and badges | Done | |
| Admin on mobile | Partial | Has members, policies, presets, requests and audit. Missing on mobile: emoji admin, profile-field admin, channel admin table, notification policy and data export (`apps/mobile/app/admin/data.tsx:51` sends people to the web). |
| Share extension (share into Broken from other apps) | Missing | `app/share/[id].tsx` forwards a message. It isn't an OS share target. |
| Offline cache / send queue | Missing | |
| Biometric app lock / EMM | Missing | |
| Dynamic type / font scaling | Missing | Unverified. No `allowFontScaling` or font-scale handling found. |
| Voice and video (huddles) | In progress | |
| Platform console | Missing (web only) | Acceptable. |

### Accessibility

| Slack feature | Broken | Notes |
| --- | --- | --- |
| Keyboard navigation of messages and menus | Partial | Arrow keys in menus, switcher and Today (`j`/`k`). No message-list focus navigation. |
| Screen reader labels, live regions | Partial | `aria-label`s are common, but only a few `aria-live` regions. |
| Reduced motion, animated emoji / GIF autoplay off | Done | |
| Font size / zoom setting, high-contrast theme, underline links | Missing | Themes and density exist. |
| Display typing indicators toggle, simplified layout | Partial | |

### Keyboard shortcuts (web)

| Slack shortcut | Broken | Notes |
| --- | --- | --- |
| Cmd/Ctrl+K quick switcher | Done | |
| Cmd/Ctrl+/ shortcuts help | Done | |
| Cmd/Ctrl+G search, Cmd/Ctrl+F search in conversation | Partial | Broken uses Cmd/Ctrl+Shift+F for search. No in-conversation shortcut. |
| Esc mark read, Shift+Esc mark all read | Done | |
| Up arrow to edit last message | Done | |
| Cmd/Ctrl+B / I / Shift+X / Shift+U formatting | Done | |
| Cmd/Ctrl+Shift+A all unreads | Done | chan |
| Cmd/Ctrl+Shift+T threads, Cmd/Ctrl+Shift+M activity, Cmd/Ctrl+Shift+K DMs | Done | chan. Browsers keep some (e.g. Chrome's Ctrl+Shift+T reopens a tab) in a normal tab; they work in an installed/standalone window. |
| Alt+Up/Down previous/next conversation, Alt+Shift+Up/Down unread | Done | chan: sidebar order, skips muted for "unread"; not while typing in a non-empty field. Also F6 focus regions and Cmd/Ctrl+Shift+\ react to the last message. Single registry (`SHORTCUTS`) for bindings and the help dialog. |
| Cmd/Ctrl+[ / ] history back/forward | Done | Web: `back` / `forward` in the shared `SHORTCUTS` registry (also matched by physical key on non-US layouts). |
| Cmd/Ctrl+N new message, Cmd/Ctrl+Shift+L browse channels | Partial | Cmd/Ctrl+Shift+L opens Browse channels (web). Cmd/Ctrl+N stays unbound: browsers keep it for a new window. |
| Message shortcuts with a message focused (E edit, R react, T thread, P pin, A save, M remind, Del) | Missing | |
| Today triage `j`/`k`/`e`/`s`/Enter | Done (beyond Slack) | |

---

<a id="loopholes"></a>
## 4. Loopholes found in the code

Ordered by severity. Line numbers are against `f28b9d8`.

### Critical / high (authorization and tenant integrity)

1. **[Done — P0-1]** **Members can invite a guest straight into any private channel.**
   `POST /w/:wid/invites` checks channel IDs only for workspace and kind:

   ```sql
   SELECT id FROM channels WHERE workspace_id=$1 AND id = ANY($2) AND kind IN ('public','private')
   ```

   This is at `apps/server/src/routes/workspace.ts:184`. It never checks that the inviter can see those channels. Accepting
   the invite adds the guest to every listed channel (`apps/server/src/lib/tenant.ts:177-180`, via
   `routes/account.ts:161`). The defaults are `whoCanInvite: 'everyone'` and `allowGuests: true`
   (`packages/shared/src/types.ts:61,64`). So any member who knows or guesses a private channel ID can invite an alias email
   as a guest and read the channel. Channel IDs leak through `#channel` links, permalinks and ex-membership. The approval-request
   path already does this check correctly (`channelsOfferable`, `routes/control.ts:82,167`); the direct path skips it.
   **Fix:** reuse `channelsOfferable(t, t.userId, ids)` and reject any ID that isn't offerable.

2. **[Done — P0-2]** **Changing a role to guest keeps every channel membership.**
   `PATCH /members/:uid` with `role: 'guest'` (`routes/workspace.ts:146-149`) only updates the role. The former member stays in
   every public and private channel and stays in the `ws:<wid>` socket room. `loadChannel` lets members read regardless of role,
   so the "guests only see the channels they were invited to" promise breaks.
   **Fix:** on a demotion to guest, require a channel list (as on invite), remove all other memberships, and evict sockets with
   `kickFromWorkspace` and then `joinChannelRoom`.

3. **[Done — P0-3, P0-4]** **Guests can DM anyone, and see every member's email and phone number.**
   `POST /dms` (`routes/channels.ts:96-105`) checks only `allowDirectMessages`, and `canStartDirectMessage` ignores the role
   (`packages/shared/src/permissions.ts:65-67`). `GET /members` (`routes/workspace.ts:93-105`) and people search
   (`routes/people.ts`, the `tab === 'people'` branch, which matches on `u.email`) return email and phone
   (`lib/serialize.ts:42-49`) to guests. Slack only lets a guest DM people who share a channel with them.
   **Fix:** for guests, restrict DMs, the member list and search to people in shared channels. Add a "show email addresses to"
   setting (everyone / members / admins), and strip `email` and `phone` in `toMember` for anyone without access.

4. **[Done — P0-3]** **Public channel metadata and presence go to guests over realtime.**
   `broadcastChannel` sends `channel.upserted` for public channels to `rooms.ws(wid)` (`routes/channels.ts:37`). Guests join
   that room (`realtime.ts:381`). Presence and `member.updated`, including email, also go to `ws:` rooms
   (`realtime.ts:384`, `routes/workspace.ts:119,165`).
   **Fix:** add a `members:<wid>` room for non-guests and use it for public-channel metadata. Send guests filtered member events.

5. **[Done — P0-5]** **Domain auto-join and the domain allowlist trust unverified email addresses.**
   `POST /workspaces/:wid/join` (`routes/account.ts:110-127`) and invite acceptance (`routes/account.ts:151-152`) compare
   `users.email` without requiring verification. The workspace default is `requireVerifiedEmail: false`
   (`packages/shared/src/auth.ts:42`). Anyone can register `someone@company.com` without confirming it and auto-join a
   workspace that allows `company.com`.
   **Fix:** always require a verified email for domain auto-join and domain-allowlist checks, whatever the setting says. Keep the
   setting for invite-token flows only.

6. **[Done — P0-6]** **A workspace admin can sign a user out of every workspace on the server.**
   `POST /w/:wid/members/:uid/sessions/revoke` calls `revokeSessions(uid)` with no scope (`routes/auth.ts:622-634`, call at
   `:631`). Sessions are account-wide (`lib/auth.ts:142-149`), so an admin of a small workspace can repeatedly force-log-out a
   user who also belongs to other workspaces. That is a cross-tenant denial of service. Admins can also do this to fellow admins
   (`canChangeRole` lets an admin act on an admin).
   **Fix:** scope the action to the workspace, for example a per-workspace "session epoch" that `resolveTenant` and
   `workspace.subscribe` check, instead of revoking account sessions. Restrict actions against admins to owners.

7. **[Done — P0-7]** **The bot account can be claimed by registration.**
   `botUserId` creates Brokenbot with `ON CONFLICT (email) DO UPDATE SET is_bot = true` (`lib/bots.ts:28-35`). On a fresh
   install, before Brokenbot has ever spoken, someone can register `huddlebot@bots.huddle.invalid`. That account then becomes
   the bot: it keeps its live sessions and receives every request notice, reminder and failure DM. `authenticateToken` doesn't
   exclude `is_bot` users. Registration's zod email check accepts the `.invalid` TLD.
   **Fix:** reject the reserved `bots.huddle.invalid` domain at register, email change and OAuth. Create bots in a migration.
   Use `ON CONFLICT DO NOTHING` and fail loudly. Reject sessions for `is_bot` users.

### High / medium (data lifecycle and compliance)

8. **[Done — P0-8]** **Retention, workspace deletion and message deletion leave file bytes on disk.**
   - `runRetention` deletes message rows (`apps/server/src/jobs.ts:15-28`). Attachment rows cascade
     (`migrations/001_init.sql:117`), but `storage.remove` is never called, so the files survive "retention".
   - `DELETE /w/:wid` (`routes/workspace.ts:85-90`) cascades rows and leaves the whole `uploads/<wid>/` tree.
   - Platform user deletion behaves the same way.

   This breaks the retention promise and any GDPR erasure claim.
   **Fix:** collect `storage_key`s with `RETURNING` (or use a `deleted_blobs` outbox table filled by a trigger) and delete them
   in the job. Remove `uploads/<wid>` on workspace delete.

9. **[Done — harden sweeper; scale quota + per-user upload rate limit]** **Uploads that are never attached are never cleaned up, and there is no storage quota.**
   `POST /files` (`routes/messages.ts:311-327`) stores the bytes immediately. Unattached rows (`message_id IS NULL`) are never
   swept. Any member can fill the disk with files up to `maxFileSizeMb` (25 MB by default, admin-configurable to 1 GB).
   **Fix:** a sweeper that removes unattached uploads after 24 hours, a per-workspace byte quota, and a per-user upload rate
   limit.

10. **[Done — P0-13 (scale)]** **Uploads are buffered entirely in memory.**
    `file.toBuffer()` (`routes/messages.ts:317`), with the global multipart limit at 1 GB (`apps/server/src/app.ts:29`).
    A few concurrent 1 GB uploads can exhaust the Node heap.
    **Fix:** stream to storage (`pipeline(file.file, createWriteStream)`), counting bytes as they arrive. Lower the global cap.

11. **[Done — P0-9]** **Deleting a user deletes their messages everywhere, and deleting a thread root deletes its whole thread.**
    The schema has `messages.user_id … ON DELETE CASCADE` and `parent_id … ON DELETE CASCADE`
    (`migrations/001_init.sql:88-89`). Delete handling is at `routes/messages.ts:156-157`. Slack keeps a deleted user's messages
    and leaves a "This message was deleted" placeholder that keeps the replies. Here, one platform-admin user deletion or one
    deleted root silently removes other people's content.
    **Fix:** soft-delete messages (`deleted_at`, body cleared, a tombstone rendered). Change the `user_id` foreign key to
    `SET NULL` with a "Deleted user" placeholder.

12. **The export is incomplete and unbounded.**
    `GET /export` (`routes/workspace.ts:264-286`) builds one JSON document in memory. It contains only message
    `id/channel/user/parent/body/timestamps`. It omits:
    - files and attachment links
    - reactions
    - pins
    - edits and `edited_at` semantics
    - shared-message references
    - user groups, custom emoji and profile fields
    - channel membership
    - the audit log
    - scheduled messages, reminders and intent tags

    Admins (not just owners) can export private-channel content. On Slack that needs Business+ approval.
    Mobile has no export (`apps/mobile/app/admin/data.tsx:51`).
    → The in-progress exports work should cover these fields, stream NDJSON or a ZIP from a background job, and decide between
    owner-only and audit-plus-notify for private content.

13. **[Done — P0-15]** **Admins, not just owners, can change security, retention and export policy.**
    `PATCH /w/:wid` only calls `requireAdmin` (`routes/workspace.ts:59-61`). That covers sign-in methods, 2FA, domains,
    retention, guests and the AI key. Slack reserves several of these for owners or the primary owner.
    **Fix:** add an owner-only key set (security, retention, export, deletion) next to `SECURITY_SETTING_KEYS`.

### Medium (consistency and enforcement)

14. **[Done — P0-12]** **Message edits bypass the broadcast rules and the archive check.**
    `PATCH /messages/:mid` (`routes/messages.ts:131-145`) never calls `checkBroadcast`. It also sets
    `broadcast=hasBroadcast(body)` even in DMs (`:139`, whereas create uses `channel.kind !== 'dm' && …` at `:97`), and it
    doesn't check `isArchived`. Editing a message to add `@channel` gets around `whoCanBroadcastInLargeChannels`. The message
    then shows as a mention in Activity, and the sidebar mention count includes it (`routes/channels.ts:19-20`). Edits in
    archived channels are allowed.
    **Fix:** run the same `checkBroadcast`, DM and archive logic on edit.

15. **[Done — P0-12]** **Archived channels are only read-only for new posts.**
    Reactions (`routes/messages.ts:191-210`), pins (`:213-227`), edits, deletes and topic changes (`routes/channels.ts:151-154`)
    all still work in an archived channel.
    **Fix:** a single `assertWritable(channel)` helper in `loadChannel` for mutation routes.

16. **[Done — P1-7]** **Members can add guests to channels.**
    `POST /channels/:cid/members` (`routes/channels.ts:226-238`) accepts any active workspace member, including guests. Any
    channel member can therefore widen a guest's access to more public or private channels. Slack reserves guests' public-channel
    access for owners and admins.
    **Fix:** if any target is a guest, require an admin (or the approval-request flow).

17. **Default-channel rules contradict each other.**
    Removing someone from a default channel is blocked (`routes/channels.ts:245`), but leaving one yourself is allowed
    (`:207-216`). Leaving a private channel as its last member leaves an orphan that only admins can find.
    **Decide:** either allow both or block both. Warn the last member before they leave.

18. **[Partly done — scale: shared through Redis across instances; uploads limited per user. Still open: posting, reactions, search, invites, register, typing]** **Rate limiting covers sign-in only, and it is per instance.**
    `lib/ratelimit.ts` keeps counters in memory (documented at `:3-6`). Nothing limits message posting, reactions, search
    (an ILIKE full scan, `routes/messages.ts:280`), uploads, invites (which send email: `routes/workspace.ts:170-195`),
    `POST /auth/register` (`routes/auth.ts:257`), channel creation or socket `typing` events (`realtime.ts:393`).
    **Fix:** a Redis-backed limiter as a Fastify hook, with per-route tiers like Slack's Tier 1–4. This is needed before the
    public API ships.

19. **[Done — P0-11]** **The per-account brute-force limits include the IP in the key.**
    The login key is `login:${req.ip}:${email}` (`routes/auth.ts:277-278`) and the 2FA key is `2fa:${req.ip}:${userId}`
    (`:291`). An attacker spread across many IPs never hits the per-account limit, and with a known password could brute-force
    TOTP across IPs.
    **Fix:** add IP-free `login:acct:${email}` and `2fa:acct:${userId}` buckets, with lockout plus email notice.

20. **Registration allows account enumeration.**
    `POST /auth/register` returns "An account with that email already exists" (`routes/auth.ts:263`), and so does email change
    (`:469`).
    **Fix:** send a "someone tried to sign up with your email" message and return a generic response.

21. **[Done — P1-1]** **`trustProxy: true` trusts any `X-Forwarded-For`** (`apps/server/src/app.ts:27`). Behind the bundled Caddy this is fine.
    In DEPLOY.md's Option B ("managed services", a load balancer in front) or with port 4000 exposed, a client can spoof `req.ip`
    and get around every IP limit.
    **Fix:** set `trustProxy` from an env var (a hop count or CIDR list) and document it.

22. **Avatar and workspace icon URLs accept any external URL.**
    `PATCH /me` with `avatarUrl: z.string().url()` (`routes/account.ts:32`) and `PATCH /w/:wid` with `iconUrl`
    (`routes/workspace.ts:63`) let members embed tracking pixels that leak viewers' IPs. They also accept non-http schemes.
    **Fix:** allow only server-hosted avatar paths, or proxy external images through the unfurl image proxy.

23. **[Done — P1-2, P1-3 (scale)]** **Lists without pagination, and a weak search index.**
    These return everything or a hard cap:
    - `GET /members` (`routes/workspace.ts:93`)
    - `GET /profiles` (`routes/giphy-profiles.ts:173`)
    - `GET /channels/browse` (`routes/channels.ts:48`)
    - `GET /channels/:cid/members` (`:218`)
    - `GET /saved` (`LIMIT 200`, `routes/messages.ts:262`)
    - `/activity` (`LIMIT 50`)
    - search (`LIMIT 50`)

    `ILIKE '%…%'` on `messages.body` has no trigram index. There are also two search endpoints: the legacy `GET /search` in
    `routes/messages.ts:270` and `GET /search/:tab`.
    **Fix:** cursor pagination everywhere, a `pg_trgm` GIN index (or Meilisearch/OpenSearch), and removal of the legacy route.

24. **Smaller items:**
    - **Done** — `GET /audit-log?before=garbage` now answers 400 (zod-checked ISO date).
    - `DELETE /w/:wid` has no re-authentication and no grace period or undo (`:85-90`).
    - **Done** — Socket `typing` derives the workspace from the channel (cached) and drops malformed `channelId` / `parentId` values.
    - Role changes don't refresh socket rooms or emit `workspace.updated` to the target.
    - Presence is per instance (`realtime.ts:317-319`), so with several instances `GET /members` `online` is wrong.

### Web and mobile drift

- Admin pages present on web but missing on mobile: Emoji, Profile fields, Channels table, Notifications policy, AI (partial
  through `AiKeySection`) and Your data/export (`apps/mobile/app/admin/`: audit, data, index, members, policies, presets,
  requests).
- The platform console is web only (fine). The Directory and Files pages exist on both.
- Keyboard-first triage is web only (expected). Swipe actions are mobile only.
- Not on mobile: offline cache, OS share target, biometric lock.

---

<a id="backlog"></a>
## 5. Prioritised backlog

### P0: security fixes and the minimum for credible Slack parity

| # | Item | Implementation sketch |
| --- | --- | --- |
| P0-1 | **Done** — Validate invite channel IDs against what the inviter can see | Done (harden): direct invites use the same "channels you can see" rule as requests (admins: any), and acceptance re-checks the inviter's current access. Tests: `harden.test.ts` P0-1. |
| P0-2 | **Done** — Demoting to guest strips memberships | Done (harden): `PATCH /members/:uid {role:"guest", channelIds}` keeps only the chosen channels, drops socket rooms, audits `keptChannelIds`. Web dialog and mobile sheet pick the channels (none pre-selected; current ones listed first). Tests: P0-2. |
| P0-3 | **Done** — Guest isolation: DMs, member list, search, realtime | Done (harden): `guestDmBlocked` on DM create and post; `/members`, people search, `/profiles(/:uid)` and the subscribe ack filtered to shared conversations; `members:<wid>` / `admins:<wid>` rooms for public channel metadata, presence and `member.updated`. Owner setting "Guests can message anyone" (off). Tests: P0-3 (2). |
| P0-4 | **Done** — Email visibility policy | Done (harden): `showEmailTo` (`everyone` / `members` / `admins`, default `members`), `redactMember` in shared, applied to member lists, search (no email matching without access), role-change responses and realtime member events. Tests: P0-4. |
| P0-5 | **Done** — Require a verified email for domain auto-join and the domain allowlist | Done (harden): `joinable` hides and `join` / invite accept (with a domain allowlist) refuse unconfirmed addresses (`email_unverified`). Tests: P0-5, `api.test.ts` auto-join. |
| P0-6 | **Done** — Workspace-scoped "sign out everywhere" | Done (harden): `workspace_members.sessions_valid_after`, checked in `resolveTenant`, `/workspaces/:wid/access` (`session_ended`) and socket subscribe; the target's sockets get `workspace.access_changed` and leave the rooms. `canActOnMember`: only owners act on admins/owners (also role changes). Tests: P0-6. |
| P0-7 | **Done** — Reserve bot identities | Done (harden): `*.huddle.invalid` rejected at register, email change/confirm, email-link and OAuth; migration 008 creates Brokenbot, revokes bot sessions, clears bot passwords; `botUserId` uses `ON CONFLICT DO NOTHING` and throws rather than claim a human; sessions are refused for `is_bot`. Tests: P0-7 (2). |
| P0-8 | **Done** — Blob deletion for retention, message, user and workspace delete | Done (harden): `storage_gc` outbox filled by `AFTER DELETE` triggers on attachments, custom emoji, avatars and banners; drained in batches every 15 s (skips keys still referenced, retries, logs); `uploads/<wid>` removed on workspace delete; unattached uploads swept after 24 h. Tests: P0-8. |
| P0-9 | **Done** — Soft-delete messages with tombstones, and keep content when a user is deleted | Done (harden): `messages.deleted_at`; a root with replies becomes "This message was deleted." (content, files, reactions, pins removed) and goes when its last reply does; `messages.user_id` is `ON DELETE SET NULL`, serialized as `DELETED_USER_ID` + `authorDeleted` ("Deleted user" on web and mobile). Tests: P0-9. |
| P0-10 | Central rate limiter (Redis), required before the public API — mostly done (scale: the existing limiters, lockouts, API tiers and presence are shared through Redis when `REDIS_URL` is set; abuse limits on sign-up per IP, invites per person and per address (people and clients), invite-token misses per IP, search per person, billing sessions and new workspaces — `lib/ratelimit.ts` `LIMITS`, tests in `ratelimits.test.ts`). Still open: socket events, posting outside the API tiers | A Fastify `onRequest` hook keyed by `(token or user, route tier)`, with tiers modelled on Slack Tier 1–4. Return `429` with `Retry-After`. Cover posting, search, uploads, invites, register and socket events. |
| P0-11 | **Done** — Brute-force limits keyed by account | Done (harden): IP-free per-account buckets for password login, 2FA (verify, disable, recovery codes), email codes and password reset, with a temporary lockout (`account_locked`) and one security email per lockout. In memory per instance, like the existing limiter. Tests: P0-11, `auth.test.ts` rate limits. |
| P0-12 | **Done** — Edits and archived channels follow the same rules as posting | Done (harden): `assertWritable` on edit, react, pin/unpin, channel edits/topic and (non-admin) delete; edits run `checkBroadcast` when they add @channel/@here and never set `broadcast` in DMs or group DMs. Tests: P0-12. |
| P0-13 | **Done** — Streaming uploads, an unattached-upload sweeper and storage quotas | Done (harden + scale): 24-hour unattached-upload sweeper; uploads stream to disk/S3 with the size limit and quota enforced mid-stream (aborted/over-limit uploads are cleaned up), types sniffed from the first bytes, a per-user upload rate limit; `workspaces.storage_bytes` kept by triggers, platform default + per-workspace quota (platform console), usage in Admin. Tests: `scale.test.ts`. |
| P0-14 | **Done** — SAML 2.0 / OIDC SSO, plus SCIM 2.0 provisioning | Done (sso): `sso` sign-in method (platform policy; sessions record the workspace whose IdP signed them in), per-workspace SAML (`@node-saml/node-saml`, signed assertions, audience/Recipient/time/InResponseTo/replay checks, metadata upload) and OIDC (discovery, PKCE + state + nonce, JWKS) connections, DNS-verified domains, enforcement (optional / members with owner break-glass / everyone), JIT provisioning, IdP-MFA trust, test sign-in; SCIM 2.0 `/scim/v2/<wid>` Users + Groups with hashed tokens. Still open: encrypted assertions, single logout, SCIM Bulk, SSO for API tokens. Tests: `sso.test.ts`. |
| P0-15 | **Done** — Owner-only policy keys | Done (harden): `OWNER_ONLY_SETTING_KEYS` (sign-in methods, 2FA, verified email, email domains, auto-join, `showEmailTo`, guest messaging, retention) checked on `PATCH /w/:wid` and presets (only changed values count); export, AI key, channel retention and deletion are owner-only. Web and mobile show them read-only for admins with an "Owners only" mark. Tests: P0-15. |
| P0-16 | **Done** — Public API, apps, webhooks, Events, slash commands and blocks | Done (apps, reconciled with harden in wave4): every `/api/v1` method runs through the real routes, so `loadChannel` (bots see only their conversations, like guests), `canPostInChannel`, guest visibility and `showEmailTo` redaction apply to tokens; app bot users are reserved-domain, password-less and can't hold sessions; per-token tiered limits are separate from per-account lockouts. Tests: `apps.test.ts`, `wave4.test.ts`. |
| P0-17 | **Mostly done** — Complete data exports and Slack import | Done (dataio, reconciled with harden in wave4): background ZIP export in Slack's layout (files, reactions, pins, threads, edits, membership, private channels, optional DMs), owner-only per P0-15 with admins shown a note; deleted messages exported as tombstones and deleted authors as "Deleted user"; ZIPs deleted after `DATAIO_EXPORT_TTL_DAYS` and with the workspace; Slack import for admins, import placeholders can't sign in, unused imported bytes go to storage GC. Still open: custom emoji and the audit log in the archive. Tests: `dataio.test.ts`, `wave4.test.ts`. |
| P0-18 | Huddles | In progress (LiveKit). |

### P1: important for parity and operations

| # | Item | Implementation sketch |
| --- | --- | --- |
| P1-1 | **Done** — Configurable `trustProxy` | Done (harden): `TRUST_PROXY` (false by default; `true`, a hop count, or addresses/CIDRs). docker-compose sets `1` for Caddy; DEPLOY.md covers load balancers. |
| P1-2 | **Done** — Cursor pagination for members, profiles, browse, channel members, saved, activity and search | Done (scale): keyset helper (`lib/scale/paginate.ts`), `?limit=&cursor=` → `nextCursor` on members, profiles, browse, channel members, saved, activity, search tabs, files and the audit log (old callers without `limit` get the old answer); ApiClient `*Page` methods; web load-more / infinite scroll, mobile `onEndReached`. Tests: `scale.test.ts`. |
| P1-3 | **Done** — Better search | Done (scale): `pg_trgm` GIN indexes on message bodies, file names and extracted file text; relevance/newest/oldest sort; legacy `/search` is a shim over the new engine; PDF/DOCX/TXT/MD text extraction in a background job. Not done: a Meilisearch adapter. Tests: `scale.test.ts`. |
| P1-4 | **Done** — Edit history (compliance) | A `message_edits(message_id, body, edited_at)` table, visible to admins and in exports. Optionally show the edit history to everyone. |
| P1-5 | **Done** — Channel managers | A `channel_members.role ('member','manager')`. `canManageChannel` checks for manager. Assign managers from channel details. Transfer on creator deactivation. |
| P1-6 | **Done** — Convert public and private channels, and group DM to private channel | `POST /channels/:cid/convert`, admin-only for private→public. Group DM → private channel creates a new channel and copies history (as Slack does). |
| P1-7 | **Done** — Restrict who can add guests to channels | Done (chan): adding a guest to a channel (members tab, channel creation, group DM conversion) needs an admin, or a channel manager when `whoCanAddGuestsToChannels` is `admins_and_managers` (`guest_needs_admin`). Guest *invites* still follow `whoCanInvite` (with approval requests) and P0-1. Tests: `chan.test.ts`. |
| P1-8 | **Done** — Single-channel guests | Done (chan): `workspace_members.guest_kind` / `invites.guest_kind`, one-channel limit in `addChannelMembers` (`single_channel_guest`), `PUT /members/:uid/guest-kind` for admins; shown in member lists and Admin → Members on web and mobile. Tests: `chan.test.ts`. |
| P1-9 | Audit Logs API, audit export and anomaly events | Mostly done (scale): `GET /api/v1/audit.logs` for tokens with the owner-granted `auditlogs:read` scope (cursor, action, date filters), CSV/JSON export for owners and platform admins (exports are audited). Still open: anomaly events (new country, mass download) and audit entries for admin file downloads. |
| P1-10 | **Done** — Legal holds | Done (scale): `legal_holds` (people, channels, date window); DB triggers keep immutable copies of edits, deletions (incl. retention of other rows, channel/user deletion) with pinned file bytes; retention skips held rows; workspace deletion blocked; owner UI (Admin → Legal holds), JSON export, release; audited. Tests: `scale.test.ts`. |
| P1-11 | Channel bookmarks / tabs | A `channel_bookmarks(channel_id, title, url, emoji, position)` table, shown on the channel header bar on web and mobile. It's a natural place for canvases and lists later. |
| P1-12 | Mobile admin parity and export | Port the Emoji, Profile fields, Channels and Notifications admin pages. Add export download through a signed URL. |
| P1-13 | **Mostly done** — Keyboard shortcut parity | Done (chan): Cmd/Ctrl+Shift+A/T/M/K, Alt(+Shift)+Up/Down, F6, Cmd/Ctrl+Shift+\\, one `SHORTCUTS` registry used by the help dialog. Cmd/Ctrl+[ ] (history) and Cmd/Ctrl+Shift+L (browse channels) added. Still open: Cmd/Ctrl+N (browser-reserved on the web), focused-message keys. Original sketch: add Cmd/Ctrl+Shift+A/T/M/K, Alt+Up/Down (and Alt+Shift+Up/Down for unread), Cmd/Ctrl+[ ], Cmd/Ctrl+N, Cmd/Ctrl+Shift+L, Cmd/Ctrl+F in conversation, and focused-message keys (E/R/T/P/A/M/Del). Move them into a single registry that the help modal also uses. |
| P1-14 | **Done** — "All unreads" view | `GET /unreads` groups unread channel messages by channel, with "mark channel read". Web and mobile. |
| P1-15 | Session policy | Workspace settings for session lifetime and idle timeout, plus "sign out on mobile after N days". Enforce them in `authenticateToken` and `resolveTenant`. |
| P1-16 | MCP server, Workflow Builder, canvases, polls | In progress. MCP should mirror Slack's RTS scopes: public, private, DM and group DM separately. |
| P1-17 | Socket Mode-style app connections | Apps open an outbound WebSocket authenticated with an app-level token and receive Events and interactivity over it. Suits self-hosted bots behind NAT. |
| P1-18 | Socket room hygiene on role change — `typing` part done | Emit `workspace.updated` to the target, re-evaluate rooms. Done: `typing` relays the channel's own workspace (never the client's) and only well-formed thread ids, from sockets in the channel room. |

### P2: differentiation and long tail

| # | Item | Implementation sketch |
| --- | --- | --- |
| P2-1 | Lists | `lists`, `list_columns` and `list_items` tables with typed columns, table and board views, item comment threads and CSV import. Link from channel bookmarks. |
| P2-2 | Clips (async audio and video) | Record with MediaRecorder or expo-camera, upload as an attachment with a `clip` kind, transcribe with Whisper or Claude, and make the transcript searchable. |
| P2-3 | AI expansion | Search answers (RAG over visible messages), huddle notes, translation, "explain", writing help, and a Brokenbot agent that is an MCP client. All respect `loadChannel` visibility and per-workspace AI limits. |
| P2-4 | Agent and AI steps in workflows | After Workflow Builder lands: "Ask Brokenbot / agent" steps and event-triggered agent tasks. |
| P2-5 | Enterprise org (multi-workspace) | An `organizations` table above workspaces, with org-level policies, org-wide channels shared into workspaces, and org admins. |
| P2-6 | Shared channels with other Broken servers or orgs (Slack Connect) | Signed server-to-server federation for channel events, external-member approval and per-org DLP hooks. Start with same-server cross-workspace sharing. |
| P2-7 | DLP, EKM, data residency, information barriers | DLP: regex and ML scanners on post/edit/upload with block, warn or redact. EKM: per-workspace envelope keys for message and file encryption through a KMS plugin. Barriers: pairs of groups that can't share channels or DMs. |
| P2-8 | i18n | Extract strings in web and mobile (`i18next` / `expo-localization`). Localize emails. Per-user locale. |
| P2-9 | Accessibility pass | Message-list roving focus, `aria-live` for new messages, font-size setting, high-contrast theme, underlined links, and Dynamic Type on mobile. |
| P2-10 | Mobile offline cache and send queue, share extension, biometric lock | SQLite message cache, an outbox with retry, an iOS/Android share target that uploads into a chosen conversation, and `expo-local-authentication`. |
| P2-11 | External storage and scanning | An S3/GCS adapter behind `storage`, presigned downloads, and a ClamAV scan hook before attach. |
| P2-12 | Analytics | Per-member and per-channel activity, CSV export, and retention of daily aggregates. |
| P2-13 | Emoji skin tones, aliases and packs; custom Brokenbot responses; channel templates | Small features with a large perceived effect on parity. |
| P2-14 | Avatar and icon URL hardening | Accept only server-hosted paths, or proxy through the unfurl image fetcher. |
| P2-15 | Workspace deletion safety | Re-authentication or 2FA, a 7-day soft-delete with undo, and email to every owner. |
