#!/usr/bin/env bash
# scripts/check-worker-tests.sh
#
# email-receiver Cloudflare Worker DKIM 유닛 테스트 실행.
#
# workers/email-receiver 의 "test" 스크립트(esbuild → node --test)를 실행해
# 테스트가 실패하면 exit 1 로 커밋·CI 를 차단한다.
#
# 사용법:
#   bash scripts/check-worker-tests.sh
#
# 성공 시 exit 0, 테스트 실패 또는 환경 문제 시 exit 1.

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${SCRIPT_DIR}/.."
WORKER_DIR="${ROOT}/workers/email-receiver"

if [ ! -d "$WORKER_DIR" ]; then
  echo "[worker-tests] ✗ workers/email-receiver 디렉터리를 찾을 수 없습니다: ${WORKER_DIR}" >&2
  echo "  디렉터리가 이동·삭제됐거나 경로가 변경된 경우 check-worker-tests.sh 를 수정하세요." >&2
  exit 1
fi

ESBUILD="${WORKER_DIR}/node_modules/.bin/esbuild"
if [ ! -x "$ESBUILD" ]; then
  echo "[worker-tests] ✗ workers/email-receiver/node_modules/.bin/esbuild 를 찾을 수 없습니다." >&2
  echo "  workers/email-receiver/ 에서 pnpm install 을 실행한 뒤 다시 시도하세요." >&2
  exit 1
fi

echo "[worker-tests] DKIM 유닛 테스트 실행 (workers/email-receiver) ..."
if (cd "$WORKER_DIR" && \
    "$ESBUILD" src/dkim.test.ts \
      --bundle --platform=node --format=cjs \
      --outfile=/tmp/dkim.test.cjs \
      --external:node:test --external:node:assert/strict \
      2>&1 && \
    node --test /tmp/dkim.test.cjs 2>&1); then
  echo "[worker-tests] ✓ DKIM 유닛 테스트 통과"
  exit 0
else
  echo "[worker-tests] ✗ DKIM 유닛 테스트 실패 — 위 오류를 수정한 뒤 다시 커밋하세요." >&2
  exit 1
fi
