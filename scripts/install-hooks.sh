#!/usr/bin/env bash
# scripts/install-hooks.sh
#
# .git/hooks 에 프로젝트 git 훅을 설치한다.
# 저장소를 새로 클론하거나 훅이 지워진 경우 다시 실행하면 된다.
#
# 사용법:
#   bash scripts/install-hooks.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${SCRIPT_DIR}/.."
HOOKS_DIR="${ROOT}/.git/hooks"

if [ ! -d "$HOOKS_DIR" ]; then
  echo "[install-hooks] .git/hooks 디렉터리를 찾을 수 없습니다. CI 환경이거나 git 저장소가 아닌 경우 건너뜁니다." >&2
  exit 0
fi

# ── pre-commit ───────────────────────────────────────────────────────────────
PRE_COMMIT="${HOOKS_DIR}/pre-commit"
cat > "$PRE_COMMIT" << 'EOF'
#!/usr/bin/env bash
# .git/hooks/pre-commit — scripts/install-hooks.sh 로 자동 생성됨
#
# 커밋 전 검사:
#   1. PROJECT_SUMMARY.md 와 실제 DB 테이블 수가 일치하는지 확인한다.
#   2. email-receiver worker TypeScript 타입 검사를 실행한다.
#   3. email-receiver worker DKIM 유닛 테스트를 실행한다.
# 불일치나 타입 오류, 테스트 실패가 있으면 커밋을 차단하고 수정 방법을 안내한다.

set -uo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel)"

# 1. PROJECT_SUMMARY.md 최신성 검사
bash "${REPO_ROOT}/scripts/check-summary-staleness.sh" --strict || exit 1

# 2. email-receiver worker 타입 검사
bash "${REPO_ROOT}/scripts/check-worker-typecheck.sh" || exit 1

# 3. email-receiver worker DKIM 유닛 테스트
bash "${REPO_ROOT}/scripts/check-worker-tests.sh" || exit 1
EOF
chmod +x "$PRE_COMMIT"
echo "[install-hooks] ✓ pre-commit 훅 설치 완료: ${PRE_COMMIT}"

echo "[install-hooks] 모든 훅 설치 완료."
