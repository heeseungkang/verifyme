---
name: Production routing does not reach api-server
description: Which domains reach the api-server in prod vs dev — webhook only works on the dev URL.
---

# Production routing for api-server

As of 2026-06-27, **no production domain routes to `api-server`**:
- `https://verifyme-kr.replit.app/...` → 404 on every path (GET & POST).
- `https://api.verify.me.kr/...` → returns the **verifyme-web SPA HTML** (200) for all paths, including `/v1/sms/webhook`. It is NOT the API server despite the name.

The only endpoint that actually reaches `api-server` is the **dev URL**: `https://$REPLIT_DEV_DOMAIN/api/v1/sms/webhook` (routes mounted at `/api` for dev and `/` for prod in `api-server/src/app.ts`). Verified end-to-end: valid HMAC → `200 {matched:false,reason:no_session_match}`, bad sig → `401`.

**Implication:** anything depending on a reachable webhook (the SMS Receiver APK) must use the dev URL until a stable prod route to `api-server` is set up. Don't trust `verifyme-kr.replit.app` or `api.verify.me.kr` as the API base in prod without re-verifying routing.
