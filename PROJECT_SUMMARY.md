# Verifyme.kr — AI 에이전트 온보딩 요약

> 최종 업데이트: **2026-07-16**
> 이 문서는 Remix 후 새 AI 에이전트가 코드베이스 탐색 없이 바로 작업을 시작하기 위한 단일 소스입니다.
> 상세 인증/세션 전략: `TOKEN_STRATEGY.md` | 코드 점검 이슈: `CODE_REVIEW.md`

---

## 1. 서비스 개요

한국 3대 통신사(SKT · KT · LGU+)를 통한 본인인증 API 서비스.
개발자는 API 키 하나로 아래 인증 수단을 호출한다.

| 인증 수단 | 설명 | 상태 |
|---|---|---|
| **Carrier (통신사)** | Playwright로 통신사 포털 자동화 → OTP 교환 → 이름/생년월일/성별 반환 | ✅ 운영 중 (LGU+는 reCAPTCHA 차단) |
| **SMS 역방향** | 사용자가 지정 번호로 OTP 발송 → Android 앱 수신 → 웹훅 매칭 | ✅ 운영 중 |
| **Email** | 통신사 전용 이메일(`@7.co.kr` 등) 발신 → Cloudflare Worker 수신 → 매칭 | ✅ 운영 중 |
| **다날 (PortOne V2)** | 세션 생성 → 호스티드 페이지에서 PortOne SDK 본인인증 → 서버가 PortOne API로 재검증 | ✅ 운영 중 |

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
│       ├── apk-src/          순수 Java APK 빌드 소스 (SMS 수신 전용)
│       │   ├── AndroidManifest.xml
│       │   ├── build-apk.sh  Android SDK 기반 빌드 스크립트
│       │   └── ressrc/kr/verifyme/smsreceiver/*.java
│       └── app/              Kotlin+Gradle APK 빌드 소스 (rcs-sender, Android 8+)
│           ├── build.gradle.kts  aaptOptions { noCompress("xml") } 필수 (manifest STORED 강제)
│           └── src/main/
│               ├── AndroidManifest.xml  패키지: kr.verifyme.rcssender
│               └── java/kr/verifyme/rcssender/*.kt
├── workers/
│   ├── api-proxy/            Cloudflare Worker — dev Replit URL로 포워딩
│   └── email-receiver/       Cloudflare Email Worker — 이메일 인증 수신
├── lib/
│   ├── db/                   Drizzle 스키마 + DB 클라이언트 (단일 소스)
│   │   └── src/schema/       테이블 정의 9개
│   ├── api-spec/             OpenAPI YAML (API 계약 단일 소스)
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
| 모바일 (SMS) | 순수 Java APK (SMS 수신 전용, Android 8.0+ / API 26+) |
| 모바일 (RCS) | Kotlin + Gradle APK (RCS/SMS 발송, Android 8.0+), aaptOptions noCompress("xml") 필수 |
| 엣지 | Cloudflare Email Worker + api-proxy Worker |
| API 계약 | OpenAPI YAML → Orval 코드젠 (React 훅 + Zod 스키마) |
| CAPTCHA 해결 | AZCaptcha(1순위) → CapSolver → CapMonster → 2captcha |
| 프록시 | SSH dynamic-forward (Korean IP) or SOCKS5 |
| 로깅 | pino + pino-http |
| 패키지 관리 | pnpm workspace |

---

## 4. 환경변수 전체 목록

### 4-A. `.replit` [userenv.shared] — 코드 저장소에 평문 저장 (Remix 시 함께 복사됨)

| 변수명 | 현재 값 | 비고 |
|---|---|---|
| `USE_SSH_TUNNEL` | `"1"` | SSH 터널 활성화 플래그 |
| `SSH_TUNNEL_PORT` | `"65122"` | SSH 게이트웨이 포트 |
| `ADMIN_ALLOWED_IP` | `"14.52.226.208"` | 관리자 API 허용 IP |
| `KAKAOPAY_CLIENT_ID` | `"8511c41000bdbc6..."` | KakaoPay OAuth Client ID |
| `SSH_GATEWAY_KEY_B64` | *(base64 개인키)* | ⚠️ **보안 위험**: SSH 개인키가 평문 env var에 노출됨 — 시크릿으로 이동 권장 |
| `FINAUTH_PHONE` | `"010-4430-9113"` | ⚠️ **PII**: 금융인증서 자동화용 전화번호 — 시크릿으로 이동 권장 |
| `FINAUTH_BIRTHDATE` | `"1976/02/01"` | ⚠️ **PII**: 금융인증서 자동화용 생년월일 — 시크릿으로 이동 권장 |
| `FINAUTH_NAME` | `"강희승"` | ⚠️ **PII**: 금융인증서 자동화용 이름 — 시크릿으로 이동 권장 |

### 4-B. `.replit` [userenv.development] / [userenv.production]

| 변수명 | development | production |
|---|---|---|
| `APP_DOMAIN` | `ea94ab86-...-00-2uf9qlv51uooy.sisko.replit.dev` | `verify.me.kr` |
| `ALERT_EMAIL` | *(없음)* | `daniel@dotname.co.kr` |

### 4-C. Replit Secrets (암호화 저장 — Remix 시 **복사되지 않음**, 새 계정에서 재등록 필요)

> ※ 시크릿은 값을 읽을 수 없어 키 목록만 문서화. Remix 후 재등록 우선순위를 별도 표기.

| 시크릿 키 | 설명 | Remix 후 재등록 |
|---|---|---|
| `DATABASE_URL` | PostgreSQL 연결 문자열 | ✅ Replit이 자동 생성 (DB 프로비저닝 시) |
| `PGHOST` / `PGPORT` / `PGUSER` / `PGPASSWORD` / `PGDATABASE` | PostgreSQL 접속 정보 | ✅ Replit이 자동 생성 |
| `REPLIT_DOMAINS` / `REPLIT_DEV_DOMAIN` / `REPL_ID` | Replit 런타임 정보 | ✅ Replit이 자동 생성 |
| `JWT_SECRET` | JWT 서명 비밀키 (32자 이상) | 🔴 **필수** — 미설정 시 dev 폴백 사용되어 JWT 위조 가능 |
| `SESSION_SECRET` | 세션 서명 키 | 🔴 **필수** |
| `EMAIL_INBOUND_SECRET` | Cloudflare Worker → 서버 HMAC 검증 키 | 🔴 **필수** (Email 인증 사용 시) |
| `RESEND_API_KEY` | Resend 이메일 발송 키 | 🔴 **필수** (비밀번호 재설정 이메일) |
| `RESEND_VERIME_API_KEY` | Resend verifyme 전용 키 | 권장 |
| `RESEND_WEBHOOK_SECRET` | Resend 웹훅 검증 키 | 권장 |
| `ADMIN_ALLOWED_IP` | 관리자 API 허용 IP — `.replit`에도 있으나 Secrets에도 존재 | 필요 시 |
| `CAPSOLVER_API_KEY` | CapSolver CAPTCHA 해결 키 | 🟡 Carrier 인증 사용 시 |
| `AZCAPTCHA_API_KEY` | AZCaptcha 키 (실제 코드상 1순위) | 🟡 Carrier 인증 사용 시 |
| `CAPMONSTER_API_KEY` | CapMonster 키 | 🟡 Carrier 인증 사용 시 |
| `TWOCAPTCHA_API_KEY` | 2captcha 키 | 🟡 Carrier 인증 사용 시 |
| `SOCKS5_PROXY_URL` | `socks5://user:pass@host:port` | 🟡 SSH 터널 미사용 시 |
| `SOCKS5_PROXY_URL2` | 보조 SOCKS5 프록시 | 선택 |
| `SSH_TUNNEL_HOST` | SSH 게이트웨이 호스트 (기본) | 🟡 SSH 터널 사용 시 |
| `SSH_TUNNEL_HOST2` | SSH 게이트웨이 호스트 (우선 사용) | 🟡 SSH 터널 사용 시 (HOST보다 우선) |
| `DOTNAME_GATEWAY_SSH_KEY` | SSH 개인키 raw PEM (SSH_GATEWAY_KEY_B64 대안) | 선택 |
| `KAKAO_CLIENT_ID` | 카카오 OAuth Client ID | 🟡 카카오 로그인 사용 시 |
| `KAKAO_CLIENT_SECRET` | 카카오 OAuth Client Secret | 🟡 카카오 로그인 사용 시 |
| `NAVER_CLIENT_ID` | 네이버 OAuth Client ID | 🟡 네이버 로그인 사용 시 |
| `NAVER_CLIENT_SECRET` | 네이버 OAuth Client Secret | 🟡 네이버 로그인 사용 시 |
| `NAVER_IDVERIFY_CLIENT_ID` | 네이버 본인인증 전용 앱 Client ID | 🟡 네이버 본인인증 사용 시 |
| `NAVER_IDVERIFY_CLIENT_SECRET` | 네이버 본인인증 전용 앱 Client Secret | 🟡 네이버 본인인증 사용 시 |
| `KAKAOPAY_CLIENT_SECRET` | KakaoPay OAuth Client Secret | 🟡 KakaoPay 인증 사용 시 |
| `KAKAOPAY_AUTHORIZE_URL` | KakaoPay authorize URL (URL1, verify.me.kr/api/... redirect) | 🟡 KakaoPay 인증 사용 시 |
| `KAKAOPAY_AUTHORIZE_URL2` | KakaoPay authorize URL (URL2, verify.me.kr/v1/... redirect) | 🟡 KakaoPay 인증 사용 시 |
| `PORTONE_V2_STORE_ID` | PortOne V2 상점 ID | 🟡 다날 본인인증 사용 시 |
| `PORTONE_V2_CHANNEL_KEY` | PortOne V2 채널 키 | 🟡 다날 본인인증 사용 시 |
| `PORTONE_V2_API_SECRET` | PortOne V2 서버-서버 API Secret | 🟡 다날 본인인증 사용 시 |
| `PORTONE_IMP_KEY` / `PORTONE_IMP_SECRET` | PortOne V1 자격증명 (폐지, 미사용) | ❌ |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 계정 ID | Workers 배포 시 |
| `CLOUDFLARE_API_TOKEN` | Cloudflare API 토큰 | Workers 배포 시 |
| `DEFAULT_OBJECT_STORAGE_BUCKET_ID` | GCS Object Storage 버킷 ID | Object Storage 사용 시 |
| `PUBLIC_OBJECT_SEARCH_PATHS` | GCS 공개 오브젝트 검색 경로 | Object Storage 사용 시 |
| `PRIVATE_OBJECT_DIR` | GCS 비공개 오브젝트 디렉터리 | Object Storage 사용 시 |
| `PROD_DEVICE_ID` | SMS 프로브용 운영 기기 ID | SMS 프로브 모니터링 사용 시 |
| `PROD_DEVICE_SECRET` | SMS 프로브용 운영 기기 Secret | SMS 프로브 모니터링 사용 시 |
| `SMS_WEBHOOK_SECRET` | (레거시, 코드에서는 미사용) | ❌ |
| `CERT_P12_B64` | 공동인증서 P12 base64 (금융인증서 자동화용) | 금융인증서 사용 시 |
| `CERT_PASS` | 공동인증서 패스워드 | 금융인증서 사용 시 |
| `FINAUTH_PIN` | 금융인증서 서비스 PIN | 금융인증서 사용 시 |
| `OPENAI_API_KEY` / `GROQ_API_KEY` / `CEREBRAS_API_KEY` / `GEMINI_API_KEY` | AI API 키 | AI 기능 사용 시 |
| `GITHUB_TOKEN` | GitHub API 토큰 | CI/배포 자동화 시 |

### 4-D. 선택적 env var (코드 내 기본값 있음)

| 변수명 | 기본값 | 설명 |
|---|---|---|
| `NODE_ENV` | *(없음)* | `production` 설정 **필수** (미설정 시 웹훅 서명 검증·JWT 체크 우회됨) |
| `LOG_LEVEL` | `"info"` | pino 로그 레벨 |
| `SSH_TUNNEL_USER` | `"gateway"` | SSH 게이트웨이 사용자명 |
| `SSH_TUNNEL_LOCAL_PORT` | `"11080"` | 로컬 SOCKS5 포트 |
| `WEBHOOK_BASE_URL` | `"https://api.verify.me.kr"` | APK 빌드 시 webhook origin |
| `EMAIL_FROM_ADDRESS` | `"verify@mail.verify.me.kr"` | 이메일 발신 주소 (Remix 후 변경 필요) |
| `UPSTREAM_URL` | *(없음)* | api-proxy Worker가 포워딩할 Replit dev URL |
| `SMS_PROBE_ENABLED` | `"1"` (prod 자동 활성) | SMS 프로브 스케줄러 강제 활성 플래그 |

---

## 5. DB 스키마 개요

**단일 소스**: `lib/db/src/schema/`
`pnpm --filter @workspace/db run push` 로 반영.

**현재 상태 (2026-07-16 기준)**: 개발 DB ↔ 운영 DB 스키마 완전 일치 ✅

| 테이블 | 역할 |
|---|---|
| `users` | 사용자 계정 (email, passwordHash, name, company, planId, isAdmin, birthDate/phone/gender, naverId+6종, kakaoId+6종) |
| `api_keys` | API 키 (keyHash만 저장, prefix 16자, isActive, lastUsedAt) |
| `billing_plans` | 플랜 정의 (starter/growth/scale, 월정액, 포함 건수, 초과 단가) |
| `usage_logs` | 인증 요청 로그 (method, status, userId, apiKeyId) |
| `verification_sessions` | 인증 세션 상태 기계 (pending→awaiting_otp→verified/failed/expired) + portone_imp_uid |
| `password_reset_tokens` | 비밀번호 재설정 토큰 해시 (tokenHash, expiresAt, usedAt) |
| `sms_devices` | 기기별 SMS 수신기 자격증명 (label, secret, lastSeenAt, lastUsedAt, revokedAt) |
| `sms_probe_results` | SMS webhook 헬스체크 결과 (ok, detail, latencyMs, checkedAt) |
| `sms_send_jobs` | RCS/SMS 발송 큐 (recipient, message, requestId idempotency, status 상태기계, priority, claimExpiresAt, retryCount) |

### 운영 DB 데이터 현황 (2026-07-16 조회)

| 테이블 | 건수 |
|---|---|
| users | 19 |
| api_keys | 20 |
| verification_sessions | 302 |
| sms_devices | 4 |
| usage_logs | 106 |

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
| GET | `/v1/auth/naver/start` | 없음 | 네이버 로그인 authorize URL 리디렉션 |
| GET | `/v1/auth/naver/callback` | 없음 | 네이버 OAuth 콜백 → JWT 발급 |
| POST | `/v1/verify/naver/start` | JWT | 간편인증(네이버) 세션 생성 |
| GET | `/v1/verify/naver/callback` | 없음 | 간편인증(네이버) OAuth 콜백 |
| GET | `/v1/verify/naver/status/:sessionId` | JWT | 간편인증(네이버) 상태 폴링 |
| POST | `/v1/verify/naver-idverify/start` | JWT | 네이버 본인인증(전용 앱) — SSH 터널 필수 |
| GET | `/v1/verify/naver-idverify/status/:sessionId` | JWT | 네이버 본인인증 상태 폴링 |
| GET | `/v1/auth/kakao/start` | 없음 | 카카오 로그인 authorize URL 리디렉션 |
| GET | `/v1/auth/kakao/callback` | 없음 | 카카오 OAuth 콜백 → JWT 발급 |
| POST | `/v1/verify/kakao/start` | JWT | 간편인증(카카오) 세션 생성 |
| GET | `/v1/verify/kakao/callback` | 없음 | 간편인증(카카오) OAuth 콜백 |
| GET | `/v1/verify/kakao/status/:sessionId` | JWT | 간편인증(카카오) 상태 폴링 |
| POST | `/v1/verify/kakaopay/start` | JWT | 카카오페이 인증 세션 생성 + authorize URL |
| GET | `/v1/verify/kakaopay/callback` | 없음 | 카카오페이 OAuth 콜백 → CI 저장 |
| GET | `/v1/verify/kakaopay/status/:sessionId` | JWT | 카카오페이 상태 폴링 |
| GET/POST | `/v1/id-card/*` | API Key | 신분증 진위확인/OCR (9개 엔드포인트) |
| POST/GET | `/v1/driver-license/*` | API Key | 운전면허 진위확인 (3개 엔드포인트) |
| POST | `/v1/verify/danal/request` | API Key | 다날(PortOne V2) 세션 생성 |
| GET | `/v1/verify/danal/status/:sessionId` | API Key | 다날 상태 폴링 |
| GET | `/v1/verify/danal/config/:sessionId` | 공개 | 호스티드 페이지용 SDK 초기화값 |
| POST | `/v1/verify/danal/complete/:sessionId` | 공개 | PortOne API 재검증 후 세션 확정 |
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
| GET/GET | `/api/vnc`, `/vnc` | 없음 | noVNC 디버깅 뷰어 |
| POST | `/v1/sms/jobs/poll` | 기기 HMAC | RCS 발송 기기 pending job 수령 |
| POST | `/v1/sms/jobs/:id/result` | 기기 HMAC | RCS 발송 결과 보고 |
| POST | `/v1/admin/sms/queue` | API Key | 발송 작업 직접 등록 |
| POST | `/v1/admin/sms/webhook` | API Key | 외부 webhook 발송 요청 |
| GET | `/v1/admin/sms/daily-count` | API Key | 오늘 발송 건수 |
| GET | `/v1/admin/sms/jobs` | API Key | job 목록 조회 |
| POST | `/v1/device/push-trigger` | API Key | 기기에 즉시 poll 신호 |
| GET | `/v1/admin/sms/ws-devices` | API Key | WebSocket 연결 기기 목록 |
| WS | `/api/ws/sms-device` | 기기 인증 | WebSocket 발송 push 채널 |

<!-- router-count: 23 -->

> **주의**: `adminRouter` 이후에 등록된 라우트는 모두 Admin IP + Admin JWT 가드를 상속한다 (→ `api-router-admin-shadowing.md`).

---

## 7. 4가지 인증 흐름 상세

### 7-1. Carrier (통신사) 인증

```
클라이언트                   API 서버                    통신사 포털
    |-- POST carrier/request -> |-- Playwright 브라우저 시작 |
    |<-- {sessionId}            |-- 동의·개인정보·reCAPTCHA  |
    |-- POST carrier/confirm -> |-- OTP 입력 ------------> |
    |<-- {status: verified,     |-- DB: status=verified     |
    |     name, birthdate, ...} |                            |
```

- Playwright 세션 **인메모리** — 서버 재기동 시 pending 세션의 confirm 불가
- confirm은 **session.automation** 객체로 처리 (→ `carrier-confirm-automation.md`)
- LGU+: reCAPTCHA v3 Enterprise 행동 기반 — IP 우회 불가 (→ `lgu-recaptcha-wall.md`)
- KT/SKT: SSH 터널(Korean IP) → SOCKS5 → Chromium으로 reCAPTCHA 우회

### 7-2. SMS 역방향 인증

- 사용자가 OTP를 지정 번호로 발송 → Android 앱 수신 → HMAC 검증 → OTP 매칭
- HMAC 키는 `sms_devices.secret` (기기별) — 전역 환경변수 없음
- 실기기는 항상 prod URL로 webhook 전송 — dev 세션과 매칭 안 됨 (→ `sms-dev-prod-webhook-mismatch.md`)

### 7-3. Email 인증

- 사용자가 통신사 이메일(`@7.co.kr` 등)로 OTP 메일 발송
- Cloudflare Email Worker 수신 → `/v1/email/inbound` HMAC 검증 → OTP 매칭
- FROM_ADDRESS는 `EMAIL_FROM_ADDRESS` env var (기본값 `verify@mail.verify.me.kr`)

### 7-4. 다날 (PortOne V2) 본인인증

- **핵심 보안**: `identityVerificationId = "identity-verification-{sessionId}"` — 서버가 결정론적으로 유도, 클라이언트 값 미신뢰
- V1(아임포트) → V2 전환 완료 (→ `portone-v1-to-v2-switch.md`)
- 데스크톱: 팝업 resolve / 모바일: redirectUrl 복귀 — `verify-danal.tsx`가 두 경로 처리

---

## 8. Android 앱 (SMS 수신 + RCS 발송)

### 8-1. SMS 수신 앱 (순수 Java, `apk-src/`)

| 항목 | 내용 |
|---|---|
| Min SDK | API 26 (Android 8.0) |
| 패키지명 | `kr.verifyme.smsreceiver` |
| 서명 | debug.keystore (사이드로드용) |
| 빌드 | `./artifacts/sms-receiver/apk-src/build-apk.sh` |
| URL 치환 | `$WEBHOOK_BASE_URL`로 sed 치환 (기본 `https://api.verify.me.kr`) |

주의사항:
- `build-apk.sh`에 `__WEBHOOK*` 플레이스홀더 잔존 시 빌드 실패
- 사이드로드 앱 SMS 권한 재요청 루프(ANR) — 1회만 요청 후 설정으로 유도 (→ `android-restricted-sms-anr.md`)

### 8-2. RCS 발송 앱 (Kotlin + Gradle, `app/`)

| 항목 | 내용 |
|---|---|
| Min SDK | API 28 (Android 8.0) |
| 패키지명 | `kr.verifyme.rcssender` |
| AGP | 8.3.2 / Gradle 8.6 |
| **핵심 설정** | `aaptOptions { noCompress("xml") }` **필수** — 미설정 시 AndroidManifest.xml이 DEFLATED로 패키징되어 `INSTALL_PARSE_FAILED_UNEXPECTED_EXCEPTION` 발생 |
| 빌드 | Gradle 8.6 + Android SDK (Replit 세션마다 `/tmp/`에 재설치 필요) |
| APK 출력 | `artifacts/rcs-sender/app/build/outputs/apk/debug/app-debug.apk` |

**빌드 방법** (Replit 세션 초기화 후):
```bash
# Android SDK 설치 (매 세션 필요)
mkdir -p /tmp/android-sdk && wget -q ... # 스크립트 참고

# Gradle 빌드
cd artifacts/rcs-sender && /tmp/gd/bin/gradle assembleDebug
```

**인스톨 실패 원인 기록**: AGP 8.3.2 버그로 `AndroidManifest.xml`이 ZIP 내 DEFLATED(78% 압축) 저장 → Android 설치관리자가 mmap 읽기 불가 → `INSTALL_PARSE_FAILED_UNEXPECTED_EXCEPTION`. `aaptOptions { noCompress("xml") }` 추가로 해결.

---

## 9. 프록시/CAPTCHA 아키텍처

```
API 서버
  └── browser-pool.ts (Playwright 브라우저 풀)
        ├── SSH dynamic-forward (최우선: USE_SSH_TUNNEL=1)
        │     SSH_GATEWAY_KEY_B64 → ed25519 키 파일(tmpdir/0600)
        │     ssh -N -D 127.0.0.1:11080 gateway@SSH_TUNNEL_HOST2(또는 HOST)
        │     → 로컬 unauthenticated SOCKS5 :11080
        │     → 모든 트래픽(Google reCAPTCHA 포함) KR IP 출구
        │
        └── SOCKS5 폴백 (SSH 미설정 시)
              SOCKS5_PROXY_URL=socks5://user:pass@host:port
              ⚠️ Chromium은 SOCKS5 인증 불가 → proxy-chain HTTP 포워더 경유 필요
              ⚠️ Google/gstatic/recaptcha.net 터널 불가 → reCAPTCHA 실패

CAPTCHA 해결 우선순위 (실제 코드 기준):
  AZCaptcha(1순위) → CapSolver → CapMonster → 2captcha
  ※ 주석에 쓰인 "우선순위"와 코드 내 실제 순서가 다를 수 있음 주의

LGU+ 상황:
  reCAPTCHA v3 Enterprise (행동 기반 점수) → IP/프록시 우회 무의미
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

### ⚠️ Remix 시 보안 주의사항

`.replit` `[userenv.shared]`에 다음 민감 정보가 **평문으로 저장**됨 — Remix 시 fork 사용자에게 노출됨:

- `SSH_GATEWAY_KEY_B64` — SSH 개인키 (base64)
- `FINAUTH_PHONE` / `FINAUTH_BIRTHDATE` / `FINAUTH_NAME` — 실제 개인 PII

**권장 조치**: Remix 전 이 값들을 `.replit`에서 삭제하고 Replit Secrets로 이동할 것.

### 알려진 취약점 (CODE_REVIEW.md 요약)

| 심각도 | 내용 |
|---|---|
| 🔴 Critical | `JWT_SECRET` dev 폴백 하드코딩 — `NODE_ENV=production` 미설정 시 JWT 위조 가능 |
| 🔴 Critical | `NODE_ENV !== "production"` 이면 SMS/Email 웹훅 서명 검증 완전 스킵 |
| 🟠 High | Carrier 세션 인메모리 — 서버 재기동 시 진행 중 세션 소실 |
| 🟠 High | 할당량 체크 race condition (SELECT → 처리 → INSERT 비원자적) |
| 🟠 High | Playwright 브라우저 경로 Nix Store 하드코딩 — 환경 변경 시 깨짐 |
| 🟡 Medium | SMS OTP 정규식 — 앞 6자리 숫자 오매칭 가능 |
| 🟡 Medium | 상인(merchant) 웹훅 발신 시 서명 헤더 없음 |

---

## 11. 하드코딩된 값 목록

| 값 | 위치 | 상태 |
|---|---|---|
| `"verifyme-dev-secret-DO-NOT-USE-IN-PROD"` | `lib/jwt.ts` | ⚠️ dev 폴백 — prod에서는 `JWT_SECRET` 필수 |
| JWT 만료 `"7d"` | `lib/jwt.ts` | 변경 시 코드 수정 |
| 관리자 위장 토큰 만료 `"2h"` | `routes/admin.ts` | 변경 시 코드 수정 |
| `"verify@mail.verify.me.kr"` | `lib/email.ts` | `EMAIL_FROM_ADDRESS` env var로 오버라이드 가능 |
| `admin.verify.me.kr` | `admin-web/src/components/layout.tsx`, `login.tsx` | UI 텍스트만, 기능 영향 없음 |
| `https://api.verify.me.kr` | `apk-src/build-apk.sh`, Java 소스 | `$WEBHOOK_BASE_URL`로 치환 |
| SSH tunnel user `"gateway"` | `lib/ssh-tunnel.ts` | `SSH_TUNNEL_USER`로 오버라이드 가능 |
| SSH tunnel local port `11080` | `lib/ssh-tunnel.ts` | `SSH_TUNNEL_LOCAL_PORT`로 오버라이드 가능 |
| LGU+ reCAPTCHA siteKey | carrier 자동화 파일 | 통신사 변경 시 갱신 필요 |

---

## 12. Remix 후 즉시 해야 할 작업 순서

```bash
# ── STEP 1: 보안 조치 ────────────────────────────────────────────
# 아래 민감 정보를 .replit에서 삭제하고 Replit Secrets에 재등록:
#   SSH_GATEWAY_KEY_B64, FINAUTH_PHONE, FINAUTH_BIRTHDATE, FINAUTH_NAME

# ── STEP 2: 필수 Secrets 등록 ────────────────────────────────────
# Replit Secrets 탭에서:
#   JWT_SECRET         (32자 이상 랜덤 문자열)
#   SESSION_SECRET     (32자 이상 랜덤 문자열)
#   EMAIL_INBOUND_SECRET
#   RESEND_API_KEY
#   NODE_ENV=production (⚠️ 이것 없으면 웹훅 서명 검증이 스킵됨)

# ── STEP 3: DB 스키마 push ────────────────────────────────────────
pnpm --filter @workspace/db run push

# ── STEP 4: 관리자 계정 승격 ─────────────────────────────────────
# 회원가입 후 DB에서 직접:
# UPDATE users SET is_admin = true WHERE email = 'your@email.com';

# ── STEP 5: IP 화이트리스트 업데이트 ─────────────────────────────
# .replit [userenv.shared] ADMIN_ALLOWED_IP = "새 IP 주소"

# ── STEP 6: Cloudflare Workers 설정 (사용 시) ─────────────────────
# api-proxy: wrangler secret put UPSTREAM_URL
#   → 값: https://<새 repl-id>.<region>.replit.dev
# email-receiver: wrangler secret put INBOUND_SECRET --env production
#   → 값: EMAIL_INBOUND_SECRET 와 동일

# ── STEP 7: Carrier 인증 설정 (사용 시) ──────────────────────────
# SSH 터널:
#   SSH_GATEWAY_KEY_B64 (Secrets), SSH_TUNNEL_HOST2 (Secrets)
# CAPTCHA 서비스:
#   AZCAPTCHA_API_KEY (Secrets) ← 코드상 실제 1순위

# ── STEP 8: OAuth 설정 (사용 시) ─────────────────────────────────
# 카카오: KAKAO_CLIENT_ID, KAKAO_CLIENT_SECRET (Secrets)
#   콘솔에서 redirect_uri 도메인 업데이트 필요
#   → 카카오는 dev preview 도메인도 등록 가능
#   → 네이버는 운영 도메인만 허용 (→ oauth-testing-needs-prod-domain.md)
# 네이버: NAVER_CLIENT_ID, NAVER_CLIENT_SECRET (Secrets)
# KakaoPay: KAKAOPAY_CLIENT_SECRET, KAKAOPAY_AUTHORIZE_URL (Secrets)

# ── STEP 9: SMS 수신기 APK 빌드 ──────────────────────────────────
WEBHOOK_BASE_URL=https://api.새도메인.com \
  ./artifacts/sms-receiver/apk-src/build-apk.sh
# 관리자 콘솔에서 SMS 기기 등록 → secret 발급 → 앱에 입력

# ── STEP 10: 배포 후 확인 ─────────────────────────────────────────
# GET https://api.새도메인.com/healthz → 200 OK
# NODE_ENV=production 미설정 시 JWT 취약 상태 — 반드시 확인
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
| SMS 수신기 APK 빌드 | `WEBHOOK_BASE_URL=... ./artifacts/sms-receiver/apk-src/build-apk.sh` |
| RCS 발송기 APK 빌드 | Gradle 8.6 + Android SDK (Replit 세션마다 /tmp/ 재설치) |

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
| 이메일 발송 | `artifacts/api-server/src/lib/email.ts` |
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
| 네이버 로그인 라우트 | `artifacts/api-server/src/routes/naver-auth.ts` |
| 네이버 간편인증 라우트 | `artifacts/api-server/src/routes/naver.ts` |
| 네이버 본인인증(전용) 라우트 | `artifacts/api-server/src/routes/naver-idverify.ts` |
| 카카오 로그인 라우트 | `artifacts/api-server/src/routes/kakao-auth.ts` |
| 카카오 간편인증 라우트 | `artifacts/api-server/src/routes/kakao.ts` |
| KakaoPay 인증 라우트 | `artifacts/api-server/src/routes/kakaopay-verify.ts` |
| APK 다운로드 라우트 | `artifacts/api-server/src/routes/apk.ts` |
| 신분증 진위확인 라우트 | `artifacts/api-server/src/routes/id-card.ts` |
| 운전면허 진위확인 라우트 | `artifacts/api-server/src/routes/driver-license.ts` |
| 다날(PortOne V2) 라우트 | `artifacts/api-server/src/routes/danal.ts` |
| PortOne V2 클라이언트 | `artifacts/api-server/src/lib/portone.ts` |
| 다날 호스티드 페이지 | `artifacts/verifyme-web/src/pages/verify-danal.tsx` |
| 통합 인증 패널 | `artifacts/verifyme-web/src/components/unified-verify-panel.tsx` |
| RCS 발송 앱 | `artifacts/rcs-sender/app/` (Kotlin + Gradle) |
| RCS 빌드 설정 | `artifacts/rcs-sender/app/build.gradle.kts` |

---

## 15. 최근 작업 이력 (2026-07-16 기준)

| 날짜 | 작업 내용 |
|---|---|
| 2026-07-16 | rcs-sender Kotlin APK 첫 빌드 — `INSTALL_PARSE_FAILED_UNEXPECTED_EXCEPTION` 원인 분석: AGP 8.3.2가 AndroidManifest.xml을 DEFLATED 저장 → STORED 강제 `aaptOptions { noCompress("xml") }` 추가로 해결 |
| 2026-07-16 | `lib/email.ts` FROM_ADDRESS 하드코딩 → `EMAIL_FROM_ADDRESS` env var로 변경 |
| 2026-07-16 | rcs-build 임시 워크플로 제거 (빌드 완료 후 정리) |
| 2026-07-16 | 개발/운영 DB 스키마 동기화 확인 (9테이블 완전 일치) |
| ~2026-07 | KakaoPay OAuth 로그인 구현 (별도 authorize URL, CI 저장) |
| ~2026-07 | PortOne V1 → V2(다날 본인인증) 전환 |
| ~2026-07 | 네이버 본인인증(전용 앱) SSH 터널 경유 서버-서버 API 구현 |
| ~2026-07 | SMS 발송 큐(sms_send_jobs) + RCS 발송 WebSocket push 채널 |

---

## 16. 미결 Draft 태스크 목록

| 태스크 | 영역 |
|---|---|
| Prevent OTP confirmation from silently succeeding when KT page structure changes | Carrier 자동화 |
| Make sure simultaneous email verifications can't hijack each other | Email 인증 |
| Make sure the carrier failure message always names the right portal after a page reload | Carrier UX |
| Give the confirm endpoint a consistent error code for every failure type | API 품질 |
| Make sure a phone that reboots resumes sending heartbeats without operator action | Android 앱 |
| Show each phone's heartbeat age on the admin dashboard at a glance | Admin UI |
| Alert the operator when a device stops heartbeating, not just when the probe fails | 모니터링 |
| Confirm the startup alert warning actually appears in production logs | 모니터링 |
| Make sure an alert email is actually sent end-to-end when a real probe failure happens | 모니터링 |
| Prevent probe alert retries from piling up if Resend is down for multiple cycles | 모니터링 |
| Prevent the api-proxy Worker from silently forwarding to an empty upstream | Workers |
| Confirm the SMS Receiver APK can be rebuilt from scratch on a fresh Remix | APK 빌드 |

---

## 17. `.agents/memory/` 파일 목록 및 요약

| 파일 | 요약 |
|---|---|
| `MEMORY.md` | 인덱스 파일 — 모든 토픽 파일의 one-line 포인터 목록 |
| `orval-codegen-fix.md` | 코드젠 후 `lib/api-zod/src/index.ts` 중복 export 패치 필요 (TS2308 방지) |
| `api-router-admin-shadowing.md` | `adminRouter` 이후 라우트는 Admin IP+JWT 가드 상속 |
| `sms-receiver-apk-build.md` | 순수 Java APK; API-34 FGS specialUse/property는 Android <12 설치 실패 |
| `prod-routing-api-server.md` | dev URL만 SMS webhook 도달; api.verify.me.kr는 웹 SPA 반환 |
| `lgu-recaptcha-wall.md` | LGU+ reCAPTCHA v3 행동 기반 — IP/프록시 우회 불가 |
| `kt-recaptcha-proxy-bypass.md` | SOCKS5는 Google reCAPTCHA 터널 불가 |
| `chromium-socks5-auth.md` | Chromium SOCKS5 인증 불가 → proxy-chain HTTP 포워더 필요 |
| `kt-portal-dom.md` | KT 포털 실제 DOM 구조 |
| `kt-agreement-button.md` | KT 동의 버튼은 `<button aria-checked>` — checkbox 아님 |
| `skt-mpost-dom.md` | SKT mpost 전체동의 ID는 `certAllCheck1`; CAPTCHA input 중복 ID |
| `carrier-confirm-automation.md` | confirm은 session.automation 기준 처리 |
| `android-restricted-sms-anr.md` | 사이드로드 앱 ANR — 1회만 권한 요청 후 설정 유도 |
| `sms-webhook-per-device-secret.md` | webhook은 기기별 secret; 전역 환경변수 폐지 |
| `sms-forwarding-verify-harness.md` | `__WEBHOOK*` 플레이스홀더 잔존 시 빌드 실패 |
| `sms-forwarding-probe-monitoring.md` | in-process 스케줄러 prod webhook 프로브 + 전환 알림 |
| `db-project-ref-stale-dist.md` | `tsc --noEmit` phantom 오류 → `tsc --build` 로 해결 |
| `yeskey-pin-keypad.md` | 이미지 키패드 OCR + 지문 캐시 |
| `finauth-form-render-timing.md` | 금융인증서 폼 직접 렌더, SOCKS5 경유 ~12s |
| `browser-standalone-test-harness.md` | tsx foreground + pkill 브래킷 트릭 + temp profile |
| `api-server-autoscale.md` | IS_PROD 플래그로 Xvfb 건너뜀 + headless 강제 |
| `anysign-safedriving-flow.md` | ANYSIGN safedriving.or.kr 공동인증서 흐름 |
| `safedriving-dl-modal-and-outage.md` | 모달 클릭 가로채기 + 네비게이션 타이밍 주의 |
| `xkp-direct-text-entry.md` | 이미지 키패드라도 fill() 먼저 시도 |
| `secrets-userenv-migration.md` | Secrets → .replit userenv 이전 시 코드 변경 없음 |
| `api-server-dev-build-once.md` | tsx 격리테스트 성공해도 워크플로 재시작 없이 dist에 미반영 |
| `captcha-ocr-digit-stripping-bug.md` | `\D` 필터로 영문자 삭제 — 영숫자 혼합 CAPTCHA 잘림 |
| `code-execution-sandbox-node-quirks.md` | process.env/패키지 import 제약 |
| `naver-idverify-profile-scope.md` | 이름/휴대폰/생년은 앱 단위 스코프 |
| `oauth-testing-needs-prod-domain.md` | 네이버 OAuth는 운영 도메인만 redirect_uri 허용 |
| `toss-login-appintoss.md` | 카카오/네이버식 웹 리다이렉트 불가 (미니앱 전용) |
| `sms-dev-prod-webhook-mismatch.md` | 실기기는 prod webhook → dev 세션 매칭 불가 |
| `naver-idverify-real-api-live.md` | 터널 명시적 활성화 필요; 라우트 파일마다 /v1 prefix 상이 |
| `ssh-gateway-config.md` | SSH 게이트웨이 설정 (HOST2 우선, 포트 65122) |
| `kakao-oauth-dev-domain.md` | 카카오는 dev preview 도메인 redirect_uri 등록 가능 |
| `oauth-popup-done-page.md` | OAuth popup done-page 패턴 (XSS/open-redirect 주의) |
| `portone-v1-to-v2-switch.md` | PortOne V2 전환; identityVerificationId 서버가 결정론적 유도 |
| `kakao-qr-login-no-force-param.md` | QR 로그인 기본화 파라미터 없음 — 배너로 안내 |
| `kakaopay-login-oauth.md` | KakaoPay 로그인 아키텍처 (카카오 로그인과 완전히 별개) |
