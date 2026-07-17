#!/usr/bin/env bash
# ============================================================
# RCS Sender 빌드 환경 설정 스크립트
# 영구 홈 디렉토리(~/android-sdk, ~/.gradle)를 사용하므로
# 세션 간 재설치 없이 계속 사용 가능합니다.
#
# 사용법:
#   source scripts/setup-android-build.sh   # 환경변수 적용
#   bash scripts/setup-android-build.sh     # 설치 후 환경변수 출력
# ============================================================
set -e

ANDROID_SDK_HOME="$HOME/android-sdk"
CMDLINE_TOOLS="$ANDROID_SDK_HOME/cmdline-tools/latest"
REQUIRED_PLATFORM="android-34"
REQUIRED_BUILD_TOOLS="34.0.0"

# ── 색상 출력 ────────────────────────────────────────────────
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

ok()   { echo -e "${GREEN}✓${NC} $1"; }
warn() { echo -e "${YELLOW}⚠${NC} $1"; }
info() { echo -e "  $1"; }

echo "=== RCS Sender 빌드 환경 확인 ==="

# ── 1. Java 확인 ─────────────────────────────────────────────
if command -v java &>/dev/null; then
  JAVA_VER=$(java -version 2>&1 | head -1)
  ok "Java: $JAVA_VER"
  export JAVA_HOME=$(dirname $(dirname $(readlink -f $(which java))))
else
  echo -e "${RED}✗${NC} Java가 없습니다. 'replit.nix'에 pkgs.openjdk17를 추가하세요." >&2
  exit 1
fi

# ── 2. Android SDK cmdline-tools ─────────────────────────────
if [ ! -f "$CMDLINE_TOOLS/bin/sdkmanager" ]; then
  warn "cmdline-tools 없음 — 다운로드 중..."
  mkdir -p "$ANDROID_SDK_HOME/cmdline-tools"
  cd "$ANDROID_SDK_HOME/cmdline-tools"
  curl -fsSL "https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip" \
    -o cmdline-tools.zip
  unzip -q cmdline-tools.zip && mv cmdline-tools latest
  rm cmdline-tools.zip
  ok "cmdline-tools 설치 완료"
else
  ok "cmdline-tools: $CMDLINE_TOOLS/bin/sdkmanager"
fi

export PATH="$PATH:$CMDLINE_TOOLS/bin"

# ── 3. 라이선스 자동 수락 ─────────────────────────────────────
yes | sdkmanager --licenses > /dev/null 2>&1
ok "SDK 라이선스 수락"

# ── 4. platforms;android-34 ──────────────────────────────────
if [ ! -f "$ANDROID_SDK_HOME/platforms/$REQUIRED_PLATFORM/android.jar" ]; then
  warn "platforms;$REQUIRED_PLATFORM 없음 — 설치 중..."
  sdkmanager "platforms;$REQUIRED_PLATFORM" 2>&1 | tail -3
  ok "platforms;$REQUIRED_PLATFORM 설치 완료"
else
  ok "platforms;$REQUIRED_PLATFORM: 설치됨"
fi

# ── 5. build-tools;34.0.0 ────────────────────────────────────
if [ ! -f "$ANDROID_SDK_HOME/build-tools/$REQUIRED_BUILD_TOOLS/aapt2" ]; then
  warn "build-tools;$REQUIRED_BUILD_TOOLS 없음 — 설치 중..."
  sdkmanager "build-tools;$REQUIRED_BUILD_TOOLS" 2>&1 | tail -3
  ok "build-tools;$REQUIRED_BUILD_TOOLS 설치 완료"
else
  ok "build-tools;$REQUIRED_BUILD_TOOLS: 설치됨"
fi

# ── 6. 환경변수 설정 ─────────────────────────────────────────
export ANDROID_HOME="$ANDROID_SDK_HOME"
export PATH="$PATH:$ANDROID_HOME/platform-tools"

echo ""
echo "=== 환경변수 ==="
echo "  ANDROID_HOME=$ANDROID_HOME"
echo "  JAVA_HOME=$JAVA_HOME"
echo ""
# ── 7. Gradle 8.6 바이너리 ────────────────────────────────────
GRADLE_HOME="$HOME/gradle-8.6"
if [ ! -f "$GRADLE_HOME/bin/gradle" ]; then
  warn "Gradle 8.6 없음 — ~/gradle-8.6에 설치 중..."
  GRADLE_ZIP="/tmp/gradle-8.6-bin.zip"
  curl -fsSL "https://services.gradle.org/distributions/gradle-8.6-bin.zip" -o "$GRADLE_ZIP"
  mkdir -p "$HOME"
  unzip -q "$GRADLE_ZIP" -d "$HOME"
  rm -f "$GRADLE_ZIP"
  ok "Gradle 8.6 설치 완료: $GRADLE_HOME/bin/gradle"
else
  ok "Gradle 8.6: $GRADLE_HOME/bin/gradle"
fi
export PATH="$PATH:$GRADLE_HOME/bin"

echo ""
echo "=== 환경변수 (추가됨) ==="
echo "  GRADLE_HOME=$GRADLE_HOME"
echo ""
echo "=== 빌드 명령 ==="
echo "  cd artifacts/rcs-sender"
echo "  export ANDROID_HOME=$ANDROID_HOME"
echo "  export JAVA_HOME=$JAVA_HOME"
echo "  gradle assembleDebug --no-parallel"
echo "  # (APK → app/build/outputs/apk/debug/app-debug.apk)"
echo ""
echo "gradle.properties 설정: -Xmx2g (Kotlin 컴파일에 충분한 메모리 필요)"
