#!/bin/bash
set -e
pnpm install --no-frozen-lockfile
pnpm --filter db push

# PROJECT_SUMMARY.md 최신성 검사 (경고만 — 실패하지 않음)
bash "$(dirname "$0")/check-summary-staleness.sh" || true
