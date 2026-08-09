#!/usr/bin/env bash
# setup-github-branch-protection.sh
#
# GitHub API를 통해 main 브랜치 보호 규칙을 설정한다.
# "DKIM tests & typecheck" 상태 검사를 필수로 지정해
# 이 게이트를 비활성화하는 PR은 병합할 수 없도록 차단한다.
#
# 사전 조건:
#   GITHUB_TOKEN  — repo admin 권한을 가진 PAT (classic: repo 스코프,
#                   또는 fine-grained: Administration: read & write)
#   GITHUB_REPO   — "owner/repo" 형식 (예: heeseungkang/verifyme-kr)
#
# 사용법:
#   GITHUB_TOKEN=ghp_xxx GITHUB_REPO=owner/repo bash scripts/setup-github-branch-protection.sh
#   또는 환경변수를 미리 export 한 후 실행:
#   export GITHUB_TOKEN=ghp_xxx
#   export GITHUB_REPO=owner/repo
#   bash scripts/setup-github-branch-protection.sh

set -euo pipefail

: "${GITHUB_TOKEN:?GITHUB_TOKEN must be set (repo admin PAT)}"
: "${GITHUB_REPO:?GITHUB_REPO must be set (e.g. owner/repo)}"

API="https://api.github.com/repos/${GITHUB_REPO}/branches/main/protection"

echo "→ Applying branch protection to ${GITHUB_REPO}/main ..."

HTTP_STATUS=$(curl -s -o /tmp/gh_bp_response.json -w "%{http_code}" \
  -X PUT "${API}" \
  -H "Authorization: Bearer ${GITHUB_TOKEN}" \
  -H "Accept: application/vnd.github+json" \
  -H "X-GitHub-Api-Version: 2022-11-28" \
  -d '{
    "required_status_checks": {
      "strict": true,
      "contexts": ["DKIM tests & typecheck"]
    },
    "enforce_admins": true,
    "required_pull_request_reviews": null,
    "restrictions": null
  }')

if [[ "$HTTP_STATUS" == "200" ]]; then
  echo "✅ Branch protection rule applied successfully."
  echo "   Required check: 'DKIM tests & typecheck'"
  echo "   Strict status checks: enabled (branch must be up-to-date with main)"
  echo "   Enforce for admins: enabled"
elif [[ "$HTTP_STATUS" == "422" ]]; then
  echo "⚠️  422 Unprocessable Entity — the status check context may not exist yet."
  echo "   Make sure at least one workflow run has completed on main before applying"
  echo "   branch protection, so GitHub recognises the check name."
  echo "   Response body:"
  cat /tmp/gh_bp_response.json
  exit 1
else
  echo "❌ Unexpected HTTP status: ${HTTP_STATUS}"
  echo "   Response body:"
  cat /tmp/gh_bp_response.json
  exit 1
fi
