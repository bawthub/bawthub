"""TASK-1123: bootstrap must validate before Docker and fail closed on readiness."""

import contextlib
import hashlib
import json
import os
import re
import shutil
import signal as os_signal
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

DEPLOY = Path(__file__).resolve().parents[1] / "deploy"


# A public export ships the pins its release's pin commit fills in blank
# (TASK-2589), so fixtures give each blank pin a published-shape digest.
_PIN_PACKAGES = {
    "TENANT_FRONTEND": "frontend",
    "POCKET": "pocket-tts",
    "MOSHI": "moshi-server",
}


def fill_blank_pins(text: str) -> str:
    def fill(match: "re.Match[str]") -> str:
        key = match[1]
        name = _PIN_PACKAGES.get(key, key.lower().replace("_", "-"))
        digest = hashlib.sha256(key.encode()).hexdigest()
        return f"{key}_IMAGE_REF=ghcr.io/bawthub/public-{name}@sha256:{digest}"

    return re.sub(r"^([A-Z_]+)_IMAGE_REF=$", fill, text, flags=re.M)


class BootstrapTests(unittest.TestCase):
    BRIDGE_REF = "ghcr.io/bawthub/agent-bridge@sha256:" + "e" * 64
    PLAYWRIGHT_REF = "docker.io/mcp/playwright@sha256:" + "1" * 64
    CRAWL4AI_REF = "docker.io/unclecode/crawl4ai:0.9.0@sha256:" + "2" * 64
    FERNET = "A" * 42 + "Q="
    OTHER_FERNET = "B" * 42 + "Q="
    # Like curl, consume -H @- before replying; closing stdin early races
    # bootstrap's header writer and can fail its pipefail readiness probe.
    CURL_READ_STDIN_HEADERS = (
        'case " $* " in *" -H @- "*) cat >/dev/null || exit 7;; esac\n'
    )

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        shutil.copytree(DEPLOY, self.root / "deploy")
        example = self.root / "deploy/tenant.env.example"
        example.write_text(fill_blank_pins(example.read_text()))
        self.bin = self.root / "bin"
        self.bin.mkdir()
        docker = self.bin / "docker"
        docker.write_text(
            "#!/usr/bin/env python3\n"
            "import json, os, sys, pathlib, shutil\n"
            "rendered = pathlib.Path(os.environ['DOCKER_CALLS']).parent / 'rendered'\n"
            "for arg in sys.argv:\n"
            "  if arg.endswith('/houses.compose.yml') and pathlib.Path(arg).exists():\n"
            "    rendered.mkdir(exist_ok=True)\n"
            "    shutil.copyfile(arg, rendered / 'houses.compose.yml')\n"
            "    candidate_pool = pathlib.Path(arg).with_name('houses.json')\n"
            "    if candidate_pool.exists(): shutil.copyfile(candidate_pool, rendered / 'houses.json')\n"
            "with open(os.environ['DOCKER_CALLS'], 'a') as f: f.write(json.dumps({\n"
            "  'args': sys.argv[1:], 'manifest': os.environ.get('TENANT_ENV'),\n"
            "  'name': os.environ.get('TENANT_NAME'), 'origin': os.environ.get('AGENT_ORIGIN'),\n"
            "  'db_url': os.environ.get('FRONTEND_DATABASE_URL'),\n"
            "  'voice_db_url': os.environ.get('VOICE_DATABASE_URL'),\n"
            "  'access': {k: os.environ.get(k) for k in ('ACCESS', 'BAWTHUB_AUTH_SESSIONS',\n"
            "    'BAWTHUB_AUTH_URL', 'BAWTHUB_IDENTITY_HEADERS',\n"
            "    'BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY', 'APP_PUBLISH_PREFIX', 'LLM_BAWT_PUBLIC_ORIGIN')},\n"
            "  'db_password': os.environ.get('LLM_BAWT_POSTGRES_PASSWORD'),\n"
            "  'app_ref': os.environ.get('APP_IMAGE_REF'),\n"
            "  'https': {k: os.environ.get(k) for k in ('HTTPS_DOMAIN', 'HTTPS_DNS_PROVIDER',\n"
            "    'HTTPS_PORT', 'HTTPS_DNS_ENV_FILE', 'FRONTEND_PUBLISH_PREFIX')},\n"
            "  'enforce': {k: os.environ.get(k) for k in ('LLM_BAWT_API_AUTH_MODE',\n"
            "    'LLM_BAWT_MCP_AUTH_MODE', 'LLM_BAWT_HOST_GUARD', 'LLM_BAWT_ALLOWED_HOSTS')},\n"
            "}) + '\\n')\n"
            "parts = json.loads(os.environ.get('FAKE_DOCKER_FAILED_PARTS', '{}'))\n"
            "if parts and rendered.with_name('core-down').exists():\n"
            "  if sys.argv[1:3] == ['ps', '-aq']: print('\\n'.join(parts)); sys.exit(0)\n"
            "  if sys.argv[1] == 'inspect' and sys.argv[2] in parts:\n"
            "    print(json.dumps([dict(Id=n, State=parts[n], Config=dict(Labels={'com.docker.compose.service': n}))\n"
            "      for n in sys.argv[2:]])); sys.exit(0)\n"
            "if sys.argv[-2:] == ['config', '--images']:\n"
            "  print(os.environ.get('FAKE_DOCKER_IMAGES', '')); sys.exit(0)\n"
            "if sys.argv[-3:] == ['config', '--format', 'json']:\n"
            "  print(os.environ.get('FAKE_DOCKER_CONFIG', '{}')); sys.exit(0)\n"
            "if sys.argv[1] == 'pull' and sys.argv[2] == os.environ.get('FAKE_DOCKER_MISSING_REF'):\n"
            "  tries = sum(json.loads(c)['args'] == sys.argv[1:] for c in open(os.environ['DOCKER_CALLS']))\n"
            "  if tries <= int(os.environ['FAKE_DOCKER_MISSING_TIMES']):\n"
            "    print('Error response from daemon: ' + sys.argv[2] + ': not found'); sys.exit(1)\n"
            "if sys.argv[1:4] == ['image', 'ls', '--digests']:\n"
            "  print(os.environ.get('FAKE_DOCKER_LOCAL_DIGESTS', '')); sys.exit(0)\n"
            "if any('llm_bawt.api_auth' in a for a in sys.argv):\n"
            "  print(os.environ.get('FAKE_DOCKER_AUTH_MODES', 'LLM_BAWT_API_AUTH_MODE enforce\\n'\n"
            "    'LLM_BAWT_MCP_AUTH_MODE enforce\\nLLM_BAWT_HOST_GUARD enforce')); sys.exit(0)\n"
            "if (len(sys.argv) == 5 and sys.argv[1:4] == ['ps', '-aq', '--filter']) or (sys.argv[1:4] == ['volume', 'ls', '-q']\\\n"
            "    and not any(a.startswith('name=^') for a in sys.argv)):\n"
            "  if os.environ.get('FAKE_DOCKER_DETECT_FAIL') == '1': sys.exit(1)\n"
            "  print(os.environ.get('FAKE_DOCKER_PROJECT_IDS' if sys.argv[1] == 'ps' else 'FAKE_DOCKER_PROJECT_VOLUMES', ''))\n"
            "  sys.exit(0)\n"
            "if any(a.endswith('/prisma') for a in sys.argv) and os.environ.get('FAKE_DOCKER_FAIL_MIGRATE_REF')\\\n"
            "    and os.environ.get('TENANT_FRONTEND_IMAGE_REF') == os.environ['FAKE_DOCKER_FAIL_MIGRATE_REF']: sys.exit(1)\n"
            "if any('llm_bawt.secret_guard' in a for a in sys.argv):\n"
            "  sys.stdin.read()\n"
            "  print(os.environ.get('FAKE_DOCKER_SECRET_FINDINGS', ''))\n"
            "  sys.exit(int(os.environ.get('FAKE_DOCKER_SECRET_RC', '0')))\n"
            "if 'up' in sys.argv and '--wait' in sys.argv and 'app' in sys.argv and os.environ.get('FAKE_DOCKER_FAIL_APP_REF')\\\n"
            "    and os.environ.get('APP_IMAGE_REF') == os.environ['FAKE_DOCKER_FAIL_APP_REF']: sys.exit(9)\n"
            "if sys.argv[1:3] == ['ps', '-a'] and any('com.docker.compose.service' in a for a in sys.argv):\n"
            "  print(os.environ.get('FAKE_DOCKER_OBSERVED', '')); sys.exit(0)\n"
            "if any('lib/storage.ts' in a for a in sys.argv) and os.environ.get('FAKE_DOCKER_STORAGE_ERROR'):\n"
            "  print(os.environ['FAKE_DOCKER_STORAGE_ERROR'], file=sys.stderr); sys.exit(1)\n"
            "if 'logs' in sys.argv and sys.argv[-1] == 'frontend':\n"
            "  print(os.environ.get('FAKE_DOCKER_FRONTEND_LOGS', '')); sys.exit(0)\n"
            "if os.environ.get('FAKE_DOCKER_FAIL_EXEC') == '1' and 'exec' in sys.argv: sys.exit(9)\n"
            "if sys.argv[-2:] == ['config', '--services']:\n"
            "  print(os.environ.get('FAKE_DOCKER_SERVICES', 'app\\nfrontend\\nredis\\nagent-bridge\\npostgres\\nhouse-h1\\nhouse-h2'))\n"
            "  sys.exit(0)\n"
            "if 'up' in sys.argv and '--wait' in sys.argv and 'app' in sys.argv:\n"
            "  if os.environ.get('FAKE_DOCKER_CORE_DOWN') == '1': rendered.with_name('core-down').touch(); sys.exit(9)\n"
            "  pool = next(pathlib.Path(a).with_name('houses.json') for a in sys.argv if a.endswith('/houses.compose.yml'))\n"
            "  overlay = pool.with_name('houses.compose.yml').read_text()\n"
            "  mount = next(line for line in overlay.splitlines() if '/run/llm-bawt-house-pool:ro' in line)\n"
            "  advertised = pathlib.Path(mount.split('\"')[1].split(':/run/')[0]) / 'houses.json'\n"
            "  (rendered / 'pool-at-core-start.json').write_text(advertised.read_text())\n"
            "states = json.loads(os.environ.get('FAKE_DOCKER_CORE_STATES', '{}'))\n"
            "if sys.argv[1] == 'compose' and sys.argv[-3:-1] == ['ps', '-aq']:\n"
            "  print('id-' + sys.argv[-1] if sys.argv[-1] in states else ''); sys.exit(0)\n"
            "if sys.argv[1:3] == ['inspect', '--format'] and sys.argv[-1][3:] in states:\n"
            "  print(states[sys.argv[-1][3:]]); sys.exit(0)\n"
            "if 'ps' in sys.argv and '--status' in sys.argv:\n"
            "  if os.environ.get('FAKE_DOCKER_RUNNING_FAILS') == '1' and '--services' in sys.argv: sys.exit(42)\n"
            "  print(os.environ.get('FAKE_DOCKER_RUNNING', '')); sys.exit(0)\n"
            "if 'ps' in sys.argv and any('.Publishers' in a for a in sys.argv):\n"
            "  print(os.environ.get('FAKE_DOCKER_PUBLISHERS', '')); sys.exit(0)\n"
            "if 'ps' in sys.argv and '--format' in sys.argv and os.environ.get('FAKE_DOCKER_HOUSES_DOWN') != '1':\n"
            "  print('\\n'.join(f'house-h{i} healthy' for i in range(1, 17)))\n"
            "  if os.environ.get('FAKE_DOCKER_TOOLS_DOWN') != '1': print('playwright-mcp healthy\\ncrawl4ai healthy')\n"
            "  sys.exit(0)\n"
            "if sys.argv[1:3] == ['ps', '-aq'] and os.environ.get('FAKE_DOCKER_PS_FAIL_SERVICE')\\\n"
            "    and sys.argv[-1].endswith('=' + os.environ['FAKE_DOCKER_PS_FAIL_SERVICE']): sys.exit(1)\n"
            "if sys.argv[1:3] == ['ps', '-aq']: print(os.environ.get('FAKE_DOCKER_OPS_IDS', '')); sys.exit(0)\n"
            "if os.environ.get('FAKE_DOCKER_NO_IMAGE') == '1' and sys.argv[1:3] == ['image', 'inspect']: sys.exit(1)\n"
            "if sys.argv[-1] == 'scripts/tenant-db-init.mjs':\n"
            "  print(os.environ.get('FAKE_DOCKER_DB_PREFLIGHT', '')); sys.exit(int(os.environ.get('FAKE_DOCKER_DB_PREFLIGHT_RC', '0')))\n"
            "if sys.argv[-1] == 'scripts/tenant-db-preview-role.mjs':\n"
            "  sys.exit(int(os.environ.get('FAKE_DOCKER_PREVIEW_LOGIN_RC', '0')))\n"
            "if 'import llm_bawt.vault_import' in sys.argv:\n"
            "  sys.exit(int(os.environ.get('FAKE_DOCKER_VAULT_PREFLIGHT_RC', '0')))\n"
            "if sys.argv[-2:] == ['-m', 'llm_bawt.vault_import']:\n"
            "  print(json.dumps({'name': 'OPENAI_API_KEY', 'outcome': 'imported'}))\n"
            "  sys.exit(int(os.environ.get('FAKE_DOCKER_VAULT_RC', '0')))\n"
            "if any('cloning_available' in a for a in sys.argv):\n"
            "  sys.exit(0 if os.environ.get('FAKE_DOCKER_POCKET_CLONING') == '1' else 1)\n"
            "if 'bawthub.tts.seed_pocket_preset' in sys.argv and os.environ.get('FAKE_DOCKER_POCKET_CLONING') == '1':\n"
            "  sys.exit(1)  # a voice image without the fix never seeds in cloning mode\n"
            "if 'bawthub.tts.seed_pocket_preset' in sys.argv and os.environ.get('FAKE_DOCKER_SEED_RC'):\n"
            "  sys.exit(int(os.environ['FAKE_DOCKER_SEED_RC']))\n"
            "if any(a.endswith(':/c:ro') for a in sys.argv) and os.environ.get('FAKE_DOCKER_KEY_STATES'):\n"
            "  states = pathlib.Path(os.environ['FAKE_DOCKER_KEY_STATES'])\n"
            "  seq = states.read_text().split()\n"
            "  print(seq[0]); states.write_text(' '.join(seq[1:] or seq)); sys.exit(0)\n"
            "if any(a.endswith(':/c') for a in sys.argv): sys.exit(0)\n"
            "mounts = json.loads(os.environ.get('FAKE_DOCKER_MOUNTS', '[]'))  # [id, source, dest, content or null]\n"
            "if sys.argv[1:3] == ['ps', '-q'] and sys.argv[-1].startswith('label=com.docker.compose.project='):\n"
            "  print('\\n'.join(dict.fromkeys(m[0] for m in mounts))); sys.exit(0)\n"
            "if sys.argv[1:3] == ['inspect', '--format'] and '.Mounts' in sys.argv[3]:\n"
            "  print('\\n'.join('|'.join(m[:3]) for m in mounts)); sys.exit(0)\n"
            "if sys.argv[1] == 'exec' and sys.argv[3:4] == ['cat']:\n"
            "  held = next(m[3] for m in mounts if m[0] == sys.argv[2] and m[2] == sys.argv[4])\n"
            "  if held is None: sys.exit(1)\n"
            "  sys.stdout.write(held); sys.exit(0)\n"
            "if sys.argv[1:3] == ['ps', '-q'] and any(a.startswith('volume=') for a in sys.argv):\n"
            "  print(os.environ.get('FAKE_DOCKER_VOLUME_IDS', ''))\n"
            "  sys.exit(int(os.environ.get('FAKE_DOCKER_VOLUME_IDS_RC', '0')))\n"
            "if sys.argv[1:3] == ['volume', 'ls'] and any(a.startswith('name=^') for a in sys.argv):\n"
            "  states = os.environ.get('FAKE_DOCKER_KEY_VOLUME_RCS')\n"
            "  if states:\n"
            "    p = pathlib.Path(states); seq = p.read_text().split()\n"
            "    p.write_text(' '.join(seq[1:] or seq))\n"
            "    if seq[0] != '0': sys.exit(int(seq[0]))\n"
            "  print(os.environ.get('FAKE_DOCKER_KEY_VOLUME', 'tenant_app-config')); sys.exit(0)\n"
            "if any('secret.key' in a for a in sys.argv):\n"
            "  key = os.environ.get('FAKE_DOCKER_APP_SECRET')\n"
            "  if key is None: sys.exit(3)\n"
            "  print(key); sys.exit(int(os.environ.get('FAKE_DOCKER_APP_SECRET_RC', '0')))\n"
        )
        docker.chmod(0o755)
        # Only test bootstrap's handoff here; the real shared driver has its own
        # tests. This stub never calls Docker or the app and only writes fixtures.
        (self.root / "deploy/house_reconcile_host.py").write_text(
            "import json, os, pathlib, sys\n"
            "settings_path = pathlib.Path(sys.argv[sys.argv.index('--settings') + 1])\n"
            "settings = json.loads(settings_path.read_text())\n"
            "root = pathlib.Path(os.environ['DOCKER_CALLS']).parent\n"
            "rendered = root / 'rendered'\n"
            "rendered.mkdir(exist_ok=True)\n"
            "for key, name in [('desired_compose_file', 'houses.compose.yml'), ('desired_pool_file', 'houses.json')]:\n"
            "  (rendered / name).write_text(pathlib.Path(settings[key]).read_text())\n"
            "pool = pathlib.Path(settings['pool_file'])\n"
            "with (root / 'driver-calls').open('a') as out:\n"
            "  out.write(json.dumps(dict(settings=settings, args=sys.argv[1:], count=os.environ['HOUSES'],\n"
            "    pool_before=pool.read_text() if pool.exists() else None,\n"
            "    docker_calls=len(pathlib.Path(os.environ['DOCKER_CALLS']).read_text().splitlines())\n"
            "      if pathlib.Path(os.environ['DOCKER_CALLS']).exists() else 0)) + '\\n')\n"
            "if os.environ.get('FAKE_DRIVER_FAIL') == '1': sys.exit(8)\n"
            "if '--apply' in sys.argv:\n"
            "  pool.parent.mkdir(parents=True, exist_ok=True)\n"
            "  for src, dst in [('desired_compose_file', 'compose_file'), ('desired_pool_file', 'pool_file')]:\n"
            "    pathlib.Path(settings[dst]).write_text(pathlib.Path(settings[src]).read_text())\n"
        )
        curl = self.bin / "curl"
        curl.write_text("#!/bin/sh\nexit 7\n")
        curl.chmod(0o755)
        self.calls = self.root / "docker-calls"
        self.env = dict(
            os.environ,
            PATH=f"{self.bin}:{os.environ['PATH']}",
            HOME=str(self.root),
            DOCKER_CALLS=str(self.calls),
            VERIFY_TIMEOUT_SECONDS="1",
            # Core tenant tests exercise the no-voice path; voice tests opt in
            # through their manifest (the manifest is sourced after the env).
            VOICE="off",
            APP_IMAGE_REF="ghcr.io/bawthub/app@sha256:" + "d" * 64,
            TENANT_FRONTEND_IMAGE_REF=(
                "ghcr.io/bawthub/tenant-frontend@sha256:" + "c" * 64
            ),
            AGENT_BRIDGE_IMAGE_REF=self.BRIDGE_REF,
            OPS_WORKER_IMAGE_REF="ghcr.io/bawthub/ops-worker@sha256:" + "f" * 64,
            PLAYWRIGHT_MCP_IMAGE_REF=self.PLAYWRIGHT_REF,
            CRAWL4AI_IMAGE_REF=self.CRAWL4AI_REF,
            # Most tests cover other features under an explicit posture; the
            # access tests (TASK-2390) drop it to exercise detection.
            ACCESS="trusted-lan",
            # Host access (TASK-2895) probes the real machine's sshd and then
            # waits up to 60 s for the bridge's key. On a host running sshd
            # (the self-hosted runners) every `up` stalled past its timeout.
            HOST_ACCESS="0",
            # TASK-2924: never install a launchd/systemd update runner on the
            # machine running the tests; its own tests use stub managers.
            UPDATE_RUNNER="0",
            # TASK-2902: never reach GitHub; a missing local source fails fast.
            BAWTHUB_SOURCE_REPO=f"file://{self.root}/no-such-source",
            LLM_BAWT_SOURCE_REPO=f"file://{self.root}/no-such-source",
        )
        for key in (
            "PUBLISH_APP_PORTS",
            "BAWTHUB_AUTH_SESSIONS",
            "BAWTHUB_AUTH_URL",
            "BAWTHUB_IDENTITY_HEADERS",
            "BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY",
            "LLM_BAWT_PUBLIC_ORIGIN",
            "MODE",
            "AGENT_TOOLS",
            "TENANT_NAME",
            "COMPOSE_PROJECT_NAME",
            "GPU",
            "EXTERNAL_POSTGRES_HOST",
            "EXTERNAL_POSTGRES_PORT",
            "EXTERNAL_POSTGRES_USER",
            "EXTERNAL_POSTGRES_PASSWORD",
            "EXTERNAL_POSTGRES_DATABASE",
            "EXTERNAL_FRONTEND_DATABASE_URL",
            "EXTERNAL_REDIS_URL",
            "EMBED_IMAGE",
            "LLM_BAWT_POSTGRES_PASSWORD",
            "LLM_BAWT_POSTGRES_HOST",
            "LLM_BAWT_POSTGRES_PORT",
            "AGENT_ORIGIN",
            "BAWTHUB_MASTER_KEY",
            "POCKET_IMAGE_REF",
            "VOICE_BACKEND_IMAGE_REF",
            "EXTERNAL_VOICE_URL",
            "LLM_BAWT_SECRET_KEY",
            "LLM_BAWT_SECRET_KEY_FILE",
            "BRIDGE_CLAUDE_TOKEN_SECRET",
            "BRIDGE_CLAUDE_TOKEN_SECRET_FILE",
            "FAKE_DOCKER_APP_SECRET",
            "FAKE_DOCKER_APP_SECRET_RC",
            "FAKE_DOCKER_VAULT_PREFLIGHT_RC",
            "FAKE_DOCKER_VAULT_RC",
        ):
            self.env.pop(key, None)

    def run_bootstrap(
        self, manifest: str, action: str = "config", *, default: bool = False
    ) -> subprocess.CompletedProcess[str]:
        path = (
            self.root / "deploy/tenant.env" if default else self.root / "alternate.env"
        )
        path.write_text(manifest)
        env = self.env.copy()
        if not default:
            env["TENANT_ENV"] = str(path)
        else:
            env.pop("TENANT_ENV", None)
        return subprocess.run(
            [str(self.root / "deploy/bootstrap.sh"), *action.split()],
            env=env,
            text=True,
            capture_output=True,
            timeout=60,
        )

    def expect_healthy(self) -> None:
        """Verify returns as soon as all is well, so a busy machine may take its time.

        The one second it otherwise gets can be over before its first look.
        """
        self.env["VERIFY_TIMEOUT_SECONDS"] = "45"

    @contextlib.contextmanager
    def expect_giving_up(self):
        """Verify waits this out, but looks at least once."""
        before = self.env["VERIFY_TIMEOUT_SECONDS"]
        self.env["VERIFY_TIMEOUT_SECONDS"] = "10"
        try:
            yield
        finally:
            self.env["VERIFY_TIMEOUT_SECONDS"] = before

    def docker_calls(self):
        if not self.calls.exists():
            return []
        return [json.loads(line) for line in self.calls.read_text().splitlines()]

    def test_example_manifest_is_shell_syntax_valid(self):
        subprocess.run(
            ["bash", "-n", str(self.root / "deploy/tenant.env.example")], check=True
        )

    def test_default_and_alternate_manifests_use_same_compose_env_file(self):
        default = self.run_bootstrap(
            "MODE=prod\nLLM_BAWT_POSTGRES_PASSWORD=sample\n", default=True
        )
        self.assertEqual(default.returncode, 0, default.stderr)
        local = self.docker_calls()[-1]
        self.assertEqual(local["manifest"], str(self.root / "deploy/tenant.env"))
        self.assertEqual(local["name"], "bawthub")
        self.assertFalse((self.root / "deploy/.master-key").exists())
        self.calls.unlink()
        alt = self.run_bootstrap(
            "MODE=prod\nTENANT_NAME=secondtenant\nFRONTEND_PORT=38883\n"
            "LLM_BAWT_POSTGRES_PASSWORD='a#@b'\n"
        )
        self.assertEqual(alt.returncode, 0, alt.stderr)
        other = self.docker_calls()[-1]
        self.assertEqual(other["manifest"], str(self.root / "alternate.env"))
        self.assertEqual(other["name"], "secondtenant")
        self.assertEqual(other["origin"], "http://localhost:38883")
        self.assertIn("a%23%40b", other["db_url"])
        self.assertNotEqual(other["name"], local["name"])

    def test_missing_and_placeholder_values_fail_before_docker(self):
        # An unset local DB password is generated or loaded (TASK-2390); a
        # placeholder is still refused.
        for manifest, missing in (
            (
                "MODE=prod\nLLM_BAWT_POSTGRES_PASSWORD='<PLACEHOLDER>'\n",
                "LLM_BAWT_POSTGRES_PASSWORD",
            ),
            (
                "MODE=prod\nLLM_BAWT_POSTGRES_PASSWORD=sample\nOPENAI_API_KEY='<PLACEHOLDER>'\n",
                "OPENAI_API_KEY",
            ),
            ("MODE=prod\nEXTERNAL_POSTGRES_USER=someone\n", "EXTERNAL_POSTGRES_HOST"),
        ):
            result = self.run_bootstrap(manifest, "up")
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(missing, result.stderr)
            self.assertEqual(self.docker_calls(), [])

    def test_unavailable_features_fail_before_docker(self):
        for setting in (
            "MODE=invalid",
            "GPU=1",
            "EMBED_IMAGE=ghcr.io/bawthub/embed:latest",
            "EXTERNAL_REDIS_URL=redis://redis:6379/0",
        ):
            result = self.run_bootstrap(
                "MODE=prod\nLLM_BAWT_POSTGRES_PASSWORD=sample\n" + setting + "\n", "up"
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(self.docker_calls(), [])

    def test_published_embed_image_must_be_digest_pinned(self):
        # TASK-2448: ghcr.io/bawthub/embed is published; only a digest pin is accepted.
        result = self.run_bootstrap(
            "MODE=prod\nLLM_BAWT_POSTGRES_PASSWORD=sample\n"
            "EMBED_IMAGE=ghcr.io/bawthub/embed:latest\n",
            "up",
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ghcr.io/bawthub/embed@sha256", result.stderr)
        self.assertEqual(self.docker_calls(), [])

    def test_dev_requires_source_before_docker_and_selects_overlay(self):
        manifest = "MODE=dev\nVOICE=off\nLLM_BAWT_POSTGRES_PASSWORD=sample\n"
        result = self.run_bootstrap(manifest)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("DEV_SOURCE_DIR", result.stderr)
        self.assertEqual(self.docker_calls(), [])

        source = self.root / "llm-bawt"
        (source / "src").mkdir(parents=True)
        for file in ("pyproject.toml", "uv.lock", "server.sh", "README.md", "LICENSE"):
            (source / file).touch()
        result = self.run_bootstrap(manifest + f"DEV_SOURCE_DIR={source}\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(
            any(
                arg.endswith("docker-compose.dev.yml")
                for arg in self.docker_calls()[-1]["args"]
            )
        )

    def test_dev_up_syncs_dependencies_before_starting_app(self):
        source = self.root / "llm-bawt"
        (source / "src").mkdir(parents=True)
        for file in ("pyproject.toml", "uv.lock", "server.sh", "README.md", "LICENSE"):
            (source / file).touch()
        self.run_bootstrap(
            f"MODE=dev\nVOICE=off\nDEV_SOURCE_DIR={source}\nBRIDGE_SSH=0\n"
            "LLM_BAWT_POSTGRES_PASSWORD=sample\n",
            "up",
        )
        calls = [call["args"] for call in self.docker_calls()]
        sync = next(i for i, args in enumerate(calls) if "sync" in args)
        start = next(
            i
            for i, args in enumerate(calls)
            if "up" in args and "--wait" in args and "app" in args[args.index("up") :]
        )
        self.assertLess(sync, start)
        self.assertIn("--locked", calls[sync])

    def test_dev_reload_only_syncs_on_lock_change_and_restarts_target_services(self):
        source = self.root / "llm-bawt"
        (source / "src").mkdir(parents=True)
        for file in ("pyproject.toml", "uv.lock", "server.sh", "README.md", "LICENSE"):
            (source / file).touch()
        manifest = (
            f"MODE=dev\nVOICE=off\nDEV_SOURCE_DIR={source}\n"
            "LLM_BAWT_POSTGRES_PASSWORD=sample\n"
        )
        self.write_curl('{"ready": true, "backend": "claude-code"}')
        result = self.run_bootstrap(manifest, "dev-reload")
        self.assertEqual(result.returncode, 0, result.stderr)
        # verify's house readiness reads `compose ps`, and its agent probe reads
        # the service token with `compose exec`; neither changes anything.
        calls = [
            c["args"]
            for c in self.docker_calls()
            if "ps" not in c["args"] and "exec" not in c["args"]
        ]
        self.assertEqual(len(calls), 2)
        self.assertEqual(
            calls[0][-6:], ["up", "-d", "--no-deps", "app", "agent-bridge", "workspace"]
        )
        self.assertEqual(calls[1][-4:], ["restart", "app", "agent-bridge", "workspace"])
        self.calls.unlink()
        self.env["DEV_DEPS_CHANGED"] = "1"
        result = self.run_bootstrap(manifest, "dev-reload")
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = [
            c["args"]
            for c in self.docker_calls()
            if "ps" not in c["args"] and "exec" not in c["args"]
        ]
        self.assertEqual(len(calls), 3)
        self.assertIn("sync", calls[0])
        self.assertEqual(
            calls[1][-6:], ["up", "-d", "--no-deps", "app", "agent-bridge", "workspace"]
        )
        self.assertEqual(calls[2][-4:], ["restart", "app", "agent-bridge", "workspace"])
        self.calls.unlink()
        self.assertNotEqual(self.run_bootstrap(self.BASE, "dev-reload").returncode, 0)

    def _dev_frontend_manifest(self) -> str:
        source = self.root / "llm-bawt"
        (source / "src").mkdir(parents=True, exist_ok=True)
        for file in ("pyproject.toml", "uv.lock", "server.sh", "README.md", "LICENSE"):
            (source / file).touch()
        frontend = self.root / "bawthub-frontend"
        for file in (
            "package.json",
            "pnpm-lock.yaml",
            "hot-reloading.Dockerfile",
            "scripts/dev-deps-sync.sh",
            "prisma/schema.prisma",
        ):
            (frontend / file).parent.mkdir(parents=True, exist_ok=True)
            (frontend / file).touch()
        return (
            f"MODE=dev\nVOICE=off\nBRIDGE_SSH=0\nDEV_SOURCE_DIR={source}\n"
            f"DEV_FRONTEND_SOURCE_DIR={frontend}\nLLM_BAWT_POSTGRES_PASSWORD=sample\n"
        )

    def test_dev_frontend_is_opt_in_validated_and_selects_its_overlay(self):
        manifest = self._dev_frontend_manifest()
        result = self.run_bootstrap(manifest)
        self.assertEqual(result.returncode, 0, result.stderr)
        args = self.docker_calls()[-1]["args"]
        overlays = [a.rsplit("/", 1)[-1] for a in args if a.endswith(".yml")]
        self.assertLess(
            overlays.index("docker-compose.dev.yml"),
            overlays.index("docker-compose.dev-frontend.yml"),
        )
        self.calls.unlink()
        # Without it the frontend stays the pinned image.
        plain = "".join(
            line + "\n"
            for line in manifest.splitlines()
            if not line.startswith("DEV_FRONTEND")
        )
        self.run_bootstrap(plain)
        self.assertFalse(
            any(a.endswith("dev-frontend.yml") for a in self.docker_calls()[-1]["args"])
        )
        self.calls.unlink()
        for bad in (
            "DEV_FRONTEND_SOURCE_DIR=relative/frontend",
            f"DEV_FRONTEND_SOURCE_DIR={self.root / 'llm-bawt'}",
        ):
            result = self.run_bootstrap(plain + bad + "\n")
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("DEV_FRONTEND_SOURCE_DIR", result.stderr)
            self.assertEqual(self.docker_calls(), [])
        prod = self.run_bootstrap(
            "MODE=prod\nLLM_BAWT_POSTGRES_PASSWORD=sample\n"
            f"DEV_FRONTEND_SOURCE_DIR={self.root / 'bawthub-frontend'}\n"
        )
        self.assertNotEqual(prod.returncode, 0)
        self.assertIn("requires MODE=dev", prod.stderr)
        self.assertEqual(self.docker_calls(), [])

    def test_dev_frontend_up_syncs_dependencies_before_migrations(self):
        self.run_bootstrap(self._dev_frontend_manifest(), "up")
        calls = [call["args"] for call in self.docker_calls()]
        sync = next(i for i, a in enumerate(calls) if "scripts/dev-deps-sync.sh" in a)
        self.assertEqual(calls[sync][-2:], ["scripts/dev-deps-sync.sh", "true"])
        self.assertIn("stop", calls[sync - 1])
        migrate = next(
            i for i, a in enumerate(calls) if "migrate" in a and "deploy" in a
        )
        self.assertLess(sync, migrate)

    def test_up_skips_migrations_when_a_newer_release_has_them_all(self):
        """TASK-3971: a newer release's failed migration must not block going back."""
        source = (DEPLOY.parent / "frontend/scripts/tenant-db-init.mjs").read_text()
        line = re.findall(r'NOTHING_TO_MIGRATE = "([^"]+)"', source)[0]
        manifest = "MODE=prod\nLLM_BAWT_POSTGRES_PASSWORD=sample\n"
        for output, code, migrates, starts in (
            ("[tenant-db] preflight passed", "0", True, True),
            ("[tenant-db] preflight passed\n" + line, "0", False, True),
            ("", "1", False, False),
        ):
            with self.subTest(output=output, code=code):
                self.calls.unlink(missing_ok=True)
                self.env.update(
                    FAKE_DOCKER_DB_PREFLIGHT=output, FAKE_DOCKER_DB_PREFLIGHT_RC=code
                )
                result = self.run_bootstrap(manifest, "up")
                calls = [call["args"] for call in self.docker_calls()]
                self.assertEqual(any("migrate" in a for a in calls), migrates)
                self.assertEqual(
                    any("up" in a and "app" in a for a in calls), starts, result.stderr
                )
                self.assertIn(output, result.stderr)

    PREVIEW_LOGIN = "scripts/tenant-db-preview-role.mjs"

    def preview_file(self, name: str) -> str:
        return (self.secrets_dir() / "files" / name).read_text()

    def test_up_gives_previews_their_own_login_after_the_migrations(self):
        """TASK-4024: nothing a house is given opens the installation itself."""
        manifest = self.TENANT + "HOUSE_PREVIEW=on\n"
        self.run_bootstrap(manifest, "up")
        calls = [call["args"] for call in self.docker_calls()]
        migrate = next(i for i, a in enumerate(calls) if "migrate" in a)
        login = next(i for i, a in enumerate(calls) if a[-1] == self.PREVIEW_LOGIN)
        app = next(i for i, a in enumerate(calls) if "up" in a and "app" in a)
        self.assertLess(migrate, login)
        self.assertLess(login, app)
        password = self.preview_file("PREVIEW_DATABASE_PASSWORD")
        token = self.preview_file("PREVIEW_TOKEN")
        self.assertRegex(password, r"^[0-9a-f]{64}$")
        self.assertRegex(token, r"^[0-9a-f]{64}$")
        self.assertNotEqual(password, token)
        # A house gets the fingerprint of its own gate token (housePreviewGate.ts).
        for house in ("h1", "h2"):
            gate_token = hashlib.sha256(f"{token}:{house}".encode()).hexdigest()
            self.assertEqual(
                self.preview_file(f"PREVIEW_GATE_{house}"),
                hashlib.sha256(gate_token.encode()).hexdigest(),
            )
        self.assertEqual(
            self.preview_file("PREVIEW_DATABASE_URL"),
            f"postgresql://bawthub_frontend_preview:{password}@postgres:5432/bawthub_frontend?schema=public",
        )
        self.assertNotIn(password, json.dumps(calls))
        # Kept on the next run: running houses hold them.
        self.run_bootstrap(manifest, "up")
        self.assertEqual(self.preview_file("PREVIEW_DATABASE_PASSWORD"), password)
        self.assertEqual(self.preview_file("PREVIEW_TOKEN"), token)

    def test_a_preview_login_that_cannot_be_made_only_warns(self):
        for code, said in (
            ("3", "Have a database administrator create the login"),
            ("1", "previews load no data"),
        ):
            with self.subTest(code=code):
                # A login that worked before is withheld again.
                self.env["FAKE_DOCKER_PREVIEW_LOGIN_RC"] = "0"
                self.run_bootstrap(self.TENANT + "HOUSE_PREVIEW=on\n", "up")
                self.assertTrue(self.preview_file("PREVIEW_DATABASE_URL"))
                self.calls.unlink(missing_ok=True)
                self.env["FAKE_DOCKER_PREVIEW_LOGIN_RC"] = code
                result = self.run_bootstrap(self.TENANT + "HOUSE_PREVIEW=on\n", "up")
                self.assertIn(said, result.stderr)
                self.assertEqual(self.preview_file("PREVIEW_DATABASE_URL"), "")
                self.assertNotIn(
                    self.preview_file("PREVIEW_DATABASE_PASSWORD"), result.stderr
                )
                self.assertTrue(
                    any(
                        "up" in c["args"] and "app" in c["args"]
                        for c in self.docker_calls()
                    )
                )

    def test_a_refused_login_still_in_use_restarts_the_houses(self):
        """The URL is withheld first, so a restarted preview can't use it."""
        self.env["FAKE_DOCKER_PREVIEW_LOGIN_RC"] = "4"
        self.env["FAKE_DOCKER_RUNNING"] = "app\nhouse-h1\nhouse-h2"
        result = self.run_bootstrap(self.TENANT + "HOUSE_PREVIEW=on\n", "up")
        self.assertIn("previews load no data", result.stderr)
        self.assertEqual(self.preview_file("PREVIEW_DATABASE_URL"), "")
        calls = [c["args"] for c in self.docker_calls()]
        houses = ["house-h1", "house-h2"]
        restart = next(i for i, a in enumerate(calls) if "restart" in a)
        self.assertEqual(calls[restart][-2:], houses)
        # The house step refuses houses that are still starting.
        self.assertIn("--wait", calls[restart + 1])
        self.assertEqual(calls[restart + 1][-2:], houses)
        # Not knowing which houses run is no reason to leave them connected.
        self.env["FAKE_DOCKER_RUNNING_FAILS"] = "1"
        result = self.run_bootstrap(self.TENANT + "HOUSE_PREVIEW=on\n", "up")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("could not list the houses", result.stderr)

    def test_no_preview_login_without_previews(self):
        self.run_bootstrap(self.TENANT + "HOUSE_PREVIEW=off\n", "up")
        self.assertFalse(
            any(c["args"][-1] == self.PREVIEW_LOGIN for c in self.docker_calls())
        )

    def test_external_database_preview_url_never_carries_the_real_login(self):
        external = (
            "MODE=prod\nTENANT_NAME=agenttenant\nHOUSE_PREVIEW=on\nEXTERNAL_POSTGRES_HOST=db.example.test\n"
            "EXTERNAL_POSTGRES_USER=app\nEXTERNAL_POSTGRES_PASSWORD=sample\n"
            "EXTERNAL_POSTGRES_DATABASE=app\nEXTERNAL_FRONTEND_DATABASE_URL="
        )
        for url, expected in (
            (
                "postgresql://web:realpw@db.example.test:6432/web?sslmode=require",
                "postgresql://web_preview:{}@db.example.test:6432/web?sslmode=require",
            ),
            (
                "postgres://web@db.example.test/web",
                "postgres://web_preview:{}@db.example.test/web",
            ),
            ("postgresql://db.example.test/web?user=web&password=realpw", ""),
        ):
            with self.subTest(url=url):
                result = self.run_bootstrap(f"{external}'{url}'\n", "up")
                self.assertEqual(
                    self.preview_file("PREVIEW_DATABASE_URL"),
                    expected.format(self.preview_file("PREVIEW_DATABASE_PASSWORD")),
                    result.stderr,
                )
                self.assertEqual(
                    "previews get no database" in result.stderr, not expected
                )
        long = "w" * 60
        self.run_bootstrap(
            f"{external}'postgresql://web:realpw@db.example.test/{long}'\n", "up"
        )
        self.assertRegex(self.preview_file("PREVIEW_DATABASE_URL"), r"://preview_\d+:")

    def test_dev_frontend_reload_syncs_only_when_inputs_changed_or_stopped(self):
        manifest = self._dev_frontend_manifest()
        self.write_curl('{"ready": true, "backend": "claude-code"}')

        def changing_calls():
            return [
                c["args"]
                for c in self.docker_calls()
                if "ps" not in c["args"] and "exec" not in c["args"]
            ]

        # Code-only push to a running dev frontend: HMR, no restart.
        self.env.update(FAKE_DOCKER_RUNNING="frontend\napp", DEV_RELOAD_PYTHON="0")
        result = self.run_bootstrap(manifest, "dev-reload")
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = changing_calls()
        self.assertEqual(calls[0][-5:], ["up", "-d", "--no-deps", "--wait", "frontend"])
        self.assertEqual(
            calls[1][-6:], ["up", "-d", "--no-deps", "app", "agent-bridge", "workspace"]
        )
        self.assertFalse(any("restart" in c for c in calls))  # frontend-only push
        self.assertFalse(any("scripts/dev-deps-sync.sh" in c for c in calls))
        self.calls.unlink()
        # Dependency/schema change: stop, sync + migrate, then start.
        self.env["DEV_FRONTEND_CHANGED"] = "1"
        result = self.run_bootstrap(manifest, "dev-reload")
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = changing_calls()
        self.assertEqual(calls[0][-2:], ["stop", "frontend"])
        self.assertEqual(
            calls[1][-4:],
            [
                "scripts/dev-deps-sync.sh",
                "/app/node_modules/.bin/prisma",
                "migrate",
                "deploy",
            ],
        )
        self.assertEqual(calls[2][-1], self.PREVIEW_LOGIN)
        self.assertEqual(calls[3][-5:], ["up", "-d", "--no-deps", "--wait", "frontend"])
        self.calls.unlink()
        # A stopped frontend (first enable) also syncs before starting.
        self.env.update(
            DEV_FRONTEND_CHANGED="0", FAKE_DOCKER_RUNNING="app", DEV_RELOAD_PYTHON="1"
        )
        result = self.run_bootstrap(manifest, "dev-reload")
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = changing_calls()
        self.assertTrue(any("scripts/dev-deps-sync.sh" in c for c in calls))
        self.assertEqual(
            calls[-1][-4:], ["restart", "app", "agent-bridge", "workspace"]
        )
        self.calls.unlink()
        self.env["DEV_FRONTEND_CHANGED"] = "yes"
        self.assertNotEqual(self.run_bootstrap(manifest, "dev-reload").returncode, 0)

    def test_dev_frontend_overlay_keeps_tenant_wiring(self):
        import yaml

        class ComposeLoader(yaml.SafeLoader):
            pass

        # Compose's merge tags (!override) read as their plain value here.
        def override(loader: yaml.SafeLoader, node: yaml.Node) -> list:
            assert isinstance(node, yaml.SequenceNode)
            return loader.construct_sequence(node)

        ComposeLoader.add_constructor("!override", override)
        overlay = yaml.load(
            (DEPLOY / "compose/docker-compose.dev-frontend.yml").read_text(),
            ComposeLoader,
        )
        frontend = overlay["services"]["frontend"]
        self.assertEqual(frontend["ports"], ["${FRONTEND_PORT:-3000}:5173"])
        self.assertEqual(frontend["build"]["dockerfile"], "hot-reloading.Dockerfile")
        self.assertEqual(frontend["pull_policy"], "build")
        self.assertIn("/app/node_modules", " ".join(frontend["volumes"]))
        # No DB, env or token wiring of its own: the base service's stays.
        # Its only variable keeps pnpm's store out of Vite's watched tree.
        self.assertEqual(
            frontend["environment"],
            ["npm_config_store_dir=/app/node_modules/.pnpm-store"],
        )
        # Hono starts only once the app has exported the service token.
        self.assertEqual(
            frontend["depends_on"], {"app": {"condition": "service_healthy"}}
        )
        app_env = overlay["services"]["app"]["environment"]
        self.assertIn("LLM_BAWT_TASK_API_URL=http://frontend:3001", app_env)
        self.assertIn("BAWTHUB_UPLOADS_INTERNAL_URL=http://frontend:3001", app_env)
        self.assertEqual(self.docker_calls(), [])

    def test_verify_and_up_return_failure_when_health_stays_down(self):
        manifest = (
            "MODE=prod\nTENANT_NAME=secondtenant\nLLM_BAWT_POSTGRES_PASSWORD=sample\n"
        )
        verify = self.run_bootstrap(manifest, "verify")
        self.assertNotEqual(verify.returncode, 0)
        self.assertIn("readiness timed out", verify.stderr)
        up = self.run_bootstrap(manifest, "up")
        self.assertNotEqual(up.returncode, 0)
        self.assertIn("readiness timed out", up.stderr)
        self.assertTrue(any("run" in call["args"] for call in self.docker_calls()))

    def test_up_no_longer_provisions_the_retired_vault(self):
        # TASK-1477: the pgcrypto vault and its master key are retired. A fresh
        # `up` mints no master key and never creates pgcrypto/vault.secrets.
        self.run_bootstrap(
            "MODE=prod\nTENANT_NAME=secondtenant\nLLM_BAWT_POSTGRES_PASSWORD=sample\n",
            "up",
        )
        self.assertFalse(
            (self.root / ".config/bawthub/secondtenant/.master-key").exists()
        )
        flat = json.dumps(self.docker_calls())
        self.assertNotIn("pgcrypto", flat)
        self.assertNotIn("vault", flat)

    POCKET_REFS = (
        "POCKET_IMAGE_REF=ghcr.io/bawthub/pocket-tts@sha256:" + "a" * 64 + "\n"
        "VOICE_BACKEND_IMAGE_REF=ghcr.io/bawthub/voice-backend@sha256:"
        + "b"
        * 64
        + "\n"
        "TENANT_FRONTEND_IMAGE_REF=ghcr.io/bawthub/tenant-frontend@sha256:"
        + "c" * 64
        + "\n"
    )

    def test_invalid_core_image_refs_fail_before_docker_in_all_voice_modes(self):
        for voice in ("pocket", "live", "external", "off"):
            self.env.pop("APP_IMAGE_REF", None)
            result = self.run_bootstrap(
                f"MODE=prod\nVOICE={voice}\nLLM_BAWT_POSTGRES_PASSWORD=sample\n",
                "up",
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("APP_IMAGE_REF must be a published", result.stderr)
            self.assertEqual(self.docker_calls(), [])
        self.env["APP_IMAGE_REF"] = "ghcr.io/bawthub/app@sha256:" + "d" * 64
        self.env.pop("TENANT_FRONTEND_IMAGE_REF", None)
        result = self.run_bootstrap(
            "MODE=prod\nVOICE=off\nLLM_BAWT_POSTGRES_PASSWORD=sample\n",
            "up",
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "TENANT_FRONTEND_IMAGE_REF must be ghcr.io/bawthub/frontend", result.stderr
        )
        self.assertEqual(self.docker_calls(), [])

    def test_canonical_frontend_digest_and_legacy_pins_are_accepted(self):
        for image in ("frontend", "tenant-frontend", "public-frontend"):
            self.env["TENANT_FRONTEND_IMAGE_REF"] = (
                f"ghcr.io/bawthub/{image}@sha256:" + "c" * 64
            )
            result = self.run_bootstrap(
                "MODE=prod\nVOICE=off\nLLM_BAWT_POSTGRES_PASSWORD=sample\n",
                "config",
            )
            self.assertEqual(result.returncode, 0, result.stderr)
        self.env["TENANT_FRONTEND_IMAGE_REF"] = (
            "ghcr.io/bawthub/untrusted-frontend@sha256:" + "c" * 64
        )
        result = self.run_bootstrap(
            "MODE=prod\nVOICE=off\nLLM_BAWT_POSTGRES_PASSWORD=sample\n",
            "up",
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "TENANT_FRONTEND_IMAGE_REF must be ghcr.io/bawthub/frontend", result.stderr
        )
        # One docker call per accepted pin above; the refusal adds none.
        self.assertEqual(len(self.docker_calls()), 3)

    def test_public_package_pins_are_accepted(self):
        # TASK-2589: a public repository publishes to ghcr.io/bawthub/public-*.
        self.env["APP_IMAGE_REF"] = "ghcr.io/bawthub/public-app@sha256:" + "d" * 64
        self.env["AGENT_BRIDGE_IMAGE_REF"] = (
            "ghcr.io/bawthub/public-agent-bridge@sha256:" + "e" * 64
        )
        self.env["OPS_WORKER_IMAGE_REF"] = (
            "ghcr.io/bawthub/public-ops-worker@sha256:" + "f" * 64
        )
        result = self.run_bootstrap(self.BASE, "config")
        self.assertEqual(result.returncode, 0, result.stderr)
        public_voice = self.POCKET_REFS.replace("bawthub/", "bawthub/public-").replace(
            "public-tenant-frontend", "public-frontend"
        )
        result = self.run_bootstrap(
            "MODE=prod\nVOICE=pocket\nLLM_BAWT_POSTGRES_PASSWORD=sample\n"
            + public_voice,
            "config",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.env["APP_IMAGE_REF"] = "ghcr.io/bawthub/publicapp@sha256:" + "d" * 64
        result = self.run_bootstrap(self.BASE, "up")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("APP_IMAGE_REF must be a published", result.stderr)

    LOCAL_APP = "localhost/bawthub/app:44faae102d23"
    LOCAL_FRONTEND = "localhost/bawthub/frontend:6d0e1aab0365-dirty-0123456789ab"
    BASE = "MODE=prod\nVOICE=off\nLLM_BAWT_POSTGRES_PASSWORD=sample\n"

    def test_local_image_refs_require_explicit_local_source(self):
        # TASK-1292: published tenants must never accept a host-local build.
        self.env["APP_IMAGE_REF"] = self.LOCAL_APP
        result = self.run_bootstrap(self.BASE, "up")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("APP_IMAGE_REF must be a published", result.stderr)
        self.assertEqual(self.docker_calls(), [])

    def test_local_source_accepts_only_localhost_sha_tags(self):
        for app_ref in (
            "localhost/bawthub/app:latest",
            "bawthub-local/app:44faae102d23",  # would resolve on Docker Hub
            "docker.io/bawthub/app:44faae102d23",
            "localhost/bawthub/frontend:44faae102d23",  # wrong component
        ):
            self.env["APP_IMAGE_REF"] = app_ref
            result = self.run_bootstrap(self.BASE + "IMAGE_SOURCE=local\n", "up")
            self.assertNotEqual(result.returncode, 0, app_ref)
            self.assertIn("APP_IMAGE_REF must be", result.stderr)
            self.assertEqual(self.docker_calls(), [])
        result = self.run_bootstrap(self.BASE + "IMAGE_SOURCE=bogus\n", "up")
        self.assertIn("IMAGE_SOURCE must be published or local", result.stderr)
        self.assertEqual(self.docker_calls(), [])

    def test_local_source_config_resolves_local_and_published_refs(self):
        self.env["APP_IMAGE_REF"] = self.LOCAL_APP
        self.env["TENANT_FRONTEND_IMAGE_REF"] = self.LOCAL_FRONTEND
        result = self.run_bootstrap(self.BASE + "IMAGE_SOURCE=local\n", "config")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("TEST TENANT", result.stderr)
        # A published digest stays valid in local mode (mix and match).
        self.env["APP_IMAGE_REF"] = "ghcr.io/bawthub/app@sha256:" + "d" * 64
        result = self.run_bootstrap(self.BASE + "IMAGE_SOURCE=local\n", "config")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_local_source_up_fails_closed_when_image_is_absent(self):
        self.env["APP_IMAGE_REF"] = self.LOCAL_APP
        self.env["FAKE_DOCKER_NO_IMAGE"] = "1"
        result = self.run_bootstrap(self.BASE + "IMAGE_SOURCE=local\n", "up")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("is not on this Docker host", result.stderr)
        args = [call["args"] for call in self.docker_calls()]
        self.assertFalse(any("pull" in a or "up" in a for a in args), args)

    def test_local_source_up_pulls_only_missing_images(self):
        self.env["APP_IMAGE_REF"] = self.LOCAL_APP
        self.run_bootstrap(self.BASE + "IMAGE_SOURCE=local\n", "up")
        pulls = [c["args"] for c in self.docker_calls() if "pull" in c["args"]]
        self.assertEqual(len(pulls), 1, pulls)
        self.assertEqual(pulls[0][-2:], ["--policy", "missing"])

    # ── Release bundle: published pins served from a loopback registry ──

    APP_PIN = "ghcr.io/bawthub/app@sha256:" + "d" * 64

    def bundle_up(self, mirror: str | None = None, local: str = ""):
        self.env["FAKE_DOCKER_IMAGES"] = f"{self.APP_PIN}\n{self.PLAYWRIGHT_REF}\n"
        self.env["FAKE_DOCKER_NO_IMAGE"] = "1"
        self.env["FAKE_DOCKER_LOCAL_DIGESTS"] = local
        if mirror is not None:
            self.env["BAWTHUB_IMAGE_MIRROR"] = mirror
        manifest = self.BASE + "TENANT_OPS=0\n"
        result = self.run_bootstrap(manifest, "up")
        manifest_after = (self.root / "alternate.env").read_text()
        self.assertEqual(manifest_after, manifest)  # the pin itself never changes
        calls = self.docker_calls()
        pulls = [c["args"] for c in calls if "pull" in c["args"]]
        app_refs = {c["app_ref"] for c in calls if "up" in c["args"]}
        return result, pulls, app_refs

    def test_bundle_mirror_pulls_same_digest_and_runs_it_locally(self):
        result, pulls, app_refs = self.bundle_up("127.0.0.1:41234")
        mapped = "127.0.0.1:41234/bawthub/app@sha256:" + "d" * 64
        # TASK-2893: one plain `docker pull` per image, read for progress.
        self.assertIn(["pull", mapped], pulls, result.stderr)
        self.assertEqual(pulls[-1][-3:], ["pull", "--policy", "missing"])
        self.assertEqual(app_refs, {mapped}, result.stderr)
        self.assertIn(f"pin unchanged: {self.APP_PIN}", result.stderr)

    def missing_download(self, ref: str, times: int, mirror: str | None = None):
        """A first install's `up` whose registry denies `ref` this many times."""
        self.calls.unlink(missing_ok=True)
        self.env.update(
            BAWTHUB_FIRST_INSTALL="1",
            BAWTHUB_PULL_RETRY_WAITS="0 0 0",
            FAKE_DOCKER_MISSING_REF=ref,
            FAKE_DOCKER_MISSING_TIMES=str(times),
            FAKE_DOCKER_CONFIG=json.dumps(
                {
                    "services": {
                        "app": {"image": self.APP_PIN},
                        "playwright-mcp": {"image": self.PLAYWRIGHT_REF},
                    }
                }
            ),
        )
        result, pulls, _ = self.bundle_up(mirror)
        return result, pulls.count(["pull", ref])

    def test_a_brief_registry_fault_does_not_fail_a_first_install(self):
        result, tries = self.missing_download(self.APP_PIN, 1)
        self.assertEqual(tries, 2, result.stderr)
        self.assertNotIn("@core-download", result.stderr)
        self.assertNotIn("could not download BawtHub's images", result.stderr)

    def test_a_first_install_names_a_main_part_that_will_not_download(self):
        result, tries = self.missing_download(self.APP_PIN, 99)
        self.assertEqual((result.returncode, tries), (1, 4), result.stderr)
        self.assertIn("bootstrap: @core-download app\n", result.stderr)
        # An optional part's image is the installer's to switch off.
        result, tries = self.missing_download(self.PLAYWRIGHT_REF, 99)
        self.assertEqual((result.returncode, tries), (1, 4), result.stderr)
        self.assertNotIn("@core-download", result.stderr)
        # The same image served from a release bundle.
        mirror = "127.0.0.1:41234"
        mapped = f"{mirror}/bawthub/app@sha256:" + "d" * 64
        result, _ = self.missing_download(mapped, 99, mirror)
        self.assertEqual(result.returncode, 1)
        self.assertIn("bootstrap: @core-download app\n", result.stderr)

    def test_bundle_copy_already_loaded_is_reused_without_a_registry(self):
        digest = "sha256:" + "d" * 64
        _, pulls, app_refs = self.bundle_up(
            local=f"127.0.0.1:5999/bawthub/other {digest}\n"
            f"127.0.0.1:40001/bawthub/app {digest}\n"
        )
        self.assertFalse([p for p in pulls if p[0] == "pull"], pulls)
        self.assertEqual(pulls[-1][-3:], ["pull", "--policy", "missing"])
        self.assertEqual(app_refs, {f"127.0.0.1:40001/bawthub/app@{digest}"})

    def test_without_bundle_published_pins_pull_from_ghcr_as_before(self):
        result, pulls, app_refs = self.bundle_up()
        self.assertEqual(app_refs, {self.APP_PIN}, result.stderr)
        # Missing pins download one at a time (TASK-2893); compose then only
        # fills gaps.
        self.assertIn(["pull", self.APP_PIN], pulls, result.stderr)
        self.assertEqual(pulls[-1][-3:], ["pull", "--policy", "missing"])

    def test_published_pins_already_here_need_no_registry(self):
        # A settings change reruns up with every pin already pulled: no login
        # for the pinned digests, but a mutable tag still refreshes.
        tag = "registry.example.test/embed:stable"
        self.env["FAKE_DOCKER_IMAGES"] = (
            f"{self.APP_PIN}\n{self.PLAYWRIGHT_REF}\n{tag}\n"
        )
        result = self.run_bootstrap(self.BASE + "TENANT_OPS=0\n", "up")
        pulls = [c["args"] for c in self.docker_calls() if "pull" in c["args"]]
        self.assertTrue(pulls, result.stderr)
        self.assertEqual(pulls[-1][-3:], ["pull", "--policy", "missing"], result.stderr)
        self.assertIn(["pull", tag], pulls, result.stderr)
        self.assertFalse(
            [p for p in pulls if self.APP_PIN in p or self.PLAYWRIGHT_REF in p], pulls
        )

    def _stub_systemd(self):
        log = self.root / "systemctl-calls"
        for name in ("systemctl", "loginctl"):
            stub = self.bin / name
            stub.write_text(f'#!/bin/sh\necho "{name} $*" >> "{log}"\nexit 0\n')
            stub.chmod(0o755)
        return log

    def test_update_runner_installs_a_systemd_path_unit_and_mounts_its_dir(self):
        # TASK-2924: Settings › Updates asks this host runner to run the installer.
        log = self._stub_systemd()
        self.env["UPDATE_RUNNER"] = "1"
        result = self.run_bootstrap(self.BASE + "TENANT_OPS=0\n", "up")
        self.assertIn("update runner: on", result.stderr)
        units = self.root / ".config/systemd/user"
        path_units = list(units.glob("bawthub-update-runner-*.path"))
        self.assertEqual(len(path_units), 1, result.stderr)
        state = self.root / ".update-runner"
        self.assertIn(
            f"DirectoryNotEmpty={state}/spool/requests", path_units[0].read_text()
        )
        service = path_units[0].with_suffix(".service").read_text()
        self.assertIn("TimeoutStartSec=infinity", service)
        self.assertIn(
            f'"{state}/runner.sh" "{self.root}" "{state}" "{self.root}/alternate.env"',
            service,
        )
        self.assertEqual(
            (state / "runner.sh").read_text(), (DEPLOY / "update-runner.sh").read_text()
        )
        for sub in ("spool/incoming", "spool/requests"):
            self.assertEqual(oct((state / sub).stat().st_mode & 0o7777), "0o1777")
        for sub in ("spool", "public"):
            self.assertEqual(oct((state / sub).stat().st_mode & 0o7777), "0o755")
        # Other local accounts can't reach the spool (a request can rename).
        self.assertEqual(oct(state.stat().st_mode & 0o7777), "0o700")
        self.assertEqual(
            json.loads((state / "public/runner.json").read_text())["platform"],
            "systemd",
        )
        calls = log.read_text()
        self.assertIn("daemon-reload", calls)
        self.assertIn("enable --now bawthub-update-runner-", calls)
        compose_args = [a for c in self.docker_calls() for a in c["args"]]
        self.assertTrue(
            any(a.endswith("docker-compose.update-runner.yml") for a in compose_args),
            result.stderr,
        )
        # A rerun (as an update does) leaves unchanged units alone: no reload.
        log.unlink()
        self.run_bootstrap(self.BASE + "TENANT_OPS=0\n", "up")
        self.assertNotIn("daemon-reload", log.read_text())
        # UPDATE_RUNNER=0 removes it and stops mounting it.
        self.calls.unlink(missing_ok=True)
        self.env["UPDATE_RUNNER"] = "0"
        self.run_bootstrap(self.BASE + "TENANT_OPS=0\n", "up")
        self.assertEqual(list(units.glob("bawthub-update-runner-*")), [])
        self.assertFalse((state / "public/runner.json").exists())
        compose_args = [a for c in self.docker_calls() for a in c["args"]]
        self.assertFalse(any("update-runner" in a for a in compose_args))

    def test_update_runner_is_unavailable_without_a_user_service_manager(self):
        self.env["UPDATE_RUNNER"] = "1"
        no_manager = self.bin / "systemctl"
        no_manager.write_text("#!/bin/sh\nexit 1\n")
        no_manager.chmod(0o755)
        result = self.run_bootstrap(self.BASE + "TENANT_OPS=0\n", "up")
        self.assertIn("update runner: unavailable here", result.stderr)
        self.assertFalse((self.root / ".update-runner/public/runner.json").exists())
        compose_args = [a for c in self.docker_calls() for a in c["args"]]
        self.assertFalse(any("update-runner" in a for a in compose_args))

    def test_update_runner_is_not_installed_in_a_git_checkout(self):
        # A checkout follows its branch, not a release (TASK-2924 review).
        log = self._stub_systemd()
        (self.root / ".git").mkdir()
        self.env["UPDATE_RUNNER"] = "1"
        result = self.run_bootstrap(self.BASE + "TENANT_OPS=0\n", "up")
        self.assertNotIn("update runner: on", result.stderr)
        self.assertFalse((self.root / ".update-runner/public/runner.json").exists())
        self.assertFalse(log.exists() and "enable" in log.read_text())

    def test_bundle_mirror_must_be_loopback(self):
        for mirror in ("registry.example.com:5000", "http://127.0.0.1:5000"):
            self.calls.unlink(missing_ok=True)
            self.env["BAWTHUB_IMAGE_MIRROR"] = mirror
            self.env["FAKE_DOCKER_IMAGES"] = self.APP_PIN
            result = self.run_bootstrap(self.BASE + "TENANT_OPS=0\n", "up")
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("BAWTHUB_IMAGE_MIRROR must be", result.stderr)
            pulls = [c["args"] for c in self.docker_calls() if "pull" in c["args"]]
            self.assertEqual(pulls, [])

    def test_example_manifest_contains_published_image_digests(self):
        shipped = (DEPLOY / "tenant.env.example").read_text()
        self.assertNotIn("<64-hex", shipped)
        # Every pin the example sets is a published digest; a public export
        # may leave some blank for its release's pin commit to fill.
        for line in shipped.splitlines():
            key, _, ref = line.partition("=")
            if key.endswith("_IMAGE_REF") and ref:
                self.assertRegex(ref, r"^[a-z0-9./:_-]+@sha256:[0-9a-f]{64}$")
        example = (self.root / "deploy/tenant.env.example").read_text()
        result = self.run_bootstrap(
            example + "\nLLM_BAWT_POSTGRES_PASSWORD=sample\n", "config"
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_invalid_voice_settings_fail_before_docker(self):
        base = "MODE=prod\nLLM_BAWT_POSTGRES_PASSWORD=sample\n"
        for manifest, message in (
            (base + "VOICE=bogus\n", "VOICE must be pocket, live, external or off"),
            (base + "VOICE=pocket\n", "POCKET_IMAGE_REF"),
            (
                base
                + "VOICE=external\n"
                + self.POCKET_REFS
                + "EXTERNAL_VOICE_URL=https://user:pw@voice.example\n",
                "EXTERNAL_VOICE_URL",
            ),
        ):
            result = self.run_bootstrap(manifest, "up")
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(message, result.stderr)
            self.assertEqual(self.docker_calls(), [])

    def test_pocket_uses_voice_overlay_and_encoded_frontend_db(self):
        result = self.run_bootstrap(
            "MODE=prod\nTENANT_NAME=voicetenant\nVOICE=pocket\n"
            "LLM_BAWT_POSTGRES_PASSWORD='a#@b'\n" + self.POCKET_REFS
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        call = self.docker_calls()[-1]
        self.assertTrue(
            any(a.endswith("docker-compose.voice.yml") for a in call["args"])
        )
        self.assertIn("a%23%40b", call["voice_db_url"])
        self.assertIn("/bawthub_frontend?", call["voice_db_url"])
        self.assertEqual(call["voice_db_url"], call["db_url"])

    def test_voice_off_adds_no_voice_overlay(self):
        result = self.run_bootstrap("MODE=prod\nLLM_BAWT_POSTGRES_PASSWORD=sample\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        args = self.docker_calls()[-1]["args"]
        self.assertFalse(any("voice" in a for a in args))

    EXTERNAL_DB = (
        "EXTERNAL_POSTGRES_HOST=db.example\nEXTERNAL_POSTGRES_USER=u\n"
        "EXTERNAL_POSTGRES_PASSWORD='s3cr#t'\nEXTERNAL_POSTGRES_DATABASE=app\n"
        "EXTERNAL_FRONTEND_DATABASE_URL=postgresql://u:x@db.example:5432/fe\n"
    )

    # ── TASK-1293: agent bridge + agent-runtime secrets ──────────────────────
    TENANT = "MODE=prod\nVOICE=off\nTENANT_NAME=agenttenant\nLLM_BAWT_POSTGRES_PASSWORD=sample\n"

    def secrets_dir(self) -> Path:
        return self.root / ".config/bawthub/agenttenant"

    def test_bridge_image_ref_must_be_published_or_explicit_local(self):
        for ref in (
            "",
            "ghcr.io/bawthub/agent-bridge:latest",
            "ghcr.io/bawthub/bridge@sha256:" + "e" * 64,
            "localhost/bawthub/agent-bridge:44faae102d23",  # local without opt-in
        ):
            self.env["AGENT_BRIDGE_IMAGE_REF"] = ref
            result = self.run_bootstrap(self.TENANT, "up")
            self.assertNotEqual(result.returncode, 0, ref)
            self.assertIn("AGENT_BRIDGE_IMAGE_REF must be", result.stderr)
            self.assertEqual(self.docker_calls(), [])
        self.env["AGENT_BRIDGE_IMAGE_REF"] = (
            "localhost/bawthub/agent-bridge:44faae102d23"
        )
        result = self.run_bootstrap(self.TENANT + "IMAGE_SOURCE=local\n", "config")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(
            "agent-bridge=localhost/bawthub/agent-bridge:44faae102d23", result.stderr
        )

    def test_local_source_up_inspects_the_bridge_image(self):
        self.env["AGENT_BRIDGE_IMAGE_REF"] = (
            "localhost/bawthub/agent-bridge:44faae102d23"
        )
        self.env["FAKE_DOCKER_NO_IMAGE"] = "1"
        result = self.run_bootstrap(self.TENANT + "IMAGE_SOURCE=local\n", "up")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "agent-bridge:44faae102d23 is not on this Docker host", result.stderr
        )

    def test_up_generates_both_secrets_once_and_reuses_them(self):
        self.run_bootstrap(self.TENANT, "up")
        key_file = self.secrets_dir() / ".llm-bawt-secret-key"
        token_file = self.secrets_dir() / ".bridge-token-secret"
        key, token = key_file.read_text(), token_file.read_text()
        self.assertRegex(key, r"^[A-Za-z0-9_-]{43}=$")
        self.assertRegex(token, r"^[0-9a-f]{64}$")
        self.assertEqual(key_file.stat().st_mode & 0o777, 0o600)
        self.assertEqual(token_file.stat().st_mode & 0o777, 0o600)
        # The copy the bridge and houses mount, in a folder only the owner enters.
        mounted = self.secrets_dir() / "files/BRIDGE_CLAUDE_TOKEN_SECRET"
        self.assertEqual(mounted.read_text(), token)
        self.assertEqual(mounted.parent.stat().st_mode & 0o777, 0o700)
        inode = mounted.stat().st_ino
        self.run_bootstrap(self.TENANT, "up")
        self.assertEqual(key_file.read_text(), key)
        self.assertEqual(token_file.read_text(), token)
        self.assertEqual(mounted.stat().st_ino, inode)

    def test_bots_cannot_reach_the_broker_secret_through_their_container(self):
        """TASK-4897: Docker gives a container's environment to its health checks
        and to docker-init, where a bot can read it. The container starts as root
        to read a file instead, so root must never run anything a bot can write."""
        import yaml

        base = yaml.safe_load(
            (DEPLOY / "compose" / "docker-compose.base.yml").read_text()
        )["services"]
        result = self.run_bootstrap(self.TENANT + "HOUSES=2\n", "config")
        self.assertEqual(result.returncode, 0, result.stderr)
        houses = yaml.safe_load(self.houses_files()[0].read_text())["services"]
        for name, service in {
            "agent-bridge": base["agent-bridge"],
            "house-h1": houses["house-h1"],
            "house-h2": houses["house-h2"],
        }.items():
            with self.subTest(name):
                self.assertNotIn(
                    "BRIDGE_CLAUDE_TOKEN_SECRET", " ".join(service["environment"])
                )
                mounts = [
                    v
                    for v in service["volumes"]
                    if isinstance(v, dict)
                    and v["source"].endswith("/BRIDGE_CLAUDE_TOKEN_SECRET")
                ]
                self.assertEqual(len(mounts), 1, mounts)
                self.assertEqual(
                    mounts[0]["target"], "/run/bawt-root/bridge-token-secret"
                )
                self.assertTrue(mounts[0]["read_only"])
                self.assertEqual(service["user"], "0")
                self.assertEqual(
                    service["entrypoint"],
                    [
                        "/usr/local/bin/python3",
                        "-I",
                        "/usr/local/libexec/start-bridge.py",
                    ],
                )
                self.assertEqual(service["command"][0], "/app/.venv/bin/python")
                # The health check runs as root too, unless it drops it first.
                test = service["healthcheck"]["test"]
                self.assertEqual(
                    test[:3], ["CMD", "/usr/bin/setpriv", "--reuid=bridge"]
                )
                # -q: never read the .curlrc in the bots' home.
                self.assertEqual(test[5:7], ["/usr/bin/curl", "-q"])

    def test_the_installer_never_runs_as_root_inside_the_bots_container(self):
        for name in ("bootstrap.sh", "bh"):
            for line in (DEPLOY / name).read_text().splitlines():
                if re.search(r'exec .*(agent-bridge |"\$bridge" )', line):
                    with self.subTest(line.strip()[:80]):
                        self.assertIn(" -u bridge ", line)

    # ── source checkouts for the bots (TASK-2902) ──────────────────────────
    def test_up_checks_out_the_running_source_and_keeps_local_edits(self):
        upstream = self.root / "upstream"
        git = ["git", "-c", "user.name=t", "-c", "user.email=t@example.com"]
        subprocess.run(["git", "init", "-q", "-b", "main", str(upstream)], check=True)
        commits = []
        for text in ("one", "two"):
            (upstream / "README.md").write_text(text)
            subprocess.run([*git, "-C", str(upstream), "add", "README.md"], check=True)
            subprocess.run(
                [*git, "-C", str(upstream), "commit", "-q", "-m", text], check=True
            )
            commits.append(
                subprocess.run(
                    ["git", "-C", str(upstream), "rev-parse", "HEAD"],
                    check=True,
                    capture_output=True,
                    text=True,
                ).stdout.strip()
            )
        self.env["BAWTHUB_SOURCE_REPO"] = f"file://{upstream}"
        release = self.root / ".bawthub-release"
        release.write_text(f"SOURCE_COMMIT={commits[0]}\n")
        result = self.run_bootstrap(self.TENANT, "up")
        source = self.root / ".local/share/bawthub/agenttenant/source"
        checkout = source / "bawthub"
        head = lambda: subprocess.run(  # noqa: E731
            ["git", "-C", str(checkout), "rev-parse", "HEAD"],
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()
        # The installed release, not the newest upstream commit.
        self.assertEqual(head(), commits[0], result.stderr)
        self.assertEqual((checkout / "README.md").read_text(), "one")
        # A failed download leaves an empty folder to bind and never stops up.
        self.assertTrue((source / "llm-bawt").is_dir())
        self.assertIn("could not download", result.stderr)
        overlay = (self.root / "rendered/houses.compose.yml").read_text()
        self.assertIn(f"source: {checkout}", overlay)
        self.assertIn("target: /home/bridge/dev/llm-bawt", overlay)
        # An update moves a clean checkout forward…
        release.write_text(f"SOURCE_COMMIT={commits[1]}\n")
        self.run_bootstrap(self.TENANT, "up")
        self.assertEqual(head(), commits[1])
        # …and leaves one with local edits where it is.
        (checkout / "README.md").write_text("mine")
        release.write_text(f"SOURCE_COMMIT={commits[0]}\n")
        result = self.run_bootstrap(self.TENANT, "up")
        self.assertEqual(head(), commits[1])
        self.assertEqual((checkout / "README.md").read_text(), "mine")
        self.assertIn("has local edits", result.stderr)

    # ── ops runner (TASK-2128) ─────────────────────────────────────────────
    def test_up_with_ops_adds_overlay_pulls_worker_and_classifies(self):
        self.run_bootstrap(self.TENANT, "up")
        calls = [c["args"] for c in self.docker_calls()]
        self.assertTrue(
            any(x.endswith("docker-compose.ops.yml") for c in calls for x in c)
        )
        self.assertIn(
            ["image", "inspect", "ghcr.io/bawthub/ops-worker@sha256:" + "f" * 64], calls
        )
        classify = [c for c in calls if "llm_bawt.ops.tenant_catalog" in c]
        self.assertTrue(classify)
        self.assertEqual(classify[0][-2:], ["--project", "agenttenant"])
        # No removal lookup for ops (only the default-off inspection renderer's
        # built-in HTTPS containers' and voice services this mode doesn't run).
        self.assertFalse(
            any(
                c[:2] == ["ps", "-aq"]
                and "inspection" not in " ".join(c)
                and "service=https-" not in " ".join(c)
                and not any(
                    c[-1] == f"label=com.docker.compose.service={svc}"
                    for svc in (
                        "pocket-tts",
                        "voice-backend",
                        "cpu-stt",
                        "tts",
                        "stt",
                        "stt-final",
                    )
                )
                for c in calls
            )
        )

    def test_ops_requires_a_worker_image_unless_opted_out(self):
        self.env.pop("OPS_WORKER_IMAGE_REF")
        result = self.run_bootstrap(self.TENANT)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("OPS_WORKER_IMAGE_REF must be", result.stderr)
        result = self.run_bootstrap(self.TENANT + "TENANT_OPS=0\n")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_opting_out_removes_only_this_projects_ops_reconciler(self):
        self.env["FAKE_DOCKER_OPS_IDS"] = "abc123"
        self.run_bootstrap(self.TENANT + "TENANT_OPS=0\n", "up")
        calls = [c["args"] for c in self.docker_calls()]
        self.assertFalse(
            any(x.endswith("docker-compose.ops.yml") for c in calls for x in c)
        )
        self.assertIn(
            [
                "ps",
                "-aq",
                "--filter",
                "label=com.docker.compose.project=agenttenant",
                "--filter",
                "label=com.docker.compose.service=ops-reconciler",
            ],
            calls,
        )
        self.assertIn(["stop", "--time", "30", "abc123"], calls)
        self.assertIn(["rm", "abc123"], calls)
        self.assertFalse(any("llm_bawt.ops.tenant_catalog" in c for c in calls))

    def test_read_only_actions_never_write_secrets(self):
        for action in ("config", "verify"):
            self.run_bootstrap(self.TENANT, action)
        self.assertFalse((self.secrets_dir() / ".llm-bawt-secret-key").exists())
        self.assertFalse((self.secrets_dir() / ".bridge-token-secret").exists())

    def test_up_adopts_the_key_already_in_the_app_config_volume(self):
        self.env["FAKE_DOCKER_APP_SECRET"] = self.FERNET
        result = self.run_bootstrap(self.TENANT, "up")
        self.assertIn("ADOPTED the existing key", result.stderr)
        self.assertEqual(
            (self.secrets_dir() / ".llm-bawt-secret-key").read_text(), self.FERNET
        )

    def test_up_refuses_a_key_that_disagrees_with_the_volume(self):
        self.env["FAKE_DOCKER_APP_SECRET"] = self.FERNET
        result = self.run_bootstrap(
            self.TENANT + f"LLM_BAWT_SECRET_KEY={self.OTHER_FERNET}\n", "up"
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("differs from the key in the app-config volume", result.stderr)
        self.assertFalse(any("up" in c["args"] for c in self.docker_calls()))
        self.assertFalse((self.secrets_dir() / ".llm-bawt-secret-key").exists())

    def test_up_fails_closed_when_the_volume_cannot_be_read(self):
        self.env["FAKE_DOCKER_APP_SECRET"] = ""
        self.env["FAKE_DOCKER_APP_SECRET_RC"] = "125"
        result = self.run_bootstrap(self.TENANT, "up")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("could not read the app-config volume", result.stderr)
        self.env["FAKE_DOCKER_APP_SECRET"] = "not-a-key"
        self.env["FAKE_DOCKER_APP_SECRET_RC"] = "0"
        result = self.run_bootstrap(self.TENANT, "up")
        self.assertIn("unreadable secret.key", result.stderr)
        self.assertFalse((self.secrets_dir() / ".llm-bawt-secret-key").exists())

    def test_env_secret_that_differs_from_the_stored_file_is_refused(self):
        self.run_bootstrap(self.TENANT, "up")
        for name in ("LLM_BAWT_SECRET_KEY", "BRIDGE_CLAUDE_TOKEN_SECRET"):
            result = self.run_bootstrap(
                self.TENANT + f"{name}={self.OTHER_FERNET}\n", "config"
            )
            self.assertNotEqual(result.returncode, 0, name)
            self.assertIn(f"{name} differs from the existing value", result.stderr)

    def test_invalid_explicit_fernet_key_is_refused(self):
        result = self.run_bootstrap(self.TENANT + "LLM_BAWT_SECRET_KEY=short\n", "up")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("urlsafe-base64 32-byte Fernet key", result.stderr)

    def test_empty_or_malformed_stored_secret_never_reaches_compose(self):
        # An empty broker secret disables the app's token-broker auth, so a
        # zero-byte file (interrupted write/restore) must fail closed.
        self.run_bootstrap(self.TENANT, "up")
        files = {
            "BRIDGE_CLAUDE_TOKEN_SECRET": self.secrets_dir() / ".bridge-token-secret",
            "LLM_BAWT_SECRET_KEY": self.secrets_dir() / ".llm-bawt-secret-key",
        }
        good = {name: path.read_text() for name, path in files.items()}
        for name, path in files.items():
            for bad in ("", "short"):
                path.write_text(bad)
                for action in ("up", "config", "verify"):
                    self.calls.unlink(missing_ok=True)
                    result = self.run_bootstrap(self.TENANT, action)
                    self.assertNotEqual(result.returncode, 0, (name, bad, action))
                    self.assertIn(f"{name} is empty or malformed", result.stderr)
                    self.assertEqual(self.docker_calls(), [], (name, bad, action))
                self.assertEqual(path.read_text(), bad, "never overwritten")
            path.write_text(good[name])

    def test_short_bridge_token_from_environment_is_refused(self):
        result = self.run_bootstrap(
            self.TENANT + "BRIDGE_CLAUDE_TOKEN_SECRET=tooshort\n", "up"
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("BRIDGE_CLAUDE_TOKEN_SECRET is empty or malformed", result.stderr)
        self.assertFalse(any("up" in c["args"] for c in self.docker_calls()))
        self.assertFalse((self.secrets_dir() / ".bridge-token-secret").exists())

    def write_curl(self, agent_body: str) -> None:
        self.expect_healthy()
        curl = self.bin / "curl"
        curl.write_text(
            f"#!/bin/sh\n{self.CURL_READ_STDIN_HEADERS}"
            'for a in "$@"; do case "$a" in\n'
            f"  */v1/setup/agent-runtime) printf '%s' '{agent_body}'; exit 0;;\n"
            "  */health|*/api/health) exit 0;;\n"
            "esac; done\nexit 7\n"
        )

    def test_verify_requires_a_ready_agent_runtime(self):
        self.write_curl('{"ready": false, "detail": "no claude-code bridge answered"}')
        with self.expect_giving_up():
            result = self.run_bootstrap(self.TENANT, "verify")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "agent runtime : FAIL (no claude-code bridge answered", result.stderr
        )
        self.write_curl('{"ready": true, "backend": "claude-code"}')
        result = self.run_bootstrap(self.TENANT, "verify")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("agent runtime : OK", result.stderr)

    def test_the_installers_facts_reach_the_app_once(self):
        facts = self.root / "deploy/.install-facts.json"
        facts.write_text('{"install_facts": {"memory_gb": 16}}\n')
        sent = self.root / "sent.json"
        self.write_curl('{"ready": true, "backend": "claude-code"}')
        # The app refuses: the start still succeeds and the facts are kept.
        result = self.run_bootstrap(self.TENANT, "verify")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(facts.exists())
        curl = self.bin / "curl"
        curl.write_text(
            curl.read_text().replace(
                'for a in "$@"; do case "$a" in\n',
                'for a in "$@"; do case "$a" in\n'
                f"  @/*) cp \"${{a#@}}\" '{sent}'; exit 0;;\n",
                1,
            )
        )
        result = self.run_bootstrap(self.TENANT, "verify")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            json.loads(sent.read_text()), {"install_facts": {"memory_gb": 16}}
        )
        self.assertFalse(facts.exists())

    # ── TASK-2129: houses in the default install ─────────────────────────────
    def houses_files(self):
        # Capture scratch candidates while the command is running; bootstrap
        # removes its temporary directory on exit, without publishing a pool.
        gen = self.root / "rendered"
        return gen / "houses.compose.yml", gen / "houses.json"

    def test_default_install_renders_two_houses_on_the_tenant_origin(self):
        result = self.run_bootstrap(
            self.TENANT + "AGENT_ORIGIN=http://Tenant.Example.test:3000\n", "config"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        overlay, pool_file = self.houses_files()
        pool = json.loads(pool_file.read_text())
        self.assertEqual(
            [(h["id"], h["harness"], h["origin"]) for h in pool["houses"]],
            [
                ("h1", "claude-code", "http://tenant.example.test:3101"),
                ("h2", "claude-code", "http://tenant.example.test:3102"),
            ],
        )
        self.assertTrue(all(h["memory"].endswith("m") for h in pool["houses"]))
        self.assertEqual(set(pool), {"houses"})  # no echo renderer keys
        args = self.docker_calls()[-1]["args"]
        candidate = next(a for a in args if a.endswith("/houses.compose.yml"))
        self.assertFalse(Path(candidate).exists(), "scratch must be cleaned on exit")
        self.assertFalse((self.root / "deploy/.generated").exists())
        text = overlay.read_text()
        self.assertIn('"3101:5173"', text)
        # The house supervises its own preview (on/off by host memory, tested
        # below). It can't check sign-ins: that needs the session table.
        self.assertEqual(text.count("BAWT_HOUSE_PREVIEW="), 2)
        self.assertEqual(text.count("BAWTHUB_AUTH_SESSIONS=off"), 2)
        self.assertNotIn("BAWTHUB_AUTH_URL", text)
        # TASK-2842: the URL arrives as a secret file, never an env value.
        self.assertEqual(text.count("DATABASE_URL_FILE=/run/secrets/DATABASE_URL"), 2)
        # TASK-4024: the preview's own login and token, never the real ones.
        self.assertEqual(text.count("/files/PREVIEW_DATABASE_URL\n"), 2)
        self.assertEqual(text.count("target: /run/secrets/DATABASE_URL"), 2)
        for house in ("h1", "h2"):
            self.assertEqual(text.count(f"/files/PREVIEW_GATE_{house}\n"), 1)
        self.assertNotIn("PREVIEW_TOKEN", text)
        self.assertNotIn("/files/DATABASE_URL", text)
        self.assertNotIn("service-token", text)
        self.assertNotIn("BAWTHUB_SERVICE_TOKEN", text)
        # Per house: three secrets plus the two source checkouts (TASK-2902).
        self.assertEqual(text.count("create_host_path: false"), 10)
        self.assertEqual(text.count("target: /home/bridge/dev/bawthub\n"), 2)
        self.assertEqual(text.count("target: /home/bridge/dev/llm-bawt\n"), 2)
        self.assertNotIn("DATABASE_URL=", text.replace("DATABASE_URL_FILE=", ""))
        # Read-only root: scratch is the image's bridge user, pnpm off ~/.local.
        self.assertIn("/home/bridge/.cache:size=512m,uid=1000,gid=1000", text)
        self.assertIn("npm_config_store_dir=/home/bridge/dev/.pnpm-store", text)
        self.assertNotIn("sample", text)  # secrets stay Compose references
        for echo_only in ("bawthub.com", "agents.slice", "cgroup_parent", "traefik"):
            self.assertNotIn(echo_only, text)

    def test_house_count_memory_and_origin_template_are_configurable(self):
        result = self.run_bootstrap(
            self.TENANT + "HOUSES=3\nHOUSE_MEMORY=2560m\nHOUSE_PREVIEW_PORT_BASE=4100\n"
            "HOUSE_PREVIEW_ORIGIN_TEMPLATE=https://{id}.preview.example.test\n",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        overlay, pool_file = self.houses_files()
        pool = json.loads(pool_file.read_text())["houses"]
        self.assertEqual(
            [h["origin"] for h in pool],
            [
                "https://h1.preview.example.test",
                "https://h2.preview.example.test",
                "https://h3.preview.example.test",
            ],
        )
        self.assertEqual({h["memory"] for h in pool}, {"2560m"})
        self.assertIn('"4102:5173"', overlay.read_text())

    def run_with_host_memory(self, mib: int, extra: str = ""):
        meminfo = self.root / "meminfo"
        meminfo.write_text(f"MemTotal:       {mib * 1024} kB\nMemFree: 1 kB\n")
        self.env["BOOTSTRAP_MEMINFO"] = str(meminfo)
        try:
            result = self.run_bootstrap(self.TENANT + extra)
        finally:
            del self.env["BOOTSTRAP_MEMINFO"]
        self.assertEqual(result.returncode, 0, result.stderr)
        overlay, pool_file = self.houses_files()
        return result, overlay.read_text(), json.loads(pool_file.read_text())["houses"]

    def test_small_host_leaves_automatic_previews_off(self):
        # TASK-2129: a 3.4 GiB tenant ran out of memory on the first preview.
        result, text, pool = self.run_with_host_memory(3411)
        self.assertEqual(text.count("BAWT_HOUSE_PREVIEW=off"), 2)
        self.assertNotIn("BAWT_HOUSE_PREVIEW=on", text)
        # No preview, so nothing in the house needs the frontend's credentials.
        self.assertNotIn("DATABASE_URL", text)
        self.assertNotIn("PREVIEW_", text.replace("HOUSE_PREVIEW", ""))
        self.assertIn("previews off, host has 3411 MiB", result.stderr)
        self.assertEqual({h["memory"] for h in pool}, {"2048m"})

    def test_small_host_starts_voice_off_unless_forced(self):
        # TASK-3287: pocket voice was OOM-killed loading its model at 3.5 GB.
        result, _, _ = self.run_with_host_memory(
            3411, "VOICE=pocket\n" + self.POCKET_REFS
        )
        self.assertIn(
            "voice skipped: not enough memory for voice replies (host has 3411 MiB, needs 3840)",
            result.stderr,
        )
        result, _, _ = self.run_with_host_memory(
            3411, "VOICE=pocket\nVOICE_LOW_MEMORY=1\n" + self.POCKET_REFS
        )
        self.assertNotIn("voice skipped", result.stderr)
        result, _, _ = self.run_with_host_memory(
            3900, "VOICE=pocket\n" + self.POCKET_REFS
        )
        self.assertNotIn("voice skipped", result.stderr)

    def driver_settings_with_host_memory(self, mib: int, extra: str = ""):
        meminfo = self.root / "meminfo"
        meminfo.write_text(f"MemTotal:       {mib * 1024} kB\nMemFree: 1 kB\n")
        self.env["BOOTSTRAP_MEMINFO"] = str(meminfo)
        try:
            result = self.run_bootstrap(self.TENANT + extra, "houses")
        finally:
            del self.env["BOOTSTRAP_MEMINFO"]
        self.assertEqual(result.returncode, 0, result.stderr)
        return result, self.driver_calls()[-1]["settings"]

    def test_reconciler_probes_previews_only_when_they_run(self):
        # Previews off: nothing serves a house's preview port, so the
        # reconciler checks health and lease only (a fresh small VM failed here).
        result, settings = self.driver_settings_with_host_memory(3411)
        self.assertFalse(settings["preview_probe"])
        self.assertEqual(result.stderr.count("previews off, host has 3411 MiB"), 1)
        _, settings = self.driver_settings_with_host_memory(7940)
        self.assertTrue(settings["preview_probe"])
        _, settings = self.driver_settings_with_host_memory(
            16000, "HOUSE_PREVIEW=off\n"
        )
        self.assertFalse(settings["preview_probe"])
        _, settings = self.driver_settings_with_host_memory(3411, "HOUSE_PREVIEW=on\n")
        self.assertTrue(settings["preview_probe"])

    def test_preview_threshold_and_override(self):
        _, text, pool = self.run_with_host_memory(7940)
        self.assertEqual(text.count("BAWT_HOUSE_PREVIEW=on"), 2)
        self.assertEqual(text.count("target: /run/secrets/PREVIEW_GATE"), 2)
        self.assertEqual({h["memory"] for h in pool}, {"3970m"})
        _, text, _ = self.run_with_host_memory(3411, "HOUSE_PREVIEW=on\n")
        self.assertEqual(text.count("BAWT_HOUSE_PREVIEW=on"), 2)
        _, text, _ = self.run_with_host_memory(16000, "HOUSE_PREVIEW=off\n")
        self.assertEqual(text.count("BAWT_HOUSE_PREVIEW=off"), 2)
        result = self.run_bootstrap(self.TENANT + "HOUSE_PREVIEW=maybe\n")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("HOUSE_PREVIEW must be auto, on or off", result.stderr)

    def test_unknown_host_memory_keeps_previews_on_and_the_3g_cap(self):
        # No meminfo and the fake docker reports no MemTotal: the full
        # bootstrap (errexit) still renders, with the documented fallbacks.
        for extra, cap in (("", "3072m"), ("HOUSE_MEMORY=3g\n", "3g")):
            with self.subTest(extra=extra):
                self.env["BOOTSTRAP_MEMINFO"] = str(self.root / "no-meminfo")
                try:
                    result = self.run_bootstrap(self.TENANT + extra)
                finally:
                    del self.env["BOOTSTRAP_MEMINFO"]
                self.assertEqual(result.returncode, 0, result.stderr)
                overlay, pool_file = self.houses_files()
                text = overlay.read_text()
                self.assertEqual(text.count("BAWT_HOUSE_PREVIEW=on"), 2)
                pool = json.loads(pool_file.read_text())["houses"]
                self.assertEqual({h["memory"] for h in pool}, {cap})

    def test_app_mounts_the_pool_directory_so_rerenders_reach_it(self):
        # Candidates must bind the canonical advertised directory, not scratch.
        self.run_bootstrap(self.TENANT, "config")
        overlay, pool_file = self.houses_files()
        text = overlay.read_text()
        canonical = self.root / "deploy/.generated/agenttenant"
        self.assertIn(f'"{canonical}:/run/llm-bawt-house-pool:ro"', text)
        self.assertIn("BAWT_HOUSE_POOL_FILE=/run/llm-bawt-house-pool/houses.json", text)
        self.assertNotIn(f"{pool_file}:", text)

    def test_zero_houses_keeps_an_empty_configured_pool_overlay(self):
        result = self.run_bootstrap(self.TENANT + "HOUSES=0\n", "config")
        self.assertEqual(result.returncode, 0, result.stderr)
        overlay, pool_file = self.houses_files()
        self.assertEqual(json.loads(pool_file.read_text()), {"houses": []})
        self.assertIn("BAWT_HOUSE_POOL_FILE=", overlay.read_text())
        self.assertNotIn("  house-h", overlay.read_text())
        self.assertTrue(
            any(
                a.endswith("/houses.compose.yml")
                for a in self.docker_calls()[-1]["args"]
            )
        )
        self.assertFalse((self.root / "deploy/.generated").exists())

    def test_app_media_blobs_live_on_a_named_volume(self):
        # MediaStore writes under /var/lib/llm-bawt/media; outside a volume,
        # uploads were lost whenever up recreated the app container.
        import yaml

        doc = yaml.safe_load(
            (DEPLOY / "compose" / "docker-compose.base.yml").read_text()
        )
        self.assertIn(
            "app-media:/var/lib/llm-bawt/media", doc["services"]["app"]["volumes"]
        )
        self.assertIn("app-media", doc["volumes"])

    def test_frontend_uploads_live_on_a_writable_named_volume(self):
        # TASK-3970: with no volume and a root-owned /app, every task image
        # upload failed. The volume inherits the image directory's owner.
        import yaml

        doc = yaml.safe_load(
            (DEPLOY / "compose" / "docker-compose.base.yml").read_text()
        )
        self.assertIn(
            "frontend-storage:/app/storage", doc["services"]["frontend"]["volumes"]
        )
        self.assertIn("frontend-storage", doc["volumes"])
        dockerfile = (DEPLOY.parent / "frontend/Dockerfile.vite").read_text()
        self.assertRegex(dockerfile, r"chown hono:nodejs [^\n]*/app/storage\b")

    def test_up_hands_the_uploads_volume_to_the_frontend_user(self):
        # An older frontend image mounts the new volume as root's.
        self.run_bootstrap(self.TENANT, "up")
        calls = [c["args"] for c in self.docker_calls()]
        chown = next(i for i, a in enumerate(calls) if "chown" in a)
        self.assertEqual(calls[chown][-3:], ["frontend", "hono:nodejs", "/app/storage"])
        start = next(i for i, a in enumerate(calls) if "--wait" in a and "app" in a)
        self.assertLess(chown, start)

    def test_verify_fails_when_uploads_cannot_be_saved(self):
        self.write_curl('{"ready": true, "backend": "claude-code"}')
        self.env["FAKE_DOCKER_STORAGE_ERROR"] = "EACCES: permission denied"
        with self.expect_giving_up():
            result = self.run_bootstrap(self.TENANT, "verify")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "uploads : FAIL (the frontend cannot save files: EACCES", result.stderr
        )
        del self.env["FAKE_DOCKER_STORAGE_ERROR"]
        result = self.run_bootstrap(self.TENANT, "verify")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("uploads : OK", result.stderr)

    def test_app_and_bots_can_reach_a_model_server_on_this_computer(self):
        import yaml

        services = yaml.safe_load(
            (DEPLOY / "compose" / "docker-compose.base.yml").read_text()
        )["services"]
        for name in ("app", "agent-bridge"):
            self.assertIn(
                "host.docker.internal:host-gateway", services[name]["extra_hosts"]
            )

    def test_app_task_tools_call_this_installs_frontend(self):
        # The app's default task API host is another deployment's service
        # name; on a tenant every task tool failed with a DNS error.
        import yaml

        doc = yaml.safe_load(
            (DEPLOY / "compose" / "docker-compose.base.yml").read_text()
        )
        self.assertIn("frontend", doc["services"])
        env = doc["services"]["app"]["environment"]
        for entry in (
            "LLM_BAWT_TASK_API_URL=http://frontend:3000",
            "BAWTHUB_TASK_ASSOCIATION_INTERNAL_URL=http://frontend:3002",
            "BAWTHUB_COMMIT_EVIDENCE_URL=http://frontend:3002",
            "BAWTHUB_UPLOADS_INTERNAL_URL=http://frontend:3000",
        ):
            self.assertIn(entry, env)
        self.assertFalse([e for e in env if "frontend-prod" in e])

    def test_every_llm_bawt_caller_mounts_only_its_own_api_key(self):
        # TASK-2380: with no key file, a caller is anonymous and an enforcing
        # app refuses it. Each caller reads exactly the volume the app exports.
        import yaml

        compose = DEPLOY / "compose"
        base = yaml.safe_load((compose / "docker-compose.base.yml").read_text())[
            "services"
        ]
        voice = yaml.safe_load((compose / "docker-compose.voice.yml").read_text())[
            "services"
        ]
        exports = next(
            e
            for e in base["app"]["environment"]
            if e.startswith("LLM_BAWT_API_KEY_EXPORTS=")
        )
        exported = {
            spec.split("=", 1)[0]: spec.split("=", 1)[1].split(":", 1)[0]
            for spec in exports.split("=", 1)[1].split(",")
        }
        # Long-syntax entries are the TASK-2842 secret-file binds.
        app_mounts = dict(
            v.split(":")[1::-1] for v in base["app"]["volumes"] if isinstance(v, str)
        )
        expected = {
            "frontend": (base["frontend"], "bawthub-web"),
            "agent-bridge": (base["agent-bridge"], "bridge-claude-code"),
            "voice-backend": (voice["voice-backend"], "bawthub-voice"),
        }
        for name, (service, principal) in expected.items():
            with self.subTest(name):
                self.assertIn(
                    "LLM_BAWT_API_KEY_FILE=/run/llm-bawt-api-key/api-key",
                    service["environment"],
                )
                keys = [
                    v
                    for v in service["volumes"]
                    if isinstance(v, str) and v.endswith(":/run/llm-bawt-api-key:ro")
                ]
                self.assertEqual(len(keys), 1, keys)
                self.assertEqual(app_mounts[exported[principal]], keys[0].split(":")[0])
        self.assertIn(
            "LLM_BAWT_API_KEY_FILE=/run/llm-bawt-api-keys/app/api-key",
            base["app"]["environment"],
        )

        result = self.run_bootstrap(self.TENANT + "HOUSES=2\n", "config")
        self.assertEqual(result.returncode, 0, result.stderr)
        overlay, _ = self.houses_files()
        houses = yaml.safe_load(overlay.read_text())["services"]
        bridge_volume = app_mounts[exported["bridge-claude-code"]]
        for house in ("house-h1", "house-h2"):
            with self.subTest(house):
                self.assertIn(
                    "LLM_BAWT_API_KEY_FILE=/run/llm-bawt-api-key/api-key",
                    houses[house]["environment"],
                )
                self.assertIn(
                    f"{bridge_volume}:/run/llm-bawt-api-key:ro",
                    houses[house]["volumes"],
                )

    def driver_calls(self):
        path = self.root / "driver-calls"
        return (
            [json.loads(line) for line in path.read_text().splitlines()]
            if path.exists()
            else []
        )

    def test_houses_default_is_dry_run_with_one_nonsecret_driver_contract(self):
        result = self.run_bootstrap(self.TENANT + "HOUSES=03\n", "houses")
        self.assertEqual(result.returncode, 0, result.stderr)
        (call,) = self.driver_calls()
        settings = call["settings"]
        self.assertEqual(call["count"], "3")
        self.assertNotIn("--apply", call["args"])
        self.assertIsNone(call["pool_before"])
        self.assertEqual(settings["layout"], "rendered")
        self.assertEqual(settings["project"], "agenttenant")
        self.assertNotIn("count", settings)
        self.assertNotIn("sample", json.dumps(settings))
        command = settings["compose_command"]
        self.assertEqual(
            command[:4], ["docker", "compose", "--project-name", "agenttenant"]
        )
        self.assertEqual(command[-2:], ["-f", settings["compose_file"]])
        self.assertTrue(command[5].endswith("docker-compose.base.yml"))
        self.assertTrue(
            settings["journal_file"].startswith(
                str(self.root / "deploy/.generated/agenttenant/")
            )
        )
        self.assertFalse(Path(settings["desired_compose_file"]).exists())
        self.assertFalse((self.root / "deploy/.generated").exists())
        self.assertFalse((self.root / ".config/bawthub/agenttenant").exists())
        self.assertEqual(self.docker_calls(), [])

    def test_config_verify_and_dry_run_do_not_publish_or_rewrite_existing_pool(self):
        canonical = self.root / "deploy/.generated/agenttenant"
        canonical.mkdir(parents=True)
        pool = canonical / "houses.json"
        overlay = canonical / "houses.compose.yml"
        pool.write_text('{"houses":[{"id":"h9"}]}\n')
        overlay.write_text("# published overlay\nservices: {}\n")
        before = (
            pool.stat().st_ino,
            pool.stat().st_mtime_ns,
            pool.read_bytes(),
            overlay.read_bytes(),
        )
        self.write_curl('{"ready": true, "backend": "claude-code"}')
        for action in ("config", "verify", "houses"):
            with self.subTest(action=action):
                result = self.run_bootstrap(self.TENANT + "HOUSES=0\n", action)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(
                    (
                        pool.stat().st_ino,
                        pool.stat().st_mtime_ns,
                        pool.read_bytes(),
                        overlay.read_bytes(),
                    ),
                    before,
                )

    def test_up_starts_only_named_core_then_applies_driver(self):
        self.write_curl('{"ready": true, "backend": "claude-code"}')
        self.env["FAKE_DOCKER_SERVICES"] = (
            "app\nfrontend\nredis\nagent-bridge\npostgres\nhouse-h1\nhouse-h16\nhouse-helper"
        )
        result = self.run_bootstrap(self.TENANT, "up")
        self.assertEqual(result.returncode, 0, result.stderr)
        (call,) = self.driver_calls()
        self.assertIn("--apply", call["args"])
        self.assertEqual(json.loads(call["pool_before"]), {"houses": []})
        calls = [c["args"] for c in self.docker_calls()]
        start = next(
            i
            for i, c in enumerate(calls)
            if "up" in c and "--wait" in c and "app" in c[c.index("up") :]
        )
        self.assertLess(start, call["docker_calls"])
        self.assertEqual(
            calls[start][calls[start].index("up") :],
            [
                "up",
                "-d",
                "--wait",
                "app",
                "frontend",
                "redis",
                "agent-bridge",
                "postgres",
                "house-helper",
            ],
        )
        for args in calls:
            if "up" in args:
                self.assertNotIn("--remove-orphans", args)
                self.assertFalse(
                    any(
                        a in ("house-h1", "house-h16") for a in args[args.index("up") :]
                    )
                )
            self.assertNotEqual(args[-2:], ["up", "-d"])
            self.assertNotIn("down", args)
        self.assertEqual(
            json.loads((self.root / "rendered/pool-at-core-start.json").read_text()),
            {"houses": []},
        )

    def test_up_preserves_existing_pool_until_driver_and_propagates_failure(self):
        canonical = self.root / "deploy/.generated/agenttenant"
        canonical.mkdir(parents=True)
        pool = canonical / "houses.json"
        pool.write_text('{"houses":[{"id":"h1"},{"id":"h2"}]}\n')
        before = pool.read_bytes(), pool.stat().st_ino
        self.env["FAKE_DRIVER_FAIL"] = "1"
        result = self.run_bootstrap(self.TENANT + "HOUSES=0\n", "up")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("house reconciliation failed", result.stderr)
        self.assertEqual((pool.read_bytes(), pool.stat().st_ino), before)
        (call,) = self.driver_calls()
        self.assertEqual(call["count"], "0")
        self.assertEqual(call["pool_before"].encode(), before[0])

    def test_core_failure_never_calls_house_driver(self):
        self.env["FAKE_DOCKER_CORE_DOWN"] = "1"
        result = self.run_bootstrap(self.TENANT, "up")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("core services did not become healthy", result.stderr)
        self.assertEqual(self.driver_calls(), [])

    def test_a_failed_start_names_the_part_and_the_next_step(self):
        self.env["FAKE_DOCKER_CORE_DOWN"] = "1"
        self.env["FAKE_DOCKER_FAILED_PARTS"] = json.dumps(
            {
                "redis": {
                    "Status": "exited",
                    "ExitCode": 137,
                    "OOMKilled": True,
                    "FinishedAt": "2999-01-01T00:00:00Z",
                }
            }
        )
        result = self.run_bootstrap(self.TENANT, "up")
        self.assertEqual(result.returncode, 1)
        self.assertIn(
            "bootstrap: @failed The message queue (redis) did not start: it ran out of memory\n",
            result.stderr,
        )
        self.assertIn("bootstrap: @failed-next ", result.stderr)

    def core_failure(self, first: str = "1", **states: str):
        """`up` whose core wait fails with these docker inspect states."""
        self.calls.unlink(missing_ok=True)
        self.env["FAKE_DOCKER_CORE_DOWN"] = "1"
        self.env["BAWTHUB_FIRST_INSTALL"] = first
        self.env["FAKE_DOCKER_CORE_STATES"] = json.dumps(states)
        result = self.run_bootstrap(self.TENANT, "up")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("core services did not become healthy", result.stderr)
        restarts = [
            c["args"][c["args"].index("restart") + 1 :]
            for c in self.docker_calls()
            if "restart" in c["args"]
        ]
        return result.stderr, restarts

    def test_first_install_names_a_failed_core_and_restarts_an_unhealthy_one(self):
        ok = "running|healthy|0|0"
        err, restarts = self.core_failure(app="running|unhealthy|0|0", redis=ok)
        self.assertIn("bootstrap: @core-failed app\n", err)
        self.assertEqual(restarts, [["app"]])
        # Crashed or restarting by itself: named, and the next start handles it.
        for state in ("exited||0|1", "restarting||3|1", "running|starting|1|0"):
            with self.subTest(state):
                err, restarts = self.core_failure(app=state, redis=ok)
                self.assertIn("bootstrap: @core-failed app\n", err)
                self.assertEqual(restarts, [])

    def test_a_waiting_core_is_not_blamed_for_an_optional_part(self):
        err, restarts = self.core_failure(
            app="running|starting|0|0", frontend="created||0|0"
        )
        self.assertNotIn("@core-failed", err)
        self.assertEqual(restarts, [])

    def test_only_a_first_install_restarts_a_failed_core(self):
        err, restarts = self.core_failure("0", app="running|unhealthy|0|0")
        self.assertNotIn("@core-failed", err)
        self.assertEqual(restarts, [])

    def test_explicit_house_apply_and_bounds_use_same_driver(self):
        for count in ("0", "16"):
            with self.subTest(count=count):
                result = self.run_bootstrap(
                    self.TENANT + f"HOUSES={count}\n", "houses --apply"
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                call = self.driver_calls()[-1]
                self.assertEqual(call["count"], count)
                self.assertIn("--apply", call["args"])
                if count == "0":
                    self.assertIsNone(
                        call["pool_before"],
                        "only up initializes an absent advertised pool",
                    )
                published = json.loads(Path(call["settings"]["pool_file"]).read_text())
                self.assertEqual(len(published["houses"]), int(count))
        for action in ("houses --force", "houses --apply extra"):
            result = self.run_bootstrap(self.TENANT, action)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("use: houses [--apply | --check]", result.stderr)

    def test_house_apply_alone_writes_the_files_houses_mount(self):
        """TASK-4897: an install from an earlier release has the stored secret but
        not the mounted copy, and Docker refuses a house whose file is missing."""
        self.secrets_dir().mkdir(parents=True)
        (self.secrets_dir() / ".bridge-token-secret").write_text("t" * 64)
        mounted = self.secrets_dir() / "files/BRIDGE_CLAUDE_TOKEN_SECRET"
        # Stop at the driver: the file has to be there before it starts a house.
        self.env["FAKE_DRIVER_FAIL"] = "1"
        for action, written in (
            ("houses", False),
            ("houses --check", False),
            ("houses --apply", True),
        ):
            with self.subTest(action):
                self.run_bootstrap(self.TENANT + "HOUSES=2\n", action)
                self.assertTrue(self.driver_calls())
                self.assertEqual(mounted.exists(), written)
        self.assertEqual(mounted.read_text(), "t" * 64)

    def test_down_uses_published_services_without_bare_compose_down(self):
        canonical = self.root / "deploy/.generated/agenttenant"
        canonical.mkdir(parents=True)
        overlay = canonical / "houses.compose.yml"
        overlay.write_text("services:\n  house-h1: {}\n")
        self.env["FAKE_DOCKER_SERVICES"] = "app\nhouse-h1"
        result = self.run_bootstrap(self.TENANT + "HOUSES=0\n", "down")
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = [c["args"] for c in self.docker_calls()]
        self.assertEqual(len(calls), 3)
        self.assertEqual(calls[0][-2:], ["config", "--services"])
        self.assertTrue(all(str(overlay) in c for c in calls))
        self.assertEqual(calls[1][-3:], ["stop", "app", "house-h1"])
        self.assertEqual(calls[2][-4:], ["rm", "-f", "app", "house-h1"])
        self.assertFalse(any("down" in c for c in calls))
        self.assertEqual(self.driver_calls(), [])
        self.assertFalse((canonical / "houses.json").exists())

    def test_invalid_house_settings_fail_before_docker(self):
        for extra in (
            "HOUSES=17\n",
            "HOUSES=two\n",
            "HOUSE_MEMORY=lots\n",
            "HOUSE_PREVIEW_PORT_BASE=3000\nHOUSES=1\nFRONTEND_PORT=3000\n",
            "HOUSE_PREVIEW_PORT_BASE=80\n",
            "AGENT_ORIGIN=http://host.example.test:3000/path\n",
            "HOUSE_PREVIEW_ORIGIN_TEMPLATE=https://user@{id}.example.test\n",
            # Origins the app's pool validation would refuse at runtime.
            "HOUSE_PREVIEW_ORIGIN_TEMPLATE=https://preview.example.test\n",  # duplicates
            "HOUSE_PREVIEW_ORIGIN_TEMPLATE=https://{id}.example.test:443\n",
            "HOUSE_PREVIEW_ORIGIN_TEMPLATE=http://{id}.example.test:99999\n",
            "HOUSE_PREVIEW_ORIGIN_TEMPLATE=http://{id}-.example.test:{port}\n",
            "HOUSE_PREVIEW_ORIGIN_TEMPLATE=http://{id}..example.test:{port}\n",
        ):
            with self.subTest(extra=extra):
                self.calls.unlink(missing_ok=True)
                result = self.run_bootstrap(self.TENANT + extra, "config")
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.docker_calls(), [])

    def test_verify_waits_for_every_house(self):
        self.write_curl('{"ready": true, "backend": "claude-code"}')
        self.env["FAKE_DOCKER_HOUSES_DOWN"] = "1"
        with self.expect_giving_up():
            result = self.run_bootstrap(self.TENANT, "verify")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("houses : FAIL", result.stderr)
        del self.env["FAKE_DOCKER_HOUSES_DOWN"]
        result = self.run_bootstrap(self.TENANT, "verify")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("houses (2) : OK", result.stderr)

    # ── TASK-2130: agent tools (Playwright MCP + Crawl4AI) ──────────────────
    def test_agent_tools_overlay_is_on_by_default(self):
        result = self.run_bootstrap(self.TENANT, "config")
        self.assertEqual(result.returncode, 0, result.stderr)
        args = self.docker_calls()[-1]["args"]
        self.assertTrue(any(a.endswith("docker-compose.agent-tools.yml") for a in args))
        self.assertIn("agent tools: Playwright MCP + Crawl4AI", result.stderr)

    def test_agent_tool_refs_are_required_and_digest_pinned_unless_opted_out(self):
        for key, bad in (
            ("PLAYWRIGHT_MCP_IMAGE_REF", None),
            ("PLAYWRIGHT_MCP_IMAGE_REF", "mcp/playwright:latest"),
            ("PLAYWRIGHT_MCP_IMAGE_REF", "evil/playwright@sha256:" + "1" * 64),
            ("CRAWL4AI_IMAGE_REF", None),
            ("CRAWL4AI_IMAGE_REF", "unclecode/crawl4ai:0.9.0"),
        ):
            with self.subTest(key=key, bad=bad):
                env = self.env.copy()
                if bad is None:
                    self.env.pop(key)
                else:
                    self.env[key] = bad
                self.calls.unlink(missing_ok=True)
                result = self.run_bootstrap(self.TENANT, "config")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(f"{key} must be", result.stderr)
                self.assertEqual(self.docker_calls(), [])
                result = self.run_bootstrap(self.TENANT + "AGENT_TOOLS=0\n", "config")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.env = env
        result = self.run_bootstrap(self.TENANT + "AGENT_TOOLS=yes\n", "config")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("AGENT_TOOLS must be 0 or 1", result.stderr)

    def test_opting_out_of_agent_tools_drops_overlay_and_removes_containers(self):
        self.env["FAKE_DOCKER_OPS_IDS"] = "tool123"
        self.run_bootstrap(self.TENANT + "AGENT_TOOLS=0\n", "up")
        calls = [c["args"] for c in self.docker_calls()]
        self.assertFalse(
            any(x.endswith("docker-compose.agent-tools.yml") for c in calls for x in c)
        )
        for svc in ("playwright-mcp", "crawl4ai"):
            self.assertIn(
                [
                    "ps",
                    "-aq",
                    "--filter",
                    "label=com.docker.compose.project=agenttenant",
                    "--filter",
                    f"label=com.docker.compose.service={svc}",
                ],
                calls,
            )
        self.assertTrue(any(c[:2] == ["rm", "-f"] and "tool123" in c for c in calls))

    def test_up_recreates_containers_holding_a_replaced_release_file(self):
        compose = self.root / "deploy/compose"
        script = "playwright-ui-forward.cjs"
        current = (compose / script).read_text()
        dest = f"/opt/{script}"
        self.env["FAKE_DOCKER_MOUNTS"] = json.dumps(
            [
                ["gone", f"/host_mnt{compose}/{script}", dest, None],
                ["old", f"{compose}/{script}", dest, "old\n"],
                ["old", f"{compose}/inspection-renderer.cjs", "/opt/r.cjs", "old\n"],
                ["same", f"{compose}/{script}", dest, current],
                ["other", "/srv/elsewhere/file", "/data/file", None],
                ["folder", f"{compose}/https", "/https", None],
            ]
        )
        self.run_bootstrap(self.TENANT, "up")
        calls = [c["args"] for c in self.docker_calls()]
        removed = [c for c in calls if c[:2] == ["rm", "-f"] and len(c) == 3]
        self.assertEqual(removed, [["rm", "-f", "gone"], ["rm", "-f", "old"]])
        core_up = next(
            i for i, c in enumerate(calls) if "up" in c and "--wait" in c and "app" in c
        )
        self.assertLess(calls.index(["rm", "-f", "old"]), core_up)

    def test_voice_off_removes_this_projects_voice_containers(self):
        self.env["FAKE_DOCKER_OPS_IDS"] = "voice123"
        self.run_bootstrap(self.TENANT + "VOICE=off\n", "up")
        calls = [c["args"] for c in self.docker_calls()]
        for svc in (
            "pocket-tts",
            "voice-backend",
            "cpu-stt",
            "tts",
            "stt",
            "stt-final",
        ):
            self.assertIn(
                [
                    "ps",
                    "-aq",
                    "--filter",
                    "label=com.docker.compose.project=agenttenant",
                    "--filter",
                    f"label=com.docker.compose.service={svc}",
                ],
                calls,
            )
        self.assertTrue(any(c[:2] == ["rm", "-f"] and "voice123" in c for c in calls))

    def test_pocket_voice_keeps_its_own_containers(self):
        self.env["FAKE_DOCKER_OPS_IDS"] = "voice123"
        self.run_bootstrap(self.TENANT + "VOICE=pocket\n", "up")
        calls = [c["args"] for c in self.docker_calls()]
        for svc in ("pocket-tts", "voice-backend"):
            self.assertNotIn(f"label=com.docker.compose.service={svc}", sum(calls, []))

    def test_pocket_in_cloning_mode_skips_the_preset_seed(self):
        # TASK-2916: no ten-minute wait for a preset a cloning worker never has.
        self.env["FAKE_DOCKER_POCKET_CLONING"] = "1"
        result = self.run_bootstrap(
            self.TENANT + "VOICE=pocket\n" + self.POCKET_REFS, "up"
        )
        self.assertIn("Pocket runs in cloning mode", result.stderr)
        self.assertNotIn("seeding failed", result.stderr)
        calls = [c["args"] for c in self.docker_calls()]
        self.assertFalse(any("bawthub.tts.seed_pocket_preset" in c for c in calls))
        self.assertFalse(any("default_voice" in " ".join(c) for c in calls))

    def test_cloning_ready_between_probe_and_seed_sets_no_preset_default(self):
        # TASK-2916 review: the probe saw an unready worker, the seeder then
        # found it ready in cloning mode and reported not-applicable (10).
        self.env["FAKE_DOCKER_SEED_RC"] = "10"
        result = self.run_bootstrap(
            self.TENANT + "VOICE=pocket\n" + self.POCKET_REFS, "up"
        )
        self.assertIn("Pocket runs in cloning mode", result.stderr)
        calls = [c["args"] for c in self.docker_calls()]
        self.assertTrue(any("bawthub.tts.seed_pocket_preset" in c for c in calls))
        self.assertFalse(any("default_voice" in " ".join(c) for c in calls))

    def test_pocket_in_preset_mode_still_seeds_the_preset(self):
        result = self.run_bootstrap(
            self.TENANT + "VOICE=pocket\n" + self.POCKET_REFS, "up"
        )
        self.assertNotIn("Pocket runs in cloning mode", result.stderr)
        calls = [c["args"] for c in self.docker_calls()]
        self.assertTrue(any("bawthub.tts.seed_pocket_preset" in c for c in calls))

    def test_up_finishes_when_started_with_sigterm_ignored(self):
        # GitHub's runner starts steps with SIGTERM ignored; the subshell
        # inherits that, so stopping the progress heartbeat must not rely on it.
        path = self.root / "alternate.env"
        path.write_text(self.TENANT)
        env = {**self.env, "TENANT_ENV": str(path)}
        result = subprocess.run(
            [str(self.root / "deploy/bootstrap.sh"), "up"],
            env=env,
            text=True,
            capture_output=True,
            timeout=90,  # only a hang should reach this
            preexec_fn=lambda: os_signal.signal(os_signal.SIGTERM, os_signal.SIG_IGN),
        )
        # Reaching the final check (which fails here, as in every fake up)
        # without a timeout means each heartbeat stopped.
        self.assertIn("@step Checking everything works", result.stderr)

    def test_default_up_never_removes_agent_tools(self):
        self.env["FAKE_DOCKER_OPS_IDS"] = "tool123"
        self.run_bootstrap(self.TENANT, "up")
        calls = [c["args"] for c in self.docker_calls()]
        # Only the (default-off) inspection renderer lookup may run.
        self.assertFalse(
            any(
                f"label=com.docker.compose.service={svc}" in c
                for c in calls
                for svc in ("playwright-mcp", "crawl4ai")
            )
        )

    # ── TASK-2523: owner-authorized bot inspection ──────────────────────────
    SIGNIN = "ACCESS=signin\nLLM_BAWT_PUBLIC_ORIGIN=https://tenant.example\n"

    def inspection_overlay_used(self, calls: list[dict]) -> bool:
        return any(
            a.endswith("docker-compose.inspection.yml")
            for c in calls
            for a in c["args"]
        )

    def test_bot_inspection_is_off_by_default(self):
        self.env.pop("ACCESS", None)
        result = self.run_bootstrap(self.TENANT + self.SIGNIN, "config")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.inspection_overlay_used(self.docker_calls()))

    def test_bot_inspection_selects_overlay_with_sign_in(self):
        self.env.pop("ACCESS", None)
        result = self.run_bootstrap(
            self.TENANT + self.SIGNIN + "BOT_INSPECTION=1\n", "config"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(self.inspection_overlay_used(self.docker_calls()))
        self.assertIn("bot inspection: on", result.stderr)

    def test_bot_inspection_refuses_without_sign_in(self):
        for manifest in (
            self.TENANT + "BOT_INSPECTION=1\n",  # trusted-lan from the test env
            self.TENANT + self.SIGNIN + "BAWTHUB_AUTH_SESSIONS=off\nBOT_INSPECTION=1\n",
        ):
            with self.subTest(manifest=manifest):
                if "ACCESS=signin" in manifest:
                    self.env.pop("ACCESS", None)
                self.calls.unlink(missing_ok=True)
                result = self.run_bootstrap(manifest, "config")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("BOT_INSPECTION=1 needs ACCESS=signin", result.stderr)
                self.assertEqual(self.docker_calls(), [])
        result = self.run_bootstrap(self.TENANT + "BOT_INSPECTION=on\n", "config")
        self.assertIn("BOT_INSPECTION must be 0 or 1", result.stderr)

    def test_bot_inspection_off_removes_renderer_on_up(self):
        self.env["FAKE_DOCKER_OPS_IDS"] = "insp123"
        self.run_bootstrap(self.TENANT, "up")
        calls = [c["args"] for c in self.docker_calls()]
        for svc in ("inspection-renderer", "inspection-socket-init"):
            self.assertIn(
                [
                    "ps",
                    "-aq",
                    "--filter",
                    "label=com.docker.compose.project=agenttenant",
                    "--filter",
                    f"label=com.docker.compose.service={svc}",
                ],
                calls,
            )
        self.assertTrue(any(c[:2] == ["rm", "-f"] and "insp123" in c for c in calls))

    def test_bot_inspection_off_stops_when_a_lookup_fails(self):
        # An empty list after a failed lookup must not read as "nothing to remove".
        for svc in ("inspection-renderer", "inspection-socket-init"):
            with self.subTest(failing=svc):
                self.calls.unlink(missing_ok=True)
                self.env["FAKE_DOCKER_PS_FAIL_SERVICE"] = svc
                result = self.run_bootstrap(self.TENANT, "up")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(
                    f"could not list this project's {svc} containers", result.stderr
                )
                calls = [c["args"] for c in self.docker_calls()]
                self.assertFalse(any("--wait" in c for c in calls))

    # ── TASK-2545: optional built-in HTTPS ───────────────────────────────────
    HTTPS = "HTTPS_DOMAIN=Hub.Example.Test\nHTTPS_DNS_PROVIDER=dns_cf\n"

    def https_credentials(
        self, text: str = "CF_Token=sample-token\n", mode: int = 0o600
    ) -> Path:
        path = self.secrets_dir() / "https-dns.env"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        path.chmod(mode)
        return path

    def test_https_selects_overlay_origin_and_loopback_frontend(self):
        creds = self.https_credentials()
        self.env.pop("ACCESS", None)
        result = self.run_bootstrap(
            self.TENANT + "ACCESS=signin\n" + self.HTTPS, "config"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        call = self.docker_calls()[-1]
        self.assertTrue(
            any(a.endswith("docker-compose.https.yml") for a in call["args"])
        )
        self.assertEqual(call["origin"], "https://hub.example.test")
        self.assertEqual(call["access"]["BAWTHUB_AUTH_URL"], "https://hub.example.test")
        self.assertEqual(
            call["access"]["LLM_BAWT_PUBLIC_ORIGIN"], "https://hub.example.test"
        )
        self.assertEqual(
            call["https"],
            {
                "HTTPS_DOMAIN": "hub.example.test",
                "HTTPS_DNS_PROVIDER": "dns_cf",
                "HTTPS_PORT": "443",
                "HTTPS_DNS_ENV_FILE": str(creds),
                "FRONTEND_PUBLISH_PREFIX": "127.0.0.1:",
            },
        )
        self.assertNotIn("sample-token", result.stderr + result.stdout)
        # House previews stay plain HTTP on their own ports.
        pool = json.loads((self.root / "rendered/houses.json").read_text())
        self.assertEqual(pool["houses"][0]["origin"], "http://hub.example.test:3101")
        # A non-default port is part of the origin.
        result = self.run_bootstrap(
            self.TENANT + self.HTTPS + "HTTPS_PORT=8443\n", "config"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            self.docker_calls()[-1]["origin"], "https://hub.example.test:8443"
        )

    def test_without_https_the_frontend_port_and_files_are_unchanged(self):
        result = self.run_bootstrap(self.TENANT, "config")
        self.assertEqual(result.returncode, 0, result.stderr)
        call = self.docker_calls()[-1]
        self.assertFalse(
            any(a.endswith("docker-compose.https.yml") for a in call["args"])
        )
        self.assertIsNone(call["https"]["FRONTEND_PUBLISH_PREFIX"])
        self.assertTrue(call["origin"].startswith("http://"))

    def test_https_refuses_bad_settings_and_credentials_before_docker(self):
        cases = [
            (
                "HTTPS_DOMAIN=localhost\nHTTPS_DNS_PROVIDER=dns_cf\n",
                "HTTPS_DOMAIN must be",
            ),
            (
                "HTTPS_DOMAIN=10.0.0.5\nHTTPS_DNS_PROVIDER=dns_cf\n",
                "HTTPS_DOMAIN must be",
            ),
            (
                "HTTPS_DOMAIN=bad_name.example.test\nHTTPS_DNS_PROVIDER=dns_cf\n",
                "HTTPS_DOMAIN must be",
            ),
            ("HTTPS_DOMAIN=hub.example.test\n", "needs HTTPS_DNS_PROVIDER"),
            (self.HTTPS + "HTTPS_PORT=70000\n", "HTTPS_PORT must be"),
            (
                self.HTTPS + "HTTPS_PORT=3000\n",
                "HTTPS_PORT and FRONTEND_PORT must differ",
            ),
            (
                self.HTTPS + "HTTPS_ACME_SERVER=ftp://ca.example.test\n",
                "HTTPS_ACME_SERVER must be",
            ),
            (
                self.HTTPS + "AGENT_ORIGIN=http://hub.example.test:3000\n",
                "AGENT_ORIGIN=http://hub.example.test:3000 conflicts",
            ),
        ]
        self.https_credentials()
        for manifest, message in cases:
            with self.subTest(message=message):
                self.calls.unlink(missing_ok=True)
                result = self.run_bootstrap(self.TENANT + manifest, "config")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)
                self.assertEqual(self.docker_calls(), [])
        for text, mode, message in (
            ("CF_Token=sample-token\n", 0o644, "chmod 600"),
            ("CF_Token = sample-token\n", 0o600, "line 1 must be KEY=VALUE"),
            ("# nothing here\n", 0o600, "has no credentials"),
        ):
            with self.subTest(message=message):
                self.calls.unlink(missing_ok=True)
                self.https_credentials(text, mode)
                result = self.run_bootstrap(self.TENANT + self.HTTPS, "config")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)
                self.assertNotIn("sample-token", result.stderr)
                self.assertEqual(self.docker_calls(), [])
        (self.secrets_dir() / "https-dns.env").unlink()
        result = self.run_bootstrap(self.TENANT + self.HTTPS, "config")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("needs the DNS provider credentials", result.stderr)

    def test_a_rename_that_never_took_effect_keeps_the_name_in_use(self):
        # The service already moved to the new name; the settings did not.
        identity = self.secrets_dir() / ".lan-name"
        identity.parent.mkdir(parents=True, exist_ok=True)
        head = f"https://names.example.test\n{'a' * 64}\n"
        identity.write_text(
            head + "new.names.example.test\nold.names.example.test hub.example.test\n"
        )
        identity.chmod(0o600)
        managed = (
            self.TENANT
            + "HTTPS_DOMAIN=hub.example.test\nHTTPS_DNS_PROVIDER=dns_bawthub\n"
        )
        for _ in range(2):
            result = self.run_bootstrap(managed, "config")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(
                identity.read_text(),
                head
                + "hub.example.test\nnew.names.example.test old.names.example.test\n",
            )
            self.assertEqual(identity.stat().st_mode & 0o777, 0o600)
            self.assertNotIn("a" * 64, result.stderr)
        # A name the service never gave this install is still refused.
        result = self.run_bootstrap(
            managed.replace("hub.example.test", "other.example.test"), "config"
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("saved LAN identity", result.stderr)

    def test_https_stop_works_without_dns_credentials(self):
        # Stopping needs no DNS key; Compose reads an empty env file instead.
        result = self.run_bootstrap(self.TENANT + self.HTTPS, "down")
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.docker_calls()
        self.assertTrue(any("stop" in c["args"] for c in calls))
        self.assertEqual(calls[-1]["https"]["HTTPS_DNS_ENV_FILE"], "/dev/null")
        # Starting still needs them.
        self.calls.unlink(missing_ok=True)
        result = self.run_bootstrap(self.TENANT + self.HTTPS, "up")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("needs the DNS provider credentials", result.stderr)
        self.assertEqual(self.docker_calls(), [])

    def write_https_curl(self, https_answers: bool) -> Path:
        self.expect_healthy()
        log = self.root / "curl-args"
        curl = self.bin / "curl"
        curl.write_text(
            f"#!/bin/sh\n{self.CURL_READ_STDIN_HEADERS}"
            f'echo "$*" >> {log}\n'
            'for a in "$@"; do case "$a" in\n'
            "  */v1/setup/agent-runtime) printf '%s' '{\"ready\": true}'; exit 0;;\n"
            f"  https://*/api/health) {'exit 0' if https_answers else 'exit 60'};;\n"
            "  */health|*/api/health) exit 0;;\n"
            "esac; done\nexit 7\n"
        )
        return log

    def test_verify_with_https_needs_a_verified_answer_for_the_name(self):
        self.https_credentials()
        log = self.write_https_curl(https_answers=False)
        with self.expect_giving_up():
            result = self.run_bootstrap(self.TENANT + self.HTTPS, "verify")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("https https://hub.example.test : FAIL", result.stderr)
        self.assertNotIn("verify OK", result.stderr)
        log.unlink()
        self.write_https_curl(https_answers=True)
        result = self.run_bootstrap(
            self.TENANT + self.HTTPS + "HTTPS_PORT=8443\n", "verify"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("(certificate verified) : OK", result.stderr)
        probe = next(
            line for line in log.read_text().splitlines() if "https://" in line
        )
        # Verified TLS (no -k), the configured name and port pinned to loopback.
        self.assertIn(
            "--resolve hub.example.test:8443:127.0.0.1 "
            "https://hub.example.test:8443/api/health",
            probe,
        )
        self.assertNotIn(" -k", f" {probe}")

    def test_paths_reports_sign_in_address_settings_as_sourced(self):
        self.env["LLM_BAWT_PUBLIC_ORIGIN"] = "http://inherited.example.test:3000"
        result = self.run_bootstrap(
            self.TENANT
            + self.HTTPS
            + "export BAWTHUB_AUTH_PASSKEY_DOMAIN=Example.Test # shared\n"
            + "FRONTEND_HOST=lan.example.test\n",
            "paths",
        )
        # HTTPS refuses the conflicting inherited origin even for paths.
        self.assertNotEqual(result.returncode, 0)
        del self.env["LLM_BAWT_PUBLIC_ORIGIN"]
        result = self.run_bootstrap(
            self.TENANT
            + self.HTTPS
            + "export BAWTHUB_AUTH_PASSKEY_DOMAIN=Example.Test # shared\n"
            + "FRONTEND_HOST=lan.example.test\n",
            "paths",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        values = dict(
            line.split("=", 1) for line in result.stdout.splitlines() if "=" in line
        )
        self.assertEqual(values["PASSKEY_DOMAIN"], "Example.Test")
        self.assertEqual(values["HTTPS_DOMAIN"], "hub.example.test")
        self.assertEqual(values["FRONTEND_HOST"], "lan.example.test")
        # Raw, before HTTPS derives AGENT_ORIGIN.
        self.assertEqual(values["AGENT_ORIGIN"], "")
        self.assertEqual(values["AUTH_URL"], "")
        self.assertEqual(values["ACCESS"], self.env.get("ACCESS", ""))
        self.assertEqual(values["RECORDED_ACCESS"], "")
        # Unset ACCESS: the mode an earlier up recorded is reported.
        self.env.pop("ACCESS", None)
        self.secrets_dir().mkdir(parents=True, exist_ok=True)
        (self.secrets_dir() / ".access").write_text("signin")
        result = self.run_bootstrap(self.TENANT + self.HTTPS, "paths")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("\nACCESS=\nRECORDED_ACCESS=signin\n", result.stdout)
        self.assertEqual(self.docker_calls(), [])

    def test_passkey_domain_must_cover_the_https_name(self):
        self.https_credentials()
        manifest = self.TENANT + "ACCESS=signin\n" + self.HTTPS
        result = self.run_bootstrap(
            manifest + "BAWTHUB_AUTH_PASSKEY_DOMAIN=old.example.test\n", "config"
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "BAWTHUB_AUTH_PASSKEY_DOMAIN=old.example.test must be the sign-in host "
            "hub.example.test",
            result.stderr,
        )
        self.assertEqual(self.docker_calls(), [])
        for ok in ("example.test", "Hub.Example.Test."):
            with self.subTest(ok=ok):
                result = self.run_bootstrap(
                    manifest + f"BAWTHUB_AUTH_PASSKEY_DOMAIN={ok}\n", "config"
                )
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_turning_https_off_removes_only_its_containers(self):
        self.env["FAKE_DOCKER_OPS_IDS"] = "edge123"
        self.run_bootstrap(self.TENANT, "up")
        calls = [c["args"] for c in self.docker_calls()]
        for svc in ("https-edge", "https-acme"):
            self.assertIn(
                [
                    "ps",
                    "-aq",
                    "--filter",
                    "label=com.docker.compose.project=agenttenant",
                    "--filter",
                    f"label=com.docker.compose.service={svc}",
                ],
                calls,
            )
        self.assertTrue(any(c[:2] == ["rm", "-f"] and "edge123" in c for c in calls))

    def test_https_overlay_and_compose_port_are_wired(self):
        overlay = (self.root / "deploy/compose/docker-compose.https.yml").read_text()
        self.assertIn("./https/acme-run.sh:/bawthub/acme-run.sh:ro", overlay)
        self.assertRegex(overlay, r"neilpang/acme\.sh:[0-9.]+@sha256:[0-9a-f]{64}")
        self.assertRegex(overlay, r"traefik:v[0-9.]+@sha256:[0-9a-f]{64}")
        # docs/PRIVACY.md says Traefik and Prisma don't report to their makers.
        self.assertIn("- --global.checkNewVersion=false", overlay)
        bootstrap = (self.root / "deploy/bootstrap.sh").read_text()
        for run in (
            "--entrypoint /app/node_modules/.bin/prisma",
            "--entrypoint sh frontend scripts/dev-deps-sync.sh",
        ):
            before = bootstrap[: bootstrap.index(run)].splitlines()
            self.assertIn("-e CHECKPOINT_DISABLE=1", before[-2], run)
        self.assertIn('"${HTTPS_PUBLISH_PORT:-${HTTPS_PORT:-443}}:443"', overlay)
        base = (self.root / "deploy/compose/docker-compose.base.yml").read_text()
        self.assertIn('"${FRONTEND_PUBLISH_PREFIX-}${FRONTEND_PORT:-3000}:3000"', base)
        self.assertTrue((self.root / "deploy/compose/https/acme-run.sh").exists())

    def test_https_name_can_be_changed_back_to_one_used_before(self):
        """acme.sh --remove leaves the key, which --issue refuses to reuse."""
        box = self.root / "acme-box"
        script = (self.root / "deploy/compose/https/acme-run.sh").read_text()
        script = re.sub(r"/acme\.sh/", f"{box}/state/", script)
        script = script.replace("edge=/edge", f"edge={box}/edge")
        script = script.replace("exec /entry.sh daemon", "exit 0")
        for name, conf in (
            ("left.example", "Le_Domain='left.example'\n"),
            ("kept.example", "Le_Domain='kept.example'\nLe_Keylength='ec-256'\n"),
        ):
            state = box / "state" / f"{name}_ecc"
            state.mkdir(parents=True)
            (state / f"{name}.key").write_text("key")
            (state / f"{name}.conf").write_text(conf)
        (box / "bin").mkdir()
        stub = box / "bin/acme.sh"
        stub.write_text("#!/bin/sh\nexit 0\n")
        stub.chmod(0o755)
        (box / "run.sh").write_text(script)
        for name, survives in (("left.example", False), ("kept.example", True)):
            result = subprocess.run(
                ["sh", str(box / "run.sh")],
                env={
                    "PATH": f"{box}/bin:{os.environ['PATH']}",
                    "HTTPS_DOMAIN": name,
                    "HTTPS_DNS_PROVIDER": "dns_cf",
                },
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual((box / "state" / f"{name}_ecc").exists(), survives)

    def test_https_keys_move_to_p384_without_an_extra_certificate(self):
        """TASK-5097: the saved settings change, so the next renewal makes the key."""
        box = self.root / "acme-box"
        script = (self.root / "deploy/compose/https/acme-run.sh").read_text()
        script = re.sub(r"/acme\.sh/", f"{box}/state/", script)
        script = script.replace("edge=/edge", f"edge={box}/edge")
        script = script.replace("exec /entry.sh daemon", "exit 0")
        state = box / "state/hub.example_ecc"
        state.mkdir(parents=True)
        conf = state / "hub.example.conf"
        conf.write_text("Le_Domain='hub.example'\nLe_Keylength='ec-256'\n")
        (state / "hub.example.key").write_text("current")
        (state / "hub.example.key.next").write_text("made in advance")
        (box / "bin").mkdir()
        stub = box / "bin/acme.sh"
        stub.write_text(f'#!/bin/sh\necho "$*" >> {box}/calls\n')
        stub.chmod(0o755)
        (box / "run.sh").write_text(script)
        for _ in range(2):  # a second start changes nothing more
            result = subprocess.run(
                ["sh", str(box / "run.sh")],
                env={
                    "PATH": f"{box}/bin:{os.environ['PATH']}",
                    "HTTPS_DOMAIN": "hub.example",
                    "HTTPS_DNS_PROVIDER": "dns_cf",
                },
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(
                conf.read_text(),
                "Le_Domain='hub.example'\nLe_Keylength='ec-384'\nLe_ForceNewDomainKey='1'\n",
            )
        self.assertEqual((state / "hub.example.key").read_text(), "current")
        self.assertFalse((state / "hub.example.key.next").exists())
        calls = (box / "calls").read_text()
        self.assertIn("--keylength ec-384 --always-force-new-domain-key", calls)
        self.assertNotIn("--force ", calls)

    def host_access(self, new_key_works: bool, **env: str):
        """Runs bootstrap's host access step against a stub bridge."""
        text = (self.root / "deploy/bootstrap.sh").read_text()
        names = (
            "bot_key",
            "deauthorize_key",
            "revoke_host_access",
            "host_access_hostkey",
            "provision_host_access",
        )
        found = re.finditer(r"^(\w+)\(\) \{\n.*?^\}$", text, re.M | re.S)
        bodies = {match[1]: match[0] for match in found}
        functions = "\n".join(bodies[name] for name in names)
        box = self.root / "host-access"
        bridge = box / "bridge"
        trust = bridge / "bawthub"
        if not box.exists():
            (box / "home/.ssh").mkdir(parents=True)
            trust.mkdir(parents=True)
            (box / "etc").mkdir()
            (bridge / "id_ecdsa.pub").write_text("ecdsa-sha2-nistp384 AAAAnew bots\n")
            (bridge / "id_ed25519.pub").write_text("ssh-ed25519 AAAAold bots\n")
            (trust / "host-1.conf").write_text("IdentityFile ~/.ssh/id_ed25519\n")
            for kind in ("rsa", "ed25519"):
                (box / f"etc/ssh_host_{kind}_key.pub").write_text(
                    f"ssh-{kind} AAAAhost{kind} root\n"
                )
            # No newline at the end: the added key must not join this line.
            (box / "home/.ssh/authorized_keys").write_text(
                "ssh-ed25519 AAAAold bots\nssh-ed25519 AAAAmine me"
            )
            (box / "bin").mkdir()
            for name, body in (
                (
                    "ssh-keyscan",
                    "echo 'h ssh-ed25519 AAAAhosted25519'; echo 'h ssh-rsa AAAAhostrsa'",
                ),
                ("docker", "exit 0"),
                (
                    "ssh",
                    '[ "$FAKE_LOGIN" = 1 ] || { echo "Permission denied" >&2; exit 255; }\n'
                    'printf "HA_LOGIN_OK\\nHA_DOCKER_OK 3\\n"',
                ),
            ):
                stub = box / "bin" / name
                stub.write_text(f"#!/bin/sh\n{body}\n")
                stub.chmod(0o755)
        reply = {
            "host_id": 1,
            "alias": "bawthub-host-1",
            "trust_dir": str(trust),
            "stem": "host-1",
            "known_hosts": "known\n",
            "conf": "IdentityFile ~/.ssh/id_ecdsa\n",
            "install_script": 'printf %s "$4" > "$1/$3.conf"',
        }
        stubs = f"""
set -euo pipefail
log() {{ echo "$*"; }}
step() {{ echo "$*"; }}
host_access_sshd_up() {{ true; }}
computer_access_state() {{ echo on; }}
compose() {{
  local last="${{!#}}"
  case " $* " in
    *" cat /home/bridge/.ssh/"*) cat "{bridge}/${{last##*/}}" ;;
    *" register "*) cat > "{box}/registered"; cat "{box}/reply" ;;
    *".host_access_local failed "*) echo "${{last}}" > "{box}/failed" ;;
    *" python -c "*) while [ "$1" != python ]; do shift; done; shift; python3 "$@" ;;
  esac
}}
HOST_ACCESS_LABEL="This computer" HOST_ACCESS_PORT=22 HOST_ACCESS_KEY_DIR="{box}/etc"
"""
        (box / "reply").write_text(json.dumps(reply))
        result = subprocess.run(
            ["bash", "-c", f"{stubs}\n{functions}\nprovision_host_access"],
            env={
                "PATH": f"{box}/bin:{os.environ['PATH']}",
                "HOME": str(box / "home"),
                "FAKE_LOGIN": "1" if new_key_works else "0",
                **env,
            },
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return (
            result.stdout,
            (box / "home/.ssh/authorized_keys").read_text().splitlines(),
            (trust / "host-1.conf").read_text(),
        )

    def test_bots_old_key_leaves_this_computer_only_after_the_new_one_signs_in(self):
        mine, old = "ssh-ed25519 AAAAmine me", "ssh-ed25519 AAAAold bots"
        new = "ecdsa-sha2-nistp384 AAAAnew bawthub-bots"
        out, keys, conf = self.host_access(new_key_works=False)
        self.assertIn("they keep using their previous one", out)
        self.assertEqual(keys, [old, mine, new])
        self.assertIn("id_ed25519", conf)
        registered = json.loads((self.root / "host-access/registered").read_text())
        self.assertEqual(registered["host_keys"], ["ssh-rsa AAAAhostrsa"])
        # Settings > Host access shows this computer still has the old key.
        self.assertEqual(
            (self.root / "host-access/failed").read_text(), "new_key_login_failed\n"
        )

        out, keys, conf = self.host_access(new_key_works=True)
        self.assertIn("removed their previous one", out)
        self.assertEqual(keys, [mine, new])
        self.assertIn("id_ecdsa", conf)

    def test_host_access_off_removes_both_of_the_bots_keys(self):
        self.host_access(new_key_works=False)
        out, keys, _ = self.host_access(new_key_works=False, HOST_ACCESS="0")
        self.assertIn("removed the bots' key", out)
        self.assertEqual(keys, ["ssh-ed25519 AAAAmine me"])

    def test_sign_in_origin_is_the_public_origin_when_only_it_is_set(self):
        self.env.pop("ACCESS", None)
        result = self.run_bootstrap(
            self.TENANT + "ACCESS=signin\nBAWTHUB_AUTH_URL=https://tenant.example\n",
            "config",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        access = self.docker_calls()[-1]["access"]
        self.assertEqual(access["BAWTHUB_AUTH_URL"], "https://tenant.example")
        self.assertEqual(access["LLM_BAWT_PUBLIC_ORIGIN"], "https://tenant.example")

    def core_house_overlays(self) -> list[str]:
        core = [
            c["args"]
            for c in self.docker_calls()
            if "up" in c["args"] and "--wait" in c["args"] and "app" in c["args"]
        ]
        self.assertTrue(core)
        return sorted(
            {a for args in core for a in args if a.endswith("/houses.compose.yml")}
        )

    def test_up_starts_services_from_a_durable_house_overlay(self):
        # The harness has no live services, so up's final readiness check fails.
        self.run_bootstrap(self.TENANT, "up")
        applied_root = self.root / "deploy/.generated/agenttenant/applied"
        (applied,) = applied_root.glob("*/houses.compose.yml")
        self.assertRegex(applied.parent.name, r"^[0-9a-f]{64}$")
        # Containers label their file list; scratch is gone after exit.
        self.assertEqual(self.core_house_overlays(), [str(applied)])

    def test_a_later_overlay_never_rewrites_an_applied_one(self):
        self.run_bootstrap(self.TENANT + "HOUSES=1\n", "up")
        (first,) = self.core_house_overlays()
        before = Path(first).read_bytes()
        self.calls.unlink(missing_ok=True)
        self.run_bootstrap(self.TENANT + "HOUSES=2\n", "up")
        (second,) = self.core_house_overlays()
        self.assertNotEqual(first, second)
        # Containers started by the first run still name unchanged content.
        self.assertEqual(Path(first).read_bytes(), before)
        self.calls.unlink(missing_ok=True)
        self.run_bootstrap(self.TENANT + "HOUSES=1\n", "up")
        self.assertEqual(self.core_house_overlays(), [first])

    def test_houses_keep_git_credentials_and_skills_with_or_without_agent_tools(self):
        for agent_tools in ("1", "0"):
            with self.subTest(agent_tools=agent_tools):
                result = self.run_bootstrap(
                    self.TENANT + f"AGENT_TOOLS={agent_tools}\n", "config"
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                overlay, _ = self.houses_files()
                text = overlay.read_text()
                self.assertIn("CLAUDE_CODE_SKILLS_PATH=/opt/bawthub/skills", text)
                self.assertIn(
                    "BRIDGE_GIT_CREDENTIAL_TOKEN_FILE=/run/bridge-tokens/git-credential",
                    text,
                )
                self.assertIn("bridge-tokens:/run/bridge-tokens:ro", text)
                if agent_tools == "1":
                    self.assertIn(
                        "CRAWL4AI_API_TOKEN_FILE=/run/bridge-tokens/crawl4ai", text
                    )
                    # Houses write the bearer into their MCP settings once at boot,
                    # so they wait for the app's startup export.
                    self.assertIn("app:\n        condition: service_healthy", text)
                    self.assertNotIn("service_started", text)
                else:
                    self.assertNotIn("CRAWL4AI_API_TOKEN_FILE", text)

    def test_verify_waits_for_the_agent_tools(self):
        self.write_curl('{"ready": true, "backend": "claude-code"}')
        self.env["FAKE_DOCKER_TOOLS_DOWN"] = "1"
        with self.expect_giving_up():
            result = self.run_bootstrap(self.TENANT, "verify")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("agent tools : FAIL", result.stderr)
        result = self.run_bootstrap(self.TENANT + "AGENT_TOOLS=0\n", "verify")
        self.assertEqual(result.returncode, 0, result.stderr)
        del self.env["FAKE_DOCKER_TOOLS_DOWN"]
        result = self.run_bootstrap(self.TENANT, "verify")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("agent tools : OK", result.stderr)

    # ── TASK-1477: retired pgcrypto vault → one-shot import ──────────────────
    MASTER = "M" * 44

    def provision_tenant_root(self) -> None:
        """An existing tenant: `up` ran once, so the root key file exists."""
        self.run_bootstrap(self.TENANT, "up")
        self.calls.unlink(missing_ok=True)

    def write_import_root_key(self) -> None:
        """Import dispatch needs the persisted app key, not a running tenant."""
        path = self.secrets_dir() / ".llm-bawt-secret-key"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(self.FERNET)
        path.chmod(0o600)

    def write_master_key(self, value: str | None = None) -> Path:
        path = self.secrets_dir() / ".master-key"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(self.MASTER if value is None else value)
        path.chmod(0o600)
        return path

    def import_runs(self):
        return [
            c
            for c in self.docker_calls()
            if c["args"][-2:] == ["-m", "llm_bawt.vault_import"]
        ]

    def test_up_keeps_an_existing_master_key_and_points_at_import(self):
        self.provision_tenant_root()
        key = self.write_master_key()
        result = self.run_bootstrap(self.TENANT, "up")
        self.assertEqual(key.read_text(), self.MASTER, "never rewritten")
        self.assertIn("./bootstrap.sh import-vault", result.stderr)
        self.assertEqual(self.import_runs(), [], "up never imports by itself")
        self.assertNotIn(self.MASTER, json.dumps(self.docker_calls()))

    def test_import_vault_without_a_master_key_has_nothing_to_import(self):
        # A missing legacy key is a no-op even before the app key is provisioned.
        result = self.run_bootstrap(self.TENANT, "import-vault")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("nothing to import", result.stderr)
        self.assertEqual(self.docker_calls(), [])

    def test_import_vault_requires_a_provisioned_root(self):
        self.write_master_key()
        result = self.run_bootstrap(self.TENANT, "import-vault")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("run ./bootstrap.sh up first", result.stderr)
        self.assertEqual(self.docker_calls(), [])

    def test_import_vault_refuses_an_empty_master_key_file(self):
        # The legacy key's empty-file guard runs before the app-key prerequisite.
        self.write_master_key("")
        result = self.run_bootstrap(self.TENANT, "import-vault")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("master key file is empty", result.stderr)
        self.assertEqual(self.docker_calls(), [])

    def test_import_vault_runs_the_app_one_shot_with_a_read_only_key_mount(self):
        self.write_import_root_key()
        key = self.write_master_key()
        result = self.run_bootstrap(self.TENANT, "import-vault")
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.docker_calls()
        self.assertEqual(calls[0]["args"][-4:], ["up", "-d", "--wait", "postgres"])
        (run,) = self.import_runs()
        args = run["args"]
        self.assertIn("run", args)
        self.assertIn("--rm", args)
        self.assertIn("--no-deps", args)
        self.assertIn(f"{key}:/run/bawthub-vault/master-key:ro", args)
        self.assertIn("BAWTHUB_MASTER_KEY_FILE=/run/bawthub-vault/master-key", args)
        self.assertEqual(args[-3:], ["app", "-m", "llm_bawt.vault_import"])
        # As root: the app's own entrypoint drops root and couldn't read the key.
        self.assertEqual(args[args.index("--entrypoint") + 1], "python")
        # The key reaches the container only as a mounted file, never argv.
        self.assertNotIn(self.MASTER, json.dumps(calls))
        self.assertIn('"outcome": "imported"', result.stdout)
        self.assertEqual(key.read_text(), self.MASTER, "the source key is kept")

    def test_import_vault_external_db_starts_nothing_else(self):
        self.write_import_root_key()
        self.write_master_key()
        result = self.run_bootstrap(self.TENANT + self.EXTERNAL_DB, "import-vault")
        self.assertEqual(result.returncode, 0, result.stderr)
        flat = [a for c in self.docker_calls() for a in c["args"]]
        self.assertNotIn("postgres", flat[-1:])
        self.assertNotIn("--wait", flat)
        self.assertEqual(len(self.import_runs()), 1)

    def test_import_vault_persists_a_key_supplied_only_in_the_environment(self):
        self.write_import_root_key()
        result = self.run_bootstrap(
            self.TENANT + f"BAWTHUB_MASTER_KEY={self.MASTER}\n", "import-vault"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        key = self.secrets_dir() / ".master-key"
        self.assertEqual(key.read_text(), self.MASTER)
        self.assertEqual(key.stat().st_mode & 0o777, 0o600)
        self.assertEqual(len(self.import_runs()), 1)
        self.assertNotIn(self.MASTER, json.dumps(self.docker_calls()))

    def test_import_vault_reports_failure_and_an_image_without_the_command(self):
        self.write_import_root_key()
        self.write_master_key()
        self.env["FAKE_DOCKER_VAULT_RC"] = "1"
        result = self.run_bootstrap(self.TENANT, "import-vault")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("rerun ./bootstrap.sh import-vault", result.stderr)
        self.calls.unlink()
        self.env["FAKE_DOCKER_VAULT_RC"] = "0"
        self.env["FAKE_DOCKER_VAULT_PREFLIGHT_RC"] = "1"
        result = self.run_bootstrap(self.TENANT, "import-vault")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("pin a newer APP_IMAGE_REF", result.stderr)
        self.assertEqual(self.import_runs(), [])

    def test_import_vault_takes_no_options(self):
        # Invalid options must fail before any tenant provisioning or Docker work.
        env = self.env.copy()
        path = self.root / "alternate.env"
        path.write_text(self.TENANT)
        env["TENANT_ENV"] = str(path)
        result = subprocess.run(
            [str(self.root / "deploy/bootstrap.sh"), "import-vault", "--delete"],
            env=env,
            text=True,
            capture_output=True,
            timeout=10,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("import-vault takes no options", result.stderr)
        self.assertEqual(self.docker_calls(), [])
        self.assertFalse(
            self.secrets_dir().exists(),
            "invalid options must not provision tenant secrets",
        )

    # ── access posture and generated DB password (TASK-2390) ────────────────
    NO_PASSWORD = "MODE=prod\nVOICE=off\nTENANT_NAME=agenttenant\n"

    def compose_access(self, action_word: str = "config"):
        calls = [c for c in self.docker_calls() if c["args"][:1] == ["compose"]]
        self.assertTrue(calls)
        return calls[-1]["access"]

    def test_fresh_install_defaults_to_signin(self):
        self.env.pop("ACCESS")
        result = self.run_bootstrap(self.TENANT + "AGENT_ORIGIN=http://box.lan:3000\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            self.compose_access(),
            {
                "ACCESS": "signin",
                "BAWTHUB_AUTH_SESSIONS": "on",
                "BAWTHUB_AUTH_URL": "http://box.lan:3000",
                "BAWTHUB_IDENTITY_HEADERS": "untrusted",
                "BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY": "anonymous",
                "APP_PUBLISH_PREFIX": "127.0.0.1:",
                "LLM_BAWT_PUBLIC_ORIGIN": "http://box.lan:3000",
            },
        )
        # config is read-only: nothing recorded yet.
        self.assertFalse((self.secrets_dir() / ".access").exists())

    def test_signin_auth_url_prefers_the_public_origin(self):
        self.env.pop("ACCESS")
        result = self.run_bootstrap(
            self.TENANT + "LLM_BAWT_PUBLIC_ORIGIN=https://hub.example.com/\n"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            self.compose_access()["BAWTHUB_AUTH_URL"], "https://hub.example.com"
        )
        # Same rule as the frontend: bare origin, one optional trailing slash,
        # explicit or derived; no path, query, fragment, credentials or bad port.
        for setting in (
            "LLM_BAWT_PUBLIC_ORIGIN=https://hub.example.com/app",
            "LLM_BAWT_PUBLIC_ORIGIN='https://hub.example.com?unexpected=1'",
            "LLM_BAWT_PUBLIC_ORIGIN='https://hub.example.com#frag'",
            "LLM_BAWT_PUBLIC_ORIGIN=https://hub.example.com:99999",
            "LLM_BAWT_PUBLIC_ORIGIN=https://hub.example.com:0",
            "LLM_BAWT_PUBLIC_ORIGIN=https://user:pw@hub.example.com",
            "BAWTHUB_AUTH_URL=ftp://hub.example.com",
        ):
            result = self.run_bootstrap(self.TENANT + setting + "\n")
            self.assertNotEqual(result.returncode, 0, setting)
            self.assertIn("bare http(s) sign-in origin", result.stderr)
        for setting, expected in (
            ("BAWTHUB_AUTH_URL=https://hub.example.com/", "https://hub.example.com"),
            ("BAWTHUB_AUTH_URL=http://10.0.0.5:8840", "http://10.0.0.5:8840"),
        ):
            result = self.run_bootstrap(self.TENANT + setting + "\n")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(self.compose_access()["BAWTHUB_AUTH_URL"], expected)

    def test_signin_gates_house_previews_and_trusted_lan_does_not(self):
        overlay, _ = self.houses_files()

        def identity(headers: str, policy: str) -> None:
            text = overlay.read_text()
            self.assertEqual(text.count(f"BAWTHUB_IDENTITY_HEADERS={headers}\n"), 2)
            self.assertEqual(
                text.count(f"BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY={policy}\n"), 2
            )

        # trusted-lan (the fixture's ACCESS) keeps the earlier open preview.
        result = self.run_bootstrap(self.TENANT)
        self.assertEqual(result.returncode, 0, result.stderr)
        identity("untrusted", "selected-subject")
        self.assertEqual(overlay.read_text().count("BAWT_HOUSE_PREVIEW_GATE=off"), 2)
        self.env.pop("ACCESS")
        result = self.run_bootstrap(self.TENANT)
        self.assertEqual(result.returncode, 0, result.stderr)
        text = overlay.read_text()
        self.assertEqual(text.count("BAWT_HOUSE_PREVIEW_GATE=on"), 2)
        # Only behind the gate, which alone sets the header, is it believed.
        identity("trusted", "anonymous")
        self.assertNotIn("BAWT_HOUSE_PREVIEW_GATE=off", text)
        # The opt-out stays the operator's choice but is called out.
        result = self.run_bootstrap(self.TENANT + "BAWT_HOUSE_PREVIEW_GATE=off\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(overlay.read_text().count("BAWT_HOUSE_PREVIEW_GATE=off"), 2)
        self.assertIn(
            "WARNING ACCESS=signin but BAWT_HOUSE_PREVIEW_GATE=off", result.stderr
        )
        identity("untrusted", "anonymous")
        result = self.run_bootstrap(self.TENANT + "BAWT_HOUSE_PREVIEW_GATE=yes\n")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("BAWT_HOUSE_PREVIEW_GATE must be on or off", result.stderr)
        self.assertNotIn("compose", [c["args"][0] for c in self.docker_calls()[-1:]])

    def compose_enforce(self):
        calls = [c for c in self.docker_calls() if c["args"][:1] == ["compose"]]
        self.assertTrue(calls)
        return calls[-1]["enforce"]

    def test_signin_enforces_app_auth_and_trusted_lan_does_not(self):
        # trusted-lan (the fixture's ACCESS) keeps the app's own defaults.
        result = self.run_bootstrap(self.TENANT)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(set(self.compose_enforce().values()), {None})
        self.env.pop("ACCESS")
        result = self.run_bootstrap(self.TENANT + "AGENT_ORIGIN=http://box.lan:3000\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            self.compose_enforce(),
            {
                "LLM_BAWT_API_AUTH_MODE": "enforce",
                "LLM_BAWT_MCP_AUTH_MODE": "enforce",
                "LLM_BAWT_HOST_GUARD": "enforce",
                "LLM_BAWT_ALLOWED_HOSTS": "box.lan",
            },
        )
        # Each opt-out is that one variable: kept, but called out.
        result = self.run_bootstrap(
            self.TENANT
            + "AGENT_ORIGIN=http://box.lan:3000\nLLM_BAWT_MCP_AUTH_MODE=log\n"
            "LLM_BAWT_ALLOWED_HOSTS=hub.example.com\n"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        enforce = self.compose_enforce()
        self.assertEqual(enforce["LLM_BAWT_MCP_AUTH_MODE"], "log")
        self.assertEqual(enforce["LLM_BAWT_API_AUTH_MODE"], "enforce")
        self.assertEqual(enforce["LLM_BAWT_ALLOWED_HOSTS"], "hub.example.com")
        self.assertIn(
            "WARNING ACCESS=signin but LLM_BAWT_MCP_AUTH_MODE=log", result.stderr
        )
        # The app reads an unknown mode as off, so a typo stops bootstrap.
        for extra, message in (
            (
                "LLM_BAWT_API_AUTH_MODE=enforced\n",
                "LLM_BAWT_API_AUTH_MODE must be enforce, log or off",
            ),
            (
                "LLM_BAWT_HOST_GUARD=log\n",
                "LLM_BAWT_HOST_GUARD must be enforce, report or off",
            ),
            # A valid word after a colon is still not a mode (the app reads off).
            (
                "LLM_BAWT_API_AUTH_MODE=enforce:off\n",
                "LLM_BAWT_API_AUTH_MODE must be enforce, log or off",
            ),
            (
                "LLM_BAWT_MCP_AUTH_MODE=enforce:\n",
                "LLM_BAWT_MCP_AUTH_MODE must be enforce, log or off",
            ),
            (
                "LLM_BAWT_HOST_GUARD=enforce:enforce\n",
                "LLM_BAWT_HOST_GUARD must be enforce, report or off",
            ),
            (
                "LLM_BAWT_API_AUTH_MODE=off:\n",
                "LLM_BAWT_API_AUTH_MODE must be enforce, log or off",
            ),
        ):
            calls = len(self.docker_calls())
            result = self.run_bootstrap(
                self.TENANT + "AGENT_ORIGIN=http://box.lan:3000\n" + extra
            )
            self.assertNotEqual(result.returncode, 0, extra)
            self.assertIn(message, result.stderr)
            # Only the read-only existing-install detection ran; no Compose.
            new = self.docker_calls()[calls:]
            self.assertNotIn("compose", [c["args"][0] for c in new], extra)

    def test_verify_fails_on_a_weaker_effective_auth_mode_without_opt_out(self):
        self.env.pop("ACCESS")
        self.write_curl('{"ready": true, "backend": "claude-code"}')
        manifest = self.TENANT + "AGENT_ORIGIN=http://box.lan:3000\n"
        result = self.run_bootstrap(manifest, "verify")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("auth modes (API, MCP, host guard) : OK", result.stderr)
        # A stored settings row beats the env default.
        self.env["FAKE_DOCKER_AUTH_MODES"] = (
            "LLM_BAWT_API_AUTH_MODE off\nLLM_BAWT_MCP_AUTH_MODE enforce\n"
            "LLM_BAWT_HOST_GUARD enforce"
        )
        result = self.run_bootstrap(manifest, "verify")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "auth modes : FAIL (weaker than enforce without an opt-out: "
            "LLM_BAWT_API_AUTH_MODE=off",
            result.stderr,
        )
        self.assertNotIn("timed out", result.stderr)
        # Unresolved (settings not readable yet, TASK-3263) is not a weak
        # verdict: it retries until the deadline and reports why.
        self.env["FAKE_DOCKER_AUTH_MODES"] = (
            "LLM_BAWT_API_AUTH_MODE unresolved\nLLM_BAWT_MCP_AUTH_MODE unresolved\n"
            "LLM_BAWT_HOST_GUARD enforce"
        )
        with self.expect_giving_up():
            result = self.run_bootstrap(manifest, "verify")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "auth modes : FAIL (LLM_BAWT_API_AUTH_MODE unresolved: the app could "
            "not read its runtime settings",
            result.stderr,
        )
        self.assertNotIn("weaker than enforce", result.stderr)
        self.env["FAKE_DOCKER_AUTH_MODES"] = (
            "LLM_BAWT_API_AUTH_MODE off\nLLM_BAWT_MCP_AUTH_MODE enforce\n"
            "LLM_BAWT_HOST_GUARD enforce"
        )
        # The manifest's opt-out turns the same finding into a warning.
        result = self.run_bootstrap(manifest + "LLM_BAWT_API_AUTH_MODE=off\n", "verify")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(
            "WARNING LLM_BAWT_API_AUTH_MODE: effective mode off (manifest opt-out)",
            result.stderr,
        )
        # A malformed value is never an opt-out: verify stops on it too.
        result = self.run_bootstrap(
            manifest + "LLM_BAWT_API_AUTH_MODE=enforce:off\n", "verify"
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "LLM_BAWT_API_AUTH_MODE must be enforce, log or off", result.stderr
        )
        self.assertNotIn("manifest opt-out", result.stderr)

    # ── TASK-2390 S4: exposure probe ─────────────────────────────────────────
    def write_probe_curl(self) -> Path:
        """A curl that is healthy and answers probes like a secured tenant.

        Ports listed in FAKE_OPEN_PORTS answer 200 (101 for upgrades) instead.
        Every probe's URL and Host header is appended to the returned log.
        """
        self.expect_healthy()
        log = self.root / "curl-probes"
        curl = self.bin / "curl"
        curl.write_text(
            "#!/usr/bin/env python3\n"
            "import os, sys, re\n"
            "a = sys.argv[1:]\n"
            "url = next(x for x in a if x.startswith('http'))\n"
            "if url.endswith('/v1/setup/agent-runtime'):\n"
            "  if '@-' in a: sys.stdin.read()\n"
            '  print(\'{"ready": true, "backend": "claude-code"}\', end=\'\'); sys.exit(0)\n'
            "unreachable = os.environ.get('FAKE_UNREACHABLE_ADDRESS')\n"
            "if unreachable and f'//{unreachable}:' in url:\n"
            "  if '-w' in a: print('000', end='')\n"
            "  sys.exit(int(os.environ.get('FAKE_UNREACHABLE_EXIT', '56')))  # 56: reset\n"
            "if url.endswith('/health'): sys.exit(0)\n"
            "slow = os.environ.get('FAKE_SLOW_PORT')\n"
            "if slow and f':{slow}/' in url:\n"
            "  seen = os.environ['FAKE_SLOW_SEEN']\n"
            "  n = os.path.getsize(seen) if os.path.exists(seen) else 0\n"
            "  if n < int(os.environ.get('FAKE_SLOW_TIMES', '1')):\n"
            "    open(seen, 'a').write('x'); print('000', end=''); sys.exit(28)\n"
            "host = next((x[6:] for x in a if x.startswith('Host: ')), '')\n"
            "upgrade = 'Upgrade: websocket' in a\n"
            "tls = '-k' in a\n"
            f"with open({str(log)!r}, 'a') as f: f.write(f'{{url}} {{host}} {{upgrade}}{{\" tls\" if tls else \"\"}}\\n')\n"
            "port = re.match(r'https?://[^/]*:(\\d+)', url).group(1)\n"
            "open_ = port in os.environ.get('FAKE_OPEN_PORTS', '').split(',')\n"
            "body = {'3000': '{\"code\":\"user_required\"}', '443': '{\"code\":\"user_required\"}', '8642': '{\"detail\": \"missing_credentials\"}',\n"
            "        '8001': '{\"detail\": \"missing_credentials\"}'}.get(port, '<title>House: sign-in needed</title>')\n"
            "code = ('101' if upgrade else '200') if open_ else '401'\n"
            "out = a[a.index('-o') + 1]\n"
            "if upgrade and port in os.environ.get('FAKE_UPGRADE_CLOSED_PORTS', '').split(','):\n"
            "  open(out, 'w').write(''); print('000', end=''); sys.exit(52)  # closed, no reply\n"
            "open(out, 'w').write('{}' if open_ else body)\n"
            "print(code, end='')\n"
        )
        curl.chmod(0o755)
        return log

    PUBLISHED = (
        "app 127.0.0.1|8642|8642 127.0.0.1|8001|8001\n"
        "frontend 0.0.0.0|3000|3000 ::|3000|3000\n"
        "house-h1 0.0.0.0|3101|5173 ::|3101|5173\n"
        "postgres |0|5432\n"
    )

    def signin_verify(self, extra: str = "") -> subprocess.CompletedProcess[str]:
        self.env.pop("ACCESS", None)
        self.env["PROBE_ADDRESS"] = "192.0.2.10"
        manifest = (
            self.TENANT
            + "ACCESS=signin\nLLM_BAWT_PUBLIC_ORIGIN=https://tenant.example\n"
            + extra
        )
        return self.run_bootstrap(manifest, "verify")

    def test_exposure_probe_passes_when_every_published_port_refuses_anonymous(self):
        log = self.write_probe_curl()
        self.env["FAKE_DOCKER_PUBLISHERS"] = self.PUBLISHED
        result = self.signin_verify()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(
            "exposure (published ports refuse anonymous callers) : OK", result.stderr
        )
        probes = log.read_text().splitlines()
        # Loopback-only app ports and unpublished ports are not probed; the
        # IPv6 duplicate of a port is probed once.
        self.assertFalse(
            any(":8642/" in p or ":8001/" in p or ":5432" in p for p in probes)
        )
        frontend = [p for p in probes if p.startswith("http://192.0.2.10:3000/")]
        hosts = {p.split()[1] for p in frontend}
        self.assertEqual(
            hosts, {"192.0.2.10:3000", "localhost:3000", "frontend", "tenant.example"}
        )
        self.assertEqual(len(frontend), 12)  # bots, forged identity, upgrade × 4 hosts
        self.assertTrue(any(p.startswith("http://192.0.2.10:3101/ ") for p in probes))

    def test_exposure_probe_checks_the_https_edge_over_tls(self):
        # TASK-2545: the built-in HTTPS proxy fronts the frontend on 443.
        log = self.write_probe_curl()
        self.env["FAKE_DOCKER_PUBLISHERS"] = (
            self.PUBLISHED + "https-edge 0.0.0.0|443|443\n"
        )
        result = self.signin_verify()
        self.assertEqual(result.returncode, 0, result.stderr)
        edge = [
            p
            for p in log.read_text().splitlines()
            if p.startswith("https://192.0.2.10:443/")
        ]
        self.assertEqual(len(edge), 12)
        self.assertTrue(all(p.endswith(" tls") for p in edge))
        self.env["FAKE_OPEN_PORTS"] = "443"
        result = self.signin_verify()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "exposure : FAIL (https-edge :443 /api/bots (Host 192.0.2.10:443) answered 200",
            result.stderr,
        )

    def test_exposure_probe_uses_loopback_when_wsl_resets_its_own_address(self):
        # TASK-3821: WSL reset connections to its own LAN address, so a secured
        # install failed verify as if it were open to everyone.
        log = self.write_probe_curl()
        self.env["FAKE_DOCKER_PUBLISHERS"] = (
            self.PUBLISHED + "https-edge 0.0.0.0|443|443\n"
        )
        self.env["FAKE_UNREACHABLE_ADDRESS"] = "192.0.2.10"
        self.write_uname("6.6.87.2-microsoft-standard-WSL2")
        result = self.signin_verify()
        self.assertEqual(result.returncode, 0, result.stderr)
        probes = log.read_text().splitlines()
        edge = [p for p in probes if p.startswith("https://127.0.0.1:443/")]
        self.assertEqual(len(edge), 12)
        self.assertTrue(any(p.split()[1] == "192.0.2.10:443" for p in edge))
        # Still strict on loopback.
        self.env["FAKE_OPEN_PORTS"] = "443"
        result = self.signin_verify()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("exposure : FAIL (https-edge :443 /api/bots", result.stderr)
        self.env["FAKE_OPEN_PORTS"] = ""

        def assert_no_fallback() -> None:
            log.unlink(missing_ok=True)
            with self.expect_giving_up():
                result = self.signin_verify()
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("did not answer", result.stderr)
            self.assertFalse(log.exists() and "//127.0.0.1:" in log.read_text())

        # One address or IPv6 only: 127.0.0.1 may be some other listener.
        for bind in ("192.0.2.10", "::"):
            self.env["FAKE_DOCKER_PUBLISHERS"] = f"frontend {bind}|3000|3000\n"
            assert_no_fallback()
        # A timeout is not a reset, and other systems have no such quirk.
        self.env["FAKE_DOCKER_PUBLISHERS"] = self.PUBLISHED
        self.env["FAKE_UNREACHABLE_EXIT"] = "28"
        assert_no_fallback()
        self.env["FAKE_UNREACHABLE_EXIT"] = "56"
        self.write_uname("6.8.0-generic")
        assert_no_fallback()

    def test_exposure_probe_asks_again_when_a_port_is_slow_to_answer(self):
        # TASK-4228: a house that had just started missed the 5 second limit, so
        # a good install failed as if the port were open to everyone.
        self.write_probe_curl()
        self.env["FAKE_DOCKER_PUBLISHERS"] = self.PUBLISHED
        self.env["FAKE_SLOW_PORT"] = "3101"
        seen = self.root / "slow-seen"
        self.env["FAKE_SLOW_SEEN"] = str(seen)
        result = self.signin_verify()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(seen.exists())
        # A slow port that turns out to be open still fails.
        seen.unlink()
        self.env["FAKE_OPEN_PORTS"] = "3101"
        result = self.signin_verify()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "house preview :3101 / (Host 192.0.2.10:3101) answered 200", result.stderr
        )
        self.assertIn("a published port answers without credentials", result.stderr)

    @unittest.skipUnless(os.path.exists("/proc/uptime"), "needs /proc/uptime")
    def test_a_clock_jump_does_not_end_the_wait_for_a_slow_port(self):
        # TASK-5036: WSL's clock jumped three hours forward during the check, and
        # the minute a slow port gets was over at once.
        self.write_probe_curl()
        self.env["FAKE_DOCKER_PUBLISHERS"] = self.PUBLISHED
        self.env["FAKE_SLOW_PORT"] = "3101"
        self.env["FAKE_SLOW_TIMES"] = "3"
        self.env["FAKE_SLOW_SEEN"] = str(self.root / "slow-seen")
        jump = self.root / "clock-jump.sh"
        jump.write_text("sleep() { SECONDS=$((SECONDS + 10800)); }\n")
        self.env["BASH_ENV"] = str(jump)
        result = self.signin_verify()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.root / "slow-seen").read_text(), "xxx")

    def test_exposure_probe_says_when_a_port_never_answered(self):
        self.write_probe_curl()
        self.env["FAKE_DOCKER_PUBLISHERS"] = self.PUBLISHED
        self.env["FAKE_UPGRADE_CLOSED_PORTS"] = "3101"
        with self.expect_giving_up():
            result = self.signin_verify("HOUSE_PREVIEW=on\n")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("a published port did not answer", result.stderr)
        self.assertNotIn("without credentials", result.stderr)

    def test_exposure_probe_on_wsl_still_reports_an_open_lan_port(self):
        log = self.write_probe_curl()
        self.write_uname("6.6.87.2-microsoft-standard-WSL2")
        self.env["FAKE_DOCKER_PUBLISHERS"] = self.PUBLISHED
        self.env["FAKE_OPEN_PORTS"] = "3000"
        result = self.signin_verify()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "frontend :3000 /api/bots (Host 192.0.2.10:3000) answered 200",
            result.stderr,
        )
        self.assertNotIn("//127.0.0.1:", log.read_text())

    def write_uname(self, release: str) -> None:
        uname = self.bin / "uname"
        uname.write_text(
            f'#!/bin/sh\n[ "$1" = "-r" ] && {{ echo "{release}"; exit 0; }}\n'
            'exec /usr/bin/uname "$@"\n'
        )
        uname.chmod(0o755)

    def macos_network_tools(self, ipconfig_address: str | None) -> None:
        """macOS: `hostname -I` is an illegal option; ipconfig/route exist."""
        for name, text in {
            "hostname": "#!/bin/sh\n[ \"$1\" != -I ] || { echo 'hostname: illegal option -- I' >&2; exit 1; }\necho mac.local\n",
            "route": "#!/bin/sh\nprintf '   route to: default\\n  interface: en7\\n'\n",
            "ipconfig": (
                f"#!/bin/sh\n[ \"$1 $2\" = 'getifaddr en7' ] && echo {ipconfig_address}\n"
                if ipconfig_address
                else "#!/bin/sh\nexit 1\n"
            ),
        }.items():
            tool = self.bin / name
            tool.write_text(text)
            tool.chmod(0o755)

    def test_exposure_probe_on_macos_uses_the_default_route_address(self):
        # TASK-2507: `hostname -I` under set -euo pipefail made verify exit
        # silently on a Mac after every check passed.
        log = self.write_probe_curl()
        self.env["FAKE_DOCKER_PUBLISHERS"] = self.PUBLISHED
        self.macos_network_tools("192.0.2.42")
        self.env.pop("ACCESS", None)
        self.env.pop("PROBE_ADDRESS", None)
        result = self.run_bootstrap(
            self.TENANT
            + "ACCESS=signin\nLLM_BAWT_PUBLIC_ORIGIN=https://tenant.example\n",
            "verify",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("verify OK", result.stderr)
        self.assertTrue(
            any(
                p.startswith("http://192.0.2.42:3000/")
                for p in log.read_text().splitlines()
            )
        )

    def test_exposure_probe_on_macos_without_an_address_still_finishes(self):
        log = self.write_probe_curl()
        self.env["FAKE_DOCKER_PUBLISHERS"] = self.PUBLISHED
        self.macos_network_tools(None)
        self.env.pop("ACCESS", None)
        self.env.pop("PROBE_ADDRESS", None)
        result = self.run_bootstrap(
            self.TENANT
            + "ACCESS=signin\nLLM_BAWT_PUBLIC_ORIGIN=https://tenant.example\n",
            "verify",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("verify OK", result.stderr)
        self.assertTrue(
            any(
                p.startswith("http://127.0.0.1:3000/")
                for p in log.read_text().splitlines()
            )
        )

    def test_exposure_probe_fails_on_a_deliberately_opened_port(self):
        self.write_probe_curl()
        # PUBLISH_APP_PORTS=1 publishes the app API; its auth is off at runtime
        # while the manifest has no opt-out, so it answers anonymous callers.
        self.env["FAKE_DOCKER_PUBLISHERS"] = self.PUBLISHED.replace(
            "127.0.0.1|8642", "0.0.0.0|8642"
        )
        self.env["FAKE_OPEN_PORTS"] = "8642"
        result = self.signin_verify("PUBLISH_APP_PORTS=1\n")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn(
            "exposure : FAIL (app API :8642 /v1/bots (Host 192.0.2.10:8642) answered 200 without credentials)",
            result.stderr,
        )
        self.assertIn(
            "exposure finding(s); a published port answers without credentials",
            result.stderr,
        )
        self.assertNotIn("verify OK", result.stderr)
        # The API auth opt-out turns it into one warning, probed with one Host.
        result = self.signin_verify("PUBLISH_APP_PORTS=1\nLLM_BAWT_API_AUTH_MODE=off\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            result.stderr.count("WARNING exposure: app API :8642 /v1/bots"), 1
        )
        self.assertIn("verify OK", result.stderr)

    def test_exposure_probe_refuses_open_frontend_previews_and_unknown_ports(self):
        self.write_probe_curl()
        self.env["FAKE_DOCKER_PUBLISHERS"] = self.PUBLISHED
        self.env["FAKE_OPEN_PORTS"] = "3000,3101"
        result = self.signin_verify()
        self.assertEqual(result.returncode, 1)
        self.assertIn(
            "exposure : FAIL (frontend :3000 /api/bots with forged identity headers (Host frontend) answered 200",
            result.stderr,
        )
        self.assertIn(
            "exposure : FAIL (house preview :3101 WebSocket upgrade (Host localhost:3101) answered 101",
            result.stderr,
        )
        # The preview gate opt-out makes only the house findings warnings.
        self.env["FAKE_OPEN_PORTS"] = "3101"
        result = self.signin_verify("BAWT_HOUSE_PREVIEW_GATE=off\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("WARNING exposure: house preview :3101 /", result.stderr)
        # An unknown published port fails until PROBE_ALLOW_PORTS names it.
        self.env.pop("FAKE_OPEN_PORTS")
        self.env["FAKE_DOCKER_PUBLISHERS"] = (
            self.PUBLISHED + "redis 0.0.0.0|6379|6379\n"
        )
        result = self.signin_verify()
        self.assertEqual(result.returncode, 1)
        self.assertIn(
            "exposure : FAIL (port 6379 (redis) is published beyond loopback but has no known authentication",
            result.stderr,
        )
        result = self.signin_verify("PROBE_ALLOW_PORTS=6379\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(
            "port 6379 (redis) published beyond loopback and not probed", result.stderr
        )

    def test_exposure_probe_allows_a_silent_upgrade_close_only_without_voice(self):
        self.write_probe_curl()
        self.env["FAKE_DOCKER_PUBLISHERS"] = self.PUBLISHED
        # VOICE=off: the frontend has no upgrade route and drops the socket.
        self.env["FAKE_UPGRADE_CLOSED_PORTS"] = "3000"
        result = self.signin_verify()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(
            "exposure (published ports refuse anonymous callers) : OK", result.stderr
        )
        # With a voice upstream configured, the upgrade must get the 401.
        with self.expect_giving_up():
            result = self.signin_verify("VOICE=pocket\n" + self.POCKET_REFS)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn(
            "exposure : FAIL (frontend :3000 WebSocket upgrade (Host 192.0.2.10:3000) did not answer",
            result.stderr,
        )
        # A closed upgrade is never accepted on a running house preview.
        self.env["FAKE_UPGRADE_CLOSED_PORTS"] = "3101"
        with self.expect_giving_up():
            result = self.signin_verify("HOUSE_PREVIEW=on\n")
        self.assertEqual(result.returncode, 1)
        self.assertIn("house preview :3101 WebSocket upgrade", result.stderr)
        # With previews off nothing serves the port, so no answer is safe;
        # an answer without credentials still fails.
        result = self.signin_verify("HOUSE_PREVIEW=off\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("house preview :3101", result.stderr)
        self.env.pop("FAKE_UPGRADE_CLOSED_PORTS")
        self.env["FAKE_OPEN_PORTS"] = "3101"
        result = self.signin_verify("HOUSE_PREVIEW=off\n")
        self.assertEqual(result.returncode, 1)
        self.assertIn("house preview :3101 / (Host", result.stderr)

    def test_only_the_house_preview_port_inherits_the_preview_gate_opt_out(self):
        self.write_probe_curl()
        self.env["FAKE_DOCKER_PUBLISHERS"] = (
            self.PUBLISHED + "house-h1 0.0.0.0|3999|9999\n"
        )
        self.env["FAKE_OPEN_PORTS"] = "3101,3999"
        result = self.signin_verify("BAWT_HOUSE_PREVIEW_GATE=off\n")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn(
            "exposure : FAIL (port 3999 (house-h1) is published beyond loopback but has no known authentication",
            result.stderr,
        )
        self.assertIn("WARNING exposure: house preview :3101 /", result.stderr)
        self.assertNotIn("house preview :3999", result.stderr)

    def test_signin_keeps_but_flags_weaker_explicit_values(self):
        result = self.run_bootstrap(
            self.TENANT
            + "ACCESS=signin\nBAWTHUB_IDENTITY_HEADERS=trusted\n"
            + f"BAWTHUB_IDENTITY_PROXY_SECRET={'s' * 32}\n"
            + "BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY=selected-subject\n"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        access = self.compose_access()
        self.assertEqual(access["BAWTHUB_IDENTITY_HEADERS"], "trusted")
        self.assertEqual(
            access["BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY"], "selected-subject"
        )
        self.assertIn("WARNING BAWTHUB_IDENTITY_HEADERS=trusted", result.stderr)
        self.assertIn("WARNING BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY", result.stderr)

    def test_up_refuses_a_trusted_proxy_without_its_secret(self):
        for access in ("signin", "trusted-lan"):
            for secret in ("", "BAWTHUB_IDENTITY_PROXY_SECRET=short\n"):
                result = self.run_bootstrap(
                    self.TENANT
                    + f"ACCESS={access}\nBAWTHUB_IDENTITY_HEADERS=trusted\n{secret}",
                    "up",
                )
                self.assertNotEqual(result.returncode, 0, access)
                self.assertIn("X-BawtHub-Proxy-Secret", result.stderr)
                self.assertIn("Nothing was changed", result.stderr)

    def test_app_ports_publish_widely_only_on_opt_out(self):
        for extra, prefix in (
            ("ACCESS=signin\n", "127.0.0.1:"),
            ("ACCESS=signin\nPUBLISH_APP_PORTS=1\n", ""),
            ("ACCESS=trusted-lan\n", ""),
        ):
            result = self.run_bootstrap(self.TENANT + extra)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(self.compose_access()["APP_PUBLISH_PREFIX"], prefix, extra)
        trusted = self.compose_access()
        self.assertIsNone(trusted["BAWTHUB_AUTH_SESSIONS"])
        self.assertIsNone(trusted["BAWTHUB_IDENTITY_HEADERS"])
        for bad in ("ACCESS=open\n", "ACCESS=signin\nPUBLISH_APP_PORTS=yes\n"):
            result = self.run_bootstrap(self.TENANT + bad)
            self.assertNotEqual(result.returncode, 0, bad)

    def test_compose_binds_app_ports_to_the_published_prefix(self):
        base = (self.root / "deploy/compose/docker-compose.base.yml").read_text()
        self.assertIn('"${APP_PUBLISH_PREFIX-127.0.0.1:}${MCP_PORT:-8001}:8001"', base)
        self.assertIn(
            '"${APP_PUBLISH_PREFIX-127.0.0.1:}${SERVICE_PORT:-8642}:8642"', base
        )
        self.assertIn("BAWTHUB_IDENTITY_HEADERS=${BAWTHUB_IDENTITY_HEADERS:-}", base)

    def test_fresh_up_records_signin_and_generates_the_db_password_once(self):
        self.env.pop("ACCESS")
        self.run_bootstrap(self.NO_PASSWORD, "up")
        access_file = self.secrets_dir() / ".access"
        password_file = self.secrets_dir() / ".postgres-password"
        self.assertEqual(access_file.read_text(), "signin")
        password = password_file.read_text()
        self.assertRegex(password, r"^[0-9a-f]{64}$")
        self.assertEqual(password_file.stat().st_mode & 0o777, 0o600)
        self.assertEqual(access_file.stat().st_mode & 0o777, 0o600)
        # Every container got the generated password, URL-encoded for Prisma.
        compose = [c for c in self.docker_calls() if c["args"][:1] == ["compose"]]
        self.assertEqual({c["db_password"] for c in compose}, {password})
        self.assertIn(f":{password}@postgres:5432/", compose[-1]["db_url"])
        self.assertNotIn(
            password, self.run_bootstrap(self.NO_PASSWORD, "config").stderr
        )
        # The rerun is an existing install (secrets now exist) that reuses
        # both the recorded posture and the stored password.
        self.calls.unlink()
        result = self.run_bootstrap(self.NO_PASSWORD, "up")
        self.assertNotIn("no access mode is chosen", result.stderr)
        self.assertEqual(password_file.read_text(), password)
        self.assertEqual(self.compose_access()["ACCESS"], "signin")
        self.assertNotIn("GENERATED → " + str(password_file), result.stderr)

    def test_fresh_config_validates_before_the_first_up_without_storing(self):
        # README and vm-new run config before the first up on a new install.
        self.env.pop("ACCESS")
        result = self.run_bootstrap(self.NO_PASSWORD, "config")
        self.assertEqual(result.returncode, 0, result.stderr)
        password_file = self.secrets_dir() / ".postgres-password"
        self.assertFalse(password_file.exists())
        compose = [c for c in self.docker_calls() if c["args"][:1] == ["compose"]]
        self.assertEqual({c["db_password"] for c in compose}, {"generated-by-first-up"})
        self.run_bootstrap(self.NO_PASSWORD, "up")
        self.assertRegex(password_file.read_text(), r"^[0-9a-f]{64}$")

    def test_password_is_generated_before_postgres_starts(self):
        self.env.pop("ACCESS")
        self.run_bootstrap(self.NO_PASSWORD, "up")
        calls = [c["args"] for c in self.docker_calls()]
        postgres = next(i for i, c in enumerate(calls) if c[-1] == "postgres")
        self.assertTrue(
            all(
                self.docker_calls()[i]["db_password"]
                == (self.secrets_dir() / ".postgres-password").read_text()
                for i in range(postgres, len(calls))
            )
        )

    def test_existing_install_without_a_choice_refuses_up_before_changes(self):
        self.env.pop("ACCESS")
        for signal in (
            {"FAKE_DOCKER_PROJECT_IDS": "abc123"},
            {"FAKE_DOCKER_PROJECT_VOLUMES": "agenttenant_pg-data"},
            {"FAKE_DOCKER_DETECT_FAIL": "1"},
        ):
            env_backup = self.env.copy()
            self.env.update(signal)
            for action in ("up", "dev-reload"):
                if self.calls.exists():
                    self.calls.unlink()
                manifest = self.TENANT
                if action == "dev-reload":
                    manifest = manifest.replace("MODE=prod", "MODE=dev")
                    src = self.root / "src-llm"
                    (src / "src").mkdir(parents=True, exist_ok=True)
                    for name in (
                        "pyproject.toml",
                        "uv.lock",
                        "server.sh",
                        "README.md",
                        "LICENSE",
                    ):
                        (src / name).write_text("")
                    manifest += f"DEV_SOURCE_DIR={src}\n"
                result = self.run_bootstrap(manifest, action)
                self.assertNotEqual(result.returncode, 0, (signal, action))
                self.assertIn("no access mode is chosen", result.stderr)
                self.assertTrue(
                    all(c["args"][0] in ("ps", "volume") for c in self.docker_calls()),
                    (signal, action, self.docker_calls()),
                )
            self.assertFalse(self.secrets_dir().exists())
            # Read-only actions keep today's (trusted-lan) behavior.
            result = self.run_bootstrap(self.TENANT, "config")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(self.compose_access()["ACCESS"], "trusted-lan")
            self.assertEqual(self.compose_access()["APP_PUBLISH_PREFIX"], "")
            self.env = env_backup

    def test_stored_secrets_alone_mark_an_install_as_existing(self):
        self.env.pop("ACCESS")
        self.secrets_dir().mkdir(parents=True)
        (self.secrets_dir() / ".bridge-token-secret").write_text("t" * 64)
        result = self.run_bootstrap(self.TENANT, "up")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("no access mode is chosen", result.stderr)
        self.assertEqual(self.docker_calls(), [])

    def test_recorded_or_explicit_choice_lets_an_existing_install_proceed(self):
        self.env.pop("ACCESS")
        self.env["FAKE_DOCKER_PROJECT_IDS"] = "abc123"
        result = self.run_bootstrap(self.TENANT + "ACCESS=trusted-lan\n", "up")
        self.assertNotIn("no access mode is chosen", result.stderr)
        self.assertEqual((self.secrets_dir() / ".access").read_text(), "trusted-lan")
        result = self.run_bootstrap(self.TENANT, "up")
        self.assertNotIn("no access mode is chosen", result.stderr)
        self.assertEqual(self.compose_access()["ACCESS"], "trusted-lan")
        (self.secrets_dir() / ".access").write_text("open")
        result = self.run_bootstrap(self.TENANT, "config")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("unknown access mode", result.stderr)

    def test_existing_database_password_is_never_invented(self):
        self.env["FAKE_DOCKER_PROJECT_VOLUMES"] = "agenttenant_pg-data"
        result = self.run_bootstrap(self.NO_PASSWORD, "up")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "bootstrap never replaces an existing database password", result.stderr
        )
        self.assertFalse((self.secrets_dir() / ".postgres-password").exists())
        self.assertTrue(
            all(c["args"][0] in ("ps", "volume") for c in self.docker_calls())
        )
        for action in ("config", "verify", "houses"):
            result = self.run_bootstrap(self.NO_PASSWORD, action)
            self.assertNotEqual(result.returncode, 0, action)
            self.assertIn("run ./bootstrap.sh up first", result.stderr)

    def test_stored_password_must_match_a_manifest_value(self):
        self.secrets_dir().mkdir(parents=True)
        stored = self.secrets_dir() / ".postgres-password"
        stored.write_text("stored-secret")
        result = self.run_bootstrap(self.NO_PASSWORD, "config")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.docker_calls()[-1]["db_password"], "stored-secret")
        result = self.run_bootstrap(self.TENANT, "config")  # manifest says "sample"
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("differs from the existing value", result.stderr)
        stored.write_text("")
        result = self.run_bootstrap(self.NO_PASSWORD, "config")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("is empty; restore it", result.stderr)

    def test_up_warns_on_secrets_in_the_manifest_by_name_only(self):
        self.env["FAKE_DOCKER_SECRET_FINDINGS"] = (
            "tenant.env:4 OPENAI_API_KEY secret_value"
        )
        result = self.run_bootstrap(
            self.TENANT + "OPENAI_API_KEY=sk-real-value\n", "up"
        )
        self.assertIn("WARNING secret values in", result.stderr)
        self.assertIn("tenant.env:4 OPENAI_API_KEY secret_value", result.stderr)
        self.assertNotIn("sk-real-value", result.stderr + result.stdout)
        guard = [
            c
            for c in self.docker_calls()
            if any("secret_guard" in a for a in c["args"])
        ]
        self.assertEqual(len(guard), 1)
        self.assertNotIn("sk-real-value", json.dumps(guard))
        # An older app image without the checker is not an install failure.
        self.calls.unlink()
        self.env["FAKE_DOCKER_SECRET_RC"] = "3"
        result = self.run_bootstrap(self.TENANT, "up")
        self.assertIn("manifest secret check: skipped", result.stderr)
        self.assertTrue(any(c["args"][-1] == "postgres" for c in self.docker_calls()))

    def test_signin_up_announces_the_owner_setup_code(self):
        self.env["FAKE_DOCKER_FRONTEND_LOGS"] = (
            "== BawtHub owner setup ==\nSetup code: OLD-CODE\nNew setup code: K7Q-2MX\n"
        )
        self.write_curl('{"ready": true, "backend": "claude-code"}')
        result = self.run_bootstrap(
            self.TENANT
            + "ACCESS=signin\nLLM_BAWT_PUBLIC_ORIGIN=https://hub.example.com\n",
            "up",
        )
        self.assertIn(
            "open https://hub.example.com/setup and enter setup code K7Q-2MX",
            result.stderr,
        )
        self.assertNotIn("OLD-CODE", result.stderr)

    # ── TASK-1598: update to newer published pins ──────────────────────────
    OLD_APP = "ghcr.io/bawthub/app@sha256:" + "d" * 64
    NEW_APP = "ghcr.io/bawthub/app@sha256:" + "a" * 64
    OLD_FE = "ghcr.io/bawthub/frontend@sha256:" + "c" * 64
    NEW_FE = "ghcr.io/bawthub/frontend@sha256:" + "b" * 64

    def update_manifest(self) -> str:
        return (
            "# operator notes stay exactly as written\n"
            + self.TENANT
            + f"APP_IMAGE_REF={self.OLD_APP}\n"
            + f'TENANT_FRONTEND_IMAGE_REF="{self.OLD_FE}"\n'
            + "FRONTEND_PORT=3000\n"
        )

    def run_update(self, manifest: str | None, pins: str | None = None):
        path = self.root / "alternate.env"
        if manifest is not None:
            path.write_text(manifest)
            path.chmod(0o600)
        args = [str(self.root / "deploy/bootstrap.sh"), "update"]
        if pins is not None:
            pins_file = self.root / "pins.txt"
            pins_file.write_text(pins)
            args += ["--pins", str(pins_file)]
        env = dict(self.env, TENANT_ENV=str(path))
        result = subprocess.run(
            args, env=env, text=True, capture_output=True, timeout=60
        )
        return result, path

    def write_update_curl(self):
        curl = self.bin / "curl"
        curl.write_text(
            f"#!/bin/sh\n{self.CURL_READ_STDIN_HEADERS}"
            'for a in "$@"; do case "$a" in\n'
            "  */v1/setup/agent-runtime) printf '%s' '{\"ready\": true}'; exit 0;;\n"
            '  */api/health) printf \'%s\' \'{"status":"healthy","release":'
            '{"version":"v9","sourceSha":"abc123"}}\'; exit 0;;\n'
            "  */health) exit 0;;\n"
            "esac; done\nexit 7\n"
        )

    def both_pins(self) -> str:
        return (
            f"APP_IMAGE_REF {self.OLD_APP} {self.NEW_APP}\n"
            f"TENANT_FRONTEND_IMAGE_REF {self.OLD_FE} {self.NEW_FE}\n"
        )

    def test_update_repins_preserves_other_bytes_and_reports_observed_state(self):
        self.write_update_curl()
        self.env["FAKE_DOCKER_OBSERVED"] = (
            f"app\t{self.NEW_APP}\tUp 5 seconds (healthy)\n"
            f"frontend\t{self.NEW_FE}\tUp 4 seconds (health: starting)\n"
        )
        before = self.update_manifest()
        result, path = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 0, result.stderr)
        receipt = json.loads(result.stdout)  # stdout is the receipt and nothing else
        self.assertEqual(receipt["outcome"], "updated")
        self.assertIsNone(receipt["rollback"])
        self.assertFalse(receipt["migrations_reverted"])
        self.assertEqual(
            [(p["key"], p["from"], p["to"]) for p in receipt["pins"]],
            [
                ("APP_IMAGE_REF", self.OLD_APP, self.NEW_APP),
                ("TENANT_FRONTEND_IMAGE_REF", self.OLD_FE, self.NEW_FE),
            ],
        )
        self.assertEqual(
            receipt["services"],
            [
                {"service": "app", "image": self.NEW_APP, "health": "healthy"},
                {"service": "frontend", "image": self.NEW_FE, "health": "starting"},
            ],
        )
        self.assertEqual(receipt["release"], {"version": "v9", "source_sha": "abc123"})
        after = path.read_text()
        self.assertEqual(
            after,
            before.replace(
                f"APP_IMAGE_REF={self.OLD_APP}", f"APP_IMAGE_REF={self.NEW_APP}"
            ).replace(f'"{self.OLD_FE}"', self.NEW_FE),
        )
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        backup = Path(receipt["backup"])
        self.assertEqual(backup.read_text(), before)
        self.assertEqual(backup.stat().st_mode & 0o777, 0o600)
        self.assertEqual(backup.parent.stat().st_mode & 0o777, 0o700)
        kept = json.loads(
            (backup.parent / f"receipt-{backup.name.split('.', 2)[2]}.json").read_text()
        )
        self.assertEqual(kept, receipt)
        self.assertFalse((backup.parent / "lock").exists())
        # The child `up` loaded the rewritten pins.
        ups = [
            c
            for c in self.docker_calls()
            if "--wait" in c["args"] and "app" in c["args"]
        ]
        self.assertTrue(ups)

    def test_update_refuses_a_stale_from_and_changes_nothing(self):
        before = self.update_manifest()
        pins = (
            f"APP_IMAGE_REF {self.OLD_APP} {self.NEW_APP}\n"
            f"TENANT_FRONTEND_IMAGE_REF {self.NEW_FE} {self.NEW_FE}\n"
        )
        result, path = self.run_update(before, pins)
        self.assertEqual(result.returncode, 1)
        self.assertIn("TENANT_FRONTEND_IMAGE_REF changed since the plan", result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertEqual(path.read_text(), before)
        self.assertEqual(
            list((path.parent / ".update").iterdir()), []
        )  # no backup, lock released
        self.assertEqual(self.docker_calls(), [])

    def wrap_tool(self, name: str, body: str):
        """Put a shell wrapper for `name` first on PATH; `body` runs before the real tool."""
        real = shutil.which(name)
        tool = self.bin / name
        tool.write_text(f'#!/bin/sh\n{body}\nexec {real} "$@"\n')
        tool.chmod(0o755)

    def test_update_stops_before_any_change_when_the_backup_fails(self):
        self.wrap_tool("cp", 'case "$*" in *.update/tenant.env.*) exit 1;; esac')
        before = self.update_manifest()
        result, path = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("cannot back up the manifest", result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertEqual(path.read_text(), before)
        self.assertEqual(self.changing_docker_calls(), [])
        self.assertFalse((path.parent / ".update/lock").exists())

    def test_update_reports_a_failed_rename_instead_of_success(self):
        self.wrap_tool("mv", 'case "$*" in *.update-*) exit 1;; esac')
        before = self.update_manifest()
        result, path = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("cannot replace", result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertEqual(path.read_text(), before)
        self.assertEqual(self.changing_docker_calls(), [])
        self.assertEqual(
            [
                p.name
                for p in path.parent.iterdir()
                if ".update-" in p.name or ".restore-" in p.name
            ],
            [],
        )

    def changing_docker_calls(self):
        """Docker calls other than the update's read-only space checks."""
        reads = (["context", "inspect"], ["info"], ["image", "inspect"], ["ps", "-a"])
        return [
            c
            for c in self.docker_calls()
            if not any(c["args"][: len(r)] == r for r in reads)
        ]

    # TASK-3233: the space check and the cleanup of this tenant's older images.
    OLDER_APP = "ghcr.io/bawthub/app@sha256:" + "7" * 64
    OTHER_APP = "ghcr.io/bawthub/app@sha256:" + "6" * 64

    def fake_image_store(
        self, free_kb: int, present: list[str], sizes: dict[str, int] | None = None
    ):
        """Docker on a local overlay2 disk with `free_kb` free and `present`
        images; removing an image frees its size (KB, default 4 GB)."""
        store = self.root / "store"
        store.mkdir()
        (store / "free").write_text(str(free_kb))
        (store / "present").write_text("".join(f"{r}\n" for r in present))
        (store / "sizes").write_text(
            "".join(f"{r} {k}\n" for r, k in (sizes or {}).items())
        )
        (store / "removed").write_text("")
        real = self.bin / "docker"
        fake = self.bin / "docker-real"
        real.rename(fake)
        real.write_text(
            "#!/bin/bash\n"
            f"S={store}\n"
            'case "$1 $2" in\n'
            '  "context inspect") echo unix:///var/run/docker.sock; exit 0;;\n'
            '  "image ls") cat "$S/ls" 2>/dev/null; exit 0;;\n'
            '  "image inspect") ref="${@: -1}"; grep -qxF "$ref" "$S/present" && { echo "sha256:${ref##*:}"; exit 0; }; exit 1;;\n'
            '  "image rm") ref="$3"; grep -qxF "$ref" "$S/inuse" 2>/dev/null && exit 1\n'
            '    grep -vxF "$ref" "$S/present" > "$S/p2"; mv "$S/p2" "$S/present"; echo "$ref" >> "$S/removed"\n'
            '    kb="$(awk -v r="$ref" \'$1 == r { print $2 }\' "$S/sizes")"\n'
            '    echo $(( $(cat "$S/free") + ${kb:-4194304} )) > "$S/free"; exit 0;;\n'
            "esac\n"
            'if [[ "$1" == info ]]; then case "$*" in\n'
            '  *DriverStatus*) echo "[[Backing Filesystem extfs]]";; *OperatingSystem*) echo Ubuntu;;\n'
            f"  *DockerRootDir*) echo {store};; *Driver*) echo overlay2;; esac; exit 0; fi\n"
            f'exec "{fake}" "$@"\n'
        )
        real.chmod(0o755)
        df = self.bin / "df"
        df.write_text(
            "#!/bin/sh\n"
            "echo 'Filesystem 1024-blocks Used Available Capacity Mounted on'\n"
            f'echo "/dev/x 40000000 0 $(cat {store}/free) 0% /"\n'
        )
        df.chmod(0o755)
        return store

    def fake_estimate(self, need_bytes: int):
        """`pull_progress.py --estimate` answers `need_bytes` and leaves a
        marker; pulls still run the real script."""
        script = self.root / "deploy/pull_progress.py"
        real = script.with_name("pull_progress_real.py")
        script.rename(real)
        script.write_text(
            "import pathlib, runpy, sys\n"
            "if sys.argv[1:] == ['--estimate']:\n"
            "    sys.stdin.read()\n"
            f"    pathlib.Path({str(self.root / 'estimated')!r}).write_text('1')\n"
            f"    print({need_bytes}); sys.exit(0)\n"
            f"sys.argv[0] = {str(real)!r}\n"
            f"runpy.run_path({str(real)!r}, run_name='__main__')\n"
        )

    def earlier_update_backup(self, manifest: str, pins: list[str]):
        """A manifest an earlier update backed up, pinning `pins`."""
        upd = self.root / ".update"
        upd.mkdir(mode=0o700, exist_ok=True)
        body = "".join(f"APP_IMAGE_REF={p}\n" for p in pins)
        (upd / "tenant.env.20260101T000000Z-1").write_text(manifest + body)

    def test_update_short_on_space_removes_older_images_then_proceeds(self):
        self.env["BAWTHUB_UPDATE_PRUNE"] = "1"
        self.write_update_curl()
        before = self.update_manifest()
        self.earlier_update_backup(self.TENANT, [self.OLDER_APP])
        store = self.fake_image_store(
            free_kb=2 * 1048576,
            present=[self.OLDER_APP, self.OLD_APP, self.OLD_FE, self.OTHER_APP],
        )
        self.fake_estimate(5 * 1024**3)
        result, path = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("this update needs about 5.0 GB", result.stderr)
        self.assertIn("not enough room", result.stderr)
        # Only this tenant's earlier pin goes; the running release (OLD_*) and
        # another installation's image (never in this tenant's history) stay.
        self.assertEqual((store / "removed").read_text().split(), [self.OLDER_APP])
        self.assertIn(self.OTHER_APP, (store / "present").read_text())
        self.assertIn(f"APP_IMAGE_REF={self.NEW_APP}", path.read_text())

    def test_update_short_on_space_after_cleanup_refuses_and_changes_nothing(self):
        before = self.update_manifest()
        store = self.fake_image_store(
            free_kb=2 * 1048576, present=[self.OLD_APP, self.OLD_FE]
        )
        self.fake_estimate(5 * 1024**3)
        result, path = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn(
            "Nothing changed; the current version keeps running", result.stderr
        )
        self.assertEqual(result.stdout, "")
        self.assertEqual(path.read_text(), before)
        self.assertEqual((store / "removed").read_text(), "")
        self.assertEqual(self.changing_docker_calls(), [])
        self.assertEqual(list((path.parent / ".update").iterdir()), [])

    def test_update_keeps_images_a_sibling_manifest_still_pins(self):
        self.env["BAWTHUB_UPDATE_PRUNE"] = "1"
        # Two manifests in one directory share .update/: the sibling's pin is
        # in that history but must survive, as must a ref sharing its digest.
        self.write_update_curl()
        before = self.update_manifest()
        self.earlier_update_backup(self.TENANT, [self.OLDER_APP, self.OTHER_APP])
        shared = "ghcr.io/bawthub/public-app@sha256:" + "7" * 64
        (self.root / "sibling.env").write_text(
            f"APP_IMAGE_REF={self.OTHER_APP}\nEMBED_IMAGE={shared}\n"
        )
        store = self.fake_image_store(
            free_kb=50 * 1048576,
            present=[self.OLDER_APP, self.OTHER_APP, shared, self.OLD_APP, self.OLD_FE],
        )
        result, _ = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((store / "removed").read_text(), "")
        left = (store / "present").read_text().split()
        self.assertIn(self.OTHER_APP, left)
        self.assertIn(self.OLDER_APP, left)  # same image as the sibling's pin

    def test_update_keeps_images_a_stopped_install_elsewhere_pins(self):
        self.env["BAWTHUB_UPDATE_PRUNE"] = "1"
        # Another installation in its own directory, down with no containers,
        # pins an image in this tenant's history: bootstrap remembered it.
        self.write_update_curl()
        before = self.update_manifest()
        self.earlier_update_backup(self.TENANT, [self.OLDER_APP, self.OTHER_APP])
        other = self.root / "elsewhere/deploy/tenant.env"
        other.parent.mkdir(parents=True)
        other.write_text(f"APP_IMAGE_REF={self.OLDER_APP}\n")
        known = self.root / ".local/share/bawthub/manifests"
        known.parent.mkdir(parents=True)
        known.write_text(f"{other}\n")
        store = self.fake_image_store(
            free_kb=50 * 1048576,
            present=[self.OLDER_APP, self.OTHER_APP, self.OLD_APP, self.OLD_FE],
        )
        result, _ = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((store / "removed").read_text().split(), [self.OTHER_APP])
        self.assertIn(self.OLDER_APP, (store / "present").read_text().split())
        # This run's manifest is remembered for the other installation's updates.
        self.assertIn(str(self.root / "alternate.env"), known.read_text().splitlines())

    def test_update_counts_a_bundles_loopback_copy_as_here(self):
        self.write_update_curl()
        before = self.update_manifest()
        store = self.fake_image_store(free_kb=1024, present=[self.OLD_APP, self.OLD_FE])
        (store / "ls").write_text(
            "127.0.0.1:5999/bawthub/app sha256:"
            + "a" * 64
            + " sha256:"
            + "a" * 64
            + "\n"
            "localhost:5999/bawthub/frontend sha256:"
            + "b" * 64
            + " sha256:"
            + "b" * 64
            + "\n"
        )
        self.fake_estimate(8 * 1024**3)
        result, _ = self.run_update(before, self.both_pins())
        self.assertNotIn("Nothing changed", result.stderr)
        self.assertIn("this update's images are already here", result.stderr)
        self.assertFalse((self.root / "estimated").exists())

    def test_update_with_targets_already_here_skips_the_estimate(self):
        self.write_update_curl()
        before = self.update_manifest()
        self.fake_image_store(
            free_kb=1024, present=[self.OLD_APP, self.OLD_FE, self.NEW_APP, self.NEW_FE]
        )
        self.fake_estimate(99 * 1024**3)
        result, _ = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("this update's images are already here", result.stderr)
        self.assertFalse((self.root / "estimated").exists())

    def test_update_success_keeps_this_and_the_replaced_release_only(self):
        self.env["BAWTHUB_UPDATE_PRUNE"] = "1"
        self.write_update_curl()
        before = self.update_manifest()
        self.earlier_update_backup(self.TENANT, [self.OLDER_APP])
        store = self.fake_image_store(
            free_kb=50 * 1048576,
            present=[
                self.OLDER_APP,
                self.OLD_APP,
                self.OLD_FE,
                self.NEW_APP,
                self.NEW_FE,
                self.OTHER_APP,
            ],
        )
        result, _ = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 0, result.stderr)
        json.loads(result.stdout)  # cleanup logs stay off the receipt
        self.assertEqual((store / "removed").read_text().split(), [self.OLDER_APP])
        left = (store / "present").read_text().split()
        for ref in (
            self.OLD_APP,
            self.OLD_FE,
            self.NEW_APP,
            self.NEW_FE,
            self.OTHER_APP,
        ):
            self.assertIn(ref, left)

    def test_update_without_opt_in_lists_older_images_and_removes_none(self):
        # An unregistered installation elsewhere, down with no containers, may
        # pin OLDER_APP: run by hand, bootstrap only reports it.
        self.write_update_curl()
        before = self.update_manifest()
        self.earlier_update_backup(self.TENANT, [self.OLDER_APP])
        store = self.fake_image_store(
            free_kb=50 * 1048576,
            present=[self.OLDER_APP, self.OLD_APP, self.OLD_FE],
        )
        result, path = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 0, result.stderr)
        json.loads(result.stdout)
        self.assertEqual((store / "removed").read_text(), "")
        self.assertIn(
            f"older image from an earlier release: {self.OLDER_APP}", result.stderr
        )
        self.assertIn(
            "1 older image(s) from this tenant's earlier releases remain", result.stderr
        )
        self.assertIn("BAWTHUB_UPDATE_PRUNE=1", result.stderr)
        self.assertIn(f"APP_IMAGE_REF={self.NEW_APP}", path.read_text())

    def test_update_short_on_space_without_opt_in_refuses_and_names_the_option(self):
        before = self.update_manifest()
        self.earlier_update_backup(self.TENANT, [self.OLDER_APP])
        store = self.fake_image_store(
            free_kb=2 * 1048576,
            present=[self.OLDER_APP, self.OLD_APP, self.OLD_FE],
        )
        self.fake_estimate(5 * 1024**3)
        result, path = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("left 1 older image(s)", result.stderr)
        self.assertIn("BAWTHUB_UPDATE_PRUNE=1", result.stderr)
        self.assertIn(
            "Nothing changed; the current version keeps running", result.stderr
        )
        self.assertEqual(path.read_text(), before)
        self.assertEqual((store / "removed").read_text(), "")
        self.assertEqual(self.changing_docker_calls(), [])

    def test_update_removes_a_failed_updates_images_and_loopback_copies(self):
        self.env["BAWTHUB_UPDATE_PRUNE"] = "1"
        self.write_update_curl()
        before = self.update_manifest()
        self.earlier_update_backup(self.TENANT, [self.OLDER_APP])
        # A failed update's target is in its receipt only.
        (self.root / ".update/receipt-20260101T000000Z-1.json").write_text(
            json.dumps({"pins": [{"key": "APP_IMAGE_REF", "to": self.OTHER_APP}]})
        )
        digest = self.OLDER_APP.split("@")[1]
        copy = f"127.0.0.1:5999/bawthub/{self.OLDER_APP.split('/')[-1]}"
        store = self.fake_image_store(
            free_kb=50 * 1048576,
            present=[copy, self.OTHER_APP, self.OLD_APP, self.OLD_FE],
        )
        (store / "ls").write_text(f"{copy.split('@')[0]} {digest} {digest}\n")
        result, _ = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            sorted((store / "removed").read_text().split()),
            sorted([copy, self.OTHER_APP]),
        )

    def test_update_refuses_a_pin_that_is_not_a_plain_line(self):
        before = self.update_manifest() + f"export APP_IMAGE_REF={self.OTHER_APP}\n"
        result, path = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("other than as a plain KEY=value line", result.stderr)
        self.assertEqual(path.read_text(), before)

    def test_missing_installer_file_is_reported(self):
        (self.root / "deploy/install.sh").unlink()
        result, _ = self.run_update(self.update_manifest(), self.both_pins())
        self.assertEqual(result.returncode, 1)
        self.assertIn("install.sh is missing or incomplete", result.stderr)

    def test_update_rollback_restores_the_manifest_on_a_full_disk(self):
        self.write_update_curl()
        self.env["FAKE_DOCKER_FAIL_APP_REF"] = self.NEW_APP
        # A full disk once the pull ran: the old copy-then-rename restore fails.
        self.wrap_tool(
            "cp", 'case "$*" in */.update/tenant.env.*.update-*) exit 1;; esac'
        )
        before = self.update_manifest()
        result, path = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertEqual(json.loads(result.stdout)["rollback"], "recovered")
        self.assertEqual(path.read_text(), before)
        self.assertEqual(
            [p.name for p in path.parent.iterdir() if ".restore-" in p.name], []
        )

    def test_update_rechecks_the_plan_after_taking_the_lock(self):
        # Another updater lands its rewrite just before this one gets the lock.
        before = self.update_manifest()
        raced = before.replace(self.OLD_APP, self.NEW_APP)
        racer = self.root / "raced.env"
        racer.write_text(raced)
        self.wrap_tool(
            "mkdir",
            f'case "$*" in */.update/lock) /bin/cp "{racer}" "$TENANT_ENV";; esac',
        )
        result, path = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("APP_IMAGE_REF changed since the plan", result.stderr)
        self.assertEqual(path.read_text(), raced)
        self.assertEqual(self.docker_calls(), [])
        self.assertEqual(list((path.parent / ".update").iterdir()), [])

    def test_update_refuses_unpinned_targets_and_bad_keys(self):
        before = self.update_manifest()
        for pins, message in (
            (
                f"APP_IMAGE_REF {self.OLD_APP} ghcr.io/bawthub/app:latest\n",
                "digest-pinned",
            ),
            (f"FRONTEND_PORT 3000 {self.NEW_APP}\n", "not an image pin key"),
            (f"APP_IMAGE_REF {self.OLD_APP}\n", "KEY FROM TO"),
        ):
            result, path = self.run_update(before, pins)
            self.assertEqual(result.returncode, 1, pins)
            self.assertIn(message, result.stderr)
            self.assertEqual(path.read_text(), before)
        self.assertEqual(self.docker_calls(), [])

    def test_update_with_nothing_newer_is_a_no_op(self):
        before = self.update_manifest()
        result, path = self.run_update(before, "")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["outcome"], "current")
        self.assertEqual(path.read_text(), before)
        self.assertEqual(self.docker_calls(), [])

    def test_update_failure_restores_the_previous_pins_and_reports_it(self):
        self.write_update_curl()
        self.env["FAKE_DOCKER_FAIL_APP_REF"] = self.NEW_APP
        self.env["FAKE_DOCKER_OBSERVED"] = (
            f"app\t{self.OLD_APP}\tUp 2 seconds (healthy)\n"
        )
        before = self.update_manifest()
        result, path = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 3, result.stderr)
        receipt = json.loads(result.stdout)
        self.assertEqual(receipt["outcome"], "update_failed")
        self.assertEqual(receipt["rollback"], "recovered")
        self.assertFalse(receipt["migrations_reverted"])
        self.assertEqual(receipt["services"][0]["image"], self.OLD_APP)
        self.assertEqual(path.read_text(), before)
        self.assertIn(
            "migrations the new release applied are NOT reverted", result.stderr
        )
        refs = [
            c["args"]
            for c in self.docker_calls()
            if "--wait" in c["args"] and "app" in c["args"]
        ]
        self.assertEqual(len(refs), 2)  # the failed start, then the recovered one

    def test_update_leaves_recovery_to_a_caller_that_restores_the_source(self):
        # TASK-2917: the installer restores the previous release, then starts it.
        self.write_update_curl()
        self.env["FAKE_DOCKER_FAIL_APP_REF"] = self.NEW_APP
        self.env["BAWTHUB_UPDATE_RECOVERY"] = "caller"
        before = self.update_manifest()
        result, path = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 5, result.stderr)
        receipt = json.loads(result.stdout)
        self.assertEqual(receipt["outcome"], "update_failed")
        self.assertEqual(receipt["rollback"], "manifest_restored")
        self.assertEqual(path.read_text(), before)
        starts = [
            c["args"]
            for c in self.docker_calls()
            if "--wait" in c["args"] and "app" in c["args"]
        ]
        self.assertEqual(len(starts), 1)  # only the failed start

    def test_update_failure_moves_aside_a_key_the_failed_start_minted(self):
        # TASK-2917: a new app that starts without its key mints secret.key
        # into the app-config volume; recovery must not then refuse it.
        self.write_update_curl()
        self.env["FAKE_DOCKER_FAIL_APP_REF"] = self.NEW_APP
        self.env["BAWTHUB_UPDATE_RECOVERY"] = "caller"
        self.env["FAKE_DOCKER_VOLUME_IDS"] = "c0ffee"
        states = self.root / "key-states"
        states.write_text("absent present")
        self.env["FAKE_DOCKER_KEY_STATES"] = str(states)
        result, _ = self.run_update(self.update_manifest(), self.both_pins())
        self.assertEqual(result.returncode, 5, result.stderr)
        self.assertIn("moved it aside to secret.key.failed-update-", result.stderr)
        args = [c["args"] for c in self.docker_calls()]
        stop = next(i for i, a in enumerate(args) if a[:1] == ["stop"])
        self.assertEqual(args[stop], ["stop", "c0ffee"])
        move = next(i for i, a in enumerate(args) if any(x.endswith(":/c") for x in a))
        self.assertLess(stop, move)
        self.assertTrue(any(x.endswith("_app-config:/c") for x in args[move]))
        self.assertTrue(args[move][-1].startswith("secret.key.failed-update-"))

    def test_update_failure_keeps_the_key_when_the_first_lookup_failed(self):
        # A failed volume lookup is unknown, not absent (review finding).
        self.write_update_curl()
        self.env["FAKE_DOCKER_FAIL_APP_REF"] = self.NEW_APP
        self.env["BAWTHUB_UPDATE_RECOVERY"] = "caller"
        rcs = self.root / "volume-rcs"
        rcs.write_text("1 0")
        self.env["FAKE_DOCKER_KEY_VOLUME_RCS"] = str(rcs)
        states = self.root / "key-states"
        states.write_text("present")
        self.env["FAKE_DOCKER_KEY_STATES"] = str(states)
        result, _ = self.run_update(self.update_manifest(), self.both_pins())
        self.assertEqual(result.returncode, 5, result.stderr)
        args = [c["args"] for c in self.docker_calls()]
        self.assertFalse(any(a[:1] == ["stop"] for a in args))
        self.assertFalse(any(any(x.endswith(":/c") for x in a) for a in args))

    def test_update_failure_keeps_the_key_when_containers_cannot_be_listed(self):
        self.write_update_curl()
        self.env["FAKE_DOCKER_FAIL_APP_REF"] = self.NEW_APP
        self.env["BAWTHUB_UPDATE_RECOVERY"] = "caller"
        self.env["FAKE_DOCKER_VOLUME_IDS_RC"] = "1"
        states = self.root / "key-states"
        states.write_text("absent present")
        self.env["FAKE_DOCKER_KEY_STATES"] = str(states)
        result, _ = self.run_update(self.update_manifest(), self.both_pins())
        self.assertEqual(result.returncode, 5, result.stderr)
        self.assertIn("could not list the containers using", result.stderr)
        args = [c["args"] for c in self.docker_calls()]
        self.assertFalse(any(any(x.endswith(":/c") for x in a) for a in args))

    def test_update_failure_keeps_a_key_the_volume_already_held(self):
        self.write_update_curl()
        self.env["FAKE_DOCKER_FAIL_APP_REF"] = self.NEW_APP
        self.env["BAWTHUB_UPDATE_RECOVERY"] = "caller"
        states = self.root / "key-states"
        states.write_text("present present")
        self.env["FAKE_DOCKER_KEY_STATES"] = str(states)
        result, _ = self.run_update(self.update_manifest(), self.both_pins())
        self.assertEqual(result.returncode, 5, result.stderr)
        args = [c["args"] for c in self.docker_calls()]
        self.assertFalse(any(a[:1] == ["stop"] for a in args))
        self.assertFalse(any(any(x.endswith(":/c") for x in a) for a in args))

    def test_update_reports_a_recovery_that_did_not_verify(self):
        self.write_update_curl()
        self.env["FAKE_DOCKER_CORE_DOWN"] = "1"
        before = self.update_manifest()
        result, path = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 4, result.stderr)
        receipt = json.loads(result.stdout)
        self.assertEqual(receipt["outcome"], "update_failed")
        self.assertEqual(receipt["rollback"], "recovery_failed")
        self.assertEqual(path.read_text(), before)

    def test_update_refuses_while_another_update_holds_the_lock(self):
        before = self.update_manifest()
        (self.root / ".update/lock").mkdir(parents=True)
        result, path = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 1)
        self.assertIn("another update holds", result.stderr)
        self.assertEqual(path.read_text(), before)
        self.assertTrue((self.root / ".update/lock").exists())

    def test_update_takes_over_the_lock_of_an_update_that_died(self):
        self.write_update_curl()
        lock = self.root / ".update/lock"
        lock.mkdir(parents=True)
        gone = subprocess.Popen(["true"])
        gone.wait()
        (lock / "pid").write_text(f"{gone.pid}\n")
        result, _ = self.run_update(self.update_manifest(), self.both_pins())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("clearing the lock an interrupted update left", result.stderr)
        self.assertFalse(lock.exists())

    def test_update_refuses_while_the_locks_process_runs(self):
        lock = self.root / ".update/lock"
        lock.mkdir(parents=True)
        running = subprocess.Popen(["bash", "-c", "exec -a bootstrap.sh sleep 60"])
        self.addCleanup(running.wait)
        self.addCleanup(running.kill)
        (lock / "pid").write_text(f"{running.pid}\n")
        result, _ = self.run_update(self.update_manifest(), self.both_pins())
        self.assertEqual(result.returncode, 1)
        self.assertIn("another update holds", result.stderr)

    def fake_databases(self, size_kb: int = 1048576, dump_rc: int = 0):
        """A running local database server holding both databases."""
        real = self.bin / "docker"
        inner = self.bin / "docker-no-db"
        real.rename(inner)
        real.write_text(
            "#!/bin/bash\n"
            'case "$*" in\n'
            "  *'SELECT datname'*) printf 'llm_bawt\\nbawthub_frontend\\n'; exit 0;;\n"
            f"  *pg_database_size*) echo {size_kb}; exit 0;;\n"
            f'  *"pg_dump -U"*) echo "dump of ${{@: -1}}"; exit {dump_rc};;\n'
            "esac\n"
            f'exec "{inner}" "$@"\n'
        )
        real.chmod(0o755)
        return self.root / ".update/databases/agenttenant"

    def test_update_saves_a_copy_of_the_databases_and_keeps_two(self):
        self.write_update_curl()
        copies = self.fake_databases()
        # A save that was cut off is not a copy and must not displace one.
        for old in ("20250101T000000Z", "20250102T000000Z", "20250103T000000Z.part"):
            (copies / old).mkdir(parents=True)
        result, _ = self.run_update(self.update_manifest(), self.both_pins())
        self.assertEqual(result.returncode, 0, result.stderr)
        kept = sorted(p.name for p in copies.iterdir())
        self.assertEqual(len(kept), 2)
        self.assertEqual(kept[0], "20250102T000000Z")
        new = copies / kept[1]
        self.assertEqual((new / "app.dump").read_text(), "dump of llm_bawt\n")
        self.assertEqual(
            (new / "frontend.dump").read_text(), "dump of bawthub_frontend\n"
        )
        self.assertEqual(new.stat().st_mode & 0o077, 0)

    def test_update_stops_early_when_a_bot_lives_in_a_house_it_replaces(self):
        self.write_update_curl()
        houses = self.root / "deploy/.generated/agenttenant"
        houses.mkdir(parents=True)
        (houses / "houses.json").write_text("{}")
        self.env["FAKE_DOCKER_RUNNING"] = "container"
        (self.root / "deploy/house_reconcile_host.py").write_text(
            "import json\n"
            "print(json.dumps({'changes': [{'house': 'h1', 'action': 'refuse',"
            " 'reason': 'changed house has a tenant; move it out, then rerun'}]}))\n"
        )
        before = self.update_manifest()
        result, path = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("this needs to replace h1, where a bot lives", result.stderr)
        self.assertEqual(path.read_text(), before)
        self.assertFalse([c for c in self.docker_calls() if "up" in c["args"]])

    def test_the_real_installer_installs_updates_and_goes_back(self):
        """install.sh and bootstrap.sh together: every other installer test stubs
        one of them, so nothing else checks what they say to each other."""
        self.write_update_curl()
        self.fake_databases()
        docker = self.bin / "docker"
        inner = self.bin / "docker-no-info"
        docker.rename(inner)
        docker.write_text(
            "#!/bin/bash\n"
            'case "$*" in\n'
            "  'info --format {{.MemTotal}}') echo 17179869184; exit 0;;\n"
            "  'info --format {{.NCPU}}') echo 8; exit 0;;\n"
            "  'info --format {{.Architecture}}') echo x86_64; exit 0;;\n"
            "  'info --format {{.OSType}}/{{.Architecture}}') echo linux/x86_64; exit 0;;\n"
            "  info*) exit 0;;\n"
            "esac\n"
            f'exec "{inner}" "$@"\n'
        )
        docker.chmod(0o755)
        no_gpu = self.bin / "nvidia-smi"
        no_gpu.write_text("#!/bin/sh\nexit 9\n")
        no_gpu.chmod(0o755)
        (self.root / "proc-net").mkdir()
        for table in ("tcp", "tcp6"):
            (self.root / "proc-net" / table).write_text("  sl  local_address\n")
        source = self.root / "source"
        shutil.copytree(self.root / "deploy", source / "deploy")
        git = ["git", "-c", "user.name=t", "-c", "user.email=t@example.com"]
        git += ["-C", str(source)]
        example = source / "deploy/tenant.env.example"

        def release(char: str) -> tuple[str, str]:
            """Commit release `char`; return its app and web page images."""
            text = re.sub(
                r"^((?:APP|TENANT_FRONTEND)_IMAGE_REF=.*@sha256:).*$",
                lambda m: m[1] + char * 64,
                example.read_text(),
                flags=re.M,
            )
            example.write_text(text)
            (source / "deploy/release-name").write_text(char)
            subprocess.run([*git, "add", "-A"], check=True)
            subprocess.run([*git, "commit", "-qm", f"release {char}"], check=True)
            app, web = (
                re.findall(rf"^{key}_IMAGE_REF=(.*)$", text, flags=re.M)[0]
                for key in ("APP", "TENANT_FRONTEND")
            )
            return app, web

        home = self.root / "home"
        home.mkdir()
        env = dict(
            self.env,
            HOME=str(home),
            BAWTHUB_DIR=str(home / "bawthub"),
            BAWTHUB_REPO=str(source),
            BAWTHUB_REF="main",
            BAWTHUB_PROC_NET=str(self.root / "proc-net"),
            BAWTHUB_LAN_NAME_API="",
        )
        # The settings file the installer writes decides these.
        for key in [k for k in env if k.endswith("_IMAGE_REF")] + ["ACCESS"]:
            env.pop(key)
        manifest = home / "bawthub/deploy/tenant.env"

        def install(*args: str, **extra: str):
            self.calls.unlink(missing_ok=True)
            result = subprocess.run(
                ["bash", str(source / "deploy/install.sh"), *args],
                env=env | extra,
                capture_output=True,
                start_new_session=True,  # no terminal, so no questions
                text=True,
                timeout=60,
            )
            started = [
                call["app_ref"]
                for call in self.docker_calls()
                if "up" in call["args"] and "app" in call["args"]
            ]
            return result, started

        def installed() -> str:
            return (home / "bawthub/deploy/release-name").read_text()

        subprocess.run([*git, "init", "-q", "-b", "main"], check=True)
        app_a, _ = release("a")
        result, started = install()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(set(started), {app_a})
        self.assertIn("http://localhost:3000", result.stdout + result.stderr)
        settings = manifest.read_text()

        # A database change that fails: the new version never starts, and the
        # one before it comes back with its own files and settings.
        env["FAKE_DOCKER_RUNNING"] = "container"
        app_b, web_b = release("b")
        result, started = install("update", FAKE_DOCKER_FAIL_MIGRATE_REF=web_b)
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
        self.assertIn("went back to the version you had", result.stderr)
        self.assertEqual(set(started), {app_a})
        self.assertEqual(manifest.read_text(), settings)

        result, started = install("update")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(set(started), {app_b})
        self.assertIn(f"APP_IMAGE_REF={app_b}", manifest.read_text())
        self.assertEqual(installed(), "b")

    def test_a_failed_migration_starts_nothing_new_and_goes_back(self):
        self.write_update_curl()
        self.env["FAKE_DOCKER_RUNNING"] = "container"
        self.env["FAKE_DOCKER_FAIL_MIGRATE_REF"] = self.NEW_FE
        copies = self.fake_databases()
        before = self.update_manifest()
        result, path = self.run_update(before, self.both_pins())
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("migration failed", result.stderr)
        (saved,) = copies.iterdir()
        self.assertIn(str(saved), result.stderr)
        self.assertEqual(path.read_text(), before)
        # Only the version that was running before starts again.
        started = {
            call["app_ref"]
            for call in self.docker_calls()
            if "up" in call["args"] and "app" in call["args"]
        }
        self.assertEqual(started, {self.OLD_APP})

    def test_update_without_room_for_the_copy_changes_nothing(self):
        self.write_update_curl()
        self.env["FAKE_DOCKER_RUNNING"] = "container"
        self.fake_databases(size_kb=1024**4)
        before = self.update_manifest()
        result, path = self.run_update(before, self.both_pins())
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("not enough room to save a copy of your data", result.stderr)
        self.assertEqual(path.read_text(), before)
        self.assertFalse([c for c in self.docker_calls() if "up" in c["args"]])

    def test_update_that_cannot_save_the_copy_leaves_no_partial_one(self):
        self.write_update_curl()
        copies = self.fake_databases(dump_rc=1)
        result, _ = self.run_update(self.update_manifest(), self.both_pins())
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("could not save a copy of the databases", result.stderr)
        self.assertEqual(list(copies.iterdir()), [])

    def test_going_back_makes_no_copy(self):
        self.write_update_curl()
        copies = self.fake_databases()
        self.env["FAKE_DOCKER_FAIL_APP_REF"] = self.NEW_APP
        result, _ = self.run_update(self.update_manifest(), self.both_pins())
        self.assertEqual(result.returncode, 3, result.stderr)
        # One copy, from before the attempt; the recovery start added none.
        self.assertEqual(len(list(copies.iterdir())), 1)

    def test_failed_tries_keep_the_first_copies_and_the_latest(self):
        self.write_update_curl()
        copies = self.fake_databases()
        old = [f"2025010{day}T000000Z" for day in range(1, 5)]
        for name in old:
            (copies / name).mkdir(parents=True)
        self.env["FAKE_DOCKER_FAIL_APP_REF"] = self.NEW_APP
        result, _ = self.run_update(self.update_manifest(), self.both_pins())
        self.assertEqual(result.returncode, 3, result.stderr)
        kept = sorted(p.name for p in copies.iterdir())
        self.assertEqual(len(kept), 4)
        self.assertEqual(kept[:3], old[:3])
        self.assertTrue((copies / kept[3] / "app.dump").exists())

    def test_the_first_copy_is_on_record_before_anything_can_change_it(self):
        self.write_update_curl()
        copies = self.fake_databases()
        docker = self.bin / "docker"
        # The migration is cut off after it began, like a computer turned off.
        docker.write_text(
            docker.read_text().replace(
                'case "$*" in\n',
                'case "$*" in\n'
                f'  *"prisma frontend migrate deploy"*) cat "{copies}/first-copy" '
                f'> "{self.root}/seen"; [ -z "$FAKE_CUT_OFF" ] || kill -9 $PPID; exit 0;;\n',
                1,
            )
        )
        self.env["FAKE_CUT_OFF"] = "1"
        manifest = self.update_manifest()
        self.run_update(manifest, self.both_pins())
        first = Path((self.root / "seen").read_text().strip())
        self.assertEqual(first.parent, copies)
        self.assertTrue((first / "frontend.dump").exists())
        # The next try copies what the first may have changed.
        for day in range(1, 4):
            (copies / f"2025010{day}T000000Z").mkdir()
        time.sleep(1.1)
        self.run_update(manifest, self.both_pins())
        self.assertEqual((self.root / "seen").read_text().strip(), str(first))
        self.assertTrue((first / "app.dump").exists())
        # A start that works ends the record.
        del self.env["FAKE_CUT_OFF"]
        time.sleep(1.1)
        result, _ = self.run_update(manifest, self.both_pins())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((copies / "first-copy").exists())

    def test_databases_the_new_release_refuses_are_not_copied(self):
        self.write_update_curl()
        copies = self.fake_databases()
        self.env["FAKE_DOCKER_DB_PREFLIGHT_RC"] = "1"
        result, _ = self.run_update(self.update_manifest(), self.both_pins())
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("database preflight failed", result.stderr)
        self.assertEqual(list(copies.iterdir()), [])

    def test_a_bundles_copy_of_the_house_image_is_not_a_change(self):
        houses = self.root / "deploy/.generated/agenttenant"
        houses.mkdir(parents=True)
        (houses / "houses.json").write_text("{}")
        (self.root / "deploy/house_reconcile_host.py").write_text(
            "import json, os\n"
            "ref = os.environ['AGENT_BRIDGE_IMAGE_REF']\n"
            "changes = [{'house': 'h1', 'action': 'refuse', 'reason': 'has a tenant'}]\n"
            "print(json.dumps({'changes': changes if ref.startswith('ghcr.io/') else []}))\n"
        )
        self.env["FAKE_DOCKER_RUNNING"] = "container"
        self.env["FAKE_DOCKER_NO_IMAGE"] = "1"
        manifest = self.TENANT + "HOUSES=1\n"
        result = self.run_bootstrap(manifest, "houses --check")
        self.assertIn("this needs to replace h1", result.stderr)
        self.env["FAKE_DOCKER_LOCAL_DIGESTS"] = (
            "127.0.0.1:40001/bawthub/agent-bridge " + self.BRIDGE_REF.split("@")[1]
        )
        result = self.run_bootstrap(manifest, "houses --check")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_update_needs_a_plan(self):
        before = self.update_manifest()
        result, path = self.run_update(before)
        self.assertEqual(result.returncode, 1)
        self.assertIn("install.sh update", result.stderr)
        self.assertEqual(path.read_text(), before)

    def test_update_repins_the_embed_image_and_recovery_restores_it(self):
        # TASK-3134: EMBED_IMAGE is an image pin even without the _IMAGE_REF suffix.
        example = (self.root / "deploy/tenant.env.example").read_text()
        found = re.search(r"^EMBED_IMAGE=(.+)$", example, re.M)
        assert found is not None
        new_embed = found.group(1)
        old_embed = "ghcr.io/bawthub/embed@sha256:" + "e" * 64
        before = self.update_manifest() + f"EMBED_IMAGE={old_embed}\n"
        self.write_update_curl()
        result, path = self.run_update(before, f"EMBED_IMAGE {old_embed} {new_embed}\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        pins = {
            p["key"]: (p["from"], p["to"]) for p in json.loads(result.stdout)["pins"]
        }
        self.assertEqual(pins["EMBED_IMAGE"], (old_embed, new_embed))
        self.assertIn(f"EMBED_IMAGE={new_embed}\n", path.read_text())
        # A failed update puts the old embed pin back with the rest.
        self.env["FAKE_DOCKER_FAIL_APP_REF"] = self.NEW_APP
        result, path = self.run_update(
            before,
            self.both_pins() + f"EMBED_IMAGE {old_embed} {new_embed}\n",
        )
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertEqual(path.read_text(), before)


class MacBashTests(unittest.TestCase):
    def test_installer_scripts_avoid_bash4_case_conversion(self):
        # macOS runs these with its bash 3.2, where ${var,,} and ${var^^}
        # are "bad substitution" errors.
        import re

        pattern = re.compile(r"\$\{[A-Za-z_][A-Za-z0-9_]*(,,?|\^\^?)\}")
        for name in ("bootstrap.sh", "install.sh"):
            text = (DEPLOY / name).read_text()
            self.assertEqual(pattern.findall(text), [], name)

    def test_lowercase_helper(self):
        out = subprocess.run(
            [
                "bash",
                "-c",
                # eval, not source <(...): bash 3.2 can't source a process substitution.
                'eval "$(sed -n "/^lowercase()/p" "$1")"; lowercase Hub.Example.COM',
                "bash",
                str(DEPLOY / "bootstrap.sh"),
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertEqual(out.stdout, "hub.example.com")


if __name__ == "__main__":
    unittest.main()
