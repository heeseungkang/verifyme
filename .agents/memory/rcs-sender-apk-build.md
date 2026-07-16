---
name: rcs-sender APK build (real Gradle vs apktool)
description: How to build/sign the rcs-sender Android APK and the non-obvious traps (Kotlin string templates, long builds, apktool manifests, API-34 FGS)
---

## Kotlin string-template + Korean-text trap
`"...$identifier한글..."` — Korean (Hangul) characters are valid Kotlin identifier chars, so `$sendVerifyAttempt회` is parsed as the variable name `sendVerifyAttempt회` → `Unresolved reference`. Always wrap: `${sendVerifyAttempt}회`. `$var/3` is fine because `/` ends the identifier.
**Why:** This single typo silently broke every recent build; the delivered APK stayed stale for many sessions while apktool masked it.
**How to apply:** grep `\$[a-zA-Z_][a-zA-Z0-9_]*[가-힣]` across `src/main` after editing Korean log/toast strings.

## Long Gradle builds must run in a Replit workflow, not background
`setsid`/`nohup`/`&` detached builds are killed by the sandbox almost immediately (log stays 0 bytes, process gone). A cold Kotlin `compileDebugKotlin` exceeds the 120s bash-tool timeout, and a killed task never caches so it never converges.
**Fix:** `configureWorkflow({name, command, outputType:"console"})` running the gradle command; workflows survive across tool calls. Poll the APK mtime / `getWorkflowStatus`. Once ksp/compile tasks cache, subsequent runs finish in ~40s. Remove the workflow when done (builds aren't persistent services).

## Don't apktool-patch the manifest — do a real build
apktool-rebuilt APKs produce a binary AndroidManifest that older devices reject with `INSTALL_PARSE_FAILED_UNEXPECTED_EXCEPTION` **even though aapt2 (build-tools 34) parses it fine**. apktool output is also whatever old source it was decoded from (missing recent perms like READ_SMS). Always rebuild from source with Gradle; aapt2's own binary XML installs cleanly.

## Build/sign environment (ephemeral /tmp, wiped between sessions)
- Gradle 8.6 `/tmp/gd/gradle-8.6/bin/gradle`; Android SDK `/tmp/android-sdk` (`platforms;android-34`, `build-tools;34.0.0`); Java 17.
- Build cmd: `export ANDROID_HOME=/tmp/android-sdk && export JAVA_OPTS="-Xmx2g -XX:MaxMetaspaceSize=512m -Dfile.encoding=UTF-8" && cd artifacts/rcs-sender && gradle assembleDebug --no-daemon --no-parallel --console=plain`.
- `gradle.properties`: keep `org.gradle.jvmargs` commented out (forces separate forked JVM otherwise), `org.gradle.daemon=false`.
- Gradle `assembleDebug` auto-signs with `~/.android/debug.keystore` (create with keytool: storepass/keypass=android, alias=androiddebugkey). Output `app/build/outputs/apk/debug/app-debug.apk`; verify with `apksigner verify --print-certs` and `aapt2 dump badging`.

## API-34 FGS attrs break sideload on minSdk 28 (same class as sms-receiver)
`FOREGROUND_SERVICE_REMOTE_MESSAGING` perm and `foregroundServiceType="remoteMessaging"` are API-34-only → parse failure on Android 9–13. Use `FOREGROUND_SERVICE_DATA_SYNC` + `foregroundServiceType="dataSync"` (API 29+).
