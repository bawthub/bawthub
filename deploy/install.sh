#!/usr/bin/env bash
# install.sh — one-command BawtHub tenant install / reapply (TASK-349).
#
#   curl -fsSL https://raw.githubusercontent.com/bawthub/bawthub/main/deploy/install.sh | bash
#
# Needs only Docker Engine + the Compose v2 plugin, git and curl. It:
#   1. checks prerequisites and fails with the exact fix,
#   2. clones (or fast-forwards) the BawtHub repo into $BAWTHUB_DIR,
#   3. creates deploy/tenant.env from the example, once — an existing manifest
#      is never overwritten,
#   4. runs deploy/bootstrap.sh up (generate the database password on first
#      run, pull pinned images, migrate, start, verify),
#   5. prints the URL; a fresh tenant opens on /setup.
# Re-running it is safe: same manifest, secrets and settings. When the new
# release has newer image pins, an interactive run offers to update (`update`
# applies them without asking). Only pins this repository published move; custom
# pins are kept and turned-off components stay off. The release's own files
# (installer, compose, migrations) change only together with its pins: an update
# that is declined, refused, failed or interrupted puts the previous ones back.
#
# Env: BAWTHUB_DIR (default ~/bawthub), BAWTHUB_REF (default main),
#      BAWTHUB_REPO (default https://github.com/bawthub/bawthub.git).
# Private repo/images: set GH_TOKEN (read access); it is used for the clone and
# a temporary `docker login ghcr.io`; it is never written to disk persistently.
#
# Release bundle (no GitHub or registry login): run the install.sh inside an
# unpacked bundle directory (or set BAWTHUB_BUNDLE to it). The bundle carries a
# checksummed source snapshot of one release and that release's published
# images. The snapshot replaces the git download, and the images are served
# for this run only from a loopback registry, by the same digests the release
# pins. Update / repair, rollback and settings behave exactly as above.
set -Eeuo pipefail
# sort and comm must agree on line order. uutils coreutils (Ubuntu 26.04) sorts
# by the locale but comm compares bytes, so comm rejected sorted file lists.
# Only these two get the C locale (byte order): tar, git and the rest keep the
# caller's, so non-ASCII file names are listed as they are extracted.
sort() { LC_ALL=C command sort "$@"; }
comm() { LC_ALL=C command comm "$@"; }

DIR="${BAWTHUB_DIR:-$HOME/bawthub}"
REF="${BAWTHUB_REF:-main}"
REPO="${BAWTHUB_REPO:-https://github.com/bawthub/bawthub.git}"
# The free HTTPS name service. Set BAWTHUB_LAN_NAME_API to another broker, or
# to an empty value to never offer a managed name.
LAN_NAME_API="${BAWTHUB_LAN_NAME_API-https://names.bawthub.net}"
# 1 when this first install took a free name by asking or --name (not --managed-https):
# then a name or certificate failure turns HTTPS off instead of stopping.
MANAGED_DEFAULT=0
NO_MANAGED_HTTPS=0
NAME_NOTICE_SHOWN=0
MANAGED_NOTE=""
# configure: ask again for the address an earlier try could not set up.
RETRY_ADDRESS=0
# A short name to claim with the free HTTPS name (--name), e.g. hub for
# hub.bawthub.net. A first install picks one when this is empty.
LAN_LABEL=""
LOG_FILE=""
TEMP_DIR=""
AUTH_CONFIG=""
PREFLIGHT_FILE=""
INTERACTIVE=0
ACTION=install
WIPE=0
CONFIRM=""
# 1: a full erase may lose the only keys to encrypted backups (TASK-5096).
LOSE_BACKUP_KEYS=0
# 1: install only the bh command, for a BawtHub on another computer (TASK-3367).
CLI_ONLY=0
# open: empty for people, or facts / link for install.ps1.
OPEN_PRINT=""
SETTINGS=()
PASSKEY_HOST_CHANGED=0
CORE_ONLY=0
BOT_PACK=""
ALLOW_OLDER=0
FIRST_INSTALL=0
# A first install that never finished: rerunning the same command resumes it.
RESUME_FIRST=0
OPTIONAL_OFF=""
GPU_FALLBACK=0
DOCKER_ROOT=""
DOCKER_FREE=""
SHORT_DISK=0
SHORT_MEMORY=0
SHORT_VOICE=0
BUNDLE="${BAWTHUB_BUNDLE:-}"
REGISTRY_CONTAINER=""
SWAPPING=0
# Serves the bundle's images; pulled anonymously from Docker Hub by digest.
BUNDLE_REGISTRY_IMAGE="docker.io/library/registry:2@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373"
# Signed release (TASK-2589): `make-release-bundle.sh --signer OWNER/REPO`
# stamps the publishing repository here, in the bundle's own copy of this
# installer only. A stamped installer installs only from its bundle, and only
# after release_verify (below) proves the bundle's files carry that
# repository's Sigstore attestation. Source checkouts and private bundles leave
# it empty and are not signature-checked.
RELEASE_SIGNER=""
# The release tag the folder was published under (--tag), so an installer run
# by itself (curl ... | bash) fetches its own release's files, not whichever
# release is latest by then. Empty means the latest release.
RELEASE_TAG=""

# >>> release-verify (TASK-2589: the signing proof runs this block byte for byte)
RELEASE_COSIGN_VERSION=v3.1.6
RELEASE_WORKFLOW=.github/workflows/export-release-bundle.yml
RELEASE_FILES=(install.sh release.txt source.tar published-pins)
# $1 = release folder, $2 = OWNER/REPO that must have signed it, $3 = empty
# private scratch folder (cosign's log is left in $3/cosign.log). Prints one
# plain reason and returns non-zero unless every release file is a subject of
# release.sigstore.json, issued by GitHub Actions to that repository's export
# workflow on main.
release_verify() {
  local folder="$1" signer="$2" work="$3" os arch sum hash file
  local issuer=https://token.actions.githubusercontent.com
  local identity="https://github.com/$signer/$RELEASE_WORKFLOW@refs/heads/main"
  [[ "$signer" =~ ^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$ ]] || { echo "the expected publisher '$signer' is not OWNER/REPO"; return 1; }
  [[ -f "$folder/release.sigstore.json" ]] || { echo "the release has no signature (release.sigstore.json is missing)"; return 1; }
  case "$(uname -s)/$(uname -m)" in
    Linux/x86_64|Linux/amd64) os=linux arch=amd64 sum=318a99ade4156a0c4113aa983b46c0a0830fa7896a096c63121ee47b610a94c6 ;;
    Linux/aarch64|Linux/arm64) os=linux arch=arm64 sum=bbb2ebc765f483cf9fac42da8763dddc2b55b350ee12ea0c44a520a6d6d52334 ;;
    Darwin/x86_64) os=darwin arch=amd64 sum=a91eebd5824c1d40a2f3fb730a65f470ec0acf99e5c63dc7b79c322eeb9b5549 ;;
    Darwin/arm64) os=darwin arch=arm64 sum=0ce6045c42e9f21427b3a8b70d54b130ca35cdd88a38358cc303fc6fec7366ba ;;
    *) echo "signatures cannot be checked on $(uname -s) $(uname -m)"; return 1 ;;
  esac
  curl -fsSL --proto '=https' --tlsv1.2 --retry 2 -o "$work/cosign" \
    "https://github.com/sigstore/cosign/releases/download/$RELEASE_COSIGN_VERSION/cosign-$os-$arch" 2> "$work/cosign.log" \
    || { echo "the signature checker (cosign) could not be downloaded; check the internet connection"; return 1; }
  if command -v sha256sum >/dev/null 2>&1; then hash="$(sha256sum "$work/cosign")"; else hash="$(shasum -a 256 "$work/cosign")"; fi
  [[ "${hash%% *}" == "$sum" ]] || { echo "the downloaded signature checker does not match its pinned checksum"; return 1; }
  chmod 700 "$work/cosign"
  # The Windows launcher, when this release lists one (tagged public releases).
  local files=("${RELEASE_FILES[@]}")
  ! grep -qE '^[0-9a-f]{64}  \*?install\.ps1$' "$folder/SHA256SUMS" 2>/dev/null || files+=(install.ps1)
  for file in "${files[@]}"; do
    HOME="$work" TUF_ROOT="$work/tuf" "$work/cosign" verify-blob-attestation --new-bundle-format \
      --bundle "$folder/release.sigstore.json" --type slsaprovenance1 \
      --certificate-oidc-issuer "$issuer" --certificate-identity "$identity" \
      "$folder/$file" >> "$work/cosign.log" 2>&1 \
      || { echo "$file is not signed by the $signer release workflow"; return 1; }
  done
}
# <<< release-verify

# >>> shared with bootstrap.sh
# Rules both scripts follow, written once. This file also runs on its own
# (curl | bash), so they live here and bootstrap.sh loads this block. The
# manifest is $env_file, read as data and never evaluated.
# Image pin keys: every *_IMAGE_REF plus EMBED_IMAGE, which predates the suffix.
PIN_KEY_RE='([A-Z][A-Z0-9_]*_IMAGE_REF|EMBED_IMAGE)'
# Pocket voice on top of the idle stack fails readiness below about 4 GB: a
# 3.5 GB host was OOM-killed loading the model (TASK-3263), 4 GB and up pass.
# A nominal 4 GB machine reports a little less (the kernel keeps some), so the
# floor is 3840 MiB. Below it voice starts off.
VOICE_MIN_MIB=3840
gib() { awk -v b="$1" 'BEGIN { printf "%.1f GB", b / 1073741824 }'; }
# The last plain KEY=value line's value, quotes stripped; empty when absent.
manifest_value() {
  local value
  value="$(sed -n "s/^$1=//p" "$env_file" | tail -n 1)"
  value="${value%$'\r'}"
  if [[ "$value" == \"*\" || "$value" == \'*\' ]]; then
    value="${value:1:${#value}-2}"
  fi
  printf '%s' "$value"
}
# Every image the manifest pins, turned-off (commented-out) parts included.
manifest_images() {
  grep -E "^(#[[:space:]]*)?${PIN_KEY_RE}=" "$env_file" 2>/dev/null \
    | tr -d '\r' | sed -E "s/^[^=]*=//; s/^[\"'](.*)[\"']\$/\1/" \
    | grep -E '^[^-[:space:]][^[:space:]]*$' || true
}
# Is KEY set in any way other than a plain KEY=value line (export, +=, a
# reference)? Such a pin can't be read safely, so no update touches it.
unusual_pin() {
  grep -vE '^[[:space:]]*#' "$env_file" | grep -E "(^|[^A-Za-z0-9_])$1([^A-Za-z0-9_]|$)" | grep -qvE "^$1="
}
# Is KEY's part turned off? Commented out or empty means off; the microphone
# and embeddings are optional, so for them a missing line does too. Any other
# missing pin is one this release added.
pin_turned_off() {
  [[ -z "$(manifest_value "$1")" ]] || return 1
  case "$1" in CPU_STT_IMAGE_REF|EMBED_IMAGE) return 0 ;; esac
  grep -qE "^(#[[:space:]]*)?$1=" "$env_file"
}
# Sets DOCKER_ROOT and DOCKER_FREE (KB) when Docker's image storage is a known
# local directory: a Linux engine on a local socket. Docker Desktop, remote
# engines and other storage drivers leave both empty.
docker_storage() {
  local endpoint root
  DOCKER_ROOT=""; DOCKER_FREE=""
  [[ "$(uname -s)" == Linux ]] || return 0
  # Locality comes from the effective endpoint, never a context's name.
  endpoint="${DOCKER_HOST:-}"
  [[ -n "$endpoint" ]] || endpoint="$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null || true)"
  case "$endpoint" in unix://*) ;; *) return 0 ;; esac
  case "$(docker info --format '{{.OperatingSystem}}' 2>/dev/null || true)" in *"Docker Desktop"*) return 0 ;; esac
  # The classic overlay2 driver keeps images under DockerRootDir. The
  # containerd image store (the default on new Docker Engine 29 installs)
  # keeps them in containerd's own root, which Docker doesn't report; its
  # standard location is measured when present (TASK-3233).
  case "$(docker info --format '{{.DriverStatus}}' 2>/dev/null || true)" in
    *containerd*) root="${BAWTHUB_CONTAINERD_ROOT:-/var/lib/containerd}" ;;
    *)
      [[ "$(docker info --format '{{.Driver}}' 2>/dev/null || true)" == overlay2 ]] || return 0
      root="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)" ;;
  esac
  [[ "$root" == /* && -d "$root" ]] || return 0
  DOCKER_FREE="$(df -Pk "$root" 2>/dev/null | awk 'END {print $4}')"
  if [[ "$DOCKER_FREE" =~ ^[0-9]+$ ]]; then DOCKER_ROOT="$root"; else DOCKER_FREE=""; fi
}
# Every manifest on this computer, one per line, this one included: those
# bootstrap has run with (KNOWN_MANIFESTS), the others in this manifest's folder
# (they share .update/), those in the usual install folders, and those Compose
# containers point at.
KNOWN_MANIFESTS="${BAWTHUB_KNOWN_MANIFESTS:-${HOME:+$HOME/.local/share/bawthub/manifests}}"
known_manifests() {
  local f wd envf up i
  {
    cat "$KNOWN_MANIFESTS" 2>/dev/null || true
    for f in "$(dirname "$env_file")"/* ${HOME:+"$HOME"/bawthub*/deploy/tenant.env "$HOME"/.local/share/bawthub/*/deploy/tenant.env}; do
      printf '%s\n' "$f"
    done
    while IFS='|' read -r wd envf; do
      [[ -z "$envf" ]] || printf '%s\n' "${envf//,/$'\n'}"
      up="$wd"
      for i in 1 2 3; do
        [[ "$up" == /* ]] || break
        printf '%s\n%s\n' "$up/tenant.env" "$up/deploy/tenant.env"
        up="$(dirname "$up")"
      done
    done < <(docker ps -a --filter label=com.docker.compose.project --format '{{.Label "com.docker.compose.project.working_dir"}}|{{.Label "com.docker.compose.project.environment_file"}}' 2>/dev/null || true)
  } | while IFS= read -r f; do
    [[ ! -f "$f" ]] || printf '%s\n' "$f"
  done | sort -u
}
# An update, or going back from one, unpacks a release over the old files, which
# replaces each file. A running container that mounts one of them keeps the
# replaced file: on Docker Desktop for Mac it can no longer be read, on Linux it
# stays the old version. Compose sees no change in its settings and leaves that
# container running, so remove it here and let `up` create it again.
drop_stale_release_mounts() { # $1 = tenant name, $2 = the release's compose folder
  local dir ids mounts id src dest file dropped=" "
  dir="$(cd "$2" && pwd)" || return 1
  ids="$(docker ps -q --filter "label=com.docker.compose.project=$1")" || return 1
  [[ -n "$ids" ]] || return 0
  # shellcheck disable=SC2086  # one argument per container id
  mounts="$(docker inspect --format '{{$c := .Id}}{{range .Mounts}}{{if eq .Type "bind"}}{{$c}}|{{.Source}}|{{.Destination}}{{println}}{{end}}{{end}}' $ids)" || return 1
  while IFS='|' read -r id src dest; do
    # Docker Desktop may report the source with a prefix (/host_mnt/Users/…).
    [[ "$src" == *"$dir/"* ]] || continue
    file="$dir/${src##*"$dir/"}"
    [[ -f "$file" && "$dropped" != *" $id "* ]] || continue
    if docker exec "$id" cat "$dest" </dev/null 2>/dev/null | cmp -s - "$file"; then continue; fi
    log "Recreating a container that still holds the previous ${file##*/}"
    docker rm -f "$id" </dev/null >/dev/null || return 1
    dropped="$dropped$id "
  done <<<"$mounts"
}
# <<< shared with bootstrap.sh

# A signed installer run without its folder (the one-line install,
# `curl -fsSL .../releases/latest/download/install.sh | bash`): download the
# rest of its GitHub release into a private folder, prove the signature, then
# run that folder's own verified install.sh with the same arguments. This copy
# only downloads; everything that changes the computer runs from the signed
# folder. BAWTHUB_RELEASE_URL replaces the download address (mirrors, tests);
# the signature check still requires $RELEASE_SIGNER's release workflow.
release_base() { # where this release's files are
  local repo="${RELEASE_SIGNER:-bawthub/bawthub}"
  if [[ -n "${BAWTHUB_RELEASE_URL:-}" ]]; then printf '%s' "${BAWTHUB_RELEASE_URL%/}"
  elif [[ -n "$RELEASE_TAG" ]]; then printf 'https://github.com/%s/releases/download/%s' "$repo" "$RELEASE_TAG"
  else printf 'https://github.com/%s/releases/latest/download' "$repo"
  fi
}

# "Help another computer" is its own small installer, and needs no BawtHub here.
help_another() {
  local script="" folder="" beside rc=0
  for beside in "${BASH_SOURCE[0]:-}" "${DIR%/}/deploy/install.sh"; do
    beside="${beside%/*}/install-helper.sh"
    if [[ -f "$beside" ]]; then script="$beside"; break; fi
  done
  if [[ -z "$script" ]]; then
    command -v curl >/dev/null 2>&1 || die "Install curl, then run the install line again."
    folder="$(mktemp -d "${TMPDIR:-/tmp}/bawthub-helper.XXXXXXXX")"
    script="$folder/install-helper.sh"
    curl -fsSL --proto '=https,file' --retry 2 -o "$script" "$(release_base)/install-helper.sh" || {
      rm -rf -- "$folder"
      die "Could not download the helper from $(release_base). Check the internet connection and run the install line again."
    }
  fi
  bash "$script" < /dev/null || rc=$?
  [[ -z "$folder" ]] || rm -rf -- "$folder"
  exit "$rc" # it has said what went wrong
}

run_release_from_github() {
  local base folder reason file rc=0 tty=/dev/null
  base="$(release_base)"
  command -v curl >/dev/null 2>&1 || die "Install curl, then run the install line again."
  folder="$(mktemp -d "${TMPDIR:-/tmp}/bawthub-release.XXXXXXXX")"
  chmod 700 "$folder"
  log "Downloading the BawtHub release${RELEASE_TAG:+ $RELEASE_TAG} from github.com/$RELEASE_SIGNER..."
  fetch_release_file() {
    curl -fsSL --proto '=https,file' --retry 2 -o "$folder/$1" "$base/$1" 2>> "$folder/download.log" || {
      printf '%s\n' "$(tail -n 3 "$folder/download.log" 2>/dev/null)" >&2
      rm -rf -- "$folder"
      die "Could not download $1 from $base. Check the internet connection and run the install line again."
    }
  }
  for file in "${RELEASE_FILES[@]}" SHA256SUMS release.sigstore.json; do fetch_release_file "$file"; done
  # A tagged public release also lists the Windows launcher; the folder's
  # checksum check needs every listed file present.
  ! grep -qE '[[:space:]]\*?install\.ps1$' "$folder/SHA256SUMS" || fetch_release_file install.ps1
  rm -f -- "$folder/download.log"
  mkdir -m 700 "$folder/.verify"
  log "Checking the release signature from $RELEASE_SIGNER..."
  reason="$(release_verify "$folder" "$RELEASE_SIGNER" "$folder/.verify")" || {
    rm -rf -- "$folder"
    die "The downloaded release could not be verified: $reason. Nothing was installed."
  }
  rm -rf -- "$folder/.verify"
  chmod 755 "$folder/install.sh"
  # Piped from curl, stdin is the script itself; give the real installer the terminal.
  { : < /dev/tty; } 2>/dev/null && tty=/dev/tty
  # "launched" only skips the banner; a menu choice also carries over.
  BAWTHUB_MENU_ACTION="$( if (( INTERACTIVE )); then printf '%s' "$ACTION"; else printf launched; fi)" \
    bash "$folder/install.sh" "$@" < "$tty" || rc=$?
  rm -rf -- "$folder"
  exit "$rc"
}

