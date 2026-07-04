---
name: Production routing reaches api-server via /api path
description: Which domains/paths reach api-server in prod; path-based router; prod runs a stale webhook secret.
---

# Production routing for api-server

The deployment uses Replit's **path-based application router** (each artifact `artifact.toml` has `router = "path"` with `paths`). All custom domains share the same path routing — there is NO per-subdomain routing. So `api.verify.me.kr` is just an alias of the same deployment, not a separate API host.

Path mapping (verified): `/` → verifyme-web SPA; `/api/...` → api-server (paths=["/api"]); `/admin-web/` → admin-web.

**Reachable webhook in prod:** `https://<stable-domain>/api/v1/sms/webhook` (e.g. `api.verify.me.kr` or `verify.me.kr`). Verified: `/api/healthz` → 200 `{"status":"ok"}`; webhook bad HMAC → 401 JSON from api-server. The `/` mount in `app.ts` is effectively dead in prod because the router sends `/` to verifyme-web, never api-server. Use the `/api` prefix.

**APK default webhook URL** is `https://api.verify.me.kr/api/v1/sms/webhook` (set in `scripts/build-apk.sh`). Do not default to `$REPLIT_DEV_DOMAIN` — it disappears when the workspace sleeps.

**Third-party OAuth callback URLs must also carry the `/api` prefix in prod.** Any redirect_uri built from `req.originalUrl`-derived prefix logic (e.g. Naver login) will be `https://verify.me.kr/api/v1/.../callback` in prod because the frontend calls the start endpoint through `/api/...`. If the external provider's console has the callback registered *without* `/api`, the provider rejects before ever hitting our server (e.g. Naver's "관리자 확인 필요", with zero `/callback` log lines even though `/start` returns 302 repeatedly) — always register the `/api`-prefixed URL for path-routed prod deployments.

**Prod runs a STALE webhook secret.** Secrets are global, but the autoscale deployment snapshots them at publish time. A correctly-signed request using the *current* dev-container `SMS_WEBHOOK_SECRET` returns **200 locally** but **401 in prod** — proof prod was published before the current secret. Any APK rebuild (which bakes the current secret) requires a **re-publish** so prod's runtime secret matches the APK. Without re-publishing, the webhook 401s regardless of routing.
