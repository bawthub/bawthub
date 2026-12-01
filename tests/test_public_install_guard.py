"""Public-install fixtures; no Docker daemon, registry, or real release pins."""

import hashlib
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from typing import Any, TypedDict

from deploy.public_install_guard import (
    InstallInputError,
    check_local_runtime,
    check_source_pair,
    checked_descriptor,
)


class ReleaseFixture(TypedDict):
    sources: dict[str, dict[str, str]]
    database_images: dict[str, str]


def digest(digit: str) -> str:
    return "sha256:" + digit * 64


def release_fixture() -> ReleaseFixture:
    return {
        "sources": {
            "bawthub": {"commit": "a" * 40, "tree": "b" * 40},
            "llm-bawt": {"commit": "c" * 40, "tree": "d" * 40},
        },
        "database_images": {
            "redis": f"redis@{digest('e')}",
            "postgres": f"pgvector/pgvector@{digest('f')}",
        },
    }


def verified(fixture: ReleaseFixture) -> dict:
    raw = json.dumps(fixture).encode()
    return checked_descriptor(raw, hashlib.sha256(raw).hexdigest())


def git(repo: Path, *args: str) -> str:
    return subprocess.check_output(["git", "-C", str(repo), *args], text=True).strip()


class PublicSourceGuardTests(unittest.TestCase):
    def test_rejects_tampered_descriptor_before_using_either_pin(self):
        raw = json.dumps(release_fixture()).encode()
        with self.assertRaisesRegex(InstallInputError, "trusted SHA-256"):
            checked_descriptor(raw + b" ", hashlib.sha256(raw).hexdigest())

    def test_rejects_unpinned_and_ambiguous_inputs(self):
        fixture = release_fixture()
        del fixture["sources"]["llm-bawt"]
        with self.assertRaisesRegex(InstallInputError, "both public source pins"):
            verified(fixture)
        fixture = release_fixture()
        fixture["sources"]["bawthub"]["commit"] = "main"
        with self.assertRaisesRegex(InstallInputError, "full commit and tree"):
            verified(fixture)
        fixture = release_fixture()
        fixture["database_images"]["redis"] = "redis:7-alpine"
        with self.assertRaisesRegex(InstallInputError, "upstream digest pin"):
            verified(fixture)
        raw = b'{"sources":{},"sources":{}}'
        with self.assertRaisesRegex(InstallInputError, "duplicate descriptor field"):
            checked_descriptor(raw, hashlib.sha256(raw).hexdigest())

    def test_both_explicit_checkouts_must_match_commit_and_tree(self):
        descriptor = release_fixture()
        with tempfile.TemporaryDirectory() as directory:
            checkouts = {}
            for name in ("bawthub", "llm-bawt"):
                repo = Path(directory) / name
                repo.mkdir()
                checkouts[name] = repo
                git(repo, "init", "-q")
                (repo / "fixture.txt").write_text(name)
                git(repo, "add", "fixture.txt")
                git(
                    repo,
                    "-c",
                    "user.name=Fixture",
                    "-c",
                    "user.email=fixture@example.org",
                    "commit",
                    "-qm",
                    "fixture",
                )
                descriptor["sources"][name] = {
                    "commit": git(repo, "rev-parse", "HEAD"),
                    "tree": git(repo, "rev-parse", "HEAD^{tree}"),
                }
            check_source_pair(verified(descriptor), checkouts)
            with self.assertRaisesRegex(
                InstallInputError, "both explicit public checkouts"
            ):
                check_source_pair(
                    verified(descriptor), {"bawthub": checkouts["bawthub"]}
                )
            wrong_repo = {**checkouts, "llm-bawt": checkouts["bawthub"]}
            with self.assertRaisesRegex(
                InstallInputError, "llm-bawt: checkout does not match"
            ):
                check_source_pair(verified(descriptor), wrong_repo)
            descriptor["sources"]["bawthub"]["tree"] = "9" * 40
            with self.assertRaisesRegex(
                InstallInputError, "bawthub: checkout does not match"
            ):
                check_source_pair(verified(descriptor), checkouts)


