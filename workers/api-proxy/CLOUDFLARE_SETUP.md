# api-proxy Worker — Cloudflare 설정 가이드

## 개요

`workers/api-proxy` Worker는 `api.verify.me.kr` 도메인으로 들어오는 요청을
Replit API 서버로 포워딩합니다.

**핵심 환경변수: `UPSTREAM_URL`**
이 값이 비어 있으면 Worker는 **모든 요청에 503**을 반환합니다.
배포 전 반드시 확인하세요.

---

## Remix 후 필수 설정

Replit에서 프로젝트를 Remix하면 Replit 개발 서버 URL이 바뀝니다.
새 URL을 `UPSTREAM_URL`에 반영해야 합니다.

### 방법 A — wrangler.toml에 직접 설정 (개발/테스트용)

```toml
# workers/api-proxy/wrangler.toml
[vars]
UPSTREAM_URL = "https://<새-repl-id>-00-<suffix>.<region>.replit.dev"
```

그런 다음 배포:

```bash
cd workers/api-proxy
./deploy.sh
```

### 방법 B — wrangler secret으로 주입 (권장, 프로덕션)

```bash
cd workers/api-proxy
wrangler secret put UPSTREAM_URL
# 프롬프트에 Replit 개발 서버 URL을 붙여넣기
# 예: https://<repl-id>-00-<suffix>.<region>.replit.dev
```

시크릿 주입 후 배포:

```bash
./deploy.sh
```

> **주의:** 방법 B를 사용할 경우 `wrangler.toml`의 `UPSTREAM_URL`은 빈 문자열로 유지해도 됩니다.
> Worker는 시크릿이 wrangler.toml [vars]보다 우선합니다.

---

## 배포 절차

```bash
cd workers/api-proxy

# UPSTREAM_URL이 설정되어 있는지 사전 검증 후 배포
./deploy.sh
```

`deploy.sh`는 다음을 수행합니다:

1. `wrangler.toml`에서 `UPSTREAM_URL` 값을 읽어 비어 있으면 **배포 중단**
2. `wrangler deploy` 실행
3. 배포 후 `/healthz` 엔드포인트를 호출하여 업스트림 연결 확인

배포가 성공하면 아래와 같은 출력이 나타납니다:

```
✅ UPSTREAM_URL = https://...
🚀 Worker 배포 중...
🩺 헬스체크 실행 중 (https://api.verify.me.kr/healthz)...
   ✅ 헬스체크 통과 (HTTP 200)
   응답: {"ok":true,"upstream":"https://...","upstreamStatus":200}
✅ 배포 및 헬스체크 완료.
```

---

## 수동 검증 — curl로 헬스체크

배포 후 언제든지 아래 명령으로 Worker 상태를 확인할 수 있습니다:

```bash
curl https://api.verify.me.kr/healthz
```

### 예상 응답

**정상 (UPSTREAM_URL 설정됨, 업스트림 응답 중):**

```json
{
  "ok": true,
  "upstream": "https://<repl-id>.<region>.replit.dev",
  "upstreamStatus": 200
}
```
HTTP 200

**오류 — UPSTREAM_URL 미설정:**

```json
{
  "ok": false,
  "error": "UPSTREAM_URL is not configured",
  "hint": "Set UPSTREAM_URL in wrangler.toml [vars] or via `wrangler secret put UPSTREAM_URL`"
}
```
HTTP 503

**오류 — 업스트림 연결 불가:**

```json
{
  "ok": false,
  "upstream": "https://...",
  "error": "Upstream unreachable",
  "detail": "..."
}
```
HTTP 502

---

## 설정 체크리스트

- [ ] `UPSTREAM_URL`을 현재 Replit 서버 URL로 설정
- [ ] `./deploy.sh` 실행 후 에러 없음 확인
- [ ] `curl https://api.verify.me.kr/healthz` → HTTP 200 확인
- [ ] `curl https://api.verify.me.kr/api/v1/health` → API 서버 응답 확인

---

## Cloudflare 대시보드 초기 설정 (최초 1회)

Cloudflare 계정에서 아래 설정이 완료되어 있어야 합니다:

| 항목 | 설정값 |
|------|--------|
| Worker 이름 | `verifyme-api-proxy` |
| Custom Domain | `api.verify.me.kr` |
| wrangler.toml route | `{ pattern = "api.verify.me.kr", custom_domain = true }` |

### API 토큰 권한 (wrangler 배포용)

| 범위 | 권한 |
|------|------|
| Account — Cloudflare Workers Scripts | Edit |
| Zone — Workers Routes | Edit |
| Zone — Zone | Read |

```bash
# 토큰을 환경변수로 설정
export CLOUDFLARE_API_TOKEN="<your-token>"
```

---

## 트러블슈팅

| 증상 | 원인 | 해결 |
|------|------|------|
| `/healthz` → 503 | `UPSTREAM_URL` 미설정 | 방법 A 또는 B로 설정 후 재배포 |
| `/healthz` → 502 | Replit 서버 꺼짐 또는 URL 오류 | Replit에서 서버 시작, URL 재확인 |
| `./deploy.sh` 실패 (exit 1) | `UPSTREAM_URL` 비어 있음 | wrangler.toml 또는 시크릿 확인 |
| `wrangler deploy` 인증 오류 | API 토큰 미설정 | `CLOUDFLARE_API_TOKEN` 환경변수 설정 |
