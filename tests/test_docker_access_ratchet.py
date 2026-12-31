"""Direct Docker access is ratcheted toward ops contracts (llm-bawt TASK-1169 S1a).

BawtHub's twin of llm-bawt's ``tests/test_docker_access_ratchet.py``. The
Docker daemon belongs to the llm-bawt ops boundary; BawtHub consumers move
to ops catalog actions and the service observation contract. This test is an
executable ratchet over the shipped source and compose files:

- a new offender fails immediately;
- every current offender is listed in ``OFFENDERS`` with the task that
  removes it;
- an allowlist entry that no longer matches anything fails too, so removing
  an offender also removes its entry.

It enforces these bounded patterns (it cannot prove arbitrary dynamic
strings). Everywhere: the Engine API without the socket path (ports
2375/2376, ``http+docker://``, ``/containers/...`` paths, any
versioned ``/v1.NN/...`` endpoint). TypeScript/JavaScript: a daemon socket path,
``socketPath`` (except the inspection client's fixed private renderer socket),
``DOCKER_HOST``, a Docker client package or ``lib/dockerApi``
import, or spawning ``docker`` directly or through ``sh -c``/an exec command
line. Python: importing ``docker``, a non-docstring string naming the
socket or ``DOCKER_HOST``, or a subprocess argv, ``sh -c`` wrapper or shell
string that runs ``docker``. Shell: the socket, ``--unix-socket`` or a
``docker`` command. Compose: a service that mounts the socket or its parent
directory (bind paths normalized) or sets ``DOCKER_HOST``. Tests and host tooling
(``scripts/``, ``deploy/*.sh``, the Makefile) are not product runtime and
are out of scope; the compose files they ship are covered.
"""

from __future__ import annotations

import ast
import posixpath
import re
import subprocess
from collections.abc import Callable
from functools import cache, partial, wraps
from pathlib import Path
from typing import Any

from ruamel.yaml import YAML

ROOT = Path(__file__).resolve().parents[1]
SOURCE_DIRS = (
    "frontend/server/",
    "frontend/src/",
    "bawthub/",
    "pocket_tts_service/",
    "integrations/",
    "services/",
)
SOURCE_SUFFIXES = (".ts", ".tsx", ".mts", ".js", ".mjs", ".py", ".sh")
TEST_FILE = re.compile(r"(^|/)(test_[^/]*\.py|[^/]*\.test\.[mc]?[jt]sx?)$")
SOCKET = "docker.sock"
DAEMON_ENV = re.compile(r"\bDOCKER_HOST\b(?!_)")
SOCKET_PARENTS = frozenset({"/run", "/var/run", "/var/run/docker", "/run/docker"})
#: The Docker Engine API reached without the socket path: the daemon's TCP
#: ports, the http+docker scheme, or Engine API endpoint paths.
ENGINE_API = re.compile(
    r":237[56]\b|\bhttp\+docker://|/v1\.\d{2,}/[A-Za-z_]"
    r"|/containers/(json|create)\b|/containers/[^/\s\"'`]+/(json|start|stop|restart|kill|exec|logs)\b"
)
#: A shell command line that runs the docker CLI.
SHELL_DOCKER = re.compile(r"(^|[;&|(]|\$\()\s*(sudo\s+)?(\S*/)?docker(-compose)?(\s|$)")
SHELLS = frozenset({"sh", "bash", "dash", "zsh"})
#: A file skipped here cannot hold any finding: every access kind needs
#: "docker" (any case), socketPath, --unix-socket or an ENGINE_API match.
PREFILTER = re.compile(
    r"docker|socketPath|--unix-socket|" + ENGINE_API.pattern, re.IGNORECASE
)

#: No frontend host-admin bypass remains. Never allowlist direct Docker access.
HOST_ADMIN = {}

#: Current offenders, each with the task that removes it.
OFFENDERS: dict = {}

#: The one sanctioned socket holder in a tenant: the ops reconciler, the only
#: executor of approval-gated catalog actions (TASK-2128; same boundary as
#: llm-bawt's ops-reconciler). Any other service mounting the socket still fails.
OPS_RECONCILER = frozenset(
    {("compose", "deploy/compose/docker-compose.ops.yml", "ops-reconciler")}
)

