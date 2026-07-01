#!/usr/bin/env bash
# build-apk.sh — Verifyme SMS Receiver APK 빌드 스크립트
#
# 환경변수:
#   WEBHOOK_BASE_URL  포워딩 대상 서버 origin (기본값: https://api.verify.me.kr)
#                     예) WEBHOOK_BASE_URL=https://my-server.example.com ./build-apk.sh
#
# 전제 조건:
#   - Android SDK (ANDROID_HOME 또는 ANDROID_SDK_ROOT 설정)
#   - JDK 11+
#   - apksigner, aapt, d8(또는 dx) 명령 사용 가능
#
# 사용법:
#   export WEBHOOK_BASE_URL="https://api.verify.me.kr"   # 기본값 (생략 가능)
#   ./build-apk.sh
#
# 출력: sms-receiver-signed.apk (상위 디렉토리)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="$(dirname "$SCRIPT_DIR")"

WEBHOOK_BASE_URL="${WEBHOOK_BASE_URL:-https://api.verify.me.kr}"
WEBHOOK_BASE_URL="${WEBHOOK_BASE_URL%/}"  # 후행 슬래시 제거

echo "[build-apk] WEBHOOK_BASE_URL = ${WEBHOOK_BASE_URL}"

# ── 임시 작업 디렉토리 ───────────────────────────────────────────────────────
BUILD_TMP="$(mktemp -d)"
trap 'rm -rf "$BUILD_TMP"' EXIT

SRC_TMP="${BUILD_TMP}/src"
cp -r "${SCRIPT_DIR}/src" "${SRC_TMP}"

# ── DEFAULT_WEBHOOK_BASE_URL 치환 ────────────────────────────────────────────
echo "[build-apk] 기본 URL 치환: https://api.verify.me.kr → ${WEBHOOK_BASE_URL}"
find "${SRC_TMP}" -name "*.java" -exec \
  sed -i "s|https://api\.verify\.me\.kr|${WEBHOOK_BASE_URL}|g" {} +

# 치환 결과 확인 — 치환 후에도 기존 도메인이 남아 있으면 경고
LEFTOVER=$(grep -r "api\.verify\.me\.kr" "${SRC_TMP}" || true)
if [ -n "$LEFTOVER" ]; then
  echo "[build-apk] WARNING: 치환 후에도 api.verify.me.kr 가 남아 있습니다:" >&2
  echo "$LEFTOVER" >&2
fi

# ── Android SDK 경로 탐색 ────────────────────────────────────────────────────
ANDROID_SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [ -z "$ANDROID_SDK" ]; then
  echo "[build-apk] ERROR: ANDROID_HOME 또는 ANDROID_SDK_ROOT 가 설정되어 있지 않습니다." >&2
  exit 1
fi

# 최신 build-tools 버전 자동 탐색
BUILD_TOOLS=$(ls -d "${ANDROID_SDK}/build-tools"/*/ 2>/dev/null | sort -V | tail -1)
if [ -z "$BUILD_TOOLS" ]; then
  echo "[build-apk] ERROR: Android build-tools 를 찾을 수 없습니다." >&2
  exit 1
fi
echo "[build-apk] build-tools: ${BUILD_TOOLS}"

ANDROID_JAR=$(ls "${ANDROID_SDK}/platforms/android-"*/android.jar 2>/dev/null | sort -V | tail -1)
if [ -z "$ANDROID_JAR" ]; then
  echo "[build-apk] ERROR: android.jar 를 찾을 수 없습니다." >&2
  exit 1
fi

AAPT="${BUILD_TOOLS}/aapt"
D8="${BUILD_TOOLS}/d8"
APKSIGNER="${BUILD_TOOLS}/apksigner"
KEYSTORE="${SCRIPT_DIR}/../debug.keystore"

# ── 1. 리소스 패키징 ─────────────────────────────────────────────────────────
GEN_DIR="${BUILD_TMP}/gen"
OBJ_DIR="${BUILD_TMP}/obj"
DEX_DIR="${BUILD_TMP}/dex"
APK_UNSIGNED="${BUILD_TMP}/unsigned.apk"
APK_SIGNED="${OUT_DIR}/sms-receiver-signed.apk"

mkdir -p "$GEN_DIR" "$OBJ_DIR" "$DEX_DIR"

echo "[build-apk] aapt — 리소스 패키징..."
"${AAPT}" package -f -m \
  -J "${GEN_DIR}" \
  -M "${SCRIPT_DIR}/AndroidManifest.xml" \
  -S "${SCRIPT_DIR}/res" \
  -I "${ANDROID_JAR}"

# ── 2. Java 컴파일 ───────────────────────────────────────────────────────────
echo "[build-apk] javac — 컴파일..."
JAVA_SRCS=$(find "${SRC_TMP}" "${GEN_DIR}" -name "*.java")
# shellcheck disable=SC2086
javac -source 8 -target 8 \
  -cp "${ANDROID_JAR}" \
  -d "${OBJ_DIR}" \
  $JAVA_SRCS

# ── 3. DEX 변환 ──────────────────────────────────────────────────────────────
echo "[build-apk] d8 — DEX 변환..."
CLASS_FILES=$(find "${OBJ_DIR}" -name "*.class")
# shellcheck disable=SC2086
"${D8}" --output "${DEX_DIR}" $CLASS_FILES

# ── 4. APK 조립 ──────────────────────────────────────────────────────────────
echo "[build-apk] aapt — APK 조립..."
"${AAPT}" package -f \
  -M "${SCRIPT_DIR}/AndroidManifest.xml" \
  -S "${SCRIPT_DIR}/res" \
  -I "${ANDROID_JAR}" \
  -F "${APK_UNSIGNED}"

cd "${DEX_DIR}" && "${AAPT}" add "${APK_UNSIGNED}" classes.dex && cd -

# ── 5. 서명 ──────────────────────────────────────────────────────────────────
echo "[build-apk] apksigner — APK 서명..."
"${APKSIGNER}" sign \
  --ks "${KEYSTORE}" \
  --ks-key-alias androiddebugkey \
  --ks-pass pass:android \
  --key-pass pass:android \
  --out "${APK_SIGNED}" \
  "${APK_UNSIGNED}"

echo "[build-apk] 완료: ${APK_SIGNED}"