log() { printf 'install: %s\n' "$*" >&2; }
detail() { printf '%s\n' "$*" >> "$LOG_FILE"; }
# install.ps1 names a file here, and repeats why this stopped in its own window.
stop_reason() { [[ -z "${BAWTHUB_STOP_FILE:-}" ]] || printf '%s\n' "$@" 2>/dev/null > "$BAWTHUB_STOP_FILE" || true; }
die() {
  set -- "$(say_times "$*")"
  printf '\nCould not finish: %s\n' "$*" >&2
  if [[ -n "$LOG_FILE" ]]; then
    printf 'Details: %s\n' "$LOG_FILE" >&2
    tail -n 12 "$LOG_FILE" >&2
    detail "Could not finish: $*"
  fi
  stop_reason "$*"
  printf 'Fix the issue above, then run the same command again.\n' >&2
  exit 1
}
# Times in a kept message are stored as "after @EPOCH" or "Tried @EPOCH" and put
# into words only when shown: this computer's local time, or how long from now
# on a computer set to UTC, whose clock isn't the time where the person is.
say_times() {
  local text="$1" re='(after|Tried) @([0-9]{9,11})' word at said left
  while [[ "$text" =~ $re ]]; do
    word="${BASH_REMATCH[1]}"; at="${BASH_REMATCH[2]}"
    # GNU date, then macOS.
    said="$(date -d "@$at" '+%b %-d at %-I:%M %p %Z' 2>/dev/null || date -r "$at" '+%b %-d at %-I:%M %p %Z')"
    said="$word $said"
    if [[ "$said" == *' UTC' ]]; then
      left=$(( at - $(date +%s) ))
      if [[ "$word" == Tried ]]; then said="Tried $(about_time $(( -left ))) ago"
      elif (( left > 0 )); then said="in $(about_time "$left")"
      else said=now; fi
    fi
    text="${text/"$word @$at"/$said}"
  done
  printf '%s' "$text"
}
about_time() { # $1 = seconds
  local n=$(( ($1 + 59) / 60 )) unit=minute
  (( n > 0 )) || n=1
  (( n < 90 )) || { n=$(( (n + 30) / 60 )); unit=hour; }
  (( n < 48 )) || [[ "$unit" == minute ]] || { n=$(( (n + 12) / 24 )); unit=day; }
  (( n == 1 )) || unit+=s
  printf 'about %s %s' "$n" "$unit"
}
# Why the last bootstrap_call failed, as bootstrap told it: the parts that did
# not start with their reasons, then what to do. False when it gave no reason.
failure_reason() {
  [[ -s "$TEMP_DIR/failed" ]] || return 1
  sed 's/^/  /' "$TEMP_DIR/failed"
  cat "$TEMP_DIR/failed-next" 2>/dev/null || printf 'Fix the issue above, then run the same command again.\n'
}
# Another bootstrap_call (going back to what worked) must not replace the reason.
keep_failure() { rm -rf "$TEMP_DIR/kept"; mkdir "$TEMP_DIR/kept"; cp "$TEMP_DIR"/failed* "$TEMP_DIR/kept/" 2>/dev/null || true; }
kept_failure() { rm -f "$TEMP_DIR"/failed*; cp "$TEMP_DIR"/kept/* "$TEMP_DIR/" 2>/dev/null || true; }
# die after a failed bootstrap_call: the reason, not the log's last lines.
die_start() { # $1 = what could not be done, $2 = anything to add to the next step
  local reason
  reason="$(failure_reason)" || die "$1 Check Docker and the last error below.${2:+ $2}"
  printf '\nCould not finish: %s\n%s\n' "$1" "$reason" >&2
  [[ -z "${2:-}" ]] || printf '%s\n' "$2" >&2
  printf 'Details: %s\n' "$LOG_FILE" >&2
  detail "Could not finish: $1"$'\n'"$reason${2:+$'\n'$2}"
  stop_reason "$1" "$reason" ${2:+"$2"}
  exit 1
}
cleanup() {
  # Nothing past this point keeps a half-applied release.
  if (( SWAPPING )); then
    if ! settle_source; then
      printf 'install: could not put the previous release files back in %s; run the installer again to finish that.\n' "$DIR" >&2
    elif [[ -e "$DIR/$SWAP/applying" ]]; then
      printf 'install: the update was cut short, so some services may be stopped or on the new version. Run the installer again to start the version you had.\n' >&2
    fi
  fi
  [[ -z "$REGISTRY_CONTAINER" ]] || docker rm -f "$REGISTRY_CONTAINER" >/dev/null 2>&1 || true
  [[ -z "$AUTH_CONFIG" ]] || rm -rf -- "$AUTH_CONFIG"
  [[ -z "$TEMP_DIR" ]] || rm -rf -- "$TEMP_DIR"
  # The private settings copy and its atomic-write temporaries (put_setting).
  [[ -z "$PREFLIGHT_FILE" ]] || rm -f -- "$PREFLIGHT_FILE" "$PREFLIGHT_FILE".install-*
  return 0
}
trap cleanup EXIT
trap 'die "An installer command failed (line $LINENO). Check the details below."' ERR

# A Mac left alone goes to sleep, and the downloads stop until it wakes
# (TASK-4186). macOS drops this hold when the installer ends, however it ends,
# and no setting changes. The hold on full sleep (-s) works only on AC power.
stay_awake() {
  [[ "$(uname -s)" == Darwin && -z "${BAWTHUB_AWAKE:-}" ]] || return 0
  command -v caffeinate >/dev/null || return 0
  caffeinate -s -i -w "$$" </dev/null >/dev/null 2>&1 3>&- &
  # The installer this one hands over to is covered by the same hold.
  export BAWTHUB_AWAKE=1
  if [[ "$(pmset -g batt 2>/dev/null || true)" == *"'Battery Power'"* ]]; then
    log "This Mac is on battery, so it can still go to sleep and pause this. Plug it in, or keep using it until this finishes."
  else
    log "Keeping this Mac awake until this finishes. Leave the lid open."
  fi
}

header() {
  local columns="${COLUMNS:-80}" color="" reset=""
  if (( TTY_AVAILABLE )) && [[ -z "${COLUMNS:-}" ]]; then
    columns="$(stty size <&3 2>/dev/null | awk '{print $2}')" || columns=80
  fi
  [[ "$columns" =~ ^[0-9]+$ ]] || columns=80
  if [[ -t 1 && -z "${NO_COLOR+x}" && "${TERM:-}" != dumb ]]; then
    color=$'\033[1;36m'; reset=$'\033[0m'
  fi
  printf '%s' "$color"
  if (( columns < 72 )); then
    printf '\n  [ BawtHub ]\n'
  else
    printf '%s\n' '   ____                 _   _   _       _'
    printf '%s\n' '  | __ )  __ ___      _| |_| | | |_   _| |__'
    printf '%s\n' '  |  _ \ / _` \ \ /\ / / __| |_| | | | | _ \ '
    printf '%s\n' '  | |_) | (_| |\ V  V /| |_|  _  | |_| | |_) |'
    printf '%s\n' '  |____/ \__,_| \_/\_/  \__|_| |_|\__,_|_.__/'
  fi
  printf '%s  Your bots. Your space.\n\n' "$reset"
}

ask() {
  printf '%s' "$1" >&3
  IFS= read -r REPLY <&3 || die "No answer received. Reopen a terminal and try again."
}
# For uninstall questions: drop anything typed before the question was shown, so
# a stray key pressed during a slow step never answers it.
ask_fresh() {
  local saved
  if saved="$(stty -g <&3 2>/dev/null)"; then
    if stty -icanon min 0 time 0 <&3 2>/dev/null; then cat <&3 >/dev/null 2>&1 || true; fi
    stty "$saved" <&3 2>/dev/null || true
  fi
  ask "$1"
}

usage() {
  printf '%s\n' 'Usage: install.sh [install|update|configure|uninstall|open|help-another] [options]'
  printf '%s\n' '  install --core-only: first install with chat and bots only (no voice or agent tools)'
  printf '%s\n' '  install --bot-pack FILE: add the bots in a pack exported from another install'
  printf '%s\n' '  update: install, applying newer published image pins without asking'
  printf '%s\n' '  install|update --allow-older: go back to an older release than the one installed'
  printf '%s\n' '  install --tenant-name NAME: set a unique project name on a first install'
  printf '%s\n' '  first install or configure: --voice pocket|off --microphone on|off --agent-tools on|off'
  printf '%s\n' '             --gpu on|off (Moshi on this computer'"'"'s NVIDIA GPU; a first install offers it when the GPU can run it)'
  printf '%s\n' '             --port NUMBER --service-port NUMBER --mcp-port NUMBER --preview-port NUMBER'
  printf '%s\n' '             --lan-address HOST --access signin|trusted-lan'
  printf '%s\n' '             --bot-inspection on|off (owner-authorized Tasks screenshots; needs signin)'
  printf '%s\n' '             --host-access on|off (a login on this computer for bots; default on)'
  printf '%s\n' '  install/configure: --managed-https [--https-port PORT] (free BawtHub name; a first install'
  printf '%s\n' '             in a terminal asks, --no-managed-https skips the question; with no terminal'
  printf '%s\n' '             there is no name unless --managed-https or --name asks for one).'
  printf '%s\n' '             The name comes from a BawtHub service on Cloudflare; what it sees and publishes:'
  printf '%s\n' '             https://github.com/bawthub/bawthub/blob/main/docs/INSTALL.md#the-free-https-address'
  printf '%s\n' '  install/configure: --name NAME (the free name to use, e.g. hub for hub.bawthub.net;'
  printf '%s\n' '             on configure this renames it, and the old address redirects to the new one)'
  printf '%s\n' '  configure: --retry-address (ask again for an address that could not be set up)'
  printf '%s\n' '  configure HTTPS: --https-domain NAME|off --https-dns cloudflare|porkbun|route53|dns_<acme.sh hook>'
  printf '%s\n' '             --https-credentials FILE (the DNS host API keys as KEY=VALUE lines)'
  printf '%s\n' '             --https-port NUMBER (default 443; 8443 when Docker Desktop cannot publish 443)'
  printf '%s\n' '  uninstall: --wipe --confirm TENANT (otherwise keeps all data)'
  printf '%s\n' '             --lose-backup-keys (erase even if encrypted backups can never be opened again)'
  printf '%s\n' '  open: show the address and open it in the browser; until the owner account exists,'
  printf '%s\n' '             with the setup link and code'
  printf '%s\n' '  help-another: let this computer run code tests for a BawtHub on another computer'
  printf '%s\n' '  install|update|uninstall --cli-only: only the bh command, for a BawtHub on another'
  printf '%s\n' '             computer (no Docker needed; asks for its address and a connection token,'
  printf '%s\n' '             or set BAWTHUB_URL and BAWTHUB_TOKEN)'
  printf '%s\n' '  No arguments: interactive menu when a terminal is available.'
}

# ── 1. Preflight ───────────────────────────────────────────────────────────
preflight() {
local os arch disk probe memory
os="$(uname -s)"; arch="$(uname -m)"
case "$os" in Darwin|Linux) ;; *) die "Use macOS or Linux with Docker installed." ;; esac
case "$arch" in x86_64|amd64|aarch64|arm64) ;; *) die "This computer needs a supported Intel/AMD 64-bit or ARM64 processor." ;; esac
local docker_err
if [[ "$os" == Darwin ]]; then
  command -v docker >/dev/null || die "Docker is not installed. Install Docker Desktop for Mac (https://docs.docker.com/desktop/setup/install/mac-install/), open it once, then run the install line again."
  docker info >/dev/null 2>&1 || die "Docker is installed but not running. Open Docker Desktop, wait for it to say it is running, then run the install line again."
  docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is missing. Update Docker Desktop (it includes Compose), then run the install line again."
else
  command -v docker >/dev/null || die "Docker is not installed. Install Docker Engine with Compose:
    curl -fsSL https://get.docker.com | sudo sh
    sudo usermod -aG docker \$USER
  then log out and back in, and run the install line again. Details: https://docs.docker.com/engine/install/"
  if ! docker_err="$(docker info 2>&1 >/dev/null)"; then
    if [[ "$docker_err" == *"permission denied"* ]]; then
      die "Docker is installed, but your user cannot use it. Run: sudo usermod -aG docker \$USER
  then log out and back in, and run the install line again."
    fi
    die "Docker is installed but not running. Start it with: sudo systemctl enable --now docker
  (Docker Desktop for Linux: systemctl --user start docker-desktop), then run the install line again."
  fi
  docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is missing. Ubuntu/Debian: sudo apt-get install -y docker-compose-plugin (or docker-compose-v2), then run the install line again. Details: https://docs.docker.com/compose/install/linux/"
fi
[[ "$ACTION" == install || "$ACTION" == update ]] || return 0
python3 -I -c 'import fcntl, json, sys; sys.exit(sys.version_info < (3, 9))' >/dev/null 2>&1 || \
  die "Install Python 3.9 or newer on the Docker host (check 'python3 --version'). Setup needs it to reconcile agent workers."
for bin in git curl; do
  # A bundle (or a bundle-installed copy) replaces the git download.
  [[ "$bin" != git || -d "$DIR/.git" || ( -z "$BUNDLE" && ! -f "$DIR/$SOURCE_MARK" ) ]] || continue
  command -v "$bin" >/dev/null || die "$bin is missing (Ubuntu: sudo apt-get install -y $bin)"
done
probe="$DIR"
while [[ ! -d "$probe" && "$probe" != / ]]; do probe="$(dirname "$probe")"; done
disk="$(df -Pk "$probe" | awk 'END {print $4}')"
[[ "$disk" =~ ^[0-9]+$ ]] || die "Cannot check free disk space at $probe. Check that the disk is available."
(( disk >= 5 * 1024 * 1024 )) || die "Free at least 5 GB on the installation disk."
pending_first="$DIR/deploy/.first-install-pending"
if [[ -f "${TENANT_ENV:-$DIR/deploy/tenant.env}" && -z "${TENANT_ENV:-}" && -f "$pending_first" && ! -L "$pending_first" ]] &&
  (( CORE_ONLY || MANAGED_HTTPS || ${#SETTINGS[@]} )); then
  # The same first-install command after a failed first install: its
  # leftover manifest and secrets are this install's own, so resume it.
  FIRST_INSTALL=1
  RESUME_FIRST=1
elif [[ -f "${TENANT_ENV:-$DIR/deploy/tenant.env}" ]]; then
  (( ! CORE_ONLY )) || die "--core-only is for a first install. Use Change settings to turn parts off on this one."
  (( ${#SETTINGS[@]} == 0 )) || die "Install setting flags are for a first install. Use configure on this one, or choose another BAWTHUB_DIR."
else
  FIRST_INSTALL=1
  [[ ! -L "$DIR" && ! -L "$DIR/deploy" && ! -L "$DIR/deploy/tenant.env" ]] || \
    die "Choose a separate BAWTHUB_DIR without a symlink to another installation."
  [[ -z "${TENANT_ENV:-}${BAWTHUB_MASTER_KEY_FILE:-}${LLM_BAWT_SECRET_KEY_FILE:-}${BRIDGE_CLAUDE_TOKEN_SECRET_FILE:-}" ]] || \
    die "Use a separate BAWTHUB_DIR without TENANT_ENV or custom secret file paths for a first install."
fi
# Images live in Docker's own storage, which may be another disk than the
# checkout (or, with Docker Desktop, inside its virtual disk). Gate on it only
# when this computer can measure it. A first install downloads the core images
# (about 12 GB measured); an existing install already has them.
docker_storage
if (( FIRST_INSTALL && ! RESUME_FIRST )) && [[ -n "$DOCKER_FREE" ]] && (( DOCKER_FREE < 15 * 1024 * 1024 )); then
  die "Free at least 15 GB where Docker keeps images ($DOCKER_ROOT has $(gib $((DOCKER_FREE * 1024)))): chat and bots alone take about 12 GB."
fi
memory="$(docker info --format '{{.MemTotal}}' 2>/dev/null || true)"
if [[ "$memory" =~ ^[0-9]+$ ]]; then
  (( memory >= 2 * 1024 * 1024 * 1024 )) || die "Give Docker at least 2 GB of memory (4 GB or more recommended)."
fi
hardware_report "$os" "$disk" "$memory"
}

# ── Hardware report ────────────────────────────────────────────────────────
# Read-only: nothing is uploaded and no Docker setting is changed. Each part
# is rated on its own, so a small machine still installs the core.
# Figures measured on a 16 GB Apple M4 MacBook Air with Docker Desktop at 8 GB
# (the default stack idles at about 3.5 GB inside Docker), and on Linux:
#   core (app, agent bridge, embeddings, frontend, ops, database)  2.0 GB idle, 12 GB of images
#   voice replies (Pocket)  0.8 GB peak, about 3 CPUs while speaking, first
#                           audio in 0.1 s, about 3x faster than real time; 6.8 GB of images
#   agent tools (browser, crawler)  0.7 GB idle, 11 GB of images
#   dictation (CPU)  capped at 0.75 GB; not yet verified on Apple Silicon
#   coding previews  each house may use up to half of Docker's memory; a dev
#                    server takes 0.6 GB and a build beside it 1.1 GB more
capability() { # NAME STATUS DETAIL; notes any part that is not fully available
  case "$2" in constrained|"not recommended") SHORT_ON_DOCKER=1 ;; esac
  case "$1:$2" in "Voice replies:not recommended"|"Agent web tools:not recommended") SHORT_MEMORY=1 ;; esac
  if [[ -n "$3" ]]; then printf '    %-16s %-16s %s\n' "$1" "$2" "$3"
  else printf '    %-16s %s\n' "$1" "$2"; fi
}

# Moshi (TTS and STT together) on this computer's NVIDIA GPU: needs a linux
# amd64 Docker engine, 12 GiB or more of free GPU memory and the GPU exposed to
# Docker through CDI as nvidia.com/gpu=all (bootstrap's GPU=1 requirement).
GPU_VOICE="" GPU_VOICE_NOTE=""
gpu_in_docker() { # Docker can hand the NVIDIA GPU to a container
  local devices
  devices="$(docker info --format '{{range .DiscoveredDevices}}{{if eq .Source "cdi"}}{{println .ID}}{{end}}{{end}}' 2>/dev/null)" || \
    devices="$(nvidia-ctk cdi list 2>/dev/null)" || devices=""
  grep -qx 'nvidia.com/gpu=all' <<<"$devices"
}
gpu_voice_check() {
  local free arch
  GPU_VOICE=no
  arch="$(docker info --format '{{.OSType}}/{{.Architecture}}' 2>/dev/null || true)"
  if [[ "$arch" != linux/x86_64 && "$arch" != linux/amd64 ]]; then
    GPU_VOICE_NOTE="Moshi needs a linux/amd64 Docker engine (this one is ${arch:-unknown})"; return 0
  fi
  free="$(nvidia-smi --query-gpu=memory.free --format=csv,noheader,nounits 2>/dev/null | sort -n | tail -n 1 | tr -dc 0-9)"
  if [[ -z "$free" ]] || (( free < 12 * 1024 )); then
    GPU_VOICE_NOTE="Moshi needs 12 GB of free GPU memory (${free:-unknown} MiB free)"; return 0
  fi
  if ! gpu_in_docker; then
    if command -v nvidia-ctk >/dev/null 2>&1; then
      GPU_VOICE_NOTE="Docker can't use the GPU yet; run 'sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml', then install again"
    else
      GPU_VOICE_NOTE="Docker can't use the GPU; install the NVIDIA Container Toolkit, run 'sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml', then install again"
    fi
    return 0
  fi
  GPU_VOICE=ready
}

# What the report read, kept for the first bot so it never has to look: written
# next to the manifest on a first install, handed to the app by bootstrap once
# it answers, then removed. For its first week the first bot's instructions include
# the specs (not the account), so an online model's provider gets them; the
# hardware report says so.
INSTALL_FACTS=""
fact() { # KEY TEXT, quoted for JSON; nothing when empty
  local text
  text="$(printf '%s' "$2" | LC_ALL=C tr -cd 'A-Za-z0-9 ._()@,:/+-' | cut -c1-120)"
  [[ -z "$text" ]] || INSTALL_FACTS+="${INSTALL_FACTS:+, }\"$1\": \"$text\""
}
fact_number() { # KEY VALUE (a whole number, or true); nothing otherwise
  [[ ! "$2" =~ ^([0-9]+|true)$ ]] || INSTALL_FACTS+="${INSTALL_FACTS:+, }\"$1\": $2"
}
collect_install_facts() { # SYSTEM PROCESSOR MEMORY_BYTES DISK_KB
  local card="" account
  INSTALL_FACTS=""
  fact system "$1"
  fact processor "$2"
  [[ -z "$3" ]] || fact_number memory_gb "$(( ($3 + 536870912) / 1073741824 ))"
  fact_number disk_free_gb "$(( $4 / 1048576 ))"
  if [[ "$os" != Darwin ]]; then
    # The card with the most memory: "24576, NVIDIA GeForce RTX 4090".
    card="$(nvidia-smi --query-gpu=memory.total,name --format=csv,noheader,nounits 2>/dev/null | sort -n | tail -n 1)" || card=""
    if [[ "$card" =~ ^([0-9]+),\ *(.+)$ ]]; then
      fact graphics "${BASH_REMATCH[2]}"
      fact_number graphics_memory_gb "$(( (BASH_REMATCH[1] + 512) / 1024 ))"
      ! gpu_in_docker || fact_number graphics_usable true
    fi
  fi
  account="$(id -un 2>/dev/null)" || account=""
  [[ ! "$account" =~ ^[A-Za-z0-9_.@-]{1,64}$ ]] || fact account "$account"
}

hardware_report() {
  local os="$1" disk="$2" memory="$3" host="" chip="" version="" cpus="" engine="" gb resources
  local docker_line voice dictation tools previews gpu
  gb=$((1024 * 1024 * 1024))
  SHORT_ON_DOCKER=0; SHORT_DISK=0; SHORT_MEMORY=0; SHORT_VOICE=0
  cpus="$(docker info --format '{{.NCPU}}' 2>/dev/null || true)"
  engine="$(docker info --format '{{.Architecture}}' 2>/dev/null || true)"
  if [[ "$os" == Darwin ]]; then
    version="macOS $(sw_vers -productVersion 2>/dev/null || echo unknown)"
    chip="$(sysctl -n machdep.cpu.brand_string 2>/dev/null || true)"
    host="$(sysctl -n hw.memsize 2>/dev/null || true)"
    resources="Docker Desktop > Settings > Resources"
  else
    version="Linux $(uname -r 2>/dev/null || true)"
    chip="$(awk -F': *' '/^model name/ { print $2; exit }' /proc/cpuinfo 2>/dev/null || true)"
    host="$(awk '/^MemTotal:/ { print $2 * 1024; exit }' /proc/meminfo 2>/dev/null || true)"
    resources="your Docker settings"
  fi
  [[ "$host" =~ ^[0-9]+$ ]] || host=""
  [[ "$cpus" =~ ^[0-9]+$ ]] || cpus=""
  [[ "$memory" =~ ^[0-9]+$ ]] || memory=""
  (( ! FIRST_INSTALL )) || collect_install_facts "$version" "$chip" "$host" "$disk"
  printf '\n  This computer\n'
  printf '    %s, %s (%s)' "$version" "${chip:-unknown processor}" "$(uname -m)"
  [[ -z "$host" ]] || printf ', %s memory' "$(gib "$host")"
  printf '\n'
  docker_line="Docker: ${memory:+$(gib "$memory") memory}${memory:+, }${cpus:-?} CPUs${engine:+ ($engine)}"
  printf '    %s; %s free for the installation\n' "$docker_line" "$(gib $((disk * 1024)))"
  (( ! FIRST_INSTALL )) || printf '    Your first bot is told these specs for its first week. If it uses an online\n    model, that model'"'"'s provider gets them too.\n'
  # Images: core about 12 GB; voice replies and agent tools about 18 GB more.
  if [[ -z "$DOCKER_FREE" ]]; then
    printf '    Image storage: not visible from here; check %s.\n' \
      "$([[ "$os" == Darwin ]] && echo "the disk usage limit in $resources" || echo "free space where Docker keeps images")"
    printf '    Chat and bots need about 12 GB of images; every part about 31 GB.\n'
  else
    printf '    Image storage: %s free in %s\n' "$(gib $((DOCKER_FREE * 1024)))" "$DOCKER_ROOT"
    if (( DOCKER_FREE < 32 * 1024 * 1024 )); then
      printf '    Every part together needs about 31 GB of images; voice replies and agent tools take about 18 GB of it.\n'
      SHORT_DISK=1
    fi
  fi
  if [[ -z "$memory" ]]; then
    printf '  Docker did not report its memory, so the parts below are not rated.\n\n'
    return 0
  fi
  printf '  What it can run (Docker memory counts, not the computer'"'"'s)\n'
  # Core: measured 2.0 GB idle; 2 GB is the floor checked above.
  if (( memory < 3 * gb )); then
    capability "Chat and bots" constrained "starts, but leaves no room for growth; give Docker 4 GB or more in $resources"
  else
    capability "Chat and bots" available ""
  fi
  # Voice replies: core plus 0.8 GB peak and about 3 CPUs while speaking.
  if (( memory < 3 * gb )); then
    voice="not recommended:give Docker 4 GB or more in $resources, or turn voice off in Change settings"
  elif (( memory < VOICE_MIN_MIB * 1048576 )) || [[ -n "$cpus" && "$cpus" -lt 4 ]]; then
    voice="constrained:may speak slower than real time; 4 GB and 4 CPUs for Docker recommended in $resources"
  else
    voice="available:"
  fi
  capability "Voice replies" "${voice%%:*}" "${voice#*:}"
  (( memory >= VOICE_MIN_MIB * 1048576 )) || SHORT_VOICE=1
  # Dictation: the CPU recognizer is not yet verified on ARM (Apple Silicon).
  if [[ "$engine" == aarch64 || "$engine" == arm64 ]]; then
    dictation="experimental:not yet verified on ARM; turn it off in Change settings if it doesn't work"
  elif (( memory < 4 * gb )); then
    dictation="constrained:needs 0.75 GB more; 4 GB for Docker recommended in $resources"
  else
    dictation="available:"
  fi
  capability "Dictation" "${dictation%%:*}" "${dictation#*:}"
  # Agent tools: 0.7 GB idle and more while a page loads.
  if (( memory < 4 * gb )); then
    tools="not recommended:turn agent tools off in Change settings, or give Docker 6 GB or more"
  elif (( memory < 6 * gb )); then
    tools="constrained:browsing may be slow; 6 GB for Docker recommended in $resources"
  else
    tools="available:"
  fi
  capability "Agent web tools" "${tools%%:*}" "${tools#*:}"
  # Coding previews: an 8 GB Linux computer without swap froze when a bot ran a
  # dev server beside everything else (TASK-5062). A nominal 10 GB machine
  # reports about 9.7 GB.
  if (( memory < 6 * gb )); then
    previews="not recommended:set HOUSES=0 in tenant.env, or give Docker 10 GB or more"
  elif (( memory < 9 * gb + gb / 2 )); then
    previews="constrained:room for one app at a time; 10 GB for Docker recommended in $resources"
  else
    previews="available:"
  fi
  capability "Coding previews" "${previews%%:*}" "${previews#*:}"
  if [[ "$os" == Darwin ]]; then
    gpu="not supported:Docker on Mac can't use the Apple GPU; voice uses the CPU instead"
  elif command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi -L >/dev/null 2>&1; then
    gpu_voice_check
    case "$GPU_VOICE" in
      ready) gpu="available:Moshi voices and speech input can run on the NVIDIA GPU" ;;
      *) gpu="not available:$GPU_VOICE_NOTE" ;;
    esac
  else
    gpu="not supported:no NVIDIA GPU found; voice uses the CPU instead"
  fi
  capability "GPU voice" "${gpu%%:*}" "${gpu#*:}"
  if (( SHORT_ON_DOCKER )) && [[ -n "$host" ]] && (( host >= 2 * memory )); then
    printf '  Docker has %s of this computer'"'"'s %s. Raising it in %s helps the optional parts.\n' \
      "$(gib "$memory")" "$(gib "$host")" "$resources"
  fi
  printf '  Each part is rated on its own; turn any optional part on or off later with Change settings.\n\n'
}

# A new manifest starts with voice replies and agent tools on. Before the
# first download, offer chat and bots only when this computer is short for
# them: one of their images running out of space would stop the same pull that
# starts the core.
first_install_parts() {
  local reason=""
  # Short storage outranks short memory: only storage can stop the pull.
  if (( SHORT_DISK )); then reason="Docker's image storage is short for every part"
  elif (( SHORT_MEMORY )); then reason="Docker's memory is short for voice replies or agent tools"
  fi
  if (( ! CORE_ONLY )) && [[ -n "$reason" ]]; then
    if (( INTERACTIVE )); then
      ask "  $reason. Start with chat and bots only, and add the rest later in Change settings? [Y/n]: "
      case "$REPLY" in ""|y|Y|yes|Yes) CORE_ONLY=1 ;; esac
    elif (( SHORT_DISK )); then
      CORE_ONLY=1
    elif (( SHORT_VOICE )); then
      # Voice that doesn't fit fails readiness; --voice pocket still overrides.
      put_setting VOICE off
      log "Docker's memory is short for voice replies, so they start off. Turn them on later with Change settings or configure --voice pocket."
    else
      log "$reason; installing them anyway. Run with --core-only to leave them out."
    fi
  fi
  (( CORE_ONLY )) || { first_install_gpu; return 0; }
  put_setting VOICE off
  put_setting AGENT_TOOLS 0
  log "Starting with chat and bots only${reason:+ ($reason)}. Turn on voice replies and agent tools later with Change settings."
}

# A fresh install on a computer whose NVIDIA GPU can run Moshi offers it, on by
# default: GPU=1 with the release's MOSHI_IMAGE_REF pin. --gpu off/on decides
# without asking; anything else keeps the CPU voices.
first_install_gpu() {
  local want="" item
  for item in ${SETTINGS[@]+"${SETTINGS[@]}"}; do
    case "$item" in GPU=*) want="${item#GPU=}" ;; VOICE=off) want=0 ;; esac
  done
  [[ "$want" != 0 ]] || return 0
  [[ "$(manifest_value VOICE)" != off ]] || return 0
  [[ "$GPU_VOICE" == ready ]] || {
    [[ "$want" != 1 ]] || die "--gpu on: ${GPU_VOICE_NOTE:-no NVIDIA GPU found}."
    return 0
  }
  [[ -n "$(manifest_value MOSHI_IMAGE_REF)" ]] || { log "This release has no Moshi image; voice stays on the CPU."; return 0; }
  if [[ -z "$want" ]] && (( INTERACTIVE )); then
    ask "  Your NVIDIA GPU can run Moshi voices and speech input (about 7 GB download). Set it up? [Y/n]: "
    case "$REPLY" in ""|y|Y|yes|Yes) ;; *) return 0 ;; esac
  fi
  put_setting VOICE pocket
  put_setting GPU 1
  log "Moshi voices and speech input will run on the NVIDIA GPU."
}

private_access() {
if [[ -n "${GH_TOKEN:-}" ]]; then
  # GHCR auth goes in a throwaway Docker config, removed on any exit, so the
  # token never reaches the caller's ~/.docker or a credential helper. The auth
  # entry is written directly (no `docker login`): a config that already holds
  # auths skips Docker's native credential-helper autodetection.
  # A temp config has no context store, so carry the active endpoint as
  # DOCKER_HOST, and refuse TLS contexts whose material can't be carried.
  if [[ -z "${DOCKER_HOST:-}" ]]; then
    ctx="$(docker context show 2>/dev/null || echo default)"
    if [[ "$ctx" != default ]]; then
      [[ -z "$(docker context inspect "$ctx" --format '{{range .TLSMaterial}}x{{end}}' 2>/dev/null)" ]] || \
        die "Docker context '$ctx' uses TLS; set DOCKER_HOST/DOCKER_TLS_VERIFY/DOCKER_CERT_PATH for it, or log in to ghcr.io yourself and run without GH_TOKEN"
      DOCKER_HOST="$(docker context inspect "$ctx" --format '{{.Endpoints.docker.Host}}')" || die "cannot read Docker context '$ctx'"
      export DOCKER_HOST
    fi
  fi
  # CLI plugins (compose) can live under the caller's config dir, as with
  # Docker Desktop on macOS, so list the directories they load from now and
  # keep them visible to the temp config.
  plugin_dirs=""
  while IFS= read -r p; do
    [[ -n "$p" ]] || continue
    d="${p%/*}"; d="${d//\\/\\\\}"; d="${d//\"/\\\"}"   # JSON string escape
    plugin_dirs="$plugin_dirs${plugin_dirs:+,}\"$d\""
  done < <(docker info --format '{{range .ClientInfo.Plugins}}{{.Path}}{{println}}{{end}}' 2>/dev/null || true)
  unset DOCKER_CONTEXT
  DOCKER_CONFIG="$(mktemp -d)"; export DOCKER_CONFIG
  AUTH_CONFIG="$DOCKER_CONFIG"
  ( umask 077; printf '{"auths":{"ghcr.io":{"auth":"%s"}},"cliPluginsExtraDirs":[%s]}\n' \
      "$(printf 'token:%s' "$GH_TOKEN" | base64 | tr -d '\n')" "$plugin_dirs" > "$DOCKER_CONFIG/config.json" )
  docker info >/dev/null 2>&1 || die "cannot reach the Docker daemon after switching to a temporary config"
  docker compose version >/dev/null 2>&1 || die "Docker Compose is not available with a temporary config; run 'docker login ghcr.io' yourself, then re-run without GH_TOKEN"
fi
}

# ── 2. Source (installer + compose overlays only; images are prebuilt) ────
# The installed release's own files and its image pins belong together
# (TASK-2917), so before a newer release's files replace them they are kept in
# $DIR/$SWAP. keep_source drops that copy once the release is applied;
# undo_source puts it back. Leaving the installer any other way undoes it
# (cleanup), and after a power cut the next run does (recover_source). Only
# release files are copied, never settings, data or untracked files.
# $SWAP/applying marks an update that may have changed what is running: going
# back then also means starting the previous release, so the copy stays until
# that release is running.
SWAP=.bawthub-swap
release_files() { # files the installed release put in $DIR, sorted
  if [[ -f "$DIR/$SOURCE_MARK" ]]; then sed -E 's/^[0-9a-f]{64}  \*?//' "$DIR/$SOURCE_MARK"
  elif [[ -d "$DIR/.git" ]]; then git -C "$DIR" -c core.quotePath=false ls-files
  fi | sort -u
}
drop_files() { # $1 = list of release files to remove, with the folders that empties
  local path
  while IFS= read -r path; do
    case "/$path/" in */../*) continue ;; esac
    # The other release may ship a folder where this one had a file.
    [[ -d "$DIR/$path" && ! -L "$DIR/$path" ]] && continue
    rm -f -- "$DIR/$path" || return 1
  done < "$1"
  sed -n 's#/[^/]*$##p' "$1" | sort -ru | while IFS= read -r path; do
    case "/$path/" in */../*) continue ;; esac
    (cd "$DIR" && rmdir -p -- "$path") 2>/dev/null || true
  done
}
live_pins() { grep -E "^${PIN_KEY_RE}=" "$env_file" 2>/dev/null || true; }
begin_swap() { # $1 = files the installed release owns, $2 = files the new one ships
  local work="$DIR/$SWAP.new" path
  mkdir -p "$DIR"
  rm -rf -- "$work"
  (umask 077; mkdir "$work") || die "Could not write to $DIR; nothing changed."
  { cat "$1"; printf '%s\n' "$SOURCE_MARK" "$SOURCE_RELEASE"; } | while IFS= read -r path; do
    case "/$path/" in */../*) continue ;; esac
    if [[ -f "$DIR/$path" || -L "$DIR/$path" ]]; then echo "$path"; fi
  done | sort -u > "$work/previous-files"
  { cat "$2"; printf '%s\n' "$SOURCE_MARK" "$SOURCE_RELEASE"; } | sort -u > "$work/incoming-files"
  if [[ -s "$work/previous-files" ]]; then
    tar -cf "$work/previous.tar" -C "$DIR" -T "$work/previous-files" >> "$LOG_FILE" 2>&1 \
      || { rm -rf -- "$work"; die "Could not keep a copy of the installed release before updating; nothing changed."; }
  fi
  [[ ! -d "$DIR/.git" ]] || git -C "$DIR" rev-parse -q --verify HEAD > "$work/head" 2>> "$LOG_FILE" || rm -f -- "$work/head"
  live_pins > "$work/pins"
  echo "$$" > "$work/pid"
  sync 2>/dev/null || true
  SWAPPING=1
  mv "$work" "$DIR/$SWAP"
}
keep_source() {
  SWAPPING=0
  [[ -d "$DIR/$SWAP" ]] || return 0
  sync 2>/dev/null || true
  # Renamed first: a half-deleted copy must never be restored from.
  rm -rf -- "$DIR/$SWAP.new" && mv "$DIR/$SWAP" "$DIR/$SWAP.new" && rm -rf -- "$DIR/$SWAP.new"
}
# Put the installed release's files back exactly as begin_swap found them. The
# copy stays, so a run cut off here can do it again.
restore_files() {
  # Called where errexit is off: every step checks its own result.
  local work="$DIR/$SWAP" mode=--hard
  [[ -d "$work" ]] || return 0
  [[ ! -s "$work/previous-files" || -f "$work/previous.tar" ]] || return 1
  if [[ -f "$work/head" ]]; then
    # A bundle release was applied over this clone: its files, not the clone's
    # stale HEAD, are the release. Move only HEAD and the index back; the
    # working files come from the copy below.
    ! grep -qxF "$SOURCE_MARK" "$work/previous-files" || mode=--mixed
    git -C "$DIR" reset -q "$mode" "$(cat "$work/head")" >> "$LOG_FILE" 2>&1 || return 1
  fi
  # Files only the new release shipped.
  comm -13 "$work/previous-files" "$work/incoming-files" > "$work/added-files" || return 1
  drop_files "$work/added-files" || return 1
  if [[ -s "$work/previous-files" ]]; then
    tar -xf "$work/previous.tar" -C "$DIR" >> "$LOG_FILE" 2>&1 || return 1
  fi
}
undo_source() {
  restore_files && keep_source || return 1
  # Nothing was installed here before.
  rmdir "$DIR" 2>/dev/null || true
}
restore_pins() { # $1 = the pin lines to go back to; every other setting stays
  local tmp="$env_file.install-$$"
  (umask 077; awk -v re="^${PIN_KEY_RE}=" '
    {key = $0; sub(/=.*/, "", key)}
    NR == FNR {want[key] = $0; order[++n] = key; next}
    $0 ~ re {if (key in want && !(key in seen)) print want[key]; seen[key] = 1; next}
    {print}
    END {for (i = 1; i <= n; i++) if (!(order[i] in seen)) {print want[order[i]]; seen[order[i]] = 1}}
  ' "$1" "$env_file" > "$tmp") && mv -f "$tmp" "$env_file"
}
# An update cut off before it was confirmed running goes back whole: the pins
# first, then the files, so a run cut off in between still finds both to undo.
# The next update then starts from the release you had, and can return to it.
settle_source() {
  [[ -d "$DIR/$SWAP" ]] || return 0
  if [[ "$(live_pins)" != "$(cat "$DIR/$SWAP/pins")" ]]; then
    # No pins were recorded: there is no release to go back to.
    [[ -s "$DIR/$SWAP/pins" ]] || { keep_source; return; }
    restore_pins "$DIR/$SWAP/pins" || return 1
  fi
  if [[ -e "$DIR/$SWAP/applying" ]]; then restore_files || return 1
  else undo_source || return 1; fi
  log "The files of the release you had are back in place."
}
# The copy of the databases a failed update saved first, for someone whose
# previous version no longer starts on them: releases before v0.1.222 refuse a
# database a newer one changed, and their own docs don't cover this. bootstrap
# writes the record before the update can change anything and clears it once a
# start succeeds; an older release's bootstrap doesn't know it, so the way back
# clears it here.
first_copy_file() { printf '%s' "$(dirname "$env_file")/.update/databases/$(manifest_value TENANT_NAME)/first-copy"; }
put_back_hint() {
  local copy
  copy="$(cat "$(first_copy_file)" 2>/dev/null)" || copy=""
  [[ -z "$copy" || ! -d "$copy" ]] || printf ' To return to the version you had instead, put back the copy of your data saved before the update, in %s: https://github.com/bawthub/bawthub/blob/main/docs/INSTALL.md#put-back-a-copy-of-the-databases' "$copy"
}
# Start the release whose files are back. The copy goes only once it runs, so
# after a failed start the next run tries again.
start_previous() {
  local tenant
  SWAPPING=0
  # Here, because the release going back may not do this itself.
  # The project name as bootstrap resolves it.
  tenant="$(manifest_value TENANT_NAME)"
  tenant="${tenant:-$(manifest_value COMPOSE_PROJECT_NAME)}"
  drop_stale_release_mounts "${tenant:-${COMPOSE_PROJECT_NAME:-bawthub}}" "$DIR/deploy/compose" 2>> "$LOG_FILE" \
    || detail "Could not check for containers that hold replaced release files."
  BAWTHUB_GOING_BACK=1 bootstrap_call up || return 1
  rm -f -- "$(first_copy_file)"
  keep_source
}
# Did an interrupted update get finished some other way (bootstrap run by
# hand)? Then both of BawtHub's own services run its images and answer, and
# going back would undo a working version.
update_runs() {
  local key service want running
  [[ -e "$DIR/$SWAP/applying" && "$(live_pins)" != "$(cat "$DIR/$SWAP/pins")" ]] || return 1
  for service in app frontend; do
    key=APP_IMAGE_REF; [[ "$service" == app ]] || key=TENANT_FRONTEND_IMAGE_REF
    want="$(manifest_value "$key")"
    running="$(docker ps --filter "label=com.docker.compose.project=$(manifest_value TENANT_NAME)" \
      --filter "label=com.docker.compose.service=$service" --format '{{.Image}}' 2>/dev/null | head -n 1)" || return 1
    # A release bundle's copy has another name and the same digest.
    [[ -n "$running" && "${running##*@}" == "${want##*@}" ]] || return 1
  done
  VERIFY_TIMEOUT_SECONDS=30 bootstrap_call verify
}
recover_source() { # $1 = stopped: leave the previous release's services alone
  local pid
  [[ -d "$DIR/$SWAP" ]] || return 0
  pid="$(cat "$DIR/$SWAP/pid" 2>/dev/null)" || pid=""
  if [[ "$pid" =~ ^[0-9]+$ && "$pid" != "$$" ]] && ps -p "$pid" -o args= 2>/dev/null | grep -q bash; then
    die "Another BawtHub install or update is running for $DIR (process $pid). Wait for it to finish. If that process is something else, delete $DIR/$SWAP/pid."
  fi
  if [[ "${1:-}" != stopped ]] && update_runs; then
    log "The version an interrupted update installed is running; keeping it."
    rm -f -- "$(first_copy_file)"
    keep_source
    return 0
  fi
  log "An earlier update was interrupted; finishing that first."
  # git leaves its lock behind when it is cut off.
  rm -f -- "$DIR/.git/index.lock"
  settle_source || die "Could not put the previous release's files back in $DIR."
  [[ -e "$DIR/$SWAP/applying" ]] || return 0
  if [[ "${1:-}" == stopped ]]; then keep_source; return; fi
  # Before anything that can fail, such as a download: the interrupted update
  # may have left some of the new release's services running.
  log "Starting the version you had."
  start_previous || die_start "The version you had did not start, so nothing newer was installed." "If it keeps failing, the update may have changed the database in a way that version can't use: delete the folder $DIR/$SWAP and run the update again to go on to the new version.$(put_back_hint)"
}

