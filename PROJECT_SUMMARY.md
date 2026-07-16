# Verifyme.kr — AI 에이전트 온보딩 요약

> 최종 업데이트: 2026-07-16  
> 이 문서는 Remix 후 새 AI 에이전트가 코드베이스 탐색 없이 바로 작업을 시작하기 위한 단일 소스입니다.  
> 상세 인증/세션 전략: `TOKEN_STRATEGY.md` | 코드 점검 이슈: `CODE_REVIEW.md`

---

## 1. 서비스 개요

한국 3대 통신사(SKT · KT · LGU+)를 통한 본인인증 API 서비스.  
개발자는 API 키 하나로 아래 4가지 인증 수단을 호출한다.

| 인증 수단 | 설명 | 상태 |
|---|---|---|
| **Carrier (통신사)** | Playwright로 통신사 포털 자동화 → OTP 교환 → 이름/생년월일/성별 반환 | ✅ 운영 중 (LGU+는 reCAPTCHA 차단) |
| **SMS 역방향** | 사용자가 지정 번호로 OTP 발송 → Android 앱 수신 → 웹훅 매칭 | ✅ 운영 중 |
| **Email** | 통신사 전용 이메일(`@7.co.kr` 등) 발신 → Cloudflare Worker 수신 → 매칭 | ✅ 운영 중 |
| **다날 (PortOne V2)** | 세션 생성 → 호스티드 페이지에서 PortOne 브라우저 SDK로 본인인증 → 서버가 PortOne API로 결과 재조회(재검증) | ✅ 운영 중 |

---

## 2. 모노레포 디렉터리 구조

```
/
├── artifacts/
│   ├── api-server/          Express 5 API 서버 (본인인증 핵심 로직)
│   │   └── src/
│   │       ├── app.ts        Express 앱 설정 (CORS, rawBody 보존, VNC 뷰어)
│   │       ├── routes/       라우트 모듈 (auth, keys, verify, carrier, sms, email, admin, ...)
│   │       ├── middlewares/  requireJwt, requireApiKey, requireAdmin, requireAdminIp
│   │       └── lib/          jwt, capsolver, ssh-tunnel, browser-pool, webhook, ...
│   ├── verifyme-web/         고객용 대시보드 (React+Vite, API 키 발급·사용 내역)
│   ├── admin-web/            관리자 콘솔 (React+Vite)
│   └── sms-receiver/
│       ├── apk-src/          순수 Java APK 빌드 소스 (Expo 아님)
│       │   ├── AndroidManifest.xml
│       │   ├── build-apk.sh  Android SDK 기반 빌드 스크립트
│       │   └── ressrc/kr/verifyme/smsreceiver/*.java
│       └── (Expo 관련 파일)  현재는 apk-src 방식이 기본
├── workers/
│   ├── api-proxy/            Cloudflare Worker — dev Replit URL로 포워딩
│   └── email-receiver/       Cloudflare Email Worker — 이메일 인증 수신
├── lib/
│   ├── db/                   Drizzle 스키마 + DB 클라이언트 (단일 소스)
│   │   └── src/schema/       테이블 정의 8개
│   ├── api-spec/             OpenAPI YAML (API 계약 단일 소스)
│   │   └── openapi.yaml
│   ├── api-client-react/     Orval 생성 React 훅 (TanStack Query)
│   └── api-zod/              Orval 생성 Zod 스키마
├── replit.md                 프로젝트 개요 + 환경변수 표
├── TOKEN_STRATEGY.md         JWT/API Key/세션 토큰 전략 상세
├── CODE_REVIEW.md            초기 코드 감사 결과 (Critical/High/Medium 이슈)
└── PROJECT_SUMMARY.md        ← 현재 파일
```

---

## 3. 핵심 기술 스택

| 영역 | 기술 |
|---|---|
| 언어 | TypeScript (Node.js 24) |
| API 서버 | Express 5 + Zod 입력 검증 |
| DB | PostgreSQL + Drizzle ORM |
| 자동화 | Playwright + playwright-stealth (통신사 포털) |
| 프론트엔드 | React 18 + Vite + Tailwind CSS + Radix UI + TanStack Query |
| 모바일 | 순수 Java APK (SMS 수신 전용, Android 8.0+ / API 26+) |
| 엣지 | Cloudflare Email Worker + api-proxy Worker |
| API 계약 | OpenAPI YAML → Orval 코드젠 (React 훅 + Zod 스키마) |
| CAPTCHA 해결 | CapSolver / CapMonster / AZCaptcha / 2captcha (우선순위 순) |
| 프록시 | SSH dynamic-forward (Korean IP) or SOCKS5 (CAPTCHA 우회) |
| 로깅 | pino + pino-http |
| 패키지 관리 | pnpm workspace |

---

## 4. 필수 환경변수

