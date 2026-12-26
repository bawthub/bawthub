#!/usr/bin/env bash
# update-runner.sh — run an owner-requested BawtHub update on this computer
# (TASK-2924).
#
# The installer copies this file to <state>/runner.sh and starts it from a
# per-user launchd agent (macOS) or systemd user path unit (Linux) whenever
# <state>/spool/requests/ is not empty. Settings › Updates writes one file
# there that names a release version; that version is the only input, and the
# app can reach only spool/ (writable) and public/ (read-only), never this
# script, its lock or its log. The runner:
#   1. takes the request (a malformed one is dropped and reported),
#   2. refuses anything that isn't newer than the installed release,
#   3. downloads that release's files and checks their signature with the
#      signature check of the release already installed here, before running
#      anything from it,
#   4. runs the release's own installer with `update`, exactly as the owner
#      would from a terminal, so its checks, custom pins and rollback apply,
#   5. writes public/status.json (what is running, then how it ended), which
#      the app reads again after the update restarts it.
# It never runs anything named in a request and never reads tenant secrets.
#
# Usage: runner.sh <install-dir> <state-dir> <manifest>
set -Eeuo pipefail
umask 022

DIR="${1:?install dir}"
STATE="${2:?state dir}"
MANIFEST="${3:?manifest}"
INCOMING="$STATE/spool/incoming"
REQUESTS="$STATE/spool/requests"
STATUS="$STATE/public/status.json"
LOG="$STATE/update.log"
LOCK="$STATE/.running"
SIGNER="bawthub/bawthub"
RELEASES="https://github.com/$SIGNER/releases"
VERSION_RE='^([0-9]+)\.([0-9]+)\.([0-9]+)(-rc\.([0-9]+))?$'

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
# What this run does: update (to a release version) or rename (TASK-3040).
RUN_ACTION=update
RUN_NAME=""

json_str() { # minimal JSON string escape for the plain values written here
  local s="$1"
  s="${s//\\/\\\\}"; s="${s//\"/\\\"}"
  s="${s//$'\n'/ }"; s="${s//$'\r'/ }"; s="${s//$'\t'/ }"
  printf '"%s"' "$s"
}

# write_status STATE VERSION [EXIT_CODE] [MESSAGE] [RECEIPT_JSON]
write_status() {
  local tmp="$STATUS.tmp.$$" rc="${3:-null}" msg="${4:-}" receipt="${5:-null}"
  {
    printf '{"schema":"bawthub.update-runner/v1","state":%s,"version":%s,' \
      "$(json_str "$1")" "$(json_str "$2")"
    printf '"action":%s,"name":%s,' "$(json_str "$RUN_ACTION")" "$(json_str "$RUN_NAME")"
    printf '"started_at":%s,"finished_at":%s,"exit_code":%s,"message":%s,"log":%s,"receipt":%s}\n' \
      "$(json_str "${STARTED_AT:-}")" "$( [[ "$1" == running ]] && printf null || json_str "$(now)")" \
      "$rc" "$(json_str "$msg")" "$(json_str "$LOG")" "$receipt"
  } > "$tmp"
  chmod 644 "$tmp"
  mv -f "$tmp" "$STATUS"
}

