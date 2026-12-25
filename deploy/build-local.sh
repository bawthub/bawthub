#!/usr/bin/env bash
# build-local.sh — build tenant app/frontend images on THIS Docker host.
#
# The fast loop for test tenants: no GitHub release, no registry. Pair the
# printed refs with IMAGE_SOURCE=local in tenant.env, then ./bootstrap.sh up.
# Published tenants keep using immutable ghcr.io digests.
#
#   ./build-local.sh                  # app, frontend and agent-bridge from committed HEAD
#   ./build-local.sh --worktree       # include uncommitted changes (tag gets -dirty-<hash>)
#   ./build-local.sh --only frontend --frontend-ref 6d0e1aa
#   ./build-local.sh --only bridge    # agent-bridge (llm-bawt Dockerfile.agent-bridge)
#   ./build-local.sh --only embed     # CPU embed sidecar (llm-bawt Dockerfile.embed-cpu)
#   ./build-local.sh --only ops-worker  # standalone Ops worker; prints local image ID
#   ./build-local.sh --only docconv   # optional PDF converter (llm-bawt Dockerfile.docconv-cpu)
#
# Committed builds use `git archive`, so another session's uncommitted files
# never leak into an image whose tag claims a commit. --worktree builds the
# files git would commit (tracked + untracked-not-ignored) as they are on disk,
# and tags the image with a hash of that exact build context.
#
# Env: BAWTHUB_DIR (default: this repo), LLM_BAWT_DIR (default: ../llm-bawt
# beside it). The agent-bridge builds from LLM_BAWT_DIR at --app-ref.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BAWTHUB_DIR="${BAWTHUB_DIR:-$(cd "$HERE/.." && pwd)}"
LLM_BAWT_DIR="${LLM_BAWT_DIR:-$(cd "$BAWTHUB_DIR/.." && pwd)/llm-bawt}"

die() { echo "build-local: $*" >&2; exit 1; }
log() { echo "build-local: $*" >&2; }

worktree=0; only=""; app_ref=HEAD; frontend_ref=HEAD
while (($#)); do
  case "$1" in
    --worktree) worktree=1 ;;
    --only) only="${2:?--only needs app, frontend, bridge, embed, docconv or ops-worker}"; shift ;;
    --app-ref) app_ref="${2:?--app-ref needs a git ref}"; shift ;;
    --frontend-ref) frontend_ref="${2:?--frontend-ref needs a git ref}"; shift ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
  shift
done
[[ -z "$only" || "$only" =~ ^(app|frontend|bridge|embed|docconv|ops-worker)$ ]] ||
  die "--only must be app, frontend, bridge, embed, docconv or ops-worker"
if (( worktree )) && [[ "$app_ref" != HEAD || "$frontend_ref" != HEAD ]]; then
  die "--worktree builds the checked-out tree; it cannot be combined with --app-ref/--frontend-ref"
fi

# worktree_context <repo> <path-in-repo> <out.tar>: a deterministic tar of
# exactly the files git would commit under <path> as they are on disk now —
# tracked files plus untracked-but-not-ignored ones. Ignored files (.env*,
# generated public assets, dev symlinks) never reach the build, so the
# -dirty-<hash> below covers every byte the image was built from.
worktree_context() {
  local repo="$1" path="$2" out="$3"
  (
    cd "$repo/$path"
    git ls-files -z --cached --others --exclude-standard --deduplicate -- . |
      while IFS= read -r -d '' f; do
        # Tracked-but-deleted paths are absent from the build, as on commit.
        if [[ -e "$f" || -L "$f" ]]; then printf '%s\0' "$f"; fi
      done |
      LC_ALL=C sort -z |
      tar --null --no-recursion -T - --format=gnu --sort=none --mtime=@0 \
        --owner=0 --group=0 --numeric-owner -cf "$out"
  ) || die "could not assemble the worktree context for $repo/$path"
}

# build <name> <repo> <ref> <path-in-repo> <dockerfile-in-context> [--build-arg K=V ...]
build() {
  local name="$1" repo="$2" ref="$3" path="$4" dockerfile="$5" sha tag image start ctx
  shift 5
  local -a extra=("$@")
  [[ -d "$repo/.git" || -f "$repo/.git" ]] || die "$name: $repo is not a git checkout (set ${name^^}_DIR)"
  sha="$(git -C "$repo" rev-parse --verify --short=12 "$ref^{commit}")" || die "unknown ref $ref in $repo"
  # The ops service reads this commit back and stays unhealthy without it.
  extra+=(--build-arg "SOURCE_SHA=$(git -C "$repo" rev-parse --verify "$sha^{commit}")")
  tag="$sha"
  if (( worktree )) && [[ -n "$(git -C "$repo" status --porcelain -- "$path")" ]]; then
    ctx="$(mktemp "${TMPDIR:-/tmp}/build-local-$name.XXXXXX.tar")"
    # build() runs in its own $(...) subshell, so EXIT is this build's exit.
    trap 'rm -f "$ctx"' EXIT
    worktree_context "$repo" "$path" "$ctx"
    tag="$sha-dirty-$(sha256sum "$ctx" | cut -c1-12)"
  fi
  image="localhost/bawthub/$name:$tag"
  start=$SECONDS
  log "$name: building $image"
  if [[ -n "${ctx:-}" ]]; then
    DOCKER_BUILDKIT=1 docker build --build-arg "SOURCE_VERSION=local-$tag" \
      "${extra[@]}" -f "$dockerfile" -t "$image" - <"$ctx" >&2 || die "$name: build failed"
  else
    # Committed content only (a clean --worktree is identical to HEAD).
    local tree="$ref"; [[ "$path" == . ]] || tree="$ref:$path"
    git -C "$repo" archive --format=tar "$tree" | \
      DOCKER_BUILDKIT=1 docker build --build-arg "SOURCE_VERSION=local-$tag" \
        "${extra[@]}" -f "$dockerfile" -t "$image" - >&2 || die "$name: build failed"
  fi
  log "$name: built $image in $((SECONDS - start))s"
  printf '%s\n' "$image"
}

