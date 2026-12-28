# VPS runbook

One Ubuntu 24.04 server runs everything with Docker Compose. Only Caddy accepts
traffic from outside.

| Service    | Purpose                                                       |
| ---------- | ------------------------------------------------------------- |
| `caddy`    | HTTPS and reverse proxy. Answers 404 for `/internal/*`        |
| `api`      | The Zomaal image                                              |
| `postgres` | PostgreSQL 16. Sends every WAL file to the backup bucket      |
| `redis`    | Rate limits and login state                                   |
| `cron`     | Calls the scheduler endpoints ([schedule](cron/crontab), UTC) |
| `backup`   | Nightly backup at 01:30 UTC ([script](backup/nightly.sh))     |
| `worker`   | Placeholder, off by default                                   |

On the server, work as `deploy` in `/opt/zomaal`. The commands below use:

```bash
alias dc='docker compose -f docker-compose.prod.yml'
```

## On Google Cloud (the current server)

SSH is closed to the internet. Sign in through Google, then become `deploy`:

```bash
gcloud compute ssh SERVER --project PROJECT --zone ZONE --tunnel-through-iap
sudo -iu deploy
cd /opt/zomaal
```

What differs from the general setup below:

- **Setup:** `sudo GOOGLE_LOGIN=1 ./server-setup.sh`. The provider's firewall allows
  80 and 443 from everywhere, and 22 only from Google's proxy.
- **No key files:** the server's service account reads images from Artifact Registry
  and reads and writes the two private buckets, one for media and one for backups. Set
  `WALG_GS_PREFIX`; leave `GOOGLE_APPLICATION_CREDENTIALS` and all `B2_*` values empty.
- **Address:** without a domain, `API_DOMAIN` is the server's IP with dashes plus
  `.sslip.io`, a free public DNS service. Move to your own domain before real
  merchants use it: change `API_DOMAIN` and the provider addresses below.
- **Provider keys:** run `deploy/vps/send-provider-keys.sh` on your own computer.
- **GitHub:** no keys either. GitHub proves its identity to Google, which accepts only
  this repository's `main` branch.

| Kind     | Name                    | Value                                                                                 |
| -------- | ----------------------- | ------------------------------------------------------------------------------------- |
| Secret   | `API_DOMAIN`            | Host name, without `https://`. A secret keeps it out of the public logs               |
| Variable | `VPS_IDENTITY_PROVIDER` | `projects/NUMBER/locations/global/workloadIdentityPools/github/providers/github`      |
| Variable | `VPS_INSTANCE`          | `projects/PROJECT/zones/ZONE/instances/SERVER`. Add this last: it turns deployment on |

## First-time setup on another provider

The GitHub workflow supports Google Cloud only. Elsewhere, build and push the image
yourself and run `./deploy.sh <commit>`.

### 1. Server

```bash
scp deploy/vps/server-setup.sh root@SERVER:
ssh root@SERVER ./server-setup.sh
```

Keep that root session open. In a second terminal, check that `ssh deploy@SERVER`
works. Root and password logins are off from now on.

### 2. Backblaze B2

1. Create a **private** bucket with **Object Lock** enabled. Set its default
   retention to 14 days, governance mode.
2. Lifecycle rule: keep prior versions for 15 days. WAL-G only hides old files;
   this rule deletes them after their lock ends.
3. Create an application key limited to this bucket, with read and write access.

### 3. Backup keys

On your own computer, not the server:

```bash
age-keygen -o zomaal-backup.key    # prints the public key
```

Keep `zomaal-backup.key` in a password manager. It is the only way to open the
backed-up `.env`, which holds every other key.

### 4. Configuration

From your computer, in the repository. Your user must be able to log in as `deploy`:

```bash
tar -C deploy/vps --exclude=.env --exclude=secrets -cz . | ssh deploy@SERVER 'tar -C /opt/zomaal --no-overwrite-dir -xz'
```

On the server:

```bash
cd /opt/zomaal
cp .env.production.example .env && chmod 600 .env
nano .env
grep -n '=.*CHANGE_ME' .env    # must print nothing
```

Product photos, expense receipts and push notifications need Google access. Put
the service account key at `secrets/google.json`, readable by the container user:

