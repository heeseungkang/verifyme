---
name: api-server dev workflow는 시작 시 1회만 빌드됨
description: id-card-automation.ts 등 라이브러리 코드를 고쳐도 워크플로를 재시작하지 않으면 실서비스에 반영되지 않는다
---

## `pnpm --filter @workspace/api-server run dev`는 파일 변경을 감시하지 않는다
`dev` 스크립트가 `pnpm run build && pnpm run start`로 되어 있어, esbuild로 `dist/index.mjs`를
한 번 만든 뒤 그 정적 번들을 실행한다. tsx watch나 nodemon 같은 핫리로드가 없다.

**Why:** 소스를 고치고 (tsc --noEmit도 통과) 별도 `npx tsx` 진단 스크립트로 함수 단위
테스트까지 성공했는데도, 실제 웹 UI에서 재시도하면 여전히 수정 전 동작(예: 같은 에러
메시지)이 나왔다 — 워크플로가 04:03에 이미 빌드해둔 `dist/index.mjs`를 그대로 쓰고
있었고, 05:47에 소스를 고쳤지만 아무도 재빌드를 트리거하지 않았기 때문.

**How to apply:**
- `artifacts/api-server/src/lib/**` 등 서버 코드를 고친 뒤에는, `npx tsx`로 격리
  테스트가 성공하더라도 **반드시 `artifacts/api-server: API Server` 워크플로를
  재시작**해서 `dist/index.mjs`를 다시 빌드해야 실제 서비스(웹 UI)에 반영된다.
- 빌드가 실제로 갱신됐는지는 `stat dist/index.mjs`의 mtime과 `grep`으로 새 코드의
  고유 문자열이 번들에 들어갔는지 확인하면 빠르게 검증할 수 있다.