_TS_COMMENT = re.compile(r"/\*.*?\*/|(?<![:\"'`\\])//[^\n]*", re.DOTALL)
_TS_SOCKET_PATH = re.compile(r"\bsocketPath\b")
_INSPECTION_RENDERER_CLIENT = "frontend/server/lib/auth/inspectionRenderer.ts"
# The inspection overlay mounts its private renderer volume read-only here.
# Recognize only a literal option value, never a variable or a different socket.
_INSPECTION_RENDERER_OPTION = re.compile(
    r"""\bsocketPath\s*:\s*(["'])/run/bawthub-inspection/render\.sock\1(?=\s*[,}])"""
)
_TS_RULES = (
    ("daemon socket", re.compile(re.escape(SOCKET))),
    ("DOCKER_HOST", DAEMON_ENV),
    (
        "imports docker client",
        re.compile(
            r"""(from|require\(|import\()\s*["'](dockerode|docker-modem|@docker/[^"']+)["']"""
        ),
    ),
    (
        "imports dockerApi",
        re.compile(
            r"""(from|require\(|import\()\s*["'][^"']*lib/dockerApi(\.[jt]s)?["']"""
        ),
    ),
    (
        "runs docker",
        re.compile(
            r"""\b(spawn|spawnSync|exec|execSync|execFile|execFileSync|execa)\(\s*["'`]docker\b"""
        ),
    ),
    # sh -c "docker ..." and exec("... && docker ...")
    (
        "runs docker",
        re.compile(
            r"""\b(spawn|spawnSync|execFile|execFileSync|execa)\(\s*["'`](/bin/)?(sh|bash|dash|zsh)["'`]\s*,\s*\[\s*["'`]-c["'`]\s*,\s*["'`]([^"'`]*[;&|(]\s*)?(sudo\s+)?(\S*/)?docker\b"""
        ),
    ),
    (
        "runs docker",
        re.compile(
            r"""\b(exec|execSync)\(\s*["'`][^"'`]*([;&|(]|&&)\s*(sudo\s+)?(\S*/)?docker\s"""
        ),
    ),
    ("engine api", ENGINE_API),
)
_SH_RULES = (
    ("daemon socket", re.compile(re.escape(SOCKET) + r"|--unix-socket")),
    ("DOCKER_HOST", DAEMON_ENV),
    (
        "runs docker",
        re.compile(
            r"(^|[;&|(]|\bthen|\bdo)\s*(sudo\s+)?(\S*/)?docker(-compose)?\s",
            re.MULTILINE,
        ),
    ),
    ("engine api", ENGINE_API),
)
_SUBPROCESS_CALLS = frozenset(
    {
        "run",
        "call",
        "check_call",
        "check_output",
        "Popen",
        "getoutput",
        "getstatusoutput",
        "create_subprocess_exec",
        "create_subprocess_shell",
        "system",
        "popen",
        "execv",
        "execvp",
        "execvpe",
        "spawnv",
        "spawnvp",
    }
)


Scanner = Callable[[str], set[str]]


def _prefiltered(scan: Scanner) -> Scanner:
    """The prefilter runs inside every scanner, so the self-tests exercise it."""

    @wraps(scan)
    def scanner(text: str) -> set[str]:
        return scan(text) if PREFILTER.search(text) else set()

    return scanner


def scan_ts(text: str, *, rel: str = "") -> set[str]:
    if not PREFILTER.search(text):
        return set()
    code = _TS_COMMENT.sub("", text)
    found = {kind for kind, rule in _TS_RULES if rule.search(code)}
    socket_options = (
        _INSPECTION_RENDERER_OPTION.sub("", code)
        if rel == _INSPECTION_RENDERER_CLIENT
        else code
    )
    if _TS_SOCKET_PATH.search(socket_options):
        found.add("daemon socket")
    return found


@_prefiltered
def scan_sh(text: str) -> set[str]:
    code = "\n".join(
        line.split("#", 1)[0] if not line.lstrip().startswith("#!") else ""
        for line in text.splitlines()
    )
    return {kind for kind, rule in _SH_RULES if rule.search(code)}