class LocalRuntimeGuardTests(unittest.TestCase):
    def setUp(self):
        self.descriptor = verified(release_fixture())
        refs = {
            "app": "localhost/bawthub/app:cccccccccccc",
            "frontend": "localhost/bawthub/frontend:aaaaaaaaaaaa",
            "agent-bridge": "localhost/bawthub/agent-bridge:cccccccccccc",
            "local-model-bridge": "localhost/bawthub/embed:cccccccccccc",
            "ops-worker": "localhost/bawthub/ops-worker:cccccccccccc",
        }
        self.ids = {name: digest(str(i)) for i, name in enumerate(refs, 1)}
        self.local_engine = {ref: self.ids[name] for name, ref in refs.items()}
        self.services: dict[str, dict[str, Any]] = {
            name: {"image": ref, "pull_policy": "never"}
            for name, ref in refs.items()
            if name != "ops-worker"
        }
        self.services["ops-reconciler"] = {
            "image": refs["app"],
            "pull_policy": "never",
            "environment": {
                "LLM_BAWT_OPS_WORKER_IMAGE": self.ids["ops-worker"],
                "LLM_BAWT_OPS_RECONCILER_IMAGE": self.ids["app"],
            },
        }
        for name, ref in self.descriptor["database_images"].items():
            self.services[name] = {"image": ref}
        self.inspects = []

    def check(self):
        def inspect(ref: str) -> str:
            self.inspects.append(ref)
            if ref not in self.local_engine:
                raise subprocess.CalledProcessError(1, "docker image inspect")
            return self.local_engine[ref]

        check_local_runtime(
            self.descriptor, {"services": self.services}, self.ids, inspect
        )

    def test_accepts_only_expected_local_builds_and_database_pins(self):
        self.check()
        self.assertCountEqual(self.inspects, self.local_engine)

    def test_rejects_private_registry_or_mirror_before_inspect(self):
        for remote in ("ghcr.io/bawthub", "127.0.0.1:5000/bawthub"):
            with self.subTest(remote=remote):
                self.services["frontend"]["image"] = f"{remote}/frontend@{digest('1')}"
                with self.assertRaisesRegex(
                    InstallInputError, "frontend: rendered image"
                ):
                    self.check()
                self.assertEqual(self.inspects, [])

    def test_rejects_mutable_database_fallback_and_extra_service(self):
        self.services["redis"]["image"] = "redis:7-alpine"
        with self.assertRaisesRegex(InstallInputError, "redis: rendered image"):
            self.check()
        self.services["redis"]["image"] = self.descriptor["database_images"]["redis"]
        self.services["voice"] = {"image": "unverified:latest"}
        with self.assertRaisesRegex(InstallInputError, "unexpected services"):
            self.check()
        self.assertEqual(self.inspects, [])

    def test_rejects_local_tag_if_compose_could_pull_or_build(self):
        del self.services["app"]["pull_policy"]
        with self.assertRaisesRegex(InstallInputError, "app:.*must not pull"):
            self.check()
        self.services["app"]["pull_policy"] = "never"
        self.services["app"]["build"] = {"context": "."}
        with self.assertRaisesRegex(InstallInputError, "app: rendered image"):
            self.check()
        self.assertEqual(self.inspects, [])

    def test_rejects_ops_worker_registry_fallback(self):
        env = self.services["ops-reconciler"]["environment"]
        env["LLM_BAWT_OPS_WORKER_IMAGE"] = f"ghcr.io/bawthub/ops-worker@{digest('1')}"
        with self.assertRaisesRegex(InstallInputError, "verified local worker"):
            self.check()
        self.assertEqual(self.inspects, [])

    def test_rejects_ops_reconciler_tag_or_wrong_image_id(self):
        service = self.services["ops-reconciler"]
        for wrong in (service["image"], self.ids["ops-worker"]):
            with self.subTest(wrong=wrong):
                service["environment"]["LLM_BAWT_OPS_RECONCILER_IMAGE"] = wrong
                with self.assertRaisesRegex(InstallInputError, "reconciler image IDs"):
                    self.check()
                self.assertEqual(self.inspects, [])

    def test_rejects_missing_image_or_retagged_local_image(self):
        ref = self.services["local-model-bridge"]["image"]
        del self.local_engine[ref]
        with self.assertRaisesRegex(InstallInputError, "local-model-bridge: missing"):
            self.check()
        self.local_engine[ref] = digest("0")
        with self.assertRaisesRegex(
            InstallInputError, "local-model-bridge: local image differs"
        ):
            self.check()
