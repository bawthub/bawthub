#!/usr/bin/env bash
# make-release-bundle.sh — build an offline release bundle for install.sh.
#
#   deploy/make-release-bundle.sh [--ref REF] [--out DIR] [--source-prefix PREFIX]
#                                 [--store DIR [--only NAME,...]] [--signer OWNER/REPO]
#                                 [--no-images --signer OWNER/REPO]
#
# The bundle installs or updates a tenant with no GitHub or registry login on
# the target: copy the folder there and run its install.sh. Contents:
#   install.sh      the release's installer (detects the bundle beside it)
#   release.txt     SOURCE_COMMIT=<commit>
#   source.tar      `git archive` of that commit
#   published-pins  every image pin this repository published up to the commit
#   SHA256SUMS      checksums of the four files above
#   registry/       registry storage holding every ghcr.io/bawthub image the
#                   commit's tenant.env.example names (commented pins
#                   included), copied whole so the digests stay identical
#
# The builder needs read access to those images: a Docker login to ghcr.io in
# $DOCKER_CONFIG (or ~/.docker) without a credential helper, which the
# containerised crane reads. --source-prefix copies from a mirror instead of
# ghcr.io/bawthub (same digests); a mirror on this host's loopback (e.g. test
# fixtures) is copied with a `crane` on PATH.
# Images are multi-architecture, so the bundle serves both Intel/AMD and ARM.
#
# --store DIR keeps the registry storage in DIR (use one store per release)
# and skips images already there at their pinned digest; the bundle's
# registry/ is then a hard-linked copy of it. With --only NAME,... it stages
# just those images into the store and writes no bundle, so images can be
# staged in separate runs (for example with different read access) and
# assembled later. The BawtHub export workflow stages and assembles in one run.
#
# --signer OWNER/REPO (TASK-2589) stamps that repository into the bundle's
# install.sh as RELEASE_SIGNER, so the installer refuses the bundle unless a
# release.sigstore.json beside it proves OWNER/REPO's export workflow attested
# its files. The export workflow adds that file and passes --signer only for a
# public repository.
#
# --no-images (public releases, with --signer) writes the folder without
# registry/: the four files and SHA256SUMS only, small enough to publish as
# release assets. Its installer then pulls each image from ghcr.io by the
# digest the signed source pins, so it needs internet access but no login.
#
# --tag vMAJOR.MINOR.PATCH (with --no-images) stamps the GitHub release tag into
# install.sh as RELEASE_TAG and adds the Windows launcher install.ps1, stamped
# with the signer and tag. The one-line install downloads either file alone
# from the release; each fetches and verifies the rest of that same release.
set -Eeuo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
REF=HEAD
OUT=""
SOURCE_PREFIX=ghcr.io/bawthub
REGISTRY_IMAGE="docker.io/library/registry:2@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373"
CRANE_IMAGE="gcr.io/go-containerregistry/crane:v0.22.1@sha256:1f968817b95790bed063f71175aa6b8ff879fa17064020415f3e18bb6e6a36e1"
REGISTRY_CONTAINER=""
STORE=""
ONLY=""
SIGNER=""
NO_IMAGES=0
TAG=""
SOURCE_PREFIX_SET=""

die() { echo "make-release-bundle: $*" >&2; exit 1; }
log() { echo "make-release-bundle: $*" >&2; }
cleanup() { [[ -z "$REGISTRY_CONTAINER" ]] || docker rm -f "$REGISTRY_CONTAINER" >/dev/null 2>&1 || true; }
trap cleanup EXIT

while (( $# )); do
  case "$1" in
    --ref) REF="${2:?--ref needs a git ref}"; shift ;;
    --out) OUT="${2:?--out needs a directory}"; shift ;;
    --source-prefix) SOURCE_PREFIX="${2:?--source-prefix needs host[:port]/path}"; SOURCE_PREFIX_SET=1; shift ;;
    --store) STORE="${2:?--store needs a directory}"; shift ;;
    --only) ONLY="${2:?--only needs image names}"; shift ;;
    --signer) SIGNER="${2:?--signer needs OWNER/REPO}"; shift ;;
    --no-images) NO_IMAGES=1 ;;
    --tag) TAG="${2:?--tag needs vMAJOR.MINOR.PATCH}"; shift ;;
    -h|--help) sed -n '2,42p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
  shift
