---
name: API router admin shadowing
description: Why routers registered after adminRouter in the api-server inherit admin+IP enforcement, even when their own routes only declare requireApiKey.
---

In `artifacts/api-server/src/routes/admin.ts`, `adminRouter` calls path-less
`router.use(requireAdminIp)` and `router.use(requireAdmin)` at the top. Because
`routes/index.ts` mounts every sub-router with a path-less `router.use(...)`, a
request that doesn't match any earlier router *falls through into adminRouter*,
where those two middlewares run for ALL paths (not just `/admin/*`) and reject
non-admin / non-whitelisted-IP callers before control ever reaches the routers
registered after it.

**Consequence:** every route in a router registered AFTER adminRouter in
`routes/index.ts` (currently apkRouter and idCardRouter) is effectively
admin-only + IP-whitelisted, regardless of the `requireApiKey(...)` middleware
declared on the individual route. E.g. `POST /v1/verify/id-card/request` returns
`{"error":"Authorization header required"}` (from `requireAdmin.ts`, JWT-based)
for a no-auth or X-API-Key caller, while `POST /v1/verify/carrier/request`
(verifyRouter, registered BEFORE adminRouter) returns
`{"error":"X-API-Key header required"}` (from `requireApiKey`).

**Why it matters:** don't assume a route is reachable by API-key customers just
because it declares `requireApiKey`. Check its position relative to adminRouter.
The id-card flow works in practice only because the web test panel sends an admin
Bearer JWT (the operator is admin) and the operator's IP is whitelisted.

**How to apply:**
- To expose an id-card/apk route to normal API-key holders, move that router
  ABOVE adminRouter in `routes/index.ts` (or scope adminRouter's middleware to a
  `/admin` path prefix). Do NOT do this silently — it changes the security
  posture of every admin route.
- Adding `requireAdmin` (the `requireApiKey.ts` one) directly on admin-only
  routes like the cert setup endpoints is still worthwhile defense-in-depth: it
  keeps the intent explicit and survives any future router reordering.

**Trap when debugging a mystery 403:** `routes/auth.ts` (email/password
signup/login) registers paths WITHOUT a `/v1` prefix (e.g. `/auth/signup`,
mounted at `/api/auth/signup` in dev), unlike most other routers (kakao-auth,
naver-auth, verify, carrier, etc.) which hardcode `/v1/...` in their own route
strings. Calling `/api/v1/auth/signup` (guessed by analogy with the other
routers) doesn't 404 — it falls through every router, lands in adminRouter's
path-less IP guard, and returns `{"error":"Access denied: your IP is not
authorized."}`, which looks exactly like a real IP allowlist problem. Always
confirm the exact route string in the source file before assuming a 403 is a
whitelist issue.