| 변수명 | 설명 | 필수 여부 |
|---|---|---|
| `DATABASE_URL` | PostgreSQL 연결 문자열 | ✅ 필수 |
| `JWT_SECRET` | JWT 서명 비밀키 (32자 이상) | ✅ 필수 (미설정 시 dev 폴백 존재 — **프로덕션 위험**) |
| `EMAIL_INBOUND_SECRET` | Cloudflare Worker → 서버 HMAC 검증 키 | ✅ 필수 |
| ~~`SMS_WEBHOOK_SECRET`~~ | **(폐지)** 전역 HMAC 키 → 기기별 secret으로 대체 | ❌ 미사용 |
| `ADMIN_ALLOWED_IP` | 관리자 API 허용 IP (콤마 구분) | 권장 |
| `NODE_ENV` | `production` 설정 필수 (미설정 시 웹훅 서명 검증 스킵) | ✅ 필수 |
| `CAPSOLVER_API_KEY` | CapSolver CAPTCHA 해결 키 (carrier 인증) | 상황별 |
| `CAPMONSTER_API_KEY` | CapMonster Cloud 키 (2순위 폴백) | 상황별 |
| `AZCAPTCHA_API_KEY` | AZCaptcha 키 (1순위 실제 — 코드 내 순서 주의) | 상황별 |
| `TWOCAPTCHA_API_KEY` | 2captcha 키 (최종 폴백) | 상황별 |
| `SOCKS5_PROXY_URL` | `socks5://user:pass@host:port` (통신사 우회) | 상황별 |
| `SSH_GATEWAY_KEY_B64` | SSH 터널 ed25519 개인키 (base64 인코딩) | 상황별 |
| `SSH_TUNNEL_HOST` | SSH 터널 게이트웨이 호스트 | 상황별 |
| `SSH_TUNNEL_PORT` | SSH 터널 게이트웨이 포트 (기본값 `22`) | 상황별 |
| `SSH_TUNNEL_USER` | SSH 게이트웨이 사용자 (기본값 `gateway`) | 상황별 |
| `SSH_TUNNEL_LOCAL_PORT` | 로컬 SOCKS5 포트 (기본값 `11080`) | 선택 |
| `UPSTREAM_URL` | api-proxy Worker가 포워딩할 Replit dev 도메인 | Worker 사용 시 필수 |
| `WEBHOOK_BASE_URL` | APK 빌드 시 기본 webhook origin (기본값 `https://api.verify.me.kr`) | 선택 |
| `EXPO_PUBLIC_API_BASE_URL` | SMS Receiver Expo 앱 서버 URL | 선택 |
| `LOG_LEVEL` | pino 로그 레벨 (기본값 `info`) | 선택 |
| `DOTNAME_GATEWAY_SSH_KEY` | SSH 개인키 raw PEM (SSH_GATEWAY_KEY_B64 대안) | 상황별 |
| `DEFAULT_OBJECT_STORAGE_BUCKET_ID` | GCS Object Storage 버킷 ID (setupObjectStorage() 후 자동 설정) | 자동 설정 |
| `PUBLIC_OBJECT_SEARCH_PATHS` | GCS 공개 오브젝트 검색 경로 (자동 설정) | 자동 설정 |
| `PRIVATE_OBJECT_DIR` | GCS 비공개 오브젝트 디렉터리 (자동 설정) | 자동 설정 |
| `PORTONE_V2_STORE_ID` | PortOne V2 상점 ID (다날 본인인증) | ✅ 다날 사용 시 필수 |
| `PORTONE_V2_CHANNEL_KEY` | PortOne V2 다날 채널 키 | ✅ 다날 사용 시 필수 |
| `PORTONE_V2_API_SECRET` | PortOne V2 서버-서버 API 시크릿 (결과 재조회용) | ✅ 다날 사용 시 필수 |
| ~~`PORTONE_IMP_KEY`~~ / ~~`PORTONE_IMP_SECRET`~~ | **(폐지)** PortOne V1 자격증명 — 작업 중 V2로 전환되어 미사용 (→ `portone-v1-to-v2-switch.md`) | ❌ 미사용 |

---

## 5. DB 스키마 개요

**단일 소스**: `lib/db/src/schema/`  
`pnpm --filter @workspace/db run push` 로 반영.

| 테이블 | 역할 |
|---|---|
| `users` | 사용자 계정 (email, passwordHash, name, company, planId, isAdmin, birthDate/phone/gender(회원가입 직접 입력), naverId + 네이버 프로필 6종: nickname/gender/birthday/birthyear/mobile/profileImage, kakaoId + 카카오 프로필 6종: nickname/gender/birthday/birthyear/mobile/profileImage) |
| `api_keys` | API 키 (keyHash만 저장, prefix 16자, isActive, lastUsedAt) |
| `billing_plans` | 플랜 정의 (starter/growth/scale, 월정액, 포함 건수, 초과 단가) |
| `usage_logs` | 인증 요청 로그 (method, status, userId, apiKeyId) |
| `verification_sessions` | 인증 세션 상태 기계 (pending→awaiting_otp→verified/failed/expired) |
| `password_reset_tokens` | 비밀번호 재설정 토큰 해시 (tokenHash, expiresAt, usedAt) |
| `sms_devices` | 기기별 SMS 수신기 자격증명 (label, secret, lastSeenAt, lastUsedAt, revokedAt) |
| `sms_probe_results` | SMS webhook 헬스체크 결과 (ok, detail, latencyMs, checkedAt) |
| `sms_send_jobs` | RCS/SMS 발송 큐 (recipient, message, requestId idempotency, status 상태기계, priority, sendAt, claimExpiresAt, retryCount) |

### 인증 세션 상태 전이

```
pending → awaiting_otp → verified
                       → failed
       → expired (expiresAt 초과)
```

### 플랜별 할당량

| planId | 월 포함 건수 | 초과 단가(KRW) |
|---|---|---|
| starter | 220건 | 60원/건 |
| growth | 450건 | 55원/건 |
| scale | 700건 | 50원/건 |

하드 캡 = includedRequests × 5 → 초과 시 429 반환 (**race condition 존재**)

<!-- table-count: 9 -->

---

## 6. API 서버 주요 라우트

서버는 `/api` 와 `/` 양쪽에 동일 라우터를 마운트 (dev: `/api/v1/...`, prod: `api.verify.me.kr/v1/...`).

