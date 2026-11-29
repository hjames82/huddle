# Workflow Builder

Automate routine work without code: welcome people who join a channel, collect requests with a
form, ask someone to approve, post a daily standup, or connect Huddle to other tools (Zapier, Make,
n8n, your own scripts) with webhooks in and HTTP requests out.

- **Web**: More → **Workflows** (`/w/:wid/workflows`), ⚡ in a channel’s header and in the composer, **Admin → Workflows**.
- **Mobile**: You → **Workflows** (forms waiting for you, shortcuts, your workflows), ⚡ in a channel’s header, and “Fill out” buttons in messages. Building is web-only.

## 1. Concepts

A **workflow** = one **trigger** + an ordered list of **steps**. *If / else* and *Ask for approval*
steps hold two nested lists (“Then / Otherwise”, “If approved / If denied”).

- **Draft and versions.** You edit a draft (saved automatically). **Publish** snapshots it as
  version *n*; runs always use the version they started with, so editing never breaks a run in
  flight. “Unpublished changes” shows when the draft differs.
- **Owner and collaborators.** The creator owns it; the owner (or an admin) adds collaborators
  (members, not guests), who can edit, test, publish and see run history. Lists: *Yours*,
  *Shared with you*, *In this workspace* (published shortcuts you can use).
- **Who it runs as.** A published workflow acts with the permissions of the person who last
  published it — never more. Each step that touches a channel first checks that this person can do
  it (sees the channel, is in it or may join it, the posting policy, not archived); channel ids that
  come from variables are checked when the run gets there. If the publisher leaves the workspace or
  the channel, those steps fail. Test runs run the draft as you.
- **Identity.** Messages come from the workspace’s built-in **Workflows** bot, shown with the
  workflow’s name and emoji. It joins the channels the workflow is added to. (It’s a hidden system
  app: not listed in Apps or Admin → Apps and not manageable there.)
- **Channels.** Channel triggers fire, and shortcuts are offered in ⚡, only in channels the workflow
  is **added to**. Publishing adds it to its trigger’s channel; add more in the workflow’s Settings
  (you must be in the channel).
- **Who can build.** `whoCanCreateWorkflows` (Everyone / Admins only, Admin → Workflows). Guests never
  build. Anyone who can see a channel can run its shortcuts.

## 2. Triggers

| Trigger | Fires when | Variables (`{{trigger.…}}`) |
| --- | --- | --- |
| **Shortcut** | Someone picks it from ⚡ Workflows in a channel (optionally only one channel) | `user`, `channel` |
| **Someone joins a channel** | A person joins or is added to the channel | `user`, `channel`, `inviter` |
| **Emoji reaction** | A chosen emoji is added to a message in the channel | `user`, `channel`, `emoji`, `message`, `messageText`, `messageAuthor` |
| **Message matches** | A new message in the channel contains / starts with / equals a keyword, or matches a regular expression | `user`, `channel`, `message`, `text` |
| **Schedule** | Daily, weekdays, weekly (a weekday) or monthly (a day; 31 = last day) at HH:MM in the workspace’s workflow time zone (Admin → Workflows) or the trigger’s own | `date` (local YYYY-MM-DD), `time` (ISO) |
| **Webhook** | Something POSTs JSON to the workflow’s secret URL | each declared variable |
| **Event** | Any Events API event (channel created, file shared, pin added, member left, user changed…) via `onAppEvent`; channel events only in channels it’s added to (public channel creation everywhere) | `type`, `user`, `channel`, `event` (the raw event) |

**Regexes are safe.** Patterns are limited to 200 characters, nested repeats such as `(a+)+` and
back-references are refused when publishing, and each match runs in a VM with a 50 ms limit on the
first 4,000 characters of the message (a match that times out counts as no match).

**Loop protection.** A workflow never triggers itself from its own messages or actions (in-process
run context + the `workflow_messages` table). Workflows triggered by other workflows’ actions may
chain at most `WORKFLOW_LIMITS.maxDepth` (3) levels deep, so two workflows can’t ping-pong forever.

## 3. Steps

| Step | Does | Outputs (`{{steps.<id>.…}}`) |
| --- | --- | --- |
| Send a message to a channel | Posts (optionally as a thread reply) | `message` |
| Send a direct message | DMs a person from the Workflows bot | `message` |
| Open a form | **One person** (default: who triggered it): the run waits for their answers. The shortcut user sees it right away; anyone else gets a DM with **Fill out**. **Anyone in a channel**: a message with a button is posted; everyone can answer (once, editable); doesn’t block | each question’s id, `submitter` (person forms) |
| Add a person to a channel | Invites someone | `added` |
| Create a reminder | Reminds someone in N minutes / hours / days | `remindAt` |
| Add a reaction | Reacts to a message (e.g. `{{trigger.message}}`) | — |
| Update the channel topic | | — |
| Create an “Action needed” item | Posts a message tagged *Action needed* assigned to people, with an optional due date (the actions feature: “Assigned to me”, Today) | `message` |
| Send an HTTP request | GET/POST/PUT/PATCH/DELETE, headers, JSON body template | `status`, `ok`, `body` (parsed JSON: `{{steps.call.body.ticket.id}}`), `text` |
| If / else | Compares a value: is, is not, contains, does not contain, greater/less than (numbers compare as numbers), is (not) empty | `result` |
| Wait | 1 minute … 30 days (durable) | — |
| Ask for approval | DMs the approver **Approve / Deny** buttons; only they can decide, once; the message updates with the decision | `decision` (`approved`/`denied`), `decidedBy` |

