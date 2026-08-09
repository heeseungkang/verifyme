#!/usr/bin/env bash
# scripts/test-precommit-hook.sh
#
# pre-commit 훅 통합 테스트.
#
# 임시 git 저장소를 생성하고:
#   0. package.json prepare 스크립트가 install-hooks.sh 를 가리키는지 확인한다.
#   1. install-hooks.sh 를 실행해 pre-commit 훅을 설치하고 실행 권한을 확인한다.
#   2. PROJECT_SUMMARY.md 의 table-count 마커가 틀린 경우 실제 git commit 이
#      차단(non-zero exit)되는지 확인한다.
#   3. router-count 마커가 틀린 경우에도 차단되는지 확인한다.
#   4. 두 마커가 모두 없는 경우에도 차단되는지 확인한다.
#   5. 두 마커가 모두 정확한 경우 git commit 이 통과(exit 0)되는지 확인한다.
#
# 사용법:
#   bash scripts/test-precommit-hook.sh
#
# 성공 시 exit 0, 실패 시 exit 1.

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${SCRIPT_DIR}/.."

PASS=0
FAIL=0

# ── 헬퍼 ──────────────────────────────────────────────────────────────────────

pass() { echo "[PASS] $1 (exit=${2:-})"; PASS=$((PASS + 1)); }
fail() { echo "[FAIL] $1 — ${2:-}" >&2; FAIL=$((FAIL + 1)); }

TMPDIR=""

# 임시 git 저장소를 초기화하고 필요한 파일 구조를 설정한다.
setup_repo() {
  TMPDIR="$(mktemp -d)"
  cd "$TMPDIR"
  git init -q
  git config user.email "test@test.local"
  git config user.name "Test"

  # scripts/ 디렉터리: 실제 훅 스크립트를 복사한다.
  mkdir -p scripts
  cp "${ROOT}/scripts/install-hooks.sh" scripts/
  cp "${ROOT}/scripts/check-summary-staleness.sh" scripts/
  # 임시 저장소에는 pnpm workspace 가 없으므로 worker typecheck·tests 는 스텁으로 대체한다.
  # 실제 worker typecheck 는 케이스 8·9 에서, 실제 tests 는 케이스 10·11 에서 직접 검증한다.
  printf '#!/usr/bin/env bash\nexit 0\n' > scripts/check-worker-typecheck.sh
  chmod +x scripts/check-worker-typecheck.sh
  printf '#!/usr/bin/env bash\nexit 0\n' > scripts/check-worker-tests.sh
  chmod +x scripts/check-worker-tests.sh

  # lib/db/src/schema: pgTable 정의를 파일별로 1개씩 생성한다.
  # (check-summary-staleness.sh 는 pgTable 이 있는 파일 수를 세므로 파일별로 분리한다.)
  mkdir -p lib/db/src/schema
  echo 'export const users = pgTable("users", {});' > lib/db/src/schema/users.ts
  echo 'export const sessions = pgTable("sessions", {});' > lib/db/src/schema/sessions.ts

  # artifacts/api-server/src/routes/index.ts: router.use() 호출을 3개 포함한다.
  mkdir -p artifacts/api-server/src/routes
  printf '%s\n' \
    'router.use("/auth", authRouter);' \
    'router.use("/verify", verifyRouter);' \
    'router.use("/admin", adminRouter);' \
    > artifacts/api-server/src/routes/index.ts

  # pre-commit 훅 설치
  bash scripts/install-hooks.sh > /dev/null 2>&1
}

cleanup_repo() {
  cd /
  [ -n "$TMPDIR" ] && rm -rf "$TMPDIR"
  TMPDIR=""
}

# 실제 git commit 으로 테스트한다.
# $1: 설명, $2: 기대 exit 코드 (0 또는 1), $3: PROJECT_SUMMARY.md 내용
run_commit_case() {
  local desc="$1"
  local expected_exit="$2"
  local summary_content="$3"

  setup_repo

  printf '%s\n' "$summary_content" > PROJECT_SUMMARY.md
  echo "change-$$" > dummy.txt
  git add .

  set +e
  git commit -m "test commit" --no-gpg-sign > /dev/null 2>&1
  local actual_exit=$?
  set -e

  if [ "$actual_exit" -eq "$expected_exit" ]; then
    pass "$desc" "$actual_exit"
  else
    fail "$desc" "expected exit ${expected_exit}, got ${actual_exit}"
  fi

  cleanup_repo
}