done
[[ "$SOURCE_PREFIX" =~ ^[a-z0-9.-]+(:[0-9]+)?(/[a-z0-9._-]+)+$ ]] || die "--source-prefix must look like host[:port]/path"

[[ -z "$ONLY" || -n "$STORE" ]] || die "--only stages into a --store"
[[ -z "$TAG" ]] || (( NO_IMAGES )) || die "--tag is for a public --no-images release"
[[ -z "$TAG" || "$TAG" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || die "--tag must be vMAJOR.MINOR.PATCH"
[[ -z "$ONLY" || "$ONLY" =~ ^[a-z0-9._-]+(,[a-z0-9._-]+)*$ ]] || die "--only takes comma-separated image names"
[[ -z "$SIGNER" || "$SIGNER" =~ ^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$ ]] || die "--signer must be OWNER/REPO"
[[ -z "$SIGNER" || -z "$ONLY" ]] || die "--signer applies to a bundle, not --only staging"
(( ! NO_IMAGES )) || [[ -n "$SIGNER" ]] || die "--no-images needs --signer: an installer refuses an unsigned folder without images"
(( ! NO_IMAGES )) || [[ -z "$STORE$ONLY$SOURCE_PREFIX_SET" ]] || die "--no-images copies no images, so it takes no --store, --only or --source-prefix"

COMMIT="$(git -C "$REPO" rev-parse --verify "$REF^{commit}")" || die "unknown ref: $REF"
example="$(git -C "$REPO" show "$COMMIT:deploy/tenant.env.example")" || die "$COMMIT has no deploy/tenant.env.example"
images="$(grep -oE 'ghcr\.io/bawthub/[a-z0-9._-]+@sha256:[0-9a-f]{64}' <<< "$example" | sort -u)"
[[ -n "$images" ]] || die "$COMMIT's tenant.env.example pins no ghcr.io/bawthub images"
if [[ -n "$ONLY" ]]; then
  wanted=""
  for name in ${ONLY//,/ }; do
    found=""
    while IFS= read -r line; do
      [[ "$line" == "ghcr.io/bawthub/$name@"* ]] && found="$line"
    done <<< "$images"
    [[ -n "$found" ]] || die "$COMMIT pins no ghcr.io/bawthub/$name image"
    wanted="$wanted$found"$'\n'
  done
  images="${wanted%$'\n'}"
fi

if [[ -n "$STORE" ]]; then
  mkdir -p "$STORE"
  STORE="$(cd "$STORE" && pwd)"
  # Both repositories' exports may stage into one store at the same time.
  if command -v flock >/dev/null 2>&1; then exec 9> "$STORE/.lock"; flock 9; fi
  STORAGE="$STORE"
fi
if [[ -z "$ONLY" ]]; then
  OUT="${OUT:-$PWD/bawthub-release-${COMMIT:0:12}}"
  [[ ! -e "$OUT" ]] || [[ -d "$OUT" && -z "$(ls -A "$OUT")" ]] || die "$OUT already exists and is not empty"
  if (( NO_IMAGES )); then mkdir -p "$OUT"; else mkdir -p "$OUT/registry"; fi
  OUT="$(cd "$OUT" && pwd)"
  [[ -n "$STORE" ]] || STORAGE="$OUT/registry"
  git -C "$REPO" show "$COMMIT:deploy/install.sh" > "$OUT/install.sh" || die "$COMMIT has no deploy/install.sh"
  chmod 755 "$OUT/install.sh"
  grep -q 'bundle_verify' "$OUT/install.sh" || die "$COMMIT's installer does not support release bundles"
  if [[ -n "$SIGNER" ]]; then
    [[ "$(grep -c '^RELEASE_SIGNER=""$' "$OUT/install.sh")" == 1 ]] || die "$COMMIT's installer cannot check release signatures"
    sed "s#^RELEASE_SIGNER=\"\"\$#RELEASE_SIGNER=\"$SIGNER\"#" "$OUT/install.sh" > "$OUT/install.sh.signed"
    mv "$OUT/install.sh.signed" "$OUT/install.sh"
    chmod 755 "$OUT/install.sh"
    grep -qxF "RELEASE_SIGNER=\"$SIGNER\"" "$OUT/install.sh" || die "could not stamp the release signer"
  fi
  if [[ -n "$TAG" ]]; then
    [[ "$(grep -c '^RELEASE_TAG=""$' "$OUT/install.sh")" == 1 ]] || die "$COMMIT's installer cannot fetch its own release"
    sed "s#^RELEASE_TAG=\"\"\$#RELEASE_TAG=\"$TAG\"#" "$OUT/install.sh" > "$OUT/install.sh.tagged"
    mv "$OUT/install.sh.tagged" "$OUT/install.sh"
    chmod 755 "$OUT/install.sh"
    grep -qxF "RELEASE_TAG=\"$TAG\"" "$OUT/install.sh" || die "could not stamp the release tag"
    git -C "$REPO" show "$COMMIT:deploy/install.ps1" > "$OUT/install.ps1" || die "$COMMIT has no deploy/install.ps1"
    [[ "$(grep -c "^\$ReleaseRepo = ''\$" "$OUT/install.ps1")" == 1 && "$(grep -c "^\$ReleaseTag = ''\$" "$OUT/install.ps1")" == 1 ]] \
      || die "$COMMIT's install.ps1 cannot be stamped"
    sed -e "s#^\\\$ReleaseRepo = ''\$#\$ReleaseRepo = '$SIGNER'#" -e "s#^\\\$ReleaseTag = ''\$#\$ReleaseTag = '$TAG'#" \
      "$OUT/install.ps1" > "$OUT/install.ps1.tagged"
    mv "$OUT/install.ps1.tagged" "$OUT/install.ps1"
    grep -qxF "\$ReleaseTag = '$TAG'" "$OUT/install.ps1" || die "could not stamp install.ps1"
  fi
  git -C "$REPO" archive --format=tar "$COMMIT" > "$OUT/source.tar"
  printf 'SOURCE_COMMIT=%s\n' "$COMMIT" > "$OUT/release.txt"
  # Same extraction as install.sh's update planning, over the commit's history.
  { git -C "$REPO" log --format= -p "$COMMIT" -- deploy/tenant.env.example; printf '%s\n' "$example"; } \
    | sed -n -E 's/^[-+ ]?#?(([A-Z][A-Z0-9_]*_IMAGE_REF|EMBED_IMAGE)=[^[:space:]]+).*$/\1/p' | sort -u > "$OUT/published-pins"
fi

write_sums() {
  # install.ps1 (tagged public releases) is listed so the release attestation covers it.
  ( cd "$OUT"
    files=(install.sh release.txt source.tar published-pins)
    [[ ! -f install.ps1 ]] || files+=(install.ps1)
    if command -v sha256sum >/dev/null 2>&1; then sha256sum "${files[@]}"
    else shasum -a 256 "${files[@]}"; fi > SHA256SUMS )
}
if (( NO_IMAGES )); then
  write_sums
  log "release folder ready: $OUT (no images; pulled by signed digest on install), release ${COMMIT:0:12}"
  exit 0
fi

log "starting a scratch registry in $STORAGE"
REGISTRY_CONTAINER="bawthub-bundle-build-$$"
# Rootless Docker (the release runners) maps container root to the caller;
# elsewhere run as the caller so the storage stays theirs.
user=(--user "$(id -u):$(id -g)")
[[ "$(docker info --format '{{.SecurityOptions}}' 2>/dev/null)" != *rootless* ]] || user=()
# The scratch registry holds private images and has no login, so by default it
# listens only on its own container's loopback: nothing outside that network
# namespace (other accounts on this host included) can connect, and crane runs
# in a container inside it. A --source-prefix on this host's loopback (a local
# mirror or test fixture, already reachable here) uses a crane on PATH and a
# host-loopback port instead, because the private namespace cannot reach it.
host_crane=0
if [[ "$SOURCE_PREFIX" =~ ^(127\.0\.0\.1|localhost)(:[0-9]+)?/ ]] && command -v crane >/dev/null 2>&1; then
  host_crane=1
fi
if (( host_crane )); then
  docker run -d --name "$REGISTRY_CONTAINER" ${user[@]+"${user[@]}"} -p 127.0.0.1::5000 \
    -v "$STORAGE:/var/lib/registry" "$REGISTRY_IMAGE" >/dev/null
  port="$(docker port "$REGISTRY_CONTAINER" 5000/tcp | sed -n 's/^127\.0\.0\.1:\([0-9][0-9]*\)$/\1/p' | head -n 1)"
  [[ "$port" =~ ^[0-9]+$ ]] || die "scratch registry has no loopback port"
  ready() { curl -fsS -o /dev/null "http://127.0.0.1:$port/v2/" 2>/dev/null; }
else
  docker run -d --name "$REGISTRY_CONTAINER" ${user[@]+"${user[@]}"} -e REGISTRY_HTTP_ADDR=127.0.0.1:5000 \
    -v "$STORAGE:/var/lib/registry" "$REGISTRY_IMAGE" >/dev/null
  ready() { docker exec "$REGISTRY_CONTAINER" wget -q -O /dev/null http://127.0.0.1:5000/v2/ 2>/dev/null; }
fi
for i in $(seq 1 30); do
  ready && break
  (( i < 30 )) || die "scratch registry did not start"
  sleep 1
done

# crane copies an index with every platform and attestation, byte for byte.
crane_run() { # $1=copy|digest, then crane args with DEST as the registry host
  local cmd="$1"; shift
  if (( host_crane )); then
    crane "$cmd" "${@//DEST/127.0.0.1:$port}"
  else
    local auth=()
    local cfg="${DOCKER_CONFIG:-$HOME/.docker}/config.json"
    [[ ! -f "$cfg" ]] || auth=(-e DOCKER_CONFIG=/auth -v "$cfg:/auth/config.json:ro")
    # Run crane as the caller: the login file is private (0600), and the
    # crane image's default non-root user can't read it. Rootless Docker maps
    # container root to the caller.
    local as=(--user 0:0)
    (( ${#user[@]} == 0 )) || as=("${user[@]}")
    docker run --rm --network "container:$REGISTRY_CONTAINER" "${as[@]}" ${auth[@]+"${auth[@]}"} \
      "$CRANE_IMAGE" "$cmd" "${@//DEST/localhost:5000}"
  fi
}
while IFS= read -r ref; do
  name="${ref#ghcr.io/bawthub/}"; digest="${name#*@}"; name="${name%@*}"
  if [[ -n "$STORE" && "$(crane_run digest "DEST/bawthub/$name@$digest" 2>/dev/null)" == "$digest" ]]; then
    log "$name@${digest:7:12} is already staged"; continue
  fi
  log "copying $name@${digest:7:12}"
  crane_run copy "$SOURCE_PREFIX/$name@$digest" "DEST/bawthub/$name" >&2 || die "cannot copy $SOURCE_PREFIX/$name@$digest (read access needed)"
  got="$(crane_run digest "DEST/bawthub/$name@$digest")" || die "bundle registry does not serve $name@$digest"
  [[ "$got" == "$digest" ]] || die "bundle registry serves $name as $got, expected $digest"
done <<< "$images"
docker rm -f "$REGISTRY_CONTAINER" >/dev/null; REGISTRY_CONTAINER=""
if [[ -n "$ONLY" ]]; then
  log "staged ${ONLY//,/, } for release ${COMMIT:0:12} in $STORE"
  exit 0
fi
if [[ -n "$STORE" ]]; then
  # Hard links (a plain copy across file systems) leave the store intact.
  cp -al "$STORE/docker" "$OUT/registry/" 2>/dev/null || cp -a "$STORE/docker" "$OUT/registry/" \
    || die "cannot copy the staged images into $OUT/registry"
fi

write_sums
log "bundle ready: $OUT ($(du -sh "$OUT" | cut -f1), release ${COMMIT:0:12})"
log "copy the whole folder to the target computer and run: bash <folder>/install.sh"
