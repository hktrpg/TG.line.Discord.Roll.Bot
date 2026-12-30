# Docker Setup

Images:

- `docker/Dockerfile.discord` — Discord (+ CJK fonts for `.token` etc.)
- `docker/Dockerfile.non-discord` — Telegram / LINE / WhatsApp / WWW / Plurk (+ Chromium)

Also see [roll-worker.md](./roll-worker.md) for Gateway / Primary / Standby naming.

## VIP social video reposts

Use `.video <link>` in Telegram or Discord. The first supported public link
selects one post. For Instagram, Facebook, Threads, X and Reddit, the bot
sends all photos and videos exposed by the main post in their original order.
It also supports TikTok photo posts and videos, and individual YouTube videos
and Shorts. An Instagram link with `?img_index=13` selects the whole post.
For Threads text posts, the bot also reads media explicitly attached from
another post. It does not follow ordinary quotes, replies or reposts.
Playlists and alternate video renditions are excluded.
When only the single-video extractor is available, the bot cannot verify
the full attachment list. A login wall or partial public preview can prevent
the bot from retrieving an album.

Each batch carries up to ten files and must fit the platform byte budget.
The bot can split earlier to make room for the next video in scratch storage.
Photo-only posts are prepared in windows of up to 20, then the files are
released before preparing more. For example, 23 small photos arrive as
10, 10 and 3. The entire post uses one quota slot. If a later download or
upload fails, the bot reports how many items the platform confirmed, keeps
the command and counts the request once. Retrying starts from the first item.
Albums have a shared 180-second processing and delivery deadline.

1. Install the project dependencies with `corepack yarn install --frozen-lockfile`
   or build the Docker image. This installs the gateway's private copies of
   `yt-dlp`, `ffmpeg` and `ffprobe`. There is no manual PATH setup. To use
   another installation,
   configure the executable paths with `SOCIAL_VIDEO_YTDLP_PATH` and
   `SOCIAL_VIDEO_FFMPEG_PATH`. If ffprobe is in a separate directory, configure
   `SOCIAL_VIDEO_FFPROBE_PATH` as well. Explicit paths take precedence over
   the bundle. Relative paths are resolved from the project directory.
   Executable names without a path use PATH. Clear old overrides when
   switching to the bundled tools.
2. Set `SOCIAL_VIDEO_ENABLED=true` in the gateway's environment. This enables
   `.video <link>` and `.video` replies in groups and DMs, including Threads,
   plus Windows temporary storage. Set it to `false` to turn the feature off. Existing
   deployments using individual media switches retain their settings if the
   new switch is unset.

A VIP group uses its group quota. In other groups and in DMs, the sender
needs personal VIP. The bot must be able to read messages and attach files.
To receive `.video` in Telegram groups, make the bot a group admin or disable
its BotFather privacy mode. If the bot cannot receive `.video`, use
`/video@BotUsername <link>` to address the bot explicitly. Threads accepts
public post and `/share/` links. Each image must fit within 3 MiB.
JPEG and PNG files are passed through. Static WebP images are converted
to JPEG before sending.

Both gateways must use the same MongoDB database. All Discord clusters and
shards share one job slot with the Telegram gateway. The slot and daily counters
live in the `socialVideoQuotas` collection. At Hong Kong midnight,
the quota renews. Personal VIPs get 20 successful uploads per day and a
30-second cooldown. VIP groups get 60 per day, with 10 per sender, a 15-second
group cooldown and a 30-second sender cooldown. Attempt limits are twice the
upload limits. An ambiguous upload timeout can consume an upload allowance.

Recordings up to 30 minutes can be sent in full when an H.264 MP4 rendition
(with AAC audio or no audio) fits the attachment budget. The source limit is
30 MiB. The bot budgets 30 MiB per Telegram request and 20 MiB per Discord
request. The downloader prefers compatible single-file renditions with a known or
estimated size within the budget. Compatible long clips keep their original tracks.
If Instagram or Threads offers a smaller compatible rendition of the same
video, the bot can combine that rendition with its audio without re-encoding.
If the attachment is too big or uses incompatible codecs, recordings up to five
minutes, 1080p or equivalent, and 30 fps can be converted with one low-priority
encoder thread. Clips up to 90 seconds have a 30-second encoding deadline.
Clips over 90 seconds get up to 90 seconds of encoding time and a bitrate
based on the space available for the attachment. The bot checks the resulting
file size and duration before upload. Live streams are skipped.
Before starting, the host must have 256 MiB available. Encoding requires
512 MiB and at least two available CPUs. Linux checks that one-minute load is
below 75% of available CPUs. When the container has a memory limit, it also
requires 128 MiB of cgroup v2 headroom to start or 256 MiB to encode. Windows
samples CPU activity and requires more than 25% idle time before encoding.
Both platforms run the encoder below normal priority.

