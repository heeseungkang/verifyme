---
name: email-receiver worker build/typecheck
description: workers/ is outside the pnpm workspace; worker typecheck fails on a broken @cloudflare/workers-types store entry.
---
The Cloudflare Email Worker lives in `workers/email-receiver`, which is NOT in the pnpm-workspace `packages:` list (only `artifacts/*`, `lib/*`, `scripts` are). So `pnpm install --filter @workspace/email-receiver-worker` matches no project and root installs never populate its deps.

`pnpm run typecheck` there fails with `TS2688 Cannot find type definition file for '@cloudflare/workers-types'` because the `.pnpm` virtual store entry for `@cloudflare+workers-types@4.20260626.1` is empty/broken (symlink exists, content missing). This failure predates any code change — it is environmental, not a regression.

**Why:** The worker is a standalone wrangler-deployed package; its toolchain is detached from the monorepo.
**How to apply:** Validate worker TS by syntax-checking with esbuild (workspace-root esbuild transforms the files fine) or by rendering `@cloudflare/workers-types` content back into the store. A `pnpm install` run from `workers/email-receiver` treats the whole repo as the workspace root and doesn't fix the broken store entry.