```bash
sudo chown 1000:1000 secrets secrets/google.json && sudo chmod 400 secrets/google.json
```

Then set `GOOGLE_APPLICATION_CREDENTIALS=/run/zomaal-secrets/google.json`.

### 5. Domain

1. In Cloudflare, add an `A` record for `api` with the server's IP, **DNS only**
   (grey cloud). Do not add an `AAAA` record: the server answers on IPv4 only.
2. After the first deploy, when `https://api.example.com/health` works, switch the
   record to **Proxied** and set SSL/TLS to **Full (strict)**.
3. Leave "Always Use HTTPS" off. Caddy redirects by itself, and the setting can
   get in the way of certificate renewal.
4. Optional, once proxied: accept web traffic only from Cloudflare with
   `sudo CLOUDFLARE_ONLY=1 ./server-setup.sh`. Run it again without the variable
   to undo. A plain ufw rule would not work, because Docker bypasses ufw.

### 6. Cron jobs

Every job is off until its `*_SCHEDULER_ENABLED` is `true` and its
`*_SCHEDULER_SECRET` has at least 32 characters. Enable one at a time:

```bash
nano .env && dc up -d
dc exec cron run-job notifications NOTIFICATIONS_SCHEDULER /internal/notifications/run
dc logs cron --since 10m
```

`accounts` permanently deletes accounts whose 30-day grace period has ended.

### 7. Prove the backup

```bash
dc exec backup /backup/nightly.sh
./backup/restore-test.sh
```

If B2 rejects the uploads because of a missing checksum, set
`B2_REQUEST_CHECKSUM=WHEN_SUPPORTED` and run `dc up -d`.

## Deploy

Every push to `main` whose "Test and build" job passes is deployed. By hand: **Run workflow** in GitHub, or,
for an image the server can pull, `./deploy.sh <commit>`.

Migrations run once, before the new version starts. Requests wait up to 30 seconds
while the API restarts.

## Rollback

If the new version is not healthy, the previous one is started automatically.
By hand:

```bash
./deploy.sh --rollback
```

This does not undo migrations. The old code must work with the new tables, which is
why drops and renames follow `docs/destructive-migrations.md`.

## Backups

| What                  | Kept                              | Encrypted with       |
| --------------------- | --------------------------------- | -------------------- |
| Base backup + all WAL | 14 days, restorable to any second | `WALG_LIBSODIUM_KEY` |
| `pg_dump`             | 8 weekly, 12 monthly              | `WALG_LIBSODIUM_KEY` |
| Shop images           | 14 days                           | `WALG_LIBSODIUM_KEY` |
| `.env` and `secrets/` | 14 days                           | your age key         |

Product photos and receipts live in Google Cloud Storage and are not included.

PostgreSQL closes a WAL file at least every 60 seconds while there is activity, so
losing the server costs about a minute of data.

If uploads keep failing, WAL collects on the server's disk until it is full.
The nightly job reports this, so set `BACKUP_PING_URL` to a monitor that alerts when
a run is missed. Run `./backup/restore-test.sh` every month.

## Restore

```bash
./backup/restore.sh                              # newest state
./backup/restore.sh '2026-01-31 14:05:00 UTC'    # just before a mistake
```

The API is offline meanwhile. The restore goes into a new volume; the old one stays
and is switched back if anything fails. Afterwards run `/backup/nightly.sh`.

A target later than the last recorded transaction fails with "recovery ended before
configured recovery target was reached". Restore the newest state instead.

One weekly or monthly dump, into a separate database:

```bash
dc exec backup wal-g st ls logical/monthly/
dc exec backup sh -c 'wal-g st get logical/monthly/NAME.dump.zst /tmp/d && createdb inspect && pg_restore --no-owner -d inspect /tmp/d; rm -f /tmp/d'
```

Shop images:

```bash
dc exec backup wal-g st ls shop-images/
dc exec -T backup sh -c 'wal-g st get shop-images/NAME.tar.zst /tmp/i.tar && cat /tmp/i.tar; rm -f /tmp/i.tar' | dc exec -T api tar -xf - -C /app/storage
```

## The server is gone

