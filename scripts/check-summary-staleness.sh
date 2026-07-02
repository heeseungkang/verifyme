#!/usr/bin/env bash
# scripts/check-summary-staleness.sh
#
# PROJECT_SUMMARY.md 최신성 검사.
# 아래 두 가지를 비교한다:
#   1. DB 테이블 수: 실제 pgTable 정의 수 vs 요약 섹션 5 <!-- table-count: N --> 마커
#   2. 라우터 모듈 수: routes/index.ts router.use() 수 vs <!-- router-count: N --> 마커
#   3. git 타임스탬프: 핵심 파일이 요약보다 최근에 커밋됐는지 여부
#
# 기본값: 경고만 출력하고 exit 0 (post-merge 등 비차단 용도).
# --strict 플래그: 불일치 발견 시 exit 1 (pre-commit / CI 차단 용도).
#
# 사용법:
#   bash scripts/check-summary-staleness.sh           # 경고만 (post-merge)
#   bash scripts/check-summary-staleness.sh --strict  # 불일치 시 exit 1 (pre-commit/CI)

set -uo pipefail

STRICT=0
for arg in "$@"; do
  if [ "$arg" = "--strict" ]; then
    STRICT=1
  fi
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${SCRIPT_DIR}/.."
SUMMARY="${ROOT}/PROJECT_SUMMARY.md"

if [ ! -f "$SUMMARY" ]; then
  echo "[check-summary] PROJECT_SUMMARY.md 없음 — 검사 건너뜀"
  exit 0
fi

WARN=0

# ── 1. DB 테이블 수 비교 ──────────────────────────────────────────────────────
SCHEMA_DIR="${ROOT}/lib/db/src/schema"
ACTUAL_TABLES=0
if [ ! -d "$SCHEMA_DIR" ]; then
  echo "[check-summary] ⚠ 스키마 디렉터리를 찾을 수 없습니다: ${SCHEMA_DIR}" >&2
  echo "  디렉터리가 이동·삭제됐거나 경로가 변경된 경우 check-summary-staleness.sh 의" >&2
  echo "  SCHEMA_DIR 변수를 실제 경로로 수정하세요." >&2
  WARN=1
  if [ "$STRICT" -eq 1 ]; then
    echo "[check-summary] ✗ 스키마 디렉터리 없음으로 커밋 차단" >&2
    exit 1
  fi
else
  ACTUAL_TABLES=$(grep -rl "= pgTable(" "$SCHEMA_DIR" 2>/dev/null | wc -l | tr -d ' ')
fi

# PROJECT_SUMMARY.md 섹션 5 의 <!-- table-count: N --> 마커에서 기대값 읽기.
# 마커가 없으면 검사를 건너뛰고 마커 추가를 권고한다.
EXPECTED_TABLES=$(grep -o '<!-- table-count: [0-9]\+ -->' "$SUMMARY" \
  | grep -o '[0-9]\+' | head -1)

if [ -z "$EXPECTED_TABLES" ]; then
  echo "[check-summary] ⚠ PROJECT_SUMMARY.md에 table-count 마커가 없습니다" >&2
  echo "  섹션 5 끝에 <!-- table-count: ${ACTUAL_TABLES} --> 를 추가하세요." >&2
  WARN=1
elif [ "$ACTUAL_TABLES" -ne "$EXPECTED_TABLES" ]; then
  echo "[check-summary] ⚠ DB 테이블 수 불일치" >&2
  echo "  실제: ${ACTUAL_TABLES}개  /  PROJECT_SUMMARY.md 마커: ${EXPECTED_TABLES}개" >&2
  echo "  → 섹션 5 (DB 스키마 개요) 및 섹션 5 끝의 <!-- table-count: --> 값을 ${ACTUAL_TABLES}로 변경하세요." >&2
  WARN=1
fi