Job files are removed after each attempt. After a gateway crash, the next job
can remove expired scratch directories. The uploaded copy lives in the chat
and follows its deletion and retention settings.

### Docker on Linux or Docker Desktop

The standard Discord and Telegram Docker builds install and check the three
media tools automatically. Use the newly built image for this release. The
tools stay outside `/app/node_modules` in the image, so a mounted dependency
volume will not hide them. The default scratch path is the container's
`/dev/shm`, which needs at least 62 MiB free. If another workload shares
that space, give the gateway a dedicated tmpfs and set
`SOCIAL_VIDEO_TMP_DIR` to its mount path.

### Native Windows

The installer supports x64 Windows. Run the standard install and check
commands below as the account that will run the bot.

With `SOCIAL_VIDEO_ENABLED=true`, Windows uses a dedicated scratch
subdirectory in the running user's temp directory and checks for at least
64 MiB free. On a regular drive, media bytes
are briefly written to disk and removed after use. For a RAM-only setup, point
`SOCIAL_VIDEO_TMP_DIR` to a private directory on a RAM drive with sufficient
free space, or use Docker Desktop with Linux containers.

### Native Linux

The installer supports x64 and ARM64 Linux on glibc and Alpine musl.
It selects a pinned, SHA-256-verified yt-dlp release for the host without
requiring a system Python installation. The bundled FFmpeg and FFprobe come
from pinned npm packages. For another architecture, install compatible
tools and set their executable paths using the variables above.

The default scratch path is `/dev/shm`, a tmpfs on standard Linux installations.
If it lacks free space, set `SOCIAL_VIDEO_TMP_DIR` to a dedicated tmpfs. This
example creates a mount for the account running the commands:

```sh
sudo install -d -m 0700 /run/hktrpg-media
sudo mount -t tmpfs -o "size=64m,mode=0700,uid=$(id -u),gid=$(id -g),nosuid,nodev,noexec" tmpfs /run/hktrpg-media
```

Set `SOCIAL_VIDEO_TMP_DIR=/run/hktrpg-media`. A manual mount lasts until reboot.
For a long-running host, configure the mount through its service setup.

### Start and check the native gateway

Use the Node.js version required by `package.json`. For a fresh checkout, create
`.env` from `.env.copy` and set the normal gateway token, `mongoURL`, and
`SOCIAL_VIDEO_ENABLED=true`. From the project directory:

```sh
corepack yarn install --frozen-lockfile
corepack yarn check:social-video
corepack yarn start
```

If the install skipped lifecycle scripts or a download failed, retry with
`corepack yarn setup:social-video` from the full checkout with optional npm
dependencies available. Downloads happen during setup. The bot does not fetch
new executables while handling a link.

In a group, paste a public link as a VIP group member or a personal VIP.
Personal VIPs can also paste links in DMs. To fetch a link from an existing
message, reply to it with `.video`. A link typed after `.video` takes
precedence over the original message.
The same MongoDB database is required to share quota across installations.

## Included files

- `.dockerignore`
- `docker/Dockerfile.discord`
- `docker/Dockerfile.non-discord`
- `docker/docker-compose.example.yml` — Mongo + **roll-primary** + discord + non-discord
- `docker/.env.discord.example`
- `docker/.env.non-discord.example`
- `docker/.env.roll-primary.example`

## Recommended topology (two Gateways)

When Discord and TG/LINE/WA run as **separate containers**, do **not** let each Gateway auto-spawn its own Primary.

```text
[roll-primary]  :20612 on compose network only
       ↑ shared ROLL_WORKER_TOKEN
[discord-bot]   [non-discord-bot / tg-bot]
```

| Service | Role | Key env |
|---------|------|---------|
| `roll-primary` | HTTP dice (`node roll-worker.js`) | `ROLL_WORKER_HOST=0.0.0.0`, `ROLL_WORKER_PORT=20612`, `mongoURL`, `ROLL_WORKER_TOKEN`, AI keys if needed |
| Gateways | Platforms | `ROLL_WORKER_URL=http://roll-primary:20612`, same `ROLL_WORKER_TOKEN`, `ROLL_WORKER_SPAWN=false` |

`ROLL_WORKER_HOST` must be `0.0.0.0` inside the Primary container (default `127.0.0.1` is unreachable from other containers).

Copy AI / OpenAI keys into Primary’s env if `.ai` / `.ait` run on the Worker — missing `AI_MODEL_*` can crash module load.

### Shared artifacts (`.wl` / `.token` / export)

Worker writes files under `/app/temp` and `/app/export`. Gateways read those paths when sending Discord attachments. **They must be the same mount on every container** (named volume or host bind), otherwise logs show:

`[Discord] fileLink artifact missing (shared ROLL_ARTIFACT_ROOT / cwd?): /app/temp/wheel_….gif`

| Mount | Purpose |
|-------|---------|
| `/app/temp` | Wheel GIF, token PNG, OpenAI file attachments, … |
| `/app/export` | Channel export txt/html |