fetch_source() {
if [[ -n "$BUNDLE" ]]; then bundle_source; return 0; fi
if [[ ! -d "$DIR/.git" && -f "$DIR/$SOURCE_MARK" ]]; then
  # Installed from a bundle without git: repair with the installed release.
  source_unchanged "Files in $DIR changed since the release was applied"
  log "keeping the release installed from a bundle; to update, run install.sh from a newer bundle"
  return 0
fi
local git=(git) owned="$TEMP_DIR/owned-files" incoming="$TEMP_DIR/incoming-files" stale="$TEMP_DIR/stale-files" path
if [[ -n "${GH_TOKEN:-}" ]]; then
  # From a private file, so the token never shows in the process list.
  (umask 077; printf '[http]\n\textraHeader = Authorization: Basic %s\n' \
    "$(printf 'x-access-token:%s' "$GH_TOKEN" | base64 | tr -d '\n')" > "$TEMP_DIR/git-login")
  git+=(-c "include.path=$TEMP_DIR/git-login")
fi
if [[ -d "$DIR/.git" ]]; then
  log "updating $DIR to $REF"
  if ! "${git[@]}" -C "$DIR" fetch -q origin "$REF" >> "$LOG_FILE" 2>&1; then
    [[ -f "$DIR/$SOURCE_MARK" ]] || die "Could not download the update. Check your internet connection and repository address."
    source_unchanged "Files in $DIR changed since the last release was applied"
    log "could not download a newer release; keeping the release installed from a bundle"
    return 0
  fi
  release_files > "$owned"
  git -C "$DIR" -c core.quotePath=false ls-tree -r --name-only FETCH_HEAD | sort > "$incoming" || die "Could not read the downloaded release."
  if [[ -f "$DIR/$SOURCE_MARK" ]]; then
    # A bundle release was applied over this clone. Move the clone to the
    # downloaded release only when it contains that release and none of the
    # bundle's files were edited since.
    source_unchanged "Files in $DIR changed since the last release was applied"
    git -C "$DIR" merge-base --is-ancestor "$(sed -n 's/^SOURCE_COMMIT=//p' "$DIR/$SOURCE_RELEASE")" FETCH_HEAD >> "$LOG_FILE" 2>&1 || \
      die "The downloaded version is older than the release installed from a bundle; use a newer bundle or branch."
    # Only the verified bundle files are BawtHub's now; the clone's index still
    # lists the release before the bundle. The reset must not overwrite or
    # delete anything else, so refuse new paths that already exist and paths
    # only that stale index lists that are present again.
    release_collisions "$owned" "$incoming"
    git -C "$DIR" -c core.quotePath=false ls-files | sort -u | comm -23 - "$owned" | while IFS= read -r path; do
      [[ ! -e "$DIR/$path" && ! -L "$DIR/$path" ]] || echo "$path"
    done > "$stale"
    if [[ -s "$stale" ]]; then
      head -n 5 "$stale" | sed 's/^/  /' >&2
      die "Files in $DIR (listed above) were not installed by the current release and the update would replace or delete them. Move them elsewhere, then retry."
    fi
    begin_swap "$owned" "$incoming"
    git -C "$DIR" reset -q --hard FETCH_HEAD >> "$LOG_FILE" 2>&1 || die "Could not move $DIR to the downloaded release."
    # Bundle files the downloaded release no longer ships (the reset only
    # reconciles files the clone tracked).
    comm -23 "$owned" "$incoming" > "$TEMP_DIR/dropped-files"
    drop_files "$TEMP_DIR/dropped-files"
    rm -f -- "$DIR/$SOURCE_MARK" "$DIR/$SOURCE_RELEASE"
    return 0
  fi
  # Already there, or ahead with commits of its own.
  ! git -C "$DIR" merge-base --is-ancestor FETCH_HEAD HEAD >> "$LOG_FILE" 2>&1 || return 0
  # Ask git first whether it can move without losing anything here.
  git -C "$DIR" update-index -q --refresh >> "$LOG_FILE" 2>&1 || true
  { git -C "$DIR" merge-base --is-ancestor HEAD FETCH_HEAD && git -C "$DIR" read-tree -n -m -u HEAD FETCH_HEAD; } >> "$LOG_FILE" 2>&1 \
    || die "$DIR has local changes or commits; preserve them before retrying."
  begin_swap "$owned" "$incoming"
  git -C "$DIR" merge -q --ff-only FETCH_HEAD >> "$LOG_FILE" 2>&1 || die "Could not move $DIR to the downloaded release."
elif [[ -e "$DIR" ]]; then
  die "$DIR exists but is not a BawtHub clone; set BAWTHUB_DIR to another path"
else
  log "cloning $REPO ($REF) into $DIR"
  "${git[@]}" clone -q --branch "$REF" "$REPO" "$DIR" >> "$LOG_FILE" 2>&1 || die "Could not download BawtHub. Check your internet connection and repository address."
fi
}
prepare_source() {
  fetch_source
  # With no settings yet there is no running release to go back to.
  [[ -f "$env_file" ]] || keep_source
}

# ── 2b. Release bundle (no GitHub or registry login) ──────────────────────
# Layout: install.sh, release.txt (SOURCE_COMMIT=<40 hex>), source.tar (git
# archive of that commit), published-pins (every pin the release history
# published, for update planning), SHA256SUMS over those four, and registry/
# (registry storage with the release's images; content is checked by digest
# when Docker pulls it). Built by deploy/make-release-bundle.sh. A signed
# public release has no registry/ (--no-images): its images are pulled from
# the registry by the digests the signed source pins (bundle_pins_check).
SOURCE_MARK=.bawthub-source       # sha256 and path of every file the snapshot wrote
SOURCE_RELEASE=.bawthub-release   # SOURCE_COMMIT and SOURCE_DATE (commit time) of the applied snapshot

sha256_check() { # $1 = "hash  path" list, relative to the current directory
  # No --status: BusyBox sha256sum (Alpine) lacks it. The exit code alone decides.
  # Mismatched or missing files are printed (one "path: FAILED" line each) so
  # the caller's log, and source_unchanged's refusal, can name them.
  local out rc=0
  if command -v sha256sum >/dev/null 2>&1; then out="$(sha256sum -c "$1" 2>&1)" || rc=$?
  else out="$(shasum -a 256 -c "$1" 2>&1)" || rc=$?; fi
  printf '%s\n' "$out" | grep -v ': OK$' | grep -v '^$' || true
  return "$rc"
}
source_unchanged() { # $1 = refusal wording; dies naming the changed files
  local out shown
  out="$(cd "$DIR" && sha256_check "$SOURCE_MARK")" && return 0
  printf '%s\n' "$out" >> "$LOG_FILE"
  shown="$(printf '%s\n' "$out" | awk '/: FAILED/ && n++ < 20 { sub(/: FAILED.*$/, ""); print "  " $0 }')"
  [[ -n "$shown" ]] || shown="$(printf '%s\n' "$out" | awk 'NR<=20' | sed 's/^/  /')"
  die "$1; preserve them before retrying. Changed or missing:
$shown"
}
sha256_list() { # paths on stdin (one per line) → "hash  path" lines
  local path
  while IFS= read -r path; do
    if command -v sha256sum >/dev/null 2>&1; then sha256sum -- "$path"; else shasum -a 256 -- "$path"; fi
  done
}

# Refuse, before anything changes, a release that would write over a file the
# installed release does not own: a path it ships for the first time already
# exists in $DIR, or one of its parent directories is a file or symlink there.
# $1 = files the installed release owns, $2 = files the incoming release ships
# (both sorted, relative to $DIR).
release_collisions() {
  local path parent found="$TEMP_DIR/collisions"
  : > "$found"
  comm -13 "$1" "$2" | while IFS= read -r path; do
    if [[ -e "$DIR/$path" || -L "$DIR/$path" ]]; then echo "$path" >> "$found"; continue; fi
    parent="$path"
    while [[ "$parent" == */* ]]; do
      parent="${parent%/*}"
      [[ -L "$DIR/$parent" || ( -e "$DIR/$parent" && ! -d "$DIR/$parent" ) ]] || continue
      # A release file this release drops is removed before unpacking.
      grep -qxF "$parent" "$1" && ! grep -qxF "$parent" "$2" && continue
      echo "$parent" >> "$found"; break
    done
  done
  [[ -s "$found" ]] || return 0
  sort -u "$found" | head -n 5 | sed 's/^/  /' >&2
  die "This release adds files that already exist in $DIR (listed above) and were not installed by BawtHub. Move them elsewhere, then retry."
}

# A signed folder without images (bundle_verify) pulls each image online, so
# every image pin its signed source sets must be a digest the signed
# published-pins lists; Docker then checks each pulled image against that
# digest. A blank or tag-only pin stops the install before anything changes.
bundle_pins_check() {
  local line bad=()
  tar -xOf "$BUNDLE/source.tar" deploy/tenant.env.example > "$TEMP_DIR/release-example" 2>> "$LOG_FILE" \
    || tar -xOf "$BUNDLE/source.tar" ./deploy/tenant.env.example > "$TEMP_DIR/release-example" 2>> "$LOG_FILE" \
    || die "The release's source snapshot has no deploy/tenant.env.example."
  while IFS= read -r line; do
    line="${line%%[[:space:]]*}"
    [[ "$line" =~ ^${PIN_KEY_RE}=[^[:space:]]+@sha256:[0-9a-f]{64}$ ]] && grep -qxF "$line" "$BUNDLE/published-pins" \
      || bad+=("${line%%=*}")
  done < <(grep -E "^${PIN_KEY_RE}=" "$TEMP_DIR/release-example")
  (( ${#bad[@]} == 0 )) || die "This release could not be verified: it does not pin ${bad[*]} to a published digest. Nothing was installed."
}

bundle_verify() {
  local f
  [[ "$BUNDLE" == /* ]] || BUNDLE="$PWD/$BUNDLE"
  for f in install.sh release.txt source.tar published-pins SHA256SUMS; do
    [[ -f "$BUNDLE/$f" ]] || die "The release bundle at $BUNDLE is incomplete ($f is missing). Copy the whole folder again."
    [[ "$f" == SHA256SUMS ]] || grep -qE "^[0-9a-f]{64}  \\*?$f\$" "$BUNDLE/SHA256SUMS" || die "The release bundle's checksum list does not cover $f."
  done
  BUNDLE_ONLINE=""
  if [[ ! -e "$BUNDLE/registry" ]]; then
    # A published (public) release folder carries no images: only a signed
    # one may, and its images are then pulled by the digests it signs.
    [[ -n "$RELEASE_SIGNER" ]] || die "The release bundle has no images. Copy the whole folder again."
    BUNDLE_ONLINE=1
  fi
  [[ -n "$BUNDLE_ONLINE" || -d "$BUNDLE/registry/docker/registry/v2" ]] || die "The release bundle has no images. Copy the whole folder again."
  (cd "$BUNDLE" && sha256_check SHA256SUMS) >> "$LOG_FILE" 2>&1 || die "The release bundle is damaged (checksums do not match). Copy it again."
  if [[ -n "$RELEASE_SIGNER" ]]; then
    local reason
    log "Checking the release signature from $RELEASE_SIGNER..."
    (umask 077; mkdir "$TEMP_DIR/verify")
    reason="$(release_verify "$BUNDLE" "$RELEASE_SIGNER" "$TEMP_DIR/verify")" || {
      cat "$TEMP_DIR/verify/cosign.log" >> "$LOG_FILE" 2>/dev/null || true
      die "This release could not be verified: $reason. Nothing was installed. Get the whole release folder again from its publisher, github.com/$RELEASE_SIGNER."
    }
    log "The release is signed by $RELEASE_SIGNER"
  fi
  [[ -z "$BUNDLE_ONLINE" ]] || bundle_pins_check
  BUNDLE_COMMIT="$(sed -n 's/^SOURCE_COMMIT=//p' "$BUNDLE/release.txt" | tail -n 1)"
  [[ "$BUNDLE_COMMIT" =~ ^[0-9a-f]{40}$ ]] || die "The release bundle does not name its release."
  log "Using release bundle ${BUNDLE_COMMIT:0:12} from $BUNDLE"
}

# When the bundle's release was committed: git archive stamps it on every file.
bundle_date() {
  mkdir -p "$TEMP_DIR/dated" && tar -xf "$BUNDLE/source.tar" -C "$TEMP_DIR/dated" deploy/tenant.env.example 2>> "$LOG_FILE" || return 0
  stat -c %Y "$TEMP_DIR/dated/deploy/tenant.env.example" 2>/dev/null || stat -f %m "$TEMP_DIR/dated/deploy/tenant.env.example" 2>/dev/null || true
}
# An old install line would put old files under newer images and data.
refuse_older() { # $1 = commit time of the incoming release
  local have=""
  (( ! ALLOW_OLDER )) || return 0
  if [[ -f "$DIR/$SOURCE_RELEASE" ]]; then have="$(sed -n 's/^SOURCE_DATE=//p' "$DIR/$SOURCE_RELEASE" | head -n 1)"
  elif [[ -d "$DIR/.git" ]]; then have="$(git -C "$DIR" log -1 --format=%ct 2>> "$LOG_FILE")" || have=""
  fi
  [[ "$have" =~ ^[0-9]+$ && "$1" =~ ^[0-9]+$ ]] || return 0
  (( $1 >= have )) || die "This installer is for an older BawtHub release than the one in $DIR. Nothing was changed. Use the newest release's installer, or add --allow-older to go back on purpose."
}
bundle_source() {
  local entry date old_list="$TEMP_DIR/old-files" new_list="$TEMP_DIR/new-files"
  tar -tf "$BUNDLE/source.tar" > "$TEMP_DIR/tar-list" 2>> "$LOG_FILE" || die "The release bundle's source snapshot cannot be read."
  while IFS= read -r entry; do
    case "/$entry/" in //*|*/../*) die "The release bundle's source snapshot has an unsafe path: $entry" ;; esac
  done < "$TEMP_DIR/tar-list"
  grep -v '/$' "$TEMP_DIR/tar-list" | sed 's#^\./##' | grep -vx 'pax_global_header' | sort > "$new_list" || true
  for entry in deploy/install.sh deploy/bootstrap.sh deploy/tenant.env.example; do
    grep -qxF "$entry" "$new_list" || die "The release bundle's source snapshot is not a BawtHub release ($entry is missing)."
  done
  if [[ -f "$DIR/$SOURCE_MARK" ]]; then
    source_unchanged "Files in $DIR changed since the last release was applied"
  elif [[ -d "$DIR/.git" ]]; then
    git -C "$DIR" diff --quiet HEAD -- >> "$LOG_FILE" 2>&1 || die "$DIR has local changes; preserve them before retrying."
  elif [[ -e "$DIR" ]]; then
    die "$DIR exists but is not a BawtHub installation; set BAWTHUB_DIR to another path"
  fi
  date="$(bundle_date)"
  refuse_older "$date"
  release_files > "$old_list"
  release_collisions "$old_list" "$new_list"
  log "installing release ${BUNDLE_COMMIT:0:12} into $DIR from the bundle"
  begin_swap "$old_list" "$new_list"
  # Files the previous release had and this one dropped. Only release files
  # are listed, so settings, data and other untracked files are never touched.
  comm -23 "$old_list" "$new_list" > "$TEMP_DIR/dropped-files"
  drop_files "$TEMP_DIR/dropped-files"
  tar -xf "$BUNDLE/source.tar" -C "$DIR" >> "$LOG_FILE" 2>&1 || die "Could not unpack the release into $DIR."
  (cd "$DIR" && sha256_list < "$new_list" > "$SOURCE_MARK.tmp" && mv -f "$SOURCE_MARK.tmp" "$SOURCE_MARK") || die "Could not record the installed release files."
  # The signer lets `bh update` fetch the next signed release (TASK-3538).
  printf 'SOURCE_COMMIT=%s\n%s%s' "$BUNDLE_COMMIT" "${date:+SOURCE_DATE=$date
}" "${RELEASE_SIGNER:+RELEASE_SIGNER=$RELEASE_SIGNER
}" > "$DIR/$SOURCE_RELEASE"
}

start_bundle_registry() {
  local port ready logs tried=" "
  log "starting the bundle's local image source"
  docker image inspect "$BUNDLE_REGISTRY_IMAGE" >/dev/null 2>&1 || docker pull -q "$BUNDLE_REGISTRY_IMAGE" >> "$LOG_FILE" 2>&1 || \
    die "Could not download the small image server the bundle uses (Docker Hub). Check your internet connection."
  REGISTRY_CONTAINER="bawthub-bundle-registry-$$"
  # Read-only, removed when the installer exits, and listening only on the
  # loopback of the machine that runs the Docker daemon: the host network plus
  # a 127.0.0.1 listen address. The daemon pulls from that loopback. A port
  # published to the host (-p 127.0.0.1:...) is not enough: Docker Desktop's
  # daemon runs in its own VM and cannot reach the Mac's loopback. A taken
  # port makes the registry exit, so another (never a repeated) port is tried.
  # Its own log driver keeps the bind message readable when the daemon's
  # default (e.g. "none") would hide it; the daemon and other containers keep theirs.
  for _ in 1 2 3 4 5; do
    port=$(( 49152 + RANDOM % 16000 ))
    while [[ "$tried" == *" $port "* ]]; do port=$(( 49152 + RANDOM % 16000 )); done
    tried+="$port "
    docker rm -f "$REGISTRY_CONTAINER" >/dev/null 2>&1 || true
    docker run -d --name "$REGISTRY_CONTAINER" --network host --log-driver local \
      -e REGISTRY_HTTP_ADDR="127.0.0.1:$port" \
      -v "$BUNDLE/registry:/var/lib/registry:ro" \
      -e REGISTRY_STORAGE_MAINTENANCE_READONLY='{"enabled":true}' \
      -e REGISTRY_STORAGE_MAINTENANCE_UPLOADPURGING='{"enabled":false}' \
      "$BUNDLE_REGISTRY_IMAGE" >> "$LOG_FILE" 2>&1 || die "Could not start the bundle's local image source."
    ready=0
    for _ in $(seq 1 30); do
      [[ "$(docker inspect -f '{{.State.Running}}' "$REGISTRY_CONTAINER" 2>/dev/null)" == true ]] || break
      # On the host network another service may already answer on this port,
      # so only this registry's own bind message proves the port is ours; it
      # is logged after a successful listen (a taken port logs "address
      # already in use" and exits). The HTTP check is then made from inside,
      # since Docker Desktop's listener is not reachable from this shell:
      # bounded, and never through a proxy Docker may have injected.
      logs="$(docker logs "$REGISTRY_CONTAINER" 2>&1)" || logs=""
      if [[ "$logs" == *"msg=\"listening on 127.0.0.1:$port\""* ]] &&
        docker exec "$REGISTRY_CONTAINER" wget -q -T 2 -Y off -O /dev/null "http://127.0.0.1:$port/v2/" >> "$LOG_FILE" 2>&1; then
        ready=1; break
      fi
      sleep 1
    done
    (( ready )) && break
  done
  (( ready )) || die "The bundle's local image source did not start."
  BAWTHUB_IMAGE_MIRROR="127.0.0.1:$port"; export BAWTHUB_IMAGE_MIRROR
}

# Docker's published ports and the host's listening TCP ports, read once into
# PUBLISHED_PORTS and LOCAL_PORTS for port_taken.
read_listeners() {
  # Tests point this at fixture tables; installs always read the host's own.
  local proc_net="${BAWTHUB_PROC_NET:-/proc/net}"
  PUBLISHED_PORTS="$(docker ps --format '{{.Ports}}')" || die "Could not check Docker's published ports."
  if [[ "$(uname -s)" == Darwin ]]; then
    LOCAL_PORTS="$(netstat -an -p tcp | awk '$1 ~ /^tcp/ && $6 == "LISTEN" {sub(/^.*[.]/, "", $4); print $4}')" || \
      die "Could not check listening ports on this Mac."
  else
    LOCAL_PORTS="$(awk '$4 == "0A" {sub(/^.*:/, "", $2); print $2}' "$proc_net/tcp")" || \
      die "Could not check listening ports on this host."
    if [[ -r "$proc_net/tcp6" ]]; then
      LOCAL_PORTS+=$'\n'"$(awk '$4 == "0A" {sub(/^.*:/, "", $2); print $2}' "$proc_net/tcp6")" || \
        die "Could not check IPv6 listening ports on this host."
    fi
  fi
}

# Whether a container or a host program already listens on TCP port $1.
port_taken() {
  local port="$1"
  [[ "$PUBLISHED_PORTS" =~ :$port-\>[^,[:space:]]+/tcp([,[:space:]]|$) ]] && return 0
  if [[ "$(uname -s)" == Darwin ]]; then grep -qxF "$port" <<< "$LOCAL_PORTS"
  else grep -qixF "$(printf '%04x' "$port")" <<< "$LOCAL_PORTS"; fi
}

# Check a fresh manifest before publishing it or invoking bootstrap. Existing
# installs already own their port bindings, so repairs do not run these checks.
check_fresh_ports() {
  local key port flag houses base i seen=" "
  local candidates=()
  read_listeners
  # Coding previews (houses) publish HOUSES ports from HOUSE_PREVIEW_PORT_BASE.
  houses="$(manifest_value HOUSES)"; houses="${houses:-2}"
  [[ "$houses" =~ ^[0-9]{1,2}$ ]] && (( 10#$houses <= 16 )) || die "HOUSES must be 0-16."
  houses=$((10#$houses))
  base="$(manifest_value HOUSE_PREVIEW_PORT_BASE)"; base="${base:-3101}"
  if (( houses )); then
    validate_setting HOUSE_PREVIEW_PORT_BASE "$base" && (( 10#$base >= 1024 && 10#$base + houses - 1 <= 65535 )) || \
      die "Choose a preview port from 1024 to $((65536 - houses)) with --preview-port."
    base=$((10#$base))
  fi
  candidates=(FRONTEND_PORT SERVICE_PORT MCP_PORT)
  for ((i = 0; i < houses; i++)); do candidates+=("HOUSE:$((base + i))"); done
  for key in "${candidates[@]}"; do
    case "$key" in
      FRONTEND_PORT) flag=--port ;;
      SERVICE_PORT) flag=--service-port ;;
      MCP_PORT) flag=--mcp-port ;;
      HOUSE:*) flag=--preview-port ;;
    esac
    if [[ "$key" == HOUSE:* ]]; then
      port="${key#HOUSE:}"
    else
      port="$(manifest_value "$key")"
      validate_setting "$key" "$port" || die "Choose a port from 1 to 65535 with $flag."
      port=$((10#$port))
    fi
    [[ "$seen" != *" $port "* ]] || die "Port $port is selected twice. Choose a different port with $flag."
    seen+="$port "
    ! port_taken "$port" || die "Port $port is already in use. Choose a free port with $flag."
  done
}

check_fresh_project() {
  local tenant label used name project configs workdir target secrets path
  tenant="$(manifest_value TENANT_NAME)"
  validate_setting TENANT_NAME "$tenant" || die "Choose a valid project name with --tenant-name (see --help)."
  # Resuming a failed first install: containers, volumes and secrets of the
  # same project in this directory are its own leftovers, not another install.
  # Each leftover container must still be this directory's Compose project.
  if (( RESUME_FIRST )) && [[ "$(cat "$DIR/deploy/.first-install-pending" 2>/dev/null)" == "$tenant" ]]; then
    target="$(cd "$DIR" && pwd -P)"
    used="$(docker ps -a --filter "label=com.docker.compose.project=$tenant" --format '{{.Names}}|{{.Label "com.docker.compose.project.config_files"}}|{{.Label "com.docker.compose.project.working_dir"}}')" || \
      die "Could not check whether Docker project $tenant belongs to this installation."
    while IFS='|' read -r name configs workdir; do
      [[ -n "$name" ]] || continue
      [[ "$configs" == *"$target/"* || "$workdir" == "$target" || "$workdir" == "$target/"* ]] || \
        die "Container $name of project $tenant belongs to another installation. Choose a different --tenant-name."
    done <<< "$used"
    return 0
  fi
  label="com.docker.compose.project=$tenant"
  used="$(docker ps --all --quiet --filter "label=$label")" &&
    used+="$(docker volume ls --quiet --filter "label=$label")" &&
    used+="$(docker network ls --quiet --filter "label=$label")" || \
    die "Could not check whether Docker project $tenant already exists."
  [[ -z "$used" ]] || die "Docker project $tenant already exists. Choose a different --tenant-name."
  target="$(cd "$DIR" && pwd -P)"
  used="$(docker ps -a --format '{{.Names}}|{{.Label "com.docker.compose.project"}}|{{.Label "com.docker.compose.project.config_files"}}|{{.Label "com.docker.compose.project.working_dir"}}')" || \
    die "Could not check whether another installation is using $DIR."
  while IFS='|' read -r name project configs workdir; do
    case "$name" in
      "$tenant"-app|"$tenant"-frontend|"$tenant"-redis|"$tenant"-postgres|"$tenant"-agent-bridge|"$tenant"-workspace|"$tenant"-embed|"$tenant"-docconv|"$tenant"-ops-reconciler|"$tenant"-playwright-mcp|"$tenant"-crawl4ai)
        die "Container $name already exists. Choose a different --tenant-name." ;;
    esac
    [[ -n "$project" ]] || continue
    if [[ "$configs" == *"$target/"* || "$workdir" == "$target" || "$workdir" == "$target/"* ]]; then
      die "Docker project $project already uses this installation. Choose a separate BAWTHUB_DIR."
    fi
  done <<< "$used"
  # Compose may reuse an unlabeled volume with the expected name. Refuse
  # the project namespace as well as the explicitly named ops volume.
  used="$(docker volume ls -q --filter "name=$tenant")" || die "Could not check Docker's named volumes."
  while IFS= read -r name; do
    case "$name" in
      "${tenant}_"*|"$tenant-ops-receipts")
        die "Volume $name already exists. Choose a different --tenant-name." ;;
    esac
  done <<< "$used"
  secrets="$target/deploy"
  if [[ "$tenant" != bawthub ]]; then
    secrets="$HOME/.config/bawthub/$tenant"
    [[ ! -e "$secrets" && ! -L "$secrets" ]] || die "Project $tenant already has a secrets directory. Choose a different --tenant-name."
  fi
  for path in "$target/deploy" "$secrets"; do
    for name in .access .master-key .postgres-password .llm-bawt-secret-key .bridge-token-secret .owner-setup-code; do
      [[ ! -e "$path/$name" && ! -L "$path/$name" ]] || \
        die "This installation already has tenant secrets. Choose a separate BAWTHUB_DIR and --tenant-name."
    done
  done
}

# ── 3. Manifest (created once, never overwritten) ─────────────────────────
prepare_manifest() {
  local target="$env_file" item
  if (( FIRST_INSTALL )); then
    env_file="$TEMP_DIR/tenant.env"
    (umask 077; cp "$DIR/deploy/tenant.env.example" "$env_file") || die "Could not stage the first install settings."
    first_install_parts
    for item in ${SETTINGS[@]+"${SETTINGS[@]}"}; do apply_setting "$item"; done
    # A resumed install's own leftover containers may hold its ports.
    (( RESUME_FIRST )) || check_fresh_ports
    check_fresh_project
    if (( ! MANAGED_HTTPS )) && managed_https_offered; then
      # Only a person's yes takes a name: here, or already given with --name.
      REPLY=n
      if [[ -n "$LAN_LABEL" ]]; then
        REPLY=y
      elif (( INTERACTIVE )); then
        name_service_notice
        ask 'Set up a free BawtHub HTTPS name so phones and computers on your Wi-Fi get the microphone and passkeys? [Y/n]: '
      else
        MANAGED_NOTE="No free HTTPS address was set up, because it uses a BawtHub service on Cloudflare and nobody was here to agree to that. To add one, run: $(configure_command --managed-https)"
      fi
      case "$REPLY" in ''|y|Y|yes) try_managed_https ;; esac
    elif (( MANAGED_HTTPS )); then
      resolve_managed_https
      put_setting HTTPS_DOMAIN "$managed_domain"
      put_setting HTTPS_DNS_PROVIDER dns_bawthub
      put_setting HTTPS_PORT "$managed_port"
    fi
    # A failed preflight leaves no manifest to mistake for a repair. Never
    # overwrite a manifest that appeared while the first install was preparing.
    # Mark the first install unfinished until it comes up, so a failure can
    # be rerun with the same command (see RESUME_FIRST).
    (umask 077; manifest_value TENANT_NAME > "$DIR/deploy/.first-install-pending") || \
      die "Could not record the first install in $DIR/deploy."
    (umask 077; printf '{"install_facts": {%s}}\n' "$INSTALL_FACTS" > "$DIR/deploy/.install-facts.json") || \
      die "Could not record this computer's details in $DIR/deploy."
    if (( RESUME_FIRST )); then
      cp -p "$target" "$target.before-settings" && chmod 600 "$target.before-settings" || die "Could not keep a copy of $target; it was not changed."
      log "the settings from the earlier try are kept in $target.before-settings"
      (umask 077; cat "$env_file" > "$target") || die "Could not update $target."
    else
      (umask 077; set -o noclobber; cat "$env_file" > "$target") || die "Could not create $target without replacing an existing manifest."
    fi
    env_file="$target"
    log "created $env_file from tenant.env.example"
  else
    (( ! MANAGED_HTTPS )) || die "For an existing installation, use configure --managed-https."
    log "keeping existing $env_file"
    plan_update
  fi
}

# ── 3b. Release update ────────────────────────────────────────────────────
# A pin is release-managed when it equals a value this repository has ever
# published for that key in tenant.env.example. Only those move to the new
# release; any other value is a custom pin and is kept. A commented-out or
# empty pin is a turned-off component and stays off (an absent microphone pin
# also means off); other absent pins are required and get added. The
# manifest is never evaluated: no update is offered while a pin is written any
# other way than a plain KEY=value line (unusual_pin).
pin_name() { local n="${1%_IMAGE_REF}"; n="${n%_IMAGE}"; n="${n//_/ }"; printf '%s' "$n" | tr '[:upper:]' '[:lower:]'; }
published_pin() { grep -qxF "$1=$2" "$TEMP_DIR/published-pins"; }
plan_update() {
  local key want cur
  local unusual=()
  UPDATE_PLAN="$TEMP_DIR/update-pins"; : > "$UPDATE_PLAN"
  UPDATE_NAMES=(); CUSTOM_PINS=(); OFF_PINS=(); REFRESH_OFF=(); UPDATE_BLOCKED=0
  if [[ "$(manifest_value IMAGE_SOURCE)" == local ]]; then
    log "this installation uses locally built images; image pins are left as they are"
    return 0
  fi
  { git -C "$DIR" log --format= -p -- deploy/tenant.env.example 2>> "$LOG_FILE" || true; cat "$DIR/deploy/tenant.env.example"; } \
    | sed -n -E "s/^[-+ ]?#?(${PIN_KEY_RE}=[^[:space:]]+).*\$/\\1/p" > "$TEMP_DIR/published-pins"
  # A bundle install has no (or older) git history; the bundle lists them all.
  [[ -z "$BUNDLE" ]] || cat "$BUNDLE/published-pins" >> "$TEMP_DIR/published-pins"
  # The installed release's own pins, which an older bundle (--allow-older)
  # does not list.
  if [[ -f "$DIR/$SWAP/previous.tar" ]]; then
    tar -xOf "$DIR/$SWAP/previous.tar" deploy/tenant.env.example 2>> "$LOG_FILE" \
      | grep -E "^${PIN_KEY_RE}=" >> "$TEMP_DIR/published-pins" || true
  fi
  while IFS='=' read -r key want; do
    if unusual_pin "$key"; then unusual+=("$key"); continue; fi
    # A release whose pins are not published yet is not installable.
    [[ -n "$want" ]] || die "This release does not pin the $(pin_name "$key") image yet, so it cannot be installed. $env_file was not changed."
    cur="$(manifest_value "$key")"
    if [[ -z "$cur" ]]; then
      if pin_turned_off "$key"; then
        OFF_PINS+=("$(pin_name "$key")")
        cur="$(sed -n -E "s/^#[[:space:]]*$key=([^[:space:]]+).*/\1/p" "$env_file" | tail -n 1)"
        if [[ -n "$cur" && "$cur" != "$want" ]] && published_pin "$key" "$cur"; then REFRESH_OFF+=("$key"); fi
        continue
      fi
      printf '%s - %s\n' "$key" "$want" >> "$UPDATE_PLAN"
    elif [[ "$cur" == "$want" ]]; then
      continue
    elif published_pin "$key" "$cur"; then
      printf '%s %s %s\n' "$key" "$cur" "$want" >> "$UPDATE_PLAN"
    else
      CUSTOM_PINS+=("$(pin_name "$key")")
      continue
    fi
    UPDATE_NAMES+=("$(pin_name "$key")")
  done < <(grep -E "^${PIN_KEY_RE}=" "$DIR/deploy/tenant.env.example")
  if (( ${#unusual[@]} )); then
    : > "$UPDATE_PLAN"; UPDATE_NAMES=(); REFRESH_OFF=(); UPDATE_BLOCKED=1
    log "cannot update automatically: $env_file sets ${unusual[*]} other than as a plain KEY=value line"
    log "rewrite each as KEY=value (no export), then run the installer again; your current images are kept"
    [[ "$ACTION" != update ]] || die "No update was applied. Rewrite ${unusual[*]} in $env_file as plain KEY=value lines, then run the update again."
    return 0
  fi
  (( ${#CUSTOM_PINS[@]} == 0 )) || log "keeping your custom images: ${CUSTOM_PINS[*]}"
  (( ${#OFF_PINS[@]} == 0 )) || log "keeping turned-off parts off: ${OFF_PINS[*]}"
  if [[ ! -s "$UPDATE_PLAN" ]]; then log "BawtHub is up to date"; fi
}

choose_update() {
  [[ -s "$UPDATE_PLAN" ]] || return 1
  [[ "$ACTION" != update ]] || return 0
  if (( INTERACTIVE )); then
    printf '\nA newer BawtHub release is available.\n  Updates: %s\n  Your data, settings and custom images are kept.\n' "${UPDATE_NAMES[*]}" >&3
    (( ${#OFF_PINS[@]} == 0 )) || printf '  Stays off: %s\n' "${OFF_PINS[*]}" >&3
    ask 'Update now? [Y/n]: '
    case "${REPLY:-y}" in y|Y|yes|Yes) return 0 ;; n|N|no|No) log "keeping the current version"; return 1 ;; *) die "Answer y or n." ;; esac
  fi
  log "a newer release is available (${UPDATE_NAMES[*]}); keeping the current version"
  log "to update, run this installer with: update"
  return 1
}

apply_update() {
  local rc=0 recovery="" reason
  log "Updating BawtHub: ${UPDATE_NAMES[*]}"
  # bootstrap checks for room first and removes older releases' images.
  # With the previous release's files at hand, going back is this script's job.
  if [[ -d "$DIR/$SWAP" ]]; then
    recovery=caller
    : > "$DIR/$SWAP/applying"
    sync 2>/dev/null || true
  fi
  BAWTHUB_UPDATE_PRUNE=1 BAWTHUB_UPDATE_RECOVERY="$recovery" bootstrap_call update --pins "$UPDATE_PLAN" || rc=$?
  if (( rc == 5 )); then
    # bootstrap restored the previous pins; start them with their own release.
    log "The update did not start; going back to the version you had."
    keep_failure
    if restore_files; then
      if start_previous; then rc=3; kept_failure; else rc=4; fi
    else
      log "Could not put the previous release's files back in $DIR."
      rc=4
    fi
  fi
  case "$rc" in
    0) ;;
    3)
      log "The update did not start, so BawtHub went back to the version you had. Your data is kept."
      log "Database changes the new version made stay in place. Pin backup: $(dirname "$env_file")/.update/"
      reason="$(failure_reason)" || reason=""
      finish
      detail "Update failed; the previous version is running.${reason:+$'\n'$reason}"
      stop_reason "The update failed; your previous version is running." ${reason:+"$reason"}
      printf '\nUpdate failed; your previous version is running.%s\nDetails: %s\n' "${reason:+$'\n'$reason}" "$LOG_FILE" >&2
      exit 3 ;;
    4)
      reason="$(put_back_hint)"
      die_start "The update failed and the previous version did not come back healthy." "${reason:+${reason# } }Your previous settings are saved in $(dirname "$env_file")/.update/." ;;
    1)
      rm -f -- "$DIR/$SWAP/applying"
      reason="$(sed -n 's/^bootstrap: //p' "$LOG_FILE" | tail -n 1)"
      die "The update was refused before anything changed. ${reason:-The reason is in the details below.}" ;;
    *) die "The update stopped unexpectedly. Check the details below before running it again." ;;
  esac
  warn_unknown_names
  keep_source
  refresh_off_pins
  log "BawtHub updated: ${UPDATE_NAMES[*]}"
}

# From v0.1.223 an install without sign-in answers only at names it knows
# (originGuard.ts). Say so once, on the update that brings that.
warn_unknown_names() {
  [[ "$(manifest_value ACCESS)" == trusted-lan && -z "$(manifest_value BAWTHUB_ALLOWED_ORIGINS)" && -f "$DIR/$SWAP/previous.tar" ]] || return 0
  ! tar -xOf "$DIR/$SWAP/previous.tar" deploy/tenant.env.example 2>/dev/null | grep BAWTHUB_ALLOWED_ORIGINS >/dev/null || return 0
  log "Without sign-in, BawtHub now answers only at the address in its settings, at IP addresses and at local names such as hub.local. If you open it at another name (such as bawthub.fritz.box), add that to $env_file, then run the installer again: BAWTHUB_ALLOWED_ORIGINS=http://NAME:PORT"
}

# Keep a turned-off part's saved pin current, so turning it on uses this release.
refresh_off_pins() {
  local key want tmp="$env_file.install-$$"
  for key in ${REFRESH_OFF[@]+"${REFRESH_OFF[@]}"}; do
    want="$(sed -n "s/^$key=//p" "$DIR/deploy/tenant.env.example" | tail -n 1)"
    (umask 077; awk -v key="$key" -v want="$want" '
      $0 ~ "^#[[:space:]]*" key "=" {print "#" key "=" want; next}
      {print}
    ' "$env_file" > "$tmp")
    mv -f "$tmp" "$env_file"
  done
}

# ── 4. Install / upgrade ──────────────────────────────────────────────────
run_bootstrap() {
  bootstrap_call "$@" || die_start "BawtHub could not complete '$*'."
}

# One start for first_up. When bootstrap says BawtHub's own core failed, no
# choice of the user's is to blame, so start once more with the same settings
# (once per install: a core that keeps failing goes on to the fallbacks).
# A main part that will not download is the same, but stops there: every
# fallback needs that download too, so switching parts off cannot help.
try_up() {
  bootstrap_call up && return 0
  if [[ -f "$TEMP_DIR/core-download" ]]; then
    if (( core_retry )); then
      core_retry=0
      detail "Could not download $(< "$TEMP_DIR/core-download"); retrying with the same settings."
      step_note "A main part of BawtHub did not download; trying again with the same settings"
      bootstrap_call up && return 0
    fi
    [[ -f "$TEMP_DIR/core-download" ]] || return 1
    # Keep the chosen parts for the rerun.
    [[ ! -f "$TEMP_DIR/settings-before" ]] || cp -p "$TEMP_DIR/settings-before" "$env_file"
    OPTIONAL_OFF=""
    die_start "BawtHub did not start."
  fi
  [[ -f "$TEMP_DIR/core-failed" ]] && (( core_retry )) || return 1
  core_retry=0
  detail "Core failed to start ($(< "$TEMP_DIR/core-failed")); retrying with the same settings."
  step_note "BawtHub did not start properly; trying again with the same settings"
  bootstrap_call up
}

# A first install whose optional parts fail (an image that will not download,
# voices that will not set up) still finishes with chat and bots, and says
# what is off. A free HTTPS name taken by default is optional the same way
# (its certificate or HTTPS images may not arrive). Each part is dropped only
# when starting without it is what works. Anything else stops as before.
first_up() {
  local off=() note core_retry=1
  try_up && return 0
  (( FIRST_INSTALL )) || die_start "BawtHub did not start."
  cp -p "$env_file" "$TEMP_DIR/settings-before"
  note="Its certificate or HTTPS images did not arrive."
  if (( MANAGED_DEFAULT )); then
    detail "First start failed with the free HTTPS name on; retrying without HTTPS."
    step_note "Something did not start; trying again without the free HTTPS name"
    put_setting HTTPS_DOMAIN ""
    try_up && { save_refused "${managed_domain%%.*}" "$note"; return 0; }
    cp -p "$TEMP_DIR/settings-before" "$env_file"
  fi
  if [[ "$(manifest_value GPU)" == 1 ]]; then
    # Moshi on the GPU is the likeliest optional part to fail first; keep
    # voice on the CPU (Pocket replies, CPU microphone) before giving up voice.
    detail "First start failed with Moshi on the GPU; retrying with voice on the CPU."
    step_note "Moshi on the GPU did not start; trying again with voice on the CPU"
    put_setting GPU 0
    # Moshi was the microphone; keep one on the CPU unless --microphone off.
    [[ " ${SETTINGS[*]-} " == *" MICROPHONE=off "* ]] || set_microphone on
    try_up && { GPU_FALLBACK=1; return 0; }
  fi
  [[ "$(manifest_value VOICE)" == off ]] || off+=("voice replies")
  [[ "$(manifest_value AGENT_TOOLS)" == 0 ]] || off+=("agent tools")
  if (( ${#off[@]} )); then
    OPTIONAL_OFF="$(printf '%s and ' "${off[@]}")"; OPTIONAL_OFF="${OPTIONAL_OFF% and }"
    detail "First start failed with $OPTIONAL_OFF on; retrying with chat and bots only."
    step_note "Something optional did not start; trying again with chat and bots only"
    put_setting VOICE off
    put_setting AGENT_TOOLS 0
    try_up && return 0
    if (( MANAGED_DEFAULT )); then
      detail "Retrying with chat and bots only and without the free HTTPS name."
      put_setting HTTPS_DOMAIN ""
      try_up && { save_refused "${managed_domain%%.*}" "$note"; return 0; }
    fi
  fi
  # The core failed too: keep the chosen parts for the rerun.
  cp -p "$TEMP_DIR/settings-before" "$env_file"
  OPTIONAL_OFF=""
  die_start "BawtHub did not start."
}

step_note() { printf '  %s\n' "$*" >&2; }

# Seconds that only count up. Bash's SECONDS follows the computer's clock, so a
# jump (WSL correcting its time, a PC waking up) ended waits early (TASK-5036).
# macOS has no /proc/uptime and keeps SECONDS.
ticks() {
  local up=""
  { read -r up _ < /proc/uptime; } 2>/dev/null || true
  up="${up%%.*}"
  [[ "$up" =~ ^[0-9]+$ ]] || up=$SECONDS
  printf '%s' "$up"
}

# TASK-2893: bootstrap's @progress lines say a long step is still moving. On a
# terminal one line is redrawn in place; otherwise a line at most every 30 s.
# Docker's own output still goes only to the log.
PROGRESS_SHOWN=0 PROGRESS_LAST=-30
progress_clear() {
  (( PROGRESS_SHOWN )) || return 0
  printf '\r\033[K' >&2
  PROGRESS_SHOWN=0
}
progress_show() {
  local text="$1"
  if [[ -z "$text" ]]; then progress_clear; return 0; fi
  if [[ -t 2 ]]; then
    local width; width="$(tput cols 2>/dev/null || echo 80)"
    [[ "$width" =~ ^[0-9]+$ ]] && (( width > 10 )) || width=80
    text="  $text"; (( ${#text} < width )) || text="${text:0:$((width - 2))}…"
    printf '\r\033[K%s' "$text" >&2
    PROGRESS_SHOWN=1
  elif (( $(ticks) - PROGRESS_LAST >= 30 )); then
    printf '  %s\n' "$text" >&2
    PROGRESS_LAST="$(ticks)"
  fi
}

# Docker Desktop on macOS publishes port 443 to this Mac only: other computers
# get a reset. So on a Mac, HTTPS on 443 publishes the proxy on 8443 (bootstrap
# does that) and a pf rule forwards 443 to it, for the Wi-Fi/Ethernet addresses
# and for this Mac itself. A LaunchDaemon reloads the rule at boot. Installing
# or removing it asks for the Mac password once; nothing changes otherwise.
MAC_PF_ANCHOR_NAME=com.apple/bawthub-https
MAC_PF_ANCHOR_FILE=/etc/pf.anchors/com.bawthub.https
MAC_PF_DAEMON=/Library/LaunchDaemons/com.bawthub.https-forward.plist
mac_https_forward_rules() {
  local iface
  printf '%s\n' 'rdr pass on lo0 inet proto tcp from any to any port 443 -> 127.0.0.1 port 8443'
  for iface in $(ifconfig -l); do
    [[ "$iface" == en* ]] || continue
    printf 'rdr pass on %s inet proto tcp from any to (%s) port 443 -> (%s) port 8443\n' "$iface" "$iface" "$iface"
  done
}
remove_mac_https_forward() {
  local sudo_cmd=(sudo)
  [[ "$(uname -s)" == Darwin && ( -e "$MAC_PF_DAEMON" || -e "$MAC_PF_ANCHOR_FILE" ) ]] || return 0
  # The forward is host-wide; only the installation that added it removes it.
  [[ "$(head -n 1 "$MAC_PF_ANCHOR_FILE" 2>/dev/null)" == "# owner: $DIR" ]] || return 0
  (( INTERACTIVE )) || sudo_cmd=(sudo -n)
  printf '  Removing the port 443 forward (asks for your Mac password).\n' >&3
  "${sudo_cmd[@]}" sh -c "launchctl bootout system '$MAC_PF_DAEMON' 2>/dev/null; pfctl -a '$MAC_PF_ANCHOR_NAME' -F all 2>/dev/null; rm -f '$MAC_PF_DAEMON' '$MAC_PF_ANCHOR_FILE'" || \
    log "Could not remove the port 443 forward; remove $MAC_PF_DAEMON and $MAC_PF_ANCHOR_FILE yourself."
}
mac_https_forward() {
  [[ "$(uname -s)" == Darwin ]] || return 0
  local domain port rules plist sudo_cmd=(sudo)
  domain="$(manifest_value HTTPS_DOMAIN)"; port="$(manifest_value HTTPS_PORT)"
  (( INTERACTIVE )) || sudo_cmd=(sudo -n)
  if [[ -z "$domain" || "$domain" == off ]] || (( 10#${port:-443} != 443 )); then
    remove_mac_https_forward
    return 0
  fi
  rules="# owner: $DIR
$(mac_https_forward_rules)"
  # Files alone are not proof: the boot job must have loaded the rules.
  [[ -f "$MAC_PF_DAEMON" && "$(cat "$MAC_PF_ANCHOR_FILE" 2>/dev/null)" == "$rules" ]] && \
    launchctl print system/com.bawthub.https-forward 2>/dev/null | grep -Eq 'last exit code = (0|\(never exited\))' && return 0
  plist="<?xml version=\"1.0\" encoding=\"UTF-8\"?>
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">
<plist version=\"1.0\"><dict>
<key>Label</key><string>com.bawthub.https-forward</string>
<key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string>
<string>/sbin/pfctl -a $MAC_PF_ANCHOR_NAME -f $MAC_PF_ANCHOR_FILE &amp;&amp; /sbin/pfctl -E</string></array>
<key>RunAtLoad</key><true/>
</dict></plist>"
  printf '  HTTPS on port 443: Docker on a Mac shares port 443 with this Mac only, so\n  BawtHub adds a small system rule forwarding 443 to its port 8443. This asks\n  for your Mac password once.\n' >&3
  printf '%s\n' "$rules" > "$TEMP_DIR/pf-anchor"
  printf '%s\n' "$plist" > "$TEMP_DIR/pf-daemon"
  if ! "${sudo_cmd[@]}" sh -c "install -m 644 -o root -g wheel '$TEMP_DIR/pf-anchor' '$MAC_PF_ANCHOR_FILE' && install -m 644 -o root -g wheel '$TEMP_DIR/pf-daemon' '$MAC_PF_DAEMON' && { launchctl bootout system '$MAC_PF_DAEMON' 2>/dev/null; launchctl bootstrap system '$MAC_PF_DAEMON' && pfctl -a '$MAC_PF_ANCHOR_NAME' -f '$MAC_PF_ANCHOR_FILE' 2>/dev/null && pfctl -E >/dev/null 2>&1 && pfctl -a '$MAC_PF_ANCHOR_NAME' -s nat 2>/dev/null | grep -q 'port 8443'; } || { launchctl bootout system '$MAC_PF_DAEMON' 2>/dev/null; pfctl -a '$MAC_PF_ANCHOR_NAME' -F all 2>/dev/null; rm -f '$MAC_PF_DAEMON' '$MAC_PF_ANCHOR_FILE'; exit 1; }"; then
    printf '  The port 443 forward was not added, so other computers cannot reach\n  https://%s yet. Run the installer again to retry, or choose 8443 with:\n  %s\n' "$domain" "$(configure_command --https-port 8443)" >&3
    log "Port 443 forward not installed (no administrator access)."
  fi
}

bootstrap_call() {
  local rc
  # update runs up inside bootstrap, so both need the forward first.
  case "${1:-}" in up|update) mac_https_forward ;; esac
  rm -f "$TEMP_DIR/core-failed" "$TEMP_DIR/core-download" "$TEMP_DIR/ready" "$TEMP_DIR/code-file" "$TEMP_DIR/access" "$TEMP_DIR/sessions" "$TEMP_DIR/computer-access" "$TEMP_DIR/failed" "$TEMP_DIR/failed-next" "$TEMP_DIR/last"
  if BAWTHUB_PROGRESS_INTERVAL=2 BAWTHUB_FIRST_INSTALL="$FIRST_INSTALL" "$DIR/deploy/bootstrap.sh" "$@" </dev/null 2>&1 | { last=""; while IFS= read -r line || [[ -n "$line" ]]; do
    case "$line" in
      'bootstrap: @progress'*) text="${line#bootstrap: @progress}"; progress_show "${text# }" ;;
      'bootstrap: @step '*) progress_clear; PROGRESS_LAST=-30; printf '  %s\n' "${line#bootstrap: @step }" >&2 ;;
      'bootstrap: @failed '*)
        # An update that goes back starts BawtHub twice: keep the latest failure.
        [[ ! -f "$TEMP_DIR/failed-next" ]] || rm -f "$TEMP_DIR/failed" "$TEMP_DIR/failed-next"
        printf '%s\n' "${line#bootstrap: @failed }" | tee -a "$LOG_FILE" >> "$TEMP_DIR/failed" ;;
      'bootstrap: @failed-next '*) printf '%s\n' "${line#bootstrap: @failed-next }" | tee -a "$LOG_FILE" > "$TEMP_DIR/failed-next" ;;
      'bootstrap: @core-failed '*) printf '%s\n' "${line#bootstrap: @core-failed }" > "$TEMP_DIR/core-failed" ;;
      'bootstrap: @core-download '*) printf '%s\n' "${line#bootstrap: @core-download }" > "$TEMP_DIR/core-download" ;;
      'bootstrap: @access '*) printf '%s\n' "${line#bootstrap: @access }" > "$TEMP_DIR/access" ;;
      'bootstrap: @sessions '*) printf '%s\n' "${line#bootstrap: @sessions }" > "$TEMP_DIR/sessions" ;;
      'bootstrap: @computer-access '*) printf '%s\n' "${line#bootstrap: @computer-access }" > "$TEMP_DIR/computer-access" ;;
      'bootstrap: @ready '*) printf '%s\n' "${line#bootstrap: @ready }" > "$TEMP_DIR/ready" ;;
      'bootstrap: @setup-code-file '*) printf '%s\n' "${line#bootstrap: @setup-code-file }" > "$TEMP_DIR/code-file" ;;
      'bootstrap: sign-in: '*'enter setup code '*)
        # Legacy frontend fallback may contain a code. Terminal only, never log.
        progress_clear
        if (( TTY_AVAILABLE )); then printf '%s\n' "$line" >&3
        else printf 'Owner setup uses an older frontend; run bootstrap up in a terminal to see its one-time code.\n' >&2; fi ;;
      *)
        printf '%s\n' "$line" >> "$LOG_FILE"
        # An update reports its failed start only after bootstrap's own reason.
        case "$line" in
          'bootstrap: update: FAILED'*) [[ -z "$last" || -s "$TEMP_DIR/failed" ]] || printf '%s\n' "$last" > "$TEMP_DIR/failed" ;;
          'bootstrap: '*) last="${line#bootstrap: }" ;;
          *) last="" ;;
        esac ;;
    esac
  done; printf '%s' "$last" > "$TEMP_DIR/last"; progress_clear; }; then
    return 0
  else
    rc=$?
    # bootstrap stops with exit 1 and its reason as the last line.
    if (( rc == 1 )) && [[ ! -s "$TEMP_DIR/failed" && -s "$TEMP_DIR/last" ]]; then
      { cat "$TEMP_DIR/last"; echo; } > "$TEMP_DIR/failed"
    fi
    return "$rc"
  fi
}

