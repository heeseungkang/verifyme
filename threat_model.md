# Threat Model

## Project Overview

Verifyme.kr is a Korean identity verification API service. It allows developers to verify end-user identities via Korean mobile carriers (SKT, KT, LGU+) using browser automation (Playwright), SMS-based reverse verification, and email-based carrier verification. Users (developers/businesses) register, get API keys, and call the API to initiate and poll verification sessions. An admin console manages users, plans, API keys, and SMS receiver devices.

**Tech stack:** Node.js 24, Express 5, TypeScript, PostgreSQL (Drizzle ORM), React (Vite), Expo (Android SMS receiver app), Cloudflare Workers (email inbound), Playwright + stealth.

**Deployed at:** https://verime.kr, https://api.verifyme.kr, https://admin.verify.me.kr (public autoscale deployment)

## Assets

- **User credentials & sessions** — Email/password accounts, Kakao/Naver OAuth identities, JWT session tokens (7-day stateless), API keys (SHA-256 hashed in DB). Compromise → impersonation, quota theft, billing fraud.
- **API keys** — Grant access to carrier/SMS/email verification services. Billed per use. Compromise → fraudulent charges against the key owner's account.
- **Verification session data (PII)** — Korean name, resident registration number fragment, phone number, birthdate, gender returned by carrier verification. Highly sensitive personal data under Korean law (PIPA).
- **Admin credentials & impersonation tokens** — Admin JWT tokens (2-hour) allow full system access: user management, plan changes, session inspection, device registration.
- **Webhook/HMAC secrets** — `EMAIL_INBOUND_SECRET` for Cloudflare→server, per-device HMAC secrets for SMS receiver Android devices. Compromise → forged inbound messages.
- **Application secrets** — `JWT_SECRET`, `DATABASE_URL`, `CAPSOLVER_API_KEY`, `SOCKS5_PROXY_URL`, `SSH_GATEWAY_KEY_B64`, OAuth client secrets. Cloud metadata endpoint access (SSRF) could yield these.
- **Billing and quota state** — Monthly carrier verification counts, plan caps, overage rates. Race conditions and quota bypass can cause revenue loss.

## Trust Boundaries

- **Public internet → API server** — All unauthenticated or API-key-authenticated requests. API key is the primary auth credential for customer-facing verification endpoints. Admin endpoints additionally require JWT + IP whitelist.
- **API server → Korean carrier portals** — Playwright automation. Credentials and CAPTCHA keys are application secrets.
- **API server → PostgreSQL** — Full trust; all queries use Drizzle ORM parameterized statements. No raw SQL construction from user input observed.
- **Android SMS receiver → API server** — HMAC-SHA256 per-device secret. Server validates before accepting inbound SMS data.
- **Cloudflare Email Worker → API server** — HMAC-SHA256 (`EMAIL_INBOUND_SECRET`). Server validates in production; skips in dev if unset.
- **Resend webhook → API server** — Svix signature validation with `RESEND_WEBHOOK_SECRET`.
- **API key holder → verification session data** — API key holders create sessions and receive PII results. They must only access their own sessions.
- **Admin operators → admin console** — IP whitelist + JWT with `isAdmin=true` DB check. Admin can impersonate any user.

## Scan Anchors

**Production entry points:**
- `artifacts/api-server/src/app.ts` — Express app root, route registration
- `artifacts/api-server/src/routes/` — All HTTP endpoints
- `artifacts/api-server/src/middlewares/` — Auth/quota enforcement

**Highest-risk areas:**
- `requireAdminIp.ts` + `requireAdmin.ts` — Admin gate (IP whitelist bypass possible)
- `routes/carrier.ts`, `routes/verify.ts` — Carrier verification with webhook_url SSRF surface
- `routes/identity-verification.ts` — webhook_url + redirect_url storage and delivery
- `routes/email.ts` — Email verification session matching (no DKIM, trusts From header)
- `lib/jwt.ts` — Stateless JWT, no revocation
- `routes/sms.ts` — SMS webhook HMAC validation

**Public / authenticated / admin surfaces:**
- Public: `/v1/auth/*`, `/v1/verify/kakao/callback`, `/v1/sms/webhook`, `/v1/email/inbound/*`
- Authenticated (JWT): Dashboard routes, key management, usage, history
- API key authenticated: All `/v1/verify/*`, `/v1/carrier/*`, `/v1/identity-verifications/*`
- Admin only: `/admin/*` (requireAdminIp + requireAdmin)

**Dev-only / ignore:**
- `artifacts/mockup-sandbox/` — design mockups, not production code
- `artifacts/sms-receiver/server/serve.js` — static file server for Android app distribution, separate deployment

## Threat Categories

### Spoofing

OAuth state is signed JWT (not stored server-side). SMS HMAC uses per-device secrets with `timingSafeEqual`. Email inbound uses HMAC in production. However, email carrier verification trusts the SMTP `From:` header to identify the carrier without DKIM validation — spoofed From headers can bypass verification. Admin JWT tokens are 2-hour but not revocable; user JWTs are 7-day with no revocation on password reset.

All API endpoints that access user data MUST require a valid JWT or API key. Admin endpoints MUST also enforce IP whitelist AND database `isAdmin` check.

### Tampering

The IP whitelist for admin routes reads the raw `X-Forwarded-For` header as a fallback alongside `req.ip`. With `trust proxy: true`, a client-injected `X-Forwarded-For` value flows into `req.ip`, making the whitelist bypassable. The redundant raw header check provides an additional bypass vector.

Webhook delivery uses stored `webhook_url` values from API key holders; no SSRF allowlist prevents probing internal services or cloud metadata.

### Information Disclosure

Phone numbers are logged in Cloudflare email-receiver worker console.log. OTPs may appear in server logs. Admin impersonation tokens grant full admin-level access for 2 hours. Session PII (name, phone, birthdate) is returned to API key holders; no field-level encryption at rest.

### Denial of Service

No rate limiting observed on public endpoints beyond the monthly quota cap for carrier verification. SMS webhook and email inbound endpoints are public (protected by HMAC/signature but no rate limit). Playwright browser pool is bounded by session cleanup; no explicit concurrency limit per API key.

### Elevation of Privilege

Any admin can impersonate any other admin (no self-impersonation restriction). If IP whitelist is bypassed (X-Forwarded-For spoofing), a remote attacker reaching the admin endpoints can impersonate any user, change plans, and access all session data. A stolen 7-day JWT remains valid after password reset, allowing continued access.