| 메서드 | 경로 | 인증 | 설명 |
|---|---|---|---|
| GET | `/healthz` | 없음 | 헬스체크 |
| POST | `/auth/signup` | 없음 | 회원가입 |
| POST | `/auth/login` | 없음 | 로그인 → JWT 반환 |
| GET | `/auth/me` | JWT | 내 정보 |
| POST | `/auth/forgot-password` | 없음 | 비밀번호 재설정 메일 |
| POST | `/auth/reset-password` | 없음 | 비밀번호 재설정 |
| GET | `/keys` | JWT | API 키 목록 |
| POST | `/keys` | JWT | API 키 생성 |
| DELETE | `/keys/:keyId` | JWT | API 키 삭제 |
| GET | `/plans` | 없음 | 플랜 목록 |
| GET | `/usage` | JWT | 이번 달 사용량 |
| GET | `/usage/history` | JWT | 사용 내역 |
| GET | `/v1/history` | API Key | 인증 이력 조회 |
| POST | `/v1/verify/carrier/request` | API Key | Carrier 인증 요청 |
| POST | `/v1/verify/carrier/confirm` | API Key | Carrier OTP 확인 |
| GET | `/v1/verify/carrier/status/:id` | API Key | Carrier 세션 상태 |
| POST | `/v1/verify/sms/request` | API Key | SMS 인증 요청 |
| GET | `/v1/verify/sms/status/:id` | API Key | SMS 세션 상태 |
| POST | `/v1/sms/webhook` | HMAC(기기 secret) | Android 앱 → 서버 SMS 전달 |
| POST | `/v1/sms/heartbeat` | HMAC(기기 secret) | Android 앱 하트비트 |
| POST | `/v1/verify/email/request` | API Key | Email 인증 요청 |
| GET | `/v1/verify/email/status/:id` | API Key | Email 세션 상태 |
| POST | `/v1/email/inbound` | HMAC(EMAIL_INBOUND_SECRET) | CF Worker → 서버 이메일 전달 |
| POST | `/v1/email/inbound/resend` | HMAC | 이메일 재전달 |
| GET | `/v1/sms-receiver.apk` | 없음 | APK 다운로드 |
| GET | `/v1/auth/naver/start` | 없음 | 네이버 로그인/회원가입 authorize URL로 리디렉션 |
| GET | `/v1/auth/naver/callback` | 없음(공개, 네이버가 리디렉션) | 네이버 OAuth 콜백 → 계정 생성/로그인 + 프로필(닉네임/성별/생일/출생연도/휴대폰) 저장 후 JWT 발급 |
| POST | `/v1/verify/naver/start` | JWT | 간편인증(네이버)용 인증 세션 생성 + authorize URL 발급 (`returnTab` 옵션: 콜백이 대시보드의 해당 탭 — 예: `unified` — 으로 복귀) |
| GET | `/v1/verify/naver/callback` | 없음(공개, 네이버가 리디렉션) | 간편인증(네이버) OAuth 콜백 → 이름/휴대폰/생년월일/성별 매칭 |
| GET | `/v1/verify/naver/status/:sessionId` | JWT | 간편인증(네이버) 세션 상태 폴링 |
| POST | `/v1/verify/naver-idverify/start` | JWT | 네이버 본인인증(인증서 Profile 방식, `NAVER_IDVERIFY_CLIENT_ID/SECRET`) — 서버-서버 인증 요청 API 호출, OAuth 리디렉션 없음. SSH 터널(고정 한국 IP) 경유 필수 |
| GET | `/v1/verify/naver-idverify/status/:sessionId` | JWT | 네이버 본인인증 세션 상태 폴링 — pending 중엔 인증 상태 조회 API, success 확인 시 결과 조회 API(세션당 1회만 호출 가능)로 이름/휴대폰/생년월일/성별 매칭 |
| GET | `/v1/auth/kakao/start` | 없음 | 카카오 로그인/회원가입 authorize URL로 리디렉션 |
| GET | `/v1/auth/kakao/callback` | 없음(공개, 카카오가 리디렉션) | 카카오 OAuth 콜백 → 계정 생성/로그인 + 프로필(닉네임/성별/생일/출생연도/휴대폰) 저장 후 JWT 발급 |
| POST | `/v1/verify/kakao/start` | JWT | 간편인증(카카오)용 인증 세션 생성 + authorize URL 발급 (`returnTab` 옵션: 콜백이 대시보드의 해당 탭 — 예: `unified` — 으로 복귀) |
| GET | `/v1/verify/kakao/callback` | 없음(공개, 카카오가 리디렉션) | 간편인증(카카오) OAuth 콜백 → 이름/휴대폰/생년월일/성별 매칭 |
| GET | `/v1/verify/kakao/status/:sessionId` | JWT | 간편인증(카카오) 세션 상태 폴링 |
| POST | `/v1/verify/kakaopay/start` | JWT | 카카오페이 로그인 인증 세션 생성 + authorize URL 발급 |
| GET | `/v1/verify/kakaopay/callback` | 없음(공개, kauth.kakao.com이 리디렉션) | 카카오페이 OAuth 콜백 → 이름/휴대폰/생년월일/성별 매칭, CI(kakao_pay_ci) 저장 |
| GET | `/v1/verify/kakaopay/status/:sessionId` | JWT | 카카오페이 인증 세션 상태 폴링 (ci 필드 포함) |
| GET/POST | `/v1/id-card/*` | API Key | 신분증 진위확인/OCR (9개 엔드포인트, `routes/id-card.ts` 참고) |
| POST/GET | `/v1/driver-license/*` | API Key | 운전면허 진위확인 (3개 엔드포인트, `routes/driver-license.ts` 참고) |
| POST | `/v1/verify/danal/request` | API Key | 다날(PortOne V2) 본인인증 세션 생성 → `verification_url` 반환 |
| GET | `/v1/verify/danal/status/:sessionId` | API Key | 다날 세션 상태 폴링 |
| GET | `/v1/verify/danal/config/:sessionId` | 공개(세션ID로 게이팅) | 호스티드 페이지용 PortOne SDK 초기화값 조회 |
| POST | `/v1/verify/danal/complete/:sessionId` | 공개(세션ID로 게이팅) | 서버가 sessionId로부터 identityVerificationId를 직접 유도해 PortOne API로 재검증 후 세션 확정 |
| GET | `/admin/users` | Admin IP + Admin JWT | 사용자 목록 |
| GET | `/admin/stats` | Admin IP + Admin JWT | 통계 |
| GET | `/admin/sessions` | Admin IP + Admin JWT | 세션 목록 |
| PATCH | `/admin/users/:id/plan` | Admin IP + Admin JWT | 플랜 변경 |
| PATCH | `/admin/users/:id/admin` | Admin IP + Admin JWT | 관리자 권한 변경 |
| POST | `/admin/impersonate/:userId` | Admin IP + Admin JWT | 사용자 위장 토큰 발급 |
| GET | `/admin/sms-devices` | Admin IP + Admin JWT | SMS 기기 목록 |
| POST | `/admin/sms-devices` | Admin IP + Admin JWT | SMS 기기 등록 |
| POST | `/admin/sms-devices/:id/revoke` | Admin IP + Admin JWT | SMS 기기 revoke |
| GET | `/admin/sms-probe` | Admin IP + Admin JWT | 최신 probe 결과 |
| GET | `/admin/sms-probe/history` | Admin IP + Admin JWT | probe 이력 |
| POST | `/admin/email/force-verify` | Admin IP + Admin JWT | 이메일 강제 인증 |
| GET | `/admin/server-info` | Admin IP + Admin JWT | 서버 정보 |
| POST | `/admin/secrets/export` | Admin IP + Admin JWT | 환경변수 AES-256-GCM 암호화 내보내기 |
| POST | `/admin/secrets/import-preview` | Admin IP + Admin JWT | 암호화 파일 복호화 미리보기 (Replit 리믹스 이전용) |
| GET/GET | `/api/vnc`, `/vnc` | 없음 | noVNC 디버깅 뷰어 |
| POST | `/v1/sms/jobs/poll` | 기기 HMAC | RCS 발송 기기가 pending job 가져가기 |
| POST | `/v1/sms/jobs/:id/result` | 기기 HMAC | 발송 결과 보고 (sent/failed/submitted/retry) |
| POST | `/v1/admin/sms/queue` | API Key | 발송 작업 직접 등록 |
| POST | `/v1/admin/sms/webhook` | API Key | 외부 webhook 발송 요청 |
| GET | `/v1/admin/sms/daily-count` | API Key | 오늘 발송 건수 (상태별) |
| GET | `/v1/admin/sms/jobs` | API Key | job 목록 조회 |
| POST | `/v1/device/push-trigger` | API Key | 기기에 즉시 poll 신호 |
| GET | `/v1/admin/sms/ws-devices` | API Key | WebSocket 연결 기기 목록 |
| WS | `/api/ws/sms-device` | 기기 인증 | WebSocket 발송 push 채널 |

