#!/usr/bin/env bash
# scripts/check-worker-typecheck.sh
#
# email-receiver Cloudflare Worker TypeScript 타입 검사.
#
# workers/email-receiver 의 tsc --noEmit 을 실행해 타입 오류가 있으면 exit 1 로
# 커밋·CI 를 차단한다.
#
# 사용법:
#   bash scripts/check-worker-typecheck.sh
#
# 성공 시 exit 0, 타입 오류 또는 환경 문제 시 exit 1.

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${SCRIPT_DIR}/.."
WORKER_DIR="${ROOT}/workers/email-receiver"

if [ ! -d "$WORKER_DIR" ]; then
  echo "[worker-typecheck] ✗ workers/email-receiver 디렉터리를 찾을 수 없습니다: ${WORKER_DIR}" >&2
  echo "  디렉터리가 이동·삭제됐거나 경로가 변경된 경우 check-worker-typecheck.sh 를 수정하세요." >&2
  exit 1
fi

TSC="${WORKER_DIR}/node_modules/.bin/tsc"
if [ ! -x "$TSC" ]; then
  echo "[worker-typecheck] ✗ workers/email-receiver/node_modules/.bin/tsc 를 찾을 수 없습니다." >&2
  echo "  workers/email-receiver/ 에서 pnpm install 을 실행한 뒤 다시 시도하세요." >&2
  exit 1
fi

echo "[worker-typecheck] tsc --noEmit (workers/email-receiver) ..."
if (cd "$WORKER_DIR" && "$TSC" --noEmit 2>&1); then
  echo "[worker-typecheck] ✓ 타입 검사 통과"
  exit 0
else
  echo "[worker-typecheck] ✗ 타입 오류 발견 — 위 오류를 수정한 뒤 다시 커밋하세요." >&2
  exit 1
fi
