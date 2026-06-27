# Verifyme.kr — 토큰 전략 요약

> 이 문서는 개발 시 참고하는 인증/세션 토큰 전략 단일 소스입니다.  
> 변경 시 반드시 이 문서도 함께 업데이트하세요.

---

## 1. 토큰 종류 한눈에 보기

| 종류 | 목적 | 생성 위치 | 검증 위치 | 클라이언트 저장 | 만료 |
|---|---|---|---|---|---|
| **JWT (사용자)** | 웹 대시보드 로그인 | `routes/auth.ts` | `requireJwt.ts` | `localStorage` (`verifyme_token`) | 7일 |
| **JWT (관리자 위장)** | 관리자의 사용자 위장 로그인 | `routes/admin.ts` | `requireJwt.ts` | 관리자 앱에서 1회 사용 | 2시간 |
| **API Key** | 개발자 프로그래밍 접근 | `routes/keys.ts` | `requireApiKey.ts` | 개발자 앱 설정 (1회 노출) | 만료 없음 (수동 비활성화) |
| **Verification Session** | 단일 본인인증 시도 | `routes/verify.ts` | `routes/verify.ts` | 클라이언트 메모리/상태 | 5–10분 |
| **HMAC 서명** | 내부 웹훅 보호 | Android 앱 / CF Worker | `routes/sms.ts`, `routes/email.ts` | 헤더 (`X-Webhook-Signature`) | 1회성 |

---

## 2. JWT (JSON Web Token)

### 구조
```
Header.Payload.Signature
Payload: { userId, email, iat, exp }
관리자 위장 추가: { ..., impersonatedBy: "admin@example.com" }
```

### 생성
- **엔드포인트**: `POST /api/auth/login`, `POST /api/auth/signup`
- **함수**: `signToken(payload)` → `lib/jwt.ts`
- **비밀키**: 환경변수 `JWT_SECRET` (미설정 시 dev fallback, **프로덕션 필수**)
- **알고리즘**: `jsonwebtoken` 기본값 (HS256)
- **만료**: `7d` (하드코딩 — 변경 시 `jwt.ts` 수정)

### 검증
- **미들웨어**: `requireJwt.ts` → `verifyToken(token)`
- **헤더 형식**: `Authorization: Bearer <token>`
- **실패 시**: `401 Unauthorized`

### 클라이언트 저장
| 앱 | localStorage 키 |
|---|---|
| verifyme-web (사용자) | `verifyme_token` |
| admin-web (관리자) | `admin_verifyme_token` |

### Admin Bypass (requireApiKey 내)
- API Key 없이 `Authorization: Bearer <JWT>` + `isAdmin=true` 이면 할당량 없이 통과
- API Key ID가 없으므로 `req.apiKeyId` = `undefined`

### ⚠️ 주의사항
- JWT는 **stateless** — 로그아웃 시 서버 측 무효화 없음 (블랙리스트 미구현)
- 비밀키 교체 시 기존 토큰 전부 무효화됨
- 위장 토큰(`impersonatedBy`)은 `requireJwt.ts`가 특별 검사하지 않으므로 앱 레이어에서 배너 표시만 함

---

## 3. API Key

### 형식
```
vm_live_<48자 hex>
예: vm_live_a1b2c3d4e5f6...
```

### 생성 (`routes/keys.ts`)
1. `crypto.randomBytes(24).toString('hex')` → 48자 hex
2. **원문**은 응답에서 1회만 반환 (DB에 저장 안 함)
3. DB에는 `prefix` (앞 16자) + `keyHash` (SHA-256 해시) 저장
4. `api_keys` 테이블: `id`, `userId`, `prefix`, `keyHash`, `isActive`, `lastUsedAt`

### 검증 (`requireApiKey.ts`)
```
X-API-Key: vm_live_xxxxx
→ SHA-256(rawKey) == api_keys.keyHash 비교
→ isActive=true 확인
→ 사용자 planId 조회 → 할당량 체크
→ lastUsedAt 업데이트
```

### 할당량 체크 (carrier 메서드만)
| 플랜 | 월 포함 건수 | 초과 단가 |
|---|---|---|
| starter | 220건 | 60원/건 |
| growth | 450건 | 55원/건 |
| scale | 700건 | 50원/건 |

- SMS, Email 인증은 **할당량 없음**
- 하드 캡 = `includedRequests × 5` → 초과 시 `429` 반환
- 할당량 차단은 소프트 → **race condition 존재** (동시 요청 시 초과 가능)

### ⚠️ 주의사항
- API 키 원문 분실 시 재발급 필요 (해시만 저장)
- DB는 hash 비교 → 타이밍 공격에 이론상 취약하나 SHA-256 hash 비교라 위험도 낮음
- `keyHash` 인덱스 미설정 시 대용량 키 테이블에서 성능 저하 가능

---

## 4. Verification Session (인증 세션)

