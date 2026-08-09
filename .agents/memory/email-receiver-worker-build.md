---
name: email-receiver worker build/typecheck
description: workers/ was outside the pnpm workspace, so store GC silently removed its deps. Fixed by adding workers/* to the workspace.
---
The Cloudflare Email Worker lives in `workers/email-receiver`. Originally it was NOT in the pnpm-workspace `packages:` list, so `pnpm store` GC silently removed the `.pnpm/@cloudflare+workers-types@...` and `wrangler@...` store directories while leaving dangling symlinks. `pnpm run typecheck` failed with `TS2688 Cannot find type definition file for '@cloudflare/workers-types'`.

**Fix (task #24):** added `workers/*` to `pnpm-workspace.yaml` packages list so the worker is a first-class workspace project; `pnpm install` repopulated the store and `tsc --noEmit` now passes. Also fixed real type errors the typecheck then surfaced in `dkim.ts` (`params.h` is a colon-delimited string, not array; drop `HashAlgorithmIdentifier` cast) and `index.ts` (`TextDecoder` requires `ignoreBOM` in @cloudflare/workers-types).

**Why:** `workers/*` must remain in the workspace packages list — removing it re-exposes the store to GC and rebreaks typecheck.
**How to apply:** Any new worker in `workers/` gets installed and typechecked by the normal `pnpm install`. Run typecheck with `pnpm --filter @workspace/email-receiver-worker run typecheck`.
