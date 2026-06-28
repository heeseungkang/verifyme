---
name: SMS forwarding probe monitoring
description: How the production SMS-forwarding webhook is health-checked, alerted on, and surfaced in the admin console.
---

# SMS forwarding health-check (probe) monitoring

An in-process scheduler in the api-server periodically probes the production SMS
webhook and alerts on failure. Pieces:

- `lib/sms-probe.ts` `runSmsForwardingProbe()` — pure HTTP+crypto: signs a
  payload with a device secret, posts to the prod webhook (expect 200), and posts
  a bad signature (expect 401). Returns `{configured, ok, detail, latencyMs}`.
  Shared by both the scheduler AND `scripts/verify-sms-forwarding.ts` step 5 —
  keep it the single source of truth; don't duplicate probe logic.
- `lib/sms-probe-scheduler.ts` — runs every 5 min, records each result in the
  `sms_probe_results` table, prunes rows >7 days, and emails on **status
  transition only** (ok→fail and fail→ok) so it never spams every cycle.
- `lib/email.ts` `sendSmsProbeAlert()` — recipients from `ALERT_EMAIL`
  (comma-separated). Reuses the existing Resend client.
- `GET /admin/sms-probe` + admin-web SMS Receiver page card show latest status.

**Why gated:** the scheduler only runs when `NODE_ENV=production` OR
`SMS_PROBE_ENABLED=1`. Secrets are global (not env-scoped), so without this gate
the dev container would probe the prod webhook and fire false alerts.

**How to apply:** the probe needs three operator-provided values that are NOT
settable from an isolated task env (the probe device must exist in the prod DB):
`PROD_DEVICE_ID`, `PROD_DEVICE_SECRET` (register a dedicated device in the admin
console first), and `ALERT_EMAIL`. Until set, the probe no-ops (`configured:false`)
and the admin card shows "비활성". A valid-sig 401 means the prod device row is
missing/revoked or the secret mismatches.
