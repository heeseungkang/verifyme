---
name: safedriving.or.kr 운전면허 진위확인 — 모달 차단 및 서비스 중단
description: DL 진위확인 캡차 제출 시 static-backdrop 안내 모달이 클릭을 가로채는 문제와, 사이트 자체의 서비스 일시 중단 공지 확인 방법
---

## data-bs-backdrop="static" 모달이 "다음" 버튼 클릭을 가로챔
캡차 텍스트를 입력하고 "다음" 버튼을 클릭하기 직전에 `#modalPopupDiv` (Bootstrap
modal, `role=dialog aria-modal=true`, `data-bs-backdrop="static" data-bs-keyboard="false"`)
형태의 공지/오류 팝업이 뜨면 `locator.click()`이 "intercepts pointer events"로
30초 타임아웃 실패한다. `fill()`은 영향받지 않으므로 이전 단계(이름/주민번호/면허번호
입력)는 정상 진행되다가 이 클릭에서만 실패하는 것처럼 보인다.

**Why:** 배경 클릭이나 Esc로 안 닫히는 모달이라 사전에 감지해서 버튼을 눌러줘야
함. 후보 버튼 텍스트는 "취소/확인/닫기" 3개가 흔함 — "확인"을 누르면 안내 문구에
따라 외부 사이트로 연결될 수 있으니(예: 교통민원24), 단순히 모달을 닫는 목적이면
"닫기"나 `.btn-close`를 우선 시도하는 편이 더 안전할 수 있다(확인 클릭이 즉시
실패를 유발하진 않았지만 원치 않는 리디렉션 가능성이 있음).

**How to apply:** "다음" 버튼 클릭 직전에 `.modal.show, [role='dialog'][aria-modal='true']`
가 visible인지 확인 → 있으면 버튼 후보(확인/닫기/동의/btn-close/data-bs-dismiss)
순서로 클릭 시도 → click()이 여전히 실패하면 재확인 후 1회 재시도.

## 캡차 이미지 탐색 시 boundingBox()/screenshot()에 명시적 짧은 timeout 필요
여러 후보 CSS 셀렉터를 순회하며 `locator.boundingBox()`를 호출할 때 옵션 없이
호출하면 Playwright 기본 액션너빌리티 타임아웃(30초)까지 기다렸다가 null을
반환한다. 후보가 10개 이상이면 실제로 매칭되는 셀렉터를 찾기 전까지 수 분이
걸릴 수 있다 — 로그에 아무 진행 없이 오래 멈춰 있으면 이 패턴을 의심할 것.

**Why:** `.catch(() => null)`은 에러만 삼킬 뿐 대기 자체를 없애주지 않는다.
**How to apply:** 후보 셀렉터를 순회하는 탐색성 코드에서는 `boundingBox({ timeout: 800 })`,
`screenshot({ timeout: 800 })`처럼 명시적으로 짧은 timeout을 줘서 매칭 실패 시
빠르게 다음 후보로 넘어가게 한다.

## safedriving.or.kr 면허증 진위여부조회 서비스 자체가 일시 중단될 수 있음
캡차까지 정상적으로 풀고 제출해도 위 모달에 다음 문구가 뜨는 경우가 있었다:
"시스템 개선 작업으로 면허증 진위여부조회 서비스 이용이 일시 중단됩니다.
운전면허진위확인은 경찰청 교통민원24를 통해 이용 가능합니다."
이는 우리 자동화 코드의 결함이 아니라 사이트 공지(사이트 전역 점검)이며, 이
상태에서는 모달을 아무리 잘 닫아도 진위확인을 완료할 방법이 없다. 재현/디버깅
시 이 문구가 보이면 코드를 더 파고들지 말고 사이트 상태(점검 여부)부터 재확인할 것.
