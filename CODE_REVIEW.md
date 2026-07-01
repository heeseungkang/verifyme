# Verifyme.kr — 코드 점검 결과 (Remix 후 초기 감사)

> 점검일: 2026-06-27  
> 대상: 전체 모노레포 (api-server, verifyme-web, admin-web, sms-receiver, workers)

---

## 🔴 Critical — 즉시 조치 필요 (프로덕션 배포 전)

### C1. JWT_SECRET 하드코딩 폴백
**위치**: `artifacts/api-server/src/lib/jwt.ts`, `artifacts/api-server/src/routes/admin.ts`

```ts
// jwt.ts
const JWT_SECRET = rawSecret ?? "verifyme-dev-secret-DO-NOT-USE-IN-PROD";

// admin.ts (impersonate 라우트)
process.env["JWT_SECRET"] ?? "verifyme-dev-secret-DO-NOT-USE-IN-PROD"
```

**리스크**: `NODE_ENV=production`이 아닌 상태로 배포되면 누구나 이 비밀키로 JWT를 위조할 수 있음.  
**조치**: 반드시 `JWT_SECRET` 환경변수를 32자 이상 랜덤 값으로 설정할 것.

---

### C2. SMS/이메일 웹훅 서명 검증 개발 환경 스킵
**위치**: `routes/sms.ts:44`, `routes/email.ts`

```ts
if (!secret) {
  return process.env.NODE_ENV !== "production"; // dev면 그냥 통과
}
```

**리스크**: `NODE_ENV`가 `production`이 아닌 서버가 외부에 노출되면 임의 SMS/이메일 웹훅으로 인증 세션을 조작 가능.  
**조치**: Remix 후 `SMS_WEBHOOK_SECRET`, `EMAIL_INBOUND_SECRET` 즉시 설정. 환경변수 없으면 **항상 거부**하도록 강화 검토.

---

## 🟠 High — 이번 스프린트 내 수정 권장

### H1. 통신사 Carrier 세션 인메모리 의존
**위치**: `routes/carrier.ts`, `routes/identity-verification.ts`

**문제**: Playwright 브라우저 세션이 서버 메모리에만 존재. 서버 재기동 또는 프로세스 크래시 시 `/request` 후 진행 중인 모든 세션이 소실됨. DB에는 `pending` 기록이 남지만 브라우저 세션이 없어 `/confirm`이 실패.  
**조치**: 세션 소실 시 클라이언트에 명확한 에러(`session_lost`) 반환 로직 확인. 장기적으로는 브라우저 세션 상태를 외부 저장소로 이전 검토.

---

### H2. Carrier 할당량 Race Condition
**위치**: `middlewares/requireApiKey.ts`

**문제**: 할당량 체크(SELECT) → 요청 처리 → 사용 로그(INSERT) 순서로 비원자적. 동시 다발 요청 시 하드 캡을 초과해 사용 가능.  
**조치**: 단기적으로는 소프트 캡이므로 과금 리스크는 낮음. 장기적으로 DB 레벨 카운터 또는 Redis 원자적 증분(INCR) 적용 검토.

---

### H3. Playwright 브라우저 경로 Nix Store 하드코딩
**위치**: `artifacts/api-server/src/lib/browser-pool.ts`

**문제**: Xvfb 실행 경로가 Nix store 경로로 하드코딩. 환경 변경 시 깨짐.  
**조치**: `CHROMIUM_PATH` 환경변수로 외부화하거나 PATH 기반 조회 방식으로 변경.

---

### H4. 관리자 위장 토큰 동적 import 불일치
**위치**: `routes/admin.ts`

```ts
// admin.ts만 동적 import 사용 — 나머지는 전부 top-level import
const token = (await import("jsonwebtoken")).default.sign(...)
```

**문제**: 기능 버그는 아니지만 번들링/타입 불일치 리스크.  
**조치**: `lib/jwt.ts`의 `signToken()` 함수를 재사용하되, 위장용 `expiresIn: "2h"` 옵션을 파라미터로 받도록 수정 권장.

---

## 🟡 Medium — 백로그 등록 권장

### M1. SMS OTP 추출 정규식 — 앞에 나오는 다른 6자리 숫자에 취약
**위치**: `routes/sms.ts`

```ts
const match = body.match(/\b(\d{6})\b/); // 첫 번째 6자리만 취함
```

**리스크**: SMS 본문에 발신번호나 광고 코드가 OTP보다 먼저 오면 오매칭.  
**조치**: OTP가 키워드("인증번호", "코드") 근처 숫자임을 활용한 파싱 강화.

