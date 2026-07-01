# Cloudflare Email Routing + Workers 설정 가이드

## ✅ 현재 상태

| 항목 | 상태 |
|------|------|
| Worker 배포 (`verifyme-email-receiver-production`) | ✅ 완료 |
| Worker Secret (`INBOUND_SECRET`) | ✅ 완료 |
| `verime.kr` 도메인 (Cloudflare Zone) | ✅ 등록됨 |
| Email Routing 활성화 | ❌ 미완료 (수동 설정 필요) |
| Catch-all → Worker 연결 | ❌ 미완료 (수동 설정 필요) |
| MX/SPF DNS 레코드 | ❌ 미완료 (수동 설정 필요) |

---

## 📌 1단계: API 토큰 권한 추가 (권장)

Cloudflare 대시보드에서 기존 토큰에 권한을 추가하거나 새 토큰을 발급합니다.

### 기존 토큰에 권한 추가하는 방법

1. [Cloudflare 대시보드](https://dash.cloudflare.com) → 우측 상단 프로필 → **My Profile**
2. 왼쪽 메뉴 **API Tokens** → 사용 중인 토큰 클릭
3. **Edit** → **Continue to summary** → **Permissions** 수정
4. 아래 권한을 추가 후 **Continue to Review** → **Save**

### 새 API 토큰 발급 (Custom Token)

1. [Cloudflare 대시보드](https://dash.cloudflare.com) → 우측 상단 프로필 → **My Profile**
2. 왼쪽 메뉴 **API Tokens** → **Create Token**
3. **Custom token** 선택 후 아래 권한 설정:

| Zone |  |  |
|------|---|---|
| Zone | Read | 모든 Zone |
| DNS | Edit | 모든 Zone |
| Email Routing Rules | Edit | 모든 Zone |
| Zone Settings | Read | 모든 Zone |

| Account |  |  |
|---------|---|---|
| Cloudflare Workers Scripts | Edit | 모든 Account |
| Account Settings | Read | 모든 Account |

4. **Continue to summary** → **Create Token**
5. 생성된 토큰을 복사하여 환경변수 `CLOUDFLARE_API_TOKEN`으로 설정

---

## ⚠️ Remix 후 필수: INBOUND_SECRET 설정

`wrangler.toml`의 `INBOUND_SECRET`은 보안상 빈 값으로 관리됩니다.
배포 전 반드시 아래 명령으로 시크릿을 주입하세요:

```bash
# 프로덕션 환경
wrangler secret put INBOUND_SECRET --env production
# 입력 프롬프트에 openssl rand -hex 32 로 생성한 랜덤 값을 붙여넣기

# 로컬 개발 환경
wrangler secret put INBOUND_SECRET --env development
```

백엔드 서버의 `EMAIL_INBOUND_SECRET` 환경변수 값과 **반드시 동일**해야 합니다.

---

## 📌 2단계: Email Routing 활성화 (대시보드 수동 설정)

API 권한 없이 대시보드에서 직접 설정하는 방법입니다.

### 2-1. Email Routing 켜기

1. [Cloudflare 대시보드](https://dash.cloudflare.com) → `verime.kr` 선택
2. 왼쪽 메뉴 **Email** → **Email Routing**
3. **Enable Email Routing** 클릭
4. Cloudflare가 안내하는 DNS 레코드를 추가하라는 팝업이 뜨면 → **Add records automatically** 클릭

   (자동 추가가 실패하면 아래 레코드를 수동 추가)

   ```
   MX     verime.kr  route1.mx.cloudflare.net  10
   MX     verime.kr  route2.mx.cloudflare.net  20
   MX     verime.kr  route3.mx.cloudflare.net  50
   TXT    verime.kr  "v=spf1 include:_spf.mx.cloudflare.net ~all"
   ```

### 2-2. Catch-all → Worker 연결

1. Email Routing → **Routing rules** 탭
2. **Catch-all address** 섹션 클릭
3. Action: **Send to Worker** 선택
4. Worker: `verifyme-email-receiver-production` 선택
5. **Save** 클릭

> 현재 catch-all 룰이 `type: "drop"`으로 설정되어 있으므로, 꼭 **Send to Worker**로 변경해야 합니다.

---

## 📌 3단계: verify.me.kr (기존 도메인)도 연결 (선택)

기존 `verifyme.kr` → `verify.me.kr` 도메인도 Worker로 라우팅하려면:

1. `verify.me.kr` Zone 선택
2. Email → Email Routing → Enable
3. Routing rules → Catch-all → Send to Worker → `verifyme-email-receiver-production` 선택

(동일한 Worker가 두 도메인 모두 처리합니다)

---

## 📌 4단계: 서버 환경변수 확인

백엔드 서버에 아래 환경변수가 설정되어 있는지 확인:

| 변수명 | 값 | 설명 |
|--------|-----|------|
| `EMAIL_TARGET_DOMAIN` | `verime.kr` | 수신 이메일 도메인 |
| `EMAIL_INBOUND_SECRET` | (Worker의 INBOUND_SECRET과 동일) | HMAC 서명 시크릿 |

---

## 🧪 테스트 방법

설정 완료 후 아래로 테스트:

```bash
# 서버의 /v1/email/inbound 엔드포인트 직접 호출
SECRET="your-EMAIL_INBOUND_SECRET"
CODE="9542"
PAYLOAD='{"from":"01012345678@7.co.kr","to":"'$CODE'@verime.kr","sessionCode":"'$CODE'","receivedAt":"'$(date -u +%Y-%m-%dT%H:%M:%S.000Z)'"}'
SIG="sha256=$(echo -n "$PAYLOAD" | openssl dgst -sha256 -hmac "$SECRET" | awk '{print $2}')"

curl -X POST https://api.verifyme.kr/api/v1/email/inbound \
  -H "Content-Type: application/json" \
  -H "X-Inbound-Signature: $SIG" \
  -d "$PAYLOAD"
```

---

## 📝 설정 체크리스트

- [ ] API 토큰에 `Zone: DNS: Edit` + `Zone: Email Routing Rules: Edit` 권한 추가
- [ ] `verime.kr` Email Routing 활성화
- [ ] MX/SPF 레코드 자동 추가 확인
- [ ] Catch-all → `verifyme-email-receiver-production` Worker 연결
- [ ] 서버 `EMAIL_TARGET_DOMAIN=verime.kr` 설정
- [ ] 서버 `EMAIL_INBOUND_SECRET` = Worker `INBOUND_SECRET` 동일값 확인
