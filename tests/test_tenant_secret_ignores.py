"""TASK-2507: secrets bootstrap.sh writes beside the manifest never reach git
or a root-context image build, for the default tenant and nested copies."""

import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SECRETS = (
    ".owner-setup-code",
    ".postgres-password",
    ".access",
    ".llm-bawt-secret-key",
    ".bridge-token-secret",
    ".master-key",
)


def test_git_ignores_bootstrap_secrets():
    copies = ("tenant.env.before-settings", "tenant.env.install-4242")
    paths = [f"deploy/{name}" for name in SECRETS + copies] + [
        f"deploy/vm/{name}" for name in SECRETS + copies
    ]
    out = subprocess.run(
        ["git", "check-ignore", "--no-index", "--stdin"],
        cwd=ROOT,
        input="\n".join(paths) + "\n",
        capture_output=True,
        text=True,
        check=False,
    )
    assert sorted(out.stdout.split()) == sorted(paths), out.stdout + out.stderr


def test_root_dockerignore_excludes_bootstrap_secrets():
    patterns = {
        line.strip() for line in (ROOT / ".dockerignore").read_text().splitlines()
    }
    for name in SECRETS + ("tenant.env", "tenant.env.*"):
        assert f"deploy/{name}" in patterns, name
        assert f"deploy/**/{name}" in patterns, name
    assert "!deploy/tenant.env.example" in patterns


def test_backend_image_build_context_is_allowlisted():
    patterns = [
        line.strip()
        for line in (ROOT / "Dockerfile.dockerignore").read_text().splitlines()
        if line.strip() and not line.startswith("#")
    ]
    assert patterns[0] == "**"
    assert {line for line in patterns if line.startswith("!")} == {
        "!Dockerfile",
        "!pyproject.toml",
        "!uv.lock",
        "!README.md",
        "!LICENSE",
        "!voices.yaml",
        "!bawthub/",
        "!bawthub/**",
    }
    dockerfile = (ROOT / "Dockerfile").read_text().splitlines()
    assert [line for line in dockerfile if line.startswith("COPY ")] == [
        "COPY pyproject.toml uv.lock README.md LICENSE voices.yaml ./",
        "COPY bawthub/ ./bawthub/",
    ]


def test_the_example_manifest_stays_tracked():
    out = subprocess.run(
        ["git", "check-ignore", "--no-index", "-q", "deploy/tenant.env.example"],
        cwd=ROOT,
        check=False,
    )
    assert out.returncode == 1, "deploy/tenant.env.example must not be ignored"
