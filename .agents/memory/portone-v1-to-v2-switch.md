---
name: PortOne 다날 본인인증 — V1→V2 전환 및 위조 방지 설계
description: 다날 휴대폰 본인인증을 PortOne(구 아임포트) V1에서 V2로 중도 전환한 이유와, 클라이언트 위조를 막는 핵심 설계.
---

## 배경
다날 본인인증은 원래 PortOne V1(구 아임포트, `imp_uid` 기반)으로 스코프됐으나, 작업 도중 사용자가
V2 자격증명(`PORTONE_V2_STORE_ID` / `PORTONE_V2_CHANNEL_KEY` / `PORTONE_V2_API_SECRET`)을 제공하며
V2로 전면 전환을 명시적으로 요청했다. V1 자격증명(`PORTONE_IMP_KEY`/`PORTONE_IMP_SECRET`)은 코드베이스에
남아있지만 다날 라우트에서는 더 이상 사용하지 않는다.

## 핵심 보안 설계 (V1이든 V2든 동일하게 적용해야 함)
`identityVerificationId`(V2) / `imp_uid`(V1)는 **절대 클라이언트(브라우저 SDK, 호스티드 페이지)가
보낸 값을 신뢰하지 않는다.** 서버가 자신이 발급한 `sessionId`로부터 결정론적으로 유도
(`identity-verification-{sessionId}`)하고, 완료 신호를 받으면 그 유도된 ID로만 PortOne 서버-서버
API(GET, `Authorization: PortOne {secret}`)를 재조회해 실제 인증 여부를 확인한다.
이렇게 하면 사용자가 아무 값이나 조작해서 `complete` 엔드포인트를 호출해도 위조 인증을 만들 수 없다.

**Why:** 다날/PortOne 같은 리다이렉트+웹훅 기반 본인인증 흐름은 클라이언트가 완료 신호와 결과값을
직접 서버로 보내는 구조라, ID를 클라이언트 제공값으로 신뢰하면 임의 ID를 조작해 인증을 위조할 수 있다.

**How to apply:** 새로운 본인인증 수단을 리다이렉트/웹훅 기반으로 추가할 때는 항상
"서버가 세션ID로부터 결정론적으로 외부 인증 ID를 유도 → 완료 신호는 트리거일 뿐 → 재검증은 항상
서버가 직접 유도한 ID로 외부 API를 재조회" 패턴을 따른다. `complete` 엔드포인트에서
`PORTONE_CERTIFICATION_NOT_FOUND`(재시도 소진 시 502) vs 실제 인증 실패(422 `NOT_VERIFIED`)를
구분해 에러 코드를 다르게 반환하면 디버깅과 클라이언트 처리 분기가 쉬워진다.

## 컬럼 재사용
`verification_sessions.portoneImpUid` 컬럼은 이름은 V1 잔재지만 V2 전환 후 `identityVerificationId`
값을 그대로 저장한다 — 컬럼 rename 없이 재사용. `verifiedCi`/`verifiedDi`도 V1/V2 공통으로 그대로 쓴다.
