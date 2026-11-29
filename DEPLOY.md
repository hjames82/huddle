# Installing Huddle with Docker

The same `docker-compose.yml` runs Huddle on your own computer and on a DigitalOcean Droplet.
Only the `.env` file changes between them.

```
            ┌──────────── your machine / Droplet ─────────────┐
 browser ──▶│ web (Caddy)  :8080 local · :80/:443 with domain │
 mobile  ──▶│   ├─ /            → web app (static files)      │
            │   └─ /api, /socket.io → server (Node) :4000     │
            │                         └─ db (Postgres 16)      │
            └──────────────────────────────────────────────────┘
 Data lives in Docker volumes: pgdata (database), uploads (files), caddy_data (HTTPS certificates)
```

Only the `web` container is published to the outside. The database and the API are reachable
only inside Docker's private network.

---

## 1. Install on your local machine

**You need:** Docker Desktop (Mac or Windows) or Docker Engine with Compose v2 (Linux), and
about 2 GB of free RAM for the first build.

```bash
git clone https://github.com/hjames82/huddle.git && cd huddle
```

```bash
./scripts/setup.sh
```

The setup script:
1. creates `.env` with random database and sign-in secrets (it never overwrites an existing one);
2. builds the images and starts everything in the background;
3. waits until the server is healthy, then prints the address.

Open **http://localhost:8080**, create your account, then create your workspace. The first
person to create a workspace becomes its owner.

**Windows:** run the script from Git Bash or WSL. Or do it by hand: copy `.env.example` to `.env`,
replace both `change-me` values with long random strings, then run `docker compose up -d --build`.

**Port 8080 already in use?** Change `HTTP_PORT` in `.env`, then run `docker compose up -d`.

### Optional demo data
```bash
./scripts/seed-demo.sh
```
This adds an "Acme Inc" workspace. Sign in as `ada@acme.test` / `password123`.

### Using the mobile app against your local install
Your phone must be on the same Wi-Fi. In `apps/mobile/.env`, set
`EXPO_PUBLIC_API_URL=http://<your computer's LAN IP>:8080`, then run `pnpm dev:mobile`.
`apps/mobile/README.md` has the details.

---

## 2. Everyday commands (run inside the `huddle` folder)

| Task | Command |
| --- | --- |
| Status | `docker compose ps` |
| Logs (live) | `docker compose logs -f server` (or `web`, `db`) |
| Stop | `docker compose stop` |
| Start again | `docker compose up -d` |
| Update after `git pull` | `docker compose up -d --build` (database migrations run automatically) |
| Back up | `./scripts/backup.sh` → `backups/<timestamp>/` (database + uploaded files) |
| Restore | `./scripts/restore.sh backups/<timestamp>` (replaces current data; asks first) |
| Remove everything, **including data** | `docker compose down -v` |

`docker compose down` without `-v` keeps all your data.

---

## 3. Move to DigitalOcean

### Option A — a single Droplet (recommended to start)

This setup runs on one server.

1. **Create a Droplet.**
   - Choose Ubuntu 24.04 LTS, Basic plan, **2 GB RAM or more**. The web build can run out of memory on 1 GB.
   - Pick the "Docker" 1-Click image from the Marketplace, or install Docker afterwards with:
     ```bash
     curl -fsSL https://get.docker.com | sh
     ```
   - Add your SSH key.
2. **Point a domain at it.** Create an `A` record, e.g. `chat.yourcompany.com`, with the Droplet's IP.
   Wait until `ping chat.yourcompany.com` shows that IP.
3. **Open the firewall.** In Networking → Firewalls (or with `ufw`), allow **22, 80 and 443** only.
4. **Install Huddle:**
   ```bash
   ssh root@<droplet-ip>
   ```
   ```bash
   git clone https://github.com/hjames82/huddle.git && cd huddle
   ```
   ```bash
   ./scripts/setup.sh chat.yourcompany.com
   ```
   With a domain, the script serves on ports 80/443. Caddy gets a Let's Encrypt certificate
   automatically on first start and renews it on its own.
5. Open **https://chat.yourcompany.com**.
6. **Mobile app:** set `EXPO_PUBLIC_API_URL=https://chat.yourcompany.com` and build with EAS
   (see `apps/mobile/README.md`).

