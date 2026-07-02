#!/usr/bin/env bash
# scripts/check-hook-install.sh
#
# Validates that `pnpm install` lifecycle wiring (prepare -> install-hooks.sh)
# correctly creates .git/hooks/pre-commit in a real git repository.
#
# Approach:
#   1. Create a temp directory and git-init it (gives a real .git)
#   2. Write a minimal package.json whose prepare script calls install-hooks.sh
#   3. Write a minimal pnpm-lock.yaml (no deps — only the lifecycle matters)
#   4. Copy install-hooks.sh into scripts/
#   5. Run `pnpm install --frozen-lockfile` — triggers the prepare hook
#   6. Assert .git/hooks/pre-commit exists and is executable
#
# Also asserts package.json prepare still wires install-hooks.sh (static check)
# and that install-hooks.sh exits 0 in a no-.git environment (CI-safe path).
#
# Usage:
#   bash scripts/check-hook-install.sh

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FAIL=0

pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*" >&2; FAIL=1; }

# ── 1. Static: package.json prepare must invoke install-hooks.sh ──────────────
PREPARE="$(node -e "const p=require('${REPO_ROOT}/package.json'); console.log(p.scripts && p.scripts.prepare || '')")"
if [[ "$PREPARE" == *"install-hooks.sh"* ]]; then
  pass "package.json prepare invokes install-hooks.sh (\"$PREPARE\")"
else
  fail "package.json prepare does not invoke install-hooks.sh (got: \"$PREPARE\")"
fi

# ── 2. End-to-end: pnpm install in a temp git repo ───────────────────────────
TMPDIR="$(mktemp -d)"
cleanup() { rm -rf "$TMPDIR"; }
trap cleanup EXIT

# Minimal package.json — prepare script mirrors the real workspace
cat > "$TMPDIR/package.json" << 'EOF'
{
  "name": "hook-install-test",
  "version": "0.0.0",
  "private": true,
  "scripts": {
    "prepare": "bash scripts/install-hooks.sh"
  }
}
EOF

# Minimal pnpm lockfile (no dependencies — only lifecycle hooks matter)
cat > "$TMPDIR/pnpm-lock.yaml" << 'EOF'
lockfileVersion: '9.0'

settings:
  autoInstallPeers: false
  excludeLinksFromLockfile: false
EOF

# Copy the real install-hooks.sh so the prepare script can call it
mkdir -p "$TMPDIR/scripts"
cp "$REPO_ROOT/scripts/install-hooks.sh" "$TMPDIR/scripts/install-hooks.sh"

# Copy .npmrc so pnpm settings (autoInstallPeers etc.) match the lockfile
if [ -f "$REPO_ROOT/.npmrc" ]; then
  cp "$REPO_ROOT/.npmrc" "$TMPDIR/.npmrc"
fi

# Real git repo — this is what differentiates CI (no .git) from a dev clone
git -C "$TMPDIR" init -q
git -C "$TMPDIR" config user.email "ci@test" 2>/dev/null || true
git -C "$TMPDIR" config user.name  "CI"       2>/dev/null || true

# Run pnpm install — this triggers the prepare lifecycle script
if (cd "$TMPDIR" && pnpm install --frozen-lockfile 2>&1); then
  pass "pnpm install --frozen-lockfile completed successfully"
else
  fail "pnpm install --frozen-lockfile exited non-zero"
fi

HOOK="$TMPDIR/.git/hooks/pre-commit"

if [ -f "$HOOK" ]; then
  pass ".git/hooks/pre-commit was created by the prepare lifecycle hook"
else
  fail ".git/hooks/pre-commit was NOT created — prepare hook may be broken"
fi

if [ -x "$HOOK" ]; then
  pass ".git/hooks/pre-commit is executable"
else
  fail ".git/hooks/pre-commit is not executable"
fi

