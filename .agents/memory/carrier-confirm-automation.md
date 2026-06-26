---
name: 통신사 OTP confirm은 page를 만든 automation으로
description: OTP 요청/확인이 서로 다른 automation을 쓰면 셀렉터 불일치로 confirm 실패
---

통신사 본인인증에서 OTP **요청(requestOtp)** 과 **확인(confirmOtp)** 은 반드시 **같은 automation**을 써야 한다.

**Why:** confirmOtp는 `session.page`(요청 때 만든 페이지)의 DOM을 조작한다. 그 페이지는 요청에 사용된 포털(예: KT 통합 포털 accounts.kt.com)의 구조다. confirm을 carrier 코드 기준 automation(예: SKT면 SKT mpost)으로 고르면, accounts.kt.com 페이지에 mpost 셀렉터를 쓰게 되어 "OTP 인증에 실패했습니다"가 난다. KT 탭에서 SKT를 선택하면(portal="kt", carrier="skt") 정확히 이 불일치가 발생했다.

**How to apply:** `LiveCarrierSession`에 실제로 page를 만든 automation(포털 우선, 폴백 시 폴백)을 저장(`session.automation`)하고, confirmCarrierVerification은 `PRIMARY_AUTOMATIONS[carrier]`가 아니라 `session.automation.confirmOtp(...)`를 호출한다. confirm 단계에서 carrier 기준 폴백 automation으로 갈아타지 말 것 — 다른 automation의 confirmOtp는 이 page의 DOM과 안 맞는다.