project_resources() {
  local kind="$1" ids id
  case "$kind" in
    container) ids="$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT")" ;;
    # Host job workers share one project label across installations; the receipt
    # volume says whose they are. Even a finished one keeps that volume in use,
    # and the reconciler that clears them is gone by now.
    worker) ids="$(docker ps -aq --filter label=com.docker.compose.project=llm-bawt-ops-worker --filter "volume=$TENANT_NAME-ops-receipts")" ;;
    volume) ids="$(docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT")" ;;
    network) ids="$(docker network ls -q --filter "label=com.docker.compose.project=$PROJECT")" ;;
  esac
  while IFS= read -r id; do
    [[ -n "$id" ]] || continue
    case "$kind" in
      container|worker) docker rm -f "$id" >> "$LOG_FILE" 2>&1 ;;
      volume) docker volume rm "$id" >> "$LOG_FILE" 2>&1 ;;
      network) docker network rm "$id" >> "$LOG_FILE" 2>&1 ;;
    esac
  done <<< "$ids"
}

check_checkout_exclusive() {
  local inventory project configs workdir file tenant assignment
  local tenant_pattern="^([a-z0-9][a-z0-9_-]*|'[a-z0-9][a-z0-9_-]*'|\"[a-z0-9][a-z0-9_-]*\")([[:space:]]+#.*|[[:space:]]*)$"
  inventory="$(docker ps -a --filter label=com.docker.compose.project --format '{{.Label "com.docker.compose.project"}}|{{.Label "com.docker.compose.project.config_files"}}|{{.Label "com.docker.compose.project.working_dir"}}')"
  while IFS='|' read -r project configs workdir; do
    [[ -n "$project" && "$project" != "$PROJECT" ]] || continue
    if [[ "$configs" == *"$target/"* || "$workdir" == "$target" || "$workdir" == "$target/"* ]]; then
      die "Another tenant uses this installation. Choose keep-data uninstall and remove only your tenant's files manually."
    fi
  done <<< "$inventory"
  while IFS= read -r file; do
    case "$file" in
      "$MANIFEST"|"$MANIFEST.before-settings"|"$MANIFEST.install-"*|"$target/deploy/tenant.env.example") continue ;;
    esac
    assignment="$(sed -n -E 's/^[[:space:]]*(export[[:space:]]+)?TENANT_NAME=(.*)$/\2/p' "$file" | tail -n 1)"
    assignment="${assignment%$'\r'}"
    [[ "$assignment" =~ $tenant_pattern ]] || die "Another tenant manifest cannot be identified safely. Choose keep-data uninstall; no files erased."
    tenant="${BASH_REMATCH[1]}"; tenant="${tenant#\"}"; tenant="${tenant%\"}"
    tenant="${tenant#\'}"; tenant="${tenant%\'}"
    [[ "$tenant" == "$TENANT_NAME" ]] || die "Another tenant manifest exists in this installation. Choose keep-data uninstall; no files erased."
  done < <(find "$target/deploy" -type f -name '*env*')
}

remove_native_stt() {
  local helper="$DIR/services/moshi-server/native_stt/launch_agent.py"
  [[ "$(uname -s)" == Darwin && -f "$helper" ]] || return 0
  python3 "$helper" "$1" "$2" >> "$LOG_FILE" 2>&1 ||
    die "Could not remove the tenant's native STT LaunchAgent. Check the installer log."
}

is_install_dir() {
  [[ -n "$1" && ! -L "$1" && ( -d "$1/.git" || -f "$1/$SOURCE_MARK" ) && -f "$1/deploy/bootstrap.sh" && -f "$1/deploy/tenant.env" ]]
}

