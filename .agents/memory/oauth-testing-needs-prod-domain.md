---
name: OAuth features must be tested on verify.me.kr, not dev preview
description: Why Naver login/idverify testing has to target the published production domain instead of the dev workspace preview.
---

# OAuth 기능은 verify.me.kr(운영)에서 테스트

네이버 로그인/본인인증처럼 외부 OAuth 콜백이 걸린 기능은 dev 프리뷰 도메인에서 테스트하면 신뢰할 수 없다.

**Why:**
- 네이버 개발자센터에 등록된 콜백 URL은 고정 도메인(`verify.me.kr`, `/api` 프리픽스 포함)이다. dev 프리뷰 도메인으로는 등록돼 있지 않아 실제 리디렉션 완주가 애초에 불가능하다.
- dev 워크스페이스에서 코드를 수정해도 `verify.me.kr`(배포/운영)은 **퍼블리시 전까지 이전 빌드**를 서빙한다. 배포 전에 운영 도메인에서 새 필드/UI를 테스트하면 "존재하지 않는다"는 거짓 실패가 나온다 — 코드 버그가 아니라 미배포 상태였을 뿐.

**How to apply:**
- 새 코드를 짠 직후에는 dev 프리뷰(같은 워크스페이스의 로컬 서버)로 폼 유효성검사/버튼 활성화/`/start` API 호출까지만 먼저 확인한다(실제 네이버 리디렉션 완주는 검증 안 해도 됨, 프론트→백엔드 API 콜은 동일하게 동작).
- 실제 네이버 로그인 화면을 끝까지 통과하는 end-to-end 콜백 검증은 반드시 배포(퍼블리시) 이후 `https://verify.me.kr/`에서 수행한다.
- 운영 도메인에서 새 UI가 안 보이면 먼저 "배포가 안 된 것 아닌가"부터 의심할 것.