# llm-bawt renamed Dockerfile.app to Dockerfile.app-cpu (TASK-1815); older
# refs still carry the old name. Look where build() takes the context from:
# the working tree for a dirty --worktree build, otherwise the ref.
app_dockerfile() {
  local new=Dockerfile.app-cpu
  if (( worktree )) && [[ -n "$(git -C "$LLM_BAWT_DIR" status --porcelain -- .)" ]]; then
    [[ -f "$LLM_BAWT_DIR/$new" ]] && echo "$new" || echo Dockerfile.app
  elif git -C "$LLM_BAWT_DIR" cat-file -e "$app_ref:$new" 2>/dev/null; then
    echo "$new"
  else
    echo Dockerfile.app
  fi
}

out=()
if [[ -z "$only" || "$only" == app ]]; then
  out+=("APP_IMAGE_REF=$(build app "$LLM_BAWT_DIR" "$app_ref" . "$(app_dockerfile)")")
fi
if [[ -z "$only" || "$only" == frontend ]]; then
  out+=("TENANT_FRONTEND_IMAGE_REF=$(build frontend "$BAWTHUB_DIR" "$frontend_ref" frontend Dockerfile.vite)")
fi
if [[ -z "$only" || "$only" == bridge ]]; then
  # The Dockerfile's default BW_SERVER_URL is the operator's own vault; a
  # tenant image must not ship a pointer to it. Use Bitwarden's public default.
  out+=("AGENT_BRIDGE_IMAGE_REF=$(build agent-bridge "$LLM_BAWT_DIR" "$app_ref" . Dockerfile.agent-bridge \
    --build-arg BW_SERVER_URL=https://vault.bitwarden.com)")
fi
# Opt-in only: the CPU embed image (torch + baked MiniLM) is large and slow.
if [[ "$only" == embed ]]; then
  git -C "$LLM_BAWT_DIR" cat-file -e "$app_ref:Dockerfile.embed-cpu" 2>/dev/null || \
    [[ -f "$LLM_BAWT_DIR/Dockerfile.embed-cpu" ]] || die "llm-bawt at $app_ref has no Dockerfile.embed-cpu"
  out+=("EMBED_IMAGE=$(build embed "$LLM_BAWT_DIR" "$app_ref" . Dockerfile.embed-cpu)")
fi
# Opt-in only: the PDF converter (torch + Docling + baked models) is about 2.5 GB.
if [[ "$only" == docconv ]]; then
  git -C "$LLM_BAWT_DIR" cat-file -e "$app_ref:Dockerfile.docconv-cpu" 2>/dev/null || \
    [[ -f "$LLM_BAWT_DIR/Dockerfile.docconv-cpu" ]] || die "llm-bawt at $app_ref has no Dockerfile.docconv-cpu"
  out+=("DOCCONV_IMAGE_REF=$(build docconv "$LLM_BAWT_DIR" "$app_ref" . Dockerfile.docconv-cpu)")
fi
if [[ "$only" == ops-worker ]]; then
  # Match the base in llm-bawt's publish-tenant-app workflow. The tenant
  # bootstrap accepts the local worker by image ID, not by mutable tag.
  ops_base="python:3.12-slim@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b"
  worker="$(build ops-worker "$LLM_BAWT_DIR" "$app_ref" . docker/Dockerfile.ops-worker \
    --build-arg "OPS_PYTHON_BASE=$ops_base")"
  worker_id="$(docker image inspect --format '{{.Id}}' "$worker")" || die "could not inspect the local Ops worker image"
  [[ "$worker_id" =~ ^sha256:[0-9a-f]{64}$ ]] || die "Docker did not return a valid Ops worker image ID"
  out+=("OPS_WORKER_IMAGE_REF=$worker_id")
fi

echo
echo "# tenant.env (test tenants only):"
echo "IMAGE_SOURCE=local"
printf '%s\n' "${out[@]}"
