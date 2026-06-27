#!/usr/bin/env bash
# ============================================================
# build-apk.sh — SMS Receiver Android APK 로컬 빌드
# Expo 계정 불필요. JDK 17 + Android SDK만 사용.
# ============================================================
set -euo pipefail

WORKSPACE_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SMS_DIR="$WORKSPACE_ROOT/artifacts/sms-receiver"
ANDROID_SDK_DIR="$HOME/android-sdk"
CMDLINE_TOOLS_VERSION="11076708"
CMDLINE_TOOLS_URL="https://dl.google.com/android/repository/commandlinetools-linux-${CMDLINE_TOOLS_VERSION}_latest.zip"

echo "==> [1/5] Java 확인"
java -version

echo ""
echo "==> [2/5] Android SDK 설정"
if [ ! -d "$ANDROID_SDK_DIR/cmdline-tools/latest/bin" ]; then
  echo "  Android command-line tools 다운로드 중 (~130MB)..."
  mkdir -p /tmp/android-setup
  curl -L --progress-bar "$CMDLINE_TOOLS_URL" -o /tmp/android-setup/cmdline-tools.zip
  mkdir -p "$ANDROID_SDK_DIR/cmdline-tools"
  unzip -q /tmp/android-setup/cmdline-tools.zip -d /tmp/android-setup/
  mv /tmp/android-setup/cmdline-tools "$ANDROID_SDK_DIR/cmdline-tools/latest"
  rm -rf /tmp/android-setup
  echo "  다운로드 완료"
else
  echo "  cmdline-tools 이미 존재, 건너뜀"
fi

export ANDROID_HOME="$ANDROID_SDK_DIR"
export ANDROID_SDK_ROOT="$ANDROID_SDK_DIR"
export PATH="$PATH:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools"

if [ ! -d "$ANDROID_SDK_DIR/build-tools/34.0.0" ]; then
  echo "  SDK 라이선스 동의 및 컴포넌트 설치 중..."
  yes | sdkmanager --licenses > /dev/null 2>&1 || true
  sdkmanager "platform-tools" "platforms;android-34" "build-tools;34.0.0"
  echo "  SDK 설치 완료"
else
  echo "  SDK 컴포넌트 이미 설치됨, 건너뜀"
fi

echo ""
echo "==> [3/5] expo prebuild (네이티브 Android 프로젝트 생성)"
cd "$SMS_DIR"
EXPO_NO_TELEMETRY=1 pnpm exec expo prebuild --platform android --no-install --clean 2>&1

echo ""
echo "==> [4/5] Gradle로 APK 빌드 (debug)"
cd "$SMS_DIR/android"
chmod +x gradlew
ANDROID_HOME="$ANDROID_SDK_DIR" JAVA_HOME="$(dirname $(dirname $(readlink -f $(which java))))" \
  ./gradlew assembleDebug --no-daemon 2>&1

echo ""
echo "==> [5/5] APK 복사"
APK_SRC="$SMS_DIR/android/app/build/outputs/apk/debug/app-debug.apk"
APK_DEST="$SMS_DIR/sms-receiver.apk"
cp "$APK_SRC" "$APK_DEST"

SIZE=$(du -sh "$APK_DEST" | cut -f1)
echo ""
echo "======================================================"
echo "  빌드 완료!"
echo "  파일: $APK_DEST"
echo "  크기: $SIZE"
echo "======================================================"
echo ""
echo "다음 단계:"
echo "  - 폰 브라우저에서 아래 URL 열어 설치:"
echo "  - https://api.verify.me.kr/api/v1/sms-receiver.apk"
echo "  - (개발 중) 또는 어드민 대시보드 > SMS 수신기 APK 페이지에서 다운로드"