**Moving your local data across:**
1. Run `./scripts/backup.sh` locally.
2. Copy the folder up with `scp -r backups/<timestamp> root@<ip>:huddle/backups/`.
3. Run `./scripts/restore.sh backups/<timestamp>` on the Droplet.
4. Keep the same `JWT_SECRET` if you want existing sign-ins to keep working. Otherwise people just sign in again.

**Backups on the Droplet:**
- Turn on DigitalOcean's weekly Droplet backups.
- Also add a nightly cron job that runs `scripts/backup.sh`. For example, in `crontab -e`:
  ```
  15 3 * * * cd /root/huddle && ./scripts/backup.sh && find backups -mindepth 1 -maxdepth 1 -mtime +14 -exec rm -rf {} +
  ```
- Copy the backups off the server from time to time, e.g. to DigitalOcean Spaces with `s3cmd`.

### Option B — managed services, as you grow

| Need | DigitalOcean product | Change |
| --- | --- | --- |
| Hands-off database, automatic backups, failover | Managed PostgreSQL | Set the server's `DATABASE_URL` to the managed connection string (with `?sslmode=require`) and delete the `db` service from the compose file. |
| More than one API server | Managed Redis/Valkey + a Load Balancer | Set `REDIS_URL`; realtime events then reach every server instance. Run several Droplets behind the Load Balancer. |
| File storage that isn't tied to one Droplet | Spaces (S3-compatible) | Replace `apps/server/src/lib/storage.ts` with an S3 client. Storage keys are already namespaced per workspace. |
| No servers to manage | App Platform | Deploy `apps/server/Dockerfile` as a service and the web build as a static site. Needs Managed PostgreSQL and Spaces, because App Platform disks are temporary. |

---

## 4. Email, Google sign-in and account security

Everything here is optional. Without it Huddle works the same, emails are printed to the
server log (`docker compose logs server`), and the "Continue with Google" button is hidden.

### Email

Huddle sends invites (when you invite someone by email), password-reset links, email
confirmation links, security notices and missed-activity emails (see section 5).

**Brevo (recommended).** Huddle sends through Brevo's HTTPS API, which also works on DigitalOcean
(Droplets block outgoing SMTP ports by default).
1. In Brevo: **Senders, Domains & Dedicated IPs → Domains**, add your domain and the DNS records Brevo
   shows (DKIM, DMARC), then add the sender address you'll use.
2. **SMTP & API → API keys → Generate a new API key.**
3. In `.env` on the machine that runs Huddle (never commit it):

   | Setting | Example |
   | --- | --- |
   | `BREVO_API_KEY` | `xkeysib-…` |
   | `MAIL_FROM` | `Huddle <no-reply@chat.yourcompany.com>` (must be a verified Brevo sender) |

4. Run `docker compose up -d`. Check delivery in Brevo under **Transactional → Logs**.

`BREVO_API_KEY` takes precedence over `SMTP_URL`. Locally, leave `BREVO_API_KEY` empty to keep
every email in the Mailpit test inbox; set it only when you want real emails to go out.

**Any other provider (SMTP).** Set `SMTP_URL` instead, e.g. `smtp://USER:PASSWORD@smtp.example.com:587`
(STARTTLS) or `smtps://USER:PASSWORD@smtp.example.com:465`; URL-encode special characters in the
password (`@` becomes `%40`). After changing `.env`, run `docker compose up -d`.

**Trying it locally with Mailpit** (a fake inbox; nothing leaves your computer):
1. Start it: `docker compose --profile mail up -d`
2. In `.env`, set `SMTP_URL=smtp://mailpit:1025`, then run `docker compose up -d` again.
3. Open **http://localhost:8025**. Every email Huddle sends shows up there.

Running the server outside Docker (`pnpm dev:server`)? Start Mailpit the same way, publish its SMTP port
with `docker run -p 1025:1025 -p 8025:8025 axllent/mailpit`, and use `SMTP_URL=smtp://localhost:1025`.

**On DigitalOcean:** use Brevo (above). If you use SMTP instead, pick a provider that offers port 587/465
or 2525, because Droplets block outgoing SMTP on port 25.

### Google sign-in