# version_gt A B: A is a newer release than B (x.y.z, and x.y.z-rc.N before x.y.z).
version_gt() {
  local a b i
  [[ "$1" =~ $VERSION_RE ]] || return 1
  a=("${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" "${BASH_REMATCH[5]:-999999999}")
  [[ "$2" =~ $VERSION_RE ]] || return 1
  b=("${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" "${BASH_REMATCH[5]:-999999999}")
  for i in 0 1 2 3; do
    (( 10#${a[$i]} > 10#${b[$i]} )) && return 0
    (( 10#${a[$i]} < 10#${b[$i]} )) && return 1
  done
  return 1
}

# The installed release: the version label of the frontend image the manifest
# pins (read from Docker on this computer, not from the app).
installed_version() {
  local line ref
  line="$(grep -E '^TENANT_FRONTEND_IMAGE_REF=' "$MANIFEST" 2>/dev/null | tail -n 1)" || return 1
  ref="${line#*=}"; ref="${ref%$'\r'}"; ref="${ref%\"}"; ref="${ref#\"}"; ref="${ref%\'}"; ref="${ref#\'}"
  [[ "$ref" =~ ^[A-Za-z0-9._/:@-]+$ ]] || return 1
  docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$ref" 2>/dev/null
}

# One run at a time; a second trigger while one runs leaves its request queued
# and launchd/systemd start the runner again once this one exits.
if ! mkdir "$LOCK" 2>/dev/null; then
  # A lock older than its process (power loss, kill) must not wedge updates.
  pid="$(cat "$LOCK/pid" 2>/dev/null || true)"
  if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then exit 0; fi
  rm -rf "$LOCK"; mkdir "$LOCK" || exit 0
fi
echo $$ > "$LOCK/pid"
work=""
trap 'rm -rf "$LOCK"; [[ -z "$work" ]] || rm -rf -- "$work"' EXIT

# Writes the app abandoned mid-way are cleared, and anything in requests/ that
# isn't a plain request is removed, so the folder trigger never spins on it.
find "$INCOMING" -mindepth 1 -maxdepth 1 -mmin +10 -exec rm -rf -- {} + 2>/dev/null || true
find "$REQUESTS" -mindepth 1 -maxdepth 1 \( ! -type f -o -name '.*' \) -exec rm -rf -- {} + 2>/dev/null || true

# Oldest request first; everything else waits for the next start.
request="$(find "$REQUESTS" -mindepth 1 -maxdepth 1 -type f ! -name '.*' 2>/dev/null | sort | head -n 1)"
[[ -n "$request" ]] || exit 0
body="$(head -c 64 "$request" 2>/dev/null || true)"
rm -f "$request"
STARTED_AT="$(now)"

# TASK-3040: "rename LABEL" changes the free HTTPS name with the installed
# installer's own `configure --name`, exactly as the owner would. The label is
# the only input and is checked here before it reaches the installer.
if [[ "$body" =~ ^rename[[:space:]]+([a-z][a-z0-9-]{1,28}[a-z0-9])[[:space:]]*$ ]]; then
  label="${BASH_REMATCH[1]}"
  RUN_ACTION=rename
  if [[ "$label" == *--* || "$label" == i-* || "$label" == xn-* ]]; then
    write_status refused "" null "$label can't be used as a name."
    exit 0
  fi
  write_status running ""
  : > "$LOG"; chmod 644 "$LOG"
  printf 'BawtHub address change to %s requested from Settings at %s\n' "$label" "$STARTED_AT" >> "$LOG"
  rc=0
  BAWTHUB_DIR="$DIR" TENANT_ENV="$MANIFEST" BAWTHUB_NONINTERACTIVE=1 \
    bash "$DIR/deploy/install.sh" configure --name "$label" </dev/null >> "$LOG" 2>&1 || rc=$?
  domain="$(sed -n 's/^HTTPS_DOMAIN=//p' "$MANIFEST" | tail -n 1 | tr -d "\"'\r")"
  port="$(sed -n 's/^HTTPS_PORT=//p' "$MANIFEST" | tail -n 1 | tr -d "\"'\r")"
  RUN_NAME="https://$domain"; [[ -z "$port" || "$port" == 443 ]] || RUN_NAME+=":$port"
  if (( rc == 0 )) && [[ "$domain" == "$label".* ]]; then
    write_status renamed "" 0 "This computer's address is now $RUN_NAME. The old address forwards there."
  else
    # The installer's own reason, such as a name that was just taken.
    reason="$(grep -o 'managed HTTPS: .*' "$LOG" | tail -n 1 | sed 's/^managed HTTPS: //' | cut -c1-200 || true)"
    RUN_NAME=""
    write_status failed "" "$rc" "${reason:-The address did not change. Details are in the log on the BawtHub computer.}"
  fi
  printf 'Finished with exit code %s at %s\n' "$rc" "$(now)" >> "$LOG"
  exit 0
fi

version="$(printf '%s' "$body" | tr -d '[:space:]')"
version="${version#v}"
if [[ ! "$version" =~ $VERSION_RE ]]; then
  write_status refused "" null "The update request did not name a release version."
  exit 0
fi
if [[ -d "$DIR/.git" && ! -f "$DIR/.bawthub-source" ]]; then
  write_status refused "$version" null "This installation is a Git checkout; update it from a terminal."
  exit 0
fi
installed="$(installed_version || true)"
if [[ ! "$installed" =~ $VERSION_RE ]]; then
  write_status refused "$version" null "The installed version is unknown, so BawtHub can't tell whether $version is newer. Update from a terminal."
  exit 0
fi
if ! version_gt "$version" "$installed"; then
  write_status refused "$version" null "$version is not newer than the installed $installed."
  exit 0
fi

write_status running "$version"
: > "$LOG"; chmod 644 "$LOG"
printf 'BawtHub update from %s to %s requested from Settings › Updates at %s\n' "$installed" "$version" "$STARTED_AT" >> "$LOG"

finish_failed() { # $1 = message; nothing was changed
  printf '%s\n' "$1" >> "$LOG"
  write_status failed "$version" 2 "$1"
  exit 0
}

# Keep a locked or idle Mac awake for this download too; the installer takes its
# own hold later (TASK-4186). macOS drops this one when the runner ends.
if [[ "$(uname -s)" == Darwin ]] && command -v caffeinate >/dev/null; then
  caffeinate -s -i -w "$$" </dev/null >/dev/null 2>&1 &
fi

# Download the release's files into a private folder.
work="$(mktemp -d "${TMPDIR:-/tmp}/bawthub-release.XXXXXXXX")"
chmod 700 "$work"
base="$RELEASES/download/v$version"
fetch() { curl -fsSL --proto '=https' --tlsv1.2 --retry 3 -o "$work/$1" "$base/$1" >> "$LOG" 2>&1; }
for f in install.sh release.txt source.tar published-pins SHA256SUMS release.sigstore.json; do
  fetch "$f" || finish_failed "The $version release could not be downloaded. Nothing changed."
done
if grep -qE '[[:space:]]\*?install\.ps1$' "$work/SHA256SUMS"; then
  fetch install.ps1 || finish_failed "The $version release could not be downloaded. Nothing changed."
fi

# Check the signature with the installed release's own check (the block the
# installer marks release-verify), never with code from the download.
verifier="$work/.verify.sh"
sed -n '/^# >>> release-verify/,/^# <<< release-verify/p' "$DIR/deploy/install.sh" > "$verifier" 2>/dev/null || true
grep -q '^release_verify()' "$verifier" ||
  finish_failed "The installed release has no signature check, so it can't verify $version. Update from a terminal."
mkdir -m 700 "$work/.verify"
# shellcheck disable=SC1090
source "$verifier"
if ! reason="$(release_verify "$work" "$SIGNER" "$work/.verify")"; then
  cat "$work/.verify/cosign.log" >> "$LOG" 2>/dev/null || true
  finish_failed "The $version release could not be verified ($reason). Nothing changed."
fi
grep -qxF "RELEASE_TAG=\"v$version\"" "$work/install.sh" ||
  finish_failed "The downloaded installer is not the $version release. Nothing changed."
rm -rf -- "$work/.verify" "$verifier"
printf 'The %s release is signed by %s.\n' "$version" "$SIGNER" >> "$LOG"

# The verified installer finds its release files beside it and installs
# exactly that release.
rc=0
BAWTHUB_DIR="$DIR" TENANT_ENV="$MANIFEST" bash "$work/install.sh" update </dev/null >> "$LOG" 2>&1 || rc=$?

# The newest bootstrap receipt written during this run, if any (one line of JSON).
receipt=null
newest="$(ls -t "$DIR/deploy/.update"/receipt-*.json "$(dirname "$MANIFEST")/.update"/receipt-*.json 2>/dev/null | head -n 1 || true)"
# Not older than this run's lock (macOS bash compares whole seconds).
if [[ -n "$newest" && ! "$newest" -ot "$LOCK/pid" ]]; then
  body="$(head -c 65536 "$newest" | tr -d '\n')"
  [[ "$body" == \{*\} ]] && receipt="$body"
fi

case "$rc" in
  0) write_status updated "$version" 0 "BawtHub $version is installed." "$receipt" ;;
  3) write_status rolled_back "$version" 3 "The update did not start, so BawtHub went back to the version you had." "$receipt" ;;
  *) write_status failed "$version" "$rc" "The update stopped. Details are in the update log on this computer." "$receipt" ;;
esac
printf 'Finished with exit code %s at %s\n' "$rc" "$(now)" >> "$LOG"