# The tenant name saved in an installation's manifest, read as data.
install_tenant() {
  local name
  name="$(env_file="$1/deploy/tenant.env" manifest_value TENANT_NAME)"
  name="${name%$'\r'}"; name="${name#\"}"; name="${name%\"}"; name="${name#\'}"; name="${name%\'}"
  [[ "$name" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || name=""
  printf '%s' "$name"
}

# Every BawtHub installation on this computer, one resolved folder per line:
# the configured folder, then the folder of every manifest known here.
discover_installs() {
  local path seen=$'\n' real
  { printf '%s\n' "$DIR"; known_manifests | sed -n 's#/deploy/tenant\.env$##p'; } | while IFS= read -r path; do
    is_install_dir "$path" || continue
    real="$(cd "$path" && pwd -P)" || continue
    [[ "$seen" != *$'\n'"$real"$'\n'* ]] || continue
    seen+="$real"$'\n'
    printf '%s\n' "$real"
  done
}

# When several installations exist, show each and let the person pick one.
choose_install() {
  local -a found=()
  local path tenant running port n=0 line
  # A scripted uninstall of an existing folder stays exactly as before.
  if (( ! INTERACTIVE )) && [[ ( -d "$DIR/.git" || -f "$DIR/$SOURCE_MARK" ) && -f "$DIR/deploy/bootstrap.sh" ]]; then
    return 0
  fi
  while IFS= read -r path; do [[ -n "$path" ]] && found+=("$path"); done < <(discover_installs)
  if (( ${#found[@]} == 0 )); then
    die "No BawtHub installation found on this computer. Set BAWTHUB_DIR to its folder."
  fi
  if (( ! INTERACTIVE )); then
    line="No BawtHub installation at $DIR. Installations found:"
    for path in "${found[@]}"; do line+=$'\n'"  $(install_tenant "$path") in $path"; done
    die "$line"$'\n'"Set BAWTHUB_DIR to the one to uninstall."
  fi
  if (( ${#found[@]} == 1 )); then DIR="${found[0]}"; return 0; fi
  printf '\nBawtHub installations on this computer:\n' >&3
  for path in "${found[@]}"; do
    n=$((n + 1))
    tenant="$(install_tenant "$path")"
    running=0
    [[ -z "$tenant" ]] || running="$(docker ps -q --filter "label=com.docker.compose.project=$tenant" 2>/dev/null | grep -c . || true)"
    port="$(env_file="$path/deploy/tenant.env" manifest_value FRONTEND_PORT)"
    printf '  %d) %s\n     folder: %s\n     address: http://localhost:%s\n     %s\n' "$n" "${tenant:-unknown name}" "$path" "${port:-3000}" \
      "$( (( running > 0 )) && printf 'running (%s containers)' "$running" || printf 'stopped')" >&3
  done
  printf '  %d) Cancel\n' $((n + 1)) >&3
  ask_fresh "Which one to uninstall [1-$((n + 1))]: "
  [[ "$REPLY" =~ ^[0-9]+$ ]] && (( REPLY >= 1 && REPLY <= n + 1 )) || die "Choose a number from 1 to $((n + 1))."
  (( REPLY <= n )) || return 1
  DIR="${found[REPLY - 1]}"
}

# Image refs pinned by every installation on this computer except $1.
other_install_pins() {
  local file
  while IFS= read -r file; do
    [[ "$(dirname "$file")" -ef "$1/deploy" ]] || env_file="$file" manifest_images
  done < <(known_manifests)
}

# Image IDs that must survive: anything a container still uses, and every
# image pinned by another installation on this computer.
protected_image_ids() {
  local ref
  {
    docker ps -a --no-trunc --format '{{.Image}}' 2>/dev/null
    other_install_pins "$1"
  } | while IFS= read -r ref; do
    [[ -n "$ref" ]] || continue
    docker image inspect --format '{{.Id}}' "$ref" 2>/dev/null || true
  done | sort -u
}

# Remove this tenant's images: every version of BawtHub's own images
# (older ones are left by past updates), and the exact pins of third-party
# images, which may also be used outside BawtHub. Shared or in-use images stay.
state_dir_holds_install() {
  local found path
  found="$(discover_installs)"
  while IFS= read -r path; do
    [[ -n "$path" && "$path" != "$2" ]] || continue
    [[ "$path" == "$1" || "$path" == "$1"/* ]] && return 0
  done <<< "$found"
  return 1
}

remove_tenant_images() {
  local refs="$1" target="$2" ref repo protected id others all_versions=0
  protected="$(protected_image_ids "$target")"
  # Older BawtHub versions are swept only when no other installation is found:
  # an undiscovered stopped install may still rely on them.
  others="$(discover_installs | grep -vxF "$target" || true)"
  [[ -n "$others" ]] || all_versions=1
  while IFS= read -r ref; do
    [[ -n "$ref" ]] || continue
    repo="${ref%%@*}"
    [[ "${repo##*/}" != *:* ]] || repo="${repo%:*}"
    case "$repo" in
      ghcr.io/bawthub/*) (( all_versions )) || { docker image inspect --format '{{.Id}}' "$ref" 2>/dev/null || true; continue; }
        docker image ls --no-trunc --quiet "$repo" 2>/dev/null ;;
      *) docker image inspect --format '{{.Id}}' "$ref" 2>/dev/null || true ;;
    esac
  done <<< "$refs" | sort -u | while IFS= read -r id; do
    [[ -n "$id" ]] || continue
    if grep -qxF "$id" <<< "$protected"; then
      detail "Image kept (used by another installation or container): $id"
    elif ! docker image rm "$id" >> "$LOG_FILE" 2>&1; then
      detail "Image kept (shared or in use): $id"
    fi
  done
}

# The way containers reach Ollama and llama.cpp on this Linux computer
# (bootstrap.sh local_model_relays). Every installation here shares it.
remove_local_model_relays() {
  local units="$HOME/.config/systemd/user" name here
  here="$(cd "$DIR" && pwd -P)"
  [[ -z "$(discover_installs | grep -vxF -- "$here" || true)" ]] || return 0
  for name in bawthub-ollama-relay bawthub-llama-cpp-relay; do
    [[ -f "$units/$name.socket" || -f "$units/$name.service" ]] || continue
    systemctl --user disable --now "$name.socket" >/dev/null 2>&1 || true
    systemctl --user stop "$name.service" >/dev/null 2>&1 || true
    rm -f -- "$units/$name.socket" "$units/$name.service"
    systemctl --user daemon-reload >/dev/null 2>&1 || true
  done
}

# The Tailscale container bh away started (deploy/away.sh). Keeping the data
# keeps its sign-in; erasing signs it out, so the device leaves the network too.
remove_away() { # $1 = tenant, $2 = 1 to erase
  local id
  id="$(docker ps -aq --filter "label=com.bawthub.away-network=$1" 2>/dev/null | head -n 1)"
  if [[ -n "$id" ]]; then
    if (( $2 )) && ! docker exec "$id" tailscale logout >> "$LOG_FILE" 2>&1; then
      log "Could not sign Tailscale out. If Tailscale › Machines still lists a device named bawthub, remove it."
    fi
    docker rm -f "$id" >> "$LOG_FILE" 2>&1 || log "Could not remove the Tailscale container $1-away."
  fi
  (( $2 )) || return 0
  id="$(docker volume ls -q --filter "label=com.bawthub.away-network=$1" 2>/dev/null | head -n 1)"
  [[ -z "$id" ]] || docker volume rm "$id" >> "$LOG_FILE" 2>&1 || log "Could not remove the Tailscale volume $id."
}

# What BawtHub set up on this computer outside its folder and containers: the
# bots' SSH key, the update service, the nightly backup, the local model relays, on a Mac the port 443 forward and on
# Windows the memory timer. The next install or repair sets them up again. Done
# here, not by the installation's own scripts, which may be older; bootstrap.sh
# names the same files (revoke_host_access, update_runner_files). Runs while the
# containers still exist: the key is read from the agents' container, running
# or not.
remove_host_setup() {
  local tenant="$1" bridge key name keys="$HOME/.ssh/authorized_keys" file ssh_used=0
  bridge="$(docker ps -aq --filter "label=com.docker.compose.project=$tenant" --filter "label=com.docker.compose.service=agent-bridge" 2>/dev/null | head -n 1)"
  for name in id_ecdsa id_ed25519; do  # id_ed25519: installed before TASK-5097
    [[ -n "$bridge" && -f "$keys" ]] || break
    key="$(docker cp "$bridge:/home/bridge/.ssh/$name.pub" - 2>/dev/null | tar -xOf - 2>/dev/null | awk 'NR == 1 { print $2 }' || true)"
    [[ -n "$key" ]] && grep -qF -- "$key" "$keys" || continue
    # Written through the same file, so its owner and permissions stay.
    { grep -vF -- "$key" "$keys" || true; } > "$TEMP_DIR/authorized-keys"
    if cat "$TEMP_DIR/authorized-keys" > "$keys"; then
      ssh_used=1
      detail "Removed the bots' key from $keys"
    else
      log "Could not remove the bots' SSH key from $keys; delete the line containing $key yourself."
    fi
  done
  if [[ "$(uname -s)" == Darwin ]]; then
    launchctl bootout "gui/$(id -u)/com.bawthub.update-runner.$tenant" >/dev/null 2>&1 || true
    rm -f -- "$HOME/Library/LaunchAgents/com.bawthub.update-runner.$tenant.plist"
    launchctl bootout "gui/$(id -u)/com.bawthub.backup.$tenant" >/dev/null 2>&1 || true
    rm -f -- "$HOME/Library/LaunchAgents/com.bawthub.backup.$tenant.plist"
  else
    file="$HOME/.config/systemd/user/bawthub-update-runner-$tenant"
    if [[ -f "$file.path" || -f "$file.service" ]]; then
      systemctl --user disable --now "${file##*/}.path" >/dev/null 2>&1 || true
      rm -f -- "$file.path" "$file.service"
      systemctl --user daemon-reload >/dev/null 2>&1 || true
    fi
    file="$HOME/.config/systemd/user/bawthub-backup-$tenant"
    if [[ -f "$file.timer" || -f "$file.service" ]]; then
      systemctl --user disable --now "${file##*/}.timer" >/dev/null 2>&1 || true
      rm -f -- "$file.timer" "$file.service"
      systemctl --user daemon-reload >/dev/null 2>&1 || true
    fi
    remove_local_model_relays
  fi
  remove_mac_https_forward
  remove_wsl_cache_timer
  (( ssh_used )) || return 0
  if [[ "$(uname -s)" == Darwin ]]; then
    log "Left on: Remote Login, which the bots used to reach this Mac. If you don't use it yourself, turn it off in System Settings > General > Sharing."
  elif [[ -f /etc/ssh/sshd_config.d/bawthub-wsl.conf ]]; then
    log "Left on: the SSH server, which the bots used to reach this computer, and its extra port in /etc/ssh/sshd_config.d/bawthub-wsl.conf. If you don't use it yourself, delete that file and turn the server off."
  else
    log "Left on: the SSH server, which the bots used to reach this computer. If you don't use it yourself, turn it off."
  fi
}

# Encrypted backups outlive a full erase; the keys that open them don't
# (TASK-5096). Reads $1 (this installation's backup state folder) and $2 (its
# backup folder) without changing anything. Sets
#   SEALED_BACKUPS  1 when erasing loses keys that encrypted backups need
#   UNSAVED_KEYS    digests of key pairs nobody is known to have saved elsewhere
# Digests name a key pair; they don't reveal it.
check_backup_keys() {
  local state="$1" folder="$2" id="" to="" place file digest found="" saved="" image volume
  SEALED_BACKUPS=0 UNSAVED_KEYS=""
  [[ ! -e "$state/encryption-required" ]] || SEALED_BACKUPS=1
  # Each pair kept for a before-restore copy, which may be the only one left.
  for file in "$state/keys"/*; do
    digest="${file##*/}"
    [[ -f "$file" && "$digest" =~ ^[0-9a-f]{64}$ ]] || continue
    found+="$digest"$'\n'
  done
  id="$(cat "$state/id" 2>/dev/null || true)"
  to="$(sed -n 's/^TO=//p' "$state/config" 2>/dev/null || true)"
  if [[ "$id" =~ ^[0-9a-f]{16}$ ]]; then
    for place in "$folder" "$to"; do
      # A second copy on another computer holds the same backups; not read here.
      [[ "$place" == /* && -d "$place" ]] || continue
      while IFS= read -r file; do
        grep -q '"schema":"bawthub.backup/v2"' "$file" 2>/dev/null && grep -q "\"install\":\"$id\"" "$file" || continue
        digest="$(sed -n 's/.*"key":"\([0-9a-f]\{64\}\)".*/\1/p' "$file")"
        # A damaged index still marks a backup whose key can't be ruled out.
        found+="${digest:-unknown}"$'\n'
      done < <(find "$place" -maxdepth 3 -name backup.json -type f ! -path '*.part/*' 2>/dev/null)
    done
  fi
  [[ -n "$found" ]] || return 0
  SEALED_BACKUPS=1
  volume="${TENANT_NAME}_app-config"
  if docker volume inspect "$volume" >/dev/null 2>&1; then
    # Works with the containers already removed. Unreadable counts as not saved.
    image="$(env_file="$MANIFEST" manifest_value APP_IMAGE_REF)"
    [[ -z "$image" ]] || saved="$(docker run --rm --pull never --network none -v "$volume:/data:ro" \
      --entrypoint cat "$image" /data/backup-key-saved </dev/null 2>/dev/null || true)"
  elif [[ -f "$state/erase-approved" ]]; then
    # An erase that was already agreed to stopped after removing the volume.
    return 0
  fi
  while IFS= read -r digest; do
    [[ -z "$digest" || "$digest" == "$saved" ]] || UNSAVED_KEYS+="$digest"$'\n'
  done < <(printf '%s' "$found" | sort -u)
}

# How to save each unsaved pair. bh backup key writes the pair in use now; a
# pair kept for a before-restore copy is a whole recovery file already.
unsaved_key_steps() { # STATE
  local digest current=0
  while IFS= read -r digest; do
    [[ -n "$digest" ]] || continue
    if [[ -f "$1/keys/$digest" ]]; then
      printf '  cp -p %q FILE   (for a copy made before a restore)\n' "$1/keys/$digest"
    else
      current=1
    fi
  done <<< "$UNSAVED_KEYS"
  (( ! current )) || printf '  bh backup key FILE   (BawtHub must be installed and running)\n'
}

uninstall() {
  local paths key value target secret_target deploy_target refs ref state_dir left backups="" backup_state steps=""
  local SEALED_BACKUPS=0 UNSAVED_KEYS=""
  local TENANT_NAME="" PROJECT="" SECRETS_DIR="" MANIFEST="" DEPLOY_DIR=""
  choose_install || return 0
  env_file="$DIR/deploy/tenant.env" recover_source stopped
  [[ ( -d "$DIR/.git" || -f "$DIR/$SOURCE_MARK" ) && -f "$DIR/deploy/bootstrap.sh" ]] || die "No BawtHub installation found at $DIR. Set BAWTHUB_DIR to its location."
  paths="$("$DIR/deploy/bootstrap.sh" paths </dev/null 2>> "$LOG_FILE")" || die "Cannot read this installation's paths. Repair the installer before uninstalling."
  while IFS='=' read -r key value; do
    case "$key" in
      TENANT_NAME) TENANT_NAME="$value" ;; PROJECT) PROJECT="$value" ;;
      SECRETS_DIR) SECRETS_DIR="$value" ;; MANIFEST) MANIFEST="$value" ;;
      DEPLOY_DIR) DEPLOY_DIR="$value" ;;
    esac
  done <<< "$paths"
  [[ "$TENANT_NAME" =~ ^[a-z0-9][a-z0-9_-]*$ && "$PROJECT" == "$TENANT_NAME" ]] || die "The tenant/project identity is missing or inconsistent; nothing removed."
  if (( INTERACTIVE )); then
    printf '\nUninstall %s from %s\n  1) Remove containers, keep data (recommended)\n  2) Completely erase this tenant\n  3) Cancel\n' "$TENANT_NAME" "$DIR" >&3
    ask_fresh 'Choice [1]: '
    case "${REPLY:-1}" in 1) WIPE=0 ;; 2) WIPE=1 ;; 3) return 0 ;; *) die "Choose 1, 2 or 3." ;; esac
  fi
  if (( ! WIPE )); then
    remove_host_setup "$TENANT_NAME"
    remove_away "$TENANT_NAME" 0
    run_bootstrap down
    remove_managed_https_job "$TENANT_NAME"
    hide_managed_name "$SECRETS_DIR/.lan-name" "bash \"$DIR/deploy/install.sh\" uninstall"
    remove_native_stt remove "$TENANT_NAME"
    log "BawtHub stopped. Your database, files and settings are kept. Run Install/repair to start it again."
    return 0
  fi
  [[ ! -L "$DIR" && "$DIR" == /* ]] || die "Full removal needs an absolute installation path, not a symlink."
  target="$(cd "$DIR" && pwd -P)"
  deploy_target="$(cd "$DEPLOY_DIR" && pwd -P)"
  case "$target" in
    /|"$HOME"|"$HOME/.config"|"$HOME/.config/bawthub"|"$HOME/.local"|"$HOME/.local/share"|"$HOME/.local/share/bawthub") die "Unsafe installation path; nothing removed." ;;
  esac
  [[ "$deploy_target" == "$target/deploy" ]] || die "Unsafe installation path; nothing removed."
  [[ "$MANIFEST" == "$target/deploy/"* && -f "$MANIFEST" && ! -L "$MANIFEST" ]] || die "Full removal only supports a manifest inside this installation's deploy directory."
  [[ "$SECRETS_DIR" == /* && ! -L "$SECRETS_DIR" ]] || die "The secrets directory must be an absolute path, not a symlink; nothing removed."
  if [[ -d "$SECRETS_DIR" ]]; then secret_target="$(cd "$SECRETS_DIR" && pwd -P)"
  else
    # A partially completed wipe may already have removed this directory.
    secret_target="$(cd "$(dirname "$SECRETS_DIR")" && pwd -P)/$(basename "$SECRETS_DIR")"
  fi
  # secret_target is resolved (pwd -P); compare with the resolved home too,
  # since a home under a symlink (macOS /tmp -> /private/tmp) never matches $HOME.
  local home_real; home_real="$(cd "$HOME" && pwd -P)"
  case "$secret_target" in
    "$target"/*|"$HOME/.config/bawthub/$TENANT_NAME"|"$home_real/.config/bawthub/$TENANT_NAME") ;;
    *) die "The custom secrets directory may be shared. Remove it manually after a keep-data uninstall; nothing erased." ;;
  esac
  check_checkout_exclusive
  refs="$(env_file="$MANIFEST" manifest_images)"
  printf '\nErase tenant: %s\nProject containers, volumes and networks: %s\nInstallation: %s\nSecrets: %s\nImages: these pins and older versions from past updates (never one another installation or container uses):\n%s\nExternal databases are NOT erased. This cannot be undone.\n' \
    "$TENANT_NAME" "$PROJECT" "$target" "$secret_target" "$refs" >&2
  backup_state="$target/deploy/.backup"
  backups="$(sed -n 's/^FOLDER=//p' "$backup_state/config" 2>/dev/null || true)"
  [[ -n "$backups" ]] || backups="$HOME/bawthub-backups/$TENANT_NAME"
  check_backup_keys "$backup_state" "$backups"
  if (( SEALED_BACKUPS )); then
    printf '\nThis also erases the recovery keys on this computer, including those for copies made before a restore. Your encrypted backups stay, but without a recovery file saved somewhere else nobody can open them, chats included. To save one first: bh backup key FILE\n' >&2
  fi
  if [[ -n "$UNSAVED_KEYS" ]]; then
    steps="$(unsaved_key_steps "$backup_state")"
    printf '\nSome encrypted backups need keys that may not be saved anywhere else. Save them outside %s, with a new file name for each:\n%s\n' "$target" "$steps" >&2
    if (( INTERACTIVE && ! LOSE_BACKUP_KEYS )); then
      ask_fresh "Erase even if those backups can never be opened again? [y/N]: "
      [[ "$REPLY" =~ ^[Yy] ]] || die "Nothing was erased. Save the keys, then run Uninstall again."
    fi
  fi
  if (( INTERACTIVE )); then ask_fresh "Type $TENANT_NAME to erase this tenant: "; CONFIRM="$REPLY"; fi
  [[ "$CONFIRM" == "$TENANT_NAME" ]] || die "Confirmation did not match. No data was removed."
  if [[ -n "$UNSAVED_KEYS" ]] && (( ! INTERACTIVE && ! LOSE_BACKUP_KEYS )); then
    die "Encrypted backups need keys that may not be saved anywhere else; nothing was erased. Save them as shown above, then add --lose-backup-keys to erase."
  fi
  remove_managed_https_job "$TENANT_NAME"
  # The free HTTPS name's credential is in the secrets erased below: give the
  # name back first, or its DNS records stay up with nobody able to remove them.
  # Done here, not by the installation's own scripts, which may be older.
  if [[ -f "$secret_target/.lan-name" ]] && ! retire_managed_name "$secret_target/.lan-name"; then
    if (( INTERACTIVE )); then
      ask_fresh "The free HTTPS name could not be given back. If you erase now, the name and this computer's network address may stay in public DNS. Erase anyway? [y/N]: "
      [[ "$REPLY" =~ ^[Yy] ]] || die "Nothing was erased. Run Uninstall again later to give the name back and erase."
    else
      die "The free HTTPS name could not be given back (see $LOG_FILE); nothing was erased. Try again later."
    fi
  fi
  # So that finishing a cut-off erase doesn't ask about the keys again.
  (( ! SEALED_BACKUPS )) || : > "$backup_state/erase-approved"
  remove_native_stt purge "$TENANT_NAME"
  remove_host_setup "$TENANT_NAME"
  remove_away "$TENANT_NAME" 1
  # Label inventory also covers houses and works after a partially finished
  # wipe, when bootstrap's normal secret/database preconditions no longer hold.
  project_resources container
  project_resources worker
  project_resources volume
  project_resources network
  left="$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT")"
  [[ -z "$left" ]] || die "Some of $TENANT_NAME's containers are still there after removal; its folder was kept. Run Uninstall again, or check Docker."
  remove_tenant_images "$refs" "$target"
  # Only positively scoped paths above are eligible. Never prune globally.
  case "$secret_target" in "$target"/*) ;; *) rm -rf -- "$secret_target" ;; esac
  state_dir="$HOME/.local/share/bawthub/$TENANT_NAME"
  if [[ -d "$state_dir" && ! -L "$state_dir" && "$target" != "$state_dir"/* ]] && ! is_install_dir "$state_dir" && ! state_dir_holds_install "$state_dir" "$target"; then
    rm -rf -- "$state_dir"
  fi
  rm -rf -- "$target"
  # The bh launcher goes with the installation it runs.
  value="$(cli_launcher_root "$HOME/.local/bin/bh" || true)"
  [[ -z "$value" || ( "$value" != "$target" && "$value" != "$DIR" ) ]] || rm -f -- "$HOME/.local/bin/bh"
  log "Removed $TENANT_NAME completely: containers, data, folder, secrets and its images. Other installations were left alone."
  [[ -d "$backups" ]] || return 0
  if (( SEALED_BACKUPS )); then
    log "Left where they are: your backups in $backups. Encrypted ones open only with your recovery file. Older ones contain the key and can open your saved logins; delete them yourself if you don't need them."
  else
    log "Left where they are: your backups in $backups. They can open your saved logins; delete them yourself if you don't need them."
  fi
}

# ── Open an installed BawtHub (TASK-4900) ──────────────────────────────────
# What is installed in $DIR, read without changing anything. Sets
#   INSTALL_STATE  none | unfinished | removed (data kept) | no-docker | stopped | running
#   OPEN_URL       the address people open, checked from this computer
#   OPEN_LINK      that address, or the setup link while there is no owner account
#   SETUP_CODE     the one-time code in that link, empty once the owner exists
# Everything is read from the web container, so it also works on an installation
# older than this script, and a new address or code needs nothing kept in step.
look_at_install() {
  local env_file="${TENANT_ENV:-${DIR%/}/deploy/tenant.env}" project ids facts state port tries=3
  INSTALL_STATE=none; OPEN_URL=""; OPEN_LINK=""; SETUP_CODE=""; OPEN_PORT=""; REFUSED=""; SILENT_URL=""
  [[ -f "$env_file" ]] || return 0
  if [[ -z "${TENANT_ENV:-}" && -f "${DIR%/}/deploy/.first-install-pending" ]]; then INSTALL_STATE=unfinished; return 0; fi
  project="$(manifest_value TENANT_NAME)"; project="${project:-bawthub}"
  INSTALL_STATE=no-docker
  command -v docker >/dev/null 2>&1 || return 0
  ids="$(docker ps -a --no-trunc --quiet --filter "label=com.docker.compose.project=$project" \
    --filter label=com.docker.compose.service=frontend --filter label=com.docker.compose.oneoff=False 2>/dev/null)" || return 0
  INSTALL_STATE=removed
  [[ -n "$ids" ]] || return 0
  facts="$(docker inspect --format '{{.State.Status}}|{{with index .HostConfig.PortBindings "3000/tcp"}}{{(index . 0).HostPort}}{{end}}{{range .Config.Env}}{{println}}{{.}}{{end}}' "${ids%%$'\n'*}" 2>/dev/null)" || return 0
  fact() { sed -n "s/^$1=//p" <<< "$facts" | tail -n 1; }
  IFS='|' read -r state port <<< "${facts%%$'\n'*}"
  if [[ "$state" == running ]]; then INSTALL_STATE=running; else INSTALL_STATE=stopped; fi
  [[ "$port" =~ ^[0-9]+$ ]] || port="$(manifest_value FRONTEND_PORT)"
  OPEN_PORT="${port:-3000}"
  # The same choice as bootstrap's @ready marker and bh-status.cjs.
  OPEN_URL="$(fact BAWTHUB_AUTH_URL)"
  case "$(fact BAWTHUB_AUTH_SESSIONS)" in ''|off) OPEN_URL="" ;; esac
  if [[ -z "$OPEN_URL" ]]; then
    OPEN_URL="$(fact AGENT_ORIGIN)"
    [[ "$OPEN_URL" == https://* ]] || OPEN_URL=""
  fi
  OPEN_URL="${OPEN_URL%/}"
  [[ "$OPEN_URL" =~ $ORIGIN_RE ]] || OPEN_URL="http://localhost:$OPEN_PORT"
  OPEN_LINK="$OPEN_URL"
  refused_address || true
  [[ "$INSTALL_STATE" == running ]] || return 0
  ! just_started "${ids%%$'\n'*}" || tries=6
  # First, as this waits for a BawtHub that is still starting.
  state="$(owner_state "$tries")"
  settle_address "$OPEN_URL" "$OPEN_PORT" "$tries"
  OPEN_LINK="$OPEN_URL"
  case "$state" in ''|done) return 0 ;; esac
  SETUP_CODE="$(fact BAWTHUB_OWNER_SETUP_CODE)"
  if setup_code_valid "$SETUP_CODE"; then OPEN_LINK="$OPEN_URL/setup#code=$SETUP_CODE"; else SETUP_CODE=""; fi
}
# Whether container $1 has been up for less than five minutes.
just_started() {
  local re='^Up (Less than|[0-9]+ second|About a minute|[1-4] minute)'
  [[ "$(docker ps --filter "id=$1" --format '{{.Status}}' 2>/dev/null)" =~ $re ]]
}
# Where first-run setup stands (absent, pending, claimed or done), or nothing
# when BawtHub doesn't say: no answer is not "done". With $1 at 6 it has only
# just started, as after the PC turns on, so give it up to three minutes.
owner_state() {
  local reply state try=1 until=$(( $(ticks) + 180 ))
  while :; do
    reply="$(curl --noproxy '*' -sS --max-time 5 --write-out '\n%{http_code}' "http://localhost:$OPEN_PORT/api/setup/owner" 2>/dev/null)" || true
    state="$(sed -n -E 's/.*"state":"([a-z]+)".*/\1/p' <<< "$reply")"
    # 404: a BawtHub from before this question.
    [[ -z "$state" && "${reply##*$'\n'}" != 404 ]] || break
    if (( $1 < 6 )); then (( try < $1 )) || break
    else (( $(ticks) < until && try < 60 )) || break; fi
    if (( try == 1 && $1 == 6 )); then
      case "$OPEN_PRINT" in
        facts) printf 'WAIT=starting\n' >&4 ;;
        link) ;;
        *) printf '  BawtHub is still starting. Waiting for it to answer...\n' >&2 ;;
      esac
    fi
    try=$((try + 1)); sleep 3
  done
  printf '%s' "$state"
}
ORIGIN_RE='^https?://([A-Za-z0-9.-]+|\[[A-Fa-f0-9:]+\])(:[0-9]{1,5})?/?$'
setup_code_valid() { [[ "$1" =~ ^[A-Za-z0-9_-]+$ && ${#1} -le 512 ]]; }

# ── The address itself (TASK-4900) ──────────────────────────────────────────
# Whether BawtHub answers at $1 for a browser on this computer. In Linux inside
# Windows that is a Windows browser, with its own DNS and network path, so
# Windows PowerShell asks (through /init, as in device_id). Not Windows' curl.exe:
# 8.8.0, in Windows 11 24H2 before its updates, fails on most HTTPS sites.
address_answers() {
  local exe code ask
  if grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null; then
    # PowerShell waits on localhost's IPv6 address, which may never answer; a
    # browser moves on to 127.0.0.1. $1 matches ORIGIN_RE, so can't end the quotes.
    ask="\$ProgressPreference = 'SilentlyContinue'
      try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 } catch { }
      try { \$code = [int](Invoke-WebRequest -UseBasicParsing -TimeoutSec 8 -Uri '${1/#http:\/\/localhost:/http:\/\/127.0.0.1:}/api/health').StatusCode }
      catch { \$code = [int]\$_.Exception.Response.StatusCode }
      '{0:d3}' -f \$code"
    for exe in /mnt/*/Windows/System32/WindowsPowerShell/v1.0/powershell.exe; do
      code="$(WSL_INTEROP=/run/WSL/1_interop timeout 20 /init "$exe" "$exe" -NoProfile -NonInteractive \
        -Command "$ask" </dev/null 2>/dev/null | tr -d '\r\n')" || true
      # Anything but a status means Windows didn't run it: ask from here instead.
      [[ "$code" =~ ^[0-9]{3}$ ]] || continue
      [[ "$code" == 2?? ]]; return
    done
  fi
  curl -q --noproxy '*' --silent --fail --output /dev/null --connect-timeout 4 --max-time 8 "$1/api/health" 2>/dev/null
}

# Sets OPEN_URL to $1, or to this computer's own localhost address (port $2)
# when $1 doesn't answer here in $3 tries and localhost does. SILENT_URL is then
# the address that didn't answer; the two are the same when nothing answered.
settle_address() {
  local try own="http://localhost:$2"
  OPEN_URL="$1"; SILENT_URL=""
  for (( try = 1; try <= $3; try++ )); do
    ! address_answers "$1" || return 0
    (( try == $3 )) || sleep 5
  done
  SILENT_URL="$1"
  [[ "$1" == "$own" ]] || ! address_answers "$own" || OPEN_URL="$own"
}
nothing_answered() { [[ -n "$SILENT_URL" && "$OPEN_URL" == "$SILENT_URL" ]]; }
nothing_answered_note() { # $1 = how to check again
  local who="neither address answered"
  [[ "$OPEN_URL" != "http://localhost:$OPEN_PORT" ]] || who="it didn't answer"
  printf '\n  BawtHub is installed, but %s from this computer.\n' "$who"
  printf '  Wait a minute, then %s to check again.\n  Address: %s\n' "$1" "$OPEN_URL"
}
silent_note() {
  [[ -n "$SILENT_URL" ]] || return 0
  printf '  That one works only on this computer. Your BawtHub address,\n  %s, did not answer from here.\n' "$SILENT_URL"
  [[ "$SILENT_URL" != https://* ]] || printf '  A new address can take a while to work, and some routers block names for\n  home addresses. Try it from your phone on the same Wi-Fi.\n'
}

# An address that was asked for and not set up, kept so that every later
# summary can say so and offer it again: its short name (may be empty), why,
# and the HTTPS address in use instead. Once that changes, by any route, this
# is over.
refused_file() { printf '%s' "$DIR/deploy/.lan-name.refused"; }
save_refused() { # $1 = short name, $2 = why, $3 = the address in use
  REFUSED="${1:-?}"; REFUSED_WHY="$(printf '%s' "$2" | tr -d '[:cntrl:]')"
  (umask 077; printf '%s\n%s\n%s\n' "$REFUSED" "$REFUSED_WHY" "${3:-}" > "$(refused_file)") 2>> "${LOG_FILE:-/dev/null}" || true
}
# Sets REFUSED (? when no name was picked) and REFUSED_WHY; false when there is none.
refused_address() {
  local file domain=""
  file="$(refused_file)"; REFUSED=""; REFUSED_WHY=""
  [[ -f "$file" && ! -L "$file" ]] || return 1
  { IFS= read -r REFUSED; IFS= read -r REFUSED_WHY; IFS= read -r domain; } < "$file" || true
  if [[ "$(manifest_value HTTPS_DOMAIN)" != "$domain" ]] || { [[ "$REFUSED" != '?' ]] && ! lan_label_valid "$REFUSED"; }; then
    rm -f -- "$file"; REFUSED=""; REFUSED_WHY=""
    return 1
  fi
}
refused_note() {
  local env_file="${env_file:-${TENANT_ENV:-$DIR/deploy/tenant.env}}" # unset for `open`
  [[ -n "$REFUSED" ]] || return 0
  if [[ "$REFUSED" == '?' ]]; then printf '\n  The free HTTPS address was not set up.\n'
  else printf '\n  The address you asked for, "%s", was not set up.\n' "$REFUSED"; fi
  printf '  %s\n' "$(say_times "$REFUSED_WHY")"
  if (( TTY_AVAILABLE )); then printf '  To try again, run the install line again and choose:\n  %s\n' "$(retry_choice)"
  else printf '  To try again, run: %s\n' "$(configure_command --retry-address)"; fi
  [[ -n "$(manifest_value HTTPS_DOMAIN)" ]] || printf "  Until then, you can't use the microphone or passkeys in BawtHub on other devices.\n"
}
retry_choice() { printf 'Try the %s again' "$( [[ "$REFUSED" == '?' ]] && printf 'free HTTPS address' || printf 'address "%s"' "$REFUSED")"; }
# configure --retry-address: the same name again, or another one.
ask_refused() {
  local domain
  refused_address || die "There is no address to try again. To set one up, run: $(configure_command --managed-https)"
  [[ "$REFUSED" != '?' ]] || return 0
  LAN_LABEL="$REFUSED"
  (( TTY_AVAILABLE )) && [[ "${BAWTHUB_NONINTERACTIVE:-0}" != 1 ]] || return 0
  printf '\n  Press Enter to try "%s" again, or type another name.\n' "$REFUSED" >&3
  while :; do
    ask "Name [$REFUSED]: "
    LAN_LABEL="$(printf '%s' "${REPLY:-$REFUSED}" | tr '[:upper:]' '[:lower:]')"; LAN_LABEL="${LAN_LABEL%%.*}"
    ! lan_label_valid "$LAN_LABEL" || break
    printf '  Use 3 to 30 letters, digits or single hyphens, starting with a letter.\n' >&3
  done
  domain="$(manifest_value HTTPS_DOMAIN)"
  save_refused "$LAN_LABEL" "$REFUSED_WHY" "$domain"
}

# The setup link signs in the first owner: show it on the terminal only, never
# in output that may be saved.
show_setup_link() { # $1 = link, $2 = code
  printf '\n  Finish owner setup: %s\n  One-time setup code: %s\n' "$1" "$2" >&3
}

# Open a link in the browser of whoever is at this computer. False when there
# is no screen, nobody to ask, or no browser; that is never an error.
open_in_browser() {
  local system32=/mnt/c/Windows/System32
  (( TTY_AVAILABLE )) && [[ "${BAWTHUB_NONINTERACTIVE:-0}" != 1 && "${BAWTHUB_NO_BROWSER:-0}" != 1 ]] || return 1
  if [[ "$(uname -s)" == Darwin ]]; then
    open "$1" >/dev/null 2>&1
  elif [[ -n "${WSL_INTEROP:-}" && -x "$system32/rundll32.exe" ]]; then
    # Linux inside Windows: the Windows browser. From an administrator window it
    # would run as administrator (high integrity, S-1-16-12288), so leave it.
    # Through WSL's /init, for the reason given in device_id.
    case "$(/init "$system32/whoami.exe" "$system32/whoami.exe" /groups 2>/dev/null </dev/null)" in ''|*S-1-16-12288*|*S-1-16-16384*) return 1 ;; esac
    (cd "$system32" && timeout 20 /init "$system32/rundll32.exe" "$system32/rundll32.exe" url.dll,FileProtocolHandler "$1") </dev/null >/dev/null 2>&1
  elif [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]] && command -v xdg-open >/dev/null; then
    # It can stay until the browser closes, so don't wait for it. The terminal
    # may close as soon as this script ends; the hang-up must not reach it.
    trap '' HUP
    xdg-open "$1" </dev/null >/dev/null 2>&1 3>&- &
    trap - HUP
  else
    return 1
  fi
}

# install.sh open: the address, the setup link while there is no owner account,
# and the browser. --facts prints what install.ps1 needs, without the code;
# --link prints only the link.
open_bawthub() {
  local again="run the install line again" see="" try
  [[ "$DIR" == /* ]] || DIR="$PWD/$DIR"
  look_at_install 4>&1
  if [[ "$OPEN_PRINT" == facts ]]; then
    printf 'STATE=%s\nADDRESS=%s\nSETUP=%s\nRETRY=%s\n' "$INSTALL_STATE" "$OPEN_URL" \
      "$( [[ -z "$SETUP_CODE" ]] || printf needed)" "$( [[ -z "$REFUSED" ]] || retry_choice)"
    return 0
  fi
  if [[ "$INSTALL_STATE" == stopped && -z "$OPEN_PRINT" ]]; then
    printf '\n  BawtHub is stopped. Starting it...\n'
    BAWTHUB_DIR="$DIR" bash "$DIR/deploy/bh" start || die "BawtHub could not start. See what stopped it with: bh status"
    for (( try = 0; try < 60; try++ )); do
      ! curl --noproxy '*' -fsS --max-time 2 "http://localhost:$OPEN_PORT/api/health" >/dev/null 2>&1 || break
      sleep 2
    done
    look_at_install
  fi
  case "$INSTALL_STATE" in
    none) die "BawtHub is not installed in $DIR. To install it, $again." ;;
    unfinished) die "The BawtHub install in $DIR did not finish. To finish it, $again." ;;
    removed) die "BawtHub was removed from this computer; its data and settings are still in $DIR. To install it again, $again." ;;
    no-docker) die "Docker is not running, so BawtHub is not either. Start Docker, then try again." ;;
    stopped) die "BawtHub is stopped. Start it with: bh start" ;;
  esac
  # Nothing to open while nothing answers.
  if [[ "$OPEN_PRINT" == link ]]; then nothing_answered || printf '%s\n' "$OPEN_LINK"; return 0; fi
  # An install from before `bh open` existed still has the older bh.
  ! grep -qE '^[[:space:]]*open\)' "$DIR/deploy/bh" 2>/dev/null || see='bh open'
  if nothing_answered; then
    if [[ "$see" == 'bh open' ]]; then nothing_answered_note 'run bh open'; else nothing_answered_note "$again"; fi
    refused_note
    printf '\n'
    return 0
  fi
  refused_note
  printf '\n  Open: %s\n' "$OPEN_URL"
  silent_note
  if [[ -n "$SETUP_CODE" ]]; then
    printf "  Owner setup isn't finished.\n"
    if (( TTY_AVAILABLE )); then show_setup_link "$OPEN_LINK" "$SETUP_CODE"
    elif [[ "$see" == 'bh open' ]]; then printf '  To finish it, run this in a terminal: bh open\n'
    else printf '  To finish it, run the install line again in a terminal.\n'; fi
  fi
  ! open_in_browser "$OPEN_LINK" || printf '\n  Opening it in your browser.\n'
  if [[ "$see" == 'bh open' ]]; then printf '  To see this again: bh open\n\n'
  else printf '  To see this again, run the install line again.\n\n'; fi
}

# The menu for a computer that already has BawtHub in $DIR. Sets ACTION, or
# returns 1 to quit.
existing_menu() {
  local repair="Update or repair" choice i
  local -a names=() actions=()
  look_at_install
  case "$INSTALL_STATE" in
    running)
      actions=(open)
      if [[ -n "$SETUP_CODE" ]]; then
        names=("Finish setup")
        printf "  BawtHub is installed and running, but owner setup isn't finished.\n" >&3
      else
        names=("Open BawtHub")
        printf '  BawtHub is already installed on this computer, and running.\n' >&3
      fi ;;
    stopped)
      names=("Start BawtHub and open it"); actions=(open)
      printf '  BawtHub is already installed on this computer, but it is stopped.\n' >&3 ;;
    unfinished)
      repair="Finish the install"
      printf '  An earlier BawtHub install on this computer did not finish.\n' >&3 ;;
    removed)
      repair="Install it again"
      printf '  BawtHub was removed from this computer. Its data and settings are still here.\n' >&3 ;;
    *) printf '  BawtHub is already installed on this computer, but Docker is not running.\n' >&3 ;;
  esac
  [[ -z "$OPEN_URL" ]] || printf '  Address: %s\n' "$OPEN_URL" >&3
  if [[ -n "$REFUSED" && ( "$INSTALL_STATE" == running || "$INSTALL_STATE" == stopped ) ]]; then
    names+=("$(retry_choice)"); actions+=(retry)
  fi
  names+=("$repair" "Change settings" Uninstall "Help another computer" Quit); actions+=(install configure uninstall help-another quit)
  printf '\n' >&3
  for i in "${!names[@]}"; do printf '  %s) %s\n' $((i + 1)) "${names[i]}" >&3; done
  printf '\n' >&3
  ask 'Choose [1]: '
  choice="${REPLY:-1}"
  [[ "$choice" != [qQ] ]] || return 1
  [[ "$choice" =~ ^[1-9]$ ]] && (( choice <= ${#names[@]} )) || die "Choose 1 to ${#names[@]}."
  ACTION="${actions[choice - 1]}"
  case "$ACTION" in
    quit) return 1 ;;
    retry) ACTION=configure; RETRY_ADDRESS=1; MANAGED_HTTPS=1 ;;
  esac
}

# Parse the whole program before running it: prompts never consume curl|bash.
main() {
  local explicit=0 option value self item handoff
  local -a original=("$@")
  MANAGED_HTTPS=0
  TTY_AVAILABLE=0
  if [[ "${1:-}" == --help || "${1:-}" == -h ]]; then usage; return 0; fi
  if (( $# )); then ACTION="$1"; explicit=1; shift; fi
  case "$ACTION" in install|update|configure|uninstall|open|help-another) ;; *) usage >&2; die "Unknown action: $ACTION" ;; esac
  while (( $# )); do
    option="$1"; shift
    case "$option" in
      --help|-h) usage; return 0 ;;
      --wipe) WIPE=1; continue ;;
      --lose-backup-keys) LOSE_BACKUP_KEYS=1; continue ;;
      --core-only) CORE_ONLY=1; continue ;;
      --allow-older) ALLOW_OLDER=1; continue ;;
      --cli-only) CLI_ONLY=1; continue ;;
      --facts|--link)
        [[ "$ACTION" == open ]] || die "$option is only for open."
        OPEN_PRINT="${option#--}"; continue ;;
      --managed-https) MANAGED_HTTPS=1; continue ;;
      --retry-address)
        [[ "$ACTION" == configure ]] || die "$option is only for configure."
        RETRY_ADDRESS=1; MANAGED_HTTPS=1; continue ;;
      --no-managed-https) NO_MANAGED_HTTPS=1; continue ;;
      --confirm|--voice|--microphone|--gpu|--agent-tools|--bot-inspection|--host-access|--tenant-name|--port|--service-port|--mcp-port|--preview-port|--lan-address|--access|--bot-pack|--https-domain|--https-dns|--https-port|--https-credentials|--name)
        (( $# )) || die "$option needs a value."
        value="$1"; shift ;;
      *) die "Unknown option: $option (see --help)." ;;
    esac
    case "$option" in
      --confirm) CONFIRM="$value" ;;
      --bot-pack) BOT_PACK="$value" ;;
      --name)
        LAN_LABEL="$(printf '%s' "${value%%.*}" | tr '[:upper:]' '[:lower:]')"
        lan_label_valid "$LAN_LABEL" || die "A name is 3 to 30 lowercase letters, digits or single hyphens, starting with a letter." ;;
      --voice) SETTINGS+=("VOICE=$value") ;;
      --microphone) SETTINGS+=("MICROPHONE=$value") ;;
      --gpu)
        case "$value" in on) value=1 ;; off) value=0 ;; esac
        SETTINGS+=("GPU=$value") ;;
      --agent-tools)
        case "$value" in on) value=1 ;; off) value=0 ;; esac
        SETTINGS+=("AGENT_TOOLS=$value") ;;
      --bot-inspection)
        case "$value" in on) value=1 ;; off) value=0 ;; esac
        SETTINGS+=("BOT_INSPECTION=$value") ;;
      --host-access)
        case "$value" in on) value=1 ;; off) value=0 ;; esac
        SETTINGS+=("HOST_ACCESS=$value") ;;
      --tenant-name)
        [[ "$ACTION" == install ]] || die "--tenant-name is only for a first install; an existing project cannot be renamed."
        SETTINGS+=("TENANT_NAME=$value") ;;
      --port) SETTINGS+=("FRONTEND_PORT=$value") ;;
      --service-port) SETTINGS+=("SERVICE_PORT=$value") ;;
      --mcp-port) SETTINGS+=("MCP_PORT=$value") ;;
      --preview-port) SETTINGS+=("HOUSE_PREVIEW_PORT_BASE=$value") ;;
      --lan-address) SETTINGS+=("FRONTEND_HOST=$value") ;;
      --access) SETTINGS+=("ACCESS=$value") ;;
      --https-domain|--https-dns|--https-port|--https-credentials)
        [[ "$ACTION" == configure || ( "$ACTION" == install && "$option" == --https-port ) ]] || \
          die "$option is for configure: install first, then turn on HTTPS with Change settings."
        case "$option" in
          --https-domain) SETTINGS+=("HTTPS_DOMAIN=$(printf '%s' "$value" | tr '[:upper:]' '[:lower:]')") ;;
          --https-dns) SETTINGS+=("HTTPS_DNS_PROVIDER=$(https_hook "$value")") ;;
          --https-port) SETTINGS+=("HTTPS_PORT=$value") ;;
          --https-credentials) SETTINGS+=("HTTPS_CREDENTIALS=$value") ;;
        esac ;;
    esac
  done
  # Opening a controlling terminal works even with a piped launcher stdin.
  if { exec 3<>/dev/tty; } 2>/dev/null; then TTY_AVAILABLE=1; fi
  if [[ "$ACTION" == open ]]; then open_bawthub; return 0; fi
  if [[ "$ACTION" == help-another ]]; then help_another; fi
  # The downloading copy already showed the banner and menu; keep its choice.
  handoff="${BAWTHUB_MENU_ACTION:-}"
  unset BAWTHUB_MENU_ACTION
  if (( ! explicit && TTY_AVAILABLE )) && [[ "$handoff" == install && "${BAWTHUB_NONINTERACTIVE:-0}" != 1 ]]; then
    INTERACTIVE=1
    ACTION=install
  fi
  # An explicit "install" (install.ps1 runs one) skips only the menu: a first
  # install in a terminal still asks the first-install questions. Installs with
  # no terminal, or with BAWTHUB_NONINTERACTIVE=1, ask nothing.
  if (( explicit && TTY_AVAILABLE && ! CLI_ONLY )) && [[ "$ACTION" == install && "${BAWTHUB_NONINTERACTIVE:-0}" != 1 ]] &&
    [[ ! -f "${TENANT_ENV:-${DIR%/}/deploy/tenant.env}" ]]; then
    INTERACTIVE=1
  fi
  # "configure" with nothing to change asks, like Change settings in the menu.
  if (( ${#original[@]} == 1 && TTY_AVAILABLE )) && [[ "$ACTION" == configure && "${BAWTHUB_NONINTERACTIVE:-0}" != 1 ]]; then
    INTERACTIVE=1
  fi
  [[ -n "$handoff" ]] || header
  if (( ! explicit && TTY_AVAILABLE && ! INTERACTIVE )) && [[ "${BAWTHUB_NONINTERACTIVE:-0}" != 1 ]]; then
    INTERACTIVE=1
    if [[ -f "${TENANT_ENV:-${DIR%/}/deploy/tenant.env}" ]]; then
      existing_menu || return 0
      if [[ "$ACTION" == open ]]; then open_bawthub; return 0; fi
    elif cli_connected || cli_recorded; then
      # A CLI-only install: there are no services here to set up or change.
      printf '  1) Update the bh command\n  2) Connect bh to another BawtHub\n  3) Uninstall the bh command\n  4) Install BawtHub on this computer\n  5) Quit\n  6) Help another computer\n\n' >&3
      ask 'Choose [1]: '
      CLI_ONLY=1
      case "${REPLY:-1}" in
        1) ACTION=update ;; 3) ACTION=uninstall ;; 5|q|Q) return 0 ;;
        2) exec 3>&-; BAWTHUB_DIR="$DIR" exec bash "$DIR/deploy/bh" connect ;;
        # The full install upgrades this CLI-only checkout in place.
        4) ACTION=install; CLI_ONLY=0 ;;
        6) ACTION=help-another; CLI_ONLY=0 ;;
        *) die "Choose 1 to 6." ;;
      esac
    else
      printf '  1) Install\n  2) Change settings\n  3) Uninstall\n  4) Quit\n' >&3
      printf '  5) Only the bh command, for a BawtHub running on another computer\n' >&3
      printf '  6) Help another computer: run code tests for the BawtHub there\n\n' >&3
      ask 'Choose [1]: '
      case "${REPLY:-1}" in
        1) ACTION=install ;; 2) ACTION=configure ;; 3) ACTION=uninstall ;; 4|q|Q) return 0 ;;
        5) ACTION=install; CLI_ONLY=1 ;;
        6) ACTION=help-another ;;
        *) die "Choose 1 to 6." ;;
      esac
    fi
    if [[ "$ACTION" == help-another ]]; then help_another; fi
  fi
  if (( CLI_ONLY )); then
    cli_only "${original[@]+"${original[@]}"}"
    return 0
  fi
  (( WIPE == 0 )) || [[ "$ACTION" == uninstall ]] || die "--wipe is only for uninstall."
  (( LOSE_BACKUP_KEYS == 0 )) || [[ "$ACTION" == uninstall ]] || die "--lose-backup-keys is only for uninstall."
  (( ALLOW_OLDER == 0 )) || [[ "$ACTION" == install || "$ACTION" == update ]] || die "--allow-older is only for install or update."
  (( CORE_ONLY == 0 )) || [[ "$ACTION" == install ]] || die "--core-only is only for install."
  (( MANAGED_HTTPS == 0 )) || [[ "$ACTION" == install || "$ACTION" == configure ]] || die "--managed-https requires install or configure."
  (( ! (MANAGED_HTTPS && NO_MANAGED_HTTPS) )) || die "Choose --managed-https or --no-managed-https, not both."
  (( NO_MANAGED_HTTPS == 0 )) || [[ "$ACTION" == install ]] || die "--no-managed-https is only for install."
  if [[ -n "$LAN_LABEL" ]]; then
    [[ "$ACTION" == install || "$ACTION" == configure ]] || die "--name is for install or configure."
    (( ! NO_MANAGED_HTTPS )) || die "--name picks the free HTTPS name; it can't be used with --no-managed-https."
    # On an existing installation, --name renames its free HTTPS name.
    [[ "$ACTION" != configure ]] || MANAGED_HTTPS=1
  fi
  if [[ "$ACTION" == install ]] && (( ! MANAGED_HTTPS )); then
    for item in ${SETTINGS[@]+"${SETTINGS[@]}"}; do
      [[ "${item%%=*}" != HTTPS_PORT ]] || die "On install, --https-port requires --managed-https."
    done
  fi
  if [[ -n "$BOT_PACK" ]]; then
    [[ "$ACTION" == install || "$ACTION" == update ]] || die "--bot-pack is only for install or update."
    [[ -f "$BOT_PACK" && -r "$BOT_PACK" ]] || die "Cannot read the bot pack $BOT_PACK."
  fi
  (( ${#SETTINGS[@]} == 0 )) || [[ "$ACTION" == install || "$ACTION" == configure ]] || die "Setting options require a first install or configure."
  if [[ "$ACTION" == install ]]; then
    for item in ${SETTINGS[@]+"${SETTINGS[@]}"}; do
      validate_setting "${item%%=*}" "${item#*=}" || die "Unsupported setting: ${item%%=*}. See --help."
    done
  fi
  [[ "$DIR" == /* ]] || DIR="$PWD/$DIR"
  DIR="${DIR%/}"
  # A bundle's own install.sh sits beside its release files. Piped installs
  # (curl | bash) have no script file, so they never match.
  if [[ -z "$BUNDLE" && -f "${BASH_SOURCE[0]:-}" ]]; then
    self="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    [[ ! -f "$self/release.txt" || ! -f "$self/source.tar" || ! -f "$self/SHA256SUMS" ]] || BUNDLE="$self"
  fi
  # Only install/update read the bundle; settings and uninstall use what is installed.
  [[ "$ACTION" == install || "$ACTION" == update ]] || BUNDLE=""
  # The installed copy of a signed release is not stamped: an update without a
  # folder fetches the latest release from the signer it was installed from.
  if [[ "$ACTION" == update && -z "$BUNDLE" && -z "$RELEASE_SIGNER" && ! -d "$DIR/.git" && -f "$DIR/.bawthub-release" ]]; then
    RELEASE_SIGNER="$(sed -n 's/^RELEASE_SIGNER=//p' "$DIR/.bawthub-release" | head -n 1)"
    RELEASE_TAG=""
  fi
  [[ "$ACTION" == uninstall ]] || stay_awake
  # A signed installer without its folder fetches and verifies its release first.
  [[ -z "$RELEASE_SIGNER" || -n "$BUNDLE" || ( "$ACTION" != install && "$ACTION" != update ) ]] \
    || run_release_from_github ${original[@]+"${original[@]}"}
  log "Checking this computer..."
  preflight
  mkdir -p "$HOME/.local/state/bawthub"
  LOG_FILE="$HOME/.local/state/bawthub/install-$(date +%Y%m%d-%H%M%S)-$$.log"
  (umask 077; : > "$LOG_FILE")
  detail "BawtHub installer: $ACTION in $DIR started $(date '+%Y-%m-%d %H:%M:%S %z')"
  TEMP_DIR="$(mktemp -d)"
  private_access
  env_file="${TENANT_ENV:-$DIR/deploy/tenant.env}"
  case "$ACTION" in
    install|update)
      UPDATE_PLAN=""; REFRESH_OFF=(); UPDATE_BLOCKED=0
      recover_source
      check_identity_proxy
      [[ -z "$BUNDLE" ]] || bundle_verify
      prepare_source
      prepare_manifest
      # Before the services start, so bh exists even when they fail to come up.
      install_cli
      [[ -z "$BUNDLE" || -n "${BUNDLE_ONLINE:-}" ]] || start_bundle_registry
      if choose_update; then
        apply_update
      else
        # An update that is not applied leaves the release you had.
        if [[ -s "$UPDATE_PLAN" ]] || (( UPDATE_BLOCKED )); then
          undo_source || die "Could not put the previous release's files back in $DIR."
        else
          keep_source
        fi
        # Saved pins of turned-off parts change only on an explicit update.
        [[ "$ACTION" != update ]] || refresh_off_pins
        first_up
      fi
      rm -f "$DIR/deploy/.first-install-pending"
      refresh_managed_https
      import_bot_pack
      refresh_windows_side
      free_wsl_cache
      finish ;;
    configure) recover_source; configure ;;
    uninstall) uninstall ;;
  esac
}

# An install whose own proxy signs people in needs the proxy's shared secret
# from this release on (TASK-3986). Without it everyone would be signed out, so
# stop while the running version and its files are still untouched.
check_identity_proxy() {
  local secret
  [[ -f "$env_file" && "$(manifest_value BAWTHUB_IDENTITY_HEADERS)" == trusted ]] || return 0
  secret="$(manifest_value BAWTHUB_IDENTITY_PROXY_SECRET)"
  (( ${#secret} < 32 )) || return 0
  die "Your own sign-in proxy signs people in here, and this version needs a secret shared with it. Without one, everyone would be signed out.
  1. Make a secret: openssl rand -hex 32
  2. In your proxy, set the request header X-BawtHub-Proxy-Secret to it on every /api/ request it has signed in (WebSockets too).
  3. Add BAWTHUB_IDENTITY_PROXY_SECRET=<the secret> to $env_file
     If your proxy names the person in a header other than X-Forwarded-Email, also add BAWTHUB_IDENTITY_HEADER=<that header>.
  Then run the update again. Nothing was changed; your current version keeps running."
}

put_setting() {
  local key="$1" value="$2" tmp="$env_file.install-$$"
  # Keys and values have already passed the fixed option allowlist.
  (umask 077; awk -v key="$key" -v value="$value" '
    $0 ~ "^" key "=" {if (!found++) print key "=" value; next}
    {print}
    END {if (!found) print key "=" value}
  ' "$env_file" > "$tmp")
  mv -f "$tmp" "$env_file"
}

set_microphone() {
  local pin tmp="$env_file.install-$$"
  pin="$(manifest_value CPU_STT_IMAGE_REF)"
  [[ -n "$pin" ]] || pin="$(sed -n 's/^#CPU_STT_IMAGE_REF=//p' "$env_file" | tail -n 1)"
  [[ -n "$pin" ]] || pin="$(sed -n 's/^CPU_STT_IMAGE_REF=//p' "$DIR/deploy/tenant.env.example" | tail -n 1)"
  [[ -n "$pin" || "$1" == off ]] || die "This release has no microphone image. Restore $env_file.before-settings and use a release with CPU speech input."
  # Comment the pin out rather than discard it: re-enabling keeps custom pins.
  (umask 077; awk -v pin="$pin" -v enabled="$1" '
    /^#?CPU_STT_IMAGE_REF=/ {next}
    {print}
    END {if (pin != "") print (enabled == "on" ? "" : "#") "CPU_STT_IMAGE_REF=" pin}
  ' "$env_file" > "$tmp")
  mv -f "$tmp" "$env_file"
}

# ── Built-in HTTPS (bootstrap's docker-compose.https.yml) ─────────────────
# The acme.sh DNS hook for a DNS host's friendly name; hooks pass through.
https_hook() {
  case "$1" in
    cloudflare) printf dns_cf ;;
    porkbun) printf dns_porkbun ;;
    route53|aws) printf dns_aws ;;
    *) printf '%s' "$1" ;;
  esac
}

# The port a managed name gets when none is saved or requested: 443 (an
# address with no port) where Docker can publish it and nothing else holds it,
# otherwise 8443. Docker Desktop publishes ports below 1024 to the network only
# with a setting the installer can't read, and rootless Docker only when the
# kernel allows unprivileged low ports, so those keep 8443.
managed_default_port() {
  local start
  if [[ "$(uname -s)" != Linux ]]; then printf 8443; return; fi
  if docker info --format '{{.SecurityOptions}}' 2>/dev/null | grep -q rootless; then
    start="$(cat /proc/sys/net/ipv4/ip_unprivileged_port_start 2>/dev/null)" || start=1024
    [[ "$start" =~ ^[0-9]+$ ]] && (( start <= 443 )) || { printf 8443; return; }
  fi
  read_listeners
  if port_taken 443; then printf 8443; else printf 443; fi
}

# TASK-3851: a configure command that runs as written. A one-line install leaves
# no install.sh in the folder the person typed it in, only the installed copy.
configure_command() {
  printf 'bash "%s/deploy/install.sh" configure %s' "$DIR" "$*"
}

# managed-name.sh's answer in managed_domain, or why not in managed_why. Its
# advice about the published address is shown; the caller words a refusal.
request_managed_name() {
  local out="$TEMP_DIR/managed-name.err" status=0
  managed_why=""
  managed_domain="$(bash "$DIR/deploy/compose/https/managed-name.sh" "$@" 2> "$out")" || status=$?
  detail "$(say_times "$(cat "$out")")"  # a failure shows the end of the log
  if (( status )); then
    managed_why="$(tail -n 1 "$out" | sed 's/^managed HTTPS: //')"
    sed '$d' "$out" > "$out.advice"
  else
    cp "$out" "$out.advice"
  fi
  [[ -n "${managed_advised:-}" ]] || cat "$out.advice" >&2
  managed_advised=1
  return "$status"
}

# Who gives out the free name and what they get, shown once, before anything is
# sent. Keep it true to services/lan-names and docs/INSTALL.md.
name_service_notice() {
  local host out=2
  (( ! NAME_NOTICE_SHOWN )) || return 0
  NAME_NOTICE_SHOWN=1
  (( ! INTERACTIVE )) || out=3
  host="${LAN_NAME_API#*://}"; host="${host%%/*}"
  {
    printf '\n  The free HTTPS address uses a service outside this computer\n\n'
    if [[ "$host" == names.bawthub.net ]]; then
      printf '  BawtHub runs it on Cloudflare, at %s. It gives this computer\n  a name such as hub.bawthub.net.\n' "$host"
    else
      printf '  This install is set to use the name service at %s.\n' "$host"
    fi
    printf '  Your chats, files and calls do not go through it.\n\n'
    printf '  It sees: the name, this computer'"'"'s address on your network, your\n  internet address, and a code made from this computer'"'"'s ID. BawtHub checks\n  in with it every 5 minutes.\n'
    if [[ "$host" == names.bawthub.net ]]; then
      printf '  It keeps: the name, the network address, your country, when it was last\n  in touch, and hashes of the code and your internet address.\n'
    fi
    printf '  Anyone can look up: the name and this computer'"'"'s network address. The\n  name also stays in public certificate records for good.\n\n'
    printf '  Without HTTPS, other devices can still open BawtHub in a browser, but\n  can'"'"'t use the microphone, passkeys or notifications. The Android app\n  won'"'"'t connect. You can use your own domain instead.\n'
    printf '\n'
  } >&"$out"
}

# Validate local settings before making a remote enrollment. The name returned
# by the service is then used in the normal configure/passkey preflight.
resolve_managed_https() {
  local item domain paths dir label status=0 managed_why managed_advised=""
  local -a requested=( ${SETTINGS[@]+"${SETTINGS[@]}"} )
  local -a SETTINGS=()
  managed_port="$(manifest_value HTTPS_PORT)"
  [[ -n "$managed_port" ]] || managed_port="${MANAGED_DEFAULT_PORT:-$(managed_default_port)}"
  for item in ${requested[@]+"${requested[@]}"}; do
    case "${item%%=*}" in
      HTTPS_DOMAIN|HTTPS_DNS_PROVIDER|HTTPS_CREDENTIALS)
        die "Choose managed HTTPS or your own domain and credentials, not both." ;;
      HTTPS_PORT) managed_port="${item#*=}" ;;
    esac
    SETTINGS+=("$item")
  done
  domain=managed.invalid
  if [[ "$(manifest_value HTTPS_DNS_PROVIDER)" == dns_bawthub ]]; then
    domain="$(manifest_value HTTPS_DOMAIN)"; domain="${domain:-managed.invalid}"
  fi
  SETTINGS+=("HTTPS_DOMAIN=$domain" "HTTPS_DNS_PROVIDER=dns_bawthub" "HTTPS_PORT=$managed_port")
  check_https_request
  managed_port=$((10#$managed_port))
  paths="$(TENANT_ENV="$env_file" "$DIR/deploy/bootstrap.sh" paths </dev/null 2>> "$LOG_FILE")" || \
    die "Cannot read this installation's settings for managed HTTPS."
  dir="$(sed -n 's/^SECRETS_DIR=//p' <<< "$paths" | tail -n 1)"
  [[ "$dir" == /* ]] || die "Cannot find this installation's secrets path."
  label="$LAN_LABEL"
  # A first enrollment picks a short name; an existing one keeps its name
  # unless --name asks for another.
  if [[ ! -s "$dir/.lan-name" || -z "$(sed -n '3p' "$dir/.lan-name" 2>/dev/null)" ]]; then
    name_service_notice
    [[ -n "$label" ]] || label="$(choose_lan_label)"
  fi
  request_managed_name "$dir/.lan-name" "$LAN_NAME_API" "" "$label" || status=$?
  (( status )) || return 0
  # Turned away for now (75): asking again without the name gets the same answer.
  (( status != 75 )) || die "$managed_why"
  # A picked name lost a race or the service has no friendly names yet: keep
  # the install's own id name, which can be renamed later.
  [[ -n "$label" && -z "$LAN_LABEL" ]] || die "$managed_why"
  request_managed_name "$dir/.lan-name" "$LAN_NAME_API" || die "$managed_why"
  save_refused "$label" "It was not available, so this computer got a longer address." "$managed_domain"
}

# TASK-3220 (same as deploy/compose/https/device-id.sh; install.sh runs standalone): a hash of the OS machine id, so a reinstall on this computer can
# take its name back. Never the raw id, a serial, MAC address or hostname.
device_id() {
  local raw='' reg
  case "$(uname -s)" in
    Linux)
      if grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null; then
        # TASK-4890: erasing BawtHub erases its WSL system and that system's id,
        # so ask Windows for its own. If Windows doesn't answer, send none: the
        # name service then keeps the one it has. Windows programs go through
        # WSL's own /init, on the channel every process here can use: running
        # one directly needs a kernel handler that some PCs don't have.
        for reg in /mnt/*/Windows/System32/reg.exe; do
          raw="$(WSL_INTEROP=/run/WSL/1_interop timeout 10 /init "$reg" "$reg" query 'HKLM\SOFTWARE\Microsoft\Cryptography' /v MachineGuid /reg:64 < /dev/null 2>/dev/null |
            tr -d '\r' | awk '$1 == "MachineGuid" { print tolower($3); exit }')" || raw=
          [[ ! "$raw" =~ ^[0-9a-f-]{36}$ ]] || break
          raw=
        done
      else
        raw="$(cat /etc/machine-id 2>/dev/null || cat /var/lib/dbus/machine-id 2>/dev/null)" || raw=
      fi ;;
    Darwin) raw="$(/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice 2>/dev/null | awk -F'"' '/IOPlatformUUID/ { print $4; exit }')" || raw= ;;
  esac
  [[ -n "$raw" ]] || return 0
  printf 'bawthub-device:v1:%s' "$raw" | openssl dgst -sha256 | awk '{ print $NF }'
}

lan_label_valid() {
  [[ "$1" =~ ^[a-z][a-z0-9-]{1,28}[a-z0-9]$ && "$1" != *--* && "$1" != i-* && "$1" != xn-* ]]
}

# The full name LABEL would get when it is free; nothing when it is taken
# (status 1), the name service can't say (status 2) or it isn't allowed (status 3).
lan_label_free() {
  local reply name
  lan_label_valid "$1" && [[ -n "$LAN_NAME_API" ]] || return 3
  local device; device="$(device_id)"
  # The same computer's earlier install answers "yours" (TASK-3220).
  reply="$(curl -q --proto '=https' --silent --fail --connect-timeout 5 --max-time 10 \
    ${device:+--header "X-BawtHub-Device: $device"} "$LAN_NAME_API/v1/names/$1" 2>> "$LOG_FILE")" || return 2
  [[ "$reply" != *'"reason":"taken"'* ]] || return 1
  [[ "$reply" == *'"available":true'* ]] || return 3
  name="$(printf '%s' "$reply" | sed -n 's/.*"name":"\([a-z0-9.-]*\)".*/\1/p')"
  [[ "$name" == "$1".* ]] || return 1
  printf '%s\n' "$name"
}

# Two words and a number, e.g. amber-otter-42.
random_lan_label() {
  local -a first=(amber brave calm cedar clever coral cosmic dawn ember fern golden happy hazel jade lucky maple misty noble ocean quiet rapid silver sunny swift tidy velvet violet witty)
  local -a second=(badger beacon comet falcon fox harbor heron koala lark lynx meadow otter owl panda pine puffin raven river robin sparrow star tiger trail valley willow wolf wren)
  printf '%s-%s-%s\n' "${first[RANDOM % ${#first[@]}]}" "${second[RANDOM % ${#second[@]}]}" "$((RANDOM % 90 + 10))"
}

# The label a first enrollment claims (empty keeps the long id name). Asked
# interactively, where the suggestion is sent to the name service only once the
# person accepts it. The name is public for good, so never suggest a personal one.
choose_lan_label() {
  local suggestion="" name="" tries port="" status
  (( ! INTERACTIVE )) || suggestion="$(random_lan_label)"
  for tries in 1 2 3 4 5; do
    [[ -z "$suggestion" ]] || break
    suggestion="$(random_lan_label)"
    name="$(lan_label_free "$suggestion")" || suggestion=""
  done
  # The name service is unreachable or has no friendly names: keep the id name.
  [[ -n "$suggestion" ]] || return 0
  (( INTERACTIVE )) || { printf '%s\n' "$suggestion"; return 0; }
  printf '\n  Choose the address for this computer. Phones and other computers on\n  your Wi-Fi open BawtHub there, so pick something short to type.\n  The name becomes public, so leave out anything private.\n' >&3
  # The caller (resolve_managed_https) has already settled the port.
  [[ "${managed_port:-443}" == 443 ]] || port=":$managed_port"
  printf '  Press Enter to use %s, or type another name.\n' "$suggestion" >&3
  while :; do
    ask "Name [$suggestion]: "
    REPLY="$(printf '%s' "${REPLY:-$suggestion}" | tr '[:upper:]' '[:lower:]')"; REPLY="${REPLY%%.*}"
    if ! lan_label_valid "$REPLY"; then
      printf '  Use 3 to 30 letters, digits or single hyphens, starting with a letter.\n' >&3
      continue
    fi
    status=0
    name="$(lan_label_free "$REPLY")" || status=$?
    case "$status" in
      1) printf '  %s is taken; try another name.\n' "$REPLY" >&3 ;;
      3) printf '  %s isn'"'"'t allowed as a name; try another.\n' "$REPLY" >&3 ;;
      *)
        # 2: it can't check names now; the enrollment itself decides.
        [[ -z "$name" ]] || printf '  Setting up https://%s%s\n' "$name" "$port" >&3
        printf '%s\n' "$REPLY"
        return 0 ;;
    esac
  done
}

