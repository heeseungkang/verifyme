---
name: code_execution sandbox Node.js resolution quirks
description: process.env and bare npm-package imports don't work normally inside the code_execution JS sandbox; workarounds for ad-hoc testing scripts (e.g. signing a JWT, hashing a password) that need packages already installed in the pnpm workspace.
---

Inside the `code_execution` tool's notebook, `process` is not the real Node.js `process` (no `.env`), and `await import('some-package')` fails with `ERR_MODULE_NOT_FOUND` for packages that are only hoisted into `.pnpm` store dirs (not directly under root `node_modules/<name>`), because it resolves modules from the workspace root rather than from the artifact whose `node_modules` actually declares them.

**Why:** discovered while trying to mint a test JWT / bcrypt hash for a seeded test user directly in the sandbox to verify a dashboard feature without doing a real third-party OAuth flow.

**How to apply:** if you need a package that isn't hoisted to workspace root, `find` its real path under `node_modules/.pnpm/<pkg>@<version>/node_modules/<pkg>/...` (bash tool) and `await import('<absolute path to the actual entry file>')` directly — check the package's `package.json` `main`/`exports` field if the plain `index.js` path 404s (e.g. bcryptjs 3.x needs `/umd/index.js` or its real main entry). Don't rely on `process.env` for secrets in this sandbox; use the `environment-secrets` skill or app-side env instead. For end-to-end testing of features gated behind a real login (password or JWT), prefer seeding a temporary password on a test DB row and logging in through the actual UI via `runTest()` rather than hand-crafting tokens.