<!-- router-count: 23 -->

> **주의**: `adminRouter` 이후에 등록된 라우트는 모두 Admin IP + Admin JWT 가드를 상속한다 (→ `.agents/memory/api-router-admin-shadowing.md`).

---

## 7. 4가지 인증 흐름 상세

### 7-1. Carrier (통신사) 인증

```
클라이언트                   API 서버                    통신사 포털
    |                           |                              |
    |-- POST /v1/verify/        |                              |
    |   carrier/request  -----> |                              |
    |   {phone, carrier,        |-- Playwright 브라우저 시작  |
    |    name, birthdate,       |-- 포털 URL 열기 ----------> |
    |    gender}                |-- 동의 체크박스 클릭         |
    |                           |-- 개인정보 입력              |
    |                           |-- reCAPTCHA 해결(CAPSOLVER) |
    |                           |                    <-------- |
    |<-- {sessionId,            |-- OTP 발송 요청 ----------> |
    |     expiresAt}            |                    <-[OTP]-- |
    |                           |-- session(awaiting_otp) DB  |
    |                           |                              |
    |-- POST /v1/verify/        |                              |
    |   carrier/confirm  -----> |                              |
    |   {sessionId, otp}        |-- OTP 입력 -------------> |
    |                           |                   <-[결과]-- |
    |<-- {status: "verified",   |-- DB: status=verified        |
    |     name, birthdate,      |-- DB: usage_logs INSERT      |
    |     gender, carrier}      |-- (webhook 발송 선택적)      |
```

**특이사항**:
- Playwright 세션은 **인메모리** — 서버 재기동 시 pending 세션의 confirm 불가
- confirm은 반드시 **request를 처리한 세션의 automation** 객체로 수행 (→ `carrier-confirm-automation.md`)
- LGU+는 reCAPTCHA v3 Enterprise(행동 기반)로 차단 — IP 우회 불가 (→ `lgu-recaptcha-wall.md`)
- KT/SKT는 SSH 터널(Korean IP) → SOCKS5 unauthenticated → Chromium 으로 CAPTCHA 우회

### 7-2. SMS 역방향 인증

```
클라이언트                   API 서버                  Android 앱(SMS 수신기)
    |                           |                              |
    |-- POST /v1/verify/        |                              |
    |   sms/request  ---------> |                              |
    |   {phone}                 |-- OTP 생성, DB INSERT        |
    |<-- {sessionId,            |-- "XXX로 OTP 발송 요청" 안내 |
    |     targetNumber,         |                              |
    |     otp}                  |                              |
    |                           |                              |
    |-- [사용자가 targetNumber  |                              |
    |    로 OTP SMS 발송]        |                              |
    |                           |      SMS 수신                |
    |                           |<-- POST /v1/sms/webhook ---  |
    |                           |    X-Webhook-Signature: ...  |
    |                           |-- HMAC 검증(기기 secret)     |
    |                           |-- OTP 매칭                   |
    |                           |-- DB: status=verified        |
    |-- GET /v1/verify/sms/     |                              |
    |   status/:id  ----------> |                              |
    |<-- {status: "verified",   |                              |
    |     verifiedFrom: phone}  |                              |
```

**특이사항**:
- HMAC 서명 비밀키는 `sms_devices` 테이블의 **기기별 secret** — 전역 환경변수 없음
- Android 앱은 APK 바이너리에 secret 미포함 — 운영자가 앱 UI에서 1회 입력
- SMS OTP 정규식: `/\b(\d{6})\b/` (첫 번째 6자리) — 앞에 다른 6자리 오면 오매칭 가능