def _const_str(node: ast.AST) -> str | None:
    return (
        node.value
        if isinstance(node, ast.Constant) and isinstance(node.value, str)
        else None
    )


def _call_name(func: ast.expr) -> str | None:
    return func.attr if isinstance(func, ast.Attribute) else getattr(func, "id", None)


def _text(node: ast.AST) -> str | None:
    """A constant string, or an f-string's constant parts with {} for values."""
    if isinstance(node, ast.JoinedStr):
        return "".join(_const_str(v) or "{}" for v in node.values)
    return _const_str(node)


def _argv_runs_docker(node: ast.expr) -> bool:
    if not isinstance(node, (ast.List, ast.Tuple)) or not node.elts:
        return False
    head = _const_str(node.elts[0])
    if head is None:
        return False
    if Path(head).name == "docker":
        return True
    args = [_text(e) for e in node.elts[1:]]  # sh -c "docker ..."
    return (
        Path(head).name in SHELLS
        and "-c" in args
        and any(a and SHELL_DOCKER.search(a) for a in args[args.index("-c") + 1 :])
    )


def _runs_docker(call: ast.Call) -> bool:
    if any(
        k.arg in ("entrypoint", "command") and _argv_runs_docker(k.value)
        for k in call.keywords
    ):
        return True
    if _call_name(call.func) not in _SUBPROCESS_CALLS or not call.args:
        return False
    first = call.args[0]
    if _argv_runs_docker(first):
        return True
    text = _text(first)
    return text is not None and SHELL_DOCKER.search(text) is not None


@_prefiltered
def scan_py(text: str) -> set[str]:
    tree = ast.parse(text)
    docstrings = set()
    for node in ast.walk(tree):
        if isinstance(
            node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)
        ):
            body = node.body
            if (
                body
                and isinstance(body[0], ast.Expr)
                and isinstance(body[0].value, ast.Constant)
            ):
                docstrings.add(id(body[0].value))
    found = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            if any(a.name.split(".")[0] in ("docker", "aiodocker") for a in node.names):
                found.add("import docker")
        elif isinstance(node, ast.ImportFrom):
            if node.level == 0 and (node.module or "").split(".")[0] in (
                "docker",
                "aiodocker",
            ):
                found.add("import docker")
        elif isinstance(node, ast.Call):
            if _call_name(node.func) in ("import_module", "__import__") and node.args:
                name = _const_str(node.args[0])
                if name and name.split(".")[0] in ("docker", "aiodocker"):
                    found.add("import docker")
            if _runs_docker(node):
                found.add("runs docker")
        elif (
            isinstance(node, ast.Constant)
            and isinstance(node.value, str)
            and id(node) not in docstrings
        ):
            if SOCKET in node.value:
                found.add("daemon socket")
            if DAEMON_ENV.search(node.value):
                found.add("DOCKER_HOST")
            if ENGINE_API.search(node.value):
                found.add("engine api")
        elif isinstance(node, ast.JoinedStr) and ENGINE_API.search(_text(node) or ""):
            found.add("engine api")
    return found


def _scanner(rel: str) -> Scanner:
    if rel.endswith(".py"):
        return scan_py
    if rel.endswith(".sh"):
        return scan_sh
    return partial(scan_ts, rel=rel)