Form questions: short answer, paragraph, pick one, pick several, person, channel, date, number;
required, min/max for numbers. Answers are validated in the client and again on the server (people
must be members; channels must be visible to whoever answers). Responses can be posted to a
channel, or (channel forms) in the form’s thread.

*Add a row to a List* (📋): pick a List you can edit and fill in each column with text or variables (select columns take the option’s label, checkboxes yes/no, dates YYYY-MM-DD, person columns a person variable). The row is added as the publisher through the Lists API, so their edit permission applies; the step outputs the new row’s id.

### Variables

Type `{{` paths or use **+ Variable** next to any text box; the picker only offers what’s available
at that step (trigger values and outputs of steps that certainly ran before it). In messages, people
render as @mentions and channels as links; elsewhere (ids, URLs, headers) the raw value is used;
in HTTP bodies values are JSON-escaped. Unknown paths render empty, and publishing refuses
variables that aren’t available yet.

## 4. Data in: webhook trigger (Zapier, Make, n8n, scripts)

1. Create a workflow with **From a webhook** (or the *Forward a webhook to a channel* template) and
   declare its variables: name + type (text, number, true/false, person — by user id **or email**) +
   required.
2. **Publish.** The URL is shown **once** (`…/api/workflows/hooks/hdwf_…`); it’s stored hashed.
   **Make a new URL** in the trigger panel replaces it (the old one stops working).
3. POST JSON:

```bash
curl -X POST -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: deploy-512' \
  -d '{"title":"Deploy #512 finished","url":"https://ci.example.com/runs/512"}' \
  https://chat.example.com/api/workflows/hooks/hdwf_…
# 202 {"ok":true,"runId":"…","duplicate":false}
```

Responses: `202` started (`duplicate: true` when the `Idempotency-Key` was seen before), `400
invalid_payload` with `errors: ["title is required", "count must be a number"]` (extra keys are
ignored), `404` unknown/disabled URL, `429` more than 30 runs in a minute (`Retry-After: 60`).

- **Zapier**: action *Webhooks by Zapier → POST*, URL = the workflow URL, *Payload type* `json`, map
  fields to your variable names.
- **Make**: module *HTTP → Make a request*, method POST, body type *Raw*, content type JSON.
- **n8n**: *HTTP Request* node, POST, *Send Body* → JSON.

## 5. Data out: HTTP request step

Call a Zapier/Make/n8n “catch hook”, a ticketing API, or your own service:

- URL, headers and body are templates. Body must be valid JSON once variables are filled in.
- **Secret headers** (e.g. `Authorization: Bearer …`): tick *Secret*. The value is encrypted at rest
  (AES-256-GCM, `lib/secrets.ts`, bound to workflow + step + header), **write-only** (the builder and
  the API only ever say a value is stored), never in run logs, and sent only by that step.
- **SSRF protection** (same guard as link previews and the Events API): http(s) only, standard ports,
  no credentials in URLs, our own DNS resolution with every address checked against private,
  loopback, link-local, CGNAT and metadata ranges, connection to exactly the vetted address (no DNS
  rebinding), no redirects, 10 s timeout, 256 KB response cap. `APP_URL_ALLOW_HOSTS=host1,host2`
  lifts the address check for named hosts (self-hosted integrations on a private network).
- **Retries**: network errors, timeouts, `429` and `5xx` are retried after 30 s and 2 min
  (3 attempts); other non-2xx fail the step at once. A failed run can be **retried from the failed
  step** in Run history (finished steps aren’t repeated).
- The reply’s JSON is available to later steps: `{{steps.<id>.body.some.field}}`, plus `status`, `ok`, `text`.

## 6. The engine

- **Durable queue on Postgres.** Each run is a `workflow_runs` row holding its definition snapshot,
  variables (`context`) and an execution stack (`[{path, index}]` into the step tree). Runners claim
  due rows with `FOR UPDATE SKIP LOCKED` and a 2-minute lease (`locked_until`), so any number of server
  instances can work the queue and a crashed instance’s runs are picked up when the lease expires.
  State is saved after every step.
- **Idempotent steps.** Every step’s result is stored in `workflow_run_steps` (unique per run + step);
  a step that already succeeded is never executed again for that run. Messages a run posts are
  recorded per step, so a retried step doesn’t post twice.
- **Waiting.** Delays and HTTP retries set `resume_at` (they survive restarts); forms and approvals
  wait for a person, whose answer re-queues the run. The 15-second background job
  (`runWorkflowJobs`: due schedules, then due runs) and an in-process kick after each trigger drive it.