### 7-3. Email 인증

```
클라이언트              API 서버           Cloudflare Email Worker     통신사 메일서버
    |                      |                        |                       |
    |-- POST /v1/verify/   |                        |                       |
    |   email/request ---> |                        |                       |
    |   {phone, carrier}   |-- OTP 생성, DB INSERT  |                       |
    |<-- {sessionId,       |-- 발신 이메일 안내     |                       |
    |     targetEmail,     |                        |                       |
    |     code}            |                        |                       |
    |                      |                        |                       |
    |-- [사용자가          |                        |                       |
    |   targetEmail로      |     이메일 수신         |                       |
    |   메일 발송]          |<-- POST /v1/email/ <-- |  <-- 사용자 메일 ---- |
    |                      |    inbound             |                       |
    |                      |-- HMAC 검증            |                       |
    |                      |   (EMAIL_INBOUND_SECRET)|                      |
    |                      |-- OTP 코드 매칭        |                       |
    |                      |-- DB: status=verified  |                       |
    |-- GET /v1/verify/    |                        |                       |
    |   email/status/:id ->|                        |                       |
    |<-- {status: "verified",|                      |                       |
    |     senderEmail,     |                        |                       |
    |     carrier, phone}  |                        |                       |
```

**특이사항**:
- Cloudflare Email Worker가 `@7.co.kr`, `@mms.kt.com` 등 통신사 이메일 수신 처리
- 동일 이메일 + OTP 중복 매칭 방지: `WHERE status=pending` 원자적 재확인

### 7-4. 다날 (PortOne V2) 본인인증

```
클라이언트         API 서버              호스티드 페이지(verifyme-web)      PortOne
    |                  |                          |                          |
    |-- POST /v1/      |                          |                          |
    |   verify/danal/  |                          |                          |
    |   request ------>|-- 세션 생성(DB)          |                          |
    |<-- {sessionId,   |   identityVerificationId |                          |
    |     verification_|   = `identity-           |                          |
    |     url}         |     verification-        |                          |
    |                  |     {sessionId}` 로 결정  |                          |
    |                  |   (클라이언트 입력 신뢰 X)|                          |
    |-- [사용자를 verification_url로 이동] ------->|                          |
    |                  |                          |-- GET .../config/:id --> |
    |                  |                          |<-- storeId/channelKey -- |
    |                  |                          |-- PortOne 브라우저 SDK   |
    |                  |                          |   requestIdentity        |
    |                  |                          |   Verification() ------> |
    |                  |                          |                <-- 다날 인증 진행 --|
    |                  |                          |<-- 팝업 resolve/리디렉션 복귀 --|
    |                  |<-- POST .../complete/:id |                          |
    |                  |-- (재검증) GET PortOne   |                          |
    |                  |   API로 identityVerification|                       |
    |                  |   Id 직접 조회 --------------------------------->  |
    |                  |<-------------------------------- 결과(CI/DI 등) -- |
    |                  |-- DB: status=verified    |                          |
    |                  |-- webhook 발송(선택)      |                          |
    |                  |                          |<-- {status:"verified",  |
    |                  |                          |     redirect_url} ------|
    |-- GET /v1/verify/|                          |                          |
    |   danal/status/  |                          |                          |
    |   :id ---------->|                          |                          |
    |<-- {status:      |                          |                          |
    |     "verified",  |                          |                          |
    |     ci, di, ...} |                          |                          |
```

**특이사항**:
- **핵심 보안 설계**: `identityVerificationId`는 항상 서버가 `sessionId`로부터 결정적으로 유도(`identity-verification-{sessionId}`)한다. 호스티드 페이지·클라이언트가 보낸 값은 절대 신뢰하지 않고, `complete` 엔드포인트는 매번 서버가 직접 유도한 ID로 PortOne API를 재조회해 위조를 방지한다.
- 원래 PortOne V1(구 아임포트) 연동으로 시작했으나, 작업 도중 사용자 요청으로 **V2로 전면 전환**됨 (→ `.agents/memory/portone-v1-to-v2-switch.md`).
- `verification_sessions.portoneImpUid` 컬럼은 V1의 imp_uid 대신 V2 `identityVerificationId` 참조값을 저장한다 (컬럼명은 레거시 유지).
- 데스크톱은 팝업 프로미스 resolve로, 모바일은 `redirectUrl` 리디렉션 복귀로 완료를 감지 — 호스티드 페이지(`verify-danal.tsx`)가 두 경로를 모두 처리한다.

---

## 8. Android SMS 수신 앱 구조

### 빌드 방식: 순수 Java APK (Expo 아님)

```
artifacts/sms-receiver/
├── apk-src/
│   ├── AndroidManifest.xml         패키지: kr.verifyme.smsreceiver (versionCode 13, v2.2)
│   ├── build-apk.sh                Android SDK 기반 빌드 (aapt + d8/dx + apksigner)
│   └── ressrc/kr/verifyme/smsreceiver/
│       ├── MainActivity.java       설정 UI (서버 URL, 기기 secret 입력)
│       ├── SmsBroadcastReceiver.java  SMS 수신 + 부팅 시 재시작
│       ├── SmsObserverService.java   ContentObserver 기반 RCS/SMS DB 감시 (FGS)
│       └── SmsNotificationService.java  NotificationListenerService (삼성 채팅+)
```

### 주요 특성

| 항목 | 내용 |
|---|---|
| Min SDK | API 26 (Android 8.0) |
| Target SDK | API 34 |
| 패키지명 | `kr.verifyme.smsreceiver` |
| 권한 | RECEIVE_SMS, READ_SMS, INTERNET, RECEIVE_BOOT_COMPLETED, FOREGROUND_SERVICE (remoteMessaging), POST_NOTIFICATIONS, WAKE_LOCK, REQUEST_IGNORE_BATTERY_OPTIMIZATIONS |
| 서명 | debug.keystore (사이드로드용) |
| secret 주입 | APK 미포함 — 앱 UI에서 운영자가 1회 입력 |
| URL 치환 | build-apk.sh가 `https://api.verify.me.kr` → `$WEBHOOK_BASE_URL` 로 sed 치환 |

