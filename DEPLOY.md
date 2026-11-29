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

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `Set POSTGRES_PASSWORD in .env` | `.env` is missing. Run `./scripts/setup.sh`, or copy it from `.env.example`. |
| Site loads but you can't sign in | Check `docker compose logs server`. The server must show as healthy in `docker compose ps`. |
| HTTPS certificate isn't issued on the Droplet | DNS must already point at the Droplet, and ports 80 and 443 must be open. Look at `docker compose logs web`. |
| Invite links point to the wrong address | Set `APP_URL` in `.env` to the address people use, then run `docker compose up -d`. |
| Build gets killed on a small Droplet | Use 2 GB RAM, add swap, or build the images elsewhere and push them to DigitalOcean Container Registry. |
| Changed the database password in `.env` after the first start | Postgres keeps the original password in its volume. Change it back, or update it inside Postgres. |
