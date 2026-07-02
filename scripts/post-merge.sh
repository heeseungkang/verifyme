#!/bin/bash
set -e
pnpm install --no-frozen-lockfile
pnpm --filter db push

# PROJECT_SUMMARY.md 최신성 검사 (경고만 — 실패하지 않음)
bash "$(dirname "$0")/check-summary-staleness.sh" || true

# ── Object Storage (App Storage) 상태 확인 ──────────────────────────────────
# Remix 후 새 계정에서는 DEFAULT_OBJECT_STORAGE_BUCKET_ID 미설정 상태.
# 에이전트에서 setupObjectStorage()를 실행해야 합니다.
if [ -z "${DEFAULT_OBJECT_STORAGE_BUCKET_ID:-}" ]; then
  echo ""
  echo "⚠️  App Storage (Object Storage) 미구성"
  echo "   아래 단계를 따르세요:"
  echo "   1. Replit 에이전트에 'setupObjectStorage() 실행해줘' 라고 요청"
  echo "   2. 또는: Replit 좌측 Tools > Object Storage > 버킷 생성"
  echo "   금융인증서 프로필 자동 백업/복원이 Object Storage 없이는 작동하지 않습니다."
  echo ""
fi