# ── 케이스 0: package.json prepare 스크립트 배선 확인 ─────────────────────────
# pnpm install 이 prepare 훅을 통해 install-hooks.sh 를 실행하는지 검증한다.
# 실제 pnpm install 을 실행하는 대신 package.json 선언을 직접 검사하여 배선 끊김을
# 조기에 발견한다.
PKG_JSON="${ROOT}/package.json"
if grep -q '"prepare"' "$PKG_JSON" && grep -q 'install-hooks\.sh' "$PKG_JSON"; then
  pass "package.json prepare 스크립트가 install-hooks.sh 를 가리킴"
else
  fail "package.json prepare 스크립트가 install-hooks.sh 를 참조하지 않음" \
    "prepare 배선이 끊기면 fresh install 후 훅이 설치되지 않음"
fi

# ── 케이스 1: 훅 설치 후 실행 권한 확인 ──────────────────────────────────────
setup_repo
HOOK_FILE="$TMPDIR/.git/hooks/pre-commit"
if [ -x "$HOOK_FILE" ]; then
  pass "install-hooks.sh 실행 후 pre-commit 훅 파일이 실행 가능(+x)"
else
  fail "pre-commit 훅 파일이 존재하지 않거나 실행 권한 없음" "$HOOK_FILE"
fi
cleanup_repo

# ── 케이스 2: table-count 마커 불일치 → git commit 차단 ──────────────────────
run_commit_case \
  "table-count 불일치 → git commit 차단" \
  1 \
  "# Summary
<!-- table-count: 99 -->
<!-- router-count: 3 -->"

# ── 케이스 3: router-count 마커 불일치 → git commit 차단 ─────────────────────
run_commit_case \
  "router-count 불일치 → git commit 차단" \
  1 \
  "# Summary
<!-- table-count: 2 -->
<!-- router-count: 1 -->"

# ── 케이스 4: 마커 없음 → git commit 차단 ────────────────────────────────────
run_commit_case \
  "마커 없음 → git commit 차단" \
  1 \
  "# Summary — no markers here"

# ── 케이스 5: 두 마커 정확 → git commit 통과 ─────────────────────────────────
run_commit_case \
  "table-count·router-count 일치 → git commit 통과" \
  0 \
  "# Summary
<!-- table-count: 2 -->
<!-- router-count: 3 -->"

# ── 케이스 6: 스키마 디렉터리 없음 → git commit 차단 ─────────────────────────
# setup_repo 가 생성한 lib/db/src/schema 를 삭제한 뒤 커밋을 시도한다.
setup_repo
rm -rf "$TMPDIR/lib/db/src/schema"
printf '%s\n' \
  "# Summary" \
  "<!-- table-count: 2 -->" \
  "<!-- router-count: 3 -->" \
  > "$TMPDIR/PROJECT_SUMMARY.md"
echo "change-$$" > "$TMPDIR/dummy.txt"
git -C "$TMPDIR" add .

set +e
git -C "$TMPDIR" commit -m "test commit" --no-gpg-sign > /dev/null 2>&1
CASE6_EXIT=$?
set -e

if [ "$CASE6_EXIT" -ne 0 ]; then
  pass "스키마 디렉터리 없음 → git commit 차단" "$CASE6_EXIT"
else
  fail "스키마 디렉터리 없음인데 git commit 이 통과됨" "expected exit 1, got 0"
fi
cleanup_repo

# ── 케이스 7: pre-commit 훅이 check-worker-typecheck.sh 를 참조하는지 확인 ──────
# 훅 파일 내용을 직접 검사해 worker typecheck 가 배선됐는지 확인한다.
# (실제 pnpm 실행 없이 구조적 배선을 빠르게 검증)
setup_repo
HOOK_CONTENT="$(cat "$TMPDIR/.git/hooks/pre-commit" 2>/dev/null || true)"
if echo "$HOOK_CONTENT" | grep -q 'check-worker-typecheck.sh'; then
  pass "pre-commit 훅이 check-worker-typecheck.sh 를 호출함"
else
  fail "pre-commit 훅에 check-worker-typecheck.sh 참조 없음" \
    "install-hooks.sh 에 worker typecheck 배선이 누락됨"
fi
cleanup_repo

# ── 케이스 8: 실제 worker typecheck — 정상 코드 → 통과 ──────────────────────────
# 실제 workers/email-receiver 에 대해 check-worker-typecheck.sh 를 직접 실행한다.
set +e
bash "${ROOT}/scripts/check-worker-typecheck.sh" > /dev/null 2>&1
CASE8_EXIT=$?
set -e

if [ "$CASE8_EXIT" -eq 0 ]; then
  pass "정상 worker 코드 → typecheck 통과" "$CASE8_EXIT"