# Whether a first install with no domain of its own should offer a free name, so
# phones and computers on the Wi-Fi get the microphone and passkeys.
managed_https_offered() {
  # Install takes no --https-domain; an own domain is set later with configure.
  (( ! NO_MANAGED_HTTPS )) && [[ -n "$LAN_NAME_API" ]] || return 1
  [[ -z "$(manifest_value HTTPS_DOMAIN)" ]] || return 1
  case "$(uname -s)" in
    Darwin) return 0 ;;
    Linux)
      # Under WSL only mirrored networking puts the PC's Wi-Fi address on the
      # default route (NAT gives a virtual one). install.ps1 passes the Windows
      # address as BAWTHUB_LAN_ADDRESS; offer the name only when they match.
      if grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null; then
        local wsl_ip
        wsl_ip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk 'NR == 1 { for (i = 1; i < NF; i++) if ($i == "src") { print $(i + 1); exit } }')" || wsl_ip=""
        if [[ -z "${BAWTHUB_LAN_ADDRESS:-}" || "$wsl_ip" != "$BAWTHUB_LAN_ADDRESS" ]]; then
          MANAGED_NOTE="No free HTTPS name: Linux here sees ${wsl_ip:-no address}, not this PC's Wi-Fi address${BAWTHUB_LAN_ADDRESS:+ ($BAWTHUB_LAN_ADDRESS)}. Turn on mirrored WSL networking (networkingMode=mirrored in %UserProfile%\\.wslconfig, then wsl --shutdown), then run: $(configure_command --managed-https)"
          return 1
        fi
      fi
      return 0 ;;
  esac
  return 1
}

# The offered name is best effort: a refusal (the service is full, closed or
# unreachable, or the HTTPS port is taken) leaves HTTPS off and says why.
try_managed_https() {
  local result="$TEMP_DIR/managed-https" pid status=0 reason="" wanted=""
  rm -f "$result" "$result.why"
  # Run apart (not in an if/|| list, which would turn off errexit inside).
  (
    trap - ERR
    # The name is resolve_managed_https's: the one asked for, or empty.
    die() { printf '%s\n%s\n' "${label:-}" "$*" > "$result.why"; exit 1; }
    resolve_managed_https
    printf '%s\n%s\n' "$managed_domain" "$managed_port" > "$result"
  ) &
  pid=$!
  wait "$pid" || status=$?
  if (( status == 0 )) && [[ -s "$result" ]]; then
    { IFS= read -r managed_domain; IFS= read -r managed_port; } < "$result"
    MANAGED_HTTPS=1
    MANAGED_DEFAULT=1
    put_setting HTTPS_DOMAIN "$managed_domain"
    put_setting HTTPS_DNS_PROVIDER dns_bawthub
    put_setting HTTPS_PORT "$managed_port"
    return 0
  fi
  { IFS= read -r wanted; IFS= read -r reason; } < "$result.why" || true
  detail "Free HTTPS name skipped: $(say_times "${reason:-status $status}")"
  # The full reason is printed with the final summary, now and on every open.
  save_refused "$wanted" "${reason:-The name service did not answer.} (Tried @$(date +%s).)"
  step_note "No free HTTPS name this time; continuing without it"
}

# One scoped DELETE to the name service, with the credential in identity file $1:
# /v1/installs/:id$2. 404 means the service no longer has the install.
managed_name_delete() {
  local api bearer id status
  [[ -f "$1" && ! -L "$1" ]] || return 0
  { IFS= read -r api && IFS= read -r bearer; } < "$1" || return 0
  [[ "$api" =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$ && "$bearer" =~ ^[a-f0-9]{64}$ ]] || {
    detail "Free HTTPS name: identity file is not valid"; return 1; }
  id="i-$(printf 'bawthub-lan-name:v1:%s' "$bearer" | openssl dgst -sha256 | awk '{ print substr($NF, 1, 32) }')"
  # The bearer goes to curl on stdin, never in an argument list.
  status="$(printf 'header = "Authorization: Bearer %s"\n' "$bearer" | curl -q --config - --proto '=https' \
    --silent --output /dev/null --write-out '%{http_code}' --connect-timeout 5 --max-time 30 \
    --request DELETE "$api/v1/installs/$id${2:-}" 2>> "$LOG_FILE")" || status=000
  detail "Free HTTPS name: DELETE${2:+ $2} answered HTTP $status"
  [[ "$status" == 200 || "$status" == 404 ]]
}

