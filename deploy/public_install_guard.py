"""Checks for the public text-profile installer; no acquisition or startup.

The launcher must already be trusted and get the descriptor digest through
an authenticated publisher channel, not from the descriptor download. It
must use the verified commits (not working-tree files) for builds and deploy
scripts, and render and start the same Compose inputs on the same Docker host.
"""

import hashlib
import json
import os
import re
import subprocess
from pathlib import Path
from typing import Callable

_GIT_OID = re.compile(r"[0-9a-f]{40}")
_IMAGE_ID = re.compile(r"sha256:[0-9a-f]{64}")
_SOURCE_NAMES = ("bawthub", "llm-bawt")
_DB_REPOS = {
    "redis": {"redis", "docker.io/library/redis"},
    "postgres": {"pgvector/pgvector", "docker.io/pgvector/pgvector"},
}


class InstallInputError(ValueError):
    """Public release inputs are missing, unverifiable or outside the profile."""


def _keys(value, names):
    return isinstance(value, dict) and value.keys() == set(names)


def _matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def _no_duplicate_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise InstallInputError("duplicate descriptor field")
        result[key] = value
    return result


def checked_descriptor(raw: bytes, trusted_sha256: str) -> dict:
    """Validate the exact descriptor bytes before using any parsed field."""
    if hashlib.sha256(raw).hexdigest() != trusted_sha256:
        raise InstallInputError("release descriptor does not match its trusted SHA-256")
    try:
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=_no_duplicate_keys)
    except (UnicodeError, json.JSONDecodeError) as exc:
        raise InstallInputError("invalid release descriptor JSON") from exc
    if not _keys(data, ("sources", "database_images")) or not _keys(
        data["sources"], _SOURCE_NAMES
    ):
        raise InstallInputError("descriptor requires both public source pins")
    for name, pin in data["sources"].items():
        if not _keys(pin, ("commit", "tree")) or not all(
            _matches(_GIT_OID, pin[key]) for key in ("commit", "tree")
        ):
            raise InstallInputError(f"{name}: expected full commit and tree pins")
    if not _keys(data["database_images"], _DB_REPOS):
        raise InstallInputError("descriptor requires both database image pins")
    for service, ref in data["database_images"].items():
        repo, _, digest = ref.partition("@") if isinstance(ref, str) else ("", "", "")
        if repo not in _DB_REPOS[service] or not _matches(_IMAGE_ID, digest):
            raise InstallInputError(f"{service}: expected an upstream digest pin")
    return data


def check_source_pair(descriptor: dict, checkouts: dict[str, Path]) -> None:
    """Check both explicitly acquired worktrees, without any fetch or fallback."""
    if not _keys(checkouts, _SOURCE_NAMES):
        raise InstallInputError("both explicit public checkouts are required")
    # Ignore injected alternate object stores/config and replacement refs. Do
    # not lazy-fetch missing objects from even an explicitly supplied checkout.
    env = {key: val for key, val in os.environ.items() if not key.startswith("GIT_")}
    env.update(GIT_NO_REPLACE_OBJECTS="1", GIT_NO_LAZY_FETCH="1", GIT_ALLOW_PROTOCOL="")
    for name in _SOURCE_NAMES:
        repo = checkouts[name].resolve()
        if not (repo / ".git").exists():
            raise InstallInputError(f"{name}: expected an explicit Git checkout")
        try:
            head, tree = (
                subprocess.check_output(
                    ["git", "-C", str(repo), "rev-parse", "--verify", ref],
                    text=True,
                    stderr=subprocess.DEVNULL,
                    env=env,
                ).strip()
                for ref in ("HEAD", "HEAD^{tree}")
            )
        except (OSError, subprocess.CalledProcessError) as exc:
            raise InstallInputError(f"{name}: could not verify checkout") from exc
        pin = descriptor["sources"][name]
        if head != pin["commit"] or tree != pin["tree"]:
            raise InstallInputError(f"{name}: checkout does not match the release pin")


def _local_build_refs(descriptor: dict) -> dict[str, str]:
    front = descriptor["sources"]["bawthub"]["commit"][:12]
    backend = descriptor["sources"]["llm-bawt"]["commit"][:12]
    return {
        "app": f"localhost/bawthub/app:{backend}",
        "frontend": f"localhost/bawthub/frontend:{front}",
        "agent-bridge": f"localhost/bawthub/agent-bridge:{backend}",
        "local-model-bridge": f"localhost/bawthub/embed:{backend}",
        "ops-worker": f"localhost/bawthub/ops-worker:{backend}",
    }


def check_local_runtime(
    descriptor: dict,
    compose: dict,
    built_ids: dict[str, str],
    inspect_local_id: Callable[[str], str],
) -> None:
    """Check the rendered Compose JSON and IDs captured from this invocation's builds.

    inspect_local_id must only do a local Docker image inspect, never pull.
    Only the two descriptor-pinned database images may be acquired separately;
    the caller must not use an unscoped `compose pull` or override pull policy.
    """
    refs = _local_build_refs(descriptor)
    if not _keys(built_ids, refs) or not all(
        _matches(_IMAGE_ID, image) for image in built_ids.values()
    ):
        raise InstallInputError("expected local image IDs for all five source builds")
    local_services = {key: ref for key, ref in refs.items() if key != "ops-worker"}
    local_services["ops-reconciler"] = refs["app"]
    images = {**local_services, **descriptor["database_images"]}
    services = compose.get("services") if isinstance(compose, dict) else None
    if not _keys(services, images):
        raise InstallInputError("unexpected services in the public text profile")
    for name, ref in images.items():
        service = services[name]
        if (
            not isinstance(service, dict)
            or service.get("image") != ref
            or "build" in service
        ):
            raise InstallInputError(f"{name}: rendered image is not the expected input")
        if name in local_services and service.get("pull_policy") != "never":
            raise InstallInputError(f"{name}: source-built service must not pull")
    ops_env = services["ops-reconciler"].get("environment")
    # The process executor requires immutable IDs here, even though Compose
    # starts the reconciler from the app tag verified against that same ID.
    if (
        not isinstance(ops_env, dict)
        or ops_env.get("LLM_BAWT_OPS_WORKER_IMAGE") != built_ids["ops-worker"]
        or ops_env.get("LLM_BAWT_OPS_RECONCILER_IMAGE") != built_ids["app"]
    ):
        raise InstallInputError(
            "Ops must use the verified local worker and reconciler image IDs"
        )
    for name, ref in refs.items():
        try:
            observed = inspect_local_id(ref)
        except (OSError, subprocess.CalledProcessError) as exc:
            raise InstallInputError(f"{name}: missing locally built image") from exc
        if observed != built_ids[name]:
            raise InstallInputError(f"{name}: local image differs from build receipt")