else
  fail "정상 worker 코드인데 typecheck 실패" "expected exit 0, got ${CASE8_EXIT}"
fi

# ── 케이스 9: 실제 worker typecheck — 타입 오류 삽입 → 실패 ──────────────────────
# index.ts 에 의도적인 타입 오류를 삽입한 뒤 typecheck 가 차단되는지 확인한다.
# 검사 후 반드시 원상 복구한다.
WORKER_INDEX="${ROOT}/workers/email-receiver/src/index.ts"
WORKER_BACKUP="$(mktemp)"
cp "$WORKER_INDEX" "$WORKER_BACKUP"

# 파일 끝에 타입 오류를 추가한다.
echo 'const _typeError: number = "this is not a number";' >> "$WORKER_INDEX"

set +e
bash "${ROOT}/scripts/check-worker-typecheck.sh" > /dev/null 2>&1
CASE9_EXIT=$?
set -e

# 원상 복구 (결과와 무관하게 항상 복구)
cp "$WORKER_BACKUP" "$WORKER_INDEX"
rm -f "$WORKER_BACKUP"

if [ "$CASE9_EXIT" -ne 0 ]; then
  pass "타입 오류 삽입 → typecheck 차단" "$CASE9_EXIT"
else
  fail "타입 오류를 삽입했는데 typecheck 가 통과됨" "expected non-zero exit, got 0"
fi

# ── 케이스 10: pre-commit 훅이 check-worker-tests.sh 를 참조하는지 확인 ────────
# 훅 파일 내용을 직접 검사해 DKIM 테스트 게이트가 배선됐는지 확인한다.
setup_repo
HOOK_CONTENT_TESTS="$(cat "$TMPDIR/.git/hooks/pre-commit" 2>/dev/null || true)"
if echo "$HOOK_CONTENT_TESTS" | grep -q 'check-worker-tests.sh'; then
  pass "pre-commit 훅이 check-worker-tests.sh 를 호출함"
else
  fail "pre-commit 훅에 check-worker-tests.sh 참조 없음" \
    "install-hooks.sh 에 DKIM 테스트 배선이 누락됨"
fi
cleanup_repo

# ── 케이스 11: 실제 worker 테스트 — 정상 코드 → 통과 ────────────────────────────
# 실제 workers/email-receiver 에 대해 check-worker-tests.sh 를 직접 실행한다.
set +e
bash "${ROOT}/scripts/check-worker-tests.sh" > /dev/null 2>&1
CASE11_EXIT=$?
set -e

if [ "$CASE11_EXIT" -eq 0 ]; then
  pass "정상 worker 코드 → DKIM 테스트 통과" "$CASE11_EXIT"
else
  fail "정상 worker 코드인데 DKIM 테스트 실패" "expected exit 0, got ${CASE11_EXIT}"
fi

# ── 케이스 12: 실제 worker 테스트 — 실패 테스트 삽입 → 차단 ─────────────────────
# dkim.test.ts 에 의도적으로 실패하는 assert 를 삽입한 뒤 테스트가 차단되는지 확인한다.
# 검사 후 반드시 원상 복구한다.
DKIM_TEST="${ROOT}/workers/email-receiver/src/dkim.test.ts"
DKIM_TEST_BACKUP="$(mktemp)"
cp "$DKIM_TEST" "$DKIM_TEST_BACKUP"

# 파일 끝에 실패하는 테스트를 추가한다.
cat >> "$DKIM_TEST" << 'INJECT'

// deliberately failing test injected by test-precommit-hook.sh
import { test as _failTest } from "node:test";
import assert as _assert from "node:assert/strict";
_failTest("intentional failure — injected by test harness", () => {
  _assert.equal(1, 2, "this must fail");
});
INJECT

set +e
bash "${ROOT}/scripts/check-worker-tests.sh" > /dev/null 2>&1
CASE12_EXIT=$?
set -e

# 원상 복구 (결과와 무관하게 항상 복구)
cp "$DKIM_TEST_BACKUP" "$DKIM_TEST"
rm -f "$DKIM_TEST_BACKUP"

if [ "$CASE12_EXIT" -ne 0 ]; then
  pass "실패 테스트 삽입 → DKIM 테스트 차단" "$CASE12_EXIT"
else
  fail "실패 테스트를 삽입했는데 DKIM 테스트가 통과됨" "expected non-zero exit, got 0"
fi

# ── 결과 요약 ─────────────────────────────────────────────────────────────────
echo ""
echo "결과: ${PASS}개 통과, ${FAIL}개 실패"

if [ "$FAIL" -gt 0 ]; then
  exit 1
fi
exit 0