# Gives the free HTTPS name back for good, on a full erase.
retire_managed_name() { managed_name_delete "$1"; }

# Takes a free name that isn't in use out of public DNS, with this computer's
# network address. The name stays this install's: turning it on publishes it
# again. The .off marker stops the refresher; it is written first so a refresh
# already on its way sees it (managed-name.sh), and says "done" only once the
# service confirmed. $2 is the command that tries again; with $3=once, a
# confirmed removal isn't asked for again. An install that never got its name
# still asks (the service may have saved the address before its answer was lost),
# but only a failure is worth a line.
hide_managed_name() {
  local name
  [[ -f "$1" && ! -L "$1" ]] || return 0
  [[ "${3:-}" != once || "$(cat "$1.off" 2>/dev/null)" != "done" ]] || return 0
  name="$(sed -n '3p' "$1")"
  (umask 077; : > "$1.off") 2>> "$LOG_FILE" || true
  if managed_name_delete "$1" /address; then
    printf 'done\n' 2>> "$LOG_FILE" > "$1.off" || true
    [[ -z "$name" ]] ||
      log "$name is off, and this computer's network address is being removed from public DNS. The name is still yours if you turn it on again."
  elif [[ -z "$name" ]]; then
    log "Could not check that this computer's network address is out of public DNS; see $LOG_FILE. To try again, run: $2"
  else
    log "Could not take $name and this computer's network address out of public DNS; see $LOG_FILE. To try again, run: $2"
  fi
}

remove_managed_https_job() {
  local job="$DIR/deploy/compose/https/managed-job.py"
  [[ -f "$job" ]] || return 0
  python3 "$job" remove "$1" >> "$LOG_FILE" 2>&1 || log "Could not remove automatic LAN name refresh; see $LOG_FILE."
}

refresh_managed_https() {
  local paths dir tenant domain once=once
  # The provider stays in the settings when HTTPS is turned off, so an install
  # without one never had a free name.
  [[ -n "${1:-}$(manifest_value HTTPS_DNS_PROVIDER)" ]] || return 0
  tenant="$(manifest_value TENANT_NAME)"; tenant="${tenant:-bawthub}"
  paths="$("$DIR/deploy/bootstrap.sh" paths </dev/null 2>> "$LOG_FILE")" || paths=""
  dir="$(sed -n 's/^SECRETS_DIR=//p' <<< "$paths" | tail -n 1)"
  if [[ "$(manifest_value HTTPS_DNS_PROVIDER)" != dns_bawthub || -z "$(manifest_value HTTPS_DOMAIN)" ]]; then
    [[ "${1:-}" != dns_bawthub ]] || remove_managed_https_job "$tenant"
    # Trying again keeps the setting there is now: off, or your own domain.
    domain="$(manifest_value HTTPS_DOMAIN)"
    [[ " ${SETTINGS[*]-} " != *" HTTPS_DOMAIN="* ]] || once=""
    [[ "$dir" != /* ]] || hide_managed_name "$dir/.lan-name" "$(configure_command --https-domain "${domain:-off}")" "$once"
    return 0
  fi
  # Back on after an uninstall that kept the data: publish now, not at the next refresh.
  if [[ "$dir" == /* && -e "$dir/.lan-name.off" ]]; then
    rm -f "$dir/.lan-name.off"
    bash "$DIR/deploy/compose/https/managed-name.sh" "$dir/.lan-name" "" "$env_file" >> "$LOG_FILE" 2>&1 || true
  fi
  if [[ "$dir" == /* ]] && python3 "$DIR/deploy/compose/https/managed-job.py" enable "$tenant" \
    "$DIR/deploy/compose/https/managed-name.sh" "$dir/.lan-name" "$env_file" >> "$LOG_FILE" 2>&1; then
    return 0
  fi
  log "Automatic LAN address refresh could not start. The current HTTPS name can still work; see $LOG_FILE before changing networks."
}

# On Windows, updates run in here and never touch what the installer left on the
# Windows side: the startup task (an older one lets BawtHub stop at sign-out) and
# the saved install.ps1 that "bh uninstall" runs. Bring both up to this release,
# the uninstaller first, so the new task never sits beside one that can leave it
# behind. The script is too long for a Windows command line, so it goes in as
# base64 on stdin. Changing the task needs an administrator; WSL's own channel
# (1_interop) acts as whoever started this Linux system, normally that task,
# which is one. That channel can refuse a call made from a Linux folder ("Invalid
# argument"), so it is made from a Windows one, and through WSL's /init, for the
# reason given in device_id. A task you removed or turned off is left alone. The
# firewall rule, open to every network up to v0.1.230, is limited to private
# ones, unless Windows calls the current network public: then phones at home would
# lose BawtHub without a word. Then the closing note says so.
# On a PC still busy from the update, Windows can miss WSL's 10-second limit for
# answering a call (UtilAcceptVsock ... 110), so a failed one is tried again;
# doing this twice is harmless. One that ran out its own 90 seconds is not.
# A task that runs with nobody signed in keeps doing so; the closing note of an
# update says what that allows and how to change it.
PORTS_PUBLIC=0
ALWAYS_RUNNING=0
refresh_windows_side() {
  local marker=/etc/bawthub-wsl channel=/run/WSL/1_interop source="$DIR/deploy/install.ps1"
  local powershell=/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe block script size try rc
  [[ -e "$marker" ]] || return 0
  # The release's own copy knows which release it came from. bundle_verify only
  # checked it if SHA256SUMS lists it; a stray one is ignored.
  if [[ -n "$BUNDLE" ]] && grep -qE '^[0-9a-f]{64}  \*?install\.ps1$' "$BUNDLE/SHA256SUMS" 2>/dev/null; then
    source="$BUNDLE/install.ps1"
  fi
  block="$(sed -n '/^# >>> startup-task/,/^# <<< startup-task/p' "$source" 2>/dev/null)" || block=""
  size="$(wc -c < "$source" 2>/dev/null | tr -d ' ')" || size=0
  script="\$ErrorActionPreference = 'Stop'; \$ProgressPreference = 'SilentlyContinue'
$block
\$saved = Join-Path \$env:LOCALAPPDATA 'BawtHub\\bin\\install.ps1'
if (Test-Path \$saved) {
  \$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
  if (\$bytes.Length -ne $size) { throw 'The new uninstaller arrived incomplete.' }
  [IO.File]::WriteAllBytes(\"\$saved.new\", \$bytes)
  Move-Item \"\$saved.new\" \$saved -Force }
try {
  if ((Test-Admin) -and (Get-Command Set-NetFirewallHyperVRule -ErrorAction SilentlyContinue)) {
    \$rule = Get-NetFirewallHyperVRule -Name \$RuleName -ErrorAction SilentlyContinue
    if (\$rule -and -not (Test-FirewallRule \$rule)) {
      if (Test-PublicNetwork) { 'Firewall rule left as it was: Windows treats this network as public.' }
      else { Set-NetFirewallHyperVRule -Name \$RuleName -Profiles \$RuleProfiles; 'Firewall rule limited to private networks.' } } }
} catch { \"Firewall rule left as it was: \$_\" }
\$task = Get-ScheduledTask -TaskName \$TaskName -ErrorAction SilentlyContinue
if (-not \$task -or \$task.State -eq 'Disabled') { exit 0 }
if (Test-AlwaysRunning \$task) { 'Startup task runs with nobody signed in.' }
if (Test-StartupTask \$task) { exit 0 }
Set-StartupTask
Start-ScheduledTask -TaskName \$TaskName"
  if [[ -n "$block" ]] && base64 -w0 "$source" > "$TEMP_DIR/install.ps1.b64"; then
    script="$(printf '%s' "$script" | iconv -t UTF-16LE | base64 -w0)"
    for try in 1 2 3 4 5; do
      rc=0
      (cd "${powershell%/*}" && WSL_INTEROP="$channel" timeout --kill-after=10 90 \
        /init "$powershell" "$powershell" -NoProfile -NonInteractive -EncodedCommand "$script") \
        < "$TEMP_DIR/install.ps1.b64" >> "$LOG_FILE" 2>&1 || rc=$?
      if (( rc == 0 )); then
        ! grep -q '^Firewall rule left as it was: Windows treats' "$LOG_FILE" || PORTS_PUBLIC=1
        ! grep -q '^Startup task runs with nobody signed in' "$LOG_FILE" || ALWAYS_RUNNING=1
        return 0
      fi
      printf 'Windows refresh: try %s ended with %s\n' "$try" "$rc" >> "$LOG_FILE"
      (( rc != 124 && rc != 137 && try < 5 )) || break
      sleep 5
    done
  fi
  log "BawtHub's Windows startup task and uninstaller could not be updated. BawtHub works, but it may stop when you sign out of Windows. To fix that, run the Windows install line again in PowerShell."
}

# Linux keeps every file it has read cached, and WSL never hands that memory
# back to Windows on its own while BawtHub is running (TASK-3673). On the Linux
# system install.ps1 made, a timer drops the cache whenever it is over 2 GB.
WSL_CACHE_UNIT=/etc/systemd/system/bawthub-free-cache
free_wsl_cache() {
  local service timer
  [[ -e /etc/bawthub-wsl ]] || return 0
  # Shared memory counts as "Cached" but can't be dropped, so count file pages.
  service="[Unit]
Description=Give unused file cache back to Windows (BawtHub)

[Service]
Type=oneshot
ExecCondition=/usr/bin/awk '/^(Active|Inactive)[(]file[)]:/ {kb += \$\$2} END {exit (kb <= 2097152)}' /proc/meminfo
ExecStart=/usr/sbin/sysctl -q vm.drop_caches=1"
  timer="[Unit]
Description=Give unused file cache back to Windows every 10 minutes (BawtHub)

[Timer]
OnCalendar=*:0/10

[Install]
WantedBy=timers.target"
  if [[ "$(cat "$WSL_CACHE_UNIT.service" 2>/dev/null)" == "$service" && "$(cat "$WSL_CACHE_UNIT.timer" 2>/dev/null)" == "$timer" ]] && \
    systemctl is-enabled --quiet "${WSL_CACHE_UNIT##*/}.timer" 2>/dev/null && systemctl is-active --quiet "${WSL_CACHE_UNIT##*/}.timer"; then
    return 0
  fi
  # -n: an update started from Settings has no terminal to ask for a password.
  { printf '%s\n' "$service" | sudo -n tee "$WSL_CACHE_UNIT.service" && \
    printf '%s\n' "$timer" | sudo -n tee "$WSL_CACHE_UNIT.timer" && \
    sudo -n systemctl daemon-reload && \
    sudo -n systemctl enable "${WSL_CACHE_UNIT##*/}.timer" && \
    sudo -n systemctl restart "${WSL_CACHE_UNIT##*/}.timer"; } >> "$LOG_FILE" 2>&1 || \
    log "Could not add the timer that gives unused memory back to Windows. BawtHub works, but WSL may hold more memory than it needs. To try again, run the Windows install line again in PowerShell."
}
remove_wsl_cache_timer() {
  [[ -e "$WSL_CACHE_UNIT.timer" || -e "$WSL_CACHE_UNIT.service" ]] || return 0
  { sudo -n systemctl disable --now "${WSL_CACHE_UNIT##*/}.timer" || true
    sudo -n rm -f -- "$WSL_CACHE_UNIT.timer" "$WSL_CACHE_UNIT.service" && sudo -n systemctl daemon-reload; } >> "$LOG_FILE" 2>&1 || \
    log "Could not remove the memory timer; delete $WSL_CACHE_UNIT.timer and $WSL_CACHE_UNIT.service yourself."
}

# A credentials file is KEY=VALUE lines (blank lines and # comments allowed).
https_credentials_ok() {
  local line n=0
  [[ -f "$1" && -r "$1" ]] || return 1
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    [[ "$line" =~ ^[A-Za-z_][A-Za-z0-9_]*=[^[:space:]]+$ ]] || return 1
    n=$((n + 1))
  done < "$1"
  (( n > 0 ))
}

# Where bootstrap reads the DNS credentials (the same rule as bootstrap's).
https_credentials_file() {
  local file paths
  file="$(manifest_value HTTPS_DNS_ENV_FILE)"
  if [[ -z "$file" ]]; then
    paths="$("$DIR/deploy/bootstrap.sh" paths </dev/null 2>> "$LOG_FILE")" || return 1
    file="$(sed -n 's/^SECRETS_DIR=//p' <<< "$paths" | tail -n 1)"
    [[ -n "$file" ]] || return 1
    file="$file/https-dns.env"
  fi
  printf '%s' "$file"
}

CREDENTIALS_REPLACED=""
# Copy the credential lines into place, owner-only; the previous file is kept
# beside it like the manifest's .before-settings copy. Values are never shown.
install_https_credentials() {
  local target tmp
  target="$(https_credentials_file)" || die "Cannot find where this installation keeps its secrets; no DNS credentials saved."
  (umask 077; mkdir -p "$(dirname "$target")")
  tmp="$target.install-$$"
  (umask 077; sed -e 's/\r$//' -e '/^[[:space:]]*$/d' -e '/^#/d' "$1" > "$tmp")
  chmod 600 "$tmp"
  if [[ -f "$target" ]]; then cp -p "$target" "$target.before-settings"; chmod 600 "$target.before-settings"
  else rm -f -- "$target.before-settings"; fi
  mv -f "$tmp" "$target"
  CREDENTIALS_REPLACED="$target"
}
# Settings that did not start take their DNS credentials back out with them.
restore_https_credentials() {
  [[ -n "$CREDENTIALS_REPLACED" ]] || return 0
  if [[ -f "$CREDENTIALS_REPLACED.before-settings" ]]; then cp -p "$CREDENTIALS_REPLACED.before-settings" "$CREDENTIALS_REPLACED"
  else rm -f -- "$CREDENTIALS_REPLACED"; fi
}

# Ask for the DNS host's API keys without echoing them; written owner-only to
# a temporary file that configure then installs.
ask_secret() {
  local got=0
  # Echo goes off before the prompt shows, so a value pasted right away is
  # never echoed either (read -s alone turns it off only once read starts).
  if stty -echo <&3 2>/dev/null; then
    printf '%s' "$1" >&3
    IFS= read -r REPLY <&3 && got=1
    stty echo <&3 2>/dev/null || true
  else
    printf '%s' "$1" >&3
    IFS= read -r -s REPLY <&3 && got=1
  fi
  printf '\n' >&3
  (( got )) || die "No answer received. Reopen a terminal and try again."
}

ask_https() {
  local current provider hook keys key file keep=0 status
  current="$(manifest_value HTTPS_DOMAIN)"
  printf '\n  Secure access (HTTPS): open BawtHub at https://<name> with a free\n  certificate, so passkeys work from other computers. You need a domain\n  whose DNS host has an API (Cloudflare, Porkbun, Route 53, ...) and a DNS\n  record pointing the name at this computer. The certificate needs no\n  inbound connection, but the HTTPS port opens on every network this\n  computer is on; your firewall and router decide who can reach it.\n  Enter managed for a BawtHub name (when the service is available),\n  or off to turn HTTPS off.\n' >&3
  while :; do
    ask "HTTPS name, e.g. hub.example.com [${current:-off}]: "
    [[ -n "$REPLY" ]] || return 0
    REPLY="$(printf '%s' "$REPLY" | tr '[:upper:]' '[:lower:]')"
    [[ "$REPLY" != managed ]] || { MANAGED_HTTPS=1; break; }
    validate_setting HTTPS_DOMAIN "$REPLY" && break
    printf 'Please enter a DNS name such as hub.example.com, managed, or off.\n' >&3
  done
  if (( ! MANAGED_HTTPS )); then
    SETTINGS+=("HTTPS_DOMAIN=$REPLY")
    [[ "$REPLY" != off ]] || return 0
  elif [[ "$(manifest_value HTTPS_DNS_PROVIDER)" == dns_bawthub && -n "$current" ]]; then
    # Already on a free name: offer a rename (the old address keeps redirecting).
    while :; do
      ask "Name for this computer [${current%%.*}] (Enter keeps it): "
      REPLY="$(printf '%s' "$REPLY" | tr '[:upper:]' '[:lower:]')"; REPLY="${REPLY%%.*}"
      [[ -n "$REPLY" && "$REPLY" != "${current%%.*}" ]] || break
      status=0; lan_label_free "$REPLY" > /dev/null || status=$?
      case "$status" in
        0) LAN_LABEL="$REPLY"; break ;;
        1) printf '  %s is taken; try another name.\n' "$REPLY" >&3 ;;
        2) printf '  Could not check %s: the name service did not answer. Try again, or press Enter to keep the name.\n' "$REPLY" >&3 ;;
        *) printf '  %s isn'"'"'t allowed; use 3 to 30 letters, digits or single hyphens.\n' "$REPLY" >&3 ;;
      esac
    done
  fi
  current="$(manifest_value HTTPS_PORT)"
  # The default shown is the one Enter keeps (resolve_managed_https reuses it).
  if (( MANAGED_HTTPS )) && [[ -z "$current" ]]; then
    MANAGED_DEFAULT_PORT="$(managed_default_port)"; current="$MANAGED_DEFAULT_PORT"
  fi
  if [[ "$(uname -s)" == Darwin ]]; then
    printf '  HTTPS port: 443 gives https://<name> and asks for your Mac password once\n  to forward it; 8443 gives https://<name>:8443 with no password.\n' >&3
  else
    printf '  HTTPS port: 443 gives https://<name>. Docker Desktop publishes ports\n  below 1024 to other computers only with its "Allow privileged port\n  mapping" setting; otherwise use 8443 (https://<name>:8443).\n' >&3
  fi
  while :; do
    ask "HTTPS port [${current:-443}]: "
    [[ -n "$REPLY" ]] || break
    if validate_setting HTTPS_PORT "$REPLY"; then SETTINGS+=("HTTPS_PORT=$REPLY"); break; fi
    printf 'Please enter a port from 1 to 65535.\n' >&3
  done
  (( ! MANAGED_HTTPS )) || return 0
  current="$(manifest_value HTTPS_DNS_PROVIDER)"
  [[ "$current" != dns_bawthub ]] || current=""
  printf '  DNS host: 1) Cloudflare  2) Porkbun  3) Route 53  4) another acme.sh dns hook\n' >&3
  while :; do
    ask "DNS host [${current:-1}]: "
    case "${REPLY:-${current:-1}}" in
      1|cloudflare|dns_cf) hook=dns_cf ;;
      2|porkbun|dns_porkbun) hook=dns_porkbun ;;
      3|route53|dns_aws) hook=dns_aws ;;
      4) ask "acme.sh dns hook name (dns_...): "; hook="$REPLY" ;;
      *) hook="$(https_hook "${REPLY:-$current}")" ;;
    esac
    validate_setting HTTPS_DNS_PROVIDER "$hook" && break
    printf 'Please choose 1-4 or enter an acme.sh hook name such as dns_cf.\n' >&3
  done
  SETTINGS+=("HTTPS_DNS_PROVIDER=$hook")
  file="$(https_credentials_file 2>/dev/null)" || file=""
  if [[ "$hook" == "$current" && -n "$file" && -f "$file" ]]; then
    ask "Keep the saved DNS credentials? [Y/n]: "
    [[ "$REPLY" == n || "$REPLY" == N ]] || keep=1
  fi
  (( keep )) && return 0
  case "$hook" in
    dns_cf) keys="CF_Token"; printf '  A Cloudflare API token with Zone.DNS edit permission for the domain.\n' >&3 ;;
    dns_porkbun) keys="PORKBUN_API_KEY PORKBUN_SECRET_API_KEY"; printf '  A Porkbun API key pair, with API access turned on for the domain.\n' >&3 ;;
    dns_aws) keys="AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY"; printf '  AWS keys allowed to change the Route 53 zone.\n' >&3 ;;
    *) keys="" ;;
  esac
  if [[ -z "$keys" ]]; then
    while :; do
      ask "File with the $hook credentials (KEY=VALUE lines, see the acme.sh dnsapi wiki): "
      https_credentials_ok "$REPLY" && break
      printf 'That file is missing or not KEY=VALUE lines.\n' >&3
    done
    SETTINGS+=("HTTPS_CREDENTIALS=$REPLY")
    return 0
  fi
  file="$TEMP_DIR/https-dns.env"
  (umask 077; : > "$file")
  for key in $keys; do
    while :; do
      ask_secret "$key (hidden): "
      [[ "$REPLY" =~ ^[^[:space:]]+$ ]] && break
      printf 'Please paste the value (no spaces).\n' >&3
    done
    printf '%s=%s\n' "$key" "$REPLY" >> "$file"
  done
  REPLY=""
  SETTINGS+=("HTTPS_CREDENTIALS=$file")
}

# The whole HTTPS request, checked against the manifest before anything changes.
check_https_request() {
  local item domain provider creds="" key value origin port file tenant own houses base i
  domain="$(manifest_value HTTPS_DOMAIN)"; provider="$(manifest_value HTTPS_DNS_PROVIDER)"
  port="$(manifest_value HTTPS_PORT)"
  # The tenant's other published ports as they will be after this request.
  local -a names=(FRONTEND_PORT SERVICE_PORT MCP_PORT HOUSE_PREVIEW_PORT_BASE)
  local -a values=("$(manifest_value FRONTEND_PORT)" "$(manifest_value SERVICE_PORT)" \
    "$(manifest_value MCP_PORT)" "$(manifest_value HOUSE_PREVIEW_PORT_BASE)")
  local -a defaults=(3000 8642 8001 3101) flags=(--port --service-port --mcp-port --preview-port)
  local old_provider="$provider" requested=0 moved=0
  for item in ${SETTINGS[@]+"${SETTINGS[@]}"}; do
    case "${item%%=*}" in
      HTTPS_DOMAIN) domain="${item#*=}"; requested=1 ;;
      HTTPS_DNS_PROVIDER) provider="${item#*=}"; requested=1 ;;
      HTTPS_CREDENTIALS) creds="${item#*=}"; requested=1 ;;
      HTTPS_PORT) port="${item#*=}"; requested=1 ;;
    esac
    for i in 0 1 2 3; do
      [[ "${item%%=*}" != "${names[$i]}" ]] || { values[$i]="${item#*=}"; moved=1; }
    done
  done
  (( requested || moved )) || return 0
  [[ "$domain" != off ]] || return 0
  # Only another port moves and HTTPS is off: nothing to check here.
  (( requested )) || [[ -n "$domain" ]] || return 0
  # Normalized in base 10 as bootstrap does (a saved 08443 is 8443).
  port="${port:-443}"
  validate_setting HTTPS_PORT "$port" || die "Choose an HTTPS port from 1 to 65535 with --https-port; no settings changed."
  port=$((10#$port))
  if (( ! requested )); then
    # Only another port moves; built-in HTTPS stays on with its saved port.
    https_ports_free "$port" 0
    return 0
  fi
  [[ -n "$domain" ]] || die "HTTPS needs a name: add --https-domain hub.example.com; no settings changed."
  [[ -n "$provider" ]] || die "HTTPS needs the DNS host: add --https-dns cloudflare|porkbun|route53|dns_<hook>; no settings changed."
  if [[ -z "$creds" && "$provider" != dns_bawthub ]]; then
    [[ "$provider" == "$old_provider" ]] || \
      die "A new DNS host needs its API keys: add --https-credentials FILE; no settings changed."
    file="$(https_credentials_file)" || die "Cannot read this installation's settings; no settings changed."
    [[ -f "$file" ]] || die "HTTPS needs the DNS host's API keys: add --https-credentials FILE (KEY=VALUE lines); no settings changed."
  fi
  https_ports_free "$port" 1
  origin="https://$domain"
  (( port == 443 )) || origin+=":$port"
  for key in AGENT_ORIGIN LLM_BAWT_PUBLIC_ORIGIN BAWTHUB_AUTH_URL; do
    value="$(manifest_value "$key")"
    [[ -z "$value" || "${value%/}" == "$origin" ]] || \
      die "This installation sets $key=$value in $env_file. Remove it to use built-in HTTPS at $origin; no settings changed."
  done
}

# The HTTPS port $1 against the tenant's other ports after this request (the
# caller's names/values/defaults/flags), then, when $2 is 1, against other
# programs. Reads the caller's locals.
https_ports_free() {
  local port="$1" check_host="$2" other
  for i in 0 1 2; do
    other="${values[$i]:-${defaults[$i]}}"
    validate_setting "${names[$i]}" "$other" || continue
    (( port != 10#$other )) || \
      die "Port $port is both the HTTPS port and ${names[$i]}. Choose another with --https-port or ${flags[$i]}; no settings changed."
  done
  houses="$(manifest_value HOUSES)"; houses="${houses:-2}"
  base="${values[3]:-${defaults[3]}}"
  if [[ "$houses" =~ ^[0-9]{1,2}$ ]] && (( 10#$houses )) && validate_setting HOUSE_PREVIEW_PORT_BASE "$base"; then
    (( port < 10#$base || port >= 10#$base + 10#$houses )) || \
      die "Port $port is both the HTTPS port and a coding preview port. Choose another with --https-port or --preview-port; no settings changed."
  fi
  (( check_host )) || return 0
  # Another program on the port would make the HTTPS proxy fail to start (a
  # UniFi controller, for one, uses 8443). Only this installation's own HTTPS
  # proxy, already publishing the port from an earlier run, may hold it.
  tenant="$(manifest_value TENANT_NAME)"; tenant="${tenant:-bawthub}"
  own="$(docker ps --filter "name=^$tenant-https-edge\$" --format '{{.Ports}}')" || \
    die "Could not check Docker's published ports; no settings changed."
  # On a Mac, 443 is published as 8443 behind a forward (mac_https_forward).
  # pf would silently take 443 from another program, so 443 must be free too
  # (unless it is this installation's proxy from before the forward existed).
  if [[ "$(uname -s)" == Darwin ]] && (( port == 443 )); then
    read_listeners
    [[ "$own" =~ :443-\>443/tcp([,[:space:]]|$) ]] || ! port_taken 443 || \
      die "Port 443 is already in use on this computer by another program. Choose another port with --https-port; no settings changed."
    port=8443
  fi
  [[ ! "$own" =~ :$port-\>443/tcp([,[:space:]]|$) ]] || return 0
  read_listeners
  ! port_taken "$port" || \
    die "Port $port is already in use on this computer by another program (UniFi and other network controllers often use 8443). Choose a free port with --https-port; no settings changed."
}

validate_setting() {
  case "$1" in
    VOICE) [[ "$2" == pocket || "$2" == off ]] ;;
    AGENT_TOOLS|BOT_INSPECTION|HOST_ACCESS) [[ "$2" == 0 || "$2" == 1 ]] ;;
    TENANT_NAME) [[ "$2" =~ ^[a-z0-9][a-z0-9_-]{0,47}$ ]] ;;
    FRONTEND_PORT|SERVICE_PORT|MCP_PORT|HOUSE_PREVIEW_PORT_BASE|HTTPS_PORT) [[ "$2" =~ ^[0-9]{1,5}$ ]] && (( 10#$2 >= 1 && 10#$2 <= 65535 )) ;;
    FRONTEND_HOST) [[ "$2" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]] ;;
    MICROPHONE) [[ "$2" == on || "$2" == off ]] ;;
    GPU) [[ "$2" == 0 || "$2" == 1 ]] ;;
    ACCESS) [[ "$2" == signin || "$2" == trusted-lan ]] ;;
    HTTPS_DOMAIN)
      [[ "$2" == off ]] || { [[ "$2" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] && [[ ! "$2" =~ ^[0-9.]+$ ]]; } ;;
    HTTPS_DNS_PROVIDER) [[ "$2" =~ ^dns_[a-z0-9_]+$ ]] ;;
    HTTPS_CREDENTIALS) https_credentials_ok "$2" ;;
    *) return 1 ;;
  esac
}

apply_setting() {
  local key="${1%%=*}" value="${1#*=}"
  case "$key" in
    MICROPHONE) set_microphone "$value" ;;
    HTTPS_DOMAIN) [[ "$value" != off ]] || value=""; put_setting "$key" "$value" ;;
    HTTPS_CREDENTIALS) install_https_credentials "$value" ;;
    FRONTEND_PORT|SERVICE_PORT|MCP_PORT|HOUSE_PREVIEW_PORT_BASE|HTTPS_PORT) put_setting "$key" "$((10#$value))" ;;
    *) put_setting "$key" "$value" ;;
  esac
}

# BAWTHUB_AUTH_SESSIONS as bootstrap will see it; empty when unset. Fails when
# bootstrap can't be read or predates this report.
session_override() {
  local paths
  paths="$("$DIR/deploy/bootstrap.sh" paths </dev/null 2>> "$LOG_FILE")" || return 1
  grep -q '^AUTH_SESSIONS=' <<< "$paths" || return 1
  sed -n 's/^AUTH_SESSIONS=//p' <<< "$paths" | tail -n 1
}

# The sign-in mode in effect: the manifest's ACCESS, else the one bootstrap
# recorded beside the tenant secrets. Empty when neither says.
current_access() {
  local value paths secrets=""
  value="$(manifest_value ACCESS)"
  if [[ -z "$value" ]]; then
    paths="$("$DIR/deploy/bootstrap.sh" paths </dev/null 2>> "$LOG_FILE")" || paths=""
    secrets="$(sed -n 's/^SECRETS_DIR=//p' <<< "$paths" | tail -n 1)"
    [[ -z "$secrets" || ! -f "$secrets/.access" || -L "$secrets/.access" ]] || value="$(head -n 1 "$secrets/.access")"
  fi
  validate_setting ACCESS "$value" || value=""
  printf '%s' "$value"
}

# Bot inspection is granted from a signed-in owner session, so refuse a
# request that would leave it on without sign-in (TASK-2523).
check_inspection_access() {
  local item inspection access
  inspection="$(manifest_value BOT_INSPECTION)"; access=""
  for item in ${SETTINGS[@]+"${SETTINGS[@]}"}; do
    case "${item%%=*}" in
      BOT_INSPECTION) inspection="${item#*=}" ;;
      ACCESS) access="${item#*=}" ;;
    esac
  done
  [[ "$inspection" == 1 ]] || return 0
  [[ -n "$access" ]] || access="$(current_access)"
  [[ "$access" == signin ]] || \
    die "Bot inspection needs sign-in (--access signin). Turn it off with --bot-inspection off, or keep sign-in on; no settings changed."
}

