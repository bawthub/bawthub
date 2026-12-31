"""bh away: Tailscale in a container, sharing one home address (TASK-4777)."""

import json
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "https://hub.example.test"
LINK = "https://login.tailscale.com/a/abc123"
DOCKER = r"""#!/usr/bin/env python3
import json, os, sys
home, args = os.environ["FAKE_HOME"], sys.argv[1:]
path = home + "/state.json"
state = json.load(open(path))
open(home + "/calls", "a").write(json.dumps(args) + "\n")
box = state.get("box")
if args[0] == "info":
    print(state.get("system", "Ubuntu 26.04 LTS"))
elif args[0] == "ps":
    if box: print(box["id"])
elif args[:2] == ["container", "inspect"]:
    print(box["route"])
elif args[0] == "run":
    labels = dict(args[i + 1].split("=", 1) for i, a in enumerate(args) if a == "--label")
    state["box"] = {"id": "new", "route": labels["com.bawthub.away-network.route"]}
    print("new")
elif args[0] == "rm":
    state["box"] = None
elif args[0] == "exec" and "status" in args:
    print(json.dumps({"BackendState": state["backend"], "AuthURL": state.get("link", "")}, indent=2))
elif args[0] == "exec" and "logout" in args:
    sys.exit(state.get("logout", 0))
elif args[:2] == ["volume", "create"]:
    state.setdefault("volumes", {}).setdefault(args[-1], args[args.index("--label") + 1])
elif args[:2] == ["volume", "ls"]:
    want = args[-1].removeprefix("label=")
    print("\n".join(n for n, label in state.get("volumes", {}).items() if label == want))
elif args[:2] == ["volume", "rm"]:
    del state["volumes"][args[2]]
json.dump(state, open(path, "w"))
"""


class AwayTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.bin = self.home / "bin"
        self.bin.mkdir()
        self.tool("docker", DOCKER)
        self.address("192.168.1.20")
        self.state(backend="NeedsLogin", link=LINK)

    def tool(self, name: str, body: str) -> None:
        (self.bin / name).write_text(body)
        (self.bin / name).chmod(0o755)

    def address(self, ip: str, here: bool = True) -> None:
        self.tool(
            "getent",
            f"#!/bin/sh\n[ -z '{ip}' ] || echo '{ip}      STREAM hub.example.test'\n",
        )
        found = f"local {ip} dev lo" if here else f"{ip} dev eth0 src 192.168.1.20"
        self.tool("ip", f"#!/bin/sh\necho '{found}'\n")

    def state(self, **values: object) -> None:
        path = self.home / "state.json"
        old = json.loads(path.read_text()) if path.exists() else {}
        path.write_text(json.dumps({**old, **values}))

    def away(
        self, action: str, origin: str = ORIGIN
    ) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["bash", str(ROOT / "deploy/away.sh"), action, "home", origin],
            capture_output=True,
            text=True,
            timeout=30,
            env={
                "PATH": f"{self.bin}:/usr/bin:/bin",
                "HOME": str(self.home),
                "FAKE_HOME": str(self.home),
            },
        )

    def calls(self, verb: str) -> list[list[str]]:
        path = self.home / "calls"
        rows = (
            [json.loads(line) for line in path.read_text().splitlines()]
            if path.exists()
            else []
        )
        return [row for row in rows if row[0] == verb]

    def test_start_shares_only_the_home_address_and_opens_nothing(self):
        done = self.away("start")
        self.assertEqual(done.returncode, 0, done.stderr)
        [run] = self.calls("run")
        self.assertEqual(run[-1], "192.168.1.20/32")
        self.assertIn("com.bawthub.away-network=home", run)
        for flag in (
            "--publish",
            "-p",
            "--network",
            "--privileged",
            "--cap-add",
            "--device",
        ):
            self.assertNotIn(flag, run)

    def test_the_sign_in_link_stays_out_of_what_a_bot_reads(self):
        for action in ("start", "status"):
            done = self.away(action)
            self.assertIn("waiting for the person to sign in", done.stdout)
            self.assertNotIn(LINK, done.stdout + done.stderr)
        [run] = self.calls("run")
        self.assertEqual(run[run.index("--log-driver") + 1], "none")

    def test_the_link_stays_out_of_a_terminal_too(self):
        self.away("start")
        script = str(ROOT / "deploy/away.sh")
        shown = subprocess.run(
            ["script", "-qec", f"bash '{script}' status home {ORIGIN}", "/dev/null"],
            capture_output=True,
            text=True,
            timeout=30,
            env={
                "PATH": f"{self.bin}:/usr/bin:/bin",
                "FAKE_HOME": str(self.home),
            },
        )
        self.assertIn("waiting for the person to sign in", shown.stdout)
        self.assertNotIn(LINK, shown.stdout)

    def test_someone_elses_volume_is_neither_used_nor_removed(self):
        self.state(volumes={"home-away-state": ""})
        done = self.away("start")
        self.assertEqual(done.returncode, 1)
        self.assertIn("isn't BawtHub's", done.stderr)
        self.assertEqual(self.calls("run"), [])
        self.assertEqual(self.away("stop").returncode, 0)
        after = json.loads((self.home / "state.json").read_text())
        self.assertEqual(after["volumes"], {"home-away-state": ""})

    def test_starting_again_keeps_the_container(self):
        self.away("start")
        self.assertEqual(self.away("start").returncode, 0)
        self.assertEqual(len(self.calls("run")), 1)
        self.assertEqual(self.calls("rm"), [])

    def test_a_changed_address_is_named_then_replaced_with_the_sign_in_kept(self):
        self.away("start")
        self.state(backend="Running", link="")
        self.address("192.168.1.34")
        self.assertIn(
            "now 192.168.1.34/32, but 192.168.1.20/32 is shared",
            self.away("status").stdout,
        )
        self.assertEqual(self.away("start").returncode, 0)
        self.assertEqual(self.calls("run")[-1][-1], "192.168.1.34/32")
        self.assertEqual([call for call in self.calls("volume") if call[1] == "rm"], [])

    def test_only_a_home_address_is_shared(self):
        for ip in ("203.0.113.7", "127.0.0.1", "100.64.0.3", "172.32.0.1", ""):
            self.address(ip)
            self.assertNotEqual(self.away("start").returncode, 0, ip)
        self.assertIn(
            "no https:// address", self.away("start", "http://localhost:3000").stderr
        )
        self.address("192.168.1.50", here=False)
        self.assertIn("is not this computer", self.away("start").stderr)
        self.assertEqual(self.calls("run"), [])

    def test_a_tailscale_already_on_the_computer_is_left_alone(self):
        self.tool("tailscale", "#!/bin/sh\nexit 0\n")
        done = self.away("start")
        self.assertEqual(done.returncode, 1)
        self.assertIn("Nothing was changed", done.stderr)
        self.assertEqual(self.calls("run"), [])

    def test_a_mac_or_windows_computer_is_told_to_install_it_there(self):
        self.state(system="Docker Desktop")
        self.assertIn("on the computer itself", self.away("start").stderr)
        self.assertEqual(self.calls("run"), [])

    def test_stop_signs_out_and_removes_everything(self):
        self.away("start")
        self.assertEqual(self.away("stop").returncode, 0)
        after = json.loads((self.home / "state.json").read_text())
        self.assertEqual((after["box"], after["volumes"]), (None, {}))
        self.assertEqual(self.away("stop").returncode, 0)

    def test_stop_says_when_the_device_stays_in_tailscale(self):
        self.away("start")
        self.state(logout=1)
        self.assertIn("still lists a device named bawthub", self.away("stop").stderr)


if __name__ == "__main__":
    unittest.main()
