#!/usr/bin/env bash
# ============================================================
# RCS Sender 빌드 환경 확인 스크립트
#
# Gradle  : replit.nix 의 pkgs.gradle (Nix 패키지 — 항상 가용)
# Android SDK : artifacts/rcs-sender/.android-sdk/
#              (워크스페이스 내부 — 컨테이너 재시작 후에도 유지)
#
# 사용법:
#   bash scripts/setup-android-build.sh      # 환경 확인 + 없으면 설치
#   source scripts/setup-android-build.sh    # 환경변수를 현재 셸에 적용
# ============================================================
set -e

WORKSPACE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SDK_DIR="$WORKSPACE_ROOT/artifacts/rcs-sender/.android-sdk"
CMDLINE="$SDK_DIR/cmdline-tools/latest"

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'
ok()   { echo -e "${GREEN}✓${NC} $1"; }
warn() { echo -e "${YELLOW}⚠${NC} $1"; }

echo "=== RCS Sender 빌드 환경 확인 ==="

# ── 1. Java 확인 ─────────────────────────────────────────────
if command -v java &>/dev/null; then
  export JAVA_HOME=$(dirname $(dirname $(readlink -f $(which java))))
  ok "Java: $(java -version 2>&1 | head -1)"
else
  echo -e "${RED}✗${NC} Java 없음 — replit.nix에 pkgs.openjdk17 확인 필요" >&2
  exit 1
fi

# ── 2. Gradle 확인 (Nix 패키지) ──────────────────────────────
if command -v gradle &>/dev/null; then
  ok "Gradle: $(gradle --version 2>&1 | grep '^Gradle')"
else
  echo -e "${RED}✗${NC} gradle 없음 — Nix 패키지가 아직 적용 안 됨. 워크플로 재시작 필요" >&2
  exit 1
fi

# ── 3. Android SDK cmdline-tools 확인 / 설치 ─────────────────
if [ ! -f "$CMDLINE/bin/sdkmanager" ]; then
  warn "cmdline-tools 없음 — $SDK_DIR 에 다운로드 중 (~60MB)..."
  mkdir -p "$SDK_DIR/cmdline-tools"
  wget -q "https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip" \
       -O /tmp/cmdline-tools.zip
  unzip -q /tmp/cmdline-tools.zip -d /tmp/cmdline-raw
  mv /tmp/cmdline-raw/cmdline-tools "$CMDLINE"
  rm -f /tmp/cmdline-tools.zip
  ok "cmdline-tools 설치 완료"
else
  ok "cmdline-tools: $CMDLINE"
fi

export PATH="$PATH:$CMDLINE/bin"

# ── 4. 라이선스 자동 수락 ─────────────────────────────────────
yes | sdkmanager --licenses > /dev/null 2>&1
ok "SDK 라이선스 수락"

# ── 5. platforms;android-34 ──────────────────────────────────
if [ ! -f "$SDK_DIR/platforms/android-34/android.jar" ]; then
  warn "platforms;android-34 없음 — 설치 중..."
  sdkmanager "platforms;android-34" 2>&1 | tail -3
  ok "platforms;android-34 설치 완료"
else
  ok "platforms;android-34: 설치됨"
fi

# ── 6. build-tools;34.0.0 ────────────────────────────────────
if [ ! -f "$SDK_DIR/build-tools/34.0.0/aapt2" ]; then
  warn "build-tools;34.0.0 없음 — 설치 중..."
  sdkmanager "build-tools;34.0.0" 2>&1 | tail -3
  ok "build-tools;34.0.0 설치 완료"
else
  ok "build-tools;34.0.0: 설치됨"
fi

# ── 7. 환경변수 설정 ─────────────────────────────────────────
export ANDROID_HOME="$SDK_DIR"
export ANDROID_SDK_ROOT="$SDK_DIR"

echo ""
echo "=== 환경 준비 완료 ==="
echo "  ANDROID_HOME = $ANDROID_HOME"
echo "  JAVA_HOME    = $JAVA_HOME"
echo "  Gradle       = $(which gradle)"
echo ""
echo "빌드 명령:"
echo "  bash artifacts/rcs-sender/build-apk.sh"
echo ""
echo "또는 직접:"
echo "  cd artifacts/rcs-sender"
echo "  ANDROID_HOME=$ANDROID_HOME gradle assembleDebug --no-parallel"
