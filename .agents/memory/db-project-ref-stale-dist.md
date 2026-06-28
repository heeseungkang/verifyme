---
name: api-server typecheck phantom @workspace/db errors
description: Why standalone tsc on api-server reports missing @workspace/db exports, and how to clear it
---
Running `tsc --noEmit` directly on `artifacts/api-server` can report TS2305 "Module '@workspace/db' has no exported member 'X'" for tables that ARE exported from `lib/db/src/schema`.

**Why:** api-server consumes `@workspace/db` via TS **project references** (`references: [{path: ../../lib/db}]`), so the type checker reads `lib/db/dist/*.d.ts`, not `src`. That dist is emitted by `tsc --build` and goes stale when new schema files are added. Runtime (tsx/vite) resolves the package `exports` map → `src` directly, so the app works fine even while standalone `--noEmit` shows phantom errors.

**How to apply:** Don't treat these as real errors. Rebuild declarations with `pnpm --filter ./artifacts/api-server exec tsc --build` (regenerates `lib/db/dist`), then re-check. Pre-existing `lib/carriers/*` DOM errors (document/window in `page.evaluate`) are also unrelated noise.
