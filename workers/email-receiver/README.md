# Verifyme.kr — Cloudflare Email Receiver Worker

## 개요

한국 통신사 SMS-to-Email 기반 본인인증을 위한 Cloudflare Email Worker입니다.

사용자가 폰 문자앱(SMS/MMS)에서 **`9542@verime.kr`** 형식의 짧은 주소로 문자를 보내면,
통신사가 MMS-to-Email로 자동 변환합니다. 수신된 이메일의 발신 도메인을 통해 통신사를 확인합니다.

### 동작 방식

1. 고객 앱이 `POST /api/v1/verify/email/request`를 호출해 세션을 생성합니다.
2. 서버가 `{4자리숫자}@verime.kr` 형태의 수신 주소를 반환합니다. (예: `9542@verime.kr`)
3. 사용자가 **폰 문자앱(SMS/MMS)**에서 수신자를 해당 주소로 입력해 발송합니다.
   - 통신사가 자동으로 MMS-to-Email로 변환하며, 발신 주소가 통신사 이메일로 설정됩니다:
   - SK: `01012345678@7.co.kr`
   - LG: `01012345678@mmsmail.uplus.co.kr`
   - KT: `01012345678@ktfmms.magicn.com`
4. Cloudflare Email Routing이 `verime.kr`로 수신된 이메일을 이 Worker로 전달합니다.
5. Worker가 발신 주소에서 전화번호·통신사를 추출하고, 수신 주소에서 세션코드(`9542`)를 추출합니다.
6. Worker가 HMAC-SHA256 서명과 함께 백엔드 서버로 POST합니다.
7. 서버가 세션코드·전화번호·통신사를 확인하고 세션을 verified 처리합니다.

---

## Cloudflare 설정 절차

### 1. verime.kr 도메인 Cloudflare 등록

1. [Cloudflare 대시보드](https://dash.cloudflare.com) → **Add a site** → `verime.kr` 추가
2. 도메인 등록기관(가비아 등)에서 네임서버를 Cloudflare로 변경

### 2. Cloudflare Email Routing 활성화

1. Cloudflare 대시보드 → `verime.kr` → **Email** → **Email Routing**
2. **Enable Email Routing** 클릭
3. Cloudflare가 안내하는 MX·SPF 레코드를 DNS에 추가합니다:
   ```
   MX  verime.kr  route1.mx.cloudflare.net  10
   MX  verime.kr  route2.mx.cloudflare.net  20
   MX  verime.kr  route3.mx.cloudflare.net  50
   TXT verime.kr  "v=spf1 include:_spf.mx.cloudflare.net ~all"
   ```

### 3. Catch-All 라우팅 → Worker 연결

1. Email Routing → **Routing rules** → **Catch-all address**
2. Action: **Send to Worker**
3. Worker: `verifyme-email-receiver` (아래 배포 후 선택)

> 모든 주소(`*@verime.kr`)를 Worker로 보내면 됩니다.
> 숫자 코드가 짧으므로 특정 패턴 필터 없이 catch-all이 가장 간단합니다.

### 4. Worker 배포

```bash
cd workers/email-receiver

# 의존성 설치
pnpm install

# INBOUND_SECRET 설정 (서버의 EMAIL_INBOUND_SECRET 과 동일한 값)
wrangler secret put INBOUND_SECRET --env production

# 프로덕션 배포
pnpm deploy --env production
```

### 5. 서버 환경변수 설정

백엔드 서버에 다음 환경변수를 설정합니다:

| 변수명 | 설명 | 기본값 |
|--------|------|--------|
| `EMAIL_INBOUND_SECRET` | Worker ↔ 서버 간 HMAC 서명 시크릿 | — (필수) |
| `EMAIL_TARGET_DOMAIN` | 수신 이메일 도메인 | `verime.kr` |

```bash
# 랜덤 시크릿 생성 예시
openssl rand -hex 32
```

---

## 지원 통신사 이메일 도메인 (발신)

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

## 세션코드 형식

| 형식 | 예시 | 도메인 |
|------|------|--------|
| 새 형식 (4자리 숫자) | `9542@verime.kr` | verime.kr |
| 구 형식 (8자리 hex, 하위 호환) | `verify-a3f9x2k1@verifyme.kr` | verifyme.kr |

---

## 로컬 테스트

Cloudflare Email Worker는 실제 이메일 수신 없이 로컬 테스트가 불가합니다.
대신 서버의 `/api/v1/email/inbound` 엔드포인트를 직접 호출해 통합을 검증하세요:

```bash
SECRET="your-EMAIL_INBOUND_SECRET"
CODE="9542"
PAYLOAD="{\"from\":\"01012345678@7.co.kr\",\"to\":\"${CODE}@verime.kr\",\"sessionCode\":\"${CODE}\",\"receivedAt\":\"$(date -u +%Y-%m-%dT%H:%M:%S.000Z)\"}"
SIG="sha256=$(echo -n "$PAYLOAD" | openssl dgst -sha256 -hmac "$SECRET" | awk '{print $2}')"

curl -X POST https://api.verifyme.kr/api/v1/email/inbound \
  -H "Content-Type: application/json" \
  -H "X-Inbound-Signature: $SIG" \
  -d "$PAYLOAD"
```

---

## 보안 고려사항

- Worker → 서버 통신은 HMAC-SHA256으로 보호됩니다.
- 서버는 발신 도메인이 통신사 화이트리스트에 없으면 403을 반환합니다.
- Worker도 화이트리스트 검증 후 `message.setReject()`로 불법 이메일을 거부합니다.
- `EMAIL_INBOUND_SECRET`은 최소 32자 이상의 랜덤 문자열을 사용하세요.
- 프로덕션에서는 `wrangler secret`을 통해 시크릿을 관리하세요.

<!-- CI gate verification: this PR should pass all DKIM tests -->
# retrigger2
