#!/usr/bin/env bash
# SMS Receiver APK 빌드 스크립트
# Gradle/NDK/EAS 불필요 — javac + aapt2 + d8 + apksigner 직접 사용
# 디스크 사용량: 수십MB (vs Gradle 방식 2-4GB)
set -e
export JAVA_TOOL_OPTIONS="-XX:-UsePerfData"

ANDROID_HOME="${ANDROID_HOME:-$HOME/android-sdk}"
BUILD_TOOLS="$ANDROID_HOME/build-tools/34.0.0"
PLATFORM_JAR="$ANDROID_HOME/platforms/android-34/android.jar"
PROJECT_DIR="/tmp/sms-apk-build"
OUT_DIR="$PROJECT_DIR/build"
WORKSPACE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SRC_DIR="$WORKSPACE_DIR/artifacts/sms-receiver/apk-src"
DEST_APK="$WORKSPACE_DIR/artifacts/sms-receiver/sms-receiver.apk"

# 빌드 소스는 apk-src/ 디렉토리에서 읽음
rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR/classes" "$OUT_DIR/res-compiled" "$OUT_DIR/gen"

echo "=== 1. 리소스 컴파일 ==="
"$BUILD_TOOLS/aapt2" compile --dir "$SRC_DIR/res" -o "$OUT_DIR/res-compiled/"

echo "=== 2. APK 링크 + R.java 생성 ==="
"$BUILD_TOOLS/aapt2" link \
  -o "$OUT_DIR/app-unsigned.apk" \
  --manifest "$SRC_DIR/AndroidManifest.xml" \
  -I "$PLATFORM_JAR" \
  --java "$OUT_DIR/gen" \
  $OUT_DIR/res-compiled/*.flat

echo "=== 3. Java 컴파일 ==="
javac -source 8 -target 8 -classpath "$PLATFORM_JAR" \
  -d "$OUT_DIR/classes" \
  $(find "$SRC_DIR/src" -name "*.java") \
  $(find "$OUT_DIR/gen" -name "*.java")

echo "=== 4. DEX 변환 ==="
"$BUILD_TOOLS/d8" \
  --output "$OUT_DIR/" \
  --lib "$PLATFORM_JAR" \
  $(find "$OUT_DIR/classes" -name "*.class")

echo "=== 5. DEX → APK 삽입 ==="
cp "$OUT_DIR/app-unsigned.apk" "$OUT_DIR/app-with-dex.apk"
cd "$OUT_DIR" && jar uf app-with-dex.apk classes.dex && cd "$WORKSPACE_DIR"

echo "=== 6. 키스토어 생성 (최초 1회) ==="
KEYSTORE="$WORKSPACE_DIR/artifacts/sms-receiver/debug.keystore"
if [ ! -f "$KEYSTORE" ]; then
  keytool -genkey -v \
    -keystore "$KEYSTORE" \
    -alias androiddebugkey \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass android -keypass android \
    -dname "CN=VerifyMe,O=VerifyMe,C=KR"
fi

echo "=== 7. APK 서명 ==="
"$BUILD_TOOLS/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-pass pass:android \
  --key-pass pass:android \
  --out "$DEST_APK" \
  "$OUT_DIR/app-with-dex.apk"

echo ""
echo "✅ 빌드 완료: $DEST_APK"
ls -lh "$DEST_APK"