@cache
def _source_findings():
    listed = subprocess.run(
        ["git", "ls-files", "--", *SOURCE_DIRS],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.splitlines()
    found = []
    for rel in sorted(listed):
        if not rel.endswith(SOURCE_SUFFIXES) or TEST_FILE.search(rel):
            continue
        path = ROOT / rel
        if not path.is_file():
            continue
        text = path.read_text(errors="replace")
        found.extend((rel, kind) for kind in sorted(_scanner(rel)(text)))
    return tuple(found)


def _volume_source(volume: object) -> str:
    source = (
        str(volume.get("source", ""))
        if isinstance(volume, dict)
        else str(volume).split(":", 1)[0]
    )
    return posixpath.normpath(source) if source.startswith("/") else source


def scan_service(service: dict[str, Any]) -> bool:
    """True when a compose service reaches the daemon (socket mount or DOCKER_HOST)."""
    sources = [_volume_source(v) for v in service.get("volumes") or []]
    if any(SOCKET in src or src.rstrip("/") in SOCKET_PARENTS for src in sources):
        return True
    env = service.get("environment") or {}
    keys = (
        env.keys() if isinstance(env, dict) else (str(e).split("=", 1)[0] for e in env)
    )
    return "DOCKER_HOST" in keys


@cache
def _compose_findings():
    yaml = YAML()  # Round-trip loader: accepts compose's !reset/!override tags.
    files = sorted(ROOT.glob("docker-compose*.yml")) + sorted(
        (ROOT / "deploy").rglob("*compose*.yml")
    )
    found = []
    for path in files:
        services = (yaml.load(path.read_text()) or {}).get("services") or {}
        rel = path.relative_to(ROOT).as_posix()
        found.extend(
            (rel, name)
            for name, service in sorted(services.items())
            # `service: !reset null` in an overlay is a tag, not a service.
            if isinstance(service, dict) and scan_service(service)
        )
    return tuple(found)


def test_no_new_direct_docker_access_in_source():
    offenders = {
        ("src", rel, kind)
        for rel, kind in _source_findings()
        if kind not in HOST_ADMIN.get(rel, ((), ""))[0]
    }
    assert offenders - OFFENDERS.keys() == set(), (
        "route Docker access through llm-bawt ops (TASK-1169)"
    )


def test_no_new_compose_service_mounts_the_daemon():
    offenders = {("compose", f, s) for f, s in _compose_findings()}
    assert offenders - OFFENDERS.keys() - OPS_RECONCILER == set(), (
        "no new BawtHub service mounts the Docker socket"
    )


def test_every_allowlist_entry_still_matches():
    src = set(_source_findings())
    live = {("src", rel, kind) for rel, kind in src} | {
        ("compose", f, s) for f, s in _compose_findings()
    }
    assert set(OFFENDERS) - live == set(), (
        "an offender is gone: delete its OFFENDERS entry"
    )
    assert OPS_RECONCILER - live == set(), (
        "the ops reconciler no longer mounts the socket: delete OPS_RECONCILER"
    )
    allowed = {(rel, kind) for rel, (kinds, _) in HOST_ADMIN.items() for kind in kinds}
    assert allowed - src == set(), "a host-admin access kind is gone: narrow HOST_ADMIN"


def test_every_offender_names_its_owning_task():
    assert all(re.fullmatch(r"TASK-\d+", task) for task in OFFENDERS.values())


def test_ts_scanner():
    assert scan_ts('const s = "/var/run/docker.sock";') == {"daemon socket"}
    assert scan_ts("http.request({ socketPath: s, path });") == {"daemon socket"}
    assert scan_ts('import Docker from "dockerode";') == {"imports docker client"}
    assert scan_ts('import { getContainerMounts } from "../lib/dockerApi";') == {
        "imports dockerApi"
    }
    assert scan_ts('spawn("docker", ["ps"]);') == {"runs docker"}
    assert scan_ts("process.env.DOCKER_HOST") == {"DOCKER_HOST"}
    assert scan_ts("process.env.DOCKER_HOST_IP") == set()
    assert scan_ts("// talks to /var/run/docker.sock\n/* socketPath */") == set()
    assert scan_ts('const kind = "docker"; const url = "http://x";') == set()
    # Shell wrappers and the Engine API without the socket path.
    assert scan_ts('spawn("sh", ["-c", "docker ps"]);') == {"runs docker"}
    assert scan_ts('execSync("cd /x && docker compose up -d");') == {"runs docker"}
    assert scan_ts('fetch("http://127.0.0.1:2375/containers/json");') == {"engine api"}
    assert scan_ts("fetch(`${base}/v1.43/containers/${id}/restart`);") == {"engine api"}
    assert scan_ts('spawn("sh", ["-c", "echo docker"]);') == set()
    assert scan_ts('const port = "http://h:23750/x";') == set()
    assert scan_ts("fetch(`${engineUrl}/v1.43/images/json`);") == {"engine api"}
    assert scan_ts("fetch(`${engineUrl}/v1.43/build`);") == {"engine api"}
    assert scan_ts('const graph = "https://graph.microsoft.com/v1.0/me";') == set()
    assert scan_ts("fetch(`${u}/v1.43/networks/create`, { method: 'POST' });") == {
        "engine api"
    }


def test_ts_scanner_distinguishes_only_the_fixed_inspection_socket():
    fixed = 'request({ socketPath: "/run/bawthub-inspection/render.sock", path });'
    scan_renderer = _scanner(_INSPECTION_RENDERER_CLIENT)
    assert scan_renderer(fixed) == set()
    assert _scanner("frontend/server/other.ts")(fixed) == {"daemon socket"}

    # The exemption is for one option value, not for the containing file.
    assert scan_renderer(fixed + 'const s = "/var/run/docker.sock";') == {
        "daemon socket"
    }
    assert scan_renderer(fixed + "request({ socketPath: s, path });") == {
        "daemon socket"
    }
    assert scan_renderer(fixed + 'fetch("http://127.0.0.1:2375/containers/json");') == {
        "engine api"
    }
    assert scan_renderer(fixed.replace('render.sock"', 'render.sock" + suffix')) == {
        "daemon socket"
    }
    assert scan_renderer(fixed.replace("render.sock", "other.sock")) == {
        "daemon socket"
    }


def test_sh_scanner():
    assert scan_sh('SOCK="/var/run/docker.sock"') == {"daemon socket"}
    assert scan_sh('curl --unix-socket "$S" http://d/v1') == {"daemon socket"}
    assert scan_sh("set -e\ndocker restart tts") == {"runs docker"}
    assert scan_sh("# docker restart tts\necho docker") == set()
    assert scan_sh("sudo /usr/bin/docker restart tts") == {"runs docker"}
    assert scan_sh("curl -s http://127.0.0.1:2375/containers/json") == {"engine api"}


def test_py_scanner():
    assert scan_py("import docker") == {"import docker"}
    assert scan_py("x = '/var/run/docker.sock'") == {"daemon socket"}
    assert scan_py("import subprocess\nsubprocess.run(['docker', 'ps'])") == {
        "runs docker"
    }
    assert scan_py('"""Uses /var/run/docker.sock."""') == set()
    assert scan_py("import os\nos.environ.get('DOCKER_HOST_IP')") == set()
    assert scan_py("import subprocess\nsubprocess.run(['sh', '-c', 'docker ps'])") == {
        "runs docker"
    }
    assert scan_py(
        "import subprocess\nsubprocess.run(f'cd {d} && docker compose up', shell=True)"
    ) == {"runs docker"}
    assert scan_py(
        "import httpx\nhttpx.get('http://127.0.0.1:2375/containers/json')"
    ) == {"engine api"}
    assert scan_py("api.request('POST', f'/containers/{cid}/restart')") == {
        "engine api"
    }
    assert scan_py("import httpx\nhttpx.get(f'{engine_url}/v1.43/images/json')") == {
        "engine api"
    }
    assert scan_py("import httpx\nhttpx.get(u + '/v1.43/volumes')") == {"engine api"}
    assert scan_py("import httpx\nhttpx.get(f'{engine_url}/v1.43/info')") == {
        "engine api"
    }
    assert (
        scan_py("import subprocess\nsubprocess.run(['sh', '-c', 'echo docker'])")
        == set()
    )


def test_no_frontend_host_admin_exemptions_remain():
    assert HOST_ADMIN == {}


def test_compose_scanner():
    assert scan_service({"volumes": ["/var/run/docker.sock:/var/run/docker.sock:ro"]})
    assert scan_service(
        {"volumes": [{"type": "bind", "source": "/var/run", "target": "/r"}]}
    )
    assert scan_service({"environment": ["DOCKER_HOST=tcp://h:2375"]})
    assert scan_service({"volumes": ["/run/../var/run:/host-run:ro"]})
    assert scan_service(
        {
            "volumes": [
                {"type": "bind", "source": "/var//run/./docker.sock", "target": "/s"}
            ]
        }
    )
    assert not scan_service(
        {"volumes": ["./frontend:/app"], "environment": {"DOCKER_HOST_IP": "x"}}
    )
