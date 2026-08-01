---
name: Publish security scan blocking
description: Replit publish can block after successful builds on a critical dependency finding, including a version that does not exist anywhere in the project.
---

Replit의 publish 보안 검사는 모든 애플리케이션 빌드가 성공한 뒤 이미지 레이어까지 만든 다음 마지막 단계에서 실행되며, critical dependency finding이 하나라도 있으면 게시를 차단한다. 이때 스캐너가 지목하는 버전이 프로젝트 dependency graph에 실제로 존재하지 않을 수 있다.

**Why:** override와 lockfile을 안전한 버전으로 올리고 `pnpm audit --audit-level=critical`이 깨끗한데도, 스캐너가 저장소·lockfile·node_modules·pnpm store 어디에도 없는 구버전을 계속 critical로 보고해 publish가 반복 실패했다. 같은 override 작업을 여러 번 반복해도 결과가 바뀌지 않았다.

**How to apply:**
1. publish 실패를 build/health 오류로 단정하지 말고, 빌드 로그의 마지막 줄이 Security Scan 차단인지 먼저 확인한다.
2. 스캐너가 지목한 버전이 실제로 존재하는지 검증한다: lockfile, `pnpm why <pkg> -r`, `node_modules/.pnpm` 디렉터리, 그리고 디스크 전체의 `*/<pkg>/package.json` version 필드까지 확인한다.
3. `.cache`의 pnpm 레지스트리 메타데이터(`metadata-*/<registry>/<pkg>.json`)는 모든 공개 버전을 담고 있는 정상 파일이므로 취약 버전 문자열이 보여도 근거가 아니다. `dist-tags.latest`까지 확인해야 오해하지 않는다.
4. 어디에도 존재하지 않으면 스캐너 쪽 stale/false positive로 분류한다. 이 경우 dependency override를 더 추가해도 결과가 바뀌지 않으므로 반복하지 않는다.
5. 해결은 UI 조치다: Project Security Center에서 해당 finding을 ignore 하거나, Publishing 도구의 Advanced settings에서 "Block publishing of critical vulnerabilities"를 끈다. 둘 다 agent가 수행할 수 없고 사용자만 할 수 있다.
