---
name: SMS forwarding verify harness
description: Repeatable check that the built APK has no unsubstituted webhook placeholders, the URL is baked, and signing round-trips (200 vs 401).
---

# SMS forwarding integrity harness

A repeatable check guards against the "SMS silently dropped because config was
missing" regression. Two layers:

- **Build-time guard** in `scripts/build-apk.sh` (step 8): after signing, it
  unzips `classes.dex` and fails the build if any `__WEBHOOK*` placeholder
  remains or the injected `WEBHOOK_URL` string is absent. So a misbuilt APK
  never ships.
- **Full harness**: `pnpm --filter @workspace/api-server run verify:sms`
  (`artifacts/api-server/scripts/verify-sms-forwarding.ts`). Builds the APK
  (or `SKIP_APK_BUILD=1` to inspect the committed APK when no Android SDK),
  checks the dex, then spins up the real `sms` router with app.ts's rawBody
  middleware on an ephemeral port and asserts a device-secret-signed payload
  → 200 while a bad signature → 401. It inserts a temp `sms_devices` row and
  deletes it in `finally`.

**Why:** the webhook now authenticates against per-device secrets in the
`sms_devices` table (no global secret baked in the APK), so the round-trip
test must create a real device row, not use `SMS_WEBHOOK_SECRET`.

**How to apply:** the harness needs the dev DB schema present. A fresh
isolated environment may have an empty `DATABASE_URL` DB — run
`pnpm --filter @workspace/db run push` first (the harness prints this hint if
the insert fails). 200 here means auth passed even though no OTP session
matches; that is the intended signal.
