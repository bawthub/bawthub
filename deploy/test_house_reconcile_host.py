"""Synthetic host adapter checks; subprocesses and network are stubbed."""

import http.client
import json
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

from house_reconcile import House
from house_reconcile_host import (
    Host,
    Loopback,
    definition_hashes,
    preview_status,
    run,
    write_changed,
)


class HostTests(unittest.TestCase):
    def settings(self, root, count=0) -> dict[str, Any]:
        candidate = root / "candidate.json"
        pool = root / "desired-pool.json"
        candidate.write_text('{"services":{}}\n')
        pool.write_text(
            json.dumps(
                {
                    "houses": [
                        {
                            "id": f"h{i}",
                            "origin": f"https://h{i}.example.test",
                            "harness": "claude-code",
                        }
                        for i in range(1, count + 1)
                    ]
                }
            )
        )
        published = str(root / "published.json")
        return {
            "project": "fixture",
            "layout": "rendered",
            "compose_file": published,
            "compose_command": [
                "docker",
                "compose",
                "--project-name",
                "fixture",
                "-f",
                published,
            ],
            "desired_compose_file": str(candidate),
            "desired_pool_file": str(pool),
            "pool_file": str(root / "houses.json"),
            "journal_file": str(root / "journal.json"),
        }

    def test_publication_preserves_bound_inode_and_unchanged_mtime(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "pool.json"
            path.write_text('{"houses":[]}\n')
            inode = path.stat().st_ino
            write_changed(path, {"houses": [{"id": "h1"}]}, preserve_inode=True)
            self.assertEqual(path.stat().st_ino, inode)
            before = path.stat().st_mtime_ns
            self.assertFalse(
                write_changed(path, {"houses": [{"id": "h1"}]}, preserve_inode=True)
            )
            self.assertEqual(path.stat().st_mtime_ns, before)

    def test_new_tenant_plan_creates_no_published_pool_or_journal(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            settings = self.settings(root, 1)
            with (
                patch("house_reconcile_host.inventory", return_value=[]),
                patch(
                    "house_reconcile_host.run",
                    side_effect=[
                        '{"services":{"house-h1":{}}}',
                        "house-h1 " + "a" * 64,
                    ],
                ),
            ):
                host = Host(settings, 1, root)
                changes, edge = host.preview()
            self.assertEqual(changes[0].action, "create")
            self.assertEqual(edge, [])
            for key in ("pool_file", "compose_file", "journal_file"):
                self.assertFalse(Path(settings[key]).exists())

    def test_public_package_plans_without_the_router_dns_module(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            settings = self.settings(root, 0)
            with (
                patch.dict("sys.modules", {"house_reconcile_edge": None}),
                patch("house_reconcile_host.inventory", return_value=[]),
                patch("house_reconcile_host.run", return_value='{"houses":[]}'),
            ):
                host = Host(settings, 0, root)
                self.assertEqual(host.preview(), ([], []))
                host.edge([])
                write_changed(
                    root / "journal.json",
                    {
                        "project": "fixture",
                        "dns_owned": {"adguard": {"h1.example.test": {}}},
                    },
                )
                with self.assertRaisesRegex(ValueError, "owned DNS provider"):
                    Host(settings, 0, root)

    def test_hash_resolves_env_files_in_memory_before_hashing(self):
        command = [
            "wrapper",
            "--project-dir",
            "/project",
            "--",
            "--project-name",
            "fixture",
            "-f",
            "/project/base.yml",
            "--file",
            "/private/houses.yml",
        ]
        model = {"services": {"house-h1": {"environment": {"KEY": "secret$$value"}}}}
        with patch(
            "house_reconcile_host.run",
            side_effect=[
                json.dumps(model),
                "house-h1 " + "a" * 64,
            ],
        ) as execute:
            self.assertEqual(definition_hashes(command, ["h1"]), {"house-h1": "a" * 64})
        self.assertEqual(
            execute.call_args_list[0].args, (command + ["config", "--format", "json"],)
        )
        hash_command, payload = execute.call_args_list[1].args
        self.assertEqual(
            hash_command,
            [
                "wrapper",
                "--project-dir",
                "/project",
                "--",
                "--project-name",
                "fixture",
                "-f",
                "-",
                "config",
                "--hash",
                "house-h1",
            ],
        )
        self.assertNotIn("secret", " ".join(hash_command))
        self.assertEqual(payload, model)  # Preserve Compose's escaped dollar signs.

    def test_hash_requires_every_service_exactly_once(self):
        for output in [
            "",
            "house-h2 " + "a" * 64,
            "house-h1 invalid",
            "\n".join(["house-h1 " + "a" * 64] * 2),
        ]:
            with self.subTest(output=output):
                with patch("house_reconcile_host.run", side_effect=["{}", output]):
                    with self.assertRaises(ValueError):
                        definition_hashes(["compose", "-f", "/overlay"], ["h1"])

    def test_zero_houses_need_no_environment_or_hash_commands(self):
        with patch("house_reconcile_host.run") as execute:
            self.assertEqual(definition_hashes(["compose"], []), {})
        execute.assert_not_called()

    def test_extends_candidate_stays_beside_published_overlay(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            settings = self.settings(root, 1)
            settings["layout"] = "extends"
            template = root / "routes.yml"
            template.write_text("{}")
            settings["renderer"] = {
                "pool": {},
                "origin_template": "https://{id}.example.test",
                "base_compose": "/base.yml",
                "route_template_file": str(template),
            }
            bundle = {
                "pool": json.loads(Path(settings["desired_pool_file"]).read_text()),
                "compose": {"services": {}},
                "routes": {},
            }
            with (
                tempfile.NamedTemporaryFile(dir=root) as candidate,
                patch("house_reconcile_host.inventory", return_value=[]),
                patch("house_reconcile_host.run", return_value=json.dumps(bundle)),
            ):
                host = Host(settings, 1, Path(candidate.name))
                self.assertIn(candidate.name, host.candidate_command)
                self.assertEqual(
                    Path(candidate.name).parent,
                    Path(settings["compose_file"]).parent,
                )
                self.assertEqual(
                    json.loads(Path(candidate.name).read_text()), bundle["compose"]
                )
            self.assertFalse(Path(candidate.name).exists())

    def test_runtime_exec_uses_candidate_when_published_overlay_does_not_exist(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            settings = self.settings(root)
            with patch("house_reconcile_host.inventory", return_value=[]):
                host = Host(settings, 0, root)
            with patch(
                "house_reconcile_host.run", return_value='{"houses":[]}'
            ) as command:
                host.runtime("inspect", [])
            self.assertIn(settings["desired_compose_file"], command.call_args.args[0])
            self.assertNotIn(settings["compose_file"], command.call_args.args[0])

    def test_container_replacement_after_plan_is_not_stopped(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            original = House(
                "h1", "original-id", "fixture", "house-h1", "a" * 64, True, True
            )
            with patch("house_reconcile_host.inventory", return_value=[original]):
                host = Host(self.settings(root), 0, root)
            replacement = House(
                "h1", "replacement-id", "fixture", "house-h1", "a" * 64, True, True
            )
            with (
                patch("house_reconcile_host.inventory", return_value=[replacement]),
                patch("house_reconcile_host.run") as command,
            ):
                with self.assertRaises(ValueError):
                    host.remove("h1")
                command.assert_not_called()

    def replace_host(self, root):
        old = House("h1", "old-id", "fixture", "house-h1", "a" * 64, True, True)
        with patch("house_reconcile_host.inventory", return_value=[old]):
            host = Host(self.settings(root, 1), 1, root)
        host.hashes = {"house-h1": "b" * 64}
        host.settings["verify_timeout"] = 1
        return host, old

    def held(self, host, reasons=()):
        row = {"house": "h1", "reasons": list(reasons), "reservation": host.run_id}
        return {"houses": [row]}

    def test_replace_recreates_on_candidate_and_checks_health(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            host, old = self.replace_host(root)
            new = House("h1", "new-id", "fixture", "house-h1", "b" * 64, True, True)
            with (
                patch("house_reconcile_host.inventory", side_effect=[[old], [new]]),
                patch.object(host, "runtime", return_value=self.held(host)),
                patch.object(host, "frozen_inputs", return_value={}) as frozen,
                patch("house_reconcile_host.run") as command,
            ):
                host.replace("h1")
            frozen.assert_called_once_with("house-h1", "old-id")
            calls = [c.args[0] for c in command.call_args_list]
            self.assertEqual(calls[0], ["docker", "stop", "--time", "30", "old-id"])
            self.assertIn(str(root / "candidate.json"), calls[1])
            self.assertIn("--force-recreate", calls[1])
            self.assertEqual(len(calls), 2)
            self.assertEqual(host.journal["replaced"], ["h1"])

    def test_unhealthy_replacement_rolls_back_with_frozen_inputs(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            host, old = self.replace_host(root)
            sick = House("h1", "new-id", "fixture", "house-h1", "b" * 64, True, False)
            restored = House(
                "h1", "back-id", "fixture", "house-h1", "a" * 64, True, True
            )
            host.journal["reserved"] = ["h1"]
            frozen = {"AGENT_BRIDGE_IMAGE_REF": "ghcr.io/x/bridge@sha256:" + "a" * 64}
            with (
                patch(
                    "house_reconcile_host.inventory",
                    side_effect=[[old], [sick], [restored]],
                ),
                patch.object(host, "runtime", return_value=self.held(host)),
                patch.object(host, "frozen_inputs", return_value=frozen),
                patch.object(host, "cancel") as cancel,
                patch.dict(
                    "os.environ",
                    {"AGENT_BRIDGE_IMAGE_REF": "ghcr.io/x/bridge@sha256:" + "b" * 64},
                ),
                patch("house_reconcile_host.run") as command,
                patch("house_reconcile_host.time.sleep"),
                patch("house_reconcile_host.time.monotonic", side_effect=[0, 2, 0]),
            ):
                with self.assertRaises(ValueError) as error:
                    host.replace("h1")
            self.assertIn("rolled back", str(error.exception))
            rollback = command.call_args_list[-1]
            self.assertIn(host.settings["compose_file"], rollback.args[0])
            self.assertIn("--force-recreate", rollback.args[0])
            self.assertIn("never", rollback.args[0])
            self.assertEqual(
                rollback.kwargs["env"]["AGENT_BRIDGE_IMAGE_REF"],
                frozen["AGENT_BRIDGE_IMAGE_REF"],
            )
            self.assertEqual(host.journal["rolled_back"], ["h1"])
            cancel.assert_called_once_with(["h1"])
            self.assertEqual(host.journal["status"], "rolled_back")

    def test_replace_requires_this_runs_exclusive_reservation(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            host, old = self.replace_host(root)
            unheld = {"houses": [{"house": "h1", "reasons": [], "reservation": None}]}
            for state in (
                self.held(host, ["live_or_pending_work"]),
                self.held(host, ["assigned"]),
                unheld,
            ):
                with (
                    patch("house_reconcile_host.inventory", return_value=[old]),
                    patch.object(host, "runtime", return_value=state),
                    patch("house_reconcile_host.run") as command,
                ):
                    with self.assertRaises(ValueError):
                        host.replace("h1")
                command.assert_not_called()

    def frozen_fixture(self, host, definition, image, env):
        model = json.dumps({"services": {"house-h1": definition}})
        old = json.dumps({"image": image, "env": env})

        def fake(command, payload=None, env=None):
            if "--no-interpolate" in command:
                self.assertIn(host.settings["compose_file"], command)
                return model
            self.assertEqual(command[:2], ["docker", "inspect"])
            return old

        return fake

    def test_frozen_inputs_recover_old_image_and_environment(self):
        with tempfile.TemporaryDirectory() as temporary:
            host, _ = self.replace_host(Path(temporary))
            definition: dict[str, Any] = {
                "image": "${AGENT_BRIDGE_IMAGE_REF}",
                "container_name": "${TENANT_NAME:-bawthub}-house-h1",
                "environment": {
                    "TENANT_NAME": "${TENANT_NAME:-bawthub}",
                    "DATABASE_URL": "${FRONTEND_DATABASE_URL}",
                    "BRIDGE_CLAUDE_TOKEN_SECRET": "${BRIDGE_CLAUDE_TOKEN_SECRET:-}",
                    "LITERAL": "a$$b",
                },
            }
            env = [
                "TENANT_NAME=acme",
                "DATABASE_URL=postgres://old",
                "BRIDGE_CLAUDE_TOKEN_SECRET=",
                "LITERAL=a$b",
                "PATH=/usr/bin",
            ]
            # `config --no-interpolate` emits the list form; accept both.
            as_list = {
                **definition,
                "environment": [
                    f"{k}={v}" for k, v in definition["environment"].items()
                ],
            }
            for shape in (definition, as_list):
                fake = self.frozen_fixture(host, shape, "img@sha256:old", env)
                with patch("house_reconcile_host.run", side_effect=fake):
                    frozen = host.frozen_inputs("house-h1", "old-id")
                self.assertEqual(
                    frozen,
                    {
                        "AGENT_BRIDGE_IMAGE_REF": "img@sha256:old",
                        "TENANT_NAME": "acme",
                        "FRONTEND_DATABASE_URL": "postgres://old",
                        "BRIDGE_CLAUDE_TOKEN_SECRET": "",
                    },
                )

    def test_frozen_inputs_refuse_unrecoverable_variable(self):
        with tempfile.TemporaryDirectory() as temporary:
            host, _ = self.replace_host(Path(temporary))
            definition: dict[str, Any] = {
                "image": "${AGENT_BRIDGE_IMAGE_REF}",
                "mem_limit": "${HOUSE_MEMORY}",
            }
            fake = self.frozen_fixture(host, definition, "img@sha256:old", [])
            with patch("house_reconcile_host.run", side_effect=fake):
                with self.assertRaises(ValueError):
                    host.frozen_inputs("house-h1", "old-id")

    def test_unfreezable_house_is_not_stopped(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            host, old = self.replace_host(root)
            with (
                patch("house_reconcile_host.inventory", return_value=[old]),
                patch.object(host, "runtime", return_value=self.held(host)),
                patch.object(host, "frozen_inputs", side_effect=ValueError("x")),
                patch("house_reconcile_host.run") as command,
            ):
                with self.assertRaises(ValueError):
                    host.replace("h1")
            command.assert_not_called()
            self.assertNotIn("h1", host.journal.get("replacing", {}))

    def test_cancel_waits_for_live_lease_then_cancels(self):
        with tempfile.TemporaryDirectory() as temporary:
            host, _ = self.replace_host(Path(temporary))
            host.journal["reserved"] = ["h1"]
            row = {"house": "h1", "configured": True, "live": []}
            ready = dict(row, live=["claude-code"])
            calls = []

            def runtime(action, houses):
                calls.append(action)
                if action == "inspect":
                    return {"houses": [row if calls.count("inspect") == 1 else ready]}
                return {}

            with (
                patch.object(host, "runtime", side_effect=runtime),
                patch("house_reconcile_host.time.sleep"),
            ):
                host.cancel(["h1"])
            self.assertEqual(calls, ["inspect", "inspect", "cancel"])
            self.assertEqual(host.journal["reserved"], [])

    def test_cancel_finds_departing_house_in_published_pool(self):
        # Shrinking 2 -> 1: h2 is only in the still-published pool.
        with tempfile.TemporaryDirectory() as temporary:
            host, _ = self.replace_host(Path(temporary))
            Path(host.settings["pool_file"]).write_text(
                json.dumps(
                    {
                        "houses": [
                            {"id": h, "harness": "claude-code"} for h in ("h1", "h2")
                        ]
                    }
                )
            )
            host.journal["reserved"] = ["h2", "h1"]
            rows = [
                {"house": h, "configured": True, "live": ["claude-code"]}
                for h in ("h2", "h1")
            ]
            with patch.object(
                host, "runtime", side_effect=[{"houses": rows}, {}]
            ) as rt:
                host.cancel(["h2", "h1"])
            self.assertEqual(
                [c.args[0] for c in rt.call_args_list], ["inspect", "cancel"]
            )
            self.assertEqual(host.journal["reserved"], [])

    def test_reserve_keeps_holds_this_run_already_owns(self):
        with tempfile.TemporaryDirectory() as temporary:
            host, _ = self.replace_host(Path(temporary))
            host.journal["reserved"] = ["h1"]
            with patch.object(host, "runtime", return_value={}):
                host.reserve(["h2"])
            self.assertEqual(host.journal["reserved"], ["h1", "h2"])

    def test_failed_run_holding_nothing_is_closed_for_a_fresh_retry(self):
        with tempfile.TemporaryDirectory() as temporary:
            host, _ = self.replace_host(Path(temporary))
            host.journal.update(status="running", reserved=[], replacing={})
            with patch.object(host, "runtime", return_value={"houses": []}):
                host.settle_failure()
            saved = json.loads(host.journal_path.read_text())
            self.assertEqual(saved["status"], "failed")

    def test_unrecorded_or_unknown_runtime_hold_keeps_run_pinned(self):
        with tempfile.TemporaryDirectory() as temporary:
            host, _ = self.replace_host(Path(temporary))
            held = {"houses": [{"house": "h1", "reservation": host.run_id}]}
            effects: list[dict[str, Any]] = [
                {"return_value": held},
                {"side_effect": ValueError("lost")},
            ]
            for effect in effects:
                host.journal.update(status="running", reserved=[], replacing={})
                with patch.object(host, "runtime", **effect):
                    host.settle_failure()
                self.assertEqual(host.journal["status"], "running")

    def test_runtime_only_hold_found_by_unfiltered_inspect(self):
        with tempfile.TemporaryDirectory() as temporary:
            host, _ = self.replace_host(Path(temporary))
            host.journal.update(status="running", reserved=[], replacing={})
            held = {"houses": [{"house": "h9", "reservation": host.run_id}]}

            def runtime(action, houses):
                return held if houses == [] else {"houses": []}

            with patch.object(host, "runtime", side_effect=runtime):
                host.settle_failure()
            self.assertEqual(host.journal["status"], "running")

    def test_failed_run_still_holding_houses_stays_pinned(self):
        with tempfile.TemporaryDirectory() as temporary:
            host, _ = self.replace_host(Path(temporary))
            for held in ({"reserved": ["h1"]}, {"replacing": {"h1": "old"}}):
                host.journal = {"status": "running", **held}
                host.settle_failure()
                self.assertEqual(host.journal["status"], "running")

    def test_cancel_keeps_hold_without_live_lease(self):
        with tempfile.TemporaryDirectory() as temporary:
            host, _ = self.replace_host(Path(temporary))
            host.journal["reserved"] = ["h1"]
            row = {"house": "h1", "configured": True, "live": []}
            with (
                patch.object(host, "runtime", return_value={"houses": [row]}) as rt,
                patch("house_reconcile_host.time.sleep"),
                patch("house_reconcile_host.time.monotonic", side_effect=[0, 2]),
            ):
                with self.assertRaises(ValueError):
                    host.cancel(["h1"])
            self.assertNotIn("cancel", [c.args[0] for c in rt.call_args_list])
            self.assertEqual(host.journal["reserved"], ["h1"])

    def test_command_failure_hides_compose_output(self):
        failure = SimpleNamespace(
            returncode=1, stdout="fake-secret", stderr="fake-secret"
        )
        with patch("house_reconcile_host.subprocess.run", return_value=failure):
            with self.assertRaises(RuntimeError) as error:
                run(["fixture"])
        self.assertNotIn("fake-secret", str(error.exception))

    def test_verification_refuses_runtime_origin_mismatch_without_network(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            current = House("h1", "id", "fixture", "house-h1", "a" * 64, True, True)
            with patch("house_reconcile_host.inventory", return_value=[current]):
                host = Host(self.settings(root, 1), 1, root)
                host.hashes = {"house-h1": "a" * 64}
                host.settings["verify_timeout"] = 1
                snapshot = {
                    "houses": [
                        {
                            "configured": True,
                            "live": ["claude-code"],
                            "reservation": None,
                            "preview_host": "https://wrong.example.test",
                        }
                    ]
                }
                with (
                    patch.object(host, "runtime", return_value=snapshot),
                    patch("house_reconcile_host.time.monotonic", side_effect=[0, 2]),
                    patch("house_reconcile_host.build_opener") as network,
                ):
                    with self.assertRaises(ValueError):
                        host.verify("h1")
                    network.assert_not_called()

    def verify_with_matching_origin(self, root, probe):
        current = House("h1", "id", "fixture", "house-h1", "a" * 64, True, True)
        with patch("house_reconcile_host.inventory", return_value=[current]):
            host = Host(self.settings(root, 1), 1, root)
            host.hashes = {"house-h1": "a" * 64}
            host.settings["verify_timeout"] = 1
            if probe is not None:
                host.settings["preview_probe"] = probe
            snapshot = {
                "houses": [
                    {
                        "configured": True,
                        "live": ["claude-code"],
                        "reservation": None,
                        "preview_host": host.origins["h1"],
                    }
                ]
            }
            with (
                patch.object(host, "runtime", return_value=snapshot),
                patch("house_reconcile_host.time.sleep"),
                patch("house_reconcile_host.time.monotonic", side_effect=[0, 2]),
                patch(
                    "house_reconcile_host.build_opener",
                    return_value=SimpleNamespace(
                        open=lambda *_a, **_k: (_ for _ in ()).throw(OSError("refused"))
                    ),
                ) as network,
            ):
                try:
                    host.verify("h1")
                    return True, network.called
                except ValueError:
                    return False, network.called

    def test_verification_skips_preview_probe_when_previews_are_off(self):
        # A small tenant host runs houses without previews: nothing listens
        # on the preview port, so a healthy leased house is enough.
        with tempfile.TemporaryDirectory() as temporary:
            ok, probed = self.verify_with_matching_origin(Path(temporary), False)
        self.assertTrue(ok)
        self.assertFalse(probed)

    def test_a_name_the_resolver_has_not_seen_yet_is_asked_on_this_host(self):
        # TASK-4900: a new free name was still cached as missing.
        asked = []

        class Preview(BaseHTTPRequestHandler):
            def do_GET(self):
                asked.append(self.headers["Host"])
                self.send_response(401)
                self.end_headers()

            def log_message(self, format: str, *args: object) -> None:
                pass

        with ThreadingHTTPServer(("127.0.0.1", 0), Preview) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            host = f"h1.hub.invalid:{server.server_port}"
            self.assertEqual(preview_status(f"http://{host}"), 401)
            server.shutdown()
        self.assertEqual(asked, [host])
        self.assertEqual(preview_status(f"http://{host}"), 0)

    def test_the_direct_https_check_keeps_the_name_and_its_certificate_check(self):
        with patch(
            "house_reconcile_host.socket.create_connection", side_effect=OSError
        ) as connect:
            connection = Loopback.pinned(http.client.HTTPSConnection)(
                "h1.hub.invalid:8443"
            )
            self.assertRaises(OSError, connection.connect)
        self.assertEqual(connect.call_args.args[0], ("127.0.0.1", 8443))
        self.assertEqual(connection.host, "h1.hub.invalid")
        self.assertTrue(connection._context.check_hostname)

    def test_verification_still_requires_reachable_preview_by_default(self):
        with tempfile.TemporaryDirectory() as temporary:
            ok, probed = self.verify_with_matching_origin(Path(temporary), None)
        self.assertFalse(ok)
        self.assertTrue(probed)


if __name__ == "__main__":
    unittest.main()