1. New Ubuntu 24.04 server: `server-setup.sh`.
2. Copy the files as in setup step 4, but do not create a new `.env`.
3. Download the newest `config/*.tar.age` from the backup bucket and open it on your
   computer: `age -d -i zomaal-backup.key FILE | tar -x`. Copy `.env` and `secrets/`
   to `/opt/zomaal`, then `chmod 600 .env`.
4. In `.env`, set `IMAGE_TAG=none` and `POSTGRES_VOLUME=zomaal_prod_postgres_data`.
   If the old server may be compromised, also create a new B2 key.
5. **Before starting anything else:** `./backup/restore.sh`. If the stack was started
   first, its empty database cannot overwrite the backups, but its archiving fails.
6. Deploy: `./deploy.sh <commit>`. On Google Cloud, update `VPS_INSTANCE` in GitHub if
   the server has a new name.
7. Restore the shop images as above.
8. Move the fixed IP to the new server, or point the DNS record at the new IP. An
   `sslip.io` address changes with the IP.
9. Run `/backup/nightly.sh`.

## Resize to 8 vCPU / 16 GB

Take a backup, resize in the provider's panel, then change the lines marked `TUNE` in
`docker-compose.prod.yml`, commit and deploy. PostgreSQL restarts.

| Setting                            | 8 GB  | 16 GB |
| ---------------------------------- | ----- | ----- |
| `shared_buffers`                   | 2GB   | 4GB   |
| `effective_cache_size`             | 5GB   | 11GB  |
| `work_mem`                         | 16MB  | 32MB  |
| `maintenance_work_mem`             | 256MB | 512MB |
| `postgres` `mem_limit`             | 4g    | 8g    |
| `api` `NODE_OPTIONS` heap          | 1024  | 2048  |
| `api` `mem_limit`                  | 1536m | 3g    |
| `redis` `--maxmemory`              | 512mb | 1gb   |
| `redis` `mem_limit`                | 768m  | 1536m |
| `backup` `WALG_UPLOAD_CONCURRENCY` | 4     | 8     |

Growing the disk usually cannot be undone, so resize only CPU and memory if you may
want to go back.

## Rotate a secret

Change it in `.env`, then `dc up -d`, which restarts what uses it.

| Secret                                 | Note                                                                                |
| -------------------------------------- | ----------------------------------------------------------------------------------- |
| `JWT_SECRET`, `SUPER_ADMIN_JWT_SECRET` | Signs everyone out                                                                  |
| `POSTGRES_PASSWORD`                    | First `dc exec -u postgres postgres psql -U zomaal`, then `\password`               |
| `REDIS_PASSWORD`, `*_SCHEDULER_SECRET` | Nothing else to do                                                                  |
| `*_ENCRYPTION_KEY`                     | **Do not change.** Saved courier and store connections become unreadable            |
| `WALG_LIBSODIUM_KEY`                   | Older backups still need the old key. Use a new `WALG_*_PREFIX` and back up at once |
| `BACKUP_AGE_RECIPIENT`                 | Keep the old private key for older copies                                           |
| Provider secrets                       | Change them in the provider's console at the same time                              |

## Addresses to register with providers

Nothing in `src/` contains a `run.app` address. These places do:

- `.env.example`: sample values for the Shopify, YouCan, Lightfunnels, TikTok and
  Snapchat addresses.
- `shopify.app.toml` and `shopify.app.zomaal.toml`: `application_url` and the redirect
  URL. These are **not** environment variables: change them and run
  `shopify app deploy` at the switch.
- `README.md` and dated reports under `docs/`: information only.

Register these with your real host name. Most consoles accept several redirect URLs,
so add the new one before the switch and remove the old one later.

