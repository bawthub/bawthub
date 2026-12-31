#!/usr/bin/env bash
# Builds the BawtHub Android shell APK in Docker.
#
#   mobile/build/build-apk.sh <server-url> <output-dir> [debug|release]
#
# release signs with the keystore in $BAWTHUB_KEYSTORE_DIR (default
# ~/.config/bawthub-android): release.keystore plus a password file named
# keystore-password. Create them once with `keytool -genkeypair` (see
# mobile/README.md); keep them backed up, since updates must be signed with the
# same key. Gradle and npm caches persist in the bawthub-android-cache volume.
set -euo pipefail

# An empty server url ("") builds the published general app, which asks for
# its server on first launch (TASK-3057).
server_url=${1?server url, or "" for the general app}
out_dir=${2:?output dir}
variant=${3:-release}
here=$(cd "$(dirname "$0")" && pwd)
mobile=$(cd "$here/.." && pwd)
image=${BAWTHUB_ANDROID_BUILDER:-bawthub-android-builder:latest}
keystore_dir=${BAWTHUB_KEYSTORE_DIR:-$HOME/.config/bawthub-android}
version_name=${BAWTHUB_APP_VERSION_NAME:-0.1.0}
version_code=${BAWTHUB_APP_VERSION_CODE:-1}
# The install's other servers (e.g. its dev install) belong to every build, so
# they come from $keystore_dir/extra-servers when the variable isn't set (one
# line, same "Name=https://host,…" form). Set BAWTHUB_EXTRA_SERVERS="" to build
# without them.
if [[ -z ${BAWTHUB_EXTRA_SERVERS+set} && -f $keystore_dir/extra-servers ]]; then
  BAWTHUB_EXTRA_SERVERS=$(tr -d '\n' <"$keystore_dir/extra-servers")
fi

mkdir -p "$out_dir"
out_dir=$(cd "$out_dir" && pwd)

if ! docker image inspect "$image" >/dev/null 2>&1; then
  docker build -t "$image" "$here"
fi

# Node tools look the build user up; give the host uid a passwd entry in the container.
passwd_file=$(mktemp)
trap 'rm -f "$passwd_file"' EXIT
printf 'root:x:0:0::/root:/bin/bash\nbuilder:x:%s:%s::/tmp:/bin/bash\n' "$(id -u)" "$(id -g)" >"$passwd_file"
chmod 644 "$passwd_file"

docker_args=(--rm -v "$passwd_file:/etc/passwd:ro" -v "$mobile:/src" -v bawthub-android-cache:/cache -v "$out_dir:/out"
  -e BAWTHUB_SERVER_URL="$server_url" -e BAWTHUB_APP_VERSION_NAME="$version_name"
  -e BAWTHUB_APP_VERSION_CODE="$version_code" -e BAWTHUB_WEBVIEW_DEBUG="${BAWTHUB_WEBVIEW_DEBUG:-0}" -e BAWTHUB_EXTRA_SERVERS="${BAWTHUB_EXTRA_SERVERS:-}"
  -e CAP_TELEMETRY_DISABLED  # passed through only when the caller sets it
  -u "$(id -u):$(id -g)" -e HOME=/tmp -e ANDROID_USER_HOME=/cache/android)
task=assembleDebug
apk=app/build/outputs/apk/debug/app-debug.apk
if [[ $variant == release ]]; then
  [[ -f $keystore_dir/release.keystore && -f $keystore_dir/keystore-password ]] || {
    echo "missing $keystore_dir/release.keystore or keystore-password" >&2; exit 2; }
  docker_args+=(-v "$keystore_dir:/keys:ro" -e BAWTHUB_KEYSTORE=/keys/release.keystore)
  task=assembleRelease
  apk=app/build/outputs/apk/release/app-release.apk
fi

docker run "${docker_args[@]}" "$image" bash -ceu "
  if [[ -n \${BAWTHUB_KEYSTORE:-} ]]; then export BAWTHUB_KEYSTORE_PASSWORD=\$(cat /keys/keystore-password); fi
  npm ci --no-audit --no-fund
  npx cap sync android
  cd android
  ./gradlew --no-daemon -q $task
  cp $apk /out/bawthub-$variant.apk
  # app.json: what Settings offers for download, and the signing certificate
  # the server names in /.well-known/assetlinks.json for browser sign-in.
  cert=\$(\$ANDROID_HOME/build-tools/37.0.0/apksigner verify --print-certs /out/bawthub-$variant.apk \
    | sed -n 's/.*certificate SHA-256 digest: //p' | head -1 | tr a-f A-F | sed 's/../&:/g; s/:\$//')
  printf '{\"apk\":\"bawthub-%s.apk\",\"versionName\":\"%s\",\"versionCode\":%s,\"builtAt\":\"%s\",\"size\":%s,\"packageName\":\"com.bawthub.app\",\"certSha256\":[\"%s\"]}\n' \
    $variant \"\$BAWTHUB_APP_VERSION_NAME\" \"\$BAWTHUB_APP_VERSION_CODE\" \"\$(date -u +%Y-%m-%dT%H:%M:%SZ)\" \"\$(stat -c %s /out/bawthub-$variant.apk)\" \"\$cert\" > /out/app.json
"
echo "$out_dir/bawthub-$variant.apk"