1. Open the [Google Cloud console](https://console.cloud.google.com/) and create (or pick) a project.
2. **APIs & Services → OAuth consent screen:** choose *External* (or *Internal* for a Google Workspace
   that only your company uses), fill in the app name and support email. The scopes needed are only
   `openid`, `email` and `profile`.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**, type *Web application*.
4. Under **Authorized redirect URIs** add your server's callback:
   - DigitalOcean: `https://chat.yourcompany.com/api/auth/google/callback`
   - Local Docker: `http://localhost:8080/api/auth/google/callback`
   - Dev server: `http://localhost:4000/api/auth/google/callback`
5. Copy the client ID and secret into `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then run
   `docker compose up -d`. The button appears on the sign-in page.

The redirect URI is built from `APP_URL` in Docker (web and API share one address). If your API lives
somewhere else, set `API_PUBLIC_URL` to its public address. The mobile app uses the same web client:
it opens Google in a browser sheet and comes back through the `huddle://auth` link. While testing in
Expo Go, add `MOBILE_AUTH_REDIRECTS=huddle://,exp://` to `.env`.

Google accounts are matched by Google id, then by email: signing in with Google for an email that
already has a Huddle account links the two. Huddle only accepts Google accounts whose email Google has
verified.

### Sessions, two-factor authentication and policies

- Every sign-in is a session you can see in **Profile → Account & security** (web) or
  **You → Account & security** (mobile). Signing out, "Sign out all other devices", changing your
  password, and resetting it by email all revoke sessions immediately, including live connections.
  Admins can sign a member out everywhere from **Admin → Members**.
- Two-factor authentication works with any authenticator app (TOTP). People get 10 single-use recovery codes.
- **Admin → Policies → Security & sign-up** lets you choose the allowed sign-in methods (email &
  password, Google), require two-factor authentication, and require a confirmed email to join. Every
  change, and every 2FA or password change by a member, is recorded in the audit log.
- Sign-in, password reset and 2FA attempts are rate-limited per IP address and account. The counters
  are kept in memory, which is right for one server. If you run several API servers behind a load
  balancer, each counts separately; move the counters to Redis (`apps/server/src/lib/ratelimit.ts`).
- Moving to a new `JWT_SECRET` signs everyone out (it also protects stored 2FA secrets, so people
  with 2FA would need to set it up again). Keep the same `JWT_SECRET` when you move servers.

---

## 5. Notifications

Huddle notifies people about DMs, @mentions, @user-group mentions, @channel/@here, their
highlight keywords and replies in threads they follow — according to each person's
**Notification preferences** (global level, per-conversation overrides, Do Not Disturb and
notification schedule). One decision engine on the server drives every channel below.

| Channel | Works out of the box? | What you configure for production |
| --- | --- | --- |
| In-app / desktop (browser tab open) | Yes | Nothing. People allow notifications in their browser. |
| Browser push (no tab open) | Yes, on `localhost` and HTTPS | Nothing required. Keys are generated on first start and stored in the database. Optional: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (`npx web-push generate-vapid-keys`) and `VAPID_SUBJECT` (`mailto:you@example.com`). Browsers only allow push over **HTTPS**. |
| Mobile push (app closed) | Needs a build with an EAS project id | See *Mobile push* below. |
| Missed-activity email | Logged to the server console until email is set up | Configure outgoing email (`BREVO_API_KEY`, see section 4 → *Email*). Until then, emails are only printed by `docker compose logs server`. |

**Mobile push (Expo).** The server sends through Expo's push service
(`https://exp.host/--/api/v2/push/send`) — no server-side credentials are needed, and nothing is
sent until a phone registers. The app needs an EAS project id to get a push token:
1. `cd apps/mobile && npx eas init` (free Expo account) — it prints the project id.
2. Put it in `apps/mobile/.env` as `EXPO_PUBLIC_EAS_PROJECT_ID=<id>` (or in `app.json` under
   `expo.extra.eas.projectId`), then build with `eas build`.
3. iOS: `eas credentials` sets up the APNs key. Android: upload your FCM V1 service-account key in
   expo.dev → Project → Credentials.
4. Optional: if you enable *Enhanced push security* in Expo, set `EXPO_ACCESS_TOKEN` on the server.
Invalid tokens are removed automatically (from Expo's tickets, and from receipts checked ~15
minutes later). Phones aren't pushed while the app is open in the foreground, and nobody is pushed
about a conversation they're looking at on any device.

**Email.** Each person picks: after 15 minutes away (default), after an hour, once a day, or never.
They get one email listing their unread DMs and mentions, at most once per window, never during Do
Not Disturb, and every email has a one-click "turn these emails off" link (signed, no sign-in
needed). `APP_URL` must be the address people use, because email links point there.

**Workspace defaults (Admin → Policies → Notifications).** The level new members start with, the
size from which a channel counts as *large* (posting @channel/@here there asks for confirmation),
and whether only admins may use @channel/@here in large channels.

To never contact any push service (e.g. an air-gapped install), set `PUSH_DISABLED=1`.

## 6. Today and AI summaries

**Today** (the first thing people see when they open a workspace) lists everything waiting for
them — unread DMs, @mentions, new replies in threads they follow, and reminders that went off —
with Done, Snooze and Undo. It needs no configuration.

**AI summaries** add a *Summarize* button to channels and threads and *Catch me up* on Today. They
use Claude (`claude-opus-5-5`) through Anthropic's API and are **off until you add a key**:

1. Create an API key at https://platform.claude.com (Settings → API keys).
2. Put it in `.env` as `ANTHROPIC_API_KEY=sk-ant-…` and run `docker compose up -d` again.
3. Admins can switch summaries off per workspace in **Admin → Policies → Features → AI summaries**.

What is sent: only messages the person asking can already see (author names, channel names and
text; never files), wrapped as untrusted data with instructions not to follow anything inside it.
At most the latest 300 messages / ~60,000 characters go into one summary, and the summary says
when older messages were left out. Each person can ask for 20 summaries an hour
(`AI_SUMMARIES_PER_HOUR`); asking again for the same messages within a few minutes is served from a
cache and costs nothing.

**Cost.** Summaries run at low effort. A typical channel catch-up (a few dozen messages) is a few
thousand input tokens and a few hundred output tokens — roughly $0.01–0.03 at $4 / $20 per million
input / output tokens; a full 300-message catch-up is about $0.10. With the default limit the most
one person can spend is about $2 an hour. Watch usage, and set a monthly spend limit, in the Claude
Console. If the key is wrong or the API is unavailable, people see a friendly error and nothing else
is affected.

---

## 6. GIFs (GIPHY)

GIF search (the **GIF** button in the composer and the `/giphy cats` command) is powered by GIPHY and
appears only when the server has a GIPHY API key. The key stays on the server: apps search through
Huddle's own `/api/w/:wid/gifs/*` proxy, so it is never sent to a browser or phone.

1. Go to **https://developers.giphy.com**, sign in (free) and choose **Create an App → API**.
2. Give it a name and description, accept the terms and copy the **API key**.
3. In `.env`, set `GIPHY_API_KEY=<your key>` and run `docker compose up -d`.

Workspace admins choose whether GIFs are allowed and the content rating (G, PG, PG-13 or R; default PG)
in **Admin → Policies → Messaging**. GIFs are attributed "Powered by GIPHY" as GIPHY's terms require, and
messages may only contain GIFs hosted on GIPHY's own media servers. A free key's limits are generous
for a team; results are cached for a few minutes and each person is rate-limited, so a busy workspace
stays well within them.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `Set POSTGRES_PASSWORD in .env` | `.env` is missing. Run `./scripts/setup.sh`, or copy it from `.env.example`. |
| Site loads but you can't sign in | Check `docker compose logs server`. The server must show as healthy in `docker compose ps`. |
| HTTPS certificate isn't issued on the Droplet | DNS must already point at the Droplet, and ports 80 and 443 must be open. Look at `docker compose logs web`. |
| Invite links point to the wrong address | Set `APP_URL` in `.env` to the address people use, then run `docker compose up -d`. |
| Build gets killed on a small Droplet | Use 2 GB RAM, add swap, or build the images elsewhere and push them to DigitalOcean Container Registry. |
| Emails don't arrive | Check `docker compose logs server` for `[mail]` lines. Without `BREVO_API_KEY` or `SMTP_URL`, emails are only printed there. With Brevo, failures appear as `[mail] could not send … (HTTP 401/400)` lines — 401 means a wrong key, 400 usually an unverified `MAIL_FROM` sender. With a provider, check its sending logs and your SPF/DKIM records. |
| Google says `redirect_uri_mismatch` | The redirect URI in the Google console must be exactly `<APP_URL>/api/auth/google/callback` (or `<API_PUBLIC_URL>/…`). |
| Browser push toggle is greyed out | Browsers only allow push on HTTPS (or `localhost`). Use a domain with HTTPS. |
| Phones don't get push notifications | The app build needs `EXPO_PUBLIC_EAS_PROJECT_ID` and push credentials (see section 5, *Notifications*). Expo Go on Android can't receive push. |
| Changed the database password in `.env` after the first start | Postgres keeps the original password in its volume. Change it back, or update it inside Postgres. |