| Provider       | Address on `https://api.example.com`                        | `.env`                                                            |
| -------------- | ----------------------------------------------------------- | ----------------------------------------------------------------- |
| Shopify        | `/auth/shopify/callback`, webhooks `/webhooks/shopify`      | `SHOPIFY_APP_URL`, `SHOPIFY_REDIRECT_URI`                         |
| YouCan         | `/auth/youcan/callback`                                     | `YOUCAN_APP_URL`, `YOUCAN_REDIRECT_URI`                           |
| Lightfunnels   | `/auth/lightfunnels/callback`                               | `LIGHTFUNNELS_APP_URL`, `LIGHTFUNNELS_REDIRECT_URI`               |
| Snapchat Ads   | `/auth/snapchat-ads/callback`                               | `SNAPCHAT_ADS_REDIRECT_URI`                                       |
| TikTok Ads     | `/auth/tiktok/callback`                                     | `TIKTOK_ADS_REDIRECT_URI`                                         |
| Google Ads     | `/auth/google-ads/callback`                                 | `GOOGLE_ADS_REDIRECT_URI`                                         |
| Meta Ads       | `/auth/meta-ads/callback`                                   | `META_ADS_REDIRECT_URI`                                           |
| Meta WhatsApp  | `/webhooks/whatsapp`, and the domain for Embedded Signup    | `META_WHATSAPP_WEBHOOK_VERIFY_TOKEN`                              |
| Meta app       | `/privacy-policy/`, `/data-deletion/`, `/terms-of-service/` | `PRIVACY_POLICY_URL`, `DATA_DELETION_URL`, `TERMS_OF_SERVICE_URL` |
| Stripe         | `/webhooks/stripe`. Sandbox staging only at present         | `STRIPE_PUBLIC_BASE_URL`                                          |
| QuickLivraison | `/shipping/quicklivraison/webhook`                          | `QUICKLIVRAISON_WEBHOOK_SECRET`                                   |
| Sendit         | `/shipping/sendit/webhook`                                  |                                                                   |
| ForceLog       | `/shipping/forcelog/webhook`                                | Each merchant adds it in their own account                        |
| OzoneExpress   | `/shipping/ozoneexpress/webhook`                            | Each merchant adds it in their own account                        |
| Ameex          | `/shipping/ameex/webhook`                                   | Each merchant adds it in their own account                        |
| Olivraison     | `/shipping/olivraison/webhook/<token>`, one per store       | `OLIVRAISON_WEBHOOK_BASE_URL`                                     |

The mobile app must use the new address too.

## Monitoring

Use a free monitor such as UptimeRobot or Better Stack:

- HTTPS check of `https://api.example.com/health` every 5 minutes, or more often if
  the plan allows. Require the text `Hello Zomaal!`. Alert after 2 failures.
- Certificate expiry: alert 14 days before.
- Heartbeat with a period of 1 day and 3 hours of grace. Put its URL in
  `BACKUP_PING_URL`.
- In the provider's panel: disk above 80%.

## Plan: move the data from Cloud SQL

**Not done yet, and a separate decision.** Practise it once before the real move.

Before:

1. Copy `JWT_SECRET`, `SUPER_ADMIN_JWT_SECRET` and every `*_ENCRYPTION_KEY` from Cloud
   Run into `.env`. Without the same keys, saved connections cannot be read.
2. Keep `PRODUCT_IMAGE_BUCKET` on the current bucket. Shop images are also there today,
   so use `SHOP_IMAGE_STORAGE=gcs`, or copy them into the volume first.
3. Deploy the same commit on both sides. Leave every VPS cron job off, so nothing is
   sent twice.
4. Register the new provider addresses.

In the maintenance window:

1. Pause the Cloud Scheduler jobs, then stop traffic to Cloud Run so nothing writes.
2. Through the Cloud SQL Auth Proxy: `pg_dump -Fc --no-owner --no-acl`.
3. On the VPS, stop `api` and `cron`, recreate an empty `zomaal` database, and run
   `pg_restore --no-owner --no-acl --exit-on-error`. The dump already contains the
   migration history.
4. Run `dc run --rm --no-deps api npx prisma migrate deploy`; it should find nothing to do.
5. Compare row counts of the main tables and the order and expense totals on both sides.
6. Start `api`. Test login, an order, a photo, and one courier and one store connection.
7. Switch the app and providers to the new address. Enable the cron jobs one by one.
8. Run `/backup/nightly.sh` and `restore-test.sh`.

Going back is simple until the VPS accepts its first write: resume Cloud Run and its
scheduler. After that, new data would have to be moved back.

Keep Cloud SQL, stopped, for two weeks.