# ── 3. Functional: installed hook exits non-zero when PROJECT_SUMMARY.md is stale ──
# Build a synthetic repo with the real scripts plus a stale PROJECT_SUMMARY.md,
# install the hook via install-hooks.sh, then run the hook directly and assert exit 1.
TMPDIR_STALE="$(mktemp -d)"
cleanup_stale() { rm -rf "$TMPDIR_STALE"; }
trap 'cleanup; cleanup_stale' EXIT

git -C "$TMPDIR_STALE" init -q
git -C "$TMPDIR_STALE" config user.email "ci@test" 2>/dev/null || true
git -C "$TMPDIR_STALE" config user.name  "CI"       2>/dev/null || true

mkdir -p "$TMPDIR_STALE/scripts"
cp "$REPO_ROOT/scripts/install-hooks.sh"          "$TMPDIR_STALE/scripts/"
cp "$REPO_ROOT/scripts/check-summary-staleness.sh" "$TMPDIR_STALE/scripts/"

# Two schema files → ACTUAL_TABLES=2; stale marker says 99
mkdir -p "$TMPDIR_STALE/lib/db/src/schema"
echo 'export const users = pgTable("users", {});'    > "$TMPDIR_STALE/lib/db/src/schema/users.ts"
echo 'export const sessions = pgTable("sessions", {});' > "$TMPDIR_STALE/lib/db/src/schema/sessions.ts"

# Three router.use() lines
mkdir -p "$TMPDIR_STALE/artifacts/api-server/src/routes"
printf 'router.use("/a", a);\nrouter.use("/b", b);\nrouter.use("/c", c);\n' \
  > "$TMPDIR_STALE/artifacts/api-server/src/routes/index.ts"

# Stale PROJECT_SUMMARY.md: table-count deliberately wrong
cat > "$TMPDIR_STALE/PROJECT_SUMMARY.md" << 'PSEOF'
# Summary
<!-- table-count: 99 -->
<!-- router-count: 3 -->
PSEOF

# Make an initial commit so the hook has something to compare timestamps against
git -C "$TMPDIR_STALE" add .
git -C "$TMPDIR_STALE" commit -m "initial" --no-gpg-sign -q

# Install the hook
(cd "$TMPDIR_STALE" && bash scripts/install-hooks.sh > /dev/null 2>&1)

STALE_HOOK="$TMPDIR_STALE/.git/hooks/pre-commit"
if [ -x "$STALE_HOOK" ]; then
  pass "pre-commit hook installed in staleness-check synthetic repo"
else
  fail "pre-commit hook not created in staleness-check synthetic repo"
fi

# Run the hook directly (it calls check-summary-staleness.sh --strict)
set +e
(cd "$TMPDIR_STALE" && bash "$STALE_HOOK" 2>/dev/null)
STALE_EXIT=$?
set -e

if [ "$STALE_EXIT" -ne 0 ]; then
  pass "installed hook exits non-zero on stale PROJECT_SUMMARY.md (exit=${STALE_EXIT})"
else
  fail "installed hook exited 0 on stale PROJECT_SUMMARY.md — staleness check not firing"
fi

cleanup_stale
trap 'cleanup' EXIT

# ── 4. CI-safe: exits 0 when .git/hooks is absent ────────────────────────────
TMPDIR2="$(mktemp -d)"
cleanup2() { rm -rf "$TMPDIR2"; }
trap 'cleanup; cleanup2' EXIT

mkdir -p "$TMPDIR2/scripts"
cp "$REPO_ROOT/scripts/install-hooks.sh" "$TMPDIR2/scripts/install-hooks.sh"

if (cd "$TMPDIR2" && bash scripts/install-hooks.sh 2>/dev/null); then
  pass "install-hooks.sh exits 0 when .git/hooks is absent (CI-safe)"
else
  fail "install-hooks.sh exited non-zero when .git/hooks is absent"
fi

# ── Result ───────────────────────────────────────────────────────────────────
echo ""
if [ "$FAIL" -eq 0 ]; then
  echo "All checks passed."
  exit 0
else
  echo "One or more checks failed." >&2
  exit 1
fi