### 빌드 명령

```bash
# 기본 (api.verify.me.kr 대상)
./artifacts/sms-receiver/apk-src/build-apk.sh

# 커스텀 서버 대상
WEBHOOK_BASE_URL=https://my-server.example.com ./artifacts/sms-receiver/apk-src/build-apk.sh
```

**빌드 전제조건**: `ANDROID_HOME` 또는 `ANDROID_SDK_ROOT` 설정, JDK 11+, apksigner, aapt, d8

> 중요: `build-apk.sh` 에 `__WEBHOOK*` 플레이스홀더가 남아 있으면 빌드 실패 (→ `sms-forwarding-verify-harness.md`)  
> 사이드로드된 앱은 SMS 권한 재요청 루프(ANR 자살) 위험 — 1회만 요청 후 앱정보 설정으로 유도 (→ `android-restricted-sms-anr.md`)

---

## 9. 프록시/CAPTCHA 아키텍처

```
API 서버
  └── browser-pool.ts (Playwright 브라우저 풀)
        ├── SSH dynamic-forward (최우선)
        │     SSH_GATEWAY_KEY_B64 → ed25519 키 파일(tmpdir/0600)
        │     ssh -N -D 127.0.0.1:11080 gateway@SSH_TUNNEL_HOST
        │     → 로컬 unauthenticated SOCKS5 (포트 11080)
        │     → 모든 트래픽(Google reCAPTCHA 포함)이 KR IP로 출구
        │
        └── SOCKS5 폴백 (SSH 미설정 시)
              SOCKS5_PROXY_URL=socks5://user:pass@host:port
              ⚠️ Chromium은 SOCKS5 인증 불가 → proxy-chain HTTP 포워더 경유 필요
              ⚠️ Google/gstatic/recaptcha.net 터널 불가 → reCAPTCHA 토큰 발급 실패

CAPTCHA 해결 우선순위 (capsolver.ts):
  AZCaptcha → CapSolver → CapMonster → 2captcha
  ※ 코드 내 순서가 주석의 "우선순위" 설명과 다름 — AZCaptcha가 실제 1순위

LGU+ 상황:
  reCAPTCHA v3 Enterprise (siteKey: 6Ld4fggpAAAAAODGMQpX_Par556OowCjPfiJxNdf, action: "login")
  행동 기반 점수 → IP/프록시 우회 무의미 → 공식 API 또는 CAPTCHA 서비스만 가능
```

---

## 10. 보안 모델 요약 + 알려진 취약점

### 보안 모델

| 계층 | 메커니즘 |
|---|---|
| 웹 대시보드 | JWT (HS256, 7일, `verifyme_token`) |
| 개발자 API | API Key (`vm_live_<48hex>`), SHA-256 해시만 DB 저장 |
| 관리자 라우트 | IP 화이트리스트(`ADMIN_ALLOWED_IP`) + isAdmin JWT 이중 |
| 관리자 위장 토큰 | 별도 JWT (`impersonatedBy`, 2시간) |
| SMS 웹훅 | HMAC-SHA256(`sms_devices.secret` 기기별) |
| Email 웹훅 | HMAC-SHA256(`EMAIL_INBOUND_SECRET`) |
| 신뢰 프록시 | `app.set("trust proxy", true)` — X-Forwarded-For 기반 IP 사용 |

### 알려진 취약점 / 주의사항 (CODE_REVIEW.md 요약)

| 심각도 | ID | 내용 |
|---|---|---|
| 🔴 Critical | C1 | `JWT_SECRET` dev 폴백 하드코딩 — `NODE_ENV=production` 미설정 시 JWT 위조 가능 |
| 🔴 Critical | C2 | `NODE_ENV !== "production"` 이면 SMS/Email 웹훅 서명 검증 완전 스킵 |
| 🟠 High | H1 | Carrier 세션 인메모리 — 서버 재기동 시 진행 중 세션 소실 |
| 🟠 High | H2 | 할당량 체크 race condition (SELECT → 처리 → INSERT 비원자적) |
| 🟠 High | H3 | Playwright 브라우저 경로 Nix Store 하드코딩 — 환경 변경 시 깨짐 |
| 🟡 Medium | M1 | SMS OTP 정규식 — 앞 6자리 숫자 오매칭 가능 |
| 🟡 Medium | M3 | 상인(merchant) 웹훅 발신 시 서명 헤더 없음 |
| 🟡 Medium | M5 | JWT 리프레시 토큰 미구현 — 7일 후 재로그인 필요 |

---

## 11. 하드코딩된 값 목록

| 값 | 위치 | 상태 |
|---|---|---|
| `"verifyme-dev-secret-DO-NOT-USE-IN-PROD"` | `lib/jwt.ts`, `routes/admin.ts` | ⚠️ dev 폴백 — prod에서는 반드시 `JWT_SECRET` 설정 |
| JWT 만료 `"7d"` | `lib/jwt.ts` | 변경 시 코드 수정 필요 |
| 관리자 위장 토큰 만료 `"2h"` | `routes/admin.ts` | 변경 시 코드 수정 필요 |
| Carrier 세션 TTL `5분` | `routes/verify.ts` | 변경 시 코드 수정 필요 |
| SMS/Email 세션 TTL `10분` | `routes/sms.ts`, `routes/email.ts` | 변경 시 코드 수정 필요 |
| 하드 캡 배수 `× 5` | `middlewares/requireApiKey.ts` | 변경 시 코드 수정 필요 |
| LGU+ reCAPTCHA siteKey | `routes/carrier.ts` 또는 자동화 파일 | 통신사 변경 시 갱신 필요 |
| `https://api.verify.me.kr` | `apk-src/build-apk.sh`, Java 소스 | build-apk.sh가 `$WEBHOOK_BASE_URL`로 치환 |
| SSH tunnel user `"gateway"` | `lib/ssh-tunnel.ts` | `SSH_TUNNEL_USER` 로 오버라이드 가능 |
| SSH tunnel local port `11080` | `lib/ssh-tunnel.ts` | `SSH_TUNNEL_LOCAL_PORT` 로 오버라이드 가능 |
| noVNC CDN URL | `app.ts` | 버전 고정 (`@v1.5.0`) |

