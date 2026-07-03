---
name: Secrets vs plaintext userenv migration
description: What actually changes (and doesn't) when moving a credential from .replit userenv to Replit Secrets
---

Moving a credential from `.replit` `[userenv.shared]` (plaintext) to Replit
Secrets requires no application code changes when the code already reads the
value via `process.env.KEY`. Both userenv vars and Secrets are injected into
the process environment identically at runtime — `process.env.KEY` cannot
tell which source it came from.

**Why:** Verified this while migrating `CERT_P12_B64`/`CERT_PASS` off
plaintext storage: after adding the Secret and deleting the plaintext
userenv key, `isSharedCertAvailable()` (which just checks
`process.env.CERT_P12_B64` / `process.env.CERT_PASS`) kept working with zero
edits, confirmed via `/proc/<pid>/environ` on the restarted server process.

**How to apply:** For this kind of migration the only real steps are:
1. `requestEnvVar({ requestType: "secret", keys: [...] })` to get the value
   into Secrets (agents cannot set secret values directly).
2. `deleteEnvVars({ keys: [...], environment: "shared" })` to remove the
   plaintext copy from `.replit`.
3. Restart the workflow(s) that read the value and verify via
   `viewEnvVars()` / process environ inspection — don't assume, confirm.
No source changes needed unless the code was reading the value from
somewhere other than `process.env` (e.g. a config file baked at build time).
