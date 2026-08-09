# Verifyme.kr — 한국 통신사 본인인증 서비스

한국 3대 통신사(SKT, KT, LGU+)를 통해 사용자 신원을 API로 검증하는 서비스.  
개발자는 API 키 하나로 통신사 본인인증(carrier), SMS 역방향 인증(sms), 이메일 인증(email) 을 호출한다.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — API 서버 실행 (port 5000)
- `pnpm run typecheck` — 전체 타입체크
- `pnpm run build` — 타입체크 + 전체 빌드
- `pnpm --filter @workspace/api-spec run codegen` — OpenAPI spec → hooks/Zod 스키마 재생성
- `pnpm --filter @workspace/db run push` — DB 스키마 push (개발 전용)

## 필수 환경변수

| 변수명 | 설명 | 필수 |
|---|---|---|
| `DATABASE_URL` | PostgreSQL 연결 문자열 | ✅ 필수 |
| `JWT_SECRET` | JWT 서명 비밀키 (32자 이상 권장) | ✅ 필수 |
| ~~`SMS_WEBHOOK_SECRET`~~ | (폐지됨) 전역 HMAC 키 → 기기별 secret(`sms_devices` 테이블)으로 대체. admin 콘솔 SMS Receiver 페이지에서 기기 등록 후 발급 | ❌ 미사용 |
| `EMAIL_INBOUND_SECRET` | Cloudflare Worker → 서버 HMAC 검증 키 | ✅ 필수 |
| `ADMIN_ALLOWED_IP` | 관리자 API 허용 IP (콤마 구분). **운영 환경 필수** — 미설정 시 모든 어드민 요청을 차단(fail-closed). | ✅ 필수 (운영) |
| `CAPSOLVER_API_KEY` | 캡챠 해결 서비스 키 (carrier 인증에 필요) | 상황별 |
| `SOCKS5_PROXY_URL` | 통신사 우회 프록시 (`socks5://user:pass@host:port`) | 상황별 |
| `SSH_GATEWAY_KEY_B64` | SSH 터널용 개인키 (base64 인코딩) | 상황별 |
| `LOG_LEVEL` | 로그 레벨 (기본 `info`) | 선택 |
| `SSH_TUNNEL_HOST` | SSH 터널 게이트웨이 호스트 (필수 — 미설정 시 터널 비활성) | 상황별 |
| `SSH_TUNNEL_PORT` | SSH 터널 게이트웨이 포트 (기본값: `22`) | 상황별 |
| `WEBHOOK_BASE_URL` | Android APK 빌드 시 기본 webhook origin (build-apk.sh 전용, 기본값: `https://api.verify.me.kr`) | 선택 |
| `EXPO_PUBLIC_API_BASE_URL` | SMS Receiver Expo 앱 기본 서버 URL (기본값: `https://api.verify.me.kr`) | 선택 |
| `UPSTREAM_URL` | api-proxy Cloudflare Worker가 포워딩할 Replit dev 도메인 origin | Workers 사용 시 필수 |

## Stack

- **언어**: TypeScript (Node.js 24)
- **API 서버**: Express 5 + Zod 검증
- **DB**: PostgreSQL + Drizzle ORM
- **자동화**: Playwright + playwright-stealth (통신사 포털 브라우저 조작)
- **프론트엔드**: React + Vite + Tailwind CSS + Radix UI + TanStack Query
- **모바일**: Expo (Android, SMS 수신 전용)
- **엣지**: Cloudflare Email Worker (이메일 인증)
- **API 계약**: OpenAPI YAML → Orval 코드젠

## Where things live

```
artifacts/
  api-server/      Express API 서버 (본인인증 핵심 로직)
  verifyme-web/    고객용 대시보드 (API 키 발급, 사용 내역)
  admin-web/       관리자 콘솔
  sms-receiver/    Android SMS 수신 앱 (Expo)
workers/
  email-receiver/  Cloudflare Email Worker
lib/
  db/              Drizzle 스키마 + DB 클라이언트 (단일 소스)
  api-spec/        OpenAPI YAML (API 계약 단일 소스)
  api-client-react/ Orval 생성 React 훅
  api-zod/         Orval 생성 Zod 스키마
```

## Architecture decisions

- API 키는 SHA-256 해시만 DB에 저장 — 원문은 발급 시 1회만 노출
- 통신사 Playwright 세션은 인메모리 — 서버 재기동 시 `/request` 후 세션 소실됨
- SMS/이메일 웹훅은 HMAC-SHA256 서명으로 보호 — dev 환경에선 미설정 시 스킵
- JWT는 stateless 7일 만료 — 리프레시 토큰 없음 (관리자 위장토큰은 2시간)
- 할당량 초과 차단은 소프트 캡(included × 5) 방식 — DB 업데이트 race condition 존재

## Product

1. **Carrier 인증**: Playwright로 통신사 포털 자동화 → OTP 교환 → 이름/생년월일/성별 반환
2. **SMS 역방향**: 사용자가 지정 번호로 OTP 문자 발송 → Android 앱이 수신 → 웹훅으로 매칭
3. **Email 인증**: 통신사 전용 이메일(`@7.co.kr` 등) 발신 → Cloudflare Worker 수신 → 매칭

## User preferences

- 모든 채팅 응답·진행 상황 메시지는 한국어로 작성한다 (Always communicate with the user in Korean — chat replies and progress messages).

## Gotchas

- Orval 코드젠 후 `lib/api-zod/src/index.ts` 중복 export 패치 필요 (→ `.agents/memory/orval-codegen-fix.md` 참조)
- LGU+ 인증은 reCAPTCHA v3(행동 기반)으로 차단됨 — IP/프록시 우회 불가
- KT 포털 통신사 확인 세션(`confirm`)은 session.automation 기준으로 처리 (→ carrier-confirm-automation.md)
- Chromium SOCKS5 인증 불가 → local proxy-chain HTTP 포워더 경유 필요
- Playwright 브라우저 경로가 Nix store 하드코딩 — 환경 변경 시 깨짐

## Pointers

- 토큰 절약 요약: `PROJECT_SUMMARY.md` (Remix 후 AI 에이전트 온보딩용 전체 요약)
- DB 스키마 단일 소스: `lib/db/src/schema/`
- API 계약 단일 소스: `lib/api-spec/openapi.yaml`
- 토큰 전략 전체 요약: `TOKEN_STRATEGY.md`
- 코드 점검 이슈 목록: `CODE_REVIEW.md`