---

## 12. Remix 후 즉시 해야 할 작업 순서

```bash
# 1. 필수 환경변수 등록 (Replit Secrets)
#    DATABASE_URL, JWT_SECRET, EMAIL_INBOUND_SECRET, NODE_ENV=production
#    ADMIN_ALLOWED_IP (본인 IP)

# 2. DB 스키마 push
pnpm --filter @workspace/db run push

# 3. API 서버 기동 확인
pnpm --filter @workspace/api-server run dev

# 4. 회원가입 후 관리자 계정 승격
#    (DB에서 직접)
#    UPDATE users SET is_admin = true WHERE email = 'your@email.com';

# 5. Cloudflare Workers 설정 (사용 시)
#    api-proxy: wrangler secret put UPSTREAM_URL
#      → 값: https://<repl-id>.<region>.replit.dev
#    email-receiver: wrangler secret put INBOUND_SECRET --env production
#      → 값: EMAIL_INBOUND_SECRET 와 동일

# 6. carrier 인증 사용 시
#    CAPSOLVER_API_KEY (또는 AZCAPTCHA_API_KEY 등) 등록
#    SSH_GATEWAY_KEY_B64 + SSH_TUNNEL_HOST 등록 (SSH 터널 사용 시)
#    SOCKS5_PROXY_URL 등록 (SSH 터널 미사용 시)

# 7. SMS Receiver APK 빌드
WEBHOOK_BASE_URL=https://api.verify.me.kr \
  ./artifacts/sms-receiver/apk-src/build-apk.sh
#    → artifacts/sms-receiver/sms-receiver-signed.apk 생성

# 8. 관리자 콘솔에서 SMS 기기 등록 → secret 발급 → 앱에 입력

# 9. OpenAPI 코드젠 재실행 (스키마 변경 후)
pnpm --filter @workspace/api-spec run codegen
#    ⚠️ 코드젠 후 lib/api-zod/src/index.ts 중복 export 패치 필요 (→ orval-codegen-fix.md)
```

---

## 13. 코드젠 & 빌드 커맨드

| 목적 | 명령 |
|---|---|
| 전체 타입체크 | `pnpm run typecheck` |
| 전체 빌드 | `pnpm run build` |
| API 서버 개발 실행 | `pnpm --filter @workspace/api-server run dev` |
| DB 스키마 push (개발) | `pnpm --filter @workspace/db run push` |
| OpenAPI 코드젠 | `pnpm --filter @workspace/api-spec run codegen` |
| DB 타입체크 (standalone) | `tsc --build` (not `--noEmit` → 프로젝트 참조 빌드 필요) |
| APK 빌드 | `WEBHOOK_BASE_URL=... ./artifacts/sms-receiver/apk-src/build-apk.sh` |

---

## 14. 주요 라이브러리 파일 경로

| 역할 | 경로 |
|---|---|
| Express 앱 설정 | `artifacts/api-server/src/app.ts` |
| 라우터 진입점 | `artifacts/api-server/src/routes/index.ts` |
| JWT 서명/검증 | `artifacts/api-server/src/lib/jwt.ts` |
| JWT 검증 미들웨어 | `artifacts/api-server/src/middlewares/requireJwt.ts` |
| API Key 검증 미들웨어 | `artifacts/api-server/src/middlewares/requireApiKey.ts` |
| Admin IP 미들웨어 | `artifacts/api-server/src/middlewares/requireAdminIp.ts` |
| CAPTCHA 해결 | `artifacts/api-server/src/lib/capsolver.ts` |
| SSH 터널 | `artifacts/api-server/src/lib/ssh-tunnel.ts` |
| 브라우저 풀 | `artifacts/api-server/src/lib/browser-pool.ts` |
| 상인 웹훅 | `artifacts/api-server/src/lib/webhook.ts` |
| pino 로거 | `artifacts/api-server/src/lib/logger.ts` |
| DB 클라이언트 | `lib/db/src/index.ts` |
| DB 스키마 단일 소스 | `lib/db/src/schema/index.ts` |
| OpenAPI 계약 | `lib/api-spec/openapi.yaml` |
| Orval 생성 React 훅 | `lib/api-client-react/src/` |
| Orval 생성 Zod 스키마 | `lib/api-zod/src/` |
| Carrier 인증 라우트 | `artifacts/api-server/src/routes/carrier.ts` |
| SMS 웹훅 라우트 | `artifacts/api-server/src/routes/sms.ts` |
| Email 웹훅 라우트 | `artifacts/api-server/src/routes/email.ts` |
| 관리자 라우트 | `artifacts/api-server/src/routes/admin.ts` |
| 인증 세션 라우트 | `artifacts/api-server/src/routes/verify.ts` |
| 네이버 로그인/회원가입 라우트 | `artifacts/api-server/src/routes/naver-auth.ts` |
| 네이버 간편인증(검증) 라우트 | `artifacts/api-server/src/routes/naver.ts` |
| 네이버 본인인증(전용 앱) 라우트 | `artifacts/api-server/src/routes/naver-idverify.ts` |
| 카카오 로그인/회원가입 라우트 | `artifacts/api-server/src/routes/kakao-auth.ts` |
| 카카오 간편인증(검증) 라우트 | `artifacts/api-server/src/routes/kakao.ts` |
| APK 다운로드 라우트 | `artifacts/api-server/src/routes/apk.ts` |
| 신분증 진위확인 라우트 | `artifacts/api-server/src/routes/id-card.ts` |
| 운전면허 진위확인 라우트 | `artifacts/api-server/src/routes/driver-license.ts` |
| 다날(PortOne V2) 라우트 | `artifacts/api-server/src/routes/danal.ts` |
| PortOne V2 클라이언트/ID 유도 로직 | `artifacts/api-server/src/lib/portone.ts` |
| 다날 호스티드 페이지(고객 최종 사용자용) | `artifacts/verifyme-web/src/pages/verify-danal.tsx` |
| 통합 인증 패널(다날 타일 포함) | `artifacts/verifyme-web/src/components/unified-verify-panel.tsx` |

