# ReturnDesk API

Backend for the AEIDTH RMA & repair portal: dealer onboarding, warranty verification against the
products registry, RMAs, repairs, Shiprocket pickups/returns and live notifications (Socket.io).

- Node.js 22, Express 5, PostgreSQL, S3-compatible storage (AWS S3 / Cloudflare R2), Gmail SMTP, Shiprocket
- Frontend: separate Next.js app (`returndesk-frontend`), deployed on Vercel

## Local development

```bash
npm ci
cp .env.example .env            # fill in; for local Postgres set DB_SSL=false, NODE_ENV=development
npm run migrate                 # applies database/migrations/*.sql in order (tracked in schema_migrations)
npm run create-admin -- you@example.com 'a-strong-password' "Your Name"   # first SUPER_ADMIN
npm run dev                     # nodemon on PORT (default 3000; the frontend expects 5000 → set PORT=5000)
npm test                        # unit tests (node:test)
```

## Production deployment (VPS + PM2 + Nginx, managed Postgres, frontend on Vercel)

| Piece | Where | Domain |
| --- | --- | --- |
| Frontend (Next.js) | Vercel | `support-charger.aeidth.com` |
| API + Socket.io | VPS (PM2 + Nginx) | `api.support-charger.aeidth.com` |
| PostgreSQL | managed provider | — |

**DNS (at the aeidth.com DNS provider):**
- `support-charger` → CNAME to the target Vercel shows when you add the domain (usually `cname.vercel-dns.com`)
- `api.support-charger` → A record to the VPS public IP

### 1. One-time server setup (Ubuntu)

```bash
# Node 22 + PM2
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs nginx
sudo npm install -g pm2

# App
git clone https://github.com/<you>/returndesk-backend.git /srv/returndesk-api
cd /srv/returndesk-api
npm ci --omit=dev
cp .env.example .env && nano .env    # see "Environment" below
chmod 600 .env
```

### 2. Database

Create the database on your managed provider, put its URL in `DATABASE_URL`, set `DB_SSL=true`
(or `DB_SSL_CA=/path/to/ca.pem` for RDS), then:

```bash
npm run migrate
npm run create-admin -- admin@yourcompany.com 'a-strong-password' "Admin"
```

### 3. Start with PM2

```bash
pm2 start ecosystem.config.cjs --env production
pm2 save
pm2 startup            # run the command it prints, so the API starts on reboot
pm2 install pm2-logrotate   # rotates PM2's own stdout/err logs (app logs in logs/ rotate themselves)
```

Keep it at **one instance** — Socket.io rooms and rate-limit counters are in memory (see `ecosystem.config.cjs`).

### 4. Nginx + HTTPS

```bash
sudo cp deploy/nginx/returndesk-api.conf /etc/nginx/sites-available/returndesk-api
sudo ln -s /etc/nginx/sites-available/returndesk-api /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo apt-get install -y certbot python3-certbot-nginx && sudo certbot --nginx -d api.support-charger.aeidth.com
```

Set `TRUST_PROXY=1` in `.env` (Nginx is one proxy hop) and `pm2 reload returndesk-api`.
Firewall: only 22/80/443 open — the API port (5000) should not be reachable from outside.

### 5. Storage bucket (S3 / R2)

- **CORS** — browsers upload directly with presigned PUT URLs: apply `deploy/s3/cors.json`
  (replace the origin with your Vercel/app domain).
  `aws s3api put-bucket-cors --bucket <bucket> --cors-configuration file://deploy/s3/cors.json`
- **Lifecycle** — uploads land in `tmp/` and are moved out when an RMA is created; abandoned ones must expire:
  `aws s3api put-bucket-lifecycle-configuration --bucket <bucket> --lifecycle-configuration file://deploy/s3/lifecycle.json`
  (R2: set the same rules in the dashboard → bucket → Settings.)
- `S3_PUBLIC_URL` must serve objects publicly (public bucket / R2 public domain / CDN) — attachment links use it.

### 6. Shiprocket webhook

In Shiprocket → Settings → API → Webhooks, set the tracking webhook URL to
`https://api.support-charger.aeidth.com/api/webhooks/courier-tracking` and the token to
`<SHIPROCKET_WEBHOOK_SECRET>` (Shiprocket sends it in the `x-api-key` header; Shiprocket rejects
webhook URLs containing the word "shiprocket", hence this path).

### 7. Frontend (Vercel)

- Import the `returndesk-frontend` repo in Vercel, framework preset Next.js.
- Environment variable: `NEXT_PUBLIC_API_URL=https://api.support-charger.aeidth.com/api` (rebuild after changing it).
- Add the Vercel/app domain to the API's `ALLOWED_ORIGINS` (comma-separated) and to the bucket CORS.

### Updating a running server

```bash
cd /srv/returndesk-api
git pull
npm ci --omit=dev
npm run migrate
pm2 reload returndesk-api
```

### Health check

`GET /health` → `200 {"status":"ok"}` when the API and database are reachable, `503` otherwise.

## Environment

All variables are documented in [`.env.example`](.env.example). The server refuses to start if a required
one is missing. Key production settings:

| Variable | Production value |
| --- | --- |
| `NODE_ENV` | `production` (also disables localhost CORS and hides stack traces) |
| `ALLOWED_ORIGINS` | your frontend domain(s), comma-separated |
| `TRUST_PROXY` | `1` behind Nginx |
| `DB_SSL` | `true` for managed Postgres |
| `JWT_SECRET`, `OTP_SECRET` | long random strings — changing `JWT_SECRET` logs everyone out |
