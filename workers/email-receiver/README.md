# Verifyme.kr — Cloudflare Email Receiver Worker

## 개요

한국 통신사 이메일(MMS-to-Email) 기반 본인인증을 위한 Cloudflare Email Worker입니다.

### 동작 방식

1. 고객 앱이 `POST /api/v1/verify/email/request`를 호출해 세션을 생성합니다.
2. 서버가 `verify-{8hex}@verifyme.kr` 형태의 수신 이메일 주소를 반환합니다.
3. 사용자가 통신사 이메일 앱에서 해당 주소로 이메일을 발송합니다.
   - SK: `01012345678@7.co.kr` → `verify-a3f9x2k1@verifyme.kr`
   - LG: `01012345678@mmsmail.uplus.co.kr`
   - KT: `01012345678@ktfmms.magicn.com`
4. Cloudflare Email Routing이 이메일을 수신하고 이 Worker를 실행합니다.
5. Worker가 발신 주소에서 전화번호·통신사를 추출하고, 수신 주소에서 세션코드를 추출합니다.
6. Worker가 HMAC-SHA256 서명과 함께 백엔드 서버로 POST합니다.
7. 서버가 세션을 verified 처리합니다.

---

## Cloudflare 설정 절차

### 1. Cloudflare Email Routing 활성화

1. [Cloudflare 대시보드](https://dash.cloudflare.com) → 도메인 선택 → **Email** → **Email Routing**
2. **Enable Email Routing** 클릭
3. Cloudflare가 추가하라고 안내하는 MX·SPF 레코드를 DNS에 추가합니다:
   ```
   MX  verifyme.kr  route1.mx.cloudflare.net  10
   MX  verifyme.kr  route2.mx.cloudflare.net  20
   MX  verifyme.kr  route3.mx.cloudflare.net  50
   TXT verifyme.kr  "v=spf1 include:_spf.mx.cloudflare.net ~all"
   ```

### 2. Catch-All 라우팅 설정

1. Email Routing → **Routing rules** → **Catch-all address**
2. Action: **Send to Worker**
3. Worker: `verifyme-email-receiver` (아래 배포 후 선택)

> **Tip**: `verify-*@verifyme.kr` 만 Worker로 전달하고 싶다면 Routing rule에
> `verify-*` 패턴을 사용하거나 catch-all을 Worker로 설정합니다.

### 3. Worker 배포

```bash
# 의존성 설치
pnpm install

# 환경변수 설정 (비밀값은 wrangler secret으로 관리)
wrangler secret put INBOUND_SECRET --env production
# 입력값: 서버의 EMAIL_INBOUND_SECRET 환경변수와 동일한 값

# 프로덕션 배포
pnpm deploy
```

### 4. 서버 환경변수 설정

백엔드 서버에 다음 환경변수를 설정합니다:

| 변수명 | 설명 | 예시 |
|--------|------|------|
| `EMAIL_INBOUND_SECRET` | Worker ↔ 서버 간 HMAC 서명 시크릿 | 32자리 이상 랜덤 문자열 |
| `EMAIL_TARGET_DOMAIN` | 수신 이메일 도메인 (기본값: `verifyme.kr`) | `verifyme.kr` |

```bash
# 랜덤 시크릿 생성 예시
openssl rand -hex 32
```

---

## 지원 통신사 이메일 도메인

| 도메인 | 통신사 | 코드 |
|--------|--------|------|
| `7.co.kr` | SK Telecom | `skt` |
| `vmms.nate.com` | SK Telecom | `skt` |
| `sktmlms.co.kr` | SK Telecom | `skt` |
| `freemms.co.kr` | SK MVNO | `skt_mvno` |
| `mmsmail.uplus.co.kr` | LG U+ | `lgu` |
| `mmsmailnxxx.uplus.co.kr` | LG U+ | `lgu` |
| `ktfmms.magicn.com` | KT | `kt` |
| `lge.co.kr` | KT MVNO | `kt_mvno` |

---

## 로컬 테스트

Cloudflare Email Worker는 실제 이메일 수신 없이 로컬에서 직접 테스트할 수 없습니다.
대신 서버의 `/v1/email/inbound` 엔드포인트를 직접 호출해 통합을 검증합니다:

```bash
SECRET="your-EMAIL_INBOUND_SECRET"
PAYLOAD='{"from":"01012345678@7.co.kr","to":"verify-a3f9x2k1@verifyme.kr","sessionCode":"a3f9x2k1","receivedAt":"2026-01-01T00:00:00.000Z"}'
SIG="sha256=$(echo -n "$PAYLOAD" | openssl dgst -sha256 -hmac "$SECRET" | awk '{print $2}')"

curl -X POST https://api.verifyme.kr/api/v1/email/inbound \
  -H "Content-Type: application/json" \
  -H "X-Inbound-Signature: $SIG" \
  -d "$PAYLOAD"
```

---

## 파일 구조

```
workers/email-receiver/
├── src/
│   └── index.ts      # Cloudflare Email Worker 메인 로직
├── wrangler.toml     # Cloudflare Worker 설정
├── package.json
├── tsconfig.json
└── README.md         # 이 파일
```

---

## 보안 고려사항

- Worker → 서버 통신은 HMAC-SHA256으로 보호됩니다.
- 서버는 발신 도메인이 통신사 화이트리스트에 없으면 403을 반환합니다.
- Worker도 화이트리스트 검증 후 `message.setReject()`로 불법 이메일을 거부합니다.
- `EMAIL_INBOUND_SECRET`은 최소 32자 이상의 랜덤 문자열을 사용하세요.
- 프로덕션에서는 `wrangler secret`을 통해 시크릿을 관리하세요 (wrangler.toml에 평문 기재 금지).
