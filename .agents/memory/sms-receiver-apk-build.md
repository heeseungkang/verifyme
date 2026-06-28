---
name: SMS Receiver APK — what's installed, how to build, install pitfalls
description: The distributed APK is the pure-Java apk-src build (not Expo); build method, signing, and the manifest elements that break sideload install.
---

# SMS Receiver APK

The downloadable `artifacts/sms-receiver/sms-receiver.apk` is the **pure-Java** app built from `artifacts/sms-receiver/apk-src/` — ~21KB, single `classes.dex`. It is **NOT** the Expo React Native app in the same artifact dir. Debug the Java sources (`MainActivity.java`, `SmsBroadcastReceiver.java`), not the Expo screens.

**How to build:** `bash scripts/build-apk.sh`. Uses a local Android SDK at `$HOME/android-sdk` (build-tools/34.0.0 + platform android-34) with `aapt2 + javac + d8 + apksigner`. No Gradle/NDK/EAS. The SDK is **not** in `replit.nix` and exists only under `$HOME/android-sdk`.

**Build-time injection:** the script copies `apk-src` to a temp dir and seds `__WEBHOOK_URL__` (env `WEBHOOK_URL`, default stable prod `https://api.verify.me.kr/api/v1/sms/webhook`) into the Java source. `__WEBHOOK_SECRET__` is replaced with an **empty string** — no secret is baked anymore (per-device secret model; operator pastes it into the app once). `MainActivity` seeds the URL into SharedPreferences on first launch so the receiver always has config even if the user never taps Save.

**Forwarding does NOT need a foreground service.** The actual SMS→webhook POST happens entirely in `SmsBroadcastReceiver.onReceive` (statically-registered `SMS_RECEIVED` receiver; the system wakes it even when the app process is dead). A foreground service adds nothing to forwarding — it was only a "keep process alive" notification.

**Install-break pitfall (root cause of "APK won't install even after uninstall"):** adding API-34-only foreground-service manifest elements breaks sideload install on phones running Android < 12. Specifically a `<property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE">` under `<service>`, `android:foregroundServiceType="specialUse"`, and the `FOREGROUND_SERVICE_SPECIAL_USE` permission. The `<property>` tag (added API 31) makes older PackageParsers fail with INSTALL_PARSE_FAILED_MANIFEST_MALFORMED.
**Why:** the minimal manifest (only RECEIVE_SMS/READ_SMS/INTERNET + activity + receiver) installs on every Android 8.0+ device; the FGS additions were the only meaningful diff from the version that installed fine.
**How to apply:** keep the manifest minimal. Do not re-introduce a foreground service / `<property>` / specialUse unless you confirm every target phone is Android 12+. Signing scheme is NOT the culprit (both working and broken builds were v1=false, v2+v3=true).

**Signing gotcha:** `debug.keystore` (now committed, alias androiddebugkey) must be preserved. If missing it regenerates → new signature → Android refuses in-place update. With it committed, future rebuilds install in-place; a one-time uninstall is only needed when migrating off the lost original key. Keystore credentials are standard debug defaults — do not commit production credentials here.

**Security tradeoff (open):** committing the signing keystore lets anyone with repo access sign a "valid update" for the same package. Rotate to a private release keystore before broad distribution.
