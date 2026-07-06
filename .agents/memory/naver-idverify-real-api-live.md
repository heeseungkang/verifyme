---
name: 네이버 본인인증 실제 API 연동 — SSH 터널 부트스트랩과 라우트 prefix 함정
description: 네이버 인증서 Profile API가 503/404로 실패할 때 확인할 인프라·라우팅 체크리스트
---

## SSH 터널은 명시적으로 부트스트랩해야 한다
`initSshTunnel()`은 browser-pool(Playwright) 경로에서만 호출되던 시절이 있었다. 브라우저를
쓰지 않는 순수 서버-서버 API 플로우(예: 네이버 인증서 Profile API)는 이 초기화를 트리거하지
않아 SOCKS5 프록시가 뜨지 않고 계속 503(tunnel unavailable)이 났다.

**Why:** 터널 초기화가 특정 기능(브라우저 자동화)에 암묵적으로 결합되어 있으면, 그 기능을
쓰지 않는 새 API 통합이 "터널이 왜 없지?"로 계속 막힌다.

**How to apply:** 고정 한국 IP가 필요한 어떤 아웃바운드 API 호출이든, 서버 부팅 시
`isSshConfigured()`가 true면 무조건 `initSshTunnel()`을 호출하도록 만들어야 한다 (특정 기능
경로에 묻어가지 않게). `SSH_TUNNEL_HOST`/`DOTNAME_GATEWAY_SSH_KEY`/`SSH_TUNNEL_PORT`는 이미
Replit Secrets로 존재할 수 있다 — `.replit`에 안 보인다고 없는 게 아니다.

## 라우트 파일마다 자체 prefix 관례가 다르다
`routes/auth.ts`는 `/auth/login`처럼 `/v1` 없이 경로를 선언하지만, `routes/naver-idverify.ts`
같은 다른 라우터는 `/v1/verify/...`처럼 자체적으로 `/v1`을 포함해 선언한다. 파일마다
prefix 관례가 다르므로, curl로 직접 재현할 때 실제 마운트 경로는 항상 해당 라우트 파일을
직접 열어 확인해야 한다 (추측하면 엉뚱하게 "Authorization header required" 같은 오해의
소지가 있는 401을 만든다 — 실제로는 그냥 경로가 안 맞아서 다른 핸들러/404로 빠진 것).

## 실제 네이버 인증서 API 검증 결과
ACL(고정 IP)·서명·클라이언트 자격증명이 모두 맞으면, 가짜 테스트 데이터(예: 이름 "홍길동")로도
네이버 서버가 정상 응답한다 — `not_exist_user` (해당 정보로 등록된 계정 없음)를 반환한다.
이건 인프라 실패가 아니라 정상적인 비즈니스 로직 응답이다. 진짜 성공 플로우(푸시 알림 → 승인)를
확인하려면 실제 네이버 인증서가 연결된 진짜 사람의 이름/휴대폰/생년월일/성별이 필요하고, 그
사람이 자기 폰에서 푸시를 눌러야 하므로 자동화로는 끝까지 검증할 수 없다.

**2026-07-06 실제 사용자로 end-to-end 성공 확인됨**: 사용자가 본인의 실제 정보로 직접
테스트 → 휴대폰 네이버앱 푸시 승인 → `status: "verified"`, name/phone/birthdate/gender
match 전부 true로 DB에 반영됨. SSH 터널→네이버 인증 요청 API→상태 폴링→결과 조회 API→
DB 매칭까지 전체 파이프라인이 실전에서 검증 완료.
