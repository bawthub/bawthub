#!/bin/bash
# TASK-3949: build the Mac app, on a Mac, for Apple silicon and Intel alike.
#   macos-build.sh <version> <out folder> [extra tauri build arguments]
# Makes app.tar.gz for macos-package.sh. Third-party code runs during a build,
# so this step is given no signing keys.
set -euo pipefail
version="$1"; mkdir -p "$2"; out="$(cd "$2" && pwd)"; shift 2
cd "$(dirname "$0")"
target=universal-apple-darwin
bundle="src-tauri/target/$target/release/bundle/macos"
rm -rf "$bundle"
npx --yes @tauri-apps/cli@2.13.1 build --target "$target" --config "{\"version\":\"$version\"}" "$@" -- --locked
COPYFILE_DISABLE=1 tar -czf "$out/app.tar.gz" -C "$bundle" "BawtHub Avatar.app"
