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

# 빌드 소스는 apk-src/ 디렉토리에서 읽되, secret 주입을 위해 임시 복사본을 만든다.
# (secret을 저장소 소스에 커밋하지 않기 위함)
rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR/classes" "$OUT_DIR/res-compiled" "$OUT_DIR/gen"

WORK_SRC="$PROJECT_DIR/src-injected"
rm -rf "$WORK_SRC"
mkdir -p "$WORK_SRC"
cp -r "$SRC_DIR/." "$WORK_SRC/"

echo "=== 0. webhook URL/secret 주입 ==="
# Webhook URL: WEBHOOK_URL 환경변수 우선, 없으면 안정 운영 도메인 사용.
# 운영 라우팅은 path 기반: <stable-domain>/api/v1/... → api-server 로 연결됨
# (검증: api.verify.me.kr/api/healthz → 200, 잘못된 HMAC → 401).
# dev 도메인은 워크스페이스가 잠들면 사라지므로 기본값으로 쓰지 않는다.
DEFAULT_WEBHOOK_URL="https://api.verify.me.kr/api/v1/sms/webhook"
WEBHOOK_URL="${WEBHOOK_URL:-$DEFAULT_WEBHOOK_URL}"
URL_ESCAPED=$(printf '%s' "$WEBHOOK_URL" | sed -e 's/[\/&|]/\\&/g')
find "$WORK_SRC/src" -name "*.java" -exec sed -i "s|__WEBHOOK_URL__|$URL_ESCAPED|g" {} +
echo "  ✓ Webhook URL 주입: $WEBHOOK_URL"

# 보안: APK 바이너리에는 어떤 webhook secret도 굽지 않는다.
# 과거에는 전역 SMS_WEBHOOK_SECRET을 박았고, 이 APK가 누구나 다운로드 가능했기에
# 시크릿을 추출해 웹훅을 위조할 수 있었다. 이제는 기기별 secret을 서버(admin
# 콘솔 → SMS Receiver 페이지)에서 발급받아 앱 설정 화면에 1회 입력한다.
# 플레이스홀더는 빈 문자열로 치환 → 앱은 secret 없이 시작하고, 운영자가 입력한다.
find "$WORK_SRC/src" -name "*.java" -exec sed -i "s|__WEBHOOK_SECRET__||g" {} +
echo "  ✓ webhook secret 미주입 (기기별 secret을 앱에서 입력) "

echo "=== 1. 리소스 컴파일 ==="
"$BUILD_TOOLS/aapt2" compile --dir "$WORK_SRC/res" -o "$OUT_DIR/res-compiled/"

echo "=== 2. APK 링크 + R.java 생성 ==="
"$BUILD_TOOLS/aapt2" link \
  -o "$OUT_DIR/app-unsigned.apk" \
  --manifest "$WORK_SRC/AndroidManifest.xml" \
  -I "$PLATFORM_JAR" \
  --java "$OUT_DIR/gen" \
  $OUT_DIR/res-compiled/*.flat

echo "=== 3. Java 컴파일 ==="
javac -source 8 -target 8 -classpath "$PLATFORM_JAR" \
  -d "$OUT_DIR/classes" \
  $(find "$WORK_SRC/src" -name "*.java") \
  $(find "$OUT_DIR/gen" -name "*.java")

echo "=== 4. DEX 변환 ==="
"$BUILD_TOOLS/d8" \
  --output "$OUT_DIR/" \
  --lib "$PLATFORM_JAR" \
  $(find "$OUT_DIR/classes" -name "*.class")

echo "=== 5. DEX → APK 삽입 (비압축 Stored) ==="
# Android는 classes.dex를 비압축(Stored)으로 요구: mmap으로 직접 읽기 때문.
# jar uf는 DEFLATE로 압축하므로 사용 금지. zip -j -0으로 비압축 삽입.
cp "$OUT_DIR/app-unsigned.apk" "$OUT_DIR/app-with-dex.apk"
cd "$OUT_DIR" && jar u0f app-with-dex.apk classes.dex && cd "$WORKSPACE_DIR"

echo "=== 5.5. zipalign (4바이트 정렬) ==="
"$BUILD_TOOLS/zipalign" -f 4 \
  "$OUT_DIR/app-with-dex.apk" \
  "$OUT_DIR/app-aligned.apk"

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
  "$OUT_DIR/app-aligned.apk"

echo "=== 8. 산출물 검증 (플레이스홀더 미치환 / URL 주입 확인) ==="
# 설정 누락으로 SMS가 조용히 버려지는 회귀를 막기 위해, 서명된 APK의
# classes.dex를 직접 검사한다. 미치환 플레이스홀더가 남아있거나 webhook URL이
# 없으면 빌드를 실패시켜 잘못된 APK가 배포되지 않게 한다.
VERIFY_DIR="$PROJECT_DIR/verify"
rm -rf "$VERIFY_DIR"
mkdir -p "$VERIFY_DIR"
unzip -o -d "$VERIFY_DIR" "$DEST_APK" classes.dex >/dev/null
if grep -aq "__WEBHOOK" "$VERIFY_DIR/classes.dex"; then
  echo "  ✗ classes.dex에 미치환 플레이스홀더(__WEBHOOK*)가 남아있음 — 빌드 실패" >&2
  exit 1
fi
if ! grep -aqF "$WEBHOOK_URL" "$VERIFY_DIR/classes.dex"; then
  echo "  ✗ classes.dex에서 webhook URL을 찾을 수 없음: $WEBHOOK_URL — 빌드 실패" >&2
  exit 1
fi
echo "  ✓ 플레이스홀더 없음 + webhook URL 주입 확인"

echo ""
echo "✅ 빌드 완료: $DEST_APK"
ls -lh "$DEST_APK"