# ── 2. 라우터 모듈 수 비교 ───────────────────────────────────────────────────
ROUTES_INDEX="${ROOT}/artifacts/api-server/src/routes/index.ts"
ACTUAL_ROUTERS=0
if [ -f "$ROUTES_INDEX" ]; then
  ACTUAL_ROUTERS=$(grep -c "^router\.use(" "$ROUTES_INDEX" 2>/dev/null || true)
fi

# PROJECT_SUMMARY.md 섹션 6 의 <!-- router-count: N --> 마커에서 기대값 읽기.
# 마커가 없으면 검사를 건너뛰고 마커 추가를 권고한다.
EXPECTED_ROUTERS=$(grep -o '<!-- router-count: [0-9]\+ -->' "$SUMMARY" \
  | grep -o '[0-9]\+' | head -1)

if [ -z "$EXPECTED_ROUTERS" ]; then
  echo "[check-summary] ⚠ PROJECT_SUMMARY.md에 router-count 마커가 없습니다" >&2
  echo "  섹션 6 끝에 <!-- router-count: ${ACTUAL_ROUTERS} --> 를 추가하세요." >&2
  WARN=1
elif [ "$ACTUAL_ROUTERS" -ne "$EXPECTED_ROUTERS" ]; then
  echo "[check-summary] ⚠ 라우터 모듈 수 불일치" >&2
  echo "  실제 router.use() 수: ${ACTUAL_ROUTERS}개  /  PROJECT_SUMMARY.md 마커: ${EXPECTED_ROUTERS}개" >&2
  echo "  → 섹션 6 (API 서버 주요 라우트) 및 섹션 14 (주요 파일 경로)를 업데이트하고" >&2
  echo "    섹션 6 끝의 <!-- router-count: --> 값을 ${ACTUAL_ROUTERS}로 변경하세요." >&2
  WARN=1
fi

# ── 3. git 타임스탬프 비교 ───────────────────────────────────────────────────
# 핵심 파일 중 하나라도 PROJECT_SUMMARY.md보다 최근에 커밋됐으면 경고.
SUMMARY_TS=$(git -C "$ROOT" log -1 --format="%ct" -- PROJECT_SUMMARY.md 2>/dev/null || echo "0")

WATCHED_PATHS=(
  "lib/db/src/schema"
  "artifacts/api-server/src/routes"
  "replit.md"
)

STALE_PATHS=()
for path in "${WATCHED_PATHS[@]}"; do
  TS=$(git -C "$ROOT" log -1 --format="%ct" -- "$path" 2>/dev/null || echo "0")
  if [ "$TS" -gt "$SUMMARY_TS" ] && [ "$SUMMARY_TS" != "0" ]; then
    STALE_PATHS+=("$path")
  fi
done

if [ "${#STALE_PATHS[@]}" -gt 0 ]; then
  echo "[check-summary] ⚠ PROJECT_SUMMARY.md가 최근 변경을 반영하지 않을 수 있습니다" >&2
  echo "  다음 경로가 요약보다 최근에 변경되었습니다:" >&2
  for p in "${STALE_PATHS[@]}"; do
    echo "    - ${p}" >&2
  done
  echo "  → PROJECT_SUMMARY.md의 '최종 업데이트' 날짜와 관련 섹션을 확인하세요." >&2
  WARN=1
fi

# ── 결과 출력 ────────────────────────────────────────────────────────────────
if [ "$WARN" -eq 0 ]; then
  echo "[check-summary] ✓ PROJECT_SUMMARY.md — DB ${ACTUAL_TABLES}개 / 라우터 ${ACTUAL_ROUTERS}개 일치, git 타임스탬프 정상"
else
  if [ "$STRICT" -eq 1 ]; then
    echo "[check-summary] ✗ PROJECT_SUMMARY.md 불일치로 커밋/병합 차단 (위의 경고 참조)" >&2
    echo "  → PROJECT_SUMMARY.md를 갱신한 뒤 다시 커밋하세요." >&2
    exit 1
  else
    echo "[check-summary] PROJECT_SUMMARY.md 갱신 권장 (위의 경고 참조)"
  fi
fi

exit 0
