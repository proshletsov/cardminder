#!/usr/bin/env bash
# Сборка единого Android APK CardMinder (локальный сейф, без собственного сервера).
# Чистый WebView + Java без Gradle; в APK нет зашитых URL/токена/реальных данных.
# Требования: JDK 17/21, Android SDK cmdline-tools + platforms;android-35 + build-tools;35.0.0.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

ANDROID_HOME="${ANDROID_HOME:-/opt/android-sdk}"
if [ -z "${JAVA_HOME:-}" ] && command -v javac >/dev/null 2>&1; then
  JAVA_HOME="$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")"
fi
export JAVA_HOME

TOOL="$ANDROID_HOME/build-tools/35.0.0"
PLATFORM="$ANDROID_HOME/platforms/android-35/android.jar"

# Опционально версия APK задаётся окружением (CI берёт её из тега релиза).
VERSION_ARGS=()
if [ -n "${APK_VERSION_CODE:-}" ]; then VERSION_ARGS+=(--version-code "$APK_VERSION_CODE"); fi
if [ -n "${APK_VERSION_NAME:-}" ]; then VERSION_ARGS+=(--version-name "$APK_VERSION_NAME"); fi
if [ "${#VERSION_ARGS[@]}" -gt 0 ]; then VERSION_ARGS+=(--replace-version); fi

[ -x "$TOOL/aapt2" ] || { echo "Нет aapt2: $TOOL/aapt2" >&2; exit 1; }
[ -f "$PLATFORM" ] || { echo "Нет android.jar: $PLATFORM" >&2; exit 1; }

BUILD="$ROOT/android/build"
rm -rf "$BUILD"
mkdir -p "$BUILD/assets/www" "$BUILD/gen" "$BUILD/classes" "$BUILD/dex" "$ROOT/dist"

cp "$ROOT/webapp/index.html" "$ROOT/webapp/oauth-google.html" "$ROOT/webapp/app.js" "$ROOT/webapp/qr-decoder.js" "$BUILD/assets/www/"
cp "$ROOT/webapp/style.min.css" "$BUILD/assets/www/style.css"

echo "== offline backend bundle =="
node "$ROOT/scripts/build-offline-bundle.mjs" --out "$BUILD/assets/www/backend.bundle.js"

# Офлайн-бэкенд остаётся в assets (для офлайн-запуска), но подключается лениво из app.js.
# URL уведомлений также передаётся при сборке через REMINDER_ENDPOINT_URL.
node - "$BUILD/assets/www/index.html" <<'NODE'
const fs = require('fs');
const file = process.argv[2];
let html = fs.readFileSync(file, 'utf8');
const injections = [];
if (!html.includes('CARDMINDER_BACKEND_URL')) {
  injections.push('<script>window.CARDMINDER_BACKEND_URL = "backend.bundle.js";</script>');
}
if (!html.includes('CARDMINDER_QR_DECODER_URL')) {
  injections.push('<script>window.CARDMINDER_QR_DECODER_URL = "qr-decoder.js";</script>');
}
if (!html.includes('CARDMINDER_REMINDER_URL')) {
  const reminderUrl = String(process.env.REMINDER_ENDPOINT_URL || '').trim();
  const safeJson = JSON.stringify(reminderUrl).replace(/</g, '\\u003c');
  injections.push('<script>window.CARDMINDER_REMINDER_URL = ' + safeJson + ';</script>');
}
let googleClientId = String(process.env.GOOGLE_OAUTH_CLIENT_ID || '').trim();
if (!googleClientId) {
  try {
    const cfg = fs.readFileSync('tgcloud/lib/config.js', 'utf8');
    const m = /GOOGLE_OAUTH_CLIENT_ID\s*=\s*envValue\([^)]*\)\s*\|\|\s*'([^']+)'/.exec(cfg);
    googleClientId = m && m[1] ? m[1] : '';
  } catch (err) {
    googleClientId = '';
  }
}
if (googleClientId) {
  html = html.replace(
    /window\.CARDMINDER_GOOGLE_CLIENT_ID = '';/,
    'window.CARDMINDER_GOOGLE_CLIENT_ID = ' + JSON.stringify(googleClientId).replace(/</g, '\\u003c') + ';',
  );
}
if (injections.length) {
  const prefix = injections.join('\n    ');
  html = html.replace(
    /(\s*)<script src="app\.js"><\/script>/,
    (m, ws) => `${ws}${prefix}${ws}<script src="app.js"></script>`,
  );
  fs.writeFileSync(file, html);
}
NODE

node "$ROOT/scripts/csp-finalize.mjs" "$BUILD/assets/www/index.html" --connect-url "${REMINDER_ENDPOINT_URL:-}"

echo "== aapt2 compile/link =="
"$TOOL/aapt2" compile --dir "$ROOT/android/res" -o "$BUILD/res.zip"
"$TOOL/aapt2" link \
  -o "$BUILD/base.apk" \
  -I "$PLATFORM" \
  --manifest "$ROOT/android/AndroidManifest.xml" \
  -R "$BUILD/res.zip" \
  -A "$BUILD/assets" \
  --java "$BUILD/gen" \
  --min-sdk-version 29 \
  --target-sdk-version 34 \
  --auto-add-overlay \
  ${VERSION_ARGS[@]+"${VERSION_ARGS[@]}"}

echo "== javac =="
find "$ROOT/android/java" "$BUILD/gen" -name '*.java' > "$BUILD/sources.txt"
javac -encoding UTF-8 -source 1.8 -target 1.8 \
  -classpath "$PLATFORM" \
  -d "$BUILD/classes" \
  @"$BUILD/sources.txt"

echo "== d8 =="
find "$BUILD/classes" -name '*.class' > "$BUILD/classes.txt"
"$TOOL/d8" --release --lib "$PLATFORM" --min-api 29 --output "$BUILD/dex" $(cat "$BUILD/classes.txt")

cp "$BUILD/base.apk" "$BUILD/unaligned.apk"
(cd "$BUILD/dex" && zip -q -j "$BUILD/unaligned.apk" classes.dex)
"$TOOL/zipalign" -f -p 4 "$BUILD/unaligned.apk" "$BUILD/aligned.apk"

echo "== signing =="
KS_DIR="${CARDMINDER_KEY_DIR:-/root/.config/cardminder}"
KEYSTORE="$KS_DIR/android.keystore"
PASSFILE="$KS_DIR/android-keystore.pass"
mkdir -p "$KS_DIR"
chmod 700 "$KS_DIR"
if [ ! -f "$KEYSTORE" ]; then
  umask 077
  PASS="$(openssl rand -hex 16)"
  printf '%s' "$PASS" > "$PASSFILE"
  chmod 600 "$PASSFILE"
  keytool -genkeypair \
    -keystore "$KEYSTORE" \
    -storepass "$PASS" \
    -keypass "$PASS" \
    -alias cardminder \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -dname "CN=CardMinder, O=Personal, C=RU" >/dev/null 2>&1
  chmod 600 "$KEYSTORE"
fi
PASS="$(cat "$PASSFILE")"

"$TOOL/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias cardminder \
  --ks-pass "pass:$PASS" \
  --key-pass "pass:$PASS" \
  --out "$ROOT/dist/CardMinder.apk" \
  "$BUILD/aligned.apk"
"$TOOL/apksigner" verify --verbose "$ROOT/dist/CardMinder.apk"
echo "APK version: ${APK_VERSION_NAME:-из AndroidManifest.xml} (versionCode ${APK_VERSION_CODE:-из AndroidManifest.xml})"
ls -lh "$ROOT/dist/CardMinder.apk"