- **Limits** (`WORKFLOW_LIMITS` in `shared/src/workflows.ts`): 40 steps per workflow, 60 executed
  steps per run, 30 runs per minute per workflow (webhooks get 429; other triggers are dropped),
  chain depth 3, delays ≤ 30 days, 20 questions per form, 500 workflows per workspace.
- **Schedules** are timezone-aware (DST included): `next_run_at` is computed with `nextScheduleRun`
  when publishing / turning on, and after each fire; a fire is deduplicated by `schedule:<time>`.

## 7. Run history

Each workflow’s **Run history** lists runs (status, who/what started it, duration, error; test runs
tagged) live over Socket.IO (`workflow.run`, sent to the owner, collaborators and whoever started
the run). **Steps** opens a run: trigger data, then every step with status, attempts, duration,
error and output. Failed runs: **Retry from failed step**; queued/waiting runs: **Cancel run**.

## 8. Admin

**Admin → Workflows**: every workflow with owner, trigger, last run and failures in the last 7 days;
**Turn off** (stops triggers and schedules, cancels waiting runs; only an admin can allow it again);
who can build workflows; the time zone for schedules.

Audit log: `workflow.created`, `workflow.published`, `workflow.enabled|disabled`,
`workflow.admin_disabled|admin_enabled`, `workflow.deleted`, `workflow.webhook_regenerated`,
`workflow.collaborators_changed`, `workflow.channel_added`.

## 9. API

All under `/api/w/:wid` (session auth): `GET/POST /workflows`, `GET/PATCH/DELETE /workflows/:id`,
`GET /workflows/:id/problems`, `POST /workflows/:id/publish|enabled|webhook|test|run`,
`PUT /workflows/:id/collaborators`, `POST/DELETE /workflows/:id/channels[/:cid]`,
`GET /workflows/shortcuts?channelId=`, `GET /workflows/:id/runs`, `GET /workflows/runs/:rid`,
`POST /workflows/runs/:rid/retry|cancel`, `GET /workflows/forms`, `GET/POST /workflows/forms/:rid/:sid`,
`GET /admin/workflows`, `PATCH /admin/workflows/:id`. Public: `POST /api/workflows/hooks/:token`.
Typed client methods are in `ApiClient` (`// ---- workflows`).

## 10. Code map

| Piece | Where |
| --- | --- |
| Types, templates, validation, variables, schedules, permissions | `packages/shared/src/workflows.ts` |
| Routes | `apps/server/src/routes/workflows.ts` |
| Engine (queue, leases, stack, resume, retry) | `apps/server/src/lib/workflows/engine.ts` |
| Steps (publisher checks, posting as the workflow) | `lib/workflows/steps.ts` |
| Triggers (onAppEvent, regex VM, schedules, webhook schema) | `lib/workflows/triggers.ts` |
| Forms & approvals (buttons via `registerInternalActionHandler` in `lib/apps/interact.ts`) | `lib/workflows/interactions.ts` |
| Workflows bot (hidden system app) | `lib/workflows/bot.ts` |
| HTTP step (SSRF-guarded) / secret headers | `lib/workflows/http.ts`, `lib/workflows/secrets.ts` |
| Tables | `migrations/009_workflows.sql`: `workflows`, `workflow_versions`, `workflow_collaborators`, `workflow_channels`, `workflow_secrets`, `workflow_runs`, `workflow_run_steps`, `workflow_messages`, `workflow_form_responses`, `apps.system_kind` |
| Web | `apps/web/src/pages/workflows/*`, `components/workflows/*`, `pages/admin/WorkflowsAdmin.tsx`, `styles/workflows.css` |
| Mobile | `apps/mobile/app/workflows.tsx`, `app/workflow-form.tsx`, `src/workflows.tsx` |

## 11. Known limits

- Members who join a *default* channel by joining the workspace (invite / sign-up) don’t fire
  “Someone joins a channel” — only joins and adds through the channel routes publish that event.
- Rate-limit counting is in the database (multi-instance safe); the in-process “kick” is per instance
  (other instances pick work up within 15 s).
- Changing the workspace’s workflow time zone takes effect after each schedule’s next (already computed) fire.
- Channel forms stay open while their run exists; there is no closing date yet.
- Approval and form prompt messages are updated by the Workflows bot through the normal edit route,
  so a workspace that forbids editing messages keeps the original buttons (the decision still counts once).

## Security rules (wave5)

- The **Workflows** bot follows the built-in bot rules: an address on the reserved `bots.huddle.invalid`
  domain, no password, never a session, created with a lock (never by claiming an existing account).
- Runs act as the **publisher**: if they're deactivated or removed from the workspace, their account is
  disabled, or the workspace is suspended, runs fail with “The person this workflow runs as is no longer
  an active member of the workspace”. Like API tokens, a per-workspace “sign out everywhere” doesn't stop
  their workflows (unpublish or have an admin disable the workflow instead).
- Channels follow the publisher's access (archived channels refuse posts); a guest publisher only
  reaches people they share a conversation with; deleted accounts can't be targeted.
- Joining the workspace (invite or verified domain) counts as joining its default channels for the
  “someone joins a channel” trigger and the Events API `member_joined_channel`.
