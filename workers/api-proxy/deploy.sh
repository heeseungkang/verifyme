#!/usr/bin/env bash
# workers/api-proxy/deploy.sh
#
# 배포 전 UPSTREAM_URL 설정을 검증하고 wrangler deploy를 실행합니다.
# 배포 후 /healthz 엔드포인트를 호출하여 업스트림 연결을 확인합니다.
#
# 사용법:
#   cd workers/api-proxy
#   ./deploy.sh
#
# 환경변수 (선택):
#   UPSTREAM_URL     — wrangler.toml [vars]에 이미 설정되어 있으면 불필요.
#                      오버라이드하려면: UPSTREAM_URL=https://... ./deploy.sh
#   HEALTHZ_HOST     — 헬스체크 대상 호스트 (기본: api.verify.me.kr)
#   HEALTHZ_RETRIES  — 헬스체크 재시도 횟수 (기본: 5)

set -euo pipefail

HEALTHZ_HOST="${HEALTHZ_HOST:-api.verify.me.kr}"
HEALTHZ_RETRIES="${HEALTHZ_RETRIES:-5}"
TOML_FILE="wrangler.toml"

# ── 1. UPSTREAM_URL 사전 검증 ───────────────────────────────────────────────
echo "🔍 UPSTREAM_URL 설정 확인 중..."

# wrangler.toml의 UPSTREAM_URL 값 추출
TOML_UPSTREAM=$(grep -E '^UPSTREAM_URL\s*=' "$TOML_FILE" | head -1 | sed 's/.*=\s*"\(.*\)"/\1/' || true)

# 환경변수 오버라이드가 없고 toml 값도 비어있으면 중단
EFFECTIVE_UPSTREAM="${UPSTREAM_URL:-$TOML_UPSTREAM}"

if [[ -z "$EFFECTIVE_UPSTREAM" ]]; then
  echo ""
  echo "❌ 오류: UPSTREAM_URL이 설정되지 않았습니다."
  echo ""
  echo "   다음 중 하나로 설정하세요:"
  echo "   1) wrangler.toml [vars] 섹션에서 UPSTREAM_URL = \"https://...\""
  echo "   2) wrangler secret put UPSTREAM_URL  (시크릿으로 주입)"
  echo "   3) 환경변수로 전달: UPSTREAM_URL=https://... ./deploy.sh"
  echo ""
  echo "   UPSTREAM_URL은 Replit API 서버의 전체 origin이어야 합니다."
  echo "   예: https://<repl-id>-00-<suffix>.<region>.replit.dev"
  echo ""
  exit 1
fi

echo "   ✅ UPSTREAM_URL = $EFFECTIVE_UPSTREAM"
echo ""

# ── 2. wrangler deploy ─────────────────────────────────────────────────────
echo "🚀 Worker 배포 중..."
npx wrangler deploy
echo ""

# ── 3. 배포 후 /healthz 스모크 테스트 ──────────────────────────────────────
echo "🩺 헬스체크 실행 중 (https://${HEALTHZ_HOST}/healthz)..."

HEALTHZ_URL="https://${HEALTHZ_HOST}/healthz"
SUCCESS=false

for i in $(seq 1 "$HEALTHZ_RETRIES"); do
  echo "   시도 $i/$HEALTHZ_RETRIES..."
  HTTP_CODE=$(curl -s -o /tmp/healthz_body.json -w "%{http_code}" --max-time 10 "$HEALTHZ_URL" || true)

  if [[ "$HTTP_CODE" == "200" ]]; then
    echo "   ✅ 헬스체크 통과 (HTTP $HTTP_CODE)"
    echo "   응답: $(cat /tmp/healthz_body.json)"
    SUCCESS=true
    break
  elif [[ "$HTTP_CODE" == "503" ]]; then
    echo "   ❌ UPSTREAM_URL 미설정 — Worker가 503 반환"
    echo "   응답: $(cat /tmp/healthz_body.json)"
    break
  else
    echo "   ⚠️  HTTP $HTTP_CODE — ${HEALTHZ_RETRIES}초 후 재시도..."
    sleep "$HEALTHZ_RETRIES"
  fi
done

echo ""

if [[ "$SUCCESS" != "true" ]]; then
  echo "❌ 배포 후 헬스체크 실패."
  echo "   수동으로 확인하세요: curl https://${HEALTHZ_HOST}/healthz"
  echo ""
  exit 2
fi

echo "✅ 배포 및 헬스체크 완료."
echo "   API 엔드포인트: https://${HEALTHZ_HOST}"
