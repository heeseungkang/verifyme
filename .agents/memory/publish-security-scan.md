---
name: Publish security scan blocking
description: Replit publish can block after successful builds when a critical dependency vulnerability remains in the lockfile.
---

Replit의 publish 보안 검사는 애플리케이션 빌드가 성공한 뒤에도 lockfile의 critical dependency 취약점이 남아 있으면 게시를 차단한다. 전역 pnpm override만 바꾸는 것으로 끝나지 않고 `pnpm-lock.yaml`을 갱신해 실제 해상된 버전까지 올려야 한다.

**Why:** 한 번의 publish에서 모든 production build가 성공했지만 `tar`의 critical CVE 때문에 마지막 보안 단계에서 게시가 실패했다.

**How to apply:** publish 실패 시 build/health 오류로 단정하지 말고 빌드 로그 마지막의 Security Scan을 먼저 확인한다. 패치 버전으로 override를 올리고, 스캐너가 오래된 버전을 계속 지목하면 안전한 버전을 루트 dependency graph에도 명시한 뒤 `pnpm install --lockfile-only` 또는 frozen install로 lockfile을 검증한다. 프로젝트 dependency가 안전한데도 남아 있는 버전이 lockfile·node_modules·캐시·기본 런타임과 일치하지 않으면 Replit 기본 이미지 false positive로 분류하고 Security Center에서 해당 finding을 dismiss한다. 마지막으로 `pnpm audit --audit-level=critical`와 production build를 실행한다.