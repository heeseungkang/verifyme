---
name: email-receiver worker build
description: How to typecheck and test the Cloudflare email worker (outside pnpm workspace tools)
---

The worker lives in `workers/email-receiver/`. `workers/*` IS in the pnpm workspace.

**Typecheck:** `npx tsc --noEmit` inside `workers/email-receiver/`.

**Run tests (no vitest/jest):** bundle with esbuild then invoke node --test:
```
ESBUILD=$(find /home/runner/workspace/node_modules/.pnpm -name esbuild -path '*/bin/esbuild' | head -1)
$ESBUILD src/dkim.test.ts --bundle --platform=node --format=cjs \
  --outfile=/tmp/dkim.test.cjs --external:node:test --external:node:assert/strict
node --test /tmp/dkim.test.cjs
```

**Why:** `@cloudflare/workers-types` conflicts with node:test when bundled normally; esbuild with externals sidesteps it cleanly.

**Deploy:** `npx wrangler deploy --env production` inside `workers/email-receiver/`.
