#!/usr/bin/env bash
# ============================================================
# RCS Sender APK 빌드 스크립트
#
# Gradle  : gradle-wrapper.jar (git에 포함, 43KB) → Gradle 8.6 자동 다운로드
#           캐시: ~/.gradle/wrapper/dists/gradle-8.6-bin/
# Android SDK : artifacts/rcs-sender/.android-sdk/
#              (워크스페이스 내부 — 없으면 자동 다운로드)
#
# 사용법:
#   bash artifacts/rcs-sender/build-apk.sh
# ============================================================
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SDK_DIR="$SCRIPT_DIR/.android-sdk"
CMDLINE="$SDK_DIR/cmdline-tools/latest"
export JAVA_HOME=$(dirname $(dirname $(readlink -f $(which java))))
export ANDROID_HOME="$SDK_DIR"

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
ok()   { echo -e "${GREEN}✓${NC} $*"; }
warn() { echo -e "${YELLOW}⚠${NC} $*"; }

echo "=== RCS Sender APK 빌드 ==="
echo "  SDK_DIR  : $SDK_DIR"
echo "  JAVA_HOME: $JAVA_HOME"

# ── 1. Android SDK cmdline-tools 확인 / 자동 설치 ─────────────
if [ ! -f "$CMDLINE/bin/sdkmanager" ]; then
  warn "Android SDK cmdline-tools 없음 — 다운로드 중 (~60MB)..."
  mkdir -p "$SDK_DIR/cmdline-tools"
  wget -q "https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip" \
       -O /tmp/cmdline-tools.zip
  unzip -q /tmp/cmdline-tools.zip -d /tmp/cmdline-raw
  mv /tmp/cmdline-raw/cmdline-tools "$CMDLINE"
  rm -f /tmp/cmdline-tools.zip
  ok "cmdline-tools 설치 완료"
fi

export PATH="$PATH:$CMDLINE/bin"
yes | sdkmanager --licenses > /dev/null 2>&1

if [ ! -f "$SDK_DIR/platforms/android-34/android.jar" ]; then
  warn "platforms;android-34 없음 — 설치 중..."
  sdkmanager "platforms;android-34" 2>&1 | tail -3
fi

if [ ! -f "$SDK_DIR/build-tools/34.0.0/aapt2" ]; then
  warn "build-tools;34.0.0 없음 — 설치 중..."
  sdkmanager "build-tools;34.0.0" 2>&1 | tail -3
fi

ok "Android SDK 준비 완료"

# ── 2. Gradle 8.6 바이너리 위치 결정 ─────────────────────────
# 우선순위: ①캐시된 Gradle 8.6 ②wrapper JAR로 신규 다운로드
GRADLE_CACHE=$(ls ~/.gradle/wrapper/dists/gradle-8.6-bin/*/gradle-8.6/bin/gradle 2>/dev/null | head -1)
if [ -n "$GRADLE_CACHE" ]; then
  GRADLE_CMD="$GRADLE_CACHE"
  ok "Gradle 8.6 (캐시): $GRADLE_CMD"
else
  warn "Gradle 8.6 캐시 없음 — gradle-wrapper.jar로 다운로드..."
  # wrapper JAR은 git에 포함(43KB) → 항상 존재하며 Gradle 8.6을 자동 다운로드
  GRADLE_CMD="java_wrapper"
fi

# ── 3. 빌드 ───────────────────────────────────────────────────
cd "$SCRIPT_DIR"
ok "Gradle 빌드 시작..."

if [ "$GRADLE_CMD" = "java_wrapper" ]; then
  java -cp gradle/wrapper/gradle-wrapper.jar \
       org.gradle.wrapper.GradleWrapperMain \
       assembleDebug --no-parallel
else
  "$GRADLE_CMD" assembleDebug --no-parallel
fi

APK="$SCRIPT_DIR/app/build/outputs/apk/debug/app-debug.apk"
if [ -f "$APK" ]; then
  SIZE=$(du -h "$APK" | cut -f1)
  ok "APK 생성 완료: $APK ($SIZE)"
  cp "$APK" /home/runner/workspace/rcs-sender-apk.zip
  ok "복사 완료: /home/runner/workspace/rcs-sender-apk.zip"
else
  echo "빌드 실패 — APK 파일을 찾을 수 없습니다." >&2
  exit 1
fi
