"""TASK-3813: the agents' browser reaches the UI at the install's own localhost address."""

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

FORWARD = Path(__file__).parents[1] / "deploy" / "compose" / "playwright-ui-forward.cjs"

# Records the listen and the dial instead of using real ports or names, then
# dials once by handing the forwarder a fake client.
PROBE = """
const net = require("node:net");
const seen = { listen: null, dial: null };
const socket = () => ({ on() { return this; }, pipe(to) { return to; }, destroy() {} });
net.connect = (port, host) => { seen.dial = [host, port]; return socket(); };
net.createServer = (accept) => {
  const server = { on: () => server, unref: () => server,
    listen: (port, host) => { seen.listen = [host, port]; accept(socket()); return server; } };
  return server;
};
process.on("exit", () => console.log(JSON.stringify(seen)));
"""


def run(tmp_path: Path, *args: str, **env: str) -> tuple[dict, str]:
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    probe, main = tmp_path / "probe.cjs", tmp_path / "main.cjs"
    probe.write_text(PROBE)
    main.write_text("")
    done = subprocess.run(
        [node, "--require", probe, "--require", FORWARD, main, *args],
        env={"PATH": os.environ["PATH"], **env},
        capture_output=True,
        text=True,
        timeout=30,
        check=True,
    )
    return json.loads(done.stdout), done.stderr


@pytest.mark.parametrize("dev, target", [("", 3000), ("1", 5173)])
def test_forwards_the_install_port_to_the_running_frontend(
    tmp_path: Path, dev: str, target: int
) -> None:
    seen, _ = run(
        tmp_path, "--port", "8931", UI_FORWARD_PORT="3400", UI_FORWARD_DEV=dev
    )
    assert seen == {"listen": ["127.0.0.1", 3400], "dial": ["frontend", target]}


def test_leaves_the_browser_servers_own_port_alone(tmp_path: Path) -> None:
    seen, log = run(tmp_path, "--port", "8931", UI_FORWARD_PORT="8931")
    assert seen["listen"] is None
    assert "browser tools use this port" in log


def test_other_node_processes_never_listen(tmp_path: Path) -> None:
    assert run(tmp_path, UI_FORWARD_PORT="3400")[0]["listen"] is None


def test_the_dev_frontend_overlay_still_serves_the_ui_on_the_dialled_port() -> None:
    overlay = (FORWARD.parent / "docker-compose.dev-frontend.yml").read_text()
    assert '"${FRONTEND_PORT:-3000}:5173"' in overlay
    tools = (FORWARD.parent / "docker-compose.agent-tools.yml").read_text()
    assert "UI_FORWARD_DEV=${DEV_FRONTEND_SOURCE_DIR:+1}" in tools
