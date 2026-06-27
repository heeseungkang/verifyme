---
name: SMS webhook per-device secret
description: Webhook auth uses per-device secrets in sms_devices, not a global SMS_WEBHOOK_SECRET baked into the APK.
---

The SMS receiver webhook (`POST /v1/sms/webhook`) no longer uses a single global
`SMS_WEBHOOK_SECRET`. That env var is deprecated/unused.

**Model:** each receiver device has its own secret stored in the `sms_devices`
table (label, secret, revokedAt, lastUsedAt). The APK build (`scripts/build-apk.sh`)
bakes NO secret into the binary (placeholder replaced with empty string). The
operator registers a device in the admin console (SMS Receiver page →
`POST /admin/sms-devices`), which returns the secret ONCE, and pastes it into the
app's secret field. Webhook verification matches the HMAC against any non-revoked
device secret (optional `X-Device-Id` header for a fast single-row lookup).

**Why:** the old global secret was baked into a publicly downloadable APK
(`GET /v1/sms-receiver.apk`), so anyone could extract it and forge webhook calls.
Per-device secrets mean a leaked/extracted/old secret is rejected once the device
is revoked, and revocation is per-device.

**How to apply:**
- Never reintroduce a global env-secret fallback in `verifyWebhookSignature`
  (api-server `routes/sms.ts`) — that would re-accept old/extracted secrets and
  defeat the whole fix.
- Any physical device must be re-provisioned with a per-device secret; a device
  still carrying the old global secret will get 401 until re-registered.
- secrets are stored plaintext in `sms_devices.secret` (needed to recompute HMAC),
  same trust level as the former env var — never log or return them except on the
  one-time create response.
