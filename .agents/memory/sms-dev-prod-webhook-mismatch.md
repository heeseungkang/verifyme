---
name: SMS 인증 dev/prod webhook 불일치
description: 개발 미리보기(canvas/dev)에서 문자발송인증을 테스트하면 "SMS 수신 확인 중"에서 영원히 멈추는 이유와 진단 방법
---

물리적 Android 수신 기기(SMS Receiver APK)는 앱에 저장된 webhook_url 하나로만 전송한다 (기본값은
`https://api.verify.me.kr/api/v1/sms/webhook`, 즉 프로덕션). 반면 사용자가 canvas/dev 미리보기로
인증을 테스트하면 세션은 **dev DB**에 생성된다. 기기는 여전히 prod로 webhook을 보내므로 prod DB만
갱신되고, dev 세션은 절대 매칭되지 않아 프론트엔드가 "SMS 수신 확인 중…" 상태에서 무한 대기한다.

**진단 방법:** dev api-server 로그에 "webhook"/"matched"/"signature" 로그가 전혀 없으면 요청 자체가
dev로 안 온 것. `sms_devices`와 `verification_sessions` 테이블을 dev/prod 양쪽에서 조회해
`last_used_at`/`verified_at` 타임스탬프가 어느 환경에서 실제로 갱신됐는지 대조하면 확정 가능
(예: dev 세션 생성 시각 직후 몇 초 뒤 prod 기기의 last_used_at이 찍히면 확실한 증거).

**Why:** 기기 쪽 webhook_url은 코드가 아니라 폰에 저장된 설정값이라 서버 코드 수정으로는 못 고친다.
세션 생성(request)과 SMS 수신 확인(webhook)이 반드시 같은 백엔드/DB를 가리켜야 매칭된다.

**How to apply:** SMS 실기기 테스트는 반드시 프로덕션 도메인(verify.me.kr)에서 진행하거나, 기기 설정
화면에서 webhook_url을 현재 테스트 중인 dev 도메인으로 바꿔야 한다. dev 미리보기에서 테스트하면서
기기 설정을 안 바꿨다면 100% 이 문제다.