Optional: set `ROLL_ARTIFACT_ROOT=/app` on Worker + Gateways (same absolute root). Default is `process.cwd()` (`/app` in the images).

**Wrong** (common bind-mount mistake — each service has its own host dir):

```yaml
# Do NOT do this when using a shared Primary
- ./tg-bot/temp:/app/temp
- ./discord-bot/temp:/app/temp
- ./roll-primary/temp:/app/temp
```

**Right** — one shared host path (or one named volume) on all three:

```yaml
volumes:
  - ./roll-primary:/app          # or ./discord-bot:/app / ./tg-bot:/app
  - ./shared-temp:/app/temp      # SAME host path on roll-primary + gateways
  # export may already be a shared named volume, e.g. export-data:/app/export
  - ./shared-export:/app/export  # only if not using a shared named volume
```

`docker/docker-compose.example.yml` uses named volumes `shared-temp` / `shared-export`.

**Zero Discord downtime when fixing an existing deploy:** Docker cannot hot-swap mounts; recreate is required for any service whose volume line changes. Point **roll-primary** and **tg-bot** at Discord’s *existing* temp bind, then recreate only those two — leave `discord-bot` running:

```yaml
# all three services:
- ./discord-bot/temp:/app/temp
```

```bash
docker compose up -d --force-recreate roll-primary tg-bot
# verify: touch on roll-primary /app/temp is visible inside discord-bot
```

Later, during a maintenance window, you may migrate everyone to `./shared-temp` (that change *does* require recreating Discord).

## Quick start

```bash
cp docker/.env.discord.example docker/.env.discord
cp docker/.env.non-discord.example docker/.env.non-discord
cp docker/.env.roll-primary.example docker/.env.roll-primary
# Fill secrets; use the SAME ROLL_WORKER_TOKEN in all three files.

cd docker
docker compose -f docker-compose.example.yml up --build -d
```

Health check:

```bash
docker exec roll-primary curl -sS http://127.0.0.1:20612/health
# Expect: {"ok":true,"role":"roll-worker",...}
```

## Bind-mount layouts (production-style)

If you mount host git checkouts as `/app` (like `/data/bots/tg-bot:/app`):

1. **`modules/log`** — watchdog writes `modules/log/hktrpg-mongod.log` (not root `log/`). Ensure the directory exists and is group-writable by the container user (`node` + `group_add` / `chmod 2775`). Repo includes `modules/log/.gitkeep`.
2. **`node_modules` named volume** — overlays the image install. After `package.json` changes: rebuild image, then refresh the volume (`docker volume rm …` when stopped, or `yarn install` inside the container) before restart.
3. **WhatsApp** — keep a dedicated volume/bind for `.wwebjs_auth`; never delete it during upgrades.
4. **Version line in `.admin state`** — if you see `detached · … · unknown`, the process user cannot run git on a host-owned `.git` (“dubious ownership”). Fixed in `modules/runtime/build-info.js` via `safe.directory=*` + reading `.git/HEAD` (no `GIT_BRANCH` / `GITHUB_SHA` required). Redeploy code and recreate containers to pick up the fix.
5. **Shared `/app/temp`** — required for `.wl` / `.token` / similar Worker→Gateway files. See [Shared artifacts](#shared-artifacts-wl--token--export) above. Do not use per-service `./…/temp` binds with a shared Primary.

## Better upgrade workflow

Prefer **one service at a time**:

```bash
# 1) Primary first (shared)
docker compose build roll-primary
docker compose up -d roll-primary
docker exec roll-primary curl -sS http://127.0.0.1:20612/health

# 2) Non-Discord Gateway
docker compose build non-discord-bot   # or tg-bot
docker compose stop non-discord-bot
# optional if deps changed:
# docker volume rm <project>_…-node_modules
docker compose up -d --force-recreate non-discord-bot
# if using an empty named volume for node_modules:
# docker exec -u root non-discord-bot yarn install --non-interactive
# docker compose restart non-discord-bot

# 3) Discord last (sharding takes a few minutes to warm all clusters)
docker compose build discord-bot
docker compose up -d --force-recreate discord-bot
```

Checklist after upgrade:

- Log line: `[Gateway] Primary http://roll-primary:20612 (configured) | …`
- Platform smoke test (TG / Discord `1d100`)
- Discord: wait until enough clusters show Ready (❓/⏳ right after recreate is normal)

Rollback: keep compose / `.env` backups; restore previous image tag or `git checkout` previous commit on bind-mount trees, then `up -d --force-recreate` that service only.

## Notes

- `mongoURL` should use the compose service hostname `mongodb:27017`.
- This repo may not track `yarn.lock`; Dockerfiles run `yarn install --non-interactive`.
- Admin HTTP reload on Primary from another container may 403 (loopback-only); use `docker compose restart roll-primary` instead.
- Do not publish Primary `:20612` on `0.0.0.0` public interfaces.
