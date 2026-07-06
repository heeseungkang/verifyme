---
name: 카카오 OAuth 콘솔은 dev preview 도메인도 redirect_uri로 등록돼 있음
description: 카카오 로그인/간편인증 OAuth 리디렉션을 dev 워크스페이스에서 끝까지 테스트할 수 있는 이유와, scope 승인 항목 동기화 원칙
---

## 네이버와 달리 카카오는 dev 도메인에서도 실제 로그인 화면까지 도달 가능
네이버 개발자센터는 운영 도메인(`verify.me.kr`)만 콜백 URL로 등록돼 있어 dev 프리뷰에서는
OAuth 리디렉션이 완주되지 않는다. 반면 카카오 디벨로퍼스 콘솔에는 dev preview 도메인
(`*.replit.dev`)도 redirect_uri로 등록돼 있어, dev 워크스페이스에서 authorize URL을 열면
카카오의 실제 로그인 페이지(`accounts.kakao.com/login`)까지 정상 도달한다.

**Why:** 두 서비스의 콘솔 설정이 다르므로 "OAuth는 무조건 운영에서만 테스트 가능하다"고
일반화하면 안 된다 — 매번 실제로 authorize URL을 curl -L로 따라가 최종적으로 로그인 페이지가
뜨는지, 아니면 redirect_uri mismatch 에러가 뜨는지 확인해서 판단해야 한다.

**How to apply:** 카카오 로그인/간편인증 코드를 고칠 때는 dev에서 authorize URL 생성 →
curl -L로 최종 목적지가 `accounts.kakao.com/login`인지 확인하는 것까지는 자동으로 검증
가능하다. 다만 그 이후 실제 로그인+동의 화면 통과는 사용자의 진짜 카카오 계정 자격증명이
필요하므로 자동화 불가 — 사용자에게 직접 대시보드에서 눌러보라고 요청해야 한다.

**2026-07-06 확인됨**: runTest(Playwright e2e)로 대시보드 폼 제출 → `accounts.kakao.com/login`
(document.title="Kakao Account") 도달까지 정상 검증됨. 참고: explore 서브에이전트는 runTest에
접근 권한이 없어 코드 분석만 반환하고 실제로 실행하지 않는다 — 실제 브라우저 e2e 검증은 반드시
code_execution에서 `runTest()`를 직접 호출해야 한다.

## scope는 콘솔 승인 항목과 항상 동기화
`account.name`, `gender`, `birthday`, `birthyear`, `phone_number`는 카카오 디벨로퍼스
콘솔의 "동의항목"에서 개별적으로 검수·승인돼야 실제 값이 내려온다. 코드에 scope 문자열을
넣어도 콘솔에서 미승인 상태면 카카오가 해당 필드를 응답에서 빼거나 동의 화면 자체에서
제외한다. 승인 상태가 바뀔 때마다(`routes/kakao-auth.ts`의 KAKAO_SCOPE,
`routes/kakao.ts`의 KAKAO_SCOPE) 두 라우트 파일 모두 갱신해야 한다 — 로그인용과
간편인증(검증)용 scope가 별도로 선언되어 있어서 한쪽만 고치면 반쪽짜리 수정이 된다.
