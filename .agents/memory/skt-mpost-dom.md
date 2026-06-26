---
name: SKT mpost 실제 DOM 구조 (동의/캡차)
description: mpost.sktelecom.com/logIn 본인인증 폼의 동의 체크박스와 캡차 입력란 실제 셀렉터
---

mpost.sktelecom.com SMS 본인인증(`#divSmsCertify`) 폼의 동의/캡차 실제 구조 (2026-06 확인).

## 전체 동의 / 약관 체크박스
- 전체동의 체크박스 id는 **`certAllCheck1`** (숫자 1 포함). `certAllCheck`(숫자 없음)는 **존재하지 않음**.
- 개별 필수 약관: `certCheck5`, `certCheck6`, `certCheck7`, `certCheck8` (name=`certCheck`).
- `label[for='certAllCheck1']` 클릭 한 번이면 onclick 핸들러가 개별 체크박스(certCheck5~8)를 전부 체크한다 (검증됨).

**Why:** 이전 코드가 `getElementById("certAllCheck")`로 잘못된 ID를 찾아 항상 null → 동의 로직 전체가 무력화돼 동의 없이 인증요청이 나갔다.

**How to apply:** 동의는 `label[for='certAllCheck1']` 클릭 → certCheck5~8 checked 검증 → 미체크 시 개별 `label[for='certCheckN']` 폴백.

## 캡차
- 캡차 입력란이 **중복 ID** `iptCaptchaS` 2개: hidden 1개 + visible text 1개(`class=inpText`, maxlength=6). `getElementById`는 hidden을 반환할 수 있으니 `#divSmsCertify input[name='iptCaptchaS']` 중 `type!=='hidden' && offsetParent!==null`로 visible을 골라 value 설정 + input/change 이벤트 dispatch.
- 캡차 이미지: `#imgCaptchaS`, 새로고침 함수 `reloadCaptchaS()`.
- 인증요청 버튼 `#certReq` onclick=`memEntrAtagDiable()`; 미동작 시 `fnSmsReq("frmSmsCertify","certCheck","N","Y")` 직접 호출.

## 진단 방법
api-server에 `diag-*.ts` 작성 → `browserPool.newPage()`로 실제 페이지 접속 후 DOM 덤프 → esbuild로 번들(`external: playwright,ssh2,pino,pino-pretty`) → `node dist/diag-*.mjs`. 끝나면 스크립트 삭제.
