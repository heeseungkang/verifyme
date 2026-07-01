# SMS Receiver APK 빌드 가이드

## 빠른 시작 — GitHub Actions (권장)

Android SDK 없이도 GitHub에서 APK를 빌드할 수 있습니다.

1. GitHub 저장소 → **Actions** → **"Build SMS Receiver APK"** → **Run workflow**
2. `webhook_base_url` 에 실제 서버 origin 입력 (예: `https://api.example.com`)
3. 완료 후 **Artifacts** 탭에서 `sms-receiver-signed-apk` 다운로드

> 참고: `apk-src/` 내 소스 변경 후 `main` 브랜치 push 시에도 자동 빌드됩니다
> (기본 URL `https://api.verify.me.kr` 사용).

---

## 로컬 빌드 — Android SDK 필요

### 전제 조건

| 도구 | 버전 | 설치 방법 |
|------|------|-----------|
| JDK | 11 이상 (17 권장) | `brew install openjdk@17` / `apt install openjdk-17-jdk` |
| Android SDK | build-tools 33.0.0+ | [Android Studio](https://developer.android.com/studio) 또는 cmdline-tools |

Android SDK 설치 후 환경변수 설정:
```bash
export ANDROID_HOME=$HOME/Library/Android/sdk          # macOS
export ANDROID_HOME=$HOME/Android/Sdk                 # Linux
export PATH=$PATH:$ANDROID_HOME/build-tools/35.0.0
```

필요한 SDK 컴포넌트 설치:
```bash
sdkmanager "build-tools;35.0.0" "platforms;android-34"
```

### 빌드 실행

```bash
cd artifacts/sms-receiver/apk-src

# 기본 URL 사용 (https://api.verify.me.kr)
./build-apk.sh

# 또는 사용자 지정 URL
WEBHOOK_BASE_URL=https://api.example.com ./build-apk.sh
```

출력물: `artifacts/sms-receiver/sms-receiver-signed.apk`

---

## 빌드 파이프라인 요약

```
apk-src/src/**/*.java
      ↓  sed: DEFAULT_WEBHOOK_BASE_URL 치환 (임시 복사본)
      ↓  aapt: AndroidManifest.xml + res/ → R.java 생성
      ↓  javac: .java → .class
      ↓  d8: .class → classes.dex
      ↓  aapt: resources + classes.dex → unsigned.apk
      ↓  apksigner: debug.keystore로 서명
artifacts/sms-receiver/sms-receiver-signed.apk
```

### 서명 키 (debug.keystore)

현재 빌드는 `artifacts/sms-receiver/debug.keystore`(저장소 포함)를 사용합니다.

| 항목 | 값 |
|------|----|
| alias | `androiddebugkey` |
| keystore password | `android` |
| key password | `android` |

> ⚠️ **Remix 후 배포용 빌드**: 개인 keystore를 새로 생성해 교체하세요.
>
> ```bash
> keytool -genkey -v -keystore my-release.keystore \
>   -alias mykey -keyalg RSA -keysize 2048 -validity 10000
> ```
>
> `build-apk.sh` 내 `KEYSTORE`, `--ks-key-alias`, `--ks-pass`, `--key-pass` 값을 업데이트하거나
> 환경변수로 주입하세요.

---

## 빌드 후 기기에 설치

```bash
adb install artifacts/sms-receiver/sms-receiver-signed.apk
```

설치 후 앱에서:
1. **Webhook URL** → 서버의 `/api/v1/sms/webhook` 전체 URL
2. **Webhook Secret** → 어드민 콘솔에서 발급한 기기 secret
3. SMS 권한 허용 → SMS 수신 테스트
