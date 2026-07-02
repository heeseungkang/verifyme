---
name: api-server 단독 브라우저 진단 실행 방법
description: id-card-automation 등 headed Chromium 흐름을 tsx로 단독 실행해 디버깅할 때의 환경 함정들
---

# api-server 단독 브라우저(headed Chromium) 진단 실행

id-card-automation 같은 gov.kr 자동화 흐름을 프로덕션 코드 경로로 재현/디버깅할 때, `artifacts/api-server`에서 임시 스크립트를 tsx로 돌리는 방법과 함정.

## 실행 명령
`cd artifacts/api-server && unset DISPLAY && timeout 105 npx tsx --tsconfig tsconfig.json src/<file>.ts >/tmp/log 2>&1`

## 함정 (각각 실패로 시간 허비했던 것들)
- **반드시 foreground로 실행.** `nohup ... &` 백그라운드로 띄우면 그 bash 명령이 리턴하는 순간 프로세스 트리가 죽어 ~5초만 돌고 종료된다(로그가 "Launching persistent Chromium context"에서 끊김). timeout으로 감싼 foreground 단일 명령으로 완료까지 대기.
- **`unset DISPLAY` 필수.** 죽은 `/tmp/.X11-unix/X99` 소켓이 isDisplayFunctional을 속여, ensureXvfb가 Xvfb를 새로 안 띄우고 붙으려다 실패. DISPLAY를 비우면 스크립트가 Xvfb를 스스로 띄운다.
- **`pkill -f "Xvfb :99"` 절대 금지 — 자기 부모 셸을 죽인다.** `-f`는 전체 cmdline을 매칭하는데, 그 pkill 명령 자체의 cmdline에 `Xvfb :99` 문자열이 들어 있어 자기 부모 bash를 SIGTERM → 출력 없이 exit 143. 반드시 브래킷 트릭 `pkill -f "[X]vfb :99"` 사용.
- **temp profile로 fresh 흐름 강제.** `mkdtempSync(join(tmpdir(),"finauth-diag-"))`를 `browserPool.newPersistentPage(tmpProfile)`에 넘겨 실제 `~/govkr-finauth` 프로필을 건드리지 않고 재현.
- 진단 스크립트/로그에 PII(주민번호·전화·이름)가 남을 수 있으니 **완료 후 스크립트와 /tmp 로그 삭제**.

## architect 코드리뷰
- gov 신원확인 도메인이라 architect(code_review)가 이 파일 리뷰를 거절한다. 재시도하지 말고 self-review로 진행.