---

## 15. 미결 Draft 태스크 목록 (2026-07-02 기준)

아래는 현재 백로그에 등록된 태스크 목록입니다.

| # | 태스크 제목 | 영역 |
|---|---|---|
| - | Prevent OTP confirmation from silently succeeding when KT page structure changes | Carrier 자동화 |
| - | Make sure simultaneous email verifications can't hijack each other either | Email 인증 |
| - | Make sure confirm errors still name the right portal after a page reload | Carrier UX |
| - | Give the confirm endpoint a consistent error code for every failure type | API 품질 |
| - | Make sure the carrier failure message always names the right portal after a page reload | Carrier UX |
| - | Catch a stale portal name in the confirm endpoint error response before it reaches users | Carrier UX |
| - | Make sure the fallback portal name reaches the user-facing error message | Carrier UX |
| - | Prevent a portal-forced request from silently skipping the intermediate fallback step | Carrier 자동화 |
| - | Make sure a phone that reboots resumes sending heartbeats without operator action | Android 앱 |
| - | Show each phone's heartbeat age on the admin dashboard at a glance | Admin UI |
| - | Alert the operator when a device stops heartbeating, not just when the probe fails | 모니터링 |
| - | Confirm the startup alert warning actually appears in production logs | 모니터링 |
| - | Make sure an alert email is actually sent end-to-end when a real probe failure happens | 모니터링 |
| - | Make sure a recovery alert also can't be silently lost when email fails | 모니터링 |
| - | Prevent probe alert retries from piling up if Resend is down for multiple cycles | 모니터링 |
| - | Prevent the api-proxy Worker from silently forwarding to an empty upstream | Workers |
| - | Confirm the SMS Receiver APK can be rebuilt from scratch on a fresh Remix | APK 빌드 |

> **완료된 태스크 (2026-07-02)**: #65 스키마 디렉터리 없을 때 staleness 검사 경고/차단, #66 훅 설치 검증 스크립트에서 실제 훅 동작 검증 추가

---

## 16. `.agents/memory/` 파일 목록 및 요약

| 파일 | 요약 |
|---|---|
| `MEMORY.md` | 인덱스 파일 — 모든 토픽 파일의 one-line 포인터 목록 |
| `orval-codegen-fix.md` | 코드젠 후 `lib/api-zod/src/index.ts` 중복 export 패치 필요 (TS2308 방지) |
| `api-router-admin-shadowing.md` | `adminRouter` 이후 라우트는 Admin IP+JWT 가드 상속 — requireApiKey만으로 접근 불가 |
| `sms-receiver-apk-build.md` | 순수 Java APK 빌드 방식; 매니페스트 API-34 FGS specialUse/`<property>` 는 Android <12 사이드로드 설치 실패 |
| `prod-routing-api-server.md` | dev URL만 SMS webhook 도달; verifyme-kr.replit.app 404, api.verify.me.kr 는 웹 SPA 반환 |
| `lgu-recaptcha-wall.md` | LGU+ SMS 단계 reCAPTCHA v3 (401); 한국 IP/프록시로 우회 불가 (점수는 행동 기반) |
| `kt-recaptcha-proxy-bypass.md` | SOCKS5 프록시는 Google reCAPTCHA 터널 불가 — Google/gstatic/recaptcha.net 우회 필요 |
| `chromium-socks5-auth.md` | Chromium SOCKS5 인증 불가 → 로컬 proxy-chain HTTP 포워더 경유 필요 |
| `kt-portal-dom.md` | KT 통합 포털 실제 DOM 구조 (rrn 단일 필드, phoneNumber, hidden select KTF/SKT/LGT/KTM/SKM/LGM) |
| `kt-agreement-button.md` | KT 동의 버튼은 `<button aria-checked>` — checkbox 아님; 텍스트 매칭 실패; 버튼 클릭 후 `aria-checked=true` 확인 필요 |
| `skt-mpost-dom.md` | SKT mpost 전체동의 ID는 `certAllCheck1` (1 포함); label 클릭으로 전체 체크; CAPTCHA input은 중복 ID라 visible 선택 |
| `carrier-confirm-automation.md` | confirm은 carrier 기준이 아닌 session.automation 으로 처리 — KT 포털로 SKT 인증 시 SKT confirm 시도 시 셀렉터 불일치 |
| `android-restricted-sms-anr.md` | 사이드로드 SMS 앱 권한 재요청 루프 ANR — 1회만 요청 후 앱정보 설정으로 유도 |
| `sms-webhook-per-device-secret.md` | webhook 인증은 기기별 secret (`sms_devices` 테이블); APK에 secret 미포함; 전역 환경변수 폐지 |
| `sms-forwarding-verify-harness.md` | `build-apk.sh`의 `__WEBHOOK*` 플레이스홀더 잔존 시 빌드 실패; `verify:sms` 테스트가 dex+서명 200/401 검증 |
| `sms-forwarding-probe-monitoring.md` | in-process 스케줄러가 prod webhook 프로브 → 전환 시 알림; prod 게이팅, `PROD_DEVICE_ID/SECRET + ALERT_EMAIL` 필요 |
| `db-project-ref-stale-dist.md` | `tsc --noEmit` standalone은 stale lib/db/dist 읽어 phantom 오류 발생 → `tsc --build` 로 해결 |
