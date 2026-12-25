#!/bin/bash
# TASK-3949: sign and pack the Mac app that macos-build.sh made, on a Mac.
#   macos-package.sh <version> <app.tar.gz> <out folder>
# Makes:
#   BawtHub-Avatar-Mac.dmg              what people download and open
#   BawtHub-Avatar-Mac.app.tar.gz(.sig) what install-avatar.sh and updates use
#
# AVATAR_MAC_P12 (base64) and AVATAR_MAC_P12_PASSWORD hold the signing
# certificate, one we made ourselves (macos-certificate.sh). It doesn't satisfy
# Gatekeeper; only an Apple Developer ID does. It gives every version the same
# identity, so macOS keeps the microphone permission through an update.
set -euo pipefail
version="$1"; built="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"; mkdir -p "$3"; out="$(cd "$3" && pwd)"
cd "$(dirname "$0")"
: "${AVATAR_MAC_P12:?the signing certificate is missing}" "${AVATAR_MAC_P12_PASSWORD?}"

tmp="$(mktemp -d)"; keychain="$tmp/sign.keychain"; pass="$(uuidgen)"
old=(); while IFS= read -r k; do old+=("$k"); done < <(security list-keychains -d user | sed -E 's/^ *"(.*)"$/\1/')
cleanup() {
  security list-keychains -d user -s "${old[@]}"
  security delete-keychain "$keychain" 2>/dev/null || true
  rm -rf "$tmp"
}
trap cleanup EXIT
(umask 077; base64 -d <<< "$AVATAR_MAC_P12" > "$tmp/id.p12")
security create-keychain -p "$pass" "$keychain"
security set-keychain-settings "$keychain"
security unlock-keychain -p "$pass" "$keychain"
security import "$tmp/id.p12" -k "$keychain" -P "$AVATAR_MAC_P12_PASSWORD" -T /usr/bin/codesign > /dev/null
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$pass" "$keychain" > /dev/null 2>&1
identity="$(security find-identity -p codesigning "$keychain" | awk '/^ *1\)/ { print $2; exit }')"
[ -n "$identity" ] || { echo "error: no signing identity in the certificate" >&2; exit 1; }
security list-keychains -d user -s "${old[@]}" "$keychain"

mkdir "$tmp/app"
tar -xzf "$built" -C "$tmp/app"
app="$tmp/app/BawtHub Avatar.app"
codesign --force --sign "$identity" --keychain "$keychain" --options runtime \
  --entitlements src-tauri/macos/entitlements.plist "$app"
codesign --verify --strict --deep "$app"
codesign -d -r- "$app" 2>&1 | grep -q 'identifier "com.bawthub.avatar-overlay" and certificate leaf' \
  || { echo "error: the app is not signed with the release certificate" >&2; exit 1; }
COPYFILE_DISABLE=1 tar -czf "$out/BawtHub-Avatar-Mac.app.tar.gz" -C "$tmp/app" "BawtHub Avatar.app"
./sign-update.sh "$version" "$out/BawtHub-Avatar-Mac.app.tar.gz"

# Tauri's own disk image step drives Finder, which needs someone at the screen.
mkdir "$tmp/image"
ditto "$app" "$tmp/image/BawtHub Avatar.app"
ln -s /Applications "$tmp/image/Applications"
hdiutil create -quiet -ov -fs HFS+ -format UDZO -volname "BawtHub Avatar" -srcfolder "$tmp/image" "$out/BawtHub-Avatar-Mac.dmg"