---

### M2. API Key 해시 타이밍 공격
**위치**: `middlewares/requireApiKey.ts`

**문제**: DB에서 `keyHash`를 `eq` 조건으로 조회. SHA-256 해시 비교이므로 실질 위험도는 낮지만 이론적으로 타이밍 노출 가능.  
**조치**: DB 조회 후 추가 `timingSafeEqual` 검증 레이어 추가 검토.

---

### M3. fireWebhook — 서명 없이 외부 전달
**위치**: `artifacts/api-server/src/lib/webhook.ts`

**문제**: 상인(merchant) 웹훅에 서명 헤더 없이 전송. 상인 측에서 Verifyme 발신 여부 검증 불가.  
**조치**: `X-Verifyme-Signature: sha256=<HMAC>` 헤더 추가 (상인과 공유할 웹훅 비밀키 필요).

---

### M4. 민감 정보 풀 페치 후 마스킹
**위치**: `routes/history.ts`, `routes/admin.ts`

**문제**: DB에서 전화번호/메타데이터 전체를 조회한 뒤 응답 시 마스킹. 메모리에 원문이 잠시 존재.  
**조치**: 허용 가능한 수준이지만, 장기적으로 DB 쿼리에서 `LEFT(phone, 3) || '****'` 형식으로 처리 검토.

---

### M5. 리프레시 토큰 미구현
**위치**: `lib/jwt.ts`, `routes/auth.ts`

**문제**: JWT 만료(7일) 후 사용자는 재로그인 필요. 자동 갱신 없음.  
**조치**: 장기적으로 리프레시 토큰 엔드포인트(`POST /api/auth/refresh`) 추가 검토.

---

## ✅ 정상 확인 항목

| 항목 | 상태 |
|---|---|
| API Key는 SHA-256 해시만 DB 저장 | ✅ 올바름 |
| SMS 세션 중복 처리 방지 (원자적 status=pending 재확인) | ✅ 올바름 |
| HMAC 서명에 `timingSafeEqual` 사용 | ✅ 올바름 |
| 인증 세션 소유자 검증 (`session.userId === req.apiUserId`) | ✅ 올바름 |
| 관리자 라우트 IP 화이트리스트 + 역할 체크 이중 보호 | ✅ 올바름 |
| Zod 입력 검증 전 라우트 처리 | ✅ 올바름 |
| API Key 원문 DB 미저장 (prefix만 저장) | ✅ 올바름 |
| 웹훅 rawBody byte-exact 보존 | ✅ 올바름 |
| CORS 설정 Express 5 방식 | ✅ 확인 필요 (환경 의존) |

---

## 🔧 Remix 직후 즉시 해야 할 작업 순서

```
1. Replit Secrets에 필수 환경변수 등록
   - DATABASE_URL
   - JWT_SECRET  (openssl rand -hex 32)
   - EMAIL_INBOUND_SECRET  (openssl rand -hex 32)

2. Cloudflare Workers 설정 (사용 시)
   - workers/api-proxy/wrangler.toml의 UPSTREAM_URL을 실제 Replit dev 도메인으로 교체
     또는: wrangler secret put UPSTREAM_URL (예: https://<repl-id>.<region>.replit.dev)
   - wrangler secret put INBOUND_SECRET --env production  (email-receiver)
     ※ 값은 EMAIL_INBOUND_SECRET과 동일하게 설정

3. DB 스키마 push
   pnpm --filter @workspace/db run push

4. API 서버 기동 확인
   pnpm --filter @workspace/api-server run dev

5. 회원가입 → 관리자 계정 승격 (DB에서 isAdmin=true 직접 업데이트)

6. carrier 인증 사용 시
   - CAPSOLVER_API_KEY 또는 TWOCAPTCHA_API_KEY 등록
   - SOCKS5_PROXY_URL 등록 (필요 시)
   - SSH_GATEWAY_KEY_B64 등록 (SSH 터널 사용 시)
   - SSH_TUNNEL_HOST / SSH_TUNNEL_PORT (기본값 외 게이트웨이 사용 시)

7. SMS Receiver Expo 앱 빌드 시
   - .env.local에 EXPO_PUBLIC_API_BASE_URL=https://your-api-domain.com 설정

8. Android APK 직접 빌드 시 (apk-src/build-apk.sh)
   - WEBHOOK_BASE_URL=https://your-api-domain.com ./apk-src/build-apk.sh
```
