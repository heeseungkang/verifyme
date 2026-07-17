---
name: RCS Sender APK 빌드 환경
description: rcs-sender APK를 빌드하기 위한 Android SDK, Gradle 경로 및 메모리 설정
---

## 규칙

Android SDK와 Gradle은 영구 홈 디렉토리에 설치되어 있으므로 세션 간 재설치 불필요.

- Android SDK: `~/android-sdk` (platforms/android-34, build-tools/34.0.0)
- Gradle 8.6 바이너리: `~/gradle-8.6/bin/gradle`
- 설정 스크립트: `scripts/setup-android-build.sh`

## 빌드 명령

```bash
export ANDROID_HOME=/home/runner/android-sdk
export JAVA_HOME=$(dirname $(dirname $(readlink -f $(which java))))
cd artifacts/rcs-sender
~/gradle-8.6/bin/gradle assembleDebug --no-parallel
# APK 출력: app/build/outputs/apk/debug/app-debug.apk
```

## 핵심 설정 (`gradle.properties`)

```
org.gradle.jvmargs=-Xmx2g -XX:MaxMetaspaceSize=512m
kotlin.daemon.jvm.options=-Xmx1g
```

**Why:** 기본값 `-Xmx512m`으로는 `compileDebugKotlin` 단계에서 JVM이 OOM으로 무음 종료됨. 시스템 여유 메모리 3GB이므로 2GB 사용이 안전.

## `./gradlew` 실패 이유

`gradle-wrapper.jar`에 `org.gradle.wrapper.GradleWrapperMain` 클래스는 있으나, 이 환경에서 `./gradlew` 실행 시 `ClassNotFoundException` 발생. 직접 바이너리(`~/gradle-8.6/bin/gradle`) 사용으로 우회.

## How to Apply

다음 세션에서 rcs-sender APK를 새로 빌드할 때:
1. `~/gradle-8.6/bin/gradle` 존재 확인 (없으면 `setup-android-build.sh` 실행)
2. 위 환경변수 내보낸 후 `gradle assembleDebug --no-parallel`
3. 빌드 시간: 최초 cold build ~3분, 이후 incremental ~46초
