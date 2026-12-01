# Installing Broken with Docker

The same `docker-compose.yml` runs Broken on your own computer and on a DigitalOcean Droplet.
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
person to create a workspace becomes its owner. To run the whole server from the browser (email,
GIF and Google keys, every workspace and account), make yourself a **platform admin** — see
[Platform admin console](#7-platform-admin-console).

**Windows:** run the script from Git Bash or WSL. Or do it by hand: copy `.env.example` to `.env`,
replace both `change-me` values with long random strings, then run `docker compose up -d --build`.

**Port 8080 already in use?** Change `HTTP_PORT` in `.env`, then run `docker compose up -d`.

### Optional demo data
```bash
./scripts/seed-demo.sh
```
This adds an "Acme Inc" workspace. Sign in as `ada@acme.test` / `password123`.

### Using the mobile app against your local install
Your phone must be on the same Wi-Fi. On a Mac, `./scripts/ios-setup.sh` builds the iOS app in Xcode
and points it at `http://<your Mac's LAN IP>:8080` for you (no Expo Go, no Expo account); see
`apps/mobile/README.md` → *iOS app (Xcode on your Mac)*. Otherwise set
`EXPO_PUBLIC_API_URL=http://<your computer's LAN IP>:8080` in `apps/mobile/.env` and run `pnpm dev:mobile`.
For links and huddles from the phone, also use the LAN address in this folder's `.env`:
`APP_URL=http://<LAN IP>:8080`, `LIVEKIT_URL=ws://<LAN IP>:8080/livekit`, `LIVEKIT_NODE_IP=<LAN IP>`,
then `docker compose up -d`. macOS may ask whether Docker may accept incoming connections: allow it.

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
2. **Point a domain at it.** Create an `A` record, e.g. `broken.team`, with the Droplet's IP.
   Wait until `ping broken.team` shows that IP.
3. **Open the firewall.** In Networking → Firewalls (or with `ufw`), allow **22, 80 and 443**, plus
   **7881/tcp and 50000–50100/udp** for huddle audio/video (see [Huddles](#6c-huddles-audio--video-calls)).
   Nothing else.
4. **Install Broken:**
   ```bash
   ssh root@<droplet-ip>
   ```
   ```bash
   git clone https://github.com/hjames82/huddle.git && cd huddle
   ```
   ```bash
   ./scripts/setup.sh broken.team
   ```
   With a domain, the script serves on ports 80/443. Caddy gets a Let's Encrypt certificate
   automatically on first start and renews it on its own.
5. Open **https://broken.team**.
6. **Mobile app:** set `EXPO_PUBLIC_API_URL=https://broken.team` and build with EAS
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
| More than one API server | Managed Redis/Valkey + a Load Balancer | Set `REDIS_URL`; realtime events, rate limits, account lockouts and presence are then shared by every server instance (see [6f](#6f-several-server-instances-redis)). Run several Droplets behind the Load Balancer, with files in Spaces. Set `TRUST_PROXY=2` (load balancer + Caddy), or list the trusted proxy addresses (Docker network and load balancer CIDRs, e.g. `172.16.0.0/12,10.10.0.0/16`), so rate limits see real client IPs. Never trust more hops than you have: clients could then spoof their IP. |
| File storage that isn't tied to one Droplet | Spaces (S3-compatible) | Platform admin → Integrations → **File storage**, then `./scripts/migrate-storage.sh --switch` (see [6e](#6e-file-storage-digitalocean-spaces--s3-and-quotas)). |
| No servers to manage | App Platform | Deploy `apps/server/Dockerfile` as a service and the web build as a static site. Needs Managed PostgreSQL and Spaces, because App Platform disks are temporary. |

---

## 4. Email, Google / Apple sign-in and account security

Everything here is optional. Without it Broken works the same, emails are printed to the
server log (`docker compose logs server`), and the Google and Apple buttons are hidden.

### Email

> **Tip:** everything in this section can also be entered in the **Platform admin console →
> Integrations** (no restart, keys stored encrypted). Values set there win over `.env`; `.env` keeps
> working as the fallback. See [Platform admin console](#7-platform-admin-console).

Broken sends invites (when you invite someone by email), password-reset links, email
confirmation links, security notices and missed-activity emails (see section 5).

**Brevo (recommended).** Broken sends through Brevo's HTTPS API, which also works on DigitalOcean
(Droplets block outgoing SMTP ports by default).
1. In Brevo: **Senders, Domains & Dedicated IPs → Domains**, add your domain and the DNS records Brevo
   shows (DKIM, DMARC), then add the sender address you'll use.
2. **SMTP & API → API keys → Generate a new API key.**
3. In `.env` on the machine that runs Broken (never commit it):

   | Setting | Example |
   | --- | --- |
   | `BREVO_API_KEY` | `xkeysib-…` |
   | `MAIL_FROM` | `Broken <no-reply@broken.team>` (must be a verified Brevo sender) |

4. Run `docker compose up -d`. Check delivery in Brevo under **Transactional → Logs**.

`BREVO_API_KEY` takes precedence over `SMTP_URL`. Locally, leave `BREVO_API_KEY` empty to keep
every email in the Mailpit test inbox; set it only when you want real emails to go out.

**Any other provider (SMTP).** Set `SMTP_URL` instead, e.g. `smtp://USER:PASSWORD@smtp.example.com:587`
(STARTTLS) or `smtps://USER:PASSWORD@smtp.example.com:465`; URL-encode special characters in the
password (`@` becomes `%40`). After changing `.env`, run `docker compose up -d`.

**Trying it locally with Mailpit** (a fake inbox; nothing leaves your computer):
1. Start it: `docker compose --profile mail up -d`
2. In `.env`, set `SMTP_URL=smtp://mailpit:1025`, then run `docker compose up -d` again.
3. Open **http://localhost:8025**. Every email Broken sends shows up there.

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
   - DigitalOcean: `https://broken.team/api/auth/google/callback`
   - Local Docker: `http://localhost:8080/api/auth/google/callback`
   - Dev server: `http://localhost:4000/api/auth/google/callback`
5. Copy the client ID and secret into `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then run
   `docker compose up -d` — or paste them into **Platform admin console → Integrations → Google sign-in**
   (it also shows the exact redirect URI to copy). The button appears on the sign-in page.

The redirect URI is built from `APP_URL` in Docker (web and API share one address). If your API lives
somewhere else, set `API_PUBLIC_URL` to its public address. The mobile app uses the same web client:
it opens Google in a browser sheet and comes back through the `huddle://auth` link. While testing in
Expo Go, add `MOBILE_AUTH_REDIRECTS=huddle://,exp://` to `.env`.

Google accounts are matched by Google id, then by email: signing in with Google for an email that
already has a Broken account links the two. Broken only accepts Google accounts whose email Google has
verified.

### Sign in with Apple

Optional. You need a paid **Apple Developer Program** membership. Apple only accepts **https** return
URLs on a **real domain** you control (no `localhost`, no plain `http://`, no IP addresses), so the web
flow can't be tested on `http://localhost` — see *Testing* below.

1. **Find your Team ID:** [developer.apple.com/account](https://developer.apple.com/account) → Membership
   details (10 characters, e.g. `A1B2C3D4E5`).
2. **App ID (needed for the iOS app, and as the primary App ID for the web):** Certificates, IDs &
   Profiles → **Identifiers → +** → *App IDs* → *App*. Bundle ID `team.broken.app` (the iOS
   app's bundle identifier, or the one you gave `scripts/ios-setup.sh`). Under
   *Capabilities* tick **Sign in with Apple** (and **Push Notifications** for direct APNs push). Building
   the app in Xcode with automatic signing registers this App ID for you.
3. **Services ID (the web "client ID"):** **Identifiers → +** → *Services IDs*. Identifier e.g.
   `team.broken.web`. Save, open it, tick **Sign in with Apple → Configure**:
   - *Primary App ID*: the App ID from step 2.
   - *Domains and Subdomains*: your domain, e.g. `broken.team`.
   - *Return URLs*: `https://broken.team/api/auth/apple/callback`
     (Platform admin → Integrations → Sign in with Apple shows the exact value to copy).
4. **Key:** **Keys → +**, name it, tick **Sign in with Apple → Configure** → choose the App ID from step 2.
   Register, note the **Key ID**, and **download the `.p8` file** (Apple lets you download it once).
5. **Give the values to Broken** — either **Platform admin console → Integrations → Sign in with Apple**
   (paste the whole `.p8` file; it's stored encrypted and never shown again), or `.env`:

   | Setting | Example |
   | --- | --- |
   | `APPLE_SERVICES_ID` | `team.broken.web` |
   | `APPLE_TEAM_ID` | `A1B2C3D4E5` |
   | `APPLE_KEY_ID` | `ABC123DEFG` |
   | `APPLE_PRIVATE_KEY` | the `.p8` contents, on one line with `\n` for the line breaks |
   | `APPLE_BUNDLE_IDS` | `team.broken.app` (comma-separated; for native iOS sign-in) |

   The web button ("Sign in with Apple") appears once the first four are set; the native iOS button
   once a bundle ID is listed. The card shows where each value comes from (console / `.env` / not set).

How it works: the web flow is Apple's authorization-code flow (`response_mode=form_post`, scopes
`name email`) with a single-use `state` and an OpenID `nonce`. The server signs a short-lived ES256
client secret with your key, trades the code at Apple's token endpoint, and verifies the returned
identity token against Apple's published keys (signature, issuer `https://appleid.apple.com`,
audience = your Services ID, expiry, nonce). Apple doesn't document PKCE for this flow, so it's off;
set `APPLE_USE_PKCE=1` to send it anyway. On iOS the app uses the system sheet
(`expo-apple-authentication`); the server checks the identity token's audience is one of
`APPLE_BUNDLE_IDS` and that its nonce is one the server issued (single use). Android uses the web flow
in a browser sheet and comes back through `huddle://auth`, like Google.

Accounts are matched by Apple id, then by verified email (linking an existing account), else created
(subject to *Open sign-up* and invites). Apple sends the person's **name only the first time** they
authorize your app; Broken stores it then. People who choose **Hide My Email** get a
`…@privaterelay.appleid.com` address; it works like any other address, but Apple only forwards email to
it from domains you register under **Certificates, IDs & Profiles → Services → Sign in with Apple for
Email Communication** (add your `MAIL_FROM` domain there, with SPF/DKIM, or invites and sign-in emails
to those people won't arrive).

**Testing.** The iOS native flow works in a development build (`npx expo run:ios` or an EAS dev build,
not Expo Go) on a device or simulator signed in to an Apple ID, with your bundle ID listed in
`APPLE_BUNDLE_IDS` — no public domain needed. For the web flow, expose your local server on a real https
domain with a tunnel (e.g. `cloudflared tunnel --url http://localhost:8080` or ngrok with a reserved
domain), set `APP_URL` (and `API_PUBLIC_URL` if separate) to that https address, and register that
domain and return URL on the Services ID.

**App Store rule.** Apple's App Review Guideline 4.8: an iOS app that offers a third-party sign-in
(Google) must also offer Sign in with Apple. If you publish the iOS app with Google enabled, set up
Apple too (bundle ID at least).

People can link or unlink Google and Apple under **Account & security → Ways to sign in**. Broken never
lets someone remove their last way to sign in (a password, a linked provider, or email sign-in when it's
on).

### Email sign-in (link + code)

"Email me a sign-in link" on the sign-in page sends one email with **both** a one-time link and a
6-digit code. Either works once, for 15 minutes; asking again replaces the previous one, and a code stops
working after 5 wrong guesses. The answer on screen is the same whether or not the address has an
account (no account discovery); requests are rate-limited per IP and address. A new address gets an
account (and is asked for a name) when sign-up is open or it has an invite; on invite-only servers it
gets a short "no account here" email instead. Two-factor authentication still applies, and the email
counts as confirmed afterwards.

The link opens the web app (`/auth/email`) and asks for one click before using it, so email link
scanners can't spend it. On phones that page offers **Open in the Broken app**
(`huddle://auth/email?token=…`); in the app people can also just type the code without leaving it.
Email sign-in needs working email delivery (section above) — without it the email only reaches the
server log.

### Sign-in methods: server and workspace policies

- **Platform admin → Platform policies → Sign-in methods available on this server**: password, email
  link, Google, Apple, single sign-on (workspaces' own identity providers, below). A method that's off is hidden everywhere and refused by the server (existing
  sessions stay valid). You can't switch off the method you're signed in with.
- **Admin → Policies → Security & sign-up** (each workspace) can restrict further. **Defaults:** every
  method is allowed unless an admin restricts it. Workspaces that still had the old default
  (*email & password + Google*) were widened to all four methods by migration `007_signin.sql`;
  workspaces whose admins had narrowed the list (e.g. password only) keep exactly that.

### Sessions, two-factor authentication and policies

- Every sign-in is a session you can see in **Profile → Account & security** (web) or
  **You → Account & security** (mobile). Signing out, "Sign out all other devices", changing your
  password, and resetting it by email all revoke sessions immediately, including live connections.
  Admins can sign a member out everywhere from **Admin → Members**.
- Two-factor authentication works with any authenticator app (TOTP). People get 10 single-use recovery codes.
- **Admin → Policies → Security & sign-up** lets you choose the allowed sign-in methods (email &
  password, email link, Google, Apple), require two-factor authentication, and require a confirmed email to join. Every
  change, and every 2FA or password change by a member, is recorded in the audit log.
- Sign-in, password reset and 2FA attempts are rate-limited per IP address and account. The counters
  are kept in memory on one server; with `REDIS_URL` set they are shared by every API server
  (see [6f](#6f-several-server-instances-redis)).
- Moving to a new `JWT_SECRET` signs everyone out (it also protects stored 2FA secrets, so people
  with 2FA would need to set it up again). Keep the same `JWT_SECRET` when you move servers.

### Single sign-on (SAML 2.0 / OpenID Connect) and SCIM provisioning

Each workspace can connect its own identity provider (IdP). Owners set it up in **Admin → Security →
Single sign-on**; admins can look. Nothing needs configuring on the server, but the API must be
reachable at `API_PUBLIC_URL` (the IdP posts to it) and the web app at `APP_URL`.

1. **Verify your domain.** Add `example.com` under *Verified domains*, publish the TXT record shown
   (`huddle-verification=…`) at your DNS host on the domain itself, then press **Verify** (the
   server looks it up; DNS can take a few minutes). Only addresses on verified domains can sign in
   with SSO or be provisioned by SCIM, and a verified domain belongs to one workspace on the server.
2. **Add an identity provider** (the wizard): pick SAML 2.0 or OpenID Connect, copy the values it
   shows into your IdP, paste the IdP's details back, then **Test sign-in**. The test runs the real
   flow and shows every attribute the IdP sent, plus what would happen to that person (existing
   account, new account, not allowed) — nobody is signed in. Then switch the connection **on**.
3. **Choose the policy**: *Optional* (SSO or any allowed method), *Required for members* (owners
   keep their password as a break-glass way in when the IdP is down), or *Required for everyone*
   (only once you've signed in with SSO yourself). People signed in another way are asked to sign in
   with SSO before they can use the workspace. **Create accounts on first sign-in** (just-in-time
   provisioning) adds new people from your verified domains as members — even on servers where
   sign-up is invite-only. **Trust the identity provider's MFA** lets SSO sign-ins skip Broken's own
   2FA step and count as two-factor for *Require two-factor authentication*.

On the sign-in page (web and mobile) people type their email first; a verified SSO domain gets
**Continue with SSO** (or only that, when SSO is required). The app uses a browser auth session and
the `huddle://auth` deep link, like Google sign-in. Disabled accounts, deactivated members and the
platform's sign-in method policy (Platform policies → *Single sign-on*) still apply.
`PLATFORM_ADMIN_EMAILS` works for SSO accounts too (SSO confirms the address).

What Broken checks: SAML responses must carry an assertion signed by the configured certificate
(`@node-saml/node-saml` + `xml-crypto`; a signed Response alone is not enough), for our entity ID
(audience) and ACS URL (Recipient), within NotBefore/NotOnOrAfter (3 minutes of clock skew), in
answer to a request we sent (InResponseTo) unless you allow IdP-initiated sign-in, and each assertion
only once. Encrypted assertions and single logout aren't supported. OpenID Connect uses the
authorization code flow with PKCE, state and nonce; the ID token signature is checked against the
issuer's JWKS (RS/PS/ES algorithms), with issuer, audience and expiry. The client secret is stored
encrypted (see `SECRETS_KEY`). Requests to the IdP (discovery, keys, token) are protected like link
previews: https on port 443 and public addresses only. For an IdP on your private network (or a test
IdP) set `SSO_URL_ALLOW_HOSTS=idp.internal` (comma-separated). `SSO_DNS_SERVERS=1.1.1.1` (or
`host:port`) makes domain verification use those resolvers instead of the system's.

#### Okta (SAML)

*Applications → Create App Integration → SAML 2.0*:
- **Single sign-on URL**: the ACS URL from the wizard (`https://api.example.com/api/auth/sso/saml/<id>/acs`), *Use this for Recipient URL and Destination URL* ticked.
- **Audience URI (SP Entity ID)**: the entity ID from the wizard (it's also the SP metadata URL).
- **Name ID format**: EmailAddress; **Application username**: Email.
- **Attribute statements**: `email` → `user.email`, `firstName` → `user.firstName`, `lastName` → `user.lastName`.
- Leave *Response* unsigned or signed; the **Assertion** must be signed (Okta's default), SHA-256.
- Copy the **Metadata URL**'s XML (*Sign On → SAML Signing Certificates → View IdP metadata*) into
  the wizard. Assign people or groups to the app.

Okta OIDC instead: *OIDC – OpenID Connect → Web Application*, sign-in redirect URI = the wizard's
redirect URI (`https://api.example.com/api/auth/sso/oidc/callback`), grant type *Authorization
Code*; issuer `https://<your-org>.okta.com`; paste the client ID and secret.

**SCIM (Okta)**: in the same app, *General → App Settings → Provisioning: SCIM*. *Provisioning →
Integration*: SCIM connector base URL = the **SCIM base URL** from Admin (`https://api.example.com/scim/v2/<workspace id>`),
unique identifier field = `userName`, actions: Push New Users, Push Profile Updates, Push Groups;
authentication mode **HTTP Header**, token = a token from **Generate token** (shown once). Then
*To App*: enable Create Users, Update User Attributes, Deactivate Users.

#### Microsoft Entra ID (SAML)

*Enterprise applications → New application → Create your own → Non-gallery*, then *Single sign-on → SAML*:
- **Identifier (Entity ID)**: the wizard's entity ID. **Reply URL (ACS URL)**: the wizard's ACS URL.
- **Attributes & Claims**: keep the defaults (Entra sends `…/claims/emailaddress`, `givenname`,
  `surname`, which Broken reads without mapping); set *Unique User Identifier* to `user.mail` or
  `user.userprincipalname` if your UPNs are email addresses on the verified domain.
- **SAML Certificates**: signing option *Sign SAML assertion* (default) with SHA-256; download
  **Federation Metadata XML** and upload it in the wizard.

**SCIM (Entra)**: *Provisioning → Automatic*; Tenant URL = the SCIM base URL, Secret Token = a
Broken SCIM token; *Test Connection*, then map `userPrincipalName` (or `mail`) → `userName`,
`Switch([IsSoftDeleted]…)` → `active`, and turn provisioning on. Entra's PATCH shapes (capitalised
operations, string booleans, `emails[type eq "work"].value`) are supported.

#### Google Workspace (SAML)

*Admin console → Apps → Web and mobile apps → Add app → Add custom SAML app*:
- Download the **IdP metadata** on the *Google Identity Provider details* step and upload it in the wizard.
- **ACS URL** and **Entity ID**: from the wizard. **Name ID format**: EMAIL, **Name ID**: *Basic Information > Primary email*.
- **Attribute mapping**: *Primary email* → `email`, *First name* → `firstName`, *Last name* → `lastName`.
- Turn the app **ON for everyone** (or for an organisational unit). Google Workspace doesn't offer
  SCIM to custom apps; use JIT provisioning (*Create accounts on first sign-in*) instead.

#### SCIM reference

`/scim/v2/<workspace id>/` serves `Users` (list with `filter=userName eq "…"`, `externalId eq`,
`emails.value eq`; `startIndex`/`count` paging; get, create, replace, patch, delete),
`Groups` (Broken user groups: create, replace, patch members, rename, delete; `excludedAttributes=members`),
`ServiceProviderConfig`, `ResourceTypes` and `Schemas`, with `application/scim+json` errors as
RFC 7644 describes. `active=false` (and `DELETE`) deactivates the member and signs them out of the
workspace on every device; their messages stay. Owners can't be deactivated through SCIM. Each token
allows 600 requests a minute. Tokens are stored as SHA-256 hashes; revoke them in Admin. The last
sync time and the last error appear in Admin, and every change is in the audit log.

---

## 5. Notifications

Broken notifies people about DMs, @mentions, @user-group mentions, @channel/@here, their
highlight keywords and replies in threads they follow — according to each person's
**Notification preferences** (global level, per-conversation overrides, Do Not Disturb and
notification schedule). One decision engine on the server drives every channel below.

| Channel | Works out of the box? | What you configure for production |
| --- | --- | --- |
| In-app / desktop (browser tab open) | Yes | Nothing. People allow notifications in their browser. |
| Browser push (no tab open) | Yes, on `localhost` and HTTPS | Nothing required. Keys are generated on first start and stored in the database. Optional: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (`npx web-push generate-vapid-keys`) and `VAPID_SUBJECT` (`mailto:you@example.com`). Browsers only allow push over **HTTPS**. |
| Mobile push (app closed) | Needs an APNs key (iOS app built in Xcode) or a build with an EAS project id | See *Mobile push* below. |
| Missed-activity email | Logged to the server console until email is set up | Configure outgoing email (`BREVO_API_KEY`, see section 4 → *Email*). Until then, emails are only printed by `docker compose logs server`. |

**Mobile push, iOS app built in Xcode (APNs, no Expo services).** The app registers its native
APNs device token and the server pushes straight to Apple (`api.push.apple.com`, HTTP/2, token-based
auth). You need a paid Apple Developer Program team (free Personal Teams can't use push):
1. [developer.apple.com](https://developer.apple.com/account) → Certificates, IDs & Profiles → **Keys → +**,
   tick **Apple Push Notifications service (APNs)**, Register, note the **Key ID** and download the `.p8`
   (once). One key works for all your apps; it can be the same key as Sign in with Apple's.
2. **Platform admin → Integrations → Push notifications (APNs)**: Team ID, Key ID, the whole `.p8`
   (stored encrypted, never shown again) and the app's **bundle ID** (`team.broken.app`, or the one you
   gave `scripts/ios-setup.sh`). Or set `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_BUNDLE_ID` and
   `APNS_PRIVATE_KEY` in `.env`.
3. Build the app with a paid team (`./scripts/ios-setup.sh --paid-team`), open it on an iPhone and allow
   notifications. **You → Notification preferences → Send a test notification** checks it end to end.
Builds run from Xcode use Apple's *sandbox* and TestFlight / App Store builds *production*; the server
tries production first and remembers which one accepts each phone. Phones Apple reports as gone are
removed automatically. The iOS Simulator can't receive remote push. If the app was built with an EAS
project id (below), it registers an Expo token instead and uses Expo's service.

**Mobile push (Expo).** For Android, and iOS builds made with an EAS project id, the server sends through Expo's push service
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
use Claude (`claude-opus-5-5`) through Anthropic's API. **Each workspace brings its own key**, so
usage is billed to that workspace's Anthropic account and one workspace's key is never used for
another:

1. A workspace owner or admin creates an API key at https://platform.claude.com (Settings → API keys).
2. In Broken: **Admin → AI → Add key** (web), or **Admin → Policies → AI** (mobile). **Verify** checks
   the key with a free Models API call. The key is stored encrypted and never shown again — only
   `•••• abcd`. Members never see it.
3. On the same page, admins can switch summaries off and set how many summaries each person may ask
   for per hour (default 20; `AI_SUMMARIES_PER_HOUR` in `.env` changes the default).

Workspaces without a key simply don't show the AI buttons. **Upgrading from an older install that set
`ANTHROPIC_API_KEY` in `.env`?** That server-wide key is no longer used by default. Either add a key per
workspace, or (to keep the old behaviour for now) leave `ANTHROPIC_API_KEY` in `.env` and turn on
**Platform admin console → Integrations → AI summaries → Let workspaces without a key use the server's
key**. It is off by default.

What is sent: only messages the person asking can already see (author names, channel names and
text; never files), wrapped as untrusted data with instructions not to follow anything inside it.
At most the latest 300 messages / ~60,000 characters go into one summary, and the summary says
when older messages were left out. Asking again for the same messages within a few minutes is served
from a cache and costs nothing.

**Cost.** Summaries run at low effort. A typical channel catch-up (a few dozen messages) is a few
thousand input tokens and a few hundred output tokens — roughly $0.01–0.03 at $4 / $20 per million
input / output tokens; a full 300-message catch-up is about $0.10. With the default limit the most
one person can spend is about $2 an hour. Watch usage, and set a monthly spend limit, in the Claude
Console. If the key is wrong or the API is unavailable, people see a friendly error and nothing else
is affected.

### Ask Broken AI and connected tools

With a workspace key, people can also ask questions: `/ask what did we decide about the launch?` in any
conversation, or **Ask AI** in the top bar (mobile: **You → Ask Broken AI**). Claude reads only what the
asker can see (it searches and reads conversations as them), answers privately, and **Share to channel**
posts the answer as the person. Admins can switch it off and set questions per person per hour in
**Admin → AI → Ask Broken AI** (default 20). Under **Connected tools** admins can add remote MCP servers
(https only; optional bearer token, stored encrypted and never shown again; optional allow-list of tool
names) that Claude may use for members' questions — Anthropic connects to them, so they must be reachable
from the internet. A question with a few tool calls is typically $0.02–0.10 at medium effort.

---

## 6a. MCP: use Broken from Claude and other AI apps

Broken is an MCP server at **`https://broken.team/mcp`** (your address + `/mcp`). People connect
their own AI apps; each connection acts as that person in one workspace with the permissions they allow:

- **Claude Code**: `claude mcp add --transport http broken https://broken.team/mcp`, then `/mcp` →
  Authenticate.
- **Claude Desktop / claude.ai**: Settings → Connectors → Add custom connector → paste the URL.
- Others: `{"mcpServers": {"broken": {"type": "http", "url": "https://broken.team/mcp"}}}`, or with a
  personal access token: add `"headers": {"Authorization": "Bearer hdp_…"}`.

Sign-in uses OAuth 2.1 with PKCE and dynamic client registration, so there is nothing to configure — but
the server must know its public address: set `APP_URL=https://broken.team` (and `API_PUBLIC_URL` if
the API lives elsewhere) in `.env`. The included Caddyfile already routes `/mcp` and
`/.well-known/oauth-*` to the server without buffering. If you run your own proxy, forward those paths to
the API too and don't buffer responses.

Admins choose who may connect in **Admin → AI → Broken MCP server** (members, everyone including guests,
or off) and can see and disconnect everyone's connections there; people manage theirs in **Account &
security → Connected apps**. Connections are in the audit log (`mcp.authorized`, `mcp.connected`,
`mcp.disconnected`). Details, tools and security notes: `docs/mcp.md`.

---

## 6b. GIFs (GIPHY)

GIF search (the **GIF** button in the composer and the `/giphy cats` command) is powered by GIPHY and
appears only when the server has a GIPHY API key. The key stays on the server: apps search through
Broken's own `/api/w/:wid/gifs/*` proxy, so it is never sent to a browser or phone.

1. Go to **https://developers.giphy.com**, sign in (free) and choose **Create an App → API**.
2. Give it a name and description, accept the terms and copy the **API key**.
3. Paste it into **Platform admin console → Integrations → GIFs** and press **Test search** — or, in
   `.env`, set `GIPHY_API_KEY=<your key>` and run `docker compose up -d` (the console value wins when
   both are set).

Platform admins can also switch GIFs off for the whole server and choose the content rating new
workspaces start with (Integrations → GIFs).

Workspace admins choose whether GIFs are allowed and the content rating (G, PG, PG-13 or R; default PG)
in **Admin → Policies → Messaging**. GIFs are attributed "Powered by GIPHY" as GIPHY's terms require, and
messages may only contain GIFs hosted on GIPHY's own media servers. A free key's limits are generous
for a team; results are cached for a few minutes and each person is rate-limited, so a busy workspace
stays well within them.

## 6c. Huddles (audio & video calls)

Huddles (live audio/video calls with screen sharing in any channel or DM) and Clips run on
**LiveKit**, an open-source media server (SFU) that is part of `docker-compose.yml`
(`livekit/livekit-server`, pinned; config in `deploy/livekit.yaml`). Nothing goes through a third party.

**Setup.** `./scripts/setup.sh` generates `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` into `.env` and
sets `LIVEKIT_URL` to `wss://<your domain>/livekit` (or `ws://localhost:8080/livekit` locally).
Running it again on an older install adds the keys without touching anything else. Then
`docker compose up -d`. Huddle buttons appear once URL, key and secret are set; without them
LiveKit idles and huddles stay hidden. You can also enter or change the three values in
**Platform admin → Integrations → Huddles (LiveKit)** (the secret is stored encrypted), and
check them there with **Test connection**.

**How traffic flows.**

| Port | Protocol | What | Open in the firewall? |
| --- | --- | --- | --- |
| 443 (80) | TCP | Signalling: apps connect to `wss://<site>/livekit`; Caddy proxies the WebSocket to `livekit:7880` | yes (already open) |
| 7881 | TCP | Media over TCP when UDP is blocked | **yes** |
| 50000–50100 | UDP | Media (the normal path) — ~100 ports covers a small team; widen both `deploy/livekit.yaml` and the compose port range for more | **yes** |
| 7880 | TCP | LiveKit API/signalling, only inside Docker | no |

DigitalOcean: Networking → Firewalls → your firewall → Inbound rules → add *Custom TCP 7881* and
*Custom UDP 50000-50100* (sources: All IPv4/IPv6). With `ufw`:
`ufw allow 7881/tcp && ufw allow 50000:50100/udp`.

On a server with a public IP, setup sets `LIVEKIT_USE_EXTERNAL_IP=true` so LiveKit advertises
its public address (found with STUN). Locally it uses `LIVEKIT_NODE_IP=127.0.0.1`. If people on
other machines of your LAN should join a local install, set `LIVEKIT_NODE_IP` to your LAN IP.

**Huddle state.** LiveKit sends signed webhooks (participant joined/left, room finished) to
`http://server:4000/api/huddles/livekit-webhook` (set in `deploy/livekit.yaml`); the server
checks the signature with the API secret. If webhooks don't arrive, the server also checks
LiveKit's API every 15 seconds, so huddles still end when everyone has gone. The Integrations
card shows when the last webhook arrived.

**TURN (strict networks).** Most people connect over UDP or 7881/tcp. For networks that only
allow TLS on 443 (some corporate proxies), enable LiveKit's built-in TURN/TLS: give it its own
name (e.g. `turn.broken.team` → same IP), a certificate for that name (e.g. from certbot,
mounted into the container), uncomment the `turn:` block in `deploy/livekit.yaml` with
`tls_port: 5349` and `udp_port: 3478`, publish those ports in `docker-compose.yml`, and open
5349/tcp and 3478/udp. TURN on 443 itself needs a second IP (Caddy already uses 443) or a
TLS-passthrough proxy; see LiveKit's self-hosting docs.

**Workspace controls.** Admin → Huddles turns huddles on/off (off ends live huddles at once) and
sets the most people in one huddle (default 50). DM huddles ring the other person; nobody is
rung during Do Not Disturb or outside their notification hours.

**Mobile.** Huddles on iOS/Android need a native build because they use WebRTC: on a Mac, build the
iOS app in Xcode (`./scripts/ios-setup.sh`), or make a development/store build with EAS. In Expo Go
the app works with huddles hidden. See `apps/mobile/README.md` → Huddles.
## 6d. Import, export, email into channels and RSS feeds

Everything here runs on your own server; none of it needs an outside service except inbound email.

### Import from Slack

Workspace admins open **Admin → Import & export** and upload the ZIP from Slack's *Tools & settings →
Workspace settings → Import/Export data → Export* (Free/Pro exports and Business+ full exports with DMs
both work). Broken checks the archive first and shows a preview — message, thread and file counts, who
matches an existing member by email, who doesn't, and which channels are new or merge into one of the
same name. Nothing is imported until an admin presses **Import**. The import runs in the background with
live progress; a restart resumes it, and importing the same (or a newer) export again only adds what's new.

People who aren't in the workspace yet get a placeholder (a deactivated account that can't sign in) so
their messages keep their names. When someone joins with that email address — once it's confirmed — the
history becomes theirs; admins can also merge a placeholder into a member by hand.

Files stay as links to Slack unless the admin ticks *Download files from Slack* (only links that work
without a Slack login can be fetched, with the same SSRF protection as link previews, and within the
workspace's file size limit). Files inside the ZIP under `__uploads/<file id>/` are always imported.

Safety limits (environment, optional):

| Variable | Default | |
| --- | --- | --- |
| `DATAIO_MAX_UPLOAD_MB` | `2048` | Largest ZIP an admin can upload |
| `DATAIO_MAX_UNCOMPRESSED_MB` | `20480` | Refuse archives that expand beyond this (zip-bomb guard; also enforced while reading) |
| `DATAIO_MAX_ZIP_ENTRIES` | `200000` | Refuse archives with more files |
| `DATAIO_EXPORT_TTL_DAYS` | `7` | How long finished exports can be downloaded |
| `DATAIO_DIR` | `$UPLOAD_DIR/dataio` | Where uploads and exports are kept while needed |

Archives with unsafe file names (`../`, absolute paths, backslashes) or encryption are refused.

### Exports

**Admin → Import & export → Export the workspace** builds a ZIP in Slack's export layout (so it can be
imported into Broken or anything that reads Slack exports), optionally with a CSV per channel and the
files, for all or selected channels and a date range. Workspace exports are **owner-only** (like every
export policy since harden P0-15): admins see the section with a note that only owners can export, and
can't start, see or download workspace exports. Owners can also include direct messages. The owner gets
an email when it's ready; the download needs them signed in (and still an owner) and stops working after
`DATAIO_EXPORT_TTL_DAYS` — the ZIP is then deleted from disk by the export cleanup job (every minute), as
are unstarted import uploads after a day. Deleting the workspace deletes its import/export files too.
Every request and download is in the audit log. Messages whose author's account was deleted are exported
with the author "Deleted user"; deleted messages kept as thread placeholders are exported as Slack
`tombstone` messages (no content), and re-importing such an export keeps them as placeholders.

Workspace exports also contain canvases (`canvases/*.md` plus a `.json` copy: standalone canvases and
those of the exported channels) and lists (`lists/*.csv` plus `.json`). Broken's importer doesn't read
these back (Slack exports have no such objects).

Anyone can download their own data from **Preferences → Your data** (web) or **You → Your data**
(mobile): their profile, every message they wrote in the workspace, their reactions and uploads, and the
canvases and lists they created.

A single channel can be downloaded as CSV from the channel's details → **Integrations**: public channels
by admins and owners (their history is open to every member anyway); private channels, DMs and group
DMs by owners only.

Imports stay open to admins (they only add data). Imported people without an account become placeholders
on the reserved `imported.huddle.invalid` domain: no password, can't sign in or hold a session, and
nobody can register their address; their history moves to a real member only through the verified-email
claim (or an admin's merge).

### RSS and Atom feeds

`/feed subscribe https://example.com/feed.xml` in a channel (or channel details → **Integrations**).
New items are posted by the *Feeds* app; feeds are checked every 10 minutes with conditional requests,
at most 5 new items per check, never twice. The server must be able to reach the feed (public addresses
only — private and cloud metadata addresses are refused). Admins can switch feeds off in
**Admin → Import & export**.

### Email into channels

Each channel can get its own address like `support.k3j9x2m4p7@in.broken.team`. Emails sent to it
are posted by the *Email* app with the sender and subject; HTML is turned into plain text, attachments
follow the workspace's file rules, and admins can limit a channel to sender domains.

1. **Pick a subdomain for incoming mail**, e.g. `in.broken.team` (don't use your main domain — its
   MX records point at your normal mailbox).
2. **Point the subdomain's MX records at Brevo's inbound servers.** Brevo's *Inbound parsing* guide lists
   them; at the time of writing they are:

   ```
   in.broken.team.  MX  10  inbound1.sendinblue.com.
   in.broken.team.  MX  20  inbound2.sendinblue.com.
   ```

   Check Brevo's documentation for the current host names — DNS changes can take a while to spread.
3. **Choose a long random secret** (`openssl rand -hex 24`) and create the inbound webhook in Brevo,
   pointing at `https://broken.team/api/inbound/email/<secret>` (Brevo creates inbound webhooks
   through its API):

   ```bash
   curl -X POST https://api.brevo.com/v3/webhooks \
     -H "api-key: $BREVO_API_KEY" -H 'Content-Type: application/json' \
     -d '{"type":"inbound","events":["inboundEmailProcessed"],"domain":"in.broken.team",
          "url":"https://broken.team/api/inbound/email/<secret>","description":"Broken channels"}'
   ```

   Brevo then posts each email there as JSON. With `BREVO_API_KEY` set (or the key in Platform admin →
   Integrations), attachments are downloaded from Brevo too.
4. In `.env`:

   ```bash
   INBOUND_EMAIL_DOMAIN=in.broken.team
   INBOUND_EMAIL_SECRET=<the same secret>
   ```

   then `docker compose up -d`.
5. A workspace admin switches on **Admin → Import & export → Email into channels**, opens a channel's
   details → **Integrations** and presses **Get an email address**.

Any other provider (Mailgun, Postmark, Cloudflare Email Workers, your own MTA) works too: POST either
raw MIME (`Content-Type: message/rfc822`) or JSON `{ "from", "to", "subject", "text", "html",
"attachments": [{ "filename", "contentType", "content": "<base64>" }] }` to the same URL. A wrong secret
gets `404`; mail that is refused (unknown address, sender not allowed, switched off) still gets `200`
with the reason, so the provider doesn't retry it.

**Test locally** (server on port 4000, with `INBOUND_EMAIL_DOMAIN=in.localhost` and
`INBOUND_EMAIL_SECRET=dev-secret-dev-secret` in `apps/server/.env`; create a channel address first):

```bash
curl -X POST http://localhost:4000/api/inbound/email/dev-secret-dev-secret \
  -H 'Content-Type: application/json' \
  -d '{"from":"Pat <pat@example.com>","to":"general.abcdefghij@in.localhost","subject":"Hello","text":"First email!"}'
```

```bash
# Brevo's format
curl -X POST http://localhost:4000/api/inbound/email/dev-secret-dev-secret \
  -H 'Content-Type: application/json' \
  -d '{"items":[{"From":{"Name":"Pat","Address":"pat@example.com"},"To":[{"Address":"general.abcdefghij@in.localhost"}],"Subject":"Hello","RawTextBody":"Hi from Brevo"}]}'
```

```bash
# Raw MIME, e.g. a saved .eml file
curl -X POST http://localhost:4000/api/inbound/email/dev-secret-dev-secret \
  -H 'Content-Type: message/rfc822' --data-binary @message.eml
```

## 6e. File storage (DigitalOcean Spaces / S3) and quotas

Out of the box, uploads (files, images, clips, avatars, profile banners, custom emoji, canvas images)
and import/export ZIPs live on the server's disk (the `uploads` Docker volume, `UPLOAD_DIR`). That's
fine for one Droplet. A bucket is better when you want file storage that outlives the Droplet, or
several API servers: every server then reads and writes the same files.

Broken speaks the S3 API (AWS SDK v3), so **DigitalOcean Spaces**, **AWS S3** and **MinIO** all work.
Files are never public: the bucket stays private and every download goes through Broken's permission
checks (optionally followed by a 5-minute presigned link straight to the bucket).

### Step by step: DigitalOcean Spaces

1. **Create the Space.** DigitalOcean → *Spaces Object Storage* → *Create a Spaces Bucket*. Pick the
   same region as your Droplet (e.g. `nyc3`), a name such as `acme-huddle-files`, and leave **File
   listing: Restricted** (private). Don't turn on the CDN.
2. **Create a key.** *Spaces Object Storage* → *Access Keys* → *Create Access Key*. Choose **Limited
   access**, select only your new bucket with **Read/Write/Delete**, and copy the *Access Key ID* and
   *Secret Key* (the secret is shown once).
3. **Enter it in Broken.** Open **`/platform` → Integrations → File storage** as a platform admin and
   click **Fill in for: DigitalOcean Spaces**. Then set:
   - **Endpoint**: `https://<region>.digitaloceanspaces.com` (e.g. `https://nyc3.digitaloceanspaces.com`)
   - **Region**: the same region (`nyc3`)
   - **Bucket**: `acme-huddle-files`
   - **Access key ID** and **Secret access key** (stored encrypted, never shown again)
   - **Path prefix** (optional): e.g. `huddle/` if the bucket is shared with something else

   Click **Test bucket**: it writes, reads back and deletes a small probe object, and tells you which
   step failed if one does (wrong key → `AccessDenied`/`SignatureDoesNotMatch`, wrong region or
   endpoint → a connection or redirect error).
4. **Copy existing files and switch.** On the Droplet:
   ```bash
   ./scripts/migrate-storage.sh --dry-run    # how many files and bytes would be copied
   ./scripts/migrate-storage.sh --switch     # copy everything, then send new files to the bucket
   ```
   It shows progress, skips files already in the bucket (same size), so it's safe to stop and run
   again, and never deletes local files. Until a file has been copied it is still served from disk, so
   nothing breaks during the copy. Run it once more a few minutes after switching to pick up anything
   uploaded meanwhile. When you're happy, you can remove the old files from the `uploads` volume.
   (Instead of `--switch` you can flip **Driver → S3-compatible** in the console.)
5. *(Optional)* **Downloads straight from the bucket.** Turn on *Downloads straight from the bucket* to
   send browsers a 5-minute presigned link after Broken has checked access, instead of streaming the
   bytes through the server. Apps and API tokens always get the bytes from Broken.

Spaces costs a flat monthly fee for 250 GB plus transfer; check *Spaces → Settings* for the current
price. Spaces doesn't need CORS rules for Broken (browsers never upload to it directly).

**The same settings in `.env`** (console values win over these):

```bash
STORAGE_DRIVER=s3
S3_ENDPOINT=https://nyc3.digitaloceanspaces.com
S3_REGION=nyc3
S3_BUCKET=acme-huddle-files
S3_ACCESS_KEY_ID=DO00…
S3_SECRET_ACCESS_KEY=…
S3_PREFIX=                  # optional, e.g. huddle/
S3_FORCE_PATH_STYLE=        # 1 for MinIO; Spaces/AWS don't need it
S3_PRESIGNED_DOWNLOADS=     # 1 to redirect downloads to presigned bucket links
STORAGE_DEFAULT_QUOTA_MB=   # default per-workspace quota (empty/0 = unlimited)
```

**AWS S3**: leave the endpoint empty and set the bucket's region. **MinIO** (to try the S3 driver
locally): `docker compose --profile s3 up -d` starts MinIO and creates the bucket; set
`S3_ENDPOINT=http://minio:9000`, `S3_BUCKET=huddle`, `S3_ACCESS_KEY_ID=huddle`,
`S3_SECRET_ACCESS_KEY=huddle-minio-secret` (or your `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD`) and
`S3_FORCE_PATH_STYLE=1`. MinIO's console is at `http://localhost:9001`.

**Backups.** The database backup (`scripts/backup.sh`) doesn't include the bucket. Spaces is
replicated within its region; for an off-site copy, sync the bucket to another region or provider
from time to time (e.g. `rclone sync`).

### Uploads, quotas and file links

- **Uploads are streamed** to disk or the bucket while they arrive (never held in memory), and the
  size limit (Admin → Policies → Files, capped by the platform maximum) is enforced mid-stream. An
  upload that is too large, goes over the quota or is interrupted leaves nothing behind. The stored
  content type comes from the file's first bytes, so a file that claims to be an image but isn't is
  only ever downloaded, never shown inline. Each person can upload 60 files a minute.
- **Quotas.** Each workspace's file usage (files + custom emoji) is tracked as files come and go. Set a
  default in **Integrations → File storage → Default workspace quota** (or `STORAGE_DEFAULT_QUOTA_MB`)
  and override it per workspace in **Workspaces → a workspace → File storage** (0 = unlimited).
  Workspace admins see usage under **Admin → Overview → File storage**. When the quota is used up,
  uploads fail with *"This workspace has used its … of file storage"* until files are deleted or the
  limit is raised.
- **File links never contain your session.** Images, files, avatars, banners, emoji and clips load
  through short-lived signed links (`?fk=…`, about 10 minutes, per person and per file); the apps
  renew them automatically. Session tokens never appear in URLs, server logs or `Referer` headers.
- **Search inside files.** Text in PDF, Word (.docx), text and Markdown attachments is extracted in
  the background (files up to `FILE_TEXT_MAX_MB`, default 25; 30 s per file) and found by search,
  with the same visibility as the message the file was shared in.

## 6f. Several server instances (Redis)

One API server keeps rate limits, account lockouts and "who's online" in memory. To run several
(behind a DigitalOcean Load Balancer), give them a shared Redis:

1. Create a **DigitalOcean Managed Caching** (Valkey/Redis) cluster in the same region and VPC,
   and add your Droplets as trusted sources.
2. Set `REDIS_URL` in `.env` to its connection string (`rediss://default:…@…:25061`) on every
   server and restart them (`docker compose up -d`).
3. Put **files in Spaces** (6e): servers can't see each other's disks.
4. Set `TRUST_PROXY=2` (Load Balancer + Caddy) so rate limits see real client IPs.

With `REDIS_URL` set, Broken shares realtime events (Socket.IO adapter), rate limits (sign-in,
password reset, 2FA, uploads, the public API and MCP), account lockouts and presence across every
instance. If Redis is unreachable, each server falls back to its own memory and keeps working; it
reconnects on its own. To try it locally: `docker compose --profile redis up -d` and
`REDIS_URL=redis://redis:6379`.

## 6g. Compliance: audit log export, Audit Logs API and legal holds

- **Audit log export.** Workspace owners: **Admin → Audit log → Export** (CSV or JSON, optional date
  range; the export itself is recorded). Platform admins can export any workspace's log with
  `GET /api/platform/workspaces/<id>/audit-log/export?format=csv&from=2026-01-01&to=2026-03-31`.
- **Audit Logs API.** For SIEM tools: an API token with the **`auditlogs:read`** permission calls
  `GET /api/v1/audit.logs?limit=100&cursor=…&action=member.&oldest=…&latest=…`. Only a workspace owner
  can grant that permission (a personal token, or approving an app that asks for it), and the token
  stops working if that person stops being an owner.
- **Legal holds.** Owners: **Admin → Legal holds → Place a hold**, naming people and/or channels (and
  optionally a date range). While a hold is active, retention skips the held content, every edit and
  deletion keeps an unchangeable copy of the earlier version (with the file bytes, which storage
  cleanup leaves alone), and the workspace can't be deleted. *Preserved copies* lists them; *Export
  JSON* downloads the held messages plus every copy. Holds can be widened, not narrowed; **Release**
  removes the copies no other hold covers. Placing, widening, exporting and releasing are all in the
  audit log.

## 6h. Clients and client channels

Nothing to configure on the server: migration `014_clients.sql` adds everything. For admins:

- **Make a client channel.** Workspace menu → *New client channel* (a private channel, optionally inviting the
  client in the same step), or turn on *Client channel* in an existing channel's Settings (admins and the
  channel's managers). A channel with clients in it can't be switched back until the clients are removed.
- **Invite a client.** Workspace menu → *Invite a client* (or Admin → Clients): email addresses, the client's
  company (shown as "Client · Company"), the client channels they get, and when access ends. Clients can only
  ever be added to client channels. Guests must be allowed in the workspace (Policies).
- **What clients see.** Only their client channels, and in them only messages, files, reactions, poll votes,
  read receipts, typing and presence of your team (non-guests), themselves and — by default — people from the
  same company (*Clients from the same company can see each other* in Admin → Clients, setting `clientsSeeSameCompany`).
  Staff mentions of other clients read "@a guest" for them; quotes and links to anything they can't see show as
  unavailable. They can only DM staff they share a channel with.
- **Check it.** In the channel's Settings, *See as* next to a client shows exactly what they see (audited as
  `client.view_previewed`). Admin → Clients lists every client by company with their channels.
- **Audit log.** `client.invited`, `client.joined`, `client.added`, `client.removed`, `client.updated` and
  `channel.client_channel_changed`.

## 6i. Billing with Stripe (hosted plans)

Billing is **off** unless Stripe keys are set, and with it off every workspace has every feature. Turn it on
only if you sell Broken to other teams.

1. In the Stripe dashboard, create one product per plan (**Pro** and **Business**) with recurring
   **per-unit** prices: monthly and yearly for each. Our list prices are Pro $2.50 / month or $2 / month
   billed yearly ($24 / year), and Business $5 / month or $4 / month billed yearly ($48 / year).
2. Copy the four price ids (`price_…`) into `STRIPE_PRICE_PRO_MONTHLY`, `STRIPE_PRICE_PRO_YEARLY`,
   `STRIPE_PRICE_BUSINESS_MONTHLY` and `STRIPE_PRICE_BUSINESS_YEARLY`, and your secret key into
   `STRIPE_SECRET_KEY`.
3. Add a webhook endpoint at `https://<your site>/api/billing/stripe-webhook` for these events:
   `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`,
   `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`. Put its signing secret in
   `STRIPE_WEBHOOK_SECRET`.
4. Turn on the **customer portal** (Settings → Billing → Customer portal) so owners can change their card,
   switch plans, download invoices and cancel.
5. Restart: `docker compose up -d`.

How it works:

- **Admin → Billing** shows the plan, trial and renewal dates, and the billable member count. Only owners
  can start checkout (Stripe Checkout, 30-day trial the first time) or open the portal.
- The website's checkout (`/pricing` → `/checkout?plan=pro&interval=year`) has people sign up or sign in, pick a
  workspace they own and go to Stripe Checkout. Stripe returns to `/checkout/success?workspace=…&session_id=…`
  (which confirms the session with `GET /api/w/:wid/billing/checkout/:sessionId` and applies it at once, before
  the webhook) or `/checkout/cancel`. `GET /api/billing/plans` (no sign-in) tells the site whether billing is on;
  when it's off the site says "Billing isn't enabled on this server" and offers the free plan.
- Set `APP_URL` to the public address (e.g. `https://broken.team`): Stripe's return URLs are built from it.
- **Billable members** are owners, admins and members who aren't deactivated. Guests and bots are free. An
  hourly job sets the subscription quantity to that count, prorated.
- **Email:** receipts (`invoice.paid`) and failed-payment notices go to the workspace owners through the
  server's email (Brevo or SMTP, section 4). Trial invoices for $0 send nothing.
- A workspace has at most one subscription: starting checkout again expires the earlier Checkout session.
- Webhooks are signature-checked and applied once each; a delivery that fails is applied on Stripe's retry. Each
  one re-reads the subscription from Stripe, so late or out-of-order events can't restore an old state. The last delivery shows in Platform → Overview → Health.

## 6j. Coming Soon (before launch)

While the website is **offline** (`COMING_SOON=true`, the default in `docker-compose.yml`, or the switch in
Platform → Overview → **Website**), visitors to the public website get a Coming Soon page instead. Only the
website is masked: the web app, the mobile and desktop apps and the API work as usual, so your team keeps using
Broken (and you keep editing the site) while it's offline.

| Address | While offline, visitors get | Platform admins (with a pass) get |
| --- | --- | --- |
| Website pages: `/`, `/features`, `/pricing`, `/apps`, `/for-developers`, `/security`, `/docs`, `/download`, `/start`, `/checkout`, `/contact`, `/about` (and their sub-pages), the website's files (`/home/*`) and bundle (`/assets/home-*`) | Coming Soon (HTTP 503) | The real page, with a small "Preview" banner |
| Legal and help: `/privacy`, `/terms`, `/acceptable-use`, `/delete-account`, `/help`, `/help/<article>` | The page itself (a separate small page that holds only these, so store reviewers can read them) | The real website page |
| The web app: `/signin`, `/signup`, `/workspaces`, `/w/…`, `/invite/…`, `/account`, `/platform`, `/oauth/…` … | The app (it asks people to sign in) | The app |
| API, sockets, LiveKit, MCP, the mobile apps | Unchanged | Unchanged |

- **How it works:** Caddy asks the server (`GET /api/site-gate`) before it serves a website page or file
  (`forward_auth` in `deploy/Caddyfile`, decided in `apps/server/src/lib/siteGate.ts`). The real pages are never
  sent to visitors, so nothing in the browser (CSS, scripts, devtools) can uncover them. The Coming Soon page
  has links to the privacy policy and terms, and a quiet *Team member? Sign in or open your workspace*.
- **Turning it on and off:** Platform console → Overview → **Website**: a switch (takes effect at once, no
  restart; audit-logged as *site.coming_soon_changed*) and **Preview website**. The switch is stored in the
  database and wins over `COMING_SOON`; *Use the server default* hands control back to `COMING_SOON`.
- **Previewing the offline website:** platform admins get a pass (an HttpOnly cookie, 30 days) whenever they sign
  in, in the app or at `/platform`, and when they open the console. Then every website page works as usual, with
  a banner *Preview — the website is offline to visitors · Turn on / Manage*. Signing out, or losing the platform
  admin role, ends it.
- **Sign-ups are invite-only while offline.** New accounts (password, Google, Apple and email-code sign-up) need
  a live invite: an invite link (workspace or client invite) or an invite sent to that email. Everyone else gets
  *"Broken isn't open for sign-ups yet. Ask your team for an invite."* (`403 signups_closed`). The first account
  on a new install and the addresses in `PLATFORM_ADMIN_EMAILS` can always register; existing people sign in and
  create workspaces as usual. People a workspace provisions through its own SSO (verified domain, just-in-time
  provisioning) count as invited by that workspace.
- **To launch:** switch the website online in the console, or set `COMING_SOON=false` in `.env` and run
  `docker compose up -d` (the console's switch, if you used it, still wins).

## 7. Platform admin console

Workspace admins run *their* workspace (Admin in the app). **Platform admins** run the whole install:
every workspace and account, the email / GIF / Google keys and server-wide policies. The console is at
**`/platform`** (e.g. `https://broken.team/platform`; also *Platform admin* in your account
menu). To everyone else it doesn't exist: every `/api/platform/*` request answers *404 Not found*.

### Becoming a platform admin

Pick any of these:

- **`.env`** — list emails in `PLATFORM_ADMIN_EMAILS=you@example.com,ops@example.com` and run
  `docker compose up -d`. Matching accounts become platform admins on startup and whenever they sign
  in, once their email address is confirmed. Removing an email from the list never takes the role
  away (do that in the console).
- **Command line** — for an account that already exists:
  ```bash
  ./scripts/make-platform-admin.sh you@example.com
  # same as: docker compose exec server node_modules/.bin/tsx apps/server/src/cli/make-platform-admin.ts you@example.com
  ```
- **In the console** — a platform admin can grant (and revoke) others under **Users**. There must
  always be at least one platform admin, and nobody can remove their own access.

The demo data (`./scripts/seed-demo.sh`) makes `ada@acme.test` a platform admin.

**Use two-factor authentication.** The console shows a warning until you turn 2FA on (Preferences →
Security). **Platform policies → Require two-factor authentication for platform admins** blocks the
console for any platform admin without 2FA until they set it up.

### What each page does

| Page | What it's for |
| --- | --- |
| **Overview** | Totals (workspaces, people, active in 7 days, messages in 24 h / 7 days), storage used by uploads, the running version (`GIT_COMMIT` if you set it, else the package version), and health: database, applied migrations, when each background job last ran, email / GIF / Google status and live realtime connections. |
| **Workspaces** | Search all workspaces (members, owners, created, last activity, status). Open one for its file storage use and **quota**, a read-only settings summary and its members, then **suspend / unsuspend** (with a reason), **transfer ownership** to a member, or **delete** it (type its name to confirm). Suspended workspaces are blocked for everyone — web, mobile, API and realtime — with “This workspace is suspended”; nothing is deleted. The console never shows message content. |
| **Users** | Search every account. Open one to see memberships and roles, sessions, 2FA and email status, then **disable / enable** (disabled = can't sign in; all sessions end and live connections drop at once), **sign out everywhere**, **reset 2FA** (lost phone), **confirm the email** or resend the link, **grant / revoke platform admin**, or **delete** the account (type the email to confirm; blocked while they are the only owner of a workspace). |
| **Integrations** | Email (Brevo API, SMTP, or off = log only; Brevo key; SMTP URL; sender; *Send test email* shows the provider's error if it fails), GIFs (GIPHY key, on/off for the whole server, rating for new workspaces, *Test search*), Google sign-in (client ID and secret, plus the redirect URI to copy), Sign in with Apple, **Push notifications (APNs)** for the Xcode-built iOS app (Team ID, Key ID, `.p8`, bundle ID, registered devices), whether workspaces without their own Anthropic key may use `ANTHROPIC_API_KEY`, and **File storage** (local disk or an S3-compatible bucket, default workspace quota, *Test bucket*). Each value says where it comes from: **Set here**, **From .env** or **Not set**. |
| **Platform policies** | Who can create workspaces (anyone / platform admins only), open sign-up (off = only people with an invite can register), an announcement banner shown to everyone signed in on web and mobile (dismissible per person until you change it), the maximum upload size no workspace can exceed, and *Require 2FA for platform admins*. |
| **Audit log** | Every change made in the console — who, what, when, from which IP — filterable by action, person and target. |

Changes apply immediately, without a restart. With several server containers (Option B), the others
pick them up within seconds (Postgres `LISTEN/NOTIFY`, with a 30-second check as a fallback).

### Secrets and `SECRETS_KEY`

Keys entered in the console (Brevo, SMTP URL, GIPHY, Google secret, Apple and APNs `.p8` keys, and
each workspace's Anthropic key) are **write-only**: the API only ever returns whether one is set, its last four characters, when
and by whom. They are stored encrypted (AES-256-GCM) in the database. The encryption key is
`SECRETS_KEY` from `.env` (at least 32 characters; `./scripts/setup.sh` generates one), or — if
`SECRETS_KEY` is empty — a key derived from `JWT_SECRET`, the same way two-factor secrets are protected.

**Keep `SECRETS_KEY` (and `JWT_SECRET`) safe and stable.** Back them up with your database: a backup is
useless for these keys without them. If you change `SECRETS_KEY` (or change `JWT_SECRET` while
`SECRETS_KEY` is empty), stored keys can no longer be decrypted — they show as *Not set* and must be
entered again; nothing else breaks. To add `SECRETS_KEY` to an existing install *before* entering keys
in the console, generate one with `openssl rand -hex 32`.

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `Set POSTGRES_PASSWORD in .env` | `.env` is missing. Run `./scripts/setup.sh`, or copy it from `.env.example`. |
| Site loads but you can't sign in | Check `docker compose logs server`. The server must show as healthy in `docker compose ps`. |
| HTTPS certificate isn't issued on the Droplet | DNS must already point at the Droplet, and ports 80 and 443 must be open. Look at `docker compose logs web`. |
| Invite links point to the wrong address | Set `APP_URL` in `.env` to the address people use, then run `docker compose up -d`. |
| Build gets killed on a small Droplet | Use 2 GB RAM, add swap, or build the images elsewhere and push them to DigitalOcean Container Registry. |
| Emails don't arrive | Use **Platform admin console → Integrations → Send test email**: it shows the provider's own error. Also check `docker compose logs server` for `[mail]` lines. Without a Brevo key or SMTP URL (console or `.env`), emails are only printed there. With Brevo, failures appear as `[mail] could not send … (HTTP 401/400)` lines — 401 means a wrong key, 400 usually an unverified `MAIL_FROM` sender. With a provider, check its sending logs and your SPF/DKIM records. |
| Locked out of the platform console | `./scripts/make-platform-admin.sh you@example.com` (re-enables the account too). |
| A console key shows *Not set* after a restore or move | `SECRETS_KEY` / `JWT_SECRET` differ from the old server. Put the old values back in `.env`, or enter the keys again. |
| Google says `redirect_uri_mismatch` | The redirect URI in the Google console must be exactly `<APP_URL>/api/auth/google/callback` (or `<API_PUBLIC_URL>/…`). |
| Browser push toggle is greyed out | Browsers only allow push on HTTPS (or `localhost`). Use a domain with HTTPS. |
| Phones don't get push notifications | The app build needs `EXPO_PUBLIC_EAS_PROJECT_ID` and push credentials (see section 5, *Notifications*). Expo Go on Android can't receive push. |
| Changed the database password in `.env` after the first start | Postgres keeps the original password in its volume. Change it back, or update it inside Postgres. |
