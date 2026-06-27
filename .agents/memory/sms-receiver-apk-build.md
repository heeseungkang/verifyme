---
name: SMS Receiver APK — what's actually installed & how to build
description: The distributed APK is the pure-Java apk-src build, not the Expo app; how/where it builds.
---

# SMS Receiver APK

The publicly-downloadable `artifacts/sms-receiver/sms-receiver.apk` (served by `api-server` route `/v1/sms-receiver.apk`) is the **pure-Java** app built from `artifacts/sms-receiver/apk-src/` — ~21KB, single small `classes.dex`. It is **NOT** the Expo React Native app in the same artifact dir. So the Expo UI (e.g. "SMS 자동 감지 활성"/"수동 모드" banners) is irrelevant to the installed app — debug the Java sources, not the Expo screens.

**How to build:** `bash scripts/build-apk.sh`. Uses a local Android SDK at `$HOME/android-sdk` (build-tools/34.0.0 + platform android-34) with `aapt2 + javac + d8 + apksigner`. No Gradle/NDK/EAS. The SDK is **not** in `replit.nix` and the build tools are otherwise absent from PATH — they only exist under `$HOME/android-sdk`.

**Build-time injection:** the script copies `apk-src` to a temp dir and seds `__WEBHOOK_URL__` (from `WEBHOOK_URL` env, default `https://$REPLIT_DEV_DOMAIN/api/v1/sms/webhook`) and `__WEBHOOK_SECRET__` (from `SMS_WEBHOOK_SECRET`) into the Java source, so neither is committed. `MainActivity` seeds these defaults into SharedPreferences on first launch so the BroadcastReceiver always has config even if the user never taps Save.

**Signing gotcha:** `debug.keystore` is generated once and lives in the artifact dir. If it's missing it regenerates → new signature → Android refuses in-place update. Always tell the user to **uninstall the old app before installing a rebuild** unless the keystore is preserved.

**Security tradeoff (open):** baking `SMS_WEBHOOK_SECRET` into a publicly-downloadable APK exposes the shared HMAC secret. Acceptable only for a single controlled device; flagged for redesign (per-device asymmetric keys / restricted download).