### 생명주기
```
POST /v1/verify/{method}/request
  → DB: verification_sessions 레코드 생성
  → 응답: { sessionId (UUID), ... }

[사용자 행동: OTP 입력 / 문자 발송 / 이메일 발송]

POST /v1/verify/{method}/confirm  (carrier)
GET  /v1/verify/sms/status/:id    (sms 폴링)
POST /v1/sms/webhook              (Android → 서버)
POST /v1/email/webhook            (CF Worker → 서버)
  → DB: status = "verified", verifiedAt 업데이트
```

### Session 상태
```
pending → awaiting_otp → verified
                       → failed
       → expired (expiresAt 초과 시)
```

### TTL
| 메서드 | 만료 시간 |
|---|---|
| carrier | 5분 (`routes/verify.ts`) |
| sms | 10분 (`routes/sms.ts`) |
| email | 10분 (`routes/email.ts`) |

### 메타데이터 (`metadata` 컬럼, JSON 문자열)
- carrier: `{ otp }` → confirmed 후 `{ otp, verifiedFrom }` 또는 통신사 응답
- sms: `{ otp }` → `{ otp, verifiedFrom: 정규화된발신번호 }`
- email: `{ code }` → `{ code, senderEmail, carrier, phone }`

### ⚠️ 주의사항
- **carrier 세션은 인메모리 브라우저 세션에 의존** — 서버 재기동 시 `confirm` 실패
- 동일 발신번호 + OTP 중복 매칭 방지: `WHERE status=pending` 원자적 재확인
- `sessionId` 소유권 체크 (`session.userId === req.apiUserId`) 로 타인 세션 조회 차단

---

## 5. HMAC 서명 (내부 웹훅)

### 적용 대상
- `POST /v1/sms/webhook` — Android SMS Receiver 앱
- `POST /v1/email/webhook` — Cloudflare Email Worker

### 서명 생성 (발신 측)
```
signature = "sha256=" + HMAC-SHA256(secret, rawBodyString)
헤더: X-Webhook-Signature: sha256=<hex>
```

### 서명 검증 (수신 측, `sms.ts` / `email.ts`)
```
1. rawBody는 Express verify 콜백으로 byte-exact 보존 (req.rawBody)
2. 기대값 = "sha256=" + HMAC-SHA256(secret, rawBody)
3. crypto.timingSafeEqual(received, expected)
4. 실패 시 401 반환
```

### 환경변수
| 웹훅 | 비밀키 변수 |
|---|---|
| SMS | `SMS_WEBHOOK_SECRET` |
| Email | `EMAIL_INBOUND_SECRET` |

### ⚠️ 주의사항
- **`NODE_ENV !== "production"` 일 때 비밀키 미설정 시 검증 스킵** — dev 서버가 외부 노출되면 스푸핑 가능
- Cloudflare Worker에도 동일 비밀키를 환경변수로 등록해야 함

---

## 6. 토큰별 요약 — 개발 체크리스트

### 신규 엔드포인트 추가 시

```
인증 필요?
  ├─ 사용자 웹 → requireJwt 미들웨어 적용
  ├─ 개발자 API → requireApiKey("carrier"|"sms"|"email") 적용
  ├─ 관리자 → requireAdminIp + requireAdmin 적용
  └─ 내부 웹훅 → HMAC 서명 검증 로직 추가
```

### 프로덕션 배포 체크리스트

- [ ] `JWT_SECRET` 32자 이상 랜덤 값으로 설정
- [ ] `DATABASE_URL` 설정
- [ ] `SMS_WEBHOOK_SECRET` 설정 (Android 앱과 일치)
- [ ] `EMAIL_INBOUND_SECRET` 설정 (Cloudflare Worker와 일치)
- [ ] `ADMIN_ALLOWED_IP` 설정
- [ ] `NODE_ENV=production` 설정
- [ ] carrier 인증 사용 시 `CAPSOLVER_API_KEY` 또는 `TWOCAPTCHA_API_KEY` 설정
- [ ] 프록시 사용 시 `SOCKS5_PROXY_URL` 설정

---

## 7. 키 파일 위치

| 역할 | 파일 |
|---|---|
| JWT 서명/검증 | `artifacts/api-server/src/lib/jwt.ts` |
| JWT 검증 미들웨어 | `artifacts/api-server/src/middlewares/requireJwt.ts` |
| API Key 검증 미들웨어 | `artifacts/api-server/src/middlewares/requireApiKey.ts` |
| API Key CRUD | `artifacts/api-server/src/routes/keys.ts` |
| 인증 세션 로직 | `artifacts/api-server/src/routes/verify.ts` |
| SMS 웹훅 + HMAC | `artifacts/api-server/src/routes/sms.ts` |
| Email 웹훅 + HMAC | `artifacts/api-server/src/routes/email.ts` |
| 관리자 위장 토큰 | `artifacts/api-server/src/routes/admin.ts` |
| DB 스키마 | `lib/db/src/schema/` |
