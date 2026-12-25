#!/bin/bash
# Sign a file that installed avatars download as an update.
#   sign-update.sh <version> <file>      writes <file>.sig
# TAURI_SIGNING_PRIVATE_KEY and its _PASSWORD hold the key. Installed avatars
# refuse a signature that does not name the version (requireSignedVersion).
set -euo pipefail
version="$1"; file="$2"
: "${TAURI_SIGNING_PRIVATE_KEY:?the update signing key is missing}"
npx --yes @tauri-apps/cli@2.13.1 signer sign --app-version "$version" "$file" > /dev/null
base64 -d < "$file.sig" | tr '\t' '\n' | grep -qxF "version:$version" \
  || { echo "error: the signature of $file does not name version $version" >&2; exit 1; }
