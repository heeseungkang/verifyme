---
name: 금융인증서(YESKEY) 개인 폼 렌더 타이밍/구조
description: gov.kr 금융인증서 개인 전화번호 폼의 실제 프레임 구조와 렌더 지연 — 프레임 확정 전 UI 렌더 폴링 필요
---

# 금융인증서 개인 전화번호 폼: 구조와 타이밍

## 실제 구조 (fresh-profile Playwright dump으로 확정)
- 개인용 클릭 후 프레임 계층: `gov.kr(top)` → `iframe[title="금융인증서비스 개인"](about:blank)` → `iframe[title="금융인증서비스 개인 화면"] = fincert.html`.
- **전화번호 폼은 `fincert.html`(personal, url에 `yeskey.or.kr`+`fincert`, `/corp/` 없음) 프레임에 직접 렌더링된다. 폼 전용 중첩 "화면" iframe은 없다.**
- 실제 입력 필드: 전화=`#CLOUD_ID_2` type=tel placeholder=`예) 010 - 1234 - 5678`; 생년월일=`#CLOUD_ID_3` type=tel `예) 1900 / 01 / 31`; 이름=`#CLOUD_ID_1` text `예) 홍길동`; 동의 체크박스 `#chk_01`.
- SDK가 심는 hidden 입력 `__E2E_KEYPAD__`, `__E2E_UNIQUE__`(둘 다 offsetParent=null)이 실제 폼보다 먼저 나타나므로 "input 존재"만으로 렌더 완료를 판단하면 안 된다.

## 타이밍 (SOCKS5 프록시 경유)
- t+3s: bodyLen≈2 (빈 프레임) → t+6s: 478 → t+9s: hidden E2E input 2개만 → **t+12s: 전체 폼(visible CLOUD_ID_1/2/3) 렌더**.
- 즉 개인 폼은 ~12초에 걸쳐 렌더된다. 프레임을 찾자마자 셀렉터 탐색하면 빈 프레임을 대상으로 해 전화번호 입력이 실패한다.

## 규칙
- **프레임 확정(resolveUiFrame)은 "visible input/button(offsetParent!=null)이 실제로 나타날 때까지" 폴링(~18s)해야 한다.** outerFrame 직접 확인 → 중첩 iframe(구버전 SDK 폴백) → child frame 순.
- **Why:** 폼 렌더 전에 프레임을 반환하면 이후 phone selector가 빈 프레임을 훑어 setup이 전화번호 단계에서 멈춘다. 과거 "중첩 화면 iframe 우선 탐색" 가정은 틀렸다(개인 폼엔 중첩 iframe 없음) — 그 코드는 없는 iframe을 12초 헛탐색 후 폴백으로만 겨우 동작했다.
- **How to apply:** setup(전화번호 폼)과 verify/confirm(PIN 키패드) 모두 같은 resolveUiFrame을 쓰므로 phone 전용이 아닌 generic UI(input/button) 렌더 폴링으로 유지할 것.
- 검증됨: 폼 렌더 대기 후 pressSequentially로 CLOUD_ID_2 전화번호 입력 시 마스크가 `010 - xxxx - xxxx`로 포맷해도 숫자만 추출해 비교하면 일치. FINAUTH_BIRTHDATE가 `1976/02/01`처럼 슬래시 포함이어도 tel 마스크가 `19760201`로 정규화하므로 그대로 타이핑해도 무방.