# An explicit BAWTHUB_AUTH_PASSKEY_DOMAIN must stay the sign-in host or a parent
# of it, or the frontend refuses to start sign-in. Checked before a change to
# the address people open (HTTPS name on or off, or the LAN address); the
# configured domain is never changed silently.
check_passkey_host() {
  local item passkey host="" moved=0 https frontend key value access="" sessions paths staged
  for item in ${SETTINGS[@]+"${SETTINGS[@]}"}; do
    case "${item%%=*}" in FRONTEND_HOST|HTTPS_DOMAIN) moved=1 ;; esac
  done
  (( moved )) || return 0
  # Apply the request to a private copy beside the manifest and read that copy
  # as bootstrap sources it (export, quotes, comments, later assignments,
  # inherited environment). What it reports is what the next start sees.
  staged="$env_file.preflight-$$"
  PREFLIGHT_FILE="$staged" # removed on exit even when a staged write fails
  (umask 077; cp "$env_file" "$staged")
  for item in ${SETTINGS[@]+"${SETTINGS[@]}"}; do
    case "${item%%=*}" in
      MICROPHONE|HTTPS_CREDENTIALS) ;; # neither moves the sign-in address
      *) env_file="$staged" apply_setting "$item" ;;
    esac
  done
  paths="$(TENANT_ENV="$staged" "$DIR/deploy/bootstrap.sh" paths </dev/null 2>> "$LOG_FILE")" && grep -q '^PASSKEY_DOMAIN=' <<< "$paths" || paths=""
  rm -f "$staged"; PREFLIGHT_FILE=""
  [[ -n "$paths" ]] || die "Cannot read this installation's sign-in settings (see $LOG_FILE); no settings changed."
  value_of() { sed -n "s/^$1=//p" <<< "$paths" | tail -n 1; }
  passkey="$(value_of PASSKEY_DOMAIN | tr '[:upper:]' '[:lower:]')"; passkey="${passkey%.}"
  [[ -n "$passkey" ]] || return 0
  https="$(value_of HTTPS_DOMAIN)"; frontend="$(value_of FRONTEND_HOST)"
  # Passkeys matter only while sessions are on (or enrolling): an explicit
  # override wins, otherwise the sign-in mode decides (sourced, then the
  # recorded mode). Undecided is checked, never assumed off.
  sessions="$(value_of AUTH_SESSIONS)"
  if [[ -z "$sessions" ]]; then
    access="$(value_of ACCESS)"
    [[ -n "$access" ]] || access="$(value_of RECORDED_ACCESS)"
    [[ "$access" == trusted-lan ]] && return 0
  fi
  [[ "$sessions" != off ]] || return 0
  # The same precedence bootstrap uses for the sign-in origin; with HTTPS on,
  # any explicit origin must already equal the HTTPS one.
  if [[ -z "$https" ]]; then
    for key in AUTH_URL PUBLIC_ORIGIN AGENT_ORIGIN; do
      value="$(value_of "$key")"
      [[ -z "$value" ]] || { host="$value"; break; }
    done
  fi
  if [[ -n "$host" ]]; then
    host="${host#*://}"; host="${host%%[:/]*}"
  else
    host="${https:-${frontend:-localhost}}"
  fi
  host="$(printf '%s' "$host" | tr '[:upper:]' '[:lower:]')"
  [[ "$host" == "$passkey" || "$host" == *".$passkey" ]] || \
    die "This installation pins passkeys to $passkey (BAWTHUB_AUTH_PASSKEY_DOMAIN), which does not cover $host. Use a name under $passkey, or remove that setting from $env_file first (passkeys added before must then be added again); no settings changed."
}

configure() {
  local key current label value item origin previous_dns previous_access why
  [[ -f "$env_file" ]] || die "Install BawtHub first, then choose Change settings."
  previous_dns="$(manifest_value HTTPS_DNS_PROVIDER)"
  if (( RETRY_ADDRESS )); then ask_refused
  elif (( INTERACTIVE )); then
    for key in VOICE MICROPHONE AGENT_TOOLS FRONTEND_PORT FRONTEND_HOST ACCESS BOT_INSPECTION HOST_ACCESS; do
      case "$key" in
        VOICE) current="$(manifest_value VOICE)"; current="${current:-pocket}"; label="Voice replies (pocket/off; existing external kept on Enter)" ;;
        MICROPHONE) current=off; [[ -z "$(manifest_value CPU_STT_IMAGE_REF)" ]] || current=on; label="Microphone input (on/off)" ;;
        AGENT_TOOLS) current="$(manifest_value AGENT_TOOLS)"; current="${current:-1}"; label="Agent browser and web tools (1/0)" ;;
        FRONTEND_PORT) current="$(manifest_value FRONTEND_PORT)"; current="${current:-3000}"; label="Web port" ;;
        FRONTEND_HOST) current="$(manifest_value FRONTEND_HOST)"; current="${current:-localhost}"; label="LAN address (hostname or IPv4; no http:// or port)" ;;
        ACCESS)
          current="$(current_access)"; current="${current:-signin}"
          printf '\n  Sign-in: signin = everyone signs in (recommended);\n  trusted-lan = no sign-in, anyone who can reach this computer picks a user.\n' >&3
          label="Sign-in mode (signin/trusted-lan)" ;;
        BOT_INSPECTION)
          current="$(manifest_value BOT_INSPECTION)"; current="${current:-0}"
          printf '\n  Bot inspection lets the signed-in owner grant one bot 30 minutes of\n  read-only screenshots of its Tasks (needs signin).\n' >&3
          label="Owner-authorized bot inspection (1/0)" ;;
        HOST_ACCESS)
          current="$(manifest_value HOST_ACCESS)"; current="${current:-1}"
          printf '\n  Host access gives the bots an SSH login on this computer. While BawtHub\n  allows it, they can run any command, Docker included, as you.\n  0 removes their key.\n' >&3
          label="Keep a login for bots on this computer (1/0)" ;;
      esac
      while :; do
        ask "$label [$current]: "
        [[ -n "$REPLY" ]] || break
        if [[ "$key" == ACCESS && "$REPLY" == trusted-lan && "$current" != trusted-lan ]]; then
          ask "Turn off sign-in for everyone who can reach this computer? [y/N]: "
          [[ "$REPLY" == y || "$REPLY" == Y ]] || break
          REPLY=trusted-lan
        fi
        if validate_setting "$key" "$REPLY"; then SETTINGS+=("$key=$REPLY"); break; fi
        printf 'Please enter one of the supported values.\n' >&3
      done
    done
    ask_https
  fi
  (( ${#SETTINGS[@]} || MANAGED_HTTPS )) || { log "No settings changed."; return 0; }
  # Validate the entire request before changing any setting.
  for item in ${SETTINGS[@]+"${SETTINGS[@]}"}; do
    validate_setting "${item%%=*}" "${item#*=}" || die "Unsupported setting: ${item%%=*}. See --help."
    case "${item%%=*}" in
      FRONTEND_PORT|FRONTEND_HOST)
        if [[ -n "$(manifest_value AGENT_ORIGIN)" || -n "$(manifest_value LLM_BAWT_PUBLIC_ORIGIN)" || -n "$(manifest_value BAWTHUB_AUTH_URL)" ]]; then
          die "This installation has custom sign-in origins. Update its port/address and matching origins together in $env_file; no settings changed."
        fi ;;
      ACCESS)
        # An explicit session override wins over the mode, so a mode that
        # contradicts it would be reported but not take effect. Ask bootstrap
        # for the value exactly as it will source it (comments, quoting and
        # inherited environment included).
        value="$(session_override)" || die "Cannot read this installation's sign-in settings; no settings changed."
        if [[ -n "$value" ]] && { [[ "${item#*=}" == signin && "$value" != on ]] || [[ "${item#*=}" == trusted-lan && "$value" != off ]]; }; then
          die "BAWTHUB_AUTH_SESSIONS=$value (in $env_file or the environment) overrides sign-in mode ${item#*=}. Remove or change it, then choose the mode again; no settings changed."
        fi ;;
    esac
  done
  check_inspection_access
  if (( MANAGED_HTTPS )); then
    resolve_managed_https
    SETTINGS+=("HTTPS_DOMAIN=$managed_domain" "HTTPS_DNS_PROVIDER=dns_bawthub" "HTTPS_PORT=$managed_port")
  fi
  check_https_request
  check_passkey_host
  cp -p "$env_file" "$env_file.before-settings"
  chmod 600 "$env_file.before-settings"
  previous_access="$(current_access)"
  for item in ${SETTINGS[@]+"${SETTINGS[@]}"}; do
    key="${item%%=*}"; value="${item#*=}"
    current="$(manifest_value FRONTEND_HOST)"
    if [[ "$key" == FRONTEND_HOST && "$value" != "${current:-localhost}" && -z "$(manifest_value BAWTHUB_AUTH_PASSKEY_DOMAIN)" ]]; then
      # The passkey domain follows the sign-in host (unless one is configured).
      PASSKEY_HOST_CHANGED=1
    fi
    current="$(manifest_value HTTPS_DOMAIN)"
    if [[ "$key" == HTTPS_DOMAIN && "$value" != "${current:-off}" && -z "$(manifest_value BAWTHUB_AUTH_PASSKEY_DOMAIN)" ]]; then
      PASSKEY_HOST_CHANGED=1
    fi
    apply_setting "$item"
  done
  # Explicit origin overrides must not leave sign-in pointing at the old port.
  origin="$(manifest_value AGENT_ORIGIN)"
  if [[ -n "$origin" || -n "$(manifest_value LLM_BAWT_PUBLIC_ORIGIN)" ]]; then
    log "Custom sign-in origins were kept. Check AGENT_ORIGIN and LLM_BAWT_PUBLIC_ORIGIN if changing address or port."
  fi
  if ! bootstrap_call up; then
    why="$(tail -n 12 "$LOG_FILE")"
    keep_failure
    log "BawtHub did not start with the new settings; going back to the ones you had."
    cp -p "$env_file.before-settings" "$env_file"
    restore_https_credentials
    # Without a mode in its settings, bootstrap would keep the one just tried.
    [[ -n "$(manifest_value ACCESS)" || -z "$previous_access" ]] || put_setting ACCESS "$previous_access"
    item="Your previous settings are back and running."
    bootstrap_call up || item="Your previous settings are back, but BawtHub did not start with those either; check Docker."
    # A free name published for the settings that failed comes down again.
    (( ! MANAGED_HTTPS )) || refresh_managed_https dns_bawthub
    printf '%s\n' "$why" >> "$LOG_FILE"
    kept_failure
    die_start "BawtHub could not start with the new settings. $item"
  fi
  rm -f -- "$DIR/deploy/.first-install-pending"
  refresh_managed_https "$previous_dns"
  finish
}

# What sign-in protection the running install has, from bootstrap's report of
# the frontend's effective session setting (an explicit override beats the mode).
sign_in_summary() {
  local access sessions host
  access="$(cat "$TEMP_DIR/access" 2>/dev/null || true)"
  sessions="$(cat "$TEMP_DIR/sessions" 2>/dev/null || true)"
  [[ -z "$access" ]] && return 0
  if [[ -z "$sessions" ]]; then
    # Older bootstrap: no effective report, so do not claim a posture.
    printf '  Sign-in mode: %s (check BAWTHUB_AUTH_SESSIONS in %s)\n' "$access" "$env_file"
    return 0
  fi
  if [[ "$access" == signin && "$sessions" != on ]] || [[ "$access" == trusted-lan && "$sessions" == on ]]; then
    printf '  Note: BAWTHUB_AUTH_SESSIONS=%s in %s overrides sign-in mode %s.\n' "$sessions" "$env_file" "$access"
  fi
  case "$sessions" in
    on)
      printf '  Sign-in: everyone signs in at %s\n' "$1"
      host="${1#*://}"; host="${host%%[:/]*}"
      if [[ "$1" == http://* && "$host" != localhost && "$host" != 127.0.0.1 ]]; then
        printf '  Passkeys need HTTPS at this address; sign in with your password.\n'
      fi
      if (( PASSKEY_HOST_CHANGED )); then
        printf '  Passkeys added at the old address no longer work; add one again.\n'
      fi ;;
    enroll)
      printf '  Sign-in: being set up (enroll). Passkeys can be added, but anyone\n  who can reach this computer can still use BawtHub as any user.\n' ;;
    off)
      printf '  Sign-in: off. Anyone who can reach this computer\n  can use BawtHub as any user.\n' ;;
    *)
      printf '  Sign-in: unrecognized BAWTHUB_AUTH_SESSIONS=%s; check %s.\n' "$sessions" "$env_file" ;;
  esac
}

# The browser owns bot selection and creation; only an explicit pack is imported here.
import_bot_pack() {
  [[ -n "$BOT_PACK" ]] || return 0
  local tenant
  tenant="$(manifest_value TENANT_NAME)"; tenant="${tenant:-bawthub}"
  [[ "$tenant" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "Cannot import a bot pack: invalid tenant name."
  docker exec -i "$tenant-app" python -m llm_bawt.seeding.preset_cli import - \
    < "$BOT_PACK" >> "$LOG_FILE" 2>&1 \
    || die "Could not add the bots in $BOT_PACK. Use a pack exported by BawtHub, and check that this release has bot presets."
  log "Added the bots in $BOT_PACK to the choices in setup."
}

# Put the bh command on the user's PATH: a small launcher in ~/.local/bin that
# runs this installation's own deploy/bh, so every update keeps bh current
# without npm or sudo. A launcher for another installation that still exists,
# or a bh this installer didn't write, is left alone.
CLI_MARK='# bawthub-cli-launcher'
CLI_NOTE=""
cli_launcher_root() { # LAUNCHER: the installation an installer-written launcher runs
  [[ -f "$1" && ! -L "$1" ]] && grep -qxF "$CLI_MARK" "$1" 2>/dev/null || return 1
  sed -n "s/^BAWTHUB_CLI_HOME=//p" "$1" | head -n 1 | sed -E "s/^'(.*)'$/\1/"
}
install_cli() {
  local bin="$HOME/.local/bin" target home profile found="" node_major select
  target="$bin/bh"
  [[ -f "$DIR/deploy/bh" ]] || return 0
  case "$DIR$env_file" in *[\'\"\$\`\\]*|*$'\n'*) CLI_NOTE="bh was not set up: the installation path contains a quote, \$, backslash or line break."; return 0 ;; esac
  # Without an explicit choice, bh selects this installation and its manifest.
  # A leading --dir or --manifest (bh's own global options) is a choice too.
  select='[[ -n "${BAWTHUB_DIR:-}" ]] || export BAWTHUB_DIR="$BAWTHUB_CLI_HOME"'
  [[ "$env_file" == "$DIR/deploy/tenant.env" ]] || select="$(printf '%s\n' \
    "manifest=\"$env_file\"; [[ -z \"\${BAWTHUB_DIR:-}\${TENANT_ENV:-}\" ]] || manifest=\"\"" \
    "$select" \
    'args=("$@")' \
    'for ((i = 0; i + 1 < ${#args[@]}; i += 2)); do' \
    '  case "${args[i]}" in --dir|--manifest) manifest="" ;; --context|--installer) ;; *) break ;; esac' \
    'done' \
    '[[ -z "$manifest" ]] || export TENANT_ENV="$manifest"')"
  if [[ -e "$target" || -L "$target" ]]; then
    if ! home="$(cli_launcher_root "$target")"; then
      CLI_NOTE="$target already exists and was not written by this installer, so it was left alone. Run: bash '$DIR/deploy/bh' status"
      return 0
    fi
    if [[ "$home" != "$DIR" && -f "$home/deploy/bh" ]]; then
      CLI_NOTE="bh is set up for the installation at $home. For this one, run: bh --dir '$DIR' status"
      return 0
    fi
  fi
  if ! mkdir -p "$bin" 2>> "$LOG_FILE" || ! printf '%s\n' '#!/usr/bin/env bash' "$CLI_MARK" \
      '# Written by the BawtHub installer; runs the bh of the installation below.' \
      "BAWTHUB_CLI_HOME='$DIR'" \
      "$select" \
      'exec bash "$BAWTHUB_CLI_HOME/deploy/bh" "$@"' > "$target.tmp.$$" 2>> "$LOG_FILE" \
      || ! chmod 755 "$target.tmp.$$" || ! mv -f "$target.tmp.$$" "$target"; then
    rm -f "$target.tmp.$$"
    CLI_NOTE="bh could not be written to $target. Run: bash '$DIR/deploy/bh' status"
    return 0
  fi
  detail "bh launcher written to $target for $DIR"
  case ":$PATH:" in
    *":$bin:"*) found="$(command -v bh 2>/dev/null || true)" ;;
    *)
      profile="${SHELL:-}"
      case "${profile##*/}" in
        zsh) profile="$HOME/.zprofile" ;;
        # A bash login shell reads only the first of these that exists.
        bash)
          for profile in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
            [[ ! -f "$profile" ]] || break
          done ;;
        *) profile="$HOME/.profile" ;;
      esac
      if ! grep -qF "$CLI_MARK" "$profile" 2>/dev/null; then
        printf '\n%s\ncase ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac\n' \
          "$CLI_MARK" >> "$profile" 2>> "$LOG_FILE" \
          || { CLI_NOTE="Add $bin to your PATH to use bh."; return 0; }
      fi
      CLI_NOTE="Open a new terminal to use bh ($bin was added to your PATH in $profile)." ;;
  esac
  if [[ -n "$found" && "$found" != "$target" ]]; then
    CLI_NOTE="${CLI_NOTE:+$CLI_NOTE }Another bh comes first on your PATH ($found). Remove it, or run $target."
  fi
  if ! cli_node; then
    CLI_NOTE="${CLI_NOTE:+$CLI_NOTE }bh status, chat and version need Node.js 20 or later, and a private copy could not be downloaded; start, stop and logs work without it."
  fi
}

# TASK-3676: bh status, chat and version are Node scripts. Without a host
# Node.js 20+, keep a pinned, checksum-verified official Node for bh alone in
# the user's data folder (bh looks there); nothing goes on PATH. Node 24 LTS:
# 26's Linux build needs libatomic, which stock Ubuntu lacks.
CLI_NODE_VERSION=v24.24.0
cli_node() {
  local major os arch sum dest work hash
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)"
  [[ "$major" =~ ^[0-9]+$ ]] && (( major >= 20 )) && return 0
  case "$(uname -s)/$(uname -m)" in
    Linux/x86_64|Linux/amd64) os=linux arch=x64 sum=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937 ;;
    Linux/aarch64|Linux/arm64) os=linux arch=arm64 sum=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8 ;;
    Darwin/x86_64) os=darwin arch=x64 sum=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
    Darwin/arm64) os=darwin arch=arm64 sum=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
    *) return 1 ;;
  esac
  dest="${XDG_DATA_HOME:-$HOME/.local/share}/bawthub/node-$CLI_NODE_VERSION-$os-$arch"
  [[ -x "$dest/bin/node" ]] && return 0
  log "Adding Node.js $CLI_NODE_VERSION for the bh command (this computer has no Node.js 20+)..."
  mkdir -p "$(dirname "$dest")" && work="$(mktemp -d "$(dirname "$dest")/.node.XXXXXX")" || return 1
  if ! curl -fsSL --proto '=https' --tlsv1.2 --retry 2 -o "$work/node.tar.gz" \
      "https://nodejs.org/dist/$CLI_NODE_VERSION/node-$CLI_NODE_VERSION-$os-$arch.tar.gz" 2>> "$LOG_FILE"; then
    rm -rf "$work"; return 1
  fi
  if command -v sha256sum >/dev/null 2>&1; then hash="$(sha256sum "$work/node.tar.gz")"; else hash="$(shasum -a 256 "$work/node.tar.gz")"; fi
  if [[ "${hash%% *}" != "$sum" ]]; then
    detail "Node.js download does not match its pinned checksum"; rm -rf "$work"; return 1
  fi
  if ! tar -xzf "$work/node.tar.gz" -C "$work" --strip-components=1 2>> "$LOG_FILE" \
      || ! "$work/bin/node" -e 0 2>> "$LOG_FILE"; then
    rm -rf "$work"; return 1
  fi
  rm -f "$work/node.tar.gz"
  mv "$work" "$dest" 2>> "$LOG_FILE" || { rm -rf "$work"; [[ -x "$dest/bin/node" ]]; return; }
  detail "Node.js $CLI_NODE_VERSION for bh installed in $dest"
}

# ── CLI-only install (TASK-3367) ───────────────────────────────────────────
# Only the bh command, for a BawtHub on another computer: this release's files
# in $DIR (so bh update works as usual) and the launcher. bh connect keeps the
# address and connection token outside the checkout, in CLI_CONFIG. CLI_RECORD
# notes whether this installer created $DIR (only then may uninstall erase it)
# and the release signer a signed install updates from. No Docker or services.
CLI_CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/bawthub/cli.env"
CLI_RECORD="${XDG_CONFIG_HOME:-$HOME/.config}/bawthub/cli-install.env"
cli_value() { [[ -f "$1" ]] && sed -n "s/^$2=//p" "$1" | head -n 1; }
# The resolved folder, as bh records it.
cli_home() { if [[ -d "$DIR" ]]; then (cd "$DIR" && pwd -P); else printf '%s\n' "$DIR"; fi; }
cli_connected() { [[ "$(cli_value "$CLI_CONFIG" BAWTHUB_CLI_HOME)" == "$(cli_home)" ]]; }
cli_recorded() { [[ "$(cli_value "$CLI_RECORD" BAWTHUB_CLI_HOME)" == "$(cli_home)" ]]; }
# Nothing in $DIR but the files the installed release put there.
cli_tree_pristine() {
  local owned extra
  if [[ -d "$DIR/.git" ]]; then
    extra="$(git -C "$DIR" status --porcelain --ignored 2>/dev/null)" || return 1
    [[ -z "$extra" && -z "$(git -C "$DIR" stash list 2>/dev/null)" ]] || return 1
    # Only commits the download brought; local commits are someone's work.
    [[ -z "$(git -C "$DIR" log --oneline '@{upstream}..HEAD' 2>/dev/null || echo unknown)" ]]
  elif [[ -f "$DIR/$SOURCE_MARK" ]]; then
    owned="$(sed -E 's/^[0-9a-f]{64}  \*?//' "$DIR/$SOURCE_MARK" | sort -u)"
    extra="$(cd "$DIR" && find . \( -type f -o -type l \) | sed 's#^\./##' | sort |
      comm -23 - <(printf '%s\n%s\n%s\n' "$owned" "$SOURCE_MARK" "$SOURCE_RELEASE" | sort -u))"
    [[ -z "$extra" ]]
  else
    return 1
  fi
}
cli_uninstall() {
  local target value
  cli_connected || cli_recorded || die "No CLI-only install found at $DIR. Set BAWTHUB_DIR to its location."
  if (( INTERACTIVE )); then
    ask "Remove the bh command for $DIR? Your BawtHub on the other computer is not touched. [y/N]: "
    [[ "$REPLY" == [yY]* ]] || return 0
  fi
  target="$(cli_home)"
  value="$(cli_launcher_root "$HOME/.local/bin/bh" || true)"
  [[ -z "$value" || ( "$value" != "$target" && "$value" != "$DIR" ) ]] || rm -f -- "$HOME/.local/bin/bh"
  ! cli_connected || rm -f -- "$CLI_CONFIG"
  if cli_recorded && [[ "$(cli_value "$CLI_RECORD" OWNED)" == 1 && -d "$target" && ! -L "$DIR" ]] && cli_tree_pristine; then
    case "$target" in /|"$HOME"|"$HOME/.config"|"$HOME/.local"|"$HOME/.local/share") die "Unsafe installation path; folder kept." ;; esac
    rm -rf -- "$target"
    value="removed $target"
  else
    value="kept $target (it holds files this installer did not put there, or it existed before; delete it yourself if you no longer need it)"
  fi
  ! cli_recorded || rm -f -- "$CLI_RECORD"
  log "Removed the bh command and its saved connection; $value. Revoke the token in BawtHub under Settings → You → Account → Connection tokens."
}
cli_only() {
  local self node_major value owned=0 signer
  [[ "$ACTION" == install || "$ACTION" == update || "$ACTION" == uninstall ]] || die "--cli-only is for install, update or uninstall."
  (( ! CORE_ONLY && ! WIPE && ! MANAGED_HTTPS && ${#SETTINGS[@]} == 0 )) && [[ -z "$BOT_PACK" ]] \
    || die "--cli-only takes no other install options."
  [[ "$DIR" == /* ]] || DIR="$PWD/$DIR"
  DIR="${DIR%/}"
  [[ ! -f "${TENANT_ENV:-$DIR/deploy/tenant.env}" ]] || die "BawtHub itself is installed at $DIR. Use another BAWTHUB_DIR for a CLI-only install."
  if [[ "$ACTION" == uninstall ]]; then cli_uninstall; return 0; fi
  if [[ -z "$BUNDLE" && -f "${BASH_SOURCE[0]:-}" ]]; then
    self="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    [[ ! -f "$self/release.txt" || ! -f "$self/source.tar" || ! -f "$self/SHA256SUMS" ]] || BUNDLE="$self"
  fi
  # A signed install's own copy is not stamped: update from the signer it was installed from.
  signer="$(cli_recorded && cli_value "$CLI_RECORD" RELEASE_SIGNER || true)"
  if [[ -z "$RELEASE_SIGNER" && -z "$BUNDLE" && -n "$signer" ]]; then RELEASE_SIGNER="$signer"; fi
  if [[ -n "$RELEASE_SIGNER" && -z "$BUNDLE" ]]; then
    # The signed one-line install: fetch and verify the release, then run its
    # own installer with --cli-only (a menu choice must survive the handoff).
    INTERACTIVE=0 run_release_from_github "$ACTION" --cli-only
  fi
  log "Checking this computer for the bh command..."
  case "$(uname -s)" in Darwin|Linux) ;; *) die "Use macOS or Linux." ;; esac
  for value in curl $( [[ -n "$BUNDLE" || -f "$DIR/$SOURCE_MARK" ]] || echo git ); do
    command -v "$value" >/dev/null || die "$value is missing (Ubuntu: sudo apt-get install -y $value; macOS: xcode-select --install)"
  done
  mkdir -p "$HOME/.local/state/bawthub"
  LOG_FILE="$HOME/.local/state/bawthub/install-$(date +%Y%m%d-%H%M%S)-$$.log"
  (umask 077; : > "$LOG_FILE")
  cli_node || die "bh needs Node.js 20 or later, and a private copy could not be downloaded (https://nodejs.org, or: brew install node)."
  detail "BawtHub installer: CLI-only $ACTION in $DIR started $(date '+%Y-%m-%d %H:%M:%S %z')"
  TEMP_DIR="$(mktemp -d)"
  env_file="$DIR/deploy/tenant.env"
  recover_source
  if cli_recorded; then owned="$(cli_value "$CLI_RECORD" OWNED)"; elif [[ ! -e "$DIR" && ! -L "$DIR" ]]; then owned=1; fi
  [[ -z "$BUNDLE" ]] || bundle_verify
  prepare_source
  install_cli
  mkdir -p "$(dirname "$CLI_RECORD")" && chmod 700 "$(dirname "$CLI_RECORD")" \
    && printf '%s\n' '# Written by the BawtHub installer for a CLI-only install.' \
      "BAWTHUB_CLI_HOME=$(cli_home)" "OWNED=${owned:-0}" "RELEASE_SIGNER=${RELEASE_SIGNER:-$signer}" > "$CLI_RECORD" \
    || die "Could not write $CLI_RECORD."
  if ! cli_connected || [[ "$ACTION" == install && -n "${BAWTHUB_URL:-}" ]]; then
    exec 3>&-
    BAWTHUB_DIR="$DIR" bash "$DIR/deploy/bh" connect ${BAWTHUB_URL:+"$BAWTHUB_URL"} \
      || die "bh is installed, but not connected yet. Run: bh connect https://your-bawthub-address"
  fi
  printf '\nThe bh command is installed for %s.\n' "$(cli_value "$CLI_CONFIG" BAWTHUB_URL)"
  printf 'Terminal: bh chat hello · bh status · bh update · bh uninstall\n'
  [[ -z "$CLI_NOTE" ]] || printf '%s\n' "$CLI_NOTE"
}

# finish()'s part for an address that answered; url, link, code, code_file and
# signin are finish()'s.
ready_summary() {
  printf '\n  +-- BawtHub is ready ----------------------------+\n'
  [[ -z "$REFUSED" ]] || { refused_note; printf '\n'; }
  printf '  Open: %s\n' "$url"
  silent_note
  if [[ "$(manifest_value HTTPS_DNS_PROVIDER)" == dns_bawthub && "$url" == https://* ]]; then
    printf '  Bookmark it on your phone and other computers on this Wi-Fi.\n'
    printf '  To change this address later: Settings > Updates, under Address.\n'
  fi
  if [[ -n "$code" ]]; then
    if (( TTY_AVAILABLE )); then
      show_setup_link "$link" "$code"
      printf '  To see this again: bh open\n'
    else
      printf '  Owner setup: %s/setup\n  Setup code is in: %s\n' "$url" "$code_file"
    fi
  else
    printf '  Sign in, or continue setup: %s/setup\n' "$url"
  fi
  sign_in_summary "$signin"
}

finish() {
  local url code_file code="" link mode signin port
  url="$(cat "$TEMP_DIR/ready" 2>/dev/null || true)"
  [[ -n "$url" ]] || url="http://localhost:$(manifest_value FRONTEND_PORT)"
  [[ "$url" != 'http://localhost:' ]] || url=http://localhost:3000
  [[ "$url" =~ $ORIGIN_RE ]] || die "The ready address is invalid. Check FRONTEND_HOST and FRONTEND_PORT."
  signin="${url%/}"
  refused_address || true
  step_note "Checking that $signin answers from this computer"
  port="$(manifest_value FRONTEND_PORT)"; OPEN_PORT="${port:-3000}"
  # A new name can take a moment to reach DNS.
  settle_address "$signin" "$OPEN_PORT" 6
  [[ -z "$SILENT_URL" ]] || detail "Address check: $SILENT_URL did not answer from this computer; showing $OPEN_URL."
  url="$OPEN_URL"; link="$url"
  code_file="$(cat "$TEMP_DIR/code-file" 2>/dev/null || true)"
  if [[ -n "$code_file" ]]; then
    [[ "$code_file" == /* && -f "$code_file" && ! -L "$code_file" && -O "$code_file" ]] || die "The setup-code file must be a regular file owned by you."
    if [[ "$(uname -s)" == Darwin ]]; then mode="$(stat -f '%Lp' "$code_file")"
    else mode="$(stat -c '%a' "$code_file")"; fi
    [[ "$mode" == 600 ]] || die "Protect the setup-code file with chmod 600 '$code_file'."
    code="$(< "$code_file")"
    setup_code_valid "$code" || die "The setup-code file is invalid. Run the installer again to check owner setup."
    link="$url/setup#code=$code"
  fi
  if nothing_answered; then
    nothing_answered_note 'run bh open'
    refused_note
    if [[ -n "$code" ]] && (( ! TTY_AVAILABLE )); then printf '  Setup code is in: %s\n' "$code_file"; fi
    printf '\n'
  else ready_summary; fi
  printf '  Terminal: bh status, bh chat "hello" (bh --help)\n'
  if [[ "$(manifest_value HOST_ACCESS)" != 0 ]]; then
    # No report (an older bootstrap) reads as unknown: claim neither.
    case "$(cat "$TEMP_DIR/computer-access" 2>/dev/null || true)" in
      on)
        if [[ -e /etc/bawthub-wsl ]]; then
          printf '  Your bots can run commands and Docker on this computer, with up to full administrator rights on Windows.\n'
        else
          printf '  Your bots can run commands and Docker on this computer as you.\n'
        fi
        printf '  To stop that, run this installer with: configure --host-access off\n' ;;
      off)
        printf "  Your bots work in a space of their own. They can't use this computer until you allow it in BawtHub.\n"
        printf '  To remove their login too, run this installer with: configure --host-access off\n' ;;
      *)
        printf '  Your bots can use this computer only while BawtHub allows it.\n'
        printf '  To remove their login, run this installer with: configure --host-access off\n' ;;
    esac
  fi
  printf '  Log: %s\n  +-----------------------------------------------+\n' "$LOG_FILE"
  [[ -z "$CLI_NOTE" ]] || printf '\n  Note: %s\n' "$CLI_NOTE"
  (( ! GPU_FALLBACK )) || printf '\n  Note: Moshi could not start on the GPU, so voice runs on the CPU for now.\n  What went wrong is in the log named above; retry with the configure action and --gpu on.\n'
  [[ -z "$OPTIONAL_OFF" ]] || printf '\n  Note: BawtHub did not start with everything on, so %s are off for now.\n  Turn them on later with Change settings (run the install command again).\n  What went wrong is in the log named above.\n' "$OPTIONAL_OFF"
  (( ! PORTS_PUBLIC )) || printf "\n  Note: BawtHub's ports are still open on public networks, such as cafe Wi-Fi. Nothing was changed, because\n  Windows treats this network as public and your phones might have lost BawtHub.\n  To close them: if this is your home or work network, set it to Private in Windows (Settings > Network & internet).\n  Then run the Windows install line again and choose Update or repair.\n"
  if (( ALWAYS_RUNNING && ! FIRST_INSTALL )); then
    printf "\n  Note: BawtHub runs on this PC even with nobody signed in, and Windows gives it administrator rights for that.\n  Any program you run on this PC can get administrator rights through BawtHub's Linux system, even with\n  computer access off. To start BawtHub when you sign in instead, with your usual permissions, run this\n  in PowerShell:\n"
    printf '  & ([scriptblock]::Create((irm https://github.com/bawthub/bawthub/releases/latest/download/install.ps1))) -Yes -SignInOnly\n'
    printf '  BawtHub then runs only while you are signed in to Windows.\n'
  fi
  [[ -z "$MANAGED_NOTE" ]] || printf '\n  Note: %s\n  Phones and other computers need HTTPS for the microphone and passkeys.\n' "$MANAGED_NOTE"
  if (( INTERACTIVE )) && ! nothing_answered && open_in_browser "$link"; then printf '\n  Opening it in your browser.\n'; fi
}

main "$@"
