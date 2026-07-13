---
name: KakaoPay Login OAuth 아키텍처
description: 카카오페이 로그인 OAuth 엔드포인트 구조, 콘솔 URL 패턴, 코드 설계 결정
---

## 확인된 엔드포인트 (직접 프로브)

| 역할 | URL | 확인 방법 |
|------|-----|-----------|
| Authorize | `https://oauth.kakaopay.com/v1/authorize` | 302 → link.kakaopay.com → fest.kakaopay.com (KakaoTalk 딥링크) |
| Token | `POST https://open-api.kakaopay.com/oauth/token` | 400 "잘못된 요청" = 앱 인식, 코드만 무효 (실 client_id 사용) |
| User info | `GET https://open-api.kakaopay.com/users/v2/me` | 401 Unauthorized (엔드포인트 정상 응답) |

- 카카오 로그인(`kauth.kakao.com`, `kapi.kakao.com`)과 **완전히 별개의 서버**
- 토큰 형식: 소문자+숫자 72자 (Kakao 일반 토큰과 다름)
- 로그아웃 API: **없음** (docs 미존재, oauth.kakaopay.com에도 없음)
- 모바일 전용 (KakaoTalk 필요)

## 콘솔 Authorize URL 패턴

developers.kakaopay.com → 애플리케이션 → 카카오페이 로그인 → OAuth Authorize URL 조회에서 발급.

```
https://oauth.kakaopay.com/v1/authorize?client_id=296A53BA3F2E1567364E&response_type=code&redirect_uri=<REGISTERED_REDIRECT_URI>
```

- `client_id`와 `redirect_uri`가 **이미 포함된** 완성형 URL
- 코드에서 `state` 파라미터만 추가해서 사용
- redirect_uri 등록은 Redirect URL 목록에 별도 등록 (콘솔에서)

## 환경변수 설계 (2개 redirect URI 지원)

```
KAKAOPAY_AUTHORIZE_URL  = URL1 (redirect_uri = https://verify.me.kr/api/v1/verify/kakaopay/callback)
KAKAOPAY_AUTHORIZE_URL2 = URL2 (redirect_uri = https://verify.me.kr/v1/verify/kakaopay/callback)
KAKAOPAY_CLIENT_SECRET  = Client Secret (별도 env)
```

KAKAOPAY_CLIENT_ID env는 **불필요** — client_id는 KAKAOPAY_AUTHORIZE_URL에서 파싱.

## 코드 설계 결정

**Why:** `redirect_uri`와 `client_id`가 authorize URL에 baked-in 되어 있어, 토큰 교환 시 이 값과 정확히 일치해야 함. 동적으로 재계산하면 불일치 위험.

**How to apply:**
- `selectAuthorizeContext(req)`: 요청 경로(`/api/` prefix 유무)에 따라 URL1/URL2 선택, `redirect_uri`/`client_id` 파싱해 반환
- start 시 파싱된 `redirectUri`, `clientId`를 세션 metadata에 저장
- callback에서 metadata의 값을 토큰 교환에 사용 (`getCallbackUrl(req)` 미사용)

## 사용자 정보 응답 스키마

**⚠️ 문서 비공개로 미확인.** `parseKakaoPayProfile()` 함수가 아래 우선순위로 폴백:
1. flat: `{ name, phone_number, birthdate(YYYYMMDD), gender }`
2. nested kakao_pay_account
3. nested kakao_account (Kakao 호환)

첫 실사용 시 로그 `"카카오페이 사용자정보 raw 구조"` 확인 후 필드명 조정 필요.
